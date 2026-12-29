# Interactive / CLI tool to set LAN IP, Subnet Mask, and Gateway on POS-80 / Xprinter (1F 1B 1F B2)
# over a local USB connection (Windows printer 'POS-80') or an existing LAN IP (-TargetHost).
#
# Usage:
#   Interactive (asks for IP / Mask / Gateway):
#     powershell -ExecutionPolicy Bypass -File scripts/set-printer-net.ps1
#   One-line CLI:
#     powershell -ExecutionPolicy Bypass -File scripts/set-printer-net.ps1 -Ip 192.168.2.15 -Gateway 192.168.2.1
param(
  [string]$PrinterName = 'POS-80',
  [string]$TargetHost = '',
  [int]$TargetPort = 9100,
  [string]$Ip = '',
  [string]$Mask = '255.255.255.0',
  [string]$Gateway = ''
)

$ErrorActionPreference = 'Stop'

function Parse-IPv4Bytes([string]$Value, [string]$Label) {
  $trimmed = $Value.Trim()
  $addr = $null
  if (-not [System.Net.IPAddress]::TryParse($trimmed, [ref]$addr) -or $addr.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw "Invalid $Label IPv4 address: '$Value'"
  }
  return $addr.GetAddressBytes()
}

if (-not $Ip.Trim()) {
  $Ip = Read-Host 'New Printer IP Address (e.g. 192.168.2.15)'
}
$ipBytes = Parse-IPv4Bytes $Ip 'IP'

if (-not $Gateway.Trim()) {
  $defaultGw = "$($ipBytes[0]).$($ipBytes[1]).$($ipBytes[2]).1"
  $gwInput = Read-Host "Gateway [$defaultGw]"
  $Gateway = if ($gwInput.Trim()) { $gwInput.Trim() } else { $defaultGw }
}
$maskBytes = Parse-IPv4Bytes $Mask 'Subnet Mask'
$gwBytes = Parse-IPv4Bytes $Gateway 'Gateway'

# Xprinter / POS-80 combined network config command: 1F 1B 1F B2 <IP 4B> <Mask 4B> <GW 4B>
$payload = [byte[]](@(0x1F, 0x1B, 0x1F, 0xB2) + $ipBytes + $maskBytes + $gwBytes)

$tmpBin = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "pos-set-net-$([Guid]::NewGuid().ToString('N')).bin")
try {
  [System.IO.File]::WriteAllBytes($tmpBin, $payload)
  $bridgeScript = Join-Path $PSScriptRoot 'usb-print-bridge.ps1'
  if ($TargetHost.Trim()) {
    & $bridgeScript -TargetHost $TargetHost.Trim() -TargetPort $TargetPort -RawPassthrough -SendFile $tmpBin
  } else {
    & $bridgeScript -PrinterName $PrinterName -RawPassthrough -SendFile $tmpBin
  }
  Write-Host ''
  Write-Host "Done! Sent LAN settings to printer:"
  Write-Host "  IP Address  : $Ip"
  Write-Host "  Subnet Mask : $Mask"
  Write-Host "  Gateway     : $Gateway"
  Write-Host 'Power-cycle the printer (OFF -> hold FEED -> ON) to verify on the Self-Test slip.'
} finally {
  Remove-Item -LiteralPath $tmpBin -Force -ErrorAction SilentlyContinue
}
