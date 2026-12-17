#[cfg(windows)]
use std::path::PathBuf;

use portable_pty::CommandBuilder;

#[cfg(windows)]
const BASHRC_SCRIPT: &str = include_str!("../scripts/bashrc.bash");
#[cfg(windows)]
const ZSHENV_SCRIPT: &str = include_str!("../scripts/zshenv.zsh");
#[cfg(windows)]
const ZPROFILE_SCRIPT: &str = include_str!("../scripts/zprofile.zsh");
#[cfg(windows)]
const ZLOGIN_SCRIPT: &str = include_str!("../scripts/zlogin.zsh");
#[cfg(windows)]
const ZSHRC_SCRIPT: &str = include_str!("../scripts/zshrc.zsh");
#[cfg(windows)]
const FISH_INIT_SCRIPT: &str = include_str!("../scripts/init.fish");
pub const FISH_REINSTALL_PROMPT: &str =
    "functions -q __codev_install_prompt; and __codev_install_prompt";

#[cfg(windows)]
pub fn bashrc_script() -> &'static str {
    BASHRC_SCRIPT
}

#[cfg(windows)]
pub fn zshenv_script() -> &'static str {
    ZSHENV_SCRIPT
}

#[cfg(windows)]
pub fn zprofile_script() -> &'static str {
    ZPROFILE_SCRIPT
}

#[cfg(windows)]
pub fn zlogin_script() -> &'static str {
    ZLOGIN_SCRIPT
}

#[cfg(windows)]
pub fn zshrc_script() -> &'static str {
    ZSHRC_SCRIPT
}

#[cfg(windows)]
pub fn fish_init_script() -> &'static str {
    FISH_INIT_SCRIPT
}

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::write_if_changed;

pub fn build_command(cwd: Option<String>, shell: Option<String>) -> Result<CommandBuilder, String> {
    let shell = sanitize_shell_override(shell)?;
    #[cfg(unix)]
    return unix::build(cwd, shell);
    #[cfg(windows)]
    return windows::build(cwd, shell);
}

fn sanitize_shell_override(shell: Option<String>) -> Result<Option<String>, String> {
    let Some(candidate) = shell else {
        return Ok(None);
    };
    let candidate = candidate.trim();
    let target = std::fs::canonicalize(candidate).ok();
    list_shells()
        .into_iter()
        .find(|s| {
            s.path == candidate
                || (target.is_some() && std::fs::canonicalize(&s.path).ok() == target)
        })
        .map(|s| Some(s.path))
        .ok_or_else(|| "不支持的 Shell，请重新选择或清空终端设置".into())
}
pub fn detect_shell_name() -> String {
    #[cfg(unix)]
    {
        let (_, path) = unix::Shell::detect();
        path.rsplit('/').next().unwrap_or("").to_string()
    }
    #[cfg(windows)]
    {
        windows_shell_path()
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default()
    }
}

#[derive(serde::Serialize)]
pub struct ShellInfo {
    pub name: String,
    pub path: String,
    /// True when Codev injects OSC 7/133 integration for this shell.
    pub integrated: bool,
}

pub fn list_shells() -> Vec<ShellInfo> {
    #[cfg(unix)]
    {
        unix::list_shells()
    }
    #[cfg(windows)]
    {
        windows::list_shells()
    }
}

pub fn ensure_utf8_locale(cmd: &mut CommandBuilder) {
    let is_utf8 = |v: &str| {
        let up = v.to_ascii_uppercase();
        up.contains("UTF-8") || up.contains("UTF8")
    };
    let already_utf8 = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|k| std::env::var(k).ok().as_deref().is_some_and(is_utf8));
    if already_utf8 {
        return;
    }
    #[cfg(target_os = "macos")]
    let fallback = "en_US.UTF-8";
    #[cfg(all(unix, not(target_os = "macos")))]
    let fallback = "C.UTF-8";
    #[cfg(windows)]
    let fallback = "en_US.UTF-8";
    cmd.env("LANG", fallback);
}

fn apply_common(cmd: &mut CommandBuilder, cwd: Option<String>) {
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("CODEV_TERMINAL", "1");
    ensure_utf8_locale(cmd);

    if let Some(cwd) = cwd {
        cmd.cwd(cwd);
    }
}
#[cfg(windows)]
pub fn windows_shell_path() -> PathBuf {
    if let Some(p) = which_in_path("pwsh.exe") {
        return p;
    }

    if let Some(pf) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
        let candidate = pf.join("PowerShell").join("7").join("pwsh.exe");
        if candidate.is_file() {
            return candidate;
        }
    }

    let system32 = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32");
    let ps5 = system32
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    if ps5.is_file() {
        return ps5;
    }

    system32.join("cmd.exe")
}

#[cfg(windows)]
fn which_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use portable_pty::CommandBuilder;

    use super::{apply_common, sanitize_shell_override};

    #[test]
    fn rejects_non_enumerated_override() {
        let exe = std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(sanitize_shell_override(Some(exe)).is_err());
    }

    #[test]
    fn only_missing_override_uses_default() {
        assert!(sanitize_shell_override(Some("   ".into())).is_err());
        assert_eq!(sanitize_shell_override(None).unwrap(), None);
    }

    #[test]
    fn common_env_marks_codev_terminal() {
        let mut command = CommandBuilder::new("shell");
        apply_common(&mut command, None);

        assert_eq!(command.get_env("CODEV_TERMINAL"), Some(OsStr::new("1")));
        assert_eq!(command.get_env("TERM"), Some(OsStr::new("xterm-256color")));
    }
}
