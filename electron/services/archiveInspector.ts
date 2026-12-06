import fs from 'node:fs';
import path from 'node:path';
import type {
  FomodFileMapping,
  GameConfig,
  InstallOptionGroup,
  InstallOptionItem,
} from '../../shared/types';

export interface ArchiveInspectionResult {
  kind: 'direct' | 'installer' | 'fomod' | 'variants';
  summary?: string;
  installerPath?: string;
  installerName?: string;
  fomodRootDir?: string;
  fomodRequiredFiles?: FomodFileMapping[];
  groups?: InstallOptionGroup[];
}

const STANDARD_ENGINE_DIRS = new Set([
  'bepinex',
  'plugins',
  'patchers',
  'monomod',
  'config',
  'core',
  'data',
  'content',
  'binaries',
  'natives',
  'reframework',
  'autorun',
  'mods',
  'skse',
  'f4se',
  'sfse',
  'textures',
  'meshes',
  'interface',
  'scripts',
  'sound',
  'music',
  'strings',
  'shaders',
  'materials',
  'assets',
  'i18n',
  'locale',
  'locales',
  'archive',
  'r6',
  'red4ext',
  'bin',
  'engine',
  'nativepc',
  'modules',
  'lml',
  'dlc',
  'about',
  'docs',
  'doc',
  'readme',
  'screenshots',
  'images',
  'fomod',
  '__macosx',
]);

const IGNORED_TOP_DIRS = new Set([
  '__macosx',
  'docs',
  'doc',
  'readme',
  'screenshots',
  'images',
  'fomod',
]);

const VARIANT_NAME_REGEX =
  /(^\d{1,2}[\s._-]|option|optional|version|variant|preset|default|standard|alt\b|alternative|main\b|core\b|lite\b|full\b|patch\b|addons?\b|extra\b|1k\b|2k\b|4k\b|8k\b|no[\s_-]|without[\s_-]|with[\s_-]|new[\s_-]?build|old(\s*build|\s*version)?\b|legacy\b|latest\b|updated?\b|demo\b|classic\b|可选|版本|分支|默认|标准|主体|核心|高配|低配|汉化|原版|补丁|可选组件|新版|旧版|最新)/i;

const DEFAULT_VARIANT_HINT_REGEX =
  /(^00[\s._-]|^01[\s._-]|core|main|default|standard|base|required|new[\s_-]?build|latest|current|updated|主体|核心|必装|默认|标准|新版|最新)/i;

function walkRelativeFiles(rootDir: string, base = ''): string[] {
  const out: string[] = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === '__MACOSX') continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkRelativeFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function unwrapSingleRoot(dir: string): string {
  let cur = dir;
  for (let depth = 0; depth < 3; depth++) {
    const entries = fs
      .readdirSync(cur, { withFileTypes: true })
      .filter((e) => e.name !== '__MACOSX');
    if (entries.length === 1 && entries[0].isDirectory()) {
      const lower = entries[0].name.toLowerCase();
      if (STANDARD_ENGINE_DIRS.has(lower)) break;
      cur = path.join(cur, entries[0].name);
    } else {
      break;
    }
  }
  return cur;
}

function readXmlText(filePath: string): string {
  const raw = fs.readFileSync(filePath);
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return raw.subarray(2).toString('utf16le');
  }
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    const swapped = Buffer.alloc(raw.length - 2);
    for (let i = 2; i + 1 < raw.length; i += 2) {
      swapped[i - 2] = raw[i + 1];
      swapped[i - 1] = raw[i];
    }
    return swapped.toString('utf16le');
  }
  return raw.toString('utf-8').replace(/^\uFEFF/, '');
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .trim();
}

function parseXmlAttr(tagAttrs: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = tagAttrs.match(re);
  return decodeXmlEntities((m?.[1] ?? m?.[2] ?? '').trim());
}

function parseFomodFilesBlock(block: string): FomodFileMapping[] {
  const out: FomodFileMapping[] = [];
  const re = /<(folder|file)\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const isFolder = m[1].toLowerCase() === 'folder';
    const source = parseXmlAttr(m[2], 'source');
    const destination = parseXmlAttr(m[2], 'destination');
    if (source) {
      out.push({
        source: source.replace(/\\/g, '/').replace(/^\/+/, ''),
        destination: destination.replace(/\\/g, '/').replace(/^\/+/, ''),
        isFolder,
      });
    }
  }
  return out;
}

