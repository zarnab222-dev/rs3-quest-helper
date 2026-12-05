param([ValidateRange(1,65535)][int]$Port = 4190)
$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Net.Http -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;

public static class QuestHotkeys {
    [StructLayout(LayoutKind.Sequential)]
    struct MSG {
        public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam;
        public uint time; public int x; public int y; public uint lPrivate;
    }
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr hwnd, UIntPtr id, uint ms, IntPtr proc);
    [DllImport("user32.dll")] static extern bool KillTimer(IntPtr hwnd, UIntPtr id);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint tid, uint msg, UIntPtr w, IntPtr l);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    static void Post(HttpClient client, string url, string action) {
        try {
            string json = "{\"action\":\"" + action + "\",\"source\":\"hotkeys-ps1\"}";
            using (var body = new StringContent(json, Encoding.UTF8, "application/json"))
            using (var response = client.PostAsync(url, body).GetAwaiter().GetResult())
                response.EnsureSuccessStatusCode();
        } catch (HttpRequestException) { }
          catch (OperationCanceledException) { }
    }
    public static void Run(int port) {
        var actions = new[] {"next","back","toggle_overlay","toggle_map","speak_step","scan_backpack"};
        var keys = new uint[] {0x27,0x25,0x26,0x28,0x53,0x42};
        var ids = new List<int>();
        uint tid = GetCurrentThreadId();
        ConsoleCancelEventHandler cancel = (sender,e) => {
            e.Cancel = true;
            PostThreadMessage(tid, 0x12, UIntPtr.Zero, IntPtr.Zero);
        };
        UIntPtr timer = UIntPtr.Zero;
        string url = "http://127.0.0.1:" + port + "/api/hotkey";
        using (var client = new HttpClient()) {
            client.Timeout = TimeSpan.FromSeconds(2);
            Console.CancelKeyPress += cancel;
            try {
                for (int i=0; i<keys.Length; i++) {
                    const uint MOD_ALT = 1, MOD_CONTROL = 2, MOD_NOREPEAT = 0x4000;
                    uint modifiers = MOD_ALT | MOD_NOREPEAT;
                    if (actions[i] == "scan_backpack") modifiers |= MOD_CONTROL;
                    if (!RegisterHotKey(IntPtr.Zero, i+1, modifiers, keys[i])) {
                        int error = Marshal.GetLastWin32Error();
                        Console.Error.WriteLine("hotkey unavailable: {0} (Win32 {1})", actions[i], error);
                        continue;
                    }
                    ids.Add(i+1);
                }
                if (ids.Count == 0) throw new InvalidOperationException("no hotkeys registered");
                timer = SetTimer(IntPtr.Zero, UIntPtr.Zero, 20000, IntPtr.Zero);
                if (timer == UIntPtr.Zero) throw new InvalidOperationException("cannot start heartbeat");
                Post(client,url,"heartbeat");
                MSG msg;
                while (GetMessage(out msg,IntPtr.Zero,0,0) > 0) {
                    if (msg.message == 0x113) Post(client,url,"heartbeat");
                    if (msg.message == 0x312) Post(client,url,actions[(int)msg.wParam.ToUInt32()-1]);
                }
            } finally {
                foreach (int id in ids) UnregisterHotKey(IntPtr.Zero,id);
                if (timer != UIntPtr.Zero) KillTimer(IntPtr.Zero,timer);
                Console.CancelKeyPress -= cancel;
            }
        }
    }
}
"@
[QuestHotkeys]::Run($Port)
