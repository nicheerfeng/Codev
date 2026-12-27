//! Shared host filesystem service (tree, file I/O with optimistic locking, mutate,
//! grep/search, watch with 100ms batch debounce, and MIME sniffing for Plane C streaming).

pub mod text_codec;
pub mod text_rows;
mod search;
pub use search::{keep_search_entry, GrepMatch, SearchHit, MAX_SCANNED, PRUNE_DIRS};

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tokio::sync::broadcast;

use crate::workspace::{resolve_path, to_canon, WorkspaceEnv, WorkspaceRegistry};

pub const DEFAULT_MAX_TEXT_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_UPLOAD_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
    Symlink,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DirEntry {
    pub name: String,
    pub kind: EntryKind,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub size: u64,
    pub mtime: u64,
    pub kind: EntryKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextReadResult {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub mtime: u64,
    pub etag: String,
    pub binary: bool,
    pub encoding: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileResult {
    pub mtime: u64,
    pub size: u64,
    pub etag: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteConflict {
    pub current_mtime: u64,
    pub current_size: u64,
    pub current_etag: String,
    pub message: String,
}

#[derive(Clone, Debug)]
pub enum WriteFileError {
    Conflict(WriteConflict),
    Io(String),
}

impl std::fmt::Display for WriteFileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict(c) => write!(f, "{}", c.message),
            Self::Io(e) => write!(f, "{e}"),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsWatchBatch {
    pub dirs: Vec<String>,
}

pub fn mtime_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

pub fn sniff_mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "json" => "application/json; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "ts" | "tsx" | "jsx" => "text/plain; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "md" | "markdown" | "txt" | "rs" | "py" | "go" | "toml" | "yaml" | "yml" | "xml"
        | "csv" | "log" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn natural_cmp_inner(a: &str, b: &str) -> Ordering {
    let a = a.as_bytes();
    let b = b.as_bytes();
    let mut ai = 0;
    let mut bi = 0;
    loop {
        match (a.get(ai).copied(), b.get(bi).copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(ac), Some(bc)) => {
                if ac.is_ascii_digit() && bc.is_ascii_digit() {
                    let a_end = ai + a[ai..].iter().take_while(|byte| byte.is_ascii_digit()).count();
                    let b_end = bi + b[bi..].iter().take_while(|byte| byte.is_ascii_digit()).count();
                    let a_run = &a[ai..a_end];
                    let b_run = &b[bi..b_end];
                    let a_zeros = a_run.iter().take_while(|byte| **byte == b'0').count();
                    let b_zeros = b_run.iter().take_while(|byte| **byte == b'0').count();
                    let a_num = &a_run[a_zeros..];
                    let b_num = &b_run[b_zeros..];
                    let ord = a_num
                        .len()
                        .cmp(&b_num.len())
                        .then_with(|| a_num.cmp(b_num))
                        .then_with(|| a_run.len().cmp(&b_run.len()));
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    ai = a_end;
                    bi = b_end;
                } else {
                    let ord = ac.to_ascii_lowercase().cmp(&bc.to_ascii_lowercase());
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    ai += 1;
                    bi += 1;
                }
            }
        }
    }
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let a_folded = (!a.is_ascii()).then(|| a.to_lowercase());
    let b_folded = (!b.is_ascii()).then(|| b.to_lowercase());
    natural_cmp_inner(
        a_folded.as_deref().unwrap_or(a),
        b_folded.as_deref().unwrap_or(b),
    )
}

fn write_atomic(target: &Path, content: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.as_file_mut().write_all(content)?;
    tmp.as_file_mut().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// Shared host filesystem service backing both direct local calls and remote HTTP/WS planes.
pub struct FsService {
    search_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    watcher: FsWatchService,
}

impl Default for FsService {
    fn default() -> Self {
        Self::new()
    }
}

impl FsService {
    pub fn new() -> Self {
        Self {
            search_cancels: Mutex::new(HashMap::new()),
            watcher: FsWatchService::new(),
        }
    }

    pub fn subscribe_watch(&self) -> broadcast::Receiver<FsWatchBatch> {
        self.watcher.subscribe()
    }

    pub fn watch_add(
        &self,
        registry: &WorkspaceRegistry,
        paths: Vec<String>,
        workspace: &WorkspaceEnv,
    ) -> Result<(), String> {
        self.watcher.add(registry, paths, workspace)
    }

    pub fn watch_remove(
        &self,
        paths: Vec<String>,
        workspace: &WorkspaceEnv,
    ) -> Result<(), String> {
        self.watcher.remove(paths, workspace)
    }

    pub fn read_dir(
        &self,
        path: &str,
        show_hidden: bool,
        workspace: &WorkspaceEnv,
    ) -> Result<Vec<DirEntry>, String> {
        let root = resolve_path(path, workspace);
        let read = fs::read_dir(&root).map_err(|e| e.to_string())?;
        let mut entries: Vec<DirEntry> = read
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let (meta, was_symlink) = match fs::metadata(entry.path()) {
                    Ok(m) => (Some(m), false),
                    Err(_) => (entry.metadata().ok(), true),
                };
                let meta = meta?;
                let kind = if was_symlink {
                    EntryKind::Symlink
                } else if meta.is_dir() {
                    EntryKind::Dir
                } else {
                    EntryKind::File
                };
                if name.starts_with('.') && !show_hidden {
                    return None;
                }
                Some(DirEntry {
                    name,
                    kind,
                    size: meta.len(),
                    mtime: mtime_millis(&meta),
                })
            })
            .collect();
        entries.sort_by(|a, b| {
            let rank = |k: &EntryKind| match k {
                EntryKind::Dir => 0,
                EntryKind::Symlink => 1,
                EntryKind::File => 2,
            };
            rank(&a.kind)
                .cmp(&rank(&b.kind))
                .then_with(|| natural_cmp(&a.name, &b.name))
        });
        Ok(entries)
    }

    pub fn stat(&self, path: &str, workspace: &WorkspaceEnv) -> Result<FileStat, String> {
        let p = resolve_path(path, workspace);
        let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
        let kind = if fs::symlink_metadata(&p)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
        {
            EntryKind::Symlink
        } else if meta.is_dir() {
            EntryKind::Dir
        } else {
            EntryKind::File
        };
        Ok(FileStat {
            size: meta.len(),
            mtime: mtime_millis(&meta),
            kind,
        })
    }

    pub fn read_text(&self, path: &Path, force: bool) -> Result<TextReadResult, String> {
        let meta = fs::metadata(path).map_err(|e| e.to_string())?;
        if meta.is_dir() {
            return Err("目标路径是目录，不能按文本读取".into());
        }
        if !force && meta.len() > DEFAULT_MAX_TEXT_BYTES {
            return Err(format!(
                "文件体积超过默认上限（{} 字节），请传入 force=true 或改用分页读取",
                meta.len()
            ));
        }
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        let etag = sha256_hex(&bytes);
        let decoded = text_codec::decode_file(bytes);
        let is_binary = decoded.is_none();
        let (content, encoding) = decoded
            .map(|(text, encoding)| (text, Some(encoding)))
            .unwrap_or_default();
        Ok(TextReadResult {
            path: to_canon(path),
            content,
            size: meta.len(),
            mtime: mtime_millis(&meta),
            etag,
            binary: is_binary,
            encoding,
        })
    }

    pub fn write_text(
        &self,
        target: &Path,
        content: &str,
        encoding: Option<&str>,
        expected_etag: Option<&str>,
        expected_mtime: Option<u64>,
    ) -> Result<WriteFileResult, WriteFileError> {
        let bytes = match encoding {
            None | Some("UTF-8") => std::borrow::Cow::Borrowed(content.as_bytes()),
            Some(label) => std::borrow::Cow::Owned(
                text_codec::TextCodec::from_label(label)
                    .and_then(|codec| codec.encode_file(content))
                    .map_err(WriteFileError::Io)?,
            ),
        };
        self.write_file(target, &bytes, expected_etag, expected_mtime)
    }

    /// Unified atomic write with optional optimistic concurrency check (`expected_etag` / `expected_mtime`).
    /// Used by both desktop `fs_write_file` and remote `PUT /v1/fs/text`.
    pub fn write_file(
        &self,
        target: &Path,
        content: &[u8],
        expected_etag: Option<&str>,
        expected_mtime: Option<u64>,
    ) -> Result<WriteFileResult, WriteFileError> {
        let existing_meta = fs::metadata(target).ok();
        if let Some(ref meta) = existing_meta {
            let current_mtime = mtime_millis(meta);
            let current_size = meta.len();
            if let Some(expected) = expected_etag.map(str::trim).filter(|s| !s.is_empty()) {
                let expected = expected.trim_matches('"');
                let current_etag = hash_file(target)
                    .map_err(|e| WriteFileError::Io(e.to_string()))?;
                if !current_etag.eq_ignore_ascii_case(expected) {
                    return Err(WriteFileError::Conflict(WriteConflict {
                        current_mtime,
                        current_size,
                        current_etag,
                        message: "文件已被其他端修改，保存已中止以防覆盖（内容版本冲突）".into(),
                    }));
                }
            } else if let Some(exp_mtime) = expected_mtime {
                if exp_mtime > 0 && current_mtime != exp_mtime {
                    let current_etag = hash_file(target).unwrap_or_default();
                    return Err(WriteFileError::Conflict(WriteConflict {
                        current_mtime,
                        current_size,
                        current_etag,
                        message: "文件已被其他端修改，保存已中止以防覆盖（修改时间冲突）".into(),
                    }));
                }
            }
        }

        let original_permissions = existing_meta.map(|m| m.permissions());
        write_atomic(target, content).map_err(|e| WriteFileError::Io(e.to_string()))?;
        if let Some(perms) = original_permissions {
            let _ = fs::set_permissions(target, perms);
        }
        let meta = fs::metadata(target).map_err(|e| WriteFileError::Io(e.to_string()))?;
        Ok(WriteFileResult {
            mtime: mtime_millis(&meta),
            size: meta.len(),
            etag: sha256_hex(content),
        })
    }

    pub fn create_file(&self, target: &Path) -> Result<(), String> {
        if target.exists() {
            return Err(format!("already exists: {}", target.display()));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(target, "").map_err(|e| e.to_string())
    }

    pub fn create_dir(&self, target: &Path) -> Result<(), String> {
        if target.exists() {
            return Err(format!("already exists: {}", target.display()));
        }
        fs::create_dir_all(target).map_err(|e| e.to_string())
    }

    pub fn rename(&self, from: &Path, to: &Path) -> Result<(), String> {
        if !from.exists() {
            return Err(format!("not found: {}", from.display()));
        }
        if to.exists() {
            return Err(format!("already exists: {}", to.display()));
        }
        fs::rename(from, to).map_err(|e| e.to_string())
    }

    pub fn delete(&self, target: &Path) -> Result<(), String> {
        fs::symlink_metadata(target).map_err(|e| e.to_string())?;
        trash::delete(target).map_err(|e| format!("移入回收站失败：{e}"))
    }

}

// ---------------------------------------------------------------------------
// FsWatchService: 100ms sliding-window batch debounce broadcasting FsWatchBatch
// ---------------------------------------------------------------------------

const WATCH_DEBOUNCE: Duration = Duration::from_millis(100);
const WATCH_MAX_WINDOW: Duration = Duration::from_millis(800);

const SKIP_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".jj",
    "node_modules",
    ".pnpm-store",
    "dist",
    "build",
    "out",
    ".next",
    ".vite",
    "target",
    "__pycache__",
    ".venv",
    "venv",
    ".gradle",
    "vendor",
];

fn is_skipped(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| SKIP_DIRS.contains(&name))
}

