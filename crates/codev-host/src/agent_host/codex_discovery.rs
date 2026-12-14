//! Codex kernel & managed codex-acp adapter discovery and version ranking.
//! Keeps adapter (`codex-acp`) decoupled from the Codex binary (`codex`),
//! preferring the highest valid semver binary across managed tools, Codex
//! Desktop's auto-updater (`app-server-daemon`), standalone installers, and CLI.

use super::{
    metadata::display_path,
    protocol::{new_id, HarnessDescriptor},
    registry,
    semver::{compare_semver, extract_version, parse_semver},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, UNIX_EPOCH},
};

pub(super) const DEFAULT_CODEX_ACP_VERSION: &str = "2.14.1";
const CODEX_ACP_PACKAGE: &str = "@agentclientprotocol/codex-acp";
const CODEX_ACTIVE_FILE: &str = "codex-active.json";
const PATCH_MARKER_V1: &str = "// codev-managed-adapter-v1";
const PATCH_MARKER_V2: &str = "// codev-managed-adapter-v2";

#[derive(Clone, Debug)]
pub(super) struct ManagedCodexAdapter {
    pub(super) version: String,
    pub(super) directory: PathBuf,
    pub(super) entry: PathBuf,
    pub(super) node: PathBuf,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct CodexBinaryInfo {
    pub(super) path: String,
    pub(super) version: Option<String>,
    /// One of `"env" | "managed" | "desktop" | "standalone" | "cli"`.
    pub(super) source: String,
    pub(super) source_label: String,
}

#[derive(Clone, Debug)]
pub(super) struct GlobalCodexCli {
    pub(super) launcher: PathBuf,
    pub(super) native_binary: PathBuf,
    pub(super) version: Option<String>,
}

type VersionCacheKey = (String, u64, u64);

fn version_probe_cache() -> &'static Mutex<HashMap<VersionCacheKey, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<VersionCacheKey, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn invalidate_version_cache() {
    if let Ok(mut guard) = version_probe_cache().lock() {
        guard.clear();
    }
}

pub(super) fn probe_binary_version_cached(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let len = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let canon = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    let key = (canon, len, mtime);
    if let Ok(guard) = version_probe_cache().lock() {
        if let Some(cached) = guard.get(&key) {
            return cached.clone();
        }
    }
    let output = super::pi_settings::run_command(
        path,
        &["--version".to_string()],
        Duration::from_secs(3),
    )
    .ok();
    let parsed = output.and_then(|raw| extract_version(&raw));
    if let Ok(mut guard) = version_probe_cache().lock() {
        if guard.len() > 256 {
            guard.clear();
        }
        guard.insert(key, parsed.clone());
    }
    parsed
}

pub(super) fn agent_tools_root() -> Option<PathBuf> {
    std::env::var_os("CODEV_AGENT_TOOLS_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|path| path.join("codev-agent-tools")))
}

fn read_package_version(package_json: &Path) -> Option<String> {
    let raw = fs::read_to_string(package_json).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parsed
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn adapter_entry_for_dir(dir: &Path) -> Option<(PathBuf, String)> {
    let pkg_dir = dir
        .join("node_modules")
        .join("@agentclientprotocol")
        .join("codex-acp");
    let entry = pkg_dir.join("dist").join("index.js");
    if !entry.is_file() {
        return None;
    }
    let version = read_package_version(&pkg_dir.join("package.json")).or_else(|| {
        dir.file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix("codex-acp-"))
            .map(str::to_string)
    })?;
    Some((entry, version))
}

pub(super) fn managed_codex_info() -> Option<ManagedCodexAdapter> {
    let root = agent_tools_root()?;
    let node = registry::resolve_binary("node")?;

    // 1. Check active pointer (`codex-active.json`)
    if let Ok(raw) = fs::read_to_string(root.join(CODEX_ACTIVE_FILE)) {
        if let Ok(doc) = serde_json::from_str::<Value>(&raw) {
            if let Some(ver) = doc.get("version").and_then(Value::as_str) {
                let dir = root.join(format!("codex-acp-{ver}"));
                if let Some((entry, pkg_ver)) = adapter_entry_for_dir(&dir) {
                    return Some(ManagedCodexAdapter {
                        version: pkg_ver,
                        directory: dir,
                        entry,
                        node,
                    });
                }
            }
        }
    }

    // 2. Scan all `codex-acp-*` directories and pick highest semver
    let mut best: Option<(String, PathBuf, PathBuf)> = None;
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.starts_with("codex-acp-") {
                continue;
            }
            let Some((js_entry, version)) = adapter_entry_for_dir(&path) else {
                continue;
            };
            let take = match best.as_ref() {
                None => true,
                Some((curr, _, _)) => compare_semver(&version, curr) == Some(Ordering::Greater),
            };
            if take {
                best = Some((version, path, js_entry));
            }
        }
    }
    best.map(|(version, directory, entry)| ManagedCodexAdapter {
        version,
        directory,
        entry,
        node,
    })
}

