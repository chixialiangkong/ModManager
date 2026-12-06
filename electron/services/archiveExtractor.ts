import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import AdmZip from 'adm-zip';

export type ArchiveKind = 'zip' | '7z' | 'rar' | 'tar' | 'unknown';

/**
 * Inspect first 8 magic bytes of a file to reliably detect archive format
 * even when a remote CDN omitted or mismatched the file extension.
 */
export function detectArchiveKind(filePath: string): ArchiveKind {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);

    if (bytesRead >= 6) {
      // 7z: 37 7A BC AF 27 1C
      if (
        buf[0] === 0x37 &&
        buf[1] === 0x7a &&
        buf[2] === 0xbc &&
        buf[3] === 0xaf &&
        buf[4] === 0x27 &&
        buf[5] === 0x1c
      ) {
        return '7z';
      }
      // RAR4 / RAR5: 52 61 72 21 1A 07
      if (
        buf[0] === 0x52 &&
        buf[1] === 0x61 &&
        buf[2] === 0x72 &&
        buf[3] === 0x21 &&
        buf[4] === 0x1a &&
        buf[5] === 0x07
      ) {
        return 'rar';
      }
    }
    if (bytesRead >= 4) {
      // ZIP: PK\x03\x04 or PK\x05\x06 or PK\x07\x08
      if (
        buf[0] === 0x50 &&
        buf[1] === 0x4b &&
        (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
      ) {
        return 'zip';
      }
      // GZIP: 1F 8B
      if (buf[0] === 0x1f && buf[1] === 0x8b) {
        return 'tar';
      }
    }
  } catch {
    // fallback to extension check below
  }

  const lower = filePath.toLowerCase();
  if (lower.endsWith('.7z')) return '7z';
  if (lower.endsWith('.rar')) return 'rar';
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar.xz')) {
    return 'tar';
  }
  return 'unknown';
}

export function isSupportedArchivePath(filePath: string): boolean {
  return detectArchiveKind(filePath) !== 'unknown';
}

function findBundled7za(): string | null {
  const candidates: string[] = [];
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) {
    candidates.push(path.join(resPath, 'tools', '7za.exe'));
  }
  candidates.push(
    path.resolve(process.cwd(), 'build', 'tools', '7za.exe'),
    path.resolve(__dirname, '..', 'build', 'tools', '7za.exe'),
    path.resolve(__dirname, '..', '..', 'build', 'tools', '7za.exe')
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function findSystemArchiveTools(): { sevenZip?: string; unrar?: string; bandizip?: string } {
  const findFirst = (paths: string[]) => paths.find((p) => fs.existsSync(p));
  return {
    sevenZip: findFirst([
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe',
    ]),
    unrar: findFirst([
      'C:\\Program Files\\WinRAR\\UnRAR.exe',
      'C:\\Program Files (x86)\\WinRAR\\UnRAR.exe',
    ]),
    bandizip: findFirst([
      'C:\\Program Files\\Bandizip\\bz.exe',
      'C:\\Program Files (x86)\\Bandizip\\bz.exe',
    ]),
  };
}

function runTool(exe: string, args: string[], timeoutMs = 180_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      args,
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
      (err, _stdout, stderr) => {
        if (err) {
          const detail = (stderr || err.message || '').trim().slice(0, 260);
          reject(new Error(detail || `${path.basename(exe)} 解压失败`));
          return;
        }
        resolve();
      }
    );
  });
}

function sanitizeExtractedTree(destDir: string): void {
  const macosx = path.join(destDir, '__MACOSX');
  if (fs.existsSync(macosx)) {
    fs.rmSync(macosx, { recursive: true, force: true });
  }
}

function extractWithAdmZip(zipPath: string, destDir: string): void {
  const AdmZipCtor =
    (AdmZip as unknown as { default?: typeof AdmZip }).default ?? AdmZip;
  const zip = new AdmZipCtor(zipPath);
  const resolvedDest = path.resolve(destDir);
  fs.mkdirSync(resolvedDest, { recursive: true });

  for (const entry of zip.getEntries()) {
    const entryName = entry.entryName.replace(/\\/g, '/');
    if (!entryName || entryName.startsWith('__MACOSX/')) continue;
    const targetPath = path.resolve(resolvedDest, entryName);
    if (!targetPath.startsWith(resolvedDest + path.sep) && targetPath !== resolvedDest) {
      continue;
    }
    if (entry.isDirectory) {
      fs.mkdirSync(targetPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, entry.getData());
    }
  }
}

