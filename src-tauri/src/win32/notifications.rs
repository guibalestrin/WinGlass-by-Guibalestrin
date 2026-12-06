//! Mirror other apps' Windows notifications as WinGlass glass toasts (opt-in).
//!
//! Windows draws its own banners and offers no way to restyle them, and `UserNotificationListener`
//! needs a packaged app. So: read new rows of the local notification database (read-only,
//! undocumented format) and set the per-app `ShowBanner = 0` that Windows Settings itself writes.
//! Original values are saved to disk before any registry write and restored when the option is
//! turned off, on exit, after a crash (guardian) and at the next start. Message text is never logged
//! or stored.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use quick_xml::events::Event;
use rusqlite::{Connection, OpenFlags};
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD, RRF_RT_REG_DWORD, RegCloseKey, RegDeleteKeyValueW, RegGetValueW,
    RegOpenKeyExW, RegSetKeyValueW,
};
use windows::Win32::UI::Shell::{IShellItem, SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY};
use windows::core::PCWSTR;

use super::{app_search, wide, window_manager};

const SETTINGS_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings";
const POLL: Duration = Duration::from_millis(2000);
/// How often (in polls) the list of apps to silence is refreshed.
const SYNC_EVERY: u32 = 3;

/// App id -> the `ShowBanner` value it had before (`None` = no value).
type Originals = BTreeMap<String, Option<u32>>;

static STOP: AtomicBool = AtomicBool::new(false);
static LOCK: Mutex<()> = Mutex::new(());

fn state_file() -> PathBuf {
    crate::storage::db::data_dir().join("notification_banners.json")
}

fn db_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join(r"Microsoft\Windows\Notifications\wpndatabase.db"))
}

fn load_originals() -> Originals {
    std::fs::read_to_string(state_file()).ok().and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default()
}

fn app_key(app_id: &str) -> Vec<u16> {
    wide(&format!(r"{SETTINGS_KEY}\{app_id}"))
}

fn read_dword(app_id: &str, name: &str) -> Option<u32> {
    let (key, name) = (app_key(app_id), wide(name));
    let mut value = 0u32;
    let mut size = 4u32;
    let status = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_REG_DWORD, None,
            Some(&mut value as *mut u32 as *mut _), Some(&mut size))
    };
    (status == ERROR_SUCCESS).then_some(value)
}

fn write_banner(app_id: &str, value: Option<u32>) {
    let (key, name) = (app_key(app_id), wide("ShowBanner"));
    unsafe {
        let _ = match value {
            Some(v) => RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), REG_DWORD.0,
                Some(&v as *const u32 as *const _), 4),
            None => RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr())),
        };
    }
}

fn has_settings_key(app_id: &str) -> bool {
    let key = app_key(app_id);
    let mut handle = HKEY::default();
    unsafe {
        let found = RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), None, KEY_READ, &mut handle) == ERROR_SUCCESS;
        if found {
            let _ = RegCloseKey(handle);
        }
        found
    }
}

/// Turn off the native banner of these apps. The originals reach the disk first: no file, no change.
fn silence(app_ids: &[String]) {
    let _guard = LOCK.lock();
    if STOP.load(Ordering::SeqCst) {
        return;
    }
    let mut originals = load_originals();
    let new: Vec<&String> = app_ids.iter().filter(|id| !id.contains('\\') && !originals.contains_key(*id)).collect();
    if new.is_empty() {
        return;
    }
    for id in &new {
        originals.insert((*id).clone(), read_dword(id, "ShowBanner"));
    }
    let Ok(json) = serde_json::to_string(&originals) else { return };
    if std::fs::write(state_file(), json).is_err() {
        return;
    }
    for id in new {
        write_banner(id, Some(0));
    }
}

fn restore_locked() {
    let originals = load_originals();
    if originals.is_empty() {
        return;
    }
    for (id, value) in &originals {
        write_banner(id, *value);
    }
    let _ = std::fs::remove_file(state_file());
}

