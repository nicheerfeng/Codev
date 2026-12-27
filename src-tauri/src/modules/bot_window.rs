use crate::window_activation::show_main_window;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    menu::{CheckMenuItem, MenuBuilder},
    window::Color, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl,
    WebviewWindowBuilder,
};

const BOT_WINDOW_LABEL: &str = "bot-float";
const BOT_OVERLAY_LABEL: &str = "bot-overlay";
const BOT_VISIBILITY_EVENT: &str = "codev:bot-float-visibility";
const BOT_ACTION_EVENT: &str = "codev:bot-float-action";
const BOT_MOVED_EVENT: &str = "codev:bot-float-moved";
const BOT_ORB_STATUS_EVENT: &str = "codev:bot-orb-status";
const BOT_OVERLAY_DATA_EVENT: &str = "codev:bot-overlay-data";
const BOT_OPEN_FILE_EVENT: &str = "codev:bot-open-file";
const BOT_JUMP_SESSION_EVENT: &str = "codev:bot-jump-session";
const OPEN_BOT_SETTINGS_EVENT: &str = "codev:open-bot-settings";

const DEFAULT_ORB_BOX_LOGICAL: f64 = 54.0;
const OVERLAY_LOGICAL_W: f64 = 252.0;
const OVERLAY_LOGICAL_H: f64 = 84.0;
/// Negative gap offsets the 12px transparent margin inside `orb_box` so the overlay sits ~4px from the orb.
const OVERLAY_GAP_LOGICAL: f64 = -8.0;
const EXPANDED_LOGICAL_W: f64 = 760.0;
const EXPANDED_LOGICAL_H: f64 = 620.0;
const EDGE_MARGIN_LOGICAL: f64 = 24.0;
const MONITOR_EDGE_PAD_PHYS: i32 = 8;
/// Brief grace window right after expanding so initial focus transitions on Windows do not
/// immediately collapse the newly opened workspace.
const EXPAND_BLUR_GRACE: Duration = Duration::from_millis(350);

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotOrbStatusPayload {
    pub mood: String,
    pub needs_you_count: u32,
    pub unread_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chief_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_text: Option<String>,
}

impl Default for BotOrbStatusPayload {
    fn default() -> Self {
        Self {
            mood: "idle".to_string(),
            needs_you_count: 0,
            unread_count: 0,
            chief_name: None,
            preview_id: None,
            preview_title: None,
            preview_text: None,
        }
    }
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotOverlayPayload {
    pub kind: String,
    pub title: String,
    pub text: String,
    pub mood: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
    pub placed_below: bool,
}

fn normalize_orb_mood(mood: &str) -> String {
    match mood {
        "working" => "working".to_string(),
        "alert" => "alert".to_string(),
        _ => "idle".to_string(),
    }
}

struct BotFloatInner {
    orb_box_logical: f64,
    expanded: bool,
    expanded_at: Option<Instant>,
    /// User pin preference for the expanded workspace (default false; collapsed orb is always on top).
    always_on_top: bool,
    orb_status: BotOrbStatusPayload,
    overlay: Option<BotOverlayPayload>,
}

impl Default for BotFloatInner {
    fn default() -> Self {
        Self {
            orb_box_logical: DEFAULT_ORB_BOX_LOGICAL,
            expanded: false,
            expanded_at: None,
            always_on_top: false,
            orb_status: BotOrbStatusPayload::default(),
            overlay: None,
        }
    }
}

/// Effective OS-level always-on-top flag:
/// - Collapsed orb: always `true` so the floating orb never gets buried behind the main window.
/// - Expanded workspace: follows the user's pin toggle (`pinned`, default `false`).
fn effective_always_on_top(expanded: bool, pinned: bool) -> bool {
    if expanded {
        pinned
    } else {
        true
    }
}

/// Whether losing focus should auto-collapse the expanded workspace back to the floating orb.
fn should_auto_collapse_on_blur(
    expanded: bool,
    pinned: bool,
    expanded_at: Option<Instant>,
    now: Instant,
) -> bool {
    if !expanded || pinned {
        return false;
    }
    match expanded_at {
        Some(ts) => now.saturating_duration_since(ts) >= EXPAND_BLUR_GRACE,
        None => true,
    }
}

#[derive(Default)]
pub struct BotFloatState {
    inner: Mutex<BotFloatInner>,
}

fn clamp_orb_box(orb_px: f64) -> f64 {
    if !orb_px.is_finite() {
        return DEFAULT_ORB_BOX_LOGICAL;
    }
    (orb_px + 24.0).clamp(54.0, 108.0)
}

fn current_orb_box(app: &tauri::AppHandle) -> f64 {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().map(|v| v.orb_box_logical))
        .unwrap_or(DEFAULT_ORB_BOX_LOGICAL)
}

