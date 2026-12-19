use super::WebChildOverlay;
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, RGN_DIFF, RGN_ERROR,
        SetWindowRgn,
    },
    UI::{
        HiDpi::GetDpiForWindow, Input::KeyboardAndMouse::EnableWindow,
        WindowsAndMessaging::GetClientRect,
    },
};

/// Wry's container is a sibling of the shell WebView, not the top-level app window.
pub(super) fn apply(view: &tauri::Webview, overlay: WebChildOverlay) {
    let _ = view.with_webview(move |platform| unsafe {
        let mut parent = windows::Win32::Foundation::HWND::default();
        if platform.controller().ParentWindow(&mut parent).is_err() || parent.0.is_null() {
            return;
        }
        // A modal backdrop must block input outside the dialog without removing the page.
        EnableWindow(parent.0, (!overlay.modal).into());
        if !set_region(parent.0, &overlay) {
            log::warn!("[Codev] could not update child WebView region");
        }
    });
}

fn set_region(hwnd: HWND, overlay: &WebChildOverlay) -> bool {
    unsafe {
        if overlay.holes.is_empty() {
            return SetWindowRgn(hwnd, std::ptr::null_mut(), 1) != 0;
        }
        let mut client = RECT::default();
        if GetClientRect(hwnd, &mut client) == 0 || client.right <= 0 || client.bottom <= 0 {
            return false;
        }
        let scale = GetDpiForWindow(hwnd) as f64 / 96.0;
        let region = CreateRectRgn(0, 0, client.right, client.bottom);
        if region.is_null() {
            return false;
        }
        for hole in &overlay.holes {
            let left = (hole.x * scale).floor() as i32;
            let top = (hole.y * scale).floor() as i32;
            let right = ((hole.x + hole.width) * scale).ceil() as i32;
            let bottom = ((hole.y + hole.height) * scale).ceil() as i32;
            let d = (hole.radius * 2.0 * scale).round() as i32;
            let cut = if d > 1 {
                // CreateRoundRectRgn excludes the bottom and right edge pixels.
                CreateRoundRectRgn(left, top, right.saturating_add(1), bottom.saturating_add(1), d, d)
            } else {
                CreateRectRgn(left, top, right, bottom)
            };
            if cut.is_null() {
                DeleteObject(region);
                return false;
            }
            let result = CombineRgn(region, region, cut, RGN_DIFF);
            DeleteObject(cut);
            if result == RGN_ERROR {
                DeleteObject(region);
                return false;
            }
        }
        // On success USER32 takes ownership, including when we replace the region later.
        if SetWindowRgn(hwnd, region, 1) == 0 {
            DeleteObject(region);
            return false;
        }
        true
    }
}
