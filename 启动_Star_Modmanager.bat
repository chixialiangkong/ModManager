@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "STAR_DATA_DIR=%~dp0.star-dev-data"
if not exist "dist\index.html" (
  echo [Star_Modmanager] 正在首次构建应用...
  call npm.cmd run build
)
if not exist "dist-electron\main.cjs" (
  echo [Star_Modmanager] 正在构建桌面端主进程...
  call npm.cmd run build:electron
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
