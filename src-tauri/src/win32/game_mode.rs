//! Game mode: while a fullscreen game runs, WinGlass keeps the PC out of its way.
//!
//! On: no notification pop-ups (Windows banners and WinGlass toasts), "High performance" power plan
//! (on AC power), screen and PC kept awake, the Sticky Keys shortcut (Shift x5) disabled and
//! WinGlass itself on its eco paths. It lasts as long as the game's process, so Alt+Tab does not
//! toggle it. The game process is never modified (anti-cheat friendly). Everything is undone when
//! the game closes, on exit, after a crash (guardian) and at the next start.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{ERROR_SUCCESS, HLOCAL, HWND, LocalFree};
use windows::Win32::System::Power::{
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, GetSystemPowerStatus, PowerGetActiveScheme, PowerSetActiveScheme,
    SYSTEM_POWER_STATUS, SetThreadExecutionState,
};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows::Win32::UI::Accessibility::{SKF_HOTKEYACTIVE, STICKYKEYS};
use windows::Win32::UI::Shell::{QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, IsIconic, SPI_GETSTICKYKEYS, SPI_SETSTICKYKEYS, SW_RESTORE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    ShowWindowAsync, SwitchToThisWindow, SystemParametersInfoW,
};
use windows::core::{GUID, PCWSTR, PWSTR};

use super::{apps_enum, wide, window_manager};
use crate::i18n::{Lang, Text, tr};

const POLL: Duration = Duration::from_millis(2000);
const HIGH_PERFORMANCE: GUID = GUID::from_u128(0x8c5e7fda_e8bf_4a96_9a85_a6e23a8c635c);
const GAME_CONFIG: &str = r"System\GameConfigStore\Children";

/// Install folders of the game stores (lower case).
const LIBRARIES: [&str; 7] = [
    r"\steamapps\common\",
    r"\epic games\",
    r"\riot games\",
    r"\xboxgames\",
    r"\gog galaxy\games\",
    r"\ea games\",
    r"\ubisoft game launcher\games\",
];

/// Fullscreen apps that are never games, even when they live in a library or Windows lists them.
const NOT_GAMES: [&str; 18] = [
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "explorer.exe", "steam.exe",
    "steamwebhelper.exe", "epicgameslauncher.exe", "riotclientux.exe", "discord.exe", "vlc.exe", "obs64.exe",
    "wallpaper32.exe", "wallpaper64.exe", "applicationframehost.exe", "powerpnt.exe",
];

static ACTIVE: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static POWER_LOCK: Mutex<()> = Mutex::new(());

pub fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

// --- detection -------------------------------------------------------------------------------

fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

/// Pure decision for a fullscreen foreground app. `known` are the exe paths Windows itself marked
/// as games; `exclusive` is Direct3D exclusive fullscreen.
fn is_game(exe: &str, known: &[String], exclusive: bool) -> bool {
    let path = exe.to_lowercase();
    if NOT_GAMES.contains(&file_name(&path)) {
        return false;
    }
    exclusive || LIBRARIES.iter().any(|l| path.contains(l)) || known.iter().any(|k| k.to_lowercase() == path)
}

/// Executables the Xbox Game Bar recognised as games on this PC.
fn windows_known_games() -> Vec<String> {
    let mut games = Vec::new();
    let root = wide(GAME_CONFIG);
    let mut key = HKEY::default();
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(root.as_ptr()), None, KEY_READ, &mut key) != ERROR_SUCCESS {
            return games;
        }
        for index in 0.. {
            let mut name = [0u16; 256];
            let mut len = name.len() as u32;
            if RegEnumKeyExW(key, index, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) != ERROR_SUCCESS {
                break;
            }
            let value_name = wide("MatchedExeFullPath");
            let mut value = [0u16; 520];
            let mut size = size_of_val(&value) as u32;
            if RegGetValueW(key, PCWSTR(name.as_ptr()), PCWSTR(value_name.as_ptr()), RRF_RT_REG_SZ, None,
                Some(value.as_mut_ptr() as *mut _), Some(&mut size)) == ERROR_SUCCESS
            {
                let end = value.iter().position(|&c| c == 0).unwrap_or(value.len());
                games.push(String::from_utf16_lossy(&value[..end]));
            }
        }
        let _ = RegCloseKey(key);
    }
    games
}

