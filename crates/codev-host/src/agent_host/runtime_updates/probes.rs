//! Local & upstream version probes for Pi, Pi Rust, Codex, and Antigravity CLI.

use super::super::{
    codex_discovery::{
        find_global_codex_cli, managed_codex_info, probe_binary_version_cached,
        resolve_best_codex_binary, DEFAULT_CODEX_ACP_VERSION,
    },
    contracts::{HarnessRuntimeComponent, HarnessRuntimeStatus},
    metadata::display_path,
    pi_rust_install,
    protocol::HarnessDescriptor,
    registry,
    semver::{is_newer, parse_semver},
};
use super::discovery::{
    detect_pi_npm_package, infer_install_source, resolve_tool_binary, CODEX_ACP_PKG,
    DEFAULT_PI_PKG,
};
use serde_json::Value;
use std::{env, path::Path, time::Duration};

pub(super) const CODEX_CLI_PKG: &str = "@openai/codex";
const METADATA_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn fetch_npm_latest(package: &str) -> Result<String, String> {
    let encoded = package.replace('/', "%2f");
    let urls = [
        format!("https://registry.npmjs.org/-/package/{encoded}/dist-tags"),
        format!("https://registry.npmmirror.com/-/package/{encoded}/dist-tags"),
    ];
    let agent = ureq::AgentBuilder::new().timeout(METADATA_TIMEOUT).build();
    let mut last_err = String::new();
    for url in urls {
        match agent.get(&url).call() {
            Ok(resp) => {
                let parsed: Value = resp
                    .into_json()
                    .map_err(|e| format!("解析 {package} 版本清单失败：{e}"))?;
                if let Some(ver) = parsed
                    .get("latest")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|v| parse_semver(v).is_some())
                {
                    return Ok(ver.to_string());
                }
                last_err = format!("{package} 的 dist-tags 缺少有效的 latest 版本");
            }
            Err(err) => last_err = err.to_string(),
        }
    }
    Err(format!("查询 {package} 最新版本失败：{last_err}"))
}

fn fetch_agy_latest() -> Result<String, String> {
    let os = match env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "windows",
        other => return Err(format!("不支持的操作系统：{other}")),
    };
    let arch = match env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => return Err(format!("不支持的 CPU 架构：{other}")),
    };
    let url = format!(
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{os}_{arch}.json"
    );
    let body: Value = ureq::AgentBuilder::new()
        .timeout(METADATA_TIMEOUT)
        .build()
        .get(&url)
        .call()
        .map_err(|e| format!("查询 Antigravity CLI 最新版本失败：{e}"))?
        .into_json()
        .map_err(|e| format!("解析 Antigravity CLI 版本清单失败：{e}"))?;
    let ver = body
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| parse_semver(v).is_some())
        .ok_or("Antigravity CLI 版本清单缺少有效版本号")?;
    Ok(ver.to_string())
}

pub(super) fn probe_pi_status(
    descriptor: Option<&HarnessDescriptor>,
    check_remote: bool,
) -> HarnessRuntimeStatus {
    let custom_bin = descriptor
        .filter(|d| !d.command.trim().is_empty() && d.command != "pi")
        .and_then(|d| registry::resolve_binary(&d.command));
    let launcher = custom_bin.or_else(|| resolve_tool_binary("pi"));
    let installed = launcher.is_some();
    let current = launcher.as_deref().and_then(probe_binary_version_cached);
    let pkg = launcher.as_deref().map(detect_pi_npm_package).unwrap_or(DEFAULT_PI_PKG);

    let (latest, check_error) = if check_remote {
        match fetch_npm_latest(pkg) {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(e)),
        }
    } else {
        (None, None)
    };
    let update_available = match (current.as_deref(), latest.as_deref()) {
        (Some(c), Some(l)) => is_newer(l, c),
        _ => false,
    };
    let summary = match (current.as_deref(), latest.as_deref(), installed) {
        (Some(c), Some(l), _) if update_available => format!("当前 {c} · 可更新至 {l}"),
        (Some(c), Some(_), _) => format!("当前 {c} · 已是最新"),
        (Some(c), None, _) => format!("当前 {c}"),
        (None, _, true) => "已定位 Pi，未能读取版本号".into(),
        (None, _, false) => "未检测到 Pi CLI".into(),
    };

    HarnessRuntimeStatus {
        harness_id: "pi".into(),
        checked_remote: check_remote,
        updating: false,
        update_available,
        can_update: installed && update_available,
        summary,
        components: vec![HarnessRuntimeComponent {
            id: "pi-cli".into(),
            label: format!("Pi CLI ({pkg})"),
            installed,
            current_version: current,
            latest_version: latest,
            update_available,
            updatable: installed,
            source: Some("npm".into()),
            source_label: Some(pkg.into()),
            path: launcher.as_deref().map(display_path),
            note: None,
        }],
        check_error,
    }
}

