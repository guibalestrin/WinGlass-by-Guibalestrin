use std::io::Read;
use std::path::Path;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITOR_DEFAULTTONEAREST, MONITORINFO};
use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsZoomed, ShowWindow, SetWindowPos, SW_RESTORE, SWP_NOACTIVATE, SWP_NOZORDER};

#[tauri::command]
pub async fn preview_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        let supported = matches!(ext.as_str(), "jpg"|"jpeg"|"gif"|"png"|"webp"|"bmp"|"mp3"|"wav"|"ogg"|"m4a"|"mp4"|"webm"|"mov"|"pdf"|"txt"|"md"|"log"|"json"|"csv"|"rs"|"py"|"ts"|"tsx"|"js"|"css"|"html"|"xml"|"yaml"|"yml");
        if !supported || !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))) || !path.is_absolute() {
            return Err("Unsupported file or location".to_string());
        }
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        let limit = 32 * 1024 * 1024;
        if !meta.is_file() || meta.len() > limit { return Err("Preview limit: 32 MB".into()); }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit { return Err("Preview limit: 32 MB".into()); }
        Ok(tauri::ipc::Response::new(bytes))
    }).await.map_err(|e|e.to_string())?
}

/// Use the monitor work area of the dropped window, reserving the outer 20% for quarter tiles.
pub fn drop_zone(handle: isize) -> Option<&'static str> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let hwnd = HWND(handle as *mut _);
    unsafe {
        let mut p = POINT::default();
        GetCursorPos(&mut p).ok()?;
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info).as_bool() { return None; }
        let r=info.rcWork;
        if p.x<r.left || p.x>=r.right || p.y<r.top || p.y>=r.bottom { return None; }
        let left=p.x-r.left < (r.right-r.left)/2;
        let fifth=(r.bottom-r.top)/5;
        Some(if p.y<r.top+fifth { if left {"tl"} else {"tr"} }
            else if p.y>=r.bottom-fifth { if left {"bl"} else {"br"} }
            else if left {"left"} else {"right"})
    }
}

#[tauri::command]
pub async fn snap_app_window(hwnd: i64, zone: String) -> Result<(), String> {
    if !crate::win32::apps_enum::list_apps().iter().any(|app| app.windows.iter().any(|w|w.hwnd == hwnd)) {
        return Err("Window unavailable".into());
    }
    let window = HWND(hwnd as isize as *mut _);
    let (col,row,cols,rows) = match zone.as_str() {
        "left"=>(0,0,2,1),"right"=>(1,0,2,1),"third1"=>(0,0,3,1),"third2"=>(1,0,3,1),"third3"=>(2,0,3,1),
        "tl"=>(0,0,2,2),"tr"=>(1,0,2,2),"bl"=>(0,1,2,2),"br"=>(1,1,2,2),_=>return Err("Unknown zone".into()),
    };
    unsafe {
        let mut info=MONITORINFO{cbSize:std::mem::size_of::<MONITORINFO>() as u32,..Default::default()};
        if !GetMonitorInfoW(MonitorFromWindow(window,MONITOR_DEFAULTTONEAREST),&mut info).as_bool(){return Err("Monitor unavailable".into());}
        let r=info.rcWork; let w=r.right-r.left;let h=r.bottom-r.top;
        if IsZoomed(window).as_bool() || IsIconic(window).as_bool(){let _=ShowWindow(window,SW_RESTORE);}
        SetWindowPos(window,None,r.left+w*col/cols,r.top+h*row/rows,w*(col+1)/cols-w*col/cols,h*(row+1)/rows-h*row/rows,SWP_NOZORDER|SWP_NOACTIVATE).map_err(|e|e.to_string())
    }
}
