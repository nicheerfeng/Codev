use super::{
    metadata::display_path,
    protocol::new_id,
    semver::{extract_version, parse_semver},
};
use serde_json::{json, Value};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::time::Duration;

pub(super) const ID: &str = "pi-rust";
const BASELINE_VERSION: &str = "0.12.40";
const TARGET: &str = "x86_64-pc-windows-msvc";
const RELEASES_LATEST_URL: &str = "https://github.com/yannelli/pi-rust/releases/latest";
const LEGACY_BINARY_BYTES: u64 = 89_424_384;
const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EXTRACT_TOTAL_BYTES: u64 = 256 * 1024 * 1024;
static INSTALL_STAGE: AtomicU8 = AtomicU8::new(0);
static INSTALL_RECEIVED_BYTES: AtomicU64 = AtomicU64::new(0);
static INSTALL_TOTAL_BYTES: AtomicU64 = AtomicU64::new(0);

pub(super) const ISOLATED_FLAGS: &[&str] = &[
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-approve",
];

pub(super) fn root(data: &Path) -> PathBuf {
    data.join("agent-runtimes").join(ID)
}

pub(super) fn profile_dir(data: &Path) -> PathBuf {
    root(data).join("agent")
}

/// Prepare Pi Rust's isolated `PI_CODING_AGENT_DIR` without sharing `~/.pi/agent`
/// extensions, packages, locks, or OAuth credentials, and one-way sync `models.json`.
pub(super) fn ensure_profile(data: &Path) -> Result<PathBuf, String> {
    let profile = profile_dir(data);
    fs::create_dir_all(&profile).map_err(|error| format!("无法创建 Pi Rust 独立配置目录：{error}"))?;
    let settings = profile.join("settings.json");
    if !settings.exists() {
        write_json(&settings, &json!({ "packages": [] }))?;
    }
    sync_models(data)?;
    Ok(profile)
}

/// One-way mirror `~/.pi/agent/models.json` into Pi Rust's isolated profile.
pub(super) fn sync_models(data: &Path) -> Result<(), String> {
    let source = super::history::pi_home().map(|home| home.join("models.json"));
    sync_models_from(data, source.as_deref())
}

pub(super) fn sync_models_from(data: &Path, source: Option<&Path>) -> Result<(), String> {
    let profile = profile_dir(data);
    fs::create_dir_all(&profile).map_err(|error| format!("无法创建 Pi Rust 独立配置目录：{error}"))?;
    let target = profile.join("models.json");
    let desired = match source {
        Some(path) if path.is_file() => {
            fs::read(path).map_err(|error| format!("读取原版 Pi 模型配置失败：{error}"))?
        }
        _ => b"{\"providers\":{}}\n".to_vec(),
    };
    if fs::read(&target).ok().as_deref() == Some(desired.as_slice()) {
        return Ok(());
    }
    write_bytes_atomic(&target, &desired)
}

fn version_dir(data: &Path, version: &str) -> PathBuf {
    root(data).join("versions").join(version).join(TARGET)
}

fn base_record(data: &Path) -> PathBuf {
    root(data).join("install.json")
}

fn valid_version_segment(version: &str) -> bool {
    !version.is_empty()
        && !version.contains(['/', '\\'])
        && !version.contains("..")
        && parse_semver(version).is_some()
}

pub(super) fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

pub(super) fn installed_version(data: &Path) -> Option<String> {
    let record = fs::read_to_string(base_record(data)).ok()?;
    let record: Value = serde_json::from_str(&record).ok()?;
    if record["target"] != TARGET {
        return None;
    }
    let ver = record["version"].as_str()?.trim();
    valid_version_segment(ver).then(|| ver.to_string())
}

fn read_install_record(data: &Path) -> Result<(String, Option<u64>), String> {
    let record = fs::read_to_string(base_record(data)).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "尚未安装 Pi Rust"
        } else {
            "无法读取 Pi Rust 安装记录"
        }
    })?;
    let record: Value = serde_json::from_str(&record).map_err(|_| "Pi Rust 安装记录损坏")?;
    let version = record["version"]
        .as_str()
        .map(str::trim)
        .filter(|v| valid_version_segment(v))
        .ok_or("Pi Rust 安装记录版本无效")?
        .to_string();
    if record["target"] != TARGET {
        return Err("Pi Rust 安装平台不匹配，请重新安装".into());
    }
    let expected_bytes = record["binaryBytes"].as_u64();
    Ok((version, expected_bytes))
}

