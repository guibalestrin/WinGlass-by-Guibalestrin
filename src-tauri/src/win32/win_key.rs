//! « La touche Windows ouvre la recherche » (`winKeySearch`, on by default): a `WH_KEYBOARD_LL` hook on its
//! own thread turns a *lone* Windows key press-and-release into WinGlass search instead of Start.
//! Only the release of a lone Win key is held back; it is replayed at once behind an unassigned "mask"
//! key (vk 0xE8), so the shell sees Win+<mask> (no Start menu) and the Win key is never left down.
//! Win+E, Win+D, Win+Shift+S… pass untouched. Start keeps working whenever the hook is absent: setting
//! off, no Search widget on the dock (the dock decides, `set_win_key_search`), app quit (unhooked at exit,
//! and Windows drops LL hooks with the process), or an elevated
//! foreground window (UIPI would drop the replayed release and leave Win stuck down).

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};

use once_cell::sync::OnceCell;
use parking_lot::Mutex;
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};

/// What the hook does with one key event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Pass,
    /// The release of a lone Win press: hold it back, replay it behind the mask key, open search.
    OpenSearch,
}

pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;

/// Pure lone-Win detector (unit tested). `others_held`: another key or modifier was already down when Win
/// went down (Ctrl+Win…), which is a combination, never a lone press.
#[derive(Debug, Default)]
pub struct LoneWin {
    down: Option<u32>,
    spoiled: bool,
}

impl LoneWin {
    pub fn key(&mut self, vk: u32, pressed: bool, others_held: bool) -> Verdict {
        let is_win = vk == VK_LWIN || vk == VK_RWIN;
        match (self.down, is_win, pressed) {
            // Auto-repeat of the held Win key changes nothing.
            (Some(held), true, true) if held == vk => Verdict::Pass,
            (None, true, true) => {
                self.down = Some(vk);
                self.spoiled = others_held;
                Verdict::Pass
            }
            (Some(held), true, false) if held == vk => {
                let lone = !self.spoiled;
                self.down = None;
                self.spoiled = false;
                if lone { Verdict::OpenSearch } else { Verdict::Pass }
            }
            // Any other key (or the other Win key) while Win is held: a shortcut.
            (Some(_), _, _) => {
                self.spoiled = true;
                Verdict::Pass
            }
            (None, _, _) => Verdict::Pass,
        }
    }
}

/// `dwExtraInfo` on our own replayed events, so the hook lets them through without counting them.
const OWN_INPUT: usize = 0x5747_4C53; // "WGLS"
const VK_MASK: u16 = 0xE8;
pub(crate) const WM_OPEN_SEARCH: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x31;

static HOOK_THREAD: AtomicU32 = AtomicU32::new(0);
static STATE: Mutex<LoneWin> = Mutex::new(LoneWin { down: None, spoiled: false });
static DOCK: AtomicIsize = AtomicIsize::new(0);
static APP: OnceCell<AppHandle> = OnceCell::new();
static WANTED: AtomicBool = AtomicBool::new(false);
/// « Win+A opens the WinGlass center », and whether its A is currently held back.
static CENTER_WANTED: AtomicBool = AtomicBool::new(false);
static CENTER_HELD: AtomicBool = AtomicBool::new(false);
pub(crate) const WM_OPEN_CENTER: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 0x32;
const VK_A: u32 = 0x41;
static ACCESS: Mutex<(isize, bool)> = Mutex::new((0, false));

pub fn refresh_foreground_access() {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let window = unsafe { GetForegroundWindow() };
    let allowed = compute_foreground_access();
    if window == unsafe { GetForegroundWindow() } { *ACCESS.lock() = (window.0 as isize, allowed); }
}

/// Persisted settings/layout own the binding; a late renderer cleanup must not disable it.
pub fn sync_from_settings(app: &AppHandle) {
    use tauri::Manager;
    let state = app.state::<crate::AppState>();
    let settings = state.settings.read().clone();
    let layout = state.db.kv_get("layout");
    let has_search = layout.as_deref().and_then(|text| serde_json::from_str::<Vec<serde_json::Value>>(text).ok())
        .is_none_or(|items| items.iter().any(|item| item.get("widgetId").and_then(|v| v.as_str()) == Some("search")));
    let allowed = settings.win_key_search && has_search && !settings.disabled_modules.iter().any(|m| m == "search");
    let dock = if allowed { app.get_webview_window("dock").and_then(|w| w.hwnd().ok()).map(|raw| HWND(raw.0)) } else { None };
    set_enabled(app, dock);
    CENTER_WANTED.store(settings.win_a_center, Ordering::SeqCst);
}

