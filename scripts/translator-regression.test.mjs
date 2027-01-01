import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-translator-test-'));
const require = createRequire(import.meta.url);
const bundlePath = path.join(root, 'translator.test.cjs');
buildSync({
  entryPoints: ['electron/services/translator.ts'],
  outfile: bundlePath,
  platform: 'node',
  bundle: true,
  external: ['electron'],
});
const { TranslatorService } = require(bundlePath);

const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

function jsonResponse(obj) {
  return new Response(JSON.stringify(obj), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** 挂起直到被 abort，用来模拟被墙/超时的翻译源 */
function hangUntilAbort(init) {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    const timer = setTimeout(() => reject(new Error('timeout')), 5000);
    timer.unref?.();
  });
}

test('优先使用国内直连的 Edge 翻译，不触碰需要翻墙的 Google', async () => {
  let googleCalls = 0;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('edge.microsoft.com/translate/translatetext')) {
      const texts = JSON.parse(init.body);
      return jsonResponse(texts.map((t) => ({ translations: [{ text: `E:${t}` }] })));
    }
    if (url.includes('transmart.qq.com')) return hangUntilAbort(init);
    if (url.includes('clients5.google.com')) {
      googleCalls++;
      return jsonResponse(['G:should-not-be-used']);
    }
    return new Response('nope', { status: 500 });
  };

  const svc = new TranslatorService(fs.mkdtempSync(path.join(root, 'svc-')));
  const t0 = Date.now();
  const res = await svc.translateTexts(['Hello world'], 'zh-CN');
  const ms = Date.now() - t0;
  assert.equal(res['Hello world'], 'E:Hello world');
  assert.equal(googleCalls, 0, 'Google 不应被调用');
  assert.ok(ms < 2000, `应快速返回（${ms}ms）`);
});

test('国内源都失败时才回退到 Google', async () => {
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    if (url.includes('clients5.google.com')) return jsonResponse(['G:Hello world']);
    if (url.includes('edge.microsoft.com')) return new Response('err', { status: 500 });
    if (url.includes('transmart.qq.com')) return new Response('err', { status: 500 });
    return new Response('nope', { status: 500 });
  };

  const svc = new TranslatorService(fs.mkdtempSync(path.join(root, 'svc-')));
  const res = await svc.translateTexts(['Hello world'], 'zh-CN');
  assert.equal(res['Hello world'], 'G:Hello world');
  assert.ok(calls.some((u) => u.includes('clients5.google.com')));
});

test('中文 → 英文方向不调用 Edge（该接口不支持），优先 TranSmart 再 Google', async () => {
  let edgeCalled = 0;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('edge.microsoft.com')) {
      edgeCalled++;
      return new Response('err', { status: 500 });
    }
    if (url.includes('transmart.qq.com')) return new Response('err', { status: 500 });
    if (url.includes('clients5.google.com')) {
      const texts = new URLSearchParams(init.body).getAll('q');
      return jsonResponse(texts.map((t) => [`G:${t}`]));
    }
    return new Response('nope', { status: 500 });
  };

  const svc = new TranslatorService(fs.mkdtempSync(path.join(root, 'svc-')));
  const res = await svc.translateTexts(['中文说明'], 'en');
  assert.equal(res['中文说明'], 'G:中文说明');
  assert.equal(edgeCalled, 0);
});

test('全部失败时回退到 MyMemory', async () => {
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('mymemory.translated.net')) {
      return jsonResponse({
        responseStatus: 200,
        responseData: { translatedText: '你好世界' },
      });
    }
    return new Response('nope', { status: 500 });
  };

  const svc = new TranslatorService(fs.mkdtempSync(path.join(root, 'svc-')));
  const res = await svc.translateTexts(['Hello world'], 'zh-CN');
  assert.equal(res['Hello world'], '你好世界');
});

test('caches translations so repeated calls skip the network', async () => {
  let fetchCount = 0;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchCount++;
    if (url.includes('edge.microsoft.com/translate/translatetext')) {
      const texts = JSON.parse(init.body);
      return jsonResponse(texts.map((t) => ({ translations: [{ text: `缓存:${t}` }] })));
    }
    return new Response('nope', { status: 500 });
  };

  const svc = new TranslatorService(fs.mkdtempSync(path.join(root, 'svc-')));
  const first = await svc.translateTexts(['Cache me'], 'zh-CN');
  assert.equal(first['Cache me'], '缓存:Cache me');
  const afterFirst = fetchCount;
  const second = await svc.translateTexts(['Cache me'], 'zh-CN');
  assert.equal(second['Cache me'], '缓存:Cache me');
  assert.equal(fetchCount, afterFirst, 'second call should be served from cache');
});