struct WatchInner {
    watcher: RecommendedWatcher,
    refcounts: HashMap<PathBuf, usize>,
}

pub struct FsWatchService {
    tx: broadcast::Sender<FsWatchBatch>,
    inner: Mutex<Option<WatchInner>>,
}

impl Default for FsWatchService {
    fn default() -> Self {
        Self::new()
    }
}

impl FsWatchService {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(64);
        Self {
            tx,
            inner: Mutex::new(None),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<FsWatchBatch> {
        self.tx.subscribe()
    }

    fn ensure_started(&self) -> Result<(), String> {
        let mut guard = self.inner.lock().expect("fs watch poisoned");
        if guard.is_some() {
            return Ok(());
        }
        let (raw_tx, raw_rx) = mpsc::channel::<notify::Result<Event>>();
        let watcher = RecommendedWatcher::new(
            move |res| {
                let _ = raw_tx.send(res);
            },
            Config::default(),
        )
        .map_err(|e| e.to_string())?;
        let out_tx = self.tx.clone();
        std::thread::Builder::new()
            .name("codev-host-fswatch".into())
            .spawn(move || debounce_loop(raw_rx, out_tx))
            .map_err(|e| e.to_string())?;
        *guard = Some(WatchInner {
            watcher,
            refcounts: HashMap::new(),
        });
        Ok(())
    }

    pub fn add(
        &self,
        registry: &WorkspaceRegistry,
        paths: Vec<String>,
        workspace: &WorkspaceEnv,
    ) -> Result<(), String> {
        let prepared: Vec<PathBuf> = paths
            .into_iter()
            .filter_map(|raw| {
                let resolved = resolve_path(&raw, workspace);
                let canonical = fs::canonicalize(&resolved).ok()?;
                if !canonical.is_dir()
                    || is_skipped(&canonical)
                    || !registry.is_authorized(&canonical)
                {
                    return None;
                }
                Some(canonical)
            })
            .collect();
        if prepared.is_empty() {
            return Ok(());
        }
        self.ensure_started()?;
        let mut guard = self.inner.lock().expect("fs watch poisoned");
        if let Some(inner) = guard.as_mut() {
            for path in prepared {
                let count = inner.refcounts.entry(path.clone()).or_insert(0);
                if *count == 0 {
                    let _ = inner.watcher.watch(&path, RecursiveMode::NonRecursive);
                }
                *count += 1;
            }
        }
        Ok(())
    }

    pub fn remove(&self, paths: Vec<String>, workspace: &WorkspaceEnv) -> Result<(), String> {
        let mut guard = self.inner.lock().expect("fs watch poisoned");
        let Some(inner) = guard.as_mut() else {
            return Ok(());
        };
        for raw in paths {
            let resolved = resolve_path(&raw, workspace);
            let canonical = fs::canonicalize(&resolved).unwrap_or(resolved);
            if let Some(count) = inner.refcounts.get_mut(&canonical) {
                if *count <= 1 {
                    inner.refcounts.remove(&canonical);
                    let _ = inner.watcher.unwatch(&canonical);
                } else {
                    *count -= 1;
                }
            }
        }
        Ok(())
    }
}

fn collect_event_dirs(event: Event, out: &mut HashSet<String>) {
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
    for path in event.paths {
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().map(Path::to_path_buf).unwrap_or(path)
        };
        out.insert(to_canon(&dir));
    }
}

