$ErrorActionPreference = 'Stop'
$preview = Join-Path $PSScriptRoot 'preview-lan.py'
$address = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -like '10.*' -or $_.IPAddress -like '192.168.*' } |
    Sort-Object { if ($_.InterfaceAlias -like '*WLAN*') { 0 } else { 1 } } |
    Select-Object -First 1
Write-Host 'Childhood Arcade LAN preview'
Write-Host 'Local:   http://127.0.0.1:8080/'
if ($address) { Write-Host ('Network: http://' + $address.IPAddress + ':8080/') }
else { Write-Host 'Network: use this PC LAN IPv4 address with port 8080' }
Write-Host 'Keep this window open. Press Ctrl+C to stop.'
if ($address) { python -X utf8 $preview --lan-address $address.IPAddress }
else { python -X utf8 $preview }
