import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type {
  CrashLogAnalysis,
  CrashSignatureMatch,
  DeployedFileRecord,
  DiscoveredCrashLog,
  FrameworkStatusItem,
  GameConfig,
  InstalledMod,
  PreflightCheckItem,
  PreflightReport,
  ProcessCrashAlert,
  SuspectModMatch,
} from '../../shared/types';
import {
  computeConflicts,
  computeDependencyIssues,
  resolveModFileTargetPath,
} from '../../shared/conflicts';

interface CrashRule {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  patterns: RegExp[];
  title: string;
  cause: string;
  solution: string;
}

/**
 * Rule database inspired by CLASSIC (Crash Log Auto-Scanner & Setup Integrity Checker),
 * Phostwood's Crash Analyzer, and SMAPI Log Parser.
 */
const CRASH_RULES: CrashRule[] = [
  {
    id: 'missing-method-or-type',
    severity: 'critical',
    patterns: [
      /MissingMethodException/i,
      /TypeLoadException/i,
      /MissingFieldException/i,
      /Method not found:/i,
      /Could not resolve type with token/i,
    ],
    title: 'Mod 与当前游戏版本或前置库 API 不兼容',
    cause:
      '检测到 MissingMethodException / TypeLoadException：某个 Mod 调用了新版游戏或新版前置库中已移除/改名的方法签名。',
    solution:
      '点击「检查更新」将疑似 Mod 及其前置依赖升级到最新版；若游戏刚更新而 Mod 尚未适配，请先禁用对应 Mod。',
  },
  {
    id: 'missing-assembly-or-dll',
    severity: 'critical',
    patterns: [
      /FileNotFoundException.*(\.dll|assembly)/i,
      /Could not load file or assembly/i,
      /Unable to load DLL/i,
      /0xC0000135/i,
      /STATUS_DLL_NOT_FOUND/i,
      /The specified module could not be found/i,
    ],
    title: '缺少前置依赖 DLL 或系统运行库',
    cause:
      '游戏或 Mod 加载器尝试加载某个必需的 DLL / 程序集失败，通常是缺少前置库 Mod、文件被杀毒软件误删，或系统缺少 VC++ 运行库。',
    solution:
      '先运行「一键自动补齐前置」并检查杀毒软件隔离区；若报错涉及 vcruntime140 / msvcp140，请安装 Microsoft Visual C++ 2015-2022 运行库。',
  },
  {
    id: 'harmony-patch-conflict',
    severity: 'critical',
    patterns: [
      /HarmonyLib\.HarmonyException/i,
      /Error patching/i,
      /Patching exception in method/i,
      /ILCompiler|InvalidProgramException/i,
    ],
    title: 'Harmony / 运行时函数补丁冲突',
    cause:
      '两个或多个 Mod 同时对同一个游戏核心函数进行了冲突的 IL/Harmony 注入修改，导致运行时崩溃。',
    solution:
      '查看下方疑似 Mod 列表，尝试关闭其中一个功能重叠的 Mod，或使用「50/50 二分法排查」快速定位冲突组合。',
  },
  {
    id: 'access-violation',
    severity: 'critical',
    patterns: [
      /0xC0000005/i,
      /EXCEPTION_ACCESS_VIOLATION/i,
      /Access Violation/i,
      /Caused an Access Violation/i,
      /Unhandled exception.*ACCESS_VIOLATION/i,
    ],
    title: '内存访问冲突 (0xC0000005 Access Violation)',
    cause:
      '游戏引擎尝试读写非法内存地址。在 Mod 环境中最常见原因是：原生 DLL 插件（如 SFSE/SKSE/UE4SS）版本与游戏本体不匹配、损坏的模型/网格/贴图资产，或骨骼/动画文件冲突。',
    solution:
      '优先核对核心脚本扩展框架版本是否匹配当前游戏版本号，并禁用报错栈中提及的原生 DLL 或最近安装的资产替换 Mod。',
  },
  {
    id: 'bad-image-format',
    severity: 'critical',
    patterns: [/BadImageFormatException/i, /0xC000007B/i, /STATUS_INVALID_IMAGE_FORMAT/i],
    title: '32位 / 64位架构不匹配或损坏的 DLL (0xC000007B)',
    cause:
      '加载了错误位数（x86 vs x64）或下载不完整的 DLL / BepInEx 版本，常见于将 32 位插件放进了 64 位游戏目录。',
    solution:
      '重新下载匹配 x64 架构的框架与 Mod 文件，并检查系统 DirectX / Visual C++ x64 运行库是否完整。',
  },
  {
    id: 'gpu-d3d-crash',
    severity: 'critical',
    patterns: [
      /DXGI_ERROR_DEVICE_REMOVED/i,
      /DXGI_ERROR_DEVICE_HUNG/i,
      /DXGI_ERROR_DEVICE_RESET/i,
      /D3D11Device|D3D12.*Device Lost/i,
      /GPU Crash dump/i,
      /Fatal error:.*D3D/i,
    ],
    title: '显卡驱动重置 / 着色器或画质 Mod 崩溃 (DXGI Device Hung)',
    cause:
      'GPU 渲染管线超时或驱动崩溃，常见于 ReShade / ENB / 高清光影材质 Mod 冲突、显卡超频不稳定或着色器缓存损坏。',
    solution:
      '尝试暂时禁用 ReShade / 材质光照类 Mod，清理游戏着色器缓存，或将显卡驱动更新至稳定版。',
  },
  {
    id: 'out-of-memory',
    severity: 'critical',
    patterns: [
      /OutOfMemoryException/i,
      /Ran out of memory allocating/i,
      /Fatal error:.*Out of video memory/i,
      /DXGI_ERROR_OUTOFMEMORY/i,
      /0xE0000008/i,
    ],
    title: '系统内存或显卡显存耗尽 (OOM)',
    cause:
      '加载过多 4K/8K 高清材质包或 Mod 内存泄漏，超出了可用物理内存、虚拟内存或 GPU 显存上限。',
    solution:
      '减少高分辨率材质类 Mod 数量、在 Windows 高级系统设置中增大页面文件（虚拟内存），并关闭后台高占用程序。',
  },
  {
    id: 'unreal-pak-corrupt',
    severity: 'critical',
    patterns: [
      /Corrupt data found.*verify your installation/i,
      /Failed to mount pak/i,
      /Assertion failed:.*PakFile/i,
      /LowLevelFatalError.*Package/i,
      /Incompatible version.*uasset/i,
    ],
    title: '虚幻引擎 .pak 资产校验失败或版本不匹配',
    cause:
      '某个 `.pak / .ucas / .utoc` Mod 损坏、与新版游戏引擎不兼容，或未放置到正确的 `Content/Paks/~mods` 目录 / 缺少签名绕过补丁。',
    solution:
      '检查该 Mod 的「部署目标目录」是否为 `Content/Paks/~mods`，并排查旧版 `.pak` 模组是否需要更新。',
  },
  {
    id: 'missing-master-plugin',
    severity: 'critical',
    patterns: [
      /Missing master/i,
      /depends on.*which is not loaded/i,
      /Could not find dependency/i,
      /Required dependency.*missing/i,
      /Because of missing dependencies/i,
    ],
    title: '缺少必需的前置模组或主文件 (Missing Master / Dependency)',
    cause: '已启用的 Mod 依赖某个尚未安装、未启用或加载顺序排在其后的前置 Mod/主文件。',
    solution:
      '回到「已安装 Mod」点击「一键自动补齐前置」，或在「冲突与顺序」中将前置 Mod 调整到靠前位置。',
  },
  {
    id: 'access-denied-antivirus',
    severity: 'warning',
    patterns: [
      /UnauthorizedAccessException/i,
      /Access to the path .* is denied/i,
      /Sharing violation/i,
      /Operation did not complete successfully because the file contains a virus/i,
    ],
    title: '目录写入权限受限或杀毒软件拦截',
    cause:
      'Windows Defender / 杀毒软件拦截了注入 DLL，或游戏位于受 UAC 保护的 `C:\\Program Files` 目录导致写入失败。',
    solution:
      '将游戏目录及 Mod 暂存目录加入安全软件白名单，或避免将游戏安装在受系统只读保护的目录。',
  },
  {
    id: 'stack-overflow',
    severity: 'critical',
    patterns: [/StackOverflowException/i, /0xC00000FD/i, /STATUS_STACK_OVERFLOW/i],
    title: '脚本/事件递归死循环 (StackOverflow)',
    cause: '两个 Mod 的事件监听器互相循环触发，或某个脚本 Mod 存在死循环 Bug 耗尽调用栈。',
    solution: '使用下方「50/50 二分法排查」快速定位触发无限递归的 Mod 组合。',
  },
  {
    id: 'bepinex-chainloader-error',
    severity: 'warning',
    patterns: [
      /\[Error\s*:\s*BepInEx\]/i,
      /Could not load \[.*\] because it has missing dependencies/i,
      /Skipping \[.*\] because a newer version exists/i,
    ],
    title: 'BepInEx 插件链加载警告 / 跳过加载',
    cause: 'BepInEx 在启动阶段跳过了部分插件（可能存在重复安装同一插件、缺少前置或插件初始化抛出异常）。',
    solution: '检查是否有重复版本的同类 Mod，并查看下方提取的错误行与疑似 Mod 列表。',
  },
  {
    id: 'console-handle-invalid',
    severity: 'critical',
    patterns: [
      /System\.ConsolePal\.set_Title/i,
      /System\.Console\.set_Title/i,
      /System\.IO\.IOException.*(句柄无效|The handle is invalid)/i,
    ],
    title: '控制台加载器缺少独立控制台窗口句柄 (0x80070006)',
    cause:
      'SMAPI 等带控制台窗口的加载器在无控制台句柄模式下启动，设置标题或输出界面时触发系统句柄无效异常而闪退。',
    solution:
      '请升级并使用最新版 Star_Modmanager 启动游戏（已修复为分配真实交互式控制台窗口），或直接双击游戏目录中的加载器 .exe。',
  },
  {
    id: 'smapi-mod-skipped',
    severity: 'warning',
    patterns: [
      /These mods could not be added to your game/i,
      /because it requires mods which aren't installed/i,
      /because it's no longer compatible/i,
      /\[ERROR\s+SMAPI\]/i,
      /\[ALERT\s+SMAPI\]/i,
    ],
    title: 'SMAPI 跳过加载部分星露谷模组或缺少前置',
    cause: 'SMAPI 日志记录了不兼容当前游戏/SMAPI 版本、缺少必需前置模组或 manifest.json 损坏的模组。',
    solution:
      '查看下方提取的 SMAPI 报错行，前往「在线模组库」补齐缺失前置或将对应 Mod 更新至兼容版本。',
  },
  {
    id: 'monogame-graphics-device',
    severity: 'critical',
    patterns: [
      /Failed to create graphics device/i,
      /MonoGame\.OpenGL\.GL\.LoadExtensions/i,
      /NoSuitableGraphicsDeviceException/i,
    ],
    title: '显卡 OpenGL / 图形设备初始化失败 (MonoGame)',
    cause:
      '游戏引擎在创建图形设备时失败（常见于远程桌面/无显示输出会话、核显/独显切换异常、OpenGL 驱动损坏或窗口缩放冲突）。',
    solution:
      '确保在本地桌面环境启动游戏，更新显卡驱动，或在显卡控制面板为该游戏指定独立显卡并关闭第三方画面叠加层。',
  },
  {
    id: 'dotnet-clr-unhandled',
    severity: 'critical',
    patterns: [
      /Exception code:\s*0xe0434352/i,
      /Description:\s*The process was terminated due to an unhandled exception/i,
      /You must install or update \.NET/i,
    ],
    title: '.NET 运行时未捕获托管异常 (0xE0434352)',
    cause:
      '托管加载器或 C# 模组（SMAPI / BepInEx / Unity / tModLoader）在执行阶段抛出未处理异常导致进程直接终止。',
    solution:
      '优先查看下方异常类型（Exception Info）与堆栈顶部的模组/程序集名称；若涉及缺失 .NET 运行库，请安装对应版本的 .NET Desktop Runtime。',
  },
  {
    id: 'windows-app-crash-event',
    severity: 'warning',
    patterns: [/Faulting application name:/i, /错误应用程序名称:/i],
    title: 'Windows 系统事件捕获到游戏进程崩溃记录',
    cause: '游戏在写出自身日志文件之前就发生了底层崩溃，Windows 应用程序事件日志记录了出错模块与异常代码。',
    solution: '结合下方 Faulting module name（出错模块）与 Exception code（异常码）排查对应 DLL 或使用「50/50 二分法」定位问题 Mod。',
  },
];

