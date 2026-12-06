import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { ModEngine } from './services/modEngine';
import { resolveOfficialPosterBytes } from './services/gameScanner';
import { browseLocalFs } from './services/fsBrowser';
import { CF_ACCELERATED_DOMAINS } from './services/cloudflareOptimizer';
import { getDohRfc8484Server } from './services/dohResolver';
import type { AppSettings, NxmIncomingEvent } from '../shared/types';

function applyElectronHostDoh(settings?: Partial<AppSettings>): void {
  try {
    if (!app.isReady()) return;
    if (settings?.dohEnabled) {
      const serverUrl = getDohRfc8484Server(settings.dohProvider, settings.dohCustomUrl);
      if (serverUrl) {
        app.configureHostResolver({
          enableBuiltInResolver: true,
          secureDnsMode: 'secure',
          secureDnsServers: [serverUrl],
        });
        return;
      }
    }
    app.configureHostResolver({
      enableBuiltInResolver: true,
      secureDnsMode: 'automatic',
      secureDnsServers: [],
    });
  } catch {
    // non-fatal
  }
}

// Apply saved Cloudflare Preferred IP to Chromium's renderer resolver (for thumbnails/posters too!)
function applySavedCloudflareResolver(): void {
  try {
    const dataDir =
      process.env.STAR_DATA_DIR?.trim() ||
      path.join(app.getPath('userData'), 'Star_Modmanager_Data');
    const stateFile = path.join(dataDir, 'star-modmanager-state.json');
    if (!fs.existsSync(stateFile)) return;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as {
      settings?: { cfPreferredEnabled?: boolean; cfPreferredIp?: string };
    };
    const ip = (raw.settings?.cfPreferredIp || '').trim();
    if (raw.settings?.cfPreferredEnabled && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      const rules = CF_ACCELERATED_DOMAINS.map((d) => `MAP ${d} ${ip}`).join(', ');
      app.commandLine.appendSwitch('host-resolver-rules', rules);
    }
  } catch {
    // non-fatal
  }
}
applySavedCloudflareResolver();

