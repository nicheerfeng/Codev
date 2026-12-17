#[cfg(windows)]
mod wsl;

use super::agent_host::AgentHostState;
use super::workspace::{self, WorkspaceEnv, WorkspaceRegistry};
use codev_host::pty::{shell, HostPtySession, PtyOutputEvent, DESKTOP, OVERFLOW};
use std::sync::Arc;
use tauri::ipc::{Channel, Response};
use tokio::sync::broadcast::{error::RecvError, Receiver};

fn command(
    cwd: Option<String>,
    env: WorkspaceEnv,
    shell: Option<String>,
) -> Result<(portable_pty::CommandBuilder, String), String> {
    #[cfg(windows)]
    if let WorkspaceEnv::Wsl { distro } = env {
        return Ok((
            wsl::build_wsl(cwd.clone(), distro)?,
            cwd.unwrap_or_default(),
        ));
    }
    #[cfg(unix)]
    let _ = env;
    let cwd = cwd.or_else(|| {
        workspace::launch_cwd_snapshot()
            .filter(|p| p.is_dir())
            .or_else(dirs::home_dir)
            .map(|p| p.to_string_lossy().into_owned())
    });
    let mut cmd = shell::build_command(cwd.clone(), shell)?;
    for (key, value) in workspace::appimage_env_overrides() {
        if let Some(value) = value {
            cmd.env(key, value);
        } else {
            cmd.env_remove(key);
        }
    }
    Ok((cmd, cwd.unwrap_or_default()))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_open(
    state: tauri::State<'_, AgentHostState>,
    app: tauri::AppHandle,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    workspace: Option<WorkspaceEnv>,
    shell: Option<String>,
    on_data: Channel<Response>,
) -> Result<u32, String> {
    let env = WorkspaceEnv::from_option(workspace);

    let manager = state.pty.clone();
    let (session, rx) = tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let registry = app.state::<WorkspaceRegistry>();
        let cwd = workspace::user_spawn_cwd_or_home(&registry, cwd.as_deref(), &env);
        let (cmd, cwd) = command(cwd, env, shell)?;
        manager.open_local(cols, rows, cwd, cmd)
    })
    .await
    .map_err(|e| e.to_string())??;
    let id = session.id;
    tauri::async_runtime::spawn(pump(session, rx, on_data));
    Ok(id)
}

// One ordered binary channel: data=0, exit=1 (i32 LE), control=2 (owns, cols, rows).
async fn pump(
    session: Arc<HostPtySession>,
    mut rx: Receiver<PtyOutputEvent>,
    channel: Channel<Response>,
) {
    let data = |bytes: &[u8]| {
        let mut frame = Vec::with_capacity(1 + bytes.len());
        frame.push(0);
        frame.extend_from_slice(bytes);
        channel.send(Response::new(frame))
    };
    let exit = |code: i32| {
        let mut frame = vec![1];
        frame.extend_from_slice(&code.to_le_bytes());
        let _ = channel.send(Response::new(frame));
    };
    let mut cursor = 0;
    loop {
        let result = match rx.recv().await {
            Ok(PtyOutputEvent::Data { bytes, end_seq }) => {
                if end_seq <= cursor {
                    continue;
                }
                cursor = end_seq;
                data(&bytes)
            }
            Ok(PtyOutputEvent::Exit { code }) => {
                exit(code);
                break;
            }
            Ok(PtyOutputEvent::Control) | Err(RecvError::Lagged(_)) => {
                // Sample completion first: if set, the ring already contains every
                // final byte. Otherwise Exit (or another Lagged) is still pending.
                let finished = *session.exit_code.borrow();
                let (tail, end, truncated) = session.ring.lock().unwrap().replay_from(cursor);
                if truncated && data(OVERFLOW).is_err() {
                    break;
                }
                if !tail.is_empty() && data(&tail).is_err() {
                    break;
                }
                if let Some(code) = finished {
                    exit(code);
                    break;
                }
                cursor = end;
                let info = session.info();
                let mut frame = vec![
                    2,
                    u8::from(info.active_controller.as_deref() == Some(DESKTOP)),
                ];
                frame.extend_from_slice(&info.cols.to_le_bytes());
                frame.extend_from_slice(&info.rows.to_le_bytes());
                channel.send(Response::new(frame))
            }
            Err(RecvError::Closed) => break,
        };
        if result.is_err() {
            break;
        }
    }
}

