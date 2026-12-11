# Native fixture for check-desktop-live.mjs. Only its own forms are closed.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class DesktopProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint first, uint second, bool attach);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int mode);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hwnd, System.Text.StringBuilder text, int size);
  public static long[] ShellPanels() {
    var panels = new List<long>();
    EnumWindows((hwnd, data) => {
      if (!IsWindowVisible(hwnd)) return true;
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      try {
        var name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
        var cls = new System.Text.StringBuilder(128); GetClassNameW(hwnd, cls, 128);
        if (name == "StartMenuExperienceHost" || name == "SearchApp" || name == "SearchHost" || name == "ShellExperienceHost" || name == "Widgets" || name == "Taskmgr" || (name == "explorer" && (cls.ToString() == "CabinetWClass" || cls.ToString() == "#32770"))) panels.Add(hwnd.ToInt64());
      } catch (ArgumentException) {} catch (System.ComponentModel.Win32Exception) {}
      return true;
    }, IntPtr.Zero);
    return panels.ToArray();
  }
  public static void Key(byte vk, bool down) {
    uint flags = vk == 0x5B || vk == 0x5C ? 1u : 0u;
    keybd_event(vk, 0, flags | (down ? 0u : 2u), UIntPtr.Zero);
  }
  public static void Focus(IntPtr hwnd) {
    uint pid;
    uint current = GetCurrentThreadId(), foreground = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    bool attached = foreground != current && AttachThreadInput(current, foreground, true);
    try { SetForegroundWindow(hwnd); }
    finally { if (attached) AttachThreadInput(current, foreground, false); }
  }
  public static long[] Trays() {
    var result = new List<long>();
    foreach (var cls in new[]{"Shell_TrayWnd", "Shell_SecondaryTrayWnd"}) {
      IntPtr after = IntPtr.Zero;
      for (int i=0; i<64; i++) {
        after = FindWindowExW(IntPtr.Zero, after, cls, null);
        if (after == IntPtr.Zero) break;
        result.Add(after.ToInt64());
      }
    }
    return result.ToArray();
  }
  public static void Tap(byte vk) {
    uint extended = vk == 0x5B || vk == 0x5C ? 1u : 0u;
    keybd_event(vk, 0, extended, UIntPtr.Zero);
    keybd_event(vk, 0, extended | 2u, UIntPtr.Zero);
  }
}
'@
function Pump([int]$ms) {
  $until = [DateTime]::UtcNow.AddMilliseconds($ms)
  do { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 5 } while ([DateTime]::UtcNow -lt $until)
}
[void][DesktopProbe]::SetProcessDPIAware()
$previous = [DesktopProbe]::GetForegroundWindow()
$cursor = [System.Windows.Forms.Cursor]::Position
$form = New-Object System.Windows.Forms.Form
$form.Text = 'WinGlass activation regression fixture'
$form.Width = 650
$form.Height = 400
$form.StartPosition = 'CenterScreen'
$heldLeft = $false
try {
  $form.Show()
  # A hidden console launch sets STARTUPINFO's first-show override; show the fixture explicitly.
  [void][DesktopProbe]::ShowWindowAsync($form.Handle, 1)
  Pump 300
  @{ hwnd = $form.Handle.ToInt64(); pid = $PID } | ConvertTo-Json -Compress
  $lineTask = [Console]::In.ReadLineAsync()
  while ($true) {
    Pump 10
    if (-not $lineTask.IsCompleted) { continue }
    $line = $lineTask.Result
    if ($null -eq $line) { break }
    $request = $line | ConvertFrom-Json
    $result = $null
    switch ($request.action) {
      'focus' { [DesktopProbe]::Tap(0xE8); Pump 20; [DesktopProbe]::Focus($form.Handle); Pump 80 }
      'fullscreen' {
        [void][DesktopProbe]::ShowWindowAsync($form.Handle, 9)
        $form.FormBorderStyle = 'None'
        $form.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        [DesktopProbe]::Tap(0xE8)
        Pump 20
        [DesktopProbe]::Focus($form.Handle)
        Pump 120
      }
      'type' { [System.Windows.Forms.SendKeys]::SendWait($request.text); Pump 120 }
      'click' {
        if ($null -ne $request.x -and $null -ne $request.y) {
          [void][DesktopProbe]::SetCursorPos($request.x, $request.y)
          Pump 80
        }
        [DesktopProbe]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        Pump 40
        [DesktopProbe]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        Pump 150
      }
      'move' { [void][DesktopProbe]::SetCursorPos($request.x, $request.y); Pump 80 }
      'press' { $heldLeft = $true; [DesktopProbe]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); Pump 50 }
      'release' {
        if ($heldLeft) { [DesktopProbe]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); $heldLeft = $false }
        Pump 80
      }
      'key' { [DesktopProbe]::Tap([byte]$request.key); Pump 120 }
      'chord' {
        $beforePanels = [DesktopProbe]::ShellPanels()
        $leaked = New-Object 'System.Collections.Generic.HashSet[long]'
        try {
          foreach ($key in $request.keys) {
            [DesktopProbe]::Key([byte]$key, $true); Pump 35
            foreach ($panel in [DesktopProbe]::ShellPanels()) { if ($panel -notin $beforePanels) { [void]$leaked.Add($panel) } }
          }
        } finally {
          for ($k = $request.keys.Count - 1; $k -ge 0; $k--) { [DesktopProbe]::Key([byte]$request.keys[$k], $false); Pump 35 }
        }
        Pump 250
        foreach ($panel in [DesktopProbe]::ShellPanels()) { if ($panel -notin $beforePanels) { [void]$leaked.Add($panel) } }
        $result = @{ leaked = @($leaked); foreground = [DesktopProbe]::GetForegroundWindow().ToInt64() }
      }
      'show-trays' {
        $results = @()
        foreach ($tray in [DesktopProbe]::Trays()) {
          [void][DesktopProbe]::ShowWindowAsync([IntPtr]$tray, 8)
          $watch = [Diagnostics.Stopwatch]::StartNew()
          Pump 15
          while ([DesktopProbe]::IsWindowVisible([IntPtr]$tray) -and $watch.ElapsedMilliseconds -lt 1200) { Pump 5 }
          $results += @{ hwnd = $tray; hidden = -not [DesktopProbe]::IsWindowVisible([IntPtr]$tray); hideMs = $watch.ElapsedMilliseconds }
        }
        $result = @{ trays = $results }
      }
      'quit' { break }
      'state' {}
      default { throw "Unknown fixture action $($request.action)" }
    }
    if ($request.action -eq 'quit') { break }
    if ($null -eq $result) {
      $result = @{ foreground = [DesktopProbe]::GetForegroundWindow().ToInt64(); iconic = [DesktopProbe]::IsIconic($form.Handle); visible = [DesktopProbe]::IsWindowVisible($form.Handle) }
    }
    $result | ConvertTo-Json -Compress -Depth 5
    $lineTask = [Console]::In.ReadLineAsync()
  }
} finally {
  if ($heldLeft) { [DesktopProbe]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
  $form.Close()
  $form.Dispose()
  [void][DesktopProbe]::SetCursorPos($cursor.X, $cursor.Y)
  [void][DesktopProbe]::SetForegroundWindow($previous)
}
