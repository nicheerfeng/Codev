mod branches_worktrees;
mod stage_diff;
#[cfg(test)]
mod tests;

use super::process::{
    classify_error, command, git, git_binary, git_bytes, git_with_stdin, has_head,
    run_raw, PromptPolicy, VcsError, VcsErrorCode, MAX_DIFF_BYTES, MAX_STATUS_ENTRIES,
};
use super::types::*;
use std::collections::{BTreeMap, HashMap};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const READ_TIMEOUT: Duration = Duration::from_secs(12);
const WRITE_TIMEOUT: Duration = Duration::from_secs(60);
const COMMIT_TIMEOUT: Duration = Duration::from_secs(300);
const REMOTE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug)]
pub(super) struct TurnBaselineRecord {
    pub(super) turn_id: String,
    pub(super) worktree_root: String,
    pub(super) head_oid: String,
    pub(super) dirty_paths: HashMap<String, String>,
    pub(super) dirty_before: usize,
}

#[derive(Clone, Debug)]
struct CachedRepoMeta {
    remotes: Vec<VcsRemoteInfo>,
    author_configured: bool,
    expires_at: std::time::Instant,
}

const REPO_META_TTL: Duration = Duration::from_secs(30);

pub(super) fn collect_numstat(repo: &Path, args: &[&str]) -> HashMap<String, (usize, usize)> {
    let mut map = HashMap::new();
    let Ok(out) = git(repo, args, PromptPolicy::SilentRead, Duration::from_secs(4)) else {
        return map;
    };
    for line in out.lines() {
        let mut parts = line.splitn(3, '\t');
        let Some(add_str) = parts.next() else {
            continue;
        };
        let Some(del_str) = parts.next() else {
            continue;
        };
        let Some(path) = parts.next() else {
            continue;
        };
        let additions = add_str.trim().parse::<usize>().unwrap_or(0);
        let deletions = del_str.trim().parse::<usize>().unwrap_or(0);
        let clean_path = path.rsplit(" => ").next().unwrap_or(path).trim();
        let norm_path = if clean_path.contains('{') && clean_path.contains(" => ") && clean_path.ends_with('}') {
            // git rename notation: prefix/{old => new}suffix
            if let Some(open) = clean_path.find('{') {
                let prefix = &clean_path[..open];
                let inner = &clean_path[open + 1..clean_path.len() - 1];
                if let Some((_old, new_and_suffix)) = inner.split_once(" => ") {
                    format!("{prefix}{new_and_suffix}")
                } else {
                    clean_path.to_string()
                }
            } else {
                clean_path.to_string()
            }
        } else {
            clean_path.to_string()
        };
        map.insert(norm_path, (additions, deletions));
    }
    map
}

pub(super) fn count_untracked_lines(path: &Path) -> usize {
    let Ok(meta) = std::fs::metadata(path) else {
        return 0;
    };
    if !meta.is_file() || meta.len() > 2 * 1024 * 1024 {
        return 0;
    }
    let Ok(bytes) = std::fs::read(path) else {
        return 0;
    };
    if bytes.contains(&0) {
        return 0;
    }
    String::from_utf8_lossy(&bytes).lines().count()
}

#[derive(Clone)]
pub struct VcsService {
    snapshot_seq: Arc<AtomicU64>,
    snapshots: Arc<Mutex<HashMap<String, VcsSnapshot>>>,
    repo_meta_cache: Arc<Mutex<HashMap<String, CachedRepoMeta>>>,
    write_slots: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    pub(super) turn_baselines: Arc<Mutex<HashMap<String, TurnBaselineRecord>>>,
    pub(super) suppressed_turns: Arc<Mutex<HashMap<String, String>>>,
}

