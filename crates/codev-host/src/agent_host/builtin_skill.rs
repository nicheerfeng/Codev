//! Shared helpers for Codev built-in CLI skills (`session`, `web`, `agent`).
use axum::http::HeaderMap;
use std::path::{Path, PathBuf};

/// Materialize an embedded `SKILL.md` under `<base_dir>/skills/<skill_dir_name>/SKILL.md`
/// only when missing or content changed.
pub(super) async fn ensure_skill_file(
    base_dir: &Path,
    skill_dir_name: &str,
    guide: &str,
) -> Result<PathBuf, String> {
    let path = base_dir
        .join("skills")
        .join(skill_dir_name)
        .join("SKILL.md");
    if tokio::fs::read_to_string(&path).await.ok().as_deref() != Some(guide) {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| e.to_string())?;
        }
        tokio::fs::write(&path, guide)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Resolve the current executable path formatted for cross-platform display in prompts.
pub(super) fn current_exe_display() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(super::metadata::display_path(&exe))
}

/// Parse the loopback port and per-runtime bearer secret injected into agent subprocesses.
pub(super) fn read_loopback_env(missing_msg: &str) -> Result<(u16, String), String> {
    std::env::var("CODEV_SESSION_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|p| *p != 0)
        .zip(std::env::var(super::session_refs::ACCESS_ENV).ok())
        .ok_or_else(|| missing_msg.to_owned())
}

/// Extract a Bearer token from HTTP Authorization headers.
pub(super) fn extract_bearer_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
}

/// Strip a trailing `\n\n<open_tag>\n...\n<close_tag>` block from a prompt string.
pub(super) fn strip_trailing_block<'a>(
    text: &'a str,
    open_tag: &str,
    close_tag: &str,
) -> &'a str {
    let trimmed = text.trim_end();
    let suffix = format!("\n{close_tag}");
    let prefix = format!("\n\n{open_tag}\n");
    if let Some(without_close) = trimmed.strip_suffix(&suffix) {
        if let Some((body, _)) = without_close.rsplit_once(&prefix) {
            return body;
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::strip_trailing_block;

    #[test]
    fn strips_trailing_tag_block_cleanly() {
        let raw = "hello world\n\n<codev-agent>\nfoo\nbar\n</codev-agent>  ";
        assert_eq!(
            strip_trailing_block(raw, "<codev-agent>", "</codev-agent>"),
            "hello world"
        );
        let unchanged = "hello <codev-agent>\ninline\n</codev-agent> after";
        assert_eq!(
            strip_trailing_block(unchanged, "<codev-agent>", "</codev-agent>"),
            unchanged
        );
    }
}
