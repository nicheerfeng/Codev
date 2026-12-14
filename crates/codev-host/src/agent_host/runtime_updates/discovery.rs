//! Binary path search, install-source detection, and anchored npm/pnpm/volta execution.

use super::super::{
    codex_discovery::{
        agent_tools_root, invalidate_version_cache, patch_codex_acp_entry,
        write_active_codex_version,
    },
    registry,
    semver::parse_semver,
};
use serde_json::json;
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Output,
    time::Duration,
};

pub(super) const CODEX_ACP_PKG: &str = "@agentclientprotocol/codex-acp";
pub(super) const DEFAULT_PI_PKG: &str = "@earendil-works/pi-coding-agent";
pub(super) const ALT_PI_PKG: &str = "@mariozechner/pi-coding-agent";
pub(super) const UPDATE_TIMEOUT: Duration = Duration::from_secs(240);

fn is_foreign_pip_launcher(tool: &str, path: &Path) -> bool {
    if !cfg!(windows) || tool != "pi" {
        return false;
    }
    path.to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase()
        .ends_with("/scripts/pi.exe")
}

fn is_windows_apps_alias(dir: &Path) -> bool {
    cfg!(windows)
        && dir
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
            .ends_with("\\microsoft\\windowsapps")
}

fn push_unique(list: &mut Vec<PathBuf>, seen: &mut HashSet<String>, dir: PathBuf) {
    if dir.as_os_str().is_empty() || is_windows_apps_alias(&dir) {
        return;
    }
    let key = if cfg!(windows) {
        dir.to_string_lossy().to_ascii_lowercase()
    } else {
        dir.to_string_lossy().into_owned()
    };
    if seen.insert(key) {
        list.push(dir);
    }
}

pub(crate) fn tool_search_dirs(tool: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    let home = dirs::home_dir().unwrap_or_default();

    #[cfg(windows)]
    {
        if let Some(local) = dirs::data_local_dir() {
            if tool == "codex" {
                push_unique(&mut dirs, &mut seen, local.join("Programs").join("OpenAI").join("Codex").join("bin"));
            }
            if tool == "agy" {
                push_unique(&mut dirs, &mut seen, local.join("agy").join("bin"));
            }
            push_unique(&mut dirs, &mut seen, local.join("pnpm"));
            push_unique(&mut dirs, &mut seen, local.join("Volta").join("bin"));
            push_unique(&mut dirs, &mut seen, local.join("Yarn").join("bin"));
        }
        if let Some(raw_path) = env::var_os("PATH") {
            for entry in env::split_paths(&raw_path) {
                push_unique(&mut dirs, &mut seen, entry);
            }
        }
        for key in ["PNPM_HOME", "NVM_SYMLINK"] {
            if let Some(v) = env::var_os(key) {
                push_unique(&mut dirs, &mut seen, PathBuf::from(v));
            }
        }
        for (key, sub) in [("VOLTA_HOME", "bin"), ("SCOOP", "shims"), ("SCOOP_GLOBAL", "shims")] {
            if let Some(v) = env::var_os(key) {
                push_unique(&mut dirs, &mut seen, PathBuf::from(v).join(sub));
            }
        }
        if !home.as_os_str().is_empty() {
            push_unique(&mut dirs, &mut seen, home.join("scoop").join("shims"));
        }
        if let Some(data) = dirs::data_dir() {
            push_unique(&mut dirs, &mut seen, data.join("npm"));
        }
        push_unique(&mut dirs, &mut seen, PathBuf::from(r"C:\Program Files\nodejs"));
    }

    #[cfg(not(windows))]
    {
        if !home.as_os_str().is_empty() {
            push_unique(&mut dirs, &mut seen, home.join(".local").join("bin"));
            push_unique(&mut dirs, &mut seen, home.join(".volta").join("bin"));
            push_unique(&mut dirs, &mut seen, home.join(".bun").join("bin"));
            push_unique(&mut dirs, &mut seen, home.join(".local").join("share").join("pnpm"));
        }
        if let Some(raw_path) = env::var_os("PATH") {
            for entry in env::split_paths(&raw_path) {
                push_unique(&mut dirs, &mut seen, entry);
            }
        }
        for fixed in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            push_unique(&mut dirs, &mut seen, PathBuf::from(fixed));
        }
    }

    dirs
}

