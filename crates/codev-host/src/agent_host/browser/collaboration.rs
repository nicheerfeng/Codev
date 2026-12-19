//! Host-owned handoff, soft user-assist auto-resume, and bounded task history.
use super::*;

#[derive(Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BrowserControl {
    Pause,
    Resume,
    End,
    Target(#[ts(type = "number")] i64),
}

#[derive(Clone, Serialize, TS)]
pub struct BrowserStep {
    pub id: String,
    pub label: String,
    pub outcome: String,
    pub site: String,
}

#[derive(Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSource {
    #[ts(type = "number")]
    pub tab_id: i64,
    pub title: String,
    pub url: String,
}

pub(super) fn source_url(raw: &str) -> String {
    let Ok(mut url) = url::Url::parse(raw) else { return String::new() };
    if !matches!(url.scheme(), "https" | "http") { return String::new(); }
    url.set_query(None);
    url.set_fragment(None);
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.to_string()
}

#[derive(Default)]
pub(super) struct Coordination {
    /// True when paused via Agent `web handoff` (soft assist) rather than explicit user `Pause`.
    /// Soft assist can auto-resume when the user completes login/verification and the page navigates away.
    pub(super) assist_origin_url: Option<String>,
    /// Non-blocking progress tracker (inspired by DeskDive ProgressGuard/RepeatGuard):
    /// appends a gentle `hint` on repeated/stalled actions without ever blocking execution.
    pub(super) last_signature: Option<String>,
    pub(super) repeat_streak: u8,
    pub(super) no_progress_streak: u8,
}

impl Coordination {
    pub(super) fn clear_assist(&mut self) {
        self.assist_origin_url = None;
    }
    pub(super) fn reset_progress(&mut self) {
        self.last_signature = None;
        self.repeat_streak = 0;
        self.no_progress_streak = 0;
    }
    pub(super) fn cancel(&mut self, state: &mut BrowserTask) {
        state.action_id = None;
    }

    /// Observe an action outcome and return an optional non-blocking hint if the agent appears stuck.
    pub(super) fn track_progress(&mut self, signature: Option<String>, result: &Result<Value, String>) -> Option<&'static str> {
        let Ok(data) = result else {
            return None;
        };
        let Some(sig) = signature else {
            // Non-interactive reads / navigation reset streaks.
            self.reset_progress();
            return None;
        };
        if self.last_signature.as_deref() == Some(sig.as_str()) {
            self.repeat_streak = self.repeat_streak.saturating_add(1);
        } else {
            self.last_signature = Some(sig);
            self.repeat_streak = 1;
        }
        let progressed = data["effects"]["outcome"].as_str() == Some("changed")
            || data["effects"]["targetChanged"] == true
            || data["navigated"] == true;
        if progressed {
            self.no_progress_streak = 0;
        } else {
            self.no_progress_streak = self.no_progress_streak.saturating_add(1);
        }
        if self.no_progress_streak >= 3 {
            Some("连续 3 次操作未产生页面变化，建议重新 snapshot、换定位方式或 screenshot 检查是否被遮挡/需要悬停。")
        } else if self.repeat_streak >= 4 {
            Some("已连续多次执行相同动作，建议核对当前页面状态后再决定下一步。")
        } else {
            None
        }
    }
}

impl Task {
    /// Hard user pause: user explicitly clicked "我来操作", only resumes when user clicks Resume.
    pub(super) fn pause(&mut self, reason: &str) {
        self.coordination.clear_assist();
        self.state.paused = true;
        self.state.handoff = Some(reason.chars().take(180).collect());
        self.state.activity = "等待你操作".into();
        self.reset_permit();
    }

    /// Soft Agent handoff (e.g. waiting for user login): records starting URL so page navigation
    /// after login automatically resumes the task without requiring an extra click.
    pub(super) fn request_assist(&mut self, reason: &str) {
        let origin_url = self.state.working_tab
            .and_then(|id| self.state.tabs.iter().find(|p| p.id == id))
            .map(|p| p.url.clone())
            .unwrap_or_default();
        self.coordination.assist_origin_url = Some(origin_url);
        self.state.paused = true;
        self.state.handoff = Some(reason.chars().take(180).collect());
        self.state.activity = "等待协助（完成后自动继续）".into();
        self.reset_permit();
    }

