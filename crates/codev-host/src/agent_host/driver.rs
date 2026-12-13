//! Harness driver abstraction — single source of truth for per-harness
//! wire protocol, baseline capabilities, and environment diagnostics.

use super::{
    bridge::Wire,
    metadata,
    protocol::{Capabilities, HarnessDescriptor},
    registry,
};
use serde_json::{json, Value};
use std::path::PathBuf;

pub trait HarnessDriver: Send + Sync {
    #[allow(dead_code)]
    fn id(&self) -> &'static str;
    fn wire(&self) -> Wire;
    fn baseline_capabilities(&self) -> Capabilities;
    fn auto_connect_on_create(&self) -> bool {
        self.baseline_capabilities().auto_connect_on_create
    }
    fn supports_offline_model_config(&self) -> bool {
        self.baseline_capabilities().supports_offline_model_config
    }
    fn diagnose(&self, descriptor: &HarnessDescriptor) -> Value;
}

pub struct PiDriver;
pub struct PiRustDriver;
pub struct CodexDriver;
pub struct AntigravityDriver;
pub struct GenericAcpDriver;

static PI_DRIVER: PiDriver = PiDriver;
static PI_RUST_DRIVER: PiRustDriver = PiRustDriver;
static CODEX_DRIVER: CodexDriver = CodexDriver;
static ANTIGRAVITY_DRIVER: AntigravityDriver = AntigravityDriver;
static GENERIC_ACP_DRIVER: GenericAcpDriver = GenericAcpDriver;

pub fn driver_for(harness_id: &str) -> &'static dyn HarnessDriver {
    match harness_id {
        "pi" => &PI_DRIVER,
        "pi-rust" => &PI_RUST_DRIVER,
        "acp:codex" => &CODEX_DRIVER,
        "acp:antigravity" => &ANTIGRAVITY_DRIVER,
        _ => &GENERIC_ACP_DRIVER,
    }
}

pub fn driver_for_wire(wire: Wire, harness_id: &str) -> &'static dyn HarnessDriver {
    match wire {
        Wire::Pi => {
            if harness_id == super::pi_rust_install::ID {
                &PI_RUST_DRIVER
            } else {
                &PI_DRIVER
            }
        }
        Wire::Acp => driver_for(harness_id),
    }
}

pub fn driver_for_kind(harness_id: &str, kind: &str) -> &'static dyn HarnessDriver {
    let wire = if kind == "nativePi" {
        Wire::Pi
    } else {
        Wire::Acp
    };
    driver_for_wire(wire, harness_id)
}

impl HarnessDriver for PiDriver {
    fn id(&self) -> &'static str {
        "pi"
    }

    fn wire(&self) -> Wire {
        Wire::Pi
    }

    fn baseline_capabilities(&self) -> Capabilities {
        Capabilities {
            supports_resume: true,
            supports_fork: true,
            supports_thinking: true,
            supports_permission: false,
            supports_images: true,
            supports_file_mentions: true,
            supports_queue: true,
            supports_compaction: true,
            supports_model_selection: true,
            supports_skills: true,
            supports_extension_ui: true,
            supports_context_usage: true,
            auto_connect_on_create: false,
            supports_offline_model_config: true,
            supports_workspace_skills: false,
            supports_slash_skill_invocation: true,
            supports_background_steer_wait: false,
            supports_partial_fork: true,
            is_desktop_only_managed: false,
        }
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let resolved = registry::launch(d)
            .ok()
            .map(|(p, _)| metadata::display_path(&p));
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let pi_home = super::history::pi_home();
        let has_models = pi_home
            .as_ref()
            .is_some_and(|p| p.join("models.json").is_file());
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            hints.push(
                "未找到 pi 可执行程序，请确认已全局安装 Pi CLI 或在下方填写完整路径。".into(),
            );
            if node_path.is_some() {
                hints.push("已检测到 Node 运行时；若终端能运行 pi 但此处找不到，请检查 GUI PATH 与 npm 全局目录。".into());
            }
            "missing_binary"
        } else if !has_models {
            hints.push("已找到 Pi 程序；首次使用如未看到模型，请确认 ~/.pi/agent/models.json 或已在终端运行过 pi 登录。".into());
            "needs_config"
        } else {
            "ready"
        };
        diagnose_payload(d, verdict, resolved, None, node_path, false, hints)
    }
}

impl HarnessDriver for PiRustDriver {
    fn id(&self) -> &'static str {
        "pi-rust"
    }

    fn wire(&self) -> Wire {
        Wire::Pi
    }

    fn baseline_capabilities(&self) -> Capabilities {
        Capabilities {
            supports_resume: true,
            supports_fork: true,
            supports_thinking: true,
            supports_permission: false,
            supports_images: false,
            supports_file_mentions: true,
            supports_queue: true,
            supports_compaction: true,
            supports_model_selection: true,
            supports_skills: true,
            supports_extension_ui: true,
            supports_context_usage: false,
            auto_connect_on_create: false,
            supports_offline_model_config: true,
            supports_workspace_skills: false,
            supports_slash_skill_invocation: true,
            supports_background_steer_wait: false,
            supports_partial_fork: true,
            is_desktop_only_managed: true,
        }
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let resolved = registry::launch(d)
            .ok()
            .map(|(p, _)| metadata::display_path(&p));
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            hints.push(format!("未在 PATH 或配置路径中找到 {}", d.command));
            "missing_binary"
        } else {
            "ready"
        };
        diagnose_payload(d, verdict, resolved, None, node_path, false, hints)
    }
}

