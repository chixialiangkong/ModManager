import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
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

// ==================== 1. Setup Integrity & Pre-Launch Checker ====================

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

  const passCount = items.filter((i) => i.status === 'pass').length;
  const warnCount = items.filter((i) => i.status === 'warn').length;
  const failCount = items.filter((i) => i.status === 'fail').length;
  const total = Math.max(1, items.length);
  const rawScore = Math.round(((passCount + warnCount * 0.55) / total) * 100);
  const score = Math.max(0, Math.min(100, failCount > 0 ? Math.min(rawScore, 78) : rawScore));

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

function detectLogFormat(fileName: string, content: string): CrashLogAnalysis['logFormat'] {
  const lower = fileName.toLowerCase();
  if (lower.includes('logoutput') || /\[info\s*:\s*bepinex\]/i.test(content)) return 'bepinex';
  if (lower.includes('ue4ss') || /lowlevelfatalerror|crashcontext|unreal engine/i.test(content)) {
    return 'unreal';
  }
  if (lower.includes('reframework') || /reframework/i.test(content)) return 'reframework';
  if (/crash logger|buffout|skyrimse|starfield\.exe|skse|sfse/i.test(content)) return 'bethesda';
  if (lower.includes('player.log') || /unityplayer\.dll|mono path/i.test(content)) return 'unity';
  return 'generic';
}

export function discoverCrashLogsForGame(game: GameConfig): DiscoveredCrashLog[] {
  const found: DiscoveredCrashLog[] = [];
  const seen = new Set<string>();

  const tryAddFile = (absPath: string, relativeLocation: string) => {
    const norm = path.resolve(absPath).toLowerCase();
    if (seen.has(norm)) return;
    try {
      if (!fs.existsSync(absPath)) return;
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size === 0 || stat.size > 15 * 1024 * 1024) return;
      seen.add(norm);
      const sample = fs.readFileSync(absPath, 'utf-8').slice(0, 2000);
      found.push({
        filePath: absPath,
        fileName: path.basename(absPath),
        relativeLocation,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        logFormat: detectLogFormat(path.basename(absPath), sample),
      });
    } catch {
      // skip unreadable
    }
  };

  const scanDirLogs = (dir: string, labelPrefix: string, maxDepth = 3, depth = 0) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile()) {
          if (
            /(logoutput|crash|error|player|ue4ss|doorstop|reframework|smapi).*\.(log|txt|xml)$/i.test(
              entry.name
            )
          ) {
            tryAddFile(full, labelPrefix);
          }
        } else if (entry.isDirectory() && depth < maxDepth) {
          if (/^(bepinex|saved|crashes|logs|skse|sfse|f4se|crashreports|reframework)$/i.test(entry.name)) {
            scanDirLogs(full, `${labelPrefix}/${entry.name}`, maxDepth, depth + 1);
          }
        }
      }
    } catch {
      // skip
    }
  };

  if (game.installPath && fs.existsSync(game.installPath)) {
    tryAddFile(path.join(game.installPath, 'BepInEx', 'LogOutput.log'), '游戏目录/BepInEx');
    tryAddFile(path.join(game.installPath, 'BepInEx', 'ErrorLog.txt'), '游戏目录/BepInEx');
    tryAddFile(path.join(game.installPath, 'UE4SS.log'), '游戏目录');
    tryAddFile(path.join(game.installPath, 'reframework_log.txt'), '游戏目录');
    tryAddFile(path.join(game.installPath, 'Player.log'), '游戏目录');
    scanDirLogs(game.installPath, '游戏目录', 3);
  }

  // Standard Windows Documents/My Games/<GameName> & AppData/LocalLow Unity logs
  const home = os.homedir();
  const gameNameTokens = game.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4);

  const myGamesRoot = path.join(home, 'Documents', 'My Games');
  if (fs.existsSync(myGamesRoot) && gameNameTokens.length > 0) {
    try {
      for (const entry of fs.readdirSync(myGamesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const lower = entry.name.toLowerCase();
        if (gameNameTokens.some((tok) => lower.includes(tok))) {
          scanDirLogs(path.join(myGamesRoot, entry.name), `My Games/${entry.name}`, 2);
        }
      }
    } catch {
      // ignore
    }
  }

  const localLow = path.join(home, 'AppData', 'LocalLow');
  if (fs.existsSync(localLow) && gameNameTokens.length > 0) {
    try {
      for (const vendor of fs.readdirSync(localLow, { withFileTypes: true })) {
        if (!vendor.isDirectory()) continue;
        const vendorDir = path.join(localLow, vendor.name);
        try {
          for (const prod of fs.readdirSync(vendorDir, { withFileTypes: true })) {
            if (!prod.isDirectory()) continue;
            const lower = prod.name.toLowerCase();
            if (gameNameTokens.some((tok) => lower.includes(tok))) {
              tryAddFile(
                path.join(vendorDir, prod.name, 'Player.log'),
                `LocalLow/${vendor.name}/${prod.name}`
              );
              tryAddFile(
                path.join(vendorDir, prod.name, 'Player-prev.log'),
                `LocalLow/${vendor.name}/${prod.name}`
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

  return found
    .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime())
    .slice(0, 20);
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
    /(\[error|\[fatal|exception:|access violation|fatal error|crash|unhandled|missingmethod|filenotfound|failed to load|could not load)/i;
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