function findFomodModuleConfig(rootDir: string): { xmlPath: string; fomodRootDir: string } | null {
  const checkDir = (dir: string, depth: number): { xmlPath: string; fomodRootDir: string } | null => {
    if (depth > 2 || !fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && e.name.toLowerCase() === 'fomod') {
        const fomodDir = path.join(dir, e.name);
        const sub = fs.readdirSync(fomodDir);
        const cfg = sub.find((f) => f.toLowerCase() === 'moduleconfig.xml');
        if (cfg) {
          return { xmlPath: path.join(fomodDir, cfg), fomodRootDir: dir };
        }
      }
    }
    for (const e of entries) {
      if (e.isDirectory() && e.name !== '__MACOSX') {
        const nested = checkDir(path.join(dir, e.name), depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };
  return checkDir(rootDir, 0);
}

function parseFomodConfig(
  xmlPath: string,
  fomodRootDir: string
): { requiredFiles: FomodFileMapping[]; groups: InstallOptionGroup[] } | null {
  try {
    const xml = readXmlText(xmlPath);

    const reqMatch = xml.match(/<requiredInstallFiles\b[^>]*>([\s\S]*?)<\/requiredInstallFiles>/i);
    const requiredFiles = reqMatch ? parseFomodFilesBlock(reqMatch[1]) : [];

    const groups: InstallOptionGroup[] = [];
    const groupRe = /<group\b([^>]*)>([\s\S]*?)<\/group>/gi;
    let gm: RegExpExecArray | null;
    let gIdx = 0;

    while ((gm = groupRe.exec(xml)) !== null) {
      const gAttrs = gm[1];
      const gBody = gm[2];
      const gName = parseXmlAttr(gAttrs, 'name') || `选项分组 ${gIdx + 1}`;
      const rawType = parseXmlAttr(gAttrs, 'type').toLowerCase();
      const selectType: InstallOptionGroup['selectType'] =
        rawType === 'selectexactlyone'
          ? 'single'
          : rawType === 'selectatmostone'
            ? 'optional-single'
            : 'multi';

      const options: InstallOptionItem[] = [];
      const pluginRe = /<plugin\b([^>]*)>([\s\S]*?)<\/plugin>/gi;
      let pm: RegExpExecArray | null;
      let pIdx = 0;

      while ((pm = pluginRe.exec(gBody)) !== null) {
        const pAttrs = pm[1];
        const pBody = pm[2];
        const pName = parseXmlAttr(pAttrs, 'name') || `选项 ${pIdx + 1}`;
        const descMatch = pBody.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
        const description = descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 260) : undefined;
        const filesMatch = pBody.match(/<files\b[^>]*>([\s\S]*?)<\/files>/i);
        const fomodFiles = filesMatch ? parseFomodFilesBlock(filesMatch[1]) : [];

        const typeDescMatch = pBody.match(/<type\b[^>]*name\s*=\s*["']([^"']+)["']/i);
        const typeState = (typeDescMatch?.[1] || '').toLowerCase();
        const isRecommended = typeState === 'recommended' || typeState === 'required';

        const sampleFiles: string[] = [];
        let fileCount = 0;
        for (const mapping of fomodFiles) {
          const absSrc = path.join(fomodRootDir, mapping.source);
          if (fs.existsSync(absSrc)) {
            if (fs.statSync(absSrc).isDirectory()) {
              const inside = walkRelativeFiles(absSrc);
              fileCount += inside.length;
              for (const f of inside.slice(0, 4 - sampleFiles.length)) {
                sampleFiles.push(f);
              }
            } else {
              fileCount += 1;
              if (sampleFiles.length < 4) sampleFiles.push(path.basename(mapping.source));
            }
          } else {
            sampleFiles.push(mapping.source);
          }
        }

        options.push({
          id: `fomod_${gIdx}_${pIdx}`,
          name: pName,
          description,
          sampleFiles: sampleFiles.slice(0, 4),
          fileCount,
          defaultSelected:
            rawType === 'selectall' ||
            isRecommended ||
            (selectType === 'single' && pIdx === 0),
          fomodFiles,
        });
        pIdx++;
      }

      if (options.length > 0) {
        if (selectType === 'single' && !options.some((o) => o.defaultSelected)) {
          options[0].defaultSelected = true;
        }
        groups.push({
          id: `fomod_group_${gIdx}`,
          name: gName,
          selectType,
          options,
        });
        gIdx++;
      }
    }

    if (groups.length === 0) return null;
    return { requiredFiles, groups };
  } catch {
    return null;
  }
}

function detectStandaloneInstaller(
  workDir: string
): { installerPath: string; installerName: string; summary: string } | null {
  const entries = fs
    .readdirSync(workDir, { withFileTypes: true })
    .filter((e) => e.name !== '__MACOSX');
  const allFiles = walkRelativeFiles(workDir);

  // 1. SMAPI official installer package (`install on Windows.bat`)
  const smapiBat = entries.find(
    (e) => e.isFile() && /^install\s+on\s+windows\.bat$/i.test(e.name)
  );
  if (smapiBat) {
    return {
      installerPath: path.join(workDir, smapiBat.name),
      installerName: smapiBat.name,
      summary:
        '检测到星露谷 SMAPI 官方安装脚本，点击下方按钮运行一次官方安装向导即可完成加载器注入（之后下载的普通 Mod 均会自动部署生效）。',
    };
  }

  // Guard: if this archive already contains standard Mod payload files (pak/esp/esm/dll plugins), do NOT treat as installer-only
  const hasStandardModPayload = allFiles.some((f) =>
    /\.(pak|ucas|utoc|esp|esm|esl|ba2|bsa)$/i.test(f) ||
    /(^|\/)(bepinex|data|content|natives)\//i.test(f)
  );
  if (hasStandardModPayload) return null;

  // 2. Top-level setup/installer .exe or install.bat
  const topInstaller = entries.find(
    (e) =>
      e.isFile() &&
      /^(setup|install|installer|.*setup.*|.*installer.*)\.(exe|bat|msi)$/i.test(e.name) &&
      !/unins/i.test(e.name)
  );
  if (topInstaller) {
    return {
      installerPath: path.join(workDir, topInstaller.name),
      installerName: topInstaller.name,
      summary: `检测到独立官方安装程序「${topInstaller.name}」，请点击运行一次完成安装向导。`,
    };
  }

  return null;
}

function readStardewUniqueId(dir: string): string | null {
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(mf, 'utf-8')) as { UniqueID?: string };
    return typeof parsed.UniqueID === 'string' && parsed.UniqueID.trim()
      ? parsed.UniqueID.trim().toLowerCase()
      : null;
  } catch {
    return null;
  }
}

