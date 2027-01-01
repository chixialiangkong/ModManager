import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  ArrowUp,
  ArrowDown,
  FolderOpen,
  Trash2,
  AlertTriangle,
  ExternalLink,
  X,
  FileCode2,
  Compass,
  Upload,
  PackageOpen,
  Cpu,
  RefreshCw,
  ArrowUpCircle,
  Loader2,
  Wrench,
  FolderInput,
  Sparkles,
  Check,
  CheckSquare,
  FileText,
} from 'lucide-react';
import type {
  ConflictEntry,
  DependencyIssue,
  FrameworkStatusItem,
  GameConfig,
  InstalledMod,
  ModUpdateInfo,
} from '@shared/types';
import { ENGINE_PRESETS } from '@shared/types';
import { toast } from 'sonner';
import {
  formatBytes,
  getModConflictSummary,
  resolveModFileTargetPath,
} from '@shared/conflicts';

interface InstalledModsViewProps {
  game: GameConfig;
  mods: InstalledMod[];
  conflicts: ConflictEntry[];
  dependencyIssues: DependencyIssue[];
  frameworks: FrameworkStatusItem[];
  updates: ModUpdateInfo[];
  isCheckingUpdates: boolean;
  installingFrameworkId: string | null;
  isResolvingDeps: boolean;
  updatingModId: string | null;
  onToggleMod: (modId: string) => void;
  onRemoveMod: (modId: string) => void;
  onRemoveModsBatch: (modIds: string[]) => Promise<void>;
  onMoveOrder: (modId: string, direction: 'up' | 'down') => void;
  onOpenModFolder: (modId: string) => void;
  onOpenExternal: (url: string) => void;
  onImportLocal: () => void;
  onGoDiscover: () => void;
  onInstallFramework: (frameworkId: string) => void;
  onResolveDependencies: () => void;
  onCheckUpdates: () => void;
  onUpdateMod: (update: ModUpdateInfo) => void;
  onUpdateAllMods: () => void;
  onSetModTargetSubdir: (modId: string, targetSubdir: string | null) => Promise<void>;
  onRefreshDescription: (
    modId: string
  ) => Promise<{ found: boolean; description: string; sourceFile?: string }>;
}

type FilterMode = 'all' | 'enabled' | 'disabled' | 'conflicts' | 'updates';

