param(
    [ValidateRange(1,65535)][int]$Port = 4190,
    [switch]$NoHotkeys,
    [switch]$TrayHost
)

$ErrorActionPreference = 'Stop'
if (!$TrayHost) {
    $arguments = "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$PSCommandPath"" -TrayHost -Port $Port"
    if ($NoHotkeys) { $arguments += ' -NoHotkeys' }
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList $arguments
    return
}

Add-Type -AssemblyName System.Windows.Forms,System.Drawing
# Drain both pipes off the UI thread into one append-only log per child.
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

public sealed class QuestTrayChild : IDisposable {
    private readonly Process process = new Process();
    private readonly StreamWriter log;
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);

    public QuestTrayChild(string exe, string args, string root, string logName, int port) {
        log = File.AppendText(Path.Combine(root, "data", logName));
        log.AutoFlush = true;
        try {
            var start = new ProcessStartInfo(exe, args) {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.EnvironmentVariables["PORT"] = port.ToString();
            process.StartInfo = start;
            process.OutputDataReceived += WriteLine;
            process.ErrorDataReceived += WriteLine;
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
        } catch { Dispose(); throw; }
    }

    private void WriteLine(object sender, DataReceivedEventArgs e) {
        if (e.Data != null) lock (log) log.WriteLine(e.Data);
    }

    public bool HasExited { get { return process.HasExited; } }

    public void Dispose() {
        try {
            if (!process.HasExited) process.Kill();
            process.WaitForExit();
        } catch (InvalidOperationException) {
            // Startup failed, or the process exited between the check and kill.
        } finally {
            process.Dispose();
            log.Dispose();
        }
    }
}
'@

$root = Split-Path -Parent $PSScriptRoot
$url = "http://127.0.0.1:$Port"
$install = "alt1://addapp/$url/appconfig.json"
$server = $null
$hotkeys = $null
$customIcon = $null
$tray = New-Object Windows.Forms.NotifyIcon
$menu = New-Object Windows.Forms.ContextMenuStrip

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
    Stop-Process -Id $stalePid -Force -ErrorAction SilentlyContinue
    [void]$proc.WaitForExit(5000)
    for ($i = 0; $i -lt 25 -and $null -ne (Read-Health); $i++) { Start-Sleep -Milliseconds 200 }
    return $true
}
function Start-Companion {
    # A pre-existing companion can answer health checks before our child exits.
    $portError = $null
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    $probe.ExclusiveAddressUse = $true
    try { $probe.Start() } catch { $portError = $_.Exception.Message }
    finally { $probe.Stop() }
    if ($portError) {
        $health = Read-Health
        if (Test-FreshCompanion $health) { return $null }
        if (!(Stop-StaleCompanion $health)) { throw "cannot start companion on port $Port. $portError" }
    }
    $child = [QuestTrayChild]::new('node.exe', 'server/index.mjs', $root, 'server.log', $Port)
    try {
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            $health = Read-Health
            if ($child.HasExited) {
                if (Test-FreshCompanion $health) { $child.Dispose(); return $null }
                throw 'companion exited during startup. see data/server.log'
            }
            if ((Test-FreshCompanion $health) -and !$child.HasExited) { return $child }
            Start-Sleep -Milliseconds 150
        }
        throw 'companion health check timed out. see data/server.log'
    } catch {
        $child.Dispose()
        throw
    }
}
function Start-Hotkeys {
    if ($NoHotkeys) { return }
    if ($script:hotkeys) {
        if (!$script:hotkeys.HasExited) { return }
        $script:hotkeys.Dispose()
        $script:hotkeys = $null
    } elseif ((Read-Health).hotkeysConnected) { return }
    $argsForHotkeys = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File server/hotkeys.ps1 -Port $Port"
    $script:hotkeys = [QuestTrayChild]::new('powershell.exe', $argsForHotkeys, $root, 'hotkeys.log', $Port)
    Start-Sleep -Milliseconds 2000
    if ($script:hotkeys.HasExited) { Show-TrayError 'global hotkeys exited. see data/hotkeys.log' }
}
function Show-TrayError($message) {
    $tray.ShowBalloonTip(5000, 'RS3 Quest Helper', [string]$message, [Windows.Forms.ToolTipIcon]::Error)
}
function Open-Helper {
    try { Start-Process "$url/" } catch { Show-TrayError $_ }
}
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'data'))
    $tray.Icon = [Drawing.SystemIcons]::Application
    try {
        $bitmap = [Drawing.Bitmap]::new((Join-Path $root 'icon.png'))
        try {
            $handle = $bitmap.GetHicon()
            try {
                $borrowed = [Drawing.Icon]::FromHandle($handle)
                try { $customIcon = $borrowed.Clone() } finally { $borrowed.Dispose() }
                $tray.Icon = $customIcon
            } finally { [void][QuestTrayChild]::DestroyIcon($handle) }
        } finally { $bitmap.Dispose() }
    } catch { $tray.Icon = [Drawing.SystemIcons]::Application }

    $tray.Text = 'RS3 Quest Helper'
    $tray.ContextMenuStrip = $menu
    $header = $menu.Items.Add("RS3 Quest Helper (127.0.0.1:$Port)")
    $header.Enabled = $false
    $menu.Items.Add('Open in Browser').add_Click({ Open-Helper })
    $menu.Items.Add('Add to Alt1').add_Click({
        try { Start-Process $install } catch { Show-TrayError $_ }
    })
    $menu.Items.Add('Copy Alt1 Install Link').add_Click({
        try { Set-Clipboard -Value $install } catch { Show-TrayError $_ }
    })
    $menu.Items.Add('Restart Server').add_Click({
        try {
            if ($script:server) { $script:server.Dispose(); $script:server = $null }
            $script:server = Start-Companion
            Start-Hotkeys
        } catch { Show-TrayError $_ }
    })
    $menu.Items.Add('Quit').add_Click({ [Windows.Forms.Application]::ExitThread() })
    $tray.add_MouseDoubleClick({
        param($sender, $eventArgs)
        if ($eventArgs.Button -eq [Windows.Forms.MouseButtons]::Left) { Open-Helper }
    })

    $server = Start-Companion
    $tray.Visible = $true
    Start-Hotkeys
    [Windows.Forms.Application]::Run()
} catch {
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'RS3 Quest Helper')
} finally {
    $tray.Visible = $false
    $tray.Dispose()
    $menu.Dispose()
    if ($customIcon) { $customIcon.Dispose() }
    if ($hotkeys) { $hotkeys.Dispose() }
    if ($server) { $server.Dispose() }
}