pub(super) fn uses_default_codex_command(descriptor: &HarnessDescriptor) -> bool {
    descriptor.command == "npx"
        && descriptor.args.len() == 2
        && descriptor.args[0] == "--yes"
        && (descriptor.args[1] == CODEX_ACP_PACKAGE
            || descriptor.args[1].starts_with(&format!("{CODEX_ACP_PACKAGE}@")))
}

fn platform_codex_binary_subpaths() -> Vec<PathBuf> {
    let mut list = Vec::new();
    #[cfg(target_os = "windows")]
    {
        let (npm_arch, triple) = if cfg!(target_arch = "aarch64") {
            ("win32-arm64", "aarch64-pc-windows-msvc")
        } else {
            ("win32-x64", "x86_64-pc-windows-msvc")
        };
        list.push(
            PathBuf::from(format!("codex-{npm_arch}"))
                .join("vendor")
                .join(triple)
                .join("bin")
                .join("codex.exe"),
        );
    }
    #[cfg(target_os = "macos")]
    {
        let (npm_arch, triple) = if cfg!(target_arch = "aarch64") {
            ("darwin-arm64", "aarch64-apple-darwin")
        } else {
            ("darwin-x64", "x86_64-apple-darwin")
        };
        list.push(
            PathBuf::from(format!("codex-{npm_arch}"))
                .join("vendor")
                .join(triple)
                .join("bin")
                .join("codex"),
        );
    }
    #[cfg(target_os = "linux")]
    {
        let (npm_arch, triple) = if cfg!(target_arch = "aarch64") {
            ("linux-arm64", "aarch64-unknown-linux-musl")
        } else {
            ("linux-x64", "x86_64-unknown-linux-musl")
        };
        list.push(
            PathBuf::from(format!("codex-{npm_arch}"))
                .join("vendor")
                .join(triple)
                .join("bin")
                .join("codex"),
        );
    }
    list
}

fn find_native_binary_in_npm_pkg(codex_pkg_dir: &Path) -> Option<(PathBuf, Option<String>)> {
    if !codex_pkg_dir.is_dir() {
        return None;
    }
    let version = read_package_version(&codex_pkg_dir.join("package.json"));
    let subpaths = platform_codex_binary_subpaths();
    let scopes = [
        codex_pkg_dir.join("node_modules").join("@openai"),
        codex_pkg_dir
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_default(),
    ];
    for scope in scopes {
        for sub in &subpaths {
            let candidate = scope.join(sub);
            if candidate.is_file() {
                return Some((candidate, version));
            }
        }
    }
    None
}

