import type { StarAPI } from '../../electron/preload';
import type {
  AppStatePayload,
  CloudflareTestProgress,
  DownloadTask,
  NxmIncomingEvent,
  PendingModInstallPrompt,
  ProcessCrashAlert,
} from '@shared/types';
import { openInAppPicker } from './pickerBridge';

declare global {
  interface Window {
    starAPI?: StarAPI;
  }
}

async function rpc<T>(method: string, ...args: unknown[]): Promise<T> {
  const res = await fetch('/api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args }),
  });
  const data = (await res.json()) as { ok: boolean; result?: T; error?: string };
  if (!data.ok) {
    throw new Error(data.error || '请求失败');
  }
  return data.result as T;
}

// Shared EventSource for browser preview mode
let sharedEs: EventSource | null = null;
const stateListeners = new Set<(s: AppStatePayload) => void>();
const downloadListeners = new Set<(t: DownloadTask) => void>();
const crashListeners = new Set<(a: ProcessCrashAlert) => void>();
const cfProgressListeners = new Set<(p: CloudflareTestProgress) => void>();
const installPromptListeners = new Set<(p: PendingModInstallPrompt) => void>();

function ensureSse() {
  if (sharedEs || typeof EventSource === 'undefined') return;
  sharedEs = new EventSource('/api/events');
  sharedEs.addEventListener('state', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as AppStatePayload;
    for (const cb of stateListeners) cb(data);
  });
  sharedEs.addEventListener('download', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as DownloadTask;
    for (const cb of downloadListeners) cb(data);
  });
  sharedEs.addEventListener('crash', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as ProcessCrashAlert;
    for (const cb of crashListeners) cb(data);
  });
  sharedEs.addEventListener('cfProgress', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as CloudflareTestProgress;
    for (const cb of cfProgressListeners) cb(data);
  });
  sharedEs.addEventListener('installPrompt', (ev) => {
    const data = JSON.parse((ev as MessageEvent).data) as PendingModInstallPrompt;
    for (const cb of installPromptListeners) cb(data);
  });
}