fn set_orb_box(app: &tauri::AppHandle, value: f64) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.orb_box_logical = value;
        }
    }
}

fn is_expanded(app: &tauri::AppHandle) -> bool {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().map(|v| v.expanded))
        .unwrap_or(false)
}

fn set_expanded_flag(app: &tauri::AppHandle, expanded: bool) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.expanded = expanded;
            guard.expanded_at = if expanded { Some(Instant::now()) } else { None };
        }
    }
}

fn compute_overlay_position(
    orb_pos: (i32, i32),
    orb_size: (i32, i32),
    overlay_size: (i32, i32),
    monitor_work: (i32, i32, i32, i32),
    gap_phys: i32,
) -> (i32, i32, bool) {
    let (ox, oy) = orb_pos;
    let (ow, oh) = orb_size;
    let (lw, lh) = overlay_size;
    let (mx, my, mw, mh) = monitor_work;
    let min_x = mx + MONITOR_EDGE_PAD_PHYS;
    let max_x = (mx + mw - lw - MONITOR_EDGE_PAD_PHYS).max(min_x);
    let min_y = my + MONITOR_EDGE_PAD_PHYS;
    let max_y = (my + mh - lh - MONITOR_EDGE_PAD_PHYS).max(min_y);

    // Center horizontally above the orb, clamped inside monitor work area.
    let x = (ox + ow / 2 - lw / 2).clamp(min_x, max_x);
    let above_y = oy - lh - gap_phys;
    if above_y >= min_y {
        (x, above_y, false)
    } else {
        let below_y = (oy + oh + gap_phys).clamp(min_y, max_y);
        (x, below_y, true)
    }
}

fn hide_overlay_internal(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.overlay = None;
        }
    }
    if let Some(overlay) = app.get_webview_window(BOT_OVERLAY_LABEL) {
        let _ = overlay.hide();
    }
}

fn close_overlay_internal(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.overlay = None;
        }
    }
    if let Some(overlay) = app.get_webview_window(BOT_OVERLAY_LABEL) {
        let _ = overlay.close();
    }
}

fn try_claim_blur_auto_collapse(app: &tauri::AppHandle) -> bool {
    let Some(state) = app.try_state::<BotFloatState>() else {
        return false;
    };
    let Ok(mut guard) = state.inner.lock() else {
        return false;
    };
    if should_auto_collapse_on_blur(
        guard.expanded,
        guard.always_on_top,
        guard.expanded_at,
        Instant::now(),
    ) {
        guard.expanded = false;
        guard.expanded_at = None;
        true
    } else {
        false
    }
}

fn current_always_on_top(app: &tauri::AppHandle) -> bool {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().map(|v| v.always_on_top))
        .unwrap_or(false)
}

fn set_always_on_top_flag(app: &tauri::AppHandle, value: bool) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.always_on_top = value;
        }
    }
}

fn resolve_saved_position_in_monitors(
    saved: Option<(i32, i32)>,
    box_size_logical: f64,
    monitors: &[(i32, i32, u32, u32, f64)],
    primary: Option<(i32, i32, u32, u32, f64)>,
) -> Option<(i32, i32)> {
    if let Some((sx, sy)) = saved {
        for &(mx, my, mw, mh, scale) in monitors {
            let w = (box_size_logical * scale).round() as i32;
            let h = (box_size_logical * scale).round() as i32;
            let cx = sx.saturating_add(w / 2);
            let cy = sy.saturating_add(h / 2);
            let right = mx.saturating_add(mw as i32);
            let bottom = my.saturating_add(mh as i32);
            if cx >= mx && cx < right && cy >= my && cy < bottom {
                let min_x = mx.saturating_add(MONITOR_EDGE_PAD_PHYS);
                let min_y = my.saturating_add(MONITOR_EDGE_PAD_PHYS);
                let max_x = right.saturating_sub(w).saturating_sub(MONITOR_EDGE_PAD_PHYS);
                let max_y = bottom.saturating_sub(h).saturating_sub(MONITOR_EDGE_PAD_PHYS);
                let clamped_x = if max_x >= min_x { sx.clamp(min_x, max_x) } else { min_x };
                let clamped_y = if max_y >= min_y { sy.clamp(min_y, max_y) } else { min_y };
                return Some((clamped_x, clamped_y));
            }
        }
    }
    primary.or_else(|| monitors.first().copied()).map(|(mx, my, mw, mh, scale)| {
        let w = (box_size_logical * scale).round() as i32;
        let h = (box_size_logical * scale).round() as i32;
        let margin = (EDGE_MARGIN_LOGICAL * scale).round() as i32;
        let x = mx.saturating_add(mw as i32).saturating_sub(w).saturating_sub(margin);
        let y = my.saturating_add(mh as i32).saturating_sub(h).saturating_sub(margin);
        (x, y)
    })
}

