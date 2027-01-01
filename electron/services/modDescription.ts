import fs from 'node:fs';
import path from 'node:path';

/**
 * 本地 Mod 说明书（说明.txt / 简介.txt / README.md …）自动识别与解码。
 *
 * 国内整合包绝大多数用一个中文 txt 写「这个是干嘛的」，编码可能是 UTF-8、UTF-8 BOM、
 * UTF-16 或 GBK/GB18030。这里做编码嗅探 + 文本清洗 + 目录浅层搜索，把内容塞进
 * InstalledMod.description，安装后详情面板直接展示，不用再手动打开压缩包。
 */

const MAX_TEXT_LENGTH = 3000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_ENTRIES_SCANNED = 4000;

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.text', '.log', '']);

/** 说明类文件名关键词（去掉扩展名与空格后比较，支持 README_zh / 说明1 / 使用说明 等变体） */
const NAME_KEYWORDS = [
  '说明',
  '简介',
  '介绍',
  '描述',
  '使用说明',
  '安装说明',
  '模组说明',
  'mod说明',
  'readme',
  'read me',
  'description',
  'about',
  'instructions',
  'manual',
];

/** 深层搜索时直接跳过的体积型目录，避免扫描整个 Mod 树 */
const SKIP_DIRS = new Set([
  'bepinex',
  'bin',
  'binaries',
  'content',
  'paks',
  'textures',
  'meshes',
  'materials',
  'sound',
  'audio',
  'music',
  'movies',
  'locales',
  'localization',
  'shaders',
  'node_modules',
  '.git',
  '__macosx',
  'cache',
]);

export interface ModDescriptionHit {
  /** 清洗后的说明正文 */
  text: string;
  /** 命中的文件名（相对传入目录） */
  file: string;
  /** 原始字节数 */
  bytes: number;
}

function normalizeNameKey(name: string): string {
  const lower = name.toLowerCase().replace(/\s+/g, '');
  const ext = path.extname(lower);
  return ext && TEXT_EXTENSIONS.has(ext) ? lower.slice(0, lower.length - ext.length) : lower;
}

export function isDescriptionFileName(name: string): boolean {
  const lower = name.toLowerCase().replace(/\s+/g, '');
  const ext = path.extname(lower);
  if (ext && !TEXT_EXTENSIONS.has(ext)) return false;
  const base = normalizeNameKey(name);
  if (!base) return false;
  return NAME_KEYWORDS.some((key) => {
    if (base === key) return true;
    if (!base.startsWith(key)) return false;
    const next = base.charAt(key.length);
    // 英文关键词后面必须是非字母（readme_zh / about-us 允许；aboutus 不算）
    return /^[a-z]/.test(key) ? !/[a-z]/.test(next) : true;
  });
}

/** 带编码嗅探的文本解码：UTF-8 BOM → UTF-16 → 严格 UTF-8 → GB18030 → latin1 兜底 */
export function decodeTextBuffer(buf: Buffer): string {
  if (buf.length === 0) return '';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return safeDecode('utf-16le', buf.subarray(2)) ?? buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return safeDecode('utf-16be', buf.subarray(2)) ?? buf.toString('utf16le');
  }
  const utf8 = safeDecode('utf-8', buf, true);
  if (utf8 !== null) return utf8;
  // 中文 Windows 记事本默认 ANSI(GBK)，用 GB18030 覆盖 GBK/GB2312
  return safeDecode('gb18030', buf) ?? buf.toString('latin1');
}

function safeDecode(label: string, buf: Buffer, fatal = false): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(buf);
  } catch {
    return null;
  }
}

function stripHtmlIfNeeded(text: string): string {
  if (!/<(p|br|div|span|h[1-6]|li|ul|b|i|strong|em|a)\b[^>]*>/i.test(text)) return text;
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/** 文本清洗：统一换行、去掉控制字符、压缩空行、超长截断 */
export function sanitizeDescription(raw: string): string {
  let text = stripHtmlIfNeeded(raw.replace(/\r\n?/g, '\n'));
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length > MAX_TEXT_LENGTH) {
    text = `${text.slice(0, MAX_TEXT_LENGTH).trimEnd()}\n…（说明内容较长，已截断）`;
  }
  return text;
}

const SUMMARY_MAX_LENGTH = 600;
/** 「这个是干嘛的」类小节标题 */
const KEEP_SECTION_RE =
  /(干什么|作用|功能|用途|简介|介绍|描述|概述|特色|亮点|内容|是什么|what|feature|description|about|overview|summary)/i;
/** 安装 / 卸载 / 更新日志等噪音小节标题 */
const DROP_SECTION_RE =
  /(怎么装|安装|装载|怎么卸|卸载|删除|移除|更新日志|更新内容|版本历史|和上一版|改动|变更|前置|依赖|兼容|注意|已知问题|鸣谢|致谢|声明|版权|授权|credit|install|uninstall|remove|changelog|requirement|known\s*issue|version\s*history|license)/i;

interface DescriptionSection {
  header: string;
  body: string[];
}

