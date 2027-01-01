import fs from 'node:fs';
import path from 'node:path';
import type { DownloadEngineTestResult, DownloadMirror } from '../../shared/types';
import { smartFetch } from './httpClient';

export interface ChunkProgressInfo {
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  threads: number;
  chunksCount: number;
  resumedBytes: number;
  cdnNode: string;
  chunkBitmap: number[];
  phaseMessage: string;
}

export interface AcceleratedDownloadOptions {
  mirrors: DownloadMirror[];
  destPath: string;
  threads?: number;
  enableMultiThread?: boolean;
  enableCdnRace?: boolean;
  minSplitSizeBytes?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (info: ChunkProgressInfo) => void;
  /** 内部使用：单线程升级为多线程分片续传时，避免再次回退到单线程形成递归 */
  __noSingleStream?: boolean;
  /** 内部使用：单线程下载时已确认服务端支持 Range，直接把该信息交给分片引擎，跳过重复探测 */
  __forcedProbe?: {
    mirror: DownloadMirror;
    finalUrl: string;
    totalBytes: number;
    etag?: string;
    lastModified?: string;
    latencyMs?: number;
  };
}

export interface AcceleratedDownloadResult {
  destPath: string;
  totalBytes: number;
  resumedBytes: number;
  threadsUsed: number;
  chunksCount: number;
  rangeSupported: boolean;
  selectedMirror: string;
  latencyMs: number;
  elapsedMs: number;
  avgSpeedBytesPerSec: number;
}

interface MirrorProbeResult {
  mirror: DownloadMirror;
  finalUrl: string;
  ok: boolean;
  status: number;
  acceptRanges: boolean;
  totalBytes: number;
  etag?: string;
  lastModified?: string;
  latencyMs: number;
  probeSpeedBps: number;
  scoreMs: number;
}

interface PieceRecord {
  index: number;
  start: number;
  end: number;
  written: number;
  done: boolean;
}

interface DownloadCheckpointMeta {
  version: 1;
  primaryUrl: string;
  totalBytes: number;
  etag?: string;
  lastModified?: string;
  pieceSize: number;
  pieces: PieceRecord[];
  updatedAt: number;
}

const DEFAULT_MIN_SPLIT_SIZE = 512 * 1024; // 512 KB
const PROBE_RANGE_END = 65535; // 64 KB sample probe
const CHUNK_STALL_TIMEOUT_MS = 18_000;
const MAX_PIECE_RETRIES = 4;

function parseContentRangeTotal(header: string | null): number {
  if (!header) return 0;
  // Example: "bytes 0-65535/12345678"
  const m = header.match(/\/(\d+)\s*$/);
  return m ? Number(m[1]) : 0;
}

