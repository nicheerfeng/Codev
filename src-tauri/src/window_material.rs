//! Windows persistent dual-mode glass material (`SetWindowCompositionAttribute`) with
//! adaptive backdrop luminance sampling.
//!
//! Two optical glass modes, both persistent across OS focus changes (never graying out when
//! clicking the floating pet, Settings, Agent Settings, or desktop):
//! - Dark glass (`dark = true`): `ACCENT_ENABLE_TRANSPARENTGRADIENT` (`state = 2`) — deep smoky
//!   black translucent glass (zero milky Acrylic haze, 100% full-speed drag, zero focus graying).
//! - Light glass (`dark = false`): `ACCENT_ENABLE_ACRYLICBLURBEHIND` (`state = 4`) — airy crystal
//!   frosted Acrylic. Drag-pause only engages after real movement (> 16px from `WM_ENTERSIZEMOVE`)
//!   so simple header clicks or slight hand jitter never flash transparent.
//!
//! Adaptive bright-background protection:
//! - On material apply, drag/resize end (`WM_EXITSIZEMOVE`), and window activation (`WM_ACTIVATE`),
//!   we sample a tiny ring of outer perimeter pixels around the window (<0.2ms, 0% idle CPU, zero
//!   capture-affinity changes) and emit `codev:glass-luminance` so CSS smoothly deepens the glass
//!   veil over pure-white webpages (preventing muddy cement-gray washout) while staying ultra-airy
//!   over dark/colorful wallpapers.
use std::{
    collections::HashMap,
    ffi::c_void,
    mem::{size_of, size_of_val},
    sync::{Mutex, OnceLock},
};
use tauri::{window::Color, Emitter, Manager};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::{
        Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND},
        Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
            GetDIBits, GetMonitorInfoW, MonitorFromWindow, ReleaseDC, SelectObject, BITMAPINFO,
            BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, MONITORINFO, MONITOR_DEFAULTTONEAREST,
            SRCCOPY,
        },
    },
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetWindowRect, WM_ACTIVATE, WM_CAPTURECHANGED, WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE,
            WM_MOVING, WM_NCDESTROY, WM_SIZING,
        },
    },
};

const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
const WCA_ACCENT_POLICY: i32 = 19;

const ACCENT_DISABLED: i32 = 0;
const ACCENT_ENABLE_TRANSPARENTGRADIENT: i32 = 2;
const ACCENT_ENABLE_ACRYLICBLURBEHIND: i32 = 4;

/// Unique ID for our ComCtl32 window subclass (`SetWindowSubclass`).
const GLASS_SUBCLASS_ID: usize = 0xC0DE_71A5;

/// Canonical event emitted to glass windows when sampled outer backdrop luminance changes.
const GLASS_LUMINANCE_EVENT: &str = "codev:glass-luminance";

/// Deep smoky black translucent tint for Dark Glass (`state = 2`, ~63% alpha; paired with CSS veil).
const GLASS_DARK_SMOKY_ABGR: u32 = pack_abgr(12, 12, 16, 160);

/// Minimal non-zero alpha (1/255) pure neutral tint for Light Crystal-Fog Acrylic (`state = 4`):
/// Win10/11 Acrylic requires alpha >= 1 to engage Gaussian blur; CSS controls the visible veil.
const GLASS_LIGHT_ACRYLIC_ABGR: u32 = pack_abgr(24, 24, 28, 1);

/// Temporary translucent plate shown ONLY while actively dragging/resizing a Light Acrylic window.
const GLASS_DRAG_FALLBACK_ABGR: u32 = pack_abgr(24, 24, 28, 148);

/// Generous physical-pixel threshold before pausing Light Acrylic during a modal move/size loop
/// so normal header clicks and high-DPI hand jitter never flash transparent.
const DRAG_PAUSE_THRESHOLD_PX: i32 = 16;

/// Outer offset (px) outside the window frame where backdrop pixels are sampled.
const PERIMETER_SAMPLE_OFFSET_PX: i32 = 12;

/// Number of sample points along each visible edge (4 edges * 8 = 32 pixels max).
const SAMPLES_PER_EDGE: usize = 8;
const MAX_PERIMETER_SAMPLES: usize = SAMPLES_PER_EDGE * 4;

const fn pack_abgr(r: u8, g: u8, b: u8, a: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GlassLuminancePayload {
    /// Average outer backdrop luminance in `0.0..=1.0`, or `None` when maximized / no outer ring.
    luminance: Option<f32>,
}

struct WindowGlassState {
    glass_enabled: bool,
    /// Non-zero only when Light Acrylic (`state = 4`) is active on this HWND.
    acrylic_abgr: u32,
    start_rect: Option<RECT>,
    drag_paused: bool,
    last_luminance: Option<f32>,
    app: tauri::AppHandle,
    label: String,
}

fn glass_states() -> &'static Mutex<HashMap<usize, WindowGlassState>> {
    static STATES: OnceLock<Mutex<HashMap<usize, WindowGlassState>>> = OnceLock::new();
    STATES.get_or_init(|| Mutex::new(HashMap::new()))
}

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

