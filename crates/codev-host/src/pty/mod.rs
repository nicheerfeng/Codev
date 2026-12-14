//! Host-side shared PTY manager with 256 KiB bounded replay RingBuffer, multi-client
//! fanout (desktop + remote binary WS), and single active resize-controller semantics.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::workspace::{to_canon, WorkspaceEnv, WorkspaceRegistry};

/// Bounded per-session history ring buffer (256 KiB).
pub const RING_BUFFER_CAPACITY: usize = 256 * 1024;
const READ_BUF_SIZE: usize = 16 * 1024;

#[cfg(windows)]
static CONPTY_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionInfo {
    pub id: u32,
    pub cwd: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    pub total_written_bytes: u64,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub active_controller: Option<String>,
}

#[derive(Clone, Debug)]
pub enum PtyOutputEvent {
    /// Raw output chunk together with the end byte cursor `end_seq` after appending this chunk.
    Data { end_seq: u64, bytes: Vec<u8> },
    /// Process exited with status code.
    Exit { code: i32 },
}

/// Fixed-capacity byte ring buffer tracking monotonic stream byte offsets (`start_seq..end_seq`).
pub struct PtyRingBuffer {
    cap: usize,
    buf: VecDeque<u8>,
    end_seq: u64,
}

impl PtyRingBuffer {
    pub fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(1024),
            buf: VecDeque::with_capacity(cap.min(64 * 1024)),
            end_seq: 0,
        }
    }

    pub fn push(&mut self, data: &[u8]) -> u64 {
        if data.len() >= self.cap {
            self.buf.clear();
            self.buf
                .extend(&data[data.len().saturating_sub(self.cap)..]);
        } else {
            let overflow = (self.buf.len() + data.len()).saturating_sub(self.cap);
            if overflow > 0 {
                self.buf.drain(..overflow);
            }
            self.buf.extend(data);
        }
        self.end_seq = self.end_seq.saturating_add(data.len() as u64);
        self.end_seq
    }

    pub fn start_seq(&self) -> u64 {
        self.end_seq.saturating_sub(self.buf.len() as u64)
    }

    pub fn end_seq(&self) -> u64 {
        self.end_seq
    }

    /// Reads buffered bytes starting from `cursor`.
    /// Returns `(bytes, end_seq, truncated)` where `truncated` is true if `cursor > 0`
    /// fell behind `start_seq` (or `cursor == 0` when earlier history was already evicted).
    pub fn replay_from(&self, cursor: u64) -> (Vec<u8>, u64, bool) {
        let start = self.start_seq();
        let end = self.end_seq;
        if cursor >= end {
            return (Vec::new(), end, false);
        }
        let truncated = cursor < start;
        let offset = if cursor <= start {
            0
        } else {
            (cursor - start) as usize
        };
        let mut out = Vec::with_capacity(self.buf.len().saturating_sub(offset));
        let (a, b) = self.buf.as_slices();
        if offset < a.len() {
            out.extend_from_slice(&a[offset..]);
            out.extend_from_slice(b);
        } else {
            let b_off = offset - a.len();
            if b_off < b.len() {
                out.extend_from_slice(&b[b_off..]);
            }
        }
        (out, end, truncated)
    }
}

pub struct HostPtySession {
    #[cfg(windows)]
    _job: Option<crate::proc::job::ProcessJob>,
    pub id: u32,
    pub cwd: String,
    pub shell: String,
    pub shell_pid: u32,
    pub killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pub writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub master: Mutex<Box<dyn MasterPty + Send>>,
    pub size: Mutex<(u16, u16)>,
    pub ring: Mutex<PtyRingBuffer>,
    pub tx: broadcast::Sender<PtyOutputEvent>,
    pub exited: Arc<AtomicBool>,
    pub exit_code: Arc<Mutex<Option<i32>>>,
    /// Client ID currently owning PTY resize control to prevent multi-device resize thrashing.
    pub active_controller: Mutex<Option<String>>,
}

impl Drop for HostPtySession {
    fn drop(&mut self) {
        if let Ok(mut k) = self.killer.lock() {
            let _ = k.kill();
        }
    }
}

impl HostPtySession {
    pub fn info(&self) -> PtySessionInfo {
        let (cols, rows) = *self.size.lock().unwrap();
        let total_written_bytes = self.ring.lock().unwrap().end_seq();
        PtySessionInfo {
            id: self.id,
            cwd: self.cwd.clone(),
            shell: self.shell.clone(),
            cols,
            rows,
            total_written_bytes,
            exited: self.exited.load(Ordering::Acquire),
            exit_code: *self.exit_code.lock().unwrap(),
            active_controller: self.active_controller.lock().unwrap().clone(),
        }
    }

    pub fn write_input(&self, bytes: &[u8], client_id: Option<&str>) -> Result<(), String> {
        if let Some(cid) = client_id {
            *self.active_controller.lock().unwrap() = Some(cid.to_string());
        }
        let mut writer = self.writer.lock().map_err(|_| "pty writer poisoned")?;
        writer.write_all(bytes).map_err(|e| e.to_string())?;
        let _ = writer.flush();
        Ok(())
    }