function detectMultiVariantFolders(
  workDir: string,
  _game: GameConfig
): InstallOptionGroup[] | null {
  const topDirs = fs
    .readdirSync(workDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !IGNORED_TOP_DIRS.has(e.name.toLowerCase()));

  if (topDirs.length < 2) return null;

  // If any top directory is a standard engine folder (BepInEx, Data, Content, natives, etc.), treat as normal mod layout
  if (topDirs.some((d) => STANDARD_ENGINE_DIRS.has(d.name.toLowerCase()))) {
    return null;
  }

  // Stardew multi-pack guard: e.g. Stardew Valley Expanded ships [CP] SVE + [FTM] SVE + SVE (all distinct UniqueIDs -> install together!)
  const stardewIds = topDirs.map((d) => readStardewUniqueId(path.join(workDir, d.name)));
  const validStardewIds = stardewIds.filter((id): id is string => Boolean(id));
  if (
    validStardewIds.length === topDirs.length &&
    new Set(validStardewIds).size === validStardewIds.length
  ) {
    return null;
  }

  // Check if folder names strongly suggest multi-version / optional branches
  const variantNameHits = topDirs.filter((d) => VARIANT_NAME_REGEX.test(d.name)).length;

  // Or check if multiple peer folders contain competing/overlapping payloads (e.g. same UniqueID or overlapping basenames / engine roots)
  const dirPayloads = topDirs.map((d) => {
    const abs = path.join(workDir, d.name);
    const files = walkRelativeFiles(abs);
    const hasEnginePayload = files.some((f) =>
      /\.(pak|dll|esp|esm|esl|lua)$/i.test(f) ||
      /(^|\/)(bepinex|data|content|natives|plugins|patchers)\//i.test(f)
    );
    const basenames = new Set(files.map((f) => path.basename(f).toLowerCase()));
    return { dir: d.name, files, hasEnginePayload, basenames };
  });

  let hasCompetingOverlap = false;
  for (let i = 0; i < dirPayloads.length; i++) {
    for (let j = i + 1; j < dirPayloads.length; j++) {
      for (const bn of dirPayloads[i].basenames) {
        if (bn === 'readme.txt' || bn === 'readme.md' || bn === 'license.txt') continue;
        if (dirPayloads[j].basenames.has(bn)) {
          hasCompetingOverlap = true;
          break;
        }
      }
      if (hasCompetingOverlap) break;
    }
    if (hasCompetingOverlap) break;
  }

  const enginePayloadDirs = dirPayloads.filter((p) => p.hasEnginePayload).length;
  const shouldPrompt =
    variantNameHits >= 1 || (enginePayloadDirs >= 2 && hasCompetingOverlap);

  if (!shouldPrompt) return null;

  const hasExplicitDefault = dirPayloads.some((p) => DEFAULT_VARIANT_HINT_REGEX.test(p.dir));
  const options: InstallOptionItem[] = dirPayloads.map((p, idx) => ({
    id: `variant_${idx}`,
    name: p.dir,
    description: `包含 ${p.files.length} 个文件${
      p.files.length > 0 ? `（如 ${p.files.slice(0, 2).join('、')}）` : ''
    }`,
    sampleFiles: p.files.slice(0, 4),
    fileCount: p.files.length,
    defaultSelected: hasExplicitDefault
      ? DEFAULT_VARIANT_HINT_REGEX.test(p.dir)
      : idx === 0,
    variantDir: p.dir,
  }));

  return [
    {
      id: 'variants_main',
      name: '选择要安装的版本分支（可多选组合）',
      selectType: 'multi',
      options,
    },
  ];
}