    /// Auto-resume if we were in soft assist and the working tab finished navigating to a different URL.
    pub(super) fn maybe_auto_resume(&mut self, tab: i64, new_url: &str, loading: Option<bool>) {
        if !self.state.paused || self.state.working_tab != Some(tab) {
            return;
        }
        let Some(origin) = self.coordination.assist_origin_url.as_deref() else {
            return;
        };
        if loading == Some(false) && !new_url.is_empty() && new_url != origin {
            self.coordination.clear_assist();
            self.state.paused = false;
            self.state.handoff = None;
            self.state.activity = if self.state.running { "检测到页面已更新，自动继续" } else { "已连接" }.into();
            self.reset_permit();
        }
    }

    pub(super) fn apply(&mut self, command: BrowserControl) -> Result<(), String> {
        match command {
            BrowserControl::Pause => self.pause("网页已交给你，完成后请交还。"),
            BrowserControl::Resume => {
                if !self.state.paused { return Err("当前没有暂停".into()); }
                self.coordination.clear_assist();
                self.coordination.reset_progress();
                self.state.paused = false;
                self.state.handoff = None;
                self.state.activity = if self.state.running { "等待重新观察" } else { "等待下一条消息" }.into();
                self.reset_permit();
            }
            BrowserControl::Target(tab) => {
                if !self.state.tabs.iter().any(|p| p.id == tab) { return Err("标签未授权".into()); }
                self.state.working_tab = Some(tab);
                if !self.state.paused { self.state.activity = "已指定工作页".into(); }
                self.reset_permit();
            }
            BrowserControl::End => unreachable!("service removes task"),
        }
        Ok(())
    }

    pub(super) fn record_source(&mut self, tab: i64) {
        let Some(page) = self.state.tabs.iter().find(|p| p.id == tab) else { return };
        if page.url.is_empty() || self.state.paused { return; }
        let sources = &mut self.state.sources;
        sources.retain(|s| s.url != page.url);
        sources.insert(0, BrowserSource { tab_id: tab, url: page.url.clone(), title: page.title.clone() });
        sources.truncate(20);
    }

    pub(super) fn complete(&mut self, label: &str, result: &Result<Value, String>) {
        let Some(id) = self.state.action_id.take() else { return };
        let outcome = match result {
            Err(_) => "未完成",
            Ok(data) => match data["effects"]["outcome"].as_str() {
                Some("unverified") => "效果未确认",
                Some("changed") => "页面有变化",
                Some("loading") => "加载中",
                _ => "完成",
            },
        };
        self.state.activity = format!("{label} · {outcome}");
        let site = self.state.tabs.iter().find(|p| Some(p.id) == self.state.working_tab)
            .and_then(|p| url::Url::parse(&p.url).ok()).and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
        self.state.steps.insert(0, BrowserStep { id, label: label.into(), outcome: outcome.into(), site });
        self.state.steps.truncate(40);
    }
}

impl BrowserService {
    pub(super) async fn execute(&self, state: BrowserTask, permit: Permit, action: Action, _label: &str) -> Result<Value, String> {
        let desktop = self.desktop.get().ok_or("已断开")?;
        let permit = permit.attempt();
        let call = |a| desktop.execute(state.clone(), a, permit.clone());
        let write = matches!(action,
            Action::Click(_) | Action::DoubleClick(_) | Action::Drag(_, _) | Action::Enter(_) | Action::Fill(_, _)
            | Action::Mouse(MouseAction::Click { .. })
        );
        if write {
            // Prepare target geometry/context snapshot for commit-time staleness check, without blocking autonomous execution.
            let _ = tokio::time::timeout(std::time::Duration::from_secs(6), call(Action::Prepare(Box::new(action.clone()))))
                .await.map_err(|_| "准备目标超时")??;
            permit.check()?;
        }
        tokio::time::timeout(std::time::Duration::from_secs(20), call(action)).await
            .unwrap_or_else(|_| Err("网页操作超时，请先确认页面状态".into()))
    }
}