    /// Resizes the PTY if the caller is the active controller, no controller is assigned,
    /// or `force` is true (explicit "Fit to my screen" takeover).
    pub fn resize(
        &self,
        cols: u16,
        rows: u16,
        client_id: Option<&str>,
        force: bool,
    ) -> Result<bool, String> {
        let cols = cols.clamp(10, 500);
        let rows = rows.clamp(4, 200);
        {
            let mut ctrl = self.active_controller.lock().unwrap();
            if let Some(cid) = client_id {
                if force || ctrl.is_none() {
                    *ctrl = Some(cid.to_string());
                } else if ctrl.as_deref() != Some(cid) {
                    // Spectator client does not thrash the active typist's PTY dimensions.
                    return Ok(false);
                }
            }
        }
        let master = self.master.lock().map_err(|_| "pty master poisoned")?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
        *self.size.lock().unwrap() = (cols, rows);
        Ok(true)
    }

    pub fn replay_and_subscribe(
        &self,
        cursor: u64,
    ) -> (Vec<u8>, u64, bool, broadcast::Receiver<PtyOutputEvent>) {
        // Subscribe BEFORE snapshotting ring so no bytes are missed between replay and live stream.
        let rx = self.tx.subscribe();
        let (bytes, end_seq, truncated) = self.ring.lock().unwrap().replay_from(cursor);
        (bytes, end_seq, truncated, rx)
    }
}

pub struct PtyManager {
    sessions: RwLock<HashMap<u32, Arc<HostPtySession>>>,
    next_id: AtomicU32,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
        }
    }

    pub fn list(&self) -> Vec<PtySessionInfo> {
        let mut items: Vec<PtySessionInfo> = self
            .sessions
            .read()
            .unwrap()
            .values()
            .map(|s| s.info())
            .collect();
        items.sort_by_key(|s| s.id);
        items
    }

    pub fn get(&self, id: u32) -> Option<Arc<HostPtySession>> {
        self.sessions.read().unwrap().get(&id).cloned()
    }

    pub fn open(
        &self,
        registry: &WorkspaceRegistry,
        cols: u16,
        rows: u16,
        cwd: Option<&str>,
        shell: Option<&str>,
        owner_client_id: Option<&str>,
    ) -> Result<Arc<HostPtySession>, String> {
        let cols = cols.clamp(10, 500);
        let rows = rows.clamp(4, 200);
        let resolved_cwd = resolve_pty_cwd(registry, cwd)?;
        let shell_program = resolve_shell(shell);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);

        let session = spawn_session(
            id,
            cols,
            rows,
            resolved_cwd,
            shell_program,
            owner_client_id.map(str::to_string),
        )?;

        self.sessions.write().unwrap().insert(id, session.clone());
        Ok(session)
    }

    pub fn close(&self, id: u32) -> Result<(), String> {
        let session = self
            .sessions
            .write()
            .unwrap()
            .remove(&id)
            .ok_or_else(|| format!("终端会话不存在：{id}"))?;
        if let Ok(mut killer) = session.killer.lock() {
            let _ = killer.kill();
        }
        thread::Builder::new()
            .name(format!("codev-host-pty-drop-{id}"))
            .spawn(move || drop_host_session(session))
            .ok();
        Ok(())
    }

    pub fn shutdown_all(&self) -> usize {
        let drained: Vec<(u32, Arc<HostPtySession>)> =
            self.sessions.write().unwrap().drain().collect();
        let count = drained.len();
        for (id, s) in drained {
            if let Ok(mut killer) = s.killer.lock() {
                let _ = killer.kill();
            }
            thread::Builder::new()
                .name(format!("codev-host-pty-drop-{id}"))
                .spawn(move || drop_host_session(s))
                .ok();
        }
        count
    }
}

fn drop_host_session(session: Arc<HostPtySession>) {
    #[cfg(windows)]
    let _guard = CONPTY_LIFECYCLE_LOCK.lock().unwrap();
    drop(session);
}

fn resolve_pty_cwd(registry: &WorkspaceRegistry, cwd: Option<&str>) -> Result<PathBuf, String> {
    if let Some(raw) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let resolved = crate::workspace::resolve_path(raw, &WorkspaceEnv::Local);
        let canonical = registry.authorize_existing_or_parent(&resolved)?;
        if !canonical.is_dir() {
            return Err(format!("终端工作目录不是文件夹：{}", canonical.display()));
        }
        return Ok(canonical);
    }
    if let Some(first) = registry.roots().into_iter().find(|p| p.is_dir()) {
        return Ok(first);
    }
    dirs::home_dir().ok_or_else(|| "无法确定终端工作目录".into())
}

