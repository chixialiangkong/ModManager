import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AppSettings,
  AppStatePayload,
  AppUpdateInfo,
  AppUpdateInstallResult,
  AppUpdateProgress,
  BisectSession,
  CloudflareNodeResult,
  CloudflareTestProgress,
  CrashLogAnalysis,
  DeployMethod,
  DeployResult,
  DetectedGameItem,
  DiscoveredCrashLog,
  DohProviderId,
  DownloadEngineTestResult,
  DownloadTask,
  EnginePreset,
  FrameworkStatusItem,
  FsBrowseResult,
  GameConfig,
  GameProfile,
  InstalledMod,
  ModUpdateInfo,
  NexusRequirementItem,
  NexusRequirementsInstallResult,
  NexusRequirementStatus,
  NxmIncomingEvent,
  OnlineModItem,
  PendingModInstallPrompt,
  PosterSearchResult,
  PreflightReport,
  ProcessCrashAlert,
} from '../shared/types';
import type {
  NexusModFileEntry,
  OnlineSearchQuery,
  OnlineSearchResult,
} from './services/onlineSources';

export interface StarAPI {
  // Window controls
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  windowIsMaximized: () => Promise<boolean>;

  // Core state
  getState: () => Promise<AppStatePayload>;
  getTasks: () => Promise<DownloadTask[]>;

  // App version & hot update
  getAppVersion: () => Promise<string>;
  checkForAppUpdate: (force?: boolean) => Promise<AppUpdateInfo>;
  downloadAppUpdate: (kind?: 'setup' | 'portable') => Promise<AppUpdateProgress>;
  installAppUpdate: (kind?: 'setup' | 'portable') => Promise<AppUpdateInstallResult>;
  cancelAppUpdateDownload: () => Promise<boolean>;
  getAppUpdateProgress: () => Promise<AppUpdateProgress>;
  onAppUpdateProgress: (cb: (progress: AppUpdateProgress) => void) => () => void;
  onAppUpdateAvailable: (cb: (info: AppUpdateInfo) => void) => () => void;

  // Game library
  addGame: (input: {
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
  }) => Promise<GameConfig>;
  scanInstalledGames: () => Promise<DetectedGameItem[]>;
  importDetectedGames: (items: DetectedGameItem[]) => Promise<GameConfig[]>;
  searchOfficialPosters: (query: string) => Promise<PosterSearchResult[]>;
  readLocalPosterImage: (filePath: string) => Promise<string>;
  inspectGameFolder: (folderPath: string) => Promise<{
    name: string;
    installPath: string;
    executablePath: string;
    engine: EnginePreset;
    modSubdir: string;
    steamAppId?: string;
    coverImage?: string;
    thumbImage?: string;
    thunderstoreCommunity?: string;
    nexusDomain?: string;
  }>;
  updateGame: (gameId: string, patch: Partial<GameConfig>) => Promise<GameConfig>;
  deleteGame: (gameId: string) => Promise<void>;
  createSandboxForGame: (gameId: string) => Promise<{ installPath: string; executablePath: string }>;
  launchGame: (gameId: string) => Promise<{
    launched: boolean;
    command: string;
    launchMode: 'steam' | 'exe';
    steamUrl?: string;
    needsDesktopApp?: boolean;
    note?: string;
  }>;

  // Frameworks, Dependencies, Updates, Per-Mod Target Dir
  checkFrameworksForGame: (gameId: string) => Promise<FrameworkStatusItem[]>;
  installFramework: (gameId: string, frameworkId: string) => Promise<{ message: string }>;
  resolveMissingDependencies: (
    gameId: string
  ) => Promise<{ enabledCount: number; installedCount: number; failed: string[] }>;
  checkNexusRequirementsStatus: (
    gameId: string,
    requirements: NexusRequirementItem[]
  ) => Promise<NexusRequirementStatus[]>;
  installNexusRequirements: (
    gameId: string,
    requirements: NexusRequirementItem[]
  ) => Promise<NexusRequirementsInstallResult>;
  checkUpdatesForGame: (gameId: string) => Promise<ModUpdateInfo[]>;
  updateInstalledMod: (gameId: string, update: ModUpdateInfo) => Promise<InstalledMod | null>;
  setModTargetSubdir: (
    gameId: string,
    modId: string,
    targetSubdir: string | null
  ) => Promise<InstalledMod>;