pub(super) fn probe_pi_rust_status(
    data: &Path,
    installing: bool,
    check_remote: bool,
) -> HarnessRuntimeStatus {
    let raw = pi_rust_install::status(data, installing);
    let state = raw["state"].as_str().unwrap_or("notInstalled");
    let installed = state == "ready";
    let current = installed
        .then(|| pi_rust_install::installed_version(data))
        .flatten();
    let binary = pi_rust_install::resolve(data).ok();
    let (latest, check_error) = if check_remote && state != "unsupported" {
        match pi_rust_install::fetch_latest_version() {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(e)),
        }
    } else {
        (None, None)
    };
    let update_available = match (current.as_deref(), latest.as_deref()) {
        (Some(c), Some(l)) => is_newer(l, c),
        _ => false,
    };
    let can_update = pi_rust_install::installation_enabled()
        && ((installed && update_available) || matches!(state, "notInstalled" | "broken"));
    let summary = match (state, current.as_deref(), latest.as_deref()) {
        ("installing", _, _) => "正在安装/更新 Pi Rust…".into(),
        ("unsupported", _, _) => "当前平台暂不支持 Pi Rust".into(),
        ("broken", _, _) => "Pi Rust 安装已损坏，可重新安装".into(),
        ("notInstalled", _, Some(l)) => format!("尚未安装 · 最新 {l}"),
        ("notInstalled", _, None) => "尚未安装 Pi Rust".into(),
        ("ready", Some(c), Some(l)) if update_available => format!("当前 {c} · 可更新至 {l}"),
        ("ready", Some(c), Some(_)) => format!("当前 {c} · 已是最新"),
        ("ready", Some(c), None) => format!("当前 {c}"),
        _ => "未知状态".into(),
    };
    HarnessRuntimeStatus {
        harness_id: pi_rust_install::ID.into(),
        checked_remote: check_remote,
        updating: installing,
        update_available,
        can_update,
        summary,
        components: vec![HarnessRuntimeComponent {
            id: "pi-rust".into(),
            label: "Pi Rust".into(),
            installed,
            current_version: current,
            latest_version: latest,
            update_available,
            updatable: can_update,
            source: Some("managed".into()),
            source_label: Some("Codev 托管程序".into()),
            path: binary.as_deref().map(display_path),
            note: raw["error"].as_str().map(str::to_string),
        }],
        check_error,
    }
}

