//! Shared Rust agent host: desktop and remote clients use the same service.
mod acp;
mod adapter;
mod admin_commands;
mod antigravity_history;
mod asset_inventory;
mod auth;
mod bridge;
mod commands;
mod coordinator;
mod history;
mod metadata;
mod native_pi;
mod native_history;
mod pi_settings;
mod pi_rust;
mod pi_rust_install;
mod providers;
pub mod protocol;
mod registry;
mod usage;
mod vcs_commands;
pub mod server;
#[cfg(test)]
mod tests;

use coordinator::Host;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::Manager;

pub struct HostService {
    pub host: Arc<Host>,
    pub port: u16,
}
#[derive(Default)]
pub struct AgentHostState {
    service: tokio::sync::OnceCell<HostService>,
}
impl AgentHostState {
    pub fn shutdown(&self) {
        if let Some(service) = self.service.get() {
            service.host.close_all();
        }
    }
}

#[tauri::command]
pub async fn agent_host_bootstrap(
    app: tauri::AppHandle,
    state: tauri::State<'_, AgentHostState>,
) -> Result<Value, String> {
    let service = state
        .service
        .get_or_try_init(|| async {
            let directory = app
                .path()
                .app_data_dir()
                .map_err(|e| e.to_string())?;
            let host = Host::open(directory, server::find_web_directory())?;
            host.start_background();
            let port = server::start_local(host.clone()).await?;
            Ok::<_, String>(HostService { host, port })
        })
        .await?;
    Ok(
        json!({"protocolVersion":protocol::PROTOCOL_VERSION,"endpoint":format!("ws://127.0.0.1:{}/v1/ws",service.port),"token":service.host.desktop_token,"serverId":service.host.id}),
    )
}

#[tauri::command]
pub async fn pi_rust_open_login(
    app: tauri::AppHandle,
    state: tauri::State<'_, AgentHostState>,
    terminals: tauri::State<'_, crate::modules::pty::PtyState>,
    cols: u16,
    rows: u16,
    on_data: tauri::ipc::Channel<tauri::ipc::Response>,
    on_exit: tauri::ipc::Channel<i32>,
) -> Result<u32, String> {
    use std::sync::atomic::Ordering;
    let host = &state.service.get().ok_or("请先连接本机代理主机")?.host;
    let _profile = host.pi_rust_profile.lock().await;
    if !cfg!(debug_assertions) { return Err("Pi Rust 登录入口等待审核开放".into()); }
    if host.pi_rust_login.load(Ordering::Acquire) { return Err("Pi Rust 登录终端已打开".into()); }
    if host.pi_rust_has_runtime() { return Err("请先断开运行中的 Pi Rust 会话再登录".into()); }
    let binary = pi_rust_install::resolve(&host.directory)?;
    let cwd = pi_rust_install::root(&host.directory).join("login");
    std::fs::create_dir_all(&cwd).map_err(|error| error.to_string())?;
    let profile = pi_rust_install::shared_profile()?;
    let mut command = portable_pty::CommandBuilder::new(binary);
    command.cwd(cwd);
    command.env_clear();
    command.args(pi_rust_install::FLAGS);
    command.arg("--no-session");
    for (key, value) in pi_rust_install::environment(&profile, None) {
        if let Some(value) = value { command.env(key, value); }
    }
    let active = host.pi_rust_login.clone();
    active.store(true, Ordering::Release);
    let on_finished = active.clone();
    let result = crate::modules::pty::open_fixed_terminal(app, &terminals, cols, rows, command, on_data, on_exit,
        Box::new(move || on_finished.store(false, Ordering::Release))).await;
    if result.is_err() { active.store(false, Ordering::Release); }
    result
}

#[tauri::command]
pub fn codev_install_stamp() -> Option<String> {
    dirs::data_local_dir()
        .map(|path| path.join("Codev/install-stamp"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}