fn debounce_loop(rx: mpsc::Receiver<notify::Result<Event>>, tx: broadcast::Sender<FsWatchBatch>) {
    let mut dirty = HashSet::<String>::new();
    let mut window_start: Option<Instant> = None;
    loop {
        let wait = match window_start {
            None => None,
            Some(start) => {
                let remaining = WATCH_MAX_WINDOW.saturating_sub(start.elapsed());
                Some(WATCH_DEBOUNCE.min(remaining))
            }
        };
        let msg: notify::Result<Event> = match wait {
            None => match rx.recv() {
                Ok(ev) => ev,
                Err(_) => break,
            },
            Some(dur) => match rx.recv_timeout(dur) {
                Ok(ev) => ev,
                Err(RecvTimeoutError::Timeout) => {
                    if !dirty.is_empty() {
                        let mut dirs: Vec<String> = dirty.drain().collect();
                        dirs.sort();
                        let _ = tx.send(FsWatchBatch { dirs });
                    }
                    window_start = None;
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            },
        };
        if let Ok(event) = msg {
            let before = dirty.len();
            collect_event_dirs(event, &mut dirty);
            if dirty.len() > before && window_start.is_none() {
                window_start = Some(Instant::now());
            }
            if window_start.is_some_and(|s| s.elapsed() >= WATCH_MAX_WINDOW) && !dirty.is_empty() {
                let mut dirs: Vec<String> = dirty.drain().collect();
                dirs.sort();
                let _ = tx.send(FsWatchBatch { dirs });
                window_start = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn write_file_enforces_optimistic_lock_etag_and_mtime() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("demo.txt");
        let svc = FsService::new();

        let first = svc.write_file(&file, b"hello v1", None, None).unwrap();
        assert_eq!(first.etag, sha256_hex(b"hello v1"));

        // Matching ETag succeeds
        let second = svc
            .write_file(&file, b"hello v2", Some(&first.etag), None)
            .unwrap();
        assert_eq!(second.etag, sha256_hex(b"hello v2"));

        // Stale ETag returns Conflict without overwriting
        let conflict = svc
            .write_file(&file, b"stale overwrite", Some(&first.etag), None)
            .unwrap_err();
        match conflict {
            WriteFileError::Conflict(c) => {
                assert_eq!(c.current_etag, second.etag);
                assert_eq!(c.current_size, 8);
            }
            WriteFileError::Io(e) => panic!("expected Conflict, got Io({e})"),
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), "hello v2");
    }

    #[test]
    fn fswatch_debounce_coalesces_burst_events_into_deduped_batch() {
        let (raw_tx, raw_rx) = mpsc::channel();
        let (out_tx, mut out_rx) = broadcast::channel(8);
        let handle = std::thread::spawn(move || debounce_loop(raw_rx, out_tx));

        let ev1 = Event {
            kind: EventKind::Modify(notify::event::ModifyKind::Any),
            paths: vec![PathBuf::from("a/file1.rs"), PathBuf::from("a/file2.rs")],
            attrs: Default::default(),
        };
        let ev2 = Event {
            kind: EventKind::Create(notify::event::CreateKind::File),
            paths: vec![PathBuf::from("a/file3.rs"), PathBuf::from("b/file4.rs")],
            attrs: Default::default(),
        };
        raw_tx.send(Ok(ev1)).unwrap();
        raw_tx.send(Ok(ev2)).unwrap();

        let batch = out_rx.blocking_recv().unwrap();
        assert_eq!(batch.dirs, vec!["a".to_string(), "b".to_string()]);
        drop(raw_tx);
        handle.join().unwrap();
    }
}
