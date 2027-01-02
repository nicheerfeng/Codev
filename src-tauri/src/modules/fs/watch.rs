use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use codev_host::fs::FsService;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::broadcast;

use crate::modules::agent_host::AgentHostState;
use crate::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};

#[derive(Default)]
pub struct FsWatchState {
    bridge_started: AtomicBool,
}

#[derive(Clone, serde::Serialize)]
struct ChangedPayload {
    paths: Vec<String>,
}

impl FsWatchState {
    fn ensure_bridge(&self, fs: Arc<FsService>, app: AppHandle) {
        if self
            .bridge_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let mut rx = fs.subscribe_watch();
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(batch) => {
                        if !batch.paths.is_empty() {
                            let _ = app.emit("fs:changed", ChangedPayload { paths: batch.paths });
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }
}

#[tauri::command]
pub async fn fs_watch_add(
    paths: Vec<String>,
    workspace: Option<WorkspaceEnv>,
    app: AppHandle,
    state: State<'_, FsWatchState>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs = host_state.fs.clone();
    state.ensure_bridge(fs.clone(), app.clone());
    let app_for_reg = app;
    tokio::task::spawn_blocking(move || {
        use tauri::Manager;
        let registry = app_for_reg.state::<WorkspaceRegistry>();
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.watch_add(&registry, paths, &workspace)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn fs_watch_remove(
    paths: Vec<String>,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.watch_remove(paths, &workspace)
    })
    .await
    .map_err(|e| e.to_string())?
}
