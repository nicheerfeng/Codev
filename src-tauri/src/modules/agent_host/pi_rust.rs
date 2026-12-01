use super::{
    pi_rust_install as install,
    protocol::{Capabilities, SessionBinding},
};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
};

pub(super) fn capabilities() -> Capabilities {
    Capabilities {
        supports_resume: true,
        supports_model_selection: true,
        supports_thinking: true,
        supports_file_mentions: true,
        ..Capabilities::default()
    }
}

pub(super) fn limit(capabilities: &mut Capabilities) {
    let models = capabilities.supports_model_selection;
    let thinking = capabilities.supports_thinking;
    *capabilities = self::capabilities();
    capabilities.supports_model_selection = models;
    capabilities.supports_thinking = thinking;
}

fn session_dir(data: &Path, id: &str, create: bool) -> Result<PathBuf, String> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err("Pi Rust 会话标识无效".into());
    }
    let directory = install::root(data).join("sessions").join(id);
    if create {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    }
    if directory.exists() {
        let base = data.canonicalize().map_err(|_| "无法定位主机数据目录")?;
        let expected = base
            .join("agent-runtimes")
            .join(install::ID)
            .join("sessions")
            .join(id);
        if directory.canonicalize().ok().as_ref() != Some(&expected) {
            return Err("Pi Rust 会话目录越界".into());
        }
    }
    Ok(directory)
}

fn validate_file(directory: &Path, path: &Path, id: &str, cwd: &str) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "Pi Rust 原生存档缺失")?;
    let canonical = path.canonicalize().map_err(|_| "无法定位 Pi Rust 存档")?;
    if !metadata.is_file()
        || install::is_link(&metadata)
        || canonical.parent() != directory.canonicalize().ok().as_deref()
        || path.extension().and_then(|ext| ext.to_str()) != Some("jsonl")
    {
        return Err("Pi Rust 存档路径越界".into());
    }
    let mut header = String::new();
    BufReader::new(fs::File::open(path).map_err(|_| "无法读取 Pi Rust 存档")?)
        .take(64 * 1024)
        .read_line(&mut header)
        .map_err(|_| "无法读取 Pi Rust 存档头")?;
    let header: Value = serde_json::from_str(&header).map_err(|_| "Pi Rust 存档头损坏")?;
    let actual_cwd = header["cwd"]
        .as_str()
        .and_then(|cwd| Path::new(cwd).canonicalize().ok());
    if header["type"] != "session"
        || header["id"] != id
        || actual_cwd.is_none()
        || actual_cwd != Path::new(cwd).canonicalize().ok()
    {
        return Err("Pi Rust 存档标识或工作目录与会话绑定不匹配".into());
    }
    Ok(())
}

pub(super) fn recover(
    data: &Path,
    binding: &SessionBinding,
    cwd: &str,
) -> Result<Option<PathBuf>, String> {
    let directory = session_dir(data, &binding.id, false)?;
    if let Some(path) = binding.native_session_path.as_deref() {
        let path = PathBuf::from(path);
        validate_file(&directory, &path, &binding.id, cwd)?;
        return Ok(Some(path));
    }
    if !directory.exists() {
        return missing_session(data, binding);
    }
    let suffix = format!("_{}.jsonl", binding.id);
    let mut paths = fs::read_dir(&directory)
        .map_err(|_| "无法读取 Pi Rust 专属会话目录")?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(&suffix));
    let Some(entry) = paths.next() else {
        return missing_session(data, binding);
    };
    if paths.next().is_some() {
        return Err("Pi Rust 找到多个同标识存档".into());
    }
    let path = entry.path();
    validate_file(&directory, &path, &binding.id, cwd)?;
    Ok(Some(path))
}

fn missing_session(data: &Path, binding: &SessionBinding) -> Result<Option<PathBuf>, String> {
    let marker = session_dir(data, &binding.id, false)?.join("has-messages");
    if marker.exists() {
        return Err("Pi Rust 原生存档缺失，已保留会话绑定".into());
    }
    Ok(None)
}

pub(super) fn mark_saved(data: &Path, binding: &SessionBinding) -> Result<(), String> {
    let directory = session_dir(data, &binding.id, false)?;
    fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("has-messages"))
        .map(|_| ())
        .map_err(|_| "无法记录 Pi Rust 存档状态".into())
}

pub(super) fn launch_args(
    data: &Path,
    binding: &SessionBinding,
    cwd: &str,
) -> Result<(Vec<String>, Vec<(&'static str, Option<String>)>), String> {
    let directory = session_dir(data, &binding.id, true)?;
    let profile = install::shared_profile()?;
    let mut args: Vec<String> = install::FLAGS.iter().map(|flag| (*flag).into()).collect();
    args.extend([
        "--mode".into(),
        "rpc".into(),
        "--session-dir".into(),
        super::metadata::display_path(&directory),
    ]);
    if let Some(path) = recover(data, binding, cwd)? {
        args.extend(["--session".into(), super::metadata::display_path(&path)]);
    } else {
        args.extend(["--session-id".into(), binding.id.clone()]);
    }
    Ok((args, install::environment(&profile, Some(&directory))))
}

pub(super) fn check_state(
    data: &Path,
    binding: &SessionBinding,
    cwd: &str,
    state: &mut Value,
) -> Result<(), String> {
    if state["sessionId"] != binding.id {
        return Err("Pi Rust 返回的会话标识与绑定不符".into());
    }
    let Some(path) = state["sessionFile"].as_str().map(PathBuf::from) else {
        return if binding.native_session_path.is_none() {
            Ok(())
        } else {
            Err("Pi Rust 未恢复绑定存档".into())
        };
    };
    let directory = session_dir(data, &binding.id, false)?;
    if !path.is_absolute()
        || path.parent().and_then(|parent| parent.canonicalize().ok())
            != directory.canonicalize().ok()
        || !path.file_name().is_some_and(|name| {
            name.to_string_lossy()
                .ends_with(&format!("_{}.jsonl", binding.id))
        })
    {
        return Err("Pi Rust 返回的原生会话路径越界".into());
    }
    if let Some(expected) = binding.native_session_path.as_deref() {
        if Path::new(expected).canonicalize().ok() != path.canonicalize().ok() {
            return Err("Pi Rust 返回了不同的存档路径".into());
        }
    }
    if path.exists() || binding.native_session_path.is_some() {
        validate_file(&directory, &path, &binding.id, cwd)?;
    } else {
        state["sessionFile"] = Value::Null;
    }
    Ok(())
}

pub(super) fn shared_auth() -> Value {
    install::shared_profile().map_or(Value::Null, |profile| {
        super::pi_settings::read_model_config_file(&profile.join("auth.json"))
    })
}

