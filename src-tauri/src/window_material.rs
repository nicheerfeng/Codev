//! Windows glass material. Keep the accent policy independent of window activation.
//! The optional user32 entry point is also used by window-vibrancy on Windows 10.
//! Resolve it dynamically and report failure instead of silently claiming support.
use std::{ffi::c_void, mem::size_of};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND},
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
};

#[repr(C)]
struct AccentPolicy {
    state: i32,
    flags: u32,
    color: u32,
    animation: u32,
}

#[repr(C)]
struct CompositionAttribute {
    attribute: i32,
    data: *mut c_void,
    size: usize,
}

type SetComposition = unsafe extern "system" fn(HWND, *mut CompositionAttribute) -> i32;

pub const DARK_GLASS_OPACITY_MIN: f64 = 0.4;
pub const DARK_GLASS_OPACITY_DEFAULT: f64 = 0.85;
pub const LIGHT_GLASS_ALPHA: u32 = 236;

fn resolve_glass_alpha(dark: bool, opacity: Option<f64>) -> (bool, u32) {
    if !dark {
        // Light desktop wallpapers wash out low-opacity light acrylic; keep it high-opacity.
        return (true, LIGHT_GLASS_ALPHA);
    }
    let ratio = opacity
        .filter(|v| v.is_finite())
        .unwrap_or(DARK_GLASS_OPACITY_DEFAULT)
        .clamp(DARK_GLASS_OPACITY_MIN, 1.0);
    if ratio >= 0.995 {
        return (false, 255);
    }
    let alpha = (ratio * 255.0).round().clamp(102.0, 254.0) as u32;
    (true, alpha)
}

pub fn apply(
    window: &tauri::WebviewWindow,
    glass: bool,
    dark: bool,
    follow_system: bool,
    opacity: Option<f64>,
) -> Result<bool, String> {
    use tauri::window::Color;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    let native_theme = if follow_system {
        None
    } else if dark {
        Some(tauri::Theme::Dark)
    } else {
        Some(tauri::Theme::Light)
    };
    window
        .set_theme(native_theme)
        .map_err(|e| e.to_string())?;
    window.set_background_color(Some(Color(0, 0, 0, 0))).map_err(|e| e.to_string())?;
    // Clear the system backdrop before installing an accent policy: never stack both.
    window.set_effects(None).map_err(|e| e.to_string())?;
    window.set_shadow(true).map_err(|e| e.to_string())?;
    let corner = DWMWCP_ROUND;
    // SAFETY: hwnd belongs to this live WebView window, and corner is valid for this attribute.
    let corner_result = unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE as u32, &corner as *const _ as _, size_of_val(&corner) as u32)
    };
    if corner_result < 0 {
        log::warn!("Native rounded corners unavailable: {corner_result:#x}");
    }
    let library: Vec<u16> = "user32.dll\0".encode_utf16().collect();
    // SAFETY: user32 is a process-loaded module; the function pointer is used only while loaded.
    let function = unsafe {
        let module = GetModuleHandleW(library.as_ptr());
        GetProcAddress(module, c"SetWindowCompositionAttribute".as_ptr().cast())
    }.ok_or("Window composition API is unavailable")?;
    // SAFETY: this signature matches the optional user32 API used by window-vibrancy.
    let set_composition: SetComposition = unsafe { std::mem::transmute(function) };
    let (blur_active, alpha) = if glass {
        resolve_glass_alpha(dark, opacity)
    } else {
        (false, 255)
    };
    // ABGR. Dark mode honors the user opacity slider (40%..100%); light mode converges near-opaque.
    let (r, g, b, a) = if dark { (28u32, 31u32, 36u32, alpha) } else { (242, 245, 249, alpha) };
    let mut policy = AccentPolicy {
        state: if blur_active { 4 } else { 0 },
        flags: 0,
        color: r | g << 8 | b << 16 | a << 24,
        animation: 0,
    };
    let mut attribute = CompositionAttribute {
        attribute: 19,
        data: (&mut policy as *mut AccentPolicy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    // SAFETY: the structures are C-compatible and remain alive for this synchronous call.
    if unsafe { set_composition(hwnd, &mut attribute) } == 0 {
        return Err("Windows rejected the glass composition policy".into());
    }
    Ok(blur_active)
}