/// `(pid, exe path)` of the foreground app when it is a fullscreen game.
fn game_in_front() -> Option<(u32, String)> {
    let hwnd = unsafe { GetForegroundWindow() };
    let info = window_manager::foreground_info(hwnd)?;
    let exclusive = unsafe { SHQueryUserNotificationState() }.is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN);
    if !window_manager::should_hide_for(Some(&info), info.monitor, exclusive) {
        return None;
    }
    let pid = apps_enum::window_pid(hwnd);
    let exe = apps_enum::process_image_path(pid)?;
    is_game(&exe, &windows_known_games(), exclusive).then_some((pid, exe))
}

/// The window belongs to a game: nothing may be drawn over it while it comes back.
pub fn is_game_window(hwnd: HWND) -> bool {
    apps_enum::process_image_path(apps_enum::window_pid(hwnd)).is_some_and(|exe| is_game(&exe, &windows_known_games(), false))
}

/// Back into a game the way the Windows switcher does it, with one retry: exclusive fullscreen
/// games can ignore the first restore.
pub fn activate_game(hwnd: HWND) {
    unsafe { SwitchToThisWindow(hwnd, true) };
    std::thread::sleep(Duration::from_millis(250));
    if unsafe { IsIconic(hwnd).as_bool() || GetForegroundWindow() != hwnd } {
        let _ = unsafe { ShowWindowAsync(hwnd, SW_RESTORE) };
        apps_enum::focus(hwnd);
    }
}

// --- power plan ------------------------------------------------------------------------------

fn state_file() -> PathBuf {
    crate::storage::db::data_dir().join("game_power_plan.txt")
}

fn active_scheme() -> Option<GUID> {
    let mut pointer: *mut GUID = std::ptr::null_mut();
    unsafe {
        if PowerGetActiveScheme(None, &mut pointer) != ERROR_SUCCESS || pointer.is_null() {
            return None;
        }
        let scheme = *pointer;
        let _ = LocalFree(Some(HLOCAL(pointer as *mut _)));
        Some(scheme)
    }
}

fn on_battery() -> bool {
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.is_ok() && status.ACLineStatus == 0
}

/// The original plan reaches the disk before the switch: no file, no change.
fn boost_power() {
    let _guard = POWER_LOCK.lock();
    if STOP.load(Ordering::SeqCst) || on_battery() {
        return;
    }
    let Some(original) = active_scheme() else { return };
    if original == HIGH_PERFORMANCE || std::fs::write(state_file(), original.to_u128().to_string()).is_err() {
        return;
    }
    // Some laptops ship without this plan: the call fails and nothing changes.
    if unsafe { PowerSetActiveScheme(None, Some(&HIGH_PERFORMANCE)) } != ERROR_SUCCESS {
        let _ = std::fs::remove_file(state_file());
    }
}

/// The user's power plan back (idempotent; also used by the guardian process and at start).
pub fn restore() {
    // `try_lock_for`: called on exit paths, which must never deadlock.
    let _guard = POWER_LOCK.try_lock_for(Duration::from_millis(500));
    let Ok(saved) = std::fs::read_to_string(state_file()) else { return };
    // A plan the user picked during the game is kept.
    if let (Ok(value), Some(HIGH_PERFORMANCE)) = (saved.trim().parse::<u128>(), active_scheme()) {
        let _ = unsafe { PowerSetActiveScheme(None, Some(&GUID::from_u128(value))) };
    }
    let _ = std::fs::remove_file(state_file());
}

// --- Sticky Keys shortcut --------------------------------------------------------------------

