//! Owned click-through popup overlay above the WebView2 viewport, never part of the site's DOM.
//! Renders an anti-aliased (4x4 SSAA) modern pointer with soft drop shadow, hover halo,
//! press ripple ring, scroll chevrons, and curved eased gliding.
use super::*;
use std::{
    cell::RefCell,
    ptr::{null, null_mut},
    sync::atomic::{AtomicBool, Ordering},
};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT, SIZE},
    Graphics::Gdi::*,
    UI::{
        HiDpi::{
            DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, GetDpiForWindow,
            SetThreadDpiAwarenessContext,
        },
        WindowsAndMessaging::*,
    },
};

/// Scoped Per-Monitor-V2 DPI guard (inspired by DeskDive `PhysicalPixels`),
/// always restoring the previous thread DPI context on drop.
struct DpiGuard(DPI_AWARENESS_CONTEXT);

impl DpiGuard {
    fn enter() -> Option<Self> {
        let prev = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        (!prev.is_null()).then_some(Self(prev))
    }
}

impl Drop for DpiGuard {
    fn drop(&mut self) {
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

/// Reusable 32-bit top-down DIB buffer owned by a single UI-thread `Cursor`.
/// Avoids recreating GDI DC/bitmap on every glide or ripple animation frame.
struct DibSurface {
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u32,
    side: i32,
}

impl DibSurface {
    fn new(side: i32) -> Result<Self, String> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: side,
                biHeight: -side,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if bitmap.is_null() || bits.is_null() {
                let error = std::io::Error::last_os_error();
                DeleteDC(dc);
                return Err(error.to_string());
            }
            let old = SelectObject(dc, bitmap);
            Ok(Self { dc, bitmap, old, bits: bits.cast::<u32>(), side })
        }
    }

    fn pixels_mut(&mut self) -> &mut [u32] {
        unsafe { std::slice::from_raw_parts_mut(self.bits, (self.side * self.side) as usize) }
    }
}

