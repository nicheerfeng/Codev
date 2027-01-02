use super::{
    pi_rust_install as install,
    protocol::{new_id, SessionBinding},
};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
};

pub(super) const EXTENSION_TRUST_KEY: &str = "trustedPiRustExtensions";
const DEFAULT_APPEND_SYSTEM: &str = "你是伊娃，超级人工智能";

pub(super) fn append_system_path(data: &Path) -> PathBuf {
    install::root(data).join("APPEND_SYSTEM.md")
}

pub(super) fn read_append_system(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("读取 Pi Rust 追加指令失败：{error}")),
    }
}

pub(super) fn effective_append_system(path: &Path) -> Result<String, String> {
    Ok(read_append_system(path)?.unwrap_or_else(|| DEFAULT_APPEND_SYSTEM.into()))
}

fn ensure_append_system(data: &Path) -> Result<PathBuf, String> {
    let path = append_system_path(data);
    if read_append_system(&path)?.is_none() {
        let parent = path.parent().ok_or("无法定位 Pi Rust 配置目录")?;
        let mut file = tempfile::NamedTempFile::new_in(parent)
            .map_err(|error| format!("初始化 Pi Rust 追加指令失败：{error}"))?;
        file.write_all(DEFAULT_APPEND_SYSTEM.as_bytes())
            .map_err(|error| format!("初始化 Pi Rust 追加指令失败：{error}"))?;
        if let Err(error) = file.persist_noclobber(&path) {
            if error.error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(format!("初始化 Pi Rust 追加指令失败：{}", error.error));
            }
        }
    }
    Ok(path)
}

fn session_dir_in_root(root_data: &Path, id: &str, create: bool) -> Result<PathBuf, String> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err("Pi Rust 会话标识无效".into());
    }
    let directory = install::root(root_data).join("sessions").join(id);
    if create {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    }
    if directory.exists() {
        let base = root_data
            .canonicalize()
            .map_err(|_| "无法定位主机数据目录")?;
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

fn session_dir(data: &Path, id: &str, create: bool) -> Result<PathBuf, String> {
    session_dir_in_root(data, id, create)
}

/// Remove a managed Pi Rust session directory strictly confined under `data/agent-runtimes/pi-rust/sessions/<uuid>`.
/// Returns `true` if the directory was removed or did not exist, `false` if validation or deletion failed.
pub(super) fn remove_session_dir(data: &Path, id: &str) -> bool {
    let Ok(directory) = session_dir(data, id, false) else {
        return false;
    };
    let meta = match fs::symlink_metadata(&directory) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return true,
        Err(_) => return false,
    };
    if !meta.is_dir() || install::is_link(&meta) {
        return false;
    }
    match fs::remove_dir_all(&directory) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("无法清理 Pi Rust 临时分叉目录 {}：{error}", directory.display());
            false
        }
    }
}

fn all_app_data_roots(data: &Path) -> Vec<PathBuf> {
    let mut roots = vec![data.to_path_buf()];
    roots.extend(super::metadata::sibling_app_data_dirs(data));
    roots
}

pub(super) fn session_roots(data: &Path) -> Vec<PathBuf> {
    all_app_data_roots(data)
        .into_iter()
        .map(|root| install::root(&root).join("sessions"))
        .collect()
}

