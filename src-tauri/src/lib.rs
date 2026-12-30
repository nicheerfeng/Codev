pub mod modules;
mod window_activation;
use window_activation::show_main_window;
#[cfg(target_os = "windows")]
mod window_material;

use modules::{agent_host, app_db, fs, github, history, pty, updater, voice, web, workspace};
use std::collections::HashMap;
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder};
#[cfg(target_os = "windows")]
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, COREWEBVIEW2_WEB_ERROR_STATUS,
    },
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler,
};
#[cfg(target_os = "windows")]
use windows::core::{Interface, BOOL, PWSTR};

const HTML_PREVIEW_BRIDGE: &str = include_str!("html_preview_bridge.js");

/// 应用内 WebView 允许继续加载的地址，其余 http(s) 交给系统浏览器。
#[cfg(any(target_os = "windows", test))]
fn is_app_webview_url(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    const APP_PREFIXES: &[&str] = &[
        "https://tauri.localhost",
        "http://tauri.localhost",
        "tauri://",
        "https://asset.localhost",
        "http://asset.localhost",
        "asset://",
        "https://ipc.localhost",
        "http://ipc.localhost",
        "ipc://",
        "about:",
        "data:",
        "blob:",
        "file:",
    ];
    if APP_PREFIXES.iter().any(|prefix| lower.starts_with(prefix)) {
        return true;
    }
    lower.starts_with("http://localhost")
        || lower.starts_with("https://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("https://[::1]")
}

#[cfg(any(target_os = "windows", test))]
fn is_external_browser_url(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    (lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:"))
        && !is_app_webview_url(uri)
}

#[cfg(target_os = "windows")]
fn open_external_browser(uri: &str) {
    if let Err(error) = tauri_plugin_opener::open_url(uri, None::<&str>) {
        log::warn!("[Codev] failed to open external url {uri}: {error}");
    }
}

/// unstable 下主 WebView 按比例跟随窗口。无边框窗口最小化时客户区不是 0×0，
/// 而是约 160×28 的系统图标尺寸，低于左右栏最小宽度后会被当成真实折叠。
/// 已最小化，或尺寸小于窗口最小限制时不同步主 WebView。
/// 从任务栏点回来后若仍停在图标尺寸，原生侧直接拉回默认大小。
#[cfg(target_os = "windows")]
fn main_window_below_min_size(
    window: &tauri::WebviewWindow<tauri::Wry>,
    size: tauri::PhysicalSize<u32>,
) -> bool {
    let scale = window.scale_factor().unwrap_or(1.0);
    let min_width = (420.0 * scale).round() as u32;
    let min_height = (280.0 * scale).round() as u32;
    size.width < min_width || size.height < min_height
}

#[cfg(target_os = "windows")]
fn restore_collapsed_main_window(
    window: &tauri::WebviewWindow<tauri::Wry>,
    size: tauri::PhysicalSize<u32>,
    unminimize: bool,
) -> bool {
    if !main_window_below_min_size(window, size) {
        return false;
    }
    static RESTORING: AtomicBool = AtomicBool::new(false);
    if RESTORING.swap(true, Ordering::SeqCst) {
        return false;
    }
    log::warn!(
        "[Codev] restore collapsed main window from {}x{} to 800x600",
        size.width,
        size.height
    );
    if unminimize {
        let _ = window.unminimize();
    }
    let restored = match window.set_size(tauri::LogicalSize::new(800.0, 600.0)) {
        Ok(()) => {
            let _ = window.show();
            true
        }
        Err(error) => {
            log::warn!("[Codev] restore main window size failed: {error}");
            false
        }
    };
    RESTORING.store(false, Ordering::SeqCst);
    restored
}

#[cfg(target_os = "windows")]
fn keep_main_webview_on_minimize(
    app: &tauri::AppHandle,
    main: &tauri::WebviewWindow<tauri::Wry>,
) {
    let Some(webview) = app.get_webview(main.label()) else {
        return;
    };
    if let Err(error) = webview.set_auto_resize(false) {
        log::warn!("[Codev] disable main webview auto resize failed: {error}");
        return;
    }
    if let Ok(size) = main.inner_size() {
        let _ = restore_collapsed_main_window(main, size, true);
    }
    let window = main.clone();
    let last_width = std::sync::atomic::AtomicU32::new(0);
    let last_height = std::sync::atomic::AtomicU32::new(0);
    let last_scale = std::sync::atomic::AtomicU64::new(0);
    if let Ok(size) = main.inner_size() {
        last_width.store(size.width, Ordering::Relaxed);
        last_height.store(size.height, Ordering::Relaxed);
    }
    if let Ok(scale) = main.scale_factor() {
        last_scale.store(scale.to_bits(), Ordering::Relaxed);
    }
    main.on_window_event(move |event| {
        let record_geometry = |size: tauri::PhysicalSize<u32>, scale: f64| {
            last_width.store(size.width, Ordering::Relaxed);
            last_height.store(size.height, Ordering::Relaxed);
            last_scale.store(scale.to_bits(), Ordering::Relaxed);
        };
        let geometry_changed = |size: tauri::PhysicalSize<u32>, scale: f64| -> bool {
            last_width.load(Ordering::Relaxed) != size.width
                || last_height.load(Ordering::Relaxed) != size.height
                || last_scale.load(Ordering::Relaxed) != scale.to_bits()
        };
        let restore_web_children = |emit_event: bool| {
            let app_handle = window.app_handle();
            app_handle
                .state::<web::WebChildState>()
                .restore_visible_children(app_handle);
            if emit_event {
                let _ = app_handle.emit_to("main", "codev:main-window-restored", ());
            }
        };
        match event {
            tauri::WindowEvent::Resized(size) => {
                let minimized = window.is_minimized().unwrap_or(false);
                let too_small = main_window_below_min_size(&window, *size);
                log::info!(
                    "[Codev] main webview resize {}x{} scale={:.2} minimized={minimized} skip={}",
                    size.width,
                    size.height,
                    window.scale_factor().unwrap_or(1.0),
                    minimized || too_small
                );
                if minimized {
                    #[cfg(windows)]
                    modules::browser::pointer::hide_all(window.app_handle());
                    for (child_label, child_webview) in window.app_handle().webviews() {
                        if child_label.starts_with("web-child-") {
                            let _ = child_webview.hide();
                        }
                    }
                    return;
                }
                if too_small {
                    let _ = restore_collapsed_main_window(&window, *size, false);
                    return;
                }
                record_geometry(*size, window.scale_factor().unwrap_or(1.0));
                let _ = webview.set_bounds(tauri::Rect {
                    position: tauri::PhysicalPosition::new(0, 0).into(),
                    size: (*size).into(),
                });
                restore_web_children(true);
            }
            tauri::WindowEvent::ScaleFactorChanged {
                scale_factor,
                new_inner_size,
                ..
            } => {
                let minimized = window.is_minimized().unwrap_or(false);
                let too_small = main_window_below_min_size(&window, *new_inner_size);
                log::info!(
                    "[Codev] main webview scale changed {}x{} scale={:.2} minimized={minimized} skip={}",
                    new_inner_size.width,
                    new_inner_size.height,
                    scale_factor,
                    minimized || too_small
                );
                if minimized || too_small {
                    return;
                }
                record_geometry(*new_inner_size, *scale_factor);
                let _ = webview.set_bounds(tauri::Rect {
                    position: tauri::PhysicalPosition::new(0, 0).into(),
                    size: (*new_inner_size).into(),
                });
                restore_web_children(true);
            }
            tauri::WindowEvent::Moved(_) => {
                #[cfg(windows)]
                modules::browser::pointer::hide_all(window.app_handle());
                if window.is_minimized().unwrap_or(false) {
                    return;
                }
                if let Ok(size) = window.inner_size() {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    if !geometry_changed(size, scale) || main_window_below_min_size(&window, size) {
                        return;
                    }
                    record_geometry(size, scale);
                    let _ = webview.set_bounds(tauri::Rect {
                        position: tauri::PhysicalPosition::new(0, 0).into(),
                        size: size.into(),
                    });
                    restore_web_children(false);
                }
            }
            tauri::WindowEvent::Focused(true) => {
                if window.is_minimized().unwrap_or(false) {
                    return;
                }
                if let Ok(size) = window.inner_size() {
                    if !restore_collapsed_main_window(&window, size, false) {
                        record_geometry(size, window.scale_factor().unwrap_or(1.0));
                        let _ = webview.set_bounds(tauri::Rect {
                            position: tauri::PhysicalPosition::new(0, 0).into(),
                            size: size.into(),
                        });
                        restore_web_children(true);
                    }
                }
            }
            tauri::WindowEvent::Destroyed => {
                let app_handle = window.app_handle();
                for label in [
                    "settings",
                    AGENT_SETTINGS_WINDOW_LABEL,
                    AGENT_USAGE_WINDOW_LABEL,
                    BOT_WORKSPACE_WINDOW_LABEL,
                ] {
                    if let Some(sub) = app_handle.get_webview_window(label) {
                        let _ = sub.close();
                    }
                }
            }
            _ => {}
        }
    });
}

/// 关闭 WebView2 原生菜单与浏览器快捷键，覆盖阅读器和所有 iframe。
#[cfg(target_os = "windows")]
fn disable_browser_accelerator_keys(
    window: &tauri::WebviewWindow<tauri::Wry>,
) -> Result<(), String> {
    window
        .with_webview(|webview| {
            let result = (|| -> Result<(), String> {
                let core_webview = unsafe {
                    webview
                        .controller()
                        .CoreWebView2()
                        .map_err(|error| error.to_string())?
                };
                let settings =
                    unsafe { core_webview.Settings().map_err(|error| error.to_string())? };
                unsafe {
                    settings
                        .SetAreDefaultContextMenusEnabled(false)
                        .map_err(|error| error.to_string())?
                };
                let settings3 = settings
                    .cast::<ICoreWebView2Settings3>()
                    .map_err(|error| error.to_string())?;
                unsafe {
                    settings3
                        .SetAreBrowserAcceleratorKeysEnabled(false)
                        .map_err(|error| error.to_string())?
                };
                Ok(())
            })();
            if let Err(error) = result {
                log::warn!("[Codev] browser accelerator keys unchanged: {error}");
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WebFrameNavFailedPayload {
    url: String,
    error_status: i32,
}

#[cfg(target_os = "windows")]
fn is_trackable_iframe_url(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return false;
    }
    const SHELL_PREFIXES: &[&str] = &[
        "https://tauri.localhost",
        "http://tauri.localhost",
        "https://asset.localhost",
        "http://asset.localhost",
        "https://ipc.localhost",
        "http://ipc.localhost",
        "http://localhost:1420",
        "http://127.0.0.1:1420",
    ];
    !SHELL_PREFIXES.iter().any(|prefix| lower.starts_with(prefix))
}

/// 拦住 PDF/iframe 把顶层 WebView 导航成外部网页，改为系统浏览器打开；
/// 同时监听外部 iframe 二次跳转失败，通知前端引导用户切换独立窗口。
#[cfg(target_os = "windows")]
fn guard_webview_navigation(window: &tauri::WebviewWindow<tauri::Wry>) -> Result<(), String> {
    let app_handle = window.app_handle().clone();
    window
        .with_webview(move |webview| {
            let result = (|| -> Result<(), String> {
                let core_webview = unsafe {
                    webview
                        .controller()
                        .CoreWebView2()
                        .map_err(|error| error.to_string())?
                };
                let mut token = 0_i64;
                let pending_frames: Arc<Mutex<HashMap<u64, String>>> =
                    Arc::new(Mutex::new(HashMap::new()));
                let pending_start = Arc::clone(&pending_frames);
                let pending_done = Arc::clone(&pending_frames);
                let app_for_frame = app_handle.clone();
                unsafe {
                    core_webview
                        .add_NavigationStarting(
                            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                                let Some(args) = args else {
                                    return Ok(());
                                };
                                let uri = {
                                    let mut uri = PWSTR::null();
                                    args.Uri(&mut uri)?;
                                    take_pwstr(uri)
                                };
                                if is_external_browser_url(&uri) {
                                    args.SetCancel(true)?;
                                    open_external_browser(&uri);
                                }
                                Ok(())
                            })),
                            &mut token,
                        )
                        .map_err(|error| error.to_string())?;
                    core_webview
                        .add_NewWindowRequested(
                            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                                let Some(args) = args else {
                                    return Ok(());
                                };
                                let uri = {
                                    let mut uri = PWSTR::null();
                                    args.Uri(&mut uri)?;
                                    take_pwstr(uri)
                                };
                                if is_external_browser_url(&uri) {
                                    args.SetHandled(true)?;
                                    open_external_browser(&uri);
                                }
                                Ok(())
                            })),
                            &mut token,
                        )
                        .map_err(|error| error.to_string())?;
                    core_webview
                        .add_FrameNavigationStarting(
                            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                                let Some(args) = args else {
                                    return Ok(());
                                };
                                let uri = {
                                    let mut uri = PWSTR::null();
                                    args.Uri(&mut uri)?;
                                    take_pwstr(uri)
                                };
                                if !is_trackable_iframe_url(&uri) {
                                    return Ok(());
                                }
                                let mut nav_id = 0_u64;
                                args.NavigationId(&mut nav_id)?;
                                if let Ok(mut map) = pending_start.lock() {
                                    if map.len() > 256 {
                                        map.clear();
                                    }
                                    map.insert(nav_id, uri);
                                }
                                Ok(())
                            })),
                            &mut token,
                        )
                        .map_err(|error| error.to_string())?;
                    core_webview
                        .add_FrameNavigationCompleted(
                            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                                let Some(args) = args else {
                                    return Ok(());
                                };
                                let mut nav_id = 0_u64;
                                args.NavigationId(&mut nav_id)?;
                                let failed_uri = pending_done
                                    .lock()
                                    .ok()
                                    .and_then(|mut map| map.remove(&nav_id));
                                let mut is_success = BOOL(1);
                                args.IsSuccess(&mut is_success)?;
                                if !is_success.as_bool() {
                                    if let Some(url) = failed_uri {
                                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                                        let _ = args.WebErrorStatus(&mut status);
                                        let _ = app_for_frame.emit_to(
                                            "main",
                                            "codev:web-frame-nav-failed",
                                            WebFrameNavFailedPayload {
                                                url,
                                                error_status: status.0,
                                            },
                                        );
                                    }
                                }
                                Ok(())
                            })),
                            &mut token,
                        )
                        .map_err(|error| error.to_string())?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                log::warn!("[Codev] webview navigation guard unchanged: {error}");
            }
        })
        .map_err(|error| error.to_string())
}

