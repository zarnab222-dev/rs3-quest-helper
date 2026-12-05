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
    function Test-FreshCompanion($health) {
        return ($health.companion -eq $true -and $health.bridgeProtocol -ge 1)
    }
    # An older companion without the vision bridge protocol would silently keep serving stale routes.
    function Stop-StaleCompanion($health) {
        $stalePid = 0
        if ($health.companion -ne $true -or ![int]::TryParse([string]$health.pid, [ref]$stalePid) -or $stalePid -le 0) { return $false }
        $proc = Get-Process -Id $stalePid -ErrorAction SilentlyContinue
        if (!$proc -or $proc.ProcessName -notmatch '^node') { return $false }
        Write-Warning "stopping outdated companion (pid $stalePid) on port $port"
        Stop-Process -Id $stalePid -Force -ErrorAction SilentlyContinue
        [void]$proc.WaitForExit(5000)
        for ($i = 0; $i -lt 25 -and $null -ne (Read-Health); $i++) { Start-Sleep -Milliseconds 200 }
        return $true
    }
    $health = Read-Health
    if (!(Test-FreshCompanion $health)) {
        if ($health.companion -eq $true -and !(Stop-StaleCompanion $health)) {
            throw "an outdated companion is using port $port and could not be stopped. close it and retry."
        }
        $server = Start-Process node -ArgumentList 'server/index.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
        for ($i = 0; $i -lt 50; $i++) {
            Start-Sleep -Milliseconds 200
            $health = Read-Health
            if (Test-FreshCompanion $health) { break }
            if ($server.HasExited) { throw 'companion exited before health check passed' }
        }
        if (!(Test-FreshCompanion $health)) { throw "companion did not respond at $url" }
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
