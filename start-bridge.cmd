@echo off
chcp 65001 >nul
title PC Bridge for DeepSeek
cd /d "%~dp0"
setlocal EnableExtensions

rem ---------- 1. Node.js 20+ (portable in runtime\node first, then system) ----------
set "NODE_EXE=node"
set "NODE_OK="
if exist "runtime\node\node.exe" (
  "runtime\node\node.exe" -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
  if not errorlevel 1 (
    set "NODE_EXE=%CD%\runtime\node\node.exe"
    set "PATH=%CD%\runtime\node;%PATH%"
    set "NODE_OK=1"
  )
)
if defined NODE_OK goto :node_ready

where node >nul 2>nul
if not errorlevel 1 (
  node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
  if not errorlevel 1 set "NODE_OK=1"
)
if defined NODE_OK goto :node_ready

echo.
echo Node.js 20+ not found. Downloading portable Node.js LTS once ^(about 30 MB^)...
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "scripts\bootstrap-node.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Could not prepare Node.js automatically.
  echo Install Node.js LTS from https://nodejs.org and run start-bridge.cmd again.
  echo.
  pause
  exit /b 1
)
set "NODE_EXE=%CD%\runtime\node\node.exe"
set "PATH=%CD%\runtime\node;%PATH%"
if not exist "%NODE_EXE%" (
  echo.
  echo [ERROR] Portable Node.js was not found at %NODE_EXE%
  echo.
  pause
  exit /b 1
)

:node_ready

rem ---------- 2. Dependencies ----------
if not exist "node_modules\playwright-core\package.json" (
  echo Installing dependencies ^(npm install^)...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [ERROR] npm install failed. Check your internet connection and run this file again.
    echo.
    pause
    exit /b 1
  )
)

rem ---------- 3. Local configs ----------
"%NODE_EXE%" scripts\init-config.js
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to prepare config.json / extension\config.js.
  echo.
  pause
  exit /b 1
)

rem ---------- 4. Launch ----------
"%NODE_EXE%" scripts\launch.js
set "EXITCODE=%ERRORLEVEL%"
echo.
if "%EXITCODE%"=="10" goto :done
if not "%EXITCODE%"=="0" (
  echo Bridge exited with code %EXITCODE%.
) else (
  echo Bridge stopped.
)
:done
echo.
pause
endlocal
