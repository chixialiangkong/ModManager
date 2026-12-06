import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type {
  DownloadMirror,
  NexusRequirementItem,
  OnlineModItem,
  OnlineModVersion,
} from '../../shared/types';
import { compareVersions } from '../../shared/conflicts';
import { smartFetch } from './httpClient';
import { lookupChineseGameViaBaike, matchKnownGame } from './gameScanner';
import type { TranslatorService } from './translator';

interface ThunderstoreRawVersion {
  name: string;
  full_name: string;
  description: string;
  icon: string;
  version_number: string;
  dependencies: string[];
  download_url: string;
  downloads: number;
  date_created: string;
  website_url?: string | null;
  is_active: boolean;
  file_size: number;
}

interface ThunderstoreRawPackage {
  name: string;
  full_name: string;
  owner: string;
  package_url: string;
  date_created: string;
  date_updated: string;
  uuid4: string;
  rating_score: number;
  is_deprecated: boolean;
  categories: string[];
  versions: ThunderstoreRawVersion[];
}

interface ThunderstoreExperimentalPackage {
  namespace: string;
  name: string;
  full_name: string;
  owner: string;
  package_url: string;
  date_updated: string;
  rating_score: number;
  is_deprecated: boolean;
  total_downloads: string | number;
  latest: {
    name: string;
    full_name: string;
    description: string;
    icon: string;
    version_number: string;
    dependencies: string[];
    download_url: string;
    downloads: number;
    date_created: string;
    file_size: number;
  };
}

export interface NexusModFileEntry {
  fileId: number;
  name: string;
  fileName: string;
  version: string;
  categoryName: string;
  sizeKb: number;
  description?: string;
  isPrimary?: boolean;
  uploadedTime?: string;
}

export interface OnlineSearchQuery {
  source: 'thunderstore' | 'nexus' | 'custom-url';
  communityOrDomain: string;
  gameName?: string;
  query?: string;
  category?: string;
  sort?: 'downloads' | 'updated' | 'rating';
  page?: number;
  pageSize?: number;
  nexusApiKey?: string;
  customFeedUrl?: string;
}

export interface OnlineSearchResult {
  items: OnlineModItem[];
  total: number;
  categories: string[];
  sourceLabel: string;
  resolvedDomain?: string;
  fromCache?: boolean;
}

interface CacheEntry {
  fetchedAt: number;
  items: OnlineModItem[];
  categories: string[];
}

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

function maybeGunzip(buf: Buffer): Buffer {
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf);
  }
  return buf;
}

export class OnlineSourcesService {
  private thunderstoreCache = new Map<string, CacheEntry>();
  private nexusGameCache = new Map<string, { id: number; domainName: string; name: string } | null>();
  private inFlightLoads = new Map<
    string,
    Promise<{ items: OnlineModItem[]; categories: string[]; fromCache: boolean }>
  >();
  private cacheDir: string;
  private translator?: TranslatorService;

  constructor(userDataDir: string, translator?: TranslatorService) {
    this.cacheDir = path.join(userDataDir, 'catalog-cache');
    this.translator = translator;
    fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  private getDiskCachePath(key: string): string {
    const safe = key.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.cacheDir, `${safe}.json`);
  }

  async searchMods(params: OnlineSearchQuery): Promise<OnlineSearchResult> {
    if (params.source === 'thunderstore') {
      return this.searchThunderstore(params);
    }
    if (params.source === 'nexus') {
      return this.searchNexus(params);
    }
    return this.searchCustomFeed(params);
  }

  /**
   * Ultra-fast (~400ms) single package lookup on Thunderstore experimental API.
   * Used for dependency resolution, BepInEx framework install, and update checking!
   */
  async fetchThunderstoreSinglePackage(
    owner: string,
    name: string
  ): Promise<OnlineModItem | null> {
    try {
      const url = `https://thunderstore.io/api/experimental/package/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/`;
      const res = await smartFetch(url, {
        headers: {
          'User-Agent': 'Star_Modmanager/1.0.0',
          Accept: 'application/json',
        },
        timeoutMs: 12000,
      });
      if (!res.ok) return null;
      const pkg = (await res.json()) as ThunderstoreExperimentalPackage;
      if (!pkg?.latest) return null;

      return {
        id: pkg.full_name,
        source: 'thunderstore',
        name: pkg.name.replace(/_/g, ' '),
        fullName: pkg.full_name,
        author: pkg.owner || pkg.namespace,
        summary: pkg.latest.description || '暂无简介',
        description: pkg.latest.description || '暂无详细说明',
        version: pkg.latest.version_number,
        downloads: Number(pkg.total_downloads || pkg.latest.downloads || 0),
        rating: Math.max(0, pkg.rating_score ?? 0),
        categories: [],
        iconUrl: pkg.latest.icon,
        packageUrl: pkg.package_url,
        downloadUrl: pkg.latest.download_url,
        fileSize: pkg.latest.file_size,
        updatedAt: pkg.date_updated || pkg.latest.date_created,
        dependencies: pkg.latest.dependencies ?? [],
        isDeprecated: pkg.is_deprecated,
        versions: [
          {
            versionNumber: pkg.latest.version_number,
            downloadUrl: pkg.latest.download_url,
            fileSize: pkg.latest.file_size,
            downloads: pkg.latest.downloads,
            dateCreated: pkg.latest.date_created,
            dependencies: pkg.latest.dependencies ?? [],
            description: pkg.latest.description,
            icon: pkg.latest.icon,
          },
        ],
      };
    } catch {
      return null;
    }
  }

