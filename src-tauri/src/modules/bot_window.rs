use std::sync::Mutex;
use tauri::{
    menu::MenuBuilder, window::Color, Emitter, LogicalSize, Manager, PhysicalPosition,
    WebviewUrl, WebviewWindowBuilder,
};

const BOT_WINDOW_LABEL: &str = "bot-float";
const BOT_VISIBILITY_EVENT: &str = "codev:bot-float-visibility";
const BOT_ACTION_EVENT: &str = "codev:bot-float-action";
const OPEN_BOT_SETTINGS_EVENT: &str = "codev:open-bot-settings";

const DEFAULT_ORB_BOX_LOGICAL: f64 = 44.0;
const EXPANDED_LOGICAL_W: f64 = 760.0;
const EXPANDED_LOGICAL_H: f64 = 620.0;
const EDGE_MARGIN_LOGICAL: f64 = 24.0;

pub struct BotFloatState {
    pub orb_box_logical: Mutex<f64>,
    pub expanded: Mutex<bool>,
}

impl Default for BotFloatState {
    fn default() -> Self {
        Self {
            orb_box_logical: Mutex::new(DEFAULT_ORB_BOX_LOGICAL),
            expanded: Mutex::new(false),
        }
    }
}

fn clamp_orb_box(orb_px: f64) -> f64 {
    if !orb_px.is_finite() {
        return DEFAULT_ORB_BOX_LOGICAL;
    }
    (orb_px + 14.0).clamp(44.0, 96.0)
}

fn current_orb_box(app: &tauri::AppHandle) -> f64 {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.orb_box_logical.lock().ok().map(|v| *v))
        .unwrap_or(DEFAULT_ORB_BOX_LOGICAL)
}

fn is_expanded(app: &tauri::AppHandle) -> bool {
    app.try_state::<BotFloatState>()
        .and_then(|s| s.expanded.lock().ok().map(|v| *v))
        .unwrap_or(false)
}

fn set_expanded_flag(app: &tauri::AppHandle, expanded: bool) {
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.expanded.lock() {
            *guard = expanded;
        }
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
        let min_x = work.position.x + 8;
        let min_y = work.position.y + 8;
        let max_x = work.position.x + work.size.width as i32 - target_w_phys - 8;
        let max_y = work.position.y + work.size.height as i32 - target_h_phys - 8;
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
    let _ = window.set_always_on_top(true);
}

fn emit_visibility(app: &tauri::AppHandle, open: bool) {
    let _ = app.emit(BOT_VISIBILITY_EVENT, open);
}

fn show_main_and_emit_settings(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    let _ = app.emit_to("main", OPEN_BOT_SETTINGS_EVENT, ());
}

/// 查询独立桌面悬浮窗当前是否存在，用于主窗口严格单球互斥。
#[tauri::command]
pub fn is_bot_float_open(app: tauri::AppHandle) -> bool {
    app.get_webview_window(BOT_WINDOW_LABEL).is_some()
}

/// 从悬浮入口唤起主窗口并打开「无限进化 → Bot 管家」设置。
#[tauri::command]
pub async fn open_bot_settings_in_main(app: tauri::AppHandle) -> Result<(), String> {
    show_main_and_emit_settings(&app);
    Ok(())
}

