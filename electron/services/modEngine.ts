import { applyFile, checkPluginFile, checkRelative, checkSavePath, inside, matchesLegacyFile, prepareDeployment, restoreFiles, type DeploymentRoots, type PlanFile } from './deployment';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type {
  ActivityLogEntry,
  AppSettings,
  AppStatePayload,
  BisectSession,
  CrashLogAnalysis,
  DeployMethod,
  DeployResult,
  DeployedFileRecord,
  DetectedGameItem,
  DiscoveredCrashLog,
  DownloadMirror,
  DownloadTask,
  EnginePreset,
  FomodFileMapping,
  FrameworkStatusItem,
  GameConfig,
  GameProfile,
  InstalledMod,
  ModUpdateInfo,
  NexusRequirementItem,
  NexusRequirementsInstallResult,
  NexusRequirementStatus,
  OnlineModItem,
  PendingModInstallPrompt,
  PosterSearchResult,
  PreflightReport,
  ProcessCrashAlert,
} from '../../shared/types';
import { ENGINE_PRESETS } from '../../shared/types';
import {
  cleanSubdir,
  compareVersions,
  computeDependencyIssues,
  resolveModFileTargetPath,
} from '../../shared/conflicts';
import { OnlineSourcesService } from './onlineSources';
import { TranslatorService } from './translator';
import {
  analyzeCrashLogContent,
  decodeProcessExitCode,
  discoverCrashLogsForGame,
  readCrashLogSmart,
  runLaunchPreflight,
} from './crashDiagnostics';
import {
  KNOWN_GAMES_DB,
  findSteamExecutable,
  getSteamHeaderUrl,
  getSteamHeroUrl,
  inspectCustomGameFolder,
  matchKnownGame,
  readLocalImageAsDataUrl,
  scanInstalledPCGames,
  searchOfficialGamePosters,
} from './gameScanner';
import { setCloudflarePreferredConfig, setDohConfig } from './httpClient';
import {
  downloadFileAccelerated,
  testAcceleratedDownloadEngine,
} from './chunkedDownloader';
import {
  generateCloudflareHostsText,
  runCloudflareSpeedTest,
  testNexusViaCloudflareIp,
} from './cloudflareOptimizer';
import { testDohProvider } from './dohResolver';
import { extractArchiveStreaming, isSupportedArchivePath } from './archiveExtractor';
import { inspectExtractedArchive, type ArchiveInspectionResult } from './archiveInspector';

interface PendingInstallContext {
  prompt: PendingModInstallPrompt;
  gameId: string;
  modId: string;
  modStagingRoot: string;
  rawExtractDir: string;
  filesDir: string;
  baseName: string;
  inspection: ArchiveInspectionResult;
  metaOverride?: Partial<InstalledMod>;
  cleanupArchivePath?: string;
}

const ROOT_LOADER_FILENAMES = new Set([
  'winhttp.dll',
  'doorstop_config.ini',
  'dinput8.dll',
  'dxgi.dll',
  'version.dll',
  'bink2w64.dll',
  'binkw64.dll',
  'xinput1_3.dll',
  'd3d11.dll',
  'dsound.dll',
  'dwmapi.dll',
  'dwrite.dll',
  'd3dcompiler_46e.dll',
  'reshade.ini',
  'enbseries.ini',
  'enblocal.ini',
  'skse64_loader.exe',
  'skse_loader.exe',
  'sksevr_loader.exe',
  'f4se_loader.exe',
  'sfse_loader.exe',
  'nvse_loader.exe',
  'fose_loader.exe',
  'obse_loader.exe',
  'stardewmoddingapi.exe',
  'modengine2_launcher.exe',
  'launchmod_eldenring.bat',
  'loader.dll',
  'scripthookv.dll',
  'scripthookrdr2.dll',
  'ue4ss.dll',
]);

interface PersistedState {
  games: GameConfig[];
  modsByGame: Record<string, InstalledMod[]>;
  deployedByGame: Record<string, DeployedFileRecord[]>;
  deploymentRoots?: Record<string, DeploymentRoots>;
  modStagingRoots?: Record<string, string>;
  bisectByGame?: Record<string, BisectSession>;
  settings: AppSettings;
  logs: ActivityLogEntry[];
}

export interface ModEngineHooks {
  onDownloadUpdate?: (task: DownloadTask) => void;
  onDownloadRemoved?: (taskId: string) => void;
  onStateChange?: (state: AppStatePayload) => void;
  onProcessCrash?: (alert: ProcessCrashAlert) => void;
  onCfTestProgress?: (progress: import('../../shared/types').CloudflareTestProgress) => void;
  onInstallPrompt?: (prompt: PendingModInstallPrompt) => void;
}

function isWindowsConsoleSubsystemExe(filePath: string): boolean {
  if (process.platform !== 'win32' || !/\.exe$/i.test(filePath)) return false;
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const dos = Buffer.alloc(64);
    if (fs.readSync(fd, dos, 0, 64, 0) < 64 || dos.readUInt16LE(0) !== 0x5a4d) return false;
    const peOffset = dos.readUInt32LE(60);
    const peBuf = Buffer.alloc(96);
    if (fs.readSync(fd, peBuf, 0, 96, peOffset) < 94 || peBuf.readUInt32LE(0) !== 0x4550) return false;
    return peBuf.readUInt16LE(24 + 68) === 3;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function sanitizeSegment(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, '_').slice(0, 64).replace(/[. ]+$/, '');
  return !cleaned || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(cleaned) ? 'mod_' + cleaned : cleaned;
}

function walkFiles(dir: string, baseDir = dir): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`安装内容包含链接：${entry.name}`);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return results;
}

function findSubdirMatching(rootDir: string, suffixLower: string, maxDepth = 4): string | null {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    const rel = path.relative(rootDir, dir).replace(/\\/g, '/').toLowerCase();
    if (rel && (rel === suffixLower || rel.endsWith(`/${suffixLower}`))) {
      return path.relative(rootDir, dir).replace(/\\/g, '/');
    }
    if (depth >= maxDepth) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
        }
      }
    } catch {
      // ignore permission errors
    }
  }
  return null;
}