fn monitor_tuple(monitor: &tauri::Monitor) -> (i32, i32, u32, u32, f64) {
    let work = monitor.work_area();
    (
        work.position.x,
        work.position.y,
        work.size.width,
        work.size.height,
        monitor.scale_factor(),
    )
}

fn apply_always_on_top(window: &tauri::WebviewWindow, always_on_top: bool) -> Result<(), String> {
    window
        .set_always_on_top(always_on_top)
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOSIZE,
        };
        if let Ok(hwnd) = window.hwnd() {
            let insert_after = if always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            // SAFETY: hwnd belongs to this live WebView window and SetWindowPos is called with valid flags.
            unsafe {
                let _ = SetWindowPos(
                    hwnd.0,
                    insert_after,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
        }
    }
    Ok(())
}

fn show_window_respecting_focus(window: &tauri::WebviewWindow, focus: bool) {
    if focus {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    // Always route visibility through Tauri/tao so WindowFlags::VISIBLE stays
    // synchronized. When built with `.focused(false)`, tao uses SW_SHOWNOACTIVATE
    // on Windows automatically without stealing focus from main.
    if !window.is_visible().unwrap_or(false) {
        let _ = window.show();
    }
}

fn apply_transparent_frameless(window: &tauri::WebviewWindow, expanded: bool) {
    let _ = window.set_effects(None);
    let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
    let _ = window.set_shadow(expanded);
    #[cfg(target_os = "windows")]
    {
        use std::mem::size_of_val;
        use windows_sys::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
        };
        if let Ok(hwnd) = window.hwnd() {
            let corner = if expanded {
                DWMWCP_ROUND
            } else {
                DWMWCP_DONOTROUND
            };
            let border_color: u32 = if expanded {
                DWMWA_COLOR_DEFAULT
            } else {
                DWMWA_COLOR_NONE
            };
            // SAFETY: hwnd belongs to this live WebView window and stack locals stay alive for each synchronous call.
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    &corner as *const _ as _,
                    size_of_val(&corner) as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_BORDER_COLOR as u32,
                    &border_color as *const _ as _,
                    size_of_val(&border_color) as u32,
                );
            }
        }
    }
}

fn clamp_to_monitor_work_area(
    window: &tauri::WebviewWindow,
    target_w_phys: i32,
    target_h_phys: i32,
    anchor_right_phys: i32,
    anchor_bottom_phys: i32,
) -> (i32, i32) {
    let mut x = anchor_right_phys - target_w_phys;
    let mut y = anchor_bottom_phys - target_h_phys;
    if let Ok(Some(monitor)) = window
        .current_monitor()
        .or_else(|_| window.primary_monitor())
    {
        let work = monitor.work_area();
        let min_x = work.position.x + MONITOR_EDGE_PAD_PHYS;
        let min_y = work.position.y + MONITOR_EDGE_PAD_PHYS;
        let max_x = work.position.x + work.size.width as i32 - target_w_phys - MONITOR_EDGE_PAD_PHYS;
        let max_y = work.position.y + work.size.height as i32 - target_h_phys - MONITOR_EDGE_PAD_PHYS;
        if max_x >= min_x {
            x = x.clamp(min_x, max_x);
        } else {
            x = min_x;
        }
        if max_y >= min_y {
            y = y.clamp(min_y, max_y);
        } else {
            y = min_y;
        }
    }
    (x, y)
}

fn resize_anchored_bottom_right(
    window: &tauri::WebviewWindow,
    target_w_logical: f64,
    target_h_logical: f64,
    expanded: bool,
    always_on_top: bool,
) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let current_pos = window.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let current_size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(
        (target_w_logical * scale).round() as u32,
        (target_h_logical * scale).round() as u32,
    ));
    let anchor_right = current_pos.x + current_size.width as i32;
    let anchor_bottom = current_pos.y + current_size.height as i32;
    let target_w_phys = (target_w_logical * scale).round() as i32;
    let target_h_phys = (target_h_logical * scale).round() as i32;
    let (next_x, next_y) = clamp_to_monitor_work_area(
        window,
        target_w_phys,
        target_h_phys,
        anchor_right,
        anchor_bottom,
    );
    let _ = window.set_resizable(expanded);
    let _ = window.set_size(LogicalSize::new(target_w_logical, target_h_logical));
    let _ = window.set_position(PhysicalPosition::new(next_x, next_y));
    apply_transparent_frameless(window, expanded);
    let _ = apply_always_on_top(window, always_on_top);
}

