import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  FileCode,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DeployMethod, EnginePreset, GameConfig, PosterSearchResult } from '@shared/types';
import { ENGINE_PRESETS } from '@shared/types';
import { isElectronEnv, starApi } from '@/lib/api';
import { resolvePosterUrl } from '@/lib/posters';
import { DropdownSelect } from '@/components/DropdownSelect';

interface GameFormModalProps {
  mode: 'add' | 'edit';
  initialGame?: GameConfig;
  canDelete?: boolean;
  onClose: () => void;
  onSave: (data: {
    name: string;
    subtitle: string;
    engine: EnginePreset;
    installPath: string;
    modSubdir: string;
    executablePath: string;
    coverImage: string;
    thumbImage?: string;
    steamAppId?: string;
    deployMethod: DeployMethod;
    thunderstoreCommunity: string;
    nexusDomain: string;
    customFeedUrl: string;
  }) => Promise<void>;
  onDelete?: () => Promise<void>;
}

const steamHero = (id: string) =>
  `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/library_hero.jpg`;
const steamHeader = (id: string) =>
  `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`;

const QUICK_GAME_TEMPLATES: Array<{
  label: string;
  name: string;
  steamAppId: string;
  engine: EnginePreset;
  modSubdir: string;
  executablePath: string;
  thunderstoreCommunity: string;
  nexusDomain: string;
}> = [
  {
    label: '黑神话：悟空',
    name: '黑神话：悟空',
    steamAppId: '2358720',
    engine: 'unreal',
    modSubdir: 'b1/Content/Paks/~mods',
    executablePath: 'b1.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'blackmythwukong',
  },
  {
    label: 'Cyberpunk 2077',
    name: 'Cyberpunk 2077',
    steamAppId: '1091500',
    engine: 'universal',
    modSubdir: 'archive/pc/mod',
    executablePath: 'bin/x64/Cyberpunk2077.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'cyberpunk2077',
  },
  {
    label: '幻兽帕鲁',
    name: 'Palworld',
    steamAppId: '1623730',
    engine: 'unreal',
    modSubdir: 'Pal/Content/Paks/~mods',
    executablePath: 'Palworld.exe',
    thunderstoreCommunity: 'palworld',
    nexusDomain: 'palworld',
  },
  {
    label: '艾尔登法环',
    name: 'ELDEN RING',
    steamAppId: '1245620',
    engine: 'universal',
    modSubdir: 'Game/mods',
    executablePath: 'Game/eldenring.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'eldenring',
  },
  {
    label: '博德之门 3',
    name: "Baldur's Gate 3",
    steamAppId: '1086940',
    engine: 'universal',
    modSubdir: 'Mods',
    executablePath: 'bin/bg3.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'baldursgate3',
  },
  {
    label: '星露谷物语',
    name: 'Stardew Valley',
    steamAppId: '413150',
    engine: 'universal',
    modSubdir: 'Mods',
    executablePath: 'StardewModdingAPI.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'stardewvalley',
  },
  {
    label: 'Risk of Rain 2',
    name: 'Risk of Rain 2',
    steamAppId: '632360',
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    executablePath: 'Risk of Rain 2.exe',
    thunderstoreCommunity: 'riskofrain2',
    nexusDomain: 'riskofrain2',
  },
  {
    label: '上古卷轴 5',
    name: 'The Elder Scrolls V: Skyrim Special Edition',
    steamAppId: '489830',
    engine: 'bethesda',
    modSubdir: 'Data',
    executablePath: 'SkyrimSE.exe',
    thunderstoreCommunity: '',
    nexusDomain: 'skyrimspecialedition',
  },
];

function getParentDirectory(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const idx = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  return idx > 0 ? normalized.slice(0, idx) : '';
}

