# Captures the RuneScape 3 client window and prints one JSON object to stdout:
#   { ok: true, width, height, dpiScale, mimeType: "image/jpeg", imageBase64 }  or  { ok: false, error }
# Windows PowerShell 5.1: Add-Type compiles C# 5 (no $"" interpolation, no ?. operators).
$ErrorActionPreference = 'Stop'

function Write-Result([hashtable]$value) {
  [Console]::Out.Write(($value | ConvertTo-Json -Compress))
}

try {
  Add-Type -AssemblyName System.Drawing
  if (-not ('Rs3Capture.Native' -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

namespace Rs3Capture {
  public class Candidate {
    public IntPtr Handle;
    public int Width;
    public int Height;
    public bool Minimized;
  }

  public static class Native {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hWnd);

    const uint PW_RENDERFULLCONTENT = 2;

    public static void EnableDpiAwareness() {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch (EntryPointNotFoundException) { }
      try { SetProcessDPIAware(); } catch (EntryPointNotFoundException) { }
    }

    public static double DpiScale(IntPtr hWnd) {
      try {
        uint dpi = GetDpiForWindow(hWnd);
        if (dpi > 0) return dpi / 96.0;
      } catch (EntryPointNotFoundException) { }
      return 1.0;
    }

    static string ProcessName(IntPtr hWnd) {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      try { using (Process p = Process.GetProcessById((int)pid)) { return p.ProcessName; } }
      catch (Exception) { return ""; }
    }

    public static Candidate FindRuneScape() {
      List<Candidate> found = new List<Candidate>();
      EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
        if (!IsWindowVisible(hWnd)) return true;
        StringBuilder title = new StringBuilder(256);
        GetWindowText(hWnd, title, title.Capacity);
        string name = title.ToString();
        bool match = string.Equals(ProcessName(hWnd), "rs2client", StringComparison.OrdinalIgnoreCase)
          || name.Equals("RuneScape", StringComparison.OrdinalIgnoreCase)
          || name.StartsWith("RuneScape -", StringComparison.OrdinalIgnoreCase);
        if (!match) return true;
        RECT r;
        if (!GetWindowRect(hWnd, out r)) return true;
        Candidate c = new Candidate();
        c.Handle = hWnd;
        c.Width = r.Right - r.Left;
        c.Height = r.Bottom - r.Top;
        c.Minimized = IsIconic(hWnd);
        if (c.Minimized || (c.Width >= 200 && c.Height >= 150)) found.Add(c);
        return true;
      }, IntPtr.Zero);
      Candidate best = null;
      foreach (Candidate c in found) {
        if (c.Minimized) { if (best == null) best = c; continue; }
        if (best == null || best.Minimized || (long)c.Width * c.Height > (long)best.Width * best.Height) best = c;
      }
      return best;
    }

    static bool LooksBlank(Bitmap bmp) {
      int stepX = Math.Max(1, bmp.Width / 16);
      int stepY = Math.Max(1, bmp.Height / 16);
      for (int y = stepY / 2; y < bmp.Height; y += stepY) {
        for (int x = stepX / 2; x < bmp.Width; x += stepX) {
          Color px = bmp.GetPixel(x, y);
          if (px.R > 8 || px.G > 8 || px.B > 8) return false;
        }
      }
      return true;
    }

    // PrintWindow only, never a screen-copy fallback: that would grab whatever
    // other app is covering RuneScape and ship it to the vision API. Null means capture failed.
    public static Bitmap Capture(IntPtr hWnd, int width, int height) {
      Bitmap bmp = new Bitmap(width, height, PixelFormat.Format32bppArgb);
      bool printed;
      using (Graphics g = Graphics.FromImage(bmp)) {
        IntPtr hdc = g.GetHdc();
        try { printed = PrintWindow(hWnd, hdc, PW_RENDERFULLCONTENT); }
        finally { g.ReleaseHdc(hdc); }
      }
      if (printed && !LooksBlank(bmp)) return bmp;
      bmp.Dispose();
      return null;
    }

    public static Bitmap Downscale(Bitmap source, int maxWidth) {
      if (source.Width <= maxWidth) return source;
      int height = Math.Max(1, (int)Math.Round(source.Height * (maxWidth / (double)source.Width)));
      Bitmap scaled = new Bitmap(maxWidth, height, PixelFormat.Format24bppRgb);
      using (Graphics g = Graphics.FromImage(scaled)) {
        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
        g.DrawImage(source, 0, 0, maxWidth, height);
      }
      source.Dispose();
      return scaled;
    }

    public static string EncodeJpeg(Bitmap bmp, long quality) {
      ImageCodecInfo codec = null;
      foreach (ImageCodecInfo info in ImageCodecInfo.GetImageEncoders()) {
        if (info.MimeType == "image/jpeg") { codec = info; break; }
      }
      using (EncoderParameters parameters = new EncoderParameters(1))
      using (System.IO.MemoryStream stream = new System.IO.MemoryStream()) {
        parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        bmp.Save(stream, codec, parameters);
        return Convert.ToBase64String(stream.ToArray());
      }
    }
  }
}
'@
  }

  [Rs3Capture.Native]::EnableDpiAwareness()
  $window = [Rs3Capture.Native]::FindRuneScape()
  if ($null -eq $window) { Write-Result @{ ok = $false; error = 'RuneScape window not found' }; exit 0 }
  if ($window.Minimized) { Write-Result @{ ok = $false; error = 'RuneScape window is minimized' }; exit 0 }

  $dpiScale = [Rs3Capture.Native]::DpiScale($window.Handle)
  $bitmap = [Rs3Capture.Native]::Capture($window.Handle, $window.Width, $window.Height)
  if ($null -eq $bitmap) { Write-Result @{ ok = $false; error = 'window_capture_failed' }; exit 0 }
  $bitmap = [Rs3Capture.Native]::Downscale($bitmap, 960)
  try {
    $base64 = [Rs3Capture.Native]::EncodeJpeg($bitmap, 72)
    $width = $bitmap.Width
    $height = $bitmap.Height
  } finally { $bitmap.Dispose() }

  # Base64 needs no JSON escaping; building the string directly avoids ConvertTo-Json overhead on large frames.
  $scale = $dpiScale.ToString('0.###', [System.Globalization.CultureInfo]::InvariantCulture)
  [Console]::Out.Write('{"ok":true,"width":' + $width + ',"height":' + $height + ',"dpiScale":' + $scale + ',"mimeType":"image/jpeg","imageBase64":"' + $base64 + '"}')
} catch {
  Write-Result @{ ok = $false; error = ('capture failed: ' + $_.Exception.Message) }
}