fn snap_to_primary_bottom_right(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) else {
        return;
    };
    let (target_w, target_h) = if is_expanded(app) {
        (EXPANDED_LOGICAL_W, EXPANDED_LOGICAL_H)
    } else {
        let size = current_orb_box(app);
        (size, size)
    };
    let primary = window.primary_monitor().ok().flatten().map(|m| monitor_tuple(&m));
    if let Some((mx, my, mw, mh, scale)) = primary {
        let w = (target_w * scale).round() as i32;
        let h = (target_h * scale).round() as i32;
        let margin = (EDGE_MARGIN_LOGICAL * scale).round() as i32;
        let x = mx.saturating_add(mw as i32).saturating_sub(w).saturating_sub(margin);
        let y = my.saturating_add(mh as i32).saturating_sub(h).saturating_sub(margin);
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

fn emit_visibility(app: &tauri::AppHandle, open: bool) {
    let _ = app.emit(BOT_VISIBILITY_EVENT, open);
}

fn show_main_and_emit_settings(app: &tauri::AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = crate::open_agent_settings_window_impl(&handle, Some("bot")).await {
            log::warn!("[bot-float] open_agent_settings_window fallback: {err}");
            crate::window_activation::show_main_window(&handle);
            let _ = handle.emit_to("main", OPEN_BOT_SETTINGS_EVENT, ());
        }
    });
}

/// 查询独立桌面悬浮窗当前是否存在。
#[tauri::command]
pub fn is_bot_float_open(app: tauri::AppHandle) -> bool {
    app.get_webview_window(BOT_WINDOW_LABEL).is_some()
}

/// 从悬浮入口唤起独立的 Agent 设置窗口并定位到「Bot 管家」面板。
#[tauri::command]
pub async fn open_bot_settings_in_main(app: tauri::AppHandle) -> Result<(), String> {
    crate::open_agent_settings_window_impl(&app, Some("bot")).await
}

