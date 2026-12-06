import https from 'node:https';
import { Readable } from 'node:stream';
import { CF_ACCELERATED_DOMAINS } from './cloudflareOptimizer';
import { clearDohCache, resolveIpv4ViaDoh } from './dohResolver';
import type { DohProviderId } from '../../shared/types';

/**
 * Universal HTTP fetch helper for Star_Modmanager.
 *
 * 1. When Cloudflare Preferred IP is enabled, routes Cloudflare-fronted Mod domains
 *    (Nexus Mods, Thunderstore, SteamGridDB) directly to the user's fastest Anycast IP
 *    with authentic TLS SNI & certificate verification — zero admin rights / hosts edits required!
 *    If a direct CF IP attempt ever fails, seamlessly falls back to default proxy/DNS.
 * 2. Inside Electron (packaged .exe / desktop mode), uses `electron.net.fetch` so outbound
 *    requests automatically inherit Windows System Proxy (WinINet / Clash / v2ray / PAC scripts).
 * 3. Outside Electron (Vite dev server / Node scripts), falls back to Node's native `fetch`.
 */

type FetchFn = typeof globalThis.fetch;

let cachedElectronFetch: FetchFn | null | undefined;
let cfEnabled = false;
let cfIp = '';
let dohEnabled = false;
let dohProvider: DohProviderId = 'alidns';
let dohCustomUrl = '';

const CF_HOST_SET = new Set<string>(CF_ACCELERATED_DOMAINS);

export function setCloudflarePreferredConfig(enabled: boolean, ip: string): void {
  const cleanIp = (ip || '').trim();
  const validIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(cleanIp);
  cfEnabled = Boolean(enabled && validIp);
  cfIp = validIp ? cleanIp : '';
}

export function setDohConfig(enabled: boolean, provider?: DohProviderId, customUrl?: string): void {
  const nextProvider = provider || 'alidns';
  const nextCustom = (customUrl || '').trim();
  if (nextProvider !== dohProvider || nextCustom !== dohCustomUrl) {
    clearDohCache();
  }
  dohEnabled = Boolean(enabled);
  dohProvider = nextProvider;
  dohCustomUrl = nextCustom;
}

export function getCloudflarePreferredConfig(): { enabled: boolean; ip: string } {
  return { enabled: cfEnabled, ip: cfIp };
}

function isCloudflareAcceleratedHost(hostname: string): boolean {
  return CF_HOST_SET.has(hostname.toLowerCase());
}

function getElectronNetFetch(): FetchFn | null {
  if (cachedElectronFetch !== undefined) return cachedElectronFetch;
  if (typeof process !== 'undefined' && process.versions?.electron) {
    try {
      // Dynamic require keeps this module safe when loaded under plain Node/Vite
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electronMod = require('electron') as {
        app?: { isReady?: () => boolean };
        net?: { fetch?: FetchFn };
      };
      if (electronMod?.net?.fetch && electronMod.app?.isReady?.()) {
        cachedElectronFetch = electronMod.net.fetch.bind(electronMod.net);
        return cachedElectronFetch;
      }
      return null;
    } catch {
      cachedElectronFetch = null;
      return null;
    }
  }
  cachedElectronFetch = null;
  return null;
}

function normalizeHeaders(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((v, k) => {
      out[k] = v;
    });
  } else if (Array.isArray(input)) {
    for (const [k, v] of input) out[k] = v;
  } else {
    for (const [k, v] of Object.entries(input)) {
      if (v !== undefined) out[k] = String(v);
    }
  }
  return out;
}

