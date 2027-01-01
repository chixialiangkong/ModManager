# Star_Modmanager

通用多游戏 Windows 桌面端 Mod 管理器（Electron 35 + React 19 + TypeScript + Tailwind CSS v4）。

专为单机玩家打造：支持全平台游戏自动扫描与本地游戏导入、安全隔离部署与多方案切换、Thunderstore / Nexus Mods 免密钥浏览与内置中文翻译，原生内置 **Cloudflare 优选 IP + DoH 加密解析 + 多线程分片断点续传与 CDN 优选**，并配备 **启动体检 + 崩溃归因 + 50/50 二分法排错**。

---

## 目录

- [安装与启动](#安装与启动)
- [如何申请并配置 Nexus Personal API Key](#如何申请并配置-nexus-personal-api-key)
- [从 Nexus Mods / Thunderstore 下载安装 Mod](#从-nexus-mods--thunderstore-下载安装-mod)
- [游戏库扫描与导入本地自定义游戏](#游戏库扫描与导入本地自定义游戏)
- [网络加速三件套与多线程分片下载](#网络加速三件套与多线程分片下载)
- [安全部署、冲突管理与故障排查](#安全部署冲突管理与故障排查)
- [内置热更新（检查新版本 → 下载 → 重新安装）](#内置热更新检查新版本--下载--重新安装)
- [本地开发与打包命令](#本地开发与打包命令)

---

## 安装与启动

前往本仓库右侧 **[Releases](https://github.com/chixialiangkong/ModManager/releases)** 页面下载最新版本：

- **`Star_Modmanager-Setup-1.0.1.exe`（推荐 · 标准安装版）**：支持自定义安装目录、创建桌面快捷方式与自动注册 `nxm://` 协议。
- **`Star_Modmanager-1.0.1-Portable.exe`（免安装便携版）**：单文件双击即用，同样会在启动时自动注册 `nxm://` 协议。

---

## 如何申请并配置 Nexus Personal API Key

> **说明**：不填 API Key 也可以直接免费浏览 Nexus Mods 全库、使用中文翻译和查看文件列表；但如需在应用内下载或通过 `nxm://` 接管 Nexus 下载，必须先配置一次你的 **Personal API Key**（仅保存在本机，不会上传到任何第三方服务器）。

### 申请步骤（注意不要选错！）

1. 登录 Nexus Mods 官网后，打开 API Key 管理页：
   👉 **https://next.nexusmods.com/settings/api-keys**
2. 页面上方会列出 `Kortex Mod Manager`、`Mod Organizer 2`、`Automaton`、`ME3Tweaks Mod Manager` 等一长串**第三方软件专用 Key** —— **这些都不要选！**
3. **一直往下滑到页面最底部**，找到独立区块 **`Personal API Key`**（个人 API 密钥）。
4. 点击底部的 **`Request an API key`** 生成密钥，然后点击 **`Copy`** 复制。
5. 打开 `Star_Modmanager` → 点击最左侧底部图标进入 **「系统与接口」** → 找到 **「Nexus Mods 接口与协议关联」**：
   - 将刚刚复制的密钥粘贴到 **Personal API Key** 输入框；
   - 点击 **「保存并验证」**，看到绿色提示 `已连接账号：xxx (Free / Premium)` 即配置成功！

---

## 从 Nexus Mods / Thunderstore 下载安装 Mod

### 1. Nexus Mods 免费账号（Free）—— 自动注册 `nxm://` + 浏览器直达下载自动唤起

`Star_Modmanager` 桌面端在**启动时会自动注册系统 `nxm://` 协议**（安装版与便携版都生效，无需手动开关）：

1. 在左侧栏切换到 **「在线模组库」** → 选择 **「Nexus Mods」**（可点右上角 **「中文翻译」** 一键汉化卡片与简介，支持直接输入中文关键词搜索英文 Mod，例如搜 `拖拉机` 自动匹配 `Tractor`）。
2. 点击任意 Mod 的 **「一键安装」**（若尚未填写 Personal API Key，软件会弹窗提示并给出直达申请链接）。
3. 免费账号会自动调用你的**系统默认浏览器（Chrome / Edge）**直接打开该 Mod 的精确文件下载页（复用你日常浏览器环境与登录态，顺畅通过 Cloudflare 真人验证且正常情况下无需反复验证）：
   - 在官方页面中点击 **`Slow Download`**（慢速下载）；
   - 浏览器收到 `nxm://` 授权后，**自动唤起 `Star_Modmanager`**（首次可勾选浏览器提示框里的“始终允许打开”），立刻走内置 **8 线程 HTTP 206 分片 + 断点续传 + 多 CDN 镜像优选引擎** 全自动下载、智能识别目录并安装部署！
4. 你也可以平时直接在 Chrome / Edge 逛 Nexus 网页，点击 **`Mod Manager Download`** 同样会自动唤起 `Star_Modmanager` 接管高速下载。

### 2. Nexus Mods 会员账号（Premium）

绑定 Personal API Key 后，应用内点击 **「一键安装」** 会直接向 Nexus API 请求全部 CDN 区域镜像节点，自动竞速挑选最快节点并全自动多线程下载安装，全程无需打开下载页。

### 3. Thunderstore 模组库（完全免费免密钥）

适用于《Lethal Company 致命公司》《Valheim 英灵神殿》《Risk of Rain 2》等社区游戏，无需任何 API Key，点击 **「一键安装」** 直接多线程下载并自动补齐前置依赖。

### 4. 本地 Mod 压缩包 / 文件夹导入（原生支持 `.zip` / `.7z` / `.rar`）

- 直接将 **`.zip` / `.7z` / `.rar`** 压缩包、`.pak` / `.dll` 单文件或整个解压后的 Mod 文件夹**拖进窗口**即可自动流式解压、智能识别结构并安装（内置 830 KB 原生流式 `7za.exe` + Windows `libarchive`，平时待机 0 内存，解压完进程立刻退出归还内存）；
- 也可点击游戏横幅下方的 **「导入 Mod」** 手动选择本地文件；
- **下载缓存自动清理**：在线下载安装完成后默认自动删除 `downloads/` 临时压缩包（可在设置中关闭），绝不删除你手动拖入的本地原文件。

### 5. 智能目录自动归位、FOMOD / 多版本分支与独立安装器向导

- **特殊目录全自动识别（免手动改路径）**：
  - 根加载器 / 注入补丁（`winhttp.dll`、`doorstop_config.ini`、`dinput8.dll`、`dxgi.dll`、`ReShade`、`SKSE/SFSE` 等）→ 自动归位至 **`/游戏根目录`**；
  - BepInEx 预加载补丁（`*Patcher*.dll` / `*.mm.dll` / `.cfg`）→ 自动归位至 **`/BepInEx/patchers`**、**`/BepInEx/monomod`** 或 **`/BepInEx/config`**；
  - Unreal Engine `.pak` / UE4SS 核心与 Lua 模组 → 自动归位至 **`~mods`** 或 **`Binaries/Win64/Mods/`**；
  - 星露谷 SMAPI Mod（自动识别 `manifest.json` 的 `UniqueID`）→ 自动套独立子目录放入 **`/Mods/<Mod名>/`**。
- **FOMOD 与多版本可选分支向导**：当压缩包内包含标准 `fomod/ModuleConfig.xml` 或多个可选版本文件夹（如 `00 Core`、`01 2K`、`02 4K`）时，自动弹出可视化单选/多选配置向导，勾选后自动组合安装。
- **独立官方安装脚本识别**：若下载的是 SMAPI（`install on Windows.bat`）或 `setup.exe` 等独立加载器安装包，会自动弹出向导提示并支持一键启动官方安装程序。

---

## 游戏库扫描与导入本地自定义游戏

### 自动扫描全平台游戏
点击左侧游戏库顶部的 **「扫描」** 按钮，自动检测本机安装的 **Steam、Epic、Xbox、GOG** 游戏，一键勾选导入并自动匹配官方高清横版 Hero 海报与对应 Mod 引擎规则。

### 导入本地非 Steam / 自定义游戏
点击游戏库顶部的 **`+`** 按钮：
1. **选择游戏目录与主程序（`.exe`）**：选定游戏根目录后，软件会自动扫描识别启动 `.exe`、引擎类型（Unity / BepInEx、Unreal `~mods`、Bethesda `Data`、RE Engine 或通用规则）与默认 Mod 目录；
2. **自动匹配官方高清海报**：输入中文或英文游戏名点击 **「搜官方海报」**（整合 Steam / SteamGridDB / 百度百科英文名辅助检索，连国游及非 Steam 单机也能快速搜到高清横版 Hero 海报），也支持直接上传本地图片作为封面；
3. **启动游戏说明**：Steam 游戏会通过标准 `steam://rungameid/<AppID>` 唤起（若 Steam 未开会自动启动 Steam），本地独立游戏则直接拉起游戏主程序。

---

## 网络加速三件套与多线程分片下载

进入左侧最底部 **「系统与接口」** → **「网络加速与多线程下载引擎」**，全部能力均在**应用内直连生效，无需管理员权限、无需修改系统 Hosts**，线路异常时自动回退系统代理/默认网络：

1. **Cloudflare 优选 IP（参考 CloudflareSpeedTest 思路）**
   - 点击 **「一键测速优选」**，并发探测全球 Cloudflare Anycast 边缘节点，自动过滤不支持 Nexus SNI 的无效段，实测延迟与真实下载速度后自动选用最优节点（加速 Nexus Mods / Thunderstore / 海报节点）。
   - 支持 **「测 Nexus 连通」** 实时验证，并提供 **「复制 Hosts」** 供外部浏览器同步享用。
2. **DoH 加密解析辅助（DNS-over-HTTPS）**
   - 防止运营商 DNS 污染与劫持，为非 Cloudflare 的下载 CDN、GitHub 框架发布源、Steam 海报节点提供加密直连解析；桌面端同步启用 Chromium 内置安全 DNS。
   - 内置 **阿里公共 DNS DoH（国内推荐）**、**腾讯 DNSPod DoH**、**Cloudflare DoH（可配合优选 IP）**、**Google DoH** 及 **自定义 DoH URL**，支持一键连通测试。
3. **多线程分片下载 + 断点续传 + CDN 优选（原生 aria2 思路）**
   - 支持 `1 / 4 / 8 / 12 / 16` 线程（默认 `8 线程`）工作窃取式 `HTTP 206 Range` 并发分片下载；
   - 实时持久化分片断点进度（`.starpart` / `.starmeta.json`），手动暂停、断网或超时失败零丢失，点击队列中的 **「继续续传」** 即可无缝恢复；
   - Nexus 返回多区域 CDN 节点时自动并发 `64 KB` 竞速挑最快节点，单节点故障自动切换备用节点；
   - 点击 **「测试多线程下载」** 可实测本地网络下的 HTTP 206 分片下载速度与 ZIP 完整性校验。

---

## 安全部署、冲突管理与故障排查

一键安装后，可在 Mod 详情中核对文件的实际部署路径。活动日志会记录部署和还原结果。关闭自动部署时，安装只会将文件加入暂存仓库。执行“纯净还原”后，可在需要时手动重新部署当前方案。

管理器会拒绝向常见存档目录和存档格式部署文件。还原时，如果已部署的普通文件被本地修改，管理器会把变更副本保存到应用数据目录的 `recovered-files`，并在活动日志中记录位置。这些备份覆盖管理器经手的文件。包含脚本、新物品或任务的 Mod 仍可能在游戏运行时改变存档，装卸此类 Mod 前请退出游戏并单独备份存档，用新存档槽验证兼容性。


### 安全隔离部署与多方案（Profile）
- **三种部署方式**：硬链接（推荐 · 同盘零额外空间占用）、符号链接（支持跨盘符）、安全备份复制；原版被覆盖文件自动备份，支持 **「纯净还原」** 一键恢复无 Mod 状态。
- **多方案管理**：可在左侧 **「方案管理」** 创建多套独立配置（如“联机方案”“单人画质方案”“原版纯净”），随时一键切换并同步生效。
- **单 Mod 一键彻底卸载 & 批量卸载**：在已安装列表中，每个 Mod 右侧常驻 **「卸载」** 按钮（两步防误删确认），点击后不仅删除暂存文件，还会**立即同步清理游戏目录中对应的已部署文件并还原原版备份**；点击顶部 **「批量卸载」** 可多选后一键清理多个 Mod。
- **单 Mod 目标目录自定义**：在已安装列表中点击单个 Mod 即可查看自动归位结果与落盘文件清单，如有特殊需求也可手动覆盖其部署目标子目录。

### 冲突检测、加载顺序与黄色提醒说明
切换到左侧第 3 个图标 **「冲突检测」**（三角形感叹号）：
- **加载顺序与覆盖优先级**：左侧列表由上至下依次部署，**越靠底部的 Mod 优先级越高**（同名文件冲突时，下方 Mod 会覆盖上方 Mod）。点击每行右侧的 `↑` / `↓` 调整顺序，或在右侧冲突文件详情中点击「置顶胜出」一键调到最底部，调完后点击 **「应用新顺序」** 或 **「部署生效」** 落盘。
- **界面黄色小圆点 / 黄色感叹号含义**：
  - 游戏图标右上角**黄色圆点**：表示当前方案有未部署到游戏目录的变更，点 **「部署生效」** 或 **「启动游戏」** 后自动消失；
  - 左侧冲突图标红/橙点或 Mod 旁**黄色感叹号**：表示有多个已启用 Mod 修改了同一个文件（覆盖冲突提醒，不一定是故障，确认排在下面胜出的 Mod 符合预期即可）；
  - 顶部横条**黄色提示**：表示缺少核心框架（如 BepInEx / UE4SS）或前置依赖，点右侧一键补齐即可。

### 崩溃诊断与 50/50 二分法排错
装完 Mod 进游戏闪退或报错时，切换到左侧 **「崩溃诊断」**（脉冲图标）：
1. **启动前环境体检**：一键检查游戏目录读写权限、主程序完整性、Visual C++ 2015–2022 运行库、DirectX 组件、核心框架（BepInEx / UE4SS / REFramework 等）、已部署文件完整性与缺失前置依赖，给出 `0~100` 健康分与一键修复入口。
2. **崩溃日志自动分析**：自动发现游戏目录中的引擎崩溃日志（也支持手动导入或粘贴日志文本），按规则自动归因并列出高嫌疑 Mod。
3. **50/50 二分法查坏 Mod**：自动锁定核心前置框架不动，将剩余 Mod 对半分组部署测试——每轮反馈“崩溃”或“正常”，哪怕装了 100 个 Mod 也只需最多 7 轮即可精准锁定坏 Mod，排查完可一键禁用元凶或恢复全部原始状态。
4. **下载出错诊断**：下载或安装异常时，右上角下载队列图标自动亮起红底 **`失败`** 徽章，点开抽屉即可查看完整报错原因、中文排障建议以及一键 **「继续续传 / 打开应用内下载页 / 网络加速设置 / 复制报错」** 快捷按钮。

---

## 内置热更新（检查新版本 → 下载 → 重新安装）

桌面版内置轻量热更新通道，不依赖 electron-updater / `latest.yml`，直接读取本仓库的 GitHub Release 元数据：

1. **自动检查**：启动 8 秒后自动检查一次，之后每 6 小时复查；发现新版本时右上角出现 **`vX.Y.Z 可更新`** 徽章并弹出一次提示（可在「系统与接口 → 版本与热更新」关闭自动检查）。
2. **手动检查**：左侧 **「系统与接口」** → **「版本与热更新」** → **「检查更新」**，可查看当前版本、最新版本、更新源仓库、安装包体积与完整更新说明。
3. **下载**：点击 **「下载更新（Setup 安装包）」**，先并发测速 `ghproxy.net` / `gh-proxy.com` 等国内镜像（Range 0-1023 探测延迟后按速度排序），再走内置断点续传；直连不通时自动切镜像，下载完成后校验文件大小并显示进度、速度与落盘路径。
4. **重新安装**：点击 **「立即重新安装」**，应用会拉起 NSIS 安装程序（`--updated` 模式）并在 1.5 秒后自动退出，覆盖安装完成后由安装向导自动重启新版本；游戏库、Mod 暂存仓库、设置都保存在用户数据目录，不受影响。
5. **发布新版本**：把 `package.json` 的 `version` 改成新版本号并推送 `vX.Y.Z` 形式的 tag，`.github/workflows/release.yml` 会在 `windows-latest` 上自动执行 typecheck → 回归测试 → 构建 → 打包 NSIS + Portable → 上传到 GitHub Release，并附带 `SHA256SUMS.txt`。

检查更新按以下顺序自动降级，任意一条通就能用：`api.github.com` 直连 → `gh-proxy.com` 代理的 GitHub API → `releases.atom`（无 API 频率限制，可走镜像）→ 仓库根目录 `update.json`（可选，raw / 镜像 / jsDelivr）。

---

## 本地开发与打包命令

### 环境要求
- Node.js 20+
- Windows 10 / 11 (x64)

### 常用命令

```bash
# 安装依赖
npm install

# 构建并启动 Electron 桌面客户端
npm start

# 仅启动前端 Vite 开发服务（含本地模拟 API）
npm run dev:renderer

# TypeScript 类型检查
npm run typecheck

# 打包 Windows 安装版（NSIS）与免安装便携版（Portable）
npm run pack:exe
```

打包产物输出至 `release/` 目录：
- `release/Star_Modmanager-Setup-1.0.0.exe`（NSIS 安装版）
- `release/Star_Modmanager-1.0.0-Portable.exe`（免安装便携版）
- `release/win-unpacked/Star_Modmanager.exe`（绿色解压直开版）

## 技术栈

- **桌面端**：Electron 35 + esbuild + electron-builder
- **前端界面**：React 19 + TypeScript + Tailwind CSS v4 + Vite 6 + Lucide Icons + Sonner
- **核心引擎**：Node.js 原生 `https` / `fs`（HTTP 206 多线程分片与断点续传、DoH 加密解析、Cloudflare Anycast 测速、硬链接部署、`adm-zip`）

## License

MIT
