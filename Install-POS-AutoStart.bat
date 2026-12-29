@echo off
setlocal
title Install Restaurant POS Auto-Start
cd /d "%~dp0"

rem Auto-elevate to Administrator if not already elevated (needed for Firewall + Scheduled Task).
net session >nul 2>&1
if errorlevel 1 (
  echo Requesting Administrator permission...
  set "POS_SELF_PATH=%~f0"
  powershell -NoProfile -Command "Start-Process -FilePath $env:POS_SELF_PATH -Verb RunAs"
  exit /b
)

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js is not installed on this computer.
  echo Please install Node.js 24 LTS from https://nodejs.org first.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [POS] Installing dependencies...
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

if not exist "packages\pos\dist\index.html" (
  echo [POS] Building POS web app...
  call npm run build -w @pos/pos
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)

echo.
echo [POS] Checking store network profile...
powershell -NoProfile -Command "$pub = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' }; if ($pub) { Write-Host '[WARN] Your network profile is currently Public. For store tablets/iPads on Private LAN Wi-Fi, switch only your trusted store Wi-Fi to Private in Windows Network Settings.' }"

echo [POS] Installing auto-start service and opening Windows Firewall (Private LAN: 24443, 24080)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-autostart.ps1" -Https
if errorlevel 1 (
  echo [ERROR] Failed to install auto-start task.
  pause
  exit /b 1
)

echo [POS] Starting POS Server in background...
powershell -NoProfile -Command "Start-ScheduledTask -TaskName 'RestaurantPOSHub'"
timeout /t 3 >nul

echo.
echo ========================================================
echo   POS Auto-Start Installed Successfully!
echo   POS will now start automatically every time Windows boots.
echo.
echo   This PC:       https://localhost:24443
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'vEthernet|VMware|VirtualBox|Loopback' } | ForEach-Object { Write-Host ('   Phone/iPad:    http://' + $_.IPAddress + ':24080') }"
echo ========================================================
echo.
start "" "https://localhost:24443"
pause