/// Drained on first read so HMR / re-mounts can't replay the launch dir.
#[derive(Default)]
struct LaunchDir(Mutex<Option<String>>);

/// Drained on first read so HMR / re-mounts can't replay the launch files.
#[derive(Default)]
struct LaunchFiles(Mutex<Vec<String>>);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenTargetPayload {
    dir: Option<String>,
    files: Vec<String>,
}

#[derive(Default)]
struct PendingOpenTargets(Mutex<Vec<OpenTargetPayload>>);

#[tauri::command]
fn get_launch_dir(state: State<'_, LaunchDir>) -> Option<String> {
    state.0.lock().expect("LaunchDir mutex poisoned").take()
}

#[tauri::command]
fn get_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().expect("LaunchFiles mutex poisoned"))
}

/// 取出单实例转发期间暂存的外部打开请求。
#[tauri::command]
fn get_pending_open_targets(state: State<'_, PendingOpenTargets>) -> Vec<OpenTargetPayload> {
    std::mem::take(&mut *state.0.lock().expect("PendingOpenTargets mutex poisoned"))
}

enum LaunchEntry {
    Dir(PathBuf),
    File(PathBuf),
}

#[derive(Default, Debug, PartialEq)]
struct LaunchTarget {
    dir: Option<String>,
    files: Vec<String>,
}

