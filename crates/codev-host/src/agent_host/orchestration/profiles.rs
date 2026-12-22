//! Optional project-level subagent role presets under `<workspace>/.agents/subagents/*.yaml`.
use crate::agent_host::protocol::SubagentAccessMode;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const PROFILES_DIR: &str = ".agents/subagents";
const MAX_PROFILES: usize = 32;
const MAX_PROFILE_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentProfile {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<SubagentAccessMode>,
    #[serde(default, alias = "max_cost_usd", skip_serializing_if = "Option::is_none")]
    pub max_cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

pub(super) fn valid_profile_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn profiles_root(workspace_cwd: &Path) -> PathBuf {
    workspace_cwd.join(PROFILES_DIR)
}

fn read_profile_file(root_canonical: &Path, path: &Path) -> Result<SubagentProfile, String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| format!("读取角色预设失败：{e}"))?;
    if !meta.is_file() || meta.len() > MAX_PROFILE_BYTES {
        return Err("角色预设文件无效或过大".into());
    }
    let canonical = path.canonicalize().map_err(|_| "角色预设路径无效")?;
    if !canonical.starts_with(root_canonical) {
        return Err("角色预设路径越界".into());
    }
    let raw = std::fs::read_to_string(&canonical).map_err(|e| format!("读取角色预设失败：{e}"))?;
    let profile: SubagentProfile =
        serde_yaml::from_str(&raw).map_err(|e| format!("解析角色预设 YAML 失败：{e}"))?;
    if !valid_profile_name(&profile.name) {
        return Err("角色预设 name 仅允许字母、数字、-、_（最长 64 字符）".into());
    }
    Ok(profile)
}

pub(super) fn load_profile(workspace_cwd: &Path, profile_name: &str) -> Result<SubagentProfile, String> {
    if !valid_profile_name(profile_name) {
        return Err("无效的 profile 名称（仅允许字母、数字、-、_）".into());
    }
    let root = profiles_root(workspace_cwd);
    let root_canonical = root
        .canonicalize()
        .map_err(|_| format!("未找到角色预设目录：{PROFILES_DIR}"))?;
    for ext in ["yaml", "yml"] {
        let candidate = root.join(format!("{profile_name}.{ext}"));
        if candidate.is_file() {
            return read_profile_file(&root_canonical, &candidate);
        }
    }
    Err(format!("未找到角色预设：{profile_name}"))
}

pub(super) fn list_profiles(workspace_cwd: &Path) -> Vec<SubagentProfile> {
    let root = profiles_root(workspace_cwd);
    let Ok(root_canonical) = root.canonicalize() else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&root_canonical) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if out.len() >= MAX_PROFILES {
            break;
        }
        let path = entry.path();
        let is_yaml = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml"));
        if !is_yaml {
            continue;
        }
        if let Ok(profile) = read_profile_file(&root_canonical, &path) {
            out.push(profile);
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_valid_profile_and_blocks_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let profiles = dir.path().join(".agents/subagents");
        std::fs::create_dir_all(&profiles).unwrap();
        std::fs::write(
            profiles.join("reviewer.yaml"),
            "name: reviewer\nrole: code-reviewer\naccess: read_only\nmax_cost_usd: 0.5\ninstructions: Focus on bugs.\n",
        )
        .unwrap();
        let p = load_profile(dir.path(), "reviewer").unwrap();
        assert_eq!(p.name, "reviewer");
        assert_eq!(p.access, Some(SubagentAccessMode::ReadOnly));
        assert_eq!(p.max_cost_usd, Some(0.5));
        assert_eq!(list_profiles(dir.path()).len(), 1);
        assert!(load_profile(dir.path(), "../secret").is_err());
        assert!(load_profile(dir.path(), "a/b").is_err());
    }
}