  async findThunderstorePackageByDep(
    community: string,
    depString: string
  ): Promise<{ item: OnlineModItem; version: OnlineModVersion } | null> {
    // Format: Author-PackageName-1.2.3  or  Author-PackageName
    const parts = depString.trim().split('-');
    if (parts.length < 2) return null;

    const hasVersion = parts.length >= 3 && /^\d/.test(parts[parts.length - 1]);
    const owner = parts[0];
    const pkgName = hasVersion ? parts.slice(1, -1).join('-') : parts.slice(1).join('-');
    const versionNum = hasVersion ? parts[parts.length - 1] : undefined;

    // 1. Try fast single-package API first (~400ms!)
    const single = await this.fetchThunderstoreSinglePackage(owner, pkgName);
    if (single && single.downloadUrl) {
      const exactDownloadUrl = versionNum
        ? `https://thunderstore.io/package/download/${encodeURIComponent(owner)}/${encodeURIComponent(pkgName)}/${encodeURIComponent(versionNum)}/`
        : single.downloadUrl;
      return {
        item: single,
        version: {
          versionNumber: versionNum || single.version,
          downloadUrl: exactDownloadUrl,
          fileSize: single.fileSize || 0,
          downloads: single.downloads,
          dateCreated: single.updatedAt,
          dependencies: versionNum && versionNum !== single.version ? [] : single.dependencies,
        },
      };
    }

    // 2. Fallback to cached community catalog
    if (community) {
      const catalog = await this.loadThunderstoreCatalog(community);
      const fullName = `${owner}-${pkgName}`.toLowerCase();
      const match = catalog.items.find((i) => i.fullName.toLowerCase() === fullName);
      if (match) {
        const ver = versionNum
          ? match.versions?.find((v) => v.versionNumber === versionNum) ??
            match.versions?.find((v) => compareVersions(v.versionNumber, versionNum) >= 0)
          : match.versions?.[0];
        if (ver) return { item: match, version: ver };
      }
    }
    return null;
  }

  private mapRawPackage(pkg: ThunderstoreRawPackage): OnlineModItem | null {
    if (!pkg.versions || pkg.versions.length === 0) return null;
    const latest = pkg.versions[0];
    const totalDownloads = pkg.versions.reduce((sum, v) => sum + (v.downloads || 0), 0);

    return {
      id: pkg.uuid4 || pkg.full_name,
      source: 'thunderstore',
      name: pkg.name.replace(/_/g, ' '),
      fullName: pkg.full_name,
      author: pkg.owner,
      summary: latest.description || '暂无简介',
      description: latest.description || '暂无详细说明',
      version: latest.version_number,
      downloads: totalDownloads,
      rating: pkg.rating_score ?? 0,
      categories: pkg.categories ?? [],
      iconUrl: latest.icon,
      packageUrl: pkg.package_url,
      downloadUrl: latest.download_url,
      fileSize: latest.file_size,
      updatedAt: pkg.date_updated || latest.date_created,
      dependencies: latest.dependencies ?? [],
      isDeprecated: pkg.is_deprecated,
      versions: pkg.versions.slice(0, 12).map((v) => ({
        versionNumber: v.version_number,
        downloadUrl: v.download_url,
        fileSize: v.file_size,
        downloads: v.downloads,
        dateCreated: v.date_created,
        dependencies: v.dependencies ?? [],
        description: v.description,
        icon: v.icon,
      })),
    };
  }

  private async fetchChunkPackages(cUrl: string): Promise<ThunderstoreRawPackage[]> {
    const r = await smartFetch(cUrl, {
      headers: { 'User-Agent': 'Star_Modmanager/1.0.0' },
      timeoutMs: 25000,
    });
    if (!r.ok) return [];
    const buf = maybeGunzip(Buffer.from(await r.arrayBuffer()));
    const parsed = JSON.parse(buf.toString('utf-8')) as ThunderstoreRawPackage[];
    return Array.isArray(parsed) ? parsed : [];
  }

  private buildCatalogEntry(rawPackages: ThunderstoreRawPackage[]): CacheEntry {
    const categoryCount = new Map<string, number>();
    const items: OnlineModItem[] = [];
    const seenIds = new Set<string>();

    for (const pkg of rawPackages) {
      const mapped = this.mapRawPackage(pkg);
      if (!mapped || seenIds.has(mapped.id)) continue;
      seenIds.add(mapped.id);
      for (const cat of mapped.categories) {
        categoryCount.set(cat, (categoryCount.get(cat) ?? 0) + 1);
      }
      items.push(mapped);
    }

    const categories = Array.from(categoryCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([name]) => name);

    return {
      fetchedAt: Date.now(),
      items,
      categories,
    };
  }