/// Native banners back (idempotent; also used by the guardian process and at start).
pub fn restore() {
    // `try_lock_for`: called from the panic hook, which must never deadlock.
    let _guard = LOCK.try_lock_for(Duration::from_millis(500));
    restore_locked();
}

/// Restore for process exit: the worker may not silence anything again.
pub fn restore_for_exit() {
    STOP.store(true, Ordering::SeqCst);
    restore();
}

fn open_db() -> Option<Connection> {
    let db = Connection::open_with_flags(db_path()?, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let _ = db.busy_timeout(Duration::from_millis(200));
    Some(db)
}

/// Desktop and Store apps that already notify (system handlers are left alone).
fn notifying_apps(db: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut query = db.prepare(
        "SELECT h.PrimaryId, EXISTS(SELECT 1 FROM Notification n WHERE n.HandlerId = h.RecordId AND n.Type = 'toast') \
         FROM NotificationHandler h WHERE h.HandlerType IN ('app:desktop', 'app:immersive')",
    )?;
    let rows = query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?;
    Ok(rows.flatten().filter(|(id, has_toast)| *has_toast || has_settings_key(id)).map(|(id, _)| id).collect())
}

fn latest_arrival(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row("SELECT COALESCE(MAX(ArrivalTime), 0) FROM Notification WHERE Type = 'toast'", [], |r| r.get(0))
}

struct Row {
    id: i64,
    arrival: i64,
    app_id: String,
    payload: Vec<u8>,
}

fn new_toasts(db: &Connection, after: i64) -> rusqlite::Result<Vec<Row>> {
    let mut query = db.prepare(
        "SELECT n.Id, n.ArrivalTime, h.PrimaryId, n.Payload FROM Notification n \
         JOIN NotificationHandler h ON h.RecordId = n.HandlerId \
         WHERE n.Type = 'toast' AND n.PayloadType = 'Xml' AND n.ArrivalTime > ?1 \
         AND h.HandlerType IN ('app:desktop', 'app:immersive') ORDER BY n.ArrivalTime LIMIT 8",
    )?;
    let rows = query.query_map([after], |r| Ok(Row { id: r.get(0)?, arrival: r.get(1)?, app_id: r.get(2)?, payload: r.get(3)? }))?;
    Ok(rows.flatten().collect())
}

/// The visible `<text>` lines of a toast XML (attribution lines skipped).
fn toast_lines(xml: &str) -> Vec<String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut lines = Vec::new();
    let mut current: Option<String> = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) if e.local_name().as_ref() == "text" => {
                let attribution = e.attributes().flatten().any(|a| a.key.as_ref() == "placement");
                current = (!attribution).then(String::new);
            }
            Ok(Event::Text(t)) => {
                if let Some(line) = current.as_mut() {
                    line.push_str(&t);
                }
            }
            Ok(Event::CData(t)) => {
                if let Some(line) = current.as_mut() {
                    line.push_str(&t);
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if let Some(line) = current.as_mut() {
                    if let Ok(Some(c)) = r.resolve_char_ref() {
                        line.push(c);
                    } else {
                        line.push_str(match &*r {
                            "amp" => "&",
                            "lt" => "<",
                            "gt" => ">",
                            "quot" => "\"",
                            "apos" => "'",
                            _ => "",
                        });
                    }
                }
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == "text" => {
                if let Some(line) = current.take() {
                    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
                    if !line.is_empty() {
                        lines.push(line.chars().take(200).collect());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => return lines,
            _ => {}
        }
    }
}

fn display_name(app_id: &str) -> String {
    let path = wide(&format!("{}{app_id}", app_search::APPS_FOLDER_PREFIX));
    unsafe {
        if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(path.as_ptr()), None) {
            if let Ok(name) = item.GetDisplayName(SIGDN_NORMALDISPLAY) {
                let text = name.to_string().unwrap_or_default();
                CoTaskMemFree(Some(name.0 as *const _));
                if !text.is_empty() {
                    return text;
                }
            }
        }
    }
    fallback_name(app_id)
}

/// Prefix Windows gives toasts converted from tray balloons (`Shell_NotifyIcon` + `NIF_INFO`);
/// the rest is the tray icon's GUID, which names no app.
const BALLOON_PREFIX: &str = "Microsoft.Explorer.Notification.";

fn is_balloon(app_id: &str) -> bool {
    app_id.len() > BALLOON_PREFIX.len() && app_id[..BALLOON_PREFIX.len()].eq_ignore_ascii_case(BALLOON_PREFIX)
}

/// A readable name for an id the shell could not resolve: `C:\…\Lightshot.exe` -> `Lightshot`,
/// `Vendor.App!Main` -> `Vendor.App`.
fn fallback_name(app_id: &str) -> String {
    let id = app_id.split('!').next().unwrap_or(app_id);
    let file = id.rsplit(['\\', '/']).next().unwrap_or(id);
    let stem = file.len().checked_sub(4).filter(|&i| file.is_char_boundary(i) && file[i..].eq_ignore_ascii_case(".exe")).map_or(file, |i| &file[..i]);
    if stem.is_empty() { id.to_string() } else { stem.to_string() }
}

/// `(appName, title, subtitle)` for a toast. Tray balloons carry no app name, so their first line
/// (the balloon title, usually the app's name) becomes the header instead of the raw GUID id.
fn toast_texts(app_id: &str, lines: &[String]) -> Option<(String, String, String)> {
    let first = lines.first()?;
    if is_balloon(app_id) {
        if lines.len() >= 2 {
            return Some((first.clone(), lines[1].clone(), lines[2..].join(" · ")));
        }
        return Some((String::new(), first.clone(), String::new()));
    }
    Some((display_name(app_id), first.clone(), lines[1..].join(" · ")))
}

fn toast_spec(row: &Row) -> Option<serde_json::Value> {
    let lines = toast_lines(&String::from_utf8_lossy(&row.payload));
    let (name, title, subtitle) = toast_texts(&row.app_id, &lines)?;
    let target = format!("{}{}", app_search::APPS_FOLDER_PREFIX, row.app_id);
    let mut spec = serde_json::json!({
        "id": format!("win-{}", row.id),
        "title": title,
        "subtitle": subtitle,
        "appName": name,
        "kind": "app",
    });
    if app_search::is_indexed(&target) {
        spec["appIcon"] = target.clone().into();
        spec["action"] = serde_json::json!({ "kind": "open", "target": target });
    }
    Some(spec)
}

/// FILETIME (100 ns since 1601) to Unix milliseconds.
fn unix_ms(filetime: i64) -> i64 {
    filetime / 10_000 - 11_644_473_600_000
}

/// The newest notifications Windows still keeps, for the WinGlass center (read-only).
pub fn history() -> Vec<serde_json::Value> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let Some(db) = open_db() else { return Vec::new() };
    recent_toasts(&db)
        .unwrap_or_default()
        .iter()
        .filter_map(|row| {
            let mut spec = toast_spec(row)?;
            spec["time"] = unix_ms(row.arrival).into();
            Some(spec)
        })
        .collect()
}

