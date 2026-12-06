import https from 'node:https';
import type { CloudflareNodeResult, CloudflareTestProgress } from '../../shared/types';

export const CF_ACCELERATED_DOMAINS = [
  'api.nexusmods.com',
  'www.nexusmods.com',
  'next.nexusmods.com',
  'staticdelivery.nexusmods.com',
  'cf-files.nexusmods.com',
  'thunderstore.io',
  'gcdn.thunderstore.io',
  'cdn2.steamgriddb.com',
] as const;

const COLO_MAP: Record<string, string> = {
  HKG: '香港',
  TPE: '台北',
  KHH: '高雄',
  MFM: '澳门',
  SIN: '新加坡',
  NRT: '东京',
  KIX: '大阪',
  FUK: '福冈',
  ICN: '首尔',
  SJC: '圣何塞',
  LAX: '洛杉矶',
  SEA: '西雅图',
  SFO: '旧金山',
  ORD: '芝加哥',
  DFW: '达拉斯',
  IAD: '华盛顿',
  EWR: '纽约',
  MIA: '迈阿密',
  FRA: '法兰克福',
  LHR: '伦敦',
  AMS: '阿姆斯特丹',
  CDG: '巴黎',
  SYD: '悉尼',
  MEL: '墨尔本',
  KUL: '吉隆坡',
  BKK: '曼谷',
  MNL: '马尼拉',
  BOM: '孟买',
  DEL: '德里',
  YVR: '温哥华',
  YYZ: '多伦多',
};

export function formatCfColo(colo: string): string {
  const code = (colo || '').trim().toUpperCase();
  if (!code || code === '?') return 'Cloudflare 边缘节点';
  const cn = COLO_MAP[code];
  return cn ? `${code} · ${cn}` : code;
}

/**
 * Curated Nexus-compatible Cloudflare Anycast IPv4 prefixes (excluding restricted corporate subnets
 * like 104.16.132.x that return HTTP 403 for cross-zone SNI).
 */
const CF_ANYCAST_PREFIXES: Array<[number, number, number]> = [
  [104, 18, 0],
  [104, 18, 12],
  [104, 18, 24],
  [104, 18, 32],
  [104, 18, 42],
  [104, 19, 32],
  [104, 19, 64],
  [104, 21, 8],
  [104, 21, 24],
  [104, 21, 48],
  [104, 21, 72],
  [104, 24, 96],
  [104, 24, 112],
  [104, 26, 2],
  [104, 26, 10],
  [104, 26, 14],
  [104, 27, 130],
  [104, 27, 160],
  [172, 64, 32],
  [172, 64, 80],
  [172, 64, 145],
  [172, 64, 152],
  [172, 67, 10],
  [172, 67, 36],
  [172, 67, 70],
  [172, 67, 130],
  [172, 67, 175],
  [172, 67, 210],
  [162, 159, 36],
  [162, 159, 128],
  [162, 159, 135],
  [162, 159, 140],
  [188, 114, 96],
  [188, 114, 97],
  [188, 114, 98],
  [188, 114, 99],
  [198, 41, 192],
  [198, 41, 200],
  [198, 41, 212],
  [141, 101, 90],
  [141, 101, 120],
  [108, 162, 198],
  [108, 162, 236],
];

function generateCandidateIps(count = 44): string[] {
  const ips = new Set<string>([
    // Anchor known strong Anycast edges first
    '104.18.32.10',
    '104.18.42.54',
    '172.64.145.202',
    '104.26.14.210',
    '104.21.49.38',
    '162.159.135.42',
    '188.114.96.3',
    '188.114.97.3',
    '198.41.200.63',
    '172.67.74.138',
  ]);

  for (const [a, b, c] of CF_ANYCAST_PREFIXES) {
    if (ips.size >= count) break;
    const host = 2 + Math.floor(Math.random() * 245);
    ips.add(`${a}.${b}.${c}.${host}`);
  }

  return Array.from(ips).slice(0, count);
}

/**
 * Single real TLS + HTTPS `/cdn-cgi/trace` probe targeting `api.nexusmods.com` directly on `ip:443`.
 * Strictly requires HTTP 200 + valid Cloudflare `colo=` so restricted/403 subnets are auto-rejected.
 */
