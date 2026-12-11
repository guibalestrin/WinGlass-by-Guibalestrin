//! While WinGlass is active, consume both ends of Windows-key chords before the shell sees them.
//! Search/center settings choose WinGlass actions; turning them off never restores native panels.
//! Exiting WinGlass removes the process-owned hook and restores normal Windows shortcuts.
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};

pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;
const OWN_INPUT: usize = 0x5747_4C53;
const VK_MASK: u32 = 0xE8;
pub(crate) const WM_OPEN_SEARCH: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x31;
pub(crate) const WM_OPEN_CENTER: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x32;
pub(crate) const WM_MASK_MENU: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x33;
pub(crate) const WM_OPEN_CLIPBOARD: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x34;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict { Pass, Block, OpenSearch, OpenCenter, OpenClipboard, MaskMenu }

struct ShellKeys { win: [bool; 2], spoiled: bool, blocked: [bool; 256] }
impl ShellKeys {
    const fn new() -> Self { Self { win: [false; 2], spoiled: false, blocked: [false; 256] } }
    fn key(&mut self, vk: u32, down: bool, ctrl: bool, alt: bool, shift: bool) -> Verdict {
        if vk == VK_LWIN || vk == VK_RWIN {
            let index = usize::from(vk == VK_RWIN);
            if down {
                if !self.win[index] {
                    self.spoiled = self.win.iter().any(|&held| held) || ctrl || alt || shift;
                    self.win[index] = true;
                }
                return Verdict::Block;
            }
            let lone = self.win[index] && !self.spoiled;
            self.win[index] = false;
            if !self.win.iter().any(|&held| held) { self.spoiled = false; }
            return if lone { Verdict::OpenSearch } else { Verdict::Block };
        }
        let Some(blocked) = self.blocked.get_mut(vk as usize) else { return Verdict::Pass };
        if *blocked {
            if !down { *blocked = false; }
            return Verdict::Block;
        }
        if down && self.win.iter().any(|&held| held) {
            self.spoiled = true;
            *blocked = true;
            return match (vk, ctrl || alt || shift) {
                (0x41, false) => Verdict::OpenCenter,
                (0x56, false) => Verdict::OpenClipboard,
                _ => Verdict::Block,
            };
        }
        if down && ((vk == 0x1B && ctrl) || (alt && matches!(vk, 0x1B | 0x20))) {
            *blocked = true;
            return if alt { Verdict::MaskMenu } else { Verdict::Block };
        }
        Verdict::Pass
    }
}

static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);
static STATE: Mutex<ShellKeys> = Mutex::new(ShellKeys::new());
static DOCK: AtomicIsize = AtomicIsize::new(0);
static APP: OnceCell<AppHandle> = OnceCell::new();
static ACTIVE: AtomicBool = AtomicBool::new(false);
static WANTED: AtomicBool = AtomicBool::new(false);
static CENTER_WANTED: AtomicBool = AtomicBool::new(false);
static WIN_EVENTS: AtomicU32 = AtomicU32::new(0);
static WIN_BLOCKED: AtomicU32 = AtomicU32::new(0);

pub(crate) fn keyboard_status() -> (u32, u32, bool) {
    (WIN_EVENTS.load(Ordering::Relaxed), WIN_BLOCKED.load(Ordering::Relaxed), ACTIVE.load(Ordering::SeqCst))
}

pub fn sync_from_settings(app: &AppHandle) {
    use tauri::Manager;
    let state = app.state::<crate::AppState>();
    let settings = state.settings.read().clone();
    let layout = state.db.kv_get("layout");
    let has_search = layout.as_deref().and_then(|text| serde_json::from_str::<Vec<serde_json::Value>>(text).ok())
        .is_none_or(|items| items.iter().any(|item| item.get("widgetId").and_then(|v| v.as_str()) == Some("search")));
    let dock = app.get_webview_window("dock").and_then(|w| w.hwnd().ok()).map(|raw| HWND(raw.0));
    let _ = APP.set(app.clone());
    DOCK.store(dock.map_or(0, |h| h.0 as isize), Ordering::SeqCst);
    WANTED.store(settings.win_key_search && has_search && !settings.disabled_modules.iter().any(|m| m == "search"), Ordering::SeqCst);
    CENTER_WANTED.store(settings.win_a_center, Ordering::SeqCst);
    ACTIVE.store(dock.is_some(), Ordering::SeqCst);
}

