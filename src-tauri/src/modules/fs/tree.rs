use codev_host::fs::DirEntry;
use tauri::State;

use crate::modules::agent_host::AgentHostState;
use crate::modules::workspace::WorkspaceEnv;

/// Lists immediate children of `path` using the shared `FsService`.
#[tauri::command]
pub async fn fs_read_dir(
    path: String,
    show_hidden: bool,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<Vec<DirEntry>, String> {
    let fs = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.read_dir(&path, show_hidden, &workspace)
    })
    .await
    .map_err(|e| e.to_string())?
}