function findFileInTree(rootDir: string, fileNameLower: string, maxDepth = 4): string | null {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase() === fileNameLower) {
          return path.relative(rootDir, path.join(dir, entry.name)).replace(/\\/g, '/');
        }
        if (entry.isDirectory() && depth < maxDepth) {
          queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSizeBytes(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`安装内容包含链接：${entry.name}`);
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function buildDownloadErrorInfo(
  rawMessage: string,
  fallbackUrl?: string
): {
  error: string;
  errorHint: string;
  errorKind: 'missing-nexus-key' | 'nexus-free-nxm' | 'network' | 'generic';
  fallbackUrl?: string;
} {
  const cleaned = rawMessage
    .replace(/^Error:\s*/i, '')
    .replace(/^NEXUS_MISSING_API_KEY:\s*/i, '')
    .replace(/^NEXUS_FREE_USE_NXM(?:\[fileId=\d+\])?:\s*/i, '')
    .trim();

  if (rawMessage.includes('NEXUS_MISSING_API_KEY')) {
    return {
      error: cleaned || '需要配置 Nexus Personal API Key 才能下载',
      errorHint:
        '请点击「申请 Personal API Key」打开 Nexus 网页，一直滑到页面最底部找到 Personal API Key（不要选上方第三方软件 Key）生成并复制，再点「前往设置填写」保存即可。',
      errorKind: 'missing-nexus-key',
      fallbackUrl: 'https://next.nexusmods.com/settings/api-keys',
    };
  }

  if (rawMessage.includes('NEXUS_FREE_USE_NXM')) {
    return {
      error: cleaned || 'Nexus 免费账号需在默认浏览器点击 Slow Download',
      errorHint:
        '已在你的系统默认浏览器（Chrome / Edge）打开 Nexus 目标文件页：点击页面中的 Slow Download，浏览器会通过已自动注册的 nxm:// 协议唤起 Star_Modmanager 并启动内置 8 线程分片 + CDN 优选下载安装。',
      errorKind: 'nexus-free-nxm',
      fallbackUrl,
    };
  }
  if (/HTTP\s*401|HTTP\s*403|鉴权|API Key/i.test(cleaned)) {
    return {
      error: cleaned,
      errorHint:
        '下载链接权限校验失败或临时签名已过期：请检查设置中的 Personal API Key 是否有效，或重新从 Nexus 网页触发 Slow Download / nxm:// 下载。',
      errorKind: 'generic',
      fallbackUrl,
    };
  }
  if (/HTTP\s*404|未找到/i.test(cleaned)) {
    return {
      error: cleaned,
      errorHint: '远端文件链接已失效或被作者移除，请刷新模组列表并尝试安装最新版本。',
      errorKind: 'generic',
      fallbackUrl,
    };
  }
  if (/HTTP\s*429|rate\s*limit|限流/i.test(cleaned)) {
    return {
      error: cleaned,
      errorHint: '远端接口触发频率限制，已保留已下载分片进度，请稍等 10~30 秒后点击「继续续传」。',
      errorKind: 'network',
    };
  }
  if (/超时|timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|socket|断开|停滞|fetch failed/i.test(cleaned)) {
    return {
      error: cleaned,
      errorHint:
        '网络连接中断或节点响应缓慢：已自动保存磁盘断点进度（.starpart），建议前往「系统与接口」开启 Cloudflare 优选 IP 或 DoH 加密解析后点击「继续续传」。',
      errorKind: 'network',
    };
  }
  if (/zip|ADM-ZIP|Invalid or unsupported|END header/i.test(cleaned)) {
    return {
      error: cleaned,
      errorHint:
        '压缩包校验失败（可能是下载不完整，或该 Mod 为 .7z / .rar 格式而非 .zip）：可重试下载，或手动解压后直接将文件夹拖入窗口安装。',
      errorKind: 'generic',
      fallbackUrl,
    };
  }
  if (/已暂停下载/.test(cleaned)) {
    return {
      error: cleaned,
      errorHint: '已保存当前所有分片进度，随时点击「继续续传」即可从断点恢复下载。',
      errorKind: 'generic',
    };
  }
  return {
    error: cleaned || '下载或安装过程中发生未知错误',
    errorHint:
      '点击「继续续传」可从已保存的分片位置重试；若反复失败，建议前往「网络加速设置」测速优选节点或检查代理。',
    errorKind: 'generic',
    fallbackUrl,
  };
}

export class ModEngine {
  private userDataDir: string;
  private stateFile: string;
  private state: PersistedState;
  private isElectron: boolean;
  public online: OnlineSourcesService;
  public translator: TranslatorService;
  private hooks: ModEngineHooks;
  private tasks = new Map<string, DownloadTask>();
  private activeDownloads = new Map<string, AbortController>();
  private retryJobs = new Map<string, () => Promise<InstalledMod | null>>();
  private runningGames = new Map<string, Set<number>>();
  private pendingInstalls = new Map<string, PendingInstallContext>();

  constructor(userDataDir: string, isElectron: boolean, hooks: ModEngineHooks = {}) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.userDataDir = fs.realpathSync(userDataDir);
    this.isElectron = isElectron;
    this.hooks = hooks;
    this.stateFile = path.join(this.userDataDir, 'star-modmanager-state.json');
    this.translator = new TranslatorService(this.userDataDir);
    this.online = new OnlineSourcesService(this.userDataDir, this.translator);
    this.state = this.loadState();
    fs.mkdirSync(this.state.settings.stagingRoot, { recursive: true });
    setCloudflarePreferredConfig(
      Boolean(this.state.settings.cfPreferredEnabled),
      this.state.settings.cfPreferredIp || ''
    );
    setDohConfig(
      Boolean(this.state.settings.dohEnabled),
      this.state.settings.dohProvider || 'alidns',
      this.state.settings.dohCustomUrl || ''
    );
  }

  private createDefaultState(): PersistedState {
    const now = new Date().toISOString();
    const mkProfile = (id: string, name: string, desc: string): GameProfile => ({
      id,
      name,
      description: desc,
      enabledModIds: [],
      loadOrder: [],
      createdAt: now,
      updatedAt: now,
    });

    const lethalProfile = mkProfile('prof_lc_default', '默认联机方案', '常规联机与体验增强 Mod 组合');
    const valheimProfile = mkProfile('prof_vh_default', '北欧探险方案', '画质与便捷功能增强组合');
    const starfieldProfile = mkProfile('prof_sf_default', '星海探索方案', '界面优化、飞船建造与材质增强');

    return {
      games: [
        {
          id: 'game_lethal_company',
          name: 'Lethal Company',
          subtitle: '致命公司 · Thunderstore 热门生态',
          engine: 'bepinex',
          installPath: '',
          modSubdir: 'BepInEx/plugins',
          executablePath: 'Lethal Company.exe',
          steamAppId: '1966720',
          coverImage: getSteamHeroUrl('1966720'),
          thumbImage: getSteamHeaderUrl('1966720'),
          accentTint: '#E07A5F',
          deployMethod: 'hardlink',
          thunderstoreCommunity: 'lethal-company',
          nexusDomain: 'lethalcompany',
          activeProfileId: lethalProfile.id,
          profiles: [
            lethalProfile,
            mkProfile('prof_lc_vanilla', '原版纯净', '关闭所有 Mod 的纯净启动方案'),
          ],
          hasPendingChanges: false,
        },
        {
          id: 'game_valheim',
          name: 'Valheim',
          subtitle: '英灵神殿 · 维京生存建造',
          engine: 'bepinex',
          installPath: '',
          modSubdir: 'BepInEx/plugins',
          executablePath: 'valheim.exe',
          steamAppId: '892970',
          coverImage: getSteamHeroUrl('892970'),
          thumbImage: getSteamHeaderUrl('892970'),
          accentTint: '#4DB6AC',
          deployMethod: 'hardlink',
          thunderstoreCommunity: 'valheim',
          nexusDomain: 'valheim',
          activeProfileId: valheimProfile.id,
          profiles: [valheimProfile],
          hasPendingChanges: false,
        },
        {
          id: 'game_starfield',
          name: 'Starfield',
          subtitle: '星空 · Bethesda Data / Nexus 生态',
          engine: 'bethesda',
          installPath: '',
          modSubdir: 'Data',
          executablePath: 'Starfield.exe',
          steamAppId: '1716740',
          coverImage: getSteamHeroUrl('1716740'),
          thumbImage: getSteamHeaderUrl('1716740'),
          accentTint: '#F0B44C',
          deployMethod: 'hardlink',
          thunderstoreCommunity: '',
          nexusDomain: 'starfield',
          activeProfileId: starfieldProfile.id,
          profiles: [starfieldProfile],
          hasPendingChanges: false,
        },
      ],
      modsByGame: {
        game_lethal_company: [],
        game_valheim: [],
        game_starfield: [],
      },
      deployedByGame: {},
      settings: {
        stagingRoot: path.join(this.userDataDir, 'staging'),
        defaultDeployMethod: 'hardlink',
        autoDeployOnInstall: true,
        nexusApiKey: '',
        nxmProtocolRegistered: false,
        customFeeds: [],
        preferredView: 'list',
        downloadMultiThreadEnabled: true,
        downloadThreads: 8,
        downloadCdnRaceEnabled: true,
        autoDeleteDownloadedArchive: true,
      },
      logs: [
        {
          id: uid('log'),
          timestamp: now,
          level: 'info',
          title: 'Star_Modmanager 已初始化',
          detail: '支持 Thunderstore 免配置极速直连、Nexus Mods API / nxm://、框架一键部署与更新检查。',
        },
      ],
    };
  }

  private loadState(): PersistedState {
    if (fs.existsSync(this.stateFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf-8')) as PersistedState;
        if (parsed && Array.isArray(parsed.games) && parsed.settings) {
          // Upgrade legacy generic placeholder covers (./covers/*.jpg) to real official game posters
          let migrated = false;
          for (const g of parsed.games) {
            if (!g.coverImage || g.coverImage.startsWith('./covers/')) {
              const known = matchKnownGame(g.name, g.steamAppId);
              if (known) {
                g.steamAppId = known.steamAppId;
                g.coverImage = getSteamHeroUrl(known.steamAppId);
                g.thumbImage = getSteamHeaderUrl(known.steamAppId);
                migrated = true;
              }
            }
          }
          for (const g of parsed.games) {
            const session = parsed.bisectByGame?.[g.id];
            if (session && !session.profileId) { session.profileId = g.activeProfileId; migrated = true; }
          }
          if (migrated) this.saveState(parsed);
          return parsed;
        }
      } catch (error) {
        throw new Error(`无法读取管理器状态，原文件已保留：${this.stateFile}（${error}）`);
      }
      throw new Error(`管理器状态格式异常，原文件已保留：${this.stateFile}`);
    }
    const fresh = this.createDefaultState();
    this.saveState(fresh);
    return fresh;
  }

  private saveState(target = this.state): void {
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(target, null, 2), 'utf-8');
    fs.renameSync(tmp, this.stateFile);
  }

  private addLog(level: ActivityLogEntry['level'], title: string, detail?: string): void {
    this.state.logs.unshift({
      id: uid('log'),
      timestamp: new Date().toISOString(),
      level,
      title,
      detail,
    });
    if (this.state.logs.length > 100) {
      this.state.logs.length = 100;
    }
  }

  private emitState(): void {
    this.saveState();
    this.hooks.onStateChange?.(this.getState());
  }

  private emitTask(task: DownloadTask): void {
    this.tasks.set(task.id, task);
    this.hooks.onDownloadUpdate?.({ ...task });
  }

  getState(): AppStatePayload {
    return {
      games: this.state.games,
      modsByGame: this.state.modsByGame,
      deployedByGame: this.state.deployedByGame,
      settings: this.state.settings,
      logs: this.state.logs,
      isElectron: this.isElectron,
      appVersion: '1.0.0',
    };
  }

  getTasks(): DownloadTask[] {
    return Array.from(this.tasks.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  /**
   * 清理下载队列里已经结束的任务（失败 / 已完成 / 全部可见任务）。
   * 用户填好 API Key 或装完 Mod 之后，右上角的红色「N 失败」徽章可以一键消掉。
   * 正在下载/解压/部署中的任务永远不会被清掉。
   */
  clearDownloadTasks(options: {
    scope?: 'error' | 'finished' | 'all';
    taskIds?: string[];
  } = {}): { removedIds: string[]; removedCount: number } {
    const scope = options.scope ?? 'error';
    const wanted = options.taskIds && options.taskIds.length > 0 ? new Set(options.taskIds) : null;
    const removable = (task: DownloadTask): boolean => {
      if (task.status === 'downloading' || task.status === 'extracting' || task.status === 'deploying') {
        return false;
      }
      if (scope === 'all') return true;
      if (scope === 'error') return task.status === 'error';
      return task.status === 'error' || task.status === 'completed';
    };

    const removedIds: string[] = [];
    for (const [id, task] of Array.from(this.tasks.entries())) {
      if (wanted && !wanted.has(id)) continue;
      if (!removable(task)) continue;
      this.tasks.delete(id);
      this.retryJobs.delete(id);
      this.activeDownloads.delete(id);
      removedIds.push(id);
      this.hooks.onDownloadRemoved?.(id);
    }
    return { removedIds, removedCount: removedIds.length };
  }

  /** 用户填好 Nexus API Key 后，自动清掉所有因缺 Key 而失败的任务，避免红点长期残留 */
  private clearMissingKeyTasks(): number {
    const ids = Array.from(this.tasks.values())
      .filter((t) => t.status === 'error' && t.errorKind === 'missing-nexus-key')
      .map((t) => t.id);
    if (ids.length === 0) return 0;
    return this.clearDownloadTasks({ scope: 'error', taskIds: ids }).removedCount;
  }

  private getGameOrThrow(gameId: string): GameConfig {
    const game = this.state.games.find((g) => g.id === gameId);
    if (!game) throw new Error(`未找到游戏配置: ${gameId}`);
    return game;
  }

  private getActiveProfile(game: GameConfig): GameProfile {
    const found = game.profiles.find((p) => p.id === game.activeProfileId);
    if (found) return found;
    if (game.profiles[0]) {
      game.activeProfileId = game.profiles[0].id;
      return game.profiles[0];
    }
    const now = new Date().toISOString();
    const created: GameProfile = {
      id: uid('prof'),
      name: '默认方案',
      enabledModIds: [],
      loadOrder: [],
      createdAt: now,
      updatedAt: now,
    };
    game.profiles.push(created);
    game.activeProfileId = created.id;
    return created;
  }

  private getModStagingDir(gameId: string, modId: string): string {
    return inside(this.state.modStagingRoots?.[modId] ?? this.state.settings.stagingRoot, gameId + '/' + modId);
  }

  private getBackupDir(gameId: string): string {
    const base = fs.existsSync(this.state.settings.stagingRoot)
      ? fs.realpathSync(this.state.settings.stagingRoot)
      : path.resolve(this.state.settings.stagingRoot);
    return path.join(base, '_backups', gameId);
  }

  // ==================== Game CRUD ====================

  addGame(input: {
    name: string;
    subtitle?: string;
    engine: EnginePreset;
    installPath: string;
    modSubdir?: string;
    executablePath?: string;
    coverImage?: string;
    thumbImage?: string;
    steamAppId?: string;
    storeSource?: 'steam' | 'epic' | 'xbox' | 'gog' | 'manual';
    deployMethod?: DeployMethod;
    thunderstoreCommunity?: string;
    nexusDomain?: string;
    customFeedUrl?: string;
  }): GameConfig {
    const now = new Date().toISOString();
    const profileId = uid('prof');
    const gameId = uid('game');
    const preset = ENGINE_PRESETS[input.engine] ?? ENGINE_PRESETS.universal;
    const known = matchKnownGame(input.name, input.steamAppId);
    const resolvedAppId = input.steamAppId || known?.steamAppId;

    const coverImage =
      input.coverImage && !input.coverImage.startsWith('./covers/')
        ? input.coverImage
        : resolvedAppId
          ? getSteamHeroUrl(resolvedAppId)
          : input.coverImage || './covers/star-voyager.jpg';

    const thumbImage =
      input.thumbImage || (resolvedAppId ? getSteamHeaderUrl(resolvedAppId) : coverImage);

    const newGame: GameConfig = {
      id: gameId,
      name: input.name.trim() || '自定义游戏',
      subtitle: input.subtitle?.trim() || preset.label,
      engine: input.engine,
      installPath: input.installPath.trim(),
      modSubdir: input.modSubdir !== undefined ? input.modSubdir.trim() : preset.defaultSubdir,
      executablePath: input.executablePath?.trim() || '',
      coverImage,
      thumbImage,
      steamAppId: resolvedAppId,
      storeSource: input.storeSource || 'manual',
      accentTint: '#F0B44C',
      deployMethod: input.deployMethod ?? this.state.settings.defaultDeployMethod,
      thunderstoreCommunity: input.thunderstoreCommunity?.trim() || known?.thunderstoreCommunity || '',
      nexusDomain: input.nexusDomain?.trim() || known?.nexusDomain || '',
      customFeedUrl: input.customFeedUrl?.trim() || '',
      activeProfileId: profileId,
      profiles: [
        {
          id: profileId,
          name: '默认方案',
          description: '主配置方案',
          enabledModIds: [],
          loadOrder: [],
          createdAt: now,
          updatedAt: now,
        },
      ],
      hasPendingChanges: false,
    };

    this.state.games.push(newGame);
    this.state.modsByGame[gameId] = [];
    this.addLog('success', `已添加游戏：${newGame.name}`, newGame.installPath || '待指定游戏目录');
    this.emitState();
    return newGame;
  }

  // ==================== Auto-Scan Installed PC Games & Official Posters ====================

  async scanInstalledGames(): Promise<DetectedGameItem[]> {
    const found = await scanInstalledPCGames(this.state.games);
    this.addLog('info', `本机游戏扫描完成`, `共发现 ${found.length} 款已安装游戏`);
    this.emitState();
    return found;
  }

  importDetectedGames(items: DetectedGameItem[]): GameConfig[] {
    const imported: GameConfig[] = [];
    for (const item of items) {
      // Check if an existing preset matches by steamAppId or name -> bind real path & official poster!
      const existing = this.state.games.find(
        (g) =>
          (item.steamAppId && g.steamAppId === item.steamAppId) ||
          g.name.trim().toLowerCase() === item.name.trim().toLowerCase() ||
          (g.installPath &&
            path.resolve(g.installPath).toLowerCase() === path.resolve(item.installPath).toLowerCase())
      );

      if (existing) {
        this.beforePathChange(existing, item.installPath);
        existing.installPath = item.installPath;
        existing.executablePath = item.executablePath || existing.executablePath;
        existing.engine = item.engine;
        existing.modSubdir = item.modSubdir;
        existing.coverImage = item.coverImage;
        existing.thumbImage = item.thumbImage;
        existing.steamAppId = item.steamAppId;
        existing.storeSource = item.storeSource;
        existing.isSandbox = false;
        if (item.thunderstoreCommunity && !existing.thunderstoreCommunity) {
          existing.thunderstoreCommunity = item.thunderstoreCommunity;
        }
        if (item.nexusDomain && !existing.nexusDomain) {
          existing.nexusDomain = item.nexusDomain;
        }
        imported.push(existing);
      } else {
        const added = this.addGame({
          name: item.name,
          engine: item.engine,
          installPath: item.installPath,
          modSubdir: item.modSubdir,
          executablePath: item.executablePath,
          coverImage: item.coverImage,
          thumbImage: item.thumbImage,
          steamAppId: item.steamAppId,
          storeSource: item.storeSource,
          thunderstoreCommunity: item.thunderstoreCommunity,
          nexusDomain: item.nexusDomain,
        });
        imported.push(added);
      }
    }
    this.addLog('success', `已导入/同步 ${imported.length} 款本机已安装游戏`);
    this.emitState();
    return imported;
  }

  async searchOfficialPosters(query: string): Promise<PosterSearchResult[]> {
    return searchOfficialGamePosters(query);
  }

  readLocalPosterImage(filePath: string): string {
    return readLocalImageAsDataUrl(filePath);
  }

  inspectGameFolder(folderPath: string) {
    return inspectCustomGameFolder(folderPath);
  }

  private legacyRootMatches(gameId: string, root: string): boolean {
    const mods = new Map((this.state.modsByGame[gameId] ?? []).map(mod => [mod.id, mod]));
    return (this.state.deployedByGame[gameId] ?? []).some(rec => {
      const mod = mods.get(rec.modId);
      const rel = mod?.files.find(file => resolveModFileTargetPath(mod, file).toLowerCase() === rec.relativePath.toLowerCase());
      return Boolean(rel && matchesLegacyFile(root, rec, inside(this.getModStagingDir(gameId, rec.modId), 'files/' + rel)));
    });
  }

  private beforePathChange(game: GameConfig, next: string) {
    if (path.resolve(game.installPath).toLowerCase() === path.resolve(next).toLowerCase()) return;
    if (this.state.deployedByGame[game.id]?.length) {
      if (!this.state.deploymentRoots?.[game.id] && !this.legacyRootMatches(game.id, game.installPath) &&
          this.legacyRootMatches(game.id, next)) {
        (this.state.deploymentRoots ??= {})[game.id] = { game: fs.realpathSync(next), backups: this.getBackupDir(game.id) };
      }
      this.purgeGame(game.id);
    }
    game.hasPendingChanges = this.getActiveProfile(game).enabledModIds.length > 0;
  }

  updateGame(gameId: string, patch: Partial<GameConfig>): GameConfig {
    const game = this.getGameOrThrow(gameId);
    if (patch.modSubdir !== undefined) checkRelative(patch.modSubdir, true);
    if (patch.installPath !== undefined) this.beforePathChange(game, patch.installPath);
    Object.assign(game, {
      ...patch,
      id: game.id,
      profiles: patch.profiles ?? game.profiles,
    });
    this.addLog('info', `已更新游戏配置：${game.name}`);
    this.emitState();
    return game;
  }

  deleteGame(gameId: string): void {
    const game = this.getGameOrThrow(gameId);
    if (this.state.deployedByGame[gameId]?.length) this.purgeGame(gameId);
    const oldMods = this.state.modsByGame[gameId] ?? [];
    for (const mod of oldMods) {
      const modDir = this.getModStagingDir(gameId, mod.id);
      if (fs.existsSync(modDir)) {
        fs.rmSync(modDir, { recursive: true, force: true });
      }
      if (this.state.modStagingRoots) delete this.state.modStagingRoots[mod.id];
    }
    this.state.games = this.state.games.filter((g) => g.id !== gameId);
    delete this.state.modsByGame[gameId];
    delete this.state.deployedByGame[gameId];
    if (this.state.deploymentRoots) delete this.state.deploymentRoots[gameId];
    if (this.state.bisectByGame) delete this.state.bisectByGame[gameId];
    const stagingGameDir = inside(this.state.settings.stagingRoot, gameId);
    if (fs.existsSync(stagingGameDir)) {
      fs.rmSync(stagingGameDir, { recursive: true, force: true });
    }
    this.addLog('warn', `已从游戏库移除：${game.name}`);
    this.emitState();
  }

  // ==================== Framework Detection & One-Click Install ====================

  private getBethesdaGameMeta(game: GameConfig): {
    label: string;
    iniName: string;
    myGamesFolder: string;
    loaderExe: string;
    seName: string;
    seGuideUrl: string;
    needsArchiveIni: boolean;
  } {
    const idStr = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();
    if (/489830|skyrim/.test(idStr)) {
      return {
        label: 'Skyrim SE/AE',
        iniName: 'SkyrimCustom.ini',
        myGamesFolder: 'Skyrim Special Edition',
        loaderExe: 'skse64_loader.exe',
        seName: 'SKSE64 脚本扩展框架',
        seGuideUrl: 'https://www.nexusmods.com/skyrimspecialedition/mods/30379',
        needsArchiveIni: false,
      };
    }
    if (/377160|fallout\s*4|fallout4/.test(idStr)) {
      return {
        label: 'Fallout 4',
        iniName: 'Fallout4Custom.ini',
        myGamesFolder: 'Fallout4',
        loaderExe: 'f4se_loader.exe',
        seName: 'F4SE 辐射4 脚本扩展框架',
        seGuideUrl: 'https://www.nexusmods.com/fallout4/mods/42147',
        needsArchiveIni: true,
      };
    }
    if (/22380|new\s*vegas|newvegas/.test(idStr)) {
      return {
        label: 'Fallout: New Vegas',
        iniName: 'FalloutCustom.ini',
        myGamesFolder: 'FalloutNV',
        loaderExe: 'nvse_loader.exe',
        seName: 'xNVSE 新维加斯脚本扩展框架',
        seGuideUrl: 'https://github.com/xNVSE/NVSE/releases',
        needsArchiveIni: true,
      };
    }
    if (/22330|oblivion/.test(idStr)) {
      return {
        label: 'Oblivion',
        iniName: 'Oblivion.ini',
        myGamesFolder: 'Oblivion',
        loaderExe: 'obse_loader.exe',
        seName: 'OBSE 上古卷轴4 脚本扩展框架',
        seGuideUrl: 'https://github.com/llde/xOBSE/releases',
        needsArchiveIni: true,
      };
    }
    return {
      label: 'Starfield',
      iniName: 'StarfieldCustom.ini',
      myGamesFolder: 'Starfield',
      loaderExe: 'sfse_loader.exe',
      seName: 'SFSE 星空脚本扩展框架',
      seGuideUrl: 'https://www.nexusmods.com/starfield/mods/106',
      needsArchiveIni: true,
    };
  }

  private getReFrameworkAssetFilter(game: GameConfig): { filter?: RegExp; tag: string } {
    const idStr = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();
    if (/2246340|wilds|荒野/.test(idStr)) return { filter: /^MHWILDS\.zip$/i, tag: 'MHWILDS' };
    if (/1446780|rise|崛起/.test(idStr)) return { filter: /^MHR\.zip$/i, tag: 'MHR' };
    if (/2050650|residentevil4|re4|生化危机\s*4/.test(idStr)) return { filter: /^RE4\.zip$/i, tag: 'RE4' };
    if (/883710|residentevil2|re2|生化危机\s*2/.test(idStr)) return { filter: /^RE2\.zip$/i, tag: 'RE2' };
    if (/952060|residentevil3|re3|生化危机\s*3/.test(idStr)) return { filter: /^RE3\.zip$/i, tag: 'RE3' };
    if (/1196590|village|re8|生化危机\s*8/.test(idStr)) return { filter: /^RE8\.zip$/i, tag: 'RE8' };
    if (/418370|biohazard|re7|生化危机\s*7/.test(idStr)) return { filter: /^RE7\.zip$/i, tag: 'RE7' };
    if (/2054970|dragonsdogma2|dd2|龙之信条/.test(idStr)) return { filter: /^DD2\.zip$/i, tag: 'DD2' };
    if (/601150|dmc5|devil\s*may\s*cry/.test(idStr)) return { filter: /^DMC5\.zip$/i, tag: 'DMC5' };
    if (/1364780|streetfighter6|sf6|街霸/.test(idStr)) return { filter: /^SF6\.zip$/i, tag: 'SF6' };
    return { filter: undefined, tag: 'RE Engine' };
  }

  private getBepInExPackageSpec(game: GameConfig): { owner: string; pkgName: string; label: string } {
    const slug = (game.thunderstoreCommunity || game.nexusDomain || '').toLowerCase();
    if (slug.includes('valheim')) {
      return { owner: 'denikson', pkgName: 'BepInExPack_Valheim', label: 'BepInExPack Valheim' };
    }
    if (slug.includes('v-rising') || slug.includes('vrising')) {
      return { owner: 'BepInEx', pkgName: 'BepInExPack_V_Rising', label: 'BepInExPack V Rising (IL2CPP)' };
    }
    if (slug.includes('subnautica')) {
      return { owner: 'toebeann', pkgName: 'BepInExPack_Subnautica', label: 'BepInExPack Subnautica' };
    }
    if (slug.includes('riskofrain2')) {
      return { owner: 'bbepis', pkgName: 'BepInExPack', label: 'BepInExPack RoR2' };
    }
    if (slug.includes('dyson')) {
      return { owner: 'xiaoye97', pkgName: 'BepInEx', label: 'BepInEx (戴森球计划)' };
    }
    return { owner: 'BepInEx', pkgName: 'BepInExPack', label: 'BepInEx 5 核心框架' };
  }

  checkFrameworksForGame(gameId: string): FrameworkStatusItem[] {
    const game = this.getGameOrThrow(gameId);
    const root = game.installPath && fs.existsSync(game.installPath) ? game.installPath : '';
    const mods = this.state.modsByGame[gameId] ?? [];
    const gameSig = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();

    const hasModNamed = (pattern: RegExp) =>
      mods.some((m) => pattern.test(m.name) || (m.fullName && pattern.test(m.fullName)));

    if (game.engine === 'bepinex') {
      const corePath =
        (root && findFileInTree(root, 'bepinex.core.dll', 4)) ||
        (root && fs.existsSync(path.join(root, 'winhttp.dll')) ? 'winhttp.dll' : null);
      const spec = this.getBepInExPackageSpec(game);

      return [
        {
          id: 'bepinex',
          name: spec.label,
          subtitle: 'Unity 游戏 Mod 加载器（winhttp.dll + doorstop）',
          description:
            '绝大多数 Unity / Thunderstore 模组的运行前置。将自动匹配当前游戏拉取正确版本并部署至游戏根目录。',
          installed: Boolean(corePath) || hasModNamed(/bepinexpack|bepinex/i),
          detectedPath: corePath || (hasModNamed(/bepinexpack|bepinex/i) ? '已入库（待部署）' : undefined),
          canAutoInstall: true,
          installLabel: `一键安装 ${spec.label}`,
          targetHint: '游戏根目录 (/)',
          guideUrl: `https://thunderstore.io/c/${game.thunderstoreCommunity || 'lethal-company'}/p/${spec.owner}/${spec.pkgName}/`,
        },
      ];
    }

    if (game.engine === 'unreal') {
      const ue4ssPath =
        (root && findFileInTree(root, 'ue4ss.dll', 5)) ||
        (root && findFileInTree(root, 'dwmapi.dll', 5));
      const paksModsPath = root ? findSubdirMatching(root, '~mods', 5) : null;

      return [
        {
          id: 'ue4ss',
          name: 'RE-UE4SS 虚幻脚本框架',
          subtitle: 'Unreal Engine 蓝图/Lua 模组运行时',
          description:
            '用于加载虚幻引擎 Lua/LogicMods 脚本模组。点击一键安装将从 GitHub 拉取最新版并自动放入 Binaries/Win64。',
          installed: Boolean(ue4ssPath) || hasModNamed(/ue4ss/i),
          detectedPath: ue4ssPath || undefined,
          canAutoInstall: true,
          installLabel: '一键拉取 GitHub 最新版',
          targetHint: 'Binaries/Win64',
          guideUrl: 'https://github.com/UE4SS-RE/RE-UE4SS/releases',
        },
        {
          id: 'unreal-mods-dir',
          name: '~mods 资产挂载目录',
          subtitle: game.modSubdir || 'Content/Paks/~mods',
          description: '虚幻引擎常规 .pak / .ucas / .utoc 替换类模组的标准生效目录。',
          installed: Boolean(paksModsPath),
          detectedPath: paksModsPath || undefined,
          canAutoInstall: true,
          installLabel: '一键创建 ~mods 目录',
          targetHint: game.modSubdir || 'Content/Paks/~mods',
        },
      ];
    }

    if (game.engine === 'bethesda') {
      const bMeta = this.getBethesdaGameMeta(game);
      const loaderFound = root
        ? findFileInTree(root, bMeta.loaderExe, 2) ||
          findFileInTree(root, 'skse64_loader.exe', 2) ||
          findFileInTree(root, 'f4se_loader.exe', 2) ||
          findFileInTree(root, 'sfse_loader.exe', 2) ||
          findFileInTree(root, 'nvse_loader.exe', 2)
        : null;

      const myGamesIni = path.join(os.homedir(), 'Documents', 'My Games', bMeta.myGamesFolder, bMeta.iniName);
      const rootIni = root ? path.join(root, bMeta.iniName) : '';
      const checkIniValid = (p: string) => {
        try {
          return Boolean(p && fs.existsSync(p) && /bInvalidateOlderFiles\s*=\s*1/i.test(fs.readFileSync(p, 'utf-8')));
        } catch {
          return false;
        }
      };
      const detectedIni = checkIniValid(myGamesIni)
        ? `Documents/My Games/${bMeta.myGamesFolder}/${bMeta.iniName}`
        : checkIniValid(rootIni)
          ? bMeta.iniName
          : undefined;

      const items: FrameworkStatusItem[] = [
        {
          id: 'script-extender',
          name: bMeta.seName,
          subtitle: `${bMeta.loaderExe} · DLL 插件加载与启动前置`,
          description:
            `高级脚本 / DLL 类 Mod 依赖 ${bMeta.seName}。安装后点击「启动游戏」将自动优先通过 ${bMeta.loaderExe} 拉起游戏确保全部 Mod 生效。`,
          installed: Boolean(loaderFound),
          detectedPath: loaderFound || undefined,
          canAutoInstall: false,
          installLabel: '打开官方下载页',
          targetHint: '游戏根目录 (/)',
          guideUrl: bMeta.seGuideUrl,
        },
      ];

      if (bMeta.needsArchiveIni) {
        items.unshift({
          id: 'bethesda-archive',
          name: `${bMeta.label} 松散文件开关`,
          subtitle: `${bMeta.iniName} · bInvalidateOlderFiles=1`,
          description:
            `${bMeta.label} 加载 Data/ 目录下松散材质、模型与界面 Mod 必须开启此 INI 配置，否则 Mod 不会在游戏内生效。`,
          installed: Boolean(detectedIni),
          detectedPath: detectedIni,
          canAutoInstall: true,
          installLabel: `一键写入 ${bMeta.iniName}`,
          targetHint: `Documents/My Games/${bMeta.myGamesFolder}/${bMeta.iniName}`,
        });
      }

      return items;
    }

    if (game.engine === 're-engine') {
      const refPath = root && fs.existsSync(path.join(root, 'dinput8.dll')) ? 'dinput8.dll' : null;
      const reSpec = this.getReFrameworkAssetFilter(game);
      return [
        {
          id: 'reframework',
          name: `REFramework 核心框架 (${reSpec.tag})`,
          subtitle: 'dinput8.dll · Lua 与松散文件加载器',
          description: `卡普空 RE 引擎必备框架，自动匹配 ${reSpec.tag} 专属版本并解锁松散文件加载与脚本扩展。`,
          installed: Boolean(refPath) || hasModNamed(/reframework/i),
          detectedPath: refPath || undefined,
          canAutoInstall: true,
          installLabel: `一键拉取 ${reSpec.tag} 最新版`,
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://github.com/praydog/REFramework/releases',
        },
      ];
    }

    const targetDir = root && game.modSubdir ? path.join(root, game.modSubdir) : root;
    const universalDirItem: FrameworkStatusItem = {
      id: 'universal-dir',
      name: '目标 Mod 目录检查',
      subtitle: game.modSubdir || '游戏根目录',
      description: '确保目标目录存在且具备写入权限，单 Mod 可在详情面板单独指定不同子目录。',
      installed: Boolean(targetDir && fs.existsSync(targetDir)),
      detectedPath: targetDir && fs.existsSync(targetDir) ? game.modSubdir || '/' : undefined,
      canAutoInstall: true,
      installLabel: '创建目标目录',
      targetHint: game.modSubdir || '/',
    };

    if (/413150|stardew/.test(gameSig)) {
      const smapiExe =
        root && fs.existsSync(path.join(root, 'StardewModdingAPI.exe'))
          ? 'StardewModdingAPI.exe'
          : null;
      return [
        {
          id: 'smapi',
          name: 'SMAPI 星露谷核心加载器',
          subtitle: 'StardewModdingAPI.exe · 星露谷模组运行前置',
          description:
            '星露谷所有 SMAPI 模组都必须安装 SMAPI 并通过它启动游戏才会生效。支持免登录直接从 GitHub 拉取官方最新版。',
          installed: Boolean(smapiExe),
          detectedPath: smapiExe || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 SMAPI (GitHub)',
          targetHint: '官方安装向导 (install on Windows.bat)',
          guideUrl: 'https://github.com/Pathoschild/SMAPI/releases',
        },
        universalDirItem,
      ];
    }

    if (/1091500|cyberpunk/.test(gameSig)) {
      const cetFound = root && fs.existsSync(path.join(root, 'bin', 'x64', 'plugins', 'cyber_engine_tweaks.asi'))
        ? 'bin/x64/plugins/cyber_engine_tweaks.asi'
        : null;
      const red4extFound = root && fs.existsSync(path.join(root, 'red4ext', 'RED4ext.dll'))
        ? 'red4ext/RED4ext.dll'
        : null;
      return [
        {
          id: 'cet',
          name: 'Cyber Engine Tweaks (CET)',
          subtitle: '赛博朋克 2077 核心脚本与控制台框架',
          description: '绝大多数 2077 功能型与 Lua Mod 的必备前置。支持免登录从 GitHub 一键下载并部署至游戏根目录。',
          installed: Boolean(cetFound) || hasModNamed(/cyber\s*engine\s*tweaks|\bcet\b/i),
          detectedPath: cetFound || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 CET (GitHub)',
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://github.com/maximegmd/CyberEngineTweaks/releases',
        },
        {
          id: 'red4ext',
          name: 'RED4ext 扩展加载器',
          subtitle: 'ArchiveXL / TweakXL 等插件底层前置',
          description: '支持 2077 原生 DLL 插件生态的核心框架。支持免登录从 GitHub 一键下载部署。',
          installed: Boolean(red4extFound) || hasModNamed(/red4ext/i),
          detectedPath: red4extFound || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 RED4ext (GitHub)',
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://github.com/WopsS/RED4ext/releases',
        },
        universalDirItem,
      ];
    }

    if (/1245620|elden\s*ring|eldenring/.test(gameSig)) {
      const me2Found = root
        ? findFileInTree(root, 'modengine2_launcher.exe', 3) ||
          findFileInTree(root, 'launchmod_eldenring.bat', 3)
        : null;
      return [
        {
          id: 'modengine2',
          name: 'ModEngine 2 加载器',
          subtitle: '艾尔登法环免封号离线 Mod 启动框架',
          description: '艾尔登法环加载 Game/mods 下替换与大修 Mod 的标准启动器。安装后点击「启动游戏」将自动通过 ModEngine 2 启动。',
          installed: Boolean(me2Found) || hasModNamed(/modengine\s*2/i),
          detectedPath: me2Found || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 ModEngine 2 (GitHub)',
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://github.com/soulsmods/ModEngine2/releases',
        },
        universalDirItem,
      ];
    }

    if (/1086940|baldur|bg3/.test(gameSig)) {
      const bg3seFound = root && fs.existsSync(path.join(root, 'bin', 'DWrite.dll'))
        ? 'bin/DWrite.dll'
        : null;
      return [
        {
          id: 'bg3se',
          name: "Baldur's Gate 3 Script Extender",
          subtitle: 'bin/DWrite.dll · 博德之门 3 脚本扩展前置',
          description: '博德之门 3 进阶脚本、职业与功能类 Mod 的核心前置。支持免登录从 GitHub 一键拉取部署至 bin/。',
          installed: Boolean(bg3seFound) || hasModNamed(/script\s*extender|bg3se/i),
          detectedPath: bg3seFound || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 BG3SE (GitHub)',
          targetHint: 'bin/',
          guideUrl: 'https://github.com/Norbyte/bg3se/releases',
        },
        universalDirItem,
      ];
    }

    if (/582010|monsterhunterworld|monster\s*hunter.*world/.test(gameSig)) {
      const loaderFound =
        root && (fs.existsSync(path.join(root, 'loader.dll')) || fs.existsSync(path.join(root, 'dinput8.dll')))
          ? fs.existsSync(path.join(root, 'loader.dll'))
            ? 'loader.dll'
            : 'dinput8.dll'
          : null;
      return [
        {
          id: 'mhw-stracker',
          name: "Stracker's Loader 核心前置",
          subtitle: '怪物猎人：世界 nativePC 与插件加载器',
          description: '怪物猎人：世界冰原加载复杂任务、技能与插件 Mod 的必备前置。',
          installed: Boolean(loaderFound) || hasModNamed(/stracker/i),
          detectedPath: loaderFound || undefined,
          canAutoInstall: false,
          installLabel: '打开 Nexus 下载页',
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://www.nexusmods.com/monsterhunterworld/mods/1982',
        },
        universalDirItem,
      ];
    }

    if (/2379780|balatro/.test(gameSig)) {
      const lovelyFound = root && fs.existsSync(path.join(root, 'version.dll')) ? 'version.dll' : null;
      return [
        {
          id: 'lovely',
          name: 'Lovely Injector (Balatro)',
          subtitle: 'version.dll · Steamodded 底层注入框架',
          description: 'Balatro 加载 Steamodded 及绝大多数 Mod 的必备注入器，支持从 GitHub 免登录一键安装。',
          installed: Boolean(lovelyFound) || hasModNamed(/lovely/i),
          detectedPath: lovelyFound || undefined,
          canAutoInstall: true,
          installLabel: '免登录拉取 Lovely (GitHub)',
          targetHint: '游戏根目录 (/)',
          guideUrl: 'https://github.com/ethangreen-dev/lovely-injector/releases',
        },
        universalDirItem,
      ];
    }

    return [universalDirItem];
  }

  private async installGitHubFrameworkZip(
    gameId: string,
    opts: {
      id: string;
      repo: string;
      assetFilter?: RegExp;
      name: string;
      author: string;
      summary: string;
      forceTargetSubdir: string;
    }
  ): Promise<{ message: string }> {
    const rel = await this.online.fetchLatestGitHubReleaseZip(opts.repo, opts.assetFilter);
    const synthetic: OnlineModItem = {
      id: `framework_${opts.id}`,
      source: 'custom-url',
      name: `${opts.name} ${rel.version}`,
      fullName: `${opts.author}-${opts.name}`,
      author: opts.author,
      summary: opts.summary,
      description: `来自 GitHub Release (${rel.assetName})`,
      version: rel.version,
      downloads: 0,
      rating: 0,
      categories: ['核心框架'],
      packageUrl: rel.htmlUrl,
      downloadUrl: rel.downloadUrl,
      updatedAt: new Date().toISOString(),
      dependencies: [],
    };
    await this.installOnlineMod(gameId, synthetic, {
      installDependencies: false,
      forceTargetSubdir: opts.forceTargetSubdir,
      isFramework: true,
    });
    return {
      message: `已从 GitHub 一键安装 ${opts.name} v${rel.version}${opts.forceTargetSubdir ? ` 至 ${opts.forceTargetSubdir}` : ' 至游戏根目录'}`,
    };
  }

  async installFramework(gameId: string, frameworkId: string): Promise<{ message: string }> {
    const game = this.getGameOrThrow(gameId);

    if (frameworkId === 'bepinex') {
      const spec = this.getBepInExPackageSpec(game);
      let pkg = await this.online.fetchThunderstoreSinglePackage(spec.owner, spec.pkgName);
      if (!pkg?.downloadUrl && (spec.owner !== 'BepInEx' || spec.pkgName !== 'BepInExPack')) {
        pkg = await this.online.fetchThunderstoreSinglePackage('BepInEx', 'BepInExPack');
      }
      if (!pkg || !pkg.downloadUrl) {
        throw new Error(`无法从 Thunderstore 获取 ${spec.owner}-${spec.pkgName}，请检查网络连接。`);
      }

      const installed = await this.installOnlineMod(gameId, pkg, {
        installDependencies: false,
        forceTargetSubdir: '',
        isFramework: true,
      });
      return {
        message: `已一键安装核心框架 ${installed?.name || pkg.name} v${installed?.version || pkg.version} 至游戏根目录`,
      };
    }

    if (frameworkId === 'ue4ss') {
      const binSubdir =
        (game.installPath && findSubdirMatching(game.installPath, 'binaries/win64', 4)) ||
        'Binaries/Win64';
      return this.installGitHubFrameworkZip(gameId, {
        id: 'ue4ss',
        repo: 'UE4SS-RE/RE-UE4SS',
        assetFilter: /UE4SS_v/i,
        name: 'RE-UE4SS Framework',
        author: 'UE4SS-RE',
        summary: 'Unreal Engine 4/5 蓝图与 Lua 脚本注入框架',
        forceTargetSubdir: binSubdir,
      });
    }

    if (frameworkId === 'reframework') {
      const reSpec = this.getReFrameworkAssetFilter(game);
      return this.installGitHubFrameworkZip(gameId, {
        id: 'reframework',
        repo: 'praydog/REFramework',
        assetFilter: reSpec.filter,
        name: `REFramework (${reSpec.tag})`,
        author: 'praydog',
        summary: `RE 引擎核心 Mod 框架 (${reSpec.tag})`,
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'smapi') {
      const res = await this.installGitHubFrameworkZip(gameId, {
        id: 'smapi',
        repo: 'Pathoschild/SMAPI',
        assetFilter: /^SMAPI-[\d.]+-installer\.zip$/i,
        name: 'SMAPI',
        author: 'Pathoschild',
        summary: '星露谷物语官方 SMAPI Mod 加载器（GitHub 直连免登录）',
        forceTargetSubdir: '',
      });
      return {
        message: `${res.message}（若弹出官方安装向导，请点击运行完成安装）`,
      };
    }

    if (frameworkId === 'cet') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'cet',
        repo: 'maximegmd/CyberEngineTweaks',
        assetFilter: /cet_.*\.zip$/i,
        name: 'Cyber Engine Tweaks',
        author: 'maximegmd',
        summary: '赛博朋克 2077 核心脚本与控制台框架',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'red4ext') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'red4ext',
        repo: 'WopsS/RED4ext',
        assetFilter: /red4ext_.*\.zip$/i,
        name: 'RED4ext',
        author: 'WopsS',
        summary: '赛博朋克 2077 原生插件扩展框架',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'archivexl') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'archivexl',
        repo: 'psiberx/cp2077-archive-xl',
        assetFilter: /ArchiveXL.*\.zip$/i,
        name: 'ArchiveXL',
        author: 'psiberx',
        summary: '赛博朋克 2077 动态资源扩展库',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'tweakxl') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'tweakxl',
        repo: 'psiberx/cp2077-tweak-xl',
        assetFilter: /TweakXL.*\.zip$/i,
        name: 'TweakXL',
        author: 'psiberx',
        summary: '赛博朋克 2077 TweakDB 扩展库',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'redscript') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'redscript',
        repo: 'jac3km4/redscript',
        assetFilter: /redscript.*\.zip$/i,
        name: 'redscript',
        author: 'jac3km4',
        summary: '赛博朋克 2077 脚本编译器框架',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'modengine2') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'modengine2',
        repo: 'soulsmods/ModEngine2',
        assetFilter: /ModEngine-.*\.zip$/i,
        name: 'ModEngine 2',
        author: 'soulsmods',
        summary: '艾尔登法环 / 魂系 Mod 加载器',
        forceTargetSubdir: '',
      });
    }

    if (frameworkId === 'bg3se') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'bg3se',
        repo: 'Norbyte/bg3se',
        assetFilter: /BG3SE-Updater.*\.zip$/i,
        name: 'BG3 Script Extender',
        author: 'Norbyte',
        summary: '博德之门 3 脚本扩展框架',
        forceTargetSubdir: 'bin',
      });
    }

    if (frameworkId === 'lovely') {
      return this.installGitHubFrameworkZip(gameId, {
        id: 'lovely',
        repo: 'ethangreen-dev/lovely-injector',
        assetFilter: /windows-msvc\.zip$/i,
        name: 'Lovely Injector',
        author: 'ethangreen-dev',
        summary: 'Balatro 核心注入器框架',
        forceTargetSubdir: '',
      });
    }

    if (!game.installPath || !fs.existsSync(game.installPath)) {
      throw new Error('请先为该游戏绑定安装目录或创建本地测试沙盒，再执行目录初始化。');
    }

    if (frameworkId === 'unreal-mods-dir' || frameworkId === 'universal-dir') {
      const target = game.modSubdir
        ? path.join(game.installPath, game.modSubdir)
        : game.installPath;
      fs.mkdirSync(target, { recursive: true });
      this.addLog('success', `已初始化目录：${game.modSubdir || '/'}`, target);
      this.emitState();
      return { message: `已创建目标目录：${target}` };
    }

    if (frameworkId === 'bethesda-archive') {
      const bMeta = this.getBethesdaGameMeta(game);
      const myGamesDir = path.join(os.homedir(), 'Documents', 'My Games', bMeta.myGamesFolder);
      const targets: string[] = [];
      if (fs.existsSync(path.join(os.homedir(), 'Documents'))) {
        fs.mkdirSync(myGamesDir, { recursive: true });
        targets.push(path.join(myGamesDir, bMeta.iniName));
      }
      // Starfield also respects StarfieldCustom.ini in install dir; fallback if Documents missing
      if (bMeta.label === 'Starfield' || targets.length === 0) {
        targets.push(path.join(game.installPath, bMeta.iniName));
      }

      const block = `\n[Archive]\nbInvalidateOlderFiles=1\nsResourceDataDirsFinal=\n`;
      for (const iniPath of targets) {
        if (fs.existsSync(iniPath)) {
          const cur = fs.readFileSync(iniPath, 'utf-8');
          if (!/bInvalidateOlderFiles\s*=\s*1/i.test(cur)) {
            fs.writeFileSync(iniPath, cur + block, 'utf-8');
          }
        } else {
          fs.writeFileSync(iniPath, block.trimStart(), 'utf-8');
        }
      }
      this.addLog('success', `已写入 ${bMeta.label} 松散文件配置`, targets[0]);
      this.emitState();
      return { message: `已成功写入 ${bMeta.iniName}（bInvalidateOlderFiles=1）至 ${targets[0]}` };
    }

    throw new Error(`暂不支持自动安装框架类型：${frameworkId}`);
  }

  // ==================== Nexus Prerequisites Detection & Co-Install ====================

  private normalizeModMatchTokens(raw: string): string[] {
    const cleaned = (raw || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .trim();
    const stem = cleaned.replace(/\([^)]*\)/g, ' ').trim();
    const tokens = new Set<string>();
    for (const part of [cleaned, stem]) {
      const compact = part.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
      if (compact.length >= 4) tokens.add(compact);
    }
    return Array.from(tokens);
  }

  private scanOnDiskInstalledMods(game: GameConfig): {
    nexusIds: Map<number, string>;
    tokens: Map<string, string>;
  } {
    const nexusIds = new Map<number, string>();
    const tokens = new Map<string, string>();
    const root = game.installPath;
    if (!root || !fs.existsSync(root)) return { nexusIds, tokens };

    const candidateDirs = new Set<string>();
    const addIfExists = (rel: string) => {
      if (!rel) return;
      const p = path.join(root, rel);
      if (fs.existsSync(p)) candidateDirs.add(p);
    };

    if (game.modSubdir) addIfExists(game.modSubdir);
    for (const common of [
      'Mods',
      'mods',
      'BepInEx/plugins',
      'BepInEx/patchers',
      'archive/pc/mod',
      'r6/scripts',
      'r6/tweaks',
      'red4ext/plugins',
      'bin/x64/plugins/cyber_engine_tweaks/mods',
      'Data',
      'Data/SKSE/Plugins',
      'Data/F4SE/Plugins',
      'Data/SFSE/Plugins',
      'Data/NVSE/Plugins',
      'reframework/autorun',
      'reframework/plugins',
      'Modules',
      'nativePC',
      'lml',
      'Game/mods',
    ]) {
      addIfExists(common);
    }

    // Unreal games: also inspect <Project>/Binaries/Win64/Mods and ~mods
    if (game.engine === 'unreal') {
      const bin64 = findSubdirMatching(root, 'binaries/win64', 4);
      if (bin64) addIfExists(`${bin64}/Mods`);
      const tildeMods = findSubdirMatching(root, '~mods', 5);
      if (tildeMods) addIfExists(tildeMods);
    }

    const registerTokens = (rawName: string, relLabel: string) => {
      for (const tk of this.normalizeModMatchTokens(rawName)) {
        if (!tokens.has(tk)) tokens.set(tk, relLabel);
      }
    };

    const inspectFolder = (dirPath: string, depth: number) => {
      if (depth > 2 || !fs.existsSync(dirPath)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dirPath, entry.name);
        const relLabel = path.relative(root, full).replace(/\\/g, '/');

        if (!entry.isDirectory()) {
          // Match loose plugin/mod files across Bethesda (.esp/.esm/.esl/.dll), Unreal (.pak), Cyberpunk (.archive/.reds/.asi), Unity (.dll)
          if (/\.(esp|esm|esl|dll|pak|archive|reds|asi|lua)$/i.test(entry.name)) {
            const stem = path.basename(entry.name, path.extname(entry.name));
            registerTokens(stem, relLabel);
          }
          continue;
        }

        // Skip completely empty folders (e.g. leftover empty directories after uninstall/purge)
        try {
          if (fs.readdirSync(full).length === 0) continue;
        } catch {
          continue;
        }

        registerTokens(entry.name, relLabel);

        // 1. SMAPI / Thunderstore manifest.json
        const manifestPath = path.join(full, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const raw = fs.readFileSync(manifestPath, 'utf-8');
            const nameMatch = raw.match(/"Name"\s*:\s*"([^"]+)"/i);
            if (nameMatch?.[1]) registerTokens(nameMatch[1], relLabel);
            for (const m of raw.matchAll(/Nexus\s*:\s*(\d+)/gi)) {
              const idNum = Number(m[1]);
              if (Number.isFinite(idNum) && idNum > 0 && !nexusIds.has(idNum)) {
                nexusIds.set(idNum, relLabel);
              }
            }
          } catch {
            // ignore unreadable manifest
          }
          continue;
        }

        // 2. Bannerlord SubModule.xml
        const subModulePath = path.join(full, 'SubModule.xml');
        if (fs.existsSync(subModulePath)) {
          try {
            const xml = fs.readFileSync(subModulePath, 'utf-8');
            const idMatch = xml.match(/<Id\s+value="([^"]+)"/i);
            const nameMatch = xml.match(/<Name\s+value="([^"]+)"/i);
            if (idMatch?.[1]) registerTokens(idMatch[1], relLabel);
            if (nameMatch?.[1]) registerTokens(nameMatch[1], relLabel);
          } catch {
            // ignore
          }
          continue;
        }

        // 3. RimWorld About/About.xml or KCD mod.manifest
        const kcdManifestPath = path.join(full, 'mod.manifest');
        if (fs.existsSync(kcdManifestPath)) {
          try {
            const xml = fs.readFileSync(kcdManifestPath, 'utf-8');
            const nameMatch = xml.match(/<name>([^<]+)<\/name>/i);
            const idMatch = xml.match(/<modid>([^<]+)<\/modid>/i);
            if (nameMatch?.[1]) registerTokens(nameMatch[1], relLabel);
            if (idMatch?.[1]) registerTokens(idMatch[1], relLabel);
          } catch {
            // ignore
          }
          continue;
        }
        const aboutXmlPath = path.join(full, 'About', 'About.xml');
        if (fs.existsSync(aboutXmlPath)) {
          try {
            const xml = fs.readFileSync(aboutXmlPath, 'utf-8');
            const nameMatch = xml.match(/<name>([^<]+)<\/name>/i);
            const pkgMatch = xml.match(/<packageId>([^<]+)<\/packageId>/i);
            if (nameMatch?.[1]) registerTokens(nameMatch[1], relLabel);
            if (pkgMatch?.[1]) registerTokens(pkgMatch[1], relLabel);
          } catch {
            // ignore
          }
          continue;
        }

        if (depth < 2) {
          inspectFolder(full, depth + 1);
        }
      }
    };

    for (const dir of candidateDirs) {
      inspectFolder(dir, 1);
    }

    return { nexusIds, tokens };
  }

  checkNexusRequirementsStatus(
    gameId: string,
    requirements: NexusRequirementItem[]
  ): NexusRequirementStatus[] {
    const game = this.getGameOrThrow(gameId);
    const root = game.installPath && fs.existsSync(game.installPath) ? game.installPath : '';
    const managedMods = this.state.modsByGame[gameId] ?? [];
    const diskScan = this.scanOnDiskInstalledMods(game);

    const managedByNexusId = new Map<number, InstalledMod>();
    const managedByToken = new Map<string, InstalledMod>();
    for (const m of managedMods) {
      if (m.nexusModId) managedByNexusId.set(m.nexusModId, m);
      for (const tk of [
        ...this.normalizeModMatchTokens(m.name),
        ...this.normalizeModMatchTokens(m.fullName || ''),
      ]) {
        if (!managedByToken.has(tk)) managedByToken.set(tk, m);
      }
    }

    const frameworkChecks: Array<{
      test: RegExp;
      modId?: number;
      domain?: string;
      relPaths: string[];
      treeFile?: string;
      dirPattern?: { relDir: string; fileRegex: RegExp };
    }> = [
      {
        test: /\bsmapi\b|stardew\s*modding\s*api/i,
        modId: 2400,
        domain: 'stardewvalley',
        relPaths: ['StardewModdingAPI.exe'],
      },
      {
        test: /\bskse\b|skyrim\s*script\s*extender/i,
        relPaths: ['skse64_loader.exe', 'skse_loader.exe', 'sksevr_loader.exe'],
      },
      {
        test: /\bf4se\b|fallout\s*4\s*script\s*extender/i,
        relPaths: ['f4se_loader.exe'],
      },
      {
        test: /\bsfse\b|starfield\s*script\s*extender/i,
        relPaths: ['sfse_loader.exe'],
      },
      {
        test: /\bx?nvse\b|new\s*vegas\s*script\s*extender/i,
        relPaths: ['nvse_loader.exe'],
      },
      {
        test: /\bfose\b|fallout\s*script\s*extender/i,
        relPaths: ['fose_loader.exe'],
      },
      {
        test: /\bx?obse\b|oblivion\s*script\s*extender/i,
        relPaths: ['obse_loader.exe'],
      },
      {
        test: /address\s*library\s*for\s*skse/i,
        relPaths: [],
        dirPattern: { relDir: 'Data/SKSE/Plugins', fileRegex: /^versionlib-.*\.bin$/i },
      },
      {
        test: /address\s*library\s*for\s*f4se/i,
        relPaths: [],
        dirPattern: { relDir: 'Data/F4SE/Plugins', fileRegex: /^version-.*\.bin$/i },
      },
      {
        test: /address\s*library\s*for\s*sfse/i,
        relPaths: [],
        dirPattern: { relDir: 'Data/SFSE/Plugins', fileRegex: /^versionlib-.*\.bin$/i },
      },
      {
        test: /cyber\s*engine\s*tweaks|\bcet\b/i,
        modId: 107,
        domain: 'cyberpunk2077',
        relPaths: ['bin/x64/plugins/cyber_engine_tweaks.asi'],
      },
      {
        test: /\bred4ext\b/i,
        modId: 2380,
        domain: 'cyberpunk2077',
        relPaths: ['red4ext/RED4ext.dll'],
      },
      {
        test: /\barchivexl\b/i,
        modId: 4198,
        domain: 'cyberpunk2077',
        relPaths: ['red4ext/plugins/ArchiveXL/ArchiveXL.dll'],
      },
      {
        test: /\btweakxl\b/i,
        modId: 4197,
        domain: 'cyberpunk2077',
        relPaths: ['red4ext/plugins/TweakXL/TweakXL.dll'],
      },
      {
        test: /\bredscript\b/i,
        modId: 1511,
        domain: 'cyberpunk2077',
        relPaths: ['engine/tools/scc.exe'],
      },
      {
        test: /\bue4ss\b|re-ue4ss/i,
        relPaths: [],
        treeFile: 'ue4ss.dll',
      },
      {
        test: /\breframework\b/i,
        relPaths: ['dinput8.dll'],
      },
      {
        test: /\bbepinex\b/i,
        relPaths: ['winhttp.dll'],
        treeFile: 'bepinex.core.dll',
      },
      {
        test: /mod\s*engine\s*2|modengine2/i,
        relPaths: ['modengine2_launcher.exe', 'launchmod_eldenring.bat'],
        treeFile: 'modengine2_launcher.exe',
      },
      {
        test: /bg3\s*script\s*extender|norbyte.*script\s*extender/i,
        relPaths: ['bin/DWrite.dll'],
      },
      {
        test: /stracker'?s?\s*loader/i,
        relPaths: ['loader.dll', 'dinput8.dll'],
      },
      {
        test: /\blovely\b/i,
        relPaths: ['version.dll'],
      },
    ];

    return (requirements || []).map((req) => {
      // 1. Check installed core Mod Loaders / Frameworks on disk (all games)
      if (root) {
        for (const fw of frameworkChecks) {
          const matchesId = Boolean(
            fw.modId && req.modId === fw.modId && (!fw.domain || req.domain === fw.domain)
          );
          if (matchesId || fw.test.test(req.modName)) {
            for (const rel of fw.relPaths) {
              if (fs.existsSync(path.join(root, rel))) {
                return {
                  requirement: req,
                  installed: true,
                  detectedSource: 'framework',
                  detectedDetail: rel,
                };
              }
            }
            if (fw.treeFile) {
              const found = findFileInTree(root, fw.treeFile, 4);
              if (found) {
                return {
                  requirement: req,
                  installed: true,
                  detectedSource: 'framework',
                  detectedDetail: found,
                };
              }
            }
            if (fw.dirPattern) {
              const checkDir = path.join(root, fw.dirPattern.relDir);
              if (fs.existsSync(checkDir)) {
                try {
                  const hitFile = fs
                    .readdirSync(checkDir)
                    .find((f) => fw.dirPattern!.fileRegex.test(f));
                  if (hitFile) {
                    return {
                      requirement: req,
                      installed: true,
                      detectedSource: 'framework',
                      detectedDetail: `${fw.dirPattern.relDir}/${hitFile}`,
                    };
                  }
                } catch {
                  // ignore
                }
              }
            }
          }
        }
      }

      // 2. Check Star_Modmanager managed mods by exact Nexus Mod ID
      if (req.modId > 0 && managedByNexusId.has(req.modId)) {
        const hit = managedByNexusId.get(req.modId)!;
        return {
          requirement: req,
          installed: true,
          detectedSource: 'managed',
          detectedDetail: `${hit.name} v${hit.version}`,
        };
      }

      // 3. Check existing on-disk mods by exact Nexus Mod ID (from manifest.json UpdateKeys)
      if (req.modId > 0 && diskScan.nexusIds.has(req.modId)) {
        return {
          requirement: req,
          installed: true,
          detectedSource: 'disk',
          detectedDetail: diskScan.nexusIds.get(req.modId),
        };
      }

      // 4. Check normalized name match across managed mods & on-disk folders/plugins
      const reqTokens = this.normalizeModMatchTokens(req.modName);
      for (const tk of reqTokens) {
        if (managedByToken.has(tk)) {
          const hit = managedByToken.get(tk)!;
          return {
            requirement: req,
            installed: true,
            detectedSource: 'managed',
            detectedDetail: `${hit.name} v${hit.version}`,
          };
        }
        if (diskScan.tokens.has(tk)) {
          return {
            requirement: req,
            installed: true,
            detectedSource: 'disk',
            detectedDetail: diskScan.tokens.get(tk),
          };
        }
      }

      return {
        requirement: req,
        installed: false,
      };
    });
  }

  private matchFreeAutoFrameworkId(game: GameConfig, req: NexusRequirementItem): string | null {
    const domain = (req.domain || game.nexusDomain || '').toLowerCase();
    const name = req.modName || '';
    if (domain === 'stardewvalley' && (req.modId === 2400 || /\bsmapi\b/i.test(name))) return 'smapi';
    if (domain === 'cyberpunk2077') {
      if (req.modId === 107 || /cyber\s*engine\s*tweaks|\bcet\b/i.test(name)) return 'cet';
      if (req.modId === 2380 || /\bred4ext\b/i.test(name)) return 'red4ext';
      if (req.modId === 4198 || /\barchivexl\b/i.test(name)) return 'archivexl';
      if (req.modId === 4197 || /\btweakxl\b/i.test(name)) return 'tweakxl';
      if (req.modId === 1511 || /\bredscript\b/i.test(name)) return 'redscript';
    }
    if (game.engine === 're-engine' && /\breframework\b/i.test(name)) return 'reframework';
    if (game.engine === 'unreal' && /\bue4ss\b|re-ue4ss/i.test(name)) return 'ue4ss';
    if (game.engine === 'bepinex' && /\bbepinex\b/i.test(name)) return 'bepinex';
    if (domain === 'eldenring' && /mod\s*engine\s*2|modengine2/i.test(name)) return 'modengine2';
    if (domain === 'baldursgate3' && /script\s*extender|bg3se/i.test(name)) return 'bg3se';
    if (domain === 'balatro' && /\blovely\b/i.test(name)) return 'lovely';
    return null;
  }

  async installNexusRequirements(
    gameId: string,
    requirements: NexusRequirementItem[]
  ): Promise<NexusRequirementsInstallResult> {
    const game = this.getGameOrThrow(gameId);
    const statuses = this.checkNexusRequirementsStatus(gameId, requirements);
    const missing = statuses.filter((s) => !s.installed).map((s) => s.requirement);

    const installedNames: string[] = [];
    const browserOpenItems: NexusRequirementsInstallResult['browserOpenItems'] = [];
    const skippedExternal: NexusRequirementItem[] = [];
    const failedItems: Array<{ modName: string; error: string }> = [];

    const nexusMissing: NexusRequirementItem[] = [];
    for (const req of missing) {
      if (req.external || !req.modId || req.modId <= 0) {
        // Still check if an external requirement matches a free GitHub framework (e.g., BG3SE / ModEngine2 / UE4SS)!
        const freeFw = this.matchFreeAutoFrameworkId(game, req);
        if (freeFw) {
          nexusMissing.push(req);
        } else {
          skippedExternal.push(req);
        }
      } else {
        nexusMissing.push(req);
      }
    }

    for (const req of nexusMissing.slice(0, 6)) {
      // Universal free fast-path: pull official open-source frameworks directly from GitHub/Thunderstore!
      const freeFrameworkId = this.matchFreeAutoFrameworkId(game, req);
      if (freeFrameworkId) {
        try {
          await this.installFramework(gameId, freeFrameworkId);
          installedNames.push(req.modName);
          continue;
        } catch (err) {
          this.addLog(
            'warn',
            `免登录直连拉取 ${req.modName} 失败，转为 Nexus 流程`,
            err instanceof Error ? err.message : String(err)
          );
          if (req.external || !req.modId || req.modId <= 0) {
            skippedExternal.push(req);
            continue;
          }
        }
      }

      const domain = req.domain || game.nexusDomain || '';
      if (!domain) {
        failedItems.push({ modName: req.modName, error: '缺少 Nexus 游戏域名' });
        continue;
      }

      try {
        const fetched = await this.online.fetchNexusModInfo(
          domain,
          req.modId,
          this.state.settings.nexusApiKey
        );
        const depItem: OnlineModItem = fetched ?? {
          id: `nexus_${domain}_${req.modId}`,
          source: 'nexus',
          name: req.modName,
          fullName: `Nexus-${req.modName}`,
          author: 'Nexus Creator',
          summary: req.notes || '前置依赖模组',
          description: req.notes || '从 Nexus Mods 自动解析的前置依赖模组',
          version: '1.0.0',
          downloads: 0,
          rating: 0,
          categories: ['前置依赖'],
          packageUrl: req.url || `https://www.nexusmods.com/${domain}/mods/${req.modId}`,
          updatedAt: new Date().toISOString(),
          dependencies: [],
          nexusModId: req.modId,
          nexusDomain: domain,
        };

        await this.installOnlineMod(gameId, depItem, { installDependencies: false });
        installedNames.push(depItem.name);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('NEXUS_MISSING_API_KEY')) {
          throw err;
        }
        if (msg.includes('NEXUS_FREE_USE_NXM')) {
          const fidMatch = msg.match(/NEXUS_FREE_USE_NXM\[fileId=(\d+)\]/);
          const resolvedFileId = fidMatch ? Number(fidMatch[1]) : undefined;
          const url = resolvedFileId
            ? `https://www.nexusmods.com/${domain}/mods/${req.modId}?tab=files&file_id=${resolvedFileId}&nmm=1`
            : (await this.online.getNexusPrimaryDownloadPageUrl(domain, req.modId, this.state.settings.nexusApiKey)).url;
          browserOpenItems.push({
            modId: req.modId,
            modName: req.modName,
            domain,
            url,
          });
        } else {
          failedItems.push({ modName: req.modName, error: msg });
        }
      }
    }

    return {
      installedCount: installedNames.length,
      installedNames,
      browserOpenItems,
      skippedExternal,
      failedItems,
    };
  }

  // ==================== Auto-Resolve Missing Dependencies ====================

  async resolveMissingDependencies(
    gameId: string
  ): Promise<{ enabledCount: number; installedCount: number; failed: string[] }> {
    const game = this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    const profile = this.getActiveProfile(game);
    const issues = computeDependencyIssues(mods, profile);

    let enabledCount = 0;
    let installedCount = 0;
    const failed: string[] = [];

    // Deduplicate missing/outdated dependencies by package fullName, keeping the HIGHEST required version!
    const toDownload = new Map<string, (typeof issues)[number]>();
    for (const issue of issues) {
      if (issue.status === 'disabled' && issue.existingModId) {
        this.toggleMod(gameId, issue.existingModId, true);
        enabledCount++;
        continue;
      }
      const key = issue.depFullName.toLowerCase();
      const prev = toDownload.get(key);
      if (
        !prev ||
        (issue.requiredVersion &&
          (!prev.requiredVersion || compareVersions(issue.requiredVersion, prev.requiredVersion) > 0))
      ) {
        toDownload.set(key, issue);
      }
    }

    for (const issue of toDownload.values()) {
      try {
        const match = await this.online.findThunderstorePackageByDep(
          game.thunderstoreCommunity || '',
          issue.depString
        );
        if (!match) {
          failed.push(issue.depString);
          continue;
        }
        const isBepInEx = /bepinexpack/i.test(match.item.fullName);
        const installed = await this.installOnlineMod(gameId, { ...match.item, versions: [match.version] }, {
          versionNumber: match.version.versionNumber,
          installDependencies: false,
          forceTargetSubdir: isBepInEx ? '' : undefined,
          isFramework: isBepInEx,
        });
        if (!installed) { failed.push(issue.depString); continue; }
        if (!profile.enabledModIds.includes(installed.id)) this.toggleMod(gameId, installed.id, true);
        installedCount++;
      } catch {
        failed.push(issue.depString);
      }
    }

    if (enabledCount > 0 || installedCount > 0) {
      this.addLog(
        'success',
        `前置依赖自动补齐完成`,
        `新安装 ${installedCount} 个、重新启用 ${enabledCount} 个${failed.length ? `，${failed.length} 个需手动获取` : ''}`
      );
      this.emitState();
    }

    return { enabledCount, installedCount, failed };
  }

  // ==================== Mod Update Checker & One-Click Updater ====================

  async checkUpdatesForGame(gameId: string): Promise<ModUpdateInfo[]> {
    const game = this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    const updates: ModUpdateInfo[] = [];

    for (const mod of mods) {
      try {
        if (mod.source === 'thunderstore' && mod.fullName && mod.fullName.includes('-')) {
          const [owner, ...rest] = mod.fullName.split('-');
          const pkgName = rest.join('-');
          const remote = await this.online.fetchThunderstoreSinglePackage(owner, pkgName);
          if (remote && compareVersions(remote.version, mod.version) > 0) {
            updates.push({
              modId: mod.id,
              modName: mod.name,
              currentVersion: mod.version,
              latestVersion: remote.version,
              source: 'thunderstore',
              downloadUrl: remote.downloadUrl,
              packageUrl: remote.packageUrl,
              updatedAt: remote.updatedAt,
              onlineItem: remote,
            });
          }
        } else if (
          mod.source === 'nexus' &&
          mod.nexusDomain &&
          mod.nexusModId &&
          this.state.settings.nexusApiKey
        ) {
          const remote = await this.online.fetchNexusModInfo(
            mod.nexusDomain,
            mod.nexusModId,
            this.state.settings.nexusApiKey
          );
          if (remote && compareVersions(remote.version, mod.version) > 0) {
            updates.push({
              modId: mod.id,
              modName: mod.name,
              currentVersion: mod.version,
              latestVersion: remote.version,
              source: 'nexus',
              packageUrl: remote.packageUrl,
              updatedAt: remote.updatedAt,
              onlineItem: remote,
            });
          }
        }
      } catch {
        // skip single failure
      }
    }

    this.addLog(
      'info',
      `${game.name} 更新检查完成`,
      updates.length > 0 ? `发现 ${updates.length} 个可更新 Mod` : '当前全部 Mod 均为最新版本'
    );
    this.emitState();
    return updates;
  }

  async updateInstalledMod(gameId: string, update: ModUpdateInfo): Promise<InstalledMod | null> {
    const mods = this.state.modsByGame[gameId] ?? [];
    const existing = mods.find((m) => m.id === update.modId);
    if (!update.onlineItem) {
      throw new Error('缺少目标版本在线元数据，无法执行自动更新。');
    }
    const updated = await this.installOnlineMod(gameId, update.onlineItem, {
      versionNumber: update.latestVersion,
      installDependencies: false,
      forceTargetSubdir: existing?.targetSubdirOverride ?? undefined,
      isFramework: existing?.isFramework,
    });
    return updated;
  }

  // ==================== Per-Mod Custom Deploy Target Directory ====================

  setModTargetSubdir(gameId: string, modId: string, targetSubdir: string | null): InstalledMod {
    const game = this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    const mod = mods.find((m) => m.id === modId);
    if (!mod) throw new Error('未找到指定 Mod');

    if (targetSubdir) { checkRelative(targetSubdir); checkSavePath(targetSubdir); }
    mod.targetSubdirOverride = targetSubdir === null ? null : cleanSubdir(targetSubdir);
    mod.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;
    this.addLog(
      'info',
      `已修改部署目标目录：${mod.name}`,
      targetSubdir === null ? '恢复引擎自动识别' : targetSubdir === '' ? '游戏根目录 (/)' : targetSubdir
    );
    this.emitState();
    return mod;
  }

  // ==================== Real nxm:// Link Installer ====================

  private normalizeGameIdentity(raw: string): string {
    return (raw || '')
      .toLowerCase()
      .replace(/\b(xvi|xv|xiv|xiii|xii|xi|ix|viii|vii|vi|iv|iii|ii)\b/g, (m) => {
        const map: Record<string, string> = {
          ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8',
          ix: '9', xi: '11', xii: '12', xiii: '13', xiv: '14', xv: '15', xvi: '16',
        };
        return map[m] || m;
      })
      .replace(/\bv\s*$/i, '5')
      .replace(
        /\b(director'?s\s*cut|remastered|definitive\s*edition|complete\s*edition|goty|game\s*of\s*the\s*year|intergrade|anniversary\s*edition|ultimate\s*edition)\b/gi,
        ''
      )
      .replace(/[^a-z0-9]+/g, '');
  }

  private matchGameByIdentity(
    games: GameConfig[],
    domainOrName: string
  ): GameConfig | undefined {
    const rawCompact = domainOrName.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const normTarget = this.normalizeGameIdentity(domainOrName);
    const domainNoYear = rawCompact.replace(/(19|20)\d{2}$/, '');
    if (!normTarget && !rawCompact) return undefined;

    // Exact normalized match first
    for (const g of games) {
      const gRaw = g.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
      const gNorm = this.normalizeGameIdentity(g.name);
      if (
        (gRaw && (gRaw === rawCompact || (domainNoYear.length >= 6 && gRaw === domainNoYear))) ||
        (gNorm && (gNorm === normTarget || gNorm === rawCompact || (domainNoYear.length >= 6 && gNorm === domainNoYear)))
      ) {
        return g;
      }
    }
    // Safe containment match (e.g. "theelderscrollsvskyrimspecialedition" includes "skyrimspecialedition")
    if (normTarget.length >= 6) {
      for (const g of games) {
        const gNorm = this.normalizeGameIdentity(g.name);
        if (gNorm.length >= 6 && (gNorm.includes(normTarget) || normTarget.includes(gNorm))) {
          return g;
        }
      }
    }
    return undefined;
  }

  async installFromNxmUrl(rawUrl: string, preferredGameId?: string): Promise<InstalledMod | null> {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'nxm:') {
      throw new Error('无效的 nxm:// 链接格式');
    }
    const gameDomain = u.hostname.toLowerCase();
    const match = u.pathname.match(/\/mods\/(\d+)\/files\/(\d+)/i);
    if (!match) {
      throw new Error('无法从 nxm:// 链接解析 Mod ID 和 File ID');
    }
    const modId = Number(match[1]);
    const fileId = Number(match[2]);
    const key = u.searchParams.get('key') || undefined;
    const expires = u.searchParams.get('expires') || undefined;

    // 6-tier bulletproof target game matching for ALL PC games (including non-Workshop Steam & brand-new releases!):
    // 1. Exact nexusDomain match
    // 2. Active waiting-browser task referencing this exact domain/modId
    // 3. Curated KNOWN_GAMES_DB lookup by nexusDomain -> matches Steam AppID or aliases (even if user renamed game in Chinese!)
    // 4. Compact / Roman-numeral / edition-stripped game name match (e.g. "Hades II" <-> "hades2", "Dead as Disco" <-> "deadasdisco")
    // 5. Nexus GraphQL official game name lookup (e.g. "gta5" -> "Grand Theft Auto V", "newvegas" -> "Fallout: New Vegas")
    // 6. Currently selected game in UI (preferredGameId) — ONLY if it doesn't already belong to a DIFFERENT Nexus domain!
    const waitingByUrl = Array.from(this.tasks.values()).find(
      (t) =>
        t.status === 'waiting-browser' &&
        t.fallbackUrl &&
        new RegExp(`/${gameDomain}/mods/${modId}(?:[/?#]|$)`, 'i').test(t.fallbackUrl)
    );
    const matchedByDomain = this.state.games.find(
      (g) => g.nexusDomain?.toLowerCase() === gameDomain
    );
    const matchedByWaiting =
      !matchedByDomain && waitingByUrl
        ? this.state.games.find((g) => g.id === waitingByUrl.gameId)
        : undefined;
    const knownMeta =
      !matchedByDomain && !matchedByWaiting
        ? KNOWN_GAMES_DB.find((k) => k.nexusDomain?.toLowerCase() === gameDomain)
        : undefined;
    const matchedByKnown = knownMeta
      ? this.state.games.find(
          (g) =>
            (knownMeta.steamAppId && g.steamAppId === knownMeta.steamAppId) ||
            this.matchGameByIdentity([g], knownMeta.name) !== undefined ||
            knownMeta.aliases.some((a) => g.name.toLowerCase() === a.toLowerCase())
        )
      : undefined;
    const matchedByName =
      !matchedByDomain && !matchedByWaiting && !matchedByKnown
        ? this.matchGameByIdentity(this.state.games, gameDomain)
        : undefined;

    let matchedByGraphql: GameConfig | undefined;
    if (!matchedByDomain && !matchedByWaiting && !matchedByKnown && !matchedByName) {
      try {
        const remoteGame = await this.online.resolveNexusGame(
          gameDomain,
          undefined,
          this.state.settings.nexusApiKey
        );
        if (remoteGame?.name) {
          matchedByGraphql = this.matchGameByIdentity(this.state.games, remoteGame.name);
        }
      } catch {
        // non-fatal offline fallback
      }
    }

    const preferredCandidate = preferredGameId
      ? this.state.games.find((g) => g.id === preferredGameId)
      : undefined;
    const matchedByPreferred =
      !matchedByDomain &&
      !matchedByWaiting &&
      !matchedByKnown &&
      !matchedByName &&
      !matchedByGraphql &&
      preferredCandidate &&
      (!preferredCandidate.nexusDomain ||
        preferredCandidate.nexusDomain.toLowerCase() === gameDomain)
        ? preferredCandidate
        : undefined;

    const targetGame =
      matchedByDomain ||
      matchedByWaiting ||
      matchedByKnown ||
      matchedByName ||
      matchedByGraphql ||
      matchedByPreferred;

    if (!targetGame) {
      throw new Error(
        `游戏库中未找到对应 Nexus 域名「${gameDomain}」的游戏（已拦截，避免误装到其他游戏）。请先添加该游戏或在游戏配置中填写 Nexus 域名「${gameDomain}」后重试。`
      );
    }

    // Auto-persist resolved nexusDomain onto the game so future nxm:// & update checks match instantaneously!
    if (!targetGame.nexusDomain && targetGame !== matchedByPreferred) {
      targetGame.nexusDomain = gameDomain;
      this.saveState();
    } else if (!targetGame.nexusDomain && matchedByPreferred) {
      targetGame.nexusDomain = gameDomain;
      this.saveState();
    }

    const resolved = await this.online.resolveNexusDownloadUrl(
      gameDomain,
      modId,
      this.state.settings.nexusApiKey,
      fileId,
      key,
      expires
    );

    const syntheticItem: OnlineModItem = {
      id: `nexus_${gameDomain}_${modId}`,
      source: 'nexus',
      name: resolved.modName,
      fullName: `${resolved.author}-${resolved.modName}`,
      author: resolved.author,
      summary: resolved.summary,
      description: resolved.summary,
      version: resolved.version,
      downloads: 0,
      rating: 0,
      categories: ['Nexus Mods'],
      iconUrl: resolved.iconUrl,
      packageUrl: `https://www.nexusmods.com/${gameDomain}/mods/${modId}`,
      downloadUrl: resolved.downloadUrl,
      updatedAt: new Date().toISOString(),
      dependencies: [],
      nexusRequirements: resolved.nexusRequirements,
      nexusModId: modId,
      nexusDomain: gameDomain,
    };

    // Reuse any earlier 'waiting-browser' placeholder task for this same mod so the queue stays clean
    const existingWaiting = Array.from(this.tasks.values()).find(
      (t) =>
        t.status === 'waiting-browser' &&
        t.gameId === targetGame.id &&
        t.modName.toLowerCase() === resolved.modName.toLowerCase()
    );

    return this.installOnlineMod(targetGame.id, syntheticItem, {
      installDependencies: false,
      mirrors: resolved.mirrors,
      reuseTaskId: existingWaiting?.id,
    });
  }

  // ==================== Sandbox Testing Helper ====================

  createSandboxForGame(gameId: string): { installPath: string; executablePath: string } {
    const game = this.getGameOrThrow(gameId);
    const sandboxDir = path.join(this.userDataDir, 'sandbox-games', game.id);
    this.beforePathChange(game, sandboxDir);
    checkRelative(game.modSubdir, true);
    fs.mkdirSync(sandboxDir, { recursive: true });

    const targetSub = game.modSubdir ? path.join(sandboxDir, game.modSubdir) : sandboxDir;
    fs.mkdirSync(targetSub, { recursive: true });

    const baseConfigPath = path.join(targetSub, 'game_balance.cfg');
    if (!fs.existsSync(baseConfigPath)) {
      fs.writeFileSync(
        baseConfigPath,
        `; Original vanilla config for ${game.name}\n[Core]\nMaxPlayers=4\nHudScale=1.0\nLightingPreset=Default\n`,
        'utf-8'
      );
    }

    const launcherBat = path.join(sandboxDir, 'Launch_Sandbox.bat');
    fs.writeFileSync(
      launcherBat,
      `@echo off\r\necho ==========================================\r\necho  Star_Modmanager Sandbox\r\necho  Active Mod Files:\r\necho ==========================================\r\ndir /s /b "%~dp0"\r\npause\r\n`,
      'utf-8'
    );

    game.installPath = sandboxDir;
    game.executablePath = 'Launch_Sandbox.bat';
    game.isSandbox = true;
    this.addLog('success', `已为 ${game.name} 创建本地测试沙盒`, sandboxDir);
    this.emitState();
    return { installPath: sandboxDir, executablePath: game.executablePath };
  }

  // ==================== Mod Structure Normalization (Smart Auto-Routing) ====================

  private normalizeStagedLayout(
    rawDir: string,
    finalDir: string,
    game: GameConfig,
    modSafeName: string,
    forceRootLayout = false
  ): {
    manifest?: {
      name?: string;
      version_number?: string;
      author?: string;
      description?: string;
      dependencies?: string[];
      website_url?: string;
      UniqueID?: string;
      Name?: string;
      Author?: string;
      Version?: string;
      Description?: string;
    };
    iconDataUrl?: string;
    autoBaseSubdir: string;
    autoRouteNote?: string;
  } {
    checkRelative(game.modSubdir, true);
    for (const rel of walkFiles(rawDir)) { inside(rawDir, rel); checkSavePath(rel); }
    fs.mkdirSync(finalDir, { recursive: true });

    const engineRoots = new Set([
      'bepinex',
      'plugins',
      'patchers',
      'monomod',
      'core',
      'ue4ss',
      'config',
      'data',
      'content',
      'binaries',
      'natives',
      'reframework',
      'mods',
      'skse',
      'f4se',
      'sfse',
      'obse',
      'nvse',
      'fose',
      'archive',
      'r6',
      'red4ext',
      'bin',
      'engine',
      'nativepc',
      'modules',
      'lml',
      'dlc',
      'game',
      'about',
      'meshes',
      'textures',
      'scripts',
      'interface',
      'sound',
      'music',
    ]);
    // For Unreal games (e.g., b1/Content/Paks/~mods, Pal/Content/Paks/~mods, Phoenix/Content/Paks/~mods),
    // also prevent unwrapping the game's Unreal project root folder (b1, Pal, Phoenix, ReadyOrNot, FSD)!
    const unrealProjectPrefix =
      game.engine === 'unreal' && game.modSubdir
        ? (() => {
            const firstSeg = cleanSubdir(game.modSubdir).split('/')[0] || '';
            return firstSeg && firstSeg.toLowerCase() !== 'content' ? firstSeg : '';
          })()
        : '';
    if (unrealProjectPrefix) {
      engineRoots.add(unrealProjectPrefix.toLowerCase());
    }
    const modSubdirTopSeg = cleanSubdir(game.modSubdir || '').split('/')[0]?.toLowerCase() || '';
    if (modSubdirTopSeg) {
      engineRoots.add(modSubdirTopSeg);
    }

    let workDir = rawDir;
    let unwrappedFolderName = modSafeName;
    for (let depth = 0; depth < 3; depth++) {
      const entries = fs.readdirSync(workDir, { withFileTypes: true }).filter((e) => e.name !== '__MACOSX');
      if (entries.length === 1 && entries[0].isDirectory()) {
        const singleName = entries[0].name;
        const singleLower = singleName.toLowerCase();
        if (engineRoots.has(singleLower)) {
          break;
        }
        // Keep Witcher 3 modXXX/content, Bannerlord <Mod>/SubModule.xml, KCD <Mod>/mod.manifest, and RimWorld <Mod>/About/About.xml intact!
        const singlePath = path.join(workDir, singleName);
        if (
          fs.existsSync(path.join(singlePath, 'SubModule.xml')) ||
          fs.existsSync(path.join(singlePath, 'mod.manifest')) ||
          fs.existsSync(path.join(singlePath, 'About', 'About.xml')) ||
          (/^mod[a-z0-9_-]+$/i.test(singleName) && fs.existsSync(path.join(singlePath, 'content')))
        ) {
          unwrappedFolderName = singleName;
          workDir = singlePath;
          break;
        }
        unwrappedFolderName = singleName;
        workDir = singlePath;
      } else {
        break;
      }
    }

    // Parse Thunderstore OR Stardew Valley (SMAPI) manifest.json & icon.png if present
    let manifest:
      | {
          name?: string;
          version_number?: string;
          author?: string;
          description?: string;
          dependencies?: string[];
          website_url?: string;
          UniqueID?: string;
          Name?: string;
          Author?: string;
          Version?: string;
          Description?: string;
        }
      | undefined;
    const manifestPath = path.join(workDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const rawJson = fs.readFileSync(manifestPath, 'utf-8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(rawJson);
        manifest = {
          ...parsed,
          name: parsed.name || parsed.Name,
          version_number: parsed.version_number || parsed.Version,
          author: parsed.author || parsed.Author,
          description: parsed.description || parsed.Description,
        };
      } catch {
        // ignore JSON with comments or non-standard syntax
      }
    }

    let iconDataUrl: string | undefined;
    const iconPath = path.join(workDir, 'icon.png');
    if (fs.existsSync(iconPath)) {
      try {
        const buf = fs.readFileSync(iconPath);
        if (buf.length < 600_000) {
          iconDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
        }
      } catch {
        // ignore
      }
    }

    const topEntries = fs
      .readdirSync(workDir, { withFileTypes: true })
      .filter((e) => e.name !== '__MACOSX');
    const topLower = new Set(topEntries.map((e) => e.name.toLowerCase()));
    const allRelFiles = walkFiles(workDir);
    const modSubdir = cleanSubdir(game.modSubdir);
    let autoBaseSubdir = modSubdir;
    let autoRouteNote: string | undefined;

    // 1. Thunderstore BepInExPack packages -> game root (/)
    const bepPackDir = topEntries.find(
      (e) => e.isDirectory() && /^bepinexpack/i.test(e.name)
    );
    if (bepPackDir) {
      copyDirRecursive(path.join(workDir, bepPackDir.name), finalDir);
      return {
        manifest,
        iconDataUrl,
        autoBaseSubdir: '',
        autoRouteNote: '自动识别 BepInEx 核心框架 → /游戏根目录',
      };
    }

    if (forceRootLayout && !manifest?.UniqueID) {
      for (const entry of topEntries) {
        const lower = entry.name.toLowerCase();
        if (lower === 'manifest.json' || lower === 'icon.png' || lower === 'readme.md' || lower === 'changelog.md') {
          continue;
        }
        const src = path.join(workDir, entry.name);
        if (entry.isDirectory()) {
          copyDirRecursive(src, path.join(finalDir, entry.name));
        } else {
          fs.copyFileSync(src, path.join(finalDir, entry.name));
        }
      }
      return { manifest, iconDataUrl, autoBaseSubdir: '' };
    }

    // 2. Stardew Valley SMAPI Mod (`manifest.json` with `UniqueID`) -> Mods/<FolderName>/
    if (manifest?.UniqueID) {
      const smapiBase = modSubdir || 'Mods';
      const folderName = sanitizeSegment(unwrappedFolderName || modSafeName);
      const target = path.join(finalDir, smapiBase, folderName);
      copyDirRecursive(workDir, target);
      return {
        manifest,
        iconDataUrl,
        autoBaseSubdir: smapiBase,
        autoRouteNote: `自动识别 SMAPI 模组 → /${smapiBase}/${folderName}`,
      };
    }

    // 3. Universal Root-Level Loader / Injector DLLs (winhttp.dll, dinput8.dll, dxgi.dll, ReShade, SKSE/SFSE loader...)
    const hasRootLoaderFile = topEntries.some(
      (e) => e.isFile() && ROOT_LOADER_FILENAMES.has(e.name.toLowerCase())
    );
    if (hasRootLoaderFile && game.engine !== 'unreal') {
      copyDirRecursive(workDir, finalDir);
      return {
        manifest,
        iconDataUrl,
        autoBaseSubdir: '',
        autoRouteNote: '自动识别根加载器 / 注入补丁 → /游戏根目录',
      };
    }

    // 4. Engine-specific Smart Auto-Routing
    if (game.engine === 'bepinex') {
      if (topLower.has('bepinex')) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = '自动识别完整 BepInEx 目录 → /游戏根目录';
      } else if (
        topLower.has('plugins') ||
        topLower.has('patchers') ||
        topLower.has('monomod') ||
        topLower.has('config') ||
        topLower.has('core')
      ) {
        const bepTarget = path.join(finalDir, 'BepInEx');
        fs.mkdirSync(bepTarget, { recursive: true });
        for (const entry of topEntries) {
          const lower = entry.name.toLowerCase();
          if (lower === 'manifest.json' || lower === 'icon.png' || lower === 'readme.md' || lower === 'changelog.md') {
            continue;
          }
          const src = path.join(workDir, entry.name);
          if (
            lower === 'plugins' ||
            lower === 'patchers' ||
            lower === 'monomod' ||
            lower === 'config' ||
            lower === 'core'
          ) {
            copyDirRecursive(src, path.join(bepTarget, entry.name));
          } else {
            const fallbackPlugin = path.join(bepTarget, 'plugins', modSafeName);
            fs.mkdirSync(fallbackPlugin, { recursive: true });
            if (entry.isDirectory()) {
              copyDirRecursive(src, path.join(fallbackPlugin, entry.name));
            } else {
              fs.copyFileSync(src, path.join(fallbackPlugin, entry.name));
            }
          }
        }
        autoBaseSubdir = '';
        autoRouteNote = topLower.has('patchers')
          ? '自动识别 BepInEx 补丁结构 → /BepInEx/patchers'
          : topLower.has('monomod')
            ? '自动识别 MonoMod 结构 → /BepInEx/monomod'
            : '自动识别 BepInEx 子目录结构 → /BepInEx';
      } else {
        // Smart inspect standalone DLLs / cfgs!
        const dllFiles = allRelFiles.filter((f) => f.toLowerCase().endsWith('.dll'));
        const isMonoMod = dllFiles.length > 0 && dllFiles.every((f) => f.toLowerCase().endsWith('.mm.dll'));
        const isPatcher =
          dllFiles.length > 0 &&
          dllFiles.every((f) => /(patcher|preloader|doorstop|hookgen)/i.test(path.basename(f)));
        const isPureConfig =
          dllFiles.length === 0 &&
          allRelFiles.length > 0 &&
          allRelFiles.every((f) => /\.(cfg|ini|json|txt|md)$/i.test(f));

        let smartSubdir = modSubdir || 'BepInEx/plugins';
        if (isMonoMod) {
          smartSubdir = 'BepInEx/monomod';
          autoRouteNote = '自动识别 MonoMod 补丁 (.mm.dll) → /BepInEx/monomod';
        } else if (isPatcher) {
          smartSubdir = 'BepInEx/patchers';
          autoRouteNote = '自动识别 Preloader/Patcher 补丁 → /BepInEx/patchers';
        } else if (isPureConfig) {
          smartSubdir = 'BepInEx/config';
          autoRouteNote = '自动识别 BepInEx 配置文件 → /BepInEx/config';
        }
        autoBaseSubdir = smartSubdir;
        const target = path.join(finalDir, smartSubdir);
        fs.mkdirSync(target, { recursive: true });
        for (const entry of topEntries) {
          const lower = entry.name.toLowerCase();
          if (lower === 'manifest.json' || lower === 'icon.png' || lower === 'readme.md' || lower === 'changelog.md') {
            continue;
          }
          const src = path.join(workDir, entry.name);
          if (entry.isDirectory()) {
            copyDirRecursive(src, path.join(target, entry.name));
          } else {
            fs.copyFileSync(src, path.join(target, entry.name));
          }
        }
      }
    } else if (game.engine === 'unreal') {
      const projectBin = unrealProjectPrefix && `${unrealProjectPrefix}/Binaries/Win64`;
      const detectedBin64 =
        (projectBin && game.installPath && fs.existsSync(path.join(game.installPath, projectBin)) && projectBin) ||
        (game.installPath && findSubdirMatching(game.installPath, 'binaries/win64', 4)) ||
        (unrealProjectPrefix ? `${unrealProjectPrefix}/Binaries/Win64` : 'Binaries/Win64');
      const hasUe4ssCore = allRelFiles.some((f) =>
        /(^|\/)(ue4ss-settings\.ini|dwmapi\.dll|ue4ss\.dll|xinput1_3\.dll)$/i.test(f)
      );
      const hasUe4ssLua = allRelFiles.some((f) => /(^|\/)scripts\/main\.lua$/i.test(f));
      const hasPak = allRelFiles.some((f) => /\.(pak|ucas|utoc)$/i.test(f));

      const ueMods = fs.existsSync(path.join(game.installPath, detectedBin64, 'ue4ss', 'Mods'))
        ? `${detectedBin64}/ue4ss/Mods`
        : `${detectedBin64}/Mods`;
      const logicBase = unrealProjectPrefix
        ? `${unrealProjectPrefix}/Content/Paks/LogicMods`
        : 'Content/Paks/LogicMods';
      const pakTargetRel =
        modSubdir || (unrealProjectPrefix ? `${unrealProjectPrefix}/Content/Paks/~mods` : 'Content/Paks/~mods');
      const ensureUe4ssLuaEnabled = (luaModsRoot: string) => {
        if (!fs.existsSync(luaModsRoot) || fs.existsSync(path.join(luaModsRoot, 'mods.txt'))) return;
        for (const sub of fs.readdirSync(luaModsRoot, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const subDir = path.join(luaModsRoot, sub.name);
          const mainLua = path.join(subDir, 'Scripts', 'main.lua');
          const enabledTxt = path.join(subDir, 'enabled.txt');
          if (fs.existsSync(mainLua) && !fs.existsSync(enabledTxt)) {
            fs.writeFileSync(enabledTxt, '', 'utf-8');
          }
        }
      };

      const hasTildeModsTop = topLower.has('~mods') || topLower.has('~mod');
      const hasMixedUeRoots =
        (topLower.has('mods') && (topLower.has('logicmods') || hasTildeModsTop || topLower.has('content'))) ||
        (topLower.has('ue4ss') && (topLower.has('content') || topLower.has('logicmods') || hasTildeModsTop)) ||
        (topLower.has('logicmods') && hasTildeModsTop) ||
        ((topLower.has('content') || topLower.has('binaries')) &&
          (topLower.has('ue4ss') || topLower.has('logicmods') || hasTildeModsTop || (hasUe4ssLua && topLower.has('mods'))));

      if (unrealProjectPrefix && topLower.has(unrealProjectPrefix.toLowerCase())) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = `自动识别完整虚幻工程目录 (${unrealProjectPrefix}/) → /游戏根目录`;
      } else if (hasMixedUeRoots) {
        const routedParts: string[] = [];
        for (const entry of topEntries) {
          const lower = entry.name.toLowerCase();
          const src = path.join(workDir, entry.name);
          if (entry.isDirectory() && (lower === 'content' || lower === 'binaries')) {
            const destBase = unrealProjectPrefix ? path.join(finalDir, unrealProjectPrefix) : finalDir;
            copyDirRecursive(src, path.join(destBase, entry.name));
            routedParts.push(`/${unrealProjectPrefix ? `${unrealProjectPrefix}/` : ''}${entry.name}`);
          } else if (entry.isDirectory() && lower === 'ue4ss') {
            copyDirRecursive(src, path.join(finalDir, detectedBin64, entry.name));
            routedParts.push(`/${detectedBin64}/ue4ss`);
          } else if (entry.isDirectory() && lower === 'mods' && hasUe4ssLua) {
            const dest = path.join(finalDir, ueMods);
            copyDirRecursive(src, dest);
            ensureUe4ssLuaEnabled(dest);
            routedParts.push(`/${ueMods}`);
          } else if (entry.isDirectory() && lower === 'logicmods') {
            copyDirRecursive(src, path.join(finalDir, logicBase));
            routedParts.push(`/${logicBase}`);
          } else if (entry.isDirectory() && (lower === '~mods' || lower === '~mod')) {
            copyDirRecursive(src, path.join(finalDir, pakTargetRel));
            routedParts.push(`/${pakTargetRel}`);
          } else if (!entry.isDirectory() && /\.(pak|ucas|utoc|sig)$/i.test(entry.name)) {
            const destDir = path.join(finalDir, pakTargetRel);
            fs.mkdirSync(destDir, { recursive: true });
            fs.copyFileSync(src, path.join(destDir, entry.name));
            routedParts.push(`/${pakTargetRel}`);
          } else if (
            !entry.isDirectory() &&
            /^(ue4ss-settings\.ini|dwmapi\.dll|ue4ss\.dll|xinput1_3\.dll)$/i.test(entry.name)
          ) {
            const destDir = path.join(finalDir, detectedBin64);
            fs.mkdirSync(destDir, { recursive: true });
            fs.copyFileSync(src, path.join(destDir, entry.name));
            routedParts.push(`/${detectedBin64}`);
          }
        }
        autoBaseSubdir = '';
        autoRouteNote = `自动识别虚幻混合模组结构 → ${[...new Set(routedParts)].join(' + ')}`;
      } else if ((hasUe4ssCore || topLower.has('ue4ss')) && !topLower.has('binaries')) {
        const target = path.join(finalDir, detectedBin64);
        copyDirRecursive(workDir, target);
        autoBaseSubdir = detectedBin64;
        autoRouteNote = `自动识别 UE4SS 核心注入器 → /${detectedBin64}`;
      } else if (hasUe4ssLua && topLower.has('mods')) {
        const modsEntryName = topEntries.find((e) => e.name.toLowerCase() === 'mods')!.name;
        const dest = path.join(finalDir, ueMods);
        copyDirRecursive(path.join(workDir, modsEntryName), dest);
        ensureUe4ssLuaEnabled(dest);
        autoBaseSubdir = ueMods;
        autoRouteNote = `自动识别 UE4SS Lua 模组 → /${ueMods}`;
      } else if (hasUe4ssLua && !topLower.has('binaries')) {
        const luaSubdir = `${ueMods}/${sanitizeSegment(unwrappedFolderName || modSafeName)}`;
        const target = path.join(finalDir, luaSubdir);
        fs.mkdirSync(target, { recursive: true });
        let routedExtraPak = false;
        for (const rel of allRelFiles) {
          const srcFile = path.join(workDir, rel);
          if (/\.(pak|ucas|utoc|sig)$/i.test(rel)) {
            const pakBase = /logic|modactor|bpmod|slotloader/i.test(path.basename(rel))
              ? logicBase
              : pakTargetRel;
            const pakDest = path.join(finalDir, pakBase, path.basename(rel));
            fs.mkdirSync(path.dirname(pakDest), { recursive: true });
            fs.copyFileSync(srcFile, pakDest);
            routedExtraPak = true;
          } else {
            const destFile = path.join(target, rel);
            fs.mkdirSync(path.dirname(destFile), { recursive: true });
            fs.copyFileSync(srcFile, destFile);
          }
        }
        ensureUe4ssLuaEnabled(path.join(finalDir, ueMods));
        autoBaseSubdir = routedExtraPak ? '' : ueMods;
        autoRouteNote = routedExtraPak
          ? `自动识别 UE4SS Lua + Blueprint 复合模组 → /${luaSubdir} + /${logicBase}`
          : `自动识别 UE4SS Lua 模组 → /${luaSubdir}`;
      } else if (topLower.has('logicmods') && !topLower.has('content')) {
        copyDirRecursive(
          path.join(workDir, topEntries.find((e) => e.name.toLowerCase() === 'logicmods')!.name),
          path.join(finalDir, logicBase)
        );
        autoBaseSubdir = logicBase;
        autoRouteNote = `自动识别 UE4SS Blueprint LogicMods → /${logicBase}`;
      } else if (hasTildeModsTop && !topLower.has('content')) {
        const modEntryName = topEntries.find((e) => /^~mods?$/i.test(e.name))!.name;
        const target = path.join(finalDir, pakTargetRel);
        copyDirRecursive(path.join(workDir, modEntryName), target);
        autoBaseSubdir = pakTargetRel;
        autoRouteNote = `自动识别虚幻 ~mods 目录 → /${pakTargetRel}`;
      } else if (hasPak && !topLower.has('content')) {
        const target = modSubdir ? path.join(finalDir, modSubdir) : finalDir;
        fs.mkdirSync(target, { recursive: true });
        const hasCompanionMeta = allRelFiles.some((f) => {
          const base = path.basename(f).toLowerCase();
          if (/^(readme|license|changelog|credits|install|instructions)\b/.test(base)) return false;
          if (base === 'manifest.json' || base === 'icon.png') return false;
          return base === 'info.json' || /\.(json|ini|cfg|lua)$/i.test(base);
        });
        const seenPakNames = new Set<string>();
        for (const rel of allRelFiles) {
          if (/\.(pak|ucas|utoc|sig)$/i.test(rel)) {
            const b = path.basename(rel).toLowerCase();
            if (seenPakNames.has(b)) {
              throw new Error(`安装包包含同名资源，请选择单一变体：${rel}`);
            }
            seenPakNames.add(b);
          }
        }
        if (hasCompanionMeta) {
          const modFolder = sanitizeSegment(unwrappedFolderName || modSafeName);
          const subdirTarget = path.join(target, modFolder);
          fs.mkdirSync(subdirTarget, { recursive: true });
          for (const rel of allRelFiles) {
            const base = path.basename(rel).toLowerCase();
            if (/^(readme|license|changelog)\.(txt|md)$/i.test(base)) continue;
            const dest = path.join(subdirTarget, rel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(path.join(workDir, rel), dest);
          }
          autoRouteNote = `自动识别虚幻 Pak + 配套元信息 → /${modSubdir || '游戏根目录'}/${modFolder}`;
        } else {
          for (const rel of allRelFiles) {
            if (/\.(pak|ucas|utoc|sig)$/i.test(rel)) {
              const dest = path.join(target, path.basename(rel));
              if (fs.existsSync(dest)) throw new Error(`安装包包含同名资源，请选择单一变体：${rel}`);
              fs.copyFileSync(path.join(workDir, rel), dest);
            }
          }
          autoRouteNote = `自动识别虚幻 Pak 资源 → /${modSubdir || '游戏根目录'}`;
        }
      } else if (topLower.has('content') || topLower.has('binaries')) {
        // Place Content/ or Binaries/ inside the Unreal project subfolder (e.g. b1/, Pal/, Phoenix/) if one exists!
        const target = unrealProjectPrefix ? path.join(finalDir, unrealProjectPrefix) : finalDir;
        copyDirRecursive(workDir, target);
        autoBaseSubdir = unrealProjectPrefix || '';
        autoRouteNote = unrealProjectPrefix
          ? `自动识别虚幻 Content/Binaries 结构 → /${unrealProjectPrefix}`
          : '自动识别完整虚幻目录结构 → /游戏根目录';
      } else {
        const target = modSubdir ? path.join(finalDir, modSubdir) : finalDir;
        copyDirRecursive(workDir, target);
      }
    } else if (game.engine === 'bethesda') {
      if (topLower.has('data')) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = '自动识别完整 Data 目录 → /游戏根目录';
      } else {
        const target = modSubdir ? path.join(finalDir, modSubdir) : finalDir;
        copyDirRecursive(workDir, target);
        if (
          topLower.has('skse') ||
          topLower.has('f4se') ||
          topLower.has('sfse') ||
          topLower.has('nvse') ||
          topLower.has('obse')
        ) {
          autoRouteNote = `自动识别脚本扩展插件 → /${modSubdir || 'Data'}`;
        } else if (
          allRelFiles.some((f) => /\.(esp|esm|esl)$/i.test(f)) ||
          topLower.has('meshes') ||
          topLower.has('textures') ||
          topLower.has('scripts') ||
          topLower.has('interface')
        ) {
          autoRouteNote = `自动识别 Bethesda Data 资源/插件 → /${modSubdir || 'Data'}`;
        }
      }
    } else if (game.engine === 're-engine') {
      const hasStandaloneLua =
        !topLower.has('reframework') &&
        !topLower.has('natives') &&
        allRelFiles.some((f) => f.toLowerCase().endsWith('.lua'));
      if (topLower.has('reframework') || topLower.has('natives')) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = topLower.has('reframework')
          ? '自动识别 REFramework 目录 → /游戏根目录'
          : '自动识别 RE 引擎 natives 材质 → /游戏根目录';
      } else if (hasStandaloneLua) {
        const target = path.join(finalDir, 'reframework/autorun');
        copyDirRecursive(workDir, target);
        autoBaseSubdir = 'reframework/autorun';
        autoRouteNote = '自动识别 REFramework Lua 脚本 → /reframework/autorun';
      } else {
        const target = modSubdir ? path.join(finalDir, modSubdir) : finalDir;
        copyDirRecursive(workDir, target);
      }
    } else {
      // Universal games smart auto-routing (Cyberpunk 2077, Elden Ring, Witcher 3, RimWorld, Bannerlord, MHW, RDR2, etc.)
      const gameSig = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();
      const isCyberpunk = /1091500|cyberpunk/.test(gameSig);
      const isEldenRing = /1245620|elden\s*ring|eldenring/.test(gameSig);
      const isWitcher3 = /292030|witcher\s*3|witcher3/.test(gameSig);

      if (
        isCyberpunk &&
        (topLower.has('archive') ||
          topLower.has('r6') ||
          topLower.has('red4ext') ||
          topLower.has('bin') ||
          topLower.has('mods') ||
          topLower.has('engine'))
      ) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = '自动识别赛博朋克 2077 目录结构 (archive/r6/red4ext/bin) → /游戏根目录';
      } else if (isCyberpunk && topLower.has('init.lua')) {
        const cetModSubdir = `bin/x64/plugins/cyber_engine_tweaks/mods/${sanitizeSegment(unwrappedFolderName || modSafeName)}`;
        copyDirRecursive(workDir, path.join(finalDir, cetModSubdir));
        autoBaseSubdir = 'bin/x64/plugins/cyber_engine_tweaks/mods';
        autoRouteNote = `自动识别 CET Lua 模组 → /${cetModSubdir}`;
      } else if (isCyberpunk && allRelFiles.some((f) => f.toLowerCase().endsWith('.reds'))) {
        const redsSubdir = `r6/scripts/${sanitizeSegment(unwrappedFolderName || modSafeName)}`;
        copyDirRecursive(workDir, path.join(finalDir, redsSubdir));
        autoBaseSubdir = 'r6/scripts';
        autoRouteNote = `自动识别 redscript 脚本 → /${redsSubdir}`;
      } else if (isCyberpunk && allRelFiles.every((f) => /\.(ya?ml|txt|md)$/i.test(f)) && allRelFiles.some((f) => /\.ya?ml$/i.test(f))) {
        const tweakSubdir = `r6/tweaks/${sanitizeSegment(unwrappedFolderName || modSafeName)}`;
        copyDirRecursive(workDir, path.join(finalDir, tweakSubdir));
        autoBaseSubdir = 'r6/tweaks';
        autoRouteNote = `自动识别 TweakXL 配置 → /${tweakSubdir}`;
      } else if (fs.existsSync(path.join(workDir, 'SubModule.xml'))) {
        const modBase = modSubdir || 'Modules';
        const folderName = sanitizeSegment(unwrappedFolderName || modSafeName);
        copyDirRecursive(workDir, path.join(finalDir, modBase, folderName));
        autoBaseSubdir = modBase;
        autoRouteNote = `自动识别骑马与砍杀 2 模组 → /${modBase}/${folderName}`;
      } else if (fs.existsSync(path.join(workDir, 'mod.manifest'))) {
        const modBase = modSubdir || 'Mods';
        const folderName = sanitizeSegment(unwrappedFolderName || modSafeName);
        copyDirRecursive(workDir, path.join(finalDir, modBase, folderName));
        autoBaseSubdir = modBase;
        autoRouteNote = `自动识别 CryEngine / 天国：拯救 模组 → /${modBase}/${folderName}`;
      } else if (fs.existsSync(path.join(workDir, 'About', 'About.xml'))) {
        const modBase = modSubdir || 'Mods';
        const folderName = sanitizeSegment(unwrappedFolderName || modSafeName);
        copyDirRecursive(workDir, path.join(finalDir, modBase, folderName));
        autoBaseSubdir = modBase;
        autoRouteNote = `自动识别环世界 RimWorld 模组 → /${modBase}/${folderName}`;
      } else if (isWitcher3 && (topLower.has('dlc') || topLower.has('bin') || topLower.has('mods'))) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = '自动识别巫师 3 目录结构 (mods/dlc/bin) → /游戏根目录';
      } else if (isWitcher3 && topLower.has('content') && /^mod/i.test(unwrappedFolderName)) {
        const modBase = modSubdir || 'mods';
        const folderName = sanitizeSegment(unwrappedFolderName);
        copyDirRecursive(workDir, path.join(finalDir, modBase, folderName));
        autoBaseSubdir = modBase;
        autoRouteNote = `自动识别巫师 3 模组目录 → /${modBase}/${folderName}`;
      } else if (isEldenRing && (topLower.has('game') || topLower.has('modengine2'))) {
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = '自动识别艾尔登法环目录结构 → /游戏根目录';
      } else if (modSubdirTopSeg && topLower.has(modSubdirTopSeg)) {
        // Generic anti-double-nesting across ALL universal games (nativePC, Modules, lml, data, mods, Game...)
        copyDirRecursive(workDir, finalDir);
        autoBaseSubdir = '';
        autoRouteNote = `自动识别完整 ${modSubdirTopSeg}/ 目录结构 → /游戏根目录`;
      } else {
        const target = modSubdir ? path.join(finalDir, modSubdir) : finalDir;
        copyDirRecursive(workDir, target);
      }
    }

    if (walkFiles(finalDir).length === 0) {
      const target = modSubdir ? path.join(finalDir, modSubdir, modSafeName) : finalDir;
      copyDirRecursive(workDir, target);
    }

    return { manifest, iconDataUrl, autoBaseSubdir, autoRouteNote };
  }

  private safeCleanupArchive(archivePath?: string): void {
    if (!archivePath) return;
    try {
      // Only ever auto-delete files inside our own downloads cache directory!
      const dlDir = path.resolve(this.userDataDir, 'downloads');
      const target = path.resolve(archivePath);
      if (target.toLowerCase().startsWith(dlDir.toLowerCase() + path.sep)) {
        fs.rmSync(target, { force: true });
        fs.rmSync(`${target}.starpart`, { force: true });
        fs.rmSync(`${target}.starmeta.json`, { force: true });
      }
    } catch {
      // non-fatal
    }
  }

  private async finalizeNormalizedMod(
    game: GameConfig,
    modId: string,
    modStagingRoot: string,
    sourceDirToNormalize: string,
    filesDir: string,
    baseName: string,
    metaOverride?: Partial<InstalledMod>,
    cleanupArchivePath?: string
  ): Promise<InstalledMod> {
    if (metaOverride?.targetSubdirOverride) { checkRelative(metaOverride.targetSubdirOverride); checkSavePath(metaOverride.targetSubdirOverride); }
    const forceRoot =
      metaOverride?.isFramework === true ||
      (metaOverride?.targetSubdirOverride !== undefined && metaOverride?.targetSubdirOverride !== null);

    if (!this.state.games.includes(game)) throw new Error('游戏已从库中移除，已取消本次安装。');
    const { manifest, iconDataUrl, autoBaseSubdir, autoRouteNote } = this.normalizeStagedLayout(
      sourceDirToNormalize,
      filesDir,
      game,
      sanitizeSegment(metaOverride?.name || baseName),
      forceRoot
    );

    const rawDir = path.join(modStagingRoot, '_raw');
    if (fs.existsSync(rawDir)) fs.rmSync(rawDir, { recursive: true, force: true });
    const assembledDir = path.join(modStagingRoot, '_assembled');
    if (fs.existsSync(assembledDir)) fs.rmSync(assembledDir, { recursive: true, force: true });

    const files = walkFiles(filesDir);
    if (!files.length) throw new Error('安装包没有可部署的文件。');
    for (const rel of files) checkSavePath(rel);
    const sizeBytes = dirSizeBytes(filesDir);
    const now = new Date().toISOString();

    const mod: InstalledMod = {
      id: modId,
      gameId: game.id,
      name: (metaOverride?.name || manifest?.name || baseName).replace(/_/g, ' '),
      fullName: metaOverride?.fullName || manifest?.name || baseName,
      version: metaOverride?.version || manifest?.version_number || '1.0.0',
      author: metaOverride?.author || manifest?.author || '本地导入',
      description: metaOverride?.description || manifest?.description || '从本地压缩包或目录导入的 Mod。',
      source: metaOverride?.source || 'local',
      sourceId: metaOverride?.sourceId,
      sourceUrl: metaOverride?.sourceUrl || manifest?.website_url,
      nexusModId: metaOverride?.nexusModId,
      nexusDomain: metaOverride?.nexusDomain,
      iconUrl: metaOverride?.iconUrl || iconDataUrl,
      categories: metaOverride?.categories?.length ? metaOverride.categories : ['本地导入'],
      dependencies: [...new Set([...(metaOverride?.dependencies ?? []), ...(Array.isArray(manifest?.dependencies) ? manifest.dependencies.filter(d => typeof d === 'string') : [])])],
      nexusRequirements: metaOverride?.nexusRequirements,
      files,
      autoBaseSubdir,
      autoRouteNote,
      targetSubdirOverride: metaOverride?.targetSubdirOverride ?? null,
      isFramework: metaOverride?.isFramework,
      sizeBytes,
      installedAt: now,
      updatedAt: now,
    };

    const list = this.state.modsByGame[game.id] ?? [];
    const existingIdx = list.findIndex(
      (m) =>
        (mod.sourceId && m.sourceId === mod.sourceId) ||
        (mod.fullName &&
          m.fullName?.toLowerCase() === mod.fullName.toLowerCase() &&
          (mod.source === m.source || m.source === 'local' || mod.fullName.includes('-')))
    );

    const replaced = list[existingIdx];
    if (existingIdx >= 0) {
      const old = list[existingIdx];
      if (mod.targetSubdirOverride === null && old.targetSubdirOverride !== undefined) {
        mod.targetSubdirOverride = old.targetSubdirOverride;
      }
      // Keep the previous staging files while existing deployments may still link to them.
      list.splice(existingIdx, 1, mod);
      for (const p of game.profiles) {
        p.enabledModIds = p.enabledModIds.map((id) => (id === old.id ? mod.id : id));
        p.loadOrder = p.loadOrder.map((id) => (id === old.id ? mod.id : id));
      }
    } else {
      list.push(mod);
      const active = this.getActiveProfile(game);
      if (!active.enabledModIds.includes(mod.id)) {
        active.enabledModIds.push(mod.id);
      }
      if (!active.loadOrder.includes(mod.id)) {
        active.loadOrder.push(mod.id);
      }
      active.updatedAt = now;
    }

    this.state.modsByGame[game.id] = list;
    game.hasPendingChanges = true;
    this.addLog(
      'success',
      `已安装 Mod：${mod.name} v${mod.version}`,
      autoRouteNote ? `${autoRouteNote}（${files.length} 个文件）` : `包含 ${files.length} 个文件`
    );

    // Commit the install before deployment. A failed deployment remains retryable.
    this.emitState();
    if (this.state.settings.autoDeployOnInstall && game.installPath && fs.existsSync(game.installPath)) {
      await this.deployGame(game.id);
    }
    if (replaced && !(this.state.deployedByGame[game.id] ?? []).some(r => r.modId === replaced.id)) {
      fs.rmSync(this.getModStagingDir(game.id, replaced.id), { recursive: true, force: true });
    }

    if (this.state.settings.autoDeleteDownloadedArchive !== false) {
      this.safeCleanupArchive(cleanupArchivePath);
    }

    return mod;
  }

  // ==================== Install Local Mod (Streaming .zip/.7z/.rar + FOMOD/Variant/Installer Wizard) ====================

  async installLocalMod(
    gameId: string,
    sourcePath: string,
    metaOverride?: Partial<InstalledMod>,
    internalOptions?: { cleanupArchivePath?: string; skipInteractiveInspect?: boolean }
  ): Promise<InstalledMod | null> {
    const game = this.getGameOrThrow(gameId);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`找不到本地文件或目录：${sourcePath}`);
    }

    const stat = fs.statSync(sourcePath);
    const baseName = path.basename(sourcePath, path.extname(sourcePath));
    const modId = uid('mod');
    (this.state.modStagingRoots ??= {})[modId] = this.state.settings.stagingRoot;
    const modStagingRoot = this.getModStagingDir(gameId, modId);
    const rawExtractDir = path.join(modStagingRoot, '_raw');
    const filesDir = path.join(modStagingRoot, 'files');

    if (stat.isDirectory()) {
      const relative = path.relative(fs.realpathSync(sourcePath), modStagingRoot);
      if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
        throw new Error('请选择具体的 Mod 文件夹，不能导入包含暂存仓库的目录。');
      }
    }
    fs.mkdirSync(rawExtractDir, { recursive: true });

    try {
      if (stat.isDirectory()) {
        copyDirRecursive(sourcePath, rawExtractDir);
      } else if (isSupportedArchivePath(sourcePath)) {
        const res = await extractArchiveStreaming(sourcePath, rawExtractDir);
        this.addLog('info', `流式解压完成：${path.basename(sourcePath)}`, `${res.kind.toUpperCase()} · ${res.engine}`);
      } else {
        fs.copyFileSync(sourcePath, path.join(rawExtractDir, path.basename(sourcePath)));
      }

      const skipInspect =
        internalOptions?.skipInteractiveInspect === true || metaOverride?.isFramework === true;
      if (!skipInspect) {
        const inspection = inspectExtractedArchive(rawExtractDir, game);
        if (inspection.kind !== 'direct') {
          const pendingId = uid('pending');
          const prompt: PendingModInstallPrompt = {
            pendingId,
            gameId,
            modName: (metaOverride?.name || baseName).replace(/_/g, ' '),
            version: metaOverride?.version || '1.0.0',
            kind: inspection.kind,
            summary: inspection.summary || '该 Mod 需要你确认安装选项。',
            extractedDir: rawExtractDir,
            installerPath: inspection.installerPath,
            installerName: inspection.installerName,
            groups: inspection.groups,
          };

          this.pendingInstalls.set(pendingId, {
            prompt,
            gameId,
            modId,
            modStagingRoot,
            rawExtractDir,
            filesDir,
            baseName,
            inspection,
            metaOverride,
            cleanupArchivePath: internalOptions?.cleanupArchivePath,
          });
          this.addLog('info', `待确认安装：${prompt.modName}`, prompt.summary);
          this.hooks.onInstallPrompt?.(prompt);
          this.emitState();
          return null;
        }
      }

      return await this.finalizeNormalizedMod(
        game,
        modId,
        modStagingRoot,
        rawExtractDir,
        filesDir,
        baseName,
        metaOverride,
        internalOptions?.cleanupArchivePath
      );
    } catch (err) {
      if (!this.state.modsByGame[gameId]?.some(m => m.id === modId) && fs.existsSync(modStagingRoot)) {
        fs.rmSync(modStagingRoot, { recursive: true, force: true });
      }
      throw err;
    }
  }

  private applyFomodMappings(
    fomodRootDir: string,
    assembledDir: string,
    mappings: FomodFileMapping[]
  ): void {
    const resolveCaseInsensitive = (base: string, rel: string): string | null => {
      const parts = rel.split('/').filter(Boolean);
      let cur = base;
      for (const part of parts) {
        const direct = path.join(cur, part);
        if (fs.existsSync(direct)) {
          cur = direct;
          continue;
        }
        if (!fs.existsSync(cur) || !fs.statSync(cur).isDirectory()) return null;
        const match = fs.readdirSync(cur).find((e) => e.toLowerCase() === part.toLowerCase());
        if (!match) return null;
        cur = path.join(cur, match);
      }
      return cur;
    };

    for (const m of mappings) {
      if (m.source) inside(fomodRootDir, m.source);
      if (m.destination) checkRelative(m.destination.replace(/[\\/]$/, ''));
      const absSrc = resolveCaseInsensitive(fomodRootDir, m.source);
      if (!absSrc || !fs.existsSync(absSrc)) continue;
      const destRel = cleanSubdir(m.destination);
      const target = destRel ? path.join(assembledDir, destRel) : assembledDir;
      const st = fs.statSync(absSrc);
      if (st.isDirectory()) {
        copyDirRecursive(absSrc, target);
      } else {
        const finalFile =
          destRel && path.extname(destRel)
            ? path.join(assembledDir, destRel)
            : path.join(target, path.basename(absSrc));
        fs.mkdirSync(path.dirname(finalFile), { recursive: true });
        fs.copyFileSync(absSrc, finalFile);
      }
    }
  }

  async resolvePendingModInstall(
    pendingId: string,
    decision: { mode: 'apply-options' | 'force-direct'; selectedOptionIds?: string[] }
  ): Promise<InstalledMod> {
    const ctx = this.pendingInstalls.get(pendingId);
    if (!ctx) {
      throw new Error('该待安装任务已过期或已完成。');
    }
    this.pendingInstalls.delete(pendingId);
    const game = this.getGameOrThrow(ctx.gameId);

    try {
      if (decision.mode === 'force-direct') {
        return await this.finalizeNormalizedMod(
          game,
          ctx.modId,
          ctx.modStagingRoot,
          ctx.rawExtractDir,
          ctx.filesDir,
          ctx.baseName,
          ctx.metaOverride,
          ctx.cleanupArchivePath
        );
      }

      const selectedSet = new Set(decision.selectedOptionIds ?? []);
      const assembledDir = path.join(ctx.modStagingRoot, '_assembled');
      fs.mkdirSync(assembledDir, { recursive: true });

      if (ctx.inspection.kind === 'fomod' && ctx.inspection.fomodRootDir) {
        if (ctx.inspection.fomodRequiredFiles?.length) {
          this.applyFomodMappings(
            ctx.inspection.fomodRootDir,
            assembledDir,
            ctx.inspection.fomodRequiredFiles
          );
        }
        for (const group of ctx.inspection.groups ?? []) {
          for (const opt of group.options) {
            if (selectedSet.has(opt.id) && opt.fomodFiles?.length) {
              this.applyFomodMappings(ctx.inspection.fomodRootDir, assembledDir, opt.fomodFiles);
            }
          }
        }
      } else if (ctx.inspection.kind === 'variants') {
        // Locate unwrapped work dir matching where top-level variant dirs live
        let workDir = ctx.rawExtractDir;
        for (let d = 0; d < 3; d++) {
          const entries = fs
            .readdirSync(workDir, { withFileTypes: true })
            .filter((e) => e.name !== '__MACOSX');
          if (entries.length === 1 && entries[0].isDirectory()) {
            workDir = path.join(workDir, entries[0].name);
          } else {
            break;
          }
        }
        for (const group of ctx.inspection.groups ?? []) {
          for (const opt of group.options) {
            if (selectedSet.has(opt.id) && opt.variantDir) {
              const srcVariant = inside(workDir, opt.variantDir);
              if (fs.existsSync(srcVariant)) {
                copyDirRecursive(srcVariant, assembledDir);
              }
            }
          }
        }
      }

      if (walkFiles(assembledDir).length === 0) {
        throw new Error('未选择包含有效文件的选项分支，请至少勾选一个选项。');
      }

      return await this.finalizeNormalizedMod(
        game,
        ctx.modId,
        ctx.modStagingRoot,
        assembledDir,
        ctx.filesDir,
        ctx.baseName,
        ctx.metaOverride,
        ctx.cleanupArchivePath
      );
    } catch (err) {
      if (!this.state.modsByGame[game.id]?.some(m => m.id === ctx.modId) && fs.existsSync(ctx.modStagingRoot)) {
        fs.rmSync(ctx.modStagingRoot, { recursive: true, force: true });
      }
      throw err;
    }
  }

  launchPendingInstaller(pendingId: string): { launched: boolean; installerPath: string } {
    const ctx = this.pendingInstalls.get(pendingId);
    if (!ctx?.prompt.installerPath || !fs.existsSync(ctx.prompt.installerPath)) {
      throw new Error('未找到对应的官方安装程序文件。');
    }
    const installerPath = ctx.prompt.installerPath;
    const cwd = path.dirname(installerPath);
    const isBat = /\.(bat|cmd)$/i.test(installerPath);

    if (isBat) {
      const child = spawn('cmd.exe', ['/c', 'start', '""', installerPath], {
        cwd,
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: false,
      });
      child.unref();
    } else {
      const child = spawn(installerPath, [], {
        cwd,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }

    if (this.state.settings.autoDeleteDownloadedArchive !== false) {
      this.safeCleanupArchive(ctx.cleanupArchivePath);
    }
    this.addLog('success', `已启动官方安装程序：${ctx.prompt.installerName}`, installerPath);
    this.emitState();
    return { launched: true, installerPath };
  }

  cancelPendingModInstall(pendingId: string): void {
    const ctx = this.pendingInstalls.get(pendingId);
    if (!ctx) return;
    this.pendingInstalls.delete(pendingId);
    if (ctx.prompt.kind !== 'installer' && fs.existsSync(ctx.modStagingRoot)) {
      fs.rmSync(ctx.modStagingRoot, { recursive: true, force: true });
    }
    if (this.state.settings.autoDeleteDownloadedArchive !== false) {
      this.safeCleanupArchive(ctx.cleanupArchivePath);
    }
  }

  // ==================== Online Download & Install (Multi-Thread + Resume + CDN Race) ====================

  cancelDownloadTask(taskId: string): boolean {
    const controller = this.activeDownloads.get(taskId);
    if (!controller) return false;
    controller.abort(new Error('已暂停下载（进度已自动保存，点击「继续续传」可从断点恢复）'));
    return true;
  }

  async retryDownloadTask(taskId: string): Promise<InstalledMod | null> {
    const job = this.retryJobs.get(taskId);
    if (!job) {
      throw new Error('该下载任务已不可重试，请从在线模组库重新发起下载。');
    }
    this.retryJobs.delete(taskId);
    return job();
  }

  async installOnlineMod(
    gameId: string,
    item: OnlineModItem,
    options: {
      versionNumber?: string;
      fileId?: number;
      installDependencies?: boolean;
      forceTargetSubdir?: string;
      isFramework?: boolean;
      mirrors?: DownloadMirror[];
      reuseTaskId?: string;
    } = {}
  ): Promise<InstalledMod | null> {
    const game = this.getGameOrThrow(gameId);

    const selectedVersion = options.versionNumber
      ? item.versions?.find((v) => v.versionNumber === options.versionNumber)
      : item.versions?.[0];

    let downloadUrl = selectedVersion?.downloadUrl || item.downloadUrl || '';
    let mirrors: DownloadMirror[] = options.mirrors ? [...options.mirrors] : [];
    let versionNum = selectedVersion?.versionNumber || item.version || '1.0.0';
    let modName = item.name;
    const deps = selectedVersion?.dependencies ?? item.dependencies ?? [];

    const taskId = options.reuseTaskId || uid('dl');
    const configuredThreads = Math.max(
      1,
      Math.min(16, Math.floor(this.state.settings.downloadThreads ?? 8))
    );
    const enableMultiThread = this.state.settings.downloadMultiThreadEnabled !== false;
    const enableCdnRace = this.state.settings.downloadCdnRaceEnabled !== false;

    const task: DownloadTask = {
      id: taskId,
      gameId,
      modName,
      version: versionNum,
      source: item.source,
      status: 'downloading',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: selectedVersion?.fileSize || item.fileSize || 0,
      speedBytesPerSec: 0,
      threads: enableMultiThread ? configuredThreads : 1,
      resumedBytes: 0,
      canRetry: false,
      message: '正在连接下载节点...',
      createdAt: this.tasks.get(taskId)?.createdAt || new Date().toISOString(),
    };
    this.emitTask(task);

    const abortController = new AbortController();
    this.activeDownloads.set(taskId, abortController);

    try {
      if (item.source === 'nexus' && (!downloadUrl || mirrors.length === 0) && item.nexusDomain && item.nexusModId) {
        task.message = '正在向 Nexus API 请求多节点 CDN 镜像列表...';
        this.emitTask(task);
        const resolved = await this.online.resolveNexusDownloadUrl(
          item.nexusDomain,
          item.nexusModId,
          this.state.settings.nexusApiKey,
          options.fileId
        );
        downloadUrl = resolved.downloadUrl;
        mirrors = resolved.mirrors;
        versionNum = resolved.version;
        modName = resolved.modName;
      }

      if (mirrors.length === 0 && downloadUrl) {
        let hostLabel = '直连 CDN';
        try {
          hostLabel = new URL(downloadUrl).hostname;
        } catch {
          // ignore
        }
        mirrors = [{ name: hostLabel, shortName: hostLabel, url: downloadUrl }];
      }

      if (mirrors.length === 0) {
        throw new Error('该 Mod 未提供直接下载链接。');
      }

      const dlCacheDir = path.join(this.userDataDir, 'downloads');
      const urlExtMatch = (downloadUrl.split('?')[0] || '').match(/\.(zip|7z|rar|tar\.gz|tgz)$/i);
      const archiveExt = urlExtMatch ? `.${urlExtMatch[1].toLowerCase()}` : '.zip';
      const safeFile = `${taskId}${archiveExt}`;
      const destZip = path.join(dlCacheDir, safeFile);

      const dlResult = await downloadFileAccelerated({
        mirrors,
        destPath: destZip,
        threads: configuredThreads,
        enableMultiThread,
        enableCdnRace,
        signal: abortController.signal,
        onProgress: (info) => {
          task.downloadedBytes = info.downloadedBytes;
          task.totalBytes = info.totalBytes || task.totalBytes;
          task.speedBytesPerSec = info.speedBytesPerSec;
          task.threads = info.threads;
          task.resumedBytes = info.resumedBytes;
          task.cdnNode = info.cdnNode;
          task.chunkBitmap = info.chunkBitmap;
          task.progress =
            info.totalBytes > 0
              ? Math.min(99, Math.round((info.downloadedBytes / info.totalBytes) * 100))
              : 45;
          task.message = info.phaseMessage;
          this.emitTask(task);
        },
      });

      const avgMBps = (dlResult.avgSpeedBytesPerSec / (1024 * 1024)).toFixed(2);
      const resumeDetail =
        dlResult.resumedBytes > 0
          ? `，断点续传 ${(dlResult.resumedBytes / (1024 * 1024)).toFixed(1)} MB`
          : '';
      this.addLog(
        'info',
        `下载完成：${modName} (${dlResult.threadsUsed} 线程 / ${dlResult.chunksCount} 分片)`,
        `优选节点 ${dlResult.selectedMirror} · 均速 ${avgMBps} MB/s${resumeDetail}`
      );

      task.status = 'extracting';
      task.progress = 100;
      task.speedBytesPerSec = 0;
      task.message = '正在流式解压并智能识别目录结构...';
      this.emitTask(task);

      const isBepInExPack = /bepinexpack/i.test(item.fullName || item.name);
      const installed = await this.installLocalMod(
        gameId,
        destZip,
        {
          name: modName,
          fullName: item.fullName,
          version: versionNum,
          author: item.author,
          description: item.description || item.summary,
          source: item.source,
          sourceId: item.id,
          sourceUrl: item.packageUrl,
          nexusModId: item.nexusModId,
          nexusDomain: item.nexusDomain,
          iconUrl: item.iconUrl,
          categories: item.categories,
          dependencies: deps,
          nexusRequirements: item.nexusRequirements,
          targetSubdirOverride:
            options.forceTargetSubdir !== undefined
              ? options.forceTargetSubdir
              : isBepInExPack
                ? ''
                : undefined,
          isFramework: options.isFramework ?? isBepInExPack,
        },
        {
          cleanupArchivePath: destZip,
        }
      );

      if (!installed) {
        this.retryJobs.delete(taskId);
        task.status = 'completed';
        task.progress = 100;
        task.canRetry = false;
        task.error = undefined;
        task.errorHint = undefined;
        task.message = '已下载解压 · 请在弹窗中确认安装选项或运行官方安装向导';
        this.emitTask(task);
        return null;
      }

      if (
        options.installDependencies &&
        item.source === 'thunderstore' &&
        installed.dependencies.length > 0
      ) {
        const enabledProfile = this.getActiveProfile(game);
        const issues = computeDependencyIssues(this.state.modsByGame[gameId] ?? [], enabledProfile)
          .filter(issue => issue.modId === installed.id);
        for (const issue of issues) {
          if (issue.status === 'disabled' && issue.existingModId) {
            this.toggleMod(gameId, issue.existingModId, true);
            continue;
          }
          const dep = await this.online.findThunderstorePackageByDep(game.thunderstoreCommunity || '', issue.depString);
          if (!dep) throw new Error(`模组已入库，未找到前置：${issue.depString}`);
          const framework = /bepinexpack/i.test(dep.item.fullName);
          const depMod = await this.installOnlineMod(gameId, { ...dep.item, versions: [dep.version] }, {
            versionNumber: dep.version.versionNumber, installDependencies: true,
            isFramework: framework, forceTargetSubdir: framework ? '' : undefined,
          });
          if (depMod && !enabledProfile.enabledModIds.includes(depMod.id)) this.toggleMod(gameId, depMod.id, true);
        }
        if (this.state.settings.autoDeployOnInstall && game.hasPendingChanges && game.installPath) await this.deployGame(gameId);
      }

      this.retryJobs.delete(taskId);
      task.status = 'completed';
      task.progress = 100;
      task.canRetry = false;
      task.error = undefined;
      task.errorHint = undefined;
      const count = (this.state.deployedByGame[gameId] ?? []).filter(r => r.modId === installed.id).length;
      task.message = count ? `已入库并部署 ${count} 个文件` : '已入库，当前无生效的部署文件';
      this.emitTask(task);
      return installed;
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      const parsedFileIdMatch = rawErr.match(/NEXUS_FREE_USE_NXM\[fileId=(\d+)\]/);
      const resolvedFileId = parsedFileIdMatch ? Number(parsedFileIdMatch[1]) : options.fileId;
      const nexusFilesUrl =
        item.source === 'nexus' && item.packageUrl
          ? resolvedFileId
            ? `${item.packageUrl}?tab=files&file_id=${resolvedFileId}&nmm=1`
            : `${item.packageUrl}?tab=files`
          : item.packageUrl;
      const errInfo = buildDownloadErrorInfo(rawErr, nexusFilesUrl);

      if (errInfo.errorKind === 'nexus-free-nxm') {
        task.status = 'waiting-browser';
        task.speedBytesPerSec = 0;
        task.error = undefined;
        task.errorKind = 'nexus-free-nxm';
        task.fallbackUrl = errInfo.fallbackUrl;
        task.canRetry = false;
        task.message = '已在浏览器打开官方下载页，请点击 “Slow Download”';
        task.errorHint =
          '在打开的浏览器页面中点击 Slow Download 后，将自动唤起 Star_Modmanager 并走内置 8 线程高速下载安装。';
        this.emitTask(task);
        this.addLog('info', `等待浏览器触发 Slow Download：${modName}`);
        this.emitState();
        throw err;
      }

      task.status = 'error';
      task.speedBytesPerSec = 0;
      task.error = errInfo.error;
      task.errorHint = errInfo.errorHint;
      task.errorKind = errInfo.errorKind;
      task.fallbackUrl = errInfo.fallbackUrl;
      task.message =
        errInfo.errorKind === 'missing-nexus-key'
          ? '请先配置 Nexus Personal API Key'
          : '下载/安装出错（可断点续传）';
      task.canRetry = errInfo.errorKind !== 'missing-nexus-key';
      if (task.canRetry) {
        // Preserve retry job referencing the SAME taskId & destination path so .starpart + .starmeta.json resume seamlessly!
        this.retryJobs.set(taskId, () =>
          this.installOnlineMod(gameId, item, {
            ...options,
            mirrors: mirrors.length > 0 ? mirrors : options.mirrors,
            reuseTaskId: taskId,
          })
        );
      }
      this.emitTask(task);
      this.addLog('error', `在线安装未完成：${modName}`, errInfo.error);
      this.emitState();
      throw err;
    } finally {
      this.activeDownloads.delete(taskId);
    }
  }

  async installDirectUrl(
    gameId: string,
    url: string,
    customName?: string
  ): Promise<InstalledMod | null> {
    const trimmed = url.trim();
    if (trimmed.toLowerCase().startsWith('nxm://')) {
      return this.installFromNxmUrl(trimmed, gameId);
    }

    const parsedUrl = new URL(trimmed);
    const guessName =
      customName?.trim() ||
      decodeURIComponent(path.basename(parsedUrl.pathname, path.extname(parsedUrl.pathname))) ||
      'Remote_Mod';

    const syntheticItem: OnlineModItem = {
      id: `url_${crypto.createHash('md5').update(trimmed).digest('hex').slice(0, 10)}`,
      source: 'custom-url',
      name: guessName,
      fullName: guessName,
      author: parsedUrl.hostname,
      summary: `直接从 ${parsedUrl.hostname} 下载安装`,
      description: `来源链接：${trimmed}`,
      version: '1.0.0',
      downloads: 0,
      rating: 0,
      categories: ['直链安装'],
      packageUrl: trimmed,
      downloadUrl: trimmed,
      updatedAt: new Date().toISOString(),
      dependencies: [],
    };
    return this.installOnlineMod(gameId, syntheticItem, { installDependencies: false });
  }

  // ==================== Mod Toggles, Load Order, Delete ====================

  toggleMod(gameId: string, modId: string, enabled?: boolean): void {
    const game = this.getGameOrThrow(gameId);
    const profile = this.getActiveProfile(game);
    const currentlyEnabled = profile.enabledModIds.includes(modId);
    const next = enabled !== undefined ? enabled : !currentlyEnabled;

    if (next && !currentlyEnabled) {
      profile.enabledModIds.push(modId);
      if (!profile.loadOrder.includes(modId)) {
        profile.loadOrder.push(modId);
      }
    } else if (!next && currentlyEnabled) {
      profile.enabledModIds = profile.enabledModIds.filter((id) => id !== modId);
    }

    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;
    this.emitState();
  }

  setAllModsEnabled(gameId: string, enabled: boolean): void {
    const game = this.getGameOrThrow(gameId);
    const profile = this.getActiveProfile(game);
    const mods = this.state.modsByGame[gameId] ?? [];

    if (enabled) {
      profile.enabledModIds = mods.map((m) => m.id);
      for (const m of mods) {
        if (!profile.loadOrder.includes(m.id)) {
          profile.loadOrder.push(m.id);
        }
      }
    } else {
      profile.enabledModIds = [];
    }

    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;
    this.addLog('info', `${game.name}：已${enabled ? '全部启用' : '全部禁用'} Mod`);
    this.emitState();
  }

  reorderLoadOrder(gameId: string, orderedModIds: string[]): void {
    const game = this.getGameOrThrow(gameId);
    const profile = this.getActiveProfile(game);
    profile.loadOrder = orderedModIds;
    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;
    this.emitState();
  }

  async removeMod(gameId: string, modId: string): Promise<{ removedNames: string[]; syncedGameDir: boolean }> {
    return this.removeModsBatch(gameId, [modId]);
  }

  async removeModsBatch(
    gameId: string,
    modIds: string[]
  ): Promise<{ removedNames: string[]; syncedGameDir: boolean }> {
    const game = this.getGameOrThrow(gameId);
    const idSet = new Set(modIds);
    if (this.runningGames.get(gameId)?.size) throw new Error('请先退出游戏再卸载模组。');
    const mods = this.state.modsByGame[gameId] ?? [];
    const targets = mods.filter((m) => idSet.has(m.id));
    if (targets.length === 0) {
      return { removedNames: [], syncedGameDir: false };
    }

    this.state.modsByGame[gameId] = mods.filter((m) => !idSet.has(m.id));
    for (const p of game.profiles) {
      p.enabledModIds = p.enabledModIds.filter((id) => !idSet.has(id));
      p.loadOrder = p.loadOrder.filter((id) => !idSet.has(id));
    }

    const removedNames = targets.map((t) => t.name);
    game.hasPendingChanges = true;
    this.addLog(
      'warn',
      targets.length === 1
        ? `已一键卸载 Mod：${removedNames[0]}`
        : `已批量卸载 ${targets.length} 个 Mod`,
      removedNames.join('、')
    );

    // Immediately clean deployed files from the game directory & restore vanilla backups!
    let syncedGameDir = false;
    const hadDeployed = (this.state.deployedByGame[gameId]?.length ?? 0) > 0;
    this.emitState();
    if (game.installPath && fs.existsSync(game.installPath) && hadDeployed) {
      await this.deployGame(gameId);
      syncedGameDir = true;
    } else {
      this.emitState();
    }

    for (const target of targets) {
      if (this.state.deployedByGame[gameId]?.some(record => record.modId === target.id)) continue;
      const stagingDir = this.getModStagingDir(gameId, target.id);
      if (fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }

    return { removedNames, syncedGameDir };
  }

  // ==================== Safe Non-Destructive Deploy & Purge ====================

  purgeGame(gameId: string, preparingDeploy = false): { removedCount: number; restoredCount: number } {
    const game = this.getGameOrThrow(gameId);
    if (this.runningGames.get(gameId)?.size) throw new Error('游戏进程正在运行，请先退出再部署或还原。');
    const records = this.state.deployedByGame[gameId] ?? [];
    if (records.length && !this.state.deploymentRoots?.[gameId] && !this.legacyRootMatches(gameId, game.installPath)) {
      throw new Error('无法核对旧部署清单的原游戏目录。请重新绑定原目录并检查原暂存仓库，已保留游戏文件和备份。');
    }
    const roots = this.state.deploymentRoots?.[gameId] ?? { game: game.installPath, backups: this.getBackupDir(gameId) };
    const recoveryRoot = inside(this.userDataDir, 'recovered-files/' + gameId + '/' + uid('restore'));
    const { removedCount, restoredCount, recovered } = restoreFiles(roots, records, recoveryRoot);
    if (recovered) this.addLog('warn', '已单独保存本地变更文件', recoveryRoot);

    this.state.deployedByGame[gameId] = [];
    game.deploymentPurged = !preparingDeploy;
    game.hasPendingChanges = preparingDeploy;
    this.addLog(
      'info',
      `已纯净还原：${game.name}`,
      `清理 ${removedCount} 个 Mod 文件，恢复 ${restoredCount} 个原版备份`
    );
    this.emitState();
    // Leave backups intact until the cleared manifest is durably saved.
    for (const rec of records) {
      if (rec.hadOriginalBackup) fs.rmSync(inside(roots.backups, rec.relativePath), { force: true });
    }
    if (this.state.deploymentRoots?.[gameId]) {
      try {
        if (fs.existsSync(roots.backups) && roots.backups.toLowerCase().startsWith(this.userDataDir.toLowerCase())) {
          fs.rmSync(roots.backups, { recursive: true, force: true });
        }
      } catch {
        // non-fatal
      }
      delete this.state.deploymentRoots[gameId];
      this.saveState();
    }
    const installedIds = new Set((this.state.modsByGame[gameId] ?? []).map(mod => mod.id));
    for (const id of new Set(records.map(record => record.modId))) {
      if (!installedIds.has(id)) {
        fs.rmSync(this.getModStagingDir(gameId, id), { recursive: true, force: true });
        if (this.state.modStagingRoots) delete this.state.modStagingRoots[id];
      }
    }
    return { removedCount, restoredCount };
  }

  async deployGame(gameId: string): Promise<DeployResult> {
    const game = this.getGameOrThrow(gameId);
    if (!game.installPath || !fs.existsSync(game.installPath)) {
      throw new Error('游戏安装目录尚未配置或不存在，请先指定游戏目录或创建本地测试沙盒。');
    }


    const profile = this.getActiveProfile(game);
    const mods = this.state.modsByGame[gameId] ?? [];
    const modMap = new Map(mods.map((m) => [m.id, m]));
    const enabledSet = new Set(profile.enabledModIds);

    const orderedEnabled: InstalledMod[] = [];
    const seen = new Set<string>();
    for (const id of profile.loadOrder) {
      const m = modMap.get(id);
      if (m && enabledSet.has(id) && !seen.has(id)) {
        orderedEnabled.push(m);
        seen.add(id);
      }
    }
    for (const id of profile.enabledModIds) {
      const m = modMap.get(id);
      if (m && !seen.has(id)) {
        orderedEnabled.push(m);
        seen.add(id);
      }
    }

    const gameRoot = fs.realpathSync(game.installPath);
    checkSavePath(gameRoot);
    const winners = new Map<string, PlanFile>();
    const previous = new Map((this.state.deployedByGame[gameId] ?? []).map(r => [r.relativePath.toLowerCase(), r]));
    for (const mod of orderedEnabled) {
      const stage = inside(this.getModStagingDir(gameId, mod.id), 'files');
      if (!mod.files.length) throw new Error(`模组没有可部署的文件：${mod.name}`);
      for (const rel of mod.files) {
        const src = inside(stage, rel);
        if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) throw new Error(`暂存文件缺失：${mod.name} / ${rel}`);
        const target = resolveModFileTargetPath(mod, rel);
        checkSavePath(target);
        if (!game.isSandbox) checkPluginFile(src, target);
        const key = target.toLowerCase();
        const dest = inside(gameRoot, target, previous.get(key)?.method === 'symlink');
        if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`目标与现有文件夹冲突：${target}`);
        winners.set(key, { src, rel: target, modId: mod.id });
      }
    }
    const files = [...winners.values()];
    const { removedCount, restoredCount } = this.purgeGame(gameId, true);
    const roots = { game: gameRoot, backups: inside(this.userDataDir, 'deployment-backups/' + gameId + '/' + uid('deploy')) };
    const finalRecords = prepareDeployment(roots, files, game.deployMethod);
    (this.state.deploymentRoots ??= {})[gameId] = roots;
    this.state.deployedByGame[gameId] = finalRecords;
    game.hasPendingChanges = true;
    this.saveState();
    let failedIndex = -1;
    try {
      for (let index = 0; index < files.length; index++) {
        failedIndex = index;
        applyFile(roots, files[index], finalRecords[index]);
      }
    } catch (error) {
      // Only roll back files that were actually written or attempted; leave untouched trailing vanilla files intact
      // so restoreFiles never falsely flags untouched vanilla files as "local edits".
      const touched = failedIndex >= 0 ? finalRecords.slice(0, failedIndex + 1) : [];
      const untouched = failedIndex >= 0 ? finalRecords.slice(failedIndex + 1) : finalRecords;
      this.state.deployedByGame[gameId] = touched;
      this.saveState();
      for (const rec of untouched) {
        if (rec.hadOriginalBackup) {
          fs.rmSync(inside(roots.backups, rec.relativePath), { force: true });
        }
      }
      this.purgeGame(gameId, true);
      throw error;
    }
    const fallbackUsed = finalRecords.some(record => record.method !== game.deployMethod);
    const effectiveMethod = finalRecords.find(record => record.method !== game.deployMethod)?.method ?? game.deployMethod;
    const warnings = fallbackUsed ? ['部分文件已使用备用部署方式。'] : [];
    game.deploymentPurged = false;
    game.hasPendingChanges = false;
    game.lastDeployedAt = new Date().toISOString();

    this.addLog(
      'success',
      `部署成功：${game.name}`,
      `共部署 ${finalRecords.length} 个文件（方案：${profile.name}）`
    );
    this.emitState();

    return {
      deployedCount: finalRecords.length,
      restoredCount,
      removedCount,
      methodUsed: effectiveMethod,
      fallbackUsed,
      warnings,
    };
  }

  // ==================== Profiles ====================

  createProfile(gameId: string, name: string, cloneFromId?: string): GameProfile {
    const game = this.getGameOrThrow(gameId);
    const now = new Date().toISOString();
    const source = cloneFromId ? game.profiles.find((p) => p.id === cloneFromId) : undefined;

    const profile: GameProfile = {
      id: uid('prof'),
      name: name.trim() || `方案 ${game.profiles.length + 1}`,
      description: source ? `复制自「${source.name}」` : '新建独立配置方案',
      enabledModIds: source ? [...source.enabledModIds] : [],
      loadOrder: source ? [...source.loadOrder] : (this.state.modsByGame[gameId] ?? []).map((m) => m.id),
      createdAt: now,
      updatedAt: now,
    };

    game.profiles.push(profile);
    game.activeProfileId = profile.id;
    game.hasPendingChanges = true;
    this.addLog('info', `新建方案：${profile.name}（${game.name}）`);
    this.emitState();
    return profile;
  }

  switchProfile(gameId: string, profileId: string): void {
    const game = this.getGameOrThrow(gameId);
    const target = game.profiles.find((p) => p.id === profileId);
    if (!target) throw new Error('目标配置方案不存在');
    if (game.activeProfileId === profileId) return;

    game.activeProfileId = profileId;
    game.hasPendingChanges = true;
    this.addLog('info', `已切换配置方案：${target.name}`, '点击“部署生效”即可应用到游戏目录');
    this.emitState();
  }

  deleteProfile(gameId: string, profileId: string): void {
    const game = this.getGameOrThrow(gameId);
    if (this.state.bisectByGame?.[gameId]?.profileId === profileId) throw new Error('请先结束该方案的二分排查。');
    if (game.profiles.length <= 1) {
      throw new Error('至少需要保留一个配置方案');
    }
    game.profiles = game.profiles.filter((p) => p.id !== profileId);
    if (game.activeProfileId === profileId) {
      game.activeProfileId = game.profiles[0].id;
      game.hasPendingChanges = true;
    }
    this.emitState();
  }

  exportProfileJson(gameId: string, profileId?: string): string {
    const game = this.getGameOrThrow(gameId);
    const profile =
      (profileId ? game.profiles.find((p) => p.id === profileId) : undefined) ??
      this.getActiveProfile(game);
    const mods = this.state.modsByGame[gameId] ?? [];
    const modMap = new Map(mods.map((m) => [m.id, m]));

    return JSON.stringify(
      {
        format: 'star-modmanager-profile-v1',
        exportedAt: new Date().toISOString(),
        gameName: game.name,
        engine: game.engine,
        thunderstoreCommunity: game.thunderstoreCommunity,
        profileName: profile.name,
        mods: profile.loadOrder
          .filter((id) => modMap.has(id))
          .map((id) => {
            const m = modMap.get(id)!;
            return {
              name: m.name,
              fullName: m.fullName,
              version: m.version,
              source: m.source,
              targetSubdirOverride: m.targetSubdirOverride,
              enabled: profile.enabledModIds.includes(id),
            };
          }),
      },
      null,
      2
    );
  }

  // ==================== Launch Game & Settings ====================

  async launchGame(gameId: string): Promise<{
    launched: boolean;
    command: string;
    launchMode: 'steam' | 'exe';
    steamUrl?: string;
    needsDesktopApp?: boolean;
    note?: string;
  }> {
    const game = this.getGameOrThrow(gameId);
    if (game.hasPendingChanges) throw new Error('当前方案尚未成功部署，请先完成部署再启动游戏。');
    if (!game.installPath || !fs.existsSync(game.installPath)) {
      throw new Error('游戏目录未配置，请先指定游戏安装目录或创建本地测试沙盒。');
    }

    const issues = computeDependencyIssues(this.state.modsByGame[gameId] ?? [], this.getActiveProfile(game));
    if (!game.deploymentPurged && issues.length) throw new Error(`请先补齐或启用前置依赖：${issues.map(i => i.depString).join('、')}`);

    const deployed = this.state.deployedByGame[gameId] ?? [];
    const root = fs.realpathSync(game.installPath);
    const recordedRoot = this.state.deploymentRoots?.[gameId]?.game;
    if (deployed.length && recordedRoot && path.resolve(recordedRoot).toLowerCase() !== root.toLowerCase()) {
      throw new Error('部署记录对应其他目录，请还原原目录后重新部署。');
    }
    for (const rec of deployed) {
      const dest = inside(root, rec.relativePath, rec.method === 'symlink');
      if (!fs.statSync(dest, { throwIfNoEntry: false })?.isFile()) throw new Error(`部署文件缺失，请重新部署：${rec.relativePath}`);
      if (!game.isSandbox) checkPluginFile(dest, rec.relativePath);
    }
    if (!game.isSandbox && game.engine === 'bepinex' && deployed.some(r => /^bepinex[\\/](plugins|patchers)[\\/].*\.dll$/i.test(r.relativePath))) {
      const core = path.join(root, 'BepInEx', 'core');
      if (!fs.existsSync(core) || !fs.readdirSync(core).some(name => /^bepinex(\.core)?\.dll$/i.test(name))) {
        throw new Error('插件已部署，但缺少 BepInEx 核心，请安装匹配的加载器后再启动。');
      }
    }
    if (!game.isSandbox && (game.steamAppId === '413150' || game.nexusDomain === 'stardewvalley') &&
        deployed.some(r => /^mods[\\/].*[\\/]manifest\.json$/i.test(r.relativePath)) &&
        !fs.existsSync(path.join(root, 'StardewModdingAPI.exe')) &&
        !/stardewmoddingapi/i.test(game.executablePath || '')) {
      throw new Error('已部署 SMAPI 模组，但没有找到 StardewModdingAPI.exe，请先安装或指定 SMAPI 加载器。');
    }

    // Auto-detect installed Mod Loader executables across ALL supported games
    // (SMAPI, SKSE64/SKSE/SKSEVR, F4SE, SFSE, NVSE, FOSE, OBSE, ModEngine 2, Bannerlord BLSE).
    // Launching via steam://rungameid/... for games with external loaders would run the vanilla .exe,
    // completely bypassing the Mod Loader and making all installed Mods appear inactive in-game!
    const AUTO_MOD_LOADERS: Array<{ relPath: string; label: string }> = [
      { relPath: 'StardewModdingAPI.exe', label: 'SMAPI 星露谷加载器' },
      { relPath: 'skse64_loader.exe', label: 'SKSE64 脚本扩展器' },
      { relPath: 'skse_loader.exe', label: 'SKSE 脚本扩展器' },
      { relPath: 'sksevr_loader.exe', label: 'SKSEVR 脚本扩展器' },
      { relPath: 'f4se_loader.exe', label: 'F4SE 辐射4 脚本扩展器' },
      { relPath: 'sfse_loader.exe', label: 'SFSE 星空脚本扩展器' },
      { relPath: 'nvse_loader.exe', label: 'xNVSE 新维加斯脚本扩展器' },
      { relPath: 'fose_loader.exe', label: 'FOSE 辐射3 脚本扩展器' },
      { relPath: 'obse_loader.exe', label: 'OBSE 上古卷轴4 脚本扩展器' },
      { relPath: 'launchmod_eldenring.bat', label: 'ModEngine 2 加载器' },
      { relPath: 'Game/launchmod_eldenring.bat', label: 'ModEngine 2 加载器' },
      { relPath: 'ModEngine2/launchmod_eldenring.bat', label: 'ModEngine 2 加载器' },
      { relPath: 'modengine2_launcher.exe', label: 'ModEngine 2 加载器' },
      { relPath: 'Game/modengine2_launcher.exe', label: 'ModEngine 2 加载器' },
      { relPath: 'bin/Win64_Shipping_Client/Bannerlord.BLSE.LauncherEx.exe', label: 'BLSE 骑砍2 加载器' },
    ];
    let detectedLoader: { absPath: string; label: string } | null = null;
    if (!game.deploymentPurged && !game.isSandbox && game.installPath && fs.existsSync(game.installPath)) {
      for (const candidate of AUTO_MOD_LOADERS) {
        const candidateAbs = path.join(game.installPath, candidate.relPath);
        if (fs.statSync(candidateAbs, { throwIfNoEntry: false })?.isFile()) {
          detectedLoader = { absPath: candidateAbs, label: candidate.label };
          break;
        }
      }
    }

    const isScriptExtender =
      Boolean(detectedLoader) ||
      /(skse|sfse|f4se|nvse|fose|obse|smapi|stardewmoddingapi|modengine|blse|modloader)/i.test(
        game.executablePath || ''
      );
    const isSteamGame = Boolean(
      game.steamAppId &&
        /^\d+$/.test(game.steamAppId) &&
        !game.isSandbox &&
        !isScriptExtender &&
        (game.storeSource === 'steam' || /steamapps/i.test(game.installPath))
    );

    // Steam games without a dedicated loader executable: launch through Steam protocol / steam.exe -applaunch
    if (isSteamGame) {
      let steamUrl = `steam://rungameid/${game.steamAppId}`;
      const args = game.launchArgs ? game.launchArgs.split(/\s+/).filter(Boolean) : [];
      // Cyberpunk 2077 REDmod: automatically pass -modded when <gameRoot>/mods/ has REDmod packages
      const isCyberpunk = game.steamAppId === '1091500' || game.nexusDomain === 'cyberpunk2077';
      if (
        isCyberpunk &&
        !args.includes('-modded') &&
        fs.existsSync(path.join(game.installPath, 'mods'))
      ) {
        try {
          if (fs.readdirSync(path.join(game.installPath, 'mods')).length > 0) {
            args.push('-modded');
          }
        } catch {
          // ignore
        }
      }

      let launchedViaSteamExe = false;
      if (this.isElectron) {
        const steamExe = findSteamExecutable();
        if (steamExe && args.length > 0) {
          const child = spawn(steamExe, ['-applaunch', game.steamAppId!, ...args], {
            detached: true,
            windowsHide: false,
            stdio: 'ignore',
          });
          await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
          child.unref();
          launchedViaSteamExe = true;
        }
      }

      if (args.length && !launchedViaSteamExe) {
        steamUrl = `steam://run/${game.steamAppId}//${encodeURIComponent(args.join(' '))}/`;
      }
      this.addLog('success', `通过 Steam 启动游戏：${game.name}`, steamUrl);
      this.emitState();
      return {
        launched: true,
        command: steamUrl,
        launchMode: 'steam',
        steamUrl: launchedViaSteamExe ? undefined : steamUrl,
        note: launchedViaSteamExe && args.includes('-modded')
          ? '已自动附加 -modded 参数通过 Steam 启动赛博朋克 2077，REDmod / CET / ArchiveXL 将自动加载'
          : undefined,
      };
    }

    const exeAbs = detectedLoader
      ? detectedLoader.absPath
      : (() => {
          if (!game.executablePath) {
            throw new Error('未配置启动程序路径，请在游戏设置中指定 .exe 或启动脚本。');
          }
          return path.isAbsolute(game.executablePath)
            ? game.executablePath
            : path.join(game.installPath, game.executablePath);
        })();

    if (!fs.statSync(exeAbs, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`找不到启动文件：${exeAbs}`);
    }

    // In browser preview mode hosted by background dev server, spawning a local GUI .exe
    // directly would attach to a non-interactive background desktop (audio only, no visible window).
    if (!this.isElectron && !game.isSandbox) {
      const note = detectedLoader
        ? `检测到已安装 ${detectedLoader.label}（${path.basename(exeAbs)}），为确保已安装 Mod 在游戏内生效，请在桌面端 Star_Modmanager.exe 点击「启动游戏」直接拉起该加载器！`
        : '浏览器预览服务运行在后台进程中，直接拉起本地 .exe 会出现“只有声音无画面”。请双击桌面端 Star_Modmanager.exe 启动游戏！';
      this.addLog('warn', `需在桌面端启动本地游戏：${game.name}`, exeAbs);
      this.emitState();
      return {
        launched: false,
        command: exeAbs,
        launchMode: 'exe',
        needsDesktopApp: true,
        note,
      };
    }

    const args = game.launchArgs ? game.launchArgs.split(/\s+/).filter(Boolean) : [];
    const isScript = /\.(bat|cmd)$/i.test(exeAbs);
    const isConsoleExe = !isScript && isWindowsConsoleSubsystemExe(exeAbs);
    const workDir = path.dirname(exeAbs) || game.installPath;
    const launchedAt = Date.now();
    const hasCmdMeta = [exeAbs, workDir, ...args].some((arg) => /["%&|<>^!\r\n]/.test(arg));
    if (isScript && hasCmdMeta) {
      throw new Error('启动脚本路径或参数包含命令解释器特殊字符，请改用游戏的可执行文件。');
    }
    const child = isScript
      ? spawn('cmd.exe', ['/d', '/v:off', '/s', '/c', '"' + [exeAbs, ...args].map(arg => '"' + arg + '"').join(' ') + '"'], {
          windowsVerbatimArguments: true,
          cwd: workDir,
          detached: true,
          windowsHide: false,
          stdio: 'ignore',
        })
      : isConsoleExe && !hasCmdMeta
        ? // Fast (~100ms) real Windows console launch for CUI loaders (SMAPI, tModLoader, ModEngine 2, etc.):
          // avoids libuv DETACHED_PROCESS / NUL std handles that crash .NET Console.Title (0x80070006) AND propagates exact exit code.
          spawn(
            'cmd.exe',
            [
              '/d',
              '/v:on',
              '/s',
              '/c',
              '"start "" /D "' +
                workDir +
                '" /WAIT "' +
                exeAbs +
                '"' +
                (args.length > 0 ? ' ' + args.map((a) => '"' + a + '"').join(' ') : '') +
                ' & exit !ERRORLEVEL!"',
            ],
            {
              windowsVerbatimArguments: true,
              cwd: workDir,
              detached: false,
              windowsHide: true,
              stdio: 'ignore',
            }
          )
        : isConsoleExe
          ? // Metacharacter-safe fallback (e.g. paths containing '&' like "Mount & Blade II") via PowerShell env vars
            spawn(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-WindowStyle',
                'Hidden',
                '-Command',
                "$exe = $env:STAR_LAUNCH_EXE; $cwd = $env:STAR_LAUNCH_CWD; if ($env:STAR_LAUNCH_ARGS_JSON) { [string[]]$argList = ConvertFrom-Json $env:STAR_LAUNCH_ARGS_JSON; $p = Start-Process -FilePath $exe -ArgumentList $argList -WorkingDirectory $cwd -PassThru -Wait } else { $p = Start-Process -FilePath $exe -WorkingDirectory $cwd -PassThru -Wait }; if ($null -eq $p) { exit 1 }; exit $p.ExitCode",
              ],
              {
                cwd: workDir,
                detached: false,
                windowsHide: true,
                stdio: 'ignore',
                env: {
                  ...process.env,
                  STAR_LAUNCH_EXE: exeAbs,
                  STAR_LAUNCH_CWD: workDir,
                  STAR_LAUNCH_ARGS_JSON: args.length > 0 ? JSON.stringify(args) : '',
                },
              }
            )
          : spawn(exeAbs, args, {
              cwd: workDir,
              detached: false,
              windowsHide: false,
              stdio: 'ignore',
            });

    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    const processIds = this.runningGames.get(gameId) ?? new Set<number>();
    const pid = child.pid!;
    processIds.add(pid);
    this.runningGames.set(gameId, processIds);
    child.once('exit', () => {
      processIds.delete(pid);
      if (!processIds.size) this.runningGames.delete(gameId);
    });
    if (isScript) {
      child.unref();
    } else {
      // Real-time crash watchdog: detect rapid non-zero exit codes (e.g. 0xC0000005 / 0xC0000135 / 0xE0434352)
      child.on('exit', (code) => {
        const elapsed = Date.now() - launchedAt;
        if (typeof code === 'number' && code !== 0 && elapsed < 25_000) {
          const alert = decodeProcessExitCode(game.id, game.name, code, elapsed);
          this.addLog('error', `检测到异常闪退：${alert.title}`, alert.explanation);
          this.emitState();
          this.hooks.onProcessCrash?.(alert);
        }
      });
    }

    const launchNote = detectedLoader
      ? `已自动通过 ${detectedLoader.label} (${path.basename(exeAbs)}) 启动，请在游戏或加载器日志中确认模组加载状态。`
      : undefined;
    this.addLog(
      'success',
      detectedLoader
        ? `通过 ${detectedLoader.label} 启动游戏：${game.name}`
        : `已启动游戏：${game.name}`,
      exeAbs
    );
    this.emitState();
    return { launched: true, command: exeAbs, launchMode: 'exe', note: launchNote };
  }

  // ==================== Crash Diagnostics & 50/50 Binary Search ====================

  runPreflightCheck(gameId: string): PreflightReport {
    const game = this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    const deployed = this.state.deployedByGame[gameId] ?? [];
    const frameworks = this.checkFrameworksForGame(gameId);
    return runLaunchPreflight(game, mods, deployed, frameworks);
  }

  discoverCrashLogs(gameId: string): DiscoveredCrashLog[] {
    const game = this.getGameOrThrow(gameId);
    return discoverCrashLogsForGame(game, this.userDataDir);
  }

  analyzeCrashLogFile(gameId: string, filePath: string): CrashLogAnalysis {
    this.getGameOrThrow(gameId);
    if (!fs.existsSync(filePath)) {
      throw new Error(`崩溃日志文件不存在：${filePath}`);
    }
    const stat = fs.statSync(filePath);
    const { content, sizeBytes } = readCrashLogSmart(filePath);
    const mods = this.state.modsByGame[gameId] ?? [];
    const result = analyzeCrashLogContent(content, mods, {
      fileName: path.basename(filePath),
      filePath,
      fileModifiedAt: stat.mtime.toISOString(),
    });
    result.fileSizeBytes = sizeBytes;
    return result;
  }

  analyzeCrashLogText(gameId: string, rawText: string, label = '粘贴的崩溃日志'): CrashLogAnalysis {
    this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    return analyzeCrashLogContent(rawText, mods, { fileName: label });
  }

  generateSampleCrashLog(gameId: string): CrashLogAnalysis {
    const game = this.getGameOrThrow(gameId);
    const mods = this.state.modsByGame[gameId] ?? [];
    const targetMod = mods.find((m) => !m.isFramework) ?? mods[0];
    const suspectName = targetMod?.name ?? 'Starlight HUD Overhaul';
    const suspectDll =
      targetMod?.files.find((f) => /\.dll$/i.test(f))?.split('/').pop() ?? 'StarlightHUD.dll';

    const logDir = path.join(this.userDataDir, 'sample-logs', gameId);
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, 'Sample_Crash_LogOutput.log');

    const sampleText = [
      `[Message:   BepInEx] BepInEx 5.4.21.0 - ${game.name}`,
      `[Info   :   BepInEx] Running under Unity v2022.3.9.15351836`,
      `[Info   :   BepInEx] Loading [${suspectName} ${targetMod?.version ?? '2.1.0'}]`,
      `[Warning:   BepInEx] Dependency check for [${suspectName}]: verifying HarmonyX hooks`,
      `[Error  : Unity Log] MissingMethodException: Method not found: void HUDManager.UpdateRadarScale(float)`,
      `  at ${suspectDll.replace(/\.dll$/i, '')}.Patches.HUDPatch.Postfix (HUDManager __instance) [0x0001c]`,
      `  at (wrapper dynamic-method) HUDManager.DMD<HUDManager::Update>(HUDManager)`,
      `[Error  :   BepInEx] HarmonyLib.HarmonyException: Patching exception in method HUDManager::Update from assembly ${suspectDll}`,
      `[Fatal  :   BepInEx] Unhandled exception occurred while initializing [${suspectName}] — Game process aborted (0xE0434352)`,
    ].join('\n');

    fs.writeFileSync(logPath, sampleText, 'utf-8');
    this.addLog('info', `已生成模拟崩溃日志：Sample_Crash_LogOutput.log`, logPath);
    this.emitState();
    return this.analyzeCrashLogFile(gameId, logPath);
  }

  getBisectSession(gameId: string): BisectSession | null {
    return this.state.bisectByGame?.[gameId] ?? null;
  }

  async startBisectSession(gameId: string): Promise<BisectSession> {
    const game = this.getGameOrThrow(gameId);
    const profile = this.getActiveProfile(game);
    const mods = this.state.modsByGame[gameId] ?? [];
    const modMap = new Map(mods.map((m) => [m.id, m]));

    const originalEnabled = profile.enabledModIds.filter((id) => modMap.has(id));
    const locked = originalEnabled.filter((id) => modMap.get(id)?.isFramework);
    const suspects = originalEnabled.filter((id) => !modMap.get(id)?.isFramework);

    if (suspects.length < 2) {
      throw new Error('当前已启用的非框架 Mod 少于 2 个，无需使用 50/50 二分法排查。');
    }

    const mid = Math.ceil(suspects.length / 2);
    const testingHalf = suspects.slice(0, mid);
    const benchHalf = suspects.slice(mid);

    if (this.state.bisectByGame?.[gameId]) throw new Error('已有排查会话，请先结束。');
    const session: BisectSession = {
      profileId: profile.id,
      gameId,
      startedAt: new Date().toISOString(),
      round: 1,
      estimatedMaxRounds: Math.max(1, Math.ceil(Math.log2(suspects.length))),
      originalEnabledModIds: [...originalEnabled],
      lockedModIds: locked,
      suspectPoolIds: suspects,
      testingHalfIds: testingHalf,
      benchHalfIds: benchHalf,
      status: 'testing',
      history: [],
    };

    if (!this.state.bisectByGame) this.state.bisectByGame = {};
    this.state.bisectByGame[gameId] = session;

    // Apply locked + first half and deploy if game directory exists
    profile.enabledModIds = [...locked, ...testingHalf];
    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;
    this.addLog(
      'info',
      `已启动 50/50 二分法排查（${game.name}）`,
      `嫌疑池 ${suspects.length} 个 Mod，预计最多 ${session.estimatedMaxRounds} 轮定位`
    );

    if (game.installPath && fs.existsSync(game.installPath)) {
      await this.deployGame(gameId);
    } else {
      this.emitState();
    }

    return session;
  }

  async stepBisectSession(
    gameId: string,
    outcome: 'crashed' | 'healthy'
  ): Promise<BisectSession> {
    const game = this.getGameOrThrow(gameId);
    const session = this.state.bisectByGame?.[gameId];
    if (session && session.profileId !== game.activeProfileId) throw new Error('请切回发起排查的方案。');
    if (!session || session.status !== 'testing') {
      throw new Error('当前没有进行中的 50/50 二分排查会话。');
    }

    const nextPool =
      outcome === 'crashed' ? [...session.testingHalfIds] : [...session.benchHalfIds];

    session.history.push({
      round: session.round,
      testedCount: session.testingHalfIds.length,
      outcome,
      remainingCount: nextPool.length,
    });

    const profile = game.profiles.find(p => p.id === (session.profileId ?? game.activeProfileId));
    if (!profile || profile.id !== game.activeProfileId) throw new Error('请切回发起二分排查的配置方案后继续。');

    if (nextPool.length <= 1) {
      session.suspectPoolIds = nextPool;
      session.testingHalfIds = nextPool;
      session.benchHalfIds = [];
      session.status = nextPool.length === 1 ? 'found' : 'inconclusive';
      session.culpritModId = nextPool[0];
      this.addLog(
        'success',
        `50/50 二分排查完成`,
        session.culpritModId
          ? `已锁定疑似崩溃 Mod`
          : '未能单一锁定（可能为多 Mod 组合冲突）'
      );
      this.emitState();
      return session;
    }

    const mid = Math.ceil(nextPool.length / 2);
    session.round += 1;
    session.suspectPoolIds = nextPool;
    session.testingHalfIds = nextPool.slice(0, mid);
    session.benchHalfIds = nextPool.slice(mid);

    profile.enabledModIds = [...session.lockedModIds, ...session.testingHalfIds];
    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;

    if (game.installPath && fs.existsSync(game.installPath)) {
      await this.deployGame(gameId);
    } else {
      this.emitState();
    }

    return session;
  }

  async finishBisectSession(
    gameId: string,
    action: 'disable-culprit' | 'restore-all'
  ): Promise<void> {
    const game = this.getGameOrThrow(gameId);
    const session = this.state.bisectByGame?.[gameId];
    if (!session) return;

    const profile = game.profiles.find(p => p.id === (session.profileId ?? game.activeProfileId));
    if (!profile || profile.id !== game.activeProfileId) throw new Error('请切回发起二分排查的配置方案后继续。');
    const existingModIds = new Set((this.state.modsByGame[gameId] ?? []).map((m) => m.id));
    if (action === 'disable-culprit' && session.culpritModId) {
      profile.enabledModIds = session.originalEnabledModIds.filter(
        (id) => id !== session.culpritModId && existingModIds.has(id)
      );
      this.addLog('success', '已禁用锁定的崩溃 Mod 并恢复其余 Mod');
    } else {
      profile.enabledModIds = session.originalEnabledModIds.filter((id) => existingModIds.has(id));
      this.addLog('info', '已结束 50/50 排查并恢复原始启用状态');
    }

    delete this.state.bisectByGame![gameId];
    profile.updatedAt = new Date().toISOString();
    game.hasPendingChanges = true;

    if (game.installPath && fs.existsSync(game.installPath)) {
      await this.deployGame(gameId);
    } else {
      this.emitState();
    }
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    if (patch.stagingRoot !== undefined && !path.isAbsolute(patch.stagingRoot)) throw new Error('暂存目录必须为绝对路径');
    if (patch.stagingRoot && path.resolve(patch.stagingRoot) !== path.resolve(this.state.settings.stagingRoot)) {
      fs.mkdirSync(patch.stagingRoot, { recursive: true });
      this.state.modStagingRoots ??= {};
      this.state.deploymentRoots ??= {};
      for (const game of this.state.games) {
        for (const mod of this.state.modsByGame[game.id] ?? []) {
          this.state.modStagingRoots[mod.id] ??= this.state.settings.stagingRoot;
        }
        if (this.state.deployedByGame[game.id]?.length) {
          if (!this.state.deploymentRoots[game.id] && !this.legacyRootMatches(game.id, game.installPath)) {
            throw new Error('请先核对旧部署清单对应的游戏与暂存目录，再更改仓库。');
          }
          this.state.deploymentRoots[game.id] ??= { game: fs.realpathSync(game.installPath), backups: this.getBackupDir(game.id) };
        }
      }
    }
    Object.assign(this.state.settings, patch);
    // 填好新的 Nexus API Key 后，自动清理「缺少 API Key」导致的旧失败任务（红点不再残留）
    if (typeof patch.nexusApiKey === 'string' && patch.nexusApiKey.trim()) {
      this.clearMissingKeyTasks();
    }
    setCloudflarePreferredConfig(
      Boolean(this.state.settings.cfPreferredEnabled),
      this.state.settings.cfPreferredIp || ''
    );
    setDohConfig(
      Boolean(this.state.settings.dohEnabled),
      this.state.settings.dohProvider || 'alidns',
      this.state.settings.dohCustomUrl || ''
    );
    this.addLog('info', '已保存系统设置');
    this.emitState();
    return this.state.settings;
  }

  async testDohResolution(
    provider?: import('../../shared/types').DohProviderId,
    customUrl?: string
  ) {
    return testDohProvider(
      provider || this.state.settings.dohProvider || 'alidns',
      customUrl !== undefined ? customUrl : this.state.settings.dohCustomUrl,
      this.state.settings.cfPreferredEnabled ? this.state.settings.cfPreferredIp : undefined
    );
  }

  async testDownloadEngine() {
    const dlDir = path.join(this.userDataDir, 'downloads');
    fs.mkdirSync(dlDir, { recursive: true });
    return testAcceleratedDownloadEngine(
      dlDir,
      this.state.settings.downloadThreads ?? 8,
      this.state.settings.downloadMultiThreadEnabled !== false,
      this.state.settings.downloadCdnRaceEnabled !== false
    );
  }

  async runCloudflareOptimizer() {
    const results = await runCloudflareSpeedTest((p) => {
      this.hooks.onCfTestProgress?.(p);
    });
    if (results[0]) {
      this.addLog(
        'success',
        `Cloudflare 优选测速完成：${results[0].ip}`,
        `${results[0].coloLabel} · ${results[0].latencyMs}ms · ${results[0].speedMBps} MB/s`
      );
      this.emitState();
    }
    return results;
  }

  async testCloudflareNexus(ip?: string) {
    return testNexusViaCloudflareIp(ip);
  }

  getCloudflareHostsText(ip: string): string {
    return generateCloudflareHostsText(ip);
  }

  getModStagingPath(gameId: string, modId: string): string {
    return path.join(this.getModStagingDir(gameId, modId), 'files');
  }
}