pub(crate) fn resolve_tool_binary(tool: &str) -> Option<PathBuf> {
    if tool.is_empty() {
        return None;
    }
    let names: Vec<String> = if cfg!(windows) {
        vec![
            format!("{tool}.exe"),
            format!("{tool}.cmd"),
            format!("{tool}.bat"),
            format!("{tool}.ps1"),
            tool.to_string(),
        ]
    } else {
        vec![tool.to_string()]
    };
    for dir in tool_search_dirs(tool) {
        for name in &names {
            let candidate = dir.join(name);
            if candidate.is_file() && !is_foreign_pip_launcher(tool, &candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

pub(super) fn infer_install_source(path: &Path) -> &'static str {
    let normalized = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    let launcher_norm = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    for s in [&launcher_norm, &normalized] {
        if s.contains("/.volta/") || s.contains("/volta/") {
            return "volta";
        }
        if s.contains("/pnpm/") {
            return "pnpm";
        }
        if s.contains("/.bun/") {
            return "bun";
        }
        if s.contains("/homebrew/") || s.contains("/cellar/") || s.contains("/caskroom/") {
            return "homebrew";
        }
    }
    "npm"
}

fn sibling_manager(launcher: &Path, name: &str, exts: &[&str]) -> Option<PathBuf> {
    let dir = launcher.parent()?;
    #[cfg(windows)]
    for ext in exts {
        let candidate = dir.join(format!("{name}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = exts;
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(super) fn detect_pi_npm_package(launcher: &Path) -> &'static str {
    let mut inspect = vec![launcher.to_string_lossy().into_owned()];
    if let Ok(canon) = launcher.canonicalize() {
        inspect.push(canon.to_string_lossy().into_owned());
    }
    if cfg!(windows)
        && launcher
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "cmd" | "bat" | "ps1"))
    {
        if let Ok(body) = fs::read_to_string(launcher) {
            inspect.push(body);
        }
    }
    for text in &inspect {
        let norm = text.replace('\\', "/");
        if norm.contains(ALT_PI_PKG) {
            return ALT_PI_PKG;
        }
        if norm.contains(DEFAULT_PI_PKG) {
            return DEFAULT_PI_PKG;
        }
    }
    if let Some(dir) = launcher.parent() {
        if dir
            .join("node_modules")
            .join("@mariozechner")
            .join("pi-coding-agent")
            .join("package.json")
            .is_file()
        {
            return ALT_PI_PKG;
        }
    }
    DEFAULT_PI_PKG
}

fn format_command_failure(prefix: &str, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let raw = if stderr.trim().is_empty() { stdout.as_ref() } else { stderr.as_ref() };
    let tail: Vec<&str> = raw
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .rev()
        .take(5)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if tail.is_empty() {
        format!("{prefix}（退出码 {:?}）", output.status.code())
    } else {
        format!("{prefix}：{}", tail.join(" | "))
    }
}

fn build_enriched_path(extra_dirs: &[Option<&Path>]) -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = extra_dirs
        .iter()
        .flatten()
        .map(|p| p.to_path_buf())
        .collect();
    if let Some(node) = registry::resolve_binary("node") {
        if let Some(parent) = node.parent() {
            dirs.push(parent.to_path_buf());
        }
    }
    if let Some(raw) = env::var_os("PATH") {
        dirs.extend(env::split_paths(&raw));
    }
    env::join_paths(dirs).unwrap_or_default()
}

pub(super) fn run_command_capture(
    program: &Path,
    args: &[String],
    cwd: Option<&Path>,
    extra_dirs: &[Option<&Path>],
    timeout: Duration,
) -> Result<String, String> {
    let mut cmd = registry::command_for(program, args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.env("PATH", build_enriched_path(extra_dirs));
    cmd.env("NPM_CONFIG_UPDATE_NOTIFIER", "false");
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 {}：{e}", program.display()))?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => {
                let output = child.wait_with_output().map_err(|e| e.to_string())?;
                if !output.status.success() {
                    return Err(format_command_failure(
                        &format!("执行 {} 失败", program.file_name().unwrap_or_default().to_string_lossy()),
                        &output,
                    ));
                }
                return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
            }
            None if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{} 执行超时", program.display()));
            }
            None => std::thread::sleep(Duration::from_millis(80)),
        }
    }
}

pub(super) fn run_anchored_npm_install(launcher: Option<&Path>, package: &str) -> Result<String, String> {
    let pkg_latest = format!("{package}@latest");
    let (manager, args): (PathBuf, Vec<String>) = if let Some(bin) = launcher {
        match infer_install_source(bin) {
            "volta" => {
                let mgr = sibling_manager(bin, "volta", &["exe", "cmd"])
                    .or_else(|| resolve_tool_binary("volta"))
                    .ok_or("找不到 Volta 以更新全局工具")?;
                (mgr, vec!["install".into(), pkg_latest])
            }
            "pnpm" => {
                let mgr = sibling_manager(bin, "pnpm", &["cmd", "exe"])
                    .or_else(|| resolve_tool_binary("pnpm"))
                    .ok_or("找不到 pnpm 以更新全局工具")?;
                (mgr, vec!["add".into(), "-g".into(), pkg_latest])
            }
            "bun" => {
                let mgr = sibling_manager(bin, "bun", &["exe", "cmd"])
                    .or_else(|| resolve_tool_binary("bun"))
                    .ok_or("找不到 bun 以更新全局工具")?;
                (mgr, vec!["add".into(), "-g".into(), pkg_latest])
            }
            _ => {
                let mgr = sibling_manager(bin, "npm", &["cmd", "exe"])
                    .or_else(|| resolve_tool_binary("npm"))
                    .ok_or("找不到 npm，请先安装 Node.js / npm")?;
                (mgr, vec!["i".into(), "-g".into(), pkg_latest])
            }
        }
    } else {
        let mgr = resolve_tool_binary("npm").ok_or("找不到 npm，请先安装 Node.js / npm")?;
        (mgr, vec!["i".into(), "-g".into(), pkg_latest])
    };
    let launcher_dir = launcher.and_then(Path::parent);
    let mgr_dir = manager.parent();
    let res = run_command_capture(&manager, &args, None, &[mgr_dir, launcher_dir], UPDATE_TIMEOUT);
    invalidate_version_cache();
    res
}