pub(super) fn probe_codex_status(check_remote: bool) -> HarnessRuntimeStatus {
    let best_kernel = resolve_best_codex_binary();
    let managed = managed_codex_info();
    let global_cli = find_global_codex_cli();

    let mut check_errors = Vec::new();
    let (latest_acp, latest_cli) = if check_remote {
        let acp = fetch_npm_latest(CODEX_ACP_PKG)
            .map_err(|e| check_errors.push(e))
            .ok();
        let cli = fetch_npm_latest(CODEX_CLI_PKG)
            .map_err(|e| check_errors.push(e))
            .ok();
        (acp, cli)
    } else {
        (None, None)
    };

    let managed_ver = managed.as_ref().map(|m| m.version.clone());
    let acp_outdated = match (managed_ver.as_deref(), latest_acp.as_deref()) {
        (None, _) => true,
        (Some(c), Some(l)) => is_newer(l, c),
        (Some(c), None) => is_newer(DEFAULT_CODEX_ACP_VERSION, c),
    };
    let cli_ver = global_cli.as_ref().and_then(|c| c.version.clone());
    let cli_outdated = match (cli_ver.as_deref(), latest_cli.as_deref()) {
        (Some(c), Some(l)) => is_newer(l, c),
        _ => false,
    };
    let update_available = acp_outdated || cli_outdated;

    let mut components = Vec::new();
    components.push(if let Some(ref kernel) = best_kernel {
        HarnessRuntimeComponent {
            id: "codex-kernel".into(),
            label: "生效 Codex 内核".into(),
            installed: true,
            current_version: kernel.version.clone(),
            latest_version: latest_cli.clone(),
            update_available: kernel
                .version
                .as_deref()
                .zip(latest_cli.as_deref())
                .is_some_and(|(c, l)| is_newer(l, c)),
            updatable: false,
            source: Some(kernel.source.clone()),
            source_label: Some(kernel.source_label.clone()),
            path: Some(kernel.path.clone()),
            note: None,
        }
    } else {
        HarnessRuntimeComponent {
            id: "codex-kernel".into(),
            label: "生效 Codex 内核".into(),
            installed: false,
            current_version: None,
            latest_version: latest_cli.clone(),
            update_available: true,
            updatable: false,
            source: None,
            source_label: None,
            path: None,
            note: Some("未找到 codex 可执行程序，可点击更新安装托管适配器".into()),
        }
    });

    components.push(HarnessRuntimeComponent {
        id: "codex-acp".into(),
        label: "Codex ACP 适配器".into(),
        installed: managed.is_some(),
        current_version: managed_ver.clone(),
        latest_version: latest_acp.clone(),
        update_available: acp_outdated,
        updatable: true,
        source: Some("managed".into()),
        source_label: Some(if managed.is_some() {
            "Codev 托管适配器".into()
        } else {
            "尚未准备托管适配器".into()
        }),
        path: managed.as_ref().map(|m| display_path(&m.entry)),
        note: None,
    });

    if let Some(cli) = global_cli {
        components.push(HarnessRuntimeComponent {
            id: "codex-cli".into(),
            label: "全局 Codex CLI".into(),
            installed: true,
            current_version: cli_ver.clone(),
            latest_version: latest_cli.clone(),
            update_available: cli_outdated,
            updatable: true,
            source: Some(infer_install_source(&cli.launcher).into()),
            source_label: Some("npm / CLI".into()),
            path: Some(display_path(&cli.launcher)),
            note: None,
        });
    }

    let summary = match (&best_kernel, &managed_ver, update_available) {
        (Some(k), Some(m), true) => format!(
            "生效内核 {}（{}）· ACP {} · 有可用更新",
            k.version.as_deref().unwrap_or("未知"),
            k.source_label,
            m
        ),
        (Some(k), Some(m), false) => format!(
            "生效内核 {}（{}）· ACP {} · {}",
            k.version.as_deref().unwrap_or("未知"),
            k.source_label,
            m,
            if check_remote { "已是最新" } else { "就绪" }
        ),
        (Some(k), None, _) => format!(
            "生效内核 {}（{}）· 建议安装托管 ACP 适配器",
            k.version.as_deref().unwrap_or("未知"),
            k.source_label
        ),
        (None, _, _) => "未检测到 Codex 运行时，可点击更新安装托管适配器".into(),
    };

    HarnessRuntimeStatus {
        harness_id: "acp:codex".into(),
        checked_remote: check_remote,
        updating: false,
        update_available,
        can_update: update_available || managed.is_none(),
        summary,
        components,
        check_error: (!check_errors.is_empty()).then(|| check_errors.join("；")),
    }
}

pub(super) fn probe_antigravity_status(
    descriptor: Option<&HarnessDescriptor>,
    check_remote: bool,
) -> HarnessRuntimeStatus {
    let custom_bin = descriptor
        .filter(|d| !d.command.trim().is_empty() && d.command != "agy")
        .and_then(|d| registry::resolve_binary(&d.command));
    let bin = custom_bin.or_else(|| resolve_tool_binary("agy"));
    let installed = bin.is_some();
    let current = bin.as_deref().and_then(probe_binary_version_cached);
    let (latest, check_error) = if check_remote {
        match fetch_agy_latest() {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(e)),
        }
    } else {
        (None, None)
    };
    let update_available = match (current.as_deref(), latest.as_deref()) {
        (Some(c), Some(l)) => is_newer(l, c),
        _ => false,
    };
    let summary = match (current.as_deref(), latest.as_deref(), installed) {
        (Some(c), Some(l), _) if update_available => format!("当前 {c} · 可更新至 {l}"),
        (Some(c), Some(_), _) => format!("当前 {c} · 已是最新"),
        (Some(c), None, _) => format!("当前 {c}"),
        (None, _, true) => "已定位 Antigravity CLI，未能读取版本号".into(),
        (None, _, false) => "未检测到 Antigravity CLI (agy)".into(),
    };

    HarnessRuntimeStatus {
        harness_id: "acp:antigravity".into(),
        checked_remote: check_remote,
        updating: false,
        update_available,
        can_update: installed && update_available,
        summary,
        components: vec![HarnessRuntimeComponent {
            id: "agy-cli".into(),
            label: "Antigravity CLI (agy)".into(),
            installed,
            current_version: current,
            latest_version: latest,
            update_available,
            updatable: installed,
            source: Some("official".into()),
            source_label: Some("官方安装器".into()),
            path: bin.as_deref().map(display_path),
            note: None,
        }],
        check_error,
    }
}