const webFallbackAPI: StarAPI = {
  windowMinimize: async () => {},
  windowMaximize: async () => false,
  windowClose: async () => {},
  windowIsMaximized: async () => false,

  getState: () => rpc('getState'),
  getTasks: () => rpc('getTasks'),

  getAppVersion: async () => {
    try {
      const version = await rpc<string>('getAppVersion');
      return version || '1.0.0';
    } catch {
      return '1.0.0';
    }
  },
  checkForAppUpdate: async () => ({
    currentVersion: '1.0.0',
    latestVersion: '1.0.0',
    hasUpdate: false,
    tagName: '',
    releaseName: '',
    releaseNotes: '',
    publishedAt: '',
    htmlUrl: 'https://github.com/chixialiangkong/ModManager/releases',
    repo: 'chixialiangkong/ModManager',
    checkedAt: new Date().toISOString(),
    error: '浏览器预览模式下不支持热更新，请在桌面客户端中使用',
  }),
  downloadAppUpdate: async () => {
    throw new Error('浏览器预览模式下不支持下载更新，请在桌面客户端中使用');
  },
  installAppUpdate: async () => {
    throw new Error('浏览器预览模式下不支持安装更新，请在桌面客户端中使用');
  },
  cancelAppUpdateDownload: async () => false,
  getAppUpdateProgress: async () => ({
    phase: 'idle',
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
    speedBytesPerSec: 0,
  }),
  onAppUpdateProgress: () => () => {},
  onAppUpdateAvailable: () => () => {},

  addGame: (input) => rpc('addGame', input),
  scanInstalledGames: () => rpc('scanInstalledGames'),
  importDetectedGames: (items) => rpc('importDetectedGames', items),
  searchOfficialPosters: (query) => rpc('searchOfficialPosters', query),
  readLocalPosterImage: (filePath) => rpc('readLocalPosterImage', filePath),
  inspectGameFolder: (folderPath) => rpc('inspectGameFolder', folderPath),
  updateGame: (gameId, patch) => rpc('updateGame', gameId, patch),
  deleteGame: (gameId) => rpc('deleteGame', gameId),
  createSandboxForGame: (gameId) => rpc('createSandboxForGame', gameId),
  launchGame: (gameId) => rpc('launchGame', gameId),

  checkFrameworksForGame: (gameId) => rpc('checkFrameworksForGame', gameId),
  installFramework: (gameId, frameworkId) => rpc('installFramework', gameId, frameworkId),
  resolveMissingDependencies: (gameId) => rpc('resolveMissingDependencies', gameId),
  checkUpdatesForGame: (gameId) => rpc('checkUpdatesForGame', gameId),
  updateInstalledMod: (gameId, update) => rpc('updateInstalledMod', gameId, update),
  setModTargetSubdir: (gameId, modId, targetSubdir) =>
    rpc('setModTargetSubdir', gameId, modId, targetSubdir),
  installFromNxmUrl: (rawUrl, preferredGameId) => rpc('installFromNxmUrl', rawUrl, preferredGameId),
  getNexusModFiles: (domain, modId) => rpc('getNexusModFiles', domain, modId),

  installLocalMod: (gameId, sourcePath) => rpc('installLocalMod', gameId, sourcePath),
  installOnlineMod: (gameId, item, options) => rpc('installOnlineMod', gameId, item, options),
  checkNexusRequirementsStatus: (gameId, requirements) =>
    rpc('checkNexusRequirementsStatus', gameId, requirements),
  installNexusRequirements: (gameId, requirements) =>
    rpc('installNexusRequirements', gameId, requirements),
  installDirectUrl: (gameId, url, customName) => rpc('installDirectUrl', gameId, url, customName),
  toggleMod: (gameId, modId, enabled) => rpc('toggleMod', gameId, modId, enabled),
  setAllModsEnabled: (gameId, enabled) => rpc('setAllModsEnabled', gameId, enabled),
  reorderLoadOrder: (gameId, orderedModIds) => rpc('reorderLoadOrder', gameId, orderedModIds),
  removeMod: (gameId, modId) => rpc('removeMod', gameId, modId),
  removeModsBatch: (gameId, modIds) => rpc('removeModsBatch', gameId, modIds),
  resolvePendingModInstall: (pendingId, decision) =>
    rpc('resolvePendingModInstall', pendingId, decision),
  launchPendingInstaller: (pendingId) => rpc('launchPendingInstaller', pendingId),
  cancelPendingModInstall: (pendingId) => rpc('cancelPendingModInstall', pendingId),

  deployGame: (gameId) => rpc('deployGame', gameId),
  purgeGame: (gameId) => rpc('purgeGame', gameId),

  createProfile: (gameId, name, cloneFromId) => rpc('createProfile', gameId, name, cloneFromId),
  switchProfile: (gameId, profileId) => rpc('switchProfile', gameId, profileId),
  deleteProfile: (gameId, profileId) => rpc('deleteProfile', gameId, profileId),
  exportProfileJson: (gameId, profileId) => rpc('exportProfileJson', gameId, profileId),

  searchOnlineMods: (params) => rpc('searchOnlineMods', params),
  verifyNexusApiKey: (apiKey) => rpc('verifyNexusApiKey', apiKey),
  translateTexts: (texts, targetLang) => rpc('translateTexts', texts, targetLang),
  runCloudflareSpeedTest: () => rpc('runCloudflareSpeedTest'),
  testCloudflareNexus: (ip) => rpc('testCloudflareNexus', ip),
  getCloudflareHostsText: (ip) => rpc('getCloudflareHostsText', ip),
  testDohResolution: (provider, customUrl) => rpc('testDohResolution', provider, customUrl),
  testDownloadEngine: () => rpc('testDownloadEngine'),
  cancelDownloadTask: (taskId) => rpc('cancelDownloadTask', taskId),
  retryDownloadTask: (taskId) => rpc('retryDownloadTask', taskId),

  updateSettings: (patch) => rpc('updateSettings', patch),
  registerNxmProtocol: (register) => rpc('registerNxmProtocol', register),
  openNexusDownloadWindow: async (targetUrl) => {
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
    return true;
  },

  pickDirectory: async (title, initialPath) => {
    const picked = await openInAppPicker({
      mode: 'directory',
      title: title || '选择文件夹',
      initialPath,
    });
    return picked && picked[0] ? picked[0] : null;
  },
  pickFiles: async (options) => {
    const exts = options?.filters
      ? Array.from(new Set(options.filters.flatMap((f) => f.extensions)))
      : ['zip', '7z', 'rar', 'pak', 'dll', 'esp', 'esm', 'exe', 'bat', 'cmd'];
    const picked = await openInAppPicker({
      mode: 'file',
      title: options?.title || '选择文件',
      initialPath: options?.initialPath,
      extensions: exts,
      multi: options?.multi !== false,
    });
    return picked ?? [];
  },
  browseLocalFs: (targetPath, extensions) => rpc('browseLocalFs', targetPath, extensions),
  openPath: (targetPath) => rpc('openPath', targetPath),
  openModFolder: (gameId, modId) => rpc('openModFolder', gameId, modId),
  openExternal: async (url) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  getPathForFile: (file) => (file as File & { path?: string }).path || '',

  runPreflightCheck: (gameId) => rpc('runPreflightCheck', gameId),
  discoverCrashLogs: (gameId) => rpc('discoverCrashLogs', gameId),
  analyzeCrashLogFile: (gameId, filePath) => rpc('analyzeCrashLogFile', gameId, filePath),
  analyzeCrashLogText: (gameId, rawText, label) =>
    rpc('analyzeCrashLogText', gameId, rawText, label),
  generateSampleCrashLog: (gameId) => rpc('generateSampleCrashLog', gameId),
  getBisectSession: (gameId) => rpc('getBisectSession', gameId),
  startBisectSession: (gameId) => rpc('startBisectSession', gameId),
  stepBisectSession: (gameId, outcome) => rpc('stepBisectSession', gameId, outcome),
  finishBisectSession: (gameId, action) => rpc('finishBisectSession', gameId, action),

  onStateChange: (cb) => {
    ensureSse();
    stateListeners.add(cb);
    return () => stateListeners.delete(cb);
  },
  onDownloadUpdate: (cb) => {
    ensureSse();
    downloadListeners.add(cb);
    return () => downloadListeners.delete(cb);
  },
  onNxmIncoming: (_cb: (event: NxmIncomingEvent) => void) => () => {},
  onProcessCrash: (cb) => {
    ensureSse();
    crashListeners.add(cb);
    return () => crashListeners.delete(cb);
  },
  onCfTestProgress: (cb) => {
    ensureSse();
    cfProgressListeners.add(cb);
    return () => cfProgressListeners.delete(cb);
  },
  onInstallPrompt: (cb) => {
    ensureSse();
    installPromptListeners.add(cb);
    return () => installPromptListeners.delete(cb);
  },
};

export const starApi: StarAPI = typeof window !== 'undefined' && window.starAPI ? window.starAPI : webFallbackAPI;
export const isElectronEnv = (): boolean => typeof window !== 'undefined' && Boolean(window.starAPI);