export const GameFormModal: React.FC<GameFormModalProps> = ({
  mode,
  initialGame,
  canDelete,
  onClose,
  onSave,
  onDelete,
}) => {
  const [name, setName] = useState(initialGame?.name ?? '');
  const [subtitle, setSubtitle] = useState(initialGame?.subtitle ?? '');
  const [engine, setEngine] = useState<EnginePreset>(initialGame?.engine ?? 'bepinex');
  const [installPath, setInstallPath] = useState(initialGame?.installPath ?? '');
  const [modSubdir, setModSubdir] = useState(
    initialGame?.modSubdir ?? ENGINE_PRESETS.bepinex.defaultSubdir
  );
  const [executablePath, setExecutablePath] = useState(initialGame?.executablePath ?? '');
  const [steamAppId, setSteamAppId] = useState(initialGame?.steamAppId ?? '');
  const [coverImage, setCoverImage] = useState(
    initialGame?.coverImage ?? steamHero('1966720')
  );
  const [thumbImage, setThumbImage] = useState(
    initialGame?.thumbImage ?? initialGame?.coverImage ?? steamHeader('1966720')
  );
  const [deployMethod, setDeployMethod] = useState<DeployMethod>(
    initialGame?.deployMethod ?? 'hardlink'
  );
  const [thunderstoreCommunity, setThunderstoreCommunity] = useState(
    initialGame?.thunderstoreCommunity ?? ''
  );
  const [nexusDomain, setNexusDomain] = useState(initialGame?.nexusDomain ?? '');
  const [customFeedUrl, setCustomFeedUrl] = useState(initialGame?.customFeedUrl ?? '');
  const [saving, setSaving] = useState(false);

  const [pickingDir, setPickingDir] = useState(false);
  const [pickingExe, setPickingExe] = useState(false);
  const [inspectHint, setInspectHint] = useState<string | null>(null);

  const [posterQuery, setPosterQuery] = useState(initialGame?.name ?? '');
  const [searchingPosters, setSearchingPosters] = useState(false);
  const [posterResults, setPosterResults] = useState<PosterSearchResult[]>([]);
  const [posterSearchMsg, setPosterSearchMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const inElectron = isElectronEnv();

  const applyTemplate = (tpl: (typeof QUICK_GAME_TEMPLATES)[number]) => {
    setName(tpl.name);
    setPosterQuery(tpl.name);
    setSteamAppId(tpl.steamAppId);
    setEngine(tpl.engine);
    setModSubdir(tpl.modSubdir);
    setExecutablePath(tpl.executablePath);
    setThunderstoreCommunity(tpl.thunderstoreCommunity);
    setNexusDomain(tpl.nexusDomain);
    setCoverImage(steamHero(tpl.steamAppId));
    setThumbImage(steamHeader(tpl.steamAppId));
    setPosterResults([]);
  };

  const applyFolderInspection = async (dir: string, overrideExe?: string) => {
    try {
      const info = await starApi.inspectGameFolder(dir);
      if (info.name && (mode === 'add' || !name.trim())) {
        setName(info.name);
        setPosterQuery(info.name);
      }
      if (overrideExe) {
        setExecutablePath(overrideExe);
      } else if (info.executablePath) {
        setExecutablePath(info.executablePath);
      }
      if (info.engine) setEngine(info.engine);
      if (info.modSubdir !== undefined) setModSubdir(info.modSubdir);
      if (info.coverImage) {
        setSteamAppId(info.steamAppId || '');
        setCoverImage(info.coverImage);
        setThumbImage(info.thumbImage || info.coverImage);
      } else if (info.steamAppId) {
        setSteamAppId(info.steamAppId);
      }
      if (info.thunderstoreCommunity) setThunderstoreCommunity(info.thunderstoreCommunity);
      if (info.nexusDomain) setNexusDomain(info.nexusDomain);

      const detectedParts: string[] = [];
      if (overrideExe || info.executablePath) detectedParts.push('启动程序');
      if (info.engine) detectedParts.push(ENGINE_PRESETS[info.engine]?.label ?? info.engine);
      if (info.coverImage || info.steamAppId) detectedParts.push('官方海报');
      setInspectHint(
        detectedParts.length > 0
          ? `已自动识别：${detectedParts.join(' · ')}`
          : '已绑定文件夹，可直接选择 .exe 或手动微调'
      );
    } catch {
      setInspectHint('已绑定游戏文件夹');
    }
  };

  const handleSearchPosters = async () => {
    const q = (posterQuery || name).trim();
    if (!q) {
      setPosterSearchMsg('请先输入游戏名称（中文、英文或 Steam AppID 均可）');
      return;
    }
    setSearchingPosters(true);
    setPosterSearchMsg('正在检索 Steam / SteamGridDB 官方高清海报...');
    try {
      const list = await starApi.searchOfficialPosters(q);
      setPosterResults(list);
      if (list[0]) {
        setSteamAppId(list[0].steamAppId || '');
        setCoverImage(list[0].coverImage);
        setThumbImage(list[0].thumbImage);
        setPosterSearchMsg(`已匹配到 ${list.length} 张官方海报，点击下方缩略图可自由切换`);
      } else {
        setPosterSearchMsg(
          `暂未找到「${q}」的官方海报，可尝试英文原名、Steam AppID，或点击右上角「上传本地图片」`
        );
      }
    } catch {
      setPosterSearchMsg('搜索官方海报时网络异常，请重试或上传本地图片');
    } finally {
      setSearchingPosters(false);
    }
  };

  const handlePickLocalPoster = async () => {
    if (inElectron) {
      const files = await starApi.pickFiles({
        title: '选择自定义游戏海报 / 背景图',
        filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
        multi: false,
      });
      if (files[0]) {
        const dataUrl = await starApi.readLocalPosterImage(files[0]);
        setCoverImage(dataUrl);
        setThumbImage(dataUrl);
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleBrowserFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCoverImage(reader.result);
        setThumbImage(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleEngineChange = (next: EnginePreset) => {
    setEngine(next);
    setModSubdir(ENGINE_PRESETS[next].defaultSubdir);
  };

  const handlePickGameDir = async () => {
    setPickingDir(true);
    try {
      const dir = await starApi.pickDirectory(
        '选择游戏安装根目录',
        installPath.trim() || undefined
      );
      if (dir) {
        setInstallPath(dir);
        await applyFolderInspection(dir);
      }
    } finally {
      setPickingDir(false);
    }
  };

  const handlePickExe = async () => {
    setPickingExe(true);
    try {
      const files = await starApi.pickFiles({
        title: '选择游戏主程序 (.exe / .bat)',
        filters: [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd'] }],
        multi: false,
        initialPath: installPath.trim() || undefined,
      });
      if (files[0]) {
        const pickedExe = files[0];
        setExecutablePath(pickedExe);
        if (!installPath.trim()) {
          const parentDir = getParentDirectory(pickedExe);
          if (parentDir) {
            setInstallPath(parentDir);
            await applyFolderInspection(parentDir, pickedExe);
          }
        }
      }
    } finally {
      setPickingExe(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        subtitle: subtitle.trim(),
        engine,
        installPath: installPath.trim(),
        modSubdir: modSubdir.trim(),
        executablePath: executablePath.trim(),
        coverImage,
        thumbImage,
        steamAppId: steamAppId.trim() || undefined,
        deployMethod,
        thunderstoreCommunity: thunderstoreCommunity.trim(),
        nexusDomain: nexusDomain.trim(),
        customFeedUrl: customFeedUrl.trim(),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[3px] flex items-center justify-center p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="animate-panel-pop w-full max-w-[680px] max-h-[88vh] rounded-3xl bg-white border border-[#EAECEF] shadow-[0_24px_64px_-16px_rgba(15,23,42,0.22)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[#EAECEF] flex items-center justify-between">
          <h2 className="text-[16px] font-bold text-[#0D0D0D]">
            {mode === 'add' ? '添加本地游戏' : `游戏配置 · ${initialGame?.name}`}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Primary Local Folder & EXE Picker Section */}
          <div className="rounded-2xl bg-[#FAFAFB] border border-[#EAECEF] p-4 space-y-3.5">
            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                游戏安装文件夹
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={installPath}
                  onChange={(e) => setInstallPath(e.target.value)}
                  placeholder="点击右侧「选择文件夹」自动识别目录与主程序..."
                  className="flex-1 h-9 px-3.5 rounded-xl bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 font-mono-data text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                />
                <button
                  type="button"
                  onClick={handlePickGameDir}
                  disabled={pickingDir}
                  className="btn-tactile h-9 px-3.5 rounded-xl bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-55"
                >
                  {pickingDir ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="w-3.5 h-3.5" />
                  )}
                  <span>{pickingDir ? '选择中...' : '选择文件夹'}</span>
                </button>
              </div>
              {inspectHint && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[#059669]">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{inspectHint}</span>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                游戏启动程序（.exe）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={executablePath}
                  onChange={(e) => setExecutablePath(e.target.value)}
                  placeholder="点击右侧「选择 .exe」定位主程序文件..."
                  className="flex-1 h-9 px-3.5 rounded-xl bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 font-mono-data text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                />
                <button
                  type="button"
                  onClick={handlePickExe}
                  disabled={pickingExe}
                  className="btn-tactile h-9 px-3.5 rounded-xl bg-white hover:bg-[#F4F4F5] border border-[#D4D7DD] text-[#0D0D0D] text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-55"
                >
                  {pickingExe ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileCode className="w-3.5 h-3.5 text-[#52525B]" />
                  )}
                  <span>{pickingExe ? '选择中...' : '选择 .exe'}</span>
                </button>
              </div>
            </div>
          </div>

          {mode === 'add' && (
            <div>
              <div className="text-[12px] font-semibold text-[#71717A] mb-2">
                或套用热门游戏预设：
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_GAME_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="btn-tactile px-3 py-1 rounded-full bg-[#F4F4F5] hover:bg-[#0D0D0D] hover:text-white text-[12px] font-medium text-[#3F3F46] cursor-pointer"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Official Game Poster Preview & Matcher */}
          <div className="rounded-2xl bg-[#FAFAFB] border border-[#EAECEF] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[#0D0D0D] flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-[#52525B]" />
                <span>游戏官方海报</span>
              </span>
              <button
                type="button"
                onClick={handlePickLocalPoster}
                className="btn-tactile h-7 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[11.5px] font-medium text-[#18181B] flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                <span>上传本地图片</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleBrowserFileChange}
              />
            </div>

            <div className="relative h-[120px] rounded-xl overflow-hidden border border-black/[0.08] bg-[#18181B]">
              <img
                key={resolvePosterUrl(coverImage, steamAppId, 'hero')}
                src={resolvePosterUrl(coverImage, steamAppId, 'hero')}
                alt={name || '游戏海报预览'}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  const img = e.currentTarget;
                  if (!img.dataset.fallback && thumbImage && thumbImage !== coverImage) {
                    img.dataset.fallback = '1';
                    img.src = resolvePosterUrl(thumbImage, steamAppId, 'header');
                  }
                }}
                className="w-full h-full object-cover object-center"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(90deg, rgba(15,23,42,0.72) 0%, rgba(15,23,42,0.18) 55%, transparent 100%)',
                }}
              />
              <div className="absolute bottom-2.5 left-3.5">
                <div className="text-[15px] font-bold text-white drop-shadow">
                  {name || '未命名游戏'}
                </div>
                {steamAppId && (
                  <div className="text-[11px] font-mono-data text-white/80">
                    Steam AppID: {steamAppId}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={posterQuery}
                  onChange={(e) => setPosterQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSearchPosters();
                    }
                  }}
                  placeholder="输入中/英文游戏名或 Steam AppID 自动拉取官方海报..."
                  className="w-full h-8 pl-8 pr-3 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                />
              </div>
              <button
                type="button"
                onClick={handleSearchPosters}
                disabled={searchingPosters}
                className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {searchingPosters ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                <span>匹配官方海报</span>
              </button>
            </div>

            {posterSearchMsg && (
              <div className="text-[11.5px] text-[#52525B] px-1">{posterSearchMsg}</div>
            )}

            {posterResults.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                {posterResults.map((p, idx) => {
                  const selected = coverImage === p.coverImage;
                  return (
                    <button
                      key={`${p.steamAppId || 'sgdb'}-${idx}-${p.coverImage}`}
                      type="button"
                      onClick={() => {
                        setSteamAppId(p.steamAppId || '');
                        setCoverImage(p.coverImage);
                        setThumbImage(p.thumbImage);
                      }}
                      className={`group rounded-xl overflow-hidden border text-left cursor-pointer transition-colors ${
                        selected
                          ? 'border-[#0D0D0D] ring-2 ring-[#0D0D0D]/20'
                          : 'border-[#E4E4E7] hover:border-[#A1A1AA]'
                      }`}
                    >
                      <div className="h-14 bg-[#E5E7EB] overflow-hidden">
                        <img
                          src={resolvePosterUrl(p.thumbImage, p.steamAppId, 'header')}
                          alt={p.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="px-2 py-1 bg-white text-[10.5px] font-medium text-[#18181B] truncate">
                        {p.title}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                游戏名称 *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!posterQuery) setPosterQuery(e.target.value);
                }}
                placeholder="例如：黑神话：悟空"
                className="w-full h-9 px-3.5 rounded-xl bg-[#FAFAFB] focus:bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 text-[13px] text-[#0D0D0D]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                引擎与智能安装规则
              </label>
              <DropdownSelect
                ariaLabel="引擎与智能安装规则"
                size="sm"
                className="w-full"
                value={engine}
                onChange={(val) => handleEngineChange(val as EnginePreset)}
                options={Object.entries(ENGINE_PRESETS).map(([key, info]) => ({
                  value: key,
                  label: info.label,
                }))}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                Mod 目标子目录（相对于根目录）
              </label>
              <input
                type="text"
                value={modSubdir}
                onChange={(e) => setModSubdir(e.target.value)}
                placeholder="例如 BepInEx/plugins 或留空"
                className="w-full h-9 px-3.5 rounded-xl bg-[#FAFAFB] focus:bg-white border border-[#E4E4E7] font-mono-data text-[12px] text-[#0D0D0D]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                部署模式
              </label>
              <DropdownSelect
                ariaLabel="部署模式"
                size="sm"
                className="w-full"
                value={deployMethod}
                onChange={(val) => setDeployMethod(val as DeployMethod)}
                options={[
                  { value: 'hardlink', label: '硬链接（推荐）' },
                  { value: 'symlink', label: '符号链接' },
                  { value: 'copy', label: '安全备份复制' },
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                Thunderstore 社区 ID
              </label>
              <input
                type="text"
                value={thunderstoreCommunity}
                onChange={(e) => setThunderstoreCommunity(e.target.value)}
                placeholder="如 lethal-company"
                className="w-full h-9 px-3 rounded-xl bg-[#FAFAFB] focus:bg-white border border-[#E4E4E7] font-mono-data text-[12px] text-[#0D0D0D]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                Nexus Mods 域名
              </label>
              <input
                type="text"
                value={nexusDomain}
                onChange={(e) => setNexusDomain(e.target.value)}
                placeholder="如 starfield"
                className="w-full h-9 px-3 rounded-xl bg-[#FAFAFB] focus:bg-white border border-[#E4E4E7] font-mono-data text-[12px] text-[#0D0D0D]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
              自定义 JSON 模组源 URL（可选）
            </label>
            <input
              type="url"
              value={customFeedUrl}
              onChange={(e) => setCustomFeedUrl(e.target.value)}
              placeholder="https://example.com/mods-catalog.json"
              className="w-full h-9 px-3.5 rounded-xl bg-[#FAFAFB] focus:bg-white border border-[#E4E4E7] font-mono-data text-[12px] text-[#0D0D0D]"
            />
          </div>

          <div className="pt-3 border-t border-[#EAECEF] flex items-center justify-between gap-3">
            {mode === 'edit' && canDelete && onDelete ? (
              <button
                type="button"
                onClick={async () => {
                  await onDelete();
                  onClose();
                }}
                className="btn-tactile h-9 px-3.5 rounded-full bg-[#FFF1F2] hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#BE123C] text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>移除游戏</span>
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="btn-tactile h-9 px-4 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[13px] font-medium text-[#3F3F46] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving || !name.trim()}
                className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] cursor-pointer disabled:opacity-50"
              >
                {saving ? '保存中...' : mode === 'add' ? '添加到游戏库' : '保存配置'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