export const InstalledModsView: React.FC<InstalledModsViewProps> = ({
  game,
  mods,
  conflicts,
  dependencyIssues,
  frameworks,
  updates,
  isCheckingUpdates,
  installingFrameworkId,
  isResolvingDeps,
  updatingModId,
  onToggleMod,
  onRemoveMod,
  onRemoveModsBatch,
  onMoveOrder,
  onOpenModFolder,
  onOpenExternal,
  onImportLocal,
  onGoDiscover,
  onInstallFramework,
  onResolveDependencies,
  onCheckUpdates,
  onUpdateMod,
  onUpdateAllMods,
  onSetModTargetSubdir,
  onRefreshDescription,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [selectedModId, setSelectedModId] = useState<string | null>(null);
  const [customSubdirInput, setCustomSubdirInput] = useState('');
  const [savingTargetDir, setSavingTargetDir] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [refreshingDescription, setRefreshingDescription] = useState(false);
  const autoDescriptionTriedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setConfirmDeleteId(null);
    setBatchMode(false);
    setBatchSelectedIds(new Set());
  }, [game.id]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = setTimeout(() => setConfirmDeleteId(null), 3500);
    return () => clearTimeout(t);
  }, [confirmDeleteId]);

  const toggleBatchSelect = (modId: string) => {
    setBatchSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(modId)) next.delete(modId);
      else next.add(modId);
      return next;
    });
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(batchSelectedIds);
    if (ids.length === 0) return;
    setBatchDeleting(true);
    try {
      await onRemoveModsBatch(ids);
      if (selectedModId && batchSelectedIds.has(selectedModId)) {
        setSelectedModId(null);
      }
      setBatchSelectedIds(new Set());
      setBatchMode(false);
    } finally {
      setBatchDeleting(false);
    }
  };

  const activeProfile =
    game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];
  const enabledSet = useMemo(
    () => new Set(activeProfile?.enabledModIds ?? []),
    [activeProfile]
  );

  const updateMap = useMemo(() => {
    const map = new Map<string, ModUpdateInfo>();
    for (const u of updates) map.set(u.modId, u);
    return map;
  }, [updates]);

  const depIssuesByMod = useMemo(() => {
    const map = new Map<string, DependencyIssue[]>();
    for (const issue of dependencyIssues) {
      const list = map.get(issue.modId) ?? [];
      list.push(issue);
      map.set(issue.modId, list);
    }
    return map;
  }, [dependencyIssues]);

  const orderedMods = useMemo(() => {
    const orderIdx = new Map<string, number>();
    (activeProfile?.loadOrder ?? []).forEach((id, i) => orderIdx.set(id, i));
    return [...mods].sort((a, b) => {
      const ia = orderIdx.has(a.id) ? orderIdx.get(a.id)! : 9999;
      const ib = orderIdx.has(b.id) ? orderIdx.get(b.id)! : 9999;
      return ia - ib;
    });
  }, [mods, activeProfile]);

  const filteredMods = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedMods.filter((mod) => {
      const isEnabled = enabledSet.has(mod.id);
      const conflictInfo = getModConflictSummary(mod.id, conflicts);
      if (filter === 'enabled' && !isEnabled) return false;
      if (filter === 'disabled' && isEnabled) return false;
      if (filter === 'conflicts' && conflictInfo.total === 0) return false;
      if (filter === 'updates' && !updateMap.has(mod.id)) return false;
      if (!q) return true;
      return (
        mod.name.toLowerCase().includes(q) ||
        mod.author.toLowerCase().includes(q) ||
        mod.description.toLowerCase().includes(q) ||
        mod.categories.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [orderedMods, enabledSet, conflicts, updateMap, filter, search]);

  const selectedMod = useMemo(
    () => mods.find((m) => m.id === selectedModId) ?? null,
    [mods, selectedModId]
  );

  useEffect(() => {
    if (selectedMod) {
      setCustomSubdirInput(selectedMod.targetSubdirOverride ?? '');
    }
  }, [selectedMod?.id, selectedMod?.targetSubdirOverride]);

  // 说明文件里带「怎么装 / 怎么卸 / 更新日志」这类噪音小节时，也自动重读成精简摘要
  const DESCRIPTION_NOISE_RE =
    /【(怎么装|怎么卸|安装|卸载|删除|更新日志|更新内容|和上一版|改动|前置|依赖|注意)/;

  const descriptionLooksGeneric = (mod: InstalledMod): boolean => {
    const text = (mod.description || '').trim();
    return (
      !text ||
      text.startsWith('从本地压缩包或目录导入') ||
      text === '暂无简介' ||
      DESCRIPTION_NOISE_RE.test(text)
    );
  };

  // 老版本导入的 Mod 没有记录简介：打开详情面板时自动从 说明.txt / README 补读一次
  useEffect(() => {
    if (!selectedMod) return;
    if (!descriptionLooksGeneric(selectedMod)) return;
    if (autoDescriptionTriedRef.current.has(selectedMod.id)) return;
    autoDescriptionTriedRef.current.add(selectedMod.id);
    let cancelled = false;
    onRefreshDescription(selectedMod.id)
      .then((res) => {
        if (!cancelled && res.found) toast.success('已自动读取 Mod 说明');
      })
      .catch(() => {
        // 没有说明文件或读取失败时静默
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMod?.id]);

  const handleRefreshDescription = async () => {
    if (!selectedMod) return;
    setRefreshingDescription(true);
    try {
      const res = await onRefreshDescription(selectedMod.id);
      if (res.found) {
        toast.success('已更新 Mod 说明', {
          description: res.sourceFile ? `来源：${res.sourceFile}` : undefined,
        });
      } else {
        toast.info('该 Mod 文件夹里没有找到 说明.txt / 简介.txt / README.md');
      }
    } catch (err) {
      toast.error(`读取说明失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRefreshingDescription(false);
    }
  };

  const selectedModConflicts = useMemo(() => {
    if (!selectedMod) return [];
    return conflicts.filter((c) => c.modIds.includes(selectedMod.id));
  }, [selectedMod, conflicts]);

  const modNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of mods) map.set(m.id, m.name);
    return map;
  }, [mods]);

  const enginePreset = ENGINE_PRESETS[game.engine] ?? ENGINE_PRESETS.universal;

  const handleApplyTargetSubdir = async (modId: string, nextVal: string | null) => {
    setSavingTargetDir(true);
    try {
      await onSetModTargetSubdir(modId, nextVal);
    } finally {
      setSavingTargetDir(false);
    }
  };

  // Only surface frameworks that still require installation + missing dependency alerts
  const renderFrameworkAndDepsStrip = () => {
    const pendingFrameworks = frameworks.filter((fw) => !fw.installed);
    const missingDepsCount = dependencyIssues.length;
    if (pendingFrameworks.length === 0 && missingDepsCount === 0) return null;

    return (
      <div className="px-7 pt-4 pb-1 space-y-2.5 shrink-0">
        {pendingFrameworks.length > 0 && (
          <div className="flex flex-wrap gap-2.5">
            {pendingFrameworks.map((fw) => {
              const busy = installingFrameworkId === fw.id;
              return (
                <div
                  key={fw.id}
                  className="flex-1 min-w-[280px] rounded-2xl px-4 py-3 border bg-[#FFFBEB] border-[#FDE68A] flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-[#FEF3C7] text-[#B45309]">
                      <Cpu className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-[#0D0D0D] truncate">
                          {fw.name}
                        </span>
                        <span className="text-[10.5px] px-2 py-0.5 rounded-full font-semibold shrink-0 bg-[#FEF3C7] text-[#92400E]">
                          缺少框架
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[#71717A] truncate" title={fw.description}>
                        目标位置：{fw.targetHint} · {fw.subtitle}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (fw.canAutoInstall) {
                        onInstallFramework(fw.id);
                      } else if (fw.guideUrl) {
                        onOpenExternal(fw.guideUrl);
                      }
                    }}
                    className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-55"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : fw.canAutoInstall ? (
                      <Wrench className="w-3.5 h-3.5" />
                    ) : (
                      <ExternalLink className="w-3.5 h-3.5" />
                    )}
                    <span>{busy ? '安装中...' : fw.installLabel}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {missingDepsCount > 0 && (
          <div className="rounded-2xl px-4 py-3 bg-[#FFFBEB] border border-[#FDE68A] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
              <div className="text-[12.5px] text-[#92400E] min-w-0">
                <span className="font-semibold">
                  检测到 {missingDepsCount} 项前置依赖缺失、未启用或版本过低：
                </span>
                <span className="font-mono-data text-[#B45309] ml-1.5">
                  {dependencyIssues
                    .slice(0, 3)
                    .map((d) =>
                      d.status === 'outdated' && d.requiredVersion
                        ? `${d.depFullName} (需 v${d.requiredVersion})`
                        : d.depFullName
                    )
                    .join('、')}
                  {missingDepsCount > 3 ? ` 等` : ''}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={isResolvingDeps}
              onClick={onResolveDependencies}
              className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-55"
            >
              {isResolvingDeps ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{isResolvingDeps ? '补齐中...' : '一键自动补齐前置'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  if (mods.length === 0) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-y-auto bg-white">
        {renderFrameworkAndDepsStrip()}
        <div className="flex-1 px-7 py-8 flex items-center justify-center">
          <div className="max-w-[540px] w-full rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-9 text-center">
            <div className="w-12 h-12 rounded-2xl bg-white border border-[#E5E7EB] text-[#0D0D0D] shadow-xs flex items-center justify-center mx-auto">
              <PackageOpen className="w-5 h-5" />
            </div>
            <h2 className="mt-4 text-[18px] font-bold text-[#0D0D0D]">
              {game.name} 还没有安装任何 Mod
            </h2>
            <p className="mt-2 text-[13.5px] text-[#52525B] leading-relaxed">
              将本地 <span className="font-mono-data text-[#0D0D0D]">.zip</span> 压缩包或 Mod
              文件夹直接拖入窗口，或前往在线模组库一键搜索下载并自动部署。
            </p>

            <div className="mt-6 flex items-center justify-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={onGoDiscover}
                className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 cursor-pointer"
              >
                <Compass className="w-4 h-4" />
                <span>浏览在线模组库</span>
              </button>

              <button
                type="button"
                onClick={onImportLocal}
                className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[#18181B] font-medium text-[13px] flex items-center gap-2 cursor-pointer"
              >
                <Upload className="w-4 h-4 text-[#52525B]" />
                <span>导入本地压缩包</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden relative bg-white">
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {renderFrameworkAndDepsStrip()}

        {/* Simplified Mod Toolbar: Search + Status Filter + Update Check */}
        <div className="px-7 py-3 border-b border-[#EAECEF] flex items-center justify-between gap-3 flex-wrap shrink-0 bg-white">
          <div className="flex items-center gap-2.5 flex-1 min-w-[220px]">
            <div className="relative flex-1 min-w-[180px] max-w-[280px]">
              <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索已安装 Mod..."
                className="w-full h-9 pl-9 pr-3.5 rounded-full bg-[#F4F4F5] focus:bg-white border border-transparent focus:border-[#D4D4D8] text-[13px] text-[#0D0D0D] placeholder:text-[#8B8D98] transition-colors"
              />
            </div>

            <div className="flex items-center rounded-full bg-[#F4F4F5] p-1 shrink-0">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'enabled', label: '已启用' },
                  { id: 'disabled', label: '已禁用' },
                  { id: 'conflicts', label: '有冲突' },
                  ...(updates.length > 0
                    ? [{ id: 'updates' as const, label: `可更新 (${updates.length})` }]
                    : []),
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1 rounded-full text-[12px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    filter === tab.id
                      ? 'bg-white text-[#0D0D0D] shadow-[0_1px_2px_rgba(0,0,0,0.06)] font-semibold'
                      : 'text-[#52525B] hover:text-[#0D0D0D]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {batchMode && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const allSelected =
                      filteredMods.length > 0 &&
                      filteredMods.every((m) => batchSelectedIds.has(m.id));
                    if (allSelected) {
                      setBatchSelectedIds(new Set());
                    } else {
                      setBatchSelectedIds(new Set(filteredMods.map((m) => m.id)));
                    }
                  }}
                  className="btn-tactile h-8 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#3F3F46] cursor-pointer"
                >
                  {filteredMods.length > 0 && filteredMods.every((m) => batchSelectedIds.has(m.id))
                    ? '取消全选'
                    : '全选当前'}
                </button>
                <button
                  type="button"
                  onClick={handleBatchDelete}
                  disabled={batchSelectedIds.size === 0 || batchDeleting}
                  className="btn-tactile h-8 px-3 rounded-full bg-[#E11D48] hover:bg-[#BE123C] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                >
                  {batchDeleting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>一键卸载 ({batchSelectedIds.size})</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setBatchMode((v) => !v);
                setBatchSelectedIds(new Set());
                setConfirmDeleteId(null);
              }}
              className={`btn-tactile h-8 px-3 rounded-full border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer ${
                batchMode
                  ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white'
                  : 'bg-white hover:bg-[#F4F4F5] border-[#E4E4E7] text-[#3F3F46] hover:text-[#0D0D0D]'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{batchMode ? '退出批量' : '批量卸载'}</span>
            </button>

            <button
              type="button"
              onClick={onCheckUpdates}
              disabled={isCheckingUpdates}
              className="btn-tactile h-8 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#3F3F46] hover:text-[#0D0D0D] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdates ? 'animate-spin' : ''}`} />
              <span>{isCheckingUpdates ? '检查中...' : '检查更新'}</span>
            </button>

            {updates.length > 0 && (
              <button
                type="button"
                onClick={onUpdateAllMods}
                disabled={Boolean(updatingModId)}
                className="btn-tactile h-8 px-3 rounded-full bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] text-[#1D4ED8] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>一键更新 ({updates.length})</span>
              </button>
            )}
          </div>
        </div>

        {/* Clean Streamlined Mod Rows */}
        <div className="flex-1 overflow-y-auto px-7 py-4">
          {filteredMods.length === 0 ? (
            <div className="py-16 text-center text-[13.5px] text-[#71717A]">
              没有匹配当前筛选条件的 Mod
            </div>
          ) : (
            <div className="space-y-2">
              {filteredMods.map((mod, idx) => {
                const enabled = enabledSet.has(mod.id);
                const conflict = getModConflictSummary(mod.id, conflicts);
                const modUpdate = updateMap.get(mod.id);
                const modDepsIssues = depIssuesByMod.get(mod.id) ?? [];
                const isSelected = selectedModId === mod.id;
                const isUpdating = updatingModId === mod.id;

                return (
                  <div
                    key={mod.id}
                    onClick={() => (batchMode ? toggleBatchSelect(mod.id) : setSelectedModId(mod.id))}
                    className={`group rounded-2xl px-4 py-3 flex items-center gap-3.5 border transition-colors cursor-pointer ${
                      batchMode && batchSelectedIds.has(mod.id)
                        ? 'bg-[#FFF1F2] border-[#FECDD3]'
                        : isSelected
                          ? 'bg-[#F7F7F8] border-[#0D0D0D]/30 shadow-[0_2px_10px_-4px_rgba(15,23,42,0.08)]'
                          : enabled
                            ? 'bg-white border-[#EAECEF] hover:bg-[#FAFAFB] hover:border-[#D4D7DD]'
                            : 'bg-[#FAFAFB] border-[#F0F1F4] opacity-75 hover:opacity-100 hover:border-[#E4E4E7]'
                    }`}
                  >
                    {batchMode ? (
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                          batchSelectedIds.has(mod.id)
                            ? 'bg-[#E11D48] border-[#E11D48] text-white'
                            : 'bg-white border-[#D4D4D8]'
                        }`}
                      >
                        {batchSelectedIds.has(mod.id) && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                    ) : (
                      /* Crisp Switch */
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={enabled ? `禁用 ${mod.name}` : `启用 ${mod.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleMod(mod.id);
                        }}
                        className={`relative w-10 h-[22px] rounded-full shrink-0 transition-colors cursor-pointer ${
                          enabled ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                            enabled ? 'translate-x-[21px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </button>
                    )}

                    {/* Mod Icon */}
                    <div className="w-10 h-10 rounded-xl overflow-hidden shrink-0 bg-[#F4F4F5] border border-black/[0.06] flex items-center justify-center">
                      {mod.iconUrl ? (
                        <img src={mod.iconUrl} alt={mod.name} className="w-full h-full object-cover" />
                      ) : (
                        <span className="text-[12.5px] font-bold text-[#18181B]">
                          {mod.name.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>

                    {/* Essential Info Only */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-semibold text-[#0D0D0D] truncate">
                          {mod.name}
                        </span>
                        <span className="font-mono-data text-[11px] px-2 py-0.5 rounded-full bg-[#F4F4F5] text-[#52525B]">
                          v{mod.version}
                        </span>
                        {mod.isFramework && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#0D0D0D] text-white font-semibold">
                            核心框架
                          </span>
                        )}
                        {mod.autoRouteNote &&
                          (mod.targetSubdirOverride === undefined ||
                            mod.targetSubdirOverride === null) && (
                            <span
                              className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#047857] font-medium"
                              title={mod.autoRouteNote}
                            >
                              {mod.autoRouteNote}
                            </span>
                          )}
                        {mod.targetSubdirOverride !== undefined &&
                          mod.targetSubdirOverride !== null && (
                            <span
                              className="font-mono-data text-[10.5px] px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8]"
                              title="已指定独立部署目录"
                            >
                              → /{mod.targetSubdirOverride || '根目录'}
                            </span>
                          )}
                        {modUpdate && (
                          <button
                            type="button"
                            disabled={isUpdating}
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateMod(modUpdate);
                            }}
                            className="btn-tactile inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] text-[#1D4ED8] font-semibold cursor-pointer"
                          >
                            {isUpdating ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ArrowUpCircle className="w-3 h-3" />
                            )}
                            <span>升级 v{modUpdate.latestVersion}</span>
                          </button>
                        )}
                        {modDepsIssues.length > 0 && (
                          <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[#FFF1F2] text-[#BE123C] font-medium">
                            缺 {modDepsIssues.length} 前置
                          </span>
                        )}
                        {conflict.total > 0 && (
                          <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] font-medium">
                            <AlertTriangle className="w-3 h-3" />
                            <span>
                              {conflict.overwritten > 0
                                ? `${conflict.overwritten} 处被覆盖`
                                : `${conflict.winning} 处覆盖生效`}
                            </span>
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[12px] text-[#71717A] truncate">
                        <span>{mod.author}</span>
                        <span className="text-[#D4D4D8]">·</span>
                        <span className="truncate">{mod.description}</span>
                      </div>
                    </div>

                    {/* Row actions: hover reorder/folder + ALWAYS-VISIBLE one-click uninstall */}
                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-150">
                        <button
                          type="button"
                          onClick={() => onMoveOrder(mod.id, 'up')}
                          disabled={idx === 0}
                          title="上移（降低覆盖优先级）"
                          className="p-1.5 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.06] disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onMoveOrder(mod.id, 'down')}
                          disabled={idx === filteredMods.length - 1}
                          title="下移（提高覆盖优先级）"
                          className="p-1.5 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.06] disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenModFolder(mod.id)}
                          title="打开 Mod 暂存目录"
                          className="p-1.5 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.06] cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {!batchMode && (
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmDeleteId === mod.id) {
                              setConfirmDeleteId(null);
                              if (selectedModId === mod.id) setSelectedModId(null);
                              onRemoveMod(mod.id);
                            } else {
                              setConfirmDeleteId(mod.id);
                            }
                          }}
                          title="一键彻底卸载（同时清理游戏目录中已部署的文件并恢复原版备份）"
                          className={`btn-tactile h-7 px-2.5 rounded-full text-[11.5px] font-medium flex items-center gap-1 cursor-pointer border transition-colors ${
                            confirmDeleteId === mod.id
                              ? 'bg-[#E11D48] border-[#E11D48] text-white font-semibold'
                              : 'bg-white border-[#EAECEF] text-[#71717A] hover:text-[#E11D48] hover:border-[#FECDD3] hover:bg-[#FFF1F2]'
                          }`}
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>{confirmDeleteId === mod.id ? '确认卸载' : '卸载'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right-hand Airy Light Mod Inspector Drawer */}
      {selectedMod && (
        <aside className="animate-drawer-in w-[385px] max-w-[92vw] shrink-0 h-full bg-[#FAFAFB] border-l border-[#EAECEF] flex flex-col overflow-hidden z-20">
          <div className="px-5 py-4 border-b border-[#EAECEF] bg-white flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 bg-[#F4F4F5] border border-black/[0.06] flex items-center justify-center">
                {selectedMod.iconUrl ? (
                  <img
                    src={selectedMod.iconUrl}
                    alt={selectedMod.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-sm font-bold text-[#18181B]">
                    {selectedMod.name.slice(0, 2).toUpperCase()}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-[15px] font-bold text-[#0D0D0D] truncate">
                  {selectedMod.name}
                </h3>
                <div className="text-[12px] text-[#71717A] flex items-center gap-1.5">
                  <span className="truncate">{selectedMod.author}</span>
                  <span>·</span>
                  <span className="font-mono-data">v{selectedMod.version}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedModId(null)}
              aria-label="关闭详情面板"
              className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <h4 className="text-[12px] font-semibold text-[#71717A]">简介</h4>
                <button
                  type="button"
                  onClick={handleRefreshDescription}
                  disabled={refreshingDescription}
                  title="从 Mod 文件夹里的 说明.txt / 简介.txt / README.md 重新读取"
                  className="text-[11px] text-[#2563EB] hover:underline font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {refreshingDescription ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <FileText className="w-3 h-3" />
                  )}
                  <span>{refreshingDescription ? '读取中...' : '读取说明文件'}</span>
                </button>
              </div>
              <p className="text-[13px] text-[#3F3F46] leading-relaxed whitespace-pre-wrap break-words">
                {selectedMod.description}
              </p>
            </div>

            {/* Per-Mod Custom Target Directory Control */}
            <div className="rounded-2xl p-4 bg-white border border-[#EAECEF] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[12.5px] font-semibold text-[#0D0D0D] flex items-center gap-1.5">
                  <FolderInput className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>部署目标目录（可选 · 默认自动识别）</span>
                </h4>
                {selectedMod.targetSubdirOverride !== undefined &&
                  selectedMod.targetSubdirOverride !== null && (
                    <button
                      type="button"
                      disabled={savingTargetDir}
                      onClick={() => handleApplyTargetSubdir(selectedMod.id, null)}
                      className="text-[11px] text-[#2563EB] hover:underline font-medium cursor-pointer"
                    >
                      恢复自动识别
                    </button>
                  )}
              </div>

              {(() => {
                const autoTarget = selectedMod.autoBaseSubdir ?? '';
                const isAuto =
                  selectedMod.targetSubdirOverride === undefined ||
                  selectedMod.targetSubdirOverride === null;
                const effective = isAuto ? autoTarget : selectedMod.targetSubdirOverride ?? '';
                return (
                  <div
                    className={`rounded-xl px-2.5 py-1.5 text-[11.5px] leading-relaxed border ${
                      isAuto
                        ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                        : 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Check className="w-3 h-3 shrink-0" />
                      <span>
                        {isAuto ? '已自动归位，无需手动设置：' : '当前手动指定：'}
                      </span>
                      <span className="font-mono-data font-semibold break-all">
                        {effective ? `${effective}/` : '游戏根目录 (/)'}
                      </span>
                    </div>
                    {selectedMod.autoRouteNote && (
                      <div className="mt-0.5 text-[10.5px] opacity-80 break-words">
                        {selectedMod.autoRouteNote}
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="flex flex-wrap gap-1.5">
                {enginePreset.quickTargetDirs.map((preset) => {
                  const norm = (v?: string | null) =>
                    (v ?? '').split('\\').join('/').replace(/^\/+|\/+$/g, '').toLowerCase();
                  const autoBase = norm(selectedMod.autoBaseSubdir);
                  const presetDir = norm(preset.subdir);
                  const isOverridden =
                    selectedMod.targetSubdirOverride !== undefined &&
                    selectedMod.targetSubdirOverride !== null;
                  const isCurrent = isOverridden && norm(selectedMod.targetSubdirOverride) === presetDir;
                  const isAutoTarget = !isOverridden && presetDir === autoBase;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={savingTargetDir}
                      title={
                        presetDir === autoBase
                          ? '与自动识别结果一致，保持自动即可'
                          : `强制改为 ${preset.subdir || '游戏根目录'}`
                      }
                      onClick={() =>
                        handleApplyTargetSubdir(
                          selectedMod.id,
                          presetDir === autoBase ? null : preset.subdir
                        )
                      }
                      className={`btn-tactile px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer border ${
                        isCurrent
                          ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white'
                          : isAutoTarget
                            ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                            : 'bg-[#F4F4F5] border-transparent text-[#52525B] hover:text-[#0D0D0D] hover:bg-[#E4E4E7]'
                      }`}
                    >
                      {preset.label}
                      {isAutoTarget ? ' · 自动' : ''}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 pt-0.5">
                <input
                  type="text"
                  value={customSubdirInput}
                  onChange={(e) => setCustomSubdirInput(e.target.value)}
                  placeholder="自定义子目录（留空 = 游戏根目录；自动识别时无需填写）"
                  className="flex-1 h-8 px-3 rounded-xl bg-[#F4F4F5] focus:bg-white border border-transparent focus:border-[#D4D4D8] font-mono-data text-[11.5px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                />
                <button
                  type="button"
                  disabled={savingTargetDir}
                  onClick={() =>
                    handleApplyTargetSubdir(selectedMod.id, customSubdirInput.trim())
                  }
                  className="btn-tactile h-8 px-3 rounded-xl bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11.5px] font-semibold cursor-pointer shrink-0"
                >
                  应用
                </button>
              </div>
            </div>

            {selectedMod.dependencies.length > 0 && (
              <div>
                <h4 className="text-[12px] font-semibold text-[#71717A] mb-2">
                  声明前置依赖 ({selectedMod.dependencies.length})
                </h4>
                <div className="space-y-1.5">
                  {selectedMod.dependencies.map((dep) => {
                    const issue = (depIssuesByMod.get(selectedMod.id) ?? []).find(
                      (i) => i.depString === dep
                    );
                    return (
                      <div
                        key={dep}
                        className={`font-mono-data text-[11px] px-3 py-1.5 rounded-xl border flex items-center justify-between gap-2 ${
                          issue
                            ? 'bg-[#FFF1F2] border-[#FECDD3] text-[#BE123C]'
                            : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                        }`}
                      >
                        <span className="truncate">{dep}</span>
                        <span className="shrink-0 font-sans text-[10.5px] font-semibold">
                          {issue ? (issue.status === 'outdated' ? '版本过低' : issue.status === 'disabled' ? '未启用' : '缺失') : '已满足'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedModConflicts.length > 0 && (
              <div className="rounded-2xl p-3.5 bg-[#FFFBEB] border border-[#FDE68A]">
                <h4 className="text-[12.5px] font-semibold text-[#92400E] flex items-center gap-1.5 mb-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#D97706]" />
                  <span>检测到 {selectedModConflicts.length} 个文件覆盖冲突</span>
                </h4>
                <div className="space-y-1.5">
                  {selectedModConflicts.map((c) => {
                    const wins = c.winnerModId === selectedMod.id;
                    return (
                      <div key={c.filePath} className="text-[11.5px]">
                        <div className="font-mono-data text-[#92400E] font-medium truncate" title={c.filePath}>
                          {c.filePath}
                        </div>
                        <div className="text-[#B45309] mt-0.5">
                          {wins
                            ? '当前此 Mod 优先级更高（生效）'
                            : `将被「${modNameMap.get(c.winnerModId) ?? '其他 Mod'}」覆盖`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <h4 className="text-[12px] font-semibold text-[#71717A] mb-2">
                实际部署落盘路径预览 ({selectedMod.files.length} · {formatBytes(selectedMod.sizeBytes)})
              </h4>
              <div className="rounded-2xl bg-white border border-[#EAECEF] p-3 max-h-[220px] overflow-y-auto space-y-1">
                {selectedMod.files.slice(0, 80).map((file) => {
                  const targetPath = resolveModFileTargetPath(selectedMod, file);
                  return (
                    <div
                      key={file}
                      className="flex items-center gap-2 text-[11.5px] font-mono-data text-[#52525B] py-0.5"
                      title={targetPath}
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-[#9CA3AF] shrink-0" />
                      <span className="truncate">{targetPath}</span>
                    </div>
                  );
                })}
                {selectedMod.files.length > 80 && (
                  <div className="text-[11px] text-[#9CA3AF] pt-1 pl-5">
                    ... 还有 {selectedMod.files.length - 80} 个文件
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="p-4 border-t border-[#EAECEF] bg-white flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenModFolder(selectedMod.id)}
              className="btn-tactile flex-1 h-9 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[12.5px] font-semibold text-[#18181B] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>打开目录</span>
            </button>
            {selectedMod.sourceUrl && (
              <button
                type="button"
                onClick={() => onOpenExternal(selectedMod.sourceUrl!)}
                className="btn-tactile h-9 px-3 rounded-full bg-white border border-[#E4E4E7] hover:bg-[#F4F4F5] text-[12.5px] font-medium text-[#18181B] flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>主页</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (confirmDeleteId === selectedMod.id) {
                  const idToDel = selectedMod.id;
                  setConfirmDeleteId(null);
                  setSelectedModId(null);
                  onRemoveMod(idToDel);
                } else {
                  setConfirmDeleteId(selectedMod.id);
                }
              }}
              className={`btn-tactile h-9 px-3.5 rounded-full text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer border transition-colors ${
                confirmDeleteId === selectedMod.id
                  ? 'bg-[#E11D48] border-[#E11D48] text-white'
                  : 'bg-[#FFF1F2] border-[#FECDD3] text-[#E11D48] hover:bg-[#FFE4E6]'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmDeleteId === selectedMod.id ? '点此确认卸载' : '彻底卸载'}</span>
            </button>
          </div>
        </aside>
      )}
    </div>
  );
};
