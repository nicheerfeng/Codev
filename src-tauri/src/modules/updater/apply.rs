use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::assets::InstallMode;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedManifest {
    pub version: String,
    pub install_mode: InstallMode,
    pub asset_name: String,
    pub file_name: String,
    pub sha256: Option<String>,
    pub sha256_verified: bool,
    pub total_bytes: u64,
}

pub fn stage_cache_dir() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::cache_dir)
        .ok_or_else(|| "无法定位本机更新缓存目录".to_string())?;
    let dir = base.join("Codev").join("updates");
    fs::create_dir_all(&dir).map_err(|e| format!("创建更新缓存目录失败：{e}"))?;
    Ok(dir)
}

pub fn mode_stage_dir(cache_root: &Path, mode: InstallMode) -> Result<PathBuf, String> {
    let dir = cache_root.join(mode.cache_key());
    fs::create_dir_all(&dir).map_err(|e| format!("创建安装模式缓存目录失败：{e}"))?;
    Ok(dir)
}

pub fn version_stage_dir(
    cache_root: &Path,
    mode: InstallMode,
    version: &str,
) -> Result<PathBuf, String> {
    if version.is_empty()
        || version.contains('/')
        || version.contains('\\')
        || version.contains("..")
    {
        return Err("无效的更新版本号".to_string());
    }
    let dir = mode_stage_dir(cache_root, mode)?.join(version);
    fs::create_dir_all(&dir).map_err(|e| format!("创建版本缓存目录失败：{e}"))?;
    Ok(dir)
}

pub fn sanitize_asset_filename(name: &str) -> Result<String, String> {
    let file_name = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty() && *s == name && !s.contains(".."))
        .ok_or_else(|| format!("非法更新包文件名：{name}"))?;
    Ok(file_name.to_string())
}

pub fn backup_exe_path(exe: &Path) -> PathBuf {
    let name = exe
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("codev.exe");
    exe.with_file_name(format!("{name}.old"))
}

pub fn cleanup_previous_swap_backup() {
    if let Ok(exe) = std::env::current_exe() {
        let backup = backup_exe_path(&exe);
        if backup.exists() {
            let _ = fs::remove_file(backup);
        }
    }
    if let Ok(cache_root) = stage_cache_dir() {
        for script_name in ["codev-apply-update.ps1", "codev-apply-update.sh"] {
            let script = cache_root.join(script_name);
            if script.exists() {
                let _ = fs::remove_file(script);
            }
        }
    }
}

