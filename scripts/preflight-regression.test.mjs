import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-preflight-test-'));
const require = createRequire(import.meta.url);

function bundle(name) {
  const file = path.join(root, `${path.basename(name)}.test.cjs`);
  buildSync({
    entryPoints: [name],
    outfile: file,
    platform: 'node',
    bundle: true,
    external: ['electron'],
  });
  return require(file);
}

const { inspectModDeploymentRisks, runLaunchPreflight } = bundle(
  'electron/services/crashDiagnostics.ts'
);

after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

function write(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function makeGame(installPath, patch = {}) {
  return {
    id: 'game_test',
    name: 'The Witcher 3: Wild Hunt',
    engine: 'universal',
    installPath,
    modSubdir: 'mods',
    executablePath: 'bin/x64/witcher3.exe',
    coverImage: '',
    deployMethod: 'copy',
    activeProfileId: 'prof_default',
    profiles: [
      {
        id: 'prof_default',
        name: '默认方案',
        description: '',
        enabledModIds: ['mod_1'],
        loadOrder: ['mod_1'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    ...patch,
  };
}

function makeDeployed(installPath) {
  const rels = [
    'mods/modBikiniWardrobe/content/blob0.bundle',
    'mods/说明.txt',
    'mods/modScriptMod/content/scripts/game/player.ws',
    'mods/modNoContent/info.json',
  ];
  return rels.map((rel, i) => ({
    modId: 'mod_1',
    modName: 'fixture',
    relativePath: rel,
    deployedAt: new Date().toISOString(),
    sizeBytes: fs.existsSync(path.join(installPath, rel))
      ? fs.statSync(path.join(installPath, rel)).size
      : 0,
    index: i,
  }));
}

test('Witcher structure checks catch loose files, missing content and scripts', () => {
  const gameDir = path.join(root, 'game-witcher');
  fs.mkdirSync(gameDir, { recursive: true });
  for (const rel of [
    'mods/modBikiniWardrobe/content/blob0.bundle',
    'mods/说明.txt',
    'mods/modScriptMod/content/scripts/game/player.ws',
    'mods/modNoContent/info.json',
  ]) {
    write(gameDir, rel, rel.endsWith('.ws') ? '// script' : 'x');
  }

  const items = inspectModDeploymentRisks(makeGame(gameDir), [], makeDeployed(gameDir));
  const ids = items.map((i) => i.id);
  assert.ok(ids.includes('mods-file-size-ok'), ids.join(','));
  assert.ok(ids.includes('witcher-loose-files-in-mods-root'), ids.join(','));
  assert.ok(ids.includes('witcher-mod-folder-without-content'), ids.join(','));
  assert.ok(ids.includes('witcher-scripts-need-merge'), ids.join(','));
});

test('zero-byte deployed files are reported as fail', () => {
  const gameDir = path.join(root, 'game-zero');
  fs.mkdirSync(gameDir, { recursive: true });
  write(gameDir, 'mods/modEmpty/content/empty.bundle', '');
  const items = inspectModDeploymentRisks(makeGame(gameDir), [], [
    { modId: 'm', modName: 'm', relativePath: 'mods/modEmpty/content/empty.bundle', sizeBytes: 0 },
  ]);
  const zero = items.find((i) => i.id === 'mods-zero-byte-files');
  assert.ok(zero);
  assert.equal(zero.status, 'fail');
});

test('a crash after the last deployment caps the health score', () => {
  const gameDir = path.join(root, 'game-crash');
  fs.mkdirSync(gameDir, { recursive: true });
  write(gameDir, 'mods/modBikiniWardrobe/content/blob0.bundle', 'x'.repeat(64));

  const deployed = [
    {
      modId: 'mod_1',
      modName: 'fixture',
      relativePath: 'mods/modBikiniWardrobe/content/blob0.bundle',
      sizeBytes: 64,
    },
  ];
  const now = Date.now();
  const game = makeGame(gameDir, {
    lastDeployedAt: new Date(now - 60_000).toISOString(),
    lastLaunchAt: new Date(now - 30_000).toISOString(),
    lastCrashAt: new Date(now - 20_000).toISOString(),
    lastCrashCode: '0xC0000005',
  });
  const report = runLaunchPreflight(game, [], deployed, []);
  assert.ok(report.items.some((i) => i.id === 'mods-recent-crash-after-deploy'));
  assert.ok(report.score <= 68, `score=${report.score}`);
});

test('fresh deployment is flagged as not yet launch-verified', () => {
  const gameDir = path.join(root, 'game-fresh');
  fs.mkdirSync(gameDir, { recursive: true });
  write(gameDir, 'mods/modFresh/content/blob0.bundle', 'x'.repeat(32));
  const deployed = [
    {
      modId: 'mod_1',
      modName: 'fixture',
      relativePath: 'mods/modFresh/content/blob0.bundle',
      sizeBytes: 32,
    },
  ];
  const game = makeGame(gameDir, {
    lastDeployedAt: new Date().toISOString(),
    lastLaunchAt: new Date(Date.now() - 3600_000).toISOString(),
  });
  const report = runLaunchPreflight(game, [], deployed, []);
  assert.ok(report.items.some((i) => i.id === 'mods-deploy-untested'));
  assert.ok(report.score < 100);
});
