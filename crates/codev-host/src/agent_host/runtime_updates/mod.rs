//! Unified runtime discovery, upstream version check, and anchored update engine
//! for Pi, Pi Rust, Codex ACP (+ Codex CLI), and Antigravity CLI.

mod discovery;
mod probes;

pub(crate) use discovery::resolve_tool_binary;

use super::{
    codex_discovery::{
        find_global_codex_cli, invalidate_version_cache, managed_codex_info,
        DEFAULT_CODEX_ACP_VERSION,
    },
    contracts::HarnessRuntimeStatus,
    coordinator::Host,
    pi_rust_install,
    protocol::HarnessDescriptor,
    registry,
    semver::is_newer,
};
use discovery::{
    detect_pi_npm_package, install_or_update_managed_codex_acp, run_anchored_npm_install,
    run_command_capture, CODEX_ACP_PKG, UPDATE_TIMEOUT,
};
use probes::{
    fetch_npm_latest, probe_antigravity_status, probe_codex_status, probe_pi_rust_status,
    probe_pi_status, CODEX_CLI_PKG,
};
use std::{collections::HashSet, path::Path, sync::Arc};

pub(crate) fn check_harness_runtime(
    host_dir: &Path,
    descriptor: &HarnessDescriptor,
    pi_rust_installing: bool,
    updating: bool,
    check_remote: bool,
) -> HarnessRuntimeStatus {
    let mut status = match descriptor.id.as_str() {
        "pi" => probe_pi_status(Some(descriptor), check_remote),
        pi_rust_install::ID => probe_pi_rust_status(host_dir, pi_rust_installing, check_remote),
        "acp:codex" => probe_codex_status(check_remote),
        "acp:antigravity" => probe_antigravity_status(Some(descriptor), check_remote),
        _ => HarnessRuntimeStatus {
            harness_id: descriptor.id.clone(),
            checked_remote: false,
            updating: false,
            update_available: false,
            can_update: false,
            summary: String::new(),
            components: Vec::new(),
            check_error: None,
        },
    };
    status.updating = updating;
    status
}

pub(crate) async fn execute_runtime_update(
    host: &Arc<Host>,
    harness_id: &str,
) -> Result<HarnessRuntimeStatus, String> {
    if !matches!(
        harness_id,
        "pi" | "pi-rust" | "acp:codex" | "acp:antigravity"
    ) {
        return Err(format!("不支持对该代理执行在线更新：{harness_id}"));
    }

    let _update_guard = {
        let mut inflight = super::bridge::lock(&host.runtime_updating);
        if !inflight.insert(harness_id.to_string()) {
            return Err("正在更新中，请稍候".into());
        }
        ScopeGuard {
            set: &host.runtime_updating,
            key: harness_id.to_string(),
        }
    };

    if harness_id == pi_rust_install::ID {
        let _installing = host
            .pi_rust_installing
            .try_lock()
            .map_err(|_| "Pi Rust 正在安装或卸载")?;
        let _profile = host.pi_rust_profile.lock().await;
        if host.pi_rust_login.load(std::sync::atomic::Ordering::Acquire) {
            return Err("请先关闭 Pi Rust 登录终端".into());
        }
        let runtimes = host.pi_rust_runtimes();
        if runtimes
            .iter()
            .any(|(id, _)| host.view(id).is_ok_and(|v| v.busy()))
        {
            return Err("请先停止正在运行的 Pi Rust 会话，再更新".into());
        }
        let host_clone = host.clone();
        let ids: Vec<String> = runtimes.iter().map(|(id, _)| id.clone()).collect();
        tokio::task::spawn_blocking(move || {
            for id in ids {
                let _ = host_clone.stop_runtime(&id);
            }
            pi_rust_install::install(&host_clone.directory)
        })
        .await
        .map_err(|e| e.to_string())??;
        super::bridge::lock(&host.state).global_dirty = true;
        return Ok(probe_pi_rust_status(&host.directory, false, true));
    }

    let descriptor = host
        .harnesses()
        .into_iter()
        .find(|h| h.id == harness_id)
        .ok_or("代理配置不存在")?;

    let status = tokio::task::spawn_blocking(move || -> Result<HarnessRuntimeStatus, String> {
        match descriptor.id.as_str() {
            "pi" => {
                let custom = (!descriptor.command.trim().is_empty() && descriptor.command != "pi")
                    .then(|| registry::resolve_binary(&descriptor.command))
                    .flatten();
                let launcher = custom
                    .or_else(|| resolve_tool_binary("pi"))
                    .ok_or("未找到已安装的 Pi CLI")?;
                let pkg = detect_pi_npm_package(&launcher);
                run_anchored_npm_install(Some(&launcher), pkg)?;
                Ok(probe_pi_status(Some(&descriptor), true))
            }
            "acp:codex" => {
                let latest_acp =
                    fetch_npm_latest(CODEX_ACP_PKG).unwrap_or_else(|_| DEFAULT_CODEX_ACP_VERSION.into());
                let current_acp = managed_codex_info().map(|m| m.version);
                if current_acp.as_deref() != Some(latest_acp.as_str()) {
                    install_or_update_managed_codex_acp(&latest_acp)?;
                }
                if let Some(cli) = find_global_codex_cli() {
                    if let Ok(latest_cli) = fetch_npm_latest(CODEX_CLI_PKG) {
                        let outdated = cli
                            .version
                            .as_deref()
                            .is_some_and(|c| is_newer(&latest_cli, c));
                        if outdated {
                            let launcher_norm = cli
                                .launcher
                                .to_string_lossy()
                                .replace('\\', "/")
                                .to_ascii_lowercase();
                            let is_pkg_mgr = launcher_norm.contains("/npm/")
                                || launcher_norm.contains("/pnpm/")
                                || launcher_norm.contains("/volta/")
                                || launcher_norm.contains("/.volta/")
                                || launcher_norm.contains("/.bun/")
                                || launcher_norm.contains("/nvm/");
                            if is_pkg_mgr {
                                if let Err(err) = run_anchored_npm_install(Some(&cli.launcher), CODEX_CLI_PKG) {
                                    log::warn!("全局 Codex CLI 自动更新未完成：{err}");
                                }
                            }
                        }
                    }
                }
                invalidate_version_cache();
                Ok(probe_codex_status(true))
            }
            "acp:antigravity" => {
                let custom = (!descriptor.command.trim().is_empty() && descriptor.command != "agy")
                    .then(|| registry::resolve_binary(&descriptor.command))
                    .flatten();
                let bin = custom
                    .or_else(|| resolve_tool_binary("agy"))
                    .ok_or("未找到 Antigravity CLI (agy)")?;
                let dir = bin.parent();
                run_command_capture(&bin, &["update".into()], None, &[dir], UPDATE_TIMEOUT)?;
                invalidate_version_cache();
                Ok(probe_antigravity_status(Some(&descriptor), true))
            }
            other => Err(format!("不支持更新：{other}")),
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    super::bridge::lock(&host.state).global_dirty = true;
    Ok(status)
}

struct ScopeGuard<'a> {
    set: &'a std::sync::Mutex<HashSet<String>>,
    key: String,
}

impl Drop for ScopeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.key);
        }
    }
}
