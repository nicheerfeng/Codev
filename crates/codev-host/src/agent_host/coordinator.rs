//! Host-owned state, ordered snapshots and one supervised runtime per session.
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
    pub fs_approvals: Mutex<HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    pub session_auto_write: AtomicBool,
    pub supports_prompt_steer: AtomicBool,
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
    pub(super) pi_rust_login: Arc<AtomicBool>,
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
fn normalize_path_key(path: &Path) -> String {
    let raw = metadata::display_path(path);
    let trimmed = raw.trim_end_matches('/');
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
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
    }
}

pub(super) fn native_session_key(binding: &SessionBinding) -> String {
    let native_id = binding
        .native_session_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| {
            if binding.harness_id == super::pi_rust_install::ID {
                &binding.id
            } else {
                ""
            }
        });
    format!("{}:{}", binding.harness_id, native_id)
}
impl Host {
    pub fn open(directory: PathBuf, web_directory: PathBuf) -> Result<Arc<Self>, String> {
        Self::open_with_pty(directory, web_directory, Arc::new(crate::pty::PtyManager::new()))
    }

    pub fn open_with_pty(directory: PathBuf, web_directory: PathBuf, pty: Arc<crate::pty::PtyManager>) -> Result<Arc<Self>, String> {
        let store = MetadataStore::open(&directory)?;
        let workspaces: BTreeMap<String, Workspace> = store
            .workspaces()?
            .into_iter()
            .map(|w| (w.id.clone(), w))
            .collect();
        let hidden = store
            .preference("hiddenNativeSessions")
            .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
            .unwrap_or_default();
        let sessions = store
            .sessions()?
            .into_iter()
            .filter(|binding| {
                workspaces.contains_key(&binding.workspace_id)
                    && !hidden.contains(&native_session_key(binding))
                    && (binding.harness_id == super::pi_rust_install::ID
                        || binding.native_session_path.as_ref().is_none_or(|path| {
                            !std::fs::metadata(path)
                                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                        }))
            })
            .map(|mut b| {
                if b.harness_id == "acp:codex" && b.imported && b.native_session_id.is_some() {
                    b.read_only = false;
                }
                (b.id.clone(), SessionView::new(b))
            })
            .collect();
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
        let app_db = Arc::new(crate::app_db::HostAppDb::open_in(&directory)?);
        let fs = Arc::new(crate::fs::FsService::new());

        Ok(Arc::new(Self {
            id: new_id(),
            desktop_token: super::auth::secret(),
            references: Default::default(),
            browser: Default::default(),
            state: Mutex::new(State {
                sequence: 0,
                workspaces,
                sessions,
                dirty: HashSet::new(),
                dirty_messages: HashMap::new(),
                global_dirty: false,
                published_messages: HashMap::new(),
            }),
            store: Mutex::new(store),
            runtimes: Mutex::new(HashMap::new()),
            opening: tokio::sync::Mutex::new(HashMap::new()),
            events,
            event_log: Mutex::new(VecDeque::with_capacity(EVENT_REPLAY_CAP)),
            cookie_secret: Mutex::new(super::auth::secret()),
            requests: Mutex::new(HashMap::new()),
            completed: Mutex::new(VecDeque::new()),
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
            pi_rust_login: Arc::new(AtomicBool::new(false)),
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
        }))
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
            let _ = tokio::task::spawn_blocking(move || host.gc_orphan_chat_dirs(Duration::from_secs(600))).await;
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
    pub fn flush(&self) {
        let (mut outgoing, global_payload) = {
            let mut state = lock(&self.state);
            let mut events_to_send = Vec::new();
            let ids = state.dirty.drain().collect::<Vec<_>>();
            for id in ids {
                let Some((view, order, changed, summary_val, instance_id)) = ({
                    let state_ref = &mut *state;
                    state_ref.sessions.get(&id).map(|session| {
                        let dirty_set = state_ref.dirty_messages.remove(&id);
                        let published = state_ref.published_messages.entry(id.clone()).or_default();
                        let mut changed = Vec::new();
                        let mut order = Vec::with_capacity(session.messages.len());
                        let mut current_ids = HashSet::with_capacity(session.messages.len());
                        let full_check = published.is_empty() && !session.messages.is_empty();
                        for m in &session.messages {
                            order.push(m.id.clone());
                            current_ids.insert(m.id.clone());
                            let candidate = full_check
                                || dirty_set.as_ref().is_none_or(|d| d.contains(&m.id))
                                || !published.contains_key(&m.id);
                            if candidate && published.get(&m.id) != Some(m) {
                                changed.push(m.clone());
                                published.insert(m.id.clone(), m.clone());
                            }
                        }
                        if published.len() > current_ids.len() {
                            published.retain(|mid, _| current_ids.contains(mid));
                        }
                        let view = session.clone_without_messages();
                        let summary_val = summary(session);
                        let instance_id = session.instance_id.clone();
                        (view, order, changed, summary_val, instance_id)
                    })
                }) else {
                    state.dirty_messages.remove(&id);
                    continue;
                };
                state.sequence += 1;
                events_to_send.push(Event {
                    protocol_version: PROTOCOL_VERSION,
                    sequence: state.sequence,
                    kind: "session.patch".into(),
                    session_id: Some(id),
                    instance_id,
                    payload: json!({
                        "view": view,
                        "messageOrder": order,
                        "messageUpserts": changed,
                        "summary": summary_val,
                    }),
                });
            }
            let global_payload = if state.global_dirty {
                state.global_dirty = false;
                state.sequence += 1;
                Some((
                    state.sequence,
                    state.workspaces.values().cloned().collect::<Vec<_>>(),
                    state.sessions.values().map(summary).collect::<Vec<_>>(),
                ))
            } else {
                None
            };
            (events_to_send, global_payload)
        };
        if let Some((seq, workspaces, sessions)) = global_payload {
            let harnesses = self.harnesses();
            outgoing.push(Event {
                protocol_version: PROTOCOL_VERSION,
                sequence: seq,
                kind: "host.changed".into(),
                session_id: None,
                instance_id: None,
                payload: json!({
                    "workspaces": workspaces,
                    "sessions": sessions,
                    "harnesses": harnesses,
                }),
            });
        }
        for event in outgoing {
            self.publish_event(event);
        }
    }
    pub fn snapshot(&self) -> Value {
        let harnesses = self.harnesses();
        let state = lock(&self.state);
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "serverId": self.id,
            "sequence": state.sequence,
            "workspaces": state.workspaces.values().collect::<Vec<_>>(),
            "sessions": state.sessions.values().map(summary).collect::<Vec<_>>(),
            "harnesses": harnesses,
            "vcsSnapshots": self.vcs.cached_snapshots(),
            "forgeInboxes": self.forge.all_cached(),
        })
    }

    /// Remote clients get identities and capability flags, never local command lines.
    /// If a device is explicitly marked read-only in `remoteReadOnlyDevices`, its projected sessions reflect `readOnly: true`.
    pub fn snapshot_for(&self, principal: &Principal) -> Value {
        if principal.desktop {
            return self.snapshot();
        }
        let read_only = self.is_device_read_only(principal);
        let harnesses = self.harnesses().iter().map(remote_harness).collect::<Vec<_>>();
        let state = lock(&self.state);
        let sessions = state
            .sessions
            .values()
            .map(|view| {
                let mut item = summary(view);
                if read_only {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("readOnly".into(), Value::Bool(true));
                    }
                }
                item
            })
            .collect::<Vec<_>>();
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "serverId": self.id,
            "sequence": state.sequence,
            "workspaces": state.workspaces.values().collect::<Vec<_>>(),
            "sessions": sessions,
            "harnesses": harnesses,
            "vcsSnapshots": self.vcs.cached_snapshots(),
            "forgeInboxes": self.forge.all_cached(),
        })
    }
    pub fn view(&self, id: &str) -> Result<SessionView, String> {
        lock(&self.state)
            .sessions
            .get(id)
            .cloned()
            .ok_or_else(|| "会话不存在".into())
    }
    pub fn update(&self, id: &str, instance: Option<&str>, f: impl FnOnce(&mut SessionView)) {
        let mut state = lock(&self.state);
        let dirty_ids = if let Some(view) = state.sessions.get_mut(id) {
            if instance.is_some() && view.instance_id.as_deref() != instance {
                return;
            }
            let prev_len = view.messages.len();
            let prev_tail = view.messages.last().map(|m| (
                m.id.clone(),
                m.text.len(),
                m.thinking.len(),
                m.streaming,
                m.status.clone(),
                m.tool_call_id.clone(),
                m.is_error,
                m.locations.len(),
                m.diff.is_some(),
                m.images.len(),
                m.arguments.to_string().len(),
                m.source_event_id.clone(),
            ));
            f(view);
            view.revision += 1;
            // Bound the live presentation. Native history remains intact and pageable.
            if view.messages.len() > 600 {
                let remove = view.messages.len() - 600;
                view.messages.drain(..remove);
                view.truncated = true;
            }
            let mut bytes = 0usize;
            for message in view.messages.iter_mut().rev() {
                for content in [&mut message.text, &mut message.thinking] {
                    if content.len() > 256 * 1024 {
                        let mut end = 256 * 1024;
                        while !content.is_char_boundary(end) {
                            end -= 1;
                        }
                        content.truncate(end);
                        content.push_str("\n[实时展示已截断，完整内容保留在原生历史中]");
                        view.truncated = true;
                    }
                    bytes += content.len();
                }
                if matches!(message.arguments, Value::String(ref s) if s.len() > 128 * 1024) {
                    message.clamp_arguments_size();
                    view.truncated = true;
                }
                for image in &mut message.images {
                    *image = history::compact_live_image_for_view(image);
                }
            }
            while bytes > 4 * 1024 * 1024 && view.messages.len() > 1 {
                let first = view.messages.remove(0);
                bytes = bytes.saturating_sub(first.text.len() + first.thinking.len());
                view.truncated = true;
            }
            let mut tracked: Vec<String> = Vec::new();
            let tail_same_id = prev_tail.as_ref().is_some_and(|(tid, ..)| {
                view.messages.len() == prev_len
                    && view.messages.last().is_some_and(|m| m.id == *tid)
            });
            let tail_changed = tail_same_id
                && prev_tail.as_ref().is_some_and(|prev| {
                    view.messages.last().is_some_and(|m| {
                        (
                            m.id.as_str(),
                            m.text.len(),
                            m.thinking.len(),
                            m.streaming,
                            m.status.as_str(),
                            m.tool_call_id.as_str(),
                            m.is_error,
                            m.locations.len(),
                            m.diff.is_some(),
                            m.images.len(),
                            m.arguments.to_string().len(),
                            m.source_event_id.as_deref(),
                        ) != (
                            prev.0.as_str(),
                            prev.1,
                            prev.2,
                            prev.3,
                            prev.4.as_str(),
                            prev.5.as_str(),
                            prev.6,
                            prev.7,
                            prev.8,
                            prev.9,
                            prev.10,
                            prev.11.as_deref(),
                        )
                    })
                });
            if tail_changed {
                if let Some(last) = view.messages.last() {
                    tracked.push(last.id.clone());
                }
            } else if prev_len > 0 && view.messages.len() > prev_len {
                for m in &view.messages[prev_len.saturating_sub(1)..] {
                    tracked.push(m.id.clone());
                }
            } else if !tail_same_id || prev_len != view.messages.len() {
                for m in &view.messages {
                    tracked.push(m.id.clone());
                }
            } else {
                // Same length and tail looks untouched: either a non-message field changed or an earlier message changed.
                for m in &view.messages {
                    tracked.push(m.id.clone());
                }
            }
            Some(tracked)
        } else {
            None
        };
        if let Some(tracked) = dirty_ids {
            state.dirty.insert(id.to_string());
            let entry = state.dirty_messages.entry(id.to_string()).or_default();
            for mid in tracked {
                entry.insert(mid);
            }
        }
    }
    pub fn persist(&self, id: &str) -> Result<(), String> {
        let binding = self.view(id)?.binding;
        lock(&self.store).save_session(&binding)
    }
    pub fn harnesses(&self) -> Vec<HarnessDescriptor> {
        let mut all = registry::defaults();
        if let Some(value) = lock(&self.store).preference("harnesses") {
            if let Ok(mut custom) = serde_json::from_value::<Vec<HarnessDescriptor>>(value) {
                let before = custom.len();
                custom.retain(|d| d.id != super::pi_rust_install::ID && !RETIRED_HARNESSES.contains(&d.id.as_str()));
                if custom.len() != before {
                    let _ = lock(&self.store).set_preference("harnesses", &json!(custom));
                }
                for mut d in custom {
                    let baseline = registry::baseline_capabilities(&d.id, &d.kind);
                    if d.capabilities == Capabilities::default() {
                        d.capabilities = baseline;
                    }
                    if let Some(old) = all.iter_mut().find(|p| p.id == d.id) {
                        d.installed = registry::launch(&d).is_ok();
                        *old = d;
                    } else {
                        d.installed = registry::resolve_binary(&d.command).is_some();
                        all.push(d);
                    }
                }
            }
        }
        if let Some(descriptor) = all.iter_mut().find(|d| d.id == super::pi_rust_install::ID) {
            descriptor.installed = super::pi_rust_install::resolve(&self.directory).is_ok();
        }
        all
    }

    /// Retire harnesses removed from the product without touching native transcripts.
    pub fn retire_removed_harnesses(&self) -> Result<(), String> {
        let retired: Vec<String> = lock(&self.state)
            .sessions
            .values()
            .filter(|view| RETIRED_HARNESSES.contains(&view.binding.harness_id.as_str()))
            .map(|view| view.binding.id.clone())
            .collect();
        for id in retired {
            self.update(&id, None, |view| {
                view.binding.archived = true;
                view.binding.read_only = true;
            });
            self.persist(&id)?;
        }
        Ok(())
    }
    pub fn workspace(&self, cwd: &str) -> Result<Workspace, String> {
        let path = metadata::canonical_workspace(cwd)?;
        let cwd = metadata::display_path(&path);
        let id = metadata::stable_id("workspace", &cwd);
        let workspace = Workspace {
            id: id.clone(),
            title: path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| cwd.clone()),
            cwd,
            manual: true,
            kind: "regular".into(),
        };
        let (hidden, saved) = {
            let store = lock(&self.store);
            store.save_workspace(&workspace)?;
            let hidden = store
                .preference("hiddenNativeSessions")
                .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
                .unwrap_or_default();
            let saved = store.sessions()?;
            (hidden, saved)
        };
        let _ = self.workspace_registry.authorize(&path);
        let mut state = lock(&self.state);
        state.workspaces.insert(id.clone(), workspace.clone());
        for mut binding in saved {
            if binding.workspace_id != id || hidden.contains(&native_session_key(&binding)) {
                continue;
            }
            let missing = binding.harness_id != super::pi_rust_install::ID
                && binding.native_session_path.as_ref().is_some_and(|path| {
                    std::fs::metadata(path)
                        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                });
            if missing {
                continue;
            }
            if binding.harness_id == "acp:codex"
                && binding.imported
                && binding.native_session_id.is_some()
            {
                binding.read_only = false;
            }
            state
                .sessions
                .entry(binding.id.clone())
                .or_insert_with(|| SessionView::new(binding));
        }
        state.global_dirty = true;
        drop(state);
        self.sync_vcs_watchers();
        Ok(workspace)
    }
    pub async fn refresh_native_history(self: &Arc<Self>) -> Result<(), String> {
        let _gate = self.native_refresh.lock().await;
        let workspaces: Vec<Workspace> = lock(&self.state)
            .workspaces
            .values()
            .filter(|w| !w.is_chat())
            .cloned()
            .collect();
        if workspaces.is_empty() { return Ok(()); }
        let host = self.clone();
        let (discovered, errors) = tokio::task::spawn_blocking(move || {
            let pi_rust_roots = super::pi_rust::session_roots(&host.directory);
            let agy_roots = super::providers::agy_roots(&host);
            lock(&host.native_history).scan(&workspaces, &pi_rust_roots, &agy_roots)
        }).await.map_err(|error| error.to_string())?;
        self.apply_native_history(discovered)?;
        if errors.is_empty() { Ok(()) } else { Err(errors.join("\n")) }
    }
    pub(super) fn apply_native_history(&self, discovered: Vec<(PathBuf, SessionBinding)>) -> Result<(), String> {
        let (hidden, saved_sessions) = {
            let store = lock(&self.store);
            let hidden = store.preference("hiddenNativeSessions")
                .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
                .unwrap_or_default();
            let saved = store.sessions()?;
            (hidden, saved)
        };
        let saved_ids: HashSet<String> = saved_sessions.iter().map(|session| session.id.clone()).collect();
        let saved_by_native: HashMap<String, &SessionBinding> = saved_sessions.iter()
            .filter(|session| session.native_session_id.is_some())
            .map(|session| (native_session_key(session), session)).collect();
        let normalize = |path: &str| {
            let value = path.replace('\\', "/").trim_end_matches('/').to_string();
            if cfg!(windows) { value.to_lowercase() } else { value }
        };
        let mut state = lock(&self.state);
        let mut changed = false;
        let mut updated_saved = Vec::new();
        for (cwd, mut binding) in discovered {
            if hidden.contains(&native_session_key(&binding)) { continue; }
            let cwd = normalize(&metadata::display_path(&cwd));
            let workspace = state
                .workspaces
                .values()
                .filter(|workspace| !workspace.is_chat())
                .filter_map(|workspace| {
                let root = normalize(&workspace.cwd);
                let matches = cwd == root || (binding.harness_id == "acp:antigravity"
                    && cwd.strip_prefix(&root).is_some_and(|rest| rest.starts_with('/')));
                matches.then_some((root.len(), workspace.id.clone()))
            }).max_by_key(|(length, _)| *length).map(|(_, id)| id);
            let Some(workspace_id) = workspace else { continue };
            binding.workspace_id = workspace_id;
            if let Some(existing) = state.sessions.values_mut().find(|session| {
                session.binding.harness_id == binding.harness_id
                    && (session.binding.id == binding.id
                        || (session.binding.native_session_id.is_some()
                            && session.binding.native_session_id == binding.native_session_id)
                        || (session.binding.native_session_path.is_some()
                            && session.binding.native_session_path == binding.native_session_path))
            }) {
                if existing.instance_id.is_none() && existing.binding.native_session_path != binding.native_session_path {
                    existing.binding.native_session_path = binding.native_session_path.clone();
                    changed = true;
                }
                if existing.instance_id.is_none() {
                    let is_saved = saved_ids.contains(&existing.binding.id);
                    let can_update_title = !is_saved
                        || ((existing.binding.title_is_placeholder || existing.binding.title == "新会话")
                            && !binding.title_is_placeholder
                            && binding.title != "新会话");
                    if can_update_title
                        && (existing.binding.title != binding.title
                            || existing.binding.title_is_placeholder != binding.title_is_placeholder)
                    {
                        existing.binding.title = binding.title;
                        existing.binding.title_is_placeholder = binding.title_is_placeholder;
                        changed = true;
                        if is_saved {
                            updated_saved.push(existing.binding.clone());
                        }
                    }
                    if binding.updated_at > 0 && existing.binding.updated_at != binding.updated_at {
                        existing.binding.updated_at = binding.updated_at;
                        changed = true;
                        if is_saved && !updated_saved.iter().any(|b| b.id == existing.binding.id) {
                            updated_saved.push(existing.binding.clone());
                        }
                    }
                }
                continue;
            }
            if let Some(saved) = saved_by_native.get(&native_session_key(&binding)) {
                binding.id = saved.id.clone();
                let keep_native_title = (saved.title_is_placeholder || saved.title == "新会话")
                    && !binding.title_is_placeholder
                    && binding.title != "新会话";
                if keep_native_title {
                    let mut updated = (*saved).clone();
                    updated.title = binding.title.clone();
                    updated.title_is_placeholder = false;
                    updated_saved.push(updated);
                } else {
                    binding.title = saved.title.clone();
                    binding.title_is_placeholder = saved.title_is_placeholder;
                }
                binding.pinned = saved.pinned;
                binding.archived = saved.archived;
                binding.read_only = if binding.harness_id == "acp:codex" && saved.imported {
                    false
                } else {
                    saved.read_only
                };
                binding.imported = saved.imported;
                binding.preferences = saved.preferences.clone();
            }
            state.sessions.insert(binding.id.clone(), SessionView::new(binding));
            changed = true;
        }
        let legacy_desktop: Vec<String> = state
            .sessions
            .values()
            .filter(|session| {
                session.instance_id.is_none()
                    && session.binding.harness_id == "acp:antigravity"
                    && session
                        .binding
                        .native_session_path
                        .as_deref()
                        .is_some_and(antigravity_history::is_legacy_desktop_path)
            })
            .map(|session| session.binding.id.clone())
            .collect();
        let missing: Vec<String> = state.sessions.values().filter(|session| {
            session.binding.harness_id != super::pi_rust_install::ID && session.instance_id.is_none() && session.binding.native_session_path.as_ref().is_some_and(|path| {
                std::fs::metadata(path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
            })
        }).map(|session| session.binding.id.clone()).collect();
        for id in missing.into_iter().chain(legacy_desktop.iter().cloned()) {
            self.browser.remove(&id);
            state.sessions.remove(&id);
            state.dirty.remove(&id);
            state.dirty_messages.remove(&id);
            state.published_messages.remove(&id);
            changed = true;
        }
        state.global_dirty |= changed;
        drop(state);
        if !legacy_desktop.is_empty() || !updated_saved.is_empty() {
            let store = lock(&self.store);
            for id in legacy_desktop {
                let _ = store.remove_session(&id);
            }
            for binding in updated_saved {
                let _ = store.save_session(&binding);
            }
        }
        Ok(())
    }
    pub fn create(&self, workspace_id: &str, harness: &str, title: &str) -> Result<String, String> {
        if !lock(&self.state).workspaces.contains_key(workspace_id) {
            return Err("请先选择工作区".into());
        }
        self.require_creatable_harness(harness)?;
        let id = new_id();
        self.insert_session(id.clone(), workspace_id, harness, title)?;
        Ok(id)
    }

    pub fn chat_sessions_root(&self) -> PathBuf {
        self.directory.join("chat-sessions")
    }

    fn require_creatable_harness(&self, harness: &str) -> Result<(), String> {
        if harness == super::pi_rust_install::ID {
            super::pi_rust_install::resolve(&self.directory)?;
        } else if !self.harnesses().iter().any(|h| h.id == harness) {
            return Err("代理未注册".into());
        }
        Ok(())
    }

    /// Creates an isolated per-session chat sandbox workspace without eagerly creating its directory.
    pub fn create_chat_session(&self, harness: &str, title: &str) -> Result<String, String> {
        self.require_creatable_harness(harness)?;
        let session_id = new_id();
        let scratch = self
            .chat_sessions_root()
            .join(utc_date_folder())
            .join(&session_id);
        let cwd = metadata::display_path(&scratch);
        let workspace_id = format!("chat:{session_id}");
        let workspace = Workspace {
            id: workspace_id.clone(),
            cwd,
            title: "聊天".into(),
            manual: true,
            kind: "chat".into(),
        };
        {
            let store = lock(&self.store);
            store.save_workspace(&workspace)?;
        }
        if let Err(err) = self.insert_session_with_workspace(workspace, session_id.clone(), harness, title) {
            let _ = lock(&self.store).remove_workspace(&workspace_id);
            return Err(err);
        }
        Ok(session_id)
    }

    fn insert_session(
        &self,
        id: String,
        workspace_id: &str,
        harness: &str,
        title: &str,
    ) -> Result<(), String> {
        let mut binding = new_session_binding(id.clone(), workspace_id, harness, title);
        binding.temporary = true;
        if matches!(harness, "pi" | "pi-rust") {
            binding.preferences = self.harness_preferences(harness);
        }
        lock(&self.store).save_session(&binding)?;
        let mut state = lock(&self.state);
        state.sessions.insert(id, SessionView::new(binding));
        state.global_dirty = true;
        Ok(())
    }

    fn insert_session_with_workspace(
        &self,
        workspace: Workspace,
        id: String,
        harness: &str,
        title: &str,
    ) -> Result<(), String> {
        let mut binding = new_session_binding(id.clone(), &workspace.id, harness, title);
        binding.temporary = true;
        if matches!(harness, "pi" | "pi-rust") {
            binding.preferences = self.harness_preferences(harness);
        }
        lock(&self.store).save_session(&binding)?;
        let mut state = lock(&self.state);
        state.workspaces.insert(workspace.id.clone(), workspace);
        state.sessions.insert(id, SessionView::new(binding));
        state.global_dirty = true;
        Ok(())
    }

    /// Removes a hidden `chat` workspace and its scratch directory once no live session references it.
    pub fn retire_chat_workspace_if_unused(&self, workspace_id: &str) {
        let retired_cwd = {
            let mut state = lock(&self.state);
            let is_chat = state
                .workspaces
                .get(workspace_id)
                .is_some_and(Workspace::is_chat);
            if !is_chat
                || state
                    .sessions
                    .values()
                    .any(|s| s.binding.workspace_id == workspace_id)
            {
                return;
            }
            let removed = state.workspaces.remove(workspace_id);
            if removed.is_some() {
                state.global_dirty = true;
            }
            removed.map(|w| w.cwd)
        };
        let _ = lock(&self.store).remove_workspace(workspace_id);
        if let Some(cwd) = retired_cwd {
            self.remove_chat_scratch_dir(Path::new(&cwd));
        }
    }

    fn remove_chat_scratch_dir(&self, dir: &Path) {
        let root = self.chat_sessions_root();
        let norm_root = metadata::display_path(&root).to_ascii_lowercase();
        let norm_dir = metadata::display_path(dir).to_ascii_lowercase();
        if norm_dir == norm_root || !norm_dir.starts_with(&format!("{norm_root}/")) {
            return;
        }
        if dir.exists() {
            let _ = std::fs::remove_dir_all(dir);
        }
        if let Some(parent) = dir.parent() {
            if parent != root && std::fs::read_dir(parent).is_ok_and(|mut it| it.next().is_none()) {
                let _ = std::fs::remove_dir(parent);
            }
        }
    }

    /// Prunes orphaned chat workspaces and stale unreferenced directories under `chat-sessions/`.
    pub fn gc_orphan_chat_dirs(&self, max_age: Duration) {
        let (orphan_ws, live_cwds): (Vec<(String, String)>, HashSet<String>) = {
            let mut state = lock(&self.state);
            let used_ids: HashSet<String> = state
                .sessions
                .values()
                .map(|s| s.binding.workspace_id.clone())
                .collect();
            let orphan_ids: Vec<String> = state
                .workspaces
                .iter()
                .filter(|(id, ws)| ws.is_chat() && !used_ids.contains(*id))
                .map(|(id, _)| id.clone())
                .collect();
            let mut orphan_ws = Vec::new();
            for id in orphan_ids {
                if let Some(ws) = state.workspaces.remove(&id) {
                    orphan_ws.push((id, ws.cwd));
                    state.global_dirty = true;
                }
            }
            let live_cwds = state
                .workspaces
                .values()
                .filter(|ws| ws.is_chat())
                .map(|ws| normalize_path_key(Path::new(&ws.cwd)))
                .collect();
            (orphan_ws, live_cwds)
        };
        if !orphan_ws.is_empty() {
            let store = lock(&self.store);
            for (id, _) in &orphan_ws {
                let _ = store.remove_workspace(id);
            }
        }
        for (_, cwd) in orphan_ws {
            self.remove_chat_scratch_dir(Path::new(&cwd));
        }

        let root = self.chat_sessions_root();
        let Ok(date_entries) = std::fs::read_dir(&root) else {
            return;
        };
        let now_time = std::time::SystemTime::now();
        for date_entry in date_entries.flatten() {
            let date_path = date_entry.path();
            if !date_path.is_dir() {
                continue;
            }
            if let Ok(session_entries) = std::fs::read_dir(&date_path) {
                for entry in session_entries.flatten() {
                    let path = entry.path();
                    if !path.is_dir() || live_cwds.contains(&normalize_path_key(&path)) {
                        continue;
                    }
                    let stale = max_age.is_zero()
                        || entry
                            .metadata()
                            .and_then(|m| m.modified())
                            .ok()
                            .and_then(|modified| now_time.duration_since(modified).ok())
                            .is_some_and(|age| age >= max_age);
                    if stale {
                        let _ = std::fs::remove_dir_all(&path);
                    }
                }
            }
            if std::fs::read_dir(&date_path).is_ok_and(|mut it| it.next().is_none()) {
                let _ = std::fs::remove_dir(&date_path);
            }
        }
    }
    pub async fn load_history(&self, id: &str, before: Option<usize>) -> Result<Value, String> {
        let mut view = self.view(id)?;
        let is_pi_rust = view.binding.harness_id == super::pi_rust_install::ID;
        if is_pi_rust {
            let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
            if let Some(path) = super::pi_rust::recover(&self.directory, &view.binding, &cwd)? {
                if view.binding.native_session_path.is_none() {
                    view.binding.native_session_path = Some(metadata::display_path(&path));
                    self.update(id, None, |target| {
                        target.binding.native_session_id = Some(id.into());
                        target.binding.native_session_path = view.binding.native_session_path.clone();
                    });
                    self.persist(id)?;
                }
            }
        }
        if view.binding.native_session_path.is_none()
            && view.binding.harness_id == "acp:antigravity"
        {
            if let Some(sid) = view.binding.native_session_id.as_deref() {
                let inferred = super::providers::agy_session_app_dir(self, id)
                    .map(|root| root.join("conversations").join(format!("{sid}.db")))
                    .filter(|path| path.is_file())
                    .or_else(|| {
                        super::providers::agy_roots(self)
                            .into_iter()
                            .map(|root| root.join("conversations").join(format!("{sid}.db")))
                            .find(|path| path.is_file())
                    });
                if let Some(inferred) = inferred {
                    let inferred_str = metadata::display_path(&inferred);
                    self.update(id, None, |v| {
                        v.binding.native_session_path = Some(inferred_str);
                    });
                    self.persist(id)?;
                    view = self.view(id)?;
                }
            }
        }
        let Some(ref path) = view.binding.native_session_path else {
            self.update(id, None, |v| {
                v.history_loaded = true;
                v.history_available = !v.messages.is_empty();
            });
            return Ok(json!({"offset":0}));
        };
        let previous_instance = view.instance_id.clone();
        let previous_revision = view.revision;
        let pi = view.binding.harness_id == "pi" || is_pi_rust;
        let indexed_agy = antigravity_history::has_indexed_history(&view.binding);
        let native_id = view.binding.native_session_id.clone();
        let anchor_entry_id = before.and_then(|_| {
            view.messages
                .first()
                .map(|m| m.source_event_id.clone().unwrap_or_else(|| m.id.clone()))
        });
        let path = PathBuf::from(path);
        let ((messages, offset), pi_tail) = tokio::task::spawn_blocking(move || -> Result<_, String> {
            if pi {
                let res = history::read_pi_page(&path, before, anchor_entry_id.as_deref())?;
                let tail = if before.is_none() {
                    let (_, usage) = history::pi_tail_summary(&path);
                    let err = history::pi_tail_error(&path);
                    Some((usage, err))
                } else {
                    None
                };
                Ok((res, tail))
            } else if indexed_agy {
                Ok((
                    antigravity_history::read_for_session_path(
                        &path,
                        native_id.as_deref().ok_or("缺少 Antigravity 会话标识")?,
                        before,
                    )?,
                    None,
                ))
            } else {
                Ok((history::read_codex(&path, before)?, None))
            }
        })
        .await
        .map_err(|e| e.to_string())??;
        self.update(id, None, |v| {
            if before.is_some()
                || v.instance_id != previous_instance
                || (v.revision != previous_revision && v.busy())
            {
                let mut older = messages;
                older.retain(|m| {
                    !v.messages.iter().any(|live| {
                        live.source_event_id.is_none()
                            && live.role == m.role
                            && live.text == m.text
                            && !m.text.is_empty()
                    })
                });
                older.append(&mut v.messages);
                let mut seen = HashSet::new();
                older.retain(|m| seen.insert(m.id.clone()));
                v.messages = older;
            } else {
                if !messages.is_empty() || v.messages.is_empty() {
                    v.messages = messages;
                }
                if let Some((tail_usage, tail_error)) = pi_tail {
                    let context_missing_or_zero = v.context.is_null()
                        || v.context.get("tokens").and_then(Value::as_u64) == Some(0);
                    if context_missing_or_zero {
                        if let Some(usage) = tail_usage {
                            v.context = super::native_pi::build_context_value(&usage, &v.model);
                        }
                    }
                    if v.error.is_none() {
                        if let Some(err) = tail_error {
                            v.error = Some(err);
                        }
                    }
                }
            }
            v.history_loaded = true;
            v.history_available = true;
            v.history_offset = offset;
        });
        Ok(json!({"offset":offset}))
    }
    pub async fn ensure_runtime(self: &Arc<Self>, id: &str) -> Result<Arc<Runtime>, String> {
        self.ensure_runtime_with_policy(id, false).await
    }
    pub(super) async fn ensure_fork_runtime(
        self: &Arc<Self>,
        id: &str,
    ) -> Result<Arc<Runtime>, String> {
        self.ensure_runtime_with_policy(id, true).await
    }
    async fn ensure_runtime_with_policy(
        self: &Arc<Self>,
        id: &str,
        allow_readonly: bool,
    ) -> Result<Arc<Runtime>, String> {
        let _providers = self.provider_gate.read().await;
        self.start_runtime(id, allow_readonly, false, None).await
    }

    // Provider mutations hold provider_gate write lock across stop, startup and rollback,
    // while independent sessions hold concurrent read locks.
    pub(super) async fn start_runtime(
        self: &Arc<Self>,
        id: &str,
        allow_readonly: bool,
        require_resume: bool,
        expected_instance: Option<&str>,
    ) -> Result<Arc<Runtime>, String> {
        // A caller joining a start must observe that start's failure, not silently retry it.
        let expected = expected_instance.map(str::to_owned).or_else(|| {
            self.view(id).ok().filter(|view| view.state == "starting").and_then(|view| view.instance_id)
        });
        let gate = {
            let mut gates = self.opening.lock().await;
            gates
                .entry(id.into())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _opening = gate.lock().await;
        let view = self.view(id)?;
        if expected.is_some() && expected != view.instance_id {
            return Err(view.error.unwrap_or_else(|| "会话运行实例已变化，消息未发送".into()));
        }
        if let Some(runtime) = lock(&self.runtimes).get(id).cloned() {
            return Ok(runtime);
        }
        if view.binding.read_only && !allow_readonly {
            return Err("这份原生历史当前只读，请在对应命令行中继续，或新建会话".into());
        }
        let descriptor = self
            .harnesses()
            .into_iter()
            .find(|h| h.id == view.binding.harness_id)
            .ok_or("代理配置不存在")?;
        let (cwd, is_chat_ws) = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| (w.cwd.clone(), w.is_chat()))
            .ok_or("工作区不存在")?;
        if is_chat_ws {
            std::fs::create_dir_all(&cwd)
                .map_err(|e| format!("无法准备聊天隔离目录（{cwd}）：{e}"))?;
        }
        let is_pi_rust = descriptor.id == super::pi_rust_install::ID;
        let trust = if descriptor.kind == "nativePi" {
            let key = if is_pi_rust {
                super::pi_rust::EXTENSION_TRUST_KEY
            } else {
                "trustedPiExtensions"
            };
            lock(&self.store).preference(key)
                .and_then(|value| value.get(&cwd).and_then(Value::as_bool))
        } else {
            None
        };
        let _profile = if is_pi_rust { Some(self.pi_rust_profile.lock().await) } else { None };
        let (binary, mut args, mut environment) = if is_pi_rust {
            if self.pi_rust_login.load(Ordering::Acquire) {
                return Err("请先关闭 Pi Rust 登录终端".into());
            }
            self.check_pi_rust_auth_concurrency(id)?;
            let binary = super::pi_rust_install::resolve(&self.directory)?;
            let (args, env) = super::pi_rust::launch_args(&self.directory, &view.binding, &cwd, trust == Some(true))?;
            (binary, args, env)
        } else {
            let (binary, args) = registry::launch(&descriptor)?;
            (binary, args, Vec::new())
        };
        let mut agy_temp_dir: Option<PathBuf> = None;
        let mut agy_relay: Option<Arc<super::providers::LoopbackRelay>> = None;
        super::codex_discovery::inject_codex_env(&descriptor, &mut environment);
        if descriptor.id == "acp:codex" && super::providers::codex_official_selected(self)? {
            environment.push(("MODEL_PROVIDER", Some("openai".into())));
            environment.push(("OPENAI_BASE_URL", None));
        }
        if descriptor.id == "acp:antigravity" {
            if view.binding.native_session_path.as_deref().is_some_and(antigravity_history::is_legacy_desktop_path) {
                return Err("已禁用 Antigravity 桌面端会话读写，请新建或使用 CLI 独立会话".into());
            }
            if args.iter().any(|arg| arg.starts_with("--gemini-dir") || arg.starts_with("--gemini_dir") || arg.starts_with("--app-data-dir") || arg.starts_with("--app_data_dir")) {
                return Err("请移除自定义 gemini-dir / app-data-dir 参数后使用第三方中转资源".into());
            }
            let Some(provider) = super::providers::agy_for_session(self, id, view.binding.native_session_id.is_some())? else {
                return Err("Antigravity 仅支持第三方中转接入，请先在 Agent 设置中添加并启用中转资源".into());
            };
            let harness_prefs = self.harness_preferences(&descriptor.id);
            let initial_thinking = view
                .binding
                .preferences
                .thinking_level
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| harness_prefs.thinking_level.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or("medium");
            let (extra, env, relay) = super::providers::agy_launch(self, &provider, Some(initial_thinking)).await?;
            agy_relay = Some(relay);
            args.extend(extra);
            args.push("--disable-telemetry".into());
            args.extend(["--cloud_code_endpoint".into(), "http://127.0.0.1:0".into()]);
            environment = env;
            environment.push(("AGY_CLI_DISABLE_AUTO_UPDATE", Some("true".into())));
            environment.push(("PYTHONUNBUFFERED", Some("1".into())));
            environment.push(("AGY_ACP_FORCE_FILE_STORAGE", Some("1".into())));
        }
        let wire = if descriptor.kind == "nativePi" {
            Wire::Pi
        } else {
            Wire::Acp
        };
        if wire == Wire::Pi && !is_pi_rust {
            args.extend(["--mode".into(), "rpc".into()]);
            if let Some(trusted) = trust {
                args.push(if trusted { "--approve" } else { "--no-approve" }.into());
            }
            if let Some(path) = &view.binding.native_session_path {
                args.extend(["--session".into(), path.clone()]);
            }
        }
        let pi_models_at_start = if wire == Wire::Pi {
            Some(self.refresh_pi_model_catalog()?.config)
        } else { None };
        let instance = new_id();
        let references = self.references.runtime(&mut environment);
        if descriptor.id == "acp:antigravity" {
            let short_key: String = instance.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
            let temp_root = std::env::temp_dir().join(format!("cv-agy-{short_key}"));
            if std::fs::create_dir_all(&temp_root).is_ok() {
                let temp_str = temp_root.to_string_lossy().into_owned();
                if cfg!(windows) {
                    environment.push(("TEMP", Some(temp_str.clone())));
                    environment.push(("TMP", Some(temp_str)));
                } else {
                    environment.push(("TMPDIR", Some(temp_str)));
                }
                agy_temp_dir = Some(temp_root);
            }
        }
        self.update(id, None, |v| {
            v.instance_id = Some(instance.clone());
            v.state = "starting".into();
            v.error = None;
            v.commands.clear();
            if wire == Wire::Pi {
                v.runtime_models.clear();
                v.active_model = None;
            }
        });
        let spawned = tokio::task::spawn_blocking(move || {
            Bridge::spawn_configured(&binary, &args, &PathBuf::from(cwd), wire, &environment, is_pi_rust)
        })
        .await
        .map_err(|e| e.to_string())?;
        let (bridge, mut frames) = match spawned {
            Ok(v) => v,
            Err(e) => {
                if let Some(dir) = agy_temp_dir.take() {
                    let _ = std::fs::remove_dir_all(dir);
                }
                self.update(id, Some(&instance), |v| {
                    v.state = "crashed".into();
                    v.instance_id = None;
                    v.error = Some(e.clone());
                });
                return Err(e);
            }
        };
        if let Some(dir) = agy_temp_dir.take() {
            bridge.set_temp_dir(dir);
        }
        let driver_state = if wire == Wire::Pi {
            DriverRuntimeState::Pi(PiRuntimeState {
                steering: Mutex::new(Vec::new()),
                running: AtomicBool::new(false),
                compacting: AtomicBool::new(false),
                models_at_start: pi_models_at_start,
            })
        } else {
            DriverRuntimeState::Acp(AcpRuntimeState {
                permission_ids: Mutex::new(HashMap::new()),
                fs_approvals: Mutex::new(HashMap::new()),
                session_auto_write: AtomicBool::new(false),
                supports_prompt_steer: AtomicBool::new(false),
                update_steps_calls: Mutex::new(HashSet::new()),
                agy_relay,
            })
        };
        let runtime = Arc::new(Runtime {
            references,
            instance: instance.clone(),
            bridge,
            native_id: Mutex::new(view.binding.native_session_id),
            gate: tokio::sync::Mutex::new(()),
            reply_gate: tokio::sync::Mutex::new(()),
            cancelled: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            loading_history: AtomicBool::new(false),
            active_prompts: AtomicUsize::new(0),
            cancel_seq: AtomicU64::new(0),
            last_activity_ms: AtomicU64::new(now_ms()),
            pending_config: Mutex::new(PendingRuntimeConfig::default()),
            driver_state,
        });
        lock(&self.runtimes).insert(id.into(), runtime.clone());
        let weak = Arc::downgrade(self);
        let sid = id.to_string();
        let run = Arc::downgrade(&runtime);
        tokio::spawn(async move {
            while let Some(frame) = frames.recv().await {
                let (Some(host), Some(run)) = (weak.upgrade(), run.upgrade()) else {
                    break;
                };
                if frame.get("type").and_then(Value::as_str) == Some("host_event_barrier") {
                    if let Some(id) = frame.get("id").and_then(Value::as_str) {
                        run.bridge.finish_event_barrier(id);
                    }
                    continue;
                }
                host.handle_frame(&sid, &run, frame);
            }
        });
        let weak = Arc::downgrade(self);
        let sid = id.to_string();
        let run = Arc::downgrade(&runtime);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(350)).await;
                let (Some(host), Some(run)) = (weak.upgrade(), run.upgrade()) else {
                    break;
                };
                if run.closing.load(std::sync::atomic::Ordering::Acquire) {
                    break;
                }
                match run.bridge.poll_exit() {
                    Ok(None) => {}
                    status => {
                        let diagnostic = run.bridge.diagnostic_tail();
                        let error = format!(
                            "代理进程已退出：{status:?}{}",
                            if diagnostic.is_empty() {
                                String::new()
                            } else {
                                format!("\n{diagnostic}")
                            }
                        );
                        host.runtime_failed(&sid, &run, &error);
                        break;
                    }
                }
            }
        });
        let budget = Duration::from_secs(if wire == Wire::Pi { 35 } else { 90 });
        let result = tokio::time::timeout(budget, async {
            if wire == Wire::Pi {
                self.initialize_pi(id, &runtime).await
            } else {
                self.initialize_acp(id, &runtime, require_resume).await
            }
        })
        .await
        .unwrap_or_else(|_| Err(format!("{} 会话初始化超时", descriptor.display_name)));
        if let Err(error) = result {
            let view = self.view(id)?;
            if view.instance_id.as_deref() != Some(instance.as_str()) {
                return Err(view.error.unwrap_or(error));
            }
            let diagnostic = runtime.bridge.diagnostic_tail();
            let error = if diagnostic.is_empty() {
                error
            } else {
                format!("{error}\n{diagnostic}")
            };
            self.runtime_failed(id, &runtime, &error);
            return Err(error);
        }
        self.update(id, Some(&instance), |v| {
            if v.state == "starting" {
                v.state = "idle".into();
            }
        });
        if wire == Wire::Pi { self.refresh_pi_model_choices(id); }
        self.persist(id)?;
        if wire == Wire::Pi && !allow_readonly {
            let host = self.clone();
            let id = id.to_owned();
            let runtime = runtime.clone();
            tokio::spawn(async move { host.refresh_pi_metadata(&id, &runtime).await });
        }
        Ok(runtime)
    }
    pub(super) fn pi_rust_runtimes(&self) -> Vec<(String, Arc<Runtime>)> {
        let state = lock(&self.state);
        lock(&self.runtimes).iter().filter_map(|(id, runtime)| {
            state.sessions.get(id)
                .filter(|view| view.binding.harness_id == super::pi_rust_install::ID)
                .map(|_| (id.clone(), runtime.clone()))
        }).collect()
    }

    pub(super) fn check_pi_rust_auth_concurrency(&self, id: &str) -> Result<(), String> {
        self.check_pi_rust_provider_concurrency(id, None)
    }

    pub(super) fn check_pi_rust_provider_concurrency(&self, id: &str, requested: Option<&str>) -> Result<(), String> {
        let others = self.pi_rust_runtimes();
        let auth = super::pi_rust::shared_auth(&self.directory);
        if !others.iter().any(|(other, _)| other != id)
            || !auth.as_object().is_some_and(|providers| providers.values().any(|credential| credential["type"] == "oauth"))
        {
            return Ok(());
        }
        let view = self.view(id)?;
        let provider = requested.map(str::to_owned).or(view.binding.preferences.model_provider).or_else(|| self.harness_preferences(super::pi_rust_install::ID).model_provider);
        if let Some(provider) = provider {
            let models = super::pi_settings::model_config();
            if auth[&provider]["type"] != "oauth"
                && models["providers"][provider]["apiKey"].as_str().is_some_and(|key| !key.is_empty())
            {
                return Ok(());
            }
        }
        Err("Pi Rust 订阅认证暂不支持并行，请先断开其他 Pi Rust 会话".into())
    }

    pub(super) fn recover_pi_rust_binding(&self, id: &str) -> Result<(), String> {
        let view = self.view(id)?;
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        if let Some(path) = super::pi_rust::recover(&self.directory, &view.binding, &cwd)? {
            super::pi_rust::mark_saved(&self.directory, &view.binding)?;
            self.update(id, view.instance_id.as_deref(), |target| {
                target.binding.native_session_id = Some(id.into());
                target.binding.native_session_path = Some(metadata::display_path(&path));
            });
            self.persist(id)?;
        } else if view.messages.iter().any(|message| {
            message.role == "assistant"
                && message.raw_kind != "command_output"
                && !message.is_error
                && !message.streaming
        }) {
            super::pi_rust::mark_saved(&self.directory, &view.binding)?;
            return Err("Pi Rust 尚未生成存档，已保留会话绑定".into());
        }
        Ok(())
    }

    pub(super) async fn refresh_pi_runtime_for_send(
        self: &Arc<Self>,
        id: &str,
        runtime: Arc<Runtime>,
    ) -> Result<Arc<Runtime>, String> {
        self.prepare_pi_model_runtime(id, runtime).await
    }

    pub fn runtime_failed(&self, id: &str, runtime: &Arc<Runtime>, error: &str) {
        self.browser.finish(id, &runtime.instance);
        runtime.closing.store(true, Ordering::Release);
        runtime.cancel_seq.fetch_add(1, Ordering::AcqRel);
        runtime.active_prompts.store(0, Ordering::Release);
        runtime.drain_fs_approvals();
        let bridge = runtime.bridge.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn_blocking(move || bridge.close());
        } else {
            bridge.close();
        }
        {
            let mut runtimes = lock(&self.runtimes);
            if runtimes
                .get(id)
                .map(|r| r.instance == runtime.instance)
                .unwrap_or(false)
            {
                runtimes.remove(id);
            }
        }
        self.update(id, Some(&runtime.instance), |v| {
            v.state = "crashed".into();
            v.instance_id = None;
            v.error = Some(error.into());
            v.pending_requests.clear();
            for m in &mut v.messages {
                m.streaming = false;
            }
        });
    }
    pub fn stop_runtime(&self, id: &str) -> Result<(), String> {
        self.stop_runtime_with_queue(id, false)
    }

    fn prepare_stop_runtime(&self, id: &str) -> Option<(Arc<Runtime>, bool)> {
        let runtime = lock(&self.runtimes).remove(id)?;
        self.browser.finish(id, &runtime.instance);
        runtime.closing.store(true, Ordering::Release);
        runtime.cancel_seq.fetch_add(1, Ordering::AcqRel);
        runtime.active_prompts.store(0, Ordering::Release);
        runtime.drain_fs_approvals();
        let is_pi_rust =
            self.view(id).is_ok_and(|view| view.binding.harness_id == super::pi_rust_install::ID);
        Some((runtime, is_pi_rust))
    }

    fn finish_stop_runtime(&self, id: &str, preserve_queue: bool) {
        self.update(id, None, |v| {
            v.state = "stopped".into();
            v.instance_id = None;
            v.pending_requests.clear();
            if !preserve_queue {
                v.queue.clear();
                v.queue_paused = false;
            }
            for m in &mut v.messages {
                m.streaming = false;
            }
        });
    }

    pub(super) fn stop_runtime_with_queue(&self, id: &str, preserve_queue: bool) -> Result<(), String> {
        if let Some((runtime, is_pi_rust)) = self.prepare_stop_runtime(id) {
            if is_pi_rust {
                runtime.bridge.close_gracefully();
                let _ = self.recover_pi_rust_binding(id);
            } else {
                runtime.bridge.close();
            }
        }
        self.finish_stop_runtime(id, preserve_queue);
        Ok(())
    }

    pub(super) async fn stop_runtime_async(&self, id: &str, preserve_queue: bool) -> Result<(), String> {
        if let Some((runtime, is_pi_rust)) = self.prepare_stop_runtime(id) {
            let bridge = runtime.bridge.clone();
            tokio::task::spawn_blocking(move || {
                if is_pi_rust {
                    bridge.close_gracefully();
                } else {
                    bridge.close();
                }
            })
            .await
            .map_err(|e| e.to_string())?;
            if is_pi_rust {
                let _ = self.recover_pi_rust_binding(id);
            }
        }
        self.finish_stop_runtime(id, preserve_queue);
        Ok(())
    }
    pub fn close_all(&self) {
        let ids = lock(&self.runtimes).keys().cloned().collect::<Vec<_>>();
        for id in ids {
            let _ = self.stop_runtime(&id);
        }
        if let Some(remote) = lock(&self.remote).take() {
            for stop in remote.stops {
                let _ = stop.send(());
            }
        }
        self.pty.shutdown_all();
        self.vcs_watcher.shutdown();
        self.remote_disconnect.notify_waiters();
        self.shutdown.notify_waiters();
    }
}
pub(super) fn remote_harness(harness: &HarnessDescriptor) -> Value {
    json!({"id":harness.id,"displayName":harness.display_name,"kind":harness.kind,"installed":harness.installed,"capabilities":harness.capabilities})
}

pub fn summary(view: &SessionView) -> Value {
    json!({"id":view.binding.id,"workspaceId":view.binding.workspace_id,"harnessId":view.binding.harness_id,"title":view.binding.title,"updatedAt":view.binding.updated_at,"archived":view.binding.archived,"pinned":view.binding.pinned,"readOnly":view.binding.read_only,"imported":view.binding.imported,"temporary":view.binding.temporary,"instanceId":view.instance_id,"revision":view.revision,"state":view.state,"error":view.error,"preview":view.messages.iter().rev().find(|m|m.kind=="message").map(|m|super::session_refs::body(&m.text).chars().take(100).collect::<String>()).unwrap_or_default()})
}
