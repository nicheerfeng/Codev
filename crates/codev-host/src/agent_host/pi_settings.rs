use super::{history, metadata::display_path};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn run_command(
    binary: &Path,
    args: &[String],
    timeout: std::time::Duration,
) -> Result<String, String> {
    run_command_output(binary, args, timeout, 16 * 1024, false, None)
}

pub(super) fn run_command_with_limit(
    binary: &Path,
    args: &[String],
    timeout: std::time::Duration,
    max_bytes: u64,
) -> Result<String, String> {
    run_command_output(binary, args, timeout, max_bytes, true, None)
}

pub(super) fn run_isolated_command(
    binary: &Path,
    args: &[String],
    cwd: &Path,
    env: &[(&str, Option<String>)],
    timeout: std::time::Duration,
) -> Result<String, String> {
    run_command_output(binary, args, timeout, 4096, false, Some((cwd, env)))
}

type IsolatedEnv<'a> = (&'a Path, &'a [(&'a str, Option<String>)]);

fn run_command_output(
    binary: &Path,
    args: &[String],
    timeout: std::time::Duration,
    max_bytes: u64,
    stdout_only: bool,
    isolated: Option<IsolatedEnv<'_>>,
) -> Result<String, String> {
    use std::io::{Read, Seek};
    let mut output = tempfile::tempfile().map_err(|e| e.to_string())?;
    let stdout = output.try_clone().map_err(|e| e.to_string())?;
    let mut error_output = if stdout_only {
        Some(tempfile::tempfile().map_err(|e| e.to_string())?)
    } else {
        None
    };
    let stderr = match &error_output {
        Some(file) => file.try_clone(),
        None => output.try_clone(),
    }
    .map_err(|e| e.to_string())?;
    let mut command = super::registry::command_for(binary, args);
    if let Some((cwd, env)) = isolated {
        command.env_clear().current_dir(cwd);
        for (key, value) in env {
            if let Some(value) = value {
                command.env(key, value);
            }
        }
    }
    command
        .stdin(std::process::Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let _job = match crate::proc::job::ProcessJob::create_for(child.id()) {
        Ok(job) => Some(job),
        Err(_) if child.try_wait().ok().flatten().is_some() => None,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("无法保护子进程树：{error}"));
        }
    };
    let started = std::time::Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if started.elapsed() > timeout {
            #[cfg(unix)]
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGTERM);
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err("命令执行超时".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    };
    output.rewind().map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    output
        .take(max_bytes)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let message = String::from_utf8_lossy(&bytes).trim().to_string();
    if !status.success() {
        if let Some(ref mut errors) = error_output {
            errors.rewind().map_err(|e| e.to_string())?;
            let mut bytes = Vec::new();
            errors
                .take(max_bytes)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            let detail = String::from_utf8_lossy(&bytes).trim().to_string();
            if !detail.is_empty() {
                return Err(format!("命令执行失败：{detail}"));
            }
        }
        return Err(format!("命令执行失败：{message}"));
    }
    Ok(message)
}

pub(super) fn export_session(
    binary: &Path,
    mut args: Vec<String>,
    source: &str,
    output: &str,
    isolated: Option<IsolatedEnv<'_>>,
) -> Result<Value, String> {
    let source = Path::new(source);
    let output = Path::new(output);
    if !source.is_file()
        || !output.is_absolute()
        || !output
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("html"))
    {
        return Err("请选择有效的网页文件保存路径，并确认原生会话存在".into());
    }
    let parent = output.parent().ok_or("找不到保存目录")?;
    let temp = tempfile::Builder::new()
        .suffix(".html")
        .tempfile_in(parent)
        .map_err(|error| error.to_string())?;
    let input_path = display_path(source);
    let temp_path = display_path(temp.path());
    if isolated.is_none()
        && cfg!(windows)
        && [input_path.as_str(), temp_path.as_str()]
            .iter()
            .any(|path| path.contains(['%', '!', '"', '\n', '\r']))
    {
        return Err("Pi 网页导出路径含有命令启动器不支持的字符".into());
    }
    args.extend(["--export".into(), input_path, temp_path]);
    let timeout = std::time::Duration::from_secs(60);
    match isolated {
        Some((cwd, env)) => run_isolated_command(binary, &args, cwd, env, timeout)?,
        None => run_command(binary, &args, timeout)?,
    };
    if temp
        .as_file()
        .metadata()
        .map_err(|error| error.to_string())?
        .len()
        == 0
    {
        return Err("Pi 未生成会话网页".into());
    }
    temp.persist(output)
        .map_err(|error| error.error.to_string())?;
    Ok(json!({"path": display_path(output)}))
}

fn models_path() -> Result<PathBuf, String> {
    history::pi_home()
        .map(|home| home.join("models.json"))
        .ok_or_else(|| "无法定位 Pi 配置目录".into())
}

pub(super) type ModelConfig = Value;