pub(super) fn resolve(data: &Path) -> Result<PathBuf, String> {
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("Pi Rust 仅支持 Windows x64".into());
    }
    let (version, expected_bytes) = read_install_record(data)?;
    let binary = version_dir(data, &version).join("pi.exe");
    let metadata = fs::symlink_metadata(&binary).map_err(|_| "Pi Rust 程序丢失，请重新安装")?;
    let size_ok = match expected_bytes {
        Some(expected) => metadata.len() == expected,
        None if version == BASELINE_VERSION => metadata.len() == LEGACY_BINARY_BYTES,
        None => metadata.len() > 1024 * 1024,
    };
    if !metadata.is_file() || is_link(&metadata) || !size_ok {
        return Err("Pi Rust 程序损坏，请重新安装".into());
    }
    let binary_canonical = binary.canonicalize().map_err(|_| "无法定位 Pi Rust 程序")?;
    let data_canonical = data.canonicalize().map_err(|_| "无法定位主机数据目录")?;
    if binary_canonical
        != data_canonical
            .join("agent-runtimes")
            .join(ID)
            .join("versions")
            .join(&version)
            .join(TARGET)
            .join("pi.exe")
    {
        return Err("Pi Rust 程序路径越界".into());
    }
    Ok(binary)
}

pub(super) fn installation_enabled() -> bool {
    cfg!(all(target_os = "windows", target_arch = "x86_64"))
}

pub(super) fn status(data: &Path, installing: bool) -> Value {
    let resolved = resolve(data);
    let versions_root = root(data).join("versions");
    let removable = base_record(data).symlink_metadata().is_ok()
        || versions_root
            .read_dir()
            .is_ok_and(|mut entries| entries.next().is_some());
    let state = if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "unsupported"
    } else if installing {
        "installing"
    } else if resolved.is_ok() {
        "ready"
    } else if removable {
        "broken"
    } else {
        "notInstalled"
    };
    let version = installed_version(data).unwrap_or_else(|| BASELINE_VERSION.to_string());
    let progress = installing.then(|| {
        let stage = match INSTALL_STAGE.load(Ordering::Acquire) {
            1 => "connecting",
            2 => "downloading",
            3 => "verifying",
            4 => "extracting",
            5 => "probing",
            6 => "publishing",
            7 => "cleaning",
            _ => "starting",
        };
        json!({
            "stage": stage,
            "receivedBytes": INSTALL_RECEIVED_BYTES.load(Ordering::Acquire),
            "totalBytes": INSTALL_TOTAL_BYTES.load(Ordering::Acquire),
        })
    });
    json!({
        "state": state,
        "version": version,
        "installEnabled": installation_enabled(),
        "uninstallEnabled": removable,
        "progress": progress,
        "error": resolved.err().filter(|_| matches!(state, "broken" | "unsupported")),
    })
}

/// Resolve latest `pi-rust` release tag without hitting `api.github.com` rate limits.
pub(super) fn fetch_latest_version() -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(12))
        .redirects(0)
        .build();
    let tag_url = match agent.get(RELEASES_LATEST_URL).call() {
        Ok(resp) => resp
            .header("location")
            .map(str::to_string)
            .unwrap_or_else(|| resp.get_url().to_string()),
        Err(ureq::Error::Status(code, resp)) if (300..400).contains(&code) => resp
            .header("location")
            .ok_or("Pi Rust 最新发布重定向缺少目标地址")?
            .to_string(),
        Err(err) => return Err(format!("查询 Pi Rust 最新版本失败：{err}")),
    };
    let tag = tag_url
        .rsplit('/')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("无法解析 Pi Rust 最新发布标签")?;
    let version = extract_version(tag)
        .filter(|v| valid_version_segment(v))
        .ok_or_else(|| format!("Pi Rust 发布标签格式无效：{tag}"))?;
    Ok(version)
}

fn fetch_release_sha256(version: &str, archive_name: &str) -> Result<String, String> {
    let url = format!(
        "https://github.com/yannelli/pi-rust/releases/download/v{version}/SHA256SUMS"
    );
    let body = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .build()
        .get(&url)
        .call()
        .map_err(|e| format!("无法获取 Pi Rust SHA256 校验文件：{e}"))?
        .into_string()
        .map_err(|e| format!("读取 Pi Rust SHA256 校验文件失败：{e}"))?;
    for line in body.lines() {
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(file) = parts.next() else {
            continue;
        };
        if file == archive_name
            && hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Ok(hash.to_ascii_lowercase());
        }
    }
    Err(format!("Pi Rust 校验清单中缺少 {archive_name}"))
}

