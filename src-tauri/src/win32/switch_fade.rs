//! Soft Alt+Tab transition: the chosen window fades and grows into place before it takes the
//! foreground. A short-lived click-through overlay shows its live DWM thumbnail exactly where the
//! window is, so the last frame matches the real window. The other app is never modified.

use std::time::Instant;

use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{
    DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BLURBEHIND, DWM_THUMBNAIL_PROPERTIES, DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION,
    DWM_TNP_RECTSOURCE, DWM_TNP_VISIBLE, DWMWA_EXTENDED_FRAME_BOUNDS, DwmEnableBlurBehindWindow, DwmFlush,
    DwmGetWindowAttribute, DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUnregisterThumbnail,
    DwmUpdateThumbnailProperties,
};
use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, GetWindowRect, MSG, PM_REMOVE, PeekMessageW, SW_SHOWNOACTIVATE,
    ShowWindow, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};
use windows::core::w;

const DURATION_MS: f32 = 170.0;
/// Starting size, as a fraction of the window.
const FROM_SCALE: f32 = 0.965;

/// Ease-out cubic progress -> (opacity, thumbnail rect inside a `width` x `height` overlay).
fn frame_at(progress: f32, width: i32, height: i32) -> (u8, RECT) {
    let eased = 1.0 - (1.0 - progress.clamp(0.0, 1.0)).powi(3);
    let scale = FROM_SCALE + (1.0 - FROM_SCALE) * eased;
    let dx = ((width as f32) * (1.0 - scale) / 2.0).round() as i32;
    let dy = ((height as f32) * (1.0 - scale) / 2.0).round() as i32;
    ((eased * 255.0).round() as u8, RECT { left: dx, top: dy, right: width - dx, bottom: height - dy })
}

/// Fade `target` (visible, not minimized) in over whatever is on top of it, then call `activate`.
/// Any failure just activates at once.
pub fn run(target: HWND, activate: impl FnOnce()) {
    let mut activate = Some(activate);
    unsafe { fade(target, &mut activate) };
    if let Some(activate) = activate {
        activate();
    }
}

unsafe fn fade(target: HWND, activate: &mut Option<impl FnOnce()>) -> Option<()> {
    unsafe {
        let (mut window, mut visible) = (RECT::default(), RECT::default());
        GetWindowRect(target, &mut window).ok()?;
        DwmGetWindowAttribute(target, DWMWA_EXTENDED_FRAME_BOUNDS, &mut visible as *mut RECT as *mut _, size_of::<RECT>() as u32).ok()?;
        let (width, height) = (visible.right - visible.left, visible.bottom - visible.top);
        if width < 80 || height < 80 || !super::genie::register_class() {
            return None;
        }
        let instance = GetModuleHandleW(None).ok()?;
        // Not WS_EX_LAYERED: per-pixel transparency comes from an empty blur region.
        let overlay = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
            w!("WinGlassGenie"), w!(""), WS_POPUP,
            visible.left, visible.top, width, height, None, None, Some(instance.into()), None,
        )
        .ok()?;
        let region = CreateRectRgn(0, 0, -1, -1);
        let blur = DWM_BLURBEHIND { dwFlags: DWM_BB_ENABLE | DWM_BB_BLURREGION, fEnable: true.into(), hRgnBlur: region, ..Default::default() };
        let transparent = DwmEnableBlurBehindWindow(overlay, &blur).is_ok();
        let _ = DeleteObject(region.into());
        let Some(thumbnail) = transparent.then(|| DwmRegisterThumbnail(overlay, target).ok()).flatten() else {
            let _ = DestroyWindow(overlay);
            return None;
        };

        // The source may include the invisible resize borders: crop to the visible frame then.
        let source = DwmQueryThumbnailSourceSize(thumbnail).ok();
        let crop = source.filter(|s| s.cx > width).map(|_| RECT {
            left: visible.left - window.left,
            top: visible.top - window.top,
            right: visible.right - window.left,
            bottom: visible.bottom - window.top,
        });
        let update = |progress: f32| {
            let (opacity, destination) = frame_at(progress, width, height);
            let mut props = DWM_THUMBNAIL_PROPERTIES {
                dwFlags: DWM_TNP_VISIBLE | DWM_TNP_OPACITY | DWM_TNP_RECTDESTINATION,
                rcDestination: destination,
                opacity,
                fVisible: true.into(),
                ..Default::default()
            };
            if let Some(crop) = crop {
                props.dwFlags |= DWM_TNP_RECTSOURCE;
                props.rcSource = crop;
            }
            DwmUpdateThumbnailProperties(thumbnail, &props).is_ok()
        };
        let pump = || {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, Some(overlay), 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&msg);
            }
        };

        if update(0.0) {
            let _ = ShowWindow(overlay, SW_SHOWNOACTIVATE);
            let start = Instant::now();
            loop {
                let progress = start.elapsed().as_secs_f32() * 1000.0 / DURATION_MS;
                pump();
                if !update(progress) || progress >= 1.0 {
                    break;
                }
                let _ = DwmFlush();
            }
            // The real window comes up underneath before the picture goes away.
            if let Some(activate) = activate.take() {
                activate();
            }
            pump();
            let _ = DwmFlush();
            let _ = DwmFlush();
        }
        let _ = DwmUnregisterThumbnail(thumbnail);
        let _ = DestroyWindow(overlay);
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::frame_at;

    #[test]
    fn starts_small_and_clear_and_ends_exactly_on_the_window() {
        let (opacity, rect) = frame_at(0.0, 1000, 600);
        assert_eq!((opacity, rect.left, rect.top, rect.right, rect.bottom), (0, 18, 11, 982, 589));
        let (opacity, rect) = frame_at(1.7, 1000, 600);
        assert_eq!((opacity, rect.left, rect.top, rect.right, rect.bottom), (255, 0, 0, 1000, 600));
        assert!(frame_at(0.5, 1000, 600).0 > 200, "ease-out: most of the fade happens early");
    }
}
