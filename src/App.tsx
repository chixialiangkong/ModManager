import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Upload } from 'lucide-react';
import type {
  AppSettings,
  AppStatePayload,
  DownloadTask,
  FrameworkStatusItem,
  GameConfig,
  ModUpdateInfo,
  NexusRequirementItem,
  OnlineModItem,
  PendingModInstallPrompt,
  ProcessCrashAlert,
} from '@shared/types';
import { computeConflicts, computeDependencyIssues } from '@shared/conflicts';
import { isElectronEnv, starApi } from '@/lib/api';
import { TitleBar } from '@/components/TitleBar';
import { LauncherSidebar, type NavTab } from '@/components/LauncherSidebar';
import { GameHeroBanner } from '@/components/GameHeroBanner';
import { InstalledModsView } from '@/components/InstalledModsView';
import { OnlineStoreView } from '@/components/OnlineStoreView';
import { ConflictsView } from '@/components/ConflictsView';
import { CrashDiagnosticsView } from '@/components/CrashDiagnosticsView';
import { ProfilesView } from '@/components/ProfilesView';
import { SettingsView } from '@/components/SettingsView';
import { GameFormModal } from '@/components/GameFormModal';
import { ScanGamesModal } from '@/components/ScanGamesModal';
import { DownloadsDrawer } from '@/components/DownloadsDrawer';
import { FilePickerModal } from '@/components/FilePickerModal';
import { ModInstallWizardModal } from '@/components/ModInstallWizardModal';

function cleanErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '未知错误');
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .replace(/^NEXUS_MISSING_API_KEY:\s*/i, '')
    .replace(/^NEXUS_FREE_USE_NXM(?:\[fileId=\d+\])?:\s*/i, '')
    .trim();
}

function installedLocation(state: AppStatePayload, gameId: string, modId: string): string {
  const files = (state.deployedByGame[gameId] ?? []).filter(record => record.modId === modId);
  return files.length
    ? `已部署 ${files.length} 个文件，位置：${files[0].relativePath}`
    : '已入库，当前没有此模组生效的部署文件';
}