const WINDOWS_EXIT_CODES: Record<
  number,
  { hex: string; title: string; explanation: string; suggestion: string }
> = {
  0xc0000005: {
    hex: '0xC0000005',
    title: '内存访问冲突 (ACCESS_VIOLATION)',
    explanation: '游戏进程非法访问内存，多由不兼容的原生 DLL 插件、损坏资源文件或显卡驱动异常引起。',
    suggestion: '请立即运行「崩溃日志扫描」，或使用「50/50 二分排查」定位导致闪退的 Mod。',
  },
  0xc0000135: {
    hex: '0xC0000135',
    title: '缺失必需系统 DLL (STATUS_DLL_NOT_FOUND)',
    explanation: '游戏或注入框架启动时找不到依赖的 DLL（如 vcruntime140.dll、d3dcompiler 或被杀毒隔离的框架文件）。',
    suggestion: '在「崩溃诊断」查看运行库体检结果，补装 Visual C++ 运行库或恢复杀毒软件隔离文件。',
  },
  0xc000007b: {
    hex: '0xC000007B',
    title: 'DLL 架构不匹配或损坏 (STATUS_INVALID_IMAGE_FORMAT)',
    explanation: '64 位游戏加载了 32 位 DLL，或 DirectX / VC++ 运行库文件损坏。',
    suggestion: '检查是否错装了 x86 版 Mod/框架，并修复系统 VC++ x64 与 DirectX 运行库。',
  },
  0xe0434352: {
    hex: '0xE0434352',
    title: '.NET / Unity CLR 未捕获托管异常',
    explanation: 'Unity / .NET 运行时在执行 C# Mod 代码时抛出未捕获异常导致闪退。',
    suggestion: '立即扫描 `BepInEx/LogOutput.log` 或 `Player.log`，通常日志末尾会直接点名出错 Mod。',
  },
  0xc00000fd: {
    hex: '0xC00000FD',
    title: '栈溢出崩溃 (STATUS_STACK_OVERFLOW)',
    explanation: 'Mod 脚本或补丁钩子陷入无限递归调用。',
    suggestion: '建议启动「50/50 二分排查」迅速隔离问题 Mod。',
  },
  0xc0000409: {
    hex: '0xC0000409',
    title: '安全缓冲区异常 / 快速失败终止 (STACK_BUFFER_OVERRUN)',
    explanation: '原生代码触发堆栈保护终止，常见于过时的脚本扩展器（SFSE/SKSE/UE4SS）与新版游戏不匹配。',
    suggestion: '请更新核心框架至匹配当前游戏本体的最新版本。',
  },
};

export function decodeProcessExitCode(
  gameId: string,
  gameName: string,
  exitCode: number,
  durationMs: number
): ProcessCrashAlert {
  // Convert signed 32-bit Windows exit code to unsigned hex
  const unsigned = exitCode >>> 0;
  const hexCode = `0x${unsigned.toString(16).toUpperCase().padStart(8, '0')}`;
  const known = WINDOWS_EXIT_CODES[unsigned];

  return {
    gameId,
    gameName,
    exitCode,
    hexCode,
    durationMs,
    title: known?.title ?? `游戏进程异常退出 (退出码 ${hexCode})`,
    explanation:
      known?.explanation ??
      `游戏在启动后 ${(durationMs / 1000).toFixed(1)} 秒即异常终止，可能是 Mod 冲突、框架未就绪或缺少游戏运行前置。`,
    suggestion:
      known?.suggestion ??
      '建议先运行「启动前体检」和「自动崩溃日志扫描」定位原因；若无日志输出可使用「50/50 二分法排查」。',
    occurredAt: new Date().toISOString(),
  };
}

// ==================== 1b. Universal Unreal Engine 4/5 Pak & IoStore (.utoc) Auditor ====================

const UTOC_MAGIC = Buffer.from('-==--==--==--==-');

interface UtocHeaderSummary {
  version: number;
  headerSize: number;
  entryCount: number;
  chunkIds: Set<string>;
}

interface UtocFileEntry {
  fullPath: string;
  dirPath: string;
  fileName: string;
  chunkId: string;
}

