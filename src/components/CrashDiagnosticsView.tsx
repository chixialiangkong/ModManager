import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  FileSearch,
  FlaskConical,
  GitBranch,
  Loader2,
  Play,
  PowerOff,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Upload,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  BisectSession,
  CrashLogAnalysis,
  DiscoveredCrashLog,
  GameConfig,
  InstalledMod,
  PreflightCheckItem,
  PreflightReport,
  ProcessCrashAlert,
} from '@shared/types';
import { formatBytes } from '@shared/conflicts';
import { starApi } from '@/lib/api';

interface CrashDiagnosticsViewProps {
  game: GameConfig;
  mods: InstalledMod[];
  lastCrashAlert: ProcessCrashAlert | null;
  onClearCrashAlert: () => void;
  onDeployGame: () => Promise<void>;
  onLaunchGame: () => Promise<void>;
  onInstallFramework: (frameworkId: string) => Promise<void>;
  onResolveDependencies: () => Promise<void>;
  onCreateSandbox: () => Promise<void>;
  onEditGame: () => void;
  onJumpConflicts: () => void;
  onDisableSuspectMod: (modId: string) => Promise<void>;
  onOpenExternal: (url: string) => void;
  onStateMutated: () => Promise<void>;
  onNotify: (type: 'success' | 'info' | 'error', msg: string, desc?: string) => void;
}

type DiagSubTab = 'preflight' | 'logs' | 'bisect';

const CATEGORY_LABELS: Record<PreflightCheckItem['category'], string> = {
  game: '游戏目录与主程序',
  environment: 'Windows 系统运行库',
  framework: '核心框架与加载器',
  mods: '模组完整性与依赖',
};

const LOG_FORMAT_LABELS: Record<CrashLogAnalysis['logFormat'], string> = {
  bepinex: 'BepInEx',
  unity: 'Unity',
  unreal: 'Unreal',
  bethesda: 'Bethesda',
  reframework: 'REFramework',
  smapi: 'SMAPI',
  winevent: '系统事件',
  generic: '通用日志',
};

