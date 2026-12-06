# Star_Modmanager — Product Context

## Product Identity
- **Name**: Star_Modmanager
- **Category**: Universal Multi-Game Desktop Mod Manager & One-Click Installer (Windows / Electron)
- **Mode**: Operate (task-focused desktop launcher & mod management workspace)
- **Visual Direction**: Immersive Game Launcher ("游戏启动器沉浸风") — widescreen game hero banners, frosted translucent sidebar rail, obsidian slate base (`#0B0E14`), starlight amber-gold primary actions (`#F0B44C`), restrained semantic states, crisp typography (`Manrope` + `Microsoft YaHei UI` + `JetBrains Mono` for data/paths).

## Core Capabilities
1. **Multi-Game Library**: Supports custom PC games plus built-in engine presets (Unreal Engine `Paks/~mods`, Unity `BepInEx/plugins`, Bethesda `Data`, RE Engine, Generic Root Overlay) and instant local sandbox testing.
2. **Safe Non-Destructive Mod Engine**: Staging repository, automatic original file backup, Hardlink / Symlink / Backup-Copy deployment, one-click enable/disable, clean purge/restore, and drag-and-drop ZIP/folder import.
3. **Online Mod Discovery & One-Click Install**:
   - **Thunderstore** live public API (zero-config search, category filter, dependency resolution, real streaming download & auto-install).
   - **Nexus Mods** API v1 integration (optional personal API key + `nxm://` protocol handler).
   - **Custom JSON Sources & Direct ZIP URL** one-click installation.
4. **Conflict Detection & Load Order**: File-level conflict scanner across enabled mods with priority ordering and winner inspection.
5. **Multi-Profile Management**: Independent mod loadouts per game with one-click switching and JSON import/export.