protocol.registerSchemesAsPrivileged([
  { scheme: 'star-poster', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let mainWindow: BrowserWindow | null = null;
let nexusDownloadWindow: BrowserWindow | null = null;
let engine: ModEngine;

function registerNxmProtocolClient(): boolean {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      return app.setAsDefaultProtocolClient('nxm', process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
    return app.setAsDefaultProtocolClient('nxm');
  } catch {
    return false;
  }
}

function unregisterNxmProtocolClient(): boolean {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      return app.removeAsDefaultProtocolClient('nxm', process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
    return app.removeAsDefaultProtocolClient('nxm');
  } catch {
    return false;
  }
}

function openInAppNexusDownloadWindow(targetUrl: string, modTitle?: string): boolean {
  if (!/^https:\/\/([a-z0-9-]+\.)?nexusmods\.com\//i.test(targetUrl)) {
    shell.openExternal(targetUrl);
    return false;
  }

  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const titleLabel = modTitle
    ? `Nexus 官方下载页 · ${modTitle}（点击 Slow Download 后自动关闭并接管多线程下载）`
    : 'Nexus 官方下载页（点击 Slow Download 后自动关闭并接管多线程下载）';

  if (nexusDownloadWindow && !nexusDownloadWindow.isDestroyed()) {
    nexusDownloadWindow.setTitle(titleLabel);
    nexusDownloadWindow.loadURL(targetUrl);
    if (nexusDownloadWindow.isMinimized()) nexusDownloadWindow.restore();
    nexusDownloadWindow.focus();
    return true;
  }

  nexusDownloadWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: titleLabel,
    backgroundColor: '#FFFFFF',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      partition: 'persist:nexus-web',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Use clean Chromium user-agent without Electron token for smooth Nexus login compatibility
  const cleanUa = nexusDownloadWindow.webContents
    .getUserAgent()
    .replace(/\s*Electron\/[\d.]+/i, '');
  nexusDownloadWindow.webContents.setUserAgent(cleanUa);

  const captureNxm = (rawUrl: string): boolean => {
    if (!rawUrl.toLowerCase().startsWith('nxm://')) return false;
    forwardNxmUrl(rawUrl);
    if (nexusDownloadWindow && !nexusDownloadWindow.isDestroyed()) {
      nexusDownloadWindow.close();
    }
    return true;
  };

  nexusDownloadWindow.webContents.on('will-navigate', (event, url) => {
    if (captureNxm(url)) {
      event.preventDefault();
    }
  });

  nexusDownloadWindow.webContents.on('will-redirect', (event, url) => {
    if (captureNxm(url)) {
      event.preventDefault();
    }
  });

  nexusDownloadWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (captureNxm(url)) {
      return { action: 'deny' };
    }
    if (/^https:\/\/([a-z0-9-]+\.)?nexusmods\.com\//i.test(url)) {
      nexusDownloadWindow?.loadURL(url);
      return { action: 'deny' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  nexusDownloadWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    nexusDownloadWindow?.setTitle(titleLabel);
  });

  nexusDownloadWindow.on('closed', () => {
    nexusDownloadWindow = null;
  });

  nexusDownloadWindow.loadURL(targetUrl);
  return true;
}

function parseNxmUrl(rawUrl: string): NxmIncomingEvent | null {
  try {
    // nxm://game_domain/mods/1234/files/5678?key=abc&expires=123456
    const u = new URL(rawUrl);
    if (u.protocol !== 'nxm:') return null;
    const gameDomain = u.hostname;
    const match = u.pathname.match(/\/mods\/(\d+)\/files\/(\d+)/i);
    if (!match) return null;
    return {
      rawUrl,
      gameDomain,
      modId: Number(match[1]),
      fileId: Number(match[2]),
      key: u.searchParams.get('key') || undefined,
      expires: u.searchParams.get('expires') || undefined,
    };
  } catch {
    return null;
  }
}

function forwardNxmUrl(rawUrl: string): void {
  const parsed = parseNxmUrl(rawUrl);
  if (!parsed) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('event:nxm', parsed);
  }
}

function createWindow(): void {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    backgroundColor: '#FFFFFF',
    titleBarStyle: 'hidden',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  // Window controls
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false);

  // State & Tasks
  ipcMain.handle('state:get', () => engine.getState());
  ipcMain.handle('tasks:get', () => engine.getTasks());

  // Games
  ipcMain.handle('game:add', (_e, input) => engine.addGame(input));
  ipcMain.handle('game:scan', () => engine.scanInstalledGames());
  ipcMain.handle('game:importDetected', (_e, items) => engine.importDetectedGames(items));
  ipcMain.handle('game:searchPosters', (_e, query) => engine.searchOfficialPosters(query));
  ipcMain.handle('game:readPosterImage', (_e, filePath) => engine.readLocalPosterImage(filePath));
  ipcMain.handle('game:inspectFolder', (_e, folderPath) => engine.inspectGameFolder(folderPath));
  ipcMain.handle('game:update', (_e, gameId, patch) => engine.updateGame(gameId, patch));
  ipcMain.handle('game:delete', (_e, gameId) => engine.deleteGame(gameId));
  ipcMain.handle('game:createSandbox', (_e, gameId) => engine.createSandboxForGame(gameId));
  ipcMain.handle('game:launch', async (_e, gameId) => {
    const res = engine.launchGame(gameId);
    if (res.launchMode === 'steam' && res.steamUrl) {
      await shell.openExternal(res.steamUrl);
    }
    return res;
  });

  // Mods & Frameworks & Updates
  ipcMain.handle('framework:check', (_e, gameId) => engine.checkFrameworksForGame(gameId));
  ipcMain.handle('framework:install', (_e, gameId, frameworkId) =>
    engine.installFramework(gameId, frameworkId)
  );
  ipcMain.handle('mod:resolveDeps', (_e, gameId) => engine.resolveMissingDependencies(gameId));
  ipcMain.handle('mod:checkUpdates', (_e, gameId) => engine.checkUpdatesForGame(gameId));
  ipcMain.handle('mod:updateOne', (_e, gameId, update) =>
    engine.updateInstalledMod(gameId, update)
  );
  ipcMain.handle('mod:setTargetSubdir', (_e, gameId, modId, targetSubdir) =>
    engine.setModTargetSubdir(gameId, modId, targetSubdir)
  );

  ipcMain.handle('mod:installLocal', (_e, gameId, sourcePath) =>
    engine.installLocalMod(gameId, sourcePath)
  );
  ipcMain.handle('mod:installOnline', (_e, gameId, item, options) =>
    engine.installOnlineMod(gameId, item, options)
  );
  ipcMain.handle('mod:installDirectUrl', (_e, gameId, url, customName) =>
    engine.installDirectUrl(gameId, url, customName)
  );
  ipcMain.handle('mod:installNxm', (_e, rawUrl, preferredGameId) =>
    engine.installFromNxmUrl(rawUrl, preferredGameId)
  );
  ipcMain.handle('mod:toggle', (_e, gameId, modId, enabled) =>
    engine.toggleMod(gameId, modId, enabled)
  );
  ipcMain.handle('mod:setAllEnabled', (_e, gameId, enabled) =>
    engine.setAllModsEnabled(gameId, enabled)
  );
  ipcMain.handle('mod:reorder', (_e, gameId, orderedModIds) =>
    engine.reorderLoadOrder(gameId, orderedModIds)
  );
  ipcMain.handle('mod:remove', (_e, gameId, modId) => engine.removeMod(gameId, modId));

  // Deploy & Purge
  ipcMain.handle('deploy:run', (_e, gameId) => engine.deployGame(gameId));
  ipcMain.handle('deploy:purge', (_e, gameId) => engine.purgeGame(gameId));

  // Profiles
  ipcMain.handle('profile:create', (_e, gameId, name, cloneFromId) =>
    engine.createProfile(gameId, name, cloneFromId)
  );
  ipcMain.handle('profile:switch', (_e, gameId, profileId) =>
    engine.switchProfile(gameId, profileId)
  );
  ipcMain.handle('profile:delete', (_e, gameId, profileId) =>
    engine.deleteProfile(gameId, profileId)
  );
  ipcMain.handle('profile:export', (_e, gameId, profileId) =>
    engine.exportProfileJson(gameId, profileId)
  );

  // Online
  ipcMain.handle('online:search', (_e, params) => engine.online.searchMods(params));
  ipcMain.handle('online:nexusFiles', (_e, domain, modId) =>
    engine.online.getNexusModFiles(domain, modId, engine.getState().settings.nexusApiKey)
  );
  ipcMain.handle('online:verifyNexus', (_e, apiKey) => engine.online.verifyNexusApiKey(apiKey));
  ipcMain.handle('translate:batch', (_e, texts: string[], targetLang?: 'zh-CN' | 'en') =>
    engine.translator.translateTexts(texts, targetLang)
  );
  ipcMain.handle('cf:speedTest', () => engine.runCloudflareOptimizer());
  ipcMain.handle('cf:testNexus', (_e, ip?: string) => engine.testCloudflareNexus(ip));
  ipcMain.handle('cf:hostsText', (_e, ip: string) => engine.getCloudflareHostsText(ip));
  ipcMain.handle('doh:test', (_e, provider, customUrl) =>
    engine.testDohResolution(provider, customUrl)
  );
  ipcMain.handle('download:test', () => engine.testDownloadEngine());
  ipcMain.handle('download:cancel', (_e, taskId: string) => engine.cancelDownloadTask(taskId));
  ipcMain.handle('download:retry', (_e, taskId: string) => engine.retryDownloadTask(taskId));

  // Crash Diagnostics & 50/50 Bisect
  ipcMain.handle('diag:preflight', (_e, gameId) => engine.runPreflightCheck(gameId));
  ipcMain.handle('diag:discoverLogs', (_e, gameId) => engine.discoverCrashLogs(gameId));
  ipcMain.handle('diag:analyzeFile', (_e, gameId, filePath) =>
    engine.analyzeCrashLogFile(gameId, filePath)
  );
  ipcMain.handle('diag:analyzeText', (_e, gameId, rawText, label) =>
    engine.analyzeCrashLogText(gameId, rawText, label)
  );
  ipcMain.handle('diag:sampleLog', (_e, gameId) => engine.generateSampleCrashLog(gameId));
  ipcMain.handle('bisect:get', (_e, gameId) => engine.getBisectSession(gameId));
  ipcMain.handle('bisect:start', (_e, gameId) => engine.startBisectSession(gameId));
  ipcMain.handle('bisect:step', (_e, gameId, outcome) =>
    engine.stepBisectSession(gameId, outcome)
  );
  ipcMain.handle('bisect:finish', (_e, gameId, action) =>
    engine.finishBisectSession(gameId, action)
  );

  // Settings & Protocol
  ipcMain.handle('settings:update', (_e, patch) => {
    const updated = engine.updateSettings(patch);
    applyElectronHostDoh(updated);
    return updated;
  });
  ipcMain.handle('protocol:nxm', (_e, register: boolean) => {
    const ok = register ? registerNxmProtocolClient() : unregisterNxmProtocolClient();
    engine.updateSettings({
      nxmProtocolRegistered: register ? ok : false,
      nxmAutoRegisterOptOut: !register,
    });
    return register ? ok : true;
  });
  ipcMain.handle('nexus:openDownloadWindow', (_e, targetUrl: string, modTitle?: string) =>
    openInAppNexusDownloadWindow(targetUrl, modTitle)
  );

  // Native Dialogs & Shell
  ipcMain.handle('dialog:pickDir', async (_e, title?: string, initialPath?: string) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: title || '选择文件夹',
      defaultPath: initialPath || undefined,
      properties: ['openDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle(
    'dialog:pickFiles',
    async (
      _e,
      options?: {
        title?: string;
        filters?: Array<{ name: string; extensions: string[] }>;
        multi?: boolean;
        initialPath?: string;
      }
    ) => {
      const props: Array<'openFile' | 'multiSelections'> = ['openFile'];
      if (options?.multi !== false) props.push('multiSelections');
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: options?.title || '选择 Mod 压缩包或文件',
        defaultPath: options?.initialPath || undefined,
        filters: options?.filters ?? [
          { name: 'Mod 压缩包与文件', extensions: ['zip', 'pak', 'dll', 'esp', 'esm'] },
          { name: '所有文件', extensions: ['*'] },
        ],
        properties: props,
      });
      return res.canceled ? [] : res.filePaths;
    }
  );

  ipcMain.handle('fs:browse', (_e, targetPath?: string, extensions?: string[]) =>
    browseLocalFs(targetPath, extensions)
  );

  ipcMain.handle('shell:openPath', async (_e, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
    }
  });

  ipcMain.handle('shell:openModFolder', async (_e, gameId: string, modId: string) => {
    const p = engine.getModStagingPath(gameId, modId);
    if (fs.existsSync(p)) {
      await shell.openPath(p);
    }
  });

  ipcMain.handle('shell:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });
}

