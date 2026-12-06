# Star_Modmanager

通用多游戏 Windows 桌面端 Mod 管理器（Electron + React 19 + TypeScript + Tailwind CSS v4）。支持自动扫描本机游戏与官方高清海报、安全隔离式 Mod 部署、Thunderstore / Nexus Mods 免密钥在线浏览与内置中文翻译，以及应用内原生网络加速与多线程分片下载引擎。

## 核心特性

- **多引擎与安全隔离部署**
  - 支持 Unity / BepInEx、Unreal Engine（`~mods` / UE4SS）、Bethesda（`Data` / SKSE / SFSE）、RE Engine 及通用游戏规则。
  - 支持硬链接（同盘零空间占用）、符号链接与安全复制三种部署策略，支持一键纯净还原与多方案（Profile）切换。
  - 文件冲突可视化检测、拖拽调整加载优先级、前置依赖检查与 50/50 二分法崩溃定位排查。
- **游戏库自动扫描与海报检索**
  - 自动扫描 Steam、Epic、Xbox、GOG 及本地自定义游戏目录，自动识别引擎类型与启动程序。
  - 支持中英文游戏名检索官方高清横版 Hero 海报（Steam / SteamGridDB / 百度百科英文名辅助匹配）。
- **在线模组库与内置中文翻译**
  - **Thunderstore** 极速分块加载与分类筛选。
  - **Nexus Mods** 免 API Key 直接通过公开 GraphQL v2 浏览全库、搜索与查看文件列表；绑定 Personal API Key 或注册 `nxm://` 协议后可应用内一键下载安装。
  - 内置批量中文翻译与持久化本地缓存，支持直接输入中文关键词自动译为英文检索 Nexus Mods。
- **应用内原生网络加速与多线程下载引擎**（无需管理员权限 / 无需改系统 Hosts）
  - **Cloudflare 优选 IP**：参考 CloudflareSpeedTest 思路，并发探测全球 Anycast 边缘节点、校验 Nexus SNI 连通性与真实吞吐并自动选用最优节点，同时支持导出 Hosts 规则。
  - **DoH（DNS-over-HTTPS）加密解析**：内置阿里公共 DNS（国内推荐）、腾讯 DNSPod、Cloudflare（可配合优选 IP）、Google 与自定义 DoH，桌面端同步启用 Chromium 内置安全 DNS。
  - **多线程分片下载 + 断点续传 + CDN 优选**：参考 aria2 思路，原生支持 HTTP `206` Range 工作窃取式多线程并发分片（1~16 线程）、`.starpart` / `.starmeta.json` 原子磁盘断点续传、失败自动重试与 Nexus 多 CDN 镜像并发竞速及故障转移。

## 快速开始

### 环境要求

- Node.js 20+
- Windows 10 / 11 (x64)

### 本地开发与运行

```bash
# 安装依赖
npm install

# 构建并启动桌面客户端
npm start

# 仅启动前端 Vite 开发服务（附带本地 API）
npm run dev:renderer

# 类型检查
npm run typecheck
```

### 打包 Windows 安装包与便携版

```bash
npm run pack:exe
```

打包产物输出至 `release/` 目录：
- `Star_Modmanager-Setup-1.0.0.exe`（NSIS 标准安装程序）
- `Star_Modmanager-1.0.0-Portable.exe`（免安装单文件便携版）
- `release/win-unpacked/Star_Modmanager.exe`（绿色解压直开版）

## 技术栈

- **桌面端**：Electron 35 + esbuild
- **前端界面**：React 19 + TypeScript + Tailwind CSS v4 + Vite 6 + Lucide Icons + Sonner
- **核心引擎**：Node.js 原生 `https` / `fs`（多线程 Range 分片、DoH 解析、Cloudflare 边缘探测、硬链接部署、`adm-zip`）

## License

MIT
