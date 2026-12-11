//! Alt+Tab picker. The keyboard hook only queues actions; enumeration and UI run elsewhere.
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;

static ANIMATE: AtomicBool = AtomicBool::new(true);
/// Columns of the picker's grid as the page laid it out, for the up / down arrows.
static COLUMNS: AtomicU32 = AtomicU32::new(1);
static THREAD: AtomicU32 = AtomicU32::new(0);
static TABS_SEEN: AtomicU32 = AtomicU32::new(0);
static TABS_CAPTURED: AtomicU32 = AtomicU32::new(0);
static TABS_DENIED: AtomicU32 = AtomicU32::new(0);
static TABS_TAGGED: AtomicU32 = AtomicU32::new(0);
const DISPATCH: u32 = WM_APP + 0x45;
const OWN_INPUT: usize = 0x5747_4C53;

/// An unassigned key prevents Alt's menu activation and grants foreground rights to this process.
/// Only action workers call this; input injection must never delay the low-level hook.
pub(crate) fn mask_menu_key() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY};
    let key = |flags| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT {
        wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, dwExtraInfo: OWN_INPUT, ..Default::default()
    } } };
    unsafe { SendInput(&[key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)], size_of::<INPUT>() as i32); }
}
enum Action { Switch(i32), Search, Center, Clipboard, MaskMenu }

#[derive(Default)]
struct Keys { active: bool, alt_held: bool, shift_held: bool }
impl Keys {
    // 0 = pass, ±1 = step, 2 = commit, 3 = cancel, 4 = swallow matching Tab release, 5..=8 = arrows.
    fn key(&mut self, vk: u32, down: bool, alt: bool, shift: bool, _ctrl: bool) -> i32 {
        match vk {
            0x12 | 0xA4 | 0xA5 => self.alt_held = down,
            0x10 | 0xA0 | 0xA1 => self.shift_held = down,
            _ => {}
        }
        if vk == 9 && down && (alt || self.alt_held || self.active) {
            self.active = true;
            return if shift || self.shift_held { -1 } else { 1 };
        }
        if !self.active { return 0; }
        if vk == 9 { return 4; }
        if !down && matches!(vk, 0x12 | 0xA4 | 0xA5) { self.active = false; return 2; }
        if down && vk == 0x1B { self.active = false; return 3; }
        if down {
            match vk {
                0x25 => return 5,
                0x27 => return 6,
                0x26 => return 7,
                0x28 => return 8,
                _ => {}
            }
        }
        0
    }
}
static KEYS: Mutex<Keys> = Mutex::new(Keys { active: false, alt_held: false, shift_held: false });

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item { hwnd: i64, pid: u32, title: String, icon_key: String }
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot { active: bool, selected: usize, windows: Vec<Item>, keyboard: KeyboardStatus }
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyboardStatus { tabs_seen: u32, tabs_captured: u32, tabs_denied: u32, tabs_tagged: u32, win_events: u32, win_blocked: u32, shell_blocked: bool }
#[derive(Default)]
struct Session { generation: u64, active: bool, loading: bool, pending_commit: bool, offset: i32, windows: Vec<Item> }
static SESSION: Lazy<Mutex<Session>> = Lazy::new(|| Mutex::new(Session::default()));

fn index(offset: i32, len: usize) -> usize { if len == 0 { 0 } else { offset.rem_euclid(len as i32) as usize } }
pub fn snapshot() -> Snapshot {
    let s = SESSION.lock();
    let (win_events, win_blocked, shell_blocked) = super::win_key::keyboard_status();
    Snapshot { active: s.active, selected: index(s.offset, s.windows.len()), windows: s.windows.clone(),
        keyboard: KeyboardStatus { tabs_seen: TABS_SEEN.load(Ordering::Relaxed),
            tabs_captured: TABS_CAPTURED.load(Ordering::Relaxed), tabs_denied: TABS_DENIED.load(Ordering::Relaxed),
            tabs_tagged: TABS_TAGGED.load(Ordering::Relaxed), win_events, win_blocked, shell_blocked } }
}
/// Grid navigation: left / right wrap around, up / down keep the column and stop at the edges.
fn arrow(current: usize, len: usize, columns: usize, code: i32) -> usize {
    if len == 0 { return 0; }
    let columns = columns.max(1);
    match code {
        5 => (current + len - 1) % len,
        6 => (current + 1) % len,
        7 if current >= columns => current - columns,
        8 if current + columns < len => current + columns,
        // A shorter last row: land on its last window.
        8 if current / columns < (len - 1) / columns => len - 1,
        _ => current,
    }
}
pub fn set_columns(columns: u32) {
    COLUMNS.store(columns.max(1), Ordering::Relaxed);
}
fn navigate(app: &AppHandle, code: i32) {
    {
        let mut s = SESSION.lock();
        if !s.active || s.loading || s.pending_commit { return; }
        let len = s.windows.len();
        s.offset = arrow(index(s.offset, len), len, COLUMNS.load(Ordering::Relaxed) as usize, code) as i32;
    }
    publish(app);
}
/// The picker itself is always on; the animation setting only decides how a minimized window returns.
pub fn set_animate(animate: bool) {
    ANIMATE.store(animate, Ordering::Relaxed);
}