impl Default for VcsService {
    fn default() -> Self {
        Self {
            snapshot_seq: Arc::new(AtomicU64::new(1)),
            snapshots: Arc::new(Mutex::new(HashMap::new())),
            repo_meta_cache: Arc::new(Mutex::new(HashMap::new())),
            write_slots: Arc::new(Mutex::new(HashMap::new())),
            turn_baselines: Arc::new(Mutex::new(HashMap::new())),
            suppressed_turns: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

fn canon_path(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path).map_err(|e| format!("无法解析路径 {}: {e}", path.display()))
}

fn display_path(path: &Path) -> String {
    crate::util::to_canon(path)
}

fn path_key(path: &Path) -> String {
    let text = display_path(path).trim_end_matches('/').to_string();
    #[cfg(windows)]
    {
        text.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        text
    }
}

/// Resolve `.git` directory or worktree `.git` file (`gitdir:` + `commondir`) without trusting arbitrary traversal.
pub fn resolve_repo_context(input: &Path) -> Result<Option<VcsRepoContext>, String> {
    if !input.exists() {
        return Ok(None);
    }
    let canon = canon_path(input)?;
    let mut cursor = canon.as_path();
    let dot_git = loop {
        let candidate = cursor.join(".git");
        if candidate.exists() {
            break candidate;
        }
        match cursor.parent() {
            Some(parent) => cursor = parent,
            None => return Ok(None),
        }
    };
    let worktree_root_path = dot_git
        .parent()
        .ok_or_else(|| "无效的仓库根目录".to_string())?;
    let (git_dir_path, common_git_dir_path, is_worktree) = if dot_git.is_dir() {
        let g = canon_path(&dot_git)?;
        (g.clone(), g, false)
    } else if dot_git.is_file() {
        let raw = std::fs::read_to_string(&dot_git).map_err(|e| e.to_string())?;
        let gitdir_spec = raw
            .lines()
            .find_map(|line| line.trim().strip_prefix("gitdir:"))
            .map(str::trim)
            .ok_or_else(|| "Worktree .git 文件缺少 gitdir 字段".to_string())?;
        let raw_git_dir = PathBuf::from(gitdir_spec);
        let resolved_git_dir = if raw_git_dir.is_absolute() {
            canon_path(&raw_git_dir)?
        } else {
            canon_path(&worktree_root_path.join(raw_git_dir))?
        };
        let commondir_file = resolved_git_dir.join("commondir");
        let common = if commondir_file.is_file() {
            let rel = std::fs::read_to_string(&commondir_file)
                .map_err(|e| e.to_string())?
                .trim()
                .to_string();
            let rel_path = PathBuf::from(rel);
            if rel_path.is_absolute() {
                canon_path(&rel_path)?
            } else {
                canon_path(&resolved_git_dir.join(rel_path))?
            }
        } else {
            resolved_git_dir.clone()
        };
        let is_wt = resolved_git_dir != common;
        (resolved_git_dir, common, is_wt)
    } else {
        return Ok(None);
    };

    let repo_name = common_git_dir_path
        .parent()
        .and_then(|p| p.file_name())
        .or_else(|| worktree_root_path.file_name())
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| display_path(worktree_root_path));

    Ok(Some(VcsRepoContext {
        worktree_root: display_path(worktree_root_path),
        common_git_dir: display_path(&common_git_dir_path),
        git_dir: display_path(&git_dir_path),
        is_worktree,
        repo_name,
    }))
}

async fn ensure_repo_context_async(root: &str) -> Result<VcsRepoContext, String> {
    let owned = root.to_owned();
    tokio::task::spawn_blocking(move || ensure_repo_context(Path::new(&owned)))
        .await
        .map_err(|e| e.to_string())?
}

pub fn ensure_repo_context(input: &Path) -> Result<VcsRepoContext, String> {
    resolve_repo_context(input)?.ok_or_else(|| {
        VcsError::new(
            VcsErrorCode::NotARepo,
            "当前目录不是 Git 仓库",
            "可以在 Git 面板点击初始化 Git 仓库。",
        )
        .to_wire()
    })
}

fn validate_git_ref(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{label}不能为空"));
    }
    if trimmed.starts_with('-') {
        return Err(format!("{label}不能以 '-' 开头"));
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) || trimmed.chars().any(char::is_whitespace) {
        return Err(format!("{label}包含非法空白或控制字符"));
    }
    Ok(trimmed.to_string())
}

fn validate_rel_path(rel: &str) -> Result<String, String> {
    let trimmed = rel.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("文件路径不能为空".into());
    }
    let p = Path::new(&trimmed);
    if p.is_absolute() {
        return Err("只允许传入仓库内相对路径".into());
    }
    for comp in p.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(format!("非法仓库路径：{trimmed}"));
        }
    }
    Ok(trimmed)
}

fn detect_repo_state(git_dir: &Path, branch: &str, empty: bool, detached: bool) -> String {
    if git_dir.join("MERGE_HEAD").exists() {
        "Merging".into()
    } else if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
        "Rebasing".into()
    } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
        "CherryPicking".into()
    } else if git_dir.join("REVERT_HEAD").exists() {
        "Reverting".into()
    } else if empty && branch.is_empty() {
        "Empty".into()
    } else if detached {
        "Detached".into()
    } else {
        "Normal".into()
    }
}