/// First dir arg (else the first file's parent) becomes the workspace; every
/// file arg is opened. Kept free of fs/env access so it stays unit-testable.
fn resolve_launch_target(entries: Vec<LaunchEntry>) -> LaunchTarget {
    let mut dir = None;
    let mut files = Vec::new();
    for entry in entries {
        match entry {
            LaunchEntry::Dir(path) => {
                if dir.is_none() {
                    dir = Some(fs::to_canon(&path));
                }
            }
            LaunchEntry::File(path) => {
                if dir.is_none() {
                    dir = path.parent().map(fs::to_canon);
                }
                files.push(fs::to_canon(&path));
            }
        }
    }
    LaunchTarget { dir, files }
}

/// 将一组外部启动参数解析为目录和文件目标。
fn parse_launch_target_args<I>(args: I) -> LaunchTarget
where
    I: IntoIterator<Item = String>,
{
    let entries = args
        .into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .filter_map(|arg| std::fs::canonicalize(arg).ok())
        .filter_map(|path| {
            let meta = std::fs::metadata(&path).ok()?;
            Some(if meta.is_dir() {
                LaunchEntry::Dir(path)
            } else {
                LaunchEntry::File(path)
            })
        })
        .collect();
    resolve_launch_target(entries)
}

/// 解析当前进程首次启动时收到的外部路径。
fn parse_launch_target() -> LaunchTarget {
    parse_launch_target_args(std::env::args().skip(1))
}