/// 打开唯一桌面级透明 Bot 悬浮窗（不绑定 `.parent(&main)`，主窗口隐藏至托盘后仍独立存活）。
#[tauri::command]
pub async fn open_bot_float_window(
    app: tauri::AppHandle,
    orb_px: Option<f64>,
    always_on_top: Option<bool>,
    x: Option<i32>,
    y: Option<i32>,
    focus: Option<bool>,
) -> Result<(), String> {
    let box_size = match orb_px {
        Some(px) => {
            let clamped = clamp_orb_box(px);
            set_orb_box(&app, clamped);
            clamped
        }
        None => current_orb_box(&app),
    };
    if let Some(top) = always_on_top {
        set_always_on_top_flag(&app, top);
    }
    let is_pinned = current_always_on_top(&app);
    let should_focus = focus.unwrap_or(false);

    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        let expanded = is_expanded(&app);
        let effective_top = effective_always_on_top(expanded, is_pinned);
        if !expanded {
            resize_anchored_bottom_right(&window, box_size, box_size, false, effective_top);
        } else {
            apply_transparent_frameless(&window, true);
            let _ = apply_always_on_top(&window, effective_top);
        }
        show_window_respecting_focus(&window, should_focus);
        emit_visibility(&app, true);
        return Ok(());
    }

    set_expanded_flag(&app, false);
    let initial_top = effective_always_on_top(false, is_pinned);
    let window = WebviewWindowBuilder::new(
        &app,
        BOT_WINDOW_LABEL,
        WebviewUrl::App("bot.html".into()),
    )
    .title("Codev Bot")
    .inner_size(box_size, box_size)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(initial_top)
    .skip_taskbar(true)
    .focused(should_focus)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

    apply_transparent_frameless(&window, false);

    let monitors: Vec<_> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(monitor_tuple)
        .collect();
    let primary = window.primary_monitor().ok().flatten().map(|m| monitor_tuple(&m));
    if let Some((px, py)) = resolve_saved_position_in_monitors(x.zip(y), box_size, &monitors, primary) {
        let _ = window.set_position(PhysicalPosition::new(px, py));
    }

    let handle_for_event = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => {
            set_expanded_flag(&handle_for_event, false);
            close_overlay_internal(&handle_for_event);
            emit_visibility(&handle_for_event, false);
        }
        tauri::WindowEvent::Moved(pos) if !is_expanded(&handle_for_event) => {
            hide_overlay_internal(&handle_for_event);
            let _ = handle_for_event.emit_to(
                "main",
                BOT_MOVED_EVENT,
                serde_json::json!({ "x": pos.x, "y": pos.y }),
            );
        }
        tauri::WindowEvent::Focused(false) if try_claim_blur_auto_collapse(&handle_for_event) => {
            let _ = handle_for_event.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "collapse");
        }
        _ => {}
    });

    let handle_for_menu = app.clone();
    window.on_menu_event(move |_win, event| {
        let id = event.id().as_ref();
        match id {
            "bot-orb:island" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "island");
            }
            "bot-orb:expand" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "expand");
            }
            "bot-orb:collapse" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "collapse");
            }
            "bot-orb:focus_main" => {
                crate::window_activation::show_main_window(&handle_for_menu);
            }
            "bot-orb:toggle_top" => {
                let next = !current_always_on_top(&handle_for_menu);
                set_always_on_top_flag(&handle_for_menu, next);
                if let Some(w) = handle_for_menu.get_webview_window(BOT_WINDOW_LABEL) {
                    let effective_top = effective_always_on_top(is_expanded(&handle_for_menu), next);
                    let _ = apply_always_on_top(&w, effective_top);
                }
                let action = if next { "top_on" } else { "top_off" };
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, action);
                let _ = handle_for_menu.emit_to("main", BOT_ACTION_EVENT, action);
            }
            "bot-orb:reset_pos" => {
                snap_to_primary_bottom_right(&handle_for_menu);
                let _ = handle_for_menu.emit_to("main", BOT_ACTION_EVENT, "reset_pos");
            }
            "bot-orb:hide_orb" => {
                // Single owner: let `main` drive `orbVisible = false` -> `hide_bot_float_window`
                // so `bot-float` and `main` never race on storage writes or window teardown.
                let _ = handle_for_menu.emit_to("main", BOT_ACTION_EVENT, "hide_orb");
            }
            "bot-orb:open_settings" => {
                show_main_and_emit_settings(&handle_for_menu);
            }
            _ => {}
        }
    });

    let _ = apply_always_on_top(&window, initial_top);
    show_window_respecting_focus(&window, should_focus);
    emit_visibility(&app, true);
    Ok(())
}

/// 动态更新收起态悬浮窗尺寸，适配极简图标（44×44）与图片/桌宠精灵（最高 96×96）。
#[tauri::command]
pub async fn set_bot_float_orb_size(app: tauri::AppHandle, orb_px: f64) -> Result<(), String> {
    let clamped = clamp_orb_box(orb_px);
    set_orb_box(&app, clamped);
    if !is_expanded(&app) {
        if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
            let effective_top = effective_always_on_top(false, current_always_on_top(&app));
            resize_anchored_bottom_right(&window, clamped, clamped, false, effective_top);
        }
    }
    Ok(())
}

