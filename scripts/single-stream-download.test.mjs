import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-single-stream-test-'));
const require = createRequire(import.meta.url);
const bundlePath = path.join(root, 'chunkedDownloader.test.cjs');
buildSync({
  entryPoints: ['electron/services/chunkedDownloader.ts'],
  outfile: bundlePath,
  platform: 'node',
  bundle: true,
  external: ['electron'],
});
const { downloadFileAccelerated } = require(bundlePath);

const PAYLOAD = Buffer.alloc(1000, 0x42);

let server;
let port;
let mode = 'healthy';

before(async () => {
  server = http.createServer((req, res) => {
    if (mode === 'truncated') {
      // Claim 1000 bytes, cleanly end after 600 bytes (chunked, no content-length)
      res.writeHead(206, { 'Content-Range': 'bytes 0-999/1000', 'Accept-Ranges': 'bytes' });
      res.write(PAYLOAD.subarray(0, 600));
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const end = Math.min(PAYLOAD.length - 1, m && m[2] ? Number(m[2]) : PAYLOAD.length - 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${PAYLOAD.length}`,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
      });
      res.end(PAYLOAD.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'Content-Length': String(PAYLOAD.length) });
    res.end(PAYLOAD);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

after(() => {
  server?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function runSingleStream(dest) {
  return downloadFileAccelerated({
    mirrors: [{ name: 'local', shortName: 'local', url: `http://127.0.0.1:${port}/file.bin` }],
    destPath: dest,
    threads: 1,
    enableMultiThread: false,
    enableCdnRace: false,
  });
}

test('a cleanly-ended truncated stream is rejected, not treated as complete', async () => {
  mode = 'truncated';
  const dest = path.join(root, 'truncated.bin');
  await assert.rejects(() => runSingleStream(dest), /下载不完整|下载失败|连接/);
  assert.equal(fs.existsSync(dest), false);
});

test('healthy single-stream download writes the exact payload', async () => {
  mode = 'healthy';
  const dest = path.join(root, 'healthy.bin');
  const res = await runSingleStream(dest);
  assert.equal(res.totalBytes, PAYLOAD.length);
  const buf = fs.readFileSync(dest);
  assert.equal(buf.length, PAYLOAD.length);
  assert.ok(buf.equals(PAYLOAD));
});

// ---- 截断后升级多线程分片续传 ----
const BIG = Buffer.alloc(600 * 1024);
for (let i = 0; i < BIG.length; i++) BIG[i] = (i * 31 + 7) & 0xff;
let bigMode = false;
let rangeRequests = [];

// 把前面的 server handler 扩展：独立再起一个服务器，避免改动已有用例
let upgradeServer;
let upgradePort;

before(async () => {
  upgradeServer = http.createServer((req, res) => {
    if (!bigMode) {
      res.writeHead(404);
      res.end();
      return;
    }
    const total = BIG.length;
    const range = req.headers.range || '';
    if (!range) {
      // 第一次整文件请求：故意只发 8000 字节就掐断
      res.writeHead(200, { 'Content-Length': String(total) });
      res.write(BIG.subarray(0, 8000));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    if (range === 'bytes=0-65535') {
      // 探测请求：假装不支持 Range（不带 Accept-Ranges，返回 200）
      res.writeHead(200, { 'Content-Length': String(total) });
      res.end(BIG);
      return;
    }
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
    rangeRequests.push({ start, end });
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    });
    res.end(BIG.subarray(start, end + 1));
  });
  await new Promise((resolve) => upgradeServer.listen(0, '127.0.0.1', resolve));
  upgradePort = upgradeServer.address().port;
});

test('truncation after range support is confirmed upgrades to multi-thread segmented resume', async () => {
  bigMode = true;
  rangeRequests = [];
  const dest = path.join(root, 'upgraded.bin');
  const res = await downloadFileAccelerated({
    mirrors: [{ name: 'local', shortName: 'local', url: `http://127.0.0.1:${upgradePort}/big.bin` }],
    destPath: dest,
    threads: 4,
    enableMultiThread: true,
    enableCdnRace: false,
    minSplitSizeBytes: 1000,
  });
  const buf = fs.readFileSync(dest);
  assert.equal(buf.length, BIG.length);
  assert.ok(buf.equals(BIG), '升级多线程续传后的文件内容必须逐字节一致');
  assert.ok(res.resumedBytes > 0, '应复用截断前已下载的前缀字节');
  assert.ok(res.chunksCount > 1, '应切换为多分片下载');
  // 升级后应该出现多个不同偏移的 Range 请求（真正多线程分片）
  const offsets = new Set(rangeRequests.map((r) => r.start));
  assert.ok(offsets.size >= 2, `应发起多个不同起点的分片请求，实际：${JSON.stringify(rangeRequests)}`);
});

after(() => {
  upgradeServer?.close();
});
