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
const { inspectUnrealPakCompatibility } = bundle('electron/services/crashDiagnostics.ts');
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

test('nxm:// routes by compact game name (not games[0]), auto-saves nexusDomain, and prompts New Build / Old variant wizard', async (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'nxm-match-'));
  const discoPath = path.join(dir, 'Dead as Disco');
  const dataDir = path.join(dir, 'state');
  fs.mkdirSync(discoPath, { recursive: true });

  const prompts = [];
  const eng = new ModEngine(dataDir, false, {
    onInstallPrompt: (p) => prompts.push(p),
  });
  const disco = eng.addGame({
    name: 'Dead as Disco',
    engine: 'unreal',
    modSubdir: 'Pagoda/Content/Paks/~mods',
    installPath: discoPath,
    deployMethod: 'copy',
    nexusDomain: '',
  });

  const zip = new AdmZip();
  zip.addFile('New Build/KurotoDan_P.pak', Buffer.from('NEW_PAK'));
  zip.addFile('New Build/KurotoDan_P.ucas', Buffer.from('NEW_UCAS'));
  zip.addFile('Old/Dan_P.pak', Buffer.from('OLD_PAK'));
  const url = await serve(t, zip.toBuffer());

  eng.online.resolveNexusDownloadUrl = async () => ({
    downloadUrl: url,
    mirrors: [{ name: 'Local', shortName: 'Local', url }],
    fileName: 'KamenRider.zip',
    version: '1.00',
    modName: 'Kamen Rider Genm',
    author: 'Tester',
    summary: 'Demo',
  });

  // Trigger nxm://deadasdisco/... with NO preferredGameId and empty nexusDomain on Dead as Disco!
  const res = await eng.installFromNxmUrl('nxm://deadasdisco/mods/99/files/123?key=abc&expires=999');
  assert.equal(res, null, 'New Build / Old archive should pause for interactive variant selection');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].kind, 'variants');
  assert.equal(prompts[0].gameId, disco.id, 'Must route to Dead as Disco, NOT Lethal Company!');
  assert.equal(eng.getState().games.find((g) => g.id === disco.id).nexusDomain, 'deadasdisco');

  const newBuildOpt = prompts[0].groups[0].options.find((o) => /new build/i.test(o.name));
  assert.ok(newBuildOpt && newBuildOpt.defaultSelected, 'New Build should be selected by default');
  const installed = await eng.resolvePendingModInstall(prompts[0].pendingId, {
    mode: 'apply-options',
    selectedOptionIds: [newBuildOpt.id],
  });
  assert.equal(installed.gameId, disco.id);
  assert.equal(
    fs.readFileSync(path.join(discoPath, 'Pagoda/Content/Paks/~mods/KurotoDan_P.pak'), 'utf8'),
    'NEW_PAK'
  );
  assert.equal(fs.existsSync(path.join(discoPath, 'Pagoda/Content/Paks/~mods/Dan_P.pak')), false);
});