fn format_bytes_capped(bytes: &[u8]) -> (String, bool, bool) {
    let sample_len = bytes.len().min(8192);
    if bytes[..sample_len].contains(&0) {
        return (String::new(), false, true);
    }
    if bytes.len() > MAX_DIFF_BYTES {
        let text = String::from_utf8_lossy(&bytes[..MAX_DIFF_BYTES]).into_owned();
        return (text, true, false);
    }
    (String::from_utf8_lossy(bytes).into_owned(), false, false)
}

struct ParsedPorcelainV2 {
    entries: Vec<VcsEntry>,
    counts: VcsCounts,
    truncated: bool,
    head_oid: String,
    branch: String,
    detached: bool,
    has_commit: bool,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
}

pub(crate) fn parse_status_z(raw: &str) -> (Vec<VcsEntry>, VcsCounts, bool) {
    let mut tokens = raw.split('\0').peekable();
    let mut entries = Vec::new();
    let mut counts = VcsCounts::default();
    let mut truncated = false;

    while let Some(token) = tokens.next() {
        if token.len() < 4 {
            continue;
        }
        if entries.len() >= MAX_STATUS_ENTRIES {
            truncated = true;
            break;
        }
        let bytes = token.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let path = &token[3..];
        let rename_from = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            tokens.next().filter(|s| !s.is_empty()).map(str::to_string)
        } else {
            None
        };
        let untracked = x == '?' && y == '?';
        let conflicted = matches!(
            (x, y),
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D')
        );
        let staged = !untracked && !conflicted && x != ' ';
        let unstaged = !untracked && !conflicted && y != ' ';
        if conflicted {
            counts.conflicted += 1;
        } else {
            if staged {
                counts.staged += 1;
            }
            if untracked {
                counts.untracked += 1;
            } else if unstaged {
                counts.modified += 1;
            }
        }
        entries.push(VcsEntry {
            path: path.to_string(),
            index_status: x.to_string(),
            worktree_status: y.to_string(),
            staged,
            unstaged,
            untracked,
            conflicted,
            rename_from,
        });
    }
    (entries, counts, truncated)
}

fn map_v2_xy(xy: &str) -> (char, char) {
    let bytes = xy.as_bytes();
    let x = bytes.first().copied().map(|b| if b == b'.' { ' ' } else { b as char }).unwrap_or(' ');
    let y = bytes.get(1).copied().map(|b| if b == b'.' { ' ' } else { b as char }).unwrap_or(' ');
    (x, y)
}