/// 将外部打开请求交给已有主窗口，避免资源管理器重复创建实例。
fn queue_open_target(app: &tauri::AppHandle, target: LaunchTarget) {
    if target.dir.is_none() && target.files.is_empty() {
        return;
    }
    let payload = OpenTargetPayload {
        dir: target.dir,
        files: target.files,
    };
    if let Some(state) = app.try_state::<PendingOpenTargets>() {
        state
            .0
            .lock()
            .expect("PendingOpenTargets mutex poisoned")
            .push(payload);
    }
    show_main_window(app);
    let _ = app.emit("codev:open-target", ());
}

pub(crate) fn shutdown_app_states(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<agent_host::AgentHostState>() {
        state.shutdown();
    }
    if let Some(state) = app.try_state::<fs::watch::FsWatchState>() {
        state.shutdown();
    }
}

fn quit_app(app: &tauri::AppHandle) {
    shutdown_app_states(app);
    app.exit(0);
}

fn install_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let menu = MenuBuilder::new(app)
        .text("show", "显示主窗口")
        .text("toggle_bot", "显示 / 隐藏 Bot 悬浮")
        .separator()
        .text("quit", "退出")
        .build()?;
    let mut builder = TrayIconBuilder::with_id("codev-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Codev")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "toggle_bot" => {
                let _ = app.emit_to("main", "codev:bot-tray-toggle", ());
            }
            "quit" => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Apply material only to the invoking application window.