impl HarnessDriver for CodexDriver {
    fn id(&self) -> &'static str {
        "acp:codex"
    }

    fn wire(&self) -> Wire {
        Wire::Acp
    }

    fn baseline_capabilities(&self) -> Capabilities {
        Capabilities {
            supports_resume: true,
            supports_fork: true,
            supports_thinking: true,
            supports_permission: true,
            supports_images: true,
            supports_file_mentions: true,
            supports_queue: true,
            supports_compaction: false,
            supports_model_selection: true,
            supports_skills: true,
            supports_extension_ui: false,
            supports_context_usage: false,
            auto_connect_on_create: true,
            supports_offline_model_config: true,
            supports_workspace_skills: false,
            supports_slash_skill_invocation: false,
            supports_background_steer_wait: false,
            supports_partial_fork: true,
            is_desktop_only_managed: false,
        }
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let managed_codex_entry = registry::managed_codex();
        let codex_cli_path =
            registry::resolve_binary("codex").map(|p| metadata::display_path(&p));
        let resolved = if let Some((_, ref entry)) = managed_codex_entry {
            Some(metadata::display_path(entry))
        } else {
            registry::launch(d)
                .ok()
                .map(|(p, _)| metadata::display_path(&p))
        };
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let managed = managed_codex_entry.is_some();
        let codex_dir = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|h| h.join(".codex")));
        let codex_auth = codex_dir
            .as_ref()
            .is_some_and(|dir| dir.join("auth.json").is_file() || registry::codex_config_has_auth(dir));
        let has_api_key = std::env::var_os("OPENAI_API_KEY").is_some_and(|v| !v.is_empty());
        let codex_native = codex_cli_path.is_some();
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            if node_path.is_none() {
                hints.push("未检测到 Node.js，codex-acp 需要 Node 才可运行。".into());
            }
            if codex_native && !managed {
                hints.push("检测到本机已安装 codex CLI，但缺少 codex-acp 桥接器；可运行 pnpm agent:prepare 准备托管适配器。".into());
            } else {
                hints.push(
                    "未找到 Codex ACP 启动程序，请在下方配置或运行 pnpm agent:prepare。".into(),
                );
            }
            "missing_binary"
        } else if !codex_auth && !has_api_key {
            hints.push("已检测到启动环境，但未在 ~/.codex/auth.json 或 OPENAI_API_KEY 发现凭证；如首次连接报错，请在终端运行 codex login。".into());
            "needs_auth"
        } else {
            "ready"
        };
        diagnose_payload(
            d,
            verdict,
            resolved,
            codex_cli_path,
            node_path,
            managed,
            hints,
        )
    }
}

impl HarnessDriver for AntigravityDriver {
    fn id(&self) -> &'static str {
        "acp:antigravity"
    }

    fn wire(&self) -> Wire {
        Wire::Acp
    }

    fn baseline_capabilities(&self) -> Capabilities {
        Capabilities {
            supports_resume: true,
            supports_fork: true,
            supports_thinking: false,
            supports_permission: true,
            supports_images: true,
            supports_file_mentions: true,
            supports_queue: true,
            supports_compaction: false,
            supports_model_selection: true,
            supports_skills: true,
            supports_extension_ui: false,
            supports_context_usage: false,
            auto_connect_on_create: true,
            supports_offline_model_config: true,
            supports_workspace_skills: true,
            supports_slash_skill_invocation: true,
            supports_background_steer_wait: true,
            supports_partial_fork: false,
            is_desktop_only_managed: false,
        }
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let resolved = registry::launch(d)
            .ok()
            .map(|(p, _)| metadata::display_path(&p));
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            hints.push("未找到 agy 命令，请安装 Antigravity CLI 或填写完整路径（Windows 通常位于 %LOCALAPPDATA%\\agy\\bin）。".into());
            "missing_binary"
        } else {
            "ready"
        };
        diagnose_payload(d, verdict, resolved, None, node_path, false, hints)
    }
}

impl HarnessDriver for GenericAcpDriver {
    fn id(&self) -> &'static str {
        "acp"
    }

    fn wire(&self) -> Wire {
        Wire::Acp
    }

    fn baseline_capabilities(&self) -> Capabilities {
        Capabilities {
            supports_resume: true,
            supports_fork: false,
            supports_thinking: false,
            supports_permission: true,
            supports_images: true,
            supports_file_mentions: true,
            supports_queue: true,
            supports_compaction: false,
            supports_model_selection: true,
            supports_skills: true,
            supports_extension_ui: false,
            supports_context_usage: false,
            auto_connect_on_create: false,
            supports_offline_model_config: false,
            supports_workspace_skills: false,
            supports_slash_skill_invocation: true,
            supports_background_steer_wait: false,
            supports_partial_fork: false,
            is_desktop_only_managed: false,
        }
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let resolved = registry::launch(d)
            .ok()
            .map(|(p, _)| metadata::display_path(&p));
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            hints.push(format!("未在 PATH 或配置路径中找到 {}", d.command));
            "missing_binary"
        } else {
            "ready"
        };
        diagnose_payload(d, verdict, resolved, None, node_path, false, hints)
    }
}

fn diagnose_payload(
    d: &HarnessDescriptor,
    verdict: &str,
    resolved: Option<String>,
    codex_cli_path: Option<String>,
    node_path: Option<String>,
    managed: bool,
    hints: Vec<String>,
) -> Value {
    json!({
        "id": d.id,
        "displayName": d.display_name,
        "verdict": verdict,
        "installed": resolved.is_some(),
        "resolvedPath": resolved,
        "codexCliPath": codex_cli_path,
        "nodePath": node_path,
        "managedCodex": managed,
        "hints": hints,
    })
}