/// 在桌宠正上方显示独立轻量浮层窗（承载 hover 提示或消息气泡），桌宠主窗本身绝不 resize。
#[tauri::command]
pub async fn show_bot_overlay(
    app: tauri::AppHandle,
    kind: String,
    title: String,
    text: String,
    mood: String,
    status_text: Option<String>,
) -> Result<(), String> {
    if is_expanded(&app) {
        hide_overlay_internal(&app);
        return Ok(());
    }
    let Some(orb_win) = app.get_webview_window(BOT_WINDOW_LABEL) else {
        hide_overlay_internal(&app);
        return Ok(());
    };
    let scale = orb_win.scale_factor().unwrap_or(1.0);
    let orb_pos = orb_win.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let orb_size = orb_win.outer_size().unwrap_or(tauri::PhysicalSize::new(
        (current_orb_box(&app) * scale).round() as u32,
        (current_orb_box(&app) * scale).round() as u32,
    ));
    let work = orb_win
        .current_monitor()
        .or_else(|_| orb_win.primary_monitor())
        .ok()
        .flatten()
        .map(|m| {
            let w = m.work_area();
            (w.position.x, w.position.y, w.size.width as i32, w.size.height as i32)
        })
        .unwrap_or((0, 0, 1920, 1040));

    let overlay_w_phys = (OVERLAY_LOGICAL_W * scale).round() as i32;
    let overlay_h_phys = (OVERLAY_LOGICAL_H * scale).round() as i32;
    let gap_phys = (OVERLAY_GAP_LOGICAL * scale).round() as i32;
    let (ox, oy, placed_below) = compute_overlay_position(
        (orb_pos.x, orb_pos.y),
        (orb_size.width as i32, orb_size.height as i32),
        (overlay_w_phys, overlay_h_phys),
        work,
        gap_phys,
    );

    let overlay = match app.get_webview_window(BOT_OVERLAY_LABEL) {
        Some(win) => win,
        None => {
            let win = WebviewWindowBuilder::new(
                &app,
                BOT_OVERLAY_LABEL,
                WebviewUrl::App("bot.html".into()),
            )
            .title("Codev Bot Overlay")
            .inner_size(OVERLAY_LOGICAL_W, OVERLAY_LOGICAL_H)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?;
            apply_transparent_frameless(&win, false);
            win
        }
    };

    let normalized_kind = if kind == "toast" { "toast" } else { "hover" }.to_string();
    let click_through = normalized_kind == "hover";
    let _ = overlay.set_ignore_cursor_events(click_through);
    let _ = overlay.set_position(PhysicalPosition::new(ox, oy));
    let _ = apply_always_on_top(&overlay, true);

    let payload = BotOverlayPayload {
        kind: normalized_kind,
        title,
        text,
        mood: normalize_orb_mood(&mood),
        status_text,
        placed_below,
    };
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.overlay = Some(payload.clone());
        }
    }
    let _ = app.emit_to(BOT_OVERLAY_LABEL, BOT_OVERLAY_DATA_EVENT, payload);
    show_window_respecting_focus(&overlay, false);
    Ok(())
}

/// 隐藏独立轻量浮层窗（保留窗口实例避免下次冷启动闪烁）。
#[tauri::command]
pub async fn hide_bot_overlay(app: tauri::AppHandle) -> Result<(), String> {
    hide_overlay_internal(&app);
    Ok(())
}

/// 读取当前浮层内容，供 `bot-overlay` 首次挂载时初始化。
#[tauri::command]
pub fn get_bot_overlay_data(app: tauri::AppHandle) -> Option<BotOverlayPayload> {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().and_then(|v| v.overlay.clone()))
}

/// 从消息气泡浮层点击展开 Bot 工作台。
#[tauri::command]
pub async fn open_bot_from_overlay(app: tauri::AppHandle) -> Result<(), String> {
    hide_overlay_internal(&app);
    let _ = app.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "expand");
    Ok(())
}

/// 设置展开态 Bot 工作台是否始终置顶（收起态悬浮球始终置顶以防丢失）。
#[tauri::command]
pub async fn set_bot_float_always_on_top(
    app: tauri::AppHandle,
    always_on_top: bool,
) -> Result<(), String> {
    let changed = current_always_on_top(&app) != always_on_top;
    set_always_on_top_flag(&app, always_on_top);
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        let effective_top = effective_always_on_top(is_expanded(&app), always_on_top);
        apply_always_on_top(&window, effective_top)?;
    }
    if changed {
        let action = if always_on_top { "top_on" } else { "top_off" };
        let _ = app.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, action);
        let _ = app.emit_to("main", BOT_ACTION_EVENT, action);
    }
    Ok(())
}

/// 从主窗口推送精简的悬浮球状态标量与可选消息预览气泡，让收起态无需建立第二条 WS。
#[tauri::command]
pub async fn sync_bot_orb_status(
    app: tauri::AppHandle,
    mood: String,
    needs_you_count: u32,
    unread_count: Option<u32>,
    chief_name: Option<String>,
    preview_id: Option<String>,
    preview_title: Option<String>,
    preview_text: Option<String>,
) -> Result<(), String> {
    let payload = BotOrbStatusPayload {
        mood: normalize_orb_mood(&mood),
        needs_you_count,
        unread_count: unread_count.unwrap_or(needs_you_count),
        chief_name: chief_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        preview_id,
        preview_title,
        preview_text,
    };
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.orb_status = payload.clone();
        }
    }
    if app.get_webview_window(BOT_WINDOW_LABEL).is_some() {
        let _ = app.emit_to(BOT_WINDOW_LABEL, BOT_ORB_STATUS_EVENT, payload);
    }
    Ok(())
}

/// 读取最近一次主窗口推送的悬浮球状态标量，供收起态冷启动初始化。
#[tauri::command]
pub fn get_bot_orb_status(app: tauri::AppHandle) -> BotOrbStatusPayload {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().map(|v| v.orb_status.clone()))
        .unwrap_or_default()
}