#[tauri::command]
fn set_window_material(
    window: tauri::WebviewWindow,
    glass: bool,
    dark: bool,
    follow_system: Option<bool>,
) -> Result<bool, String> {
    let follow_system = follow_system.unwrap_or(false);
    #[cfg(target_os = "windows")]
    {
        window_material::apply(&window, glass, dark, follow_system)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, glass, dark, follow_system);
        Ok(false)
    }
}

const AGENT_SETTINGS_WINDOW_LABEL: &str = "agent-settings";
const AGENT_SETTINGS_PANEL_EVENT: &str = "codev:agent-settings-panel";
const AGENT_USAGE_WINDOW_LABEL: &str = "agent-usage";
const BOT_WORKSPACE_WINDOW_LABEL: &str = "bot-workspace";

struct AuxiliaryWindowSpec<'a> {
    label: &'a str,
    title: &'a str,
    url: String,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
}

/// Compute the centered top-left physical position for an auxiliary window over the main window.
/// Falls back to `None` when sizes are unavailable so the caller can fall back to `window.center()`.
fn compute_auxiliary_center_position(
    main_pos: (i32, i32),
    main_size: (u32, u32),
    aux_size: (u32, u32),
) -> Option<(i32, i32)> {
    if main_size.0 == 0 || main_size.1 == 0 || aux_size.0 == 0 || aux_size.1 == 0 {
        return None;
    }
    let dx = ((main_size.0 as i64) - (aux_size.0 as i64)) / 2;
    let dy = ((main_size.1 as i64) - (aux_size.1 as i64)) / 2;
    let x = (main_pos.0 as i64).saturating_add(dx).clamp(i32::MIN as i64, i32::MAX as i64) as i32;
    let y = (main_pos.1 as i64).saturating_add(dy).clamp(i32::MIN as i64, i32::MAX as i64) as i32;
    Some((x, y))
}

fn center_auxiliary_window_over_main(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    if let Some(main) = app.get_webview_window("main") {
        if let (Ok(main_pos), Ok(main_size), Ok(aux_size)) = (
            main.outer_position(),
            main.outer_size(),
            window.outer_size(),
        ) {
            if let Some((x, y)) = compute_auxiliary_center_position(
                (main_pos.x, main_pos.y),
                (main_size.width, main_size.height),
                (aux_size.width, aux_size.height),
            ) {
                let _ = window.set_position(PhysicalPosition::new(x, y));
                return;
            }
        }
    }
    let _ = window.center();
}

/// 统一打开平级独立辅助窗口（支持自由拖出主窗口、透明玻璃材质、零首帧灰闪与最新点击置顶）。
fn open_auxiliary_window(
    app: &tauri::AppHandle,
    spec: AuxiliaryWindowSpec<'_>,
) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window(spec.label) {
        let was_visible = window.is_visible().unwrap_or(false);
        let _ = window.unminimize();
        if !was_visible {
            center_auxiliary_window_over_main(app, &window);
        }
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(false);
    }

    let builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.url.into()))
        .title(spec.title)
        .inner_size(spec.width, spec.height)
        .min_inner_size(spec.min_width, spec.min_height)
        .resizable(true)
        .visible(false);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    // Both custom-chrome windows support the same native glass material.
    #[cfg(target_os = "linux")]
    let builder = builder.decorations(false).transparent(true);

    #[cfg(target_os = "windows")]
    let builder = builder.decorations(false).transparent(true);

    let window = builder.build().map_err(|e| e.to_string())?;
    // Tauri's unstable child-webview path skips the Windows resize handler.
    #[cfg(target_os = "windows")]
    {
        window.set_resizable(true).map_err(|e| e.to_string())?;
        // Pre-apply the active glass material while still hidden so first-frame show never flashes gray.
        window_material::apply_cached(&window);
    }

    // Some Linux compositors (GNOME/Mutter with CSD-by-default) ignore the
    // builder-time decorations flag — re-assert it after realize.
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_decorations(false);
    }

    center_auxiliary_window_over_main(app, &window);

    Ok(true)
}

/// 打开并居中单页面设置窗口（普通平级顶层窗口：最新点击者自然置顶，不压住主窗口右键弹窗/模态框）。
#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    open_auxiliary_window(
        &app,
        AuxiliaryWindowSpec {
            label: "settings",
            title: "Settings",
            url: "settings.html".to_string(),
            width: 760.0,
            height: 620.0,
            min_width: 680.0,
            min_height: 500.0,
        },
    )?;
    Ok(())
}

fn sanitize_agent_settings_panel(panel: Option<&str>) -> String {
    match panel.map(str::trim).filter(|p| {
        !p.is_empty()
            && p.len() <= 32
            && p.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b':')
    }) {
        Some(valid) => valid.to_string(),
        None => "pi".to_string(),
    }
}