impl Drop for DibSurface {
    fn drop(&mut self) {
        unsafe {
            if !self.dc.is_null() {
                if !self.old.is_null() {
                    SelectObject(self.dc, self.old);
                }
                if !self.bitmap.is_null() {
                    DeleteObject(self.bitmap);
                }
                DeleteDC(self.dc);
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Visual {
    /// Resting/thinking state: stays softly visible (semi-transparent) while Agent owns the page.
    Idle,
    Move,
    Hover,
    Pressed,
    /// Expanding press ripple (0.0..=1.0 progress).
    Ripple(f64),
    Scroll(i32),
}

#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub(super) struct Point {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub reduced: bool,
}

impl Point {
    pub fn between(self, end: Self, t: f64) -> Self {
        Self { x: self.x + (end.x - self.x) * t, y: self.y + (end.y - self.y) * t, ..end }
    }

    /// Subtle quadratic arc for natural gliding motion.
    pub fn arc_to(self, end: Self, t: f64) -> Self {
        let dx = end.x - self.x;
        let dy = end.y - self.y;
        let dist = dx.hypot(dy);
        let lift = (dist * 0.08).clamp(0.0, 26.0);
        let (nx, ny) = if dist > 1.0 { (-dy / dist, dx / dist) } else { (0.0, 0.0) };
        let mid_x = (self.x + end.x) * 0.5 + nx * lift;
        let mid_y = (self.y + end.y) * 0.5 + ny * lift;
        let u = 1.0 - t;
        Self {
            x: u * u * self.x + 2.0 * u * t * mid_x + t * t * end.x,
            y: u * u * self.y + 2.0 * u * t * mid_y + t * t * end.y,
            ..end
        }
    }
}

struct Cursor {
    owner: HWND,
    parent: HWND,
    window: HWND,
    surface: Option<DibSurface>,
    last_visual: Option<(i32, Visual)>,
    last: Point,
    sequence: u64,
    /// True while an active pointer motion/press animation is running.
    busy: bool,
}

thread_local! {
    static CURSORS: RefCell<HashMap<String, Cursor>> = RefCell::new(HashMap::new());
}

static HAS_CURSORS: AtomicBool = AtomicBool::new(false);

impl Drop for Cursor {
    fn drop(&mut self) {
        unsafe {
            if !self.window.is_null()
                && IsWindow(self.window) != 0
                && GetWindow(self.window, GW_OWNER) == self.owner
            {
                DestroyWindow(self.window);
            }
        }
    }
}

pub(in crate::modules) fn hide(view: &tauri::Webview) {
    if !HAS_CURSORS.load(Ordering::Acquire) {
        return;
    }
    let label = view.label().to_owned();
    let _ = view.run_on_main_thread(move || {
        CURSORS.with(|all| {
            let mut all = all.borrow_mut();
            all.remove(&label);
            HAS_CURSORS.store(!all.is_empty(), Ordering::Release);
        });
    });
}

pub(crate) fn hide_all(app: &tauri::AppHandle) {
    if !HAS_CURSORS.load(Ordering::Acquire) {
        return;
    }
    let _ = app.run_on_main_thread(|| {
        CURSORS.with(|all| {
            all.borrow_mut().clear();
            HAS_CURSORS.store(false, Ordering::Release);
        });
    });
}

pub(super) fn retain(app: &tauri::AppHandle, tasks: &[BrowserTask]) {
    let active_tabs: Vec<i64> = tasks.iter().filter(|t| t.running && !t.paused)
        .filter_map(|t| t.working_tab).collect();
    let active: Vec<_> = active_tabs.iter().map(|&id| child_webview_label(id)).collect();
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        CURSORS.with(|all| {
            let mut all = all.borrow_mut();
            all.retain(|label, _| active.contains(label));
            HAS_CURSORS.store(!all.is_empty(), Ordering::Release);
        });
        // Ensure every active, visible working tab immediately displays a resting pointer.
        for tab_id in active_tabs {
            let label = child_webview_label(tab_id);
            let already = CURSORS.with(|all| all.borrow().contains_key(&label));
            if already {
                continue;
            }
            if let Some(view) = app_clone.get_webview(&label) {
                ensure_resting(&view);
            }
        }
    });
}

/// Immediately park the pointer at a gentle resting spot inside a visible working WebView2
/// so the user always sees the Agent is actively attached even while thinking or reading.
fn ensure_resting(view: &tauri::Webview) {
    let label = view.label().to_owned();
    let _ = view.with_webview(move |platform| {
        let mut hwnd = windows::Win32::Foundation::HWND::default();
        if unsafe { platform.controller().ParentWindow(&mut hwnd) }.is_err() {
            return;
        }
        let parent = hwnd.0;
        let owner = unsafe { GetAncestor(parent, GA_ROOT) };
        if owner.is_null()
            || unsafe { IsWindowVisible(parent) == 0 || IsWindowVisible(owner) == 0 || IsIconic(owner) != 0 }
        {
            return;
        }
        let mut rect = RECT::default();
        if unsafe { GetClientRect(parent, &mut rect) } == 0 || rect.right <= 40 || rect.bottom <= 40 {
            return;
        }
        let scale = (unsafe { GetDpiForWindow(parent) } as f64 / 96.0).clamp(1.0, 4.0);
        let w = (rect.right as f64 / scale).max(100.0);
        let h = (rect.bottom as f64 / scale).max(100.0);
        let rest = Point { x: w * 0.5, y: h * 0.35, width: w, height: h, reduced: false };
        CURSORS.with(|all| {
            let mut all = all.borrow_mut();
            if all.contains_key(&label) {
                return;
            }
            let mut cursor = Cursor {
                owner,
                parent,
                window: null_mut(),
                surface: None,
                last_visual: None,
                sequence: 0,
                last: rest,
                busy: false,
            };
            if draw(owner, parent, &mut cursor, rest, Visual::Idle).is_ok() {
                all.insert(label, cursor);
                HAS_CURSORS.store(true, Ordering::Release);
            }
        });
    });
}

/// Softly yield (hide) a resting pointer when the user physically clicks/scrolls inside the page
/// while no Agent pointer animation is in flight. Does not pause or interrupt the Agent task.
pub(in crate::modules) fn yield_to_user(app: &tauri::AppHandle, tab_id: i64) {
    let label = child_webview_label(tab_id);
    let _ = app.run_on_main_thread(move || CURSORS.with(|all| {
        let all = all.borrow();
        if let Some(c) = all.get(&label).filter(|c| !c.busy && !c.window.is_null()) {
            unsafe { ShowWindow(c.window, SW_HIDE); }
        }
    }));
}

/// Listen for real physical mouse/wheel activity inside a child WebView2 via a tiny init script + WebMessage,
/// so a resting Agent cursor immediately steps aside without pausing or hijacking the user's session.
pub(in crate::modules) fn watch_user_input(view: &tauri::Webview, app: tauri::AppHandle, tab_id: i64) {
    use webview2_com::{
        AddScriptToExecuteOnDocumentCreatedCompletedHandler,
        WebMessageReceivedEventHandler,
    };
    use windows::core::{HSTRING, PWSTR};

    const WATCHER_JS: &str = r#"(() => {
      if (window.__codevUserInputWatch) return;
      window.__codevUserInputWatch = true;
      let last = 0;
      const notify = (e) => {
        if (!e.isTrusted) return;
        const now = Date.now();
        if (now - last < 180) return;
        last = now;
        try { window.chrome?.webview?.postMessage('__codev_user_input__'); } catch {}
      };
      window.addEventListener('pointerdown', notify, { capture: true, passive: true });
      window.addEventListener('wheel', notify, { capture: true, passive: true });
    })();"#;

    let _ = view.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else { return };
        let app_msg = app.clone();
        let mut token = 0i64;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut raw = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut raw).is_ok() && !raw.is_null() {
                let text = raw.to_string().unwrap_or_default();
                windows_sys::Win32::System::Com::CoTaskMemFree(raw.0.cast());
                if text == "__codev_user_input__" {
                    yield_to_user(&app_msg, tab_id);
                }
            }
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut token);
        let done = AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = core.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(WATCHER_JS), &done);
    });
}