/**
 * Inspects an extracted archive folder to determine whether it can be installed immediately
 * or needs an interactive user decision (Standalone Installer / FOMOD / Multi-Variant Branches).
 */
export function inspectExtractedArchive(
  rawDir: string,
  game: GameConfig
): ArchiveInspectionResult {
  // 1. Check standard FOMOD ModuleConfig.xml first!
  const fomodFound = findFomodModuleConfig(rawDir);
  if (fomodFound) {
    const parsed = parseFomodConfig(fomodFound.xmlPath, fomodFound.fomodRootDir);
    if (parsed && parsed.groups.length > 0) {
      return {
        kind: 'fomod',
        summary: `检测到标准 FOMOD 安装配置（共 ${parsed.groups.length} 组可选项），请勾选你需要的版本或功能模块，确认后将自动组合安装并部署。`,
        fomodRootDir: fomodFound.fomodRootDir,
        fomodRequiredFiles: parsed.requiredFiles,
        groups: parsed.groups,
      };
    }
  }

  const workDir = unwrapSingleRoot(rawDir);

  // 2. Check standalone official installer (.bat / setup.exe / installer.exe)
  const installer = detectStandaloneInstaller(workDir);
  if (installer) {
    return {
      kind: 'installer',
      summary: installer.summary,
      installerPath: installer.installerPath,
      installerName: installer.installerName,
    };
  }

  // 3. Check multi-variant optional branch folders (e.g. 00 Core / 01 2K / 02 4K)
  const variantGroups = detectMultiVariantFolders(workDir, game);
  if (variantGroups) {
    return {
      kind: 'variants',
      summary:
        '该 Mod 压缩包包含多个可选版本或补丁分支，请勾选你要安装的子版本（支持单选或多选合并），确认后将自动识别目录并部署。',
      groups: variantGroups,
    };
  }

  return { kind: 'direct' };
}