  /**
   * Gale-style ultra-fast Thunderstore catalog loader using gzipped CDN blob chunks
   * (`package-listing-index`) with in-flight deduplication, fast 2-chunk initial load (~1,300+ mods),
   * disk caching, and non-blocking background hydration for additional chunks.
   */
  private async loadThunderstoreCatalog(
    community: string
  ): Promise<{ items: OnlineModItem[]; categories: string[]; fromCache: boolean }> {
    const slug = community.trim().toLowerCase();
    if (!slug) {
      throw new Error('请先在游戏设置中绑定 Thunderstore 社区标识（例如 lethal-company 或 valheim）。');
    }

    const mem = this.thunderstoreCache.get(slug);
    if (mem && Date.now() - mem.fetchedAt < CACHE_TTL_MS) {
      return { items: mem.items, categories: mem.categories, fromCache: true };
    }

    const existingPromise = this.inFlightLoads.get(slug);
    if (existingPromise) {
      return existingPromise;
    }

    const loadTask = (async () => {
      // Try disk cache if fresh
      const diskPath = this.getDiskCachePath(`ts_v2_${slug}`);
      try {
        if (fs.existsSync(diskPath)) {
          const stat = fs.statSync(diskPath);
          if (Date.now() - stat.mtimeMs < CACHE_TTL_MS) {
            const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf-8')) as CacheEntry;
            if (Array.isArray(parsed.items) && parsed.items.length > 0) {
              this.thunderstoreCache.set(slug, parsed);
              return { items: parsed.items, categories: parsed.categories, fromCache: true };
            }
          }
        }
      } catch {
        // ignore corrupt cache
      }

      const indexUrl = `https://thunderstore.io/c/${encodeURIComponent(slug)}/api/v1/package-listing-index/`;
      const indexRes = await smartFetch(indexUrl, {
        headers: { 'User-Agent': 'Star_Modmanager/1.0.0' },
        timeoutMs: 20000,
      });

      if (!indexRes.ok) {
        if (indexRes.status === 404) {
          throw new Error(`未在 Thunderstore 找到社区 "${slug}"，请检查社区标识符是否正确。`);
        }
        throw new Error(`Thunderstore 索引接口返回异常 (${indexRes.status})，请稍后重试。`);
      }

      const indexBuf = maybeGunzip(Buffer.from(await indexRes.arrayBuffer()));
      const chunkUrls = JSON.parse(indexBuf.toString('utf-8')) as string[];

      // Load first 2 chunks sequentially so bandwidth isn't contended (~1,300+ mods in ~4-7s)
      const initialRaw: ThunderstoreRawPackage[] = [];
      for (const cUrl of chunkUrls.slice(0, 2)) {
        try {
          const pkgs = await this.fetchChunkPackages(cUrl);
          initialRaw.push(...pkgs);
        } catch {
          // continue if second chunk fails but first succeeded
        }
      }

      if (initialRaw.length === 0) {
        throw new Error('未能从 Thunderstore CDN 加载到模组数据，请检查网络连接后重试。');
      }

      const entry = this.buildCatalogEntry(initialRaw);
      this.thunderstoreCache.set(slug, entry);
      try {
        fs.writeFileSync(diskPath, JSON.stringify(entry), 'utf-8');
      } catch {
        // non-fatal
      }

      // Silently hydrate chunks 2..5 in background so deeper searches cover 4,000+ mods!
      if (chunkUrls.length > 2) {
        void (async () => {
          const mergedRaw = [...initialRaw];
          for (const extraUrl of chunkUrls.slice(2, 6)) {
            try {
              const more = await this.fetchChunkPackages(extraUrl);
              if (more.length > 0) {
                mergedRaw.push(...more);
                const updated = this.buildCatalogEntry(mergedRaw);
                this.thunderstoreCache.set(slug, updated);
                try {
                  fs.writeFileSync(diskPath, JSON.stringify(updated), 'utf-8');
                } catch {
                  // ignore
                }
              }
            } catch {
              // ignore background failure
            }
          }
        })();
      }

      return { items: entry.items, categories: entry.categories, fromCache: false };
    })();

    this.inFlightLoads.set(slug, loadTask);
    try {
      return await loadTask;
    } finally {
      this.inFlightLoads.delete(slug);
    }
  }

  private async searchThunderstore(params: OnlineSearchQuery): Promise<OnlineSearchResult> {
    const { items, categories, fromCache } = await this.loadThunderstoreCatalog(
      params.communityOrDomain
    );

    const q = (params.query ?? '').trim().toLowerCase();
    const cat = params.category && params.category !== 'ALL' ? params.category : '';

    let filtered = items.filter((item) => !item.isDeprecated);
    if (cat) {
      filtered = filtered.filter((item) => item.categories.includes(cat));
    }
    if (q) {
      filtered = filtered.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.fullName.toLowerCase().includes(q) ||
          item.author.toLowerCase().includes(q) ||
          item.summary.toLowerCase().includes(q) ||
          item.categories.some((c) => c.toLowerCase().includes(q))
      );
    }