fn sticky_keys() -> Option<STICKYKEYS> {
    let mut keys = STICKYKEYS { cbSize: size_of::<STICKYKEYS>() as u32, ..Default::default() };
    unsafe {
        SystemParametersInfoW(SPI_GETSTICKYKEYS, keys.cbSize, Some(&mut keys as *mut _ as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0))
    }
    .ok()
    .map(|_| keys)
}

/// This session only (never written to the user profile).
fn set_sticky_keys(mut keys: STICKYKEYS) {
    let _ = unsafe {
        SystemParametersInfoW(SPI_SETSTICKYKEYS, keys.cbSize, Some(&mut keys as *mut _ as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0))
    };
}

static STICKY_ORIGINAL: Mutex<Option<STICKYKEYS>> = Mutex::new(None);

fn block_sticky_keys() {
    let Some(original) = sticky_keys() else { return };
    *STICKY_ORIGINAL.lock() = Some(original);
    let mut blocked = original;
    blocked.dwFlags &= !SKF_HOTKEYACTIVE;
    set_sticky_keys(blocked);
}

fn unblock_sticky_keys() {
    if let Some(original) = STICKY_ORIGINAL.lock().take() {
        set_sticky_keys(original);
    }
}

// --- lifecycle -------------------------------------------------------------------------------

fn enter(exe: &str) {
    ACTIVE.store(true, Ordering::SeqCst);
    super::exit_log(&format!("game mode on: {}", file_name(exe)));
    super::memory::request_trim(Duration::from_secs(2));
    boost_power();
    block_sticky_keys();
    // Bound to this thread; Windows drops it by itself if the process dies.
    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };
}

fn leave() {
    ACTIVE.store(false, Ordering::SeqCst);
    super::exit_log("game mode off");
    restore();
    unblock_sticky_keys();
    unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
}

/// Undo everything for process exit: the worker may not boost again.
pub fn restore_for_exit() {
    STOP.store(true, Ordering::SeqCst);
    restore();
    unblock_sticky_keys();
}

pub fn start(app: AppHandle) {
    // A previous run that never restored (power cut, guardian killed).
    restore();
    let _ = std::thread::Builder::new().name("winglass-gamemode".into()).spawn(move || {
        let mut game: Option<(u32, String)> = None;
        while !STOP.load(Ordering::SeqCst) {
            let (enabled, lang) = {
                let state = app.state::<crate::AppState>();
                let settings = state.settings.read();
                (settings.game_mode, Lang::parse(&settings.language))
            };
            match &game {
                Some((pid, exe)) => {
                    if !enabled || apps_enum::process_image_path(*pid).as_deref() != Some(exe.as_str()) {
                        game = None;
                        leave();
                        window_manager::push_toast(&app, serde_json::json!({
                            "id": "game-mode",
                            "title": tr(lang, Text::ToastGameModeOff),
                            "subtitle": tr(lang, Text::ToastGameModeOffSub),
                            "kind": "system",
                        }));
                    }
                }
                None if enabled => {
                    if let Some(found) = game_in_front() {
                        enter(&found.1);
                        game = Some(found);
                    }
                }
                None => {}
            }
            std::thread::sleep(POLL);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::is_game;

    #[test]
    fn games_come_from_libraries_windows_or_exclusive_fullscreen() {
        let known = vec![r"D:\Jogos\Meu\game.exe".to_string()];
        assert!(is_game(r"D:\SteamLibrary\steamapps\common\Hades\Hades.exe", &[], false));
        assert!(is_game(r"C:\Riot Games\VALORANT\live\VALORANT.exe", &[], false));
        assert!(is_game(r"d:\jogos\meu\GAME.exe", &known, false));
        assert!(is_game(r"C:\x\indie.exe", &[], true));
        assert!(!is_game(r"C:\x\editor.exe", &known, false), "an unknown fullscreen app");
        assert!(!is_game(r"C:\Program Files\Google\Chrome\Application\chrome.exe", &[], true));
        assert!(!is_game(r"C:\Steam\steamapps\common\wallpaper_engine\wallpaper64.exe", &[], false));
    }
}