fn parse_porcelain_v2_z(raw: &str) -> ParsedPorcelainV2 {
    let records: Vec<&str> = raw.split('\0').filter(|r| !r.is_empty()).collect();
    let mut entries = Vec::new();
    let mut counts = VcsCounts::default();
    let mut truncated = false;
    let mut head_oid = String::new();
    let mut branch = String::new();
    let mut detached = false;
    let mut has_commit = false;
    let mut upstream = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut idx = 0usize;

    while idx < records.len() {
        let record = records[idx];
        idx += 1;
        if let Some(oid) = record.strip_prefix("# branch.oid ") {
            if oid != "(initial)" {
                has_commit = true;
                head_oid = oid.chars().take(12).collect();
            }
            continue;
        }
        if let Some(head) = record.strip_prefix("# branch.head ") {
            if head == "(detached)" {
                detached = true;
            } else if !head.is_empty() {
                branch = head.to_string();
            }
            continue;
        }
        if let Some(up) = record.strip_prefix("# branch.upstream ") {
            let trimmed = up.trim();
            if !trimmed.is_empty() {
                upstream = Some(trimmed.to_string());
            }
            continue;
        }
        if let Some(ab) = record.strip_prefix("# branch.ab ") {
            let mut parts = ab.split_whitespace();
            ahead = parts
                .next()
                .and_then(|s| s.strip_prefix('+'))
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0);
            behind = parts
                .next()
                .and_then(|s| s.strip_prefix('-'))
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0);
            continue;
        }

        if entries.len() >= MAX_STATUS_ENTRIES {
            truncated = true;
            if record.starts_with("2 ") && idx < records.len() {
                idx += 1;
            }
            continue;
        }

        let first = record.as_bytes().first().copied().unwrap_or_default();
        match first {
            b'?' => {
                let path = record.get(2..).unwrap_or_default();
                if path.is_empty() {
                    continue;
                }
                counts.untracked += 1;
                entries.push(VcsEntry {
                    path: path.to_string(),
                    index_status: "?".into(),
                    worktree_status: "?".into(),
                    staged: false,
                    unstaged: false,
                    untracked: true,
                    conflicted: false,
                    rename_from: None,
                });
            }
            b'1' => {
                // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
                let parts: Vec<&str> = record.splitn(9, ' ').collect();
                if parts.len() < 9 {
                    continue;
                }
                let (x, y) = map_v2_xy(parts[1]);
                let staged = x != ' ';
                let unstaged = y != ' ';
                if staged {
                    counts.staged += 1;
                }
                if unstaged {
                    counts.modified += 1;
                }
                entries.push(VcsEntry {
                    path: parts[8].to_string(),
                    index_status: x.to_string(),
                    worktree_status: y.to_string(),
                    staged,
                    unstaged,
                    untracked: false,
                    conflicted: false,
                    rename_from: None,
                });
            }
            b'2' => {
                // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
                let parts: Vec<&str> = record.splitn(10, ' ').collect();
                let orig = records.get(idx).copied().unwrap_or_default();
                if idx < records.len() {
                    idx += 1;
                }
                if parts.len() < 10 {
                    continue;
                }
                let (x, y) = map_v2_xy(parts[1]);
                let staged = x != ' ';
                let unstaged = y != ' ';
                if staged {
                    counts.staged += 1;
                }
                if unstaged {
                    counts.modified += 1;
                }
                entries.push(VcsEntry {
                    path: parts[9].to_string(),
                    index_status: x.to_string(),
                    worktree_status: y.to_string(),
                    staged,
                    unstaged,
                    untracked: false,
                    conflicted: false,
                    rename_from: (!orig.is_empty()).then(|| orig.to_string()),
                });
            }
            b'u' => {
                // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
                let parts: Vec<&str> = record.splitn(11, ' ').collect();
                if parts.len() < 11 {
                    continue;
                }
                let (x, y) = map_v2_xy(parts[1]);
                counts.conflicted += 1;
                entries.push(VcsEntry {
                    path: parts[10].to_string(),
                    index_status: x.to_string(),
                    worktree_status: y.to_string(),
                    staged: false,
                    unstaged: false,
                    untracked: false,
                    conflicted: true,
                    rename_from: None,
                });
            }
            _ => {}
        }
    }

    ParsedPorcelainV2 {
        entries,
        counts,
        truncated,
        head_oid,
        branch,
        detached,
        has_commit,
        upstream,
        ahead,
        behind,
    }
}

fn parse_remotes(repo: &Path) -> Vec<VcsRemoteInfo> {
    let Ok(out) = git(
        repo,
        &["remote", "-v"],
        PromptPolicy::SilentRead,
        Duration::from_secs(4),
    ) else {
        return vec![];
    };
    let mut map: BTreeMap<String, VcsRemoteInfo> = BTreeMap::new();
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let (Some(name), Some(url), Some(kind)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let entry = map.entry(name.to_string()).or_insert_with(|| VcsRemoteInfo {
            name: name.to_string(),
            fetch_url: String::new(),
            push_url: String::new(),
        });
        if kind.contains("fetch") {
            entry.fetch_url = url.to_string();
        } else if kind.contains("push") {
            entry.push_url = url.to_string();
        }
    }
    map.into_values().collect()
}

pub(super) fn read_git_config(repo: Option<&Path>, key: &str) -> Option<String> {
    let cmd = if let Some(cwd) = repo {
        command(cwd, &["config", "--get", key], PromptPolicy::SilentRead, false)
    } else {
        let mut c = std::process::Command::new(git_binary());
        c.args(["config", "--global", "--get", key]);
        crate::proc::hide_console(&mut c);
        c
    };
    let (ok, out, _) = run_raw(cmd, None, Duration::from_secs(3)).ok()?;
    if !ok {
        return None;
    }
    let text = String::from_utf8_lossy(&out).trim().to_string();
    (!text.is_empty()).then_some(text)
}

fn parse_ref_badges(raw_refs: &str, _head_branch: &str) -> Vec<VcsRefBadge> {
    if raw_refs.trim().is_empty() {
        return vec![];
    }
    raw_refs
        .split(',')
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(|token| {
            if let Some(target) = token.strip_prefix("HEAD -> ") {
                VcsRefBadge {
                    label: format!("HEAD -> {}", target.trim()),
                    kind: "head".into(),
                }
            } else if token == "HEAD" {
                VcsRefBadge {
                    label: "HEAD".into(),
                    kind: "head".into(),
                }
            } else if let Some(tag) = token.strip_prefix("tag: ") {
                VcsRefBadge {
                    label: tag.trim().to_string(),
                    kind: "tag".into(),
                }
            } else if token.contains('/') && !token.starts_with("feat/") && !token.starts_with("fix/") && !token.starts_with("codev/") {
                VcsRefBadge {
                    label: token.to_string(),
                    kind: "remote".into(),
                }
            } else {
                VcsRefBadge {
                    label: token.to_string(),
                    kind: "local".into(),
                }
            }
        })
        .collect()
}