/// Enable the Win binding on the shared keyboard hook without changing the hook chain.
pub fn set_enabled(app: &AppHandle, dock: Option<HWND>) {
    // Kept current by the sentinel's foreground event; the hook rechecks a stale HWND itself.
    refresh_foreground_access();
    if cfg!(debug_assertions) { super::exit_log(&format!("Windows-key hook requested: {}", dock.is_some())); }
    let _ = APP.set(app.clone());
    // Quitting: Win+A goes back to Windows (`sync_from_settings` turns it on again).
    CENTER_WANTED.store(false, Ordering::SeqCst);
    WANTED.store(dock.is_some(), Ordering::SeqCst);
    DOCK.store(dock.map_or(0, |h| h.0 as isize), Ordering::SeqCst);
    if dock.is_none() { *STATE.lock() = LoneWin::default(); }
}

pub(crate) fn attach_hook_thread(tid: u32) { HOOK_THREAD.store(tid, Ordering::SeqCst); }

pub(crate) fn handle_key(info: &windows::Win32::UI::WindowsAndMessaging::KBDLLHOOKSTRUCT, pressed: bool) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
        if info.dwExtraInfo != OWN_INPUT && WANTED.load(Ordering::SeqCst) {
            let is_win = info.vkCode == VK_LWIN || info.vkCode == VK_RWIN;
            let others = is_win && pressed && modifiers_held();
            let verdict = STATE.lock().key(info.vkCode, pressed, others);
            if verdict == Verdict::OpenSearch && WANTED.load(Ordering::SeqCst) && can_take_over() {
                let tid = HOOK_THREAD.load(Ordering::SeqCst);
                let posted = unsafe { PostThreadMessageW(tid, WM_OPEN_SEARCH, WPARAM(info.vkCode as usize), LPARAM(0)) };
                if posted.is_ok() {
                    return true; // replayed behind the mask key by `open_search`
                }
            }
        }
    info.dwExtraInfo != OWN_INPUT && info.vkCode == VK_A && center_chord(pressed)
}

/// Win+A (and nothing else held): A never reaches Windows, so its action center stays closed.
fn center_chord(pressed: bool) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
    if !pressed {
        return CENTER_HELD.swap(false, Ordering::SeqCst);
    }
    // Auto-repeat of a held-back A stays held back.
    if CENTER_HELD.load(Ordering::SeqCst) {
        return true;
    }
    let win = [VK_LWIN, VK_RWIN].iter().any(|&vk| unsafe { GetAsyncKeyState(vk as i32) } as u16 & 0x8000 != 0);
    if !win || modifiers_held() || !CENTER_WANTED.load(Ordering::SeqCst) || !can_take_over() {
        return false;
    }
    let tid = HOOK_THREAD.load(Ordering::SeqCst);
    let posted = unsafe { PostThreadMessageW(tid, WM_OPEN_CENTER, WPARAM(0), LPARAM(0)) }.is_ok();
    CENTER_HELD.store(posted, Ordering::SeqCst);
    posted
}

/// On the action worker: the mask key keeps the coming Win release from opening Start.
pub(crate) fn open_center() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY};
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(VK_MASK), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: OWN_INPUT } },
    };
    unsafe { SendInput(&[key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)], size_of::<INPUT>() as i32) };
    if let Some(app) = APP.get().cloned() {
        // Its own thread: building a window must not stall the Alt+Tab queue.
        std::thread::spawn(move || super::window_manager::toggle_center(&app));
    }
}

fn modifiers_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    [VK_CONTROL, VK_MENU, VK_SHIFT].iter().any(|k| unsafe { GetAsyncKeyState(k.0 as i32) } as u16 & 0x8000 != 0)
}

/// Only intercept when the replayed release can reach the foreground window.
fn can_take_over() -> bool {
    foreground_accepts_input()
}

pub(crate) fn foreground_accepts_input() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let foreground = unsafe { GetForegroundWindow() };
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(foreground, Some(&mut pid)); }
    // A just-opened picker/search window is always ours; do not wait for the
    // permission watcher to notice its new HWND during consecutive shortcuts.
    if pid != 0 && pid == std::process::id() { return true; }
    if let Some(access) = ACCESS.try_lock() {
        if access.0 == foreground.0 as isize { return access.1; }
    }
    // A taskbar click can change the foreground between watcher ticks. A stale
    // HWND is not a permission denial: inspect the new process before deciding.
    // This only queries local process tokens (no window messages or UI work).
    let allowed = compute_foreground_access();
    if foreground == unsafe { GetForegroundWindow() } {
        *ACCESS.lock() = (foreground.0 as isize, allowed);
        allowed
    } else { false }
}

