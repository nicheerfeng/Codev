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
    pub paths: Vec<String>,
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

    pub fn watch_shutdown(&self) {
        self.watcher.shutdown();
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
        #[cfg(windows)]
        if target
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(is_windows_reserved_name)
        {
            return delete_windows_reserved_entry(target);
        }

        fs::symlink_metadata(target).map_err(|e| e.to_string())?;
        trash::delete(target).map_err(|e| format!("移入回收站失败：{e}"))
    }

}

#[cfg(any(windows, test))]
fn is_windows_reserved_name(name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return true;
    }
    let stem = name.split('.').next().unwrap_or(name);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

#[cfg(windows)]
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

#[cfg(windows)]
fn ensure_verbatim_dir(dir: &Path) -> std::io::Result<PathBuf> {
    let canonical = fs::canonicalize(dir)?;
    let raw = canonical.to_string_lossy();
    if raw.starts_with(r"\\?\") {
        return Ok(canonical);
    }
    let normalized = raw.replace('/', r"\");
    if let Some(unc) = normalized.strip_prefix(r"\\") {
        Ok(PathBuf::from(format!(r"\\?\UNC\{unc}")))
    } else {
        Ok(PathBuf::from(format!(r"\\?\{normalized}")))
    }
}

#[cfg(windows)]
fn delete_windows_reserved_entry(p: &Path) -> Result<(), String> {
    let file_name = p
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("无效路径：{}", p.display()))?;
    let parent = p
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| format!("无法确定父目录：{}", p.display()))?;

    let verbatim_parent = ensure_verbatim_dir(parent).map_err(|e| e.to_string())?;
    let verbatim_target = verbatim_parent.join(file_name);
    fs::symlink_metadata(&verbatim_target).map_err(|e| e.to_string())?;

    let normal_parent = strip_verbatim_prefix(&verbatim_parent);
    let safe_label: String = file_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(24)
        .collect();
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let pid = std::process::id();

    let mut chosen_name = None;
    for attempt in 0..32u32 {
        let candidate = format!(".codev-trash-{safe_label}-{stamp}-{pid}-{attempt}");
        if fs::symlink_metadata(verbatim_parent.join(&candidate)).is_err() {
            chosen_name = Some(candidate);
            break;
        }
    }
    let temp_name = chosen_name.ok_or_else(|| "无法生成临时文件名以移入回收站".to_string())?;
    let verbatim_temp = verbatim_parent.join(&temp_name);
    let normal_temp = normal_parent.join(&temp_name);

    fs::rename(&verbatim_target, &verbatim_temp)
        .map_err(|e| format!("准备移入回收站失败：{e}"))?;

    if let Err(e) = trash::delete(&normal_temp) {
        let _ = fs::rename(&verbatim_temp, &verbatim_target);
        return Err(format!("移入回收站失败：{e}"));
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// FsWatchService: 100ms sliding-window batch debounce broadcasting FsWatchBatch
// ---------------------------------------------------------------------------

const WATCH_DEBOUNCE: Duration = Duration::from_millis(100);
const WATCH_MAX_WINDOW: Duration = Duration::from_millis(800);

const SKIP_DIRS: &[&str] = &[
    // VCS
    ".git",
    ".hg",
    ".svn",
    ".jj",
    // JS / web
    "node_modules",
    "bower_components",
    ".pnpm-store",
    ".yarn",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".astro",
    ".vite",
    ".turbo",
    ".parcel-cache",
    ".angular",
    ".vercel",
    ".netlify",
    ".output",
    ".cache",
    // Rust
    "target",
    // Python
    "__pycache__",
    ".venv",
    "venv",
    ".tox",
    ".nox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".ipynb_checkpoints",
    ".eggs",
    // JVM / Gradle
    ".gradle",
    // .NET
    "obj",
    // Go / PHP
    "vendor",
    // Elixir
    "_build",
    "deps",
    // Dart / Flutter
    ".dart_tool",
    // Haskell
    "dist-newstyle",
    ".stack-work",
    // Swift / Zig
    ".build",
    "zig-cache",
    "zig-out",
    // CMake (CLion)
    "cmake-build-debug",
    "cmake-build-release",
    // IDE / coverage / infra
    ".idea",
    "coverage",
    ".nyc_output",
    ".terraform",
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

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.take();
        }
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
            let candidate = canonical_with_deleted_leaf(&resolved);
            let Some(key) = registered_watch_key(&inner.refcounts, &candidate) else {
                continue;
            };
            let current = inner.refcounts.get(&key).copied().unwrap_or(0);
            if current <= 1 {
                inner.refcounts.remove(&key);
                let _ = inner.watcher.unwatch(&key);
            } else {
                inner.refcounts.insert(key, current - 1);
            }
        }
        Ok(())
    }
}