function parseContentRangeStart(header: string | null): number | null {
  if (!header) return null;
  const m = header.match(/bytes\s+(\d+)-/i);
  return m ? Number(m[1]) : null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('下载已取消'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('下载已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_res, rej) => {
        timer = setTimeout(() => rej(new Error(`分片数据流停滞超时 (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildChunkBitmap(pieces: PieceRecord[], slots = 16): number[] {
  if (pieces.length === 0) return [];
  if (pieces.length <= slots) {
    return pieces.map((p) => {
      const len = p.end - p.start + 1;
      return len > 0 ? Math.min(100, Math.round((p.written / len) * 100)) : 100;
    });
  }
  const out: number[] = [];
  const groupSize = pieces.length / slots;
  for (let i = 0; i < slots; i++) {
    const lo = Math.floor(i * groupSize);
    const hi = Math.min(pieces.length, Math.floor((i + 1) * groupSize));
    let written = 0;
    let total = 0;
    for (let j = lo; j < hi; j++) {
      written += pieces[j].written;
      total += pieces[j].end - pieces[j].start + 1;
    }
    out.push(total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 100);
  }
  return out;
}

function computePieceSize(totalBytes: number, threads: number): number {
  if (totalBytes <= 8 * 1024 * 1024) {
    // Small/medium files (512 KB - 8 MB): split into smooth work-stealing chunks (~256KB-1MB)
    const targetPieces = Math.min(24, Math.max(threads * 2, 4));
    return Math.max(128 * 1024, Math.ceil(totalBytes / targetPieces));
  }
  if (totalBytes <= 200 * 1024 * 1024) {
    // 8 MB - 200 MB: 2 MB pieces (max 64 pieces)
    return Math.max(2 * 1024 * 1024, Math.ceil(totalBytes / 64));
  }
  // > 200 MB: cap at 64 pieces so metadata stays crisp & servers don't rate-limit
  return Math.ceil(totalBytes / 64);
}

function buildPieces(totalBytes: number, pieceSize: number): PieceRecord[] {
  const pieces: PieceRecord[] = [];
  let start = 0;
  let idx = 0;
  while (start < totalBytes) {
    const end = Math.min(totalBytes - 1, start + pieceSize - 1);
    pieces.push({
      index: idx++,
      start,
      end,
      written: 0,
      done: false,
    });
    start = end + 1;
  }
  return pieces;
}

/**
 * Probes a single mirror using a 64KB Range GET to simultaneously measure:
 * - TTFB latency
 * - Real 64KB payload throughput
 * - HTTP 206 Range support
 * - Exact total file size & ETag / Last-Modified
 * - Final redirected URL (avoids repeating redirect hops across workers)
 */
async function probeMirror(
  mirror: DownloadMirror,
  baseHeaders: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = 7000
): Promise<MirrorProbeResult> {
  const probeController = new AbortController();
  const onParentAbort = () => probeController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('已取消');
    }
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const t0 = Date.now();
  try {
    const res = await smartFetch(mirror.url, {
      method: 'GET',
      headers: {
        ...baseHeaders,
        Range: `bytes=0-${PROBE_RANGE_END}`,
      },
      redirect: 'follow',
      signal: probeController.signal,
      timeoutMs,
    });

    const latencyMs = Math.max(1, Date.now() - t0);
    const status = res.status;
    const finalUrl = res.headers.get('x-star-final-url') || res.url || mirror.url;
    const contentRange = res.headers.get('content-range');
    const acceptRangesHeader = (res.headers.get('accept-ranges') || '').toLowerCase();
    const etag = res.headers.get('etag') || undefined;
    const lastModified = res.headers.get('last-modified') || undefined;

    let totalBytes = 0;
    let acceptRanges = false;
    if (status === 206) {
      acceptRanges = true;
      totalBytes = parseContentRangeTotal(contentRange);
      if (!totalBytes) {
        totalBytes = Number(res.headers.get('content-length') || 0);
      }
    } else if (status === 200) {
      acceptRanges = acceptRangesHeader === 'bytes';
      totalBytes = Number(res.headers.get('content-length') || 0);
    }

    // Read up to 64 KB to measure real payload throughput, then abort immediately if server sent 200 full body!
    let sampleBytes = 0;
    const tReadStart = Date.now();
    if (res.body && (status === 206 || status === 200)) {
      const reader = res.body.getReader();
      try {
        while (sampleBytes < PROBE_RANGE_END + 1) {
          const { done, value } = await readWithTimeout(reader, 4000);
          if (done) break;
          if (value) sampleBytes += value.byteLength;
          if (status === 200 && sampleBytes >= PROBE_RANGE_END + 1) {
            break;
          }
        }
      } catch {
        // ignore abort error after sample read
      } finally {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        if (status === 200) {
          probeController.abort();
        }
      }
    }

    const totalProbeMs = Math.max(1, Date.now() - t0);
    const readMs = Math.max(1, Date.now() - tReadStart);
    const probeSpeedBps = sampleBytes > 0 ? Math.round((sampleBytes / readMs) * 1000) : 0;

    return {
      mirror: {
        ...mirror,
        latencyMs,
        probeSpeedBps,
      },
      finalUrl,
      ok: status === 206 || status === 200,
      status,
      acceptRanges,
      totalBytes,
      etag,
      lastModified,
      latencyMs,
      probeSpeedBps,
      scoreMs: totalProbeMs,
    };
  } catch {
    return {
      mirror,
      finalUrl: mirror.url,
      ok: false,
      status: 0,
      acceptRanges: false,
      totalBytes: 0,
      latencyMs: Date.now() - t0,
      probeSpeedBps: 0,
      scoreMs: 999_999,
    };
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function raceDownloadMirrors(
  mirrors: DownloadMirror[],
  headers: Record<string, string>,
  enableRace: boolean,
  signal?: AbortSignal
): Promise<MirrorProbeResult[]> {
  if (mirrors.length === 0) return [];
  const candidates = enableRace ? mirrors.slice(0, 8) : [mirrors[0]];
  const results = await Promise.all(
    candidates.map((m) => probeMirror(m, headers, signal, candidates.length > 1 ? 6000 : 8000))
  );
  return results
    .filter((r) => r.ok)
    .sort((a, b) => a.scoreMs - b.scoreMs || a.latencyMs - b.latencyMs);
}

function formatNodeTag(probe: MirrorProbeResult): string {
  const short = probe.mirror.shortName || probe.mirror.name || new URL(probe.finalUrl).hostname;
  return `${short} (${probe.latencyMs}ms)`;
}

function safeLoadCheckpoint(
  partPath: string,
  metaPath: string,
  totalBytes: number,
  etag?: string
): DownloadCheckpointMeta | null {
  try {
    if (!fs.existsSync(partPath) || !fs.existsSync(metaPath)) return null;
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as DownloadCheckpointMeta;
    if (raw.version !== 1 || raw.totalBytes !== totalBytes || !Array.isArray(raw.pieces) || raw.pieces.length === 0) {
      return null;
    }
    if (etag && raw.etag && raw.etag !== etag) {
      return null;
    }
    const stat = fs.statSync(partPath);
    if (stat.size !== totalBytes) {
      return null;
    }
    // Validate & sanitize every piece boundary
    let covered = 0;
    for (const p of raw.pieces) {
      const len = p.end - p.start + 1;
      if (len <= 0 || p.start < 0 || p.end >= totalBytes) return null;
      p.written = Math.max(0, Math.min(len, Math.floor(p.written || 0)));
      p.done = p.written >= len;
      covered += len;
    }
    if (covered !== totalBytes) return null;
    return raw;
  } catch {
    return null;
  }
}

function safeWriteMeta(metaPath: string, meta: DownloadCheckpointMeta): void {
  try {
    meta.updatedAt = Date.now();
    const tmp = `${metaPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta), 'utf-8');
    fs.renameSync(tmp, metaPath);
  } catch {
    try {
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf-8');
    } catch {
      // non-fatal
    }
  }
}

async function singleStreamResumableDownload(
  rankedMirrors: MirrorProbeResult[],
  fallbackMirror: DownloadMirror,
  destPath: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onProgress?: (info: ChunkProgressInfo) => void,
  upgrade?: {
    threads: number;
    enableMultiThread: boolean;
    minSplitSizeBytes: number;
    mirrors: DownloadMirror[];
    enableCdnRace: boolean;
  }
): Promise<AcceleratedDownloadResult> {
  const t0 = Date.now();
  const partPath = `${destPath}.starpart`;
  const metaPath = `${destPath}.starmeta.json`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  const primary = rankedMirrors[0];
  const probeAcceptRanges = primary?.acceptRanges ?? false;
  let saw206 = false;
  let totalBytes = primary?.totalBytes ?? 0;
  const cdnNode = primary ? formatNodeTag(primary) : fallbackMirror.shortName || '直连节点';
  const latencyMs = primary?.latencyMs ?? 0;

  // A segmented partial is preallocated. Its length is not a contiguous download offset.
  if (fs.existsSync(metaPath)) {
    fs.rmSync(partPath, { force: true });
    fs.rmSync(metaPath, { force: true });
  }
  let existingBytes = 0;
  if (fs.existsSync(partPath)) {
    const st = fs.statSync(partPath);
    if (st.size > 0 && (totalBytes === 0 || st.size < totalBytes)) {
      existingBytes = st.size;
    } else if (totalBytes > 0 && st.size === totalBytes) {
      fs.rmSync(destPath, { force: true });
      fs.renameSync(partPath, destPath);
      fs.rmSync(metaPath, { force: true });
      return {
        destPath,
        totalBytes,
        resumedBytes: totalBytes,
        threadsUsed: 1,
        chunksCount: 1,
        rangeSupported: probeAcceptRanges,
        selectedMirror: cdnNode,
        latencyMs,
        elapsedMs: Math.max(1, Date.now() - t0),
        avgSpeedBytesPerSec: 0,
      };
    }
  }

  let downloaded = existingBytes;
  const initialResumed = existingBytes;
  const speedSamples: Array<{ t: number; bytes: number }> = [{ t: Date.now(), bytes: 0 }];
  let sessionBytes = 0;

  const urlList =
    rankedMirrors.length > 0 ? rankedMirrors.map((r) => r.finalUrl) : [fallbackMirror.url];

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const targetUrl = urlList[attempt % urlList.length];
    const reqHeaders: Record<string, string> = { ...headers };
    const useResume = downloaded > 0;
    if (useResume) {
      reqHeaders.Range = `bytes=${downloaded}-`;
    }

    try {
      const res = await smartFetch(targetUrl, {
        headers: reqHeaders,
        redirect: 'follow',
        signal,
        timeoutMs: 120_000,
      });

      if (!res.ok || !res.body) {
        throw new Error(`下载失败 (HTTP ${res.status})`);
      }

      let appendMode = false;
      if (res.status === 206) {
        saw206 = true;
        const rangeStart = parseContentRangeStart(res.headers.get('content-range'));
        const expectedStart = downloaded;
        if (useResume) {
          if (rangeStart !== null && rangeStart !== expectedStart) {
            // 服务端没按请求的起点返回：丢弃这次响应并从头下载，避免把错误的字节拼到断点后面
            try {
              await res.body.cancel();
            } catch {
              // ignore
            }
            downloaded = 0;
            throw new Error(`断点续传起始偏移不匹配 (${rangeStart} != ${expectedStart})，改为重新下载`);
          }
          appendMode = true;
        } else if (rangeStart !== null && rangeStart !== 0) {
          try {
            await res.body.cancel();
          } catch {
            // ignore
          }
          throw new Error(`服务端返回的 Range 起点不是 0（${rangeStart}），无法作为完整文件使用`);
        }
        const rangeTotal = parseContentRangeTotal(res.headers.get('content-range'));
        if (rangeTotal > 0) totalBytes = rangeTotal;

        // 已确认服务端支持 Range，并且已有断点前缀、文件达到分片阈值、允许多线程：
        // 立刻升级为多线程分片续传，从已下载字节继续，不重下已有部分。
        if (
          upgrade &&
          upgrade.enableMultiThread &&
          upgrade.threads > 1 &&
          downloaded > 0 &&
          totalBytes >= upgrade.minSplitSizeBytes
        ) {
          try {
            await res.body.cancel();
          } catch {
            // ignore
          }
          return await escalateSingleStreamToSegmented({
            destPath,
            partPath,
            metaPath,
            totalBytes,
            prefixBytes: downloaded,
            threads: upgrade.threads,
            mirrors: upgrade.mirrors,
            enableCdnRace: upgrade.enableCdnRace,
            minSplitSizeBytes: upgrade.minSplitSizeBytes,
            headers,
            signal,
            onProgress,
            finalUrl: targetUrl,
            etag: res.headers.get('etag') || undefined,
            lastModified: res.headers.get('last-modified') || undefined,
          });
        }
      } else {
        // Server ignored Range or fresh download: restart from byte 0
        downloaded = 0;
        const cl = Number(res.headers.get('content-length') || 0);
        if (cl > 0) totalBytes = cl;
      }

      const fileStream = fs.createWriteStream(partPath, { flags: appendMode ? 'a' : 'w' });
      const reader = res.body.getReader();
      let lastEmit = 0;

      try {
        while (true) {
          const { done, value } = await readWithTimeout(reader, CHUNK_STALL_TIMEOUT_MS);
          if (done) break;
          if (value && value.byteLength > 0) {
            downloaded += value.byteLength;
            sessionBytes += value.byteLength;
            if (!fileStream.write(Buffer.from(value))) {
              await new Promise<void>((r) => fileStream.once('drain', r));
            }
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              speedSamples.push({ t: now, bytes: sessionBytes });
              while (speedSamples.length > 2 && now - speedSamples[0].t > 2200) {
                speedSamples.shift();
              }
              const dt = Math.max(0.25, (now - speedSamples[0].t) / 1000);
              const speedBps = Math.round((sessionBytes - speedSamples[0].bytes) / dt);
              const pct = totalBytes > 0 ? Math.min(100, Math.round((downloaded / totalBytes) * 100)) : 50;
              onProgress?.({
                downloadedBytes: downloaded,
                totalBytes: totalBytes || downloaded,
                speedBytesPerSec: speedBps,
                threads: 1,
                chunksCount: 1,
                resumedBytes: initialResumed,
                cdnNode,
                chunkBitmap: [pct],
                phaseMessage:
                  initialResumed > 0
                    ? `单线程断点续传中 · ${cdnNode}`
                    : `单线程下载中 · ${cdnNode}`,
              });
            }
          }
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          fileStream.end(() => resolve());
          fileStream.on('error', reject);
        });
      }

      // 流正常结束但字节数不足（Content-Range 声明的总长 / 探测到的总长）：判定不完整并进入续传重试
      if (totalBytes > 0 && downloaded < totalBytes) {
        throw new Error(`下载不完整（${downloaded}/${totalBytes} 字节），准备断点续传`);
      }

      // Done! Atomic rename to final destination
      const finalSize = totalBytes || downloaded;
      fs.rmSync(destPath, { force: true });
      fs.renameSync(partPath, destPath);
      fs.rmSync(metaPath, { force: true });

      const elapsedMs = Math.max(1, Date.now() - t0);
      const avgSpeed = Math.round((sessionBytes / elapsedMs) * 1000);
      onProgress?.({
        downloadedBytes: finalSize,
        totalBytes: finalSize,
        speedBytesPerSec: avgSpeed,
        threads: 1,
        chunksCount: 1,
        resumedBytes: initialResumed,
        cdnNode,
        chunkBitmap: [100],
        phaseMessage: '下载完成，准备校验解压...',
      });

      return {
        destPath,
        totalBytes: finalSize,
        resumedBytes: initialResumed,
        threadsUsed: 1,
        chunksCount: 1,
        rangeSupported: probeAcceptRanges,
        selectedMirror: cdnNode,
        latencyMs,
        elapsedMs,
        avgSpeedBytesPerSec: avgSpeed,
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt < 2) {
        await sleep(600 * (attempt + 1), signal);
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || '下载失败'));
}

/**
 * Native aria2-inspired Multi-Threaded Range Chunked Downloader + Persistent Breakpoint Resume + CDN Mirror Racer.
 */
/**
 * 单线程下载中途被截断 / 已确认服务端支持 Range 时，把已下载的前缀字节转成 206 分片检查点，
 * 交给多线程分片引擎续传剩余部分（不重下已有字节）。
 */
async function escalateSingleStreamToSegmented(params: {
  destPath: string;
  partPath: string;
  metaPath: string;
  totalBytes: number;
  prefixBytes: number;
  threads: number;
  mirrors: DownloadMirror[];
  enableCdnRace: boolean;
  minSplitSizeBytes: number;
  headers: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (info: ChunkProgressInfo) => void;
  finalUrl: string;
  etag?: string;
  lastModified?: string;
}): Promise<AcceleratedDownloadResult> {
  const {
    destPath, partPath, metaPath, totalBytes, prefixBytes, threads, mirrors, enableCdnRace,
    minSplitSizeBytes, headers, signal, onProgress, finalUrl, etag, lastModified,
  } = params;
  const prefix = Math.max(0, Math.min(prefixBytes, totalBytes));
  if (prefix <= 0 || !fs.existsSync(partPath)) {
    throw new Error('升级多线程分片续传失败：没有可用的已下载数据');
  }
  if (fs.statSync(partPath).size < prefix) {
    throw new Error('升级多线程分片续传失败：临时文件长度不足');
  }

  const pieceSize = computePieceSize(totalBytes, threads);
  const pieces = buildPieces(totalBytes, pieceSize);
  for (const p of pieces) {
    const len = p.end - p.start + 1;
    if (p.end < prefix) {
      p.written = len;
      p.done = true;
    } else if (p.start < prefix) {
      p.written = prefix - p.start;
      p.done = false;
    }
  }

  // 把 .starpart 补齐到总长度：保留已下载前缀，其余由分片线程写入
  const fh = await fs.promises.open(partPath, 'r+');
  try {
    await fh.truncate(totalBytes);
  } finally {
    await fh.close();
  }

  safeWriteMeta(metaPath, {
    version: 1,
    primaryUrl: finalUrl,
    totalBytes,
    etag,
    lastModified,
    pieceSize,
    pieces,
    updatedAt: Date.now(),
  });

  onProgress?.({
    downloadedBytes: prefix,
    totalBytes,
    speedBytesPerSec: 0,
    threads,
    chunksCount: pieces.length,
    resumedBytes: prefix,
    cdnNode: '多线程分片续传',
    chunkBitmap: buildChunkBitmap(pieces, 16),
    phaseMessage: `已确认支持 Range：从 ${(prefix / 1024 / 1024).toFixed(1)} MB 处升级为 ${threads} 线程分片续传`,
  });

  return downloadFileAccelerated({
    mirrors,
    destPath,
    threads,
    enableMultiThread: true,
    enableCdnRace,
    minSplitSizeBytes,
    headers,
    signal,
    onProgress,
    __noSingleStream: true,
    __forcedProbe: {
      mirror: mirrors[0],
      finalUrl,
      totalBytes,
      etag,
      lastModified,
    },
  });
}

export async function downloadFileAccelerated(
  options: AcceleratedDownloadOptions
): Promise<AcceleratedDownloadResult> {
  const {
    mirrors,
    destPath,
    enableMultiThread = true,
    enableCdnRace = true,
    minSplitSizeBytes = DEFAULT_MIN_SPLIT_SIZE,
    signal,
    onProgress,
  } = options;

  if (!mirrors.length) {
    throw new Error('缺少有效的下载链接');
  }

  const threads = Math.max(1, Math.min(16, Math.floor(options.threads ?? 8)));
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'Star_Modmanager/1.0.0',
    ...(options.headers ?? {}),
  };

  const tStart = Date.now();
  const isMultiMirror = mirrors.length > 1 && enableCdnRace;
  onProgress?.({
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    threads,
    chunksCount: 0,
    resumedBytes: 0,
    cdnNode: isMultiMirror ? `测速优选 ${mirrors.length} 个 CDN 节点...` : mirrors[0].shortName || '探测节点...',
    chunkBitmap: [],
    phaseMessage: isMultiMirror
      ? `正在并发测速优选 ${mirrors.length} 个 CDN 镜像节点...`
      : '正在探测文件大小与 Range 分片支持...',
  });

  // Step 1: Race mirrors & detect HTTP 206 Range support + total size + ETag
  const forcedProbe = options.__forcedProbe;
  const rankedMirrors: MirrorProbeResult[] = forcedProbe
    ? [
        {
          mirror: forcedProbe.mirror,
          finalUrl: forcedProbe.finalUrl,
          ok: true,
          status: 206,
          acceptRanges: true,
          totalBytes: forcedProbe.totalBytes,
          etag: forcedProbe.etag,
          lastModified: forcedProbe.lastModified,
          latencyMs: forcedProbe.latencyMs ?? 1,
          probeSpeedBps: 0,
          scoreMs: 1,
        },
      ]
    : await raceDownloadMirrors(mirrors, baseHeaders, enableCdnRace, signal);
  const primary = rankedMirrors[0];

  // Fallback to single-stream (with resume if supported) when probe failed, server doesn't support Range,
  // file is smaller than minSplitSizeBytes, or user chose 1 thread.
  if (
    !primary ||
    !enableMultiThread ||
    threads <= 1 ||
    !primary.acceptRanges ||
    primary.totalBytes < minSplitSizeBytes
  ) {
    if (options.__noSingleStream) {
      throw new Error('多线程分片续传不可用：服务端未确认支持 HTTP Range');
    }
    return singleStreamResumableDownload(
      rankedMirrors,
      mirrors[0],
      destPath,
      baseHeaders,
      signal,
      onProgress,
      { threads, enableMultiThread, minSplitSizeBytes, mirrors, enableCdnRace }
    );
  }

  const totalBytes = primary.totalBytes;
  const cdnNode = formatNodeTag(primary);
  const partPath = `${destPath}.starpart`;
  const metaPath = `${destPath}.starmeta.json`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  // Step 2: Check for valid persistent breakpoint checkpoint on disk!
  let meta = safeLoadCheckpoint(partPath, metaPath, totalBytes, primary.etag);
  let resumedBytes = 0;

  if (meta) {
    resumedBytes = meta.pieces.reduce((sum, p) => sum + p.written, 0);
  } else {
    const pieceSize = computePieceSize(totalBytes, threads);
    const pieces = buildPieces(totalBytes, pieceSize);
    meta = {
      version: 1,
      primaryUrl: primary.finalUrl,
      totalBytes,
      etag: primary.etag,
      lastModified: primary.lastModified,
      pieceSize,
      pieces,
      updatedAt: Date.now(),
    };
    // Write checkpoint metadata BEFORE pre-allocating .starpart so a crash or abort
    // between open/truncate and metadata write can never leave an unmarked full-size zero file.
    safeWriteMeta(metaPath, meta);
    const initHandle = await fs.promises.open(partPath, 'w');
    try {
      await initHandle.truncate(totalBytes);
    } finally {
      await initHandle.close();
    }
  }

  const pieces = meta.pieces;
  const pendingPieces = pieces.filter((p) => !p.done);
  const activeThreads = Math.min(threads, Math.max(1, pendingPieces.length));

  // If 100% of pieces were already persisted before a prior crash, finalize immediately!
  if (pendingPieces.length === 0) {
    fs.rmSync(destPath, { force: true });
    fs.renameSync(partPath, destPath);
    fs.rmSync(metaPath, { force: true });
    return {
      destPath,
      totalBytes,
      resumedBytes: totalBytes,
      threadsUsed: 1,
      chunksCount: pieces.length,
      rangeSupported: true,
      selectedMirror: cdnNode,
      latencyMs: primary.latencyMs,
      elapsedMs: Math.max(1, Date.now() - tStart),
      avgSpeedBytesPerSec: 0,
    };
  }

  // Step 3: Spawn aria2-style work-stealing concurrent chunk workers!
  const fh = await fs.promises.open(partPath, 'r+');
  let totalWritten = resumedBytes;
  let sessionWritten = 0;
  let nextQueueIdx = 0;
  let lastProgressEmit = 0;
  let lastMetaSave = Date.now();
  let fatalError: Error | null = null;
  const speedSamples: Array<{ t: number; bytes: number }> = [{ t: Date.now(), bytes: 0 }];

  const emitProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressEmit < 120) return;
    lastProgressEmit = now;

    speedSamples.push({ t: now, bytes: sessionWritten });
    while (speedSamples.length > 2 && now - speedSamples[0].t > 2400) {
      speedSamples.shift();
    }
    const dt = Math.max(0.25, (now - speedSamples[0].t) / 1000);
    const speedBps = Math.round((sessionWritten - speedSamples[0].bytes) / dt);

    const completedChunks = pieces.filter((p) => p.done).length;
    const resumeHint =
      resumedBytes > 0 ? ` · 已续传 ${(resumedBytes / (1024 * 1024)).toFixed(1)} MB` : '';

    onProgress?.({
      downloadedBytes: totalWritten,
      totalBytes,
      speedBytesPerSec: speedBps,
      threads: activeThreads,
      chunksCount: pieces.length,
      resumedBytes,
      cdnNode,
      chunkBitmap: buildChunkBitmap(pieces, 16),
      phaseMessage: `${activeThreads} 线程分片下载 (${completedChunks}/${pieces.length}) · ${cdnNode}${resumeHint}`,
    });
  };

  emitProgress(true);

  const downloadPiece = async (piece: PieceRecord, workerIndex: number): Promise<void> => {
    const pieceLen = piece.end - piece.start + 1;
    let lastPieceErr: unknown = null;

    for (let attempt = 0; attempt < MAX_PIECE_RETRIES; attempt++) {
      if (signal?.aborted || fatalError) {
        throw signal?.reason instanceof Error
          ? signal.reason
          : fatalError ?? new Error('下载已取消');
      }

      if (piece.written >= pieceLen) {
        piece.done = true;
        return;
      }

      // First attempt uses fastest CDN mirror; retries automatically fail over across backup mirrors!
      const mirrorProbe =
        attempt === 0
          ? rankedMirrors[0]
          : rankedMirrors[(attempt + workerIndex) % rankedMirrors.length];

      const rangeStart = piece.start + piece.written;
      const rangeEnd = piece.end;
      const chunkController = new AbortController();
      const onParentAbort = () => chunkController.abort(signal?.reason);
      signal?.addEventListener('abort', onParentAbort, { once: true });

      try {
        const res = await smartFetch(mirrorProbe.finalUrl, {
          method: 'GET',
          headers: {
            ...baseHeaders,
            Range: `bytes=${rangeStart}-${rangeEnd}`,
          },
          redirect: 'follow',
          signal: chunkController.signal,
          timeoutMs: 35_000,
        });

        if (res.status !== 206) {
          // If server refused Range unexpectedly on a chunk, fail this attempt so retry/failover handles it
          throw new Error(`分片 #${piece.index} 未返回 HTTP 206 (HTTP ${res.status})`);
        }

        const respStart = parseContentRangeStart(res.headers.get('content-range'));
        if (respStart !== null && respStart !== rangeStart) {
          throw new Error(`分片 #${piece.index} 起始偏移不匹配 (${respStart} != ${rangeStart})`);
        }

        if (!res.body) {
          throw new Error(`分片 #${piece.index} 响应体为空`);
        }

        const reader = res.body.getReader();
        try {
          while (piece.written < pieceLen) {
            if (signal?.aborted || fatalError) {
              chunkController.abort();
              throw signal?.reason instanceof Error
                ? signal.reason
                : fatalError ?? new Error('下载已取消');
            }

            const { done, value } = await readWithTimeout(reader, CHUNK_STALL_TIMEOUT_MS);
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            const remaining = pieceLen - piece.written;
            const toWrite = Math.min(remaining, value.byteLength);
            const buf = Buffer.from(value.buffer, value.byteOffset, toWrite);
            const writeOffset = piece.start + piece.written;

            await fh.write(buf, 0, toWrite, writeOffset);

            piece.written += toWrite;
            totalWritten += toWrite;
            sessionWritten += toWrite;

            const now = Date.now();
            if (now - lastMetaSave >= 450) {
              lastMetaSave = now;
              safeWriteMeta(metaPath, meta!);
            }
            emitProgress(false);
          }
        } finally {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
        }

        if (piece.written >= pieceLen) {
          piece.done = true;
          safeWriteMeta(metaPath, meta!);
          emitProgress(true);
          return;
        }

        // Stream closed early before completing piece: loop & resume from piece.start + piece.written!
        throw new Error(`分片 #${piece.index} 连接提前断开 (${piece.written}/${pieceLen})，自动续传重试`);
      } catch (err) {
        chunkController.abort();
        // Persist partial piece progress immediately so breakpoint resume loses ZERO bytes!
        safeWriteMeta(metaPath, meta!);
        if (signal?.aborted || fatalError) throw err;
        lastPieceErr = err;
        if (attempt < MAX_PIECE_RETRIES - 1) {
          await sleep(500 * Math.pow(2, attempt), signal);
        }
      } finally {
        signal?.removeEventListener('abort', onParentAbort);
      }
    }

    throw lastPieceErr instanceof Error
      ? lastPieceErr
      : new Error(`分片 #${piece.index} 下载失败：${String(lastPieceErr)}`);
  };

  try {
    const workers = Array.from({ length: activeThreads }, (_, workerIdx) =>
      (async () => {
        while (!fatalError && !signal?.aborted) {
          const idx = nextQueueIdx++;
          if (idx >= pendingPieces.length) break;
          const piece = pendingPieces[idx];
          try {
            await downloadPiece(piece, workerIdx);
          } catch (err) {
            if (!fatalError) {
              fatalError = err instanceof Error ? err : new Error(String(err));
            }
            break;
          }
        }
      })()
    );

    await Promise.all(workers);

    if (signal?.aborted) {
      safeWriteMeta(metaPath, meta);
      throw signal.reason instanceof Error ? signal.reason : new Error('下载已暂停，进度已保存可随时续传');
    }

    if (fatalError) {
      safeWriteMeta(metaPath, meta);
      throw fatalError;
    }

    // Verify every single piece completed cleanly
    const incomplete = pieces.find((p) => !p.done || p.written !== p.end - p.start + 1);
    if (incomplete) {
      safeWriteMeta(metaPath, meta);
      throw new Error(`分片校验未完成 (#${incomplete.index})，请点击继续续传`);
    }
  } finally {
    await fh.close().catch(() => {});
  }

  // Step 4: Atomically commit completed .starpart -> destPath & remove checkpoint sidecar
  fs.rmSync(destPath, { force: true });
  fs.renameSync(partPath, destPath);
  fs.rmSync(metaPath, { force: true });

  const elapsedMs = Math.max(1, Date.now() - tStart);
  const avgSpeedBytesPerSec = Math.round((sessionWritten / elapsedMs) * 1000);
  emitProgress(true);

  return {
    destPath,
    totalBytes,
    resumedBytes,
    threadsUsed: activeThreads,
    chunksCount: pieces.length,
    rangeSupported: true,
    selectedMirror: cdnNode,
    latencyMs: primary.latencyMs,
    elapsedMs,
    avgSpeedBytesPerSec,
  };
}