pub fn prune_old_staged_versions(cache_root: &Path, mode: InstallMode, keep_version: &str) {
    let Ok(mode_root) = mode_stage_dir(cache_root, mode) else {
        return;
    };
    let Ok(entries) = fs::read_dir(&mode_root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name != keep_version {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("打开文件校验失败：{e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|e| format!("读取文件校验失败：{e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn load_verified_staged_manifest_in(
    cache_root: &Path,
    current_version: &str,
    expected_mode: InstallMode,
) -> Option<(StagedManifest, PathBuf)> {
    let mode_root = cache_root.join(expected_mode.cache_key());
    let entries = fs::read_dir(&mode_root).ok()?;
    let mut best: Option<(StagedManifest, PathBuf)> = None;

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("manifest.json");
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<StagedManifest>(&raw) else {
            continue;
        };
        if manifest.install_mode != expected_mode {
            continue;
        }
        if !manifest.sha256_verified {
            continue;
        }
        let Some(ref expected_sha) = manifest.sha256 else {
            continue;
        };
        if !super::assets::is_newer_version(&manifest.version, current_version) {
            continue;
        }
        let Ok(safe_name) = sanitize_asset_filename(&manifest.file_name) else {
            continue;
        };
        let staged_file = dir.join(safe_name);
        let Ok(meta) = fs::metadata(&staged_file) else {
            continue;
        };
        if !meta.is_file() || meta.len() != manifest.total_bytes || manifest.total_bytes == 0 {
            continue;
        }
        if compute_file_sha256(&staged_file).ok().as_deref() != Some(expected_sha.as_str()) {
            continue;
        }
        let replace_best = best
            .as_ref()
            .is_none_or(|(prev, _)| super::assets::is_newer_version(&manifest.version, &prev.version));
        if replace_best {
            best = Some((manifest, staged_file));
        }
    }

    best
}

pub fn load_verified_staged_manifest(
    current_version: &str,
    expected_mode: InstallMode,
) -> Option<(StagedManifest, PathBuf)> {
    let cache_root = stage_cache_dir().ok()?;
    load_verified_staged_manifest_in(&cache_root, current_version, expected_mode)
}

pub fn write_manifest(dir: &Path, manifest: &StagedManifest) -> Result<(), String> {
    let json = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    let tmp = dir.join("manifest.json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("写入更新清单失败：{e}"))?;
    fs::rename(&tmp, dir.join("manifest.json"))
        .map_err(|e| format!("提交更新清单失败：{e}"))
}

#[cfg(target_os = "windows")]
const WINDOWS_SWAP_SCRIPT: &str = r#"param(
  [Parameter(Mandatory=$true)][int]$CurrentPid,
  [Parameter(Mandatory=$true)][string]$Mode,
  [Parameter(Mandatory=$true)][string]$TargetExe,
  [Parameter(Mandatory=$true)][string]$StagedFile,
  [Parameter(Mandatory=$true)][string]$BackupExe
)

$ErrorActionPreference = 'Stop'
$deadline = (Get-Date).AddSeconds(30)
$exited = $false
while ((Get-Date) -lt $deadline) {
  if (-not (Get-Process -Id $CurrentPid -ErrorAction SilentlyContinue)) {
    $exited = $true
    break
  }
  Start-Sleep -Milliseconds 150
}
if (-not $exited) {
  exit 1
}
Start-Sleep -Milliseconds 200

function Invoke-WithRetry {
  param(
    [Parameter(Mandatory=$true)][scriptblock]$Action,
    [int]$Attempts = 20,
    [int]$DelayMs = 250
  )
  for ($i = 1; $i -le $Attempts; $i++) {
    try {
      & $Action
      return
    } catch {
      if ($i -eq $Attempts) { throw }
      Start-Sleep -Milliseconds $DelayMs
    }
  }
}

try {
  if ($Mode -eq 'portable') {
    if (Test-Path -LiteralPath $BackupExe) {
      Invoke-WithRetry -Action { Remove-Item -LiteralPath $BackupExe -Force }
    }
    $targetDir = Split-Path -Parent $TargetExe
    $tempTarget = Join-Path $targetDir ((Split-Path -Leaf $TargetExe) + '.new')
    if (Test-Path -LiteralPath $tempTarget) {
      Remove-Item -LiteralPath $tempTarget -Force -ErrorAction SilentlyContinue
    }
    # Copy onto the target volume first so the final swap is a same-volume rename.
    Copy-Item -LiteralPath $StagedFile -Destination $tempTarget -Force

    $movedOld = $false
    try {
      if (Test-Path -LiteralPath $TargetExe) {
        Invoke-WithRetry -Action { Move-Item -LiteralPath $TargetExe -Destination $BackupExe -Force }
        $movedOld = $true
      }
      Invoke-WithRetry -Action { Move-Item -LiteralPath $tempTarget -Destination $TargetExe -Force }
      Remove-Item -LiteralPath $StagedFile -Force -ErrorAction SilentlyContinue
    } catch {
      if (Test-Path -LiteralPath $tempTarget) {
        Remove-Item -LiteralPath $tempTarget -Force -ErrorAction SilentlyContinue
      }
      if ($movedOld -and (Test-Path -LiteralPath $BackupExe)) {
        if (Test-Path -LiteralPath $TargetExe) {
          Remove-Item -LiteralPath $TargetExe -Force -ErrorAction SilentlyContinue
        }
        Move-Item -LiteralPath $BackupExe -Destination $TargetExe -Force -ErrorAction SilentlyContinue
      }
      throw
    }
    if (Test-Path -LiteralPath $BackupExe) {
      Remove-Item -LiteralPath $BackupExe -Force -ErrorAction SilentlyContinue
    }
    Start-Process -FilePath $TargetExe | Out-Null
  } elseif ($Mode -eq 'nsis') {
    $proc = Start-Process -FilePath $StagedFile -ArgumentList '/S' -PassThru -Wait
    if ($proc.ExitCode -ne 0) {
      Start-Process -FilePath $StagedFile -Wait | Out-Null
    }
    if (Test-Path -LiteralPath $TargetExe) {
      Start-Process -FilePath $TargetExe | Out-Null
    }
  }
} finally {
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
"#;

#[cfg(target_os = "linux")]
const LINUX_SWAP_SCRIPT: &str = r#"#!/bin/sh
set -eu
PID="$1"
TARGET="$2"
STAGED="$3"
SELF="$0"

i=0
while [ "$i" -lt 200 ]; do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 0.15
  i=$((i + 1))
done
sleep 0.2

chmod +x "$STAGED"
if ! mv -f "$STAGED" "$TARGET" 2>/dev/null; then
  cp -f "$STAGED" "$TARGET"
  chmod +x "$TARGET"
  rm -f "$STAGED" || true
fi
nohup "$TARGET" >/dev/null 2>&1 &
rm -f "$SELF" || true
"#;

#[cfg(target_os = "windows")]
fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

pub fn spawn_in_place_update(
    mode: InstallMode,
    staged_file: &Path,
    current_pid: u32,
) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("开发调试窗口不支持覆盖自身可执行文件，请用正式打包版本验证原地更新".to_string());
    }
    if !mode.can_in_place_update() {
        return Err("当前安装方式不支持原地热更新，请前往 Release 页面下载".to_string());
    }
    if !staged_file.is_file() {
        return Err("本地预下载安装包已丢失，请重新下载".to_string());
    }

    let cache_root = stage_cache_dir()?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

        let current_exe = strip_windows_verbatim_prefix(
            &std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?,
        );
        let staged_clean = strip_windows_verbatim_prefix(staged_file);
        let backup_exe = backup_exe_path(&current_exe);
        let script_path = strip_windows_verbatim_prefix(&cache_root.join("codev-apply-update.ps1"));
        fs::write(&script_path, WINDOWS_SWAP_SCRIPT)
            .map_err(|e| format!("写入更新脚本失败：{e}"))?;

        let mode_arg = match mode {
            InstallMode::WindowsPortable => "portable",
            InstallMode::WindowsNsis => "nsis",
            _ => return Err("不支持的 Windows 安装模式".to_string()),
        };

        let base_flags = CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        let build_cmd = |flags: u32| {
            let mut cmd = std::process::Command::new("powershell.exe");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&script_path)
            .args(["-CurrentPid", &current_pid.to_string(), "-Mode", mode_arg])
            .arg("-TargetExe")
            .arg(&current_exe)
            .arg("-StagedFile")
            .arg(&staged_clean)
            .arg("-BackupExe")
            .arg(&backup_exe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(flags);
            cmd
        };

        build_cmd(base_flags | CREATE_BREAKAWAY_FROM_JOB)
            .spawn()
            .or_else(|_| build_cmd(base_flags).spawn())
            .map_err(|e| format!("启动更新助手失败：{e}"))?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let target = std::env::var("APPIMAGE")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "未检测到 APPIMAGE 环境变量".to_string())?;
        let script_path = cache_root.join("codev-apply-update.sh");
        fs::write(&script_path, LINUX_SWAP_SCRIPT)
            .map_err(|e| format!("写入更新脚本失败：{e}"))?;

        std::process::Command::new("sh")
            .arg(&script_path)
            .arg(current_pid.to_string())
            .arg(&target)
            .arg(staged_file)
            .spawn()
            .map_err(|e| format!("启动更新助手失败：{e}"))?;

        Ok(())
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = (cache_root, current_pid);
        Err("当前平台不支持自动原地更新".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_asset_filename_rejects_traversal() {
        assert_eq!(
            sanitize_asset_filename("Codev-1.2.6-Windows-x64-Portable.exe").unwrap(),
            "Codev-1.2.6-Windows-x64-Portable.exe"
        );
        assert!(sanitize_asset_filename("../evil.exe").is_err());
        assert!(sanitize_asset_filename("dir/evil.exe").is_err());
        assert!(sanitize_asset_filename("").is_err());
    }

    #[test]
    fn backup_exe_path_appends_old_suffix() {
        assert_eq!(
            backup_exe_path(Path::new(r"D:\Codev\codev.exe")),
            PathBuf::from(r"D:\Codev\codev.exe.old")
        );
    }

    #[test]
    fn computes_deterministic_sha256() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.bin");
        fs::write(&file, b"hello codev").unwrap();
        let digest = compute_file_sha256(&file).unwrap();
        assert_eq!(digest.len(), 64);
        assert_eq!(digest, compute_file_sha256(&file).unwrap());
    }

    #[test]
    fn isolates_staged_manifests_by_install_mode_and_rechecks_sha256() {
        let dir = tempfile::tempdir().unwrap();
        let cache_root = dir.path();

        let nsis_dir = version_stage_dir(cache_root, InstallMode::WindowsNsis, "1.2.6").unwrap();
        let nsis_bin = nsis_dir.join("Codev-1.2.6-Setup.exe");
        fs::write(&nsis_bin, b"nsis-installer-payload").unwrap();
        let nsis_sha = compute_file_sha256(&nsis_bin).unwrap();
        write_manifest(
            &nsis_dir,
            &StagedManifest {
                version: "1.2.6".to_string(),
                install_mode: InstallMode::WindowsNsis,
                asset_name: "Codev-1.2.6-Setup.exe".to_string(),
                file_name: "Codev-1.2.6-Setup.exe".to_string(),
                sha256: Some(nsis_sha),
                sha256_verified: true,
                total_bytes: fs::metadata(&nsis_bin).unwrap().len(),
            },
        )
        .unwrap();

        // Portable mode must NOT pick up the staged NSIS installer.
        assert!(load_verified_staged_manifest_in(
            cache_root,
            "1.2.5",
            InstallMode::WindowsPortable
        )
        .is_none());

        // NSIS mode picks up its own verified manifest.
        let loaded =
            load_verified_staged_manifest_in(cache_root, "1.2.5", InstallMode::WindowsNsis);
        assert!(loaded.is_some());

        // Tampering with the binary (same byte length, different bytes) must fail verification.
        fs::write(&nsis_bin, b"NSIS-INSTALLER-PAYLOAD").unwrap();
        assert!(
            load_verified_staged_manifest_in(cache_root, "1.2.5", InstallMode::WindowsNsis)
                .is_none()
        );
    }

    #[test]
    fn rejects_unverified_staged_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let cache_root = dir.path();
        let portable_dir =
            version_stage_dir(cache_root, InstallMode::WindowsPortable, "1.2.6").unwrap();
        let bin = portable_dir.join("Codev-1.2.6-Portable.exe");
        fs::write(&bin, b"portable-payload").unwrap();
        let sha = compute_file_sha256(&bin).unwrap();
        write_manifest(
            &portable_dir,
            &StagedManifest {
                version: "1.2.6".to_string(),
                install_mode: InstallMode::WindowsPortable,
                asset_name: "Codev-1.2.6-Portable.exe".to_string(),
                file_name: "Codev-1.2.6-Portable.exe".to_string(),
                sha256: Some(sha),
                sha256_verified: false,
                total_bytes: fs::metadata(&bin).unwrap().len(),
            },
        )
        .unwrap();

        assert!(load_verified_staged_manifest_in(
            cache_root,
            "1.2.5",
            InstallMode::WindowsPortable
        )
        .is_none());
    }
}
