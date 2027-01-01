import type { Plugin } from 'vite';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ModEngine } from '../electron/services/modEngine';
import { resolveOfficialPosterBytes } from '../electron/services/gameScanner';
import { browseLocalFs } from '../electron/services/fsBrowser';
import type { AppStatePayload, DownloadTask, ProcessCrashAlert } from '../shared/types';

function readDevVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')
    ) as { version?: string };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function openNativePath(targetPath: string): void {
  if (!targetPath || !fs.existsSync(targetPath)) return;
  if (process.platform === 'win32') {
    const child = spawn('explorer.exe', [path.resolve(targetPath)], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }
}

export function starDevApiPlugin(): Plugin {
  let engine: ModEngine | null = null;
  const sseClients = new Set<ServerResponse>();

  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  return {
    name: 'star-modmanager-dev-api',
    configureServer(server) {
      const dataDir = path.resolve(process.cwd(), '.star-dev-data');
      const posterCacheDir = path.join(dataDir, 'poster-cache');
      engine = new ModEngine(dataDir, false, {
        onStateChange: (state: AppStatePayload) => broadcast('state', state),
        onDownloadUpdate: (task: DownloadTask) => broadcast('download', task),
        onProcessCrash: (alert: ProcessCrashAlert) => broadcast('crash', alert),
        onCfTestProgress: (progress) => broadcast('cfProgress', progress),
        onInstallPrompt: (prompt) => broadcast('installPrompt', prompt),
      }, readDevVersion());

      server.middlewares.use('/api/poster', async (req: IncomingMessage, res: ServerResponse) => {
        const parts = (req.url || '').split('?')[0].replace(/^\/+/, '').split('/');
        const appId = parts[0] || '';
        const kind = parts[1] === 'header' ? 'header' : 'hero';
        const resolved = await resolveOfficialPosterBytes(appId, kind, posterCacheDir);
        if (resolved) {
          res.writeHead(200, {
            'Content-Type': resolved.contentType,
            'Cache-Control': 'public, max-age=86400',
          });
          res.end(resolved.data);
          return;
        }
        res.statusCode = 404;
        res.end('Poster Not Found');
      });

      server.middlewares.use('/api/events', (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('retry: 2000\n\n');
        sseClients.add(res);
        res.on('close', () => sseClients.delete(res));
      });

      server.middlewares.use('/api/rpc', async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method Not Allowed' }));
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
            method: string;
            args?: unknown[];
          };
          const args = body.args ?? [];
          const eng = engine!;
          let result: unknown;

          switch (body.method) {
            case 'getState':
              result = eng.getState();
              break;
            case 'getTasks':
              result = eng.getTasks();
              break;
            case 'getAppVersion':
              result = readDevVersion();
              break;
            case 'addGame':
              result = eng.addGame(args[0] as Parameters<ModEngine['addGame']>[0]);
              break;
            case 'scanInstalledGames':
              result = await eng.scanInstalledGames();
              break;
            case 'importDetectedGames':
              result = eng.importDetectedGames(
                args[0] as Parameters<ModEngine['importDetectedGames']>[0]
              );
              break;
            case 'searchOfficialPosters':
              result = await eng.searchOfficialPosters(args[0] as string);
              break;
            case 'readLocalPosterImage':
              result = eng.readLocalPosterImage(args[0] as string);
              break;
            case 'inspectGameFolder':
              result = await eng.inspectGameFolder(args[0] as string);
              break;
            case 'browseLocalFs':
              result = browseLocalFs(
                args[0] as string | undefined,
                args[1] as string[] | undefined
              );
              break;
            case 'openPath':
              openNativePath(args[0] as string);
              result = true;
              break;
            case 'openModFolder':
              openNativePath(eng.getModStagingPath(args[0] as string, args[1] as string));
              result = true;
              break;
            case 'updateGame':
              result = eng.updateGame(args[0] as string, args[1] as Record<string, unknown>);
              break;
            case 'deleteGame':
              result = eng.deleteGame(args[0] as string);
              break;
            case 'createSandboxForGame':
              result = eng.createSandboxForGame(args[0] as string);
              break;
            case 'launchGame':
              result = await eng.launchGame(args[0] as string);
              break;
            case 'checkFrameworksForGame':
              result = eng.checkFrameworksForGame(args[0] as string);
              break;
            case 'installFramework':
              result = await eng.installFramework(args[0] as string, args[1] as string);
              break;
            case 'resolveMissingDependencies':
              result = await eng.resolveMissingDependencies(args[0] as string);
              break;
            case 'checkUpdatesForGame':
              result = await eng.checkUpdatesForGame(args[0] as string);
              break;
            case 'updateInstalledMod':
              result = await eng.updateInstalledMod(
                args[0] as string,
                args[1] as Parameters<ModEngine['updateInstalledMod']>[1]
              );
              break;
            case 'setModTargetSubdir':
              result = eng.setModTargetSubdir(
                args[0] as string,
                args[1] as string,
                args[2] as string | null
              );
              break;
            case 'installFromNxmUrl':
              result = await eng.installFromNxmUrl(
                args[0] as string,
                args[1] as string | undefined
              );
              break;
            case 'getNexusModFiles':
              result = await eng.online.getNexusModFiles(
                args[0] as string,
                args[1] as number,
                eng.getState().settings.nexusApiKey
              );
              break;
            case 'checkNexusRequirementsStatus':
              result = eng.checkNexusRequirementsStatus(
                args[0] as string,
                args[1] as Parameters<ModEngine['checkNexusRequirementsStatus']>[1]
              );
              break;
            case 'installNexusRequirements':
              result = await eng.installNexusRequirements(
                args[0] as string,
                args[1] as Parameters<ModEngine['installNexusRequirements']>[1]
              );
              break;
            case 'installLocalMod':
              result = await eng.installLocalMod(args[0] as string, args[1] as string);
              break;
            case 'installOnlineMod':
              result = await eng.installOnlineMod(
                args[0] as string,
                args[1] as Parameters<ModEngine['installOnlineMod']>[1],
                args[2] as Parameters<ModEngine['installOnlineMod']>[2]
              );
              break;
            case 'installDirectUrl':
              result = await eng.installDirectUrl(
                args[0] as string,
                args[1] as string,
                args[2] as string | undefined
              );
              break;
            case 'toggleMod':
              result = eng.toggleMod(args[0] as string, args[1] as string, args[2] as boolean | undefined);
              break;
            case 'setAllModsEnabled':
              result = eng.setAllModsEnabled(args[0] as string, args[1] as boolean);
              break;
            case 'reorderLoadOrder':
              result = eng.reorderLoadOrder(args[0] as string, args[1] as string[]);
              break;
            case 'removeMod':
              result = await eng.removeMod(args[0] as string, args[1] as string);
              break;
            case 'removeModsBatch':
              result = await eng.removeModsBatch(args[0] as string, args[1] as string[]);
              break;
            case 'resolvePendingModInstall':
              result = await eng.resolvePendingModInstall(
                args[0] as string,
                args[1] as { mode: 'apply-options' | 'force-direct'; selectedOptionIds?: string[] }
              );
              break;
            case 'launchPendingInstaller':
              result = eng.launchPendingInstaller(args[0] as string);
              break;
            case 'cancelPendingModInstall':
              result = eng.cancelPendingModInstall(args[0] as string);
              break;
            case 'deployGame':
              result = await eng.deployGame(args[0] as string);
              break;
            case 'purgeGame':
              result = eng.purgeGame(args[0] as string);
              break;
            case 'createProfile':
              result = eng.createProfile(
                args[0] as string,
                args[1] as string,
                args[2] as string | undefined
              );
              break;
            case 'switchProfile':
              result = eng.switchProfile(args[0] as string, args[1] as string);
              break;
            case 'deleteProfile':
              result = eng.deleteProfile(args[0] as string, args[1] as string);
              break;
            case 'exportProfileJson':
              result = eng.exportProfileJson(args[0] as string, args[1] as string | undefined);
              break;
            case 'searchOnlineMods':
              result = await eng.online.searchMods(args[0] as Parameters<ModEngine['online']['searchMods']>[0]);
              break;
            case 'verifyNexusApiKey':
              result = await eng.online.verifyNexusApiKey(args[0] as string);
              break;
            case 'translateTexts':
              result = await eng.translator.translateTexts(
                args[0] as string[],
                args[1] as 'zh-CN' | 'en' | undefined
              );
              break;
            case 'runCloudflareSpeedTest':
              result = await eng.runCloudflareOptimizer();
              break;
            case 'testCloudflareNexus':
              result = await eng.testCloudflareNexus(args[0] as string | undefined);
              break;
            case 'getCloudflareHostsText':
              result = eng.getCloudflareHostsText(args[0] as string);
              break;
            case 'testDohResolution':
              result = await eng.testDohResolution(
                args[0] as import('../shared/types').DohProviderId | undefined,
                args[1] as string | undefined
              );
              break;
            case 'testDownloadEngine':
              result = await eng.testDownloadEngine();
              break;
            case 'cancelDownloadTask':
              result = eng.cancelDownloadTask(args[0] as string);
              break;
            case 'retryDownloadTask':
              result = await eng.retryDownloadTask(args[0] as string);
              break;
            case 'updateSettings':
              result = eng.updateSettings(args[0] as Parameters<ModEngine['updateSettings']>[0]);
              break;
            case 'registerNxmProtocol':
              result = eng.updateSettings({
                nxmProtocolRegistered: Boolean(args[0]),
                nxmAutoRegisterOptOut: !args[0],
              }).nxmProtocolRegistered;
              break;
            case 'runPreflightCheck':
              result = eng.runPreflightCheck(args[0] as string);
              break;
            case 'discoverCrashLogs':
              result = eng.discoverCrashLogs(args[0] as string);
              break;
            case 'analyzeCrashLogFile':
              result = eng.analyzeCrashLogFile(args[0] as string, args[1] as string);
              break;
            case 'analyzeCrashLogText':
              result = eng.analyzeCrashLogText(
                args[0] as string,
                args[1] as string,
                args[2] as string | undefined
              );
              break;
            case 'generateSampleCrashLog':
              result = eng.generateSampleCrashLog(args[0] as string);
              break;
            case 'getBisectSession':
              result = eng.getBisectSession(args[0] as string);
              break;
            case 'startBisectSession':
              result = await eng.startBisectSession(args[0] as string);
              break;
            case 'stepBisectSession':
              result = await eng.stepBisectSession(
                args[0] as string,
                args[1] as 'crashed' | 'healthy'
              );
              break;
            case 'finishBisectSession':
              result = await eng.finishBisectSession(
                args[0] as string,
                args[1] as 'disable-culprit' | 'restore-all'
              );
              break;
            default:
              throw new Error(`Unknown RPC method: ${body.method}`);
          }

          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      });
    },
  };
}
