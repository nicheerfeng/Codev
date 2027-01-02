//! Host-owned state, ordered snapshots and one supervised runtime per session.
mod runtime;
mod sessions;

use super::{
    antigravity_history,
    bridge::{lock, Bridge, Wire},
    history,
    metadata::{self, MetadataStore},
    native_history::NativeHistory,
    protocol::*,
    registry,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tokio::sync::{broadcast, watch};

#[derive(Clone, Debug, Default)]
pub struct PendingRuntimeConfig {
    pub model: Option<(String, String)>,
    pub thinking: Option<String>,
    pub configs: Vec<(String, String)>,
}

impl PendingRuntimeConfig {
    pub fn is_empty(&self) -> bool {
        self.model.is_none() && self.thinking.is_none() && self.configs.is_empty()
    }

    pub fn set_config(&mut self, config_id: String, value: String) {
        if let Some(existing) = self.configs.iter_mut().find(|(id, _)| id == &config_id) {
            existing.1 = value;
        } else {
            self.configs.push((config_id, value));
        }
    }

    pub fn overlay_on_view(&self, view: &mut SessionView) {
        if let Some((ref provider, ref model_id)) = self.model {
            let matched = view
                .models
                .iter()
                .find(|m| {
                    text(m, "id") == *model_id
                        && (provider.is_empty()
                            || text(m, "provider").is_empty()
                            || text(m, "provider") == *provider)
                })
                .cloned();
            if let Some(found) = matched {
                view.model = Some(found);
            } else {
                view.model = Some(json!({
                    "id": model_id,
                    "provider": if provider.is_empty() { view.binding.harness_id.clone() } else { provider.clone() },
                    "name": model_id,
                }));
            }
            for opt in &mut view.config_options {
                if text(opt, "category") == "model" || text(opt, "id") == "model" {
                    opt["currentValue"] = json!(model_id);
                }
            }
        }
        if let Some(ref level) = self.thinking {
            view.thinking_level = level.clone();
            for opt in &mut view.config_options {
                let category = text(opt, "category");
                let oid = text(opt, "id");
                if matches!(category.as_str(), "thought_level" | "thinking")
                    || oid.contains("thinking")
                    || oid == "thought_level"
                {
                    opt["currentValue"] = json!(level);
                }
            }
        }
        for (config_id, val) in &self.configs {
            if let Some(opt) = view.config_options.iter_mut().find(|o| text(o, "id") == *config_id) {
                opt["currentValue"] = json!(val);
            }
        }
    }
}

#[derive(Default)]
pub struct PiRuntimeState {
    pub steering: Mutex<Vec<Value>>,
    pub running: AtomicBool,
    pub compacting: AtomicBool,
    pub models_at_start: Option<super::pi_settings::ModelConfig>,
}

#[derive(Default)]
pub struct AcpRuntimeState {
    pub permission_ids: Mutex<HashMap<String, Value>>,
    pub elicitation_ids: Mutex<HashMap<String, Value>>,
    pub pending_replay_prefix: Mutex<Option<String>>,
    pub fs_approvals: Mutex<HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    pub session_auto_write: AtomicBool,
    pub supports_prompt_steer: AtomicBool,
    pub supports_steering_rpc: AtomicBool,
    pub update_steps_calls: Mutex<HashSet<String>>,
    pub agy_relay: Option<Arc<super::providers::LoopbackRelay>>,
}

pub enum DriverRuntimeState {
    Pi(PiRuntimeState),
    Acp(AcpRuntimeState),
}

pub struct Runtime {
    pub(super) references: super::session_refs::Access,
    pub instance: String,
    pub bridge: Arc<Bridge>,
    pub native_id: Mutex<Option<String>>,
    pub gate: tokio::sync::Mutex<()>,
    pub reply_gate: tokio::sync::Mutex<()>,
    pub cancelled: AtomicBool,
    pub closing: AtomicBool,
    pub device_read_only: AtomicBool,
    pub loading_history: AtomicBool,
    pub active_prompts: AtomicUsize,
    pub cancel_seq: AtomicU64,
    pub last_activity_ms: AtomicU64,
    pub pending_config: Mutex<PendingRuntimeConfig>,
    pub driver_state: DriverRuntimeState,
}

impl Runtime {
    pub fn pi_state(&self) -> Option<&PiRuntimeState> {
        match &self.driver_state {
            DriverRuntimeState::Pi(state) => Some(state),
            DriverRuntimeState::Acp(_) => None,
        }
    }

    pub fn acp_state(&self) -> Option<&AcpRuntimeState> {
        match &self.driver_state {
            DriverRuntimeState::Acp(state) => Some(state),
            DriverRuntimeState::Pi(_) => None,
        }
    }

    pub fn drain_fs_approvals(&self) {
        if let Some(acp) = self.acp_state() {
            for (_, tx) in lock(&acp.fs_approvals).drain() {
                let _ = tx.send(false);
            }
        }
    }
}

impl Runtime {
    pub fn touch_activity(&self) {
        self.last_activity_ms.store(now_ms(), Ordering::Release);
    }
}
pub struct State {
    pub sequence: u64,
    pub workspaces: BTreeMap<String, Workspace>,
    pub sessions: BTreeMap<String, SessionView>,
    pub dirty: HashSet<String>,
    pub dirty_messages: HashMap<String, HashSet<String>>,
    pub global_dirty: bool,
    pub published_messages: HashMap<String, HashMap<String, Message>>,
    pub published_revisions: HashMap<String, u64>,
}
pub type Outcome = Result<Value, String>;
pub struct CachedRequest {
    pub fingerprint: String,
    pub reply: watch::Sender<Option<Outcome>>,
}
const RETIRED_HARNESSES: &[&str] = &["acp:claude", "acp:gemini"];

pub const SESSION_COOKIE_NAME: &str = "codev_session";
const EVENT_REPLAY_CAP: usize = 128;

pub struct Host {
    pub browser: super::browser::BrowserService,
    pub(super) references: super::session_refs::Service,
    pub(super) orchestration: super::orchestration::Service,
    pub(super) bot: super::bot::BotService,
    pub(super) cron: super::cron::CronService,
    pub(super) injections: super::builtin_skill::InjectionState,
    pub id: String,
    pub desktop_token: String,
    pub state: Mutex<State>,
    pub store: Mutex<MetadataStore>,
    pub runtimes: Mutex<HashMap<String, Arc<Runtime>>>,
    pub opening: tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub events: broadcast::Sender<Event>,
    /// Bounded ring of recent events supporting `sinceSeq` incremental replay on WS reconnect.
    pub event_log: Mutex<VecDeque<Event>>,
    /// In-memory HMAC secret for Plane C `HttpOnly` session cookies; rotated on disconnect-all kill-switch.
    pub cookie_secret: Mutex<String>,
    pub requests: Mutex<HashMap<String, CachedRequest>>,
    pub completed: Mutex<VecDeque<String>>,
    pub send_dedupe: Mutex<HashMap<(String, String), std::time::Instant>>,
    pub(super) unread_sessions: Mutex<HashSet<String>>,
    pub(super) attention_prefs: Mutex<super::contracts::AttentionPrefs>,
    pub auth: Mutex<super::auth::PairingState>,
    pub remote: Mutex<Option<super::server::RemoteListener>>,
    pub remote_enabled: std::sync::atomic::AtomicBool,
    pub web_directory: PathBuf,
    pub directory: PathBuf,
    pub shutdown: Arc<tokio::sync::Notify>,
    /// Notified on desktop `host.remote.disconnect_all` kill-switch to immediately sever all remote WS/PTY streams.
    pub remote_disconnect: Arc<tokio::sync::Notify>,
    native_history: Mutex<NativeHistory>,
    pub(super) native_refresh: tokio::sync::Mutex<()>,
    pub(super) usage_sync: tokio::sync::Mutex<()>,
    pub(super) pi_rust_installing: tokio::sync::Mutex<()>,
    pub(super) pi_rust_profile: tokio::sync::Mutex<()>,
    pub(super) runtime_updating: Mutex<HashSet<String>>,
    pub(super) provider_gate: tokio::sync::RwLock<()>,
    pub(super) pi_model_catalog: Mutex<super::pi_models::ModelCatalog>,
    pub vcs: Arc<crate::vcs::VcsService>,
    pub vcs_watcher: crate::vcs::VcsWatcher,
    vcs_refresh_inflight: Mutex<HashMap<String, bool>>,
    pub vcs_background_enabled: std::sync::atomic::AtomicBool,
    pub forge: Arc<crate::forge::ForgeService>,
    pub workspace_registry: Arc<crate::workspace::WorkspaceRegistry>,
    pub fs: Arc<crate::fs::FsService>,
    pub pty: Arc<crate::pty::PtyManager>,
    pub app_db: Arc<crate::app_db::HostAppDb>,
}

fn utc_date_folder() -> String {
    let days = (now() / 86_400) as i64;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

pub(super) fn truncate_prompt_title(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let head: String = chars.by_ref().take(8).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

pub(super) fn new_session_binding(
    id: String,
    workspace_id: &str,
    harness: &str,
    title: &str,
) -> SessionBinding {
    let trimmed = title.trim();
    let is_placeholder = trimmed.is_empty() || trimmed == "新会话";
    SessionBinding {
        id,
        workspace_id: workspace_id.into(),
        harness_id: harness.into(),
        title: if trimmed.is_empty() {
            "新会话".into()
        } else {
            title.chars().take(120).collect()
        },
        title_is_placeholder: is_placeholder,
        native_session_id: None,
        native_session_path: None,
        archived: false,
        pinned: false,
        read_only: false,
        imported: false,
        temporary: false,
        updated_at: now(),
        preferences: SessionPreferences::default(),
        subagent: None,
        tmp_fork: None,
    }
}

pub(super) fn native_session_key(binding: &SessionBinding) -> String {
    let native_id = binding
        .native_session_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| {
            if super::driver::driver_for(&binding.harness_id).is_managed_pi() {
                &binding.id
            } else {
                ""
            }
        });
    format!("{}:{}", binding.harness_id, native_id)
}

/// Remove native `.jsonl` artifacts owned exclusively by an unpromoted `tmp_fork` session.
/// Returns `true` when the artifact was safely deleted (or already absent) and does not need
/// to be recorded in `hiddenNativeSessions`. External ACP databases (codex/antigravity) are
/// never deleted directly and return `false`.
pub(super) fn remove_tmp_fork_native_file(
    data: &Path,
    binding: &SessionBinding,
    other_bindings: &[SessionBinding],
) -> bool {
    if binding.tmp_fork.is_none() {
        return false;
    }
    let driver = super::driver::driver_for(&binding.harness_id);
    if driver.is_managed_pi() {
        if let Some(native_path) = binding.native_session_path.as_deref() {
            let p = Path::new(native_path);
            let expected_dir = super::pi_rust_install::root(data)
                .join("sessions")
                .join(&binding.id);
            let exists_outside = p.exists()
                && expected_dir.canonicalize().ok().is_none_or(|dir| {
                    p.canonicalize()
                        .ok()
                        .is_none_or(|canon| !canon.starts_with(&dir))
                });
            if exists_outside {
                return false;
            }
        }
        return super::pi_rust::remove_session_dir(data, &binding.id);
    }
    if !driver.is_pi_family() {
        return false;
    }
    let Some(path_str) = binding.native_session_path.as_deref().filter(|s| !s.is_empty()) else {
        return false;
    };
    let path = Path::new(path_str);
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
    {
        return false;
    }
    let target_canon = path.canonicalize().ok();
    let shared_by_other = other_bindings.iter().any(|other| {
        if other.id == binding.id {
            return false;
        }
        let Some(other_path) = other.native_session_path.as_deref() else {
            return false;
        };
        if other_path == path_str {
            return true;
        }
        match (&target_canon, Path::new(other_path).canonicalize().ok()) {
            (Some(a), Some(b)) => a == &b,
            _ => false,
        }
    });
    if shared_by_other {
        return false;
    }
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return true,
        Err(_) => return false,
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return false;
    }
    match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(error) => {
            log::warn!("无法删除 Pi 临时分叉文件 {}：{error}", path.display());
            false
        }
    }
}

