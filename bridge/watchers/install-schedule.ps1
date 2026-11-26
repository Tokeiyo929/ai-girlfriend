# install-schedule.ps1: register scheduled tasks for the AIGF Neon daily push (v1.179.0).
# Usage: powershell -ExecutionPolicy Bypass -File bridge/watchers/install-schedule.ps1 [-Time1 "10:00"] [-Time2 "21:30"]
# /TR points at a plain .cmd path (no spaces) so schtasks never sees a quoting problem.
# The PIN is read at runtime from bridge/worker/.dev.vars by push-neon-cron.mjs and never
# lands in the task XML (schtasks /query /xml shows the full command line).
# Each run flashes a console window briefly; acceptable for a personal machine.
param(
  [string]$Time1 = "10:00",
  [string]$Time2 = "21:30"
)
$ErrorActionPreference = "Stop"
$cmd = Join-Path $PSScriptRoot "push-neon-task.cmd"
if (-not (Test-Path $cmd)) { throw "missing $cmd" }

schtasks /Create /TN "AIGF push-neon am" /SC DAILY /ST $Time1 /TR "$cmd" /F | Out-Null
schtasks /Create /TN "AIGF push-neon pm" /SC DAILY /ST $Time2 /TR "$cmd" /F | Out-Null
schtasks /Query /TN "AIGF push-neon am" | Select-Object -Last 1
schtasks /Query /TN "AIGF push-neon pm" | Select-Object -Last 1
Write-Host ""
Write-Host "Registered twice-daily push at $Time1 and $Time2 (idempotent; a missed run is picked up next time)."
Write-Host "Remove with: schtasks /Delete /TN `"AIGF push-neon am`" /F   and   schtasks /Delete /TN `"AIGF push-neon pm`" /F"