fn resolve_session_dir_for_path(
    data: &Path,
    id: &str,
    path: &Path,
) -> Result<PathBuf, String> {
    let parent = path.parent().and_then(|p| p.canonicalize().ok());
    for root in all_app_data_roots(data) {
        let dir = session_dir_in_root(&root, id, false)?;
        if dir.exists() && dir.canonicalize().ok() == parent {
            return Ok(dir);
        }
    }
    Err("Pi Rust 返回的原生会话路径越界".into())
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
    let header = read_header(&mut BufReader::new(
        fs::File::open(path).map_err(|_| "无法读取 Pi Rust 存档")?,
    ))?;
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

fn read_header(reader: &mut impl BufRead) -> Result<Value, String> {
    let mut header = String::new();
    reader
        .take(64 * 1024)
        .read_line(&mut header)
        .map_err(|_| "无法读取 Pi Rust 存档头")?;
    serde_json::from_str(&header).map_err(|_| "Pi Rust 存档头损坏".into())
}

/// Run upstream branching against a copy, then publish only the resulting branch.
pub(super) struct ForkWorkspace {
    directory: PathBuf,
    scratch: PathBuf,
    source: PathBuf,
    id: String,
}

impl ForkWorkspace {
    pub(super) fn prepare(
        data: &Path,
        source: &SessionBinding,
        id: &str,
        cwd: &str,
        entry_id: Option<&str>,
        live: bool,
    ) -> Result<(Self, Option<String>), String> {
        let source = recover(data, source, cwd)?.ok_or("Pi Rust 原生存档尚未写入")?;
        let directory = session_dir(data, id, true)?;
        let scratch = directory.join(format!("fork-{}", new_id()));
        fs::create_dir(&scratch).map_err(|error| error.to_string())?;
        let workspace = Self {
            directory,
            scratch,
            source,
            id: id.into(),
        };
        let bytes = fs::metadata(&workspace.source)
            .map_err(|error| error.to_string())?
            .len();
        if bytes > 128 * 1024 * 1024 {
            return Err("Pi Rust 存档超过 128 MiB".into());
        }
        let effective_entry = if live && entry_id.is_none() {
            Some(
                super::history::pi_latest_completed_assistant_entry(&workspace.source)?
                    .ok_or("首轮回复尚未完成，暂无可分叉的历史节点")?,
            )
        } else {
            entry_id.map(str::to_string)
        };
        let rpc_entry_id = match effective_entry.as_deref() {
            Some(eid) if super::history::pi_entry_is_user(&workspace.source, eid) != Some(true) => {
                super::history::write_pi_branch_until(
                    &workspace.source,
                    &workspace.seed(),
                    eid,
                    id,
                    None,
                )?;
                None
            }
            other => {
                if live {
                    super::history::copy_pi_jsonl_complete_lines(&workspace.source, &workspace.seed())?;
                } else {
                    fs::copy(&workspace.source, workspace.seed()).map_err(|error| error.to_string())?;
                }
                other.map(str::to_string)
            }
        };
        Ok((workspace, rpc_entry_id))
    }

    fn seed(&self) -> PathBuf {
        self.scratch.join("source.jsonl")
    }

    pub(super) fn launch(
        &self,
        data: &Path,
        cwd: &str,
    ) -> Result<
        (
            std::sync::Arc<super::bridge::Bridge>,
            tokio::sync::mpsc::Receiver<Value>,
        ),
        String,
    > {
        use super::{
            bridge::{Bridge, Wire},
            metadata::display_path,
        };
        let binary = install::resolve(data)?;
        let profile = install::ensure_profile(data)?;
        let mut args: Vec<String> = install::ISOLATED_FLAGS
            .iter()
            .map(|flag| (*flag).into())
            .collect();
        args.extend([
            "--mode".into(),
            "rpc".into(),
            "--session-dir".into(),
            display_path(&self.scratch),
            "--session".into(),
            display_path(&self.seed()),
        ]);
        let env = install::environment(&profile, Some(&self.scratch));
        Bridge::spawn_configured(&binary, &args, Path::new(cwd), Wire::Pi, &env, true)
    }

    pub(super) fn branch_path(&self, state: &Value) -> Result<PathBuf, String> {
        let path = state["sessionFile"]
            .as_str()
            .map(PathBuf::from)
            .ok_or("Pi Rust 未返回分叉存档路径")?;
        let native_id = state["sessionId"]
            .as_str()
            .ok_or("Pi Rust 未返回分叉标识")?;
        if uuid::Uuid::parse_str(native_id).is_err()
            || path.parent().and_then(|parent| parent.canonicalize().ok())
                != self.scratch.canonicalize().ok()
            || !path.file_name().is_some_and(|name| {
                name.to_string_lossy()
                    .ends_with(&format!("_{native_id}.jsonl"))
            })
        {
            return Err("Pi Rust 返回的分叉存档路径无效".into());
        }
        Ok(path)
    }

    pub(super) fn publish(
        &self,
        path: &Path,
        native_id: &str,
        unwritten_entries: Option<&[Value]>,
        cwd: &str,
    ) -> Result<PathBuf, String> {
        let mut native = if unwritten_entries.is_none() {
            validate_file(&self.scratch, path, native_id, cwd)?;
            Some(BufReader::new(
                fs::File::open(path).map_err(|error| error.to_string())?,
            ))
        } else {
            None
        };
        let mut header = match native.as_mut() {
            Some(reader) => read_header(reader)?,
            None => read_header(&mut BufReader::new(
                fs::File::open(self.seed()).map_err(|error| error.to_string())?,
            ))?,
        };
        header["id"] = Value::String(self.id.clone());
        header["parentSession"] = Value::String(super::metadata::display_path(&self.source));
        let staged = self.scratch.join("publish.jsonl");
        let mut output = fs::File::create(&staged).map_err(|error| error.to_string())?;
        writeln!(output, "{header}").map_err(|error| error.to_string())?;
        if let Some(reader) = native.as_mut() {
            std::io::copy(reader, &mut output).map_err(|error| error.to_string())?;
        } else if let Some(entries) = unwritten_entries {
            for entry in entries {
                writeln!(output, "{entry}").map_err(|error| error.to_string())?;
            }
        }
        output.sync_all().map_err(|error| error.to_string())?;
        drop(output);
        validate_file(&self.scratch, &staged, &self.id, cwd)?;
        let destination = self.directory.join(format!("fork_{}.jsonl", self.id));
        fs::rename(staged, &destination).map_err(|error| error.to_string())?;
        Ok(destination)
    }
}

impl Drop for ForkWorkspace {
    fn drop(&mut self) {
        if let Err(error) = trash::delete(&self.scratch) {
            log::warn!("无法将 Pi Rust 分叉临时目录移入回收站：{error}");
        }
    }
}

pub(super) fn recover(
    data: &Path,
    binding: &SessionBinding,
    cwd: &str,
) -> Result<Option<PathBuf>, String> {
    if let Some(path) = binding.native_session_path.as_deref() {
        let path = PathBuf::from(path);
        let directory = resolve_session_dir_for_path(data, &binding.id, &path)
            .map_err(|_| "Pi Rust 存档路径越界".to_string())?;
        validate_file(&directory, &path, &binding.id, cwd)?;
        return Ok(Some(path));
    }
    let suffix = format!("_{}.jsonl", binding.id);
    let mut existing_dirs = Vec::new();
    for root in all_app_data_roots(data) {
        let directory = session_dir_in_root(&root, &binding.id, false)?;
        if !directory.exists() {
            continue;
        }
        existing_dirs.push(directory.clone());
        let mut paths = fs::read_dir(&directory)
            .map_err(|_| "无法读取 Pi Rust 专属会话目录")?
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(&suffix));
        let Some(entry) = paths.next() else {
            continue;
        };
        if paths.next().is_some() {
            return Err("Pi Rust 找到多个同标识存档".into());
        }
        let path = entry.path();
        validate_file(&directory, &path, &binding.id, cwd)?;
        return Ok(Some(path));
    }
    missing_session(&existing_dirs)
}