const SPRITE_SIZE: f64 = 72.0;
const HOTSPOT: f64 = 28.0;

// Clean modern pointer polygon (Orca / macOS inspired), tip at (0, 0) in logical px.
const POINTER_POLY: [(f64, f64); 7] = [
    (0.0, 0.0),
    (0.0, 17.4),
    (4.3, 13.5),
    (7.2, 20.1),
    (10.0, 18.8),
    (7.2, 12.4),
    (12.8, 12.1),
];

fn sd_segment(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let (pax, pay) = (px - ax, py - ay);
    let (bax, bay) = (bx - ax, by - ay);
    let denom = bax * bax + bay * bay;
    let h = if denom > 0.0 { ((pax * bax + pay * bay) / denom).clamp(0.0, 1.0) } else { 0.0 };
    (pax - bax * h).hypot(pay - bay * h)
}

/// Signed distance to the pointer polygon (< 0 inside, > 0 outside).
fn sd_pointer(px: f64, py: f64) -> f64 {
    let n = POINTER_POLY.len();
    let mut min_d = f64::MAX;
    let mut inside = false;
    for i in 0..n {
        let (ax, ay) = POINTER_POLY[i];
        let (bx, by) = POINTER_POLY[(i + 1) % n];
        min_d = min_d.min(sd_segment(px, py, ax, ay, bx, by));
        let cond = (ay > py) != (by > py);
        if cond {
            let x_int = ax + (py - ay) * (bx - ax) / (by - ay);
            if px < x_int {
                inside = !inside;
            }
        }
    }
    if inside { -min_d } else { min_d }
}

/// Alpha-over compositing in premultiplied float RGBA.
#[inline]
fn over(dst: [f64; 4], src_rgb: [f64; 3], src_a: f64) -> [f64; 4] {
    let a = src_a.clamp(0.0, 1.0);
    if a <= 0.0005 { return dst; }
    let inv = 1.0 - a;
    [
        src_rgb[0] * a + dst[0] * inv,
        src_rgb[1] * a + dst[1] * inv,
        src_rgb[2] * a + dst[2] * inv,
        a + dst[3] * inv,
    ]
}

