import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'star-desc-test-'));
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

const {
  isDescriptionFileName,
  decodeTextBuffer,
  sanitizeDescription,
  summarizeDescription,
  readModDescriptionFromDir,
} = bundle('electron/services/modDescription.ts');

after(() => {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
});

test('isDescriptionFileName recognizes Chinese readme variants', () => {
  for (const name of [
    '说明.txt',
    '说明.TXT',
    '简介.md',
    '使用说明.txt',
    '安装说明.txt',
    'mod说明.txt',
    'README.md',
    'readme_zh.txt',
    'Read Me.txt',
    'description.txt',
    'About.md',
  ]) {
    assert.equal(isDescriptionFileName(name), true, name);
  }
  for (const name of ['manifest.json', 'icon.png', 'content.bundle', '说明.doc', 'guide.pdf']) {
    assert.equal(isDescriptionFileName(name), false, name);
  }
});

test('decodeTextBuffer sniffs UTF-8 BOM, UTF-16 and GBK', () => {
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('说明：测试', 'utf8')]);
  assert.equal(decodeTextBuffer(bom), '说明：测试');

  const utf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('中文说明', 'utf16le'),
  ]);
  assert.equal(decodeTextBuffer(utf16), '中文说明');

  // GBK: "说明:" = CB B5 C3 F7 3A
  const gbk = Buffer.from([0xcb, 0xb5, 0xc3, 0xf7, 0x3a, 0x20, 0x41]);
  assert.equal(decodeTextBuffer(gbk), '说明: A');
});

test('sanitizeDescription normalizes line endings and drops HTML noise', () => {
  const out = sanitizeDescription('<p>第一段</p><br><p>第二段</p>\r\n\r\n\r\n尾注');
  assert.equal(out, '第一段\n\n第二段\n\n尾注');
  assert.ok(!out.includes('<p>'));
});

test('readModDescriptionFromDir prefers root README over nested notes', () => {
  const dir = fs.mkdtempSync(path.join(root, 'mod-'));
  fs.writeFileSync(path.join(dir, 'README.md'), '# 标题\n\n这是根目录说明。', 'utf8');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', '说明.txt'), '子目录说明', 'utf8');
  const hit = readModDescriptionFromDir(dir);
  assert.ok(hit);
  assert.equal(hit.file, 'README.md');
  assert.match(hit.text, /根目录说明/);
});

test('readModDescriptionFromDir reads GBK 说明.txt inside a single mod folder', () => {
  const dir = fs.mkdtempSync(path.join(root, 'mod-'));
  const modDir = path.join(dir, 'modBikiniWardrobe');
  fs.mkdirSync(modDir);
  // "说明" GBK bytes + newline + ascii body
  fs.writeFileSync(
    path.join(modDir, '说明.txt'),
    Buffer.concat([Buffer.from([0xcb, 0xb5, 0xc3, 0xf7]), Buffer.from('\nbody text', 'utf8')])
  );
  const hit = readModDescriptionFromDir(dir);
  assert.ok(hit);
  assert.equal(hit.file, 'modBikiniWardrobe/说明.txt');
  assert.ok(hit.text.startsWith('说明'));
});

test('readModDescriptionFromDir ignores skipped dirs and oversized files', () => {
  const dir = fs.mkdtempSync(path.join(root, 'mod-'));
  fs.mkdirSync(path.join(dir, 'content'));
  fs.writeFileSync(path.join(dir, 'content', 'readme.txt'), '不该被当成说明', 'utf8');
  assert.equal(readModDescriptionFromDir(dir), null);

  const dir2 = fs.mkdtempSync(path.join(root, 'mod-'));
  fs.writeFileSync(path.join(dir2, '说明.txt'), 'x'.repeat(600 * 1024), 'utf8');
  assert.equal(readModDescriptionFromDir(dir2), null);
});

test('summarizeDescription keeps only the "what it does" section', () => {
  const raw = [
    '巫师3：狂猎 重制版 - 比基尼 + 乳摇模组 (v1.3)',
    '',
    '【干什么的】',
    '把游戏里的成年女性角色换成「胸罩 + 丁字裤 + 裸腿」，体型统一为标准女性体型。',
    '',
    '【怎么装】',
    '用 mod 管理器导入本 zip',
    '',
    '【怎么卸】',
    '删除 mods\\modBikiniWardrobe 文件夹即可',
    '',
    '【和上一版比改了什么】',
    '移除乳摇',
  ].join('\n');
  const out = summarizeDescription(raw);
  assert.equal(out, '把游戏里的成年女性角色换成「胸罩 + 丁字裤 + 裸腿」，体型统一为标准女性体型。');
  assert.ok(!out.includes('怎么装'));
  assert.ok(!out.includes('怎么卸'));
});

test('summarizeDescription falls back to text before the install section', () => {
  const raw = [
    'Cool Mod',
    'Adds a new sword to the game.',
    '',
    '## Installation',
    'Drop into mods folder.',
  ].join('\n');
  const out = summarizeDescription(raw);
  assert.ok(out.includes('Adds a new sword'));
  assert.ok(!out.includes('Installation'));
  assert.ok(!out.includes('Drop into'));
});

test('summarizeDescription caps plain long text', () => {
  const out = summarizeDescription('这是一段很长的说明。'.repeat(200));
  assert.ok(out.length <= 601, String(out.length));
  assert.ok(out.endsWith('…'));
});

test('summarizeDescription keeps numbered lists inside the purpose section', () => {
  const raw = [
    '【干什么的】',
    '1. 把游戏里所有女性角色服装替换成比基尼',
    '2. 统一为标准女性体型',
    '',
    '【怎么装】',
    '解压进 mods',
  ].join(String.fromCharCode(10));
  const out = summarizeDescription(raw);
  assert.ok(out.includes('替换成比基尼'));
  assert.ok(out.includes('统一为标准女性体型'));
  assert.ok(!out.includes('怎么装'));
});

test('summarizeDescription cuts at a colon-style install heading', () => {
  const raw = [
    '这是一段没有小标题的说明，讲的是这个 mod 会替换角色服装。',
    '',
    '安装方法：',
    '解压到 mods',
  ].join(String.fromCharCode(10));
  const out = summarizeDescription(raw);
  assert.ok(out.includes('替换角色服装'));
  assert.ok(!out.includes('安装方法'));
  assert.ok(!out.includes('解压到 mods'));
});

test('isDescriptionFileName does not match unrelated ascii prefixes', () => {
  assert.equal(isDescriptionFileName('aboutus.txt'), false);
  assert.equal(isDescriptionFileName('about_us.txt'), true);
  assert.equal(isDescriptionFileName('说明文档.txt'), true);
});