pub(super) fn install_or_update_managed_codex_acp(version: &str) -> Result<String, String> {
    if parse_semver(version).is_none() {
        return Err(format!("无效的 codex-acp 版本号：{version}"));
    }
    let root = agent_tools_root().ok_or("无法定位 codev-agent-tools 目录")?;
    let directory = root.join(format!("codex-acp-{version}"));
    let entry = directory
        .join("node_modules")
        .join("@agentclientprotocol")
        .join("codex-acp")
        .join("dist")
        .join("index.js");

    if !entry.is_file() {
        fs::create_dir_all(&directory).map_err(|e| format!("无法创建适配器目录：{e}"))?;
        let manifest = json!({
            "private": true,
            "name": "codev-managed-codex-adapter",
            "version": "1.0.0",
            "type": "module",
            "dependencies": { CODEX_ACP_PKG: version }
        });
        fs::write(
            directory.join("package.json"),
            serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("写入适配器依赖清单失败：{e}"))?;

        let (manager, base_args) = if let Some(npm) = resolve_tool_binary("npm") {
            (
                npm,
                vec![
                    "install".into(),
                    "--omit=dev".into(),
                    "--include=optional".into(),
                    "--ignore-scripts".into(),
                    "--no-audit".into(),
                    "--no-fund".into(),
                ],
            )
        } else if let Some(pnpm) = resolve_tool_binary("pnpm") {
            (
                pnpm,
                vec![
                    "install".into(),
                    "--prod".into(),
                    "--ignore-scripts".into(),
                    "--no-frozen-lockfile".into(),
                ],
            )
        } else {
            return Err("未检测到 npm 或 pnpm，无法安装/更新托管 codex-acp 适配器".into());
        };
        let mgr_dir = manager.parent();
        let first = run_command_capture(&manager, &base_args, Some(&directory), &[mgr_dir], UPDATE_TIMEOUT);
        if let Err(err) = first {
            let mut mirror_args = base_args;
            mirror_args.push("--registry=https://registry.npmmirror.com".into());
            run_command_capture(&manager, &mirror_args, Some(&directory), &[mgr_dir], UPDATE_TIMEOUT)
                .map_err(|mirror_err| format!("{err}；镜像重试也失败：{mirror_err}"))?;
        }
        if !entry.is_file() {
            return Err("安装完成后未找到 codex-acp 入口文件".into());
        }
    }

    patch_codex_acp_entry(&entry)?;
    write_active_codex_version(version)?;
    Ok(version.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_foreign_python_pi_on_windows() {
        let pip_pi = Path::new(r"C:\Python311\Scripts\pi.exe");
        let npm_pi = Path::new(r"C:\Users\demo\AppData\Roaming\npm\pi.cmd");
        if cfg!(windows) {
            assert!(is_foreign_pip_launcher("pi", pip_pi));
            assert!(!is_foreign_pip_launcher("pi", npm_pi));
        }
    }

    #[test]
    fn detects_pi_npm_package_from_cmd_wrapper() {
        let dir = tempfile::tempdir().unwrap();
        let cmd = dir.path().join("pi.cmd");
        fs::write(
            &cmd,
            r#"@"node" "%~dp0\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js" %*"#,
        )
        .unwrap();
        assert_eq!(detect_pi_npm_package(&cmd), DEFAULT_PI_PKG);

        fs::write(
            &cmd,
            r#"@"node" "%~dp0\node_modules\@mariozechner\pi-coding-agent\dist\cli.js" %*"#,
        )
        .unwrap();
        assert_eq!(detect_pi_npm_package(&cmd), ALT_PI_PKG);
    }

    #[test]
    fn infers_install_sources() {
        assert_eq!(
            infer_install_source(Path::new(r"C:\Users\u\AppData\Local\Volta\bin\pi.exe")),
            "volta"
        );
        assert_eq!(
            infer_install_source(Path::new(r"C:\Users\u\AppData\Local\pnpm\codex.cmd")),
            "pnpm"
        );
        assert_eq!(
            infer_install_source(Path::new(r"C:\Users\u\AppData\Roaming\npm\pi.cmd")),
            "npm"
        );
    }
}