/**
 * Streaming zero-idle-RAM native archive extractor supporting .zip, .7z, .rar (incl. RAR5), and .tar*.
 *
 * Strategy:
 * - .7z / .zip / .tar: uses bundled 830KB C++ `7za.exe` first (streams directly to disk,
 *   supports multi-GB archives with ~20MB peak RAM, releases 100% RAM immediately on process exit).
 * - .rar / fallback: uses Windows 11 built-in `tar.exe` (bsdtar/libarchive supports RAR5 + 7z + ZIP),
 *   then auto-detected system 7-Zip / WinRAR / Bandizip, and finally AdmZip for small ZIPs.
 */
export async function extractArchiveStreaming(
  archivePath: string,
  destDir: string
): Promise<{ kind: ArchiveKind; engine: string }> {
  const kind = detectArchiveKind(archivePath);
  const resolvedDest = path.resolve(destDir);
  fs.mkdirSync(resolvedDest, { recursive: true });

  const bundled7za = findBundled7za();
  const sysTools = findSystemArchiveTools();
  const errors: string[] = [];

  const clearDest = () => {
    try {
      for (const entry of fs.readdirSync(resolvedDest)) {
        fs.rmSync(path.join(resolvedDest, entry), { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  };

  // 1. Prefer bundled 7za.exe for .7z / .zip / .tar (works identically on Win10 & Win11!)
  if ((kind === '7z' || kind === 'zip' || kind === 'tar') && bundled7za) {
    try {
      await runTool(bundled7za, ['x', '-y', '-bd', `-o${resolvedDest}`, archivePath]);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: '7za (流式原生)' };
    } catch (err) {
      errors.push(`7za: ${err instanceof Error ? err.message : String(err)}`);
      clearDest();
    }
  }

  // 2. For .rar (and fallback for .7z / .zip / .tar), try Windows built-in bsdtar (libarchive supports RAR5/7z/ZIP!)
  if (kind === 'rar' || kind === '7z' || kind === 'zip' || kind === 'tar') {
    try {
      await runTool('tar.exe', ['-xf', archivePath, '-C', resolvedDest]);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: 'Windows tar (libarchive 流式)' };
    } catch (err) {
      errors.push(`tar: ${err instanceof Error ? err.message : String(err)}`);
      clearDest();
    }
  }

  // 3. System installed 7-Zip / WinRAR / Bandizip fallback (especially useful for RAR on Windows 10)
  if (sysTools.sevenZip) {
    try {
      await runTool(sysTools.sevenZip, ['x', '-y', '-bd', `-o${resolvedDest}`, archivePath]);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: '7-Zip' };
    } catch (err) {
      errors.push(`7z: ${err instanceof Error ? err.message : String(err)}`);
      clearDest();
    }
  }

  if (kind === 'rar' && sysTools.unrar) {
    try {
      await runTool(sysTools.unrar, ['x', '-y', '-o+', archivePath, `${resolvedDest}${path.sep}`]);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: 'WinRAR UnRAR' };
    } catch (err) {
      errors.push(`UnRAR: ${err instanceof Error ? err.message : String(err)}`);
      clearDest();
    }
  }

  if (sysTools.bandizip) {
    try {
      await runTool(sysTools.bandizip, ['x', '-y', `-o:${resolvedDest}`, archivePath]);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: 'Bandizip' };
    } catch (err) {
      errors.push(`Bandizip: ${err instanceof Error ? err.message : String(err)}`);
      clearDest();
    }
  }

  // 4. Last-resort AdmZip fallback for standard small ZIPs
  if (kind === 'zip') {
    try {
      extractWithAdmZip(archivePath, resolvedDest);
      sanitizeExtractedTree(resolvedDest);
      return { kind, engine: 'AdmZip' };
    } catch (err) {
      errors.push(`AdmZip: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const hint =
    kind === 'rar'
      ? '若在旧版 Windows 10 上无法解压 RAR，建议安装 7-Zip / WinRAR 或手动解压后拖入文件夹。'
      : '请检查压缩包是否完整或未加密。';
  throw new Error(
    `解压 ${kind.toUpperCase()} 压缩包失败（${errors[0] || '未知错误'}）。${hint}`
  );
}