fn find_native_codex_for_launcher(launcher: &Path) -> Option<(PathBuf, Option<String>)> {
    let parent = launcher.parent()?;
    // 1. Sibling `node_modules/@openai/codex` (npm global prefix like %APPDATA%\npm)
    for base in [
        parent.join("node_modules").join("@openai").join("codex"),
        parent
            .parent()
            .map(|p| p.join("lib").join("node_modules").join("@openai").join("codex"))
            .unwrap_or_default(),
    ] {
        if let Some(found) = find_native_binary_in_npm_pkg(&base) {
            return Some(found);
        }
    }
    // 2. Canonicalized symlink target inside `node_modules/@openai/codex/...`
    if let Ok(real) = launcher.canonicalize() {
        for ancestor in real.ancestors() {
            if ancestor.file_name().and_then(|n| n.to_str()) == Some("codex")
                && ancestor
                    .parent()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    == Some("@openai")
            {
                if let Some(found) = find_native_binary_in_npm_pkg(ancestor) {
                    return Some(found);
                }
            }
        }
        // Native executable directly (e.g., standalone / scoop / volta / homebrew cask)
        let ext_lower = real
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(ext_lower.as_str(), "cmd" | "bat" | "ps1" | "js") && real.is_file() {
            return Some((real.clone(), probe_binary_version_cached(&real)));
        }
    }
    None
}

fn codex_bin_name() -> &'static str {
    if cfg!(windows) {
        "codex.exe"
    } else {
        "codex"
    }
}

fn collect_desktop_daemon_candidates(out: &mut Vec<(PathBuf, Option<String>, &'static str, &'static str, u8)>) {
    let Some(home) = dirs::home_dir() else {
        return;
    };
    let daemon = home.join(".codex").join("packages").join("app-server-daemon");
    let current_bin = daemon.join("current").join("bin").join(codex_bin_name());
    if current_bin.is_file() {
        let ver = probe_binary_version_cached(&current_bin);
        out.push((current_bin, ver, "desktop", "Codex 桌面端", 3));
    }
    let releases = daemon.join("releases");
    let Ok(entries) = fs::read_dir(releases) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let bin = dir.join("bin").join(codex_bin_name());
        if !bin.is_file() {
            continue;
        }
        let ver_from_dir = dir
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|name| name.split('-').next())
            .filter(|v| parse_semver(v).is_some())
            .map(str::to_string);
        let version = ver_from_dir.or_else(|| probe_binary_version_cached(&bin));
        out.push((bin, version, "desktop", "Codex 桌面端", 3));
    }
}

fn collect_standalone_candidates(out: &mut Vec<(PathBuf, Option<String>, &'static str, &'static str, u8)>) {
    let mut paths = Vec::new();
    #[cfg(windows)]
    if let Some(local) = dirs::data_local_dir() {
        paths.push(
            local
                .join("Programs")
                .join("OpenAI")
                .join("Codex")
                .join("bin")
                .join("codex.exe"),
        );
    }
    #[cfg(target_os = "macos")]
    {
        paths.push(PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"));
        paths.push(PathBuf::from("/opt/homebrew/bin/codex"));
        paths.push(PathBuf::from("/usr/local/bin/codex"));
    }
    #[cfg(target_os = "linux")]
    {
        paths.push(PathBuf::from("/usr/local/bin/codex"));
        paths.push(PathBuf::from("/usr/bin/codex"));
    }
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join(".local").join("bin").join(codex_bin_name()));
    }
    for bin in paths {
        if bin.is_file() {
            let ver = probe_binary_version_cached(&bin);
            out.push((bin, ver, "standalone", "独立安装包", 2));
        }
    }
}

pub(super) fn find_global_codex_cli() -> Option<GlobalCodexCli> {
    let launcher = super::runtime_updates::resolve_tool_binary("codex")?;
    let (native, ver_from_pkg) = find_native_codex_for_launcher(&launcher)
        .unwrap_or_else(|| (launcher.clone(), None));
    let version = ver_from_pkg.or_else(|| probe_binary_version_cached(&launcher));
    Some(GlobalCodexCli {
        launcher,
        native_binary: native,
        version,
    })
}

