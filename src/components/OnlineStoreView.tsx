import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Download,
  Check,
  RefreshCw,
  ExternalLink,
  Star,
  Clock,
  TrendingUp,
  Layers,
  X,
  Link2,
  KeyRound,
  AlertCircle,
  Loader2,
  ChevronRight,
  ChevronLeft,
  FileArchive,
  Languages,
  Zap,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type {
  AppSettings,
  DownloadTask,
  GameConfig,
  InstalledMod,
  NexusRequirementItem,
  NexusRequirementStatus,
  OnlineModItem,
} from '@shared/types';
import { formatBytes, formatDownloads } from '@shared/conflicts';
import type { NexusModFileEntry } from '../../electron/services/onlineSources';
import { starApi } from '@/lib/api';
import { DropdownSelect } from '@/components/DropdownSelect';

interface OnlineStoreViewProps {
  game: GameConfig;
  installedMods: InstalledMod[];
  settings: AppSettings;
  tasks: DownloadTask[];
  onInstallOnlineMod: (
    item: OnlineModItem,
    options?: { versionNumber?: string; fileId?: number; installDependencies?: boolean }
  ) => Promise<void>;
  onInstallNexusRequirements: (
    requirements: NexusRequirementItem[],
    parentName?: string
  ) => Promise<void>;
  onInstallDirectUrl: (url: string, customName?: string) => Promise<void>;
  onUpdateGameCommunity: (community: string) => Promise<void>;
  onUpdateGameNexusDomain: (domain: string) => Promise<void>;
  onGoSettings: () => void;
  onOpenExternal: (url: string) => void;
}

const POPULAR_TS_COMMUNITIES = [
  { slug: 'lethal-company', label: 'Lethal Company' },
  { slug: 'valheim', label: 'Valheim' },
  { slug: 'riskofrain2', label: 'Risk of Rain 2' },
  { slug: 'content-warning', label: 'Content Warning' },
  { slug: 'palworld', label: 'Palworld' },
  { slug: 'v-rising', label: 'V Rising' },
  { slug: 'subnautica', label: 'Subnautica' },
];

const POPULAR_NEXUS_DOMAINS = [
  { domain: 'cyberpunk2077', label: 'Cyberpunk 2077' },
  { domain: 'skyrimspecialedition', label: '上古卷轴 5' },
  { domain: 'stardewvalley', label: '星露谷物语' },
  { domain: 'blackmythwukong', label: '黑神话：悟空' },
  { domain: 'eldenring', label: '艾尔登法环' },
  { domain: 'baldursgate3', label: '博德之门 3' },
  { domain: 'balatro', label: 'Balatro' },
  { domain: 'starfield', label: 'Starfield' },
  { domain: 'palworld', label: 'Palworld' },
  { domain: 'monsterhunterwilds', label: '怪物猎人：荒野' },
];