test('universal non-Workshop nxm:// matching handles Roman numerals, editions, Steam AppID aliases, blocks wrong-game contamination, and routes KCD2 mod.manifest', async (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'nxm-universal-'));
  const dataDir = path.join(dir, 'state');
  const eng = new ModEngine(dataDir, false);

  const mkGame = (name, engine, modSubdir, extra = {}) => {
    const p = path.join(dir, name.replace(/[^a-z0-9]/gi, '_'));
    fs.mkdirSync(p, { recursive: true });
    return eng.addGame({ name, engine, modSubdir, installPath: p, deployMethod: 'copy', nexusDomain: '', ...extra });
  };

  const ff7 = mkGame('FINAL FANTASY VII REMAKE INTERGRADE', 'unreal', 'End/Content/Paks/~mods');
  const tsushima = mkGame("Ghost of Tsushima DIRECTOR'S CUT", 'universal', 'Mods');
  const gta = mkGame('侠盗猎车手5', 'universal', 'mods', { steamAppId: '271590' });
  const kcd2 = mkGame('Kingdom Come: Deliverance II', 'universal', 'Mods');
  const stardew = mkGame('Stardew Valley', 'universal', 'Mods', { nexusDomain: 'stardewvalley' });

  const makePayloadUrl = async (files) => {
    const z = new AdmZip();
    for (const [k, v] of Object.entries(files)) z.addFile(k, Buffer.from(v));
    return serve(t, z.toBuffer());
  };

  const ff7Url = await makePayloadUrl({ 'CloudOutfit_P.pak': 'FF7_PAK' });
  const tsushimaUrl = await makePayloadUrl({ 'ReshadeFix.ini': 'GOT_INI' });
  const gtaUrl = await makePayloadUrl({ 'handling.meta': 'GTA_META' });
  const kcd2Url = await makePayloadUrl({ 'UnlimitedSaving/mod.manifest': '<kcd_mod><info><name>UnlimitedSaving</name></info></kcd_mod>' });

  const urlByDomain = {
    finalfantasy7remake: ff7Url,
    ghostoftsushima: tsushimaUrl,
    gta5: gtaUrl,
    kingdomcomedeliverance2: kcd2Url,
  };
  eng.online.resolveNexusDownloadUrl = async (domain, modId) => ({
    downloadUrl: urlByDomain[domain],
    mirrors: [{ name: 'Local', shortName: 'Local', url: urlByDomain[domain] }],
    fileName: `${domain}_${modId}.zip`,
    version: '1.0',
    modName: `Mod_${domain}`,
    author: 'Tester',
    summary: 'Test',
  });
  eng.online.resolveNexusGame = async () => null;

  // 1. Roman VII + Intergrade suffix -> matches FF7 Remake
  const m1 = await eng.installFromNxmUrl('nxm://finalfantasy7remake/mods/10/files/1');
  assert.equal(m1.gameId, ff7.id);
  assert.equal(fs.readFileSync(path.join(ff7.installPath, 'End/Content/Paks/~mods/CloudOutfit_P.pak'), 'utf8'), 'FF7_PAK');

  // 2. DIRECTOR'S CUT suffix -> matches Ghost of Tsushima
  const m2 = await eng.installFromNxmUrl('nxm://ghostoftsushima/mods/11/files/1');
  assert.equal(m2.gameId, tsushima.id);

  // 3. Chinese-named game matched via KNOWN_GAMES_DB Steam AppID -> matches GTA V
  const m3 = await eng.installFromNxmUrl('nxm://gta5/mods/12/files/1');
  assert.equal(m3.gameId, gta.id);

  // 4. Roman II + KCD2 mod.manifest preserves mod folder under Mods/UnlimitedSaving/mod.manifest
  const m4 = await eng.installFromNxmUrl('nxm://kingdomcomedeliverance2/mods/13/files/1');
  assert.equal(m4.gameId, kcd2.id);
  assert.ok(fs.existsSync(path.join(kcd2.installPath, 'Mods/UnlimitedSaving/mod.manifest')));

  // 5. Unknown domain while Stardew Valley (nexusDomain='stardewvalley') is active MUST refuse rather than contaminate Stardew!
  await assert.rejects(
    eng.installFromNxmUrl('nxm://completelyunknowngame999/mods/14/files/1', stardew.id),
    /未找到对应 Nexus 域名/
  );
});

