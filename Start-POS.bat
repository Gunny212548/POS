@echo off
setlocal
title Restaurant POS Server
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js is not installed on this computer.
  echo Please install Node.js 24 LTS from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)

rem If POS is already running on port 24443, just open the browser instead of starting a duplicate.
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 24443 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if %errorlevel%==0 (
  echo.
  echo [POS] Server is already running! Opening browser...
  start "" "https://localhost:24443"
  timeout /t 2 >nul
  exit /b 0
)

if not exist "node_modules" (
  echo [POS] First-time setup: installing dependencies...
  if exist "package-lock.json" (
    call npm ci
  ) else (
    call npm install
  )
  if errorlevel 1 (
    echo [ERROR] dependency install failed.
    pause
    exit /b 1
  )
)

echo.
echo ========================================================
echo   Starting Restaurant POS Server (HTTPS :24443)
echo   Keep this window open while using POS.
echo   Browser will open automatically in 3 seconds...
echo ========================================================
echo.

start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 3; Start-Process 'https://localhost:24443'"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-hub.ps1" -Https

echo.
echo [POS] Server stopped.
pause
