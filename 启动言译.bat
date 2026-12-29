@echo off
chcp 65001 >nul
setlocal

set "APP_DIR=%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [言译] 未检测到 Node.js 环境，无法启动本地 HTTP 服务。
  echo [言译] 你依然可以直接双击以下文件纯离线使用完整功能：
  echo        %APP_DIR%web\index.html
  echo.
  echo 如需本地服务模式，请安装 Node.js 18+ 后重新双击本脚本。
  pause
  exit /b 1
)

echo [言译] 正在启动本地编译工作台（仅监听 127.0.0.1）...
node "%APP_DIR%server.js" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [言译] 服务异常退出（错误码：%EXIT_CODE%）。
  pause
)

exit /b %EXIT_CODE%
