param(
    [switch]$Rebuild, [switch]$NoHotkeys, [switch]$Tray, [switch]$Doctor,
    [ValidateRange(1,65535)][int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 4190 })
)
$ErrorActionPreference = 'Stop'
$previousPort = $env:PORT
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:PORT = [string]$Port
    if ($Doctor) {
        & node server/preflight.mjs
        exit $LASTEXITCODE
    }
    if ($Rebuild -or !(Test-Path -LiteralPath 'dist/index.html')) {
        if (!(Test-Path -LiteralPath 'node_modules/vite')) {
            & npm.cmd install --no-package-lock
            if ($LASTEXITCODE) { throw 'npm install failed' }
        }
        & npm.cmd run build
        if ($LASTEXITCODE) { throw 'vite build failed' }
    }
    if ($Tray) {
        & "$PSScriptRoot/server/tray.ps1" -Port $Port -NoHotkeys:$NoHotkeys
        return
    }
    $url = "http://127.0.0.1:$port"
    function Read-Health {
        try { Invoke-RestMethod "$url/api/health" -TimeoutSec 1 } catch { $null }
    }
    $health = Read-Health
    if ($health.companion -ne $true) {
        $server = Start-Process node -ArgumentList 'server/index.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
        for ($i = 0; $i -lt 50; $i++) {
            Start-Sleep -Milliseconds 200
            $health = Read-Health
            if ($health.companion -eq $true) { break }
            if ($server.HasExited) { throw 'companion exited before health check passed' }
        }
        if ($health.companion -ne $true) { throw "companion did not respond at $url" }
    }
    if (!$NoHotkeys -and !$health.hotkeysConnected) {
        $sidecar = Start-Process powershell.exe -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File server/hotkeys.ps1 -Port $port"
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 250
            $health = Read-Health
            if ($health.hotkeysConnected -or $sidecar.HasExited) { break }
        }
        if (!$health.hotkeysConnected) { Write-Warning 'global hotkeys have not connected. run server/hotkeys.ps1 interactively to diagnose.' }
    }
    Write-Output "alt1://addapp/$url/appconfig.json"
    Write-Output "$url/"
} finally {
    $env:PORT = $previousPort
    Pop-Location
}