pub fn set_enabled(app: &AppHandle, dock: Option<HWND>) {
    let _ = APP.set(app.clone());
    DOCK.store(dock.map_or(0, |h| h.0 as isize), Ordering::SeqCst);
    WANTED.store(dock.is_some(), Ordering::SeqCst);
    CENTER_WANTED.store(false, Ordering::SeqCst);
    ACTIVE.store(dock.is_some(), Ordering::SeqCst);
    if dock.is_none() { *STATE.lock() = ShellKeys::new(); }
}

pub(crate) fn attach_hook_thread(tid: u32) { HOOK_THREAD.store(tid, Ordering::SeqCst); }
fn own_replay(vk: u32, extra_info: usize, injected: bool) -> bool {
    vk == VK_MASK && extra_info == OWN_INPUT && injected
}

pub(crate) fn handle_key(info: &windows::Win32::UI::WindowsAndMessaging::KBDLLHOOKSTRUCT, pressed: bool) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, LLKHF_INJECTED};
    let is_win = info.vkCode == VK_LWIN || info.vkCode == VK_RWIN;
    if is_win { WIN_EVENTS.fetch_add(1, Ordering::Relaxed); }
    if !ACTIVE.load(Ordering::SeqCst) || own_replay(info.vkCode, info.dwExtraInfo, info.flags.contains(LLKHF_INJECTED)) { return false; }
    let held = |vk| unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000 != 0;
    let verdict = STATE.lock().key(info.vkCode, pressed, held(0x11), held(0x12), held(0x10));
    let message = match verdict {
        Verdict::Pass => return false,
        Verdict::OpenSearch if WANTED.load(Ordering::SeqCst) => Some(WM_OPEN_SEARCH),
        Verdict::OpenCenter if CENTER_WANTED.load(Ordering::SeqCst) => Some(WM_OPEN_CENTER),
        Verdict::OpenClipboard => Some(WM_OPEN_CLIPBOARD),
        Verdict::MaskMenu => Some(WM_MASK_MENU),
        _ => None,
    };
    if let Some(message) = message {
        let _ = unsafe { PostThreadMessageW(HOOK_THREAD.load(Ordering::SeqCst), message, WPARAM(0), LPARAM(0)) };
    }
    // A slow worker, disabled widget, or failed post must never leak the key to Windows.
    if is_win { WIN_BLOCKED.fetch_add(1, Ordering::Relaxed); }
    true
}

pub(crate) fn open_center() {
    if !ACTIVE.load(Ordering::SeqCst) || !CENTER_WANTED.load(Ordering::SeqCst) { return; }
    super::switcher::mask_menu_key();
    if let Some(app) = APP.get().cloned() {
        std::thread::spawn(move || super::window_manager::toggle_center(&app));
    }
}

pub(crate) fn open_clipboard() {
    if !ACTIVE.load(Ordering::SeqCst) { return; }
    super::switcher::mask_menu_key();
    if let Some(app) = APP.get() {
        let result = super::window_manager::toggle_clipboard(app);
        if let Err(error) = result { eprintln!("[winglass] {error}"); }
    }
}

