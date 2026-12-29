# Registers a Windows Scheduled Task so the POS Hub starts automatically when the store Mini PC boots,
# and opens Private LAN Windows Firewall inbound rule(s) so iPads/tablets on the store Wi-Fi can connect.
# Run once in an Administrator PowerShell prompt:
#   HTTP:  powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1
#   HTTPS: powershell -ExecutionPolicy Bypass -File scripts/install-autostart.ps1 -Https
param(
  [string]$TaskName = 'RestaurantPOSHub',
  [switch]$Https,
  [ValidateRange(0, 65535)]
  [int]$Port = 0,
  [ValidateRange(0, 65535)]
  [int]$HttpRedirectPort = 24080,
  [string]$BackupDir = '',
  [switch]$SkipFirewall
)

$ErrorActionPreference = 'Stop'
if ($Port -eq 0) {
  if ($Https) { $Port = 24443 } else { $Port = 24080 }
}

$StartScript = Join-Path $PSScriptRoot 'start-hub.ps1'
if ($StartScript -match '["`\r\n]') {
  throw "Unsupported characters in script path: $StartScript"
}
$CleanBackupDir = $BackupDir.Trim()
if ($CleanBackupDir -and $CleanBackupDir -match '["`\r\n]') {
  throw "Unsupported characters in BackupDir: $CleanBackupDir"
}

$argParts = @(
  '-NoProfile',
  '-ExecutionPolicy Bypass',
  '-WindowStyle Hidden',
  "-File `"$StartScript`"",
  "-Port $Port"
)
if ($Https) {
  $argParts += '-Https'
  $argParts += "-HttpRedirectPort $HttpRedirectPort"
}
if ($CleanBackupDir) {
  $argParts += "-BackupDir `"$CleanBackupDir`""
}

$action = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument ($argParts -join ' ')

$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

# Run with least privilege (Limited) via S4U so the hub starts at boot without requiring interactive login or admin elevation.
$taskUser = if ($env:USERDOMAIN) { "$($env:USERDOMAIN)\$($env:USERNAME)" } else { $env:USERNAME }
$principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType S4U -RunLevel Limited

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Force | Out-Null

# Restrict NTFS permissions on TLS private keys, SQLite database, and backups to the task owner + Administrators + SYSTEM.
$RepoRoot = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $RepoRoot 'packages\hub\data'
foreach ($secDir in @($DataDir, (Join-Path $DataDir 'certs'), (Join-Path $DataDir 'backups'))) {
  New-Item -ItemType Directory -Force -Path $secDir | Out-Null
  & icacls $secDir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "${taskUser}:(OI)(CI)F" | Out-Null
}

if (-not $SkipFirewall) {
  $portsToOpen = @($Port)
  if ($Https -and $HttpRedirectPort -gt 0 -and $HttpRedirectPort -ne $Port) {
    $portsToOpen += $HttpRedirectPort
  }
  foreach ($p in $portsToOpen) {
    $ruleName = "POS Hub LAN TCP $p"
    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule `
      -DisplayName $ruleName `
      -Direction Inbound `
      -Action Allow `
      -Protocol TCP `
      -LocalPort $p `
      -RemoteAddress LocalSubnet `
      -Profile Domain,Private | Out-Null
    Write-Host "Opened Windows Firewall (Domain/Private LocalSubnet only): TCP $p"
  }
}

$modeText = if ($Https) { "HTTPS :$Port (HTTP redirect :$HttpRedirectPort)" } else { "HTTP :$Port" }
Write-Host "Installed startup task '$TaskName' ($modeText) pointing to $StartScript."
Write-Host "To start immediately: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "To remove later:      Unregister-ScheduledTask -TaskName '$TaskName' -Confirm:`$false"
