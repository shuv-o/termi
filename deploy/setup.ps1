<#
.SYNOPSIS
Sets Termi up with Docker, and updates it when run again.

.DESCRIPTION
Settings and secrets go into .env. Values already there are kept.
If Windows blocks the script:
  powershell -ExecutionPolicy Bypass -File deploy\setup.ps1

.PARAMETER Url
Address people open Termi at (default http://localhost:22080).
.PARAMETER Build
Build from this checkout instead of using published images.
.PARAMETER Prebuilt
Use published images (the default for a new install).
.PARAMETER WithRunner
Also run Claude Code and Codex (read deploy/RUNNER.md first).
.PARAMETER NoStart
Only write .env.
.PARAMETER Yes
Don't ask anything.
#>
[CmdletBinding()]
param(
    [string]$Url,
    [switch]$Build,
    [switch]$Prebuilt,
    [switch]$WithRunner,
    [switch]$NoStart,
    [switch]$Yes
)
# Works in Windows PowerShell 5.1 and later. Does the same as setup.sh.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

Set-Location (Join-Path $PSScriptRoot '..')
$EnvFile = Join-Path (Get-Location).Path '.env'

function Stop-Setup([string]$Message) {
    [Console]::Error.WriteLine("Error: $Message")
    exit 1
}

# Runs docker quietly; whether it worked. (5.1 turns stderr into an error.)
function Test-Docker([string[]]$Arguments) {
    $before = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & docker @Arguments 2>&1 | Out-Null; return $LASTEXITCODE -eq 0 }
    finally { $ErrorActionPreference = $before }
}

function Invoke-Docker([string[]]$Arguments) {
    $before = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & docker @Arguments } finally { $ErrorActionPreference = $before }
    if ($LASTEXITCODE -ne 0) { Stop-Setup "docker $($Arguments -join ' ') failed." }
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Stop-Setup 'Docker is not installed: https://docs.docker.com/get-docker/'
}
if (-not (Test-Docker @('compose', 'version'))) {
    Stop-Setup 'Docker Compose v2 is missing: https://docs.docker.com/compose/install/'
}
if (-not $NoStart -and -not (Test-Docker @('info'))) {
    Stop-Setup 'Docker is not running, or this user may not use it.'
}

# -- .env ---------------------------------------------------------------------

function Read-Lines { , @([IO.File]::ReadAllText($EnvFile).TrimEnd("`r", "`n") -split "`r?`n") }

function Get-Setting([string]$Key) {
    $value = ''
    foreach ($line in (Read-Lines)) {
        if ($line.StartsWith("$Key=", [StringComparison]::Ordinal)) {
            $value = $line.Substring($Key.Length + 1)
        }
    }
    return $value
}

# Replaces the setting where it stands (also a commented-out one), or adds it.
function Set-Setting([string]$Key, [string]$Value) {
    $lines = Read-Lines
    $at = -1
    $off = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i].StartsWith("$Key=", [StringComparison]::Ordinal)) { $at = $i }
        elseif ($off -lt 0 -and $lines[$i].StartsWith("# $Key=", [StringComparison]::Ordinal)) { $off = $i }
    }
    if ($at -lt 0) { $at = $off }
    if ($at -ge 0) { $lines[$at] = "$Key=$Value" } else { $lines += "$Key=$Value" }
    # UTF-8 without a byte order mark, which Docker would read as part of a name.
    [IO.File]::WriteAllText($EnvFile, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}

# Not set yet, or still the example's placeholder.
function Test-Missing([string]$Key) {
    $value = Get-Setting $Key
    return ($value -eq '' -or $value.StartsWith('change-me'))
}

function New-Secret([int]$Bytes, [switch]$Hex) {
    $data = New-Object byte[] $Bytes
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($data) } finally { $random.Dispose() }
    if ($Hex) { return -join ($data | ForEach-Object { $_.ToString('x2') }) }
    return [Convert]::ToBase64String($data)
}

function Get-ProjectName {
    $before = $ErrorActionPreference, $env:POSTGRES_PASSWORD, $env:GATEWAY_JWT_SECRET
    $ErrorActionPreference = 'Continue'
    $env:POSTGRES_PASSWORD = 'x'
    $env:GATEWAY_JWT_SECRET = 'x'
    try {
        foreach ($line in (& docker compose -f docker-compose.yml config 2>$null)) {
            if ($line -match '^name: (.+)$') { return $Matches[1] }
        }
    }
    finally { $ErrorActionPreference, $env:POSTGRES_PASSWORD, $env:GATEWAY_JWT_SECRET = $before }
    return 'termi'
}

$first = -not (Test-Path $EnvFile)
if ($first) { Copy-Item '.env.example' $EnvFile }
# On Linux and macOS, only for its owner, as setup.sh does.
if ($PSVersionTable.PSVersion.Major -ge 6 -and -not $IsWindows) { & chmod 600 $EnvFile }