fn is_supported_acp_cleanup(binding: &SessionBinding) -> Option<(String, String)> {
    let driver = super::driver::driver_for(&binding.harness_id);
    if !driver.is_antigravity() && !driver.is_codex() {
        return None;
    }
    let nid = binding.native_session_id.as_deref()?.trim();
    if uuid::Uuid::parse_str(nid).is_err() {
        return None;
    }
    Some((binding.harness_id.clone(), nid.to_string()))
}

fn record_hidden_native_keys(store: &Mutex<MetadataStore>, keys: Vec<String>) {
    if keys.is_empty() {
        return;
    }
    let store = lock(store);
    let mut hidden = store
        .preference("hiddenNativeSessions")
        .and_then(|v| serde_json::from_value::<HashSet<String>>(v).ok())
        .unwrap_or_default();
    let mut dirty = false;
    for key in keys {
        if hidden.insert(key) {
            dirty = true;
        }
    }
    if dirty {
        let _ = store.set_preference("hiddenNativeSessions", &json!(hidden));
    }
}

async fn run_cli_cleanup_cmd(bin: &Path, args: &[String], extra_env: &[(&str, &str)]) -> bool {
    let std_cmd = registry::command_for(bin, args);
    let mut cmd = tokio::process::Command::from(std_cmd);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(15), cmd.status()).await {
        Ok(Ok(status)) => status.success(),
        _ => false,
    }
}

