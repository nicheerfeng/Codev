use super::protocol::*;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    let direct = PathBuf::from(name);
    if direct.components().count() > 1 {
        return direct.is_file().then_some(direct);
    }
    let names = if cfg!(windows) && direct.extension().is_none() {
        vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            format!("{name}.bat"),
            format!("{name}.ps1"),
            name.to_string(),
        ]
    } else {
        vec![name.to_string()]
    };
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    if let Some(data) = dirs::data_dir() {
        paths.push(data.join("npm"));
    }
    if let Some(local) = dirs::data_local_dir() {
        paths.push(local.join("agy/bin"));
    }
    for directory in paths {
        for candidate in &names {
            let path = directory.join(candidate);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

/// No shell interpolation: Windows command wrappers are quoted as a complete /C command.
pub fn command_for(path: &Path, args: &[String]) -> Command {
    #[cfg(windows)]
    let mut command = {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if ext == "ps1" {
            let mut command = Command::new("powershell.exe");
            command
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(path)
                .args(args);
            command
        } else if ext == "cmd" || ext == "bat" {
            let mut command = Command::new("cmd.exe");
            // cmd.exe treats metacharacters inside a quoted argument literally. Refuse
            // command expansion syntax in configured arguments rather than evaluating it.
            let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
            let line = std::iter::once(quote(&path.to_string_lossy()))
                .chain(args.iter().map(|s| quote(s)))
                .collect::<Vec<_>>()
                .join(" ");
            command
                .args(["/D", "/V:OFF", "/S", "/C"])
                .raw_arg(format!("\"{line}\""));
            command
        } else {
            let mut command = Command::new(path);
            command.args(args);
            command
        }
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new(path);
        command.args(args);
        command
    };
    crate::proc::hide_console(&mut command);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}
#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Install the pinned Codex adapter in an isolated directory, never globally.
pub(super) fn managed_codex() -> Option<(PathBuf, PathBuf)> {
    let root = std::env::var_os("CODEV_AGENT_TOOLS_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|path| path.join("codev-agent-tools")))?;
    let entry =
        root.join("codex-acp-2.6.0/node_modules/@agentclientprotocol/codex-acp/dist/index.js");
    if !entry.is_file() {
        return None;
    }
    Some((resolve_binary("node")?, entry))
}

fn uses_default_codex_command(descriptor: &HarnessDescriptor) -> bool {
    descriptor.command == "npx"
        && descriptor.args
            == [
                "--yes".to_string(),
                "@agentclientprotocol/codex-acp@2.6.0".to_string(),
            ]
}

/// Resolve the actual program for one descriptor. A managed Codex adapter avoids
/// npx re-resolution on every session when using the default Codex command.
pub fn launch(descriptor: &HarnessDescriptor) -> Result<(PathBuf, Vec<String>), String> {
    if descriptor.id == super::pi_rust_install::ID {
        return Err("Pi Rust 使用 Codev 托管程序".into());
    }
    if descriptor.id == "acp:codex" && uses_default_codex_command(descriptor) {
        if let Some((node, entry)) = managed_codex() {
            return Ok((node, vec![entry.to_string_lossy().into_owned()]));
        }
    }
    let binary = resolve_binary(&descriptor.command).ok_or_else(|| {
        format!(
            "找不到 {}。请安装对应命令行程序并完成登录，或在代理设置中填写程序路径。",
            descriptor.command
        )
    })?;
    Ok((binary, descriptor.args.clone()))
}

pub fn validate_descriptor(d: &HarnessDescriptor) -> Result<(), String> {
    if d.id.is_empty()
        || d.id.len() > 96
        || !d
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
    {
        return Err("代理标识只能包含字母、数字、冒号和短横线".into());
    }
    if d.command.trim().is_empty()
        || d.args.len() > 64
        || d.args
            .iter()
            .any(|s| s.contains(['\r', '\n', '\0', '%', '!']) || s.len() > 4096)
    {
        return Err("代理命令参数无效；请直接填写程序和参数，不要填写 Shell 脚本".into());
    }
    if d.command.contains(['\r', '\n', '\0', '%', '!']) {
        return Err("代理程序路径无效".into());
    }
    if d.kind != "nativePi" && d.kind != "acp" {
        return Err("代理类型必须是 nativePi 或 acp".into());
    }
    Ok(())
}

pub fn baseline_capabilities(id: &str, kind: &str) -> Capabilities {
    super::driver::driver_for_kind(id, kind).baseline_capabilities()
}

pub fn defaults() -> Vec<HarnessDescriptor> {
    [
        ("pi", "Pi", "nativePi", "pi", vec![]),
        (
            super::pi_rust_install::ID,
            "Pi Rust",
            "nativePi",
            "",
            vec![],
        ),
        (
            "acp:codex",
            "Codex",
            "acp",
            "npx",
            vec!["--yes", "@agentclientprotocol/codex-acp@2.6.0"],
        ),
        (
            "acp:antigravity",
            "Antigravity",
            "acp",
            "agy",
            vec!["acp", "--stdio"],
        ),
    ]
    .into_iter()
    .map(|(id, label, kind, command, args)| HarnessDescriptor {
        id: id.into(),
        display_name: label.into(),
        kind: kind.into(),
        command: command.into(),
        args: args.into_iter().map(str::to_string).collect(),
        installed: (id == "acp:codex" && managed_codex().is_some())
            || resolve_binary(command).is_some(),
        capabilities: baseline_capabilities(id, kind),
    })
    .collect()
}

pub(super) fn codex_config_has_auth(codex_dir: &Path) -> bool {
    let Ok(raw) = std::fs::read_to_string(codex_dir.join("config.toml")) else {
        return false;
    };
    let Ok(doc) = raw.parse::<toml::Table>() else {
        return false;
    };
    let Some(providers) = doc.get("model_providers").and_then(toml::Value::as_table) else {
        return false;
    };
    let check_provider = |table: &toml::Table| -> bool {
        for key in ["experimental_bearer_token", "api_key"] {
            if table
                .get(key)
                .and_then(toml::Value::as_str)
                .is_some_and(|v| !v.trim().is_empty())
            {
                return true;
            }
        }
        if let Some(env_key) = table
            .get("env_key")
            .and_then(toml::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if std::env::var_os(env_key).is_some_and(|v| !v.is_empty()) {
                return true;
            }
        }
        false
    };
    if let Some(active) = doc
        .get("model_provider")
        .and_then(toml::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(table) = providers.get(active).and_then(toml::Value::as_table) {
            if check_provider(table) {
                return true;
            }
        }
    }
    providers
        .values()
        .filter_map(toml::Value::as_table)
        .any(check_provider)
}

pub fn diagnose_harness(d: &HarnessDescriptor) -> serde_json::Value {
    super::driver::driver_for_kind(&d.id, &d.kind).diagnose(d)
}