pub(super) fn model_fingerprint(config: &ModelConfig, provider: &str, model: &str) -> String {
    let mut settings = config["providers"][provider].clone();
    let mut selected = Value::Null;
    let mut overrides = Value::Null;
    if let Some(fields) = settings.as_object_mut() {
        if let Some(models) = fields.remove("models") {
            selected = models
                .as_array()
                .and_then(|items| items.iter().find(|item| item["id"].as_str() == Some(model)))
                .cloned()
                .unwrap_or(Value::Null);
        }
        if let Some(values) = fields.remove("modelOverrides") {
            overrides = values[model].clone();
        }
        if fields.is_empty() {
            settings = Value::Null;
        }
    }
    // Labels and pricing affect the chooser, not the process's request resources.
    for value in [&mut settings, &mut selected, &mut overrides] {
        if let Some(fields) = value.as_object_mut() {
            fields.remove("name");
            fields.remove("cost");
            if fields.is_empty() {
                *value = Value::Null;
            }
        }
    }
    super::auth::hash(&json!([settings, selected, overrides]).to_string())
}

pub fn read_models() -> Result<Value, String> {
    let path = models_path()?;
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => Some(content),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("读取模型配置失败：{error}")),
    };
    Ok(json!({ "path": display_path(&path), "content": content }))
}

pub fn save_models(payload: &Value) -> Result<Value, String> {
    let path = models_path()?;
    let content = payload
        .get("content")
        .and_then(Value::as_str)
        .ok_or("缺少模型配置")?;
    let config: Value = serde_json::from_str(content).map_err(|e| format!("JSON 格式错误：{e}"))?;
    super::pi_models::configured_models(&config)?;
    let current = match std::fs::read_to_string(&path) {
        Ok(content) => Some(content),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("读取模型配置失败：{error}")),
    };
    let expected = payload.get("expected").and_then(Value::as_str);
    if current.as_deref() != expected {
        return Err("模型配置已被其他程序修改，请重新读取后再保存".into());
    }
    let parent = path.parent().ok_or("无法定位 Pi 配置目录")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, content.as_bytes()).map_err(|e| e.to_string())?;
    file.persist(&path).map_err(|e| e.error.to_string())?;
    Ok(json!({ "saved": true }))
}

fn collect_assets(root: &Path, source: &str, skills: bool, output: &mut Vec<Value>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let valid = if skills {
            path.is_dir() && path.join("SKILL.md").is_file()
        } else {
            path.is_dir()
                || path
                    .extension()
                    .and_then(|v| v.to_str())
                    .is_some_and(|v| matches!(v, "ts" | "js" | "mjs" | "cjs"))
        };
        if valid {
            output.push(json!({ "name": name, "path": display_path(&path), "source": source }));
        }
    }
}

pub(super) fn managed_inventory(profile: &Path, kind: &str, workspace: Option<&str>) -> Result<Value, String> {
    let mut items = Vec::new();
    match kind {
        "models" => {
            let file = profile.join("models.json");
            if file.is_file() {
                let data: Value = serde_json::from_slice(&std::fs::read(file).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
                for (provider, config) in data["providers"].as_object().into_iter().flatten() {
                    for model in config["models"].as_array().into_iter().flatten() {
                        if let Some(id) = model["id"].as_str() {
                            items.push(json!({"name":id, "source":provider, "path":""}));
                        }
                    }
                }
            }
        }
        "skills" | "plugins" => {
            let skills = kind == "skills";
            let folder = if skills { "skills" } else { "extensions" };
            collect_assets(&profile.join(folder), "Pi Rust", skills, &mut items);
            if let Some(cwd) = workspace {
                collect_assets(&Path::new(cwd).join(".pi").join(folder), "项目", skills, &mut items);
            }
            if skills {
                if let Some(home) = dirs::home_dir() {
                    collect_assets(&home.join(".agents/skills"), "共享", true, &mut items);
                }
            } else if profile.join("mcp.json").is_file() {
                items.push(json!({"name":"builtin:mcp", "source":"Pi Rust", "path":""}));
            }
        }
        _ => return Err("不支持的资源类型".into()),
    }
    Ok(json!({"items":items}))
}

pub fn assets(kind: &str, workspace: Option<&str>) -> Result<Value, String> {
    let home = history::pi_home().ok_or("无法定位 Pi 配置目录")?;
    let mut items = Vec::new();
    match kind {
        "skills" => {
            collect_assets(&home.join("skills"), "Pi 全局", true, &mut items);
            if let Some(home) = dirs::home_dir() {
                collect_assets(&home.join(".agents/skills"), "共享", true, &mut items);
            }
            if let Some(cwd) = workspace {
                collect_assets(&Path::new(cwd).join(".pi/skills"), "项目", true, &mut items);
            }
        }
        "plugins" => {
            collect_assets(&home.join("extensions"), "Pi 全局", false, &mut items);
            if let Some(cwd) = workspace {
                collect_assets(
                    &Path::new(cwd).join(".pi/extensions"),
                    "项目",
                    false,
                    &mut items,
                );
            }
            if let Ok(content) = std::fs::read_to_string(home.join("settings.json")) {
                if let Ok(settings) = serde_json::from_str::<Value>(&content) {
                    if let Some(packages) = settings.get("packages").and_then(Value::as_array) {
                        for package in packages.iter().filter_map(Value::as_str) {
                            items
                                .push(json!({ "name": package, "path": "", "source": "已配置包" }));
                        }
                    }
                }
            }
        }
        _ => return Err("不支持的资源类型".into()),
    }
    items.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!({ "items": items }))
}
