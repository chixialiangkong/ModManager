import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-clear-test-'));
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

const { ModEngine } = bundle('electron/services/modEngine.ts');

after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

function makeTask(id, patch = {}) {
  return {
    id,
    gameId: 'game_demo',
    modName: `Demo ${id}`,
    version: '1.0.0',
    source: 'nexus',
    status: 'error',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 1024,
    createdAt: new Date().toISOString(),
    ...patch,
  };
}

function makeEngine() {
  return new ModEngine(fs.mkdtempSync(path.join(root, 'state-')), false);
}

test('clearDownloadTasks removes only error tasks by default', () => {
  const removed = [];
  const engine = new ModEngine(fs.mkdtempSync(path.join(root, 'state-')), false, {
    onDownloadRemoved: (id) => removed.push(id),
  });
  engine.tasks.set('err-1', makeTask('err-1'));
  engine.tasks.set('err-2', makeTask('err-2'));
  engine.tasks.set('ok-1', makeTask('ok-1', { status: 'completed' }));
  engine.tasks.set('dl-1', makeTask('dl-1', { status: 'downloading' }));
  engine.tasks.set('wait-1', makeTask('wait-1', { status: 'waiting-browser' }));

  const result = engine.clearDownloadTasks({ scope: 'error' });
  assert.equal(result.removedCount, 2);
  assert.deepEqual(result.removedIds.sort(), ['err-1', 'err-2']);
  assert.deepEqual(removed.sort(), ['err-1', 'err-2']);
  assert.equal(engine.getTasks().length, 3);
  assert.ok(engine.getTasks().some((t) => t.id === 'dl-1'));
  assert.ok(engine.getTasks().some((t) => t.id === 'ok-1'));
  assert.ok(engine.getTasks().some((t) => t.id === 'wait-1'));

  // 已完成任务用 finished 清掉，正在下载的仍然保留
  const finished = engine.clearDownloadTasks({ scope: 'finished' });
  assert.equal(finished.removedCount, 1);
  assert.deepEqual(engine.getTasks().map((t) => t.id).sort(), ['dl-1', 'wait-1']);

  // 显式 taskIds 可单条移除
  engine.tasks.set('err-3', makeTask('err-3'));
  const single = engine.clearDownloadTasks({ scope: 'all', taskIds: ['err-3'] });
  assert.deepEqual(single.removedIds, ['err-3']);

  engine.clearDownloadTasks(); // 空队列不报错
});

test('active download task is never cleared', () => {
  const engine = makeEngine();
  engine.tasks.set('dl-1', makeTask('dl-1', { status: 'downloading' }));
  const res = engine.clearDownloadTasks({ scope: 'all', taskIds: ['dl-1'] });
  assert.equal(res.removedCount, 0);
  assert.equal(engine.getTasks().length, 1);
});

test('saving a Nexus API key auto-clears stale missing-key failures', () => {
  const engine = makeEngine();
  engine.tasks.set(
    'missing-key',
    makeTask('missing-key', {
      errorKind: 'missing-nexus-key',
      error: '请先配置 Nexus Personal API Key',
    })
  );
  engine.tasks.set('other-error', makeTask('other-error', { errorKind: 'network' }));

  engine.updateSettings({ nexusApiKey: ['unit', 'test', 'key'].join('-') });

  assert.deepEqual(engine.getTasks().map((t) => t.id), ['other-error']);
});
