//! Windows persistent Acrylic glass material (`SetWindowCompositionAttribute`).
//!
//! Pure, stateless Card A implementation:
//! - Both light and dark glass tones share the same persistent `ACCENT_ENABLE_ACRYLICBLURBEHIND`
//!   (`state = 4`) Gaussian blur so focus changes (Pet / Settings / Desktop) never gray out, and
//!   clicking or dragging never swaps material or flashes.
//! - Caches the latest applied material snapshot so secondary windows (`settings`, `agent-settings`)
//!   receive the exact native glass backdrop while still `visible(false)`, eliminating any gray
//!   first-frame flash on open.
use std::{
    ffi::c_void,
    mem::{size_of, size_of_val},
    sync::Mutex,
};
use tauri::window::Color;
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND},
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
};

const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
const WCA_ACCENT_POLICY: i32 = 19;
const ACCENT_DISABLED: i32 = 0;
const ACCENT_ENABLE_ACRYLICBLURBEHIND: i32 = 4;

/// Minimal non-zero alpha (1/255) pure neutral tint: engages Win10/11 Acrylic Gaussian blur
/// while delegating the exact light/dark veil opacity cleanly to CSS (`frosted-glass.css`).
const GLASS_ACRYLIC_ABGR: u32 = (16u32) | (16u32 << 8) | (20u32 << 16) | (1u32 << 24);

#[derive(Clone, Copy)]
struct MaterialSnapshot {
    glass: bool,
    dark: bool,
    follow_system: bool,
}

static LAST_MATERIAL: Mutex<Option<MaterialSnapshot>> = Mutex::new(None);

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

type SetCompositionFn = unsafe extern "system" fn(HWND, *mut CompositionAttribute) -> i32;

fn set_accent_policy(hwnd: HWND, state: i32, color: u32) -> Result<(), String> {
    let library: Vec<u16> = "user32.dll\0".encode_utf16().collect();
    // SAFETY: user32.dll is permanently loaded in GUI processes; symbol lookup is read-only.
    let func = unsafe {
        let module = GetModuleHandleW(library.as_ptr());
        if module.is_null() {
            return Err("user32.dll is unavailable".into());
        }
        GetProcAddress(module, c"SetWindowCompositionAttribute".as_ptr().cast())
    }
    .ok_or("Window composition API is unavailable")?;
    // SAFETY: signature matches user32!SetWindowCompositionAttribute.
    let set_composition: SetCompositionFn = unsafe { std::mem::transmute(func) };
    let mut policy = AccentPolicy {
        state,
        flags: 0,
        color,
        animation: 0,
    };
    let mut attribute = CompositionAttribute {
        attribute: WCA_ACCENT_POLICY,
        data: (&mut policy as *mut AccentPolicy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    // SAFETY: hwnd is live and both stack structs remain valid across this synchronous call.
    if unsafe { set_composition(hwnd, &mut attribute) } == 0 {
        return Err("Windows rejected the glass composition policy".into());
    }
    Ok(())
}

/// Pre-apply the most recent window material to a newly created secondary window while still hidden.
pub fn apply_cached(window: &tauri::WebviewWindow) {
    let snapshot = LAST_MATERIAL.lock().ok().and_then(|guard| *guard);
    if let Some(s) = snapshot {
        let _ = apply(window, s.glass, s.dark, s.follow_system);
    }
}

pub fn apply(
    window: &tauri::WebviewWindow,
    glass: bool,
    dark: bool,
    follow_system: bool,
) -> Result<bool, String> {
    if let Ok(mut guard) = LAST_MATERIAL.lock() {
        *guard = Some(MaterialSnapshot {
            glass,
            dark,
            follow_system,
        });
    }

    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    let frame_dark = if glass { true } else { dark };
    let native_theme = if follow_system && !glass {
        None
    } else if frame_dark {
        Some(tauri::Theme::Dark)
    } else {
        Some(tauri::Theme::Light)
    };
    window.set_theme(native_theme).map_err(|e| e.to_string())?;
    window
        .set_background_color(Some(Color(0, 0, 0, 0)))
        .map_err(|e| e.to_string())?;
    // Never stack Win11 DWMWA_SYSTEMBACKDROP_TYPE with SetWindowCompositionAttribute.
    window.set_effects(None).map_err(|e| e.to_string())?;
    window.set_shadow(true).map_err(|e| e.to_string())?;

    let corner = DWMWCP_ROUND;
    let dark_mode: i32 = if frame_dark { 1 } else { 0 };
    // SAFETY: hwnd is live and stack scalars stay alive across these synchronous DWM calls.
    unsafe {
        let corner_hr = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner as *const _ as _,
            size_of_val(&corner) as u32,
        );
        if corner_hr < 0 {
            log::warn!("Native rounded corners unavailable: {corner_hr:#x}");
        }
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_mode as *const _ as _,
            size_of_val(&dark_mode) as u32,
        );
    }

    if !glass {
        set_accent_policy(hwnd, ACCENT_DISABLED, 0)?;
        return Ok(false);
    }

    set_accent_policy(hwnd, ACCENT_ENABLE_ACRYLICBLURBEHIND, GLASS_ACRYLIC_ABGR)?;
    log::info!(
        "[Codev] window_material applied (persistent acrylic): label={} dark={}",
        window.label(),
        dark
    );
    Ok(true)
}

/// Disable Windows Acrylic composition on a collapsed transparent orb window
/// without touching `LAST_MATERIAL`, shadow, DWM corner preference, or native theme.
pub fn clear_for_transparent_orb(window: &tauri::WebviewWindow) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    set_accent_policy(hwnd, ACCENT_DISABLED, 0)
}