pub(super) fn resolve_best_codex_binary() -> Option<CodexBinaryInfo> {
    if let Some(env_val) = std::env::var_os("CODEX_PATH").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(&env_val);
        if p.is_file() {
            let version = probe_binary_version_cached(&p);
            return Some(CodexBinaryInfo {
                path: display_path(&p),
                version,
                source: "env".into(),
                source_label: "CODEX_PATH 环境变量".into(),
            });
        }
    }

    // (path, version, source, label, tie_priority)
    let mut candidates: Vec<(PathBuf, Option<String>, &'static str, &'static str, u8)> = Vec::new();

    if let Some(managed) = managed_codex_info() {
        let pkg = managed
            .directory
            .join("node_modules")
            .join("@openai")
            .join("codex");
        if let Some((bin, ver)) = find_native_binary_in_npm_pkg(&pkg) {
            candidates.push((bin, ver, "managed", "Codev 托管适配器", 4));
        }
    }
    collect_desktop_daemon_candidates(&mut candidates);
    collect_standalone_candidates(&mut candidates);

    if let Some(cli) = find_global_codex_cli() {
        let ext_lower = cli
            .native_binary
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(ext_lower.as_str(), "cmd" | "bat" | "ps1") && cli.native_binary.is_file() {
            candidates.push((cli.native_binary, cli.version, "cli", "全局 CLI", 1));
        }
    }

    let mut seen = HashSet::new();
    let mut best: Option<(PathBuf, Option<String>, &'static str, &'static str, u8)> = None;
    for item in candidates {
        let canon = item
            .0
            .canonicalize()
            .unwrap_or_else(|_| item.0.clone())
            .to_string_lossy()
            .to_ascii_lowercase();
        if !seen.insert(canon) {
            continue;
        }
        let better = match best.as_ref() {
            None => true,
            Some(curr) => match (item.1.as_deref(), curr.1.as_deref()) {
                (Some(a), Some(b)) => match compare_semver(a, b) {
                    Some(Ordering::Greater) => true,
                    Some(Ordering::Less) => false,
                    _ => item.4 > curr.4,
                },
                (Some(_), None) => true,
                (None, Some(_)) => false,
                (None, None) => item.4 > curr.4,
            },
        };
        if better {
            best = Some(item);
        }
    }

    best.map(|(path, version, source, label, _)| CodexBinaryInfo {
        path: display_path(&path),
        version,
        source: source.into(),
        source_label: label.into(),
    })
}

pub(super) fn inject_codex_env(
    descriptor: &HarnessDescriptor,
    environment: &mut Vec<(&'static str, Option<String>)>,
) {
    if descriptor.id != "acp:codex" || !uses_default_codex_command(descriptor) {
        return;
    }
    if std::env::var_os("CODEX_PATH").is_some_and(|v| !v.is_empty()) {
        return;
    }
    if let Some(best) = resolve_best_codex_binary() {
        environment.push(("CODEX_PATH", Some(best.path)));
    }
}

/// Apply structural title-generation suppression on `@agentclientprotocol/codex-acp/dist/index.js`.
/// Does not hardcode a single bundle SHA-256 so future 2.14.x updates keep working cleanly.
pub(super) fn patch_codex_acp_entry(entry: &Path) -> Result<(), String> {
    let original = fs::read_to_string(entry).map_err(|e| format!("读取 codex-acp 入口失败：{e}"))?;
    if original.contains(PATCH_MARKER_V1) || original.contains(PATCH_MARKER_V2) {
        return Ok(());
    }
    let Some(gen_pos) = original.find("  async generateAndPersist(userPromptText)") else {
        log::warn!("codex-acp generateAndPersist target missing; skipping title patch");
        return Ok(());
    };
    let Some(body_open) = original[gen_pos..].find('{').map(|rel| gen_pos + rel + 1) else {
        return Ok(());
    };
    let Some(end) = original[body_open..]
        .find("    if (this.deferToExplicitTitle()) return;")
        .or_else(|| original[body_open..].find("    if (!title) return;"))
        .map(|rel| body_open + rel)
    else {
        log::warn!("codex-acp generateAndPersist end anchor missing; skipping title patch");
        return Ok(());
    };
    let replacement = "\n    const title = Array.from(userPromptText.trim().split(/\\r?\\n/, 1)[0]).slice(0, 60).join(\"\");\n    if (!title) return;\n";
    let mut patched = String::with_capacity(original.len() + 64);
    patched.push_str(&original[..body_open]);
    patched.push_str(replacement);
    patched.push_str(&original[end..]);
    if !patched.ends_with('\n') {
        patched.push('\n');
    }
    patched.push_str(PATCH_MARKER_V2);
    patched.push('\n');

    let parent = entry.parent().ok_or("codex-acp 入口目录无效")?;
    let tmp = parent.join(format!("index.{}.tmp", new_id()));
    fs::write(&tmp, patched.as_bytes()).map_err(|e| format!("写入 codex-acp 补丁临时文件失败：{e}"))?;
    fs::rename(&tmp, entry).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("替换 codex-acp 入口失败：{e}")
    })?;
    Ok(())
}

