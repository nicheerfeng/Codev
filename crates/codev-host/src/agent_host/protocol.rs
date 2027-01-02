//! Wire contract shared by the desktop, mobile browser and standalone host.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};
use ts_rs::TS;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(rename_all = "camelCase")]
pub struct Capabilities {
    pub supports_resume: bool,
    pub supports_fork: bool,
    pub supports_thinking: bool,
    pub supports_permission: bool,
    pub supports_images: bool,
    pub supports_file_mentions: bool,
    pub supports_queue: bool,
    pub supports_compaction: bool,
    pub supports_model_selection: bool,
    pub supports_skills: bool,
    pub supports_extension_ui: bool,
    pub supports_context_usage: bool,
    pub auto_connect_on_create: bool,
    pub supports_offline_model_config: bool,
    pub supports_workspace_skills: bool,
    pub supports_slash_skill_invocation: bool,
    pub supports_background_steer_wait: bool,
    pub supports_partial_fork: bool,
    pub supports_live_fork: bool,
    pub is_desktop_only_managed: bool,
    #[serde(default)]
    pub installable_in_app: bool,
    #[serde(default)]
    pub uses_managed_provider_catalog: bool,
    #[serde(default)]
    pub provider_config_mode: String,
    #[serde(default)]
    pub filters_skill_slash_commands: bool,
    #[serde(default)]
    pub hides_mode_config_option: bool,
    #[serde(default)]
    pub supports_live_steer: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct HarnessDescriptor {
    pub id: String,
    pub display_name: String,
    pub kind: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub capabilities: Capabilities,
}

fn default_true() -> bool {
    true
}

fn default_workspace_kind() -> String {
    "regular".into()
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub cwd: String,
    pub title: String,
    #[serde(default = "default_true")]
    pub manual: bool,
    #[serde(default = "default_workspace_kind")]
    pub kind: String,
}

impl Workspace {
    pub fn is_chat(&self) -> bool {
        self.kind == "chat"
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(rename_all = "camelCase")]
pub struct SessionPreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub thinking_level: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub configs: std::collections::BTreeMap<String, String>,
}

impl SessionPreferences {
    pub fn is_empty(&self) -> bool {
        self.model_id.is_none()
            && self.model_provider.is_none()
            && self.thinking_level.is_none()
            && self.configs.is_empty()
    }
}

fn default_max_concurrent() -> u32 {
    4
}

fn default_max_per_parent() -> u32 {
    30
}

fn default_idle_ttl_secs() -> u32 {
    180
}

fn default_max_depth() -> u32 {
    2
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    Completed,
    Failed,
    Cancelled,
    BudgetExceeded,
    Interrupted,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct TmpForkMeta {
    pub parent_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub anchor_entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub quoted_excerpt: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct SubagentMeta {
    pub origin_parent_session_id: String,
    pub root_session_id: String,
    pub depth: u8,
    pub agent_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub agent_role: Option<String>,
    // Legacy `accessMode` keys in persisted bindings are ignored on load: subagents share
    // their harness's normal session permissions.
    #[serde(default)]
    pub run_seq: u32,
    #[serde(default)]
    pub completed_seq: u32,
    #[serde(default)]
    pub delivered_seq: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(skip)]
    pub pending_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_outcome: Option<RunOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_cost_usd: Option<f64>,
    #[serde(default)]
    pub promoted: bool,
    #[serde(default)]
    pub adopted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub trace_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(rename_all = "camelCase")]
pub struct OrchestrationSettings {
    pub enabled: bool,
    #[serde(default = "default_max_concurrent")]
    pub max_concurrent: u32,
    #[serde(default = "default_max_per_parent")]
    pub max_per_parent: u32,
    #[serde(default = "default_idle_ttl_secs")]
    pub idle_ttl_secs: u32,
    #[serde(default = "default_max_depth")]
    pub max_depth: u32,
    #[serde(default)]
    pub workspace_session_read: bool,
    #[serde(default)]
    pub workspace_session_manage: bool,
    #[serde(default)]
    pub allow_subagent_browser: bool,
    #[serde(default)]
    pub allow_cross_workspace_mail: bool,
}

impl Default for OrchestrationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            max_concurrent: default_max_concurrent(),
            max_per_parent: default_max_per_parent(),
            idle_ttl_secs: default_idle_ttl_secs(),
            max_depth: default_max_depth(),
            workspace_session_read: false,
            workspace_session_manage: false,
            allow_subagent_browser: false,
            allow_cross_workspace_mail: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBinding {
    pub id: String,
    pub workspace_id: String,
    pub harness_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub title_is_placeholder: bool,
    #[serde(default)]
    pub native_session_id: Option<String>,
    #[serde(default)]
    pub native_session_path: Option<String>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub imported: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub temporary: bool,
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "SessionPreferences::is_empty")]
    pub preferences: SessionPreferences,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent: Option<SubagentMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmp_fork: Option<TmpForkMeta>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub kind: String,
    pub role: String,
    pub text: String,
    pub thinking: String,
    pub tool_name: String,
    pub tool_call_id: String,
    pub tool_kind: String,
    #[ts(type = "unknown")]
    pub arguments: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub diff: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(type = "Array<{ path?: string; line?: number }>")]
    pub locations: Vec<Value>,
    pub is_error: bool,
    pub status: String,
    #[ts(type = "Array<unknown>")]
    pub images: Vec<Value>,
    pub streaming: bool,
    /// Unix milliseconds; 0 means the native record did not expose a usable time.
    #[ts(type = "number")]
    pub created_at: u64,
    pub raw_kind: String,
    pub source_event_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub optimistic_id: Option<String>,
}