fn slugify_branch_segment(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "task".into()
    } else {
        trimmed.chars().take(48).collect()
    }
}

impl VcsService {
    fn write_slot(&self, common_git_dir: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut slots = crate::util::lock_or_recover(&self.write_slots);
        slots
            .entry(common_git_dir.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn cached_snapshots(&self) -> Vec<VcsSnapshot> {
        crate::util::lock_or_recover(&self.snapshots)
            .values()
            .cloned()
            .collect()
    }

    pub fn cached_snapshot_for(&self, root: &str) -> Option<VcsSnapshot> {
        let ctx = resolve_repo_context(Path::new(root)).ok().flatten()?;
        crate::util::lock_or_recover(&self.snapshots)
            .get(&path_key(Path::new(&ctx.worktree_root)))
            .cloned()
    }

    fn cached_or_load_repo_meta(
        &self,
        repo: &Path,
        common_git_dir: &str,
    ) -> (Vec<VcsRemoteInfo>, bool) {
        let now = std::time::Instant::now();
        if let Some(cached) = crate::util::lock_or_recover(&self.repo_meta_cache)
            .get(common_git_dir)
            .filter(|entry| entry.expires_at > now)
            .cloned()
        {
            return (cached.remotes, cached.author_configured);
        }
        let remotes = parse_remotes(repo);
        let author_configured = read_git_config(Some(repo), "user.name").is_some()
            && read_git_config(Some(repo), "user.email").is_some();
        crate::util::lock_or_recover(&self.repo_meta_cache).insert(
            common_git_dir.to_string(),
            CachedRepoMeta {
                remotes: remotes.clone(),
                author_configured,
                expires_at: std::time::Instant::now() + REPO_META_TTL,
            },
        );
        (remotes, author_configured)
    }

    pub fn invalidate_repo_meta(&self, root: Option<&str>) {
        if let Some(r) = root {
            if let Ok(Some(ctx)) = resolve_repo_context(Path::new(r)) {
                crate::util::lock_or_recover(&self.repo_meta_cache).remove(&ctx.common_git_dir);
                return;
            }
        }
        crate::util::lock_or_recover(&self.repo_meta_cache).clear();
    }

    pub fn snapshot(&self, root: &str) -> Result<Option<VcsSnapshot>, String> {
        let Some(ctx) = resolve_repo_context(Path::new(root))? else {
            return Ok(None);
        };
        let repo = PathBuf::from(&ctx.worktree_root);
        let git_dir = PathBuf::from(&ctx.git_dir);
        let raw_status = git(
            &repo,
            &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let parsed = parse_porcelain_v2_z(&raw_status);
        let empty = !parsed.has_commit && parsed.entries.is_empty();
        let branch = if !parsed.branch.is_empty() {
            parsed.branch.clone()
        } else if !parsed.head_oid.is_empty() {
            format!("HEAD@{}", parsed.head_oid)
        } else {
            "main".into()
        };
        let repo_state = detect_repo_state(&git_dir, &parsed.branch, empty, parsed.detached);
        let (remotes, author_configured) =
            self.cached_or_load_repo_meta(&repo, &ctx.common_git_dir);

        let snapshot = VcsSnapshot {
            snapshot_id: self.snapshot_seq.fetch_add(1, Ordering::Relaxed),
            worktree_root: ctx.worktree_root.clone(),
            common_git_dir: ctx.common_git_dir,
            is_worktree: ctx.is_worktree,
            repo_name: ctx.repo_name,
            repo_state,
            head_oid: parsed.head_oid,
            branch,
            detached: parsed.detached,
            empty,
            upstream: parsed.upstream,
            ahead: parsed.ahead,
            behind: parsed.behind,
            counts: parsed.counts,
            entries: parsed.entries,
            remotes,
            author_configured,
            truncated: parsed.truncated,
        };
        crate::util::lock_or_recover(&self.snapshots)
            .insert(path_key(Path::new(&snapshot.worktree_root)), snapshot.clone());
        Ok(Some(snapshot))
    }

}