pub(super) fn write_active_codex_version(version: &str) -> Result<(), String> {
    let root = agent_tools_root().ok_or("无法定位 codev-agent-tools 目录")?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let path = root.join(CODEX_ACTIVE_FILE);
    let tmp = root.join(format!(".{CODEX_ACTIVE_FILE}.{}.tmp", new_id()));
    let bytes = serde_json::to_vec_pretty(&json!({ "version": version })).map_err(|e| e.to_string())?;
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })?;
    // Best-effort cleanup of stale codex-acp-* dirs (no rollback kept).
    if let Ok(entries) = fs::read_dir(&root) {
        let keep = format!("codex-acp-{version}");
        for entry in entries.flatten() {
            let dir = entry.path();
            let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if dir.is_dir() && name.starts_with("codex-acp-") && name != keep {
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }
    invalidate_version_cache();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::protocol::Capabilities;

    #[test]
    fn default_codex_command_matches_legacy_and_upgraded_pins() {
        let mk = |command: &str, args: &[&str]| HarnessDescriptor {
            id: "acp:codex".into(),
            display_name: "Codex".into(),
            kind: "acp".into(),
            command: command.into(),
            args: args.iter().map(|s| (*s).into()).collect(),
            installed: false,
            capabilities: Capabilities::default(),
        };
        assert!(uses_default_codex_command(&mk(
            "npx",
            &["--yes", "@agentclientprotocol/codex-acp@2.6.0"]
        )));
        assert!(uses_default_codex_command(&mk(
            "npx",
            &["--yes", "@agentclientprotocol/codex-acp@2.14.1"]
        )));
        assert!(uses_default_codex_command(&mk(
            "npx",
            &["--yes", "@agentclientprotocol/codex-acp"]
        )));
        assert!(!uses_default_codex_command(&mk(
            "custom-codex",
            &["--acp"]
        )));
    }

    #[test]
    fn patch_codex_acp_entry_strips_ep_thread_idempotently() {
        let dir = tempfile::tempdir().unwrap();
        let entry = dir.path().join("index.js");
        let sample = r#"
class TitleGen {
  async generateAndPersist(userPromptText) {
    const config2 = this.getThreadConfig();
    const { thread: epThread } = await this.client.threadStart({ cwd: this.cwd });
    const title = "x";
    if (this.deferToExplicitTitle()) return;
    await this.serializeTitleWrite(title, async () => true);
  }
}
"#;
        fs::write(&entry, sample).unwrap();
        patch_codex_acp_entry(&entry).unwrap();
        let once = fs::read_to_string(&entry).unwrap();
        assert!(!once.contains("epThread"));
        assert!(once.contains(PATCH_MARKER_V2));
        assert!(once.contains("if (this.deferToExplicitTitle()) return;"));
        patch_codex_acp_entry(&entry).unwrap();
        let twice = fs::read_to_string(&entry).unwrap();
        assert_eq!(once, twice);
    }
}