impl Message {
    pub fn clamp_arguments_size(&mut self) -> bool {
        if self.arguments.is_null() || matches!(self.arguments, Value::Bool(_) | Value::Number(_)) {
            return false;
        }
        if let Value::String(ref text) = self.arguments {
            if text.len() <= 128 * 1024 {
                return false;
            }
        } else if self.arguments.to_string().len() <= 128 * 1024 {
            return false;
        }
        self.arguments = serde_json::json!("参数过长，实时视图只展示摘要；原生历史保留完整内容");
        true
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HostToolsPolicy {
    pub read: String,
    pub write: String,
    pub permission: String,
    pub allow_outside_workspace: bool,
}
impl Default for HostToolsPolicy {
    fn default() -> Self {
        Self {
            read: "allow".into(),
            write: "allow".into(),
            permission: "allow_all".into(),
            allow_outside_workspace: true,
        }
    }
}

impl HostToolsPolicy {
    /// Parses a stored policy JSON object, normalizing legacy boolean `read` values.
    pub fn from_value(value: &Value) -> Self {
        let Some(mut obj) = value.as_object().cloned() else {
            return Self::default();
        };
        if let Some(read_bool) = obj.get("read").and_then(Value::as_bool) {
            obj.insert(
                "read".into(),
                Value::String(if read_bool { "allow" } else { "deny" }.into()),
            );
        }
        serde_json::from_value::<Self>(Value::Object(obj)).unwrap_or_default()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct PendingRequest {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub message: String,
    #[ts(type = "Array<string | { optionId: string; name: string; kind?: string }>")]
    pub options: Vec<Value>,
    pub default_value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    #[serde(flatten)]
    pub binding: SessionBinding,
    pub instance_id: Option<String>,
    #[serde(default)]
    pub revision: u64,
    pub state: String,
    pub capabilities: Capabilities,
    pub messages: Vec<Message>,
    pub models: Vec<Value>,
    #[serde(skip)]
    pub runtime_models: Vec<Value>,
    pub model: Option<Value>,
    #[serde(default)]
    pub active_model: Option<Value>,
    #[serde(default)]
    pub model_pending: bool,
    #[serde(default)]
    pub model_catalog_version: u64,
    #[serde(default)]
    pub model_catalog_error: Option<String>,
    #[serde(default)]
    pub model_selection_error: Option<String>,
    pub thinking_levels: Vec<String>,
    pub thinking_level: String,
    pub config_options: Vec<Value>,
    pub commands: Vec<Value>,
    pub pending_requests: Vec<PendingRequest>,
    #[serde(serialize_with = "serialize_queue")]
    pub queue: Vec<Value>,
    #[serde(default)]
    pub queue_paused: bool,
    pub context: Value,
    #[serde(default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub statuses: serde_json::Map<String, Value>,
    pub error: Option<String>,
    pub history_loaded: bool,
    pub history_offset: usize,
    pub history_available: bool,
    pub truncated: bool,
}

/// Settle any lingering streaming flags or unfinished tool cards when a turn ends,
/// aborts, or crashes so UI cards never spin indefinitely.
pub fn settle_unfinished_turn_messages(view: &mut SessionView, aborted: bool) {
    for m in &mut view.messages {
        m.streaming = false;
        if m.status == "streaming" {
            m.status = if aborted {
                "error".into()
            } else {
                "completed".into()
            };
        }
        if m.kind == "toolCall"
            && matches!(m.status.as_str(), "running" | "pending" | "in_progress")
        {
            m.status = "error".into();
            m.is_error = true;
            if m.text.trim().is_empty() {
                m.text = if aborted {
                    "工具执行已中止".into()
                } else {
                    "工具执行未完成（轮次已结束）".into()
                };
            }
        }
    }
}

impl SessionView {
    pub fn new(binding: SessionBinding) -> Self {
        let native_pi = super::driver::driver_for(&binding.harness_id).is_pi_family();
        // Saved settings are a preview; the runtime still validates them before sending.
        let model = binding
            .preferences
            .model_id
            .as_deref()
            .filter(|id| native_pi && !id.is_empty())
            .map(|id| {
                serde_json::json!({
                    "id": id,
                    "provider": binding.preferences.model_provider.as_deref().unwrap_or_default(),
                })
            });
        let thinking_level = if native_pi {
            binding
                .preferences
                .thinking_level
                .clone()
                .unwrap_or_default()
        } else {
            String::new()
        };
        let capabilities = super::driver::driver_for(&binding.harness_id).baseline_capabilities();
        Self {
            binding,
            instance_id: None,
            revision: 0,
            state: "stopped".into(),
            capabilities,
            messages: vec![],
            models: vec![],
            runtime_models: vec![],
            model,
            active_model: None,
            model_pending: false,
            model_catalog_version: 0,
            model_catalog_error: None,
            model_selection_error: None,
            thinking_levels: vec![],
            thinking_level,
            config_options: vec![],
            commands: vec![],
            pending_requests: vec![],
            queue: vec![],
            queue_paused: false,
            context: Value::Null,
            statuses: serde_json::Map::new(),
            error: None,
            history_loaded: false,
            history_offset: 0,
            history_available: false,
            truncated: false,
        }
    }
    pub fn clone_without_messages(&self) -> Self {
        Self {
            binding: self.binding.clone(),
            instance_id: self.instance_id.clone(),
            revision: self.revision,
            state: self.state.clone(),
            capabilities: self.capabilities.clone(),
            messages: Vec::new(),
            models: self.models.clone(),
            runtime_models: self.runtime_models.clone(),
            model: self.model.clone(),
            active_model: self.active_model.clone(),
            model_pending: self.model_pending,
            model_catalog_version: self.model_catalog_version,
            model_catalog_error: self.model_catalog_error.clone(),
            model_selection_error: self.model_selection_error.clone(),
            thinking_levels: self.thinking_levels.clone(),
            thinking_level: self.thinking_level.clone(),
            config_options: self.config_options.clone(),
            commands: self.commands.clone(),
            pending_requests: self.pending_requests.clone(),
            queue: self.queue.clone(),
            queue_paused: self.queue_paused,
            context: self.context.clone(),
            statuses: self.statuses.clone(),
            error: self.error.clone(),
            history_loaded: self.history_loaded,
            history_offset: self.history_offset,
            history_available: self.history_available,
            truncated: self.truncated,
        }
    }
    pub fn busy(&self) -> bool {
        matches!(
            self.state.as_str(),
            "starting" | "working" | "stopping" | "compacting"
        )
    }
}

fn queue_origin_label(origin: &str) -> &'static str {
    match origin {
        "subagent_result" => "子代理回执",
        "mail" => "邮箱消息",
        "cron" => "定时任务",
        "mail_wake" => "邮箱提醒",
        _ => "系统",
    }
}

fn serialize_queue<S: serde::Serializer>(
    queue: &[Value],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    let previews = queue
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let images = item
                .get("images")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut entry = serde_json::json!({
                "id": item.get("id").and_then(Value::as_str).unwrap_or(""),
                "index": index,
                "text": super::session_refs::body(&text(item, "text")).chars().take(2000).collect::<String>(),
                "imageCount": images.len(),
                "sessionRefs": item.get("sessionRefs"),
                "images": images,
                "steer": item.get("steer").and_then(Value::as_bool).unwrap_or(false),
            });
            if let Some(origin) = item.get("origin").and_then(Value::as_str) {
                if let Some(obj) = entry.as_object_mut() {
                    obj.insert("origin".into(), serde_json::json!(origin));
                    obj.insert(
                        "originLabel".into(),
                        serde_json::json!(queue_origin_label(origin)),
                    );
                }
            }
            entry
        })
        .collect::<Vec<_>>();
    previews.serialize(serializer)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub request_id: String,
    pub operation: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub instance_id: Option<String>,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub protocol_version: u32,
    pub sequence: u64,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub payload: Value,
}

#[derive(Clone, Debug)]
pub struct Principal {
    pub id: String,
    pub desktop: bool,
}
impl Principal {
    pub fn require_desktop(&self) -> Result<(), String> {
        if self.desktop {
            Ok(())
        } else {
            Err("此操作只能在本机桌面完成".into())
        }
    }
}