fn resolve_set_composition() -> Option<SetCompositionFn> {
    let library: Vec<u16> = "user32.dll\0".encode_utf16().collect();
    // SAFETY: user32.dll is permanently loaded in GUI processes; symbol lookup is read-only.
    let func = unsafe {
        let module = GetModuleHandleW(library.as_ptr());
        if module.is_null() {
            return None;
        }
        GetProcAddress(module, c"SetWindowCompositionAttribute".as_ptr().cast())
    }?;
    // SAFETY: signature matches user32!SetWindowCompositionAttribute.
    Some(unsafe { std::mem::transmute(func) })
}

fn set_accent_policy(hwnd: HWND, state: i32, flags: u32, color: u32) -> Result<(), String> {
    let set_composition =
        resolve_set_composition().ok_or("Window composition API is unavailable")?;
    let mut policy = AccentPolicy {
        state,
        flags,
        color,
        animation: 0,
    };
    let mut attribute = CompositionAttribute {
        attribute: WCA_ACCENT_POLICY,
        data: (&mut policy as *mut AccentPolicy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    // SAFETY: hwnd is valid and both stack structs remain alive for this synchronous call.
    if unsafe { set_composition(hwnd, &mut attribute) } == 0 {
        return Err("Windows rejected the glass composition policy".into());
    }
    Ok(())
}

fn rect_moved_beyond_threshold(a: &RECT, b: &RECT) -> bool {
    (a.left - b.left).abs() > DRAG_PAUSE_THRESHOLD_PX
        || (a.top - b.top).abs() > DRAG_PAUSE_THRESHOLD_PX
        || (a.right - b.right).abs() > DRAG_PAUSE_THRESHOLD_PX
        || (a.bottom - b.bottom).abs() > DRAG_PAUSE_THRESHOLD_PX
}

/// Sample up to 32 single pixels along the outer perimeter of `hwnd` (12px outside visible edges)
/// and return average relative luminance in `0.0..=1.0`, or `None` if no outer edges fit on screen.
fn sample_outer_backdrop_luminance(hwnd: HWND) -> Option<f32> {
    let mut win_rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: hwnd is live and `win_rect` is valid stack storage.
    if unsafe { GetWindowRect(hwnd, &mut win_rect) } == 0 {
        return None;
    }
    let width = win_rect.right - win_rect.left;
    let height = win_rect.bottom - win_rect.top;
    if width < 64 || height < 64 {
        return None;
    }

    let mut mon_info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        rcMonitor: RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        },
        rcWork: RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        },
        dwFlags: 0,
    };
    // SAFETY: querying the monitor containing `hwnd` with a properly sized `MONITORINFO`.
    let mon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if mon.is_null() || unsafe { GetMonitorInfoW(mon, &mut mon_info) } == 0 {
        return None;
    }
    let bounds = mon_info.rcWork;

    let mut coords: [(i32, i32); MAX_PERIMETER_SAMPLES] = [(0, 0); MAX_PERIMETER_SAMPLES];
    let mut count = 0usize;

    let push_point = |coords: &mut [(i32, i32); MAX_PERIMETER_SAMPLES],
                      count: &mut usize,
                      x: i32,
                      y: i32| {
        if *count < MAX_PERIMETER_SAMPLES
            && x >= bounds.left
            && x < bounds.right
            && y >= bounds.top
            && y < bounds.bottom
        {
            coords[*count] = (x, y);
            *count += 1;
        }
    };

    // Top outer edge
    if win_rect.top - bounds.top >= PERIMETER_SAMPLE_OFFSET_PX + 2 {
        let sy = win_rect.top - PERIMETER_SAMPLE_OFFSET_PX;
        for i in 1..=SAMPLES_PER_EDGE {
            let sx = win_rect.left + (width * i as i32) / (SAMPLES_PER_EDGE as i32 + 1);
            push_point(&mut coords, &mut count, sx, sy);
        }
    }
    // Bottom outer edge
    if bounds.bottom - win_rect.bottom >= PERIMETER_SAMPLE_OFFSET_PX + 2 {
        let sy = win_rect.bottom + PERIMETER_SAMPLE_OFFSET_PX;
        for i in 1..=SAMPLES_PER_EDGE {
            let sx = win_rect.left + (width * i as i32) / (SAMPLES_PER_EDGE as i32 + 1);
            push_point(&mut coords, &mut count, sx, sy);
        }
    }
    // Left outer edge
    if win_rect.left - bounds.left >= PERIMETER_SAMPLE_OFFSET_PX + 2 {
        let sx = win_rect.left - PERIMETER_SAMPLE_OFFSET_PX;
        for i in 1..=SAMPLES_PER_EDGE {
            let sy = win_rect.top + (height * i as i32) / (SAMPLES_PER_EDGE as i32 + 1);
            push_point(&mut coords, &mut count, sx, sy);
        }
    }
    // Right outer edge
    if bounds.right - win_rect.right >= PERIMETER_SAMPLE_OFFSET_PX + 2 {
        let sx = win_rect.right + PERIMETER_SAMPLE_OFFSET_PX;
        for i in 1..=SAMPLES_PER_EDGE {
            let sy = win_rect.top + (height * i as i32) / (SAMPLES_PER_EDGE as i32 + 1);
            push_point(&mut coords, &mut count, sx, sy);
        }
    }

    if count == 0 {
        return None;
    }

    // SAFETY: acquire desktop DC, blit `count` 1x1 pixels into a tiny memory DIB, release all handles.
    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(screen_dc, count as i32, 1);
        if bmp.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return None;
        }
        let prev = SelectObject(mem_dc, bmp);
        for (idx, &(sx, sy)) in coords.iter().take(count).enumerate() {
            let _ = BitBlt(mem_dc, idx as i32, 0, 1, 1, screen_dc, sx, sy, SRCCOPY);
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: count as i32,
                biHeight: -1, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [std::mem::zeroed()],
        };
        let mut pixels = [0u32; MAX_PERIMETER_SAMPLES];
        let lines = GetDIBits(
            mem_dc,
            bmp,
            0,
            1,
            pixels.as_mut_ptr().cast(),
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(mem_dc, prev);
        DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        if lines == 0 {
            return None;
        }

        let mut sum = 0.0f64;
        for &px in pixels.iter().take(count) {
            // 32-bit BI_RGB layout is 0x00RRGGBB
            let r = ((px >> 16) & 0xFF) as f64;
            let g = ((px >> 8) & 0xFF) as f64;
            let b = (px & 0xFF) as f64;
            sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0;
        }
        Some((sum / count as f64).clamp(0.0, 1.0) as f32)
    }
}

