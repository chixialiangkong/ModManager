import https from 'node:https';
import type { DohProviderId } from '../../shared/types';

export interface DohProviderPreset {
  id: DohProviderId;
  label: string;
  jsonUrl: string;
  rfc8484Url: string;
  bootstrapIp?: string;
}

export const DOH_PROVIDERS: Record<Exclude<DohProviderId, 'custom'>, DohProviderPreset> = {
  alidns: {
    id: 'alidns',
    label: '阿里公共 DNS DoH（国内推荐）',
    jsonUrl: 'https://dns.alidns.com/resolve',
    rfc8484Url: 'https://dns.alidns.com/dns-query',
    bootstrapIp: '223.5.5.5',
  },
  dnspod: {
    id: 'dnspod',
    label: '腾讯 DNSPod DoH（国内高速）',
    jsonUrl: 'https://doh.pub/resolve',
    rfc8484Url: 'https://doh.pub/dns-query',
    bootstrapIp: '1.12.12.12',
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare DoH（1.1.1.1 · 海外）',
    jsonUrl: 'https://cloudflare-dns.com/dns-query',
    rfc8484Url: 'https://cloudflare-dns.com/dns-query',
    bootstrapIp: '1.1.1.1',
  },
  google: {
    id: 'google',
    label: 'Google DoH（8.8.8.8 · 海外）',
    jsonUrl: 'https://dns.google/resolve',
    rfc8484Url: 'https://dns.google/dns-query',
    bootstrapIp: '8.8.8.8',
  },
};

export function getDohRfc8484Server(provider?: DohProviderId, customUrl?: string): string | null {
  if (provider === 'custom') {
    const clean = (customUrl || '').trim();
    return /^https:\/\//i.test(clean) ? clean : null;
  }
  return DOH_PROVIDERS[provider || 'alidns']?.rfc8484Url ?? DOH_PROVIDERS.alidns.rfc8484Url;
}

interface CacheEntry {
  ips: string[];
  expiresAt: number;
}

const dohCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string[]>>();

function isIpv4(s: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
}

function queryDohJsonRaw(
  endpointUrl: string,
  domain: string,
  overrideHostIp?: string,
  timeoutMs = 4500
): Promise<{ ips: string[]; minTtl: number }> {
  return new Promise((resolve, reject) => {
    const u = new URL(endpointUrl);
    u.searchParams.set('name', domain);
    u.searchParams.set('type', 'A');

    const req = https.request(
      {
        host: overrideHostIp || u.hostname,
        port: u.port ? Number(u.port) : 443,
        path: `${u.pathname}${u.search}`,
        method: 'GET',
        servername: u.hostname,
        headers: {
          Host: u.host,
          Accept: 'application/dns-json',
          'User-Agent': 'Star_Modmanager/1.0.0',
          Connection: 'close',
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString()));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`DoH HTTP ${res.statusCode}`));
            return;
          }
          try {
            const data = JSON.parse(body) as {
              Status?: number;
              Answer?: Array<{ type?: number; data?: string; TTL?: number }>;
            };
            const answers = (data.Answer ?? []).filter(
              (a) => (a.type === 1 || a.type === undefined) && typeof a.data === 'string' && isIpv4(a.data)
            );
            const ips = Array.from(new Set(answers.map((a) => a.data!)));
            const ttls = answers.map((a) => a.TTL ?? 120).filter((t) => t > 0);
            const minTtl = ttls.length > 0 ? Math.min(600, Math.max(30, Math.min(...ttls))) : 120;
            resolve({ ips, minTtl });
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('DoH 查询超时'));
    });
    req.on('error', reject);
    req.end();
  });
}