fn compute_foreground_access() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe fn elevated(process: HANDLE) -> Option<bool> {
        let mut token = HANDLE::default();
        unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.ok()?;
        let mut info = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let ok = unsafe { GetTokenInformation(token, TokenElevation, Some(&mut info as *mut _ as _), size_of::<TOKEN_ELEVATION>() as u32, &mut len) };
        let _ = unsafe { CloseHandle(token) };
        ok.ok().map(|_| info.TokenIsElevated != 0)
    }
    unsafe {
        if elevated(GetCurrentProcess()) == Some(true) {
            return true;
        }
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return true; // desktop / Start transition: nothing above us
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, Some(&mut pid));
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        // An elevated process's token cannot be opened from a normal one: that is the answer too.
        let answer = elevated(process) == Some(false);
        let _ = CloseHandle(process);
        answer
    }
}

/// On an action worker, right after the held-back release: mask down / up + the Win release (so the key is
/// never left down), then the dock takes the foreground (we sent the last input, so Windows allows it).
pub(crate) fn open_search(win_vk: u16) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY};
    use windows::Win32::UI::WindowsAndMessaging::{SetForegroundWindow, ShowWindow, SW_SHOWNOACTIVATE};
    let key = |vk: u16, flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: OWN_INPUT } },
    };
    let inputs = [key(VK_MASK, KEYBD_EVENT_FLAGS(0)), key(VK_MASK, KEYEVENTF_KEYUP), key(win_vk, KEYEVENTF_KEYUP)];
    unsafe {
        SendInput(&inputs, size_of::<INPUT>() as i32);
        let dock = DOCK.load(Ordering::SeqCst);
        if dock != 0 {
            let hwnd = HWND(dock as *mut core::ffi::c_void);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetForegroundWindow(hwnd);
        }
    }
    if let Some(app) = APP.get() {
        super::window_manager::request_keyboard_reveal();
        let _ = app.emit_to("dock", "search:open", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: u32 = 0x41;
    const E: u32 = 0x45;

    fn run(events: &[(u32, bool)]) -> Vec<Verdict> {
        let mut s = LoneWin::default();
        events.iter().map(|&(vk, down)| s.key(vk, down, false)).collect()
    }

    #[test]
    fn a_lone_press_and_release_opens_search() {
        assert_eq!(run(&[(VK_LWIN, true), (VK_LWIN, false)]), [Verdict::Pass, Verdict::OpenSearch]);
        assert_eq!(run(&[(VK_RWIN, true), (VK_RWIN, false)]), [Verdict::Pass, Verdict::OpenSearch]);
    }

    #[test]
    fn auto_repeat_while_held_is_still_lone() {
        let v = run(&[(VK_LWIN, true), (VK_LWIN, true), (VK_LWIN, true), (VK_LWIN, false)]);
        assert_eq!(v.last(), Some(&Verdict::OpenSearch));
    }

    #[test]
    fn shortcuts_pass_through() {
        // Win+E: E down / up while Win is held, released last or first.
        assert_eq!(run(&[(VK_LWIN, true), (E, true), (E, false), (VK_LWIN, false)]).last(), Some(&Verdict::Pass));
        assert_eq!(run(&[(VK_LWIN, true), (E, true), (VK_LWIN, false), (E, false)])[2], Verdict::Pass);
        // Both Win keys at once.
        assert_eq!(run(&[(VK_LWIN, true), (VK_RWIN, true), (VK_RWIN, false), (VK_LWIN, false)]).last(), Some(&Verdict::Pass));
    }

    #[test]
    fn a_modifier_already_down_makes_a_combination() {
        let mut s = LoneWin::default();
        assert_eq!(s.key(VK_LWIN, true, true), Verdict::Pass);
        assert_eq!(s.key(VK_LWIN, false, false), Verdict::Pass);
    }

    #[test]
    fn state_resets_after_each_release() {
        let mut s = LoneWin::default();
        for (vk, down) in [(VK_LWIN, true), (A, true), (A, false), (VK_LWIN, false)] {
            s.key(vk, down, false);
        }
        assert_eq!(s.key(VK_LWIN, true, false), Verdict::Pass);
        assert_eq!(s.key(VK_LWIN, false, false), Verdict::OpenSearch);
        // Keys typed without Win never open anything; a stray Win release without its press neither.
        assert_eq!(run(&[(A, true), (A, false), (VK_LWIN, false)]), [Verdict::Pass; 3]);
    }

    #[test]
    fn stale_foreground_cache_is_rechecked_after_a_taskbar_click() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let foreground = unsafe { GetForegroundWindow() };
        let expected = compute_foreground_access();
        let old = *ACCESS.lock();
        *ACCESS.lock() = (-1, !expected);
        let actual = foreground_accepts_input();
        *ACCESS.lock() = old;
        if foreground == unsafe { GetForegroundWindow() } { assert_eq!(actual, expected); }
    }
}
