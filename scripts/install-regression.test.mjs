import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';
import AdmZip from 'adm-zip';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-install-test-'));
const require = createRequire(import.meta.url);
function bundle(name) {
  const file = path.join(root, path.basename(name) + '.cjs');
  buildSync({ entryPoints: [name], outfile: file, platform: 'node', bundle: true, external: ['electron'] });
  return require(file);
}
const { ModEngine } = bundle('electron/services/modEngine.ts');
const { downloadFileAccelerated } = bundle('electron/services/chunkedDownloader.ts');
const { computeDependencyIssues } = bundle('shared/conflicts.ts');
after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

function write(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function fixture(engine = 'universal', subdir = '') {
  const dir = fs.mkdtempSync(path.join(root, 'fixture-'));
  const gamePath = path.join(dir, 'game');
  const data = path.join(dir, 'state');
  fs.mkdirSync(gamePath);
  const manager = new ModEngine(data, false);
  const game = manager.addGame({ name: 'Fixture game', engine, modSubdir: subdir, installPath: gamePath, deployMethod: 'copy' });
  const install = async (name, files) => {
    const archive = new AdmZip();
    for (const [rel, value] of Object.entries(files)) archive.addFile(rel, Buffer.from(value));
    const source = path.join(dir, name + '.zip');
    archive.writeZip(source);
    return manager.installLocalMod(game.id, source);
  };
  return { dir, data, gamePath, manager, game, install };
}

async function serve(t, data) {
  const server = http.createServer((req, res) => {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = Math.min(range?.[2] ? Number(range[2]) : data.length - 1, data.length - 1);
    res.writeHead(range ? 206 : 200, {
      'accept-ranges': 'bytes', 'content-length': end - start + 1,
      ...(range ? { 'content-range': `bytes ${start}-${end}/${data.length}` } : {}),
    });
    res.end(data.subarray(start, end + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}/sample.zip`;
}

function pluginHeader() {
  const header = Buffer.alloc(128);
  header.writeUInt16LE(0x5a4d);
  header.writeUInt32LE(80, 60);
  header.writeUInt32LE(0x4550, 80);
  return header;
}

test('online ZIP uses the configured plugin directory; purge restores original bytes', async t => {
  const f = fixture('bepinex', 'BepInEx/plugins');
  const target = 'BepInEx/plugins/Example.dll';
  write(f.gamePath, target, 'original');
  const zip = new AdmZip(); zip.addFile('Example.dll', pluginHeader());
  const mod = await f.manager.installDirectUrl(f.game.id, await serve(t, zip.toBuffer()), 'Example');
  assert.deepEqual(mod.files, [target]);
  assert.deepEqual(fs.readFileSync(path.join(f.gamePath, target)), pluginHeader());
  f.manager.purgeGame(f.game.id);
  assert.equal(fs.readFileSync(path.join(f.gamePath, target), 'utf8'), 'original');
});

for (const [engine, subdir, entry, expected] of [
  ['unreal','Pal/Content/Paks/~mods','Bundle/A.pak','Pal/Content/Paks/~mods/A.pak'],
  ['unreal','Pal/Content/Paks/~mods','Content/Paks/~mods/A.utoc','Pal/Content/Paks/~mods/A.utoc'],
  ['bethesda','Data','Data/textures/A.dds','Data/textures/A.dds'],
  ['re-engine','natives','Example.lua','reframework/autorun/Example.lua'],
  ['universal','Mods','Example/manifest.json','Mods/Example/manifest.json'],
]) test('route ' + expected, async () => {
  const f = fixture(engine, subdir);
  const value = entry.endsWith('manifest.json') ? '{"Name":"Example","UniqueID":"QA.Example"}' : 'test';
  await f.install('Package', { [entry]: value });
  assert.equal(fs.readFileSync(path.join(f.gamePath, expected), 'utf8'), value);
});

test('rebinding, new staging root, offline purge and restart retain ownership', async () => {
  const f = fixture();
  write(f.gamePath, 'a.ini', 'old'); await f.install('Mod', {'a.ini':'new'});
  f.manager.updateSettings({ stagingRoot: path.join(f.dir, 'new-stage') });
  fs.renameSync(f.gamePath, f.gamePath + '-offline');
  assert.throws(() => f.manager.purgeGame(f.game.id));
  fs.renameSync(f.gamePath + '-offline', f.gamePath);
  const reloaded = new ModEngine(f.data, false);
  assert.equal(reloaded.getState().deployedByGame[f.game.id].length, 1);
  const next = path.join(f.dir,'other'); write(next,'a.ini','other-original');
  reloaded.updateGame(f.game.id,{installPath:next});
  assert.equal(fs.readFileSync(path.join(f.gamePath,'a.ini'),'utf8'),'old');
  assert.equal(fs.readFileSync(path.join(next,'a.ini'),'utf8'),'other-original');
  await reloaded.deployGame(f.game.id); reloaded.purgeGame(f.game.id);
  assert.equal(fs.readFileSync(path.join(next,'a.ini'),'utf8'),'other-original');
});

test('deployment IO failure restores vanilla and prevents launch', async () => {
  const f=fixture();
  f.manager.updateSettings({autoDeployOnInstall:false});
  write(f.gamePath,'a.ini','original');
  await f.install('Pair',{'a.ini':'changed','b.ini':'changed'});
  const copy=fs.copyFileSync;
  fs.copyFileSync=(src,dest,...args)=>{
    if (dest===path.join(f.gamePath,'b.ini')) throw new Error('simulated write failure');
    return copy(src,dest,...args);
  };
  try { await assert.rejects(f.manager.deployGame(f.game.id),/simulated/); }
  finally { fs.copyFileSync=copy; }
  assert.equal(fs.readFileSync(path.join(f.gamePath,'a.ini'),'utf8'),'original');
  assert.equal(fs.existsSync(path.join(f.gamePath,'b.ini')),false);
  await assert.rejects(f.manager.launchGame(f.game.id),/部署/);
});

test('save payloads are refused; locally edited deployed files survive in recovery', async () => {
  const f=fixture(); write(f.gamePath,'SaveGames/slot.sav','character');
  await assert.rejects(f.install('Bad placement',{'SaveGames/slot.sav':'replacement'}),/存档/);
  assert.equal(fs.readFileSync(path.join(f.gamePath,'SaveGames/slot.sav'),'utf8'),'character');
  await f.install('Config',{'local.ini':'default'}); write(f.gamePath,'local.ini','edited');
  f.manager.purgeGame(f.game.id);
  const log=f.manager.getState().logs.find(entry=>entry.title==='已单独保存本地变更文件');
  assert.equal(fs.readFileSync(path.join(log.detail,'local.ini'),'utf8'),'edited');
});

test('bisect refuses a different profile and checks prerequisite version', async()=>{
  const f=fixture();
  await f.install('One',{'one.ini':'x'}); await f.install('Two',{'two.ini':'x'});
  const orig=f.game.activeProfileId;
  await f.manager.startBisectSession(f.game.id);
  const empty=f.manager.createProfile(f.game.id,'empty');
  await assert.rejects(f.manager.finishBisectSession(f.game.id,'restore-all'),/方案/);
  assert.equal(empty.enabledModIds.length,0);
  f.manager.switchProfile(f.game.id,orig);await f.manager.finishBisectSession(f.game.id,'restore-all');
  assert.equal(f.game.profiles.find(p=>p.id===orig).enabledModIds.length,2);
  const issues=computeDependencyIssues([{id:'mod',name:'Mod',dependencies:['QA-Core-2.0.0']},{id:'core',name:'Core',fullName:'QA-Core',version:'1.0.0'}],{enabledModIds:['core','mod']});
  assert.equal(issues[0].status,'outdated');
});

test('a one-thread retry of a paused segmented download returns identical bytes',async t=>{
  const payload=Buffer.alloc(1024*1024,73);
  const destPath=path.join(root,'download');
  const opts={mirrors:[{url:await serve(t,payload)}],destPath};
  const ctl=new AbortController();
  await assert.rejects(downloadFileAccelerated({...opts,threads:4,signal:ctl.signal,onProgress:()=>{
    if(fs.existsSync(destPath+'.starmeta.json'))ctl.abort();
  }}));
  await downloadFileAccelerated({...opts,threads:1});
  assert.deepEqual(fs.readFileSync(destPath),payload);
});

test('launcher selects the installed SMAPI loader in a Steam game',async()=>{
  const f=fixture('universal','Mods');
  f.manager.updateGame(f.game.id,{steamAppId:'413150',storeSource:'steam',executablePath:'Stardew Valley.exe'});
  write(f.gamePath,'StardewModdingAPI.exe','fixture only');
  const result=await f.manager.launchGame(f.game.id);
  assert.equal(result.command,path.join(f.gamePath,'StardewModdingAPI.exe'));
  assert.equal(result.needsDesktopApp,true);
});

test('desktop launch runs a fixture loader in its game directory and reads the deployed Mod', async () => {
  const f = fixture('universal', 'Mods');
  await f.install('Example', {'Example/manifest.json':'{"Name":"Example","UniqueID":"QA.Example"}'});
  const loader = path.join(f.gamePath, 'StardewModdingAPI.exe');
  fs.copyFileSync(process.execPath, loader);
  write(f.gamePath, 'probe.cjs', "const fs=require('fs');fs.writeFileSync('observed.txt',fs.readFileSync('Mods/Example/manifest.json'));");
  f.manager.updateGame(f.game.id, {steamAppId:'413150', storeSource:'steam', launchArgs:'probe.cjs'});
  const desktop = new ModEngine(f.data, true);
  const launched = await desktop.launchGame(f.game.id);
  assert.equal(launched.command, loader);
  const observed = path.join(f.gamePath, 'observed.txt');
  for (let i = 0; i < 100 && !fs.existsSync(observed); i++) await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(JSON.parse(fs.readFileSync(observed,'utf8')).UniqueID,'QA.Example');
  for (let i=0; i<100; i++) {
    try { desktop.purgeGame(f.game.id); break; }
    catch(error) { if (!String(error).includes('游戏进程正在运行')) throw error; await new Promise(resolve=>setTimeout(resolve,30)); }
  }
  assert.equal(desktop.getState().deployedByGame[f.game.id].length,0);
});

test('one-click with auto deploy off stays staged; missing BepInEx core and missing payload stop launch', async () => {
  const f=fixture('bepinex','BepInEx/plugins');
  f.manager.updateSettings({autoDeployOnInstall:false});
  await f.install('TestPlugin',{'plugin.dll':pluginHeader()});
  const target=path.join(f.gamePath,'BepInEx/plugins/plugin.dll');
  assert.equal(fs.existsSync(target),false);
  await f.manager.deployGame(f.game.id);
  await assert.rejects(f.manager.launchGame(f.game.id),/BepInEx/);
  fs.unlinkSync(target);
  await assert.rejects(f.manager.launchGame(f.game.id),/部署文件缺失/);
});

test('launching after explicit purge does not schedule the previous loadout again', async () => {
  const f = fixture();
  await f.install('Addon', { 'addon.ini':'settings' });
  f.manager.updateGame(f.game.id, { steamAppId:'12345', storeSource:'steam' });
  f.manager.purgeGame(f.game.id);
  assert.equal(f.game.hasPendingChanges,false);
  assert.equal((await f.manager.launchGame(f.game.id)).launchMode,'steam');
  assert.equal(fs.existsSync(path.join(f.gamePath,'addon.ini')),false);
  await f.manager.deployGame(f.game.id);
  assert.equal(fs.existsSync(path.join(f.gamePath,'addon.ini')),true);
});

test('a legacy journal cannot restore into a wrongly rebound game folder', async () => {
  const f = fixture();
  write(f.gamePath, 'file.ini', 'original A');
  await f.install('Mod', { 'file.ini':'mod A' });
  const jsonPath=path.join(f.data,'star-modmanager-state.json');
  const state=JSON.parse(fs.readFileSync(jsonPath));
  const originalBackups=path.join(state.settings.stagingRoot,'_backups',f.game.id);
  write(originalBackups,'file.ini','original A');
  delete state.deploymentRoots;
  const other=path.join(f.dir,'other');
  write(other,'file.ini','original B');
  state.games.find(g=>g.id===f.game.id).installPath=other;
  fs.writeFileSync(jsonPath,JSON.stringify(state));
  const old=new ModEngine(f.data,false);
  assert.throws(()=>old.purgeGame(f.game.id),/旧部署/);
  assert.equal(fs.readFileSync(path.join(other,'file.ini'),'utf8'),'original B');
  old.updateGame(f.game.id,{installPath:f.gamePath});
  assert.equal(fs.readFileSync(path.join(f.gamePath,'file.ini'),'utf8'),'original A');
});

test('placeholder plugin DLLs cannot be deployed into a real game', async () => {
  const f=fixture('bepinex','BepInEx/plugins');
  await assert.rejects(f.install('Example',{'placeholder.dll':'demo data'}),/无效的 Windows 插件/);
  assert.equal(fs.existsSync(path.join(f.gamePath,'BepInEx/plugins/placeholder.dll')),false);
});

test('two-mod deploy blocked by directory collision leaves mod 1 untouched, and partial IO rollback ignores untouched trailing files', async () => {
  const f = fixture();
  f.manager.updateSettings({ autoDeployOnInstall: false });
  write(f.gamePath, 'first.ini', 'vanilla-first');
  write(f.gamePath, 'third.ini', 'vanilla-third');
  fs.mkdirSync(path.join(f.gamePath, 'collide.ini'), { recursive: true });
  await f.install('ModOne', { 'first.ini': 'mod-one' });
  await f.install('ModTwo', { 'collide.ini': 'mod-two' });
  // Pre-flight rejects before ModOne overwrites first.ini
  await assert.rejects(f.manager.deployGame(f.game.id), /文件夹冲突/);
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'first.ini'), 'utf8'), 'vanilla-first');

  // Now test mid-write failure on file #2 of 3: file #1 rolls back, file #3 stays vanilla with NO false local-edit recovery!
  fs.rmSync(path.join(f.gamePath, 'collide.ini'), { recursive: true, force: true });
  await f.install('ModThree', { 'third.ini': 'mod-three' });
  const copy = fs.copyFileSync;
  fs.copyFileSync = (src, dest, ...args) => {
    if (dest === path.join(f.gamePath, 'collide.ini')) throw new Error('disk full mid-deploy');
    return copy(src, dest, ...args);
  };
  try {
    await assert.rejects(f.manager.deployGame(f.game.id), /disk full mid-deploy/);
  } finally {
    fs.copyFileSync = copy;
  }
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'first.ini'), 'utf8'), 'vanilla-first');
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'third.ini'), 'utf8'), 'vanilla-third');
  const falseRecovery = f.manager.getState().logs.find((e) => e.title === '已单独保存本地变更文件');
  assert.equal(falseRecovery, undefined);
});

test('resolveMissingDependencies upgrades outdated prerequisite to the highest required version', async (t) => {
  const f = fixture('universal', '');
  f.manager.updateSettings({ autoDeployOnInstall: false });
  await f.install('Core', { 'core.ini': 'v1' });
  const coreMod = f.manager.getState().modsByGame[f.game.id][0];
  coreMod.fullName = 'Team-Core';
  coreMod.version = '1.0.0';
  await f.install('ConsumerA', { 'a.ini': 'a' });
  await f.install('ConsumerB', { 'b.ini': 'b' });
  const mods = f.manager.getState().modsByGame[f.game.id];
  mods[1].dependencies = ['Team-Core-1.5.0'];
  mods[2].dependencies = ['Team-Core-2.0.0'];

  const zipV2 = new AdmZip();
  zipV2.addFile('core.ini', Buffer.from('v2'));
  const v2Url = await serve(t, zipV2.toBuffer());
  const requested = [];
  f.manager.online.findThunderstorePackageByDep = async (_comm, depStr) => {
    requested.push(depStr);
    return {
      item: {
        id: 'ts_team_core',
        source: 'thunderstore',
        name: 'Core',
        fullName: 'Team-Core',
        author: 'Team',
        summary: 'Core lib',
        description: 'Core lib',
        version: '2.0.0',
        downloads: 100,
        rating: 10,
        categories: [],
        downloadUrl: v2Url,
        updatedAt: new Date().toISOString(),
        dependencies: [],
      },
      version: {
        versionNumber: '2.0.0',
        downloadUrl: v2Url,
        fileSize: 64,
        downloads: 100,
        dateCreated: new Date().toISOString(),
        dependencies: [],
      },
    };
  };

  const res = await f.manager.resolveMissingDependencies(f.game.id);
  assert.deepEqual(requested, ['Team-Core-2.0.0']);
  assert.equal(res.installedCount, 1);
  assert.equal(res.failed.length, 0);
  const updatedCore = f.manager.getState().modsByGame[f.game.id].find((m) => m.fullName === 'Team-Core');
  assert.equal(updatedCore.version, '2.0.0');
  const remainingIssues = computeDependencyIssues(
    f.manager.getState().modsByGame[f.game.id],
    f.game.profiles.find((p) => p.id === f.game.activeProfileId)
  );
  assert.equal(remainingIssues.length, 0);
});

test('crash log analyzer decodes UTF-16LE logs, identifies SMAPI / Console handle errors, and isolates sample logs', async () => {
  const f = fixture('universal', 'Mods');
  const utf16Path = path.join(f.dir, 'Windows_EventLog_Crash.txt');
  const rawContent = [
    'Faulting application name: StardewModdingAPI.exe, version: 4.5.2.0',
    'Exception code: 0xe0434352',
    'Exception Info: System.IO.IOException: 句柄无效。',
    '   at System.ConsolePal.set_Title(String value)',
  ].join('\r\n');
  const bom = Buffer.from([0xff, 0xfe]);
  fs.writeFileSync(utf16Path, Buffer.concat([bom, Buffer.from(rawContent, 'utf16le')]));

  const analyzed = f.manager.analyzeCrashLogFile(f.game.id, utf16Path);
  assert.equal(analyzed.logFormat, 'winevent');
  assert.ok(analyzed.findings.some((x) => x.id === 'console-handle-invalid'));
  assert.ok(analyzed.findings.some((x) => x.id === 'dotnet-clr-unhandled'));

  // Sample crash log must NOT pollute the real game install directory
  const sample = f.manager.generateSampleCrashLog(f.game.id);
  assert.ok(sample.findings.length > 0);
  assert.equal(fs.existsSync(path.join(f.gamePath, 'BepInEx', 'LogOutput.log')), false);
});