export const OnlineStoreView: React.FC<OnlineStoreViewProps> = ({
  game,
  installedMods,
  settings,
  tasks,
  onInstallOnlineMod,
  onInstallNexusRequirements,
  onInstallDirectUrl,
  onUpdateGameCommunity,
  onUpdateGameNexusDomain,
  onGoSettings,
  onOpenExternal,
}) => {
  const defaultSource: 'thunderstore' | 'nexus' | 'custom-url' = game.thunderstoreCommunity
    ? 'thunderstore'
    : 'nexus';

  const [source, setSource] = useState<'thunderstore' | 'nexus' | 'custom-url'>(defaultSource);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [sort, setSort] = useState<'downloads' | 'updated' | 'rating'>('downloads');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<OnlineModItem[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedItem, setSelectedItem] = useState<OnlineModItem | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string>('');
  const [autoDeps, setAutoDeps] = useState(true);

  const [nexusFiles, setNexusFiles] = useState<NexusModFileEntry[]>([]);
  const [loadingNexusFiles, setLoadingNexusFiles] = useState(false);
  const [selectedNexusFileId, setSelectedNexusFileId] = useState<number | undefined>(undefined);
  const [nexusReqStatuses, setNexusReqStatuses] = useState<NexusRequirementStatus[]>([]);
  const [loadingNexusReqs, setLoadingNexusReqs] = useState(false);
  const [installingNexusReqs, setInstallingNexusReqs] = useState(false);

  const [directUrl, setDirectUrl] = useState('');
  const [directName, setDirectName] = useState('');
  const [directInstalling, setDirectInstalling] = useState(false);
  const [customNexusDomainInput, setCustomNexusDomainInput] = useState('');
  const [resolvedNexusLabel, setResolvedNexusLabel] = useState('');

  // Built-in Chinese auto-translation state
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => {
    try {
      return localStorage.getItem('star_mod_auto_zh') !== '0';
    } catch {
      return true;
    }
  });
  const [zhMap, setZhMap] = useState<Record<string, string>>({});
  const [translatingList, setTranslatingList] = useState(false);
  const [translatingDetail, setTranslatingDetail] = useState(false);
  const [showDetailOriginal, setShowDetailOriginal] = useState(false);

  const toggleAutoTranslate = () => {
    setAutoTranslate((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('star_mod_auto_zh', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const t = useCallback(
    (raw: string): string => {
      if (!autoTranslate || !raw) return raw;
      return zhMap[raw] || raw;
    },
    [autoTranslate, zhMap]
  );

  useEffect(() => {
    setSource(game.thunderstoreCommunity ? 'thunderstore' : 'nexus');
    setCategory('ALL');
    setPage(1);
    setSelectedItem(null);
    setError(null);
  }, [game.id, game.thunderstoreCommunity, game.nexusDomain]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 240);
    return () => clearTimeout(t);
  }, [query]);

  const catalogReqSeqRef = useRef(0);
  const autoBoundNexusDomainRef = useRef<Set<string>>(new Set());

  const loadCatalog = useCallback(async () => {
    const reqId = ++catalogReqSeqRef.current;

    if (source === 'custom-url' && !game.customFeedUrl) {
      setItems([]);
      setTotal(0);
      setError(null);
      setLoading(false);
      return;
    }

    const communityOrDomain =
      source === 'thunderstore'
        ? game.thunderstoreCommunity || ''
        : source === 'nexus'
          ? game.nexusDomain || ''
          : game.customFeedUrl || '';

    if (source === 'thunderstore' && !communityOrDomain) {
      setItems([]);
      setTotal(0);
      setError('NO_TS_COMMUNITY');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await starApi.searchOnlineMods({
        source,
        communityOrDomain,
        gameName: game.name,
        query: debouncedQuery,
        category,
        sort,
        page,
        pageSize: 24,
        nexusApiKey: settings.nexusApiKey,
        customFeedUrl: game.customFeedUrl,
      });
      if (reqId !== catalogReqSeqRef.current) return;
      setItems(res.items);
      setTotal(res.total);
      setCategories(res.categories);
      setResolvedNexusLabel(res.resolvedDomain || '');
      // Silently persist the resolved official Nexus domain onto the game so nxm:// & updates work for EVERY game!
      if (
        source === 'nexus' &&
        res.resolvedDomain &&
        !game.nexusDomain &&
        !/nexusmods\.com\//i.test(debouncedQuery) &&
        !autoBoundNexusDomainRef.current.has(game.id)
      ) {
        autoBoundNexusDomainRef.current.add(game.id);
        void starApi.updateGame(game.id, { nexusDomain: res.resolvedDomain }).catch(() => {});
      }
    } catch (err) {
      if (reqId !== catalogReqSeqRef.current) return;
      setItems([]);
      setTotal(0);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === catalogReqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    source,
    game.name,
    game.thunderstoreCommunity,
    game.nexusDomain,
    game.customFeedUrl,
    debouncedQuery,
    category,
    sort,
    page,
    settings.nexusApiKey,
  ]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  // Auto-translate visible Mod titles, summaries, and categories in one fast batch
  useEffect(() => {
    if (!autoTranslate || items.length === 0) return;
    const pending: string[] = [];
    const seen = new Set<string>();
    const add = (s?: string) => {
      if (!s) return;
      const trimmed = s.trim();
      if (!trimmed || zhMap[s] || seen.has(s)) return;
      seen.add(s);
      pending.push(s);
    };
    for (const item of items) {
      add(item.name);
      add(item.summary);
      for (const c of item.categories.slice(0, 3)) add(c);
    }
    if (pending.length === 0) return;

    let cancelled = false;
    setTranslatingList(true);
    starApi
      .translateTexts(pending, 'zh-CN')
      .then((res) => {
        if (!cancelled && res && Object.keys(res).length > 0) {
          setZhMap((prev) => ({ ...prev, ...res }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setTranslatingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, [autoTranslate, items]);

  // Auto-translate full description when inspecting a Mod in the Detail Drawer
  useEffect(() => {
    setShowDetailOriginal(false);
    if (!autoTranslate || !selectedItem?.description) return;
    if (zhMap[selectedItem.description]) return;

    let cancelled = false;
    setTranslatingDetail(true);
    starApi
      .translateTexts([selectedItem.description], 'zh-CN')
      .then((res) => {
        if (!cancelled && res && Object.keys(res).length > 0) {
          setZhMap((prev) => ({ ...prev, ...res }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setTranslatingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [autoTranslate, selectedItem?.id, selectedItem?.description]);

  const installedKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of installedMods) {
      if (m.sourceId) set.add(m.sourceId.toLowerCase());
      if (m.fullName) set.add(m.fullName.toLowerCase());
      set.add(m.name.toLowerCase());
    }
    return set;
  }, [installedMods]);

  const getActiveTaskForItem = (item: OnlineModItem): DownloadTask | undefined => {
    return tasks.find(
      (t) =>
        t.gameId === game.id &&
        (t.status === 'downloading' || t.status === 'extracting' || t.status === 'deploying') &&
        t.modName.toLowerCase() === item.name.toLowerCase()
    );
  };

  const isInstalled = (item: OnlineModItem) =>
    installedKeys.has(item.id.toLowerCase()) ||
    installedKeys.has(item.fullName.toLowerCase()) ||
    installedKeys.has(item.name.toLowerCase());

  const refreshSelectedNexusReqs = useCallback(
    async (item: OnlineModItem | null) => {
      if (!item || item.source !== 'nexus' || !item.nexusRequirements?.length) {
        setNexusReqStatuses([]);
        return;
      }
      setLoadingNexusReqs(true);
      try {
        const statuses = await starApi.checkNexusRequirementsStatus(
          game.id,
          item.nexusRequirements
        );
        setNexusReqStatuses(statuses);
      } catch {
        setNexusReqStatuses(
          item.nexusRequirements.map((requirement) => ({ requirement, installed: false }))
        );
      } finally {
        setLoadingNexusReqs(false);
      }
    },
    [game.id]
  );

  useEffect(() => {
    if (selectedItem?.source === 'nexus' && selectedItem.nexusRequirements?.length) {
      void refreshSelectedNexusReqs(selectedItem);
    }
  }, [installedMods.length, selectedItem, refreshSelectedNexusReqs]);

  const missingNexusDownloadableReqs = useMemo(
    () =>
      nexusReqStatuses
        .filter((s) => !s.installed && !s.requirement.external && s.requirement.modId > 0)
        .map((s) => s.requirement),
    [nexusReqStatuses]
  );

  const handleOpenDetail = async (item: OnlineModItem) => {
    setSelectedItem(item);
    setSelectedVersion(item.version);
    setNexusFiles([]);
    setSelectedNexusFileId(undefined);
    setNexusReqStatuses([]);

    if (item.source === 'nexus' && item.nexusDomain && item.nexusModId) {
      setLoadingNexusFiles(true);
      const reqPromise = item.nexusRequirements?.length
        ? refreshSelectedNexusReqs(item)
        : Promise.resolve();
      try {
        const [files] = await Promise.all([
          starApi.getNexusModFiles(item.nexusDomain, item.nexusModId),
          reqPromise,
        ]);
        setNexusFiles(files);
        setSelectedNexusFileId(files[0]?.fileId);
      } catch {
        setNexusFiles([]);
      } finally {
        setLoadingNexusFiles(false);
      }
    }
  };

  const handleDirectUrlInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directUrl.trim()) return;
    setDirectInstalling(true);
    try {
      await onInstallDirectUrl(directUrl.trim(), directName.trim() || undefined);
      setDirectUrl('');
      setDirectName('');
    } finally {
      setDirectInstalling(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 24));

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden relative bg-white">
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Clean Light Source & Search Toolbar */}
        <div className="px-7 py-3.5 border-b border-[#EAECEF] space-y-3 shrink-0 bg-white">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center rounded-full bg-[#F4F4F5] p-1 shrink-0">
              {(
                [
                  { id: 'thunderstore', label: 'Thunderstore' },
                  { id: 'nexus', label: 'Nexus Mods' },
                  { id: 'custom-url', label: '直链 / nxm://' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSource(s.id);
                    setCategory('ALL');
                    setPage(1);
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    source === s.id
                      ? 'bg-white text-[#0D0D0D] shadow-[0_1px_2px_rgba(0,0,0,0.06)] font-semibold'
                      : 'text-[#52525B] hover:text-[#0D0D0D]'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {source !== 'custom-url' && (
              <div className="flex items-center gap-2 flex-1 justify-end flex-wrap min-w-[260px]">
                <div className="relative flex-1 min-w-[160px] max-w-[300px]">
                  <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      source === 'nexus'
                        ? '支持中/英文搜索，或粘贴 Nexus 链接/ID...'
                        : '搜索 Mod 名称、作者...'
                    }
                    className="w-full h-9 pl-9 pr-3.5 rounded-full bg-[#F4F4F5] focus:bg-white border border-transparent focus:border-[#D4D4D8] text-[13px] text-[#0D0D0D] placeholder:text-[#8B8D98] transition-colors"
                  />
                </div>

                <DropdownSelect
                  ariaLabel="排序方式"
                  variant="surface"
                  size="sm"
                  align="right"
                  value={sort}
                  onChange={(val) => {
                    setSort(val as 'downloads' | 'updated' | 'rating');
                    setPage(1);
                  }}
                  options={[
                    { value: 'downloads', label: '最多下载' },
                    { value: 'updated', label: '最近更新' },
                    { value: 'rating', label: source === 'nexus' ? '最多推荐' : '最高评分' },
                  ]}
                />

                {(() => {
                  const cfActive = Boolean(settings.cfPreferredEnabled && settings.cfPreferredIp);
                  const dohActive = Boolean(settings.dohEnabled);
                  const accelActive = cfActive || dohActive;
                  const cfTag = (settings.cfPreferredColo || settings.cfPreferredIp || '')
                    .split('·')[0]
                    .trim();
                  const label =
                    cfActive && dohActive
                      ? `CF · ${cfTag} + DoH`
                      : cfActive
                        ? `CF · ${cfTag}`
                        : dohActive
                          ? 'DoH 加速'
                          : 'CF · DoH';
                  const tooltip = accelActive
                    ? `网络加速已生效：${cfActive ? `Cloudflare 优选 ${settings.cfPreferredIp}` : ''}${
                        cfActive && dohActive ? ' + ' : ''
                      }${dohActive ? 'DoH 加密解析' : ''}（点击前往设置调整）`
                    : '打开 Cloudflare 优选 IP 与 DoH 加密解析设置（改善 Nexus / Thunderstore / 下载 CDN 访问）';
                  return (
                    <button
                      type="button"
                      onClick={onGoSettings}
                      title={tooltip}
                      className={`btn-tactile h-9 px-3 rounded-full text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer border ${
                        accelActive
                          ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857] hover:bg-[#D1FAE5]'
                          : 'bg-white border-[#E4E4E7] text-[#3F3F46] hover:bg-[#F4F4F5] hover:text-[#0D0D0D]'
                      }`}
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })()}

                <button
                  type="button"
                  onClick={toggleAutoTranslate}
                  title={
                    autoTranslate
                      ? '已开启自动中文翻译（点击切换为英文原文）'
                      : '点击开启内置中文翻译（标题、简介、详情）'
                  }
                  className={`btn-tactile h-9 px-3 rounded-full text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer border ${
                    autoTranslate
                      ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white hover:bg-[#27272A]'
                      : 'bg-white border-[#E4E4E7] text-[#3F3F46] hover:bg-[#F4F4F5] hover:text-[#0D0D0D]'
                  }`}
                >
                  {translatingList ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Languages className="w-3.5 h-3.5" />
                  )}
                  <span>{autoTranslate ? '中文翻译' : '翻译中文'}</span>
                </button>

                <button
                  type="button"
                  onClick={loadCatalog}
                  disabled={loading}
                  title="刷新在线列表"
                  className="btn-tactile h-9 w-9 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[#52525B] hover:text-[#0D0D0D] flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            )}
          </div>

          {source === 'thunderstore' && categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => {
                  setCategory('ALL');
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full text-[11.5px] font-semibold shrink-0 cursor-pointer transition-colors ${
                  category === 'ALL'
                    ? 'bg-[#0D0D0D] text-white'
                    : 'bg-[#F4F4F5] text-[#52525B] hover:text-[#0D0D0D] hover:bg-[#E4E4E7]'
                }`}
              >
                全部分类 ({total})
              </button>
              {categories.slice(0, 10).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCategory(cat);
                    setPage(1);
                  }}
                  className={`px-3 py-1 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer transition-colors ${
                    category === cat
                      ? 'bg-[#0D0D0D] text-white font-semibold'
                      : 'bg-[#F4F4F5] text-[#52525B] hover:text-[#0D0D0D] hover:bg-[#E4E4E7]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto px-7 py-5">
          {source === 'custom-url' && (
            <div className="max-w-[660px] space-y-5">
              <form
                onSubmit={handleDirectUrlInstall}
                className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-4"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-white border border-[#E5E7EB] text-[#0D0D0D] flex items-center justify-center shadow-xs">
                    <Link2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">
                      URL 直链 / Nexus nxm:// 链接一键安装
                    </h2>
                    <p className="text-[12.5px] text-[#71717A]">
                      支持粘贴 GitHub Release <span className="font-mono-data text-[#18181B]">.zip</span> 直链，或直接粘贴 Nexus 网页生成的{' '}
                      <span className="font-mono-data text-[#18181B]">nxm://...</span> 链接自动拉取并安装。
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                      下载直链 URL 或 nxm:// 协议链接
                    </label>
                    <input
                      type="text"
                      required
                      value={directUrl}
                      onChange={(e) => setDirectUrl(e.target.value)}
                      placeholder="https://github.com/.../MyMod.zip 或 nxm://starfield/mods/..."
                      className="w-full h-10 px-3.5 rounded-xl bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/45 text-[13px] font-mono-data text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                      自定义显示名称（可选）
                    </label>
                    <input
                      type="text"
                      value={directName}
                      onChange={(e) => setDirectName(e.target.value)}
                      placeholder="留空则自动识别 manifest.json、Nexus 元数据或文件名"
                      className="w-full h-10 px-3.5 rounded-xl bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/45 text-[13px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={directInstalling || !directUrl.trim()}
                  className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {directInstalling ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>{directInstalling ? '正在下载并安装...' : '一键下载并安装'}</span>
                </button>
              </form>
            </div>
          )}

          {source === 'thunderstore' && error === 'NO_TS_COMMUNITY' && (
            <div className="max-w-[600px] mx-auto mt-6 rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-7">
              <h2 className="text-[16px] font-bold text-[#0D0D0D]">
                为「{game.name}」绑定 Thunderstore 社区源
              </h2>
              <p className="mt-1.5 text-[13px] text-[#52525B] leading-relaxed">
                当前游戏尚未关联 Thunderstore 社区标识。你可以直接选择下方热门社区体验实时在线浏览与一键安装，或切换到 Nexus Mods / 直链安装：
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                {POPULAR_TS_COMMUNITIES.map((c) => (
                  <button
                    key={c.slug}
                    type="button"
                    onClick={() => onUpdateGameCommunity(c.slug)}
                    className="btn-tactile px-3.5 py-1.5 rounded-full bg-white hover:bg-[#0D0D0D] hover:text-white border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] cursor-pointer"
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {source === 'nexus' && !settings.nexusApiKey && !error && (
            <div className="mb-4 rounded-2xl bg-[#FAFAFB] border border-[#EAECEF] px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[12px]">
              <div className="flex items-center gap-2 text-[#52525B] min-w-0">
                <KeyRound className="w-3.5 h-3.5 text-[#0D0D0D] shrink-0" />
                <span className="truncate">
                  免密钥直连 Nexus 全库（{resolvedNexusLabel || game.nexusDomain || game.name}）· 如需在 Nexus 内下载，请先配置页面底部的 Personal API Key
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenExternal('https://next.nexusmods.com/settings/api-keys')}
                  className="btn-tactile h-7 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[11.5px] font-medium text-[#2563EB] flex items-center gap-1 cursor-pointer"
                >
                  <span>申请 API Key</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={onGoSettings}
                  className="btn-tactile h-7 px-3 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-[11.5px] font-semibold text-white cursor-pointer"
                >
                  填写 API Key
                </button>
              </div>
            </div>
          )}

          {source === 'nexus' && error === 'NEXUS_NO_GAME_FOUND' && (
            <div className="max-w-[620px] mx-auto mt-6 rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-7 space-y-4">
              <div>
                <h2 className="text-[16px] font-bold text-[#0D0D0D]">
                  Nexus Mods 暂未自动匹配到「{game.name}」
                </h2>
                <p className="mt-1.5 text-[13px] text-[#52525B] leading-relaxed">
                  你可以手动输入 Nexus 域名（即 nexusmods.com/ 后的英文标识，如{' '}
                  <span className="font-mono-data text-[#0D0D0D]">cyberpunk2077</span>），或点击下方热门游戏直接浏览：
                </p>
              </div>
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const d = customNexusDomainInput.trim().toLowerCase();
                  if (d) {
                    onUpdateGameNexusDomain(d);
                    setCustomNexusDomainInput('');
                  }
                }}
              >
                <input
                  type="text"
                  value={customNexusDomainInput}
                  onChange={(e) => setCustomNexusDomainInput(e.target.value)}
                  placeholder="输入 Nexus 游戏域名（如 skyrimspecialedition）..."
                  className="flex-1 h-9 px-3.5 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 font-mono-data text-[12.5px] text-[#0D0D0D]"
                />
                <button
                  type="submit"
                  disabled={!customNexusDomainInput.trim()}
                  className="btn-tactile h-9 px-4 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12.5px] font-semibold cursor-pointer disabled:opacity-40"
                >
                  绑定并浏览
                </button>
              </form>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {POPULAR_NEXUS_DOMAINS.map((c) => (
                  <button
                    key={c.domain}
                    type="button"
                    onClick={() => onUpdateGameNexusDomain(c.domain)}
                    className="btn-tactile px-3 py-1 rounded-full bg-white hover:bg-[#0D0D0D] hover:text-white border border-[#E4E4E7] text-[12px] font-medium text-[#18181B] cursor-pointer"
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && error !== 'NO_TS_COMMUNITY' && error !== 'NEXUS_NO_GAME_FOUND' && (
            <div className="max-w-[560px] mx-auto mt-6 rounded-2xl bg-[#FFF1F2] border border-[#FECDD3] p-5 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-[#E11D48] shrink-0 mt-0.5" />
              <div className="space-y-2">
                <div className="text-[14px] font-semibold text-[#9F1239]">在线目录加载失败</div>
                <p className="text-[12.5px] text-[#BE123C]">{error}</p>
                <button
                  type="button"
                  onClick={loadCatalog}
                  className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-[12px] font-medium text-white cursor-pointer"
                >
                  重试连接
                </button>
              </div>
            </div>
          )}

          {loading && source !== 'custom-url' && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {Array.from({ length: 9 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-2xl bg-[#FAFAFB] border border-[#EAECEF] p-4 animate-pulse space-y-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-xl bg-[#EAECEF]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-4 w-2/3 rounded-full bg-[#EAECEF]" />
                      <div className="h-3 w-1/3 rounded-full bg-[#F0F1F4]" />
                    </div>
                  </div>
                  <div className="h-3 w-full rounded-full bg-[#F0F1F4]" />
                  <div className="h-3 w-4/5 rounded-full bg-[#F0F1F4]" />
                  <div className="pt-2 flex justify-between items-center">
                    <div className="h-3 w-24 rounded-full bg-[#F0F1F4]" />
                    <div className="h-8 w-24 rounded-full bg-[#EAECEF]" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {!loading && !error && source !== 'custom-url' && items.length > 0 && (
            <>
              <div
                className={
                  selectedItem
                    ? 'grid grid-cols-1 lg:grid-cols-2 gap-4'
                    : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4'
                }
              >
                {items.map((item) => {
                  const installed = isInstalled(item);
                  const activeTask = getActiveTaskForItem(item);
                  const isSelected = selectedItem?.id === item.id;
                  const displayName = t(item.name);
                  const hasTranslatedTitle = autoTranslate && displayName !== item.name;
                  const displaySummary = t(item.summary);

                  return (
                    <div
                      key={item.id}
                      onClick={() => handleOpenDetail(item)}
                      className={`group rounded-2xl p-4 border flex flex-col justify-between gap-3.5 cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[#FAFAFB] border-[#0D0D0D]/35 shadow-[0_6px_20px_-10px_rgba(15,23,42,0.14)]'
                          : 'bg-white border-[#EAECEF] hover:border-[#D4D7DD] hover:shadow-[0_8px_24px_-12px_rgba(15,23,42,0.12)]'
                      }`}
                    >
                      <div>
                        <div className="flex items-start gap-3">
                          <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 bg-[#F4F4F5] border border-black/[0.06] flex items-center justify-center">
                            {item.iconUrl ? (
                              <img
                                src={item.iconUrl}
                                alt={item.name}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <span className="text-sm font-bold text-[#18181B]">
                                {item.name.slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <h3
                              className="text-[14.5px] font-bold text-[#0D0D0D] truncate"
                              title={item.name}
                            >
                              {displayName}
                            </h3>
                            {hasTranslatedTitle && (
                              <div
                                className="text-[11px] text-[#9CA3AF] truncate leading-tight"
                                title={item.name}
                              >
                                {item.name}
                              </div>
                            )}
                            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#71717A]">
                              <span className="truncate">{item.author}</span>
                              <span className="text-[#D4D4D8]">·</span>
                              <span className="font-mono-data text-[11px] text-[#52525B]">
                                v{item.version}
                              </span>
                            </div>
                          </div>
                        </div>

                        <p className="mt-3 text-[12.5px] text-[#52525B] line-clamp-2 leading-relaxed min-h-[38px]">
                          {displaySummary}
                        </p>

                        {item.categories.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap gap-1">
                            {item.categories.slice(0, 3).map((cat) => (
                              <span
                                key={cat}
                                className="px-2 py-0.5 rounded-full text-[10.5px] bg-[#F4F4F5] text-[#52525B]"
                              >
                                {t(cat)}
                              </span>
                            ))}
                            {(item.nexusRequirements?.length || item.dependencies.length) > 0 && (
                              <span
                                title={`前置依赖：${(
                                  item.nexusRequirements?.map((r) => r.modName) || item.dependencies
                                ).join('、')}`}
                                className="px-2 py-0.5 rounded-full text-[10.5px] bg-[#EFF6FF] text-[#1D4ED8] font-medium tabular-nums"
                              >
                                {item.nexusRequirements?.length || item.dependencies.length} 前置
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="pt-3 border-t border-[#F0F1F4] flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 text-[11.5px] text-[#71717A] tabular-nums">
                          <span className="flex items-center gap-1" title="总下载量">
                            <TrendingUp className="w-3.5 h-3.5 text-[#9CA3AF]" />
                            {formatDownloads(item.downloads)}
                          </span>
                          <span className="flex items-center gap-1" title="点赞/评分">
                            <Star className="w-3.5 h-3.5 text-[#D97706]" />
                            {formatDownloads(item.rating)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (activeTask) return;
                            onInstallOnlineMod(item, { installDependencies: true });
                          }}
                          disabled={Boolean(activeTask)}
                          className={`btn-tactile h-8 px-3.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 ${
                            activeTask
                              ? 'bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8]'
                              : installed
                                ? 'bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] hover:bg-[#D1FAE5]'
                                : 'bg-[#0D0D0D] hover:bg-[#27272A] text-white'
                          }`}
                        >
                          {activeTask ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span className="tabular-nums">
                                {activeTask.status === 'extracting'
                                  ? '解压中'
                                  : `${activeTask.progress}%`}
                              </span>
                            </>
                          ) : installed ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>已安装</span>
                            </>
                          ) : (
                            <>
                              <Download className="w-3.5 h-3.5" />
                              <span>一键安装</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {totalPages > 1 && (
                <div className="mt-6 flex items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="btn-tactile h-8 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] text-[#3F3F46] disabled:opacity-35 flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>上一页</span>
                  </button>
                  <span className="font-mono-data text-[12px] text-[#71717A]">
                    {page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="btn-tactile h-8 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] text-[#3F3F46] disabled:opacity-35 flex items-center gap-1 cursor-pointer"
                  >
                    <span>下一页</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Right-hand Airy Detail Drawer */}
      {selectedItem && (
        <aside className="animate-drawer-in w-[385px] max-w-[92vw] shrink-0 h-full bg-[#FAFAFB] border-l border-[#EAECEF] flex flex-col overflow-hidden z-20">
          <div className="px-5 py-4 border-b border-[#EAECEF] bg-white flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 bg-[#F4F4F5] border border-black/[0.06] flex items-center justify-center">
                {selectedItem.iconUrl ? (
                  <img
                    src={selectedItem.iconUrl}
                    alt={selectedItem.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-sm font-bold text-[#18181B]">
                    {selectedItem.name.slice(0, 2).toUpperCase()}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <h3
                  className="text-[15.5px] font-bold text-[#0D0D0D] truncate"
                  title={selectedItem.name}
                >
                  {showDetailOriginal ? selectedItem.name : t(selectedItem.name)}
                </h3>
                {!showDetailOriginal && autoTranslate && t(selectedItem.name) !== selectedItem.name && (
                  <div className="text-[11px] text-[#9CA3AF] truncate">{selectedItem.name}</div>
                )}
                <div className="text-[12px] text-[#71717A] truncate">
                  by {selectedItem.author}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedItem(null)}
              aria-label="关闭详情"
              className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            <div className="flex items-center gap-4 text-[12px] text-[#52525B] tabular-nums">
              <span className="flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-[#2563EB]" />
                {formatDownloads(selectedItem.downloads)} 下载
              </span>
              <span className="flex items-center gap-1.5">
                <Star className="w-3.5 h-3.5 text-[#D97706]" />
                {selectedItem.rating} 评分
              </span>
              {selectedItem.fileSize ? (
                <span className="font-mono-data">{formatBytes(selectedItem.fileSize)}</span>
              ) : null}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <h4 className="text-[12px] font-semibold text-[#71717A] flex items-center gap-1.5">
                  <span>模组说明</span>
                  {translatingDetail && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[#71717A]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      翻译中...
                    </span>
                  )}
                </h4>
                {autoTranslate && zhMap[selectedItem.description] && (
                  <button
                    type="button"
                    onClick={() => setShowDetailOriginal((v) => !v)}
                    className="text-[11.5px] font-medium text-[#2563EB] hover:underline cursor-pointer"
                  >
                    {showDetailOriginal ? '显示中文译文' : '查看英文原文'}
                  </button>
                )}
              </div>
              <p className="text-[13px] text-[#3F3F46] leading-relaxed whitespace-pre-line">
                {showDetailOriginal ? selectedItem.description : t(selectedItem.description)}
              </p>
            </div>

            {selectedItem.versions && selectedItem.versions.length > 0 && (
              <div>
                <label className="block text-[12px] font-semibold text-[#71717A] mb-1.5">
                  选择版本
                </label>
                <DropdownSelect
                  ariaLabel="选择版本"
                  variant="surface"
                  size="sm"
                  className="w-full"
                  value={selectedVersion}
                  onChange={setSelectedVersion}
                  options={selectedItem.versions.map((v) => ({
                    value: v.versionNumber,
                    label: `v${v.versionNumber} (${formatBytes(v.fileSize)})`,
                  }))}
                />
              </div>
            )}

            {selectedItem.source === 'nexus' && (
              <div className="space-y-2">
                <h4 className="text-[12px] font-semibold text-[#71717A] flex items-center gap-1.5">
                  <FileArchive className="w-3.5 h-3.5" />
                  <span>Nexus 可下载文件版本</span>
                </h4>
                {loadingNexusFiles ? (
                  <div className="text-[12px] text-[#71717A] flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>正在加载文件列表...</span>
                  </div>
                ) : nexusFiles.length > 0 ? (
                  <div className="space-y-1.5">
                    {nexusFiles.slice(0, 6).map((f) => (
                      <button
                        key={f.fileId}
                        type="button"
                        onClick={() => setSelectedNexusFileId(f.fileId)}
                        className={`w-full text-left rounded-xl p-2.5 border cursor-pointer transition-colors ${
                          selectedNexusFileId === f.fileId
                            ? 'bg-white border-[#0D0D0D] shadow-xs'
                            : 'bg-white border-[#EAECEF] hover:border-[#D4D7DD]'
                        }`}
                      >
                        <div className="text-[12.5px] font-semibold text-[#0D0D0D] truncate">
                          {f.name}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono-data text-[#71717A]">
                          v{f.version} · {formatBytes(f.sizeKb * 1024)} · {f.categoryName}
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12px] text-[#71717A]">
                    点击下方按钮可尝试直接拉取主文件，或前往 Nexus 文件页点击 “Mod Manager Download”。
                  </p>
                )}
              </div>
            )}

            {selectedItem.source === 'nexus' &&
            selectedItem.nexusRequirements &&
            selectedItem.nexusRequirements.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-[12px] font-semibold text-[#71717A] flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5" />
                    <span>前置模组依赖 ({selectedItem.nexusRequirements.length})</span>
                    {loadingNexusReqs && <Loader2 className="w-3 h-3 animate-spin" />}
                  </h4>
                  <label className="flex items-center gap-1.5 text-[11.5px] text-[#3F3F46] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoDeps}
                      onChange={(e) => setAutoDeps(e.target.checked)}
                      className="accent-[#0D0D0D] rounded"
                    />
                    <span>连带下载缺失前置</span>
                  </label>
                </div>

                <div className="space-y-1.5">
                  {(nexusReqStatuses.length > 0
                    ? nexusReqStatuses
                    : selectedItem.nexusRequirements.map(
                        (requirement): NexusRequirementStatus => ({
                          requirement,
                          installed: false,
                        })
                      )
                  ).map((st) => {
                    const req = st.requirement;
                    const reqUrl =
                      req.url ||
                      (req.modId > 0
                        ? `https://www.nexusmods.com/${req.domain}/mods/${req.modId}`
                        : undefined);
                    return (
                      <div
                        key={`${req.domain}_${req.modId}_${req.modName}`}
                        className={`rounded-xl px-3 py-2 border flex items-center justify-between gap-2 ${
                          st.installed
                            ? 'bg-[#F0FDF4]/60 border-[#BBF7D0]'
                            : 'bg-[#FFFBEB]/80 border-[#FDE68A]'
                        }`}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {st.installed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#059669] shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold text-[#0D0D0D] truncate">
                              {req.modName}
                            </div>
                            <div
                              className={`text-[10.5px] truncate ${
                                st.installed ? 'text-[#047857]' : 'text-[#B45309]'
                              }`}
                            >
                              {st.installed
                                ? `已就绪${st.detectedDetail ? ` · ${st.detectedDetail}` : ''}`
                                : req.external || !req.modId
                                  ? '站外前置 · 请打开链接手动安装'
                                  : '缺失前置 · 安装主 Mod 时将连带下载'}
                            </div>
                          </div>
                        </div>

                        {reqUrl && (
                          <button
                            type="button"
                            onClick={() => onOpenExternal(reqUrl)}
                            title={`打开 ${req.modName} 页面`}
                            className="p-1 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-white/80 cursor-pointer shrink-0"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {!loadingNexusReqs && missingNexusDownloadableReqs.length > 0 && (
                  <button
                    type="button"
                    disabled={installingNexusReqs}
                    onClick={async () => {
                      setInstallingNexusReqs(true);
                      try {
                        await onInstallNexusRequirements(
                          missingNexusDownloadableReqs,
                          selectedItem.name
                        );
                        await refreshSelectedNexusReqs(selectedItem);
                      } finally {
                        setInstallingNexusReqs(false);
                      }
                    }}
                    className="btn-tactile w-full h-8.5 rounded-xl bg-[#FFFBEB] hover:bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {installingNexusReqs ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {installingNexusReqs
                        ? '正在拉取缺失前置...'
                        : `单独一键补齐缺失前置 (${missingNexusDownloadableReqs.length})`}
                    </span>
                  </button>
                )}

                {!loadingNexusReqs &&
                  nexusReqStatuses.length > 0 &&
                  nexusReqStatuses.every((s) => s.installed) && (
                    <div className="text-[11px] text-[#047857] flex items-center gap-1.5 px-1">
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>全部前置均已在本地检测到，可直接安装本 Mod</span>
                    </div>
                  )}
              </div>
            ) : selectedItem.dependencies.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="text-[12px] font-semibold text-[#71717A] flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5" />
                    <span>前置依赖 ({selectedItem.dependencies.length})</span>
                  </h4>
                  <label className="flex items-center gap-1.5 text-[12px] text-[#3F3F46] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoDeps}
                      onChange={(e) => setAutoDeps(e.target.checked)}
                      className="accent-[#0D0D0D] rounded"
                    />
                    <span>自动补齐依赖</span>
                  </label>
                </div>
                <div className="space-y-1">
                  {selectedItem.dependencies.map((dep) => (
                    <div
                      key={dep}
                      className="font-mono-data text-[11.5px] px-3 py-1.5 rounded-xl bg-white border border-[#EAECEF] text-[#52525B] truncate"
                    >
                      {dep}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="text-[11.5px] text-[#9CA3AF] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>最近更新：{new Date(selectedItem.updatedAt).toLocaleDateString('zh-CN')}</span>
            </div>
          </div>

          <div className="p-4 border-t border-[#EAECEF] bg-white">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onInstallOnlineMod(selectedItem, {
                    versionNumber: selectedVersion || selectedItem.version,
                    fileId: selectedNexusFileId,
                    installDependencies: autoDeps,
                  })
                }
                disabled={Boolean(getActiveTaskForItem(selectedItem))}
                className="btn-tactile flex-1 h-10 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Download className="w-4 h-4" />
                <span>
                  {isInstalled(selectedItem)
                    ? '重新安装 / 更新'
                    : autoDeps && missingNexusDownloadableReqs.length > 0
                      ? `一键安装（含 ${missingNexusDownloadableReqs.length} 个前置）`
                      : '一键下载并安装'}
                </span>
              </button>
              {selectedItem.packageUrl && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenExternal(
                      selectedItem.source === 'nexus'
                        ? `${selectedItem.packageUrl}?tab=files`
                        : selectedItem.packageUrl!
                    )
                  }
                  title={
                    selectedItem.source === 'nexus'
                      ? '在 Nexus 打开文件页（点击 Mod Manager Download 触发 nxm://）'
                      : '在浏览器打开原网页'
                  }
                  className="btn-tactile h-10 px-3.5 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[12px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {selectedItem.source === 'nexus' && <span>Files</span>}
                </button>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
};
