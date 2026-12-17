use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use portable_pty::CommandBuilder;

const PROFILE_PS1: &str = include_str!("../scripts/profile.ps1");
pub fn build(cwd: Option<String>, shell: Option<String>) -> Result<CommandBuilder, String> {
    let shell_path = shell
        .map(PathBuf::from)
        .unwrap_or_else(super::windows_shell_path);
    let shell_name = shell_path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let is_powershell = shell_name == "pwsh.exe" || shell_name == "powershell.exe";
    let is_bash = shell_name == "bash.exe";

    let mut cmd = CommandBuilder::new(&shell_path);
    super::apply_common(&mut cmd, cwd);
    // Pi 的 Windows 输入法候选框需要可见硬件光标作为稳定锚点。
    cmd.env("PI_HARDWARE_CURSOR", "1");

    if is_powershell {
        match prepare_ps_profile() {
            Ok(profile) => {
                cmd.arg("-NoLogo");
                cmd.arg("-NoExit");
                cmd.arg("-ExecutionPolicy");
                cmd.arg("Bypass");
                cmd.arg("-File");
                cmd.arg(profile);
            }
            Err(e) => {
                log::warn!("powershell shell integration disabled: {e}");
            }
        }
    } else if is_bash {
        // git-bash's /etc/profile cd's to $HOME unless CHERE_INVOKING is
        // set; keep the cwd we configured in apply_common.
        cmd.env("CHERE_INVOKING", "1");
        // Native git-bash: same OSC 7/133 rcfile as Unix bash, in the
        // forward-slash form MSYS bash accepts.
        match prepare_bash_rcfile() {
            Ok(rc) => {
                cmd.arg("--rcfile");
                cmd.arg(rc.to_string_lossy().replace('\\', "/"));
                cmd.arg("-i");
            }
            Err(e) => {
                log::warn!("bash shell integration disabled: {e}");
            }
        }
    } else {
        log::info!("spawning {} without shell integration", shell_name);
    }

    log::info!("spawning Windows shell: {}", shell_path.display());
    Ok(cmd)
}

fn normalize_script(content: &str) -> String {
    content.replace("\r\n", "\n")
}

fn integration_root() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "could not resolve home dir".to_string())?;
    let root = home.join(".cache").join("codev").join("shell-integration");
    fs::create_dir_all(&root).map_err(|e| format!("create {}: {e}", root.display()))?;
    Ok(root)
}

fn prepare_ps_profile() -> Result<PathBuf, String> {
    let dir = integration_root()?.join("powershell");
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let file = dir.join("profile.ps1");
    write_if_changed(&file, PROFILE_PS1)?;
    Ok(file)
}

fn prepare_bash_rcfile() -> Result<PathBuf, String> {
    let dir = integration_root()?.join("bash");
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let rc = dir.join("bashrc");
    write_if_changed(&rc, &normalize_script(super::bashrc_script()))?;
    Ok(rc)
}

pub fn list_shells() -> Vec<super::ShellInfo> {
    fn add(out: &mut Vec<super::ShellInfo>, name: &str, path: PathBuf, integrated: bool) {
        if path.is_file() {
            out.push(super::ShellInfo {
                name: name.to_string(),
                path: path.to_string_lossy().into_owned(),
                integrated,
            });
        }
    }

    let mut out = Vec::new();
    if let Some(p) = super::which_in_path("pwsh.exe") {
        add(&mut out, "PowerShell", p, true);
    } else if let Some(pf) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
        add(
            &mut out,
            "PowerShell",
            pf.join("PowerShell").join("7").join("pwsh.exe"),
            true,
        );
    }
    let system32 = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32");
    add(
        &mut out,
        "Windows PowerShell",
        system32
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe"),
        true,
    );
    add(&mut out, "Command Prompt", system32.join("cmd.exe"), false);
    if let Some(p) = git_bash_path() {
        add(&mut out, "Git Bash", p, true);
    }
    out
}

fn git_bash_path() -> Option<PathBuf> {
    // Git for Windows install locations only. A bash.exe on PATH is usually
    // the WSL launcher in System32, which is the separate WSL switcher.
    for var in ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"] {
        if let Some(base) = std::env::var_os(var).map(PathBuf::from) {
            for rel in [
                r"Git\bin\bash.exe",
                r"Git\usr\bin\bash.exe",
                r"Programs\Git\bin\bash.exe",
            ] {
                let candidate = base.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

pub fn write_if_changed(path: &Path, content: &str) -> Result<(), String> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    let mut tmp: OsString = path.as_os_str().to_owned();
    tmp.push(".__codev_tmp__");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, content).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename {} -> {}: {e}", tmp.display(), path.display())
    })
}