function readUtocChunkIdsFast(filePath: string, maxEntries = 1_500_000): UtocHeaderSummary | null {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 64) return null;
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(64);
    if (fs.readSync(fd, head, 0, 64, 0) < 64) return null;
    if (!head.subarray(0, 16).equals(UTOC_MAGIC)) return null;
    const version = head.readUInt8(16);
    const headerSize = head.readUInt32LE(20);
    const entryCount = head.readUInt32LE(24);
    if (headerSize < 64 || headerSize > 1024 || entryCount > maxEntries) return null;
    const chunkBytes = entryCount * 12;
    if (headerSize + chunkBytes > stat.size) return null;
    const chunkBuf = Buffer.alloc(chunkBytes);
    if (chunkBytes > 0 && fs.readSync(fd, chunkBuf, 0, chunkBytes, headerSize) < chunkBytes) {
      return null;
    }
    const chunkIds = new Set<string>();
    for (let i = 0; i < entryCount; i++) {
      chunkIds.add(chunkBuf.subarray(i * 12, i * 12 + 12).toString('hex'));
    }
    return { version, headerSize, entryCount, chunkIds };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function parseModUtocEntries(filePath: string): { version: number; files: UtocFileEntry[] } | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 64 || stat.size > 8 * 1024 * 1024) return null;
    const buf = fs.readFileSync(filePath);
    if (!buf.subarray(0, 16).equals(UTOC_MAGIC)) return null;
    const version = buf.readUInt8(16);
    const headerSize = buf.readUInt32LE(20);
    const entryCount = buf.readUInt32LE(24);
    if (headerSize < 64 || headerSize > 1024 || entryCount > 200_000) return null;
    const chunksEnd = headerSize + entryCount * 12;
    if (chunksEnd > buf.length) return null;

    const chunkIds: string[] = [];
    for (let i = 0; i < entryCount; i++) {
      const off = headerSize + i * 12;
      chunkIds.push(buf.subarray(off, off + 12).toString('hex'));
    }

    // Locate DirectoryIndex by finding its FString mount point ("../../../" or "/") after OffsetAndLengths
    const searchStart = Math.min(buf.length, chunksEnd + entryCount * 10);
    const mpIdx = buf.indexOf(Buffer.from('../../../'), searchStart);
    if (mpIdx < 4) return { version, files: [] };

    let pos = mpIdx - 4;
    const readInt32 = (): number | null => {
      if (pos + 4 > buf.length) return null;
      const v = buf.readInt32LE(pos);
      pos += 4;
      return v;
    };
    const readUInt32 = (): number | null => {
      if (pos + 4 > buf.length) return null;
      const v = buf.readUInt32LE(pos);
      pos += 4;
      return v;
    };
    const readFString = (): string | null => {
      const len = readInt32();
      if (len === null) return null;
      if (len === 0) return '';
      if (len > 0) {
        if (len > 4096 || pos + len > buf.length) return null;
        const s = buf.subarray(pos, pos + len - 1).toString('utf8');
        pos += len;
        return s;
      }
      const chars = -len;
      if (chars > 4096 || pos + chars * 2 > buf.length) return null;
      const s = buf.subarray(pos, pos + (chars - 1) * 2).toString('utf16le');
      pos += chars * 2;
      return s;
    };

    const mountPoint = readFString();
    const dirCount = readInt32();
    if (mountPoint === null || dirCount === null || dirCount < 0 || dirCount > 100_000) {
      return { version, files: [] };
    }
    const dirs: Array<{ nameIdx: number; firstChild: number; nextSibling: number; firstFile: number }> = [];
    for (let i = 0; i < dirCount; i++) {
      const nameIdx = readUInt32();
      const firstChild = readUInt32();
      const nextSibling = readUInt32();
      const firstFile = readUInt32();
      if (nameIdx === null || firstChild === null || nextSibling === null || firstFile === null) {
        return { version, files: [] };
      }
      dirs.push({ nameIdx, firstChild, nextSibling, firstFile });
    }
    const fileCount = readInt32();
    if (fileCount === null || fileCount < 0 || fileCount > 200_000) {
      return { version, files: [] };
    }
    const fileNodes: Array<{ nameIdx: number; nextFile: number; userData: number }> = [];
    for (let i = 0; i < fileCount; i++) {
      const nameIdx = readUInt32();
      const nextFile = readUInt32();
      const userData = readUInt32();
      if (nameIdx === null || nextFile === null || userData === null) {
        return { version, files: [] };
      }
      fileNodes.push({ nameIdx, nextFile, userData });
    }
    const strCount = readInt32();
    if (strCount === null || strCount < 0 || strCount > 300_000) {
      return { version, files: [] };
    }
    const strings: string[] = [];
    for (let i = 0; i < strCount; i++) {
      const s = readFString();
      if (s === null) return { version, files: [] };
      strings.push(s);
    }

    const NONE = 0xffffffff;
    const files: UtocFileEntry[] = [];
    const visitedDirs = new Set<number>();
    const walk = (dirIdx: number, prefix: string, depth: number) => {
      if (dirIdx === NONE || dirIdx >= dirs.length || depth > 64 || visitedDirs.has(dirIdx)) return;
      visitedDirs.add(dirIdx);
      const d = dirs[dirIdx];
      const seg = d.nameIdx === NONE ? '' : (strings[d.nameIdx] ?? '');
      const cur = seg ? (prefix ? `${prefix}/${seg}` : seg) : prefix;
      let fIdx = d.firstFile;
      let guard = 0;
      while (fIdx !== NONE && fIdx < fileNodes.length && guard++ < 50_000) {
        const fn = fileNodes[fIdx];
        const fileName = strings[fn.nameIdx] ?? '';
        const dirPath = cur ? `${mountPoint}${cur}` : mountPoint.replace(/\/$/, '');
        const fullPath = cur ? `${mountPoint}${cur}/${fileName}` : `${mountPoint}${fileName}`;
        files.push({
          fullPath,
          dirPath,
          fileName,
          chunkId: chunkIds[fn.userData] ?? '',
        });
        fIdx = fn.nextFile;
      }
      if (d.firstChild !== NONE) walk(d.firstChild, cur, depth + 1);
      if (d.nextSibling !== NONE) walk(d.nextSibling, prefix, depth + 1);
    };
    walk(0, '', 0);
    return { version, files };
  } catch {
    return null;
  }
}