fn sample_color(lx: f64, ly: f64, visual: Visual) -> [f64; 4] {
    let mut c = [0.0; 4];

    // 1) Ring / halo / scroll indicator beneath the pointer.
    let dist_tip = lx.hypot(ly);
    match visual {
        Visual::Hover => {
            let ring = (dist_tip - 10.5).abs();
            if ring < 3.0 {
                let a = (1.0 - ring / 3.0).powi(2) * 0.42;
                c = over(c, [0.08, 0.72, 0.65], a);
            }
        }
        Visual::Pressed => {
            let ring = (dist_tip - 9.0).abs();
            if ring < 2.2 {
                let a = (1.0 - ring / 2.2) * 0.78;
                c = over(c, [0.16, 0.84, 0.76], a);
            }
            if dist_tip < 9.0 {
                c = over(c, [0.16, 0.84, 0.76], 0.14);
            }
        }
        Visual::Ripple(p) => {
            let radius = 7.0 + p * 17.5;
            let thickness = 2.0 - p * 0.9;
            let ring = (dist_tip - radius).abs();
            if ring < thickness + 0.8 {
                let edge = ((thickness + 0.8 - ring) / 0.8).clamp(0.0, 1.0);
                let fade = (1.0 - p).powi(2) * 0.75;
                c = over(c, [0.16, 0.84, 0.76], edge * fade);
            }
        }
        Visual::Scroll(delta) => {
            let dir = if delta >= 0 { 1.0 } else { -1.0 };
            for (idx, offset) in [15.5, 20.5].iter().enumerate() {
                let cy = offset * dir;
                let d1 = sd_segment(lx, ly, 12.0, cy - 3.0 * dir, 15.8, cy + 0.8 * dir);
                let d2 = sd_segment(lx, ly, 19.6, cy - 3.0 * dir, 15.8, cy + 0.8 * dir);
                let d = d1.min(d2);
                if d < 1.5 {
                    let a = ((1.5 - d) / 1.5) * if idx == 0 { 0.85 } else { 0.45 };
                    c = over(c, [0.14, 0.82, 0.74], a);
                }
            }
        }
        Visual::Idle => {
            let ring = (dist_tip - 9.5).abs();
            if ring < 2.2 {
                let a = (1.0 - ring / 2.2) * 0.25;
                c = over(c, [0.12, 0.78, 0.70], a);
            }
        }
        Visual::Move => {}
    }

    // Subtle press scale recoil toward tip.
    let s = if matches!(visual, Visual::Pressed) { 0.92 } else { 1.0 };
    let px = lx / s;
    let py = ly / s;

    // 2) Soft drop shadow offset downward-right.
    let sd_shadow = sd_pointer(px - 1.2, py - 2.0);
    if sd_shadow < 5.5 {
        let shadow_a = if sd_shadow <= 0.0 {
            0.26
        } else {
            0.26 * (1.0 - sd_shadow / 5.5).powi(2)
        };
        c = over(c, [0.02, 0.04, 0.08], shadow_a);
    }

    // 3) Crisp white outer border + deep sleek dark fill with subtle vertical sheen.
    let sd = sd_pointer(px, py);
    let stroke_w = 1.65;
    if sd < stroke_w + 0.6 {
        let stroke_cov = ((stroke_w + 0.6 - sd) / 0.85).clamp(0.0, 1.0);
        c = over(c, [0.98, 0.99, 1.0], stroke_cov);
    }
    if sd < 0.5 {
        let fill_cov = ((0.5 - sd) / 0.85).clamp(0.0, 1.0);
        let grad = (py / 20.0).clamp(0.0, 1.0);
        let body_rgb = match visual {
            Visual::Pressed => [0.05 + 0.04 * grad, 0.42 + 0.14 * grad, 0.44 + 0.12 * grad],
            Visual::Hover => [0.07 + 0.03 * grad, 0.14 + 0.08 * grad, 0.18 + 0.08 * grad],
            _ => [0.09 + 0.05 * grad, 0.11 + 0.05 * grad, 0.15 + 0.06 * grad],
        };
        c = over(c, body_rgb, fill_cov);
    }

    // Tiny teal AI accent dot near the tail notch so it's unmistakably the Agent cursor.
    let dot_d = (px - 6.3).hypot(py - 9.8);
    if dot_d < 2.1 {
        let dot_cov = ((2.1 - dot_d) / 0.8).clamp(0.0, 1.0);
        c = over(c, [0.18, 0.86, 0.78], dot_cov);
    }

    if matches!(visual, Visual::Idle) {
        // Resting cursor stays visible at 68% opacity instead of disappearing.
        for ch in &mut c { *ch *= 0.68; }
    }

    c
}