export const App: React.FC = () => {
  const [appState, setAppState] = useState<AppStatePayload | null>(null);
  const [activeGameId, setActiveGameId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<NavTab>('installed');
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [gameModal, setGameModal] = useState<'add' | 'edit' | null>(null);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [isDeploying, setIsDeploying] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Frameworks, Dependencies, Updates states
  const [frameworks, setFrameworks] = useState<FrameworkStatusItem[]>([]);
  const [installingFrameworkId, setInstallingFrameworkId] = useState<string | null>(null);
  const [isResolvingDeps, setIsResolvingDeps] = useState(false);
  const [updatesByGame, setUpdatesByGame] = useState<Record<string, ModUpdateInfo[]>>({});
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [updatingModId, setUpdatingModId] = useState<string | null>(null);
  const [lastCrashAlert, setLastCrashAlert] = useState<ProcessCrashAlert | null>(null);
  const [pendingInstallPrompt, setPendingInstallPrompt] = useState<PendingModInstallPrompt | null>(
    null
  );
  const shownSlowDownloadTipRef = useRef(false);
  const activeGameIdRef = useRef<string>('');
  useEffect(() => {
    activeGameIdRef.current = activeGameId;
  }, [activeGameId]);

  const refreshState = useCallback(async () => {
    const state = await starApi.getState();
    setAppState(state);
    setActiveGameId((prev) => {
      if (prev && state.games.some((g) => g.id === prev)) return prev;
      return state.games[0]?.id ?? '';
    });
    return state;
  }, []);

  const refreshFrameworks = useCallback(async (gameId: string) => {
    if (!gameId) return;
    try {
      const list = await starApi.checkFrameworksForGame(gameId);
      setFrameworks(list);
    } catch {
      setFrameworks([]);
    }
  }, []);

  useEffect(() => {
    refreshState().catch((err) => {
      toast.error(`初始化失败：${err instanceof Error ? err.message : String(err)}`);
    });
    starApi.getTasks().then(setTasks).catch(() => {});

    const unsubState = starApi.onStateChange((next) => {
      setAppState(next);
      setActiveGameId((prev) =>
        prev && next.games.some((g) => g.id === prev) ? prev : (next.games[0]?.id ?? '')
      );
    });

    const unsubDownload = starApi.onDownloadUpdate((task) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === task.id);
        if (idx >= 0) {
          const clone = [...prev];
          clone[idx] = task;
          return clone;
        }
        return [task, ...prev].slice(0, 40);
      });
    });

    const unsubDownloadRemoved = starApi.onDownloadRemoved((taskId) => {
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    });

    // Real end-to-end nxm:// automatic download & install!
    const unsubNxm = starApi.onNxmIncoming((ev) => {
      setDownloadsOpen(true);
      toast.info(`已接管 nxm:// 链接：${ev.gameDomain} Mod #${ev.modId}`, {
        description: '正在向 Nexus 请求下载链接并自动安装...',
      });
      starApi
        .installFromNxmUrl(ev.rawUrl, activeGameIdRef.current || undefined)
        .then(async (mod) => {
          const state = await refreshState();
          if (mod) {
            toast.success(`Nexus 一键安装完成：${mod.name} v${mod.version}`, {
              description: installedLocation(state, mod.gameId, mod.id),
            });
          }
        })
        .catch((err) => {
          const raw = err instanceof Error ? err.message : String(err);
          if (raw.includes('NEXUS_MISSING_API_KEY')) {
            toast.warning('已捕获 nxm://，但尚未配置 Nexus Personal API Key', {
              description:
                '请打开 https://next.nexusmods.com/settings/api-keys 滑到页面最底部申请 Personal API Key，并粘贴到「系统与接口」保存。',
              action: {
                label: '申请 API Key',
                onClick: () => starApi.openExternal('https://next.nexusmods.com/settings/api-keys'),
              },
              duration: 12000,
            });
            return;
          }
          toast.error('nxm:// 下载安装失败', {
            description: cleanErrorMessage(err),
            action: {
              label: '查看报错 / 续传',
              onClick: () => setDownloadsOpen(true),
            },
            duration: 10000,
          });
        });
    });

    const unsubCrash = starApi.onProcessCrash((alert) => {
      setLastCrashAlert(alert);
      toast.error(`检测到 ${alert.gameName} 启动后异常退出 (${alert.hexCode})`, {
        description: alert.title,
        action: {
          label: '进入崩溃诊断',
          onClick: () => {
            setActiveGameId(alert.gameId);
            setActiveTab('diagnostics');
          },
        },
        duration: 10000,
      });
    });

    const unsubInstallPrompt = starApi.onInstallPrompt((prompt) => {
      setPendingInstallPrompt(prompt);
    });

    return () => {
      unsubState();
      unsubDownload();
      unsubDownloadRemoved();
      unsubNxm();
      unsubCrash();
      unsubInstallPrompt();
    };
  }, [refreshState]);

  const activeGame: GameConfig | undefined = useMemo(
    () => appState?.games.find((g) => g.id === activeGameId) ?? appState?.games[0],
    [appState, activeGameId]
  );

  const activeMods = useMemo(
    () => (activeGame ? (appState?.modsByGame[activeGame.id] ?? []) : []),
    [appState, activeGame]
  );

  const activeDeployed = useMemo(
    () => (activeGame ? (appState?.deployedByGame[activeGame.id] ?? []) : []),
    [appState, activeGame]
  );

  const activeProfile = useMemo(
    () =>
      activeGame
        ? (activeGame.profiles.find((p) => p.id === activeGame.activeProfileId) ??
          activeGame.profiles[0])
        : undefined,
    [activeGame]
  );

  const conflicts = useMemo(
    () => computeConflicts(activeMods, activeProfile),
    [activeMods, activeProfile]
  );

  const dependencyIssues = useMemo(
    () => computeDependencyIssues(activeMods, activeProfile),
    [activeMods, activeProfile]
  );

  const activeUpdates = activeGame ? (updatesByGame[activeGame.id] ?? []) : [];

  useEffect(() => {
    if (activeGame) {
      refreshFrameworks(activeGame.id);
    }
  }, [activeGame?.id, activeGame?.installPath, activeMods.length, activeDeployed.length, refreshFrameworks]);

  // ==================== Actions ====================

  const handleLaunchGame = async () => {
    if (!activeGame) return;
    try {
      if (activeGame.hasPendingChanges && activeGame.installPath) {
        if (!await handleDeployGame()) return;
      }
      const res = await starApi.launchGame(activeGame.id);
      if (res.launchMode === 'steam' && res.steamUrl && !isElectronEnv()) {
        // Trigger native steam:// protocol directly from the user's visible browser
        // so Steam automatically opens (even if closed) and starts the game on screen
        const a = document.createElement('a');
        a.href = res.steamUrl;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast.success(`正在通过 Steam 启动 ${activeGame.name}`, {
          description: '若 Steam 未运行会自动唤起客户端并在桌面正常显示游戏画面',
        });
        return;
      }
      if (res.needsDesktopApp) {
        toast.warning('请在独立桌面端启动本地 .exe 游戏', {
          description: res.note,
          duration: 9000,
        });
        return;
      }
      toast.success(
        res.launchMode === 'steam'
          ? `正在通过 Steam 启动 ${activeGame.name}`
          : `正在启动 ${activeGame.name}`,
        res.note ? { description: res.note, duration: 7000 } : undefined
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeployGame = async () => {
    if (!activeGame) return;
    setIsDeploying(true);
    try {
      const res = await starApi.deployGame(activeGame.id);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(`部署完成：已部署 ${res.deployedCount} 个文件`, {
        description:
          res.warnings[0] ||
          (res.restoredCount > 0 ? `已还原 ${res.restoredCount} 个原版文件` : '游戏目录已与当前方案同步'),
      });
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setIsDeploying(false);
    }
  };

  const handlePurgeGame = async () => {
    if (!activeGame) return;
    try {
      const res = await starApi.purgeGame(activeGame.id);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(`已纯净还原 ${activeGame.name}`, {
        description: `清理 ${res.removedCount} 个 Mod 文件，恢复 ${res.restoredCount} 个原版备份`,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateSandbox = async () => {
    if (!activeGame) return;
    try {
      const res = await starApi.createSandboxForGame(activeGame.id);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success('本地测试沙盒已就绪', {
        description: res.installPath,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallFramework = async (frameworkId: string) => {
    if (!activeGame) return;
    setInstallingFrameworkId(frameworkId);
    toast.info('正在下载并配置核心框架...');
    try {
      const res = await starApi.installFramework(activeGame.id, frameworkId);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingFrameworkId(null);
    }
  };

  const handleResolveDependencies = async () => {
    if (!activeGame) return;
    setIsResolvingDeps(true);
    toast.info('正在自动解析并补齐缺失前置模组...');
    try {
      const res = await starApi.resolveMissingDependencies(activeGame.id);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(
        `前置补齐完成：新安装 ${res.installedCount} 个，重新启用 ${res.enabledCount} 个`,
        {
          description:
            res.failed.length > 0
              ? `以下前置未能自动找到：${res.failed.join(', ')}`
              : '所有前置依赖均已就绪',
        }
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setIsResolvingDeps(false);
    }
  };

  const handleCheckUpdates = async () => {
    if (!activeGame) return;
    setIsCheckingUpdates(true);
    try {
      const list = await starApi.checkUpdatesForGame(activeGame.id);
      setUpdatesByGame((prev) => ({ ...prev, [activeGame.id]: list }));
      if (list.length > 0) {
        toast.success(`检测到 ${list.length} 个 Mod 有新版本可升级`);
      } else {
        toast.success('全部已安装 Mod 均为最新版本');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleUpdateMod = async (update: ModUpdateInfo) => {
    if (!activeGame) return;
    setUpdatingModId(update.modId);
    try {
      const updated = await starApi.updateInstalledMod(activeGame.id, update);
      setUpdatesByGame((prev) => ({
        ...prev,
        [activeGame.id]: (prev[activeGame.id] ?? []).filter((u) => u.modId !== update.modId),
      }));
      await refreshState();
      if (updated) {
        toast.success(`已升级 ${updated.name} 至 v${updated.version}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingModId(null);
    }
  };

  const handleUpdateAllMods = async () => {
    if (!activeGame || activeUpdates.length === 0) return;
    for (const u of activeUpdates) {
      await handleUpdateMod(u);
    }
  };

  const handleSetModTargetSubdir = async (modId: string, targetSubdir: string | null) => {
    if (!activeGame) return;
    await starApi.setModTargetSubdir(activeGame.id, modId, targetSubdir);
    await refreshState();
    toast.success(
      targetSubdir === null
        ? '已恢复引擎智能目录识别'
        : `已将部署目标目录设为：/${targetSubdir || '游戏根目录'}`,
      { description: '点击“部署生效”即可按新目录落盘' }
    );
  };

  const handleImportLocalMod = async () => {
    if (!activeGame) return;
    try {
      const files = await starApi.pickFiles({
        title: `为「${activeGame.name}」导入 Mod 压缩包`,
        multi: true,
      });
      if (files.length === 0) return;

      for (const filePath of files) {
        try {
          const mod = await starApi.installLocalMod(activeGame.id, filePath);
          if (mod) {
            toast.success(`已安装 Mod：${mod.name} v${mod.version}`, {
              description: mod.autoRouteNote || undefined,
            });
          }
        } catch (err) {
          toast.error(`导入失败：${cleanErrorMessage(err)}`);
        }
      }
      await refreshState();
    } catch (err) {
      toast.error(`打开文件选择器失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleQuickPickGameDir = async () => {
    if (!activeGame) return;
    try {
      const dir = await starApi.pickDirectory(`为「${activeGame.name}」选择游戏安装文件夹`);
      if (!dir) return;
      const info = await starApi.inspectGameFolder(dir);
      await starApi.updateGame(activeGame.id, {
        installPath: dir,
        executablePath: info.executablePath || activeGame.executablePath,
        engine: info.engine || activeGame.engine,
        modSubdir: info.modSubdir !== undefined ? info.modSubdir : activeGame.modSubdir,
      });
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success('已绑定游戏文件夹', {
        description: info.executablePath ? `自动识别主程序：${info.executablePath}` : dir,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!activeGame) return;

    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;

    if (!isElectronEnv()) {
      toast.info('拖拽本地文件安装请在 Electron 桌面窗口中使用');
      return;
    }

    let count = 0;
    for (const file of files) {
      const localPath = starApi.getPathForFile(file);
      if (!localPath) continue;
      try {
        const mod = await starApi.installLocalMod(activeGame.id, localPath);
        if (mod) {
          toast.success(`拖放安装成功：${mod.name}`, {
            description: mod.autoRouteNote || undefined,
          });
          count++;
        }
      } catch (err) {
        toast.error(`拖放安装失败：${cleanErrorMessage(err)}`);
      }
    }
    if (count > 0) await refreshState();
  };

  const handleInstallNexusRequirements = async (
    requirements: NexusRequirementItem[],
    parentName?: string
  ) => {
    if (!activeGame || requirements.length === 0) return;
    const loadingId = toast.loading(
      `正在检测并获取${parentName ? `「${parentName}」的` : ''}缺失前置模组...`
    );
    try {
      const res = await starApi.installNexusRequirements(activeGame.id, requirements);
      toast.dismiss(loadingId);
      await refreshState();
      await refreshFrameworks(activeGame.id);

      for (const item of res.browserOpenItems) {
        void starApi.openNexusDownloadWindow(item.url, item.modName);
      }

      if (res.browserOpenItems.length > 0) {
        shownSlowDownloadTipRef.current = true;
        const openedNames = res.browserOpenItems.map((i) => i.modName).join('、');
        const autoPart =
          res.installedCount > 0 ? `已直接安装 ${res.installedNames.join('、')}；` : '';
        toast.warning(`已在浏览器打开 ${res.browserOpenItems.length} 个缺失前置下载页`, {
          description: `${autoPart}请在打开的网页（${openedNames}）中依次点击 “Slow Download”，Star_Modmanager 将自动多线程接管安装。`,
          duration: 10000,
        });
      } else if (res.installedCount > 0) {
        toast.success(`已自动补齐 ${res.installedCount} 个前置模组`, {
          description: res.installedNames.join('、'),
        });
      } else if (res.failedItems.length > 0) {
        toast.warning('部分前置模组未能自动拉取', {
          description: res.failedItems.map((f) => `${f.modName}: ${f.error}`).join('；'),
        });
      } else {
        toast.success('所需前置模组均已在本地就绪');
      }
    } catch (err) {
      toast.dismiss(loadingId);
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg.includes('NEXUS_MISSING_API_KEY')) {
        toast.warning('在 Nexus 内下载前置需先配置 Personal API Key', {
          description:
            '打开 https://next.nexusmods.com/settings/api-keys 滑到页面最底部申请 Personal API Key，填写到「系统与接口」后即可自动下载或捕获 nxm://。',
          action: {
            label: '去 Nexus 申请 Key',
            onClick: () => starApi.openExternal('https://next.nexusmods.com/settings/api-keys'),
          },
          duration: 12000,
        });
      } else {
        toast.error(`前置补齐失败：${cleanErrorMessage(err)}`);
      }
    }
  };

  const handleInstallOnlineMod = async (
    item: OnlineModItem,
    options?: { versionNumber?: string; fileId?: number; installDependencies?: boolean }
  ) => {
    if (!activeGame) return;
    const loadingToastId =
      item.source === 'nexus'
        ? toast.loading(`正在连接 Nexus 获取下载信息：${item.name}`)
        : toast.info(`开始下载并一键安装：${item.name}`);

    let autoInstalledPrereqs: string[] = [];
    let openedPrereqs: Array<{ modName: string; url: string }> = [];

    try {
      // Automatically detect & co-download missing Nexus prerequisites when requested
      if (
        item.source === 'nexus' &&
        options?.installDependencies !== false &&
        item.nexusRequirements &&
        item.nexusRequirements.length > 0
      ) {
        const reqStatuses = await starApi.checkNexusRequirementsStatus(
          activeGame.id,
          item.nexusRequirements
        );
        const missingReqs = reqStatuses
          .filter((s) => !s.installed && !s.requirement.external && s.requirement.modId > 0)
          .map((s) => s.requirement);

        if (missingReqs.length > 0) {
          const reqRes = await starApi.installNexusRequirements(activeGame.id, missingReqs);
          autoInstalledPrereqs = reqRes.installedNames;
          openedPrereqs = reqRes.browserOpenItems.map((b) => ({
            modName: b.modName,
            url: b.url,
          }));
          for (const b of reqRes.browserOpenItems) {
            void starApi.openNexusDownloadWindow(b.url, b.modName);
          }
        }
      }

      const mod = await starApi.installOnlineMod(activeGame.id, item, options);
      toast.dismiss(loadingToastId);
      const state = await refreshState();
      await refreshFrameworks(activeGame.id);
      if (mod) {
        const status = installedLocation(state, mod.gameId, mod.id);
        const prereqSuffix =
          autoInstalledPrereqs.length > 0
            ? `（已同时补齐前置：${autoInstalledPrereqs.join('、')}）`
            : '';
        toast.success(`一键安装完成：${mod.name} v${mod.version}`, {
          description:
            `${status}${prereqSuffix}`,
        });
      }
    } catch (err) {
      toast.dismiss(loadingToastId);
      const rawMsg = err instanceof Error ? err.message : String(err);
      const cleanMsg = cleanErrorMessage(err);
      if (rawMsg.includes('NEXUS_MISSING_API_KEY')) {
        toast.warning('在 Nexus 内下载需先配置 Personal API Key', {
          description:
            '打开 https://next.nexusmods.com/settings/api-keys 一直滑到页面最底部申请 Personal API Key，填写到「系统与接口」后即可自动下载或捕获 nxm://。',
          action: {
            label: '去 Nexus 申请 Key',
            onClick: () => starApi.openExternal('https://next.nexusmods.com/settings/api-keys'),
          },
          duration: 12000,
        });
      } else if (rawMsg.includes('NEXUS_FREE_USE_NXM') && item.packageUrl) {
        const fidMatch = rawMsg.match(/NEXUS_FREE_USE_NXM\[fileId=(\d+)\]/);
        const fid = fidMatch ? Number(fidMatch[1]) : options?.fileId;
        const filesUrl = fid
          ? `${item.packageUrl}?tab=files&file_id=${fid}&nmm=1`
          : `${item.packageUrl}?tab=files`;
        void starApi.openNexusDownloadWindow(filesUrl, item.name);

        if (openedPrereqs.length > 0 || autoInstalledPrereqs.length > 0) {
          shownSlowDownloadTipRef.current = true;
          const prereqNames = openedPrereqs.map((p) => p.modName).join('、');
          const autoDesc =
            autoInstalledPrereqs.length > 0
              ? `已自动安装前置：${autoInstalledPrereqs.join('、')}；`
              : '';
          toast.warning(
            openedPrereqs.length > 0
              ? `已同步打开 ${openedPrereqs.length} 个缺失前置与主 Mod 下载页`
              : '请在打开的网页中点击 “Slow Download”',
            {
              description:
                openedPrereqs.length > 0
                  ? `${autoDesc}检测到缺失前置：${prereqNames}。请在打开的浏览器标签页依次点击 “Slow Download”，Star_Modmanager 将自动多线程接管并全部安装。`
                  : `${autoDesc}请在打开的网页中点击 “Slow Download”，之后将自动唤起软件高速下载安装。`,
              duration: 11000,
            }
          );
        } else if (!shownSlowDownloadTipRef.current) {
          // Only show the amber warning reminder on the FIRST click after opening the app!
          shownSlowDownloadTipRef.current = true;
          toast.warning('请在打开的网页中点击 “Slow Download”', {
            description:
              '点击后将自动唤起 Star_Modmanager 并走内置多线程高速下载（本次打开软件后续下载将直接跳转，不再重复提醒）。',
            action: {
              label: '重新打开',
              onClick: () => starApi.openNexusDownloadWindow(filesUrl, item.name),
            },
            duration: 9000,
          });
        }
      } else {
        toast.error(`下载/安装失败：${item.name}`, {
          description: cleanMsg,
          action: {
            label: '查看报错 / 续传',
            onClick: () => setDownloadsOpen(true),
          },
          duration: 10000,
        });
      }
    }
  };

  const handleInstallDirectUrl = async (url: string, customName?: string) => {
    if (!activeGame) return;
    try {
      const mod = await starApi.installDirectUrl(activeGame.id, url, customName);
      await refreshState();
      if (mod) {
        toast.success(`安装完成：${mod.name} v${mod.version}`, {
          description: mod.autoRouteNote || undefined,
        });
      }
    } catch (err) {
      toast.error('直链 / nxm:// 安装失败', {
        description: cleanErrorMessage(err),
        action: {
          label: '查看报错 / 续传',
          onClick: () => setDownloadsOpen(true),
        },
        duration: 10000,
      });
    }
  };

  const handleToggleMod = async (modId: string) => {
    if (!activeGame) return;
    await starApi.toggleMod(activeGame.id, modId);
    await refreshState();
  };

  const handleRemoveMod = async (modId: string) => {
    if (!activeGame) return;
    try {
      const res = await starApi.removeMod(activeGame.id, modId);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(`已一键彻底卸载：${res.removedNames[0] || '所选 Mod'}`, {
        description: res.syncedGameDir
          ? '已同步清理游戏目录中的 Mod 文件并还原原版备份'
          : '已从暂存仓库中移除',
      });
    } catch (err) {
      toast.error(`卸载失败：${cleanErrorMessage(err)}`);
    }
  };

  const handleRemoveModsBatch = async (modIds: string[]) => {
    if (!activeGame || modIds.length === 0) return;
    try {
      const res = await starApi.removeModsBatch(activeGame.id, modIds);
      await refreshState();
      await refreshFrameworks(activeGame.id);
      toast.success(`已批量彻底卸载 ${res.removedNames.length} 个 Mod`, {
        description: res.syncedGameDir
          ? '已同步清理游戏目录文件并还原原版备份'
          : '已全部从暂存仓库移除',
      });
    } catch (err) {
      toast.error(`批量卸载失败：${cleanErrorMessage(err)}`);
    }
  };

  const handleMoveOrder = async (modId: string, direction: 'up' | 'down') => {
    if (!activeGame || !activeProfile) return;
    const modIds = activeMods.map((m) => m.id);
    const ordered = [
      ...activeProfile.loadOrder.filter((id) => modIds.includes(id)),
      ...modIds.filter((id) => !activeProfile.loadOrder.includes(id)),
    ];
    const idx = ordered.indexOf(modId);
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || target < 0 || target >= ordered.length) return;
    [ordered[idx], ordered[target]] = [ordered[target], ordered[idx]];
    await starApi.reorderLoadOrder(activeGame.id, ordered);
    await refreshState();
  };

  const handleReorderLoadOrder = async (orderedIds: string[]) => {
    if (!activeGame) return;
    await starApi.reorderLoadOrder(activeGame.id, orderedIds);
    await refreshState();
  };

  const handleSwitchProfile = async (profileId: string) => {
    if (!activeGame) return;
    await starApi.switchProfile(activeGame.id, profileId);
    await refreshState();
    toast.info('已切换配置方案，点击“部署生效”应用到游戏目录');
  };

  const handleCreateProfile = async (name: string, cloneFromId?: string) => {
    if (!activeGame) return;
    await starApi.createProfile(activeGame.id, name, cloneFromId);
    await refreshState();
    toast.success(`已创建配置方案：${name}`);
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (!activeGame) return;
    try {
      await starApi.deleteProfile(activeGame.id, profileId);
      await refreshState();
      toast.success('已删除配置方案');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportProfile = async (profileId: string) => {
    if (!activeGame) return;
    const json = await starApi.exportProfileJson(activeGame.id, profileId);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeGame.name.replace(/\s+/g, '_')}_profile.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已导出方案 JSON 清单');
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    await starApi.updateSettings(patch);
    await refreshState();
    toast.success('设置已保存');
  };

  const handleRegisterNxm = async (register: boolean) => {
    const ok = await starApi.registerNxmProtocol(register);
    await refreshState();
    if (register) {
      toast.success(ok ? '已注册 nxm:// 协议处理程序' : '协议注册需要在独立打包客户端中运行');
    } else {
      toast.info('已取消 nxm:// 协议关联');
    }
  };

  // 一键清理下载队列里的失败 / 已完成记录（右上角红色「N 失败」徽章的清除入口）
  const handleClearDownloadTasks = useCallback(
    async (scope: 'error' | 'finished' | 'all', taskIds?: string[]) => {
      try {
        const res = await starApi.clearDownloadTasks({ scope, taskIds });
        if (res.removedIds.length > 0) {
          const removed = new Set(res.removedIds);
          setTasks((prev) => prev.filter((t) => !removed.has(t.id)));
          toast.success(`已清空 ${res.removedCount} 条下载任务记录`);
        } else {
          toast.info('没有可清理的记录（正在下载的任务不会被清除）');
        }
      } catch (err) {
        toast.error(`清空下载记录失败：${cleanErrorMessage(err)}`);
      }
    },
    []
  );

  if (!appState || !activeGame) {
    return (
      <div className="h-screen w-screen bg-white flex items-center justify-center text-[#71717A] text-sm">
        正在载入 Star_Modmanager...
      </div>
    );
  }

  return (
    <div
      className="h-screen w-screen bg-white text-[#0D0D0D] flex flex-col overflow-hidden relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={handleDropFiles}
    >
      {/* Custom Frameless Light Titlebar */}
      <TitleBar
        activeGameName={activeGame.name}
        tasks={tasks}
        onToggleDownloads={() => setDownloadsOpen((v) => !v)}
        onOpenStaging={() => starApi.openPath(appState.settings.stagingRoot)}
        onClearFailedDownloads={() => handleClearDownloadTasks('error')}
      />

      {/* Main Launcher Shell */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative z-10">
        <LauncherSidebar
          games={appState.games}
          modsByGame={appState.modsByGame}
          activeGameId={activeGame.id}
          activeTab={activeTab}
          conflictCount={conflicts.length}
          hasCrashAlert={Boolean(lastCrashAlert && lastCrashAlert.gameId === activeGame.id)}
          onSelectGame={(id) => {
            setActiveGameId(id);
            if (activeTab === 'settings') setActiveTab('installed');
          }}
          onSelectTab={setActiveTab}
          onAddGame={() => setGameModal('add')}
          onScanGames={() => setScanModalOpen(true)}
        />

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-white">
          {activeTab !== 'settings' && (
            <GameHeroBanner
              game={activeGame}
              deployedCount={activeDeployed.length}
              isDeploying={isDeploying}
              onLaunchGame={handleLaunchGame}
              onDeployGame={async () => { await handleDeployGame(); }}
              onPurgeGame={handlePurgeGame}
              onImportLocalMod={handleImportLocalMod}
              onOpenGameDir={() => starApi.openPath(activeGame.installPath)}
              onQuickPickGameDir={handleQuickPickGameDir}
              onEditGame={() => setGameModal('edit')}
              onCreateSandbox={handleCreateSandbox}
              onSwitchProfile={handleSwitchProfile}
            />
          )}

          {activeTab === 'installed' && (
            <InstalledModsView
              game={activeGame}
              mods={activeMods}
              conflicts={conflicts}
              dependencyIssues={dependencyIssues}
              frameworks={frameworks}
              updates={activeUpdates}
              isCheckingUpdates={isCheckingUpdates}
              installingFrameworkId={installingFrameworkId}
              isResolvingDeps={isResolvingDeps}
              updatingModId={updatingModId}
              onToggleMod={handleToggleMod}
              onRemoveMod={handleRemoveMod}
              onRemoveModsBatch={handleRemoveModsBatch}
              onMoveOrder={handleMoveOrder}
              onOpenModFolder={(modId) => starApi.openModFolder(activeGame.id, modId)}
              onOpenExternal={(url) => starApi.openExternal(url)}
              onImportLocal={handleImportLocalMod}
              onGoDiscover={() => setActiveTab('discover')}
              onInstallFramework={handleInstallFramework}
              onResolveDependencies={handleResolveDependencies}
              onCheckUpdates={handleCheckUpdates}
              onUpdateMod={handleUpdateMod}
              onUpdateAllMods={handleUpdateAllMods}
              onSetModTargetSubdir={handleSetModTargetSubdir}
            />
          )}

          {activeTab === 'discover' && (
            <OnlineStoreView
              game={activeGame}
              installedMods={activeMods}
              settings={appState.settings}
              tasks={tasks}
              onInstallOnlineMod={handleInstallOnlineMod}
              onInstallNexusRequirements={handleInstallNexusRequirements}
              onInstallDirectUrl={handleInstallDirectUrl}
              onUpdateGameCommunity={async (slug) => {
                await starApi.updateGame(activeGame.id, { thunderstoreCommunity: slug });
                await refreshState();
                toast.success(`已绑定 Thunderstore 社区：${slug}`);
              }}
              onUpdateGameNexusDomain={async (domain) => {
                await starApi.updateGame(activeGame.id, { nexusDomain: domain });
                await refreshState();
                toast.success(`已绑定 Nexus 域名：${domain}`);
              }}
              onGoSettings={() => setActiveTab('settings')}
              onOpenExternal={(url) => starApi.openExternal(url)}
            />
          )}

          {activeTab === 'conflicts' && (
            <ConflictsView
              game={activeGame}
              mods={activeMods}
              conflicts={conflicts}
              onReorderLoadOrder={handleReorderLoadOrder}
              onDeployGame={async () => { await handleDeployGame(); }}
            />
          )}

          {activeTab === 'diagnostics' && (
            <CrashDiagnosticsView
              game={activeGame}
              mods={activeMods}
              lastCrashAlert={lastCrashAlert}
              onClearCrashAlert={() => setLastCrashAlert(null)}
              onDeployGame={async () => { await handleDeployGame(); }}
              onLaunchGame={handleLaunchGame}
              onInstallFramework={handleInstallFramework}
              onResolveDependencies={handleResolveDependencies}
              onCreateSandbox={handleCreateSandbox}
              onEditGame={() => setGameModal('edit')}
              onJumpConflicts={() => setActiveTab('conflicts')}
              onDisableSuspectMod={async (modId) => {
                await starApi.toggleMod(activeGame.id, modId, false);
                await refreshState();
                if (activeGame.installPath) {
                  await handleDeployGame();
                } else {
                  toast.success('已禁用疑似崩溃 Mod');
                }
              }}
              onOpenExternal={(url) => starApi.openExternal(url)}
              onStateMutated={async () => { await refreshState(); }}
              onNotify={(type, msg, desc) => {
                if (type === 'success') toast.success(msg, { description: desc });
                else if (type === 'error') toast.error(msg, { description: desc });
                else toast.info(msg, { description: desc });
              }}
            />
          )}

          {activeTab === 'profiles' && (
            <ProfilesView
              game={activeGame}
              mods={activeMods}
              onCreateProfile={handleCreateProfile}
              onSwitchProfile={handleSwitchProfile}
              onDeleteProfile={handleDeleteProfile}
              onExportProfile={handleExportProfile}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={appState.settings}
              logs={appState.logs}
              onUpdateSettings={handleUpdateSettings}
              onRegisterNxm={handleRegisterNxm}
              onOpenExternal={(url) => starApi.openExternal(url)}
            />
          )}
        </main>
      </div>

      {/* Drag & Drop full-window light overlay */}
      {dragOver && (
        <div
          className="fixed inset-0 z-50 bg-white/85 backdrop-blur-md flex items-center justify-center p-8 animate-fade-in"
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDropFiles}
        >
          <div className="w-full max-w-[520px] rounded-3xl border-2 border-dashed border-[#0D0D0D] bg-white shadow-[0_20px_50px_-16px_rgba(15,23,42,0.16)] p-10 text-center pointer-events-none">
            <div className="w-14 h-14 rounded-2xl bg-[#0D0D0D] text-white flex items-center justify-center mx-auto">
              <Upload className="w-7 h-7" />
            </div>
            <h3 className="mt-4 text-[18px] font-bold text-[#0D0D0D]">
              松开鼠标，一键安装到「{activeGame.name}」
            </h3>
            <p className="mt-1.5 text-[13px] text-[#52525B]">
              支持拖入 <span className="font-mono-data text-[#0D0D0D]">.zip / .7z / .rar</span> 压缩包、Mod 文件夹或单个{' '}
              <span className="font-mono-data text-[#0D0D0D]">.pak / .dll</span> 文件
            </p>
          </div>
        </div>
      )}

      {/* Add / Edit Game Modal */}
      {gameModal && (
        <GameFormModal
          mode={gameModal}
          initialGame={gameModal === 'edit' ? activeGame : undefined}
          canDelete={appState.games.length > 1}
          onClose={() => setGameModal(null)}
          onSave={async (data) => {
            if (gameModal === 'add') {
              const created = await starApi.addGame(data);
              await refreshState();
              setActiveGameId(created.id);
              toast.success(`已添加游戏：${created.name}`);
            } else {
              await starApi.updateGame(activeGame.id, data);
              await refreshState();
              toast.success(`已保存游戏配置：${data.name}`);
            }
          }}
          onDelete={
            gameModal === 'edit'
              ? async () => {
                  await starApi.deleteGame(activeGame.id);
                  await refreshState();
                  toast.success(`已移除游戏：${activeGame.name}`);
                }
              : undefined
          }
        />
      )}

      {/* Scan Installed PC Games Modal */}
      {scanModalOpen && (
        <ScanGamesModal
          onClose={() => setScanModalOpen(false)}
          onImported={async (count, firstGameId) => {
            await refreshState();
            if (firstGameId) setActiveGameId(firstGameId);
            toast.success(`已自动导入/同步 ${count} 款本机游戏（含官方原版海报与目录）`);
          }}
        />
      )}

      {/* Download Queue Drawer */}
      <DownloadsDrawer
        open={downloadsOpen}
        tasks={tasks}
        onClose={() => setDownloadsOpen(false)}
        onClearTasks={handleClearDownloadTasks}
        onGoSettings={() => {
          setDownloadsOpen(false);
          setActiveTab('settings');
        }}
        onOpenExternal={(url) => starApi.openExternal(url)}
        onOpenNexusWindow={(url, title) => starApi.openNexusDownloadWindow(url, title)}
      />

      {/* In-App Local Folder & File Browser Modal (Browser Preview Mode) */}
      <FilePickerModal />

      {/* FOMOD / Multi-Variant / Official Standalone Installer Wizard */}
      <ModInstallWizardModal
        prompt={pendingInstallPrompt}
        onResolve={async (pendingId, decision) => {
          try {
            const installed = await starApi.resolvePendingModInstall(pendingId, decision);
            setPendingInstallPrompt(null);
            const state = await refreshState();
            if (activeGame) await refreshFrameworks(activeGame.id);
            toast.success(`已按所选配置安装：${installed.name} v${installed.version}`, {
              description: installedLocation(state, installed.gameId, installed.id),
            });
          } catch (err) {
            toast.error(`安装失败：${cleanErrorMessage(err)}`);
          }
        }}
        onLaunchInstaller={async (pendingId) => {
          try {
            const res = await starApi.launchPendingInstaller(pendingId);
            setPendingInstallPrompt(null);
            toast.success('已启动官方安装程序', {
              description: res.installerPath,
            });
          } catch (err) {
            toast.error(`启动安装程序失败：${cleanErrorMessage(err)}`);
          }
        }}
        onOpenFolder={(dirPath) => starApi.openPath(dirPath)}
        onCancel={async (pendingId) => {
          await starApi.cancelPendingModInstall(pendingId).catch(() => {});
          setPendingInstallPrompt(null);
        }}
      />

      {/* Crisp Light GPT-Style Toasts with richColors for clear error/warning states */}
      <Toaster
        position="bottom-right"
        theme="light"
        richColors
        closeButton
        toastOptions={{
          style: {
            boxShadow: '0 10px 28px -8px rgba(15,23,42,0.16)',
          },
        }}
      />
    </div>
  );
};

export default App;
