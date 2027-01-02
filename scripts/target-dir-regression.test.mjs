import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-target-test-'));
const require = createRequire(import.meta.url);
const out = path.join(root, 'conflicts.test.cjs');
buildSync({
  entryPoints: ['shared/conflicts.ts'],
  outfile: out,
  platform: 'node',
  bundle: true,
  external: ['electron'],
});
const { resolveModFileTargetPath } = require(out);

after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

test('auto routing is used when no override is set', () => {
  const mod = { targetSubdirOverride: null, autoBaseSubdir: '' };
  assert.equal(
    resolveModFileTargetPath(mod, 'mods/modBikiniWardrobe/content/blob0.bundle'),
    'mods/modBikiniWardrobe/content/blob0.bundle'
  );
});

test('choosing the same dir as auto routing does not double-nest', () => {
  // Witcher 3: files already live under mods/; preset "Mods" must not produce Mods/mods/...
  const mod = { targetSubdirOverride: 'Mods', autoBaseSubdir: '' };
  assert.equal(
    resolveModFileTargetPath(mod, 'mods/modBikiniWardrobe/content/blob0.bundle'),
    'mods/modBikiniWardrobe/content/blob0.bundle'
  );
});

test('relocating away from the auto base still works', () => {
  const mod = { targetSubdirOverride: 'BepInEx/patchers', autoBaseSubdir: 'BepInEx/plugins' };
  assert.equal(
    resolveModFileTargetPath(mod, 'BepInEx/plugins/Foo/a.dll'),
    'BepInEx/patchers/Foo/a.dll'
  );
});

test('root override strips the auto base', () => {
  const mod = { targetSubdirOverride: '', autoBaseSubdir: 'mods' };
  assert.equal(resolveModFileTargetPath(mod, 'mods/x/a.bundle'), 'x/a.bundle');
});
