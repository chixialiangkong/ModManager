import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DeployMethod, DeployedFileRecord } from '../../shared/types';

export function checkRelative(value: string, allowEmpty = false): void {
  if (allowEmpty && !value) return;
  const parts = value.replace(/\\/g, '/').split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[<>:"|?*\x00-\x1f]|[. ]$/.test(p) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p))) {
    throw new Error(`无效的相对路径：${value}`);
  }
}

export function checkSavePath(value: string): void {
  if (/(^|[\\/])(savegames?|saves|savedata|save data|saved games|save[-_ ]?backups?)([\\/]|$)|\.(sav|save|ess|fos|sl2|co2|sgm|fch)$/i.test(value)) {
    throw new Error(`检测到存档路径，已停止自动安装或还原：${value}`);
  }
}

// Follow no directory junctions below the selected root. A managed link may be
// unlinked at the leaf, but must never be opened for an in-place write.
export function inside(root: string, rel: string, allowLeafLink = false): string {
  checkRelative(rel);
  const parts = rel.split(/[\\/]/);
  let cur = root;
  for (const [index, part] of parts.entries()) {
    cur = path.join(cur, part);
    const info = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!info) continue;
    if (info.isSymbolicLink() && !(allowLeafLink && index === parts.length - 1)) {
      throw new Error(`目标路径包含链接或联接点：${cur}`);
    }
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`目标上级不是目录：${cur}`);
  }
  return cur;
}

export function checkPluginFile(file: string, target: string): void {
  if (!/^bepinex[\\/](plugins|patchers)[\\/].*\.dll$/i.test(target)) return;
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(64);
    if (fs.readSync(fd, header, 0, 64, 0) === 64 && header.readUInt16LE(0) === 0x5a4d) {
      const offset = header.readUInt32LE(60);
      const sig = Buffer.alloc(4);
      if (offset >= 64 && fs.readSync(fd, sig, 0, 4, offset) === 4 && sig.readUInt32LE(0) === 0x4550) return;
    }
    throw new Error(`无效的 Windows 插件文件：${target}。演示占位文件不能用于真实游戏。`);
  } finally { fs.closeSync(fd); }
}

export interface DeploymentRoots { game: string; backups: string }
export interface PlanFile { src: string; rel: string; modId: string }

function digest(file: string): string {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

// Old releases stored only relative targets. Require positive evidence before
// associating an old journal with a directory selected in a newer release.
export function matchesLegacyFile(root: string, rec: DeployedFileRecord, source: string): boolean {
  if (!root || !fs.existsSync(root) || !fs.existsSync(source)) return false;
  const dest = inside(root, rec.relativePath, rec.method === 'symlink');
  const file = fs.statSync(dest, { throwIfNoEntry: false });
  const stage = fs.statSync(source);
  if (!file?.isFile() || !stage.isFile() || file.size !== stage.size) return false;
  if (file.ino && file.ino === stage.ino && file.dev === stage.dev) return true;
  return digest(dest) === digest(source);
}

// All vanilla backups are complete before the caller persists the recovery journal.
export function prepareDeployment(roots: DeploymentRoots, files: PlanFile[], method: DeployMethod): DeployedFileRecord[] {
  return files.map(({ src, rel, modId }) => {
    const dest = inside(roots.game, rel);
    const original = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (original) {
      if (!original.isFile()) throw new Error(`部署目标不是文件：${dest}`);
      const backup = inside(roots.backups, rel);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(dest, backup, fs.constants.COPYFILE_EXCL);
    }
    return { relativePath: rel, modId, method, linkSource: method === 'symlink' ? src : undefined, deployedHash: digest(src), hadOriginalBackup: Boolean(original) };
  });
}

export function applyFile(roots: DeploymentRoots, file: PlanFile, record: DeployedFileRecord): void {
  const dest = inside(roots.game, file.rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) fs.unlinkSync(dest);
  if (record.method === 'symlink') {
    try { fs.symlinkSync(file.src, dest, 'file'); return; } catch { record.method = 'hardlink'; }
  }
  if (record.method === 'hardlink') {
    try { fs.linkSync(file.src, dest); return; } catch { record.method = 'copy'; }
  }
  fs.copyFileSync(file.src, dest, fs.constants.COPYFILE_EXCL);
}

export function restoreFiles(roots: DeploymentRoots, records: DeployedFileRecord[], recoveryRoot: string) {
  if (records.length && !fs.statSync(roots.game, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('部署目录不可用，请重新连接原游戏目录后再还原。');
  }
  for (const dir of [roots.game, roots.backups]) {
    if (records.length && fs.existsSync(dir) && fs.realpathSync(dir).toLowerCase() !== path.resolve(dir).toLowerCase()) {
      throw new Error(`还原目录指向其他位置，已保留清单：${dir}`);
    }
  }
  const entries = records.map(rec => {
    checkSavePath(rec.relativePath);
    const dest = inside(roots.game, rec.relativePath, rec.method === 'symlink');
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (stat && !stat.isFile() && !stat.isSymbolicLink()) throw new Error(`目标不是文件：${dest}`);
    const backup = rec.hadOriginalBackup ? inside(roots.backups, rec.relativePath) : undefined;
    if (backup && !fs.statSync(backup, { throwIfNoEntry: false })?.isFile()) throw new Error(`原版备份缺失：${backup}`);
    // Preserve local edits (including unknown formats and pre-journal installations).
    let recovered = false;
    const readable = stat?.isFile() || (stat?.isSymbolicLink() && rec.linkSource &&
      path.resolve(fs.readlinkSync(dest)).toLowerCase() === path.resolve(rec.linkSource).toLowerCase() && fs.existsSync(dest));
    if (readable && (!rec.deployedHash || digest(dest) !== rec.deployedHash)) {
      const copy = inside(recoveryRoot, rec.relativePath);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.copyFileSync(dest, copy, fs.constants.COPYFILE_EXCL);
      recovered = true;
    }
    return { dest, backup, recovered };
  });
  let removedCount = 0, restoredCount = 0;
  for (const { dest, backup } of entries) {
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) { fs.unlinkSync(dest); removedCount++; }
    if (backup) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(backup, dest, fs.constants.COPYFILE_EXCL);
      restoredCount++;
    }
  }
  return { removedCount, restoredCount, recovered: entries.some(e => e.recovered) };
}