function splitDescriptionSections(text: string): DescriptionSection[] {
  const sections: DescriptionSection[] = [{ header: '', body: [] }];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const bracket = line.match(/^【([^】]{1,24})】\s*(.*)$/) ?? line.match(/^\[([^\]]{1,24})\]\s*(.*)$/);
    const markdown = !bracket ? line.match(/^#{1,4}\s+(.{1,40})$/) : null;
    // 纯冒号结尾的小标题（如「安装方法：」）仅当命中安装/卸载/更新日志类关键词时才分节，
    // 避免把正文里的「特点：」「功能：」或编号列表误切成新小节
    const colonLine = !bracket && !markdown ? line.match(/^([^：:\n]{1,16})[：:]\s*$/) : null;
    const colon = colonLine && DROP_SECTION_RE.test(colonLine[1]) ? colonLine : null;
    const title = bracket?.[1] ?? markdown?.[1] ?? colon?.[1];
    if (title) {
      const rest = bracket?.[2]?.trim() ?? '';
      sections.push({ header: title.trim(), body: rest ? [rest] : [] });
      continue;
    }
    sections[sections.length - 1].body.push(rawLine);
  }
  return sections;
}

function isSeparatorLine(line: string): boolean {
  const t = line.trim();
  return /^[-=_—*#\s]{3,}$/.test(t);
}

function cleanSummary(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[\s>]+/, '').replace(/[*_`]/g, '').trimEnd())
    .filter((line) => !isSeparatorLine(line));
  // 压缩连续空行
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim() && (!out.length || !out[out.length - 1].trim())) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

/**
 * 从整篇说明里只提炼「这个 Mod 是干嘛的」：
 * - 有「【干什么的】/功能/用途」小节时只取该小节；
 * - 没有的话取第一个「【怎么装】/安装/卸载/更新日志」之前的正文；
 * - 再没有结构就只保留开头一段，最多 600 字。
 */
export function summarizeDescription(raw: string): string {
  const text = raw.trim();
  if (!text) return '';

  const sections = splitDescriptionSections(text);
  const keepSections = sections.filter(
    (s) =>
      s.header &&
      KEEP_SECTION_RE.test(s.header) &&
      !DROP_SECTION_RE.test(s.header) &&
      s.body.join('\n').trim().length > 0
  );
  const dropIndex = sections.findIndex((s) => s.header && DROP_SECTION_RE.test(s.header));

  let chosen = '';
  if (keepSections.length > 0) {
    chosen = keepSections
      .slice(0, 2)
      .map((s) => s.body.join('\n'))
      .join('\n')
      .trim();
  } else if (dropIndex > 0) {
    chosen = sections
      .slice(0, dropIndex)
      .map((s) => [s.header ? `【${s.header}】` : '', ...s.body].filter(Boolean).join('\n'))
      .join('\n');
  } else {
    chosen = text;
  }

  const cleaned = cleanSummary(chosen);
  if (!cleaned) return '';
  if (cleaned.length <= SUMMARY_MAX_LENGTH) return cleaned;
  return `${cleaned.slice(0, SUMMARY_MAX_LENGTH).trimEnd()}…`;
}

function scoreCandidate(relPath: string, name: string): number {  const base = normalizeNameKey(name);
  const depth = relPath.split(/[\\/]/).length - 1;
  let score = 0;
  if (base === '说明' || base === 'readme' || base === '简介' || base === 'description') score += 100;
  else if (base.startsWith('readme') || base.startsWith('说明')) score += 80;
  else score += 50;
  if (/\.md$/i.test(name)) score += 5;
  if (/\.txt$/i.test(name)) score += 8;
  score -= depth * 15;
  return score;
}

/**
 * 在目录里寻找并读取说明文件（默认最多向下 3 层）。
 * 命中多个时优先根目录的「说明.txt / README」，其次浅层文件。
 */
export function readModDescriptionFromDir(
  dir: string,
  options: { maxDepth?: number } = {}
): ModDescriptionHit | null {
  const maxDepth = Math.max(0, Math.min(5, options.maxDepth ?? 3));
  if (!dir || !fs.existsSync(dir)) return null;

  const candidates: Array<{ abs: string; rel: string; name: string; score: number }> = [];
  let scanned = 0;

  const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: dir, rel: '', depth: 0 }];
  while (queue.length > 0 && scanned < MAX_ENTRIES_SCANNED) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (scanned >= MAX_ENTRIES_SCANNED) break;
      scanned += 1;
      const abs = path.join(current.abs, entry.name);
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase();
        if (current.depth >= maxDepth) continue;
        if (SKIP_DIRS.has(lower) || lower.startsWith('.')) continue;
        queue.push({ abs, rel, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || !isDescriptionFileName(entry.name)) continue;
      candidates.push({ abs, rel, name: entry.name, score: scoreCandidate(rel, entry.name) });
    }
    if (current.depth >= maxDepth && queue.length === 0) break;
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate.abs);
      if (stat.size <= 0 || stat.size > MAX_FILE_BYTES) continue;
      const raw = fs.readFileSync(candidate.abs);
      const text = summarizeDescription(sanitizeDescription(decodeTextBuffer(raw)));
      if (!text) continue;
      return { text, file: candidate.rel, bytes: stat.size };
    } catch {
      // 换下一个候选
    }
  }
  return null;
}