export const CrashDiagnosticsView: React.FC<CrashDiagnosticsViewProps> = ({
  game,
  mods,
  lastCrashAlert,
  onClearCrashAlert,
  onDeployGame,
  onLaunchGame,
  onInstallFramework,
  onResolveDependencies,
  onCreateSandbox,
  onEditGame,
  onJumpConflicts,
  onDisableSuspectMod,
  onOpenExternal,
  onStateMutated,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<DiagSubTab>('preflight');
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);

  const [discoveredLogs, setDiscoveredLogs] = useState<DiscoveredCrashLog[]>([]);
  const [scanningLogs, setScanningLogs] = useState(false);
  const [analysis, setAnalysis] = useState<CrashLogAnalysis | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  const [bisect, setBisect] = useState<BisectSession | null>(null);
  const [bisectBusy, setBisectBusy] = useState(false);

  const modMap = useMemo(() => new Map(mods.map((m) => [m.id, m])), [mods]);
  const activeProfile =
    game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];
  const enabledSet = useMemo(
    () => new Set(activeProfile?.enabledModIds ?? []),
    [activeProfile]
  );

  const loadPreflight = useCallback(async () => {
    setCheckingPreflight(true);
    try {
      const report = await starApi.runPreflightCheck(game.id);
      setPreflight(report);
    } catch (err) {
      onNotify('error', `体检失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCheckingPreflight(false);
    }
  }, [game.id, onNotify]);

  const loadLogs = useCallback(
    async (autoAnalyzeLatest = false) => {
      setScanningLogs(true);
      try {
        const list = await starApi.discoverCrashLogs(game.id);
        setDiscoveredLogs(list);
        if (autoAnalyzeLatest && list.length > 0) {
          setAnalyzing(true);
          setPasteMode(false);
          try {
            const res = await starApi.analyzeCrashLogFile(game.id, list[0].filePath);
            setAnalysis(res);
          } catch (err) {
            onNotify('error', `解析日志失败：${err instanceof Error ? err.message : String(err)}`);
          } finally {
            setAnalyzing(false);
          }
        }
      } catch (err) {
        onNotify('error', `扫描崩溃日志失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setScanningLogs(false);
      }
    },
    [game.id, onNotify]
  );

  const loadBisect = useCallback(async () => {
    try {
      const session = await starApi.getBisectSession(game.id);
      setBisect(session);
    } catch {
      setBisect(null);
    }
  }, [game.id]);

  useEffect(() => {
    setAnalysis(null);
  }, [game.id]);

  useEffect(() => {
    loadPreflight();
    loadLogs();
    loadBisect();
  }, [game.id, game.installPath, game.hasPendingChanges, mods.length, loadPreflight, loadLogs, loadBisect]);

  const handlePreflightFix = async (item: PreflightCheckItem) => {
    switch (item.fixAction) {
      case 'deploy':
        await onDeployGame();
        await loadPreflight();
        break;
      case 'resolve-deps':
        await onResolveDependencies();
        await loadPreflight();
        break;
      case 'install-framework':
        if (item.fixPayload) {
          await onInstallFramework(item.fixPayload);
          await loadPreflight();
        }
        break;
      case 'create-sandbox':
        await onCreateSandbox();
        await loadPreflight();
        break;
      case 'edit-game':
        onEditGame();
        break;
      case 'open-conflicts':
        onJumpConflicts();
        break;
      case 'open-vcredist':
        onOpenExternal('https://learn.microsoft.com/zh-cn/cpp/windows/latest-supported-vc-redist');
        break;
    }
  };

  const handleAnalyzeFile = async (filePath: string) => {
    setAnalyzing(true);
    setPasteMode(false);
    try {
      const res = await starApi.analyzeCrashLogFile(game.id, filePath);
      setAnalysis(res);
    } catch (err) {
      onNotify('error', `解析日志失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePickLogFile = async () => {
    try {
      const files = await starApi.pickFiles({
        title: '选择游戏崩溃日志或加载器日志文件',
        filters: [
          { name: '日志文件', extensions: ['log', 'txt', 'xml', 'runtime-xml', 'rpt', 'crash', 'json', 'md'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        multi: false,
      });
      if (files[0]) await handleAnalyzeFile(files[0]);
    } catch (err) {
      onNotify('error', `打开日志失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAnalyzePasted = async () => {
    if (!pastedText.trim()) return;
    setAnalyzing(true);
    try {
      const res = await starApi.analyzeCrashLogText(game.id, pastedText, '手动粘贴日志');
      setAnalysis(res);
      setPasteMode(false);
    } catch (err) {
      onNotify('error', `分析失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleGenerateSampleLog = async () => {
    setAnalyzing(true);
    setPasteMode(false);
    try {
      const res = await starApi.generateSampleCrashLog(game.id);
      setAnalysis(res);
      await loadLogs();
      await onStateMutated();
      onNotify('success', '已生成模拟崩溃日志并完成自动归因分析');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleStartBisect = async () => {
    setBisectBusy(true);
    try {
      const session = await starApi.startBisectSession(game.id);
      setBisect(session);
      await onStateMutated();
      onNotify(
        'info',
        `已开始第 1 轮 50/50 排查`,
        `已自动启用前半 ${session.testingHalfIds.length} 个 Mod 并部署，请启动游戏测试。`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBisectBusy(false);
    }
  };

  const handleStepBisect = async (outcome: 'crashed' | 'healthy') => {
    setBisectBusy(true);
    try {
      const next = await starApi.stepBisectSession(game.id, outcome);
      setBisect(next);
      await onStateMutated();
      if (next.status === 'found' && next.culpritModId) {
        const mod = modMap.get(next.culpritModId);
        onNotify('success', `已锁定疑似崩溃 Mod：${mod?.name ?? next.culpritModId}`);
      } else if (next.status === 'testing') {
        onNotify(
          'info',
          `进入第 ${next.round} 轮排查`,
          `剩余嫌疑池 ${next.suspectPoolIds.length} 个，已部署本轮 A 组（${next.testingHalfIds.length} 个）。`
        );
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBisectBusy(false);
    }
  };

  const handleFinishBisect = async (action: 'disable-culprit' | 'restore-all') => {
    setBisectBusy(true);
    try {
      await starApi.finishBisectSession(game.id, action);
      setBisect(null);
      await onStateMutated();
      await loadPreflight();
      onNotify(
        'success',
        action === 'disable-culprit'
          ? '已禁用崩溃 Mod 并恢复其余全部 Mod'
          : '已中止排查并恢复原始启用状态'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBisectBusy(false);
    }
  };

  const bisectCandidatesCount = useMemo(
    () =>
      (activeProfile?.enabledModIds ?? []).filter(
        (id) => modMap.has(id) && !modMap.get(id)?.isFramework
      ).length,
    [activeProfile, modMap]
  );

  const lockedFrameworksCount = useMemo(
    () =>
      (activeProfile?.enabledModIds ?? []).filter((id) => modMap.get(id)?.isFramework).length,
    [activeProfile, modMap]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-white">
      {/* Sub-navigation toolbar */}
      <div className="px-7 py-3.5 border-b border-[#EAECEF] flex items-center justify-between gap-3 flex-wrap shrink-0 bg-white">
        <div className="flex items-center rounded-full bg-[#F4F4F5] p-1">
          {(
            [
              {
                id: 'preflight',
                label: '启动前环境体检',
                icon: ShieldCheck,
                badge: preflight && preflight.failCount > 0 ? `${preflight.failCount} 项阻断` : undefined,
                badgeTone: 'danger',
              },
              {
                id: 'logs',
                label: '崩溃日志自动分析',
                icon: FileSearch,
                badge: discoveredLogs.length > 0 ? String(discoveredLogs.length) : undefined,
                badgeTone: 'default',
              },
              {
                id: 'bisect',
                label: '50/50 二分法查坏 Mod',
                icon: GitBranch,
                badge: bisect ? `第 ${bisect.round} 轮` : undefined,
                badgeTone: 'accent',
              },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setSubTab(t.id);
                  if (t.id === 'logs' && !analysis && !pasteMode) {
                    void loadLogs(true);
                  }
                }}
                className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-[#0D0D0D] shadow-[0_1px_2px_rgba(0,0,0,0.06)] font-semibold'
                    : 'text-[#52525B] hover:text-[#0D0D0D]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10.5px] font-semibold tabular-nums ${
                      t.badgeTone === 'danger'
                        ? 'bg-[#FFF1F2] text-[#BE123C]'
                        : t.badgeTone === 'accent'
                          ? 'bg-[#0D0D0D] text-white'
                          : 'bg-black/[0.06] text-[#52525B]'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="text-[11.5px] text-[#9CA3AF] hidden xl:block">
          CLASSIC 体检 · Phostwood / SMAPI 规则归因 · 50/50 二分排查
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-7 py-5 space-y-5">
        {lastCrashAlert && lastCrashAlert.gameId === game.id && (
          <div className="rounded-2xl bg-[#FFF1F2] border border-[#FECDD3] p-5 flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <ShieldAlert className="w-5 h-5 text-[#E11D48] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[14.5px] font-bold text-[#881337]">
                    捕获到进程闪退：{lastCrashAlert.title}
                  </span>
                  <span className="font-mono-data text-[11px] px-2 py-0.5 rounded-full bg-white text-[#BE123C] border border-[#FECDD3]">
                    {lastCrashAlert.hexCode}
                  </span>
                  <span className="text-[11.5px] text-[#BE123C] tabular-nums">
                    运行 {(lastCrashAlert.durationMs / 1000).toFixed(1)}s 后退出
                  </span>
                </div>
                <p className="text-[12.5px] text-[#9F1239]">{lastCrashAlert.explanation}</p>
                <p className="text-[12px] text-[#BE123C]">{lastCrashAlert.suggestion}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSubTab('logs');
                  void loadLogs(true);
                }}
                className="btn-tactile h-8 px-3.5 rounded-full bg-[#E11D48] hover:bg-[#BE123C] text-white text-[12px] font-semibold cursor-pointer"
              >
                扫描崩溃日志
              </button>
              <button
                type="button"
                onClick={onClearCrashAlert}
                className="btn-tactile h-8 px-3 rounded-full bg-white border border-[#FECDD3] text-[12px] text-[#9F1239] cursor-pointer"
              >
                忽略
              </button>
            </div>
          </div>
        )}

        {/* TAB 1: PREFLIGHT */}
        {subTab === 'preflight' && (
          <div className="max-w-[960px] space-y-4">
            <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-5 flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-4">
                <div
                  className={`w-14 h-14 rounded-2xl border flex flex-col items-center justify-center shrink-0 ${
                    !preflight || preflight.failCount > 0
                      ? 'bg-[#FFF1F2] border-[#FECDD3] text-[#BE123C]'
                      : preflight.warnCount > 0
                        ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309]'
                        : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                  }`}
                >
                  <span className="font-mono-data text-[20px] font-extrabold leading-none">
                    {preflight?.score ?? '--'}
                  </span>
                  <span className="text-[10px] mt-0.5 font-medium">健康分</span>
                </div>

                <div>
                  <h2 className="text-[16px] font-bold text-[#0D0D0D]">
                    {game.name} 启动环境与完整性体检
                  </h2>
                  {preflight && (
                    <div className="mt-1 flex items-center gap-3 text-[12.5px] tabular-nums">
                      <span className="text-[#059669] font-medium">通过 {preflight.passCount}</span>
                      <span className="text-[#D4D4D8]">·</span>
                      <span className={preflight.warnCount > 0 ? 'text-[#D97706] font-medium' : 'text-[#71717A]'}>
                        警告 {preflight.warnCount}
                      </span>
                      <span className="text-[#D4D4D8]">·</span>
                      <span className={preflight.failCount > 0 ? 'text-[#E11D48] font-semibold' : 'text-[#71717A]'}>
                        阻断项 {preflight.failCount}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={loadPreflight}
                disabled={checkingPreflight}
                className="btn-tactile h-9 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-semibold text-[#18181B] flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingPreflight ? 'animate-spin' : ''}`} />
                <span>重新体检</span>
              </button>
            </div>

            {preflight && (
              <div className="space-y-2">
                {preflight.items.map((item) => (
                  <div
                    key={item.id}
                    className={`rounded-2xl px-4 py-3.5 border flex items-start justify-between gap-4 ${
                      item.status === 'fail'
                        ? 'bg-[#FFF1F2]/60 border-[#FECDD3]'
                        : item.status === 'warn'
                          ? 'bg-[#FFFBEB]/70 border-[#FDE68A]'
                          : 'bg-white border-[#EAECEF]'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      {item.status === 'pass' && (
                        <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0 mt-0.5" />
                      )}
                      {item.status === 'warn' && (
                        <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                      )}
                      {item.status === 'fail' && (
                        <XCircle className="w-4 h-4 text-[#E11D48] shrink-0 mt-0.5" />
                      )}

                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13.5px] font-semibold text-[#0D0D0D]">
                            {item.title}
                          </span>
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#F4F4F5] text-[#52525B]">
                            {CATEGORY_LABELS[item.category]}
                          </span>
                        </div>
                        <div className="text-[12px] text-[#52525B] break-all">{item.detail}</div>
                        {item.recommendation && (
                          <div className="text-[12px] text-[#18181B] font-medium pt-0.5">
                            修复建议：{item.recommendation}
                          </div>
                        )}
                      </div>
                    </div>

                    {item.fixAction && (
                      <button
                        type="button"
                        onClick={() => handlePreflightFix(item)}
                        className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>
                          {item.fixAction === 'deploy'
                            ? '部署修复'
                            : item.fixAction === 'resolve-deps'
                              ? '补齐前置'
                              : item.fixAction === 'install-framework'
                                ? '安装框架'
                                : item.fixAction === 'create-sandbox'
                                  ? '创建沙盒'
                                  : item.fixAction === 'open-vcredist'
                                    ? '下载运行库'
                                    : item.fixAction === 'open-conflicts'
                                      ? '查看冲突'
                                      : '去配置'}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: CRASH LOGS */}
        {subTab === 'logs' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-4 rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] overflow-hidden">
              <div className="px-4 py-3.5 border-b border-[#EAECEF] flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-bold text-[#0D0D0D]">自动发现的日志</h2>
                <button
                  type="button"
                  onClick={() => void loadLogs(false)}
                  disabled={scanningLogs}
                  className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.05] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningLogs ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div className="p-3 space-y-2 border-b border-[#EAECEF]">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handlePickLogFile}
                    className="btn-tactile h-8 px-2.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#18181B] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>打开日志</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasteMode((v) => !v)}
                    className={`btn-tactile h-8 px-2.5 rounded-full text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer border ${
                      pasteMode
                        ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white'
                        : 'bg-white border-[#E4E4E7] hover:bg-[#F4F4F5] text-[#18181B]'
                    }`}
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>粘贴文本</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleGenerateSampleLog}
                  disabled={analyzing}
                  className="btn-tactile w-full h-8 px-3 rounded-full bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>生成模拟崩溃日志体验分析</span>
                </button>
              </div>

              <div className="p-2.5 max-h-[380px] overflow-y-auto space-y-1.5">
                {discoveredLogs.length === 0 ? (
                  <div className="py-8 px-3 text-center text-[12.5px] text-[#71717A] leading-relaxed">
                    未在游戏目录、AppData 或系统崩溃事件中扫描到日志（支持 SMAPI、BepInEx、Unity、Unreal、SKSE/F4SE/SFSE、2077 及 Windows 崩溃事件）。
                  </div>
                ) : (
                  discoveredLogs.map((log) => {
                    const selected = analysis?.filePath === log.filePath;
                    return (
                      <button
                        key={log.filePath}
                        type="button"
                        onClick={() => handleAnalyzeFile(log.filePath)}
                        className={`btn-tactile w-full text-left rounded-2xl p-3 border cursor-pointer ${
                          selected
                            ? 'bg-white border-[#0D0D0D]/40 shadow-xs'
                            : 'bg-white/70 border-[#EAECEF] hover:bg-white hover:border-[#D4D7DD]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-data text-[12.5px] font-semibold text-[#0D0D0D] truncate">
                            {log.fileName}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#F4F4F5] text-[#52525B] shrink-0">
                            {LOG_FORMAT_LABELS[log.logFormat]}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-[#71717A]">
                          <span className="truncate">{log.relativeLocation}</span>
                          <span className="font-mono-data shrink-0 ml-2">
                            {formatBytes(log.sizeBytes)}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="lg:col-span-8 space-y-4">
              {pasteMode && (
                <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-5 space-y-3">
                  <h3 className="text-[14.5px] font-bold text-[#0D0D0D]">
                    粘贴崩溃日志 / 异常堆栈文本
                  </h3>
                  <textarea
                    rows={8}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder="将 BepInEx LogOutput.log、Unity Player.log、Unreal Fatal Error 或 CrashLogger 报错内容粘贴到这里..."
                    className="w-full rounded-2xl bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 p-3.5 font-mono-data text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPasteMode(false)}
                      className="btn-tactile h-9 px-4 rounded-full bg-white border border-[#E4E4E7] text-[12.5px] text-[#52525B] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!pastedText.trim() || analyzing}
                      onClick={handleAnalyzePasted}
                      className="btn-tactile h-9 px-4 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[12.5px] cursor-pointer disabled:opacity-50"
                    >
                      {analyzing ? '分析中...' : '立即分析根因'}
                    </button>
                  </div>
                </div>
              )}

              {!pasteMode && !analysis && (
                <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-10 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-white border border-[#E5E7EB] text-[#0D0D0D] shadow-xs flex items-center justify-center mx-auto">
                    <Activity className="w-5 h-5" />
                  </div>
                  <h3 className="text-[16px] font-bold text-[#0D0D0D]">
                    自动识别崩溃原因并定位疑似 Mod
                  </h3>
                  <p className="text-[13px] text-[#52525B] max-w-[460px] mx-auto leading-relaxed">
                    选择左侧扫描到的日志文件或直接粘贴报错堆栈，自动匹配 MissingMethod、Harmony 冲突、0xC0000005、DXGI 驱动超时、UE Pak 损坏等 12+ 类常见崩溃特征并与已安装 Mod 交叉比对。
                  </p>
                </div>
              )}

              {analysis && (
                <div className="space-y-4">
                  <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-5 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="font-mono-data text-[13.5px] font-bold text-[#0D0D0D]">
                          {analysis.fileName}
                        </span>
                        <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-white border border-[#E5E7EB] text-[#52525B]">
                          {LOG_FORMAT_LABELS[analysis.logFormat]}
                        </span>
                      </div>
                      <span className="font-mono-data text-[11.5px] text-[#71717A]">
                        {formatBytes(analysis.fileSizeBytes)}
                      </span>
                    </div>
                    <p className="text-[13.5px] text-[#0D0D0D] font-semibold leading-relaxed">
                      {analysis.summary}
                    </p>
                  </div>

                  {analysis.suspectMods.length > 0 && (
                    <div className="rounded-3xl bg-[#FFF1F2]/70 border border-[#FECDD3] p-5 space-y-3">
                      <h3 className="text-[14px] font-bold text-[#9F1239] flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-[#E11D48]" />
                        <span>日志交叉定位到的疑似 Mod ({analysis.suspectMods.length})</span>
                      </h3>
                      <div className="space-y-2">
                        {analysis.suspectMods.map((s) => {
                          const currentlyEnabled = enabledSet.has(s.modId);
                          return (
                            <div
                              key={s.modId}
                              className="rounded-2xl bg-white border border-[#FECDD3] px-4 py-3 flex items-center justify-between gap-3 flex-wrap"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[13.5px] font-bold text-[#0D0D0D]">
                                    {s.modName}
                                  </span>
                                  <span className="font-mono-data text-[11px] text-[#71717A]">
                                    v{s.version}
                                  </span>
                                  <span
                                    className={`text-[10.5px] px-2 py-0.5 rounded-full font-semibold ${
                                      s.confidence === 'high'
                                        ? 'bg-[#FFF1F2] text-[#BE123C]'
                                        : s.confidence === 'medium'
                                          ? 'bg-[#FEF3C7] text-[#B45309]'
                                          : 'bg-[#F4F4F5] text-[#52525B]'
                                    }`}
                                  >
                                    {s.confidence === 'high'
                                      ? '高度疑似'
                                      : s.confidence === 'medium'
                                        ? '中度关联'
                                        : '日志提及'}
                                  </span>
                                </div>
                                <div className="mt-1 text-[11.5px] text-[#71717A] font-mono-data">
                                  命中标识：{s.matchedTokens.join(', ')}
                                </div>
                              </div>

                              {currentlyEnabled ? (
                                <button
                                  type="button"
                                  onClick={() => onDisableSuspectMod(s.modId)}
                                  className="btn-tactile h-8 px-3.5 rounded-full bg-[#E11D48] hover:bg-[#BE123C] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                                >
                                  <PowerOff className="w-3.5 h-3.5" />
                                  <span>一键禁用并重新部署</span>
                                </button>
                              ) : (
                                <span className="text-[12px] text-[#059669] font-semibold">
                                  已禁用
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {analysis.findings.length > 0 && (
                    <div className="space-y-2.5">
                      {analysis.findings.map((f) => (
                        <div
                          key={f.id}
                          className="rounded-3xl bg-white border border-[#EAECEF] p-5 space-y-2.5"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                f.severity === 'critical' ? 'bg-[#E11D48]' : 'bg-[#D97706]'
                              }`}
                            />
                            <h4 className="text-[14px] font-bold text-[#0D0D0D]">{f.title}</h4>
                          </div>
                          <p className="text-[12.5px] text-[#52525B] leading-relaxed">{f.cause}</p>
                          <div className="rounded-2xl bg-[#ECFDF5] border border-[#A7F3D0] px-3.5 py-2.5 text-[12.5px] text-[#065F46] font-medium">
                            建议处理：{f.solution}
                          </div>
                          <div className="rounded-2xl bg-[#F7F7F8] border border-[#EAECEF] p-3 font-mono-data text-[11px] text-[#BE123C] space-y-1 overflow-x-auto">
                            {f.evidenceLines.map((line, i) => (
                              <div key={i} className="whitespace-pre-wrap break-all">
                                {line}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {analysis.errorExcerpts.length > 0 && (
                    <div className="rounded-3xl bg-white border border-[#EAECEF] p-5 space-y-2.5">
                      <h4 className="text-[13px] font-bold text-[#52525B] flex items-center gap-1.5">
                        <Terminal className="w-3.5 h-3.5" />
                        <span>提取的报错日志摘录 ({analysis.errorExcerpts.length})</span>
                      </h4>
                      <div className="rounded-2xl bg-[#F7F7F8] border border-[#EAECEF] p-3 max-h-[220px] overflow-y-auto font-mono-data text-[11px] text-[#3F3F46] space-y-1">
                        {analysis.errorExcerpts.map((line, i) => (
                          <div key={i} className="break-all">
                            {line}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: 50/50 BISECT */}
        {subTab === 'bisect' && (
          <div className="max-w-[940px] space-y-4">
            {!bisect ? (
              <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-7 space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-white border border-[#E5E7EB] text-[#0D0D0D] shadow-xs flex items-center justify-center shrink-0">
                    <GitBranch className="w-5 h-5" />
                  </div>
                  <div className="space-y-1.5">
                    <h2 className="text-[17px] font-bold text-[#0D0D0D]">
                      50/50 二分法自动排查崩溃 Mod
                    </h2>
                    <p className="text-[13px] text-[#52525B] leading-relaxed">
                      当游戏直接黑屏闪退、没有任何有效崩溃日志时，二分法是最快的数学排查方式：自动锁定核心框架（如 BepInEx / UE4SS）始终开启，每轮自动将剩余嫌疑 Mod 对半切分并部署。即使装了 100 个 Mod，最多只需{' '}
                      <span className="font-mono-data font-bold text-[#0D0D0D]">7</span> 轮即可精准揪出元凶，排查结束后自动恢复其余全部 Mod。
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl bg-white border border-[#EAECEF] p-4 flex items-center justify-between gap-4 flex-wrap text-[12.5px]">
                  <div className="flex items-center gap-5 tabular-nums flex-wrap">
                    <div>
                      <span className="text-[#71717A]">待排查嫌疑 Mod：</span>
                      <span className="font-mono-data font-bold text-[#0D0D0D]">
                        {bisectCandidatesCount} 个
                      </span>
                    </div>
                    <div>
                      <span className="text-[#71717A]">自动锁定框架：</span>
                      <span className="font-mono-data font-bold text-[#059669]">
                        {lockedFrameworksCount} 个
                      </span>
                    </div>
                    <div>
                      <span className="text-[#71717A]">预计最多轮次：</span>
                      <span className="font-mono-data font-bold text-[#0D0D0D]">
                        {bisectCandidatesCount >= 2
                          ? `${Math.ceil(Math.log2(bisectCandidatesCount))} 轮`
                          : '需至少 2 个 Mod'}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={bisectBusy || bisectCandidatesCount < 2}
                    onClick={handleStartBisect}
                    className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 cursor-pointer disabled:opacity-45"
                  >
                    {bisectBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span>开始 50/50 二分排查</span>
                  </button>
                </div>
              </div>
            ) : bisect.status === 'found' && bisect.culpritModId ? (
              <div className="rounded-3xl bg-[#ECFDF5] border border-[#A7F3D0] p-7 space-y-5">
                <div className="flex items-start gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-white text-[#059669] shadow-xs flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-[18px] font-bold text-[#065F46]">
                      已锁定引发崩溃的目标 Mod！
                    </h2>
                    <p className="text-[14px] text-[#047857] font-bold">
                      {modMap.get(bisect.culpritModId)?.name ?? bisect.culpritModId}{' '}
                      <span className="font-mono-data text-[12px] font-medium">
                        v{modMap.get(bisect.culpritModId)?.version ?? ''}
                      </span>
                    </p>
                    <p className="text-[12.5px] text-[#065F46]/85">
                      共经过 {bisect.history.length} 轮二分测试锁定。你可以一键禁用此 Mod 并自动恢复其余所有 Mod 的原始启用状态。
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <button
                    type="button"
                    disabled={bisectBusy}
                    onClick={() => handleFinishBisect('disable-culprit')}
                    className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <PowerOff className="w-4 h-4" />
                    <span>禁用此崩溃 Mod 并恢复其余全部 Mod</span>
                  </button>
                  <button
                    type="button"
                    disabled={bisectBusy}
                    onClick={() => handleFinishBisect('restore-all')}
                    className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#A7F3D0] text-[13px] font-medium text-[#065F46] flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>仅恢复原始状态</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-5">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <h2 className="text-[16px] font-bold text-[#0D0D0D]">
                        第 {bisect.round} / 约 {bisect.estimatedMaxRounds} 轮测试 · 当前嫌疑池{' '}
                        <span className="font-mono-data text-[#2563EB]">
                          {bisect.suspectPoolIds.length}
                        </span>{' '}
                        个 Mod
                      </h2>
                      <p className="mt-1 text-[12.5px] text-[#52525B]">
                        已自动启用 A 组（{bisect.testingHalfIds.length} 个）+ 锁定框架（
                        {bisect.lockedModIds.length} 个）并同步部署。请启动游戏测试，再点击下方实际结果：
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={bisectBusy}
                      onClick={() => handleFinishBisect('restore-all')}
                      className="btn-tactile h-8 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] text-[#52525B] hover:text-[#0D0D0D] flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>中止并恢复原状</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-3 flex-wrap">
                    <button
                      type="button"
                      onClick={onLaunchGame}
                      className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>1. 启动游戏测试本轮</span>
                    </button>

                    <button
                      type="button"
                      disabled={bisectBusy}
                      onClick={() => handleStepBisect('crashed')}
                      className="btn-tactile h-10 px-4 rounded-full bg-[#FFF1F2] hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#BE123C] font-semibold text-[13px] flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>2. 依然崩溃（坏 Mod 在 A 组）</span>
                    </button>

                    <button
                      type="button"
                      disabled={bisectBusy}
                      onClick={() => handleStepBisect('healthy')}
                      className="btn-tactile h-10 px-4 rounded-full bg-[#ECFDF5] hover:bg-[#D1FAE5] border border-[#A7F3D0] text-[#047857] font-semibold text-[13px] flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>2. 正常启动（坏 Mod 在 B 组）</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-3xl bg-white border border-[#EAECEF] p-4 space-y-2.5">
                    <div className="text-[13px] font-bold text-[#047857]">
                      A 组 · 本轮启用测试 ({bisect.testingHalfIds.length})
                    </div>
                    <div className="space-y-1.5 max-h-[220px] overflow-y-auto">
                      {bisect.testingHalfIds.map((id) => (
                        <div
                          key={id}
                          className="text-[12.5px] px-3 py-2 rounded-xl bg-[#FAFAFB] text-[#0D0D0D] font-medium truncate"
                        >
                          {modMap.get(id)?.name ?? id}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-3xl bg-white border border-[#EAECEF] p-4 space-y-2.5">
                    <div className="text-[13px] font-bold text-[#71717A]">
                      B 组 · 本轮暂时停用 ({bisect.benchHalfIds.length})
                    </div>
                    <div className="space-y-1.5 max-h-[220px] overflow-y-auto">
                      {bisect.benchHalfIds.map((id) => (
                        <div
                          key={id}
                          className="text-[12.5px] px-3 py-2 rounded-xl bg-[#FAFAFB] text-[#71717A] truncate"
                        >
                          {modMap.get(id)?.name ?? id}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
