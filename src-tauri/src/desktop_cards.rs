// Desktop cards are children of Explorer's desktop view. Each window is exactly one card.
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use windows::core::w;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetParent, GetWindowLongPtrW, SetParent, SetWindowLongPtrW, SetWindowPos,
    GWL_STYLE, HWND_TOP, HWND_TOPMOST, SWP_NOSIZE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_SHOWWINDOW, WS_CHILD, WS_POPUP,
};
use crate::win32::window_manager::{pick_monitor, shared_browser_args};
use crate::AppState;

fn desktop_view() -> Option<HWND> {
    unsafe {
        for class in [w!("Progman"), w!("WorkerW")] {
            let mut after = None;
            while let Ok(host) = FindWindowExW(None, after, class, None) {
                if let Ok(view) = FindWindowExW(Some(host), None, w!("SHELLDLL_DefView"), None) { return Some(view); }
                after = Some(host);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn desktop_card(app: AppHandle, id: String, size: String, x: f64, y: f64, remove: bool,
    motion: Option<bool>, preview: Option<String>, photo: Option<String>) -> Result<(), String> {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') { return Err("Invalid widget id".into()); }
    let ghost = preview.is_some();
    let label = if ghost { format!("desktop-ghost-{id}") } else { format!("desktop-{id}") };
    let existing = app.get_webview_window(&label);
    if remove {
        if let Some(window) = existing { window.destroy().map_err(|e| e.to_string())?; }
        if !ghost {
            if let Some(name) = photo { crate::storage::media::delete(&name); }
        }
        return Ok(());
    }
    // A queued drag frame must never recreate a card after it has been removed.
    let moving = motion.unwrap_or(false);
    if moving && existing.is_none() { return Err("Widget no longer exists".into()); }
    let (width, height) = match size.as_str() {
        "s" => (156., 156.), "m" => (326., 156.), "l" => (326., 326.), _ => return Err("Unknown widget size".into()),
    };
    if !x.is_finite() || !y.is_finite() { return Err("Invalid position".into()); }
    let view = if ghost { HWND::default() } else { desktop_view().ok_or("Windows desktop is unavailable")? };
    let preferred = app.state::<AppState>().settings.read().monitor.clone();
    let monitor = pick_monitor(&app, preferred.as_deref()).ok_or("Monitor unavailable")?;
    let area = monitor.work_area();
    let width = ((width * monitor.scale_factor()).round() as i32).min(area.size.width as i32);
    let height = ((height * monitor.scale_factor()).round() as i32).min(area.size.height as i32);
    let mut point = POINT {
        x: area.position.x + (x.clamp(0., 1.) * (area.size.width as i32 - width) as f64).round() as i32,
        y: area.position.y + (y.clamp(0., 1.) * (area.size.height as i32 - height) as f64).round() as i32,
    };
    let creating = existing.is_none();
    let window = if let Some(window) = existing { window } else {
        let mut url = format!("index.html?window=desktop-card&id={id}");
        if let Some(kind) = &preview {
            if kind.is_empty() || kind.len() > 20 || !kind.bytes().all(|c| c.is_ascii_lowercase()) {
                return Err("Invalid preview".into());
            }
            url.push_str(&format!("&preview={kind}&size={size}"));
        }
        let mut builder = WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
            .title("WinGlass Widget").transparent(true).decorations(false).shadow(false)
            .resizable(false).skip_taskbar(true).focused(false).visible(false)
            .always_on_top(ghost);
        if let Some(args) = shared_browser_args(&app) { builder = builder.additional_browser_args(&args); }
        builder.build().map_err(|e| e.to_string())?
    };
    let result = (|| -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        if ghost {
            if creating { window.set_ignore_cursor_events(true).map_err(|e| e.to_string())?; }
            return unsafe {
                SetWindowPos(hwnd, Some(HWND_TOPMOST), point.x, point.y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW)
                    .map_err(|e| e.to_string())
            };
        }
        unsafe {
            if GetParent(hwnd).ok() != Some(view) {
                let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
                SetWindowLongPtrW(hwnd, GWL_STYLE, (style & !(WS_POPUP.0 as isize)) | WS_CHILD.0 as isize);
                let _ = SetParent(hwnd, Some(view));
                if GetParent(hwnd).ok() != Some(view) { return Err("Could not attach widget to Explorer".into()); }
            }
            if !ScreenToClient(view, &mut point).as_bool() { return Err("Could not locate desktop".into()); }
            let flags = if moving { SWP_NOSIZE | SWP_NOACTIVATE } else { SWP_SHOWWINDOW | SWP_FRAMECHANGED | SWP_NOACTIVATE };
            SetWindowPos(hwnd, Some(HWND_TOP), point.x, point.y, width, height, flags)
                .map_err(|e| e.to_string())
        }
    })();
    if creating && result.is_err() { let _ = window.destroy(); }
    result
}

#[tauri::command]
pub async fn desktop_quote(symbol: String) -> Result<serde_json::Value, String> {
    if symbol.is_empty() || symbol.len() > 18 || !symbol.bytes().all(|b| b.is_ascii_alphanumeric() || b".^-=".contains(&b)) {
        return Err("Invalid symbol".into());
    }
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10))
        .user_agent("WinGlass/1.4").build().map_err(|e| e.to_string())?;
    let url = format!("https://query1.finance.yahoo.com/v8/finance/chart/{symbol}");
    let json: serde_json::Value = client.get(url).query(&[("interval","1d"),("range","1mo")]).send().await
        .map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let result = &json["chart"]["result"][0];
    let meta = &result["meta"];
    let prices: Vec<f64> = result["indicators"]["quote"][0]["close"].as_array().into_iter().flatten().filter_map(|v| v.as_f64()).collect();
    let price = meta["regularMarketPrice"].as_f64().ok_or("Missing quote")?;
    let time = meta["regularMarketTime"].as_i64().ok_or("Missing quote timestamp")?;
    Ok(serde_json::json!({ "symbol": symbol, "price":price, "currency":meta["currency"], "time":time,
        "prices":prices, "name":meta["shortName"], "previous":meta["previousClose"].as_f64().or_else(|| {
            let stamps = result["timestamp"].as_array()?;
            let closes = result["indicators"]["quote"][0]["close"].as_array()?;
            let day_start = meta["currentTradingPeriod"]["regular"]["start"].as_i64()?;
            stamps.iter().zip(closes).rev().find_map(|(ts, close)| if ts.as_i64()? < day_start { close.as_f64() } else { None })
        }) }))
}
