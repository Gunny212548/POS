# Production watchdog script for running the POS Store Hub on a Windows Mini PC.
# - Enables hourly SQLite backups (POS_ENABLE_BACKUP=1)
# - Supports native offline LAN HTTPS (-Https) with automatic CA/cert generation & HTTP redirect
# - Captures daily rotating logs in packages/hub/data/logs/ (works even under -WindowStyle Hidden)
# - Automatically restarts the hub if it exits unexpectedly
param(
  [ValidateRange(0, 65535)]
  [int]$Port = 0,
  [switch]$Https,
  [ValidateRange(0, 65535)]
  [int]$HttpRedirectPort = 24080,
  [string]$BackupDir = '',
  [ValidateRange(1, 365)]
  [int]$LogRetentionDays = 14,
  [ValidateRange(1, 300)]
  [int]$RestartDelaySeconds = 3
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

if ($Port -eq 0) {
  if ($Https) { $Port = 24443 } else { $Port = 24080 }
}

$DataDir = Join-Path $RepoRoot 'packages\hub\data'
$LogDir = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Get-LogPath {
  $day = Get-Date -Format 'yyyy-MM-dd'
  return Join-Path $LogDir "hub-$day.log"
}

function Write-WatchdogLog([string]$Message) {
  $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  $line = "[$ts] $Message"
  Write-Host $line
  Add-Content -Path (Get-LogPath) -Value $line -Encoding UTF8
}

function Prune-OldLogs {
  $cutoff = (Get-Date).AddDays(-$LogRetentionDays)
  Get-ChildItem -Path $LogDir -Filter 'hub-*.log' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    Remove-Item -Force -ErrorAction SilentlyContinue
}

function Get-LanIps {
  try {
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
      Where-Object {
        $_.IPAddress -ne '127.0.0.1' -and
        $_.IPAddress -notlike '169.254.*' -and
        $_.PrefixOrigin -ne 'WellKnown'
      } |
      Select-Object -ExpandProperty IPAddress -Unique
    return @($ips)
  } catch {
    return @()
  }
}

if (-not (Test-Path (Join-Path $RepoRoot 'packages\pos\dist\index.html'))) {
  Write-WatchdogLog '[POS Hub] Building POS PWA bundle...'
  npm run build -w @pos/pos
}

$env:PORT = "$Port"
$env:POS_ENABLE_BACKUP = '1'
if ($BackupDir.Trim()) {
  $env:POS_BACKUP_DIR = $BackupDir.Trim()
}

if ($Https) {
  $env:POS_HTTPS = '1'
  if ($HttpRedirectPort -gt 0 -and $HttpRedirectPort -ne $Port) {
    $env:POS_HTTP_REDIRECT_PORT = "$HttpRedirectPort"
  }
  $certFile = Join-Path $DataDir 'certs\server-cert.pem'
  if (-not (Test-Path $certFile)) {
    Write-WatchdogLog '[POS Hub] Generating offline LAN Root CA + HTTPS certificate...'
    node packages/hub/tools/setup-https.mjs 2>&1 | Tee-Object -FilePath (Get-LogPath) -Append
  }
} else {
  Remove-Item Env:POS_HTTPS -ErrorAction SilentlyContinue
  Remove-Item Env:POS_HTTP_REDIRECT_PORT -ErrorAction SilentlyContinue
}

$lanIps = Get-LanIps
$scheme = if ($Https) { 'https' } else { 'http' }
Write-WatchdogLog "[POS Hub] Production watchdog started ($scheme on port $Port, hourly SQLite backup ON)."
foreach ($ip in $lanIps) {
  Write-WatchdogLog "[POS Hub] LAN URL: ${scheme}://${ip}:${Port}"
  if ($Https -and $HttpRedirectPort -gt 0 -and $HttpRedirectPort -ne $Port) {
    Write-WatchdogLog "[POS Hub] iPad CA Profile (one-time install): http://${ip}:${HttpRedirectPort}/ca.crt"
  }
}

while ($true) {
  Prune-OldLogs
  $logFile = Get-LogPath
  Write-WatchdogLog 'Launching @pos/hub...'
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & node packages/hub/src/index.ts 2>&1 | ForEach-Object {
      $text = $_.ToString()
      Write-Host $text
      Add-Content -Path (Get-LogPath) -Value $text -Encoding UTF8
    }
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  Write-WatchdogLog "Hub exited with code $code. Restarting in $RestartDelaySeconds seconds..."
  Start-Sleep -Seconds $RestartDelaySeconds
}