/// Run official non-interactive CLI cleanup for unpromoted ACP `tmp_fork` sessions.
/// Returns the subset of `(harness_id, native_id)` items that failed and must fall back
/// to `hiddenNativeSessions`. Only valid UUIDs are passed to external CLIs.
pub(super) async fn cleanup_acp_tmp_forks(items: Vec<(String, String)>) -> Vec<(String, String)> {
    let mut agy_items: Vec<(String, String)> = Vec::new();
    let mut codex_items: Vec<(String, String)> = Vec::new();
    let mut failed: Vec<(String, String)> = Vec::new();

    for (harness_id, native_id) in items {
        if uuid::Uuid::parse_str(&native_id).is_err() {
            failed.push((harness_id, native_id));
            continue;
        }
        let driver = super::driver::driver_for(&harness_id);
        if driver.is_antigravity() {
            agy_items.push((harness_id, native_id));
        } else if driver.is_codex() {
            codex_items.push((harness_id, native_id));
        } else {
            failed.push((harness_id, native_id));
        }
    }

    if !agy_items.is_empty() {
        let bin = tokio::task::spawn_blocking(|| super::runtime_updates::resolve_tool_binary("agy"))
            .await
            .ok()
            .flatten();
        if let Some(bin) = bin {
            let mut args = vec!["conversations".into(), "clean".into(), "--yes".into()];
            args.extend(agy_items.iter().map(|(_, id)| id.clone()));
            let ok = run_cli_cleanup_cmd(&bin, &args, &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")]).await;
            if !ok {
                failed.extend(agy_items);
            }
        } else {
            failed.extend(agy_items);
        }
    }

    if !codex_items.is_empty() {
        let bin = tokio::task::spawn_blocking(|| {
            super::codex_discovery::resolve_best_codex_binary()
                .map(|info| PathBuf::from(info.path))
                .or_else(|| super::codex_discovery::find_global_codex_cli().map(|c| c.native_binary))
        })
        .await
        .ok()
        .flatten();
        if let Some(bin) = bin {
            for (harness_id, id) in codex_items {
                let args = vec!["delete".into(), "--force".into(), id.clone()];
                if !run_cli_cleanup_cmd(&bin, &args, &[]).await {
                    failed.push((harness_id, id));
                }
            }
        } else {
            failed.extend(codex_items);
        }
    }

    failed
}
impl Host {
    pub fn open(directory: PathBuf, web_directory: PathBuf) -> Result<Arc<Self>, String> {
        Self::open_with_pty(directory, web_directory, Arc::new(crate::pty::PtyManager::new()))
    }

    pub fn open_with_pty(directory: PathBuf, web_directory: PathBuf, pty: Arc<crate::pty::PtyManager>) -> Result<Arc<Self>, String> {
        Self::open_with_shared(directory, web_directory, pty, None)
    }

    pub fn open_with_shared(
        directory: PathBuf,
        web_directory: PathBuf,
        pty: Arc<crate::pty::PtyManager>,
        shared_db: Option<codev_db::SharedDb>,
    ) -> Result<Arc<Self>, String> {
        Self::open_with_services(
            directory,
            web_directory,
            pty,
            Arc::new(crate::fs::FsService::new()),
            shared_db,
        )
    }

    pub fn open_with_services(
        directory: PathBuf,
        web_directory: PathBuf,
        pty: Arc<crate::pty::PtyManager>,
        fs: Arc<crate::fs::FsService>,
        shared_db: Option<codev_db::SharedDb>,
    ) -> Result<Arc<Self>, String> {
        let app_db = Arc::new(match shared_db {
            Some(db) => crate::app_db::HostAppDb::from_shared(db),
            None => crate::app_db::HostAppDb::open_in(&directory)?,
        });
        let store = MetadataStore::from_shared(app_db.shared_db());
        let workspaces: BTreeMap<String, Workspace> = store
            .workspaces()?
            .into_iter()
            .map(|w| (w.id.clone(), w))
            .collect();
        let mut hidden = store
            .preference("hiddenNativeSessions")
            .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
            .unwrap_or_default();
        let mut hidden_dirty = false;
        let raw_sessions = store.sessions()?;
        let mut pending_acp_cleanups: Vec<(String, String)> = Vec::new();
        let sessions: BTreeMap<String, SessionView> = raw_sessions
            .iter()
            .filter(|binding| {
                if binding.tmp_fork.is_some() {
                    let cleaned = remove_tmp_fork_native_file(&directory, binding, &raw_sessions);
                    if !cleaned {
                        if let Some(item) = is_supported_acp_cleanup(binding) {
                            pending_acp_cleanups.push(item);
                        } else if binding.native_session_id.is_some()
                            || super::driver::driver_for(&binding.harness_id).is_managed_pi()
                        {
                            hidden.insert(native_session_key(binding));
                            hidden_dirty = true;
                        }
                    }
                    let _ = store.remove_session(&binding.id);
                    return false;
                }
                workspaces.contains_key(&binding.workspace_id)
                    && !hidden.contains(&native_session_key(binding))
                    && (super::driver::driver_for(&binding.harness_id).is_managed_pi()
                        || binding.native_session_path.as_ref().is_none_or(|path| {
                            !std::fs::metadata(path)
                                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                        }))
            })
            .cloned()
            .map(|mut b| {
                if super::driver::driver_for(&b.harness_id).is_codex()
                    && b.imported
                    && b.native_session_id.is_some()
                {
                    b.read_only = false;
                }
                (b.id.clone(), SessionView::new(b))
            })
            .collect();
        if hidden_dirty {
            let _ = store.set_preference("hiddenNativeSessions", &json!(hidden));
        }
        let (events, _) = broadcast::channel(512);
        let forge = Arc::new(crate::forge::ForgeService::default());
        let saved_pat = store
            .preference("forgePat")
            .and_then(|v| v.as_str().map(str::to_string));
        let read_ids = store
            .preference("forgeReadIds")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
            .unwrap_or_default();
        let image_repo = store
            .preference("forgeImageRepo")
            .and_then(|v| v.as_str().map(str::to_string));
        forge.load_persisted(saved_pat, read_ids, image_repo);
        let vcs_bg = store
            .preference("gitUiEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let workspace_registry = Arc::new(crate::workspace::WorkspaceRegistry::default());
        for ws in workspaces.values() {
            if !ws.is_chat() {
                let _ = workspace_registry.authorize(&ws.cwd);
            }
        }
        let initial_unread: HashSet<String> = store
            .preference("unreadSessions")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
            .map(|list| list.into_iter().filter(|id| sessions.contains_key(id)).collect())
            .unwrap_or_default();
        let initial_attention_prefs: super::contracts::AttentionPrefs = store
            .preference("attentionPrefs")
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();

        let host = Arc::new(Self {
            id: new_id(),
            desktop_token: super::auth::secret(),
            references: Default::default(),
            browser: Default::default(),
            orchestration: Default::default(),
            bot: Default::default(),
            cron: Default::default(),
            injections: Default::default(),
            state: Mutex::new(State {
                sequence: 0,
                workspaces,
                sessions,
                dirty: HashSet::new(),
                dirty_messages: HashMap::new(),
                global_dirty: false,
                published_messages: HashMap::new(),
                published_revisions: HashMap::new(),
            }),
            store: Mutex::new(store),
            runtimes: Mutex::new(HashMap::new()),
            opening: tokio::sync::Mutex::new(HashMap::new()),
            events,
            event_log: Mutex::new(VecDeque::with_capacity(EVENT_REPLAY_CAP)),
            cookie_secret: Mutex::new(super::auth::secret()),
            requests: Mutex::new(HashMap::new()),
            completed: Mutex::new(VecDeque::new()),
            send_dedupe: Mutex::new(HashMap::new()),
            unread_sessions: Mutex::new(initial_unread),
            attention_prefs: Mutex::new(initial_attention_prefs),
            auth: Mutex::new(super::auth::PairingState::default()),
            remote: Mutex::new(None),
            remote_enabled: std::sync::atomic::AtomicBool::new(false),
            web_directory,
            directory,
            shutdown: Arc::new(tokio::sync::Notify::new()),
            remote_disconnect: Arc::new(tokio::sync::Notify::new()),
            native_history: Mutex::new(NativeHistory::default()),
            native_refresh: tokio::sync::Mutex::new(()),
            usage_sync: tokio::sync::Mutex::new(()),
            pi_rust_installing: tokio::sync::Mutex::new(()),
            pi_rust_profile: tokio::sync::Mutex::new(()),
            runtime_updating: Mutex::new(HashSet::new()),
            provider_gate: tokio::sync::RwLock::new(()),
            pi_model_catalog: Mutex::new(super::pi_models::ModelCatalog::default()),
            vcs: Arc::new(crate::vcs::VcsService::default()),
            vcs_watcher: crate::vcs::VcsWatcher::default(),
            vcs_refresh_inflight: Mutex::new(HashMap::new()),
            vcs_background_enabled: std::sync::atomic::AtomicBool::new(vcs_bg),
            forge,
            workspace_registry,
            fs,
            pty,
            app_db,
        });
        host.spawn_acp_tmp_fork_cleanup(pending_acp_cleanups);
        Ok(host)
    }

    pub(super) fn spawn_acp_tmp_fork_cleanup(self: &Arc<Self>, items: Vec<(String, String)>) {
        if items.is_empty() {
            return;
        }
        let mut valid: Vec<(String, String)> = Vec::new();
        let mut fallback_keys: Vec<String> = Vec::new();
        for (harness_id, native_id) in items {
            let driver = super::driver::driver_for(&harness_id);
            if (driver.is_antigravity() || driver.is_codex())
                && uuid::Uuid::parse_str(&native_id).is_ok()
            {
                valid.push((harness_id, native_id));
            } else {
                fallback_keys.push(format!("{harness_id}:{native_id}"));
            }
        }
        if !fallback_keys.is_empty() {
            record_hidden_native_keys(&self.store, fallback_keys);
        }
        if valid.is_empty() {
            return;
        }
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let host = Arc::clone(self);
            handle.spawn(async move {
                let failed = cleanup_acp_tmp_forks(valid).await;
                if !failed.is_empty() {
                    let keys = failed
                        .into_iter()
                        .map(|(h, id)| format!("{h}:{id}"))
                        .collect();
                    record_hidden_native_keys(&host.store, keys);
                }
            });
        } else {
            let keys = valid
                .into_iter()
                .map(|(h, id)| format!("{h}:{id}"))
                .collect();
            record_hidden_native_keys(&self.store, keys);
        }
    }
    pub fn publish_event(&self, event: Event) {
        {
            let mut log = lock(&self.event_log);
            if log.len() >= EVENT_REPLAY_CAP {
                log.pop_front();
            }
            log.push_back(event.clone());
        }
        let _ = self.events.send(event);
    }

    /// Returns cached events strictly after `since_seq` if still within the bounded replay window
    /// and not exceeding `max_batch`; returns `None` when the client must perform a full snapshot resync.
    pub fn replay_events_since(&self, since_seq: u64, max_batch: usize) -> Option<Vec<Event>> {
        let current_seq = lock(&self.state).sequence;
        if since_seq >= current_seq {
            return Some(Vec::new());
        }
        let log = lock(&self.event_log);
        let first_seq = log.front().map(|e| e.sequence)?;
        if since_seq + 1 < first_seq {
            return None;
        }
        let items: Vec<Event> = log
            .iter()
            .filter(|e| e.sequence > since_seq)
            .cloned()
            .collect();
        if items.len() > max_batch {
            return None;
        }
        Some(items)
    }

    /// Signs a session cookie value bound to a principal ID using the current in-memory secret.
    pub fn sign_session_cookie(&self, principal_id: &str) -> String {
        let secret = lock(&self.cookie_secret).clone();
        let sig = super::auth::hash(&format!("{secret}:{principal_id}"));
        format!("{principal_id}.{sig}")
    }

    /// Verifies a session cookie value and checks that the underlying device is still active.
    pub fn verify_session_cookie(&self, raw: &str) -> Option<Principal> {
        let (principal_id, sig) = raw.split_once('.')?;
        if principal_id.is_empty() || sig.is_empty() {
            return None;
        }
        let secret = lock(&self.cookie_secret).clone();
        let expected = super::auth::hash(&format!("{secret}:{principal_id}"));
        if !super::auth::equal(&expected, sig) {
            return None;
        }
        if principal_id == "desktop" {
            return Some(Principal {
                id: "desktop".into(),
                desktop: true,
            });
        }
        if lock(&self.store).device_active(principal_id) {
            Some(Principal {
                id: principal_id.to_string(),
                desktop: false,
            })
        } else {
            None
        }
    }

    /// Kill-switch: disconnects all active remote WS & PTY streams and invalidates all session cookies.
    pub fn disconnect_all_remote_sessions(&self) {
        *lock(&self.cookie_secret) = super::auth::secret();
        self.remote_disconnect.notify_waiters();
    }

    pub fn remote_active(&self) -> bool {
        self.remote_enabled.load(std::sync::atomic::Ordering::Acquire)
            || lock(&self.remote).is_some()
    }
    pub fn host_tools_policy(&self, harness_id: &str) -> HostToolsPolicy {
        lock(&self.store)
            .preference("hostToolsPolicy")
            .and_then(|value| value.get(harness_id).cloned())
            .map(|value| HostToolsPolicy::from_value(&value))
            .unwrap_or_default()
    }
    pub fn harness_preferences(&self, harness_id: &str) -> SessionPreferences {
        lock(&self.store)
            .preference("harnessPreferences")
            .and_then(|value| value.get(harness_id).cloned())
            .and_then(|value| serde_json::from_value::<SessionPreferences>(value).ok())
            .unwrap_or_default()
    }
    pub fn save_harness_preferences(
        &self,
        harness_id: &str,
        update: impl FnOnce(&mut SessionPreferences),
    ) -> Result<(), String> {
        let store = lock(&self.store);
        let mut all = store
            .preference("harnessPreferences")
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default();
        let mut prefs = all
            .get(harness_id)
            .cloned()
            .and_then(|value| serde_json::from_value::<SessionPreferences>(value).ok())
            .unwrap_or_default();
        update(&mut prefs);
        if prefs.is_empty() {
            all.remove(harness_id);
        } else {
            all.insert(
                harness_id.into(),
                serde_json::to_value(&prefs).map_err(|e| e.to_string())?,
            );
        }
        store.set_preference("harnessPreferences", &Value::Object(all))
    }
    pub fn record_session_preference(
        &self,
        id: &str,
        save_harness: bool,
        mut update: impl FnMut(&mut SessionPreferences),
    ) -> Result<(), String> {
        let (binding, harness_id) = {
            let mut state = lock(&self.state);
            let view = state.sessions.get_mut(id).ok_or("会话不存在")?;
            if view.binding.read_only {
                return Ok(());
            }
            update(&mut view.binding.preferences);
            (view.binding.clone(), view.binding.harness_id.clone())
        };
        lock(&self.store).save_session(&binding)?;
        if save_harness {
            self.save_harness_preferences(&harness_id, |prefs| update(prefs))?;
        }
        Ok(())
    }
    pub fn start_background(self: &Arc<Self>) {
        self.start_vcs_and_forge();
        self.start_cron_scheduler();
        let mut changes = self.pty.changed.subscribe();
        let weak = Arc::downgrade(self);
        let stop = self.shutdown.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = stop.notified() => break,
                    changed = changes.changed() => {
                        let Some(host) = weak.upgrade() else { break };
                        if changed.is_err() {break;}
                        host.emit_event(crate::pty::PTY_CHANGED, json!({"sessions":host.pty.list()}));
                    }
                }
            }
        });
        // Forward debounced FsWatch batches to the host event stream.
        {
            let weak = Arc::downgrade(self);
            let shutdown = self.shutdown.clone();
            let mut rx = self.fs.subscribe_watch();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = shutdown.notified() => break,
                        res = rx.recv() => {
                            match res {
                                Ok(batch) => {
                                    let Some(host) = weak.upgrade() else { break };
                                    host.emit_event("fs.changed", json!({ "dirs": batch.dirs }));
                                }
                                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                                Err(_) => break,
                            }
                        }
                    }
                }
            });
        }
        if self.remote_config().auto_start {
            let weak = Arc::downgrade(self);
            let shutdown = self.shutdown.clone();
            tokio::spawn(async move {
                let Some(host) = weak.upgrade() else { return };
                if let Err(err) = host.enable_remote(None, None).await {
                    log::warn!("自动开启远程连接首次尝试失败（3 秒后重试）：{err}");
                    tokio::select! {
                        _ = shutdown.notified() => return,
                        _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                    }
                    let Some(host) = weak.upgrade() else { return };
                    if let Err(retry_err) = host.enable_remote(None, None).await {
                        log::warn!("自动开启远程连接失败：{retry_err}");
                    }
                }
            });
        }
        self.recover_mailbox_on_start();
        self.recover_runs();
        self.spawn_subagent_idle_reaper();
        let weak = Arc::downgrade(self);
        let shutdown = self.shutdown.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(600));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = shutdown.notified() => break,
                    _ = ticker.tick() => {}
                }
                let Some(host) = weak.upgrade() else { break };
                let _guard = host.usage_sync.lock().await;
                let directory = host.directory.clone();
                match tokio::task::spawn_blocking(move || super::usage::sync(&directory)).await {
                    Ok(Ok(_)) => {},
                    Ok(Err(error)) => log::warn!("用量同步失败：{error}"),
                    Err(error) => log::warn!("用量同步任务失败：{error}"),
                }
            }
        });
        let host = self.clone();
        tokio::spawn(async move {
            let _ = tokio::task::spawn_blocking(move || host.prune_unused_chat_workspaces()).await;
        });
        let host = self.clone();
        tokio::spawn(async move {
            if let Err(error) = host.refresh_native_history().await {
                log::warn!("原生会话刷新失败：{error}");
            }
        });
        let weak = Arc::downgrade(self);
        let shutdown = self.shutdown.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_millis(60));
            loop {
                tokio::select! {
                    _ = shutdown.notified() => break,
                    _ = ticker.tick() => {}
                }
                let Some(host) = weak.upgrade() else { break };
                host.flush();
            }
        });
    }

    fn start_vcs_and_forge(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        let rt = tokio::runtime::Handle::try_current().ok();
        self.vcs_watcher.start(move |cwd| {
            let Some(host) = weak.upgrade() else { return };
            if !host.vcs_background_enabled() {
                return;
            }
            if let Some(ref handle) = rt {
                handle.spawn(async move {
                    host.refresh_vcs_snapshot(&cwd).await;
                });
            }
        });
        self.sync_vcs_watchers();

        // Initial snapshot & forge background poller (120s)
        let weak = Arc::downgrade(self);
        let shutdown = self.shutdown.clone();
        tokio::spawn(async move {
            let cwds: Vec<String> = {
                let Some(host) = weak.upgrade() else { return };
                if !host.vcs_background_enabled() {
                    Vec::new()
                } else {
                    lock(&host.state)
                        .workspaces
                        .values()
                        .filter(|w| !w.is_chat())
                        .map(|w| w.cwd.clone())
                        .collect()
                }
            };
            for cwd in cwds {
                let Some(host) = weak.upgrade() else { return };
                host.refresh_vcs_snapshot(&cwd).await;
            }
            let mut ticker = tokio::time::interval(Duration::from_secs(120));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = shutdown.notified() => break,
                    _ = ticker.tick() => {}
                }
                let Some(host) = weak.upgrade() else { break };
                host.sync_watched_forge_repos().await;
            }
        });
    }

    pub fn vcs_background_enabled(&self) -> bool {
        self.vcs_background_enabled
            .load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn set_vcs_background_enabled(&self, enabled: bool) -> Result<(), String> {
        lock(&self.store).set_preference("gitUiEnabled", &json!(enabled))?;
        self.vcs_background_enabled
            .store(enabled, std::sync::atomic::Ordering::Release);
        self.sync_vcs_watchers();
        Ok(())
    }

    pub fn sync_vcs_watchers(&self) {
        if !self.vcs_background_enabled() {
            self.vcs_watcher.sync_roots(Vec::new());
            return;
        }
        let cwds: Vec<String> = lock(&self.state)
            .workspaces
            .values()
            .filter(|w| !w.is_chat())
            .map(|w| w.cwd.clone())
            .collect();
        self.vcs_watcher.sync_roots(cwds);
    }

    pub fn is_chat_session(&self, id: &str) -> bool {
        let state = lock(&self.state);
        state
            .sessions
            .get(id)
            .and_then(|v| state.workspaces.get(&v.binding.workspace_id))
            .is_some_and(Workspace::is_chat)
    }

    pub async fn refresh_vcs_snapshot(&self, cwd: &str) {
        let key = {
            let norm = cwd.replace('\\', "/").trim_end_matches('/').to_string();
            if cfg!(windows) { norm.to_ascii_lowercase() } else { norm }
        };
        {
            let mut inflight = lock(&self.vcs_refresh_inflight);
            if let Some(pending) = inflight.get_mut(&key) {
                *pending = true;
                return;
            }
            inflight.insert(key.clone(), false);
        }

        loop {
            let vcs = self.vcs.clone();
            let target = cwd.to_string();
            if let Ok(Ok(Some(snapshot))) =
                tokio::task::spawn_blocking(move || vcs.snapshot(&target)).await
            {
                self.emit_event("vcs.changed", json!({ "snapshot": snapshot }));
            }
            let rerun = {
                let mut inflight = lock(&self.vcs_refresh_inflight);
                if inflight.get(&key).copied() == Some(true) {
                    inflight.insert(key.clone(), false);
                    true
                } else {
                    inflight.remove(&key);
                    false
                }
            };
            if !rerun {
                break;
            }
        }
    }

    pub async fn sync_watched_forge_repos(&self) {
        let snapshots = self.vcs.cached_snapshots();
        let mut seen = HashSet::new();
        for snap in snapshots {
            let Some(repo) = crate::forge::ForgeService::detect_repo(&snap) else {
                continue;
            };
            if !seen.insert(repo.full_name.clone()) {
                continue;
            }
            let forge = self.forge.clone();
            if let Ok(inbox) =
                tokio::task::spawn_blocking(move || forge.sync_repo(Some(repo), "open")).await
            {
                self.emit_event("forge.updated", json!({ "inbox": inbox }));
            }
        }
    }

    pub fn emit_event(&self, kind: &str, payload: Value) {
        let event = {
            let mut state = lock(&self.state);
            state.sequence += 1;
            Event {
                protocol_version: PROTOCOL_VERSION,
                sequence: state.sequence,
                kind: kind.to_string(),
                session_id: None,
                instance_id: None,
                payload,
            }
        };
        self.publish_event(event);
    }

    pub fn session_cwd(&self, id: &str) -> Option<String> {
        let state = lock(&self.state);
        let wid = &state.sessions.get(id)?.binding.workspace_id;
        state.workspaces.get(wid).map(|w| w.cwd.clone())
    }

    pub fn is_device_read_only(&self, principal: &Principal) -> bool {
        if principal.desktop {
            return false;
        }
        lock(&self.store)
            .preference("remoteReadOnlyDevices")
            .and_then(|v| v.as_array().cloned())
            .is_some_and(|arr| arr.iter().any(|x| x.as_str() == Some(&principal.id)))
    }

    pub fn require_device_write(&self, principal: &Principal) -> Result<(), String> {
        if !self.is_device_read_only(principal) {
            Ok(())
        } else {
            Err("当前设备已设为只读模式，请在桌面端“远程设备管理”中恢复读写权限".into())
        }
    }

    pub fn require_vcs_write(&self, principal: &Principal) -> Result<(), String> {
        self.require_device_write(principal)
    }

    pub fn set_device_write(&self, device_id: &str, enabled: bool) -> Result<Vec<String>, String> {
        let store = lock(&self.store);
        let mut list = store
            .preference("remoteReadOnlyDevices")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
            .unwrap_or_default();
        if enabled {
            list.retain(|id| id != device_id);
        } else if !list.iter().any(|id| id == device_id) {
            list.push(device_id.to_string());
        }
        store.set_preference("remoteReadOnlyDevices", &json!(list))?;
        Ok(list)
    }

    /// Durable 30-minute deduplication window for retried `session.prompt` sends keyed
    /// by `(session_id, optimistic_id)`. Returns `true` if this send was already seen.
    pub(super) fn check_and_record_send_dedupe(&self, session_id: &str, optimistic_id: &str) -> bool {
        const TTL: Duration = Duration::from_secs(30 * 60);
        const MAX_ENTRIES: usize = 4096;
        let now = std::time::Instant::now();
        let key = (session_id.to_string(), optimistic_id.to_string());
        let mut map = lock(&self.send_dedupe);
        map.retain(|_, seen_at| now.saturating_duration_since(*seen_at) < TTL);
        if map.contains_key(&key) {
            return true;
        }
        if map.len() >= MAX_ENTRIES {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, ts)| **ts)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(key, now);
        false
    }

    pub(super) fn attention_snapshot_fields(&self) -> (Vec<String>, usize, super::contracts::AttentionPrefs) {
        let unread_ids: Vec<String> = {
            let unread = lock(&self.unread_sessions);
            let mut list: Vec<String> = unread.iter().cloned().collect();
            list.sort();
            list
        };
        let prefs = lock(&self.attention_prefs).clone();
        let state = lock(&self.state);
        let unread_set: HashSet<&str> = unread_ids.iter().map(String::as_str).collect();
        let needs_attention = state
            .sessions
            .values()
            .filter(|v| {
                !v.binding.archived
                    && (!v.pending_requests.is_empty()
                        || unread_set.contains(v.binding.id.as_str()))
            })
            .count();
        (unread_ids, needs_attention, prefs)
    }

    pub(super) fn emit_attention_changed(&self) {
        let (unread_ids, needs_attention, prefs) = self.attention_snapshot_fields();
        self.emit_event(
            "host.attention.changed",
            json!({
                "unreadSessionIds": unread_ids,
                "needsAttentionCount": needs_attention,
                "attentionPrefs": prefs,
            }),
        );
    }

    pub(super) fn mark_session_unread(&self, session_id: &str) {
        let skip = {
            let state = lock(&self.state);
            state.sessions.get(session_id).is_none_or(|v| {
                v.binding.archived
                    || v.binding
                        .subagent
                        .as_ref()
                        .is_some_and(|meta| !meta.promoted)
            })
        };
        if skip {
            return;
        }
        let changed = lock(&self.unread_sessions).insert(session_id.to_string());
        if changed {
            let list: Vec<String> = lock(&self.unread_sessions).iter().cloned().collect();
            let _ = lock(&self.store).set_preference("unreadSessions", &json!(list));
            self.emit_attention_changed();
        }
    }

    pub(super) fn mark_sessions_read(&self, session_ids: &[String]) {
        let mut changed = false;
        {
            let mut unread = lock(&self.unread_sessions);
            for id in session_ids {
                if unread.remove(id) {
                    changed = true;
                }
            }
        }
        if changed {
            let list: Vec<String> = lock(&self.unread_sessions).iter().cloned().collect();
            let _ = lock(&self.store).set_preference("unreadSessions", &json!(list));
            self.emit_attention_changed();
        }
    }

    pub(super) fn attention_prefs(&self) -> super::contracts::AttentionPrefs {
        lock(&self.attention_prefs).clone()
    }

    pub(super) fn set_attention_prefs(
        &self,
        mut next: super::contracts::AttentionPrefs,
    ) -> Result<super::contracts::AttentionPrefs, String> {
        if !matches!(next.level.as_str(), "all" | "needs" | "off") {
            next.level = "all".into();
        }
        next.digest_minutes = match next.digest_minutes {
            5 => 5,
            15 => 15,
            _ => 0,
        };
        let value = serde_json::to_value(&next).map_err(|e| e.to_string())?;
        lock(&self.store).set_preference("attentionPrefs", &value)?;
        *lock(&self.attention_prefs) = next.clone();
        self.emit_attention_changed();
        Ok(next)
    }
}

pub(super) fn remote_harness(harness: &HarnessDescriptor) -> Value {
    json!({"id":harness.id,"displayName":harness.display_name,"kind":harness.kind,"installed":harness.installed,"capabilities":harness.capabilities})
}

pub fn summary(view: &SessionView) -> Value {
    json!({"id":view.binding.id,"workspaceId":view.binding.workspace_id,"harnessId":view.binding.harness_id,"title":view.binding.title,"updatedAt":view.binding.updated_at,"archived":view.binding.archived,"pinned":view.binding.pinned,"readOnly":view.binding.read_only,"imported":view.binding.imported,"temporary":view.binding.temporary,"subagent":view.binding.subagent,"tmpFork":view.binding.tmp_fork,"instanceId":view.instance_id,"revision":view.revision,"state":view.state,"error":view.error,"pendingRequestCount":view.pending_requests.len(),"preview":view.messages.iter().rev().find(|m|m.kind=="message").map(|m|super::session_refs::display_body(&m.text).chars().take(100).collect::<String>()).unwrap_or_default()})
}