/// 打开独立的 Agent 设置透明玻璃窗口（普通平级顶层窗口：最新点击者自然置顶，支持拖出主窗口）。
pub(crate) async fn open_agent_settings_window_impl(
    app: &tauri::AppHandle,
    panel: Option<&str>,
) -> Result<(), String> {
    let panel_id = sanitize_agent_settings_panel(panel);
    let created = open_auxiliary_window(
        app,
        AuxiliaryWindowSpec {
            label: AGENT_SETTINGS_WINDOW_LABEL,
            title: "Agent Settings",
            url: format!("settings.html?view=agent&panel={panel_id}"),
            width: 980.0,
            height: 680.0,
            min_width: 760.0,
            min_height: 520.0,
        },
    )?;
    if !created {
        let _ = app.emit_to(
            AGENT_SETTINGS_WINDOW_LABEL,
            AGENT_SETTINGS_PANEL_EVENT,
            &panel_id,
        );
    }
    Ok(())
}

#[tauri::command]
async fn open_agent_settings_window(
    app: tauri::AppHandle,
    panel: Option<String>,
) -> Result<(), String> {
    open_agent_settings_window_impl(&app, panel.as_deref()).await
}

/// 打开独立的 Agent 用量统计窗口（与设置窗口同构，支持自由拖拽与玻璃/主题适配）。
#[tauri::command]
async fn open_agent_usage_window(app: tauri::AppHandle) -> Result<(), String> {
    open_auxiliary_window(
        &app,
        AuxiliaryWindowSpec {
            label: AGENT_USAGE_WINDOW_LABEL,
            title: "Usage Statistics",
            url: "settings.html?view=usage".to_string(),
            width: 1040.0,
            height: 720.0,
            min_width: 760.0,
            min_height: 540.0,
        },
    )?;
    Ok(())
}