pub(super) fn uninstall(data: &Path) -> Result<Value, String> {
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("Pi Rust 仅支持 Windows x64".into());
    }
    let data_root = data.canonicalize().map_err(|_| "无法定位主机数据目录")?;
    let mut removal = Vec::new();
    let versions_root = root(data).join("versions");
    let mut targets: Vec<(PathBuf, bool)> = vec![(base_record(data), false)];
    if versions_root.is_dir() {
        if let Ok(entries) = fs::read_dir(&versions_root) {
            for entry in entries.flatten() {
                targets.push((entry.path(), true));
            }
        }
    }
    for (path, directory) in targets {
        let metadata = match path.symlink_metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err("无法检查 Pi Rust 安装文件".into()),
        };
        let relative = path
            .strip_prefix(data)
            .map_err(|_| "Pi Rust 安装路径越界")?;
        let actual = path
            .canonicalize()
            .map_err(|_| "无法定位 Pi Rust 安装文件")?;
        let expected_type = if directory {
            metadata.is_dir()
        } else {
            metadata.is_file()
        };
        if is_link(&metadata) || !expected_type || actual != data_root.join(relative) {
            return Err("Pi Rust 安装路径异常，无法卸载".into());
        }
        removal.push(path);
    }
    if !removal.is_empty() {
        trash::delete_all(&removal)
            .map_err(|error| format!("无法将 Pi Rust 程序移入回收站：{error}"))?;
    }
    Ok(status(data, false))
}

pub(super) fn install(data: &Path) -> Result<Value, String> {
    if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        return Err("Pi Rust 仅支持 Windows x64".into());
    }
    INSTALL_STAGE.store(1, Ordering::Release);
    INSTALL_RECEIVED_BYTES.store(0, Ordering::Release);
    INSTALL_TOTAL_BYTES.store(0, Ordering::Release);
    let stage = root(data).join("staging").join(new_id());
    let result = (|| {
        let target_version = fetch_latest_version()?;
        if resolve(data).is_ok() && installed_version(data).as_deref() == Some(target_version.as_str()) {
            return Ok(());
        }
        fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
        install_version_from_stage(data, &stage, &target_version)
    })();
    INSTALL_STAGE.store(7, Ordering::Release);
    if stage.exists() {
        if let Err(error) = trash::delete(&stage) {
            log::warn!("Pi Rust 暂存目录未能移入回收站：{error}");
        }
    }
    INSTALL_STAGE.store(0, Ordering::Release);
    INSTALL_RECEIVED_BYTES.store(0, Ordering::Release);
    INSTALL_TOTAL_BYTES.store(0, Ordering::Release);
    result?;
    Ok(status(data, false))
}

fn install_version_from_stage(data: &Path, stage: &Path, version: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let archive_root = format!("pi-v{version}-{TARGET}");
    let archive_name = format!("{archive_root}.zip");
    let download_url = format!(
        "https://github.com/yannelli/pi-rust/releases/download/v{version}/{archive_name}"
    );
    let expected_sha256 = fetch_release_sha256(version, &archive_name)?;

    let response = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(120))
        .build()
        .get(&download_url)
        .call()
        .map_err(|e| format!("无法下载 Pi Rust v{version} 发布包：{e}"))?;
    if let Some(len) = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok())
    {
        if len > MAX_ARCHIVE_BYTES {
            return Err("Pi Rust 发布包体积超过安全限制".into());
        }
        INSTALL_TOTAL_BYTES.store(len, Ordering::Release);
    }

    INSTALL_STAGE.store(2, Ordering::Release);
    let mut download = response.into_reader().take(MAX_ARCHIVE_BYTES + 1);
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let count = download
            .read(&mut chunk)
            .map_err(|_| "下载 Pi Rust 发布包中断")?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..count]);
        if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
            return Err("Pi Rust 发布包体积超过安全限制".into());
        }
        INSTALL_RECEIVED_BYTES.store(bytes.len() as u64, Ordering::Release);
    }

    INSTALL_STAGE.store(3, Ordering::Release);
    if format!("{:x}", Sha256::digest(&bytes)) != expected_sha256 {
        return Err("Pi Rust 发布包 SHA256 摘要不匹配".into());
    }

    INSTALL_STAGE.store(4, Ordering::Release);
    let staged_version = stage.join("verified");
    fs::create_dir(&staged_version).map_err(|e| e.to_string())?;
    let binary_bytes = extract(bytes, &staged_version, &archive_root)?;

    INSTALL_STAGE.store(5, Ordering::Release);
    let probe = super::pi_settings::run_isolated_command(
        &staged_version.join("pi.exe"),
        &["--version".into()],
        stage,
        &environment(&stage.join("profile"), None),
        Duration::from_secs(10),
    )?;
    if probe.trim() != version {
        return Err(format!("Pi Rust 版本探测不匹配（期望 {version}，实际 {}）", probe.trim()));
    }

    let destination = version_dir(data, version);
    INSTALL_STAGE.store(6, Ordering::Release);
    fs::create_dir_all(destination.parent().ok_or("Pi Rust 版本目录无效")?)
        .map_err(|e| e.to_string())?;
    if destination.exists() {
        let _ = trash::delete(&destination).or_else(|_| fs::remove_dir_all(&destination));
    }
    fs::rename(&staged_version, &destination).map_err(|e| e.to_string())?;
    write_json(
        &base_record(data),
        &json!({ "version": version, "target": TARGET, "binaryBytes": binary_bytes }),
    )?;
    // Remove old versions (no rollback kept).
    let versions_root = root(data).join("versions");
    if let Ok(entries) = fs::read_dir(&versions_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.file_name().and_then(|n| n.to_str()) != Some(version) && p.is_dir() {
                if let Err(err) = trash::delete(&p).or_else(|_| fs::remove_dir_all(&p)) {
                    log::warn!("清理旧版 Pi Rust 目录失败 ({}): {err}", p.display());
                }
            }
        }
    }
    ensure_profile(data).map(|_| ())
}