/// 重置桌面悬浮窗位置到主显示器右下角工作区。
#[tauri::command]
pub async fn reset_bot_float_position(app: tauri::AppHandle) -> Result<(), String> {
    snap_to_primary_bottom_right(&app);
    Ok(())
}

/// 在桌面悬浮入口上弹出原生系统右键菜单（避免小窗口裁切并完全替代浏览器菜单）。
#[tauri::command]
pub async fn popup_bot_orb_menu(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    expanded: bool,
    always_on_top: Option<bool>,
) -> Result<(), String> {
    let is_top = always_on_top.unwrap_or_else(|| current_always_on_top(&app));
    let pending_count = app
        .try_state::<BotFloatState>()
        .and_then(|s| s.inner.lock().ok().map(|v| v.orb_status.needs_you_count))
        .unwrap_or(0);
    let mut builder = MenuBuilder::new(&app);
    builder = if expanded {
        builder.text("bot-orb:collapse", "收起为悬浮入口")
    } else {
        let island_label = if pending_count > 0 {
            format!("快速审批岛（{pending_count} 项待拍板）")
        } else {
            "打开快速审批岛".to_string()
        };
        builder
            .text("bot-orb:island", island_label)
            .text("bot-orb:expand", "打开 Bot 工作台")
    };
    let toggle_top_item = CheckMenuItem::with_id(
        &app,
        "bot-orb:toggle_top",
        "始终置顶",
        true,
        is_top,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let menu = builder
        .text("bot-orb:focus_main", "显示 Codev 主窗口")
        .separator()
        .item(&toggle_top_item)
        .text("bot-orb:reset_pos", "重置位置")
        .text("bot-orb:hide_orb", "移至顶栏")
        .separator()
        .text("bot-orb:open_settings", "Bot 管家设置…")
        .build()
        .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())?;
    Ok(())
}

/// 单窗变形：收起态紧凑透明悬浮 ↔ 轻审批岛（如 360×440）或展开态 760×620 Bot 工作台，锚定右下角防跳动。
#[tauri::command]
pub async fn set_bot_float_expanded(
    app: tauri::AppHandle,
    expanded: bool,
    orb_px: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    if expanded {
        hide_overlay_internal(&app);
    }
    if let Some(px) = orb_px {
        set_orb_box(&app, clamp_orb_box(px));
    }
    set_expanded_flag(&app, expanded);
    let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) else {
        return Ok(());
    };
    let (target_w_logical, target_h_logical) = if expanded {
        let w = width
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(280.0, 1200.0))
            .unwrap_or(EXPANDED_LOGICAL_W);
        let h = height
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(260.0, 960.0))
            .unwrap_or(EXPANDED_LOGICAL_H);
        (w, h)
    } else {
        let box_size = current_orb_box(&app);
        (box_size, box_size)
    };
    if !window.is_visible().unwrap_or(false) {
        let _ = window.show();
    }
    #[cfg(target_os = "windows")]
    if !expanded {
        let _ = crate::window_material::clear_for_transparent_orb(&window);
    }
    let effective_top = effective_always_on_top(expanded, current_always_on_top(&app));
    resize_anchored_bottom_right(
        &window,
        target_w_logical,
        target_h_logical,
        expanded,
        effective_top,
    );
    #[cfg(target_os = "windows")]
    if expanded {
        crate::window_material::apply_cached(&window);
    }
    if expanded {
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

/// 隐藏桌面悬浮窗（保留 WebView 实例与外观缓存，切回显示时瞬时恢复、零竞态）。
#[tauri::command]
pub async fn hide_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
    let was_expanded = is_expanded(&app);
    set_expanded_flag(&app, false);
    hide_overlay_internal(&app);
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        if was_expanded {
            let box_size = current_orb_box(&app);
            let effective_top = effective_always_on_top(false, current_always_on_top(&app));
            #[cfg(target_os = "windows")]
            {
                let _ = crate::window_material::clear_for_transparent_orb(&window);
            }
            resize_anchored_bottom_right(&window, box_size, box_size, false, effective_top);
            let _ = app.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "collapse");
        }
        window.hide().map_err(|e| e.to_string())?;
    }
    emit_visibility(&app, false);
    Ok(())
}

#[tauri::command]
pub async fn close_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
    set_expanded_flag(&app, false);
    close_overlay_internal(&app);
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        window.close().map_err(|e| e.to_string())?;
    }
    emit_visibility(&app, false);
    Ok(())
}

#[tauri::command]
pub async fn focus_main_window_from_bot(app: tauri::AppHandle) -> Result<(), String> {
    show_main_window(&app);
    Ok(())
}

