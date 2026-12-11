param([Parameter(Mandatory=$true)][int]$AppProcessId, [int]$Cycles = 3)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WinKeyProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint first, uint second, bool attach);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  public delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hwnd, System.Text.StringBuilder text, int max);
  public static IntPtr Dock(uint wanted) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, data) => {
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      var title = new System.Text.StringBuilder(256); GetWindowTextW(hwnd, title, 256);
      if (pid == wanted && title.ToString() == "WinGlass") found = hwnd;
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Focus(IntPtr target) {
    uint pid;
    uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint current = GetCurrentThreadId();
    bool attached = current != foreground && AttachThreadInput(current, foreground, true);
    try { SetForegroundWindow(target); }
    finally { if (attached) AttachThreadInput(current, foreground, false); }
  }
  public static void Tap(byte key, bool extended) {
    uint flags = extended ? 1u : 0u;
    keybd_event(key, 0, flags, UIntPtr.Zero);
    keybd_event(key, 0, flags | 2u, UIntPtr.Zero);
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
[void][WinKeyProbe]::SetProcessDPIAware()
$previous = [WinKeyProbe]::GetForegroundWindow()
$dock = [WinKeyProbe]::Dock([uint32]$AppProcessId)
if ($dock -eq [IntPtr]::Zero) { throw 'WinGlass dock was not found' }
$form = New-Object System.Windows.Forms.Form
$form.Text = 'WinGlass fullscreen Windows-key regression'
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$form.BackColor = [System.Drawing.Color]::Black
$results = @()
try {
  $form.Show()
  # Prime WebView2 accessibility before measuring focused controls: the first
  # UIA connection enables Chromium's accessibility tree asynchronously.
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($dock)
  [void]$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  Pump 1500
  for ($cycle = 0; $cycle -lt $Cycles; $cycle++) {
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
      # Grant this test process foreground rights, as in win-helper.ps1.
      [WinKeyProbe]::Tap(0x12, $false)
      [WinKeyProbe]::Focus($form.Handle)
      Pump 150
      if ([WinKeyProbe]::GetForegroundWindow() -eq $form.Handle) { break }
    }
    Pump 1300
    $started = [WinKeyProbe]::GetForegroundWindow() -eq $form.Handle
    $hidden = -not [WinKeyProbe]::IsWindowVisible($dock)
    $key = if ($cycle % 2 -eq 0) { [byte]0x5B } else { [byte]0x5C }
    [WinKeyProbe]::Tap($key, $true)
    $wake = [Diagnostics.Stopwatch]::StartNew()
    do {
      Pump 100
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      $editFocused = $focused.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit
    } while (-not $editFocused -and $wake.ElapsedMilliseconds -lt 2500)
    $name = $focused.Current.Name
    $foreground = [WinKeyProbe]::GetForegroundWindow() -eq $dock
    $typed = $false
    if ($foreground -and $editFocused) {
      [System.Windows.Forms.SendKeys]::SendWait('12345*2')
      Pump 500
      $value = $focused.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $typed = $value.Current.Value -eq '12345*2'
      [WinKeyProbe]::Tap(0x1B, $false)
      Pump 200
    }
    $results += [PSCustomObject]@{cycle=$cycle+1; startedFullscreen=$started; dockWasHidden=$hidden;
      dockForeground=$foreground; searchFocused=$editFocused; focusedName=$name; acceptedTyping=$typed}
  }
} finally {
  $form.Close()
  $form.Dispose()
  [WinKeyProbe]::Focus($previous)
}
$results | ConvertTo-Json -Compress
if ($results.Where({ -not ($_.startedFullscreen -and $_.dockWasHidden -and $_.dockForeground -and $_.searchFocused -and $_.acceptedTyping) }).Count -gt 0) {
  throw 'Fullscreen Windows-key regression failed'
}
