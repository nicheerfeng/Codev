//! Host-side shared PTY manager with 256 KiB bounded replay RingBuffer, multi-client
//! fanout (desktop + remote binary WS), and single active resize-controller semantics.

use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::workspace::{to_canon, WorkspaceEnv, WorkspaceRegistry};

/// Bounded per-session history ring buffer (256 KiB).
pub const RING_BUFFER_CAPACITY: usize = 256 * 1024;

mod da_filter;
mod foreground;
mod output;
pub use output::OVERFLOW;
mod session;
pub mod shell;
pub const DESKTOP: &str = "desktop:local";
pub const PTY_CHANGED: &str = "pty.changed";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum PtyOrigin {
    Desktop,
    Remote,
}

#[cfg(windows)]
static CONPTY_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionInfo {
    pub origin: PtyOrigin,
    pub id: u32,
    pub cwd: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    #[ts(type = "number")]
    pub total_written_bytes: u64,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub active_controller: Option<String>,
}

#[derive(Clone, Debug)]
pub enum PtyOutputEvent {
    /// Raw output chunk together with the end byte cursor `end_seq` after appending this chunk.
    Data {
        end_seq: u64,
        bytes: Arc<[u8]>,
    },
    Control,
    /// Process exited with status code.
    Exit {
        code: i32,
    },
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
    pub origin: PtyOrigin,
    viewers: AtomicU32,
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
    pub ring: Arc<Mutex<PtyRingBuffer>>,
    pub tx: broadcast::Sender<PtyOutputEvent>,
    // The broadcast queue can lag. Completion remains observable independently of data.
    pub exit_code: tokio::sync::watch::Receiver<Option<i32>>,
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
        let owner = self.active_controller.lock().unwrap();
        let (cols, rows) = *self.size.lock().unwrap();
        let total_written_bytes = self.ring.lock().unwrap().end_seq();
        let exit_code = *self.exit_code.borrow();
        PtySessionInfo {
            origin: self.origin,
            id: self.id,
            cwd: self.cwd.clone(),
            shell: self.shell.clone(),
            cols,
            rows,
            total_written_bytes,
            exited: exit_code.is_some(),
            exit_code,
            active_controller: owner.clone(),
        }
    }

    pub fn write_input(&self, bytes: &[u8]) -> Result<(), String> {
        let mut writer = self.writer.lock().map_err(|_| "pty writer poisoned")?;
        writer.write_all(bytes).map_err(|e| e.to_string())
    }

    pub fn release_control(&self, client: &str) {
        let mut owner = self.active_controller.lock().unwrap();
        if owner.as_deref() == Some(client) {
            *owner = None;
            let _ = self.tx.send(PtyOutputEvent::Control);
        }
    }

    pub fn resize(&self, cols: u16, rows: u16, client: &str, force: bool) -> Result<bool, String> {
        let mut owner = self.active_controller.lock().unwrap();
        let changing = owner.as_deref() != Some(client);
        if changing && !force {
            return Ok(false);
        }
        let mut size = self.size.lock().unwrap();
        let next = (cols.clamp(1, 1000), rows.clamp(1, 500));
        if *size != next {
            self.master
                .lock()
                .unwrap()
                .resize(PtySize {
                    cols: next.0,
                    rows: next.1,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| e.to_string())?;
            *size = next;
        } else if !changing {
            return Ok(true);
        }
        if changing {
            *owner = Some(client.to_owned());
        }
        let _ = self.tx.send(PtyOutputEvent::Control);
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

pub struct RemoteView {
    pub session: Arc<HostPtySession>,
    pub client: String,
}
impl Drop for RemoteView {
    fn drop(&mut self) {
        self.session.release_control(&self.client);
        self.session.viewers.fetch_sub(1, Ordering::AcqRel);
    }
}

pub struct PtyManager {
    pub(crate) changed: tokio::sync::watch::Sender<()>,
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
            changed: tokio::sync::watch::channel(()).0,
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

    pub fn attach(&self, id: u32) -> Option<RemoteView> {
        let sessions = self.sessions.read().unwrap();
        let session = sessions.get(&id)?.clone();
        session.viewers.fetch_add(1, Ordering::AcqRel);
        Some(RemoteView {
            session,
            client: uuid::Uuid::new_v4().to_string(),
        })
    }

    pub fn open_remote(
        self: &Arc<Self>,
        registry: &WorkspaceRegistry,
        cols: u16,
        rows: u16,
        cwd: Option<&str>,
        shell: Option<String>,
    ) -> Result<Arc<HostPtySession>, String> {
        let cwd = to_canon(resolve_pty_cwd(registry, cwd)?);
        let cmd = shell::build_command(Some(cwd.clone()), shell)?;
        self.spawn(cols, rows, cwd, cmd, PtyOrigin::Remote)
            .map(|(session, _)| session)
    }

    pub fn open_local(
        self: &Arc<Self>,
        cols: u16,
        rows: u16,
        cwd: String,
        cmd: CommandBuilder,
    ) -> Result<(Arc<HostPtySession>, broadcast::Receiver<PtyOutputEvent>), String> {
        self.spawn(cols, rows, cwd, cmd, PtyOrigin::Desktop)
    }

    fn remove(&self, id: u32) -> Option<Arc<HostPtySession>> {
        let session = self.sessions.write().unwrap().remove(&id);
        if session.is_some() {
            self.changed.send_replace(());
        }
        session
    }

    pub fn close(&self, id: u32) -> Result<(), String> {
        let session = self
            .remove(id)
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

    pub fn close_desktop_orphans(&self) -> usize {
        self.close_matching(|s| {
            s.origin == PtyOrigin::Desktop && s.viewers.load(Ordering::Acquire) == 0
        })
    }
    pub fn shutdown_all(&self) -> usize {
        self.close_matching(|_| true)
    }

    fn close_matching(&self, should_close: impl Fn(&HostPtySession) -> bool) -> usize {
        let drained: Vec<_> = self
            .sessions
            .write()
            .unwrap()
            .extract_if(|_, s| should_close(s))
            .collect();
        if !drained.is_empty() {
            self.changed.send_replace(());
        }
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
    Err("请先选择已授权的工作区".into())
}

#[cfg(test)]
mod integration;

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
