//! Thin Tauri desktop adapter separating synchronous `CodevCore` (`Arc<Host>`) initialization
//! from the independent `NetworkService` listener so local desktop operations never depend on port binding.
use codev_host::agent_host::{protocol, server, Host};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tauri::Manager;

pub struct NetworkService {
    pub port: u16,
}

#[derive(Default)]
pub struct AgentHostState {
    core: OnceLock<Arc<Host>>,
    pub pty: Arc<codev_host::pty::PtyManager>,
    pub fs: Arc<codev_host::fs::FsService>,
    network: tokio::sync::OnceCell<NetworkService>,
}

impl AgentHostState {
    /// Initializes the in-process `CodevCore` synchronously without starting any TCP listener.
    /// Desktop local fs/pty/workspace operations remain 100% available even if network binding fails.
    pub fn ensure_core_with_db(
        &self,
        directory: PathBuf,
        shared_db: Option<codev_db::SharedDb>,
    ) -> Result<Arc<Host>, String> {
        if let Some(existing) = self.core.get() {
            return Ok(existing.clone());
        }
        let host = Host::open_with_services(
            directory,
            server::find_web_directory(),
            self.pty.clone(),
            self.fs.clone(),
            shared_db,
        )?;
        host.start_background();
        let _ = self.core.set(host.clone());
        Ok(self.core.get().cloned().unwrap_or(host))
    }

    pub fn core(&self) -> Option<Arc<Host>> {
        self.core.get().cloned()
    }

    pub fn shutdown(&self) {
        if let Some(host) = self.core.get() {
            host.close_all();
        } else {
            self.pty.shutdown_all();
        }
    }
}

#[tauri::command]
pub async fn agent_host_bootstrap(
    app: tauri::AppHandle,
    state: tauri::State<'_, AgentHostState>,
) -> Result<Value, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let shared_db = app.state::<super::app_db::AppDbState>().shared_db(&app)?;
    let host = state.ensure_core_with_db(directory, Some(shared_db))?;
    #[cfg(windows)]
    host.browser.install(Arc::new(super::browser::Browser(app.clone())));
    let network = state
        .network
        .get_or_try_init(|| async {
            let port = server::start_local(host.clone()).await?;
            Ok::<_, String>(NetworkService { port })
        })
        .await?;
    Ok(json!({
        "protocolVersion": protocol::PROTOCOL_VERSION,
        "endpoint": format!("ws://127.0.0.1:{}/v1/ws", network.port),
        "token": host.desktop_token,
        "serverId": host.id,
    }))
}

#[tauri::command]
pub fn codev_install_stamp() -> Option<String> {
    dirs::data_local_dir()
        .map(|path| path.join("Codev/install-stamp"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}
