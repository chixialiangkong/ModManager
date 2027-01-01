import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-version-test-'));
const require = createRequire(import.meta.url);
const out = path.join(root, 'version.test.cjs');
buildSync({
  entryPoints: ['shared/version.ts'],
  outfile: out,
  platform: 'node',
  bundle: true,
});
const { compareVersions } = require(out);

after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

test('compareVersions handles v-prefix and numeric ordering', () => {
  assert.ok(compareVersions('1.2.0', '1.1.9') > 0);
  assert.ok(compareVersions('v1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('v1.1.0', '1.1.0'), 0);
  assert.ok(compareVersions('1.1.0', '1.1.1') < 0);
  assert.ok(compareVersions('2.0', '1.99.99') > 0);
});

test('Atom fallback skips prerelease tags', () => {
  const stub = path.join(root, 'electron-stub.cjs');
  fs.writeFileSync(stub, 'module.exports = { shell: { openPath: async () => "" } };');
  const updaterOut = path.join(root, 'appUpdater.test.cjs');
  buildSync({
    entryPoints: ['electron/services/appUpdater.ts'],
    outfile: updaterOut,
    platform: 'node',
    bundle: true,
    alias: { electron: stub },
  });
  const { AppUpdater } = require(updaterOut);
  const updater = new AppUpdater({
    userDataDir: fs.mkdtempSync(path.join(root, 'upd-')),
    currentVersion: '1.0.0',
  });
  const entry = (tag) =>
    `<entry><link rel="alternate" href="https://github.com/x/y/releases/tag/${tag}"/><title>${tag}</title><updated>2026-01-01T00:00:00Z</updated><content type="html">notes</content></entry>`;
  const xml = `<feed>${entry('v1.2.0-beta.1')}${entry('v1.1.0')}</feed>`;
  const base = {
    currentVersion: '1.0.0', latestVersion: '', hasUpdate: false, tagName: '', releaseName: '',
    releaseNotes: '', publishedAt: '', htmlUrl: '', repo: 'x/y', checkedAt: '',
  };
  const info = updater.buildFromAtom(xml, base, 'x/y');
  assert.ok(info);
  assert.equal(info.latestVersion, '1.1.0');
  assert.equal(info.tagName, 'v1.1.0');
});

test('hasWindowsExeHeader rejects HTML error pages', () => {
  const stub = path.join(root, 'electron-stub2.cjs');
  fs.writeFileSync(stub, 'module.exports = { shell: { openPath: async () => "" } };');
  const updaterOut = path.join(root, 'appUpdater2.test.cjs');
  buildSync({
    entryPoints: ['electron/services/appUpdater.ts'],
    outfile: updaterOut,
    platform: 'node',
    bundle: true,
    alias: { electron: stub },
  });
  const { hasWindowsExeHeader } = require(updaterOut);
  const ok = path.join(root, 'ok.exe');
  fs.writeFileSync(ok, Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
  const bad = path.join(root, 'bad.exe');
  fs.writeFileSync(bad, '<html>502 bad gateway</html>');
  assert.equal(hasWindowsExeHeader(ok), true);
  assert.equal(hasWindowsExeHeader(bad), false);
});
