import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FsBrowseEntry, FsBrowseResult, FsQuickAccessItem } from '../../shared/types';

const HIDDEN_SYSTEM_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  'config.msi',
  'perflogs',
  'msocache',
]);

function detectWindowsDrives(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const drives: string[] = [];
  for (let code = 67; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(drive)) drives.push(drive);
    } catch {
      // Ignore unavailable drives
    }
  }
  return drives.length > 0 ? drives : ['C:\\'];
}

function parseSteamLibraryFolders(steamRoot: string): string[] {
  const libs = new Set<string>();
  const defaultCommon = path.join(steamRoot, 'steamapps', 'common');
  if (fs.existsSync(defaultCommon)) libs.add(defaultCommon);

  const vdfPath = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
  if (fs.existsSync(vdfPath)) {
    try {
      const content = fs.readFileSync(vdfPath, 'utf-8');
      const regex = /"path"\s+"([^"]+)"/gi;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(content)) !== null) {
        const libRoot = m[1].replace(/\\\\/g, '\\');
        const commonDir = path.join(libRoot, 'steamapps', 'common');
        if (fs.existsSync(commonDir)) libs.add(commonDir);
      }
    } catch {
      // Ignore VDF parse errors
    }
  }
  return Array.from(libs);
}

function buildQuickAccess(drives: string[]): FsQuickAccessItem[] {
  const items: FsQuickAccessItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, targetPath: string, kind: FsQuickAccessItem['kind']) => {
    const norm = targetPath.toLowerCase();
    if (seen.has(norm)) return;
    try {
      if (!fs.existsSync(targetPath)) return;
      seen.add(norm);
      items.push({ label, path: targetPath, kind });
    } catch {
      // ignore
    }
  };

  // Discover real Steam libraries on this machine
  const steamCandidates: string[] = [];
  for (const drive of drives) {
    steamCandidates.push(
      path.join(drive, 'Program Files (x86)', 'Steam'),
      path.join(drive, 'Program Files', 'Steam'),
      path.join(drive, 'Steam'),
      path.join(drive, 'AppGallery', 'Steam'),
      path.join(drive, 'Games', 'Steam'),
      path.join(drive, 'SteamLibrary')
    );
  }
  let steamIdx = 0;
  for (const candidate of steamCandidates) {
    const commonList = parseSteamLibraryFolders(candidate);
    for (const commonDir of commonList) {
      steamIdx++;
      add(steamIdx === 1 ? 'Steam 游戏目录' : `Steam 库 ${steamIdx}`, commonDir, 'steam');
    }
    const directCommon = path.join(candidate, 'steamapps', 'common');
    if (fs.existsSync(directCommon)) {
      if (!seen.has(directCommon.toLowerCase())) {
        steamIdx++;
        add(steamIdx === 1 ? 'Steam 游戏目录' : `Steam 库 ${steamIdx}`, directCommon, 'steam');
      }
    }
  }

  for (const drive of drives) {
    add(`XboxGames (${drive.slice(0, 2)})`, path.join(drive, 'XboxGames'), 'games');
    add(`Epic Games (${drive.slice(0, 2)})`, path.join(drive, 'Program Files', 'Epic Games'), 'games');
    add(`Games (${drive.slice(0, 2)})`, path.join(drive, 'Games'), 'games');
  }

  const home = os.homedir();
  add('桌面', path.join(home, 'Desktop'), 'user');
  add('下载', path.join(home, 'Downloads'), 'user');
  add('文档', path.join(home, 'Documents'), 'user');

  for (const drive of drives) {
    add(`本地磁盘 (${drive.slice(0, 2)})`, drive, 'drive');
  }

  return items;
}

export function browseLocalFs(
  requestedPath?: string,
  extensions?: string[]
): FsBrowseResult {
  const drives = detectWindowsDrives();
  const quickAccess = buildQuickAccess(drives);

  // Explicit drives overview mode
  if (requestedPath === '__DRIVES__') {
    return {
      currentPath: '__DRIVES__',
      parentPath: '',
      entries: drives.map((d) => ({
        name: `本地磁盘 (${d.slice(0, 2)})`,
        path: d,
        isDirectory: true,
      })),
      detectedExes: [],
      quickAccess,
    };
  }

  // Pick a smart initial path if none was provided or requested path doesn't exist
  let targetDir = (requestedPath || '').trim();
  if (targetDir) {
    try {
      const stat = fs.statSync(targetDir);
      if (stat.isFile()) {
        targetDir = path.dirname(targetDir);
      }
    } catch {
      targetDir = '';
    }
  }

  if (!targetDir) {
    const firstSteam = quickAccess.find((q) => q.kind === 'steam');
    targetDir = firstSteam?.path || quickAccess.find((q) => q.kind === 'drive')?.path || os.homedir();
  }

  const normalized = path.resolve(targetDir);
  const parsed = path.parse(normalized);
  const isRoot = normalized.toLowerCase() === parsed.root.toLowerCase();
  const parentPath = isRoot ? '__DRIVES__' : path.dirname(normalized);

  const allowAllFiles = !extensions || extensions.length === 0 || extensions.includes('*');
  const extSet = new Set(
    (extensions ?? []).map((e) => e.toLowerCase().replace(/^\./, ''))
  );

  const dirs: FsBrowseEntry[] = [];
  const files: FsBrowseEntry[] = [];
  const detectedExes: string[] = [];

  try {
    const dirents = fs.readdirSync(normalized, { withFileTypes: true });
    for (const dirent of dirents) {
      const lower = dirent.name.toLowerCase();
      if (dirent.isDirectory()) {
        if (HIDDEN_SYSTEM_DIRS.has(lower) || lower.startsWith('$')) continue;
        dirs.push({
          name: dirent.name,
          path: path.join(normalized, dirent.name),
          isDirectory: true,
        });
      } else if (dirent.isFile()) {
        const ext = path.extname(dirent.name).toLowerCase().replace(/^\./, '');
        if (ext === 'exe' && !/unins|crash|redist|setup|vcredist/i.test(lower)) {
          detectedExes.push(dirent.name);
        }
        if (allowAllFiles || extSet.has(ext)) {
          let sizeBytes: number | undefined;
          try {
            sizeBytes = fs.statSync(path.join(normalized, dirent.name)).size;
          } catch {
            // ignore
          }
          files.push({
            name: dirent.name,
            path: path.join(normalized, dirent.name),
            isDirectory: false,
            sizeBytes,
            ext,
          });
        }
      }
    }
  } catch {
    // Permission denied on protected system dir — return empty list cleanly
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' }));

  return {
    currentPath: normalized,
    parentPath,
    entries: [...dirs, ...files],
    detectedExes: detectedExes.slice(0, 6),
    quickAccess,
  };
}