export async function resolveIpv4ViaDoh(
  hostname: string,
  provider: DohProviderId = 'alidns',
  customUrl?: string,
  cfPreferredIp?: string
): Promise<string | null> {
  const host = hostname.trim().toLowerCase();
  if (!host || host === 'localhost' || isIpv4(host) || host.endsWith('.local')) {
    return null;
  }

  const endpoint =
    provider === 'custom'
      ? (customUrl || '').trim()
      : DOH_PROVIDERS[provider]?.jsonUrl ?? DOH_PROVIDERS.alidns.jsonUrl;

  if (!/^https:\/\//i.test(endpoint)) return null;

  // Avoid infinite recursion if resolving the DoH server's own hostname
  try {
    if (new URL(endpoint).hostname.toLowerCase() === host) return null;
  } catch {
    return null;
  }

  const cacheKey = `${provider}:${endpoint}:${host}`;
  const cached = dohCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt && cached.ips.length > 0) {
    return cached.ips[0];
  }

  let promise = inFlight.get(cacheKey);
  if (!promise) {
    promise = (async () => {
      const preset = provider !== 'custom' ? DOH_PROVIDERS[provider] : undefined;
      // For Cloudflare DoH, route through user's preferred CF IP if available (or 1.1.1.1)!
      const overrideIp =
        provider === 'cloudflare' && cfPreferredIp && isIpv4(cfPreferredIp)
          ? cfPreferredIp
          : preset?.bootstrapIp;

      try {
        const res = await queryDohJsonRaw(endpoint, host, overrideIp, 4000);
        if (res.ips.length > 0) {
          dohCache.set(cacheKey, {
            ips: res.ips,
            expiresAt: Date.now() + res.minTtl * 1000,
          });
          return res.ips;
        }
      } catch {
        // Retry once without bootstrap IP (e.g., if user relies on system DNS/proxy)
        if (overrideIp) {
          try {
            const res2 = await queryDohJsonRaw(endpoint, host, undefined, 4000);
            if (res2.ips.length > 0) {
              dohCache.set(cacheKey, {
                ips: res2.ips,
                expiresAt: Date.now() + res2.minTtl * 1000,
              });
              return res2.ips;
            }
          } catch {
            // fall through
          }
        }
      }
      return [];
    })().finally(() => {
      inFlight.delete(cacheKey);
    });
    inFlight.set(cacheKey, promise);
  }

  const ips = await promise;
  return ips[0] ?? null;
}

export function clearDohCache(): void {
  dohCache.clear();
}

export async function testDohProvider(
  provider: DohProviderId = 'alidns',
  customUrl?: string,
  cfPreferredIp?: string
): Promise<{
  ok: boolean;
  latencyMs: number;
  resolvedNexusIp?: string;
  resolvedGithubIp?: string;
  message: string;
}> {
  const endpoint =
    provider === 'custom'
      ? (customUrl || '').trim()
      : DOH_PROVIDERS[provider]?.jsonUrl ?? DOH_PROVIDERS.alidns.jsonUrl;

  if (!/^https:\/\//i.test(endpoint)) {
    return {
      ok: false,
      latencyMs: 0,
      message: '请输入以 https:// 开头的有效 DoH 接口地址',
    };
  }

  const preset = provider !== 'custom' ? DOH_PROVIDERS[provider] : undefined;
  const overrideIp =
    provider === 'cloudflare' && cfPreferredIp && isIpv4(cfPreferredIp)
      ? cfPreferredIp
      : preset?.bootstrapIp;

  const t0 = Date.now();
  try {
    const [nexusRes, githubRes] = await Promise.all([
      queryDohJsonRaw(endpoint, 'api.nexusmods.com', overrideIp, 5000),
      queryDohJsonRaw(endpoint, 'api.github.com', overrideIp, 5000).catch(() => ({
        ips: [] as string[],
        minTtl: 60,
      })),
    ]);
    const latencyMs = Date.now() - t0;
    const nexusIp = nexusRes.ips[0];
    const githubIp = githubRes.ips[0];

    if (nexusIp) {
      return {
        ok: true,
        latencyMs,
        resolvedNexusIp: nexusIp,
        resolvedGithubIp: githubIp,
        message: `DoH 加密解析正常 · ${latencyMs} ms（Nexus → ${nexusIp}${githubIp ? `，GitHub → ${githubIp}` : ''}）`,
      };
    }
    return {
      ok: false,
      latencyMs,
      message: 'DoH 服务器未返回有效的 IPv4 记录',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: `DoH 连通测试失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
