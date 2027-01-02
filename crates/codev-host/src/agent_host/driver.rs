//! Harness driver abstraction — single source of truth for per-harness
//! wire protocol, baseline capabilities, and environment diagnostics.

use super::{
    bridge::Wire,
    metadata,
    protocol::{Capabilities, HarnessDescriptor, Message, SessionBinding},
    registry,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderBackend {
    None,
    Codex,
    Antigravity,
}

pub trait HarnessDriver: Send + Sync {
    #[allow(dead_code)]
    fn id(&self) -> &'static str;
    fn wire(&self) -> Wire;
    fn provider_backend(&self) -> ProviderBackend {
        ProviderBackend::None
    }
    fn supports_online_runtime_update(&self) -> bool {
        false
    }
    fn harvest_source_label(
        &self,
        binding: &SessionBinding,
        _desktop_agy_root: Option<&Path>,
    ) -> String {
        binding.harness_id.clone()
    }
    fn family_key(&self) -> &'static str {
        match self.wire() {
            Wire::Pi => "pi",
            Wire::Acp => self.id(),
        }
    }
    fn is_managed_pi(&self) -> bool {
        false
    }
    fn is_pi_family(&self) -> bool {
        self.wire() == Wire::Pi
    }
    fn is_codex(&self) -> bool {
        false
    }
    fn is_antigravity(&self) -> bool {
        false
    }
    fn uses_managed_provider_catalog(&self) -> bool {
        self.is_codex() || self.is_antigravity()
    }
    fn uses_acp_fork(&self) -> bool {
        self.is_codex() || self.is_antigravity()
    }
    fn supports_workspace_skill_scan(&self) -> bool {
        self.baseline_capabilities().supports_workspace_skills
    }
    fn supports_native_fork(&self) -> bool {
        self.baseline_capabilities().supports_fork
    }
    fn supports_live_fork(&self) -> bool {
        self.baseline_capabilities().supports_live_fork
    }
    fn supports_thinking_fallback(&self) -> bool {
        self.is_codex() || self.is_antigravity()
    }
    fn needs_cancel_watchdog(&self) -> bool {
        !self.is_pi_family() || self.is_managed_pi()
    }
    fn supports_live_steer(&self, runtime: &super::coordinator::Runtime) -> bool {
        if self.is_pi_family() {
            true
        } else {
            runtime.acp_state().is_some_and(|acp| {
                acp.supports_prompt_steer
                    .load(std::sync::atomic::Ordering::Acquire)
            })
        }
    }
    fn transcript(
        &self,
        _data: &Path,
        _binding: &SessionBinding,
        _cwd: &str,
    ) -> Result<Option<Vec<Message>>, String> {
        Ok(None)
    }
    fn baseline_capabilities(&self) -> Capabilities;
    fn auto_connect_on_create(&self) -> bool {
        self.baseline_capabilities().auto_connect_on_create
    }
    fn supports_offline_model_config(&self) -> bool {
        self.baseline_capabilities().supports_offline_model_config
    }
    fn supports_subagent_max_cost(&self) -> bool {
        self.is_managed_pi()
    }
    fn supports_subagent_target(&self) -> bool {
        true
    }
    fn list_skills(&self, _cwd: Option<&str>) -> Result<Value, String> {
        Err("不支持的代理".into())
    }
    fn list_plugins(&self) -> Result<Value, String> {
        Err("不支持的代理".into())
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
    fn transcript(
        &self,
        _data: &Path,
        binding: &SessionBinding,
        _cwd: &str,
    ) -> Result<Option<Vec<Message>>, String> {
        binding.native_session_path.as_deref().map(|p| super::history::pi_transcript(p.as_ref())).transpose()
    }

    fn id(&self) -> &'static str {
        "pi"
    }

    fn supports_online_runtime_update(&self) -> bool {
        true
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
            supports_live_fork: true,
            is_desktop_only_managed: false,
            installable_in_app: false,
            uses_managed_provider_catalog: false,
            provider_config_mode: "pi".into(),
            filters_skill_slash_commands: true,
            hides_mode_config_option: false,
            supports_live_steer: true,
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
    fn transcript(
        &self,
        data: &Path,
        binding: &SessionBinding,
        cwd: &str,
    ) -> Result<Option<Vec<Message>>, String> {
        super::pi_rust::recover(data, binding, cwd)?.map(|p| super::history::pi_transcript(&p)).transpose()
    }

    fn id(&self) -> &'static str {
        "pi-rust"
    }

    fn supports_online_runtime_update(&self) -> bool {
        true
    }

    fn is_managed_pi(&self) -> bool {
        true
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
            supports_live_fork: true,
            is_desktop_only_managed: true,
            installable_in_app: true,
            uses_managed_provider_catalog: false,
            provider_config_mode: "pi".into(),
            filters_skill_slash_commands: false,
            hides_mode_config_option: false,
            supports_live_steer: true,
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
    fn transcript(
        &self,
        _data: &Path,
        binding: &SessionBinding,
        _cwd: &str,
    ) -> Result<Option<Vec<Message>>, String> {
        let path = binding.native_session_path.as_ref().map(PathBuf::from).or_else(|| {
            binding.native_session_id.as_deref().and_then(super::acp::find_codex_rollout_path)
        });
        path.map(|p| super::history::codex_transcript(&p)).transpose()
    }

    fn id(&self) -> &'static str {
        "acp:codex"
    }

    fn provider_backend(&self) -> ProviderBackend {
        ProviderBackend::Codex
    }

    fn supports_online_runtime_update(&self) -> bool {
        true
    }

    fn is_codex(&self) -> bool {
        true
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
            supports_live_fork: true,
            is_desktop_only_managed: false,
            installable_in_app: false,
            uses_managed_provider_catalog: true,
            provider_config_mode: "codex".into(),
            filters_skill_slash_commands: false,
            hides_mode_config_option: true,
            supports_live_steer: true,
        }
    }

    fn list_skills(&self, cwd: Option<&str>) -> Result<Value, String> {
        super::asset_inventory::codex_skills(cwd)
    }

    fn list_plugins(&self) -> Result<Value, String> {
        super::asset_inventory::cli_plugins("codex")
    }

    fn diagnose(&self, d: &HarnessDescriptor) -> Value {
        let managed_codex_info = super::codex_discovery::managed_codex_info();
        let best_codex = super::codex_discovery::resolve_best_codex_binary();
        let codex_cli_path =
            registry::resolve_binary("codex").map(|p| metadata::display_path(&p));
        let resolved = if let Some(ref info) = managed_codex_info {
            Some(metadata::display_path(&info.entry))
        } else {
            registry::launch(d)
                .ok()
                .map(|(p, _)| metadata::display_path(&p))
        };
        let node_path = registry::resolve_binary("node").map(|p| metadata::display_path(&p));
        let managed = managed_codex_info.is_some();
        let codex_dir = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|h| h.join(".codex")));
        let codex_auth = codex_dir
            .as_ref()
            .is_some_and(|dir| dir.join("auth.json").is_file() || registry::codex_config_has_auth(dir));
        let has_api_key = std::env::var_os("OPENAI_API_KEY").is_some_and(|v| !v.is_empty());
        let codex_native = codex_cli_path.is_some() || best_codex.is_some();
        let mut hints: Vec<String> = vec![];
        let verdict = if resolved.is_none() {
            if node_path.is_none() {
                hints.push("未检测到 Node.js，codex-acp 需要 Node 才可运行。".into());
            }
            if codex_native && !managed {
                hints.push("检测到本机已安装 codex 内核，可在下方一键准备托管 codex-acp 适配器。".into());
            } else {
                hints.push(
                    "未找到 Codex ACP 启动程序，请在下方点击更新安装托管适配器或配置命令行路径。".into(),
                );
            }
            "missing_binary"
        } else if !codex_auth && !has_api_key {
            hints.push("已检测到启动环境，但未在 ~/.codex/auth.json 或 OPENAI_API_KEY 发现凭证；如首次连接报错，请在终端运行 codex login。".into());
            "needs_auth"
        } else {
            "ready"
        };
        let mut payload = diagnose_payload(
            d,
            verdict,
            resolved,
            codex_cli_path,
            node_path,
            managed,
            hints,
        );
        if let Some(obj) = payload.as_object_mut() {
            if let Some(info) = best_codex {
                if let Ok(val) = serde_json::to_value(info) {
                    obj.insert("codexBinary".into(), val);
                }
            }
            if let Some(m) = managed_codex_info {
                obj.insert("managedCodexVersion".into(), json!(m.version));
            }
        }
        payload
    }
}

