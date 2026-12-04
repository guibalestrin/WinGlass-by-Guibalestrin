//! Match Explorer's supported DWM frame colours. No injection, shell replacement or registry edits.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWINDOWATTRIBUTE,
    DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};

struct Original { pid: u32, attributes: Vec<(DWMWINDOWATTRIBUTE, u32)> }
static ORIGINALS: Lazy<Mutex<HashMap<isize, Original>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static STOP: AtomicBool = AtomicBool::new(false);

fn owner(hwnd: HWND) -> u32 { let mut pid = 0; unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)); } pid }
fn rgb(red: u32, green: u32, blue: u32) -> u32 { red | (green << 8) | (blue << 16) }
fn restore(hwnd: HWND, original: &Original) {
    if !unsafe { IsWindow(Some(hwnd)) }.as_bool() || owner(hwnd) != original.pid { return; }
    for (attribute, value) in &original.attributes {
        unsafe { let _ = DwmSetWindowAttribute(hwnd, *attribute, value as *const u32 as _, size_of::<u32>() as u32); }
    }
}
pub fn restore_all() {
    STOP.store(true, Ordering::Relaxed);
    let saved: Vec<_> = ORIGINALS.lock().drain().collect();
    for (raw, original) in saved { restore(HWND(raw as *mut _), &original); }
}
pub fn supported() -> bool { super::os::version().frame_colors() }
pub fn start(app: AppHandle) {
    if !supported() { return; }
    let _ = std::thread::Builder::new().name("winglass-explorer-frames".into()).spawn(move || {
        while !STOP.load(Ordering::Relaxed) {
            let settings = app.state::<crate::AppState>().settings.read().clone();
            // Enumeration can synchronously query window/DWM state. Never make the UI
            // wait for our restore lock while this worker waits for that same UI thread.
            let windows = if settings.match_explorer_frames { super::apps_enum::enumerate_windows() } else { Vec::new() };
            let mut originals = ORIGINALS.lock();
            if STOP.load(Ordering::Relaxed) { break; }
            if !settings.match_explorer_frames {
                for (raw, original) in originals.drain() { restore(HWND(raw as *mut _), &original); }
            } else {
                originals.retain(|raw, original| {
                    let hwnd = HWND(*raw as *mut _);
                    unsafe { IsWindow(Some(hwnd)) }.as_bool() && owner(hwnd) == original.pid
                });
                let light = settings.theme == "white";
                let values = [
                    (DWMWA_USE_IMMERSIVE_DARK_MODE, u32::from(!light)),
                    (DWMWA_CAPTION_COLOR, if light { rgb(242,243,247) } else { rgb(26,27,33) }),
                    (DWMWA_TEXT_COLOR, if light { rgb(28,29,34) } else { rgb(245,246,250) }),
                    (DWMWA_BORDER_COLOR, if light { rgb(207,212,224) } else { rgb(65,69,82) }),
                ];
                for window in windows.into_iter().filter(|w| w.exe.to_ascii_lowercase().ends_with("\\explorer.exe")) {
                    let original = originals.entry(window.hwnd.0 as isize).or_insert_with(|| {
                        let mut attributes = Vec::new();
                        for (attribute, _) in values {
                            let mut value = 0u32;
                            if unsafe { DwmGetWindowAttribute(window.hwnd, attribute, &mut value as *mut u32 as _, 4) }.is_ok() {
                                attributes.push((attribute, value));
                            }
                        }
                        Original { pid: owner(window.hwnd), attributes }
                    });
                    for (attribute, value) in values {
                        // Older Windows builds simply refuse unsupported attributes. Only change
                        // properties whose original value can be restored reliably on exit.
                        if original.attributes.iter().any(|(a, _)| *a == attribute) {
                            unsafe { let _ = DwmSetWindowAttribute(window.hwnd, attribute, &value as *const u32 as _, 4); }
                        }
                    }
                }
            }
            drop(originals);
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
}

#[cfg(test)] mod tests {
    #[test] fn frame_colours_use_windows_colorref_order() { assert_eq!(super::rgb(0x12,0x34,0x56), 0x563412); }
}
