use tauri::{
    menu::MenuBuilder, window::Color, Emitter, LogicalSize, Manager, PhysicalPosition,
    WebviewUrl, WebviewWindowBuilder,
};

const BOT_WINDOW_LABEL: &str = "bot-float";
const BOT_VISIBILITY_EVENT: &str = "codev:bot-float-visibility";
const BOT_ACTION_EVENT: &str = "codev:bot-float-action";
const OPEN_BOT_SETTINGS_EVENT: &str = "codev:open-bot-settings";

const ORB_LOGICAL_W: f64 = 44.0;
const ORB_LOGICAL_H: f64 = 44.0;
const EXPANDED_LOGICAL_W: f64 = 760.0;
const EXPANDED_LOGICAL_H: f64 = 620.0;
const EDGE_MARGIN_LOGICAL: f64 = 24.0;

fn apply_transparent_frameless(window: &tauri::WebviewWindow, expanded: bool) {
    let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));
    let _ = window.set_shadow(expanded);
    #[cfg(target_os = "windows")]
    {
        use std::mem::size_of_val;
        use windows_sys::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
        };
        if let Ok(hwnd) = window.hwnd() {
            let corner = if expanded {
                DWMWCP_ROUND
            } else {
                DWMWCP_DONOTROUND
            };
            // SAFETY: hwnd belongs to this live WebView window and corner stays alive for the call.
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0,
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    &corner as *const _ as _,
                    size_of_val(&corner) as u32,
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

/// 从悬浮球或外部入口唤起主窗口并打开「无限进化 → Bot 管家」设置。
#[tauri::command]
pub async fn open_bot_settings_in_main(app: tauri::AppHandle) -> Result<(), String> {
    show_main_and_emit_settings(&app);
    Ok(())
}

/// 打开独立桌面置顶 Bot 悬浮球窗口（不绑定 `.parent(&main)`，主窗口隐藏至托盘后仍独立存活）。
#[tauri::command]
pub async fn open_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        apply_transparent_frameless(&window, false);
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        let _ = window.set_focus();
        emit_visibility(&app, true);
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(
        &app,
        BOT_WINDOW_LABEL,
        WebviewUrl::App("bot.html".into()),
    )
    .title("Codev Bot")
    .inner_size(ORB_LOGICAL_W, ORB_LOGICAL_H)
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
        let w = (ORB_LOGICAL_W * scale).round() as i32;
        let h = (ORB_LOGICAL_H * scale).round() as i32;
        let margin = (EDGE_MARGIN_LOGICAL * scale).round() as i32;
        let x = work.position.x + work.size.width as i32 - w - margin;
        let y = work.position.y + work.size.height as i32 - h - margin;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }

    let handle_for_event = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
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

/// 在桌面悬浮球上弹出原生系统右键菜单（避免 44×44 小窗口内菜单裁切并完全替代浏览器菜单）。
#[tauri::command]
pub async fn popup_bot_orb_menu(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    expanded: bool,
) -> Result<(), String> {
    let mut builder = MenuBuilder::new(&app);
    builder = if expanded {
        builder.text("bot-orb:collapse", "收起为悬浮球")
    } else {
        builder.text("bot-orb:expand", "打开 Bot 工作台")
    };
    let menu = builder
        .text("bot-orb:dock_main", "收回主窗口")
        .separator()
        .text("bot-orb:open_settings", "Bot 管家设置…")
        .text("bot-orb:hide_orb", "隐藏悬浮球")
        .separator()
        .text("bot-orb:close_float", "关闭桌面悬浮窗")
        .build()
        .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())?;
    Ok(())
}

/// 单窗变形：收起态 44×44 悬浮球 ↔ 展开态 760×620 Bot 工作台，锚定右下角防跳动。
#[tauri::command]
pub async fn set_bot_float_expanded(app: tauri::AppHandle, expanded: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) else {
        return Ok(());
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let current_pos = window.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let current_size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(
        (ORB_LOGICAL_W * scale).round() as u32,
        (ORB_LOGICAL_H * scale).round() as u32,
    ));
    let anchor_right = current_pos.x + current_size.width as i32;
    let anchor_bottom = current_pos.y + current_size.height as i32;

    let (target_w_logical, target_h_logical) = if expanded {
        (EXPANDED_LOGICAL_W, EXPANDED_LOGICAL_H)
    } else {
        (ORB_LOGICAL_W, ORB_LOGICAL_H)
    };
    let target_w_phys = (target_w_logical * scale).round() as i32;
    let target_h_phys = (target_h_logical * scale).round() as i32;
    let (next_x, next_y) = clamp_to_monitor_work_area(
        &window,
        target_w_phys,
        target_h_phys,
        anchor_right,
        anchor_bottom,
    );

    let _ = window.set_resizable(expanded);
    let _ = window.set_size(LogicalSize::new(target_w_logical, target_h_logical));
    let _ = window.set_position(PhysicalPosition::new(next_x, next_y));
    apply_transparent_frameless(&window, expanded);
    let _ = window.set_always_on_top(true);
    if expanded {
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn close_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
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