fn refresh_and_emit_luminance(hwnd: HWND, force_emit: bool) {
    let key = hwnd as usize;
    let target = glass_states().lock().ok().and_then(|map| {
        let state = map.get(&key)?;
        if !state.glass_enabled {
            return None;
        }
        Some((state.app.clone(), state.label.clone(), state.last_luminance))
    });
    let Some((app, label, prev)) = target else {
        return;
    };

    let next = sample_outer_backdrop_luminance(hwnd);
    let changed = match (prev, next) {
        (Some(a), Some(b)) => (a - b).abs() >= 0.03,
        (None, None) => false,
        _ => true,
    };
    if !force_emit && !changed {
        return;
    }

    if let Ok(mut map) = glass_states().lock() {
        if let Some(state) = map.get_mut(&key) {
            state.last_luminance = next;
        }
    }
    let _ = app.emit_to(
        &label,
        GLASS_LUMINANCE_EVENT,
        GlassLuminancePayload { luminance: next },
    );
}

fn restore_acrylic_if_paused(hwnd: HWND, clear_start_rect: bool) {
    let key = hwnd as usize;
    let restore_abgr = glass_states().lock().ok().and_then(|mut map| {
        let state = map.get_mut(&key)?;
        if clear_start_rect {
            state.start_rect = None;
        }
        if state.drag_paused && state.acrylic_abgr != 0 {
            state.drag_paused = false;
            Some(state.acrylic_abgr)
        } else {
            state.drag_paused = false;
            None
        }
    });
    if let Some(abgr) = restore_abgr {
        let _ = set_accent_policy(hwnd, ACCENT_ENABLE_ACRYLICBLURBEHIND, 0, abgr);
    }
}