/// 打开独立桌面置顶 Bot 悬浮窗（不绑定 `.parent(&main)`，主窗口隐藏至托盘后仍独立存活）。
#[tauri::command]
pub async fn open_bot_float_window(
    app: tauri::AppHandle,
    orb_px: Option<f64>,
) -> Result<(), String> {
    let box_size = match orb_px {
        Some(px) => {
            let clamped = clamp_orb_box(px);
            if let Some(state) = app.try_state::<BotFloatState>() {
                if let Ok(mut guard) = state.orb_box_logical.lock() {
                    *guard = clamped;
                }
            }
            clamped
        }
        None => current_orb_box(&app),
    };

    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        if !is_expanded(&app) {
            resize_anchored_bottom_right(&window, box_size, box_size, false);
        } else {
            apply_transparent_frameless(&window, true);
        }
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        let _ = window.set_focus();
        emit_visibility(&app, true);
        return Ok(());
    }

    set_expanded_flag(&app, false);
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
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

    apply_transparent_frameless(&window, false);

    if let Ok(Some(monitor)) = window.primary_monitor() {
        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        let w = (box_size * scale).round() as i32;
        let h = (box_size * scale).round() as i32;
        let margin = (EDGE_MARGIN_LOGICAL * scale).round() as i32;
        let x = work.position.x + work.size.width as i32 - w - margin;
        let y = work.position.y + work.size.height as i32 - h - margin;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }

    let handle_for_event = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            set_expanded_flag(&handle_for_event, false);
            emit_visibility(&handle_for_event, false);
        }
    });

    let handle_for_menu = app.clone();
    window.on_menu_event(move |_win, event| {
        let id = event.id().as_ref();
        match id {
            "bot-orb:expand" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "expand");
            }
            "bot-orb:collapse" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "collapse");
            }
            "bot-orb:dock_main" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "dock_main");
            }
            "bot-orb:open_settings" => {
                show_main_and_emit_settings(&handle_for_menu);
            }
            "bot-orb:hide_orb" => {
                let _ = handle_for_menu.emit_to(BOT_WINDOW_LABEL, BOT_ACTION_EVENT, "hide_orb");
            }
            "bot-orb:close_float" => {
                if let Some(w) = handle_for_menu.get_webview_window(BOT_WINDOW_LABEL) {
                    let _ = w.close();
                }
            }
            _ => {}
        }
    });

    let _ = window.set_always_on_top(true);
    let _ = window.show();
    emit_visibility(&app, true);
    Ok(())
}

/// 动态更新收起态悬浮窗尺寸，适配极简图标（44×44）与图片/桌宠精灵（最高 96×96）。
#[tauri::command]
pub async fn set_bot_float_orb_size(app: tauri::AppHandle, orb_px: f64) -> Result<(), String> {
    let clamped = clamp_orb_box(orb_px);
    if let Some(state) = app.try_state::<BotFloatState>() {
        if let Ok(mut guard) = state.orb_box_logical.lock() {
            *guard = clamped;
        }
    }
    if !is_expanded(&app) {
        if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
            resize_anchored_bottom_right(&window, clamped, clamped, false);
        }
    }
    Ok(())
}

/// 在桌面悬浮入口上弹出原生系统右键菜单（避免小窗口裁切并完全替代浏览器菜单）。
#[tauri::command]
pub async fn popup_bot_orb_menu(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    expanded: bool,
) -> Result<(), String> {
    let mut builder = MenuBuilder::new(&app);
    builder = if expanded {
        builder.text("bot-orb:collapse", "收起为悬浮入口")
    } else {
        builder.text("bot-orb:expand", "打开 Bot 工作台")
    };
    let menu = builder
        .text("bot-orb:dock_main", "收回主窗口")
        .separator()
        .text("bot-orb:open_settings", "Bot 管家设置…")
        .text("bot-orb:hide_orb", "隐藏悬浮入口")
        .separator()
        .text("bot-orb:close_float", "关闭桌面悬浮窗")
        .build()
        .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())?;
    Ok(())
}

/// 单窗变形：收起态紧凑透明悬浮 ↔ 展开态 760×620 Bot 工作台，锚定右下角防跳动。
#[tauri::command]
pub async fn set_bot_float_expanded(
    app: tauri::AppHandle,
    expanded: bool,
    orb_px: Option<f64>,
) -> Result<(), String> {
    if let Some(px) = orb_px {
        let clamped = clamp_orb_box(px);
        if let Some(state) = app.try_state::<BotFloatState>() {
            if let Ok(mut guard) = state.orb_box_logical.lock() {
                *guard = clamped;
            }
        }
    }
    set_expanded_flag(&app, expanded);
    let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) else {
        return Ok(());
    };
    let (target_w_logical, target_h_logical) = if expanded {
        (EXPANDED_LOGICAL_W, EXPANDED_LOGICAL_H)
    } else {
        let box_size = current_orb_box(&app);
        (box_size, box_size)
    };
    resize_anchored_bottom_right(&window, target_w_logical, target_h_logical, expanded);
    if expanded {
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn close_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
    set_expanded_flag(&app, false);
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        window.close().map_err(|e| e.to_string())?;
    }
    emit_visibility(&app, false);
    Ok(())
}

#[tauri::command]
pub async fn focus_main_window_from_bot(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    Ok(())
}