/// 从悬浮窗打开 SOUL.md / MEMORY.md 等文件到主窗口编辑器。
#[tauri::command]
pub async fn open_file_in_main_from_bot(
    app: tauri::AppHandle,
    path: String,
) -> Result<(), String> {
    show_main_window(&app);
    let _ = app.emit_to("main", BOT_OPEN_FILE_EVENT, path);
    Ok(())
}

/// 从悬浮窗跳转到主窗口 Agent 中的指定线程。
#[tauri::command]
pub async fn focus_session_in_main_from_bot(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<(), String> {
    show_main_window(&app);
    let _ = app.emit_to("main", BOT_JUMP_SESSION_EVENT, session_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        clamp_orb_box, compute_overlay_position, effective_always_on_top,
        resolve_saved_position_in_monitors, should_auto_collapse_on_blur, BotFloatInner,
        EXPAND_BLUR_GRACE,
    };
    use std::time::{Duration, Instant};

    #[test]
    fn places_overlay_above_orb_and_flips_below_near_top_edge() {
        let work = (0, 0, 1920, 1040);
        // Normal center-ish orb -> overlay horizontally centered above orb.
        assert_eq!(
            compute_overlay_position((1000, 900), (64, 64), (252, 84), work, -8),
            (906, 824, false)
        );
        // Orb near top edge -> overlay flips below orb.
        assert_eq!(
            compute_overlay_position((1000, 20), (64, 64), (252, 84), work, -8),
            (906, 76, true)
        );
        // Orb near left edge -> overlay clamps inside left margin.
        assert_eq!(
            compute_overlay_position((10, 500), (64, 64), (252, 84), work, -8),
            (8, 424, false)
        );
    }

    #[test]
    fn defaults_to_not_always_on_top() {
        assert!(!BotFloatInner::default().always_on_top);
    }

    #[test]
    fn keeps_collapsed_orb_topmost_and_expanded_workspace_respecting_pin() {
        assert!(effective_always_on_top(false, false));
        assert!(effective_always_on_top(false, true));
        assert!(!effective_always_on_top(true, false));
        assert!(effective_always_on_top(true, true));
    }

    #[test]
    fn auto_collapses_unpinned_expanded_workspace_on_blur_after_grace_window() {
        let start = Instant::now();
        // Collapsed orb never auto-collapses.
        assert!(!should_auto_collapse_on_blur(false, false, None, start));
        // Pinned expanded workspace stays open on blur.
        assert!(!should_auto_collapse_on_blur(
            true,
            true,
            Some(start),
            start + EXPAND_BLUR_GRACE + Duration::from_millis(50)
        ));
        // Within grace window right after expanding -> ignored.
        assert!(!should_auto_collapse_on_blur(
            true,
            false,
            Some(start),
            start + Duration::from_millis(100)
        ));
        // Past grace window & unpinned -> auto-collapse to floating orb.
        assert!(should_auto_collapse_on_blur(
            true,
            false,
            Some(start),
            start + EXPAND_BLUR_GRACE
        ));
    }

    #[test]
    fn gives_orb_box_safe_shadow_margin() {
        assert_eq!(clamp_orb_box(30.0), 54.0);
        assert_eq!(clamp_orb_box(64.0), 88.0);
        assert_eq!(clamp_orb_box(120.0), 108.0);
        assert_eq!(clamp_orb_box(f64::NAN), 54.0);
    }

    #[test]
    fn keeps_valid_saved_position_on_secondary_monitor() {
        let primary = (0, 0, 1920, 1040, 1.0);
        let secondary = (1920, 0, 2560, 1400, 1.25);
        let pos = resolve_saved_position_in_monitors(
            Some((2400, 500)),
            44.0,
            &[primary, secondary],
            Some(primary),
        );
        assert_eq!(pos, Some((2400, 500)));
    }

    #[test]
    fn clamps_saved_position_near_monitor_edge() {
        let primary = (0, 0, 1920, 1040, 1.0);
        let pos = resolve_saved_position_in_monitors(
            Some((1890, 1010)),
            44.0,
            &[primary],
            Some(primary),
        );
        assert_eq!(pos, Some((1868, 988)));
    }

    #[test]
    fn falls_back_to_primary_bottom_right_when_monitor_unplugged() {
        let primary = (0, 0, 1920, 1040, 1.0);
        let pos = resolve_saved_position_in_monitors(
            Some((3200, 400)),
            44.0,
            &[primary],
            Some(primary),
        );
        assert_eq!(pos, Some((1852, 972)));
    }
}
