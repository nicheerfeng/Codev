use std::sync::Arc;

use codev_host::fs::FsService;
use tauri::State;

use crate::modules::agent_host::AgentHostState;
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

/// Creates a new empty file. Fails if the file already exists.
#[tauri::command]
pub async fn fs_create_file(
    path: String,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.create_file(&resolve_path(&path, &workspace))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Creates a new directory. Fails if the directory already exists.
#[tauri::command]
pub async fn fs_create_dir(
    path: String,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.create_dir(&resolve_path(&path, &workspace))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Renames (or moves) a path. Refuses to overwrite an existing target.
#[tauri::command]
pub async fn fs_rename(
    from: String,
    to: String,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.rename(
            &resolve_path(&from, &workspace),
            &resolve_path(&to, &workspace),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Moves a file or directory to the system trash via the shared `FsService`
/// (including Windows reserved-name safe rename before trash).
#[tauri::command]
pub async fn fs_delete(
    path: String,
    workspace: Option<WorkspaceEnv>,
    host_state: State<'_, AgentHostState>,
) -> Result<(), String> {
    let fs: Arc<FsService> = host_state.fs.clone();
    tokio::task::spawn_blocking(move || {
        let workspace = WorkspaceEnv::from_option(workspace);
        fs.delete(&resolve_path(&path, &workspace))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_file_makes_empty_and_refuses_to_clobber() {
        let dir = tempfile::tempdir().unwrap();
        let svc = FsService::new();
        let f = dir.path().join("new.txt");
        svc.create_file(&f).expect("create");
        assert!(f.exists());
        assert_eq!(std::fs::read(&f).unwrap(), b"");

        std::fs::write(&f, b"data").unwrap();
        let err = svc.create_file(&f).unwrap_err();
        assert!(err.contains("already exists"), "got: {err}");
        assert_eq!(std::fs::read(&f).unwrap(), b"data");
    }

    #[test]
    fn create_dir_builds_nested_chain_and_refuses_existing() {
        let dir = tempfile::tempdir().unwrap();
        let svc = FsService::new();
        let nested = dir.path().join("a/b/c");
        svc.create_dir(&nested).expect("create dir");
        assert!(nested.is_dir());
        let err = svc.create_dir(&nested).unwrap_err();
        assert!(err.contains("already exists"), "got: {err}");
    }

    #[test]
    fn rename_moves_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let svc = FsService::new();
        let from = dir.path().join("a.txt");
        let to = dir.path().join("b.txt");
        std::fs::write(&from, b"payload").unwrap();

        svc.rename(&from, &to).expect("rename");
        assert!(!from.exists());
        assert_eq!(std::fs::read(&to).unwrap(), b"payload");

        let err = svc.rename(&from, &dir.path().join("c.txt")).unwrap_err();
        assert!(err.contains("not found"), "got: {err}");

        let occupied = dir.path().join("keep.txt");
        std::fs::write(&occupied, b"keep").unwrap();
        let err = svc.rename(&to, &occupied).unwrap_err();
        assert!(err.contains("already exists"), "got: {err}");
        assert_eq!(std::fs::read(&occupied).unwrap(), b"keep");
        assert!(to.exists());
    }

    #[test]
    fn delete_removes_file_then_dir_recursively() {
        let dir = tempfile::tempdir().unwrap();
        let svc = FsService::new();
        let f = dir.path().join("x.txt");
        std::fs::write(&f, b"x").unwrap();
        svc.delete(&f).expect("delete file");
        assert!(!f.exists());

        let sub = dir.path().join("sub");
        std::fs::create_dir_all(sub.join("inner")).unwrap();
        std::fs::write(sub.join("inner/y.txt"), b"y").unwrap();
        svc.delete(&sub).expect("delete dir");
        assert!(!sub.exists());

        let err = svc.delete(&dir.path().join("missing")).unwrap_err();
        assert!(!err.is_empty());
    }
}