  // Local & Online Mod operations
  installLocalMod: (gameId: string, sourcePath: string) => Promise<InstalledMod | null>;
  installOnlineMod: (
    gameId: string,
    item: OnlineModItem,
    options?: {
      versionNumber?: string;
      fileId?: number;
      installDependencies?: boolean;
      forceTargetSubdir?: string;
      isFramework?: boolean;
    }
  ) => Promise<InstalledMod | null>;
  installDirectUrl: (
    gameId: string,
    url: string,
    customName?: string
  ) => Promise<InstalledMod | null>;
  installFromNxmUrl: (rawUrl: string, preferredGameId?: string) => Promise<InstalledMod | null>;
  resolvePendingModInstall: (
    pendingId: string,
    decision: { mode: 'apply-options' | 'force-direct'; selectedOptionIds?: string[] }
  ) => Promise<InstalledMod>;
  launchPendingInstaller: (
    pendingId: string
  ) => Promise<{ launched: boolean; installerPath: string }>;
  cancelPendingModInstall: (pendingId: string) => Promise<void>;
  toggleMod: (gameId: string, modId: string, enabled?: boolean) => Promise<void>;
  setAllModsEnabled: (gameId: string, enabled: boolean) => Promise<void>;
  reorderLoadOrder: (gameId: string, orderedModIds: string[]) => Promise<void>;
  removeMod: (
    gameId: string,
    modId: string
  ) => Promise<{ removedNames: string[]; syncedGameDir: boolean }>;
  removeModsBatch: (
    gameId: string,
    modIds: string[]
  ) => Promise<{ removedNames: string[]; syncedGameDir: boolean }>;

  // Deploy & Purge
  deployGame: (gameId: string) => Promise<DeployResult>;
  purgeGame: (gameId: string) => Promise<{ removedCount: number; restoredCount: number }>;

  // Profiles
  createProfile: (gameId: string, name: string, cloneFromId?: string) => Promise<GameProfile>;
  switchProfile: (gameId: string, profileId: string) => Promise<void>;
  deleteProfile: (gameId: string, profileId: string) => Promise<void>;
  exportProfileJson: (gameId: string, profileId?: string) => Promise<string>;

  // Online search & Nexus & Translator
  searchOnlineMods: (params: OnlineSearchQuery) => Promise<OnlineSearchResult>;
  getNexusModFiles: (domain: string, modId: number) => Promise<NexusModFileEntry[]>;
  verifyNexusApiKey: (
    apiKey: string
  ) => Promise<{ valid: boolean; name?: string; isPremium?: boolean; message: string }>;
  translateTexts: (
    texts: string[],
    targetLang?: 'zh-CN' | 'en'
  ) => Promise<Record<string, string>>;

  // Cloudflare Preferred IP Accelerator
  runCloudflareSpeedTest: () => Promise<CloudflareNodeResult[]>;
  testCloudflareNexus: (ip?: string) => Promise<{
    ok: boolean;
    latencyMs: number;
    colo?: string;
    coloLabel?: string;
    message: string;
  }>;
  getCloudflareHostsText: (ip: string) => Promise<string>;
  testDohResolution: (
    provider?: DohProviderId,
    customUrl?: string
  ) => Promise<{
    ok: boolean;
    latencyMs: number;
    resolvedNexusIp?: string;
    resolvedGithubIp?: string;
    message: string;
  }>;
  testDownloadEngine: () => Promise<DownloadEngineTestResult>;
  cancelDownloadTask: (taskId: string) => Promise<boolean>;
  retryDownloadTask: (taskId: string) => Promise<InstalledMod | null>;

