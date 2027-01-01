export type EnginePreset =
  | 'bepinex'
  | 'unreal'
  | 'bethesda'
  | 're-engine'
  | 'universal';

export type DeployMethod = 'hardlink' | 'symlink' | 'copy';

export type ModSourceType = 'local' | 'thunderstore' | 'nexus' | 'custom-url';

export interface GameProfile {
  id: string;
  name: string;
  description?: string;
  enabledModIds: string[];
  /** Ordered from lowest priority (index 0) to highest priority (last wins conflicts) */
  loadOrder: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GameConfig {
  id: string;
  name: string;
  subtitle?: string;
  engine: EnginePreset;
  /** Absolute path to the game root installation directory */
  installPath: string;
  /** Relative subfolder where mods deploy (e.g. "BepInEx/plugins", "Content/Paks/~mods", "Data", "") */
  modSubdir: string;
  /** Executable path (relative to installPath or absolute) */
  executablePath: string;
  /** Launch arguments */
  launchArgs?: string;
  /** Cover image path: official Steam library_hero.jpg URL, local image data URI, or custom path */
  coverImage: string;
  /** Optional thumbnail poster (e.g. Steam header.jpg 460x215) used for sidebar cards & fallback */
  thumbImage?: string;
  /** Optional Steam AppID for official posters & store identification */
  steamAppId?: string;
  /** Store platform where this game was detected */
  storeSource?: 'steam' | 'epic' | 'xbox' | 'gog' | 'manual';
  /** Optional accent color for subtle atmosphere tint */
  accentTint?: string;
  deployMethod: DeployMethod;
  /** Linked Thunderstore community slug (e.g. "lethal-company", "valheim", "riskofrain2") */
  thunderstoreCommunity?: string;
  /** Linked Nexus Mods domain (e.g. "lethalcompany", "starfield", "skyrimspecialedition") */
  nexusDomain?: string;
  /** Custom JSON catalog URL */
  customFeedUrl?: string;
  activeProfileId: string;
  profiles: GameProfile[];
  /** True when profile/mod toggles changed since last deploy */
  hasPendingChanges?: boolean;
  deploymentPurged?: boolean;
  lastDeployedAt?: string;
  isSandbox?: boolean;
}

export interface InstalledMod {
  id: string;
  gameId: string;
  name: string;
  fullName?: string;
  version: string;
  author: string;
  description: string;
  source: ModSourceType;
  sourceId?: string;
  sourceUrl?: string;
  nexusModId?: number;
  nexusDomain?: string;
  iconUrl?: string;
  categories: string[];
  dependencies: string[];
  /** Structured Nexus prerequisites (if installed from Nexus Mods) */
  nexusRequirements?: NexusRequirementItem[];
  /** Relative paths of staged files (relative to auto-detected deploy root) */
  files: string[];
  /**
   * Optional per-mod target directory override relative to game install root.
   * - undefined / null: use auto-detected paths inside `files`
   * - "": deploy directly into game root (stripping auto modSubdir prefix if any)
   * - "BepInEx/patchers": deploy inside <gameRoot>/BepInEx/patchers/
   */
  targetSubdirOverride?: string | null;
  /** Auto-detected base subdir that `files` currently live under (used when relocating targetSubdirOverride) */
  autoBaseSubdir?: string;
  /** Human-readable note explaining how smart auto-routing placed this mod */
  autoRouteNote?: string;
  /** Total byte size of staged mod files */
  sizeBytes: number;
  installedAt: string;
  updatedAt: string;
  notes?: string;
  /** True if this mod is a core framework / loader (BepInEx, UE4SS, etc.) */
  isFramework?: boolean;
}

export interface DeployedFileRecord {
  deployedHash?: string;
  linkSource?: string;
  /** Normalized relative path inside game root */
  relativePath: string;
  /** Mod id that owns this deployed file */
  modId: string;
  /** Method actually used on disk */
  method: DeployMethod;
  /** True if an original game file was backed up before deploying this path */
  hadOriginalBackup: boolean;
}

export interface ConflictEntry {
  /** Normalized relative path inside game root */
  filePath: string;
  /** Mod IDs touching this file, ordered from lowest to highest priority */
  modIds: string[];
  /** Winning mod ID (highest load order priority) */
  winnerModId: string;
}

export interface DependencyIssue {
  modId: string;
  modName: string;
  depString: string;
  depFullName: string;
  requiredVersion?: string;
  status: 'missing' | 'disabled' | 'outdated';
  existingModId?: string;
}

export interface FrameworkStatusItem {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  installed: boolean;
  detectedPath?: string;
  canAutoInstall: boolean;
  installLabel: string;
  targetHint: string;
  guideUrl?: string;
}

export interface ModUpdateInfo {
  modId: string;
  modName: string;
  currentVersion: string;
  latestVersion: string;
  source: ModSourceType;
  downloadUrl?: string;
  packageUrl?: string;
  updatedAt?: string;
  onlineItem?: OnlineModItem;
}

export interface OnlineModVersion {
  versionNumber: string;
  downloadUrl: string;
  fileSize: number;
  downloads: number;
  dateCreated: string;
  dependencies: string[];
  description?: string;
  icon?: string;
}

export interface NexusRequirementItem {
  modId: number;
  modName: string;
  domain: string;
  notes?: string;
  url?: string;
  external?: boolean;
}

export interface NexusRequirementStatus {
  requirement: NexusRequirementItem;
  installed: boolean;
  detectedSource?: 'managed' | 'disk' | 'framework';
  detectedDetail?: string;
}

export interface NexusRequirementsInstallResult {
  installedCount: number;
  installedNames: string[];
  browserOpenItems: Array<{
    modId: number;
    modName: string;
    domain: string;
    url: string;
  }>;
  skippedExternal: NexusRequirementItem[];
  failedItems: Array<{ modName: string; error: string }>;
}

export interface OnlineModItem {
  id: string;
  source: 'thunderstore' | 'nexus' | 'custom-url';
  name: string;
  fullName: string;
  author: string;
  summary: string;
  description: string;
  version: string;
  downloads: number;
  rating: number;
  categories: string[];
  iconUrl?: string;
  packageUrl?: string;
  downloadUrl?: string;
  fileSize?: number;
  updatedAt: string;
  dependencies: string[];
  nexusRequirements?: NexusRequirementItem[];
  versions?: OnlineModVersion[];
  isDeprecated?: boolean;
  nexusModId?: number;
  nexusDomain?: string;
}

export interface CustomFeedSource {
  id: string;
  name: string;
  url: string;
  description?: string;
  enabled: boolean;
}

export type DohProviderId = 'alidns' | 'dnspod' | 'cloudflare' | 'google' | 'custom';

export interface AppSettings {
  stagingRoot: string;
  defaultDeployMethod: DeployMethod;
  autoDeployOnInstall: boolean;
  nexusApiKey: string;
  nxmProtocolRegistered: boolean;
  nxmAutoRegisterOptOut?: boolean;
  customFeeds: CustomFeedSource[];
  preferredView: 'list' | 'grid';
  cfPreferredEnabled?: boolean;
  cfPreferredIp?: string;
  cfPreferredColo?: string;
  cfPreferredLatencyMs?: number;
  cfPreferredSpeedMBps?: number;
  dohEnabled?: boolean;
  dohProvider?: DohProviderId;
  dohCustomUrl?: string;
  downloadMultiThreadEnabled?: boolean;
  downloadThreads?: number;
  downloadCdnRaceEnabled?: boolean;
  autoDeleteDownloadedArchive?: boolean;
  /** 启动时自动检查 Star_Modmanager 本体新版本（默认开启） */
  autoCheckAppUpdate?: boolean;
  /** 自定义更新仓库，格式 owner/repo；留空则使用内置发布仓库 */
  appUpdateRepo?: string;
}

export interface DownloadMirror {
  name: string;
  shortName: string;
  url: string;
  latencyMs?: number;
  probeSpeedBps?: number;
}

export interface DownloadEngineTestResult {
  ok: boolean;
  threadsUsed: number;
  chunksCount: number;
  rangeSupported: boolean;
  resumedBytes: number;
  totalBytes: number;
  elapsedMs: number;
  speedMBps: number;
  selectedMirror: string;
  message: string;
}

export interface CloudflareNodeResult {
  ip: string;
  colo: string;
  coloLabel: string;
  latencyMs: number;
  lossRate: number;
  speedMBps: number;
  testedAt: string;
}

export interface CloudflareTestProgress {
  phase: 'latency' | 'speed' | 'done';
  completed: number;
  total: number;
  bestIp?: string;
  bestLatencyMs?: number;
  bestSpeedMBps?: number;
  message: string;
}

export interface DownloadTask {
  id: string;
  gameId: string;
  modName: string;
  version: string;
  source: ModSourceType;
  status:
    | 'queued'
    | 'downloading'
    | 'extracting'
    | 'deploying'
    | 'waiting-browser'
    | 'completed'
    | 'error';
  progress: number; // 0-100
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec?: number;
  threads?: number;
  resumedBytes?: number;
  cdnNode?: string;
  chunkBitmap?: number[];
  canRetry?: boolean;
  message?: string;
  error?: string;
  errorHint?: string;
  errorKind?: 'missing-nexus-key' | 'nexus-free-nxm' | 'network' | 'generic';
  fallbackUrl?: string;
  createdAt: string;
}

export interface AppUpdateAssetInfo {
  name: string;
  url: string;
  size: number;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  tagName: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  htmlUrl: string;
  repo: string;
  setupAsset?: AppUpdateAssetInfo;
  portableAsset?: AppUpdateAssetInfo;
  checkedAt: string;
  error?: string;
}

export interface AppUpdateProgress {
  phase: 'idle' | 'downloading' | 'verifying' | 'ready' | 'failed';
  receivedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  assetName?: string;
  filePath?: string;
  message?: string;
}

export interface AppUpdateInstallResult {
  started: boolean;
  mode: 'installer' | 'folder';
  filePath: string;
  message: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  title: string;
  detail?: string;
}

export interface AppStatePayload {
  games: GameConfig[];
  modsByGame: Record<string, InstalledMod[]>;
  deployedByGame: Record<string, DeployedFileRecord[]>;
  settings: AppSettings;
  logs: ActivityLogEntry[];
  isElectron: boolean;
  appVersion: string;
}

export interface DeployResult {
  deployedCount: number;
  restoredCount: number;
  removedCount: number;
  methodUsed: DeployMethod;
  fallbackUsed: boolean;
  warnings: string[];
}

export interface NxmIncomingEvent {
  rawUrl: string;
  gameDomain: string;
  modId: number;
  fileId: number;
  key?: string;
  expires?: string;
}

export type DiagnosticSeverity = 'pass' | 'warn' | 'fail';

export interface PreflightCheckItem {
  id: string;
  category: 'environment' | 'game' | 'framework' | 'mods';
  title: string;
  status: DiagnosticSeverity;
  detail: string;
  recommendation?: string;
  fixAction?:
    | 'deploy'
    | 'resolve-deps'
    | 'install-framework'
    | 'open-conflicts'
    | 'create-sandbox'
    | 'open-vcredist'
    | 'edit-game';
  fixPayload?: string;
}

export interface PreflightReport {
  gameId: string;
  checkedAt: string;
  score: number; // 0-100
  passCount: number;
  warnCount: number;
  failCount: number;
  items: PreflightCheckItem[];
}

export interface CrashSignatureMatch {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  cause: string;
  solution: string;
  evidenceLines: string[];
}

export interface SuspectModMatch {
  modId: string;
  modName: string;
  version: string;
  confidence: 'high' | 'medium' | 'low';
  hits: number;
  matchedTokens: string[];
}

export interface CrashLogAnalysis {
  id: string;
  fileName: string;
  filePath?: string;
  fileModifiedAt?: string;
  fileSizeBytes: number;
  logFormat: 'bepinex' | 'unity' | 'unreal' | 'bethesda' | 'reframework' | 'smapi' | 'winevent' | 'generic';
  analyzedAt: string;
  summary: string;
  findings: CrashSignatureMatch[];
  suspectMods: SuspectModMatch[];
  errorExcerpts: string[];
}

export interface DiscoveredCrashLog {
  filePath: string;
  fileName: string;
  relativeLocation: string;
  sizeBytes: number;
  modifiedAt: string;
  logFormat: CrashLogAnalysis['logFormat'];
}

export interface ProcessCrashAlert {
  gameId: string;
  gameName: string;
  exitCode: number;
  hexCode: string;
  durationMs: number;
  title: string;
  explanation: string;
  suggestion: string;
  occurredAt: string;
}

export interface BisectSession {
  profileId?: string;
  gameId: string;
  startedAt: string;
  round: number;
  estimatedMaxRounds: number;
  originalEnabledModIds: string[];
  /** Framework / essential mods kept ON throughout every round */
  lockedModIds: string[];
  /** Remaining pool of mods that contain the crash culprit */
  suspectPoolIds: string[];
  /** First half currently enabled for this test round */
  testingHalfIds: string[];
  /** Second half currently disabled for this test round */
  benchHalfIds: string[];
  status: 'testing' | 'found' | 'inconclusive';
  culpritModId?: string;
  history: Array<{
    round: number;
    testedCount: number;
    outcome: 'crashed' | 'healthy';
    remainingCount: number;
  }>;
}

export interface DetectedGameItem {
  id: string;
  name: string;
  storeSource: 'steam' | 'epic' | 'xbox' | 'gog' | 'manual';
  steamAppId?: string;
  installPath: string;
  executablePath: string;
  engine: EnginePreset;
  modSubdir: string;
  coverImage: string;
  thumbImage?: string;
  thunderstoreCommunity?: string;
  nexusDomain?: string;
  sizeBytes?: number;
  alreadyAdded?: boolean;
}

export interface PosterSearchResult {
  title: string;
  steamAppId: string;
  coverImage: string;
  thumbImage: string;
}

export interface FsQuickAccessItem {
  label: string;
  path: string;
  kind: 'drive' | 'steam' | 'user' | 'games';
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes?: number;
  ext?: string;
}

export interface FsBrowseResult {
  currentPath: string;
  parentPath: string;
  entries: FsBrowseEntry[];
  detectedExes: string[];
  quickAccess: FsQuickAccessItem[];
}

export interface FomodFileMapping {
  source: string;
  destination: string;
  isFolder: boolean;
}

export interface InstallOptionItem {
  id: string;
  name: string;
  description?: string;
  sampleFiles: string[];
  fileCount: number;
  defaultSelected: boolean;
  fomodFiles?: FomodFileMapping[];
  variantDir?: string;
}

export interface InstallOptionGroup {
  id: string;
  name: string;
  selectType: 'single' | 'multi' | 'optional-single';
  options: InstallOptionItem[];
}

export interface PendingModInstallPrompt {
  pendingId: string;
  gameId: string;
  modName: string;
  version: string;
  kind: 'installer' | 'fomod' | 'variants';
  summary: string;
  extractedDir: string;
  installerPath?: string;
  installerName?: string;
  groups?: InstallOptionGroup[];
}

export interface ModInstallOutcome {
  status: 'installed' | 'needs-action';
  mod?: InstalledMod;
  prompt?: PendingModInstallPrompt;
}

export const ENGINE_PRESETS: Record<
  EnginePreset,
  {
    label: string;
    defaultSubdir: string;
    hint: string;
    quickTargetDirs: Array<{ label: string; subdir: string }>;
  }
> = {
  bepinex: {
    label: 'Unity / BepInEx',
    defaultSubdir: 'BepInEx/plugins',
    hint: '自动识别 BepInEx、plugins、patchers、config 结构，适配 Thunderstore 模组生态',
    quickTargetDirs: [
      { label: 'BepInEx 插件目录', subdir: 'BepInEx/plugins' },
      { label: 'BepInEx 补丁目录', subdir: 'BepInEx/patchers' },
      { label: 'BepInEx 配置目录', subdir: 'BepInEx/config' },
      { label: '游戏根目录 (/)', subdir: '' },
    ],
  },
  unreal: {
    label: 'Unreal Engine',
    defaultSubdir: 'Content/Paks/~mods',
    hint: '自动将 .pak / .ucas / .utoc 归类至 ~mods 目录，适合虚幻引擎单机大作',
    quickTargetDirs: [
      { label: 'Paks/~mods（常规 Pak）', subdir: 'Content/Paks/~mods' },
      { label: 'LogicMods（UE4SS 蓝图）', subdir: 'Content/Paks/LogicMods' },
      { label: 'Binaries/Win64（DLL/UE4SS）', subdir: 'Binaries/Win64' },
      { label: '游戏根目录 (/)', subdir: '' },
    ],
  },
  bethesda: {
    label: 'Bethesda / Data',
    defaultSubdir: 'Data',
    hint: '面向 Starfield / 上古卷轴 / 辐射系列，自动规范 Data 与 SFSE 插件目录',
    quickTargetDirs: [
      { label: 'Data 目录（常规 Mod）', subdir: 'Data' },
      { label: 'SFSE 插件目录', subdir: 'Data/SFSE/Plugins' },
      { label: 'SKSE 插件目录', subdir: 'Data/SKSE/Plugins' },
      { label: '游戏根目录 (/)', subdir: '' },
    ],
  },
  're-engine': {
    label: 'RE Engine',
    defaultSubdir: 'natives',
    hint: '适配卡普空 RE 引擎模组结构，支持 REFramework 与纯净还原',
    quickTargetDirs: [
      { label: 'natives 材质/模型目录', subdir: 'natives' },
      { label: 'REFramework Lua 脚本', subdir: 'reframework/autorun' },
      { label: '游戏根目录 (/)', subdir: '' },
    ],
  },
  universal: {
    label: '通用覆盖规则',
    defaultSubdir: '',
    hint: '直接以游戏根目录或自定义子目录映射部署，支持任意 PC 单机游戏',
    quickTargetDirs: [
      { label: '游戏根目录 (/)', subdir: '' },
      { label: 'Mods 目录', subdir: 'Mods' },
      { label: 'plugins 目录', subdir: 'plugins' },
    ],
  },
};