/// 打开独立的 Bot 管家工作台窗口（与设置窗口同构，支持自由拖拽与玻璃/主题适配）。
#[tauri::command]
async fn open_bot_workspace_window(app: tauri::AppHandle) -> Result<(), String> {
    open_auxiliary_window(
        &app,
        AuxiliaryWindowSpec {
            label: BOT_WORKSPACE_WINDOW_LABEL,
            title: "Bot Workspace",
            url: "settings.html?view=bot".to_string(),
            width: 860.0,
            height: 640.0,
            min_width: 680.0,
            min_height: 500.0,
        },
    )?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch = parse_launch_target();
    let context = tauri::generate_context!();
    #[cfg(target_os = "windows")]
    if launch.dir.is_some() || !launch.files.is_empty() {
        window_activation::allow_existing_instance_foreground(&context.config().identifier);
    }
    let cli_dir = launch.dir.clone();
    workspace::init_launch_cwd(cli_dir.as_deref());

    let builder = tauri::Builder::default().plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("html-preview")
            .js_init_script_on_all_frames(HTML_PREVIEW_BRIDGE)
            .build(),
    );
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        let target = parse_launch_target_args(argv.into_iter().skip(1));
        queue_open_target(app, target);
    }));
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_os::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                // 开发与审核窗口只输出到终端，避免默认 LogDir 在权限受限目录初始化失败。
                .targets([tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                )])
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(move |_app| {
            updater::cleanup_startup_artifacts();
            if let Ok(dir) = _app.path().app_data_dir() {
                let _ = _app.state::<app_db::AppDbState>().init_dir(&dir);
            }
            if let Err(error) = install_tray(_app.handle()) {
                log::warn!("[Codev] tray icon unavailable: {error}");
            }
            if let Some(_main) = _app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                {
                    // Reinstall native resize borders after the child webview is created.
                    _main.set_resizable(true)?;
                    let _ = disable_browser_accelerator_keys(&_main);
                    let _ = guard_webview_navigation(&_main);
                    keep_main_webview_on_minimize(_app.handle(), &_main);
                }
            }
            Ok(())
        })
        .manage(fs::watch::FsWatchState::default())
        .manage(fs::search::SearchState::default())
        .manage(fs::properties::PropertiesScanState::default())
        .manage(fs::transfer::TransferState::default())
        .manage(history::HistoryState::default())
        .manage(app_db::AppDbState::default())
        .manage(agent_host::AgentHostState::default())
        .manage(modules::bot_window::BotFloatState::default())
        .manage(updater::UpdaterState::default())
        .manage(voice::VoiceState::default())
        .manage(modules::browser::BrowserWindows::default())
        .manage(web::WebChildState::default())
        .manage(fs::grep::ContentSearchState::default())
        .manage(PendingOpenTargets::default())
        .manage({
            let registry = workspace::WorkspaceRegistry::default();
            workspace::bootstrap_registry(&registry);
            if let Some(ref launch_dir) = cli_dir {
                let _ = registry.authorize(launch_dir);
            }
            registry
        })
        .manage(LaunchDir(Mutex::new(cli_dir)))
        .manage(LaunchFiles(Mutex::new(launch.files)))
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_all,
            pty::pty_has_foreground_process,
            pty::pty_has_foreground_job,
            fs::tree::fs_read_dir,
            fs::clipboard::fs_get_file_clipboard,
            fs::file::fs_read_file,
            fs::file::fs_read_asset_bytes,
            fs::file::fs_read_text_line_previews,
            fs::file::fs_read_full_text_lines,
            fs::file::fs_find_text,
            fs::file::fs_replace_text,
            fs::parquet::fs_read_parquet_metadata,
            fs::parquet::fs_read_parquet_window,
            fs::parquet::fs_read_parquet_row_detail,
            fs::parquet::fs_read_parquet_full_rows,
            fs::parquet::fs_find_parquet,
            fs::file::fs_allow_asset,
            fs::file::fs_write_file,
            fs::file::fs_stat,
            fs::properties::fs_properties_inspect,
            fs::properties::fs_properties_scan_start,
            fs::properties::fs_properties_scan_cancel,
            fs::mutate::fs_create_file,
            fs::mutate::fs_create_dir,
            fs::mutate::fs_rename,
            fs::mutate::fs_delete,
            fs::transfer::fs_transfer_execute,
            fs::transfer::fs_transfer_cancel,
            fs::transfer::fs_transfer_undo,
            fs::watch::fs_watch_add,
            fs::watch::fs_watch_remove,
            fs::search::fs_search_query,
            fs::search::fs_search_cancel,
            fs::grep::fs_grep_interactive,
            workspace::wsl_list_distros,
            workspace::wsl_home,
            workspace::workspace_authorize,
            workspace::workspace_current_dir,
            get_launch_dir,
            get_launch_files,
            get_pending_open_targets,
            open_settings_window,
            open_agent_settings_window,
            open_agent_usage_window,
            open_bot_workspace_window,
            modules::bot_window::is_bot_float_open,
            modules::bot_window::open_bot_float_window,
            modules::bot_window::open_bot_settings_in_main,
            modules::bot_window::popup_bot_orb_menu,
            modules::bot_window::set_bot_float_expanded,
            modules::bot_window::set_bot_float_orb_size,
            modules::bot_window::show_bot_overlay,
            modules::bot_window::hide_bot_overlay,
            modules::bot_window::get_bot_overlay_data,
            modules::bot_window::open_bot_from_overlay,
            modules::bot_window::set_bot_float_always_on_top,
            modules::bot_window::sync_bot_orb_status,
            modules::bot_window::get_bot_orb_status,
            modules::bot_window::reset_bot_float_position,
            modules::bot_window::hide_bot_float_window,
            modules::bot_window::close_bot_float_window,
            modules::bot_window::focus_main_window_from_bot,
            modules::bot_window::open_file_in_main_from_bot,
            modules::bot_window::focus_session_in_main_from_bot,
            modules::bot_skins::bot_appearances_dir,
            modules::bot_skins::bot_appearances_list,
            modules::bot_skins::bot_appearance_import_image,
            modules::bot_skins::bot_appearance_import_pet_dir,
            modules::bot_skins::bot_appearance_delete,
            set_window_material,
            history::history_list,
            app_db::app_db_notepad_load,
            app_db::app_db_notepad_save,
            app_db::app_db_ui_load_all,
            app_db::app_db_ui_set,
            app_db::app_db_inspect_overview,
            app_db::app_db_inspect_table,
            app_db::app_db_inspect_sql,
            agent_host::agent_host_bootstrap,
            agent_host::codev_install_stamp,
            voice::voice_config_list,
            voice::voice_config_read_secret,
            voice::voice_config_read_gemini_secret,
            voice::voice_config_save,
            voice::voice_asr_start,
            voice::voice_tts_start,
            github::github_latest_release,
            updater::updater_get_state,
            updater::updater_check,
            updater::updater_download,
            updater::updater_cancel_download,
            updater::updater_install_and_restart,
            web::web_probe_url,
            modules::browser::browser_excerpt,
            modules::browser::browser_tasks,
            modules::browser::browser_control,
            modules::browser::browser_tab_ready,
            web::web_child_sync,
            web::web_child_navigate,
            web::web_child_reload,
            web::web_child_history,
            web::web_child_close,
            web::web_child_prune,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, event| {
            match event {
                // macOS delivers "Open With" files here, not as argv (cold and
                // warm start, several at once). Seed the drain-once state and
                // emit; canonicalize so the /tmp -> /private/tmp symlink can't
                // defeat openFileTab's path dedupe against a CLI launch.
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Opened { urls } => {
                    let entries = urls
                        .iter()
                        .filter_map(|u| u.to_file_path().ok())
                        .filter_map(|p| std::fs::canonicalize(p).ok())
                        .filter_map(|p| {
                            if p.is_dir() {
                                Some(LaunchEntry::Dir(p))
                            } else if p.is_file() {
                                Some(LaunchEntry::File(p))
                            } else {
                                None
                            }
                        })
                        .collect();
                    let target = resolve_launch_target(entries);
                    queue_open_target(_app, target);
                }
                tauri::RunEvent::Exit => {
                    shutdown_app_states(_app);
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod launch_target_tests {
    use super::{
        is_app_webview_url, is_external_browser_url, resolve_launch_target, LaunchEntry,
        LaunchTarget,
    };
    use std::path::PathBuf;

    #[test]
    fn keeps_codev_and_asset_urls_inside_the_app() {
        for uri in [
            "https://tauri.localhost/",
            "https://tauri.localhost/index.html",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/src/main.tsx",
            "https://asset.localhost/D:/a.pdf",
            "http://asset.localhost/C:/tmp/file.pdf",
            "asset://localhost/D:/a.pdf",
            "about:blank",
            "data:application/pdf,test",
        ] {
            assert!(is_app_webview_url(uri), "{uri}");
            assert!(!is_external_browser_url(uri), "{uri}");
        }
    }

    #[test]
    fn sends_pdf_reference_links_to_the_system_browser() {
        for uri in [
            "https://pubmed.ncbi.nlm.nih.gov/123/",
            "http://www.example.com/paper",
            "mailto:a@b.com",
        ] {
            assert!(!is_app_webview_url(uri), "{uri}");
            assert!(is_external_browser_url(uri), "{uri}");
        }
    }

    #[test]
    fn leaves_builtin_pdf_viewer_internal_pages_alone() {
        for uri in [
            "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html",
            "edge://pdf/viewer",
        ] {
            assert!(!is_external_browser_url(uri), "{uri}");
        }
    }

    #[test]
    fn no_entries_resolves_to_empty() {
        assert_eq!(resolve_launch_target(vec![]), LaunchTarget::default());
    }

    #[test]
    fn dir_arg_sets_workspace_and_opens_nothing() {
        let out = resolve_launch_target(vec![LaunchEntry::Dir(PathBuf::from("/home/u/proj"))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert!(out.files.is_empty());
    }

    #[test]
    fn file_arg_opens_file_and_uses_parent_as_workspace() {
        let out = resolve_launch_target(vec![LaunchEntry::File(PathBuf::from(
            "/home/u/proj/main.rs",
        ))]);
        assert_eq!(out.dir.as_deref(), Some("/home/u/proj"));
        assert_eq!(out.files, vec!["/home/u/proj/main.rs".to_string()]);
    }

    #[test]
    fn multiple_files_all_open_and_first_parent_wins() {
        let out = resolve_launch_target(vec![
            LaunchEntry::File(PathBuf::from("/a/one.txt")),
            LaunchEntry::File(PathBuf::from("/b/two.txt")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/a"));
        assert_eq!(
            out.files,
            vec!["/a/one.txt".to_string(), "/b/two.txt".to_string()]
        );
    }

    #[test]
    fn explicit_dir_takes_precedence_over_file_parent() {
        let out = resolve_launch_target(vec![
            LaunchEntry::Dir(PathBuf::from("/workspace")),
            LaunchEntry::File(PathBuf::from("/other/x.rs")),
        ]);
        assert_eq!(out.dir.as_deref(), Some("/workspace"));
        assert_eq!(out.files, vec!["/other/x.rs".to_string()]);
    }
}

#[cfg(test)]
mod auxiliary_window_tests {
    use super::compute_auxiliary_center_position;

    #[test]
    fn centers_over_main_window_including_secondary_monitor_offsets() {
        // Main window on a secondary monitor at (-1920, 100), size 1200x800; aux 760x620
        assert_eq!(
            compute_auxiliary_center_position((-1920, 100), (1200, 800), (760, 620)),
            Some((-1700, 190))
        );
    }

    #[test]
    fn centers_when_auxiliary_window_is_larger_than_main() {
        assert_eq!(
            compute_auxiliary_center_position((200, 150), (600, 500), (800, 700)),
            Some((100, 50))
        );
    }

    #[test]
    fn returns_none_when_window_dimensions_are_zero() {
        assert_eq!(
            compute_auxiliary_center_position((100, 100), (0, 800), (760, 620)),
            None
        );
        assert_eq!(
            compute_auxiliary_center_position((100, 100), (1200, 800), (0, 620)),
            None
        );
    }
}