  // Settings & Protocol
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  registerNxmProtocol: (register: boolean) => Promise<boolean>;
  openNexusDownloadWindow: (targetUrl: string, modTitle?: string) => Promise<boolean>;

  // Native dialogs & shell
  pickDirectory: (title?: string, initialPath?: string) => Promise<string | null>;
  pickFiles: (options?: {
    title?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    multi?: boolean;
    initialPath?: string;
  }) => Promise<string[]>;
  browseLocalFs: (targetPath?: string, extensions?: string[]) => Promise<FsBrowseResult>;
  openPath: (targetPath: string) => Promise<void>;
  openModFolder: (gameId: string, modId: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  getPathForFile: (file: File) => string;

  // Crash Diagnostics & 50/50 Bisect
  runPreflightCheck: (gameId: string) => Promise<PreflightReport>;
  discoverCrashLogs: (gameId: string) => Promise<DiscoveredCrashLog[]>;
  analyzeCrashLogFile: (gameId: string, filePath: string) => Promise<CrashLogAnalysis>;
  analyzeCrashLogText: (
    gameId: string,
    rawText: string,
    label?: string
  ) => Promise<CrashLogAnalysis>;
  generateSampleCrashLog: (gameId: string) => Promise<CrashLogAnalysis>;
  getBisectSession: (gameId: string) => Promise<BisectSession | null>;
  startBisectSession: (gameId: string) => Promise<BisectSession>;
  stepBisectSession: (gameId: string, outcome: 'crashed' | 'healthy') => Promise<BisectSession>;
  finishBisectSession: (
    gameId: string,
    action: 'disable-culprit' | 'restore-all'
  ) => Promise<void>;

  // Subscriptions
  onStateChange: (cb: (state: AppStatePayload) => void) => () => void;
  onDownloadUpdate: (cb: (task: DownloadTask) => void) => () => void;
  onNxmIncoming: (cb: (event: NxmIncomingEvent) => void) => () => void;
  onProcessCrash: (cb: (alert: ProcessCrashAlert) => void) => () => void;
  onCfTestProgress: (cb: (progress: CloudflareTestProgress) => void) => () => void;
  onInstallPrompt: (cb: (prompt: PendingModInstallPrompt) => void) => () => void;
}

const api: StarAPI = {
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),

  getState: () => ipcRenderer.invoke('state:get'),
  getTasks: () => ipcRenderer.invoke('tasks:get'),