function findUnrealPaksDir(game: GameConfig): string | null {
  if (!game.installPath || !fs.existsSync(game.installPath)) return null;
  if (game.modSubdir) {
    const norm = game.modSubdir.replace(/\\/g, '/').replace(/\/+$/, '');
    const paksRel = norm.replace(/\/(~mods?|logicmods|mods)$/i, '');
    const candidate = path.join(game.installPath, paksRel);
    if (/paks$/i.test(paksRel) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  const queue: Array<{ dir: string; depth: number }> = [{ dir: game.installPath, depth: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.depth > 3) continue;
    try {
      for (const entry of fs.readdirSync(cur.dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(cur.dir, entry.name);
        if (entry.name.toLowerCase() === 'paks' && path.basename(cur.dir).toLowerCase() === 'content') {
          return full;
        }
        queue.push({ dir: full, depth: cur.depth + 1 });
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function formatIsoDateShort(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function inspectUnrealPakCompatibility(
  game: GameConfig,
  mods: InstalledMod[],
  deployed: DeployedFileRecord[],
  frameworks: FrameworkStatusItem[]
): PreflightCheckItem[] {
  if (game.engine !== 'unreal' || !game.installPath || !fs.existsSync(game.installPath)) {
    return [];
  }
  const paksDir = findUnrealPaksDir(game);
  if (!paksDir || !fs.existsSync(paksDir)) return [];

  const items: PreflightCheckItem[] = [];
  const modById = new Map(mods.map((m) => [m.id, m]));

  // Inspect base game Paks folder (top-level only: *-Windows.utoc, global.utoc, *.sig)
  let baseUtocVersion: number | null = null;
  let baseLatestMtimeMs = 0;
  let primaryBaseUtocName = '';
  let hasBaseSig = false;
  let usesIoStore = false;
  const baseChunkIds = new Set<string>();

  try {
    const baseFiles = fs
      .readdirSync(paksDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => ({ name: e.name, full: path.join(paksDir, e.name) }));

    for (const bf of baseFiles) {
      if (bf.name.toLowerCase().endsWith('.sig')) hasBaseSig = true;
      if (bf.name.toLowerCase().endsWith('.utoc')) usesIoStore = true;
    }

    const baseUtocs = baseFiles
      .filter((bf) => bf.name.toLowerCase().endsWith('.utoc') && bf.name.toLowerCase() !== 'global.utoc')
      .map((bf) => ({ ...bf, stat: fs.statSync(bf.full) }))
      .sort((a, b) => b.stat.size - a.stat.size)
      .slice(0, 20);

    for (const bu of baseUtocs) {
      const parsed = readUtocChunkIdsFast(bu.full);
      if (!parsed) continue;
      if (baseUtocVersion === null) {
        baseUtocVersion = parsed.version;
        primaryBaseUtocName = bu.name;
      }
      if (bu.stat.mtimeMs > baseLatestMtimeMs) {
        baseLatestMtimeMs = bu.stat.mtimeMs;
      }
      for (const cid of parsed.chunkIds) {
        baseChunkIds.add(cid);
      }
    }
  } catch {
    return [];
  }

  // Filter deployed mod pak/utoc files (skip LogicMods which are additive UE4SS blueprint actors)
  const deployedPaks = deployed.filter(
    (d) =>
      /\.(pak|utoc)$/i.test(d.relativePath) &&
      !/\/logicmods\//i.test(d.relativePath.replace(/\\/g, '/'))
  );
  if (deployedPaks.length === 0) return [];

  const isFullGameNotDemo =
    !/\b(demo|playtest|beta)\b/i.test(game.name) && !/\b(demo|playtest)\b/i.test(game.installPath);
  const hasSigBypass = frameworks.some((fw) => fw.installed && /sig|bypass|ue4ss/i.test(fw.id + ' ' + fw.name));
  const missingTrioPaks: string[] = [];
  const missingSigPaks: string[] = [];
  const inspectedUtocs = new Set<string>();

  for (const rec of deployedPaks) {
    const abs = path.join(game.installPath, rec.relativePath);
    if (!fs.existsSync(abs)) continue;
    const mod = modById.get(rec.modId);
    const modLabel = mod?.name || path.basename(rec.relativePath);
    const lower = abs.toLowerCase();

    if (lower.endsWith('.pak')) {
      const st = fs.statSync(abs);
      const stem = abs.slice(0, -4);
      if (usesIoStore && st.size < 4096) {
        if (!fs.existsSync(`${stem}.utoc`) || !fs.existsSync(`${stem}.ucas`)) {
          missingTrioPaks.push(`${path.basename(abs)} (${modLabel})`);
        }
      }
      if (hasBaseSig && !hasSigBypass && !fs.existsSync(`${stem}.sig`)) {
        missingSigPaks.push(`${path.basename(abs)} (${modLabel})`);
      }
      continue;
    }

    if (lower.endsWith('.utoc') && !inspectedUtocs.has(lower)) {
      inspectedUtocs.add(lower);
      const stem = abs.slice(0, -5);
      if (!fs.existsSync(`${stem}.ucas`)) {
        missingTrioPaks.push(`${path.basename(abs)} 缺少 .ucas (${modLabel})`);
        continue;
      }
      const modToc = parseModUtocEntries(abs);
      if (!modToc) continue;

      if (baseUtocVersion !== null && modToc.version !== baseUtocVersion) {
        items.push({
          id: `ue-utoc-ver-${rec.modId}`,
          category: 'mods',
          title: `虚幻引擎 IoStore 容器版本不匹配：${modLabel}`,
          status: 'fail',
          detail: `${path.basename(abs)} 为 IoStore v${modToc.version}，而当前游戏主包 ${primaryBaseUtocName} 为 v${baseUtocVersion}。`,
          recommendation: '该模组编译所用的虚幻引擎大版本与当前游戏不兼容，进游戏后会被忽略或直接闪退，请更换匹配当前游戏版本的模组。',
        });
        continue;
      }

      if (baseChunkIds.size === 0 || modToc.files.length === 0) continue;

      const uassets = modToc.files.filter((f) => /\.(uasset|umap)$/i.test(f.fileName));
      if (uassets.length === 0) continue;

      const matched = uassets.filter((f) => f.chunkId && baseChunkIds.has(f.chunkId));
      const matchedDirs = new Set(matched.map((f) => f.dirPath.toLowerCase()));
      const modHasAdditiveMeta = Boolean(
        mod?.files.some((f) => /(^|\/)(info\.json|scripts\/main\.lua)$/i.test(f.replace(/\\/g, '/')))
      );

      const vanillaCoreRe =
        /^(sk_|skm_|pbap_|pabp_|abp_|bp_|da_|dt_|mi_|sm_|wbp_|ga_|ge_|pc_|gm_)|_(skeleton|physicsasset|animbp)\.uasset$/i;
      const customNamespaceRe = /\/(mods|logicmods|custom|csm|plugins|user|addon)\b/i;

      const missingVanillaCore = uassets.filter((f) => {
        if (f.chunkId && baseChunkIds.has(f.chunkId)) return false;
        if (customNamespaceRe.test(f.fullPath)) return false;
        const inMatchedDir = matchedDirs.has(f.dirPath.toLowerCase());
        const inVanillaDir = /\/(characters|player|meshes|blueprints|cosmetics|hero|weapons|animations)\b/i.test(
          f.dirPath
        );
        return vanillaCoreRe.test(f.fileName) && (inMatchedDir || inVanillaDir);
      });

      const modMtimeMs = fs.statSync(abs).mtimeMs;
      const ageGapDays = baseLatestMtimeMs > 0 ? Math.floor((baseLatestMtimeMs - modMtimeMs) / 86_400_000) : 0;
      const isDemoModOnFullGame = isFullGameNotDemo && /\b(demo|playtest|beta)\b/i.test(modLabel);

      const isBrokenPartialReplacer = matched.length > 0 && missingVanillaCore.length >= 2;
      const isStaleFullReplacer =
        !modHasAdditiveMeta &&
        matched.length === 0 &&
        missingVanillaCore.length >= 2 &&
        (isDemoModOnFullGame || ageGapDays >= 30);
      const isStaleDemoReplacer =
        isDemoModOnFullGame && ageGapDays >= 14 && matched.length <= 1 && missingVanillaCore.length >= 1;

      if (isBrokenPartialReplacer || isStaleFullReplacer || isStaleDemoReplacer) {
        const sampleMissing = missingVanillaCore
          .slice(0, 3)
          .map((f) => f.fileName)
          .join('、');
        const dateNote =
          baseLatestMtimeMs > 0
            ? `（模组打包于 ${formatIsoDateShort(modMtimeMs)}，游戏主包更新于 ${formatIsoDateShort(baseLatestMtimeMs)}）`
            : '';
        items.push({
          id: `ue-utoc-stale-${rec.modId}`,
          category: 'mods',
          title: `虚幻模组可能已过时（资产与当前游戏版本不匹配）：${modLabel}`,
          status: 'warn',
          detail: `${path.basename(abs)} ${dateNote} 仅命中 ${matched.length}/${uassets.length} 个游戏本体资产，其尝试替换的 ${missingVanillaCore.length} 个核心资产（${sampleMissing}）在当前游戏主包 ${primaryBaseUtocName} 中已不存在或已重构。`,
          recommendation:
            '该模组大概率面向旧版或 Demo 构建，进游戏后可能完全不生效、穿模或闪退。请前往模组发布页下载适配当前游戏版本的新版（或角色槽位 CSM 版）。',
        });
      }
    }
  }

  if (missingTrioPaks.length > 0) {
    items.push({
      id: 'ue-iostore-incomplete',
      category: 'mods',
      title: `检测到 ${missingTrioPaks.length} 个虚幻 IoStore 模组缺少配套 .utoc / .ucas 文件`,
      status: 'fail',
      detail: `残缺模组：${missingTrioPaks.slice(0, 3).join('、')}`,
      recommendation: 'UE5 IoStore 模组必须同时包含同名的 .pak、.utoc、.ucas 三个文件才会生效，请重新下载完整压缩包安装。',
    });
  }

  if (missingSigPaks.length > 0) {
    items.push({
      id: 'ue-pak-missing-sig',
      category: 'mods',
      title: `游戏启用了 .pak 签名校验，${missingSigPaks.length} 个模组缺少 .sig 文件`,
      status: 'warn',
      detail: `缺少签名文件：${missingSigPaks.slice(0, 3).join('、')}`,
      recommendation: '部分虚幻游戏会忽略无 .sig 的模组，请安装签名绕过补丁（如 UE4SS / Sig Bypass）或复制游戏本体的 .sig 并改名为与模组 .pak 同名。',
    });
  }

  return items;
}

// ==================== 1. Setup Integrity & Pre-Launch Checker ====================

/**
 * Mod 部署结构 / 兼容性风险体检（静态）。
 *
 * 现有体检只验证「目录存在、运行库齐全、文件没丢」，于是刚塞进去的自制 Mod 即使资源包
 * 与游戏版本不兼容，也会照样拿 100 分。这里补上真正会导致「读取中闪退」的结构性检查：
 * - 0 字节残缺文件；
 * - Witcher 3：mods 根目录散落文件、mods/<mod> 下没有 content/、文件夹命名非法；
 * - Witcher 3：包含 .ws 脚本但未用 Script Merger 合并（读档闪退头号原因）；
 * - Witcher 3：.bundle 资源包位置不符合 mods/<mod>/content/ 结构。
 */
export function inspectModDeploymentRisks(
  game: GameConfig,
  mods: InstalledMod[],
  deployed: DeployedFileRecord[]
): PreflightCheckItem[] {
  const items: PreflightCheckItem[] = [];
  if (!game.installPath || !fs.existsSync(game.installPath) || deployed.length === 0) return items;

  const relOf = (rec: DeployedFileRecord): string => rec.relativePath.replace(/\\/g, '/');
  const root = game.installPath;

  const zeroByte = deployed.filter((rec) => {
    try {
      const stat = fs.statSync(path.join(root, rec.relativePath));
      return stat.isFile() && stat.size === 0;
    } catch {
      return false;
    }
  });
  if (zeroByte.length > 0) {
    items.push({
      id: 'mods-zero-byte-files',
      category: 'mods',
      title: `检测到 ${zeroByte.length} 个 0 字节部署文件`,
      status: 'fail',
      detail: `示例：${zeroByte.slice(0, 3).map((d) => d.relativePath).join('、')}`,
      recommendation:
        '0 字节文件通常是解压中断或杀毒软件拦截造成，游戏加载资源时会直接闪退，请重新部署或重新导入该 Mod。',
      fixAction: 'deploy',
    });
  } else {
    items.push({
      id: 'mods-file-size-ok',
      category: 'mods',
      title: `部署文件大小校验通过（${deployed.length} 个文件均非空）`,
      status: 'pass',
      detail: '未发现 0 字节或缺损的已部署文件。',
    });
  }

  const isWitcher =
    /witcher|巫师/i.test(game.name) ||
    /thewitcher3/i.test(game.installPath) ||
    (game.nexusDomain || '').toLowerCase() === 'thewitcher3';
  if (!isWitcher) return items;

  const modsRootPrefix = 'mods/';
  const inMods = deployed.map(relOf).filter((rel) => rel.toLowerCase().startsWith(modsRootPrefix));

  const looseFiles = inMods.filter((rel) => !rel.slice(modsRootPrefix.length).includes('/'));
  if (looseFiles.length > 0) {
    items.push({
      id: 'witcher-loose-files-in-mods-root',
      category: 'mods',
      title: `mods 根目录下有 ${looseFiles.length} 个散落文件（不在任何 Mod 文件夹内）`,
      status: 'warn',
      detail: `示例：${looseFiles.slice(0, 3).join('、')}`,
      recommendation:
        '《巫师3》只识别 mods/<Mod名>/content 结构；mods 根目录的说明.txt、图片等散落文件会被游戏扫描器忽略甚至干扰，建议从游戏目录删除或移入对应 Mod 文件夹。',
      fixAction: 'deploy',
    });
  }

  interface FolderStat {
    files: number;
    contentFiles: number;
    scriptFiles: number;
    bundlesOutsideContent: number;
    badName: boolean;
  }
  const folders = new Map<string, FolderStat>();
  for (const rel of inMods) {
    const rest = rel.slice(modsRootPrefix.length);
    const segments = rest.split('/');
    const folder = segments[0];
    if (!folder || segments.length < 2) continue;
    const sub = segments.slice(1).join('/');
    const stat = folders.get(folder) ?? {
      files: 0,
      contentFiles: 0,
      scriptFiles: 0,
      bundlesOutsideContent: 0,
      badName: false,
    };
    stat.files += 1;
    if (/^content\//i.test(sub)) stat.contentFiles += 1;
    if (/\.ws$/i.test(sub)) stat.scriptFiles += 1;
    if (/\.bundle$/i.test(sub) && !/^content\//i.test(sub)) stat.bundlesOutsideContent += 1;
    if (!/^mod[a-z0-9_\-]+$/i.test(folder)) stat.badName = true;
    folders.set(folder, stat);
  }

  const withoutContent = [...folders.entries()].filter(([, s]) => s.files > 0 && s.contentFiles === 0);
  if (withoutContent.length > 0) {
    items.push({
      id: 'witcher-mod-folder-without-content',
      category: 'mods',
      title: `${withoutContent.length} 个 Mod 文件夹里没有 content/ 目录`,
      status: 'warn',
      detail: `涉及：${withoutContent.slice(0, 4).map(([n]) => `mods/${n}`).join('、')}`,
      recommendation:
        '《巫师3》Mod 必须是 mods/<Mod名>/content/... 结构；只有散装文件（txt 说明、图片或直接放 .bundle）时游戏会认为这是残缺 Mod，可能读取阶段崩溃。',
    });
  }

  const bundlesOutside = [...folders.entries()].filter(([, s]) => s.bundlesOutsideContent > 0);
  if (bundlesOutside.length > 0) {
    items.push({
      id: 'witcher-bundle-outside-content',
      category: 'mods',
      title: `${bundlesOutside.length} 个 Mod 的 .bundle 资源包不在 content/ 目录下`,
      status: 'fail',
      detail: `涉及：${bundlesOutside.slice(0, 4).map(([n]) => `mods/${n}`).join('、')}`,
      recommendation:
        'Witcher 3 只从 mods/<Mod名>/content/ 读取 .bundle；位置放错会在加载资源包时直接闪退。请把 content/ 整体放到 Mod 文件夹下。',
    });
  }

  const scriptMods = [...folders.entries()].filter(([, s]) => s.scriptFiles > 0);
  if (scriptMods.length > 0) {
    items.push({
      id: 'witcher-scripts-need-merge',
      category: 'mods',
      title: `${scriptMods.length} 个 Mod 包含 .ws 脚本（需要 Script Merger 合并）`,
      status: scriptMods.length > 1 ? 'fail' : 'warn',
      detail: `涉及：${scriptMods.slice(0, 4).map(([n, s]) => `mods/${n} (${s.scriptFiles} 个脚本)`).join('、')}`,
      recommendation:
        '脚本类 Mod 必须用 Script Merger 合并冲突脚本，否则进入游戏读取存档时会闪退；多个脚本 Mod 直接叠放几乎必崩。',
    });
  }

  const badNames = [...folders.keys()].filter((name) => !/^mod[a-z0-9_\-]+$/i.test(name));
  if (badNames.length > 0) {
    items.push({
      id: 'witcher-bad-mod-folder-name',
      category: 'mods',
      title: `${badNames.length} 个 Mod 文件夹命名不符合规范`,
      status: 'warn',
      detail: `涉及：${badNames.slice(0, 4).map((n) => `mods/${n}`).join('、')}`,
      recommendation:
        '《巫师3》只稳定加载 mod 开头的纯英文/数字文件夹（如 modBikiniWardrobe）；空格、中文或特殊字符可能导致 Mod 不被识别或加载异常。',
    });
  }

  if (inMods.length > 0 && folders.size > 0 && withoutContent.length === 0 && bundlesOutside.length === 0) {
    items.push({
      id: 'witcher-structure-ok',
      category: 'mods',
      title: `Witcher 3 Mod 目录结构检查通过（${folders.size} 个 Mod）`,
      status: 'pass',
      detail: '所有已部署 Mod 均位于 mods/<Mod名>/content 结构下。',
    });
  }

  return items;
}

export function runLaunchPreflight(
  game: GameConfig,
  mods: InstalledMod[],
  deployed: DeployedFileRecord[],
  frameworks: FrameworkStatusItem[]
): PreflightReport {
  const items: PreflightCheckItem[] = [];
  const profile = game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];
  const enabledCount = profile?.enabledModIds.length ?? 0;

  // 1. Game installation directory & writeability
  if (!game.installPath) {
    items.push({
      id: 'game-dir-missing',
      category: 'game',
      title: '未绑定游戏安装目录',
      status: 'fail',
      detail: '尚未设置游戏根目录路径，Mod 无法部署生效，也无法启动游戏。',
      recommendation: '点击配置真实游戏目录，或一键创建本地测试沙盒体验完整流程。',
      fixAction: 'create-sandbox',
    });
  } else if (!fs.existsSync(game.installPath)) {
    items.push({
      id: 'game-dir-not-found',
      category: 'game',
      title: '游戏安装目录不存在',
      status: 'fail',
      detail: `配置的路径在磁盘上不存在：${game.installPath}`,
      recommendation: '请重新指定正确的游戏安装目录（可能移动了 Steam 库或更换了盘符）。',
      fixAction: 'edit-game',
    });
  } else {
    // Check write permission
    let writable = true;
    try {
      fs.accessSync(game.installPath, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
      writable = false;
    }

    const inProgramFiles = /\\program files( \(x86\))?\\/i.test(game.installPath);
    if (!writable) {
      items.push({
        id: 'game-dir-readonly',
        category: 'game',
        title: '游戏目录缺少写入权限',
        status: 'fail',
        detail: `无法向目录写入文件：${game.installPath}`,
        recommendation: '请关闭游戏残留进程、检查目录只读属性，或以管理员身份运行。',
      });
    } else if (inProgramFiles) {
      items.push({
        id: 'game-dir-uac',
        category: 'game',
        title: '游戏位于受 Windows UAC 保护的 Program Files 目录',
        status: 'warn',
        detail: game.installPath,
        recommendation:
          '部分老游戏或 Mod 框架在 Program Files 下可能因 UAC 权限无法写出配置文件，建议尽量安装到独立游戏盘（如 D:\\Games）。',
      });
    } else if (game.installPath.length > 180) {
      items.push({
        id: 'game-dir-long-path',
        category: 'game',
        title: '游戏路径过长（接近 Windows MAX_PATH 上限）',
        status: 'warn',
        detail: `当前路径长度 ${game.installPath.length} 字符，深层 Mod 文件可能触发找不到路径错误。`,
        recommendation: '建议缩短游戏目录层级，或在 Windows 中开启长路径支持。',
      });
    } else {
      items.push({
        id: 'game-dir-ok',
        category: 'game',
        title: '游戏安装目录有效且可读写',
        status: 'pass',
        detail: game.installPath,
      });
    }

    // 2. Game executable check
    if (!game.executablePath) {
      items.push({
        id: 'game-exe-missing',
        category: 'game',
        title: '未指定游戏主程序 (.exe)',
        status: 'warn',
        detail: '无法通过启动器直接拉起游戏进程及监听闪退退出码。',
        recommendation: '可在「游戏配置」中指定游戏主程序路径。',
        fixAction: 'edit-game',
      });
    } else {
      const exeAbs = path.isAbsolute(game.executablePath)
        ? game.executablePath
        : path.join(game.installPath, game.executablePath);
      if (fs.existsSync(exeAbs)) {
        items.push({
          id: 'game-exe-ok',
          category: 'game',
          title: '游戏主程序可执行文件存在',
          status: 'pass',
          detail: exeAbs,
        });
      } else {
        items.push({
          id: 'game-exe-not-found',
          category: 'game',
          title: '找不到配置的游戏主程序',
          status: 'fail',
          detail: `预期路径不存在：${exeAbs}`,
          recommendation: '请检查 Steam 文件完整性，或在「游戏配置」重新选择正确的 .exe。',
          fixAction: 'edit-game',
        });
      }
    }
  }

  // 3. Windows VC++ & DirectX runtime checks
  if (process.platform === 'win32') {
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    const vcFiles = ['vcruntime140.dll', 'msvcp140.dll', 'vcruntime140_1.dll'];
    const missingVc = vcFiles.filter((f) => !fs.existsSync(path.join(sys32, f)));
    if (missingVc.length > 0) {
      items.push({
        id: 'runtime-vcredist',
        category: 'environment',
        title: '缺少 Microsoft Visual C++ 2015–2022 运行库',
        status: 'fail',
        detail: `System32 中未检测到：${missingVc.join(', ')}`,
        recommendation: '缺少 VC++ 运行库会导致游戏或绝大多数 DLL 框架直接闪退 (0xC0000135)，请前往微软官网安装 x64 最新版。',
        fixAction: 'open-vcredist',
      });
    } else {
      items.push({
        id: 'runtime-vcredist-ok',
        category: 'environment',
        title: 'Visual C++ 2015–2022 x64 运行库完整',
        status: 'pass',
        detail: '已检测到 vcruntime140.dll、msvcp140.dll、vcruntime140_1.dll。',
      });
    }

    const hasD3d =
      fs.existsSync(path.join(sys32, 'd3d11.dll')) && fs.existsSync(path.join(sys32, 'dxgi.dll'));
    items.push({
      id: 'runtime-dx',
      category: 'environment',
      title: hasD3d ? 'DirectX 图形运行组件正常' : 'DirectX 组件检测异常',
      status: hasD3d ? 'pass' : 'warn',
      detail: hasD3d
        ? '已检测到 d3d11.dll 与 dxgi.dll。'
        : '未在 System32 找到标准 DirectX 组件，可能影响 3D 游戏启动。',
    });
  }

  // 4. Engine Framework & doorstop_config.ini deep check
  for (const fw of frameworks) {
    items.push({
      id: `fw-${fw.id}`,
      category: 'framework',
      title: fw.installed ? `核心框架已就绪：${fw.name}` : `核心框架未安装：${fw.name}`,
      status: fw.installed ? 'pass' : enabledCount > 0 ? 'fail' : 'warn',
      detail: fw.installed
        ? `检测到：${fw.detectedPath ?? '已就绪'}`
        : `未检测到 ${fw.name}，已启用的 Mod 可能完全无法加载生效。`,
      recommendation: fw.installed ? undefined : `点击一键安装 ${fw.name} 至 ${fw.targetHint}。`,
      fixAction: !fw.installed && fw.canAutoInstall ? 'install-framework' : undefined,
      fixPayload: fw.id,
    });
  }

  if (game.engine === 'bepinex' && game.installPath && fs.existsSync(game.installPath)) {
    const doorstopIni = path.join(game.installPath, 'doorstop_config.ini');
    if (fs.existsSync(doorstopIni)) {
      const content = fs.readFileSync(doorstopIni, 'utf-8');
      if (/^\s*enabled\s*=\s*false/im.test(content)) {
        items.push({
          id: 'bepinex-doorstop-disabled',
          category: 'framework',
          title: 'doorstop_config.ini 中 BepInEx 注入开关被关闭',
          status: 'fail',
          detail: '检测到 enabled=false，游戏启动时 BepInEx 不会加载任何 Mod。',
          recommendation: '请将 doorstop_config.ini 中的 enabled=false 改为 enabled=true，或重新部署 BepInExPack。',
          fixAction: 'install-framework',
          fixPayload: 'bepinex',
        });
      }
    }
  }

  // 5. Pending changes, broken/quarantined deployed files, dependencies, DLL conflicts
  if (game.hasPendingChanges) {
    items.push({
      id: 'mods-pending-deploy',
      category: 'mods',
      title: '存在尚未部署生效的 Mod 变更',
      status: 'warn',
      detail: '你修改了 Mod 开关、加载顺序或目标目录，但尚未同步到游戏目录。',
      recommendation: '点击「部署生效」将最新方案写入游戏目录。',
      fixAction: 'deploy',
    });
  }

  if (game.installPath && fs.existsSync(game.installPath) && deployed.length > 0) {
    const missingDeployed = deployed.filter(
      (rec) => !fs.existsSync(path.join(game.installPath, rec.relativePath))
    );
    if (missingDeployed.length > 0) {
      items.push({
        id: 'mods-missing-deployed-files',
        category: 'mods',
        title: `检测到 ${missingDeployed.length} 个已部署文件丢失（可能被杀毒软件隔离）`,
        status: 'fail',
        detail: `缺失文件示例：${missingDeployed.slice(0, 3).map((d) => d.relativePath).join('、')}`,
        recommendation: '请检查 Windows Defender / 杀毒软件拦截记录并将目录加白，随后点击「重新部署」修复。',
        fixAction: 'deploy',
      });
    } else {
      items.push({
        id: 'mods-deployed-intact',
        category: 'mods',
        title: `已部署文件完整性校验通过 (${deployed.length} 个文件)`,
        status: 'pass',
        detail: '所有已部署的 Mod 文件均完整存在于游戏目录中。',
      });
    }
  }

  const depIssues = computeDependencyIssues(mods, profile);
  if (depIssues.length > 0) {
    items.push({
      id: 'mods-missing-deps',
      category: 'mods',
      title: `存在 ${depIssues.length} 项前置依赖缺失、未启用或版本过低`,
      status: 'fail',
      detail: `涉及前置：${depIssues
        .slice(0, 4)
        .map((d) =>
          d.status === 'outdated' && d.requiredVersion
            ? `${d.depFullName} (需 v${d.requiredVersion})`
            : d.depFullName
        )
        .join('、')}`,
      recommendation: '缺少前置依赖是 Mod 启动崩溃的头号原因，点击立即自动补齐。',
      fixAction: 'resolve-deps',
    });
  } else if (enabledCount > 0) {
    items.push({
      id: 'mods-deps-ok',
      category: 'mods',
      title: '已启用 Mod 前置依赖均已满足',
      status: 'pass',
      detail: `已校验当前方案中 ${enabledCount} 个已启用 Mod 的依赖关系。`,
    });
  }

  const conflicts = computeConflicts(mods, profile);
  const criticalConflicts = conflicts.filter((c) => /\.(dll|exe|esm|esp|pak)$/i.test(c.filePath));
  if (criticalConflicts.length > 0) {
    items.push({
      id: 'mods-critical-conflicts',
      category: 'mods',
      title: `存在 ${criticalConflicts.length} 处高风险二进制/插件文件覆盖冲突`,
      status: 'warn',
      detail: `冲突文件：${criticalConflicts.slice(0, 3).map((c) => c.filePath).join('、')}`,
      recommendation: 'DLL 或 Pak 同名覆盖容易造成闪退，建议前往「冲突与顺序」确认覆盖优先级或禁用其一。',
      fixAction: 'open-conflicts',
    });
  } else if (conflicts.length > 0) {
    items.push({
      id: 'mods-minor-conflicts',
      category: 'mods',
      title: `存在 ${conflicts.length} 处配置/素材文件覆盖`,
      status: 'warn',
      detail: `冲突路径：${conflicts.slice(0, 3).map((c) => c.filePath).join('、')}`,
      recommendation: '可在「冲突与顺序」确认最终生效的 Mod 优先级是否符合预期。',
      fixAction: 'open-conflicts',
    });
  }

  // 6. Universal Unreal Engine 4/5 Pak & IoStore (.utoc) compatibility / staleness audit
  const ueChecks = inspectUnrealPakCompatibility(game, mods, deployed, frameworks);
  items.push(...ueChecks);

  // 7. 真实部署结构风险（0 字节、Witcher 3 mods 结构 / 脚本合并 / 资源包位置）
  items.push(...inspectModDeploymentRisks(game, mods, deployed));

  // 8. 崩溃历史 & 「新部署未验证」——静态体检不能替游戏做启动验证，这里必须如实说明
  const lastCrashTs = game.lastCrashAt ? Date.parse(game.lastCrashAt) : 0;
  const lastHealthyTs = game.lastHealthyLaunchAt ? Date.parse(game.lastHealthyLaunchAt) : 0;
  const crashUnresolved = lastCrashTs > 0 && lastCrashTs > lastHealthyTs;
  const lastDeployTs = game.lastDeployedAt ? Date.parse(game.lastDeployedAt) : 0;
  const lastLaunchTs = game.lastLaunchAt ? Date.parse(game.lastLaunchAt) : 0;
  const deployUntested = deployed.length > 0 && enabledCount > 0 && lastDeployTs > lastLaunchTs;

  if (crashUnresolved) {
    items.push({
      id: 'mods-recent-crash-after-deploy',
      category: 'mods',
      title: `上次启动在加载阶段异常退出（${game.lastCrashCode || '非零退出码'}）`,
      status: 'warn',
      detail:
        '体检只能验证目录、运行库、前置依赖与文件完整性，无法静态判断资源包版本或脚本是否兼容。刚部署过 Mod 后闪退时，不应把「体检通过」当作没问题。',
      recommendation:
        '请前往「崩溃诊断」用 50/50 二分法定位：先禁用最近新增的 Mod 再启动；能进游戏说明就是它，进不去继续对半排查。',
    });
  } else if (deployUntested) {
    items.push({
      id: 'mods-deploy-untested',
      category: 'mods',
      title: '本次新部署的 Mod 尚未经过启动验证',
      status: 'warn',
      detail:
        '静态体检已通过目录 / 依赖 / 文件完整性检查，但无法验证 .bundle、.pak 等资源包与当前游戏版本是否兼容。',
      recommendation:
        '建议先启动一次游戏，确认能进主菜单并正常读取存档；若读取中闪退，用「崩溃诊断 → 50/50 二分法」快速定位。',
    });
  }

  const passCount = items.filter((i) => i.status === 'pass').length;
  const warnCount = items.filter((i) => i.status === 'warn').length;
  const failCount = items.filter((i) => i.status === 'fail').length;
  const total = Math.max(1, items.length);
  const rawScore = Math.round(((passCount + warnCount * 0.55) / total) * 100);
  let score = Math.max(0, Math.min(100, failCount > 0 ? Math.min(rawScore, 78) : rawScore));
  // 部署后发生过「未恢复的启动闪退」时，体检分数不应再显示满分：静态检查无法证明 Mod 兼容性
  if (crashUnresolved) {
    score = Math.min(score, 68);
  }

  return {
    gameId: game.id,
    checkedAt: new Date().toISOString(),
    score,
    passCount,
    warnCount,
    failCount,
    items,
  };
}

// ==================== 2. Automatic Crash Log Discovery & Deep Analyzer ====================

function decodeLogBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf-8');
  }
  // Heuristic UTF-16LE detection (common for Windows crash dumps / UE XML without BOM)
  const sampleLen = Math.min(buf.length, 512);
  let zeroOdd = 0;
  for (let i = 1; i < sampleLen; i += 2) {
    if (buf[i] === 0) zeroOdd++;
  }
  if (sampleLen >= 32 && zeroOdd > sampleLen * 0.25) {
    return buf.toString('utf16le');
  }
  return buf.toString('utf-8');
}

export function readCrashLogSmart(filePath: string): { content: string; sizeBytes: number } {
  const stat = fs.statSync(filePath);
  const sizeBytes = stat.size;
  if (sizeBytes <= 512 * 1024) {
    return { content: decodeLogBuffer(fs.readFileSync(filePath)), sizeBytes };
  }
  // Stream only head (64 KB) + tail (256 KB) for huge log files so analysis never OOMs or hangs
  const headSize = 64 * 1024;
  const tailSize = 256 * 1024;
  const fd = fs.openSync(filePath, 'r');
  try {
    const headBuf = Buffer.alloc(headSize);
    const tailBuf = Buffer.alloc(tailSize);
    const headRead = fs.readSync(fd, headBuf, 0, headSize, 0);
    const tailOffset = Math.max(headRead, sizeBytes - tailSize);
    const tailRead = fs.readSync(fd, tailBuf, 0, tailSize, tailOffset);
    const headStr = decodeLogBuffer(headBuf.subarray(0, headRead));
    const tailStr = decodeLogBuffer(tailBuf.subarray(0, tailRead));
    return {
      content: `${headStr}\n... [省略中间日志 ${Math.round((sizeBytes - headRead - tailRead) / 1024)} KB] ...\n${tailStr}`,
      sizeBytes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function detectLogFormat(fileName: string, content: string): CrashLogAnalysis['logFormat'] {
  const lower = fileName.toLowerCase();
  if (lower.includes('eventlog') || /faulting application name:|providername\s*:\s*(\.net runtime|application error)/i.test(content)) {
    return 'winevent';
  }
  if (lower.includes('smapi') || lower.startsWith('nullplayer') || /\[\d{2}:\d{2}:\d{2}\s+(info|trace|warn|error|alert)\s+smapi\]|stardewvalley\.program/i.test(content)) {
    return 'smapi';
  }
  if (lower.includes('logoutput') || /\[info\s*:\s*bepinex\]/i.test(content)) return 'bepinex';
  if (lower.includes('ue4ss') || lower.includes('crashcontext') || /lowlevelfatalerror|crashcontext|unreal engine/i.test(content)) {
    return 'unreal';
  }
  if (lower.includes('reframework') || /reframework/i.test(content)) return 'reframework';
  if (/crash logger|buffout|skyrimse|starfield\.exe|skse|sfse|f4se/i.test(content)) return 'bethesda';
  if (lower.includes('player.log') || /unityplayer\.dll|mono path/i.test(content)) return 'unity';
  return 'generic';
}

function collectWindowsCrashEventLog(game: GameConfig, userDataDir?: string): DiscoveredCrashLog | null {
  if (process.platform !== 'win32' || !userDataDir) return null;
  const targets = new Set<string>();
  if (game.executablePath) {
    const base = path.basename(game.executablePath).toLowerCase();
    if (base.endsWith('.exe')) targets.add(base);
  }
  const gameSig = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();
  if (/413150|stardew/.test(gameSig)) {
    targets.add('stardewmoddingapi.exe');
    targets.add('stardew valley.exe');
  }
  if (/489830|skyrim/.test(gameSig)) {
    targets.add('skse64_loader.exe');
    targets.add('skyrimse.exe');
  }
  if (/377160|fallout\s*4|fallout4/.test(gameSig)) {
    targets.add('f4se_loader.exe');
    targets.add('fallout4.exe');
  }
  if (/1716740|starfield/.test(gameSig)) {
    targets.add('sfse_loader.exe');
    targets.add('starfield.exe');
  }
  if (/1091500|cyberpunk/.test(gameSig)) targets.add('cyberpunk2077.exe');
  if (/1245620|elden/.test(gameSig)) {
    targets.add('eldenring.exe');
    targets.add('modengine2_launcher.exe');
  }
  if (/1086940|baldur|bg3/.test(gameSig)) {
    targets.add('bg3.exe');
    targets.add('bg3_dx11.exe');
  }
  if (game.installPath && fs.existsSync(game.installPath)) {
    for (const loader of [
      'StardewModdingAPI.exe',
      'skse64_loader.exe',
      'f4se_loader.exe',
      'sfse_loader.exe',
      'nvse_loader.exe',
      'modengine2_launcher.exe',
    ]) {
      if (fs.existsSync(path.join(game.installPath, loader))) {
        targets.add(loader.toLowerCase());
      }
    }
  }
  if (targets.size === 0) return null;

  try {
    const ps = `
$ErrorActionPreference = 'SilentlyContinue'
$since = (Get-Date).AddDays(-7)
$events = Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error','.NET Runtime'; StartTime=$since} -MaxEvents 40
$out = foreach ($e in $events) {
  [PSCustomObject]@{
    Time = $e.TimeCreated.ToString('o')
    Provider = $e.ProviderName
    Message = [string]$e.Message
  }
}
$out | ConvertTo-Json -Compress
`;
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps],
      { timeout: 4500, encoding: 'utf-8', windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    ).trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const list: Array<{ Time?: string; Provider?: string; Message?: string }> = Array.isArray(parsed)
      ? parsed
      : [parsed];

    const matched = list.filter((ev) => {
      const msg = (ev?.Message || '').toLowerCase();
      if (!msg) return false;
      for (const exe of targets) {
        if (msg.includes(exe)) return true;
      }
      return false;
    });
    if (matched.length === 0) return null;

    const eventDir = path.join(userDataDir, 'crash-events', game.id);
    fs.mkdirSync(eventDir, { recursive: true });
    const outFile = path.join(eventDir, 'Windows_EventLog_Crash.txt');
    const text = matched
      .slice(0, 8)
      .map(
        (ev) =>
          `=== [${ev.Time || ''}] ProviderName: ${ev.Provider || 'Application'} ===\n${(ev.Message || '').trim()}`
      )
      .join('\n\n');
    fs.writeFileSync(outFile, text, 'utf-8');
    const latestIso = matched[0]?.Time || new Date().toISOString();
    return {
      filePath: outFile,
      fileName: 'Windows_EventLog_Crash.txt',
      relativeLocation: 'Windows 应用程序事件日志 (近7天)',
      sizeBytes: Buffer.byteLength(text, 'utf-8'),
      modifiedAt: latestIso,
      logFormat: 'winevent',
    };
  } catch {
    return null;
  }
}

export function discoverCrashLogsForGame(game: GameConfig, userDataDir?: string): DiscoveredCrashLog[] {
  const found: DiscoveredCrashLog[] = [];
  const seen = new Set<string>();

  const tryAddFile = (absPath: string, relativeLocation: string) => {
    const norm = path.resolve(absPath).toLowerCase();
    if (seen.has(norm)) return;
    try {
      if (!fs.existsSync(absPath)) return;
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size === 0 || stat.size > 200 * 1024 * 1024) return;
      seen.add(norm);
      const { content } = readCrashLogSmart(absPath);
      found.push({
        filePath: absPath,
        fileName: path.basename(absPath),
        relativeLocation,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        logFormat: detectLogFormat(path.basename(absPath), content.slice(0, 3000)),
      });
    } catch {
      // skip unreadable
    }
  };

  const logFilePattern =
    /(logoutput|crash|error|player|ue4ss|doorstop|reframework|smapi|nullplayer|skse|f4se|sfse|nvse|buffout|red4ext|redscript|cyber_engine_tweaks|melon|latest|client|output_log|crashcontext|lovely).*\.(log|txt|xml|runtime-xml|rpt|crash)$/i;
  const interestingDirPattern =
    /^(bepinex|saved|crashes|crash|logs|log|errorlogs|skse|sfse|f4se|nvse|crashreports|reframework|melonloader|bin|x64|plugins|cyber_engine_tweaks|red4ext|r6|data|netscriptframework|tmodloader|lovely|modengine2|reportqueue|mods)$/i;

  const scanDirLogs = (dir: string, labelPrefix: string, maxDepth = 3, depth = 0) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile()) {
          if (logFilePattern.test(entry.name)) {
            tryAddFile(full, labelPrefix);
          }
        } else if (entry.isDirectory() && depth < maxDepth) {
          // Inside Crashes/CrashReports/ErrorLogs/ReportQueue, also descend into timestamped crash subfolders!
          const parentName = path.basename(dir).toLowerCase();
          const insideCrashBucket =
            parentName === 'crashes' ||
            parentName === 'crashreports' ||
            parentName === 'errorlogs' ||
            parentName === 'reportqueue' ||
            parentName === 'crash';
          if (interestingDirPattern.test(entry.name) || insideCrashBucket) {
            scanDirLogs(full, `${labelPrefix}/${entry.name}`, maxDepth, depth + 1);
          }
        }
      }
    } catch {
      // skip
    }
  };

  // 1. Windows Application Event Log (captures instant startup crashes before game writes its own log!)
  const winEvent = collectWindowsCrashEventLog(game, userDataDir);
  if (winEvent) {
    seen.add(path.resolve(winEvent.filePath).toLowerCase());
    found.push(winEvent);
  }

  // 2. Game install directory
  if (game.installPath && fs.existsSync(game.installPath)) {
    tryAddFile(path.join(game.installPath, 'BepInEx', 'LogOutput.log'), '游戏目录/BepInEx');
    tryAddFile(path.join(game.installPath, 'BepInEx', 'ErrorLog.txt'), '游戏目录/BepInEx');
    tryAddFile(path.join(game.installPath, 'MelonLoader', 'Latest.log'), '游戏目录/MelonLoader');
    tryAddFile(path.join(game.installPath, 'UE4SS.log'), '游戏目录');
    tryAddFile(path.join(game.installPath, 'reframework_log.txt'), '游戏目录');
    tryAddFile(path.join(game.installPath, 'Player.log'), '游戏目录');
    tryAddFile(
      path.join(game.installPath, 'bin', 'x64', 'plugins', 'cyber_engine_tweaks', 'cyber_engine_tweaks.log'),
      '游戏目录/CET'
    );
    tryAddFile(path.join(game.installPath, 'red4ext', 'logs', 'red4ext.log'), '游戏目录/red4ext');
    tryAddFile(path.join(game.installPath, 'r6', 'logs', 'redscript_r6.log'), '游戏目录/r6');
    scanDirLogs(game.installPath, '游戏目录', 4);
  }

  // 3. Build strict matching rules so "Stardew Valley" never falsely matches "Monument Valley 3"
  const home = os.homedir();
  const gameSig = `${game.steamAppId || ''} ${game.nexusDomain || ''} ${game.name}`.toLowerCase();
  const rawWords = game.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  const compactName = game.name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const exactCompactCandidates = new Set<string>();
  if (compactName.length >= 4) exactCompactCandidates.add(compactName);
  if (game.nexusDomain && game.nexusDomain.length >= 4) {
    exactCompactCandidates.add(game.nexusDomain.toLowerCase());
  }
  const firstModSeg = (game.modSubdir || '').replace(/\\/g, '/').split('/')[0]?.toLowerCase() || '';
  if (game.engine === 'unreal' && firstModSeg && firstModSeg !== 'content' && firstModSeg.length >= 2) {
    exactCompactCandidates.add(firstModSeg);
  }
  const matchesGameFolder = (folderName: string) => {
    const compact = folderName.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!compact || compact.length < 2) return false;
    for (const cand of exactCompactCandidates) {
      if (compact === cand || (cand.length >= 5 && compact.includes(cand)) || (compact.length >= 5 && cand.includes(compact))) {
        return true;
      }
    }
    if (rawWords.length >= 2) {
      return rawWords.every((w) => compact.includes(w));
    }
    return false;
  };

  const hasMatchRules = exactCompactCandidates.size > 0 || rawWords.length >= 2;

  // 4. %APPDATA% (Roaming): Stardew Valley SMAPI-latest.txt / NullPlayer_*.txt, Balatro Lovely, etc.
  const appDataRoaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  if (/413150|stardew/.test(gameSig)) {
    scanDirLogs(path.join(appDataRoaming, 'StardewValley', 'ErrorLogs'), 'AppData/StardewValley/ErrorLogs', 2);
  }
  if (/2379780|balatro/.test(gameSig)) {
    scanDirLogs(path.join(appDataRoaming, 'Balatro', 'Mods', 'lovely', 'log'), 'AppData/Balatro/lovely', 2);
  }
  if (fs.existsSync(appDataRoaming) && hasMatchRules) {
    try {
      for (const entry of fs.readdirSync(appDataRoaming, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (matchesGameFolder(entry.name)) {
          scanDirLogs(path.join(appDataRoaming, entry.name), `AppData/${entry.name}`, 3);
        }
      }
    } catch {
      // ignore
    }
  }

  // 5. %LOCALAPPDATA% (Local): Unreal Saved/Crashes & Logs, Cyberpunk REDEngine, BG3 Larian Studios, etc.
  const appDataLocal = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  if (/1091500|cyberpunk/.test(gameSig)) {
    scanDirLogs(path.join(appDataLocal, 'REDEngine', 'ReportQueue'), 'LocalAppData/REDEngine/ReportQueue', 2);
  }
  if (/1086940|baldur|bg3/.test(gameSig)) {
    scanDirLogs(path.join(appDataLocal, 'Larian Studios', "Baldur's Gate 3"), "LocalAppData/Baldur's Gate 3", 3);
  }
  if (fs.existsSync(appDataLocal) && hasMatchRules) {
    try {
      for (const entry of fs.readdirSync(appDataLocal, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (matchesGameFolder(entry.name)) {
          scanDirLogs(path.join(appDataLocal, entry.name), `LocalAppData/${entry.name}`, 4);
        }
      }
    } catch {
      // ignore
    }
  }

  // 6. Documents/My Games/<GameName> (SKSE, F4SE, SFSE, tModLoader...)
  const myGamesRoot = path.join(home, 'Documents', 'My Games');
  if (fs.existsSync(myGamesRoot) && hasMatchRules) {
    try {
      for (const entry of fs.readdirSync(myGamesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (matchesGameFolder(entry.name)) {
          scanDirLogs(path.join(myGamesRoot, entry.name), `My Games/${entry.name}`, 3);
        }
      }
    } catch {
      // ignore
    }
  }

  // 7. AppData/LocalLow (Unity Player.log / Player-prev.log / Crashes)
  const localLow = path.join(home, 'AppData', 'LocalLow');
  if (fs.existsSync(localLow) && hasMatchRules) {
    try {
      for (const vendor of fs.readdirSync(localLow, { withFileTypes: true })) {
        if (!vendor.isDirectory()) continue;
        const vendorDir = path.join(localLow, vendor.name);
        try {
          for (const prod of fs.readdirSync(vendorDir, { withFileTypes: true })) {
            if (!prod.isDirectory()) continue;
            if (matchesGameFolder(prod.name)) {
              tryAddFile(
                path.join(vendorDir, prod.name, 'Player.log'),
                `LocalLow/${vendor.name}/${prod.name}`
              );
              tryAddFile(
                path.join(vendorDir, prod.name, 'Player-prev.log'),
                `LocalLow/${vendor.name}/${prod.name}`
              );
              scanDirLogs(
                path.join(vendorDir, prod.name, 'Crashes'),
                `LocalLow/${vendor.name}/${prod.name}/Crashes`,
                2
              );
            }
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  // 8. Isolated sample crash logs (never pollutes real game directories)
  if (userDataDir) {
    const sampleDir = path.join(userDataDir, 'sample-logs', game.id);
    if (fs.existsSync(sampleDir)) {
      scanDirLogs(sampleDir, '内置模拟日志', 1);
    }
  }

  return found
    .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime())
    .slice(0, 25);
}

export function analyzeCrashLogContent(
  rawText: string,
  installedMods: InstalledMod[],
  meta: { fileName: string; filePath?: string; fileModifiedAt?: string }
): CrashLogAnalysis {
  // Trim extremely large logs to first 40KB + last 120KB (crash stack is usually at the tail)
  const text =
    rawText.length > 200_000
      ? `${rawText.slice(0, 40_000)}\n...\n${rawText.slice(-120_000)}`
      : rawText;

  const lines = text.split(/\r?\n/);
  const logFormat = detectLogFormat(meta.fileName, text.slice(0, 4000));

  // 1. Match known crash patterns
  const findings: CrashSignatureMatch[] = [];
  for (const rule of CRASH_RULES) {
    const matchedLines: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (rule.patterns.some((re) => re.test(line))) {
        const cleaned = line.trim();
        if (cleaned && !matchedLines.includes(cleaned)) {
          matchedLines.push(cleaned.slice(0, 240));
          if (matchedLines.length >= 4) break;
        }
      }
    }
    if (matchedLines.length > 0) {
      findings.push({
        id: rule.id,
        severity: rule.severity,
        title: rule.title,
        cause: rule.cause,
        solution: rule.solution,
        evidenceLines: matchedLines,
      });
    }
  }

  // 2. Extract high-signal error lines for quick preview
  const errorLineRegex =
    /(\[error|\[fatal|\[alert|exception:|exception info:|innerexception:|faulting application|faulting module|exception code:|access violation|fatal error|failed to create graphics|crash|unhandled|missingmethod|filenotfound|failed to load|could not load|could not be added to your game|requires mods which aren't installed)/i;
  const errorLines: string[] = [];
  for (const line of lines) {
    if (errorLineRegex.test(line)) {
      const trimmed = line.trim();
      if (trimmed.length > 8 && !errorLines.includes(trimmed)) {
        errorLines.push(trimmed.slice(0, 260));
      }
    }
  }

  // 3. Cross-reference installed mods against error context & full log
  const errorContextLower = errorLines.join('\n').toLowerCase();
  const fullLower = text.toLowerCase();
  const suspects: SuspectModMatch[] = [];

  for (const mod of installedMods) {
    const tokens = new Set<string>();
    const cleanName = mod.name.trim();
    if (cleanName.length >= 4) tokens.add(cleanName.toLowerCase());
    if (mod.fullName && mod.fullName.length >= 4) {
      tokens.add(mod.fullName.toLowerCase());
      const parts = mod.fullName.split('-');
      if (parts[1] && parts[1].length >= 4) tokens.add(parts[1].toLowerCase());
    }

    for (const f of mod.files) {
      const target = resolveModFileTargetPath(mod, f);
      const base = path.basename(target).toLowerCase();
      const stem = path.basename(target, path.extname(target)).toLowerCase();
      if (/\.(dll|pak|esp|esm|lua|so|asi)$/i.test(base) && stem.length >= 4) {
        tokens.add(base);
        tokens.add(stem);
      }
    }

    let errorHits = 0;
    let totalHits = 0;
    const matchedTokens: string[] = [];

    for (const tok of tokens) {
      if (tok === 'bepinex' || tok === 'plugins' || tok === 'manifest.json' || tok === 'readme.md') {
        continue;
      }
      if (errorContextLower.includes(tok)) {
        errorHits += 3;
        if (!matchedTokens.includes(tok)) matchedTokens.push(tok);
      }
      const occurrences = fullLower.split(tok).length - 1;
      if (occurrences > 0) {
        totalHits += Math.min(occurrences, 10);
        if (!matchedTokens.includes(tok)) matchedTokens.push(tok);
      }
    }

    if (errorHits > 0 || totalHits >= 2) {
      const score = errorHits * 4 + totalHits;
      suspects.push({
        modId: mod.id,
        modName: mod.name,
        version: mod.version,
        confidence: errorHits >= 3 ? 'high' : errorHits > 0 || totalHits >= 4 ? 'medium' : 'low',
        hits: score,
        matchedTokens: matchedTokens.slice(0, 4),
      });
    }
  }

  suspects.sort((a, b) => b.hits - a.hits);

  let summary = '';
  if (findings.length > 0 && suspects.length > 0) {
    summary = `识别到 ${findings.length} 类明确崩溃特征（首要原因：${findings[0].title}），并高度关联已安装 Mod「${suspects[0].modName}」。`;
  } else if (findings.length > 0) {
    summary = `识别到 ${findings.length} 类异常特征：${findings[0].title}。建议按下方修复建议逐步排查。`;
  } else if (suspects.length > 0) {
    summary = `日志未命中常见致命异常签名，但错误上下文中频繁提及已安装 Mod「${suspects[0].modName}」。`;
  } else if (errorLines.length > 0) {
    summary = `提取到 ${errorLines.length} 条报错记录，但未指向具体单一 Mod，建议启用「50/50 二分法排查」精准定位。`;
  } else {
    summary = '该日志未发现明显崩溃异常关键字，可能是正常启动日志或引擎未写入崩溃堆栈。';
  }

  return {
    id: `diag_${crypto.randomBytes(4).toString('hex')}`,
    fileName: meta.fileName,
    filePath: meta.filePath,
    fileModifiedAt: meta.fileModifiedAt,
    fileSizeBytes: Buffer.byteLength(rawText, 'utf-8'),
    logFormat,
    analyzedAt: new Date().toISOString(),
    summary,
    findings,
    suspectMods: suspects.slice(0, 6),
    errorExcerpts: errorLines.slice(-24),
  };
}
