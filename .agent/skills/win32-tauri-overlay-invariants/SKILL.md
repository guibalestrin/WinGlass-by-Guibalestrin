---
name: win32-tauri-overlay-invariants
description: Strict rules for transparent Win32 overlay windows under Tauri v2 (dock, toast, floating bar). Use whenever you hide the Windows 11 taskbar, handle HWND_TOPMOST, click-through, fullscreen, the emergency hotkey, the recovery guardian or SetWinEventHook. Forbids tao setters after init.
---

# Win32 invariants for Tauri v2 overlays

Source: WinGlass `src-tauri/src/win32/{window_manager,taskbar,guardian,sentinel}.rs`. Details: `[[WinGlass - Invariants Win32 et Windows 11]]`.

## Rule 1: raw HWNDs only after startup
On an overlay window, never call tao's `set_ignore_cursor_events`, `set_always_on_top`, `show` or `hide` after init: tao rewrites the styles from its own flags and the window disappears. Only exception: a single `set_ignore_cursor_events(true)` in `prepare_overlay`, while the window is still hidden. Allowed helpers:

```rust
fn set_click_through(hwnd: HWND, click_through: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let wanted = overlay_ex_style(ex, click_through); // only changes WS_EX_TRANSPARENT
        if wanted != ex { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted); }
    }
}
pub fn show_no_activate(window: &WebviewWindow) {
    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0 as *mut core::ffi::c_void);
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}
fn hide_overlay(window: &WebviewWindow) { /* ShowWindow(hwnd, SW_HIDE): the only path that hides */ }
```
`prepare_overlay`: once before the first show, `SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)`, then click-through on.

## Rule 2: hide the taskbar safely
- Capture the original AppBar state **once**, before any change, in a plain file (`%APPDATA%\<app>\taskbar_state.json`, lock-free, readable from a panic hook).
- Hide `Shell_TrayWnd` **and** `Shell_SecondaryTrayWnd` (`ABS_AUTOHIDE` + `SW_HIDE`). Windows 11 shows them again when the Start menu opens: a 500 ms watcher hides them again.
- Idempotent `restore()`: `SW_SHOW` on every taskbar, then the original `ABM_SETSTATE`, then delete the state file.
- Call `restore()` from: the panic hook, `SetConsoleCtrlHandler`, `WM_QUERYENDSESSION`/`WM_ENDSESSION`, `WM_CLOSE`, `RunEvent::ExitRequested`/`Exit`, the "Restore and quit" menu, the emergency hotkey.
- Release profile with `panic = "unwind"` (otherwise the panic hook cannot restore).
- Single instance: named mutex `Global\<App>SingleInstanceMutex`, `exit(0)` before any change on `ERROR_ALREADY_EXISTS`.

## Rule 3: guardian and watchdog
Hard kill (`taskkill /F`): a windowless copy of the same exe, `--<app>-guardian <pid>`, waits on the process handle, then repairs from the state file.
```rust
Command::new(std::env::current_exe()?)
    .arg(GUARDIAN_FLAG).arg(std::process::id().to_string())
    .creation_flags(CREATE_NO_WINDOW.0 | DETACHED_PROCESS.0).spawn()
```
Exit watchdog: after `restore()`, a thread sleeps `EXIT_GRACE`, then `TerminateProcess` (a lingering process keeps the mutex and blocks the next launch).

## Rule 4: emergency hotkey and fullscreen
Sentinel window (`win32/sentinel.rs`):
```rust
RegisterHotKey(Some(hwnd), HOTKEY_RESTORE_ID, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, u32::from(b'R'))
SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(foreground_hook), 0, 0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS)
```
The hotkey calls `restore()` and persists `native` mode. The hook wakes the fullscreen watcher (fallback: 150 ms poll). Rule: hide the overlay **only** when the current foreground window is fullscreen on its monitor; ignore shell classes (`Progman`, `WorkerW`, trays, `XamlExplorerHostIslandWindow`, `MultitaskingViewFrame`) and yourself. Pure, tested function (`should_hide_for`).

## Rule 5: COM
Every thread calls `CoInitializeEx`/`RoInitialize` itself. No COM/WinRT object crosses into a thread not initialised for it.

## Guard
Any critical system action (power, registry, system files) needs user confirmation. Never show, click or reveal the native taskbar to act.
