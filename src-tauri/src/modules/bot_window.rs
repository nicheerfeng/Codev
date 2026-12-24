use tauri::{LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

const BOT_WINDOW_LABEL: &str = "bot-float";
const ORB_LOGICAL_W: f64 = 76.0;
const ORB_LOGICAL_H: f64 = 76.0;
const EXPANDED_LOGICAL_W: f64 = 760.0;
const EXPANDED_LOGICAL_H: f64 = 620.0;
const EDGE_MARGIN_LOGICAL: f64 = 24.0;

fn clamp_to_monitor_work_area(
    window: &tauri::WebviewWindow,
    target_w_phys: i32,
    target_h_phys: i32,
    anchor_right_phys: i32,
    anchor_bottom_phys: i32,
) -> (i32, i32) {
    let mut x = anchor_right_phys - target_w_phys;
    let mut y = anchor_bottom_phys - target_h_phys;
    if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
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

/// 打开独立桌面置顶 Bot 悬浮球窗口（不绑定 `.parent(&main)`，主窗口隐藏至托盘后仍独立存活）。
#[tauri::command]
pub async fn open_bot_float_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(BOT_WINDOW_LABEL) {
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        let _ = window.set_focus();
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
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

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

    let _ = window.set_always_on_top(true);
    let _ = window.show();
    Ok(())
}

/// 单窗变形：收起态 76×76 悬浮球 ↔ 展开态 760×620 Bot 工作台，锚定右下角防跳动。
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