fn session(state: &AgentHostState, id: u32) -> Result<Arc<HostPtySession>, String> {
    state.pty.get(id).ok_or_else(|| "终端已结束".into())
}

// Input is the latency-critical path: raw body + id header skips JSON
// serialization of every keystroke on both sides of the IPC boundary.
#[tauri::command]
pub async fn pty_write(
    state: tauri::State<'_, AgentHostState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let id: u32 = request
        .headers()
        .get("x-pty-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "pty_write: missing x-pty-id header".to_string())?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("pty_write: expected raw body".to_string());
    };

    let session = session(&state, id)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || session.write_input(&bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pty_resize(
    state: tauri::State<AgentHostState>,
    id: u32,
    cols: u16,
    rows: u16,
    force: bool,
) -> Result<bool, String> {
    session(&state, id)?.resize(cols, rows, DESKTOP, force)
}
#[tauri::command]
pub fn pty_close(state: tauri::State<AgentHostState>, id: u32) -> Result<(), String> {
    state.pty.close(id)
}
#[tauri::command]
pub fn pty_close_all(state: tauri::State<AgentHostState>) {
    state.pty.close_desktop_orphans();
}
#[tauri::command]
pub fn pty_has_foreground_process(
    state: tauri::State<AgentHostState>,
    id: u32,
) -> Result<bool, String> {
    Ok(session(&state, id)?.has_foreground_process())
}
#[tauri::command]
pub fn pty_has_foreground_job(
    state: tauri::State<AgentHostState>,
    id: u32,
) -> Result<bool, String> {
    Ok(session(&state, id)?.has_foreground_job())
}
#[tauri::command]
pub fn pty_shell_name() -> String {
    shell::detect_shell_name()
}
#[tauri::command]
pub fn pty_list_shells() -> Vec<shell::ShellInfo> {
    shell::list_shells()
}

#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::CommandBuilder;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::ipc::InvokeResponseBody;

    #[tokio::test]
    async fn lagged_pump_drains_tail_and_exits_once_after_exit_event_is_evicted() {
        let state = AgentHostState::default();
        #[cfg(windows)]
        let mut cmd = CommandBuilder::new("cmd.exe");
        #[cfg(windows)]
        cmd.args(["/D", "/C", "echo last-line"]);
        #[cfg(unix)]
        let mut cmd = CommandBuilder::new("/bin/sh");
        #[cfg(unix)]
        cmd.args(["-c", "echo last-line"]);

        let (session, rx) = state.pty.open_local(80, 24, String::new(), cmd).unwrap();
        assert!(state.core().is_none());
        tokio::time::timeout(Duration::from_secs(8), async {
            while state.pty.get(session.id).is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("child did not exit");
        // Exit was enqueued before removal. Overwrite it with later control events.
        let mut fresh = session.tx.subscribe();
        for _ in 0..128 {
            session.tx.send(PtyOutputEvent::Control).unwrap();
        }
        assert!(matches!(
            fresh.try_recv(),
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_))
        ));
        let frames = Arc::new(Mutex::new(Vec::new()));
        let target = frames.clone();
        let channel = Channel::new(move |body| {
            let InvokeResponseBody::Raw(bytes) = body else {
                panic!("expected binary channel")
            };
            target.lock().unwrap().push(bytes);
            Ok(())
        });
        tokio::time::timeout(Duration::from_secs(2), pump(session, rx, channel))
            .await
            .expect("pump waited for an evicted Exit");
        let frames = frames.lock().unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0][0], 0);
        assert!(String::from_utf8_lossy(&frames[0][1..]).contains("last-line"));
        assert_eq!(frames[1], [1, 0, 0, 0, 0]);
    }
}