fn pixel(x: f64, y: f64, scale: f64, visual: Visual) -> u32 {
    // 2x2 subpixel anti-aliasing on top of analytical smooth SDF edges.
    let step = 0.5 / scale;
    let mut acc = [0.0; 4];
    for &(ox, oy) in &[(-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25)] {
        let s = sample_color(x + ox * step, y + oy * step, visual);
        for k in 0..4 { acc[k] += s[k] * 0.25; }
    }
    let a = (acc[3].clamp(0.0, 1.0) * 255.0).round() as u32;
    let r = (acc[0].clamp(0.0, acc[3]) * 255.0).round() as u32;
    let g = (acc[1].clamp(0.0, acc[3]) * 255.0).round() as u32;
    let b = (acc[2].clamp(0.0, acc[3]) * 255.0).round() as u32;
    (a << 24) | (r << 16) | (g << 8) | b
}

fn paint(cursor: &mut Cursor, scale: f64, visual: Visual) -> Result<(), String> {
    let side = (SPRITE_SIZE * scale).ceil() as i32;
    let size = SIZE { cx: side, cy: side };
    let need_alloc = cursor.surface.as_ref().is_none_or(|s| s.side != side);
    if need_alloc {
        cursor.surface = Some(DibSurface::new(side)?);
        cursor.last_visual = None;
    }
    let need_raster = cursor.last_visual != Some((side, visual));
    let surface = cursor.surface.as_mut().ok_or("无法初始化指针缓冲")?;
    if need_raster {
        let pixels = surface.pixels_mut();
        for (i, p) in pixels.iter_mut().enumerate() {
            let lx = (i as i32 % side) as f64 / scale - HOTSPOT;
            let ly = (i as i32 / side) as f64 / scale - HOTSPOT;
            *p = pixel(lx, ly, scale, visual);
        }
        cursor.last_visual = Some((side, visual));
    }
    let blend = BLENDFUNCTION {
        BlendOp: 0,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let ok = unsafe {
        UpdateLayeredWindow(
            cursor.window,
            null_mut(),
            null(),
            &size,
            surface.dc,
            &POINT::default(),
            0,
            &blend,
            ULW_ALPHA,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}

fn draw(owner: HWND, parent: HWND, cursor: &mut Cursor, point: Point, visual: Visual) -> Result<(), String> {
    if !(point.width.is_finite() && point.height.is_finite() && point.width > 0.0 && point.height > 0.0) {
        return Err("网页视口尺寸无效".into());
    }
    let _dpi = DpiGuard::enter();
    // SAFETY: owner is the top-level window and parent is the WebView2 container HWND.
    unsafe {
        let mut rect = RECT::default();
        if GetClientRect(parent, &mut rect) == 0 || rect.right <= 0 || rect.bottom <= 0 {
            return Err("网页视口不可测量".into());
        }
        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(parent, &mut origin) == 0 {
            return Err("无法换算网页屏幕坐标".into());
        }
        if cursor.window.is_null() {
            cursor.window = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                windows_sys::w!("STATIC"),
                null(),
                WS_POPUP,
                0,
                0,
                1,
                1,
                owner,
                null_mut(),
                null_mut(),
                null(),
            );
            if cursor.window.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
        let scale = (GetDpiForWindow(parent) as f64 / 96.0).clamp(1.0, 4.0);
        let clamped_x = point.x.clamp(0.0, point.width);
        let clamped_y = point.y.clamp(0.0, point.height);
        let screen_x = origin.x + (clamped_x * rect.right as f64 / point.width - HOTSPOT * scale).round() as i32;
        let screen_y = origin.y + (clamped_y * rect.bottom as f64 / point.height - HOTSPOT * scale).round() as i32;
        paint(cursor, scale, visual)?;
        if SetWindowPos(
            cursor.window,
            HWND_TOP,
            screen_x,
            screen_y,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        cursor.last = point;
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
async fn frame(view: &tauri::Webview, permit: &Permit, point: Point, visual: Visual, t: f64, seq: u64, curved: bool, busy: bool) -> Result<bool, String> {
    let (tx, rx) = oneshot::channel();
    let label = view.label().to_owned();
    let permit = permit.clone();
    view.with_webview(move |platform| {
        if tx.is_closed() || permit.check().is_err() { return; }
        let mut hwnd = windows::Win32::Foundation::HWND::default();
        if let Err(e) = unsafe { platform.controller().ParentWindow(&mut hwnd) } {
            let _ = tx.send(Err(e.to_string()));
            return;
        }
        let parent = hwnd.0;
        let owner = unsafe { GetAncestor(parent, GA_ROOT) };
        let result = CURSORS.with(|all| {
            let mut all = all.borrow_mut();
            if owner.is_null()
                || unsafe { IsWindowVisible(parent) == 0 || IsWindowVisible(owner) == 0 || IsIconic(owner) != 0 }
            {
                all.remove(&label);
                HAS_CURSORS.store(!all.is_empty(), Ordering::Release);
                return Ok(false);
            }
            if all.get(&label).is_some_and(|c| c.parent != parent || c.owner != owner) {
                all.remove(&label);
                HAS_CURSORS.store(!all.is_empty(), Ordering::Release);
            }
            let c = all.entry(label).or_insert_with(|| Cursor {
                owner,
                parent,
                window: null_mut(),
                surface: None,
                last_visual: None,
                sequence: seq,
                last: Point { x: point.width * 0.5, y: point.height * 0.5, ..point },
                busy,
            });
            HAS_CURSORS.store(true, Ordering::Release);
            c.sequence = seq;
            c.busy = busy;
            let next = if curved { c.last.arc_to(point, t) } else { c.last.between(point, t) };
            draw(owner, parent, c, next, visual)?;
            Ok(true)
        });
        let _ = tx.send(result);
    }).map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "指针显示已取消".to_owned())?
}

pub(super) async fn show(view: &tauri::Webview, permit: &Permit, point: Point, visual: Visual, glide: bool) -> Result<bool, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let seq = NEXT.fetch_add(1, Ordering::Relaxed);
    let steps = if glide && !point.reduced { 16 } else { 1 };
    for i in 1..=steps {
        permit.check()?;
        let progress = i as f64 / steps as f64;
        // easeOutCubic step interpolation
        let eased = 1.0 - (1.0 - progress).powi(3);
        let t = if i == steps { 1.0 } else { (eased / (1.0 - eased + 1.0)).clamp(0.08, 0.65) };
        let step_visual = if i == steps { visual } else { Visual::Move };
        let still_busy = i != steps || matches!(visual, Visual::Pressed);
        if !frame(view, permit, point, step_visual, t, seq, glide, still_busy).await? { return Ok(false); }
        if i != steps { tokio::time::sleep(Duration::from_millis(14)).await; }
    }
    // For press visual, play a brief expanding ripple ring asynchronously without blocking input.
    if matches!(visual, Visual::Pressed) && !point.reduced {
        let view_r = view.clone();
        let permit_r = permit.clone();
        tauri::async_runtime::spawn(async move {
            for step in 1..=8 {
                if permit_r.check().is_err() { break; }
                let p = step as f64 / 8.0;
                if frame(&view_r, &permit_r, point, Visual::Ripple(p), 1.0, seq, false, true).await.is_err() { break; }
                tokio::time::sleep(Duration::from_millis(26)).await;
            }
            if permit_r.check().is_ok() {
                let _ = frame(&view_r, &permit_r, point, Visual::Move, 1.0, seq, false, false).await;
            }
        });
    }
    // After resting idle for 1.8s, soften to the persistent Idle look instead of hiding.
    // The cursor is destroyed automatically by retain()/hide() when paused, ended, switched, or minimized.
    let view_idle = view.clone();
    let permit_idle = permit.clone();
    let label = view.label().to_owned();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1800)).await;
        if permit_idle.check().is_err() { return; }
        let _ = view_idle.run_on_main_thread(move || CURSORS.with(|all| {
            let mut all = all.borrow_mut();
            if let Some(c) = all.get_mut(&label).filter(|c| c.sequence == seq) {
                c.busy = false;
                let last = c.last;
                let (owner, parent) = (c.owner, c.parent);
                let _ = draw(owner, parent, c, last, Visual::Idle);
            }
        }));
    });
    Ok(true)
}
