# The server for a play session, in one line each: start it and say what address to give the
# others, ask how it is, stop it. The address is read fresh every time, because it changes with
# the network the computer is on.
#
#   scripts\play.ps1 start     start the server if it is not up, wait until it listens, print the addresses
#   scripts\play.ps1 address   print the addresses
#   scripts\play.ps1 status    is it up, who is in, the addresses
#   scripts\play.ps1 stop      save the world and stop; refuses while someone is in, unless -Force
#
# The server is the one in local-server\ (see the README, "A server to play on"). It is started
# on its own, not as a child of this script, so it keeps running after the script has returned.
param(
  [Parameter(Position = 0)][ValidateSet('start', 'address', 'status', 'stop')][string]$Do = 'status',
  [switch]$Force
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$server = Join-Path $root 'local-server'
$rcon = Join-Path $root 'scripts\rcon.js'

$port = 25565
$props = Join-Path $server 'server.properties'
if (Test-Path -LiteralPath $props) {
  $line = Select-String -LiteralPath $props -Pattern '^server-port=(\d+)' | Select-Object -First 1
  if ($line) { $port = [int]$line.Matches[0].Groups[1].Value }
}

function Test-Up { [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) }

function Show-Addresses {
  "On this computer: localhost:$port"
  $nets = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' })
  if (-not $nets.Count) { 'For the others:   this computer is on no network right now.'; return }
  foreach ($net in $nets) {
    foreach ($a in $net.IPv4Address) { "For the others:   $($a.IPAddress):$port   ($($net.InterfaceAlias); they have to be on the same network)" }
  }
}

# Who is in the world, as the server itself tells it: @{ Count; Names }, or $null if it cannot be asked.
function Get-Players {
  $out = (& node $rcon 'list' 2>&1 | Out-String)
  if ($out -match 'There are (\d+) of a max of \d+ players online:?\s*(.*)') {
    [pscustomobject]@{ Count = [int]$Matches[1]; Names = $Matches[2].Trim() }
  }
}

switch ($Do) {
  'start' {
    if (Test-Up) {
      'The server is already up.'
    } else {
      $start = Join-Path $server 'start.ps1'
      if (-not (Test-Path -LiteralPath $start)) { throw "There is no server at $server (see the README, 'A server to play on')." }
      $shell = (Get-Process -Id $PID).Path
      Start-Process -FilePath $shell -ArgumentList '-NoProfile', '-File', "`"$start`"" -WindowStyle Hidden | Out-Null
      $deadline = (Get-Date).AddSeconds(150)
      while ((Get-Date) -lt $deadline -and -not (Test-Up)) { Start-Sleep -Milliseconds 1500 }
      if (-not (Test-Up)) { throw "The server is not listening on $port after 150 s. Its own account is in $server\logs\latest.log." }
      'The server is up.'
    }
    Show-Addresses
  }
  'address' { Show-Addresses }
  'status' {
    if (-not (Test-Up)) { 'The server is not running.'; break }
    $in = Get-Players
    $who = if (-not $in) { 'it could not be asked' } elseif ($in.Count) { $in.Names } else { 'nobody' }
    "The server is up. In the world: $who."
    Show-Addresses
  }
  'stop' {
    if (-not (Test-Up)) { 'The server is not running.'; break }
    $in = Get-Players
    if ($in -and $in.Count -gt 0 -and -not $Force) {
      "Not stopped: $($in.Count) in the world ($($in.Names)). Ask them first, or add -Force."
      exit 2
    }
    & node $rcon 'save-all' 'stop' | Out-Null
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline -and (Test-Up)) { Start-Sleep -Milliseconds 1000 }
    if (Test-Up) { throw 'The server is still listening after 60 s.' }
    'The world is saved and the server is down.'
  }
}
