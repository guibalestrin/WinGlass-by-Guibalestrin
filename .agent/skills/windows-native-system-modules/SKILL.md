---
name: windows-native-system-modules
description: Ready-to-use Rust recipes for Windows 11 in a Tauri app: per-app WASAPI audio mixer (IAudioSessionManager2), notification-area icons via IUIAutomation without showing the taskbar, app launcher with an LRU cache, Ethernet / Wi-Fi detection, SQLite storage encrypted with DPAPI. Use for any native system module.
---

# Native Windows modules (Rust, `windows` crate)

Source: WinGlass `src-tauri/src/win32/*`. Details: `[[WinGlass - Modules natifs Windows]]`.

## Per-app WASAPI audio mixer (`audio.rs`)
- One COM-MTA thread receives commands over a channel (`CoInitializeEx` in that thread).
- `IAudioEndpointVolumeCallback` pushes the state (`audio:state` event, no polling). `IMMNotificationClient` rebinds when the default device changes.
- `IAudioSessionManager2` lists the sessions; group them by executable with a pure, tested function:
```rust
for r in raw.iter().filter(|r| !r.expired) {
    let key = group_key(r);
    // merge: pids, active |= , muted &= (muted only if all are), volume = max
}
```
- Switch the default device: undocumented `IPolicyConfig`, for all three roles.
- UI: the wheel only changes a volume over a slider (native non-passive listener).

## Silent tray via `IUIAutomation` (`tray_icons.rs`)
Rule: never show, target or click the Windows notification area.
1. List: `HKCU\Control Panel\NotifyIconSettings` filtered to running processes (Known-Folder GUID paths expanded).
2. UIA names only when Windows already exposes the area; Windows 10: `ToolbarWindow32` + `TRAYDATA`.
3. Action: restore + focus, then silent UIA `Invoke`, then the Win10 callback, then relaunch the exe; Quit = `WM_CLOSE`, then terminate leftovers.
```rust
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationInvokePattern};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
```

## App launcher + LRU cache (`app_search.rs`, `lru.rs`)
Index: Start Menu ×2, Desktop ×2, every `AppsFolder` item (MSIX/Store, target `shell:AppsFolder\<AUMID>`), App Paths HKCU/HKLM. 60 s TTL, background revalidation. Fuzzy, prefix and initials search. Never Win+S or SearchHost. Typed paths (`C:\…`, `%VAR%`, `~`, never `\\server`): `complete_path`; a folder opens in Explorer, a file is selected, never executed.
```rust
pub struct LruCache<V> { capacity: usize, tick: u64, entries: HashMap<String, (V, u64)> }
// get: bumps the tick; insert: when full, evicts the entry with the lowest tick
```
`HICON→PNG` icon cache: 64-entry LRU.

## Ethernet / Wi-Fi network (`telemetry.rs`)
`GetBestInterface` toward a public address (reads the routing table, sends no packet), then `GetAdaptersAddresses`. Behind a VPN: the active physical adapter with a gateway, wired first. `classify` is pure and tested, returns `ethernet` / `wifi` / `disconnected`.

## SQLite + DPAPI (`storage/db.rs`, `dpapi.rs`)
- Database: `%APPDATA%\<app>\<app>.db`, `rusqlite` with `bundled`.
- Secrets (API keys, URLs, tokens): only base64 DPAPI blobs in a `secrets` table.
```rust
CryptProtectData(&input, w!("<app> secret"), Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
```
- No invented keys, no external telemetry. OAuth tokens come from the official CLIs' files and never leave the process; single-use refresh token: serialised refreshes, atomic rewrite.

## Tests
Decision logic as pure functions (`group_sessions`, `classify`, LRU): `cd src-tauri && cargo test --lib`.
