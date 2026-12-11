param([int]$Cycles = 3, [switch]$CustomSwitcher, [switch]$ConfirmSelection)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AltTabProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint first, uint second, bool attach);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  public delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hwnd, System.Text.StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  public static IntPtr Picker() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, data) => { var title = new System.Text.StringBuilder(256); GetWindowTextW(hwnd,title,256);
      if(title.ToString()=="WinGlass \u2022 Alt + Tab") found=hwnd; return true; },IntPtr.Zero);
    return found;
  }
  public static void Focus(IntPtr target) {
    uint pid;
    uint foreground = GetWindowThreadProcessId(GetForegroundWindow(),out pid);
    uint current = GetCurrentThreadId();
    bool attached = current != foreground && AttachThreadInput(current,foreground,true);
    try { SetForegroundWindow(target); }
    finally { if(attached) AttachThreadInput(current,foreground,false); }
  }
}
'@
function Pump([int]$ms) {
  $until = [DateTime]::UtcNow.AddMilliseconds($ms)
  while ([DateTime]::UtcNow -lt $until) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 10
  }
}
$previous = [AltTabProbe]::GetForegroundWindow()
$a = New-Object System.Windows.Forms.Form
$b = New-Object System.Windows.Forms.Form
$a.Text = 'WinGlass keyboard check A'
$b.Text = 'WinGlass keyboard check B'
$a.Width = $b.Width = 380
$a.Height = $b.Height = 180
$results = @()
try {
  # Allow the new-window animations and initial activation messages to settle
  # before measuring keyboard switching between these established windows.
  $a.Show(); $b.Show(); Pump 1800
  for ($cycle = 0; $cycle -lt $Cycles; $cycle++) {
    [AltTabProbe]::Focus($b.Handle); Pump 120
    for ($focusAttempt=0; $focusAttempt -lt 10; $focusAttempt++) {
      [AltTabProbe]::Focus($a.Handle); Pump 100
      if ([AltTabProbe]::GetForegroundWindow() -eq $a.Handle) { break }
    }
    $started = [AltTabProbe]::GetForegroundWindow() -eq $a.Handle
    [AltTabProbe]::keybd_event(18, 0, 0, [UIntPtr]::Zero)
    [AltTabProbe]::keybd_event(9, 0, 0, [UIntPtr]::Zero)
    Pump 500
    $panel = [AltTabProbe]::Picker()
    $visible = [AltTabProbe]::IsWindowVisible($panel)
    if ($CustomSwitcher) {
      # Keep Alt held while pressing Tab again, then reverse with Shift+Tab.
      [AltTabProbe]::keybd_event(9, 0, 2, [UIntPtr]::Zero)
      [AltTabProbe]::keybd_event(9, 0, 0, [UIntPtr]::Zero); Pump 160
      [AltTabProbe]::keybd_event(9, 0, 2, [UIntPtr]::Zero)
      # Shift+Tab brings the selection back to B, preserving the expected target.
      [AltTabProbe]::keybd_event(16, 0, 0, [UIntPtr]::Zero)
      Pump 40
      [AltTabProbe]::keybd_event(9, 0, 0, [UIntPtr]::Zero); Pump 160
      [AltTabProbe]::keybd_event(9, 0, 2, [UIntPtr]::Zero)
      [AltTabProbe]::keybd_event(16, 0, 2, [UIntPtr]::Zero)
    }
    [AltTabProbe]::keybd_event(9, 0, 2, [UIntPtr]::Zero)
    $selectionAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($ConfirmSelection) {
      Write-Output ('READY ' + ($cycle + 1))
      if ([Console]::ReadLine() -ne 'release') { throw 'Selection confirmation was not received' }
    }
    [AltTabProbe]::keybd_event(18, 0, 2, [UIntPtr]::Zero)
    Pump 600
    $results += [PSCustomObject]@{cycle=$cycle+1; started=$started; panelVisible=$visible; switched=([AltTabProbe]::GetForegroundWindow() -eq $b.Handle); panelClosed=(-not [AltTabProbe]::IsWindowVisible($panel)); selectionAt=$selectionAt; initial=$a.Handle.ToInt64(); expected=$b.Handle.ToInt64(); actual=[AltTabProbe]::GetForegroundWindow().ToInt64()}
  }
} finally {
  [AltTabProbe]::keybd_event(9, 0, 2, [UIntPtr]::Zero)
  [AltTabProbe]::keybd_event(18, 0, 2, [UIntPtr]::Zero)
  $a.Close(); $b.Close(); $a.Dispose(); $b.Dispose()
  [void][AltTabProbe]::SetForegroundWindow($previous)
}
$results | ConvertTo-Json -Compress