fn extract(bytes: Vec<u8>, destination: &Path, archive_root: &str) -> Result<u64, String> {
    let mut archive =
        zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(|_| "Pi Rust 发布包损坏")?;
    if archive.len() > 32 {
        return Err("Pi Rust 发布包条目过多".into());
    }
    let mut names = std::collections::HashSet::new();
    let mut total = 0u64;
    let mut binary_bytes = 0u64;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| "无法读取 Pi Rust 发布包条目")?;
        let name = file.name();
        let mode = file.unix_mode().unwrap_or(0) & 0o170000;
        if file.enclosed_name().is_none() || !names.insert(name.to_ascii_lowercase()) {
            return Err("Pi Rust 发布包包含重复或越界条目".into());
        }
        if name == format!("{archive_root}/") && file.is_dir() && matches!(mode, 0 | 0o040000) {
            continue;
        }
        let leaf = name
            .strip_prefix(archive_root)
            .and_then(|path| path.strip_prefix('/'))
            .ok_or("Pi Rust 发布包目录不匹配")?
            .to_owned();
        if leaf.contains(['/', '\\', ':']) || file.is_dir() || !matches!(mode, 0 | 0o100000) {
            return Err("Pi Rust 发布包包含异常文件类型".into());
        }
        let allowed = leaf == "pi.exe"
            || leaf == "LICENSE"
            || leaf == "THIRD-PARTY-LICENSES.md"
            || leaf.starts_with("LICENSE-");
        if !allowed {
            if matches!(leaf.as_str(), "README.md" | "CHANGELOG.md") {
                continue;
            }
            return Err("Pi Rust 发布包包含未知条目".into());
        }
        let size = file.size();
        total = total.saturating_add(size);
        if total > MAX_EXTRACT_TOTAL_BYTES || (leaf != "pi.exe" && size > 1024 * 1024) {
            return Err("Pi Rust 解包文件大小异常".into());
        }
        if leaf == "pi.exe" {
            if size < 1024 * 1024 {
                return Err("Pi Rust 主程序体积异常".into());
            }
            binary_bytes = size;
        }
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination.join(&leaf))
            .map_err(|e| e.to_string())?;
        if io::copy(&mut file.by_ref().take(size + 1), &mut output).map_err(|e| e.to_string())?
            != size
        {
            return Err("Pi Rust 解包长度不匹配".into());
        }
    }
    if !destination.join("pi.exe").is_file() || !destination.join("LICENSE").is_file() || binary_bytes == 0 {
        return Err("Pi Rust 发布包缺少程序或许可".into());
    }
    Ok(binary_bytes)
}

pub(super) fn environment(
    profile: &Path,
    sessions: Option<&Path>,
) -> Vec<(&'static str, Option<String>)> {
    let mut env = [
        "SystemRoot",
        "WINDIR",
        "SystemDrive",
        "ComSpec",
        "PATHEXT",
        "PATH",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "LOCALAPPDATA",
        "APPDATA",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "NUMBER_OF_PROCESSORS",
    ]
    .into_iter()
    .filter_map(|key| std::env::var(key).ok().map(|value| (key, Some(value))))
    .collect::<Vec<_>>();
    env.push(("PI_CODING_AGENT_DIR", Some(display_path(profile))));
    if let Some(sessions) = sessions {
        env.push(("PI_CODING_AGENT_SESSION_DIR", Some(display_path(sessions))));
    }
    env
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path.parent().ok_or("Pi Rust 配置目录无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let staged = parent.join(format!(".{}.tmp", new_id()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
            .map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(&staged, path).map_err(|e| e.to_string())
    })();
    if result.is_err() && staged.exists() {
        let _ = fs::remove_file(&staged);
    }
    result
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    write_bytes_atomic(path, &bytes)
}