# New secrets can't open an old database: its passwords would be lost for good.
$new = @('POSTGRES_PASSWORD', 'SESSION_SECRET', 'ENCRYPTION_KEY', 'GATEWAY_JWT_SECRET' |
        Where-Object { Test-Missing $_ })
$project = Get-ProjectName
$volume = "${project}_postgres-data"
if ($new.Count -gt 0 -and (Test-Docker @('volume', 'inspect', $volume))) {
    if ($first) { Remove-Item $EnvFile -Force }
    Stop-Setup @"
There is already a Termi database (volume $volume), but .env lacks: $($new -join ' ').
Put back the .env it was set up with. Without its ENCRYPTION_KEY the saved
servers can't be read. To start over and delete that database for good:
  docker volume rm $volume
"@
}

if ($first -and -not $Url) {
    $Url = 'http://localhost:22080'
    if (-not $Yes) {
        $reply = Read-Host "Address people will open Termi at [$Url]"
        if ($reply) { $Url = $reply }
    }
}
if ($Url) {
    $Url = $Url -replace '/$', ''
    if ($Url -cnotmatch '^https?://[A-Za-z0-9.-]+(:([0-9]{1,5}))?$') {
        if ($first) { Remove-Item $EnvFile -Force }
        Stop-Setup "$Url is not an address like https://termi.example.com or http://localhost:22080."
    }
    $port = '80'
    if ($Matches.ContainsKey(2)) { $port = $Matches[2] }
    Set-Setting 'NEXT_PUBLIC_APP_URL' $Url
    Set-Setting 'ALLOWED_ORIGINS' $Url
    Set-Setting 'NEXT_PUBLIC_GATEWAY_URL' ('ws' + $Url.Substring(4) + '/gateway')
    Set-Setting 'GATEWAY_PREFIX' '/gateway'
    Set-Setting 'GATEWAY_DOMAIN' ''
    # With https, your own proxy is in front of WEB_PORT.
    if (-not $Url.StartsWith('https://')) { Set-Setting 'WEB_PORT' $port }
}

$files = Get-Setting 'COMPOSE_FILE'
# An older .env doesn't say: Compose then built from docker-compose.yml.
$fromSource = $Build -or (-not $Prebuilt -and $files -notlike '*prebuilt*')
$wanted = 'docker-compose.prebuilt.yml'
if ($fromSource) { $wanted = 'docker-compose.yml' }
# Leave a list of files the user made alone, as long as it has the right one.
if (($files -split '[:;]') -notcontains $wanted) { Set-Setting 'COMPOSE_FILE' $wanted }

foreach ($key in $new) {
    # The database password becomes part of a URL: letters and digits only.
    if ($key -eq 'POSTGRES_PASSWORD') { Set-Setting $key (New-Secret 24 -Hex) }
    else { Set-Setting $key (New-Secret 32) }
}

if ($WithRunner) {
    Set-Setting 'COMPOSE_PROFILES' 'runner'
    if (Test-Missing 'AGENT_RUNNER_SECRET') { Set-Setting 'AGENT_RUNNER_SECRET' (New-Secret 32) }
    if (Test-Missing 'AI_CLI_TOOLS') { Set-Setting 'AI_CLI_TOOLS' 'claude,codex' }
}

Invoke-Docker @('compose', 'config', '--quiet')
Write-Host 'Settings are in .env. Keep a copy of it somewhere safe: without its'
Write-Host 'ENCRYPTION_KEY nobody can read the saved servers, not even from a backup.'
if ($NoStart) { exit 0 }

# -- Start --------------------------------------------------------------------

if (-not $fromSource) { Invoke-Docker @('compose', 'pull', '--ignore-buildable') }
Invoke-Docker @('compose', 'up', '-d', '--build', '--remove-orphans')

Write-Host 'Waiting for Termi to start...'
# Single quotes inside: 5.1 drops double quotes when it calls a program.
$check = "fetch('http://127.0.0.1:22080/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
$tries = 0
while (-not (Test-Docker @('compose', 'exec', '-T', 'web', 'node', '-e', $check))) {
    $tries++
    if ($tries -ge 60) { Stop-Setup 'It did not start in time. See: docker compose logs web' }
    Start-Sleep -Seconds 2
}

$Url = Get-Setting 'NEXT_PUBLIC_APP_URL'
Write-Host ''
Write-Host "Termi is running. Open $Url and create your account."
if ($Url.StartsWith('https://')) {
    $port = Get-Setting 'WEB_PORT'
    if (-not $port) { $port = '22080' }
    Write-Host "Point your HTTPS proxy for that address at port $port of this machine."
}
if (-not (Get-Setting 'SMTP_HOST')) {
    Write-Host 'No email is set up (SMTP_* in .env), so confirmation links are in the log:'
    Write-Host '  docker compose logs web | Select-String "Verify URL"'
}
Write-Host 'Update later: git pull; .\deploy\setup.ps1'