function buildSyntheticUtoc(version, mountPoint, fileEntries) {
  // fileEntries: Array<{ subDir: string, fileName: string, chunkIdHex: string (24 hex chars = 12 bytes) }>
  const headerSize = 144;
  const header = Buffer.alloc(headerSize);
  Buffer.from('-==--==--==--==-').copy(header, 0);
  header.writeUInt8(version, 16);
  header.writeUInt32LE(headerSize, 20);
  header.writeUInt32LE(fileEntries.length, 24);

  const chunkBuf = Buffer.concat(fileEntries.map((e) => Buffer.from(e.chunkIdHex, 'hex')));
  const offLenBuf = Buffer.alloc(fileEntries.length * 10);

  // Build minimal DirectoryIndex: root dir (idx 0) -> single child dir (idx 1) or files directly
  const fstr = (s) => {
    const b = Buffer.from(s + '\0', 'utf8');
    const len = Buffer.alloc(4);
    len.writeInt32LE(b.length, 0);
    return Buffer.concat([len, b]);
  };
  const strings = [];
  const addStr = (s) => {
    const idx = strings.indexOf(s);
    if (idx >= 0) return idx;
    strings.push(s);
    return strings.length - 1;
  };
  const NONE = 0xffffffff;
  // Group files by subDir (single segment for simplicity)
  const dirNames = [...new Set(fileEntries.map((e) => e.subDir))];
  const dirs = [{ nameIdx: NONE, firstChild: dirNames.length > 0 ? 1 : NONE, nextSibling: NONE, firstFile: NONE }];
  const fileNodes = [];
  dirNames.forEach((dn, i) => {
    const matching = fileEntries.map((e, idx) => ({ e, idx })).filter((x) => x.e.subDir === dn);
    const firstFile = matching.length > 0 ? fileNodes.length : NONE;
    matching.forEach((m, mi) => {
      fileNodes.push({
        nameIdx: addStr(m.e.fileName),
        nextFile: mi + 1 < matching.length ? fileNodes.length + 1 : NONE,
        userData: m.idx,
      });
    });
    dirs.push({
      nameIdx: addStr(dn),
      firstChild: NONE,
      nextSibling: i + 1 < dirNames.length ? i + 2 : NONE,
      firstFile,
    });
  });

  const parts = [fstr(mountPoint)];
  const pushU32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0, 0);
    parts.push(b);
  };
  pushU32(dirs.length);
  for (const d of dirs) {
    pushU32(d.nameIdx);
    pushU32(d.firstChild);
    pushU32(d.nextSibling);
    pushU32(d.firstFile);
  }
  pushU32(fileNodes.length);
  for (const fn of fileNodes) {
    pushU32(fn.nameIdx);
    pushU32(fn.nextFile);
    pushU32(fn.userData);
  }
  pushU32(strings.length);
  for (const s of strings) parts.push(fstr(s));

  return Buffer.concat([header, chunkBuf, offLenBuf, ...parts]);
}

test('Unreal routing handles hybrid UE4SS Lua + LogicMods, auto-creates enabled.txt, and preserves CSM info.json & .sig files', async () => {
  const f = fixture('unreal', 'Pagoda/Content/Paks/~mods');
  fs.mkdirSync(path.join(f.gamePath, 'Pagoda/Binaries/Win64/ue4ss/Mods'), { recursive: true });
  fs.mkdirSync(path.join(f.gamePath, 'Pagoda/Content/Paks/~mods'), { recursive: true });

  // 1. Hybrid archive: UE4SS Lua Mods/ + Blueprint LogicMods/ (like Character Slots Loader)
  await f.install('CharacterSlotsLoader', {
    'Mods/CharacterSlotsLoader/Scripts/main.lua': 'print("CSL loaded")',
    'LogicMods/CharacterSlotsLoader.pak': 'BP_PAK',
  });
  assert.ok(fs.existsSync(path.join(f.gamePath, 'Pagoda/Binaries/Win64/ue4ss/Mods/CharacterSlotsLoader/Scripts/main.lua')));
  assert.ok(fs.existsSync(path.join(f.gamePath, 'Pagoda/Binaries/Win64/ue4ss/Mods/CharacterSlotsLoader/enabled.txt')));
  assert.equal(
    fs.readFileSync(path.join(f.gamePath, 'Pagoda/Content/Paks/LogicMods/CharacterSlotsLoader.pak'), 'utf8'),
    'BP_PAK'
  );

  // 2. Two CSM mods that BOTH contain info.json must stay isolated in separate subfolders under ~mods/
  await f.install('MinaCSM', {
    'Mina_P.pak': 'MINA_PAK',
    'Mina_P.ucas': 'MINA_UCAS',
    'Mina_P.utoc': 'MINA_UTOC',
    'info.json': '{"name":"Mina"}',
  });
  await f.install('OperaCSM', {
    'Opera_P.pak': 'OPERA_PAK',
    'Opera_P.ucas': 'OPERA_UCAS',
    'Opera_P.utoc': 'OPERA_UTOC',
    'info.json': '{"name":"Opera"}',
  });
  assert.equal(
    fs.readFileSync(path.join(f.gamePath, 'Pagoda/Content/Paks/~mods/MinaCSM/info.json'), 'utf8'),
    '{"name":"Mina"}'
  );
  assert.equal(
    fs.readFileSync(path.join(f.gamePath, 'Pagoda/Content/Paks/~mods/OperaCSM/info.json'), 'utf8'),
    '{"name":"Opera"}'
  );

  // 3. Pak + .sig archive must preserve .sig alongside .pak (e.g. Tekken 8 / Lies of P)
  await f.install('SignedSkin', {
    'Skin_P.pak': 'SKIN_PAK',
    'Skin_P.sig': 'SKIN_SIG',
  });
  assert.equal(fs.readFileSync(path.join(f.gamePath, 'Pagoda/Content/Paks/~mods/Skin_P.sig'), 'utf8'), 'SKIN_SIG');
});

