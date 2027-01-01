import type {
  ConflictEntry,
  DependencyIssue,
  GameProfile,
  InstalledMod,
} from './types';

export function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
}

export function cleanSubdir(subdir: string): string {
  return subdir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * Resolves the final deployment relative path (relative to game install root)
 * for a given staged file inside a mod, taking per-mod targetSubdirOverride into account.
 */
export function resolveModFileTargetPath(mod: InstalledMod, stagedRelFile: string): string {
  const cleanFile = stagedRelFile.replace(/\\/g, '/').replace(/^\/+/, '');
  if (mod.targetSubdirOverride === undefined || mod.targetSubdirOverride === null) {
    return cleanFile;
  }

  // Strip autoBaseSubdir prefix if present so relocating from e.g. "BepInEx/plugins/Foo/a.dll"
  // to "BepInEx/patchers" produces "BepInEx/patchers/Foo/a.dll" cleanly
  let inner = cleanFile;
  const base = cleanSubdir(mod.autoBaseSubdir || '');
  if (base) {
    const prefix = `${base.toLowerCase()}/`;
    if (inner.toLowerCase().startsWith(prefix)) {
      inner = inner.slice(prefix.length);
    }
  }

  const override = cleanSubdir(mod.targetSubdirOverride);
  if (!override) return inner;
  // 文件已经位于该目录下时不要重复嵌套（例如 Witcher 3 的 mods/xxx 再指定 "Mods" 会变成 Mods/mods/xxx）
  const overridePrefix = `${override.toLowerCase()}/`;
  if (inner.toLowerCase().startsWith(overridePrefix)) {
    return inner;
  }
  return `${override}/${inner}`;
}

/**
 * Semantic / dotted version comparison: returns > 0 if latest > current.
 */
export function compareVersions(latest: string, current: string): number {
  const parse = (v: string | undefined | null) =>
    String(v ?? '')
      .replace(/^v/i, '')
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((n) => Number(n));

  const a = parse(latest);
  const b = parse(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const na = a[i] ?? 0;
    const nb = b[i] ?? 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

/**
 * Computes file-level conflicts among enabled mods in a profile.
 * Load order array is ordered lowest priority -> highest priority (last wins).
 */
export function computeConflicts(
  mods: InstalledMod[],
  profile: GameProfile | undefined
): ConflictEntry[] {
  if (!profile) return [];

  const enabledSet = new Set(profile.enabledModIds);
  const modMap = new Map<string, InstalledMod>();
  for (const mod of mods) {
    modMap.set(mod.id, mod);
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of profile.loadOrder) {
    if (enabledSet.has(id) && modMap.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const id of profile.enabledModIds) {
    if (modMap.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }

  const pathOwners = new Map<string, { displayPath: string; modIds: string[] }>();

  for (const modId of orderedIds) {
    const mod = modMap.get(modId);
    if (!mod) continue;
    for (const file of mod.files) {
      const targetPath = resolveModFileTargetPath(mod, file);
      const key = normalizeRelPath(targetPath);
      if (!key) continue;
      const base = key.split('/').pop() ?? '';
      if (
        base === 'readme.md' ||
        base === 'manifest.json' ||
        base === 'icon.png' ||
        base === 'changelog.md' ||
        base === 'license' ||
        base === 'license.txt'
      ) {
        continue;
      }
      const existing = pathOwners.get(key);
      if (existing) {
        if (!existing.modIds.includes(modId)) {
          existing.modIds.push(modId);
        }
      } else {
        pathOwners.set(key, {
          displayPath: targetPath,
          modIds: [modId],
        });
      }
    }
  }

  const conflicts: ConflictEntry[] = [];
  for (const { displayPath, modIds } of pathOwners.values()) {
    if (modIds.length > 1) {
      conflicts.push({
        filePath: displayPath,
        modIds,
        winnerModId: modIds[modIds.length - 1],
      });
    }
  }

  return conflicts.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

/**
 * Scans enabled mods for missing or disabled dependencies (Thunderstore / manifest format: Author-Name-Version).
 */
export function computeDependencyIssues(
  mods: InstalledMod[],
  profile: GameProfile | undefined
): DependencyIssue[] {
  if (!profile) return [];
  const enabledSet = new Set(profile.enabledModIds);

  // Index installed mods by normalized fullName & name, preferring enabled & newer versions
  const installedByKey = new Map<string, InstalledMod>();
  const registerBest = (key: string, candidate: InstalledMod) => {
    const prev = installedByKey.get(key);
    if (!prev) {
      installedByKey.set(key, candidate);
      return;
    }
    const prevEnabled = enabledSet.has(prev.id);
    const candEnabled = enabledSet.has(candidate.id);
    const verDiff = compareVersions(candidate.version, prev.version);
    if ((candEnabled && !prevEnabled) || (candEnabled === prevEnabled && verDiff > 0)) {
      installedByKey.set(key, candidate);
    }
  };
  for (const m of mods) {
    if (m.fullName) registerBest(m.fullName.toLowerCase(), m);
    registerBest(m.name.toLowerCase(), m);
    registerBest(m.name.replace(/\s+/g, '_').toLowerCase(), m);
  }

  const issues: DependencyIssue[] = [];
  const seen = new Set<string>();

  for (const mod of mods) {
    if (!enabledSet.has(mod.id)) continue;
    for (const depStr of mod.dependencies || []) {
      const trimmed = depStr.trim();
      if (!trimmed) continue;

      const parts = trimmed.split('-');
      const hasVer = parts.length >= 3 && /^\d/.test(parts[parts.length - 1]);
      const depFullName = hasVer ? parts.slice(0, -1).join('-') : trimmed;
      const requiredVersion = hasVer ? parts[parts.length - 1] : undefined;
      const depShortName = hasVer ? parts.slice(1, -1).join('-') : trimmed;

      const matched =
        installedByKey.get(depFullName.toLowerCase()) ||
        installedByKey.get(depShortName.toLowerCase()) ||
        installedByKey.get(depShortName.replace(/_/g, ' ').toLowerCase());

      if (matched) {
        const outdated = requiredVersion && compareVersions(requiredVersion, matched.version) > 0;
        if (outdated || !enabledSet.has(matched.id)) {
          const k = `${mod.id}:${depFullName.toLowerCase()}`;
          if (!seen.has(k)) {
            seen.add(k);
            issues.push({
              modId: mod.id,
              modName: mod.name,
              depString: trimmed,
              depFullName,
              requiredVersion,
              status: outdated ? 'outdated' : 'disabled',
              existingModId: matched.id,
            });
          }
        }
      } else {
        const k = `${mod.id}:${depFullName.toLowerCase()}`;
        if (!seen.has(k)) {
          seen.add(k);
          issues.push({
            modId: mod.id,
            modName: mod.name,
            depString: trimmed,
            depFullName,
            requiredVersion,
            status: 'missing',
          });
        }
      }
    }
  }

  return issues;
}

export function getModConflictSummary(
  modId: string,
  conflicts: ConflictEntry[]
): { total: number; winning: number; overwritten: number } {
  let total = 0;
  let winning = 0;
  let overwritten = 0;
  for (const c of conflicts) {
    if (c.modIds.includes(modId)) {
      total++;
      if (c.winnerModId === modId) {
        winning++;
      } else {
        overwritten++;
      }
    }
  }
  return { total, winning, overwritten };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDownloads(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}