/**
 * Built-in real end-to-end test for Settings UI:
 * Downloads a real Mod archive via multi-threaded HTTP 206 Range chunks, verifies ZIP magic & byte length,
 * and cleans up the temporary file.
 */
export async function testAcceleratedDownloadEngine(
  tempDir: string,
  threads = 8,
  enableMultiThread = true,
  enableCdnRace = true
): Promise<DownloadEngineTestResult> {
  const testFile = path.join(tempDir, `_star_mt_bench_${Date.now()}.zip`);
  const testMirrors: DownloadMirror[] = [
    {
      name: 'Thunderstore Global CDN',
      shortName: 'Thunderstore CDN',
      url: 'https://gcdn.thunderstore.io/live/repository/packages/BepInEx-BepInExPack-5.4.2100.zip',
    },
  ];

  try {
    const res = await downloadFileAccelerated({
      mirrors: testMirrors,
      destPath: testFile,
      threads,
      enableMultiThread,
      enableCdnRace,
      minSplitSizeBytes: 128 * 1024, // Split even ~650KB benchmark zip into multiple real Range chunks
    });

    // Verify exact file integrity & ZIP header (PK\x03\x04)
    const buf = fs.readFileSync(testFile);
    const isValidZip = buf.length === res.totalBytes && buf[0] === 0x50 && buf[1] === 0x4b;
    const speedMBps = Number((res.avgSpeedBytesPerSec / (1024 * 1024)).toFixed(2));

    if (!isValidZip) {
      return {
        ok: false,
        threadsUsed: res.threadsUsed,
        chunksCount: res.chunksCount,
        rangeSupported: res.rangeSupported,
        resumedBytes: res.resumedBytes,
        totalBytes: res.totalBytes,
        elapsedMs: res.elapsedMs,
        speedMBps,
        selectedMirror: res.selectedMirror,
        message: `下载校验异常（字节数 ${buf.length}/${res.totalBytes}）`,
      };
    }

    return {
      ok: true,
      threadsUsed: res.threadsUsed,
      chunksCount: res.chunksCount,
      rangeSupported: res.rangeSupported,
      resumedBytes: res.resumedBytes,
      totalBytes: res.totalBytes,
      elapsedMs: res.elapsedMs,
      speedMBps,
      selectedMirror: res.selectedMirror,
      message: `多线程引擎正常 · ${res.threadsUsed} 线程 / ${res.chunksCount} 分片 (HTTP 206) · ${(res.totalBytes / 1024).toFixed(0)} KB 用时 ${res.elapsedMs} ms (${speedMBps} MB/s) · ZIP 校验通过`,
    };
  } catch (err) {
    return {
      ok: false,
      threadsUsed: threads,
      chunksCount: 0,
      rangeSupported: false,
      resumedBytes: 0,
      totalBytes: 0,
      elapsedMs: 0,
      speedMBps: 0,
      selectedMirror: 'Thunderstore CDN',
      message: `多线程下载测试失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    fs.rmSync(testFile, { force: true });
    fs.rmSync(`${testFile}.starpart`, { force: true });
    fs.rmSync(`${testFile}.starmeta.json`, { force: true });
  }
}