test('UE5 preflight auditor detects outdated replacer .utoc, version mismatch, missing IoStore companions, and avoids false positives on additive CSM mods', () => {
  const dir = fs.mkdtempSync(path.join(root, 'ue5-audit-'));
  const paksDir = path.join(dir, 'Pagoda/Content/Paks');
  const modsDir = path.join(paksDir, '~mods');
  fs.mkdirSync(modsDir, { recursive: true });

  // Base game utoc v8 with SK_Charlie.uasset (0dd4...) only — skeleton/physics refactored away
  const baseUtoc = buildSyntheticUtoc(8, '../../../Pagoda/Content/Pagoda/Characters/Player/', [
    { subDir: 'Meshes', fileName: 'SK_Charlie.uasset', chunkIdHex: '0dd4453b44bac87e00000001' },
    { subDir: 'Meshes', fileName: 'SK_Charlie_Body.uasset', chunkIdHex: 'aaaaaaaaaaaaaaaa00000001' },
  ]);
  const basePath = path.join(paksDir, 'Pagoda-Windows.utoc');
  fs.writeFileSync(basePath, baseUtoc);
  fs.writeFileSync(path.join(paksDir, 'Pagoda-Windows.sig'), 'SIG');

  // 1. Outdated Demo replacer mod: matches SK_Charlie, but 3 missing vanilla core assets
  const staleUtoc = buildSyntheticUtoc(8, '../../../Pagoda/Content/Pagoda/Characters/Player/', [
    { subDir: 'Meshes', fileName: 'SK_Charlie.uasset', chunkIdHex: '0dd4453b44bac87e00000001' },
    { subDir: 'Meshes', fileName: 'SK_Charlie_Skeleton.uasset', chunkIdHex: 'f4353be2855a269200000001' },
    { subDir: 'Meshes', fileName: 'SK_Charlie_PhysicsAsset.uasset', chunkIdHex: 'bfc0fd4d29ad278b00000001' },
    { subDir: 'Meshes', fileName: 'PBAP_Charlie.uasset', chunkIdHex: '92d126f1a897f97200000001' },
  ]);
  fs.writeFileSync(path.join(modsDir, 'OldDemo_P.utoc'), staleUtoc);
  fs.writeFileSync(path.join(modsDir, 'OldDemo_P.ucas'), Buffer.alloc(64));
  fs.writeFileSync(path.join(modsDir, 'OldDemo_P.pak'), Buffer.alloc(339));
  const oldTime = new Date('2026-04-09T00:00:00Z');
  fs.utimesSync(path.join(modsDir, 'OldDemo_P.utoc'), oldTime, oldTime);

  // 2. Additive CSM mod (under /Mods/ + info.json): must NOT trigger stale warning!
  const csmUtoc = buildSyntheticUtoc(8, '../../../Pagoda/Content/Mods/Mina/', [
    { subDir: 'Meshes', fileName: 'SK_Mina.uasset', chunkIdHex: '111111111111111100000001' },
    { subDir: 'Meshes', fileName: 'SK_Mina_Skeleton.uasset', chunkIdHex: '222222222222222200000001' },
  ]);
  fs.writeFileSync(path.join(modsDir, 'Mina_P.utoc'), csmUtoc);
  fs.writeFileSync(path.join(modsDir, 'Mina_P.ucas'), Buffer.alloc(64));
  fs.writeFileSync(path.join(modsDir, 'Mina_P.pak'), Buffer.alloc(339));
  fs.writeFileSync(path.join(modsDir, 'Mina_P.sig'), 'SIG');

  // 3. Version mismatch utoc (v6 on v8 game)
  const wrongVerUtoc = buildSyntheticUtoc(6, '../../../Pagoda/Content/Pagoda/Characters/Player/', [
    { subDir: 'Meshes', fileName: 'SK_Charlie.uasset', chunkIdHex: '0dd4453b44bac87e00000001' },
  ]);
  fs.writeFileSync(path.join(modsDir, 'OldEngine_P.utoc'), wrongVerUtoc);
  fs.writeFileSync(path.join(modsDir, 'OldEngine_P.ucas'), Buffer.alloc(64));

  // 4. Incomplete IoStore stub (.pak < 4KB without .utoc/.ucas)
  fs.writeFileSync(path.join(modsDir, 'BrokenStub_P.pak'), Buffer.alloc(300));

  const game = {
    id: 'g1',
    name: 'Dead as Disco',
    engine: 'unreal',
    installPath: dir,
    modSubdir: 'Pagoda/Content/Paks/~mods',
    profiles: [],
  };
  const mods = [
    { id: 'm_stale', name: 'Kamen Rider (Latest Demo Update)', files: ['Pagoda/Content/Paks/~mods/OldDemo_P.utoc'] },
    { id: 'm_csm', name: 'Mina CSM', files: ['Pagoda/Content/Paks/~mods/Mina_P.utoc', 'Pagoda/Content/Paks/~mods/info.json'] },
    { id: 'm_ver', name: 'UE53 Mod', files: ['Pagoda/Content/Paks/~mods/OldEngine_P.utoc'] },
    { id: 'm_stub', name: 'Broken Stub Mod', files: ['Pagoda/Content/Paks/~mods/BrokenStub_P.pak'] },
  ];
  const deployed = [
    { modId: 'm_stale', relativePath: 'Pagoda/Content/Paks/~mods/OldDemo_P.utoc' },
    { modId: 'm_stale', relativePath: 'Pagoda/Content/Paks/~mods/OldDemo_P.pak' },
    { modId: 'm_csm', relativePath: 'Pagoda/Content/Paks/~mods/Mina_P.utoc' },
    { modId: 'm_csm', relativePath: 'Pagoda/Content/Paks/~mods/Mina_P.pak' },
    { modId: 'm_ver', relativePath: 'Pagoda/Content/Paks/~mods/OldEngine_P.utoc' },
    { modId: 'm_stub', relativePath: 'Pagoda/Content/Paks/~mods/BrokenStub_P.pak' },
  ];

  const checks = inspectUnrealPakCompatibility(game, mods, deployed, []);
  assert.ok(checks.some((c) => c.id === 'ue-utoc-stale-m_stale' && c.status === 'warn'), 'Must detect stale Demo replacer');
  assert.equal(checks.some((c) => c.id === 'ue-utoc-stale-m_csm'), false, 'Must NOT false-positive on additive CSM mod');
  assert.ok(checks.some((c) => c.id === 'ue-utoc-ver-m_ver' && c.status === 'fail'), 'Must detect IoStore version mismatch');
  assert.ok(checks.some((c) => c.id === 'ue-iostore-incomplete' && c.status === 'fail'), 'Must detect incomplete IoStore stub');
  assert.ok(checks.some((c) => c.id === 'ue-pak-missing-sig' && c.status === 'warn'), 'Must detect missing .sig on sig-checked game');
});