fn recent_toasts(db: &Connection) -> rusqlite::Result<Vec<Row>> {
    let mut query = db.prepare(
        "SELECT n.Id, n.ArrivalTime, h.PrimaryId, n.Payload FROM Notification n \
         JOIN NotificationHandler h ON h.RecordId = n.HandlerId \
         WHERE n.Type = 'toast' AND n.PayloadType = 'Xml' \
         AND h.HandlerType IN ('app:desktop', 'app:immersive') ORDER BY n.ArrivalTime DESC LIMIT 40",
    )?;
    let rows = query.query_map([], |r| Ok(Row { id: r.get(0)?, arrival: r.get(1)?, app_id: r.get(2)?, payload: r.get(3)? }))?;
    Ok(rows.flatten().collect())
}

pub fn start(app: AppHandle) {
    // A previous run that never restored (power cut, guardian killed).
    restore();
    let _ = std::thread::Builder::new().name("winglass-notifications".into()).spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        // Arrival time of the newest toast already handled; `None` while the option is off.
        let mut cursor: Option<i64> = None;
        let mut polls = 0u32;
        while !STOP.load(Ordering::SeqCst) {
            let (enabled, quiet) = {
                let state = app.state::<crate::AppState>();
                let settings = state.settings.read();
                // Game mode borrows the same silencing, and shows nothing.
                let gaming = super::game_mode::active();
                (settings.mirror_notifications || gaming, settings.do_not_disturb || gaming)
            };
            if !enabled {
                if cursor.take().is_some() {
                    restore();
                }
            } else if let Some(db) = open_db() {
                match cursor {
                    None => {
                        // Only toasts from now on, and only once the database proved readable.
                        if let (Ok(latest), Ok(apps)) = (latest_arrival(&db), notifying_apps(&db)) {
                            silence(&apps);
                            cursor = Some(latest);
                        }
                    }
                    Some(after) => {
                        polls = polls.wrapping_add(1);
                        let rows = new_toasts(&db, after).unwrap_or_default();
                        for row in &rows {
                            cursor = Some(row.arrival);
                            match load_originals().get(&row.app_id) {
                                // First toast of a new app: Windows already shows it. Silence the next ones.
                                None => silence(std::slice::from_ref(&row.app_id)),
                                // The user had turned this app's banner off: stay quiet.
                                Some(Some(0)) => {}
                                Some(_) => {
                                    if !quiet && !window_manager::overlays_hidden() && read_dword(&row.app_id, "Enabled") != Some(0) {
                                        if let Some(spec) = toast_spec(row) {
                                            window_manager::push_toast(&app, spec);
                                        }
                                    }
                                }
                            }
                        }
                        if polls % SYNC_EVERY == 0 {
                            if let Ok(apps) = notifying_apps(&db) {
                                silence(&apps);
                            }
                        }
                    }
                }
            }
            std::thread::sleep(POLL);
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn tray_balloon_toasts_use_their_title_instead_of_the_guid_id() {
        let id = "Microsoft.Explorer.Notification.{95CF4E31-131B-E4C4-89F3-F8F5A1B2C3D4}";
        let lines = vec!["Lightshot".to_string(), "Sua captura foi copiada".to_string()];
        assert_eq!(
            super::toast_texts(id, &lines),
            Some(("Lightshot".into(), "Sua captura foi copiada".into(), String::new()))
        );
        let one = vec!["Só um texto".to_string()];
        assert_eq!(super::toast_texts(id, &one), Some((String::new(), "Só um texto".into(), String::new())));
        assert_eq!(super::toast_texts(id, &[]), None);
    }

    #[test]
    fn unresolved_ids_fall_back_to_a_short_name() {
        assert_eq!(super::fallback_name(r"{6D809377-6AF0-444B-8957-A3773F02200E}\Skillbrains\lightshot\Lightshot.exe"), "Lightshot");
        assert_eq!(super::fallback_name("Vendor.App!Main"), "Vendor.App");
    }

    #[test]
    fn toast_text_lines_are_decoded_and_attribution_is_skipped() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Ana &amp; Bia</text><text><![CDATA[a < b]]></text><text>ol&#225;
  mundo</text><text placement="attribution">via web</text><text/></binding></visual></toast>"#;
        assert_eq!(super::toast_lines(xml), ["Ana & Bia", "a < b", "olá mundo"]);
    }

    #[test]
    fn filetime_becomes_unix_milliseconds() {
        assert_eq!(super::unix_ms(116_444_736_000_000_000), 0);
        assert_eq!(super::unix_ms(116_444_736_000_010_000), 1);
    }

    /// Read-only probe of this PC's database; prints counts only, never text.
    #[test]
    #[ignore]
    fn probe_local_database() {
        let db = super::open_db().expect("open");
        let apps = super::notifying_apps(&db).expect("apps");
        let rows = super::new_toasts(&db, 0).expect("rows");
        let parsed = rows.iter().filter(|r| !super::toast_lines(&String::from_utf8_lossy(&r.payload)).is_empty()).count();
        println!("apps={} latest={} toasts={} with_text={parsed}", apps.len(), super::latest_arrival(&db).expect("latest"), rows.len());
    }
}