function probeCfLatencyOnce(
  ip: string,
  timeoutMs = 1800
): Promise<{ ok: boolean; latencyMs: number; colo: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const finish = (ok: boolean, colo = '') => {
      if (settled) return;
      settled = true;
      resolve({ ok, latencyMs: Date.now() - t0, colo });
    };

    const req = https.request(
      {
        host: ip,
        port: 443,
        path: '/cdn-cgi/trace',
        method: 'GET',
        servername: 'api.nexusmods.com',
        headers: {
          Host: 'api.nexusmods.com',
          'User-Agent': 'Star_Modmanager/1.0.0',
          Connection: 'close',
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString();
        });
        res.on('end', () => {
          if (res.statusCode === 200) {
            const colo = body.match(/colo=([A-Z0-9]+)/i)?.[1]?.toUpperCase() || '';
            if (colo) {
              finish(true, colo);
              return;
            }
          }
          finish(false);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => {
      finish(false);
    });
    req.end();
  });
}

/**
 * Measures real HTTPS download speed (MB/s) directly through a candidate Cloudflare IP.
 */
function measureCfDownloadSpeed(ip: string, timeoutMs = 3600): Promise<number> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let bytes = 0;
    let firstByteAt = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (bytes < 32 * 1024) {
        resolve(0);
        return;
      }
      const elapsedSec = Math.max(0.12, (Date.now() - (firstByteAt || t0)) / 1000);
      const mbps = bytes / (1024 * 1024) / elapsedSec;
      resolve(Number(mbps.toFixed(2)));
    };

    const req = https.request(
      {
        host: ip,
        port: 443,
        path: '/__down?bytes=3000000',
        method: 'GET',
        servername: 'speed.cloudflare.com',
        headers: {
          Host: 'speed.cloudflare.com',
          'User-Agent': 'Star_Modmanager/1.0.0',
          Connection: 'close',
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish();
          return;
        }
        res.on('data', (chunk: Buffer) => {
          if (!firstByteAt) firstByteAt = Date.now();
          bytes += chunk.length;
        });
        res.on('end', finish);
        res.on('error', finish);
      }
    );

    const hardStop = setTimeout(() => {
      req.destroy();
      finish();
    }, timeoutMs);

    req.on('close', () => clearTimeout(hardStop));
    req.on('error', () => {
      clearTimeout(hardStop);
      finish();
    });
    req.end();
  });
}

/**
 * Two-stage Cloudflare Preferred IP optimizer (inspired by XIU2/CloudflareSpeedTest):
 * 1. Concurrent TLS + SNI (`api.nexusmods.com`) latency & packet-loss probe across ~44 Anycast IPs
 * 2. Real download throughput benchmark on top 6 lowest-latency valid nodes
 */
export async function runCloudflareSpeedTest(
  onProgress?: (ev: CloudflareTestProgress) => void
): Promise<CloudflareNodeResult[]> {
  const candidates = generateCandidateIps(44);
  const total = candidates.length;

  onProgress?.({
    phase: 'latency',
    completed: 0,
    total,
    message: `正在并发探测 ${total} 个 Cloudflare 节点延迟与 Nexus SNI 连通性...`,
  });

  interface LatencyHit {
    ip: string;
    colo: string;
    latencyMs: number;
    lossRate: number;
  }

  const hits: LatencyHit[] = [];
  let completed = 0;
  const concurrency = 14;

  for (let i = 0; i < candidates.length; i += concurrency) {
    const slice = candidates.slice(i, i + concurrency);
    await Promise.all(
      slice.map(async (ip) => {
        const p1 = await probeCfLatencyOnce(ip, 1700);
        if (p1.ok) {
          const p2 = await probeCfLatencyOnce(ip, 1700);
          const avg = p2.ok ? Math.round((p1.latencyMs + p2.latencyMs) / 2) : p1.latencyMs;
          const lossRate = p2.ok ? 0 : 50;
          hits.push({
            ip,
            colo: p2.colo || p1.colo,
            latencyMs: avg,
            lossRate,
          });
        }
        completed++;
        const bestSoFar = [...hits].sort(
          (a, b) => a.lossRate - b.lossRate || a.latencyMs - b.latencyMs
        )[0];
        onProgress?.({
          phase: 'latency',
          completed,
          total,
          bestIp: bestSoFar?.ip,
          bestLatencyMs: bestSoFar?.latencyMs,
          message: `延迟探测中 (${completed}/${total}) · 已发现 ${hits.length} 个可用节点`,
        });
      })
    );
  }

  hits.sort((a, b) => a.lossRate - b.lossRate || a.latencyMs - b.latencyMs);
  const topCandidates = hits.slice(0, 6);

  const results: CloudflareNodeResult[] = [];
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < topCandidates.length; idx++) {
    const node = topCandidates[idx];
    onProgress?.({
      phase: 'speed',
      completed: idx,
      total: topCandidates.length,
      bestIp: results[0]?.ip || node.ip,
      bestLatencyMs: results[0]?.latencyMs || node.latencyMs,
      bestSpeedMBps: results[0]?.speedMBps,
      message: `正在实测第 ${idx + 1}/${topCandidates.length} 个低延迟节点下载速度 (${node.ip} · ${formatCfColo(node.colo)})...`,
    });

    const speedMBps = await measureCfDownloadSpeed(node.ip, 3600);
    results.push({
      ip: node.ip,
      colo: node.colo,
      coloLabel: formatCfColo(node.colo),
      latencyMs: node.latencyMs,
      lossRate: node.lossRate,
      speedMBps,
      testedAt: nowIso,
    });
  }

  // Rank primarily by zero packet loss, then composite of download speed + low latency
  results.sort((a, b) => {
    if (a.lossRate !== b.lossRate) return a.lossRate - b.lossRate;
    const scoreA = a.speedMBps * 120 - a.latencyMs * 0.45;
    const scoreB = b.speedMBps * 120 - b.latencyMs * 0.45;
    return scoreB - scoreA;
  });

  onProgress?.({
    phase: 'done',
    completed: results.length,
    total: results.length,
    bestIp: results[0]?.ip,
    bestLatencyMs: results[0]?.latencyMs,
    bestSpeedMBps: results[0]?.speedMBps,
    message:
      results.length > 0
        ? `优选完成：推荐节点 ${results[0].ip} (${results[0].coloLabel} · ${results[0].latencyMs}ms · ${results[0].speedMBps} MB/s)`
        : '未探测到可用直连 Cloudflare 节点，请检查本地网络连接',
  });

  return results;
}