    const sort = params.sort ?? 'downloads';
    filtered.sort((a, b) => {
      if (sort === 'rating') return b.rating - a.rating || b.downloads - a.downloads;
      if (sort === 'updated') {
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      }
      return b.downloads - a.downloads;
    });

    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(60, Math.max(12, params.pageSize ?? 24));
    const start = (page - 1) * pageSize;

    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      categories,
      sourceLabel: `Thunderstore · ${params.communityOrDomain}`,
      fromCache,
    };
  }

  // ==================== Nexus Mods GraphQL v2 (Zero API Key!) + REST v1 ====================

  private nexusHeaders(apiKey?: string) {
    const headers: Record<string, string> = {
      'User-Agent': 'Star_Modmanager/1.0.0',
      'Application-Name': 'Star_Modmanager',
      'Application-Version': '1.0.0',
      Accept: 'application/json',
    };
    if (apiKey && apiKey.trim()) {
      headers.apikey = apiKey.trim();
    }
    return headers;
  }

  private async nexusGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    apiKey?: string
  ): Promise<T> {
    const res = await smartFetch('https://api.nexusmods.com/v2/graphql', {
      method: 'POST',
      headers: {
        ...this.nexusHeaders(apiKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      timeoutMs: 18000,
    });
    if (!res.ok) {
      throw new Error(`无法连接 Nexus Mods 接口 (HTTP ${res.status})，请检查系统代理或网络设置。`);
    }
    const json = (await res.json()) as {
      data?: T;
      errors?: Array<{ message?: string }>;
    };
    if (!json.data && json.errors?.[0]?.message) {
      throw new Error(`Nexus 接口返回错误：${json.errors[0].message}`);
    }
    return json.data as T;
  }

  private async resolveNexusGame(
    explicitDomain: string,
    gameName?: string,
    apiKey?: string
  ): Promise<{ id: number; domainName: string; name: string } | null> {
    const domain = explicitDomain.trim().toLowerCase();

    // 1. Direct lookup by explicit Nexus domain
    if (domain) {
      const cacheKey = `domain:${domain}`;
      if (this.nexusGameCache.has(cacheKey)) {
        return this.nexusGameCache.get(cacheKey) ?? null;
      }
      try {
        const data = await this.nexusGraphql<{
          game?: { id: number; domainName: string; name: string } | null;
        }>(
          `query GetGame($domainName: String!) {
            game(domainName: $domainName) { id domainName name }
          }`,
          { domainName: domain },
          apiKey
        );
        if (data?.game?.domainName) {
          this.nexusGameCache.set(cacheKey, data.game);
          return data.game;
        }
      } catch {
        // Fallback: keep domain string even if game meta lookup hiccups
        return { id: 0, domainName: domain, name: domain };
      }
      this.nexusGameCache.set(cacheKey, null);
      return null;
    }

    // 2. Auto-infer Nexus domain from gameName (supports mixed CN+EN & pure CN names!)
    const rawName = (gameName ?? '').trim();
    if (!rawName) return null;

    const nameKey = `name:${rawName.toLowerCase()}`;
    if (this.nexusGameCache.has(nameKey)) {
      return this.nexusGameCache.get(nameKey) ?? null;
    }

    const known = matchKnownGame(rawName);
    if (known?.nexusDomain) {
      const resolved = await this.resolveNexusGame(known.nexusDomain, undefined, apiKey);
      if (resolved) {
        this.nexusGameCache.set(nameKey, resolved);
        return resolved;
      }
    }

    const candidates: string[] = [];
    const pushCand = (s: string) => {
      const clean = s.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();
      if (clean.length >= 2 && !candidates.some((c) => c.toLowerCase() === clean.toLowerCase())) {
        candidates.push(clean);
      }
    };

    // Extract English portion if mixed like "暖雪 Warm Snow"
    const enMatch = rawName.match(/[A-Za-z][A-Za-z0-9:'’&\-!., ]{2,}/);
    if (enMatch) pushCand(enMatch[0]);
    if (!/[\u4e00-\u9fff]/.test(rawName)) {
      pushCand(rawName);
    } else if (!enMatch) {
      // Pure Chinese game name -> translate via Baike to English title
      const baike = await lookupChineseGameViaBaike(rawName);
      for (const en of baike.englishNames) pushCand(en);
    }

    for (const term of candidates.slice(0, 3)) {
      try {
        const data = await this.nexusGraphql<{
          games?: {
            nodes?: Array<{ id: number; domainName: string; name: string; modCount?: number }>;
          };
        }>(
          `query FindGame($filter: GamesSearchFilter) {
            games(filter: $filter, count: 8) {
              nodes { id domainName name modCount }
            }
          }`,
          { filter: { name: [{ value: term, op: 'WILDCARD' }] } },
          apiKey
        );
        const nodes = data?.games?.nodes ?? [];
        if (nodes.length > 0) {
          const termLower = term.toLowerCase();
          nodes.sort((a, b) => {
            const exactA = a.name.toLowerCase() === termLower ? 1 : 0;
            const exactB = b.name.toLowerCase() === termLower ? 1 : 0;
            if (exactA !== exactB) return exactB - exactA;
            return (b.modCount ?? 0) - (a.modCount ?? 0);
          });
          const best = nodes[0];
          const entry = { id: best.id, domainName: best.domainName, name: best.name };
          this.nexusGameCache.set(nameKey, entry);
          this.nexusGameCache.set(`domain:${best.domainName.toLowerCase()}`, entry);
          return entry;
        }
      } catch {
        // try next candidate
      }
    }

    this.nexusGameCache.set(nameKey, null);
    return null;
  }

  private mapNexusGraphqlMod(m: {
    modId: number;
    name?: string | null;
    summary?: string | null;
    description?: string | null;
    author?: string | null;
    version?: string | null;
    downloads?: number | null;
    endorsements?: number | null;
    pictureUrl?: string | null;
    updatedAt?: string | null;
    modCategory?: { name?: string | null } | null;
    game?: { domainName?: string | null; name?: string | null } | null;
    modRequirements?: {
      nexusRequirements?: {
        nodes?: Array<{
          modId?: string | number | null;
          modName?: string | null;
          url?: string | null;
          notes?: string | null;
          externalRequirement?: boolean | null;
        }> | null;
      } | null;
    } | null;
  }, fallbackDomain: string): OnlineModItem {
    const domain = m.game?.domainName || fallbackDomain;
    const catName = m.modCategory?.name || 'Nexus Mods';
    const rawReqs = m.modRequirements?.nexusRequirements?.nodes ?? [];
    const nexusRequirements: NexusRequirementItem[] = rawReqs
      .filter((r) => Boolean(r?.modName))
      .map((r) => ({
        modId: Number(r.modId || 0),
        modName: String(r.modName || '').trim(),
        domain,
        notes: r.notes ? String(r.notes).trim() : undefined,
        url: r.url ? String(r.url).trim() : undefined,
        external: Boolean(r.externalRequirement) || !Number(r.modId || 0),
      }));

    return {
      id: `nexus_${domain}_${m.modId}`,
      source: 'nexus',
      name: m.name || `Mod #${m.modId}`,
      fullName: `${m.author || 'Nexus'}-${m.name || m.modId}`,
      author: m.author || 'Nexus Creator',
      summary: m.summary || '暂无简介',
      description: m.description || m.summary || '暂无详细说明',
      version: m.version || '1.0.0',
      downloads: Number(m.downloads ?? 0),
      rating: Number(m.endorsements ?? 0),
      categories: [catName],
      iconUrl: m.pictureUrl || undefined,
      packageUrl: `https://www.nexusmods.com/${domain}/mods/${m.modId}`,
      updatedAt: m.updatedAt || new Date().toISOString(),
      dependencies: [],
      nexusRequirements: nexusRequirements.length > 0 ? nexusRequirements : undefined,
      nexusModId: m.modId,
      nexusDomain: domain,
    };
  }

  private async searchNexus(params: OnlineSearchQuery): Promise<OnlineSearchResult> {
    const apiKey = (params.nexusApiKey ?? '').trim();
    const qRaw = (params.query ?? '').trim();

    // Direct Nexus Mod URL lookup works even without game domain bound!
    const urlMatch = qRaw.match(/nexusmods\.com\/([^/]+)\/mods\/(\d+)/i);
    if (urlMatch) {
      const targetDomain = urlMatch[1].toLowerCase();
      const targetModId = Number(urlMatch[2]);
      const single = await this.fetchNexusModInfo(targetDomain, targetModId, apiKey);
      return {
        items: single ? [single] : [],
        total: single ? 1 : 0,
        categories: single?.categories ?? ['Nexus Mods'],
        sourceLabel: `Nexus Mods · #${targetModId}`,
        resolvedDomain: targetDomain,
      };
    }

    const resolvedGame = await this.resolveNexusGame(
      params.communityOrDomain || '',
      params.gameName,
      apiKey
    );

    if (!resolvedGame) {
      throw new Error('NEXUS_NO_GAME_FOUND');
    }

    const domain = resolvedGame.domainName;

    // Numeric Mod ID lookup (e.g. "107" or "#107")
    const idOnlyMatch = qRaw.match(/^#?(\d{1,8})$/);
    if (idOnlyMatch) {
      const targetModId = Number(idOnlyMatch[1]);
      const single = await this.fetchNexusModInfo(domain, targetModId, apiKey);
      return {
        items: single ? [single] : [],
        total: single ? 1 : 0,
        categories: single?.categories ?? ['Nexus Mods'],
        sourceLabel: `Nexus Mods · ${resolvedGame.name}`,
        resolvedDomain: domain,
      };
    }

    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(48, Math.max(12, params.pageSize ?? 24));
    const offset = (page - 1) * pageSize;

    const filter: Record<string, unknown> = {
      gameDomainName: [{ value: domain, op: 'EQUALS' }],
    };
    if (qRaw) {
      let effectiveQuery = qRaw;
      if (/[\u4e00-\u9fff]/.test(qRaw) && this.translator) {
        try {
          const translated = await this.translator.translateQueryToEnglish(qRaw);
          if (translated && /[A-Za-z]{2,}/.test(translated)) {
            effectiveQuery = translated;
          }
        } catch {
          // keep original query
        }
      }
      filter.name = [{ value: effectiveQuery, op: 'WILDCARD' }];
    }
    if (params.category && params.category !== 'ALL' && params.category !== 'Nexus Mods') {
      filter.categoryName = [{ value: params.category, op: 'EQUALS' }];
    }

    const sortClause =
      params.sort === 'updated'
        ? [{ updatedAt: { direction: 'DESC' } }]
        : params.sort === 'rating'
          ? [{ endorsements: { direction: 'DESC' } }]
          : [{ downloads: { direction: 'DESC' } }];

    const data = await this.nexusGraphql<{
      mods?: {
        totalCount?: number;
        nodes?: Array<{
          modId: number;
          name?: string | null;
          summary?: string | null;
          description?: string | null;
          author?: string | null;
          version?: string | null;
          downloads?: number | null;
          endorsements?: number | null;
          pictureUrl?: string | null;
          updatedAt?: string | null;
          modCategory?: { name?: string | null } | null;
          game?: { domainName?: string | null; name?: string | null } | null;
          modRequirements?: {
            nexusRequirements?: {
              nodes?: Array<{
                modId?: string | number | null;
                modName?: string | null;
                url?: string | null;
                notes?: string | null;
                externalRequirement?: boolean | null;
              }> | null;
            } | null;
          } | null;
        }>;
      };
    }>(
      `query SearchNexusMods($filter: ModsFilter, $sort: [ModsSort!], $count: Int, $offset: Int) {
        mods(filter: $filter, sort: $sort, count: $count, offset: $offset) {
          totalCount
          nodes {
            modId
            name
            summary
            author
            version
            downloads
            endorsements
            pictureUrl
            updatedAt
            modCategory { name }
            game { domainName name }
            modRequirements {
              nexusRequirements {
                nodes { modId modName url notes externalRequirement }
              }
            }
          }
        }
      }`,
      { filter, sort: sortClause, count: pageSize, offset },
      apiKey
    );

    const nodes = data?.mods?.nodes ?? [];
    const items = nodes.map((m) => this.mapNexusGraphqlMod(m, domain));
    const categories = Array.from(
      new Set(items.flatMap((i) => i.categories).filter((c) => c && c !== 'Nexus Mods'))
    );

    return {
      items,
      total: Number(data?.mods?.totalCount ?? items.length),
      categories,
      sourceLabel: `Nexus Mods · ${resolvedGame.name}`,
      resolvedDomain: domain,
    };
  }

  async fetchNexusModInfo(
    domain: string,
    modId: number,
    apiKey = ''
  ): Promise<OnlineModItem | null> {
    // 1. Public GraphQL v2 lookup (works WITH OR WITHOUT API Key, and includes modRequirements!)
    try {
      const resolvedGame = await this.resolveNexusGame(domain, undefined, apiKey);
      const filter: Record<string, unknown> = resolvedGame?.id
        ? {
            gameId: [{ value: String(resolvedGame.id), op: 'EQUALS' }],
            modId: [{ value: String(modId), op: 'EQUALS' }],
          }
        : {
            gameDomainName: [{ value: domain.trim().toLowerCase(), op: 'EQUALS' }],
            modId: [{ value: String(modId), op: 'EQUALS' }],
          };

      const data = await this.nexusGraphql<{
        mods?: {
          nodes?: Array<{
            modId: number;
            name?: string | null;
            summary?: string | null;
            description?: string | null;
            author?: string | null;
            version?: string | null;
            downloads?: number | null;
            endorsements?: number | null;
            pictureUrl?: string | null;
            updatedAt?: string | null;
            modCategory?: { name?: string | null } | null;
            game?: { domainName?: string | null; name?: string | null } | null;
            modRequirements?: {
              nexusRequirements?: {
                nodes?: Array<{
                  modId?: string | number | null;
                  modName?: string | null;
                  url?: string | null;
                  notes?: string | null;
                  externalRequirement?: boolean | null;
                }> | null;
              } | null;
            } | null;
          }>;
        };
      }>(
        `query SingleMod($filter: ModsFilter) {
          mods(filter: $filter, count: 1) {
            nodes {
              modId name summary description author version downloads endorsements pictureUrl updatedAt
              modCategory { name }
              game { domainName name }
              modRequirements {
                nexusRequirements {
                  nodes { modId modName url notes externalRequirement }
                }
              }
            }
          }
        }`,
        { filter },
        apiKey
      );
      const node = data?.mods?.nodes?.[0];
      if (node) return this.mapNexusGraphqlMod(node, domain);
    } catch {
      // fall through to REST v1 if apiKey is available
    }

    if (!apiKey.trim()) return null;
    try {
      const res = await smartFetch(
        `https://api.nexusmods.com/v1/games/${encodeURIComponent(domain)}/mods/${modId}.json`,
        { headers: this.nexusHeaders(apiKey), timeoutMs: 15000 }
      );
      if (!res.ok) return null;
      const m = (await res.json()) as {
        mod_id: number;
        name: string;
        summary: string;
        description?: string;
        picture_url?: string;
        author: string;
        version: string;
        endorsement_count: number;
        mod_downloads?: number;
        updated_time: string;
        domain_name: string;
      };
      return {
        id: `nexus_${domain}_${m.mod_id}`,
        source: 'nexus',
        name: m.name || `Nexus Mod #${modId}`,
        fullName: `${m.author || 'Nexus'}-${m.name || modId}`,
        author: m.author || 'Nexus Creator',
        summary: m.summary || '暂无简介',
        description: m.description || m.summary || '暂无详细说明',
        version: m.version || '1.0.0',
        downloads: m.mod_downloads ?? (m.endorsement_count || 0) * 12,
        rating: m.endorsement_count ?? 0,
        categories: ['Nexus Mods'],
        iconUrl: m.picture_url,
        packageUrl: `https://www.nexusmods.com/${domain}/mods/${m.mod_id}`,
        updatedAt: m.updated_time || new Date().toISOString(),
        dependencies: [],
        nexusModId: m.mod_id,
        nexusDomain: domain,
      };
    } catch {
      return null;
    }
  }

  async getNexusModFiles(
    domain: string,
    modId: number,
    apiKey = ''
  ): Promise<NexusModFileEntry[]> {
    // 1. If user has API Key, REST v1 gives rich descriptions + is_primary
    if (apiKey.trim()) {
      try {
        const res = await smartFetch(
          `https://api.nexusmods.com/v1/games/${encodeURIComponent(domain)}/mods/${modId}/files.json`,
          { headers: this.nexusHeaders(apiKey), timeoutMs: 15000 }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            files: Array<{
              file_id: number;
              name: string;
              file_name: string;
              version: string;
              category_id?: number;
              category_name?: string | null;
              size_kb?: number;
              description?: string;
              is_primary?: boolean;
              uploaded_time?: string;
              uploaded_timestamp?: number;
            }>;
          };
          // Nexus category_id: 1=MAIN, 2=UPDATE, 3=OPTIONAL, 5=MISCELLANEOUS (4=OLD_VERSION, 6=DELETED/null, 7=ARCHIVED!)
          const ACTIVE_CAT_IDS = new Set([1, 2, 3, 5]);
          const ACTIVE_CAT_NAMES = new Set(['MAIN', 'UPDATE', 'OPTIONAL', 'MISCELLANEOUS']);
          return (data.files || [])
            .filter((f) => {
              if (typeof f.category_id === 'number') {
                return ACTIVE_CAT_IDS.has(f.category_id);
              }
              const cat = (f.category_name || '').toUpperCase();
              return Boolean(cat && ACTIVE_CAT_NAMES.has(cat));
            })
            .map((f) => ({
              fileId: f.file_id,
              name: f.name || f.file_name,
              fileName: f.file_name,
              version: f.version || '1.0.0',
              categoryName: (f.category_name || (f.category_id === 1 ? 'MAIN' : 'OPTIONAL')).toUpperCase(),
              sizeKb: f.size_kb || 0,
              description: f.description,
              isPrimary: Boolean(f.is_primary),
              uploadedTime: f.uploaded_time,
              _ts: f.uploaded_timestamp || (f.uploaded_time ? Date.parse(f.uploaded_time) / 1000 : 0),
            }))
            .sort((a, b) => {
              if (Boolean(b.isPrimary) !== Boolean(a.isPrimary)) {
                return b.isPrimary ? 1 : -1;
              }
              const mainA = a.categoryName === 'MAIN' ? 1 : 0;
              const mainB = b.categoryName === 'MAIN' ? 1 : 0;
              if (mainB !== mainA) return mainB - mainA;
              const devA = /for developers|for modders|source code|\bdebug\b|\bpdb\b/i.test(`${a.name} ${a.fileName}`) ? 1 : 0;
              const devB = /for developers|for modders|source code|\bdebug\b|\bpdb\b/i.test(`${b.name} ${b.fileName}`) ? 1 : 0;
              if (devA !== devB) return devA - devB;
              return (b._ts || 0) - (a._ts || 0);
            })
            .map(({ _ts: _unused, ...rest }) => rest);
        }
      } catch {
        // fallback to public GraphQL v2
      }
    }

    // 2. Public GraphQL v2 modFiles (ZERO API Key required!)
    const game = await this.resolveNexusGame(domain, undefined, apiKey);
    if (!game?.id) return [];

    const data = await this.nexusGraphql<{
      modFiles?: Array<{
        fileId: number;
        name?: string | null;
        uri?: string | null;
        version?: string | null;
        category?: string | null;
        sizeInBytes?: string | number | null;
        primary?: number | null;
        date?: number | null;
      }>;
    }>(
      `query ModFiles($modId: ID!, $gameId: ID!) {
        modFiles(modId: $modId, gameId: $gameId) {
          fileId name uri version category sizeInBytes primary date
        }
      }`,
      { modId: String(modId), gameId: String(game.id) },
      apiKey
    );

    const ACTIVE_GQL_CATS = new Set(['MAIN', 'UPDATE', 'OPTIONAL', 'MISCELLANEOUS']);
    return (data?.modFiles ?? [])
      .filter((f) => {
        const cat = (f.category || '').toUpperCase();
        return Boolean(cat && ACTIVE_GQL_CATS.has(cat));
      })
      .map((f) => {
        const bytes = Number(f.sizeInBytes || 0);
        const cat = (f.category || 'MAIN').toUpperCase();
        return {
          fileId: f.fileId,
          name: f.name || f.uri || `File #${f.fileId}`,
          fileName: f.uri || f.name || `mod-${modId}-${f.fileId}.zip`,
          version: f.version || '1.0.0',
          categoryName: cat,
          sizeKb: Math.round(bytes / 1024),
          isPrimary: Boolean(f.primary),
          uploadedTime: f.date ? new Date(f.date * 1000).toISOString() : undefined,
          _ts: f.date || 0,
        };
      })
      .sort((a, b) => {
        if (Boolean(b.isPrimary) !== Boolean(a.isPrimary)) {
          return b.isPrimary ? 1 : -1;
        }
        const mainA = a.categoryName === 'MAIN' ? 1 : 0;
        const mainB = b.categoryName === 'MAIN' ? 1 : 0;
        if (mainB !== mainA) return mainB - mainA;
        const devA = /for developers|for modders|source code|\bdebug\b|\bpdb\b/i.test(`${a.name} ${a.fileName}`) ? 1 : 0;
        const devB = /for developers|for modders|source code|\bdebug\b|\bpdb\b/i.test(`${b.name} ${b.fileName}`) ? 1 : 0;
        if (devA !== devB) return devA - devB;
        return (b._ts || 0) - (a._ts || 0);
      })
      .map(({ _ts: _unused, ...rest }) => rest);
  }

  /**
   * Resolve the best active MAIN file URL (?tab=files&file_id=...&nmm=1) for Free-account browser download.
   */
  async getNexusPrimaryDownloadPageUrl(
    domain: string,
    modId: number,
    apiKey = ''
  ): Promise<{ url: string; fileId?: number; fileName?: string }> {
    const base = `https://www.nexusmods.com/${domain}/mods/${modId}`;
    try {
      const files = await this.getNexusModFiles(domain, modId, apiKey);
      const primary =
        files.find((f) => f.isPrimary) ??
        files.find((f) => f.categoryName === 'MAIN') ??
        files[0];
      if (primary?.fileId) {
        return {
          url: `${base}?tab=files&file_id=${primary.fileId}&nmm=1`,
          fileId: primary.fileId,
          fileName: primary.fileName,
        };
      }
    } catch {
      // fall through to files tab
    }
    return { url: `${base}?tab=files` };
  }

  async resolveNexusDownloadUrl(
    domain: string,
    modId: number,
    apiKey: string,
    fileId?: number,
    nxmKey?: string,
    nxmExpires?: string
  ): Promise<{
    downloadUrl: string;
    mirrors: DownloadMirror[];
    fileName: string;
    version: string;
    modName: string;
    author: string;
    summary: string;
    iconUrl?: string;
    nexusRequirements?: NexusRequirementItem[];
  }> {
    if (!apiKey) {
      throw new Error(
        'NEXUS_MISSING_API_KEY: 请先配置 Nexus Personal API Key（访问 https://next.nexusmods.com/settings/api-keys 滑到页面最底部申请），才能在应用内下载或自动接管 nxm:// 链接。'
      );
    }

    const headers = this.nexusHeaders(apiKey);
    const modInfo = await this.fetchNexusModInfo(domain, modId, apiKey);

    let candidateFiles: Array<{ fileId: number; fileName: string; version: string }> = [];
    let fileName = `nexus-${modId}.zip`;
    let version = modInfo?.version || '1.0.0';

    if (fileId) {
      candidateFiles = [{ fileId, fileName, version }];
    } else {
      const files = await this.getNexusModFiles(domain, modId, apiKey);
      if (files.length === 0) {
        throw new Error('该 Nexus Mod 暂无可下载的主文件。');
      }
      // Try up to 3 active files in priority order in case Nexus CDN has already purged an older entry (404)
      candidateFiles = files.slice(0, 3).map((f) => ({
        fileId: f.fileId,
        fileName: f.fileName,
        version: f.version || version,
      }));
    }

    const queryParts: string[] = [];
    if (nxmKey) queryParts.push(`key=${encodeURIComponent(nxmKey)}`);
    if (nxmExpires) queryParts.push(`expires=${encodeURIComponent(nxmExpires)}`);
    const qs = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';

    let linkRes: Awaited<ReturnType<typeof smartFetch>> | null = null;
    let chosenCandidate = candidateFiles[0];

    for (let idx = 0; idx < candidateFiles.length; idx++) {
      const cand = candidateFiles[idx];
      chosenCandidate = cand;
      const attempt = await smartFetch(
        `https://api.nexusmods.com/v1/games/${encodeURIComponent(domain)}/mods/${modId}/files/${cand.fileId}/download_link.json${qs}`,
        { headers, timeoutMs: 15000 }
      );
      linkRes = attempt;
      if (attempt.status === 404 && idx < candidateFiles.length - 1) {
        // File vanished from Nexus CDN — silently fall back to next active file
        continue;
      }
      break;
    }

    const targetFileId = chosenCandidate.fileId;
    fileName = chosenCandidate.fileName;
    version = chosenCandidate.version;

    if (!linkRes) {
      throw new Error('无法连接 Nexus CDN 下载接口。');
    }

    if (linkRes.status === 403) {
      throw new Error(
        `NEXUS_FREE_USE_NXM[fileId=${targetFileId}]: Nexus 免费账号需在系统浏览器官方页点击 “Slow Download” 触发授权；已自动在默认浏览器打开目标文件页，点击后将自动唤起 Star_Modmanager 接管多线程下载。`
      );
    }
    if (!linkRes.ok) {
      throw new Error(`获取 Nexus CDN 下载链接失败 (${linkRes.status})`);
    }

    const links = (await linkRes.json()) as Array<{
      URI: string;
      name?: string;
      short_name?: string;
    }>;
    const mirrors: DownloadMirror[] = (Array.isArray(links) ? links : [])
      .filter((l) => Boolean(l?.URI))
      .map((l, idx) => ({
        name: l.name || l.short_name || `Nexus CDN #${idx + 1}`,
        shortName: l.short_name || l.name || `Nexus CDN #${idx + 1}`,
        url: l.URI,
      }));

    if (mirrors.length === 0) {
      throw new Error('Nexus 未返回有效下载地址。');
    }

    return {
      downloadUrl: mirrors[0].url,
      mirrors,
      fileName,
      version,
      modName: modInfo?.name || `Nexus Mod #${modId}`,
      author: modInfo?.author || 'Nexus Creator',
      summary: modInfo?.summary || '从 Nexus Mods 安装',
      iconUrl: modInfo?.iconUrl,
      nexusRequirements: modInfo?.nexusRequirements,
    };
  }

  async verifyNexusApiKey(
    apiKey: string
  ): Promise<{ valid: boolean; name?: string; isPremium?: boolean; message: string }> {
    if (!apiKey.trim()) {
      return { valid: false, message: '请输入 API Key' };
    }
    try {
      const res = await smartFetch('https://api.nexusmods.com/v1/users/validate.json', {
        headers: this.nexusHeaders(apiKey),
        timeoutMs: 12000,
      });
      if (!res.ok) {
        return { valid: false, message: `验证失败 (HTTP ${res.status})` };
      }
      const data = (await res.json()) as { name?: string; is_premium?: boolean };
      return {
        valid: true,
        name: data.name,
        isPremium: data.is_premium,
        message: `已连接账号：${data.name ?? 'Nexus 用户'}${data.is_premium ? ' (Premium · 支持直下)' : ' (Free · 支持 nxm:// 联动)'}`,
      };
    } catch (err) {
      return {
        valid: false,
        message: `无法连接 Nexus API：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * Fetch latest GitHub Release zip download URL (used for UE4SS / REFramework one-click installs).
   */
  async fetchLatestGitHubReleaseZip(
    repo: string,
    assetFilter?: RegExp
  ): Promise<{ version: string; downloadUrl: string; assetName: string; htmlUrl: string }> {
    const res = await smartFetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        'User-Agent': 'Star_Modmanager/1.0.0',
        Accept: 'application/vnd.github+json',
      },
      timeoutMs: 15000,
    });
    if (!res.ok) {
      throw new Error(`无法读取 GitHub 仓库 ${repo} 最新版本 (HTTP ${res.status})`);
    }
    const rel = (await res.json()) as {
      tag_name: string;
      html_url: string;
      assets: Array<{ name: string; browser_download_url: string }>;
    };
    const zipAssets = (rel.assets || []).filter((a) => a.name.toLowerCase().endsWith('.zip'));
    const chosen =
      (assetFilter ? zipAssets.find((a) => assetFilter.test(a.name)) : undefined) ?? zipAssets[0];
    if (!chosen) {
      throw new Error(`仓库 ${repo} 最新 Release 未包含 .zip 资产`);
    }
    return {
      version: rel.tag_name.replace(/^v/i, ''),
      downloadUrl: chosen.browser_download_url,
      assetName: chosen.name,
      htmlUrl: rel.html_url,
    };
  }

  private async searchCustomFeed(params: OnlineSearchQuery): Promise<OnlineSearchResult> {
    const feedUrl = (params.customFeedUrl || params.communityOrDomain || '').trim();
    if (!feedUrl) {
      return {
        items: [],
        total: 0,
        categories: [],
        sourceLabel: '自定义模组源',
      };
    }

    const res = await smartFetch(feedUrl, {
      headers: { 'User-Agent': 'Star_Modmanager/1.0.0', Accept: 'application/json' },
      timeoutMs: 20000,
    });
    if (!res.ok) {
      throw new Error(`自定义源加载失败 (${res.status})`);
    }
    const raw = (await res.json()) as OnlineModItem[] | { mods: OnlineModItem[] };
    const list = Array.isArray(raw) ? raw : raw.mods || [];

    const q = (params.query ?? '').trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (i) =>
            i.name?.toLowerCase().includes(q) ||
            i.author?.toLowerCase().includes(q) ||
            i.summary?.toLowerCase().includes(q)
        )
      : list;

    return {
      items: filtered.map((item) => ({
        ...item,
        source: 'custom-url',
        categories: item.categories ?? ['自定义源'],
        dependencies: item.dependencies ?? [],
      })),
      total: filtered.length,
      categories: Array.from(new Set(list.flatMap((i) => i.categories ?? []))),
      sourceLabel: '自定义 JSON 源',
    };
  }
}
