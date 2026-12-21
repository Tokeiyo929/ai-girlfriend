$ErrorActionPreference = 'Stop'
$config = Join-Path $PSScriptRoot '..\bridge\worker\.dev.vars'
$line = Get-Content -LiteralPath $config | Where-Object { $_ -match '^\s*AIGF_PIN\s*=' } | Select-Object -First 1
if (-not $line) { throw 'AIGF_PIN is missing from the local worker configuration.' }
$value = ($line -split '=', 2)[1].Trim().Trim('"', "'")
if (-not $value) { throw 'AIGF_PIN is empty.' }
Set-Clipboard -Value $value
Write-Output 'Copied the access code. Clear your clipboard after use.'
