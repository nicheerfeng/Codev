use codev_host::pty::shell;
use portable_pty::CommandBuilder;
use std::fs;
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ShellKind {
    Zsh,
    Bash,
    Fish,
    Other,
}

impl ShellKind {
    fn from_path(path: &str) -> Self {
        match path.rsplit('/').next().unwrap_or("") {
            "zsh" => Self::Zsh,
            "bash" => Self::Bash,
            "fish" => Self::Fish,
            _ => Self::Other,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum WslShellIntegration {
    Zsh {
        zdotdir: String,
        user_zdotdir: Option<String>,
    },
    Bash {
        rcfile: String,
    },
    Fish,
    None,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct WslLaunchSpec {
    args: Vec<String>,
}

pub(super) fn build_wsl(cwd: Option<String>, distro: String) -> Result<CommandBuilder, String> {
    crate::modules::workspace::validate_wsl_distro_name(&distro)?;
    let shell_path = crate::modules::workspace::wsl_login_shell(distro.clone())?;
    let shell_kind = ShellKind::from_path(&shell_path);
    let integration = match shell_kind {
        ShellKind::Zsh => match prepare_wsl_zdotdir(&distro) {
            Ok(zdotdir) => {
                let user_zdotdir = match probe_wsl_zdotdir(&distro, &shell_path) {
                    Ok(path) if !path.is_empty() && path != zdotdir => Some(path),
                    Ok(_) => None,
                    Err(e) => {
                        log::warn!("WSL zsh ZDOTDIR probe failed for {distro}: {e}");
                        None
                    }
                };
                WslShellIntegration::Zsh {
                    zdotdir,
                    user_zdotdir,
                }
            }
            Err(e) => {
                log::warn!("WSL zsh shell integration disabled for {distro}: {e}");
                WslShellIntegration::None
            }
        },
        ShellKind::Bash => match prepare_wsl_bash_rcfile(&distro) {
            Ok(rcfile) => WslShellIntegration::Bash { rcfile },
            Err(e) => {
                log::warn!("WSL bash shell integration disabled for {distro}: {e}");
                WslShellIntegration::None
            }
        },
        ShellKind::Fish => match prepare_wsl_fish_conf_d(&distro) {
            Ok(()) => WslShellIntegration::Fish,
            Err(e) => {
                log::warn!("WSL fish shell integration disabled for {distro}: {e}");
                WslShellIntegration::None
            }
        },
        ShellKind::Other => {
            log::info!(
                "unsupported WSL shell '{}', spawning without integration",
                shell_path
            );
            WslShellIntegration::None
        }
    };
    let spec = build_wsl_launch_spec(
        cwd.as_deref(),
        &distro,
        &shell_path,
        shell_kind,
        integration,
    );
    let mut cmd = CommandBuilder::new("wsl.exe");
    for arg in &spec.args {
        cmd.arg(arg);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("CODEV_TERMINAL", "1");
    shell::ensure_utf8_locale(&mut cmd);
    log::info!("spawning WSL shell: {distro} ({shell_path})");
    Ok(cmd)
}

fn build_wsl_launch_spec(
    cwd: Option<&str>,
    distro: &str,
    shell_path: &str,
    shell_kind: ShellKind,
    integration: WslShellIntegration,
) -> WslLaunchSpec {
    let mut args = vec![
        "-d".to_string(),
        distro.to_string(),
        "--cd".to_string(),
        cwd.filter(|s| !s.is_empty()).unwrap_or("~").to_string(),
        "--exec".to_string(),
    ];
    match (shell_kind, integration) {
        (
            ShellKind::Zsh,
            WslShellIntegration::Zsh {
                zdotdir,
                user_zdotdir,
            },
        ) => {
            args.push("env".to_string());
            if let Some(user_zdotdir) = user_zdotdir {
                args.push(format!("CODEV_USER_ZDOTDIR={user_zdotdir}"));
            }
            args.push(format!("ZDOTDIR={zdotdir}"));
            args.push(shell_path.to_string());
            args.push("-l".to_string());
        }
        (ShellKind::Bash, WslShellIntegration::Bash { rcfile }) => {
            args.push(shell_path.to_string());
            args.push("--rcfile".to_string());
            args.push(rcfile);
            args.push("-i".to_string());
        }
        (ShellKind::Fish, WslShellIntegration::Fish) => {
            args.push("env".to_string());
            args.push("fish_features=no-mark-prompt".to_string());
            args.push(shell_path.to_string());
            args.push("-i".to_string());
            args.push("-C".to_string());
            args.push(shell::FISH_REINSTALL_PROMPT.to_string());
        }
        (ShellKind::Zsh, WslShellIntegration::None) => {
            args.push(shell_path.to_string());
            args.push("-l".to_string());
        }
        (ShellKind::Bash, WslShellIntegration::None)
        | (ShellKind::Fish, WslShellIntegration::None) => {
            args.push(shell_path.to_string());
            args.push("-i".to_string());
        }
        (ShellKind::Other, _) => args.push(shell_path.to_string()),
        _ => {
            args.push(shell_path.to_string());
        }
    }
    WslLaunchSpec { args }
}

fn probe_wsl_zdotdir(distro: &str, shell_path: &str) -> Result<String, String> {
    let out = crate::modules::workspace::wsl_exec_capture(
        distro,
        shell_path,
        &["-c", r#"printf %s "${ZDOTDIR:-$HOME}""#],
    )?;
    Ok(crate::modules::workspace::normalize_wsl_value(out, ""))
}

fn prepare_wsl_integration_dir(distro: &str, shell: &str) -> Result<(String, PathBuf), String> {
    let home = crate::modules::workspace::wsl_home(distro.to_string())?;
    let linux_dir = format!(
        "{}/.cache/codev/shell-integration/{shell}",
        home.trim_end_matches('/')
    );
    let unc_dir = crate::modules::workspace::wsl_path_to_unc(distro, &linux_dir);
    fs::create_dir_all(&unc_dir).map_err(|e| format!("create {}: {e}", unc_dir.display()))?;
    Ok((linux_dir, unc_dir))
}

fn normalize_script(content: &str) -> String {
    content.replace("\r\n", "\n")
}

fn prepare_wsl_zdotdir(distro: &str) -> Result<String, String> {
    let (linux_dir, unc_dir) = prepare_wsl_integration_dir(distro, "zsh")?;
    shell::write_if_changed(
        &unc_dir.join(".zshenv"),
        &normalize_script(shell::zshenv_script()),
    )?;
    shell::write_if_changed(
        &unc_dir.join(".zprofile"),
        &normalize_script(shell::zprofile_script()),
    )?;
    shell::write_if_changed(
        &unc_dir.join(".zshrc"),
        &normalize_script(shell::zshrc_script()),
    )?;
    shell::write_if_changed(
        &unc_dir.join(".zlogin"),
        &normalize_script(shell::zlogin_script()),
    )?;
    Ok(linux_dir)
}

fn prepare_wsl_bash_rcfile(distro: &str) -> Result<String, String> {
    let (linux_dir, _unc_dir) = prepare_wsl_integration_dir(distro, "bash")?;
    let linux_rc = format!("{linux_dir}/bashrc");
    let unc_file = crate::modules::workspace::wsl_path_to_unc(distro, &linux_rc);
    let content = normalize_script(shell::bashrc_script());
    shell::write_if_changed(&unc_file, &content)?;
    Ok(linux_rc)
}

fn prepare_wsl_fish_conf_d(distro: &str) -> Result<(), String> {
    let home = crate::modules::workspace::wsl_home(distro.to_string())?;
    let linux_dir = format!("{}/.config/fish/conf.d", home.trim_end_matches('/'));
    let unc_dir = crate::modules::workspace::wsl_path_to_unc(distro, &linux_dir);
    fs::create_dir_all(&unc_dir).map_err(|e| format!("create {}: {e}", unc_dir.display()))?;
    let unc_file = unc_dir.join("codev.fish");
    let content = normalize_script(shell::fish_init_script());
    shell::write_if_changed(&unc_file, &content)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_wsl_zsh_launch_spec_with_env_and_login() {
        let spec = build_wsl_launch_spec(
            Some("/home/vinicios/repo"),
            "Ubuntu",
            "/usr/bin/zsh",
            ShellKind::Zsh,
            WslShellIntegration::Zsh {
                zdotdir: "/home/vinicios/.cache/codev/shell-integration/zsh".into(),
                user_zdotdir: None,
            },
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "/home/vinicios/repo".to_string(),
                "--exec".to_string(),
                "env".to_string(),
                "ZDOTDIR=/home/vinicios/.cache/codev/shell-integration/zsh".to_string(),
                "/usr/bin/zsh".to_string(),
                "-l".to_string(),
            ]
        );
    }

    #[test]
    fn builds_wsl_zsh_launch_spec_with_user_zdotdir_probe() {
        let spec = build_wsl_launch_spec(
            Some("/home/vinicios/repo"),
            "Ubuntu",
            "/usr/bin/zsh",
            ShellKind::Zsh,
            WslShellIntegration::Zsh {
                zdotdir: "/home/vinicios/.cache/codev/shell-integration/zsh".into(),
                user_zdotdir: Some("/home/vinicios/.config/zsh".into()),
            },
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "/home/vinicios/repo".to_string(),
                "--exec".to_string(),
                "env".to_string(),
                "CODEV_USER_ZDOTDIR=/home/vinicios/.config/zsh".to_string(),
                "ZDOTDIR=/home/vinicios/.cache/codev/shell-integration/zsh".to_string(),
                "/usr/bin/zsh".to_string(),
                "-l".to_string(),
            ]
        );
    }

    #[test]
    fn builds_wsl_zsh_launch_spec_without_integration_still_uses_login_shell() {
        let spec = build_wsl_launch_spec(
            Some("/home/vinicios/repo"),
            "Ubuntu",
            "/usr/bin/zsh",
            ShellKind::Zsh,
            WslShellIntegration::None,
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "/home/vinicios/repo".to_string(),
                "--exec".to_string(),
                "/usr/bin/zsh".to_string(),
                "-l".to_string(),
            ]
        );
    }

    #[test]
    fn builds_wsl_bash_launch_spec_with_rcfile() {
        let spec = build_wsl_launch_spec(
            Some("/home/vinicios/repo"),
            "Ubuntu",
            "/bin/bash",
            ShellKind::Bash,
            WslShellIntegration::Bash {
                rcfile: "/home/vinicios/.cache/codev/shell-integration/bash/bashrc".into(),
            },
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "/home/vinicios/repo".to_string(),
                "--exec".to_string(),
                "/bin/bash".to_string(),
                "--rcfile".to_string(),
                "/home/vinicios/.cache/codev/shell-integration/bash/bashrc".to_string(),
                "-i".to_string(),
            ]
        );
    }

    #[test]
    fn builds_wsl_fish_launch_spec_without_init_command() {
        let spec = build_wsl_launch_spec(
            Some("/home/vinicios/repo"),
            "Ubuntu",
            "/usr/bin/fish",
            ShellKind::Fish,
            WslShellIntegration::Fish,
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "/home/vinicios/repo".to_string(),
                "--exec".to_string(),
                "env".to_string(),
                "fish_features=no-mark-prompt".to_string(),
                "/usr/bin/fish".to_string(),
                "-i".to_string(),
                "-C".to_string(),
                shell::FISH_REINSTALL_PROMPT.to_string(),
            ]
        );
    }

    #[test]
    fn builds_wsl_other_shell_without_integration() {
        let spec = build_wsl_launch_spec(
            None,
            "Ubuntu",
            "/usr/bin/nu",
            ShellKind::Other,
            WslShellIntegration::None,
        );
        assert_eq!(
            spec.args,
            vec![
                "-d".to_string(),
                "Ubuntu".to_string(),
                "--cd".to_string(),
                "~".to_string(),
                "--exec".to_string(),
                "/usr/bin/nu".to_string(),
            ]
        );
    }
}