  getAppVersion: () => ipcRenderer.invoke('app:version'),
  checkForAppUpdate: (force) => ipcRenderer.invoke('update:check', Boolean(force)),
  downloadAppUpdate: (kind) => ipcRenderer.invoke('update:download', kind ?? 'setup'),
  installAppUpdate: (kind) => ipcRenderer.invoke('update:install', kind ?? 'setup'),
  cancelAppUpdateDownload: () => ipcRenderer.invoke('update:cancel'),
  getAppUpdateProgress: () => ipcRenderer.invoke('update:progress'),
  onAppUpdateProgress: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, progress: AppUpdateProgress) => cb(progress);
    ipcRenderer.on('event:updateProgress', handler);
    return () => ipcRenderer.removeListener('event:updateProgress', handler);
  },
  onAppUpdateAvailable: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, info: AppUpdateInfo) => cb(info);
    ipcRenderer.on('event:updateAvailable', handler);
    return () => ipcRenderer.removeListener('event:updateAvailable', handler);
  },

  addGame: (input) => ipcRenderer.invoke('game:add', input),
  scanInstalledGames: () => ipcRenderer.invoke('game:scan'),
  importDetectedGames: (items) => ipcRenderer.invoke('game:importDetected', items),
  searchOfficialPosters: (query) => ipcRenderer.invoke('game:searchPosters', query),
  readLocalPosterImage: (filePath) => ipcRenderer.invoke('game:readPosterImage', filePath),
  inspectGameFolder: (folderPath) => ipcRenderer.invoke('game:inspectFolder', folderPath),
  updateGame: (gameId, patch) => ipcRenderer.invoke('game:update', gameId, patch),
  deleteGame: (gameId) => ipcRenderer.invoke('game:delete', gameId),
  createSandboxForGame: (gameId) => ipcRenderer.invoke('game:createSandbox', gameId),
  launchGame: (gameId) => ipcRenderer.invoke('game:launch', gameId),

  checkFrameworksForGame: (gameId) => ipcRenderer.invoke('framework:check', gameId),
  installFramework: (gameId, frameworkId) =>
    ipcRenderer.invoke('framework:install', gameId, frameworkId),
  resolveMissingDependencies: (gameId) => ipcRenderer.invoke('mod:resolveDeps', gameId),
  checkNexusRequirementsStatus: (gameId, requirements) =>
    ipcRenderer.invoke('mod:checkNexusReqs', gameId, requirements),
  installNexusRequirements: (gameId, requirements) =>
    ipcRenderer.invoke('mod:installNexusReqs', gameId, requirements),
  checkUpdatesForGame: (gameId) => ipcRenderer.invoke('mod:checkUpdates', gameId),
  updateInstalledMod: (gameId, update) => ipcRenderer.invoke('mod:updateOne', gameId, update),
  setModTargetSubdir: (gameId, modId, targetSubdir) =>
    ipcRenderer.invoke('mod:setTargetSubdir', gameId, modId, targetSubdir),

  installLocalMod: (gameId, sourcePath) => ipcRenderer.invoke('mod:installLocal', gameId, sourcePath),
  installOnlineMod: (gameId, item, options) =>
    ipcRenderer.invoke('mod:installOnline', gameId, item, options),
  installDirectUrl: (gameId, url, customName) =>
    ipcRenderer.invoke('mod:installDirectUrl', gameId, url, customName),
  installFromNxmUrl: (rawUrl, preferredGameId) =>
    ipcRenderer.invoke('mod:installNxm', rawUrl, preferredGameId),
  toggleMod: (gameId, modId, enabled) => ipcRenderer.invoke('mod:toggle', gameId, modId, enabled),
  setAllModsEnabled: (gameId, enabled) => ipcRenderer.invoke('mod:setAllEnabled', gameId, enabled),
  reorderLoadOrder: (gameId, orderedModIds) =>
    ipcRenderer.invoke('mod:reorder', gameId, orderedModIds),
  removeMod: (gameId, modId) => ipcRenderer.invoke('mod:remove', gameId, modId),
  removeModsBatch: (gameId, modIds) => ipcRenderer.invoke('mod:removeBatch', gameId, modIds),
  resolvePendingModInstall: (pendingId, decision) =>
    ipcRenderer.invoke('mod:resolvePending', pendingId, decision),
  launchPendingInstaller: (pendingId) =>
    ipcRenderer.invoke('mod:launchPendingInstaller', pendingId),
  cancelPendingModInstall: (pendingId) => ipcRenderer.invoke('mod:cancelPending', pendingId),

  deployGame: (gameId) => ipcRenderer.invoke('deploy:run', gameId),
  purgeGame: (gameId) => ipcRenderer.invoke('deploy:purge', gameId),

  createProfile: (gameId, name, cloneFromId) =>
    ipcRenderer.invoke('profile:create', gameId, name, cloneFromId),
  switchProfile: (gameId, profileId) => ipcRenderer.invoke('profile:switch', gameId, profileId),
  deleteProfile: (gameId, profileId) => ipcRenderer.invoke('profile:delete', gameId, profileId),
  exportProfileJson: (gameId, profileId) => ipcRenderer.invoke('profile:export', gameId, profileId),

  searchOnlineMods: (params) => ipcRenderer.invoke('online:search', params),
  getNexusModFiles: (domain, modId) => ipcRenderer.invoke('online:nexusFiles', domain, modId),
  verifyNexusApiKey: (apiKey) => ipcRenderer.invoke('online:verifyNexus', apiKey),
  translateTexts: (texts, targetLang) => ipcRenderer.invoke('translate:batch', texts, targetLang),
  runCloudflareSpeedTest: () => ipcRenderer.invoke('cf:speedTest'),
  testCloudflareNexus: (ip) => ipcRenderer.invoke('cf:testNexus', ip),
  getCloudflareHostsText: (ip) => ipcRenderer.invoke('cf:hostsText', ip),
  testDohResolution: (provider, customUrl) =>
    ipcRenderer.invoke('doh:test', provider, customUrl),
  testDownloadEngine: () => ipcRenderer.invoke('download:test'),
  cancelDownloadTask: (taskId) => ipcRenderer.invoke('download:cancel', taskId),
  retryDownloadTask: (taskId) => ipcRenderer.invoke('download:retry', taskId),

  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  registerNxmProtocol: (register) => ipcRenderer.invoke('protocol:nxm', register),
  openNexusDownloadWindow: (targetUrl, modTitle) =>
    ipcRenderer.invoke('nexus:openDownloadWindow', targetUrl, modTitle),

  pickDirectory: (title, initialPath) => ipcRenderer.invoke('dialog:pickDir', title, initialPath),
  pickFiles: (options) => ipcRenderer.invoke('dialog:pickFiles', options),
  browseLocalFs: (targetPath, extensions) =>
    ipcRenderer.invoke('fs:browse', targetPath, extensions),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  openModFolder: (gameId, modId) => ipcRenderer.invoke('shell:openModFolder', gameId, modId),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as File & { path?: string }).path || '';
    }
  },

  runPreflightCheck: (gameId) => ipcRenderer.invoke('diag:preflight', gameId),
  discoverCrashLogs: (gameId) => ipcRenderer.invoke('diag:discoverLogs', gameId),
  analyzeCrashLogFile: (gameId, filePath) =>
    ipcRenderer.invoke('diag:analyzeFile', gameId, filePath),
  analyzeCrashLogText: (gameId, rawText, label) =>
    ipcRenderer.invoke('diag:analyzeText', gameId, rawText, label),
  generateSampleCrashLog: (gameId) => ipcRenderer.invoke('diag:sampleLog', gameId),
  getBisectSession: (gameId) => ipcRenderer.invoke('bisect:get', gameId),
  startBisectSession: (gameId) => ipcRenderer.invoke('bisect:start', gameId),
  stepBisectSession: (gameId, outcome) => ipcRenderer.invoke('bisect:step', gameId, outcome),
  finishBisectSession: (gameId, action) => ipcRenderer.invoke('bisect:finish', gameId, action),

  onStateChange: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, state: AppStatePayload) => cb(state);
    ipcRenderer.on('event:state', handler);
    return () => ipcRenderer.removeListener('event:state', handler);
  },
  onDownloadUpdate: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, task: DownloadTask) => cb(task);
    ipcRenderer.on('event:download', handler);
    return () => ipcRenderer.removeListener('event:download', handler);
  },
  onNxmIncoming: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, ev: NxmIncomingEvent) => cb(ev);
    ipcRenderer.on('event:nxm', handler);
    return () => ipcRenderer.removeListener('event:nxm', handler);
  },
  onProcessCrash: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, alert: ProcessCrashAlert) => cb(alert);
    ipcRenderer.on('event:crash', handler);
    return () => ipcRenderer.removeListener('event:crash', handler);
  },
  onCfTestProgress: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, progress: CloudflareTestProgress) =>
      cb(progress);
    ipcRenderer.on('event:cfProgress', handler);
    return () => ipcRenderer.removeListener('event:cfProgress', handler);
  },
  onInstallPrompt: (cb) => {
    const handler = (_: Electron.IpcRendererEvent, prompt: PendingModInstallPrompt) => cb(prompt);
    ipcRenderer.on('event:installPrompt', handler);
    return () => ipcRenderer.removeListener('event:installPrompt', handler);
  },
};

contextBridge.exposeInMainWorld('starAPI', api);
