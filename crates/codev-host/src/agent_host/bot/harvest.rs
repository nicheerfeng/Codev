//! Deterministic workspace evidence sampler for `codev bot harvest`.
//!
//! Runs read-only Git history / directory activity / doc claim extraction inside
//! `spawn_blocking`, and automatically snapshots current Bot docs (`max 3`) before distillation.
use super::snapshots::{snapshot_actor_docs, SnapshotCaptureResult};
use crate::agent_host::{bridge::lock, coordinator::Host};
use codev_db::bot::BotActorRow;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_CHAT_SIGNALS_BYTES: usize = 6 * 1024;
const MAX_DOC_EXCERPT_LINES: usize = 35;

#[derive(Clone, Debug, Default)]
pub struct HarvestOptions {
    pub days: u32,
    pub max_commits: usize,
    pub include_chats: bool,
}

impl HarvestOptions {
    pub fn normalized(mut self) -> Self {
        if self.days == 0 {
            self.days = 90;
        }
        self.days = self.days.clamp(7, 365);
        if self.max_commits == 0 {
            self.max_commits = 200;
        }
        self.max_commits = self.max_commits.clamp(20, 500);
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountedItem {
    pub path: String,
    pub count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitBrief {
    pub hash: String,
    pub date: String,
    pub subject: String,
    pub file_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocClaimExcerpt {
    pub file: String,
    pub excerpt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSignal {
    pub session_id: String,
    pub session_title: String,
    pub excerpt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarvestEvidence {
    pub actor_id: String,
    pub workspace_id: String,
    pub workspace_cwd: String,
    pub is_git_repo: bool,
    pub window_days: u32,
    pub snapshot: SnapshotCaptureResult,
    pub commit_count: usize,
    pub hot_dirs: Vec<CountedItem>,
    pub hot_files: Vec<CountedItem>,
    pub friction_commits: Vec<CommitBrief>,
    pub major_commits: Vec<CommitBrief>,
    pub recent_commits: Vec<CommitBrief>,
    pub detected_commands: Vec<String>,
    pub top_level_entries: Vec<String>,
    pub doc_claims: Vec<DocClaimExcerpt>,
    pub chat_signals: Vec<ChatSignal>,
}

fn run_git_log(cwd: &Path, days: u32, max_commits: usize) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args([
            "log",
            "--no-merges",
            &format!("--max-count={max_commits}"),
            &format!("--since={days}.days"),
            "--name-only",
            "--date=short",
            "--pretty=format:===COMMIT===%h|%ad|%s",
            "--",
        ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn is_friction_subject(subject: &str) -> bool {
    let lower = subject.to_lowercase();
    lower.starts_with("fix")
        || lower.starts_with("revert")
        || lower.starts_with("hotfix")
        || lower.contains("bug")
        || lower.contains("修复")
        || lower.contains("回退")
        || lower.contains("修正")
}

struct GitSample {
    commit_count: usize,
    hot_dirs: Vec<CountedItem>,
    hot_files: Vec<CountedItem>,
    friction_commits: Vec<CommitBrief>,
    major_commits: Vec<CommitBrief>,
    recent_commits: Vec<CommitBrief>,
}

fn parse_git_log(raw: &str) -> GitSample {
    let mut file_counts: HashMap<String, usize> = HashMap::new();
    let mut dir_counts: HashMap<String, usize> = HashMap::new();
    let mut commits: Vec<CommitBrief> = Vec::new();

    for block in raw.split("===COMMIT===").skip(1) {
        let mut lines = block.lines();
        let Some(header) = lines.next() else {
            continue;
        };
        let mut parts = header.splitn(3, '|');
        let hash = parts.next().unwrap_or("").trim().to_string();
        let date = parts.next().unwrap_or("").trim().to_string();
        let subject = parts.next().unwrap_or("").trim().to_string();
        if hash.is_empty() {
            continue;
        }
        let mut file_count = 0usize;
        for line in lines {
            let file = line.trim();
            if file.is_empty() {
                continue;
            }
            file_count += 1;
            *file_counts.entry(file.to_string()).or_insert(0) += 1;
            let dir = top_dir_bucket(file);
            *dir_counts.entry(dir).or_insert(0) += 1;
        }
        commits.push(CommitBrief {
            hash,
            date,
            subject,
            file_count,
        });
    }

    let commit_count = commits.len();
    let hot_dirs = top_counted(dir_counts, 10);
    let hot_files = top_counted(file_counts, 12);
    let friction_commits: Vec<CommitBrief> = commits
        .iter()
        .filter(|c| is_friction_subject(&c.subject))
        .take(12)
        .cloned()
        .collect();
    let mut major_commits: Vec<CommitBrief> = commits
        .iter()
        .filter(|c| c.file_count >= 12)
        .cloned()
        .collect();
    major_commits.sort_by_key(|b| std::cmp::Reverse(b.file_count));
    major_commits.truncate(8);
    let recent_commits: Vec<CommitBrief> = commits.into_iter().take(15).collect();

    GitSample {
        commit_count,
        hot_dirs,
        hot_files,
        friction_commits,
        major_commits,
        recent_commits,
    }
}

fn top_dir_bucket(file: &str) -> String {
    let segs: Vec<&str> = file.split('/').collect();
    match segs.len() {
        0 | 1 => ".".into(),
        2 => segs[0].into(),
        _ => format!("{}/{}", segs[0], segs[1]),
    }
}

fn top_counted(map: HashMap<String, usize>, limit: usize) -> Vec<CountedItem> {
    let mut items: Vec<CountedItem> = map
        .into_iter()
        .map(|(path, count)| CountedItem { path, count })
        .collect();
    items.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.path.cmp(&b.path)));
    items.truncate(limit);
    items
}

fn detect_project_commands(cwd: &Path) -> Vec<String> {
    let mut commands = Vec::new();
    let pkg_path = cwd.join("package.json");
    if let Ok(raw) = std::fs::read_to_string(&pkg_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(scripts) = val.get("scripts").and_then(|v| v.as_object()) {
                for (name, script) in scripts.iter().take(12) {
                    if let Some(s) = script.as_str() {
                        commands.push(format!("npm/pnpm {name}: {s}"));
                    }
                }
            }
        }
    }
    if cwd.join("Cargo.toml").is_file() {
        commands.push("cargo: Cargo.toml detected".into());
    }
    if cwd.join("pyproject.toml").is_file() {
        commands.push("python: pyproject.toml detected".into());
    }
    commands
}

fn list_top_level_entries(cwd: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(cwd) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') && name != ".agents" && name != ".github" {
            continue;
        }
        if matches!(name.as_str(), "node_modules" | "target" | "dist" | "build") {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        out.push(if is_dir { format!("{name}/") } else { name });
    }
    out.sort();
    out.truncate(24);
    out
}

fn read_doc_claims(cwd: &Path) -> Vec<DocClaimExcerpt> {
    let candidates = ["AGENTS.md", "CLAUDE.md", "CODEV.md", "README.md"];
    let mut out = Vec::new();
    for name in candidates {
        let path = cwd.join(name);
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let excerpt: String = raw
            .lines()
            .take(MAX_DOC_EXCERPT_LINES)
            .collect::<Vec<_>>()
            .join("\n");
        if !excerpt.trim().is_empty() {
            out.push(DocClaimExcerpt {
                file: name.into(),
                excerpt,
            });
        }
    }
    out
}

fn looks_like_correction(text: &str) -> bool {
    let trimmed = text.trim();
    let chars = trimmed.chars().count();
    if !(6..=360).contains(&chars) {
        return false;
    }
    let cues = [
        "不要", "别", "错了", "不对", "改成", "重来", "注意", "记住", "以后", "统一", "简化",
        "删掉", "去掉", "放松", "先", "必须", "禁止", "prefer", "avoid", "don't", "never",
        "instead", "always",
    ];
    let lower = trimmed.to_lowercase();
    cues.iter().any(|cue| lower.contains(cue))
}

fn collect_chat_signals(host: &Host, workspace_id: &str) -> Vec<ChatSignal> {
    let state = lock(&host.state);
    let mut sessions: Vec<_> = state
        .sessions
        .values()
        .filter(|s| s.binding.workspace_id == workspace_id && !s.binding.archived)
        .collect();
    sessions.sort_by_key(|b| std::cmp::Reverse(b.binding.updated_at));

    let mut signals = Vec::new();
    let mut used_bytes = 0usize;
    for session in sessions.into_iter().take(8) {
        for msg in session.messages.iter().rev() {
            if msg.role != "user" {
                continue;
            }
            let text = msg.text.trim();
            if !looks_like_correction(text) {
                continue;
            }
            let excerpt: String = text.chars().take(220).collect();
            if used_bytes + excerpt.len() > MAX_CHAT_SIGNALS_BYTES {
                return signals;
            }
            used_bytes += excerpt.len();
            signals.push(ChatSignal {
                session_id: session.binding.id.clone(),
                session_title: session.binding.title.clone(),
                excerpt,
            });
            if signals.len() >= 18 {
                return signals;
            }
        }
    }
    signals
}

pub async fn collect_workspace_harvest(
    host: &Host,
    actor: &BotActorRow,
    opts: HarvestOptions,
) -> Result<HarvestEvidence, String> {
    let opts = opts.normalized();

    // Always capture rolling snapshots (max 3 per doc) before distillation starts.
    let snapshot = snapshot_actor_docs(host, actor, "pre_harvest").await?;

    let cwd = {
        let state = lock(&host.state);
        state
            .workspaces
            .get(&actor.workspace_id)
            .map(|w| w.cwd.clone())
            .unwrap_or_default()
    };
    let cwd_path = if cwd.trim().is_empty() {
        PathBuf::from(&actor.home_dir)
    } else {
        PathBuf::from(&cwd)
    };

    let days = opts.days;
    let max_commits = opts.max_commits;
    let cwd_clone = cwd_path.clone();

    let (is_git_repo, git_sample, detected_commands, top_level_entries, doc_claims) =
        tokio::task::spawn_blocking(move || {
            let has_git = cwd_clone.join(".git").exists();
            let git_sample = if has_git {
                run_git_log(&cwd_clone, days, max_commits).map(|raw| parse_git_log(&raw))
            } else {
                None
            };
            let is_git = git_sample.is_some();
            let sample = git_sample.unwrap_or(GitSample {
                commit_count: 0,
                hot_dirs: Vec::new(),
                hot_files: Vec::new(),
                friction_commits: Vec::new(),
                major_commits: Vec::new(),
                recent_commits: Vec::new(),
            });
            let commands = detect_project_commands(&cwd_clone);
            let entries = list_top_level_entries(&cwd_clone);
            let claims = read_doc_claims(&cwd_clone);
            (is_git, sample, commands, entries, claims)
        })
        .await
        .map_err(|e| format!("采样工作区证据失败：{e}"))?;

    let chat_signals = if opts.include_chats && !actor.workspace_id.is_empty() {
        collect_chat_signals(host, &actor.workspace_id)
    } else {
        Vec::new()
    };

    Ok(HarvestEvidence {
        actor_id: actor.id.clone(),
        workspace_id: actor.workspace_id.clone(),
        workspace_cwd: cwd,
        is_git_repo,
        window_days: days,
        snapshot,
        commit_count: git_sample.commit_count,
        hot_dirs: git_sample.hot_dirs,
        hot_files: git_sample.hot_files,
        friction_commits: git_sample.friction_commits,
        major_commits: git_sample.major_commits,
        recent_commits: git_sample.recent_commits,
        detected_commands,
        top_level_entries,
        doc_claims,
        chat_signals,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_log_hotspots_and_friction() {
        let sample = "\
===COMMIT===a1b2c3d|2026-12-24|fix(bot): prevent white box flash
src/modules/agent/bot/BotOrb.tsx
src/shared/bot-orb/orbCore.css

===COMMIT===d4e5f6a|2026-12-23|feat(host): add harvest sampler
crates/codev-host/src/agent_host/bot/harvest.rs
src/modules/agent/bot/BotOrb.tsx
";
        let parsed = parse_git_log(sample);
        assert_eq!(parsed.commit_count, 2);
        assert_eq!(parsed.friction_commits.len(), 1);
        assert_eq!(parsed.friction_commits[0].hash, "a1b2c3d");
        assert_eq!(parsed.hot_files[0].path, "src/modules/agent/bot/BotOrb.tsx");
        assert_eq!(parsed.hot_files[0].count, 2);
    }

    #[test]
    fn detects_user_correction_cues() {
        assert!(looks_like_correction("不要把配置散落到多个文件，统一收口"));
        assert!(!looks_like_correction("ok"));
    }
}