async function httpsFetchViaCfIp(
  urlStr: string,
  targetIp: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  externalSignal?: AbortSignal | null,
  redirectDepth = 0
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw externalSignal.reason instanceof Error
      ? externalSignal.reason
      : new Error('请求已取消');
  }

  const u = new URL(urlStr);
  const method = (init?.method || 'GET').toUpperCase();
  const headers = normalizeHeaders(init?.headers);
  headers.Host = u.host;
  if (!headers['User-Agent'] && !headers['user-agent']) {
    headers['User-Agent'] = 'Star_Modmanager/1.0.0';
  }

  let bodyBuf: Buffer | null = null;
  if (init?.body !== undefined && init?.body !== null) {
    if (typeof init.body === 'string') {
      bodyBuf = Buffer.from(init.body, 'utf-8');
    } else if (Buffer.isBuffer(init.body)) {
      bodyBuf = init.body;
    } else if (init.body instanceof Uint8Array) {
      bodyBuf = Buffer.from(init.body);
    } else if (init.body instanceof URLSearchParams) {
      bodyBuf = Buffer.from(init.body.toString(), 'utf-8');
    }
    if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
      headers['Content-Length'] = String(bodyBuf.length);
    }
  }

  return new Promise<Response>((resolve, reject) => {
    const req = https.request(
      {
        host: targetIp,
        port: u.port ? Number(u.port) : 443,
        path: `${u.pathname}${u.search}`,
        method,
        servername: u.hostname,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 500;
        const location = res.headers.location;
        if (
          location &&
          [301, 302, 303, 307, 308].includes(status) &&
          init?.redirect !== 'manual' &&
          redirectDepth < 6
        ) {
          res.resume();
          const nextUrl = new URL(location, u).toString();
          const nextHost = new URL(nextUrl).hostname;
          const nextInit: RequestInit =
            status === 303 ? { ...init, method: 'GET', body: undefined } : { ...init };

          if (cfEnabled && cfIp && isCloudflareAcceleratedHost(nextHost) && nextUrl.startsWith('https://')) {
            httpsFetchViaCfIp(nextUrl, cfIp, nextInit, timeoutMs, externalSignal, redirectDepth + 1)
              .then(resolve)
              .catch(reject);
          } else {
            smartFetch(nextUrl, {
              ...nextInit,
              signal: externalSignal ?? undefined,
              timeoutMs,
            })
              .then(resolve)
              .catch(reject);
          }
          return;
        }

        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          } else {
            respHeaders.set(k, v);
          }
        }
        respHeaders.set('x-star-final-url', urlStr);

        if (externalSignal) {
          const onAbortBody = () => {
            res.destroy(
              externalSignal.reason instanceof Error
                ? externalSignal.reason
                : new Error('下载已中止')
            );
          };
          if (externalSignal.aborted) {
            onAbortBody();
          } else {
            externalSignal.addEventListener('abort', onAbortBody, { once: true });
            res.once('end', () => externalSignal.removeEventListener('abort', onAbortBody));
            res.once('close', () => externalSignal.removeEventListener('abort', onAbortBody));
          }
        }

        const nullBody = status === 204 || status === 205 || status === 304 || method === 'HEAD';
        const webBody = nullBody ? null : (Readable.toWeb(res) as unknown as ReadableStream);
        resolve(
          new Response(webBody, {
            status,
            statusText: res.statusMessage || '',
            headers: respHeaders,
          })
        );
      }
    );

    const onAbortReq = () => {
      req.destroy(
        externalSignal?.reason instanceof Error
          ? externalSignal.reason
          : new Error('请求已取消')
      );
    };
    if (externalSignal) {
      externalSignal.addEventListener('abort', onAbortReq, { once: true });
      req.once('close', () => externalSignal.removeEventListener('abort', onAbortReq));
    }

    req.on('timeout', () => {
      req.destroy(new Error(`直连节点超时 (${timeoutMs}ms)`));
    });
    req.on('error', reject);

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function smartFetch(
  url: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response> {
  const timeoutMs = init?.timeoutMs ?? 20000;
  const { timeoutMs: _ignored, signal: externalSignal, ...rest } = init ?? {};

  // Fast path 1: route Cloudflare-fronted Mod domains through user's preferred CF IP directly!
  if (url.startsWith('https://')) {
    try {
      const parsed = new URL(url);
      if (cfEnabled && cfIp && isCloudflareAcceleratedHost(parsed.hostname)) {
        return await httpsFetchViaCfIp(url, cfIp, rest, timeoutMs, externalSignal);
      }

      // Fast path 2: DoH encrypted DNS resolution for non-CF domains (CDN nodes, GitHub, Steam CDN, etc.)
      if (dohEnabled) {
        const dohIp = await resolveIpv4ViaDoh(
          parsed.hostname,
          dohProvider,
          dohCustomUrl,
          cfEnabled ? cfIp : undefined
        );
        if (dohIp) {
          return await httpsFetchViaCfIp(url, dohIp, rest, timeoutMs, externalSignal);
        }
      }
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      // Seamless automatic fallback to system proxy / default DNS below
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`请求超时 (${timeoutMs}ms)`)), timeoutMs);
  const fetchImpl: FetchFn = getElectronNetFetch() ?? globalThis.fetch;

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), {
        once: true,
      });
    }
  }

  try {
    return await fetchImpl(url, {
      ...rest,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