/**
 * Verifies real live Nexus Mods GraphQL v2 connectivity through a specific Cloudflare IP
 * (or default DNS if `ip` is omitted).
 */
export async function testNexusViaCloudflareIp(ip?: string): Promise<{
  ok: boolean;
  latencyMs: number;
  colo?: string;
  coloLabel?: string;
  message: string;
}> {
  const cleanIp = (ip || '').trim();
  const payload = JSON.stringify({
    query: 'query { game(domainName: "stardewvalley") { id name domainName } }',
  });
  const t0 = Date.now();

  let colo = '';
  if (cleanIp) {
    const trace = await probeCfLatencyOnce(cleanIp, 2500);
    if (trace.ok) colo = trace.colo;
  }

  return new Promise((resolve) => {
    const req = https.request(
      {
        host: cleanIp || 'api.nexusmods.com',
        port: 443,
        path: '/v2/graphql',
        method: 'POST',
        servername: 'api.nexusmods.com',
        headers: {
          Host: 'api.nexusmods.com',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'User-Agent': 'Star_Modmanager/1.0.0',
          Connection: 'close',
        },
        timeout: 8000,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString()));
        res.on('end', () => {
          const latencyMs = Date.now() - t0;
          if (res.statusCode === 200 && body.includes('stardewvalley')) {
            resolve({
              ok: true,
              latencyMs,
              colo: colo || undefined,
              coloLabel: colo ? formatCfColo(colo) : undefined,
              message: cleanIp
                ? `直连优选节点 ${cleanIp}${colo ? ` (${formatCfColo(colo)})` : ''} 成功访问 Nexus API · ${latencyMs} ms`
                : `默认线路访问 Nexus API 成功 · ${latencyMs} ms`,
            });
          } else {
            resolve({
              ok: false,
              latencyMs,
              message: `Nexus API 返回 HTTP ${res.statusCode}，建议重新优选其他 Cloudflare 节点`,
            });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({
        ok: false,
        latencyMs: Date.now() - t0,
        message: '连接 Nexus API 超时，请尝试重新测速优选节点或检查代理设置',
      });
    });
    req.on('error', (err) => {
      resolve({
        ok: false,
        latencyMs: Date.now() - t0,
        message: `无法连接该节点：${err.message}`,
      });
    });
    req.write(payload);
    req.end();
  });
}

export function generateCloudflareHostsText(ip: string): string {
  const clean = ip.trim();
  if (!clean) return '';
  return [
    '# Star_Modmanager Cloudflare Preferred IP (Nexus Mods / Thunderstore / SteamGridDB)',
    ...CF_ACCELERATED_DOMAINS.map((domain) => `${clean} ${domain}`),
  ].join('\n');
}