fn publish(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = snapshot();
        let visible = handle.get_webview_window("switcher")
            .and_then(|w| w.hwnd().ok())
            .is_some_and(|hwnd| unsafe { IsWindowVisible(hwnd).as_bool() });
        if state.active && !state.windows.is_empty() && !visible {
            if let Err(error) = super::window_manager::open_modal(&handle, "switcher", None) {
                super::exit_log(&format!("switcher: {error}"));
                finish(&handle, true, None);
                return;
            }
        }
        let _ = handle.emit_to("switcher", "switcher:state", state);
    });
}

pub fn step(app: &AppHandle, direction: i32) {
    let generation = {
        let mut s = SESSION.lock();
        if s.active && !s.pending_commit {
            s.offset = s.offset.wrapping_add(direction);
            drop(s);
            publish(app);
            return;
        }
        s.generation = s.generation.wrapping_add(1);
        s.active = true;
        s.loading = true;
        s.pending_commit = false;
        s.offset = direction;
        s.windows.clear();
        s.generation
    };
    // The hook's Alt-up event is authoritative. Async key polling can report
    // a cleared logical Alt state during focus changes while Alt is still held.
    let handle = app.clone();
    let _ = std::thread::Builder::new().name("winglass-switch-list".into()).spawn(move || {
        let windows: Vec<Item> = super::apps_enum::enumerate_windows().into_iter().take(80)
            .map(|w| {
                let mut pid = 0;
                unsafe { GetWindowThreadProcessId(w.hwnd, Some(&mut pid)); }
                Item { hwnd: w.hwnd.0 as i64, pid, title: w.title,
                    icon_key: w.aumid.map(|a| format!("{}{}", super::app_search::APPS_FOLDER_PREFIX, a)).unwrap_or(w.exe) }
            }).collect();
        let commit = {
            let mut s = SESSION.lock();
            if !s.active || s.generation != generation { return; }
            s.windows = windows;
            s.loading = false;
            s.pending_commit
        };
        if commit { finish(&handle, false, None); } else { publish(&handle); }
    });
}

pub fn finish(app: &AppHandle, cancel: bool, chosen: Option<i64>) {
    let (generation, target) = {
        let mut s = SESSION.lock();
        if !s.active { return; }
        if s.loading && !cancel { s.pending_commit = true; return; }
        let target = if cancel { None } else if let Some(chosen) = chosen {
            s.windows.iter().find(|w| w.hwnd == chosen).cloned()
        } else { s.windows.get(index(s.offset, s.windows.len())).cloned() };
        s.active = false;
        s.pending_commit = false;
        (s.generation, target)
    };
    // The hook owns the physical key sequence. An older asynchronous finish
    // must not clear a newer Alt+Tab press that is already queued.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A rapid second shortcut can start before this queued UI operation runs.
        // The previous session must never hide or activate over the newer picker.
        if SESSION.lock().generation != generation { return; }
        let _ = handle.emit_to("switcher", "switcher:state", snapshot());
        if let Some(window) = handle.get_webview_window("switcher") {
            if let Ok(hwnd) = window.hwnd() { let _ = super::window_previews::set_live(hwnd.0 as isize, 1.0, vec![]); }
            super::window_manager::hide_overlay(&window);
        }
        if let Some(target) = target {
            let _ = std::thread::Builder::new().name("winglass-switch-focus".into()).spawn(move || {
                if SESSION.lock().generation != generation { return; }
                let hwnd = windows::Win32::Foundation::HWND(target.hwnd as isize as *mut _);
                let mut pid = 0;
                unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)); }
                if pid != target.pid || !unsafe { IsWindow(Some(hwnd)) }.as_bool() { return; }
                activate(hwnd);
            });
        }
    });
}