unsafe extern "system" fn glass_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    subclass_id: usize,
    _ref_data: usize,
) -> LRESULT {
    let key = hwnd as usize;
    match msg {
        WM_ENTERSIZEMOVE => {
            if let Ok(mut map) = glass_states().lock() {
                if let Some(state) = map.get_mut(&key) {
                    if state.acrylic_abgr != 0 {
                        let mut rect = RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        };
                        // SAFETY: hwnd is live and `rect` is valid stack storage.
                        if unsafe { GetWindowRect(hwnd, &mut rect) } != 0 {
                            state.start_rect = Some(rect);
                        }
                        state.drag_paused = false;
                    }
                }
            }
        }
        WM_MOVING | WM_SIZING if lparam != 0 => {
            let should_pause = glass_states()
                .lock()
                .ok()
                .and_then(|mut map| {
                    let state = map.get_mut(&key)?;
                    if state.acrylic_abgr == 0 || state.drag_paused {
                        return Some(false);
                    }
                    // SAFETY: Windows passes a valid `*mut RECT` in `lparam` for WM_MOVING/WM_SIZING.
                    let proposed = unsafe { &*(lparam as *const RECT) };
                    // Never pause unless `WM_ENTERSIZEMOVE` recorded a baseline rect and delta > 16px.
                    let moved = state
                        .start_rect
                        .as_ref()
                        .map(|start| rect_moved_beyond_threshold(start, proposed))
                        .unwrap_or(false);
                    if moved {
                        state.drag_paused = true;
                        Some(true)
                    } else {
                        Some(false)
                    }
                })
                .unwrap_or(false);
            if should_pause {
                let _ = set_accent_policy(
                    hwnd,
                    ACCENT_ENABLE_TRANSPARENTGRADIENT,
                    2,
                    GLASS_DRAG_FALLBACK_ABGR,
                );
            }
        }
        WM_EXITSIZEMOVE => {
            restore_acrylic_if_paused(hwnd, true);
            refresh_and_emit_luminance(hwnd, false);
        }
        WM_CAPTURECHANGED => {
            restore_acrylic_if_paused(hwnd, false);
        }
        WM_ACTIVATE => {
            refresh_and_emit_luminance(hwnd, false);
        }
        WM_NCDESTROY => {
            if let Ok(mut map) = glass_states().lock() {
                map.remove(&key);
            }
            // SAFETY: removing our own subclass during window teardown is standard Win32 cleanup.
            unsafe {
                let _ = RemoveWindowSubclass(hwnd, Some(glass_subclass_proc), subclass_id);
            }
        }
        _ => {}
    }
    // SAFETY: forward every message to the next subclass / original WndProc.
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

pub fn apply(
    window: &tauri::WebviewWindow,
    glass: bool,
    dark: bool,
    follow_system: bool,
) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    // Both optical glass tones use white ink & dark-compatible native frame chrome.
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
    // SAFETY: hwnd belongs to this live WebView window and stack scalars stay alive across calls.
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

    let hwnd_addr = hwnd as usize;
    let acrylic_abgr = if glass && !dark {
        GLASS_LIGHT_ACRYLIC_ABGR
    } else {
        0
    };
    if let Ok(mut map) = glass_states().lock() {
        map.insert(
            hwnd_addr,
            WindowGlassState {
                glass_enabled: glass,
                acrylic_abgr,
                start_rect: None,
                drag_paused: false,
                last_luminance: None,
                app: window.app_handle().clone(),
                label: window.label().to_string(),
            },
        );
    }

    // `SetWindowSubclass` must run on the window's owning UI thread.
    let _ = window.run_on_main_thread(move || {
        let hwnd_ptr = hwnd_addr as HWND;
        // SAFETY: hwnd_ptr is a live HWND owned by this UI thread; re-calling with the same
        // (proc, id) updates in place without duplicating hooks.
        unsafe {
            let _ = SetWindowSubclass(
                hwnd_ptr,
                Some(glass_subclass_proc),
                GLASS_SUBCLASS_ID,
                0,
            );
        }
        if glass {
            refresh_and_emit_luminance(hwnd_ptr, true);
        }
    });

    if !glass {
        set_accent_policy(hwnd, ACCENT_DISABLED, 0, 0)?;
        return Ok(false);
    }

    if dark {
        // Dark Glass: deep smoky black translucent glass (`state = 2`), zero milky haze,
        // 100% persistent across focus loss, zero drag stutter.
        set_accent_policy(
            hwnd,
            ACCENT_ENABLE_TRANSPARENTGRADIENT,
            2,
            GLASS_DARK_SMOKY_ABGR,
        )?;
        log::info!(
            "[Codev] window_material applied (dark smoky glass): label={}",
            window.label()
        );
    } else {
        // Light Glass: airy crystal-fog Acrylic (`state = 4`), drag-pause deferred
        // until real movement (> 16px) so header clicks never flash.
        set_accent_policy(
            hwnd,
            ACCENT_ENABLE_ACRYLICBLURBEHIND,
            0,
            GLASS_LIGHT_ACRYLIC_ABGR,
        )?;
        log::info!(
            "[Codev] window_material applied (light crystal acrylic): label={}",
            window.label()
        );
    }
    Ok(true)
}
