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
mod pi_models;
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
    _app: tauri::AppHandle,
    _state: tauri::State<'_, AgentHostState>,
    _terminals: tauri::State<'_, crate::modules::pty::PtyState>,
    _cols: u16,
    _rows: u16,
    _on_data: tauri::ipc::Channel<tauri::ipc::Response>,
    _on_exit: tauri::ipc::Channel<i32>,
) -> Result<u32, String> {
    Err("Pi Rust 登录入口已禁用，避免与原版 Pi 认证冲突".into())
}

#[tauri::command]
pub fn codev_install_stamp() -> Option<String> {
    dirs::data_local_dir()
        .map(|path| path.join("Codev/install-stamp"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}