// Single instance lock so nxm:// links route to existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const nxmArg = argv.find((a) => a.startsWith('nxm://'));
    if (nxmArg) forwardNxmUrl(nxmArg);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const userDataDir =
      process.env.STAR_DATA_DIR?.trim() ||
      path.join(app.getPath('userData'), 'Star_Modmanager_Data');
    const posterCacheDir = path.join(userDataDir, 'poster-cache');

    protocol.handle('star-poster', async (request) => {
      try {
        const u = new URL(request.url);
        // star-poster://steam/<appId>/<hero|header>
        const parts = u.pathname.replace(/^\/+/, '').split('/');
        const appId = parts[0] || '';
        const kind = parts[1] === 'header' ? 'header' : 'hero';
        const resolved = await resolveOfficialPosterBytes(appId, kind, posterCacheDir);
        if (resolved) {
          return new Response(new Uint8Array(resolved.data), {
            status: 200,
            headers: {
              'Content-Type': resolved.contentType,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
      } catch {
        // fall through
      }
      return new Response('Not Found', { status: 404 });
    });

    engine = new ModEngine(userDataDir, true, {
      onStateChange: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('event:state', state);
        }
      },
      onDownloadUpdate: (task) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('event:download', task);
        }
      },
      onProcessCrash: (alert) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('event:crash', alert);
        }
      },
      onCfTestProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('event:cfProgress', progress);
        }
      },
    });

    registerIpcHandlers();
    const initialSettings = engine.getState().settings;
    applyElectronHostDoh(initialSettings);

    // Automatically register nxm:// protocol on desktop startup unless explicitly opted out by user
    if (!initialSettings.nxmAutoRegisterOptOut) {
      const registered = registerNxmProtocolClient();
      if (registered && !initialSettings.nxmProtocolRegistered) {
        engine.updateSettings({ nxmProtocolRegistered: true });
      }
    }

    createWindow();

    const initialNxm = process.argv.find((a) => a.startsWith('nxm://'));
    if (initialNxm) {
      mainWindow?.webContents.once('did-finish-load', () => forwardNxmUrl(initialNxm));
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