pub(crate) fn open_search() {
    use windows::Win32::UI::WindowsAndMessaging::{SetForegroundWindow, ShowWindow, SW_SHOWNOACTIVATE};
    if !ACTIVE.load(Ordering::SeqCst) || !WANTED.load(Ordering::SeqCst) { return; }
    // The original Win press/release were both consumed. No synthetic Win release is needed.
    super::switcher::mask_menu_key();
    let dock = DOCK.load(Ordering::SeqCst);
    if dock != 0 {
        let hwnd = HWND(dock as *mut core::ffi::c_void);
        unsafe { let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE); let _ = SetForegroundWindow(hwnd); }
    }
    if let Some(app) = APP.get() {
        super::window_manager::request_keyboard_reveal();
        let _ = app.emit("search:open", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(s: &mut ShellKeys, vk: u32, down: bool) -> Verdict { s.key(vk, down, false, false, false) }
    #[test] fn both_windows_keys_are_consumed_from_press_to_release() {
        for vk in [VK_LWIN, VK_RWIN] {
            let mut s = ShellKeys::new();
            for _ in 0..100 {
                assert_eq!(key(&mut s, vk, true), Verdict::Block);
                assert_eq!(key(&mut s, vk, true), Verdict::Block);
                assert_eq!(key(&mut s, vk, false), Verdict::OpenSearch);
                assert_eq!(key(&mut s, vk, false), Verdict::Block);
            }
        }
    }
    #[test] fn every_windows_chord_and_its_key_release_are_consumed() {
        for win in [VK_LWIN, VK_RWIN] {
            for vk in 1..=255 {
                if matches!(vk, 0x41 | 0x56 | VK_LWIN | VK_RWIN) { continue; }
                for win_up_first in [false, true] {
                    let mut s = ShellKeys::new();
                    assert_eq!(key(&mut s, win, true), Verdict::Block);
                    assert_eq!(key(&mut s, vk, true), Verdict::Block);
                    if win_up_first { assert_eq!(key(&mut s, win, false), Verdict::Block); }
                    assert_eq!(key(&mut s, vk, false), Verdict::Block);
                    if !win_up_first { assert_eq!(key(&mut s, win, false), Verdict::Block); }
                    assert_eq!(key(&mut s, vk, true), Verdict::Pass);
                    assert_eq!(key(&mut s, vk, false), Verdict::Pass);
                }
            }
        }
    }
    #[test] fn center_opens_once_and_never_opens_start_afterwards() {
        let mut s = ShellKeys::new();
        key(&mut s, VK_LWIN, true);
        assert_eq!(key(&mut s, 0x41, true), Verdict::OpenCenter);
        assert_eq!(key(&mut s, 0x41, true), Verdict::Block);
        assert_eq!(key(&mut s, 0x41, false), Verdict::Block);
        assert_eq!(key(&mut s, VK_LWIN, false), Verdict::Block);
    }
    #[test] fn clipboard_chord_opens_once_with_either_win_key_and_consumes_both_releases() {
        for win in [VK_LWIN, VK_RWIN] {
            for win_up_first in [false, true] {
                let mut s = ShellKeys::new();
                assert_eq!(key(&mut s, win, true), Verdict::Block);
                assert_eq!(key(&mut s, 0x56, true), Verdict::OpenClipboard);
                assert_eq!(key(&mut s, 0x56, true), Verdict::Block);
                if win_up_first { assert_eq!(key(&mut s, win, false), Verdict::Block); }
                assert_eq!(key(&mut s, 0x56, false), Verdict::Block);
                if !win_up_first { assert_eq!(key(&mut s, win, false), Verdict::Block); }
                assert_eq!(key(&mut s, 0x56, true), Verdict::Pass);
            }
            for (ctrl, alt, shift) in [(true,false,false), (false,true,false), (false,false,true)] {
                let mut s = ShellKeys::new();
                key(&mut s, win, true);
                assert_eq!(s.key(0x56, true, ctrl, alt, shift), Verdict::Block);
                assert_eq!(key(&mut s, 0x56, false), Verdict::Block);
                assert_eq!(key(&mut s, win, false), Verdict::Block);
            }
        }
    }
    #[test] fn both_win_keys_and_modified_win_never_open_search() {
        let mut s = ShellKeys::new();
        for (vk, down) in [(VK_LWIN,true),(VK_RWIN,true),(VK_RWIN,false),(VK_LWIN,false)] {
            assert_eq!(key(&mut s,vk,down), Verdict::Block);
        }
        for modifiers in [(true,false,false),(false,true,false),(false,false,true)] {
            assert_eq!(s.key(VK_LWIN,true,modifiers.0,modifiers.1,modifiers.2),Verdict::Block);
            assert_eq!(key(&mut s,VK_LWIN,false),Verdict::Block);
        }
    }
    #[test] fn native_panel_shortcuts_are_blocked_but_editing_still_works() {
        for (vk,ctrl,alt,shift) in [(0x1B,true,false,false),(0x1B,true,false,true),(0x1B,false,true,false),(0x20,false,true,false)] {
            let mut s = ShellKeys::new();
            assert_eq!(s.key(vk,true,ctrl,alt,shift),if alt { Verdict::MaskMenu } else { Verdict::Block });
            assert_eq!(key(&mut s,vk,false),Verdict::Block);
        }
        let mut s = ShellKeys::new();
        for vk in [0x41,0x43,0x56,0x58,0x5A,9,0x1B] {
            assert_eq!(key(&mut s,vk,true),Verdict::Pass);
            assert_eq!(key(&mut s,vk,false),Verdict::Pass);
        }
    }
    #[test] fn copied_replay_tags_never_bypass_windows_key_blocking() {
        assert!(!own_replay(VK_LWIN,OWN_INPUT,true));
        assert!(!own_replay(VK_RWIN,OWN_INPUT,false));
        assert!(!own_replay(VK_MASK,OWN_INPUT,false));
        assert!(own_replay(VK_MASK,OWN_INPUT,true));
    }
}