fn registered_watch_key(refcounts: &HashMap<PathBuf, usize>, path: &Path) -> Option<PathBuf> {
    if refcounts.contains_key(path) {
        return Some(path.to_path_buf());
    }
    let display = to_canon(path);
    refcounts.keys().find(|key| to_canon(key) == display).cloned()
}

fn canonical_with_deleted_leaf(path: &Path) -> PathBuf {
    if let Ok(c) = fs::canonicalize(path) {
        return c;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(name);
        }
    }
    path.to_path_buf()
}

fn collect_event_paths(
    event: Event,
    dirty_dirs: &mut HashSet<String>,
    dirty_paths: &mut HashSet<String>,
) {
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
    for path in event.paths {
        dirty_paths.insert(to_canon(&path));
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().map(Path::to_path_buf).unwrap_or(path)
        };
        dirty_dirs.insert(to_canon(&dir));
    }
}

fn debounce_loop(rx: mpsc::Receiver<notify::Result<Event>>, tx: broadcast::Sender<FsWatchBatch>) {
    let mut dirty_dirs = HashSet::<String>::new();
    let mut dirty_paths = HashSet::<String>::new();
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
                    if !dirty_dirs.is_empty() || !dirty_paths.is_empty() {
                        let mut dirs: Vec<String> = dirty_dirs.drain().collect();
                        let mut paths: Vec<String> = dirty_paths.drain().collect();
                        dirs.sort();
                        paths.sort();
                        let _ = tx.send(FsWatchBatch { dirs, paths });
                    }
                    window_start = None;
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            },
        };
        if let Ok(event) = msg {
            let before = dirty_paths.len();
            collect_event_paths(event, &mut dirty_dirs, &mut dirty_paths);
            if dirty_paths.len() > before && window_start.is_none() {
                window_start = Some(Instant::now());
            }
            if window_start.is_some_and(|s| s.elapsed() >= WATCH_MAX_WINDOW)
                && (!dirty_dirs.is_empty() || !dirty_paths.is_empty())
            {
                let mut dirs: Vec<String> = dirty_dirs.drain().collect();
                let mut paths: Vec<String> = dirty_paths.drain().collect();
                dirs.sort();
                paths.sort();
                let _ = tx.send(FsWatchBatch { dirs, paths });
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
        assert_eq!(
            batch.paths,
            vec![
                "a/file1.rs".to_string(),
                "a/file2.rs".to_string(),
                "a/file3.rs".to_string(),
                "b/file4.rs".to_string(),
            ]
        );
        drop(raw_tx);
        handle.join().unwrap();
    }

    #[test]
    fn natural_cmp_orders_numerically_and_case_insensitively() {
        let mut names = vec!["10-x.md", "2-x.md", "1-x.md"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["1-x.md", "2-x.md", "10-x.md"]);
        assert_eq!(natural_cmp("Apple", "apple"), Ordering::Equal);
        assert_eq!(natural_cmp("007", "7"), Ordering::Greater);
        assert_eq!(natural_cmp("7", "007"), Ordering::Less);
    }

    #[test]
    fn deleted_directory_releases_canonical_watch() {
        let dir = TempDir::new().unwrap();
        let child = dir.path().join("child");
        fs::create_dir(&child).unwrap();
        let canonical = fs::canonicalize(&child).unwrap();
        let mut refcounts = HashMap::new();
        refcounts.insert(canonical.clone(), 1);
        fs::remove_dir(&child).unwrap();
        let candidate = canonical_with_deleted_leaf(&child);
        assert_eq!(registered_watch_key(&refcounts, &candidate), Some(canonical));
    }

    #[test]
    fn skip_filter_matches_basename() {
        assert!(is_skipped(Path::new("/a/b/node_modules")));
        assert!(is_skipped(Path::new("/x/target")));
        assert!(is_skipped(Path::new("/p/obj")));
        assert!(!is_skipped(Path::new("/a/src")));
    }

    #[test]
    fn windows_reserved_name_detection() {
        assert!(is_windows_reserved_name("CON"));
        assert!(is_windows_reserved_name("nul.txt"));
        assert!(is_windows_reserved_name("trailing."));
        assert!(is_windows_reserved_name("trailing "));
        assert!(!is_windows_reserved_name("normal.txt"));
    }
}