impl HarnessDriver for AntigravityDriver {
    fn transcript(
        &self,
        _data: &Path,
        binding: &SessionBinding,
        _cwd: &str,
    ) -> Result<Option<Vec<Message>>, String> {
        if !super::antigravity_history::has_indexed_history(binding) {
            return Ok(None);
        }
        let native = binding.native_session_id.as_deref().ok_or("缺少原生会话标识")?;
        binding.native_session_path.as_deref()
            .map(|p| super::antigravity_history::transcript(p.as_ref(), native)).transpose()
    }

    fn id(&self) -> &'static str {
        "acp:antigravity"
    }

    fn provider_backend(&self) -> ProviderBackend {
        ProviderBackend::Antigravity
    }

    fn supports_online_runtime_update(&self) -> bool {
        true
    }

    fn harvest_source_label(
        &self,
        binding: &SessionBinding,
        desktop_agy_root: Option<&Path>,
    ) -> String {
        if let (Some(desktop_root), Some(sess_path)) =
            (desktop_agy_root, binding.native_session_path.as_deref())
        {
            let norm_sess = sess_path.replace('\\', "/").to_ascii_lowercase();
            let norm_root = desktop_root.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
            if norm_sess.starts_with(norm_root.trim_end_matches('/')) {
                return "antigravity:desktop".into();
            }
        }
        "antigravity:builtin".into()
    }

    fn is_antigravity(&self) -> bool {
        true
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
            supports_partial_fork: true,
            supports_live_fork: true,
            is_desktop_only_managed: false,
            installable_in_app: false,
            uses_managed_provider_catalog: true,
            provider_config_mode: "antigravity".into(),
            filters_skill_slash_commands: false,
            hides_mode_config_option: false,
            supports_live_steer: true,
        }
    }

    fn list_skills(&self, cwd: Option<&str>) -> Result<Value, String> {
        super::asset_inventory::antigravity_skills(cwd)
    }

    fn list_plugins(&self) -> Result<Value, String> {
        super::asset_inventory::cli_plugins("agy")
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
            supports_live_fork: false,
            is_desktop_only_managed: false,
            installable_in_app: false,
            uses_managed_provider_catalog: false,
            provider_config_mode: String::new(),
            filters_skill_slash_commands: false,
            hides_mode_config_option: false,
            supports_live_steer: false,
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