fn missing_session(directories: &[PathBuf]) -> Result<Option<PathBuf>, String> {
    if directories
        .iter()
        .any(|directory| directory.join("has-messages").exists())
    {
        return Err("Pi Rust 原生存档缺失，已保留会话绑定".into());
    }
    Ok(None)
}

pub(super) fn mark_saved(data: &Path, binding: &SessionBinding) -> Result<(), String> {
    let directory = match binding
        .native_session_path
        .as_deref()
        .map(Path::new)
        .and_then(|path| resolve_session_dir_for_path(data, &binding.id, path).ok())
    {
        Some(existing) => existing,
        None => session_dir(data, &binding.id, true)?,
    };
    fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("has-messages"))
        .map(|_| ())
        .map_err(|_| "无法记录 Pi Rust 存档状态".into())
}

pub(super) type LaunchSpec = (Vec<String>, Vec<(&'static str, Option<String>)>);

pub(super) fn launch_args(
    data: &Path,
    binding: &SessionBinding,
    cwd: &str,
    trusted: bool,
) -> Result<LaunchSpec, String> {
    let recovered = recover(data, binding, cwd)?;
    let directory = match recovered.as_ref().and_then(|p| p.parent()) {
        Some(parent) => parent.to_path_buf(),
        None => session_dir(data, &binding.id, true)?,
    };
    let profile = install::ensure_profile(data)?;
    let append_system = ensure_append_system(data)?;
    let mut args = vec![if trusted {
        "--approve"
    } else {
        "--no-approve"
    }
    .into()];
    if !trusted {
        let has_global_mcp = profile.join("mcp.json").is_file();
        // Keep user-level skills enabled natively while `--no-approve` still blocks untrusted
        // project-local skills/files. Only load `builtin:mcp` when the isolated profile defines
        // `mcp.json`, keeping third-party extensions disabled until the project is trusted.
        args.extend(
            install::ISOLATED_FLAGS
                .iter()
                .filter(|flag| {
                    **flag != "--no-approve"
                        && **flag != "--no-skills"
                        && (!has_global_mcp || **flag != "--no-mcp")
                })
                .map(|flag| (*flag).into()),
        );
        if has_global_mcp {
            args.extend(["-e".into(), "builtin:mcp".into()]);
        }
    }
    if let Some(usd) = binding
        .subagent
        .as_ref()
        .and_then(|meta| meta.max_cost_usd)
        .filter(|usd| usd.is_finite() && *usd > 0.0)
    {
        args.extend(["--max-cost".into(), format!("{usd:.4}")]);
    }
    args.extend([
        "--mode".into(),
        "rpc".into(),
        "--session-dir".into(),
        super::metadata::display_path(&directory),
        "--append-system-prompt".into(),
        super::metadata::display_path(&append_system),
    ]);
    if let Some(path) = recovered {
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
    if !path.is_absolute()
        || !path.file_name().is_some_and(|name| {
            name.to_string_lossy()
                .ends_with(&format!("_{}.jsonl", binding.id))
        })
    {
        return Err("Pi Rust 返回的原生会话路径越界".into());
    }
    let directory = resolve_session_dir_for_path(data, &binding.id, &path)?;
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
