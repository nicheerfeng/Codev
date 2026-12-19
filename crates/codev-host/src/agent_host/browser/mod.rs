//! A thread retains its tabs. Only a running desktop turn can issue commands.
mod cli;
mod collaboration;
pub use collaboration::{BrowserControl, BrowserStep, BrowserSource};
mod dispatch;
#[cfg(test)]
mod tests;
pub use cli::run_web_cli;
pub(super) use dispatch::routes;

use super::{bridge::lock, coordinator::Runtime, protocol::new_id, Host};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, future::Future, pin::Pin, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering}}};
use ts_rs::TS;

const ROUTE: &str = "/v1/browser/action";
const GUIDE: &str = include_str!("SKILL.md");
const MAX_TABS: usize = 5;

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserGrant {
    #[ts(type = "number | null")]
    pub tab_id: Option<i64>,
    pub url: Option<String>,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTab {
    #[ts(type = "number")]
    pub id: i64,
    pub owner: TabOwner,
    pub title: String,
    pub url: String,
    pub loading: bool,
}

#[derive(Clone, Copy, Serialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TabOwner { User, Agent }

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTask {
    pub id: String,
    pub session_id: String,
    pub agent: String,
    pub tabs: Vec<BrowserTab>,
    #[ts(type = "number | null")]
    pub working_tab: Option<i64>,
    pub paused: bool,
    pub running: bool,
    pub activity: String,
    pub handoff: Option<String>,
    pub steps: Vec<BrowserStep>,
    pub sources: Vec<BrowserSource>,
    pub action_id: Option<String>,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserOpen {
    pub request: String,
    pub url: Option<String>,
    #[ts(type = "number | null")]
    pub tab_id: Option<i64>,
    pub close: bool,
}

#[derive(Clone)]
pub struct Permit(Arc<AtomicBool>, Arc<String>, Arc<AtomicBool>);
impl Permit {
    pub fn new() -> Self { Self(Arc::new(AtomicBool::new(true)), Arc::new(new_id()), Arc::default()) }
    // Per-action marker shared with the UI-thread CDP call, never with the next action.
    fn attempt(&self) -> Self { Self(self.0.clone(), self.1.clone(), Arc::default()) }
    pub fn mark_dispatched(&self) { self.2.store(true, Ordering::Release); }
    pub fn generation(&self) -> &str { &self.1 }
    fn cancel(&self) { self.0.store(false, Ordering::Release); }
    pub fn check(&self) -> Result<(), String> {
        self.0.load(Ordering::Acquire).then_some(()).ok_or_else(|| "操作已暂停或授权已撤销".into())
    }
}

#[derive(Clone, Debug)]
pub struct FindQuery {
    pub text: Option<String>,
    pub role: Option<String>,
    pub selector: Option<String>,
}

#[derive(Clone, Debug)]
pub struct WaitCondition {
    pub text: Option<String>,
    pub selector: Option<String>,
    pub role: Option<String>,
    pub url: Option<String>,
    pub gone: bool,
    pub timeout_ms: u64,
}

#[derive(Clone, Debug)]
pub enum MouseAction {
    Move { x: f64, y: f64 },
    Click { x: f64, y: f64, button: String },
    Wheel { x: Option<f64>, y: Option<f64>, delta_x: i32, delta_y: i32 },
}

#[derive(Clone, Debug)]
pub struct KeyChord {
    pub raw: String,
    pub key: String,
    pub code: String,
    pub vk: u16,
    pub text: String,
    /// CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
    pub modifiers: u8,
}

#[derive(Clone)]
pub enum Action {
    New(String), Navigate(String), Switch(i64), Close(i64), Tabs,
    Snapshot, Click(String), DoubleClick(String), Hover(String), Drag(String, String),
    Fill(String, String), Enter(String), Key(KeyChord), Scroll(i32),
    Delta, Find(FindQuery), Reveal(String), Inspect(String), Prepare(Box<Action>),
    WaitFor(WaitCondition),
    Screenshot { annotate: bool },
    Viewport(Option<(u32, u32)>),
    Mouse(MouseAction),
    Back, Forward, Reload,
}
pub type Response = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;
pub trait DesktopBrowser: Send + Sync {
    fn publish(&self, tasks: Vec<BrowserTask>);
    fn validate(&self, tab: i64, url: &str) -> Result<String, String>;
    fn execute(&self, task: BrowserTask, action: Action, permit: Permit) -> Response;
}

struct Task {
    state: BrowserTask,
    instance: Option<String>,
    /// Tracks which runtime instance already received the `<codev-browser>` prompt block
    /// so we only inject it once per browser session (or again if runtime restarts / user attaches a new tab).
    prompted_instance: Option<String>,
    permit: Permit,
    coordination: collaboration::Coordination,
    gate: Arc<tokio::sync::Mutex<()>>,
}
impl Task {
    fn reset_permit(&mut self) {
        self.coordination.cancel(&mut self.state);
        self.permit.cancel();
        self.permit = Permit::new();
        if self.state.paused || self.instance.is_none() { self.permit.cancel(); }
    }
    fn detach(&mut self, tab: i64) {
        self.state.tabs.retain(|t| t.id != tab);
        if self.state.working_tab == Some(tab) {
            self.state.working_tab = self.state.tabs.last().map(|t| t.id);
        }
    }
}
impl Drop for Task {
    fn drop(&mut self) { self.permit.cancel(); }
}

#[derive(Default)]
pub struct BrowserService {
    desktop: OnceLock<Arc<dyn DesktopBrowser>>,
    tasks: Mutex<HashMap<String, Task>>,
}

impl BrowserService {
    pub fn install(&self, desktop: Arc<dyn DesktopBrowser>) {
        let _ = self.desktop.set(desktop);
    }
    pub fn list(&self) -> Vec<BrowserTask> {
        lock(&self.tasks).values().map(|t| t.state.clone()).collect()
    }
    fn publish(&self) {
        if let Some(desktop) = self.desktop.get() { desktop.publish(self.list()); }
    }
    pub(super) fn session(&self, id: &str) -> Option<String> {
        lock(&self.tasks).get(id).map(|t| t.state.id.clone())
    }
    pub(super) fn remove(&self, id: &str) {
        let removed = lock(&self.tasks).remove(id).is_some();
        if removed { self.publish(); }
    }

    pub fn control(&self, task_id: &str, command: BrowserControl) -> Result<(), String> {
        let mut tasks = lock(&self.tasks);
        let task = tasks.values_mut().find(|t| t.state.id == task_id).ok_or("浏览实例已断开")?;
        if matches!(command, BrowserControl::End) {
            tasks.retain(|_, t| t.state.id != task_id);
        } else {
            task.apply(command)?;
        }
        drop(tasks);
        self.publish();
        Ok(())
    }

    fn update_tab(&self, tab: i64, change: impl FnOnce(&mut Task, usize)) {
        let mut tasks = lock(&self.tasks);
        for t in tasks.values_mut() {
            if let Some(pos) = t.state.tabs.iter().position(|item| item.id == tab) {
                change(t, pos);
                drop(tasks);
                self.publish();
                return;
            }
        }
    }
    pub fn page_changed(&self, tab: i64, url: Option<String>, title: Option<String>, loading: Option<bool>) {
        self.update_tab(tab, |task, i| {
            let page = &mut task.state.tabs[i];
            if let Some(url) = url { page.url = collaboration::source_url(&url); }
            if let Some(title) = title { page.title = title.chars().take(160).collect(); }
            if let Some(busy) = loading { page.loading = busy; }
            let latest_url = page.url.clone();
            task.maybe_auto_resume(tab, &latest_url, loading);
            if loading == Some(false) { task.record_source(tab); }
        });
    }
    pub fn closed(&self, tab: i64) {
        self.update_tab(tab, |task, _| {
            if task.state.working_tab == Some(tab) { task.reset_permit(); }
            task.detach(tab);
        });
    }

    pub(super) fn finish(&self, id: &str, instance: &str) {
        let mut tasks = lock(&self.tasks);
        let Some(task) = tasks.get_mut(id).filter(|t| t.instance.as_deref() == Some(instance)) else { return };
        task.instance = None;
        task.state.running = false;
        task.reset_permit();
        if !task.state.paused { task.state.activity = "已连接".into(); }
        drop(tasks);
        self.publish();
    }

    fn begin(&self, id: &str, runtime: &Runtime, agent: String, grant: Option<BrowserGrant>, existing: Option<&str>) -> Result<Option<bool>, String> {
        let desktop = self.desktop.get().ok_or("当前主机不支持内嵌浏览器")?;
        let requested_tab = grant.as_ref().and_then(|g| g.tab_id);
        let url = grant.as_ref().and_then(|g| g.url.as_deref()).unwrap_or_default();
        let (tab, resolved_url) = match requested_tab {
            Some(tab) => {
                // If the pre-attached tab drifted or closed before send, fall back gracefully to fresh browser access.
                match desktop.validate(tab, url) {
                    Ok(live_url) => (Some(tab), live_url),
                    Err(_) => (None, String::new()),
                }
            }
            None => (None, String::new()),
        };
        let mut tasks = lock(&self.tasks);
        if grant.is_none() && !tasks.get(id).is_some_and(|t| Some(t.state.id.as_str()) == existing) {
            return Ok(None);
        }
        let tab = tab.filter(|t| !tasks.iter().any(|(key, other)| key != id && other.state.tabs.iter().any(|p| p.id == *t)));
        let task = tasks.entry(id.into()).or_insert_with(|| Task {
            state: BrowserTask {
                id: new_id(), session_id: id.into(), agent, working_tab: None, tabs: vec![],
                running: false, handoff: None, steps: vec![], sources: vec![], action_id: None,
                paused: false, activity: "已连接".into(),
            },
            coordination: Default::default(),
            instance: None, prompted_instance: None, permit: Permit::new(), gate: Default::default(),
        });
        let mut attached_new_tab = false;
        if let Some(tab) = tab {
            let live_source = collaboration::source_url(if resolved_url.is_empty() { url } else { &resolved_url });
            if let Some(existing_page) = task.state.tabs.iter_mut().find(|p| p.id == tab) {
                if !live_source.is_empty() { existing_page.url = live_source; }
            } else {
                if task.state.tabs.len() >= MAX_TABS { return Err("请先关闭一个浏览标签".into()); }
                task.state.tabs.push(BrowserTab { id: tab, owner: TabOwner::User, title: String::new(), url: live_source, loading: false });
                attached_new_tab = true;
            }
            if task.state.working_tab != Some(tab) {
                attached_new_tab = true;
            }
            task.state.working_tab = Some(tab);
            task.record_source(tab);
        }
        let should_inject = task.prompted_instance.as_deref() != Some(runtime.instance.as_str())
            || attached_new_tab
            || grant.is_some();
        task.prompted_instance = Some(runtime.instance.clone());
        task.state.running = true;
        task.instance = Some(runtime.instance.clone());
        task.reset_permit();
        if !task.state.paused { task.state.activity = "等待操作".into(); }
        drop(tasks);
        self.publish();
        Ok(Some(should_inject))
    }
}

impl Host {
    pub(super) async fn start_browser(&self, id: &str, runtime: &Runtime, raw: &Value, existing: Option<&str>, message: &mut String) -> Result<(), String> {
        let grant = serde_json::from_value(raw.clone()).map_err(|_| "浏览器授权格式无效")?;
        let path = self.directory.join("skills/codev-web/SKILL.md");
        if tokio::fs::read_to_string(&path).await.ok().as_deref() != Some(GUIDE) {
            tokio::fs::create_dir_all(path.parent().unwrap()).await.map_err(|e| e.to_string())?;
            tokio::fs::write(&path, GUIDE).await.map_err(|e| e.to_string())?;
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let agent = {
            let state = lock(&self.state);
            let view = state.sessions.get(id).filter(|v| v.state == "working" && v.instance_id.as_ref() == Some(&runtime.instance)).ok_or("浏览任务已过期")?;
            view.binding.harness_id.clone()
        };
        let Some(should_inject) = self.browser.begin(id, runtime, agent, grant, existing)? else { return Ok(()); };
        if runtime.closing.load(Ordering::Acquire) || runtime.cancelled.load(Ordering::Acquire) {
            self.browser.finish(id, &runtime.instance);
            return Err("浏览任务已停止".into());
        }
        if !should_inject {
            return Ok(());
        }
        let current_pages = {
            let tasks = lock(&self.browser.tasks);
            tasks.get(id).map(|t| {
                t.state.tabs.iter().map(|p| {
                    let mark = if t.state.working_tab == Some(p.id) { " [工作页]" } else { "" };
                    format!("tabId={} {}{}", p.id, p.url, mark)
                }).collect::<Vec<_>>()
            }).unwrap_or_default()
        };
        let pages_line = if current_pages.is_empty() {
            "当前无已挂载网页，可直接用 web open \"URL\" 打开目标地址。".to_string()
        } else {
            format!("当前已接入网页：{}。", current_pages.join("；"))
        };
        message.push_str(&format!(
            "\n\n<codev-browser>\n命令入口：\"{}\" web tabs。首次操作前先读取技能文件：{}\n{}\n自主完成用户要求的全部网页操作（优先 web snapshot/find，视口外用 reveal/viewport，动态内容用 hover/wait-for，图形或跨域 iframe 用 screenshot --annotate + mouse）。\n仅在两类场景暂停请求用户介入：① 需要用户本人完成账号登录（如扫码、短信验证或未提供凭据）；② 即将执行用户未明确要求的删除数据操作。其余操作一律自主完成，不要为找按钮去下载源码。\n</codev-browser>",
            super::metadata::display_path(&exe), super::metadata::display_path(&path), pages_line
        ));
        Ok(())
    }
}