/// Bring the chosen window up: games the Windows way, minimized ones restored, the rest faded in.
fn activate(hwnd: windows::Win32::Foundation::HWND) {
    // Alt-up was consumed by another process's input queue. Claim the last-input
    // activation right now, rather than relying on a mask sent at the first Tab.
    mask_menu_key();
    if super::game_mode::is_game_window(hwnd) {
        super::game_mode::activate_game(hwnd);
        return;
    }
    let animate = ANIMATE.load(Ordering::Relaxed);
    if unsafe { IsIconic(hwnd) }.as_bool() {
        if animate {
            if let Some(icon) = super::genie::any_icon() {
                super::genie::restore(hwnd, icon, super::apps_enum::focus);
                return;
            }
        }
        // Focusing alone leaves a minimized window minimized.
        super::genie::restore_window(hwnd);
        super::apps_enum::focus(hwnd);
        return;
    }
    let current = unsafe { GetForegroundWindow() };
    // Never over a game, and nothing to animate when the window is already in front.
    if animate && current != hwnd && !super::game_mode::is_game_window(current) {
        super::switch_fade::run(hwnd, || super::apps_enum::focus(hwnd));
    } else {
        super::apps_enum::focus(hwnd);
    }
}

unsafe extern "system" fn keyboard(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let info = unsafe { &*(lp.0 as *const KBDLLHOOKSTRUCT) };
        let down = matches!(wp.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        if super::win_key::handle_key(info, down) { return LRESULT(1); }
        // Only E8 is our mask. A real Tab must never bypass interception merely
        // because an input driver propagated the previous event's extra-info tag.
        if info.vkCode != 0xE8 {
            use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
            if down && info.vkCode == 9 {
                TABS_SEEN.fetch_add(1, Ordering::Relaxed);
                if info.dwExtraInfo == OWN_INPUT { TABS_TAGGED.fetch_add(1, Ordering::Relaxed); }
            }
            let alt = info.flags.0 & 0x20 != 0;
            let shift = unsafe { GetAsyncKeyState(0x10) } as u16 & 0x8000 != 0;
            let ctrl = unsafe { GetAsyncKeyState(0x11) } as u16 & 0x8000 != 0;
            // All holders only update a few fields; dropping a Tab on contention
            // leaks that event to the native Windows switcher.
            let action = KEYS.lock().key(info.vkCode, down, alt, shift, ctrl);
            if action != 0 {
                if matches!(action, -1 | 1) { TABS_CAPTURED.fetch_add(1, Ordering::Relaxed); }
                if action != 4 {
                    let posted = unsafe { PostThreadMessageW(THREAD.load(Ordering::Relaxed), DISPATCH, WPARAM(action as isize as usize), LPARAM(0)) };
                    if posted.is_err() { KEYS.lock().active = false; return LRESULT(1); }
                }
                // Alt itself always reaches Windows so it can never remain logically pressed.
                // Key releases must always reach Windows. A previously passed
                // Tab down must not be left logically held after hook recovery.
                if action != 2 && action != 4 { return LRESULT(1); }
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wp, lp) }
}

pub fn start(app: AppHandle) {
    let _ = std::thread::Builder::new().name("winglass-switcher".into()).spawn(move || unsafe {
        use windows::Win32::System::{LibraryLoader::GetModuleHandleW, Threading::GetCurrentThreadId};
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        THREAD.store(GetCurrentThreadId(), Ordering::Relaxed);
        super::win_key::attach_hook_thread(GetCurrentThreadId());
        let instance = GetModuleHandleW(None).unwrap_or_default();
        let (actions, pending) = std::sync::mpsc::channel::<Action>();
        // Never enumerate windows, touch Tauri, or inject input on the hook
        // thread. A single FIFO worker also keeps steps and Alt release ordered.
        let _worker = std::thread::Builder::new().name("winglass-switch-actions".into()).spawn(move || {
            for action in pending {
                match action {
                    Action::Switch(direction @ (-1 | 1)) => {
                        mask_menu_key();
                        step(&app, direction);
                    },
                    Action::Switch(2) => finish(&app, false, None),
                    Action::Switch(code @ 5..=8) => navigate(&app, code),
                    Action::Switch(_) => finish(&app, true, None),
                    Action::Search => super::win_key::open_search(),
                    Action::Center => super::win_key::open_center(),
                    Action::Clipboard => super::win_key::open_clipboard(),
                    Action::MaskMenu => mask_menu_key(),
                }
            }
        });
        if _worker.is_err() { return; }
        let mut hook = loop {
            match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(instance.into()), 0) {
                Ok(hook) => break hook,
                Err(error) => {
                    super::exit_log(&format!("keyboard hook: {error}"));
                    std::thread::sleep(std::time::Duration::from_secs(1));
                }
            }
        };
        // Windows can silently discard a low-level hook after a stalled input queue.
        // Replace it on its owner thread, installing the new one before removing the old one.
        let timer = SetTimer(None, 1, 5000, None);
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.message == WM_TIMER && msg.wParam.0 == timer {
                if let Ok(next) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(instance.into()), 0) {
                    let _ = UnhookWindowsHookEx(hook);
                    hook = next;
                }
            } else if msg.message == DISPATCH {
                let _ = actions.send(Action::Switch(msg.wParam.0 as isize as i32));
            } else if msg.message == super::win_key::WM_OPEN_SEARCH {
                let _ = actions.send(Action::Search);
            } else if msg.message == super::win_key::WM_OPEN_CENTER {
                let _ = actions.send(Action::Center);
            } else if msg.message == super::win_key::WM_OPEN_CLIPBOARD {
                let _ = actions.send(Action::Clipboard);
            } else if msg.message == super::win_key::WM_MASK_MENU {
                let _ = actions.send(Action::MaskMenu);
            } else { let _ = TranslateMessage(&msg); DispatchMessageW(&msg); }
        }
        let _ = KillTimer(None, timer);
        let _ = UnhookWindowsHookEx(hook);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn alt_tab_cycles_commits_and_keeps_shortcuts_available() {
        let mut k = Keys::default();
        assert_eq!(k.key(9, true, true, false, true), 1); // Ctrl+Alt+Tab also stays inside WinGlass.
        assert_eq!(k.key(0xA4, false, false, false, false), 2);
        assert_eq!(k.key(9, true, true, false, false), 1);
        assert_eq!(k.key(9, false, true, false, false), 4);
        assert_eq!(k.key(9, true, true, true, false), -1);
        assert_eq!(k.key(0xA4, false, false, false, false), 2);
        assert_eq!(k.key(9, false, false, false, false), 0);
        assert_eq!(index(-1, 4), 3);
        assert_eq!(index(5, 4), 1);
        assert_eq!(index(1, 0), 0);
    }
    #[test] fn arrows_move_through_the_grid() {
        let mut k = Keys::default();
        assert_eq!(k.key(0x27, true, false, false, false), 0); // Arrows are native outside a session.
        k.key(9, true, true, false, false);
        assert_eq!([0x25, 0x27, 0x26, 0x28].map(|vk| k.key(vk, true, true, false, false)), [5, 6, 7, 8]);
        // 7 windows in 3 columns: rows 0-2, 3-5, 6.
        assert_eq!(arrow(0, 7, 3, 5), 6);
        assert_eq!(arrow(6, 7, 3, 6), 0);
        assert_eq!(arrow(1, 7, 3, 8), 4);
        assert_eq!(arrow(5, 7, 3, 8), 6);
        assert_eq!(arrow(6, 7, 3, 8), 6);
        assert_eq!(arrow(4, 7, 3, 7), 1);
        assert_eq!(arrow(1, 7, 3, 7), 1);
    }
    #[test] fn escape_cancels_the_session() {
        let mut k = Keys::default();
        k.key(9, true, true, false, false);
        assert_eq!(k.key(0x1B, true, true, false, false), 3);
        assert_eq!(k.key(0x12, false, false, false, false), 0);
    }
    #[test] fn held_tab_keeps_cycling_even_if_focus_changes_the_alt_flag() {
        let mut k = Keys::default();
        assert_eq!(k.key(9, true, true, false, false), 1);
        for _ in 0..50 {
            assert_eq!(k.key(9, true, false, false, false), 1);
        }
        assert_eq!(k.key(9, true, false, true, false), -1);
        assert_eq!(k.key(0xA4, false, false, false, false), 2);
        assert_eq!(k.key(9, true, false, false, false), 0);
    }
    #[test] fn consecutive_shortcuts_commit_without_mouse_input() {
        let mut k = Keys::default();
        for _ in 0..20 {
            assert_eq!(k.key(9, true, true, false, false), 1);
            assert_eq!(k.key(9, false, true, false, false), 4);
            assert_eq!(k.key(9, true, true, false, false), 1);
            assert_eq!(k.key(9, false, true, false, false), 4);
            assert_eq!(k.key(0xA4, false, false, false, false), 2);
            assert!(!k.active);
        }
    }
    #[test] fn physical_modifiers_work_across_sessions_without_async_alt_flags() {
        let mut k = Keys::default();
        for _ in 0..20 {
            assert_eq!(k.key(0xA4, true, false, false, false), 0);
            assert_eq!(k.key(9, true, false, false, false), 1);
            assert_eq!(k.key(9, false, false, false, false), 4);
            assert_eq!(k.key(9, true, false, false, false), 1);
            assert_eq!(k.key(0xA0, true, false, false, false), 0);
            assert_eq!(k.key(9, true, false, false, false), -1);
            assert_eq!(k.key(0xA0, false, false, false, false), 0);
            assert_eq!(k.key(0xA4, false, false, false, false), 2);
            assert_eq!(k.key(9, true, false, false, false), 0);
        }
    }
}