fn resolve_shell(override_shell: Option<&str>) -> String {
    if let Some(s) = override_shell.map(str::trim).filter(|s| !s.is_empty()) {
        return s.to_string();
    }
    #[cfg(windows)]
    {
        if std::env::var_os("ComSpec").is_some() {
            for candidate in ["pwsh.exe", "powershell.exe", "cmd.exe"] {
                if which_exists(candidate) {
                    return candidate.to_string();
                }
            }
        }
        "powershell.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/bash".to_string())
    }
}

#[cfg(windows)]
fn which_exists(name: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&paths).any(|dir| dir.join(name).is_file())
}

fn spawn_session(
    id: u32,
    cols: u16,
    rows: u16,
    cwd: PathBuf,
    shell_program: String,
    owner_client_id: Option<String>,
) -> Result<Arc<HostPtySession>, String> {
    #[cfg(windows)]
    let _conpty_guard = CONPTY_LIFECYCLE_LOCK.lock().unwrap();

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("创建 PTY 失败：{e}"))?;

    let mut cmd = CommandBuilder::new(&shell_program);
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("CODEV_TERMINAL", "1");

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动终端进程失败 ({shell_program}): {e}"))?;
    drop(pair.slave);

    let shell_pid = child.process_id().unwrap_or(0);
    #[cfg(windows)]
    let job = if shell_pid > 0 {
        crate::proc::job::ProcessJob::create_for(shell_pid).ok()
    } else {
        None
    };

    let killer = child.clone_killer();
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("无法打开 PTY 读取端：{e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("无法打开 PTY 写入端：{e}"))?;

    let (tx, _) = broadcast::channel(256);
    let exited = Arc::new(AtomicBool::new(false));
    let exit_code = Arc::new(Mutex::new(None));

    let session = Arc::new(HostPtySession {
        #[cfg(windows)]
        _job: job,
        id,
        cwd: to_canon(&cwd),
        shell: shell_program,
        shell_pid,
        killer: Mutex::new(killer),
        writer: Arc::new(Mutex::new(writer)),
        master: Mutex::new(pair.master),
        size: Mutex::new((cols, rows)),
        ring: Mutex::new(PtyRingBuffer::new(RING_BUFFER_CAPACITY)),
        tx: tx.clone(),
        exited: exited.clone(),
        exit_code: exit_code.clone(),
        active_controller: Mutex::new(owner_client_id),
    });

    // Reader thread: feeds 256 KiB ring buffer and fans out to all subscribed clients.
    let session_weak = Arc::downgrade(&session);
    thread::Builder::new()
        .name(format!("codev-host-pty-read-{id}"))
        .spawn(move || {
            let mut buf = [0u8; READ_BUF_SIZE];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let Some(sess) = session_weak.upgrade() else {
                            break;
                        };
                        let chunk = buf[..n].to_vec();
                        let end_seq = sess.ring.lock().unwrap().push(&chunk);
                        let _ = sess.tx.send(PtyOutputEvent::Data {
                            end_seq,
                            bytes: chunk,
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
        .map_err(|e| e.to_string())?;

    // Waiter thread: records exit code and notifies subscribers.
    thread::Builder::new()
        .name(format!("codev-host-pty-wait-{id}"))
        .spawn(move || {
            let code = child
                .wait()
                .map(|status| status.exit_code() as i32)
                .unwrap_or(-1);
            exited.store(true, Ordering::Release);
            *exit_code.lock().unwrap() = Some(code);
            let _ = tx.send(PtyOutputEvent::Exit { code });
        })
        .map_err(|e| e.to_string())?;

    Ok(session)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_tracks_monotonic_cursors_wraparound_and_truncation() {
        let mut ring = PtyRingBuffer::new(1024);
        assert_eq!(ring.start_seq(), 0);
        assert_eq!(ring.end_seq(), 0);

        let s1 = ring.push(&vec![b'A'; 600]);
        assert_eq!(s1, 600);
        let (bytes, end, trunc) = ring.replay_from(0);
        assert_eq!(bytes.len(), 600);
        assert_eq!(end, 600);
        assert!(!trunc);

        // Partial cursor within window
        let (tail, end2, trunc2) = ring.replay_from(500);
        assert_eq!(tail.len(), 100);
        assert_eq!(end2, 600);
        assert!(!trunc2);

        // Overflow past 1024 bytes wraps around cleanly
        let s2 = ring.push(&vec![b'B'; 700]);
        assert_eq!(s2, 1300);
        assert_eq!(ring.start_seq(), 276);
        assert_eq!(ring.end_seq(), 1300);

        // Stale cursor triggers truncated=true and returns full live window
        let (snap, end3, trunc3) = ring.replay_from(100);
        assert!(trunc3);
        assert_eq!(end3, 1300);
        assert_eq!(snap.len(), 1024);
        assert_eq!(&snap[..324], &vec![b'A'; 324][..]);
        assert_eq!(&snap[324..], &vec![b'B'; 700][..]);

        // Up-to-date cursor returns empty without truncation
        let (empty, end4, trunc4) = ring.replay_from(1300);
        assert!(empty.is_empty());
        assert_eq!(end4, 1300);
        assert!(!trunc4);
    }
}
