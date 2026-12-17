use super::*;
use crate::agent_host::auth;
use axum::{extract::{ConnectInfo, DefaultBodyLimit, State}, http::{HeaderMap, StatusCode}, routing::post, Json, Router};
use serde_json::json;
use std::{net::SocketAddr, time::Duration};

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new().route(ROUTE, post(lookup)).layer(DefaultBodyLimit::max(16384))
}

async fn lookup(
    State(host): State<Arc<Host>>, ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap, Json(args): Json<Vec<String>>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let denied = || (StatusCode::FORBIDDEN, "当前回合没有浏览器授权".to_string());
    if !peer.ip().is_loopback() { return Err(denied()); }
    let key = headers.get("authorization").and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(denied)?;
    let (id, runtime) = lock(&host.runtimes).iter().find_map(|(id, r)|
        auth::equal(key, &r.references.key).then(|| (id.clone(), r.clone()))
    ).ok_or_else(denied)?;
    let active = || {
        !runtime.closing.load(Ordering::Acquire) && !runtime.cancelled.load(Ordering::Acquire)
            && lock(&host.state).sessions.get(&id).is_some_and(|v|
                v.instance_id.as_ref() == Some(&runtime.instance) && v.state == "working")
    };
    if !active() { return Err(denied()); }
    let result = host.browser.run(&id, &runtime.instance, &args).await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    if !active() { return Err(denied()); }
    Ok(Json(result))
}

fn parse(args: &[&str]) -> Result<(Action, &'static str), String> {
    Ok(match args {
        ["open" | "new", raw] => {
            let url = url::Url::parse(raw).map_err(|_| "需要完整的 http(s) 网址")?;
            if !matches!(url.scheme(), "http" | "https") || url.password().is_some() || !url.username().is_empty() {
                return Err("只允许不含身份信息的 HTTP(S) 网址".into());
            }
            if args[0]=="new" { (Action::New(url.to_string()), "新建标签") }
            else { (Action::Navigate(url.to_string()), "打开网页") }
        }
        ["tabs"] => (Action::Tabs, "查看网页"),
        ["close", id] => (Action::Close(id.parse().map_err(|_| "无效的标签")?), "关闭标签"),
        ["forward"] => (Action::Forward, "前进"),
        ["switch", id] => (Action::Switch(id.parse().map_err(|_| "无效的标签")?), "切换标签"),
        ["snapshot"] => (Action::Snapshot, "读取页面"),
        ["click", target] => (Action::Click(target.to_string()), "点击"),
        ["fill", target, value] => (Action::Fill(target.to_string(), value.to_string()), "输入"),
        ["enter", target] => (Action::Enter(target.to_string()), "按下回车"),
        ["scroll", n] => (Action::Scroll(n.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚动范围 ±2000")?), "滚动"),
        ["screenshot"] => (Action::Screenshot, "截图"),
        ["reload"] => (Action::Reload, "刷新"),
        ["back"] => (Action::Back, "后退"),
        _ => return Err("无效操作，请查看 web help".into()),
    })
}

impl BrowserService {
    // Popup requests from a shared page follow the original click, never an unrelated turn.
    pub fn popup(&self, source: i64) -> Option<(String, String, Permit)> {
        let tasks = lock(&self.tasks);
        let t = tasks.values().find(|t| t.state.active == Some(source) && !t.state.paused)?;
        Some((t.state.session_id.clone(), t.instance.clone()?, t.permit.clone()))
    }
    pub async fn open_popup(&self, source: i64, grant: (String,String,Permit), url: String) -> Result<Value,String> {
        let (id, instance, permit) = grant;
        let gate = lock(&self.tasks).get(&id).ok_or("已断开")?.gate.clone();
        let _guard = gate.lock().await;
        permit.check()?;
        let (action, label) = parse(&["new", &url])?;
        self.act(&id, &instance, permit, action, label, Some(source)).await
    }

    async fn run(&self, id: &str, instance: &str, args: &[String]) -> Result<Value, String> {
        let args = args.iter().map(String::as_str).collect::<Vec<_>>();
        let expired = "浏览器未连接";
        let (state, permit, gate) = {
            let tasks = lock(&self.tasks);
            let t = tasks.get(id).filter(|t| t.instance.as_deref() == Some(instance)).ok_or(expired)?;
            (t.state.clone(), t.permit.clone(), t.gate.clone())
        };
        match args.as_slice() {
            ["tabs"] if state.paused => return Ok(json!({"session":state.id,"paused":true})),
            ["handoff"] => {
                self.control(&state.id, BrowserControl::Pause)?;
                return Ok(json!({"paused":true}));
            }
            ["wait"] => {
                for _ in 0..240 {
                    let paused = lock(&self.tasks).get(id).filter(|t| t.state.id == state.id && t.instance.as_deref()==Some(instance)).ok_or(expired)?.state.paused;
                    if !paused { return Ok(json!({"paused":false})); }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                return Ok(json!({"paused":true}));
            }
            _ => {}
        }
        let _guard = gate.try_lock().map_err(|_| "上一步尚未结束")?;
        permit.check()?;
        let (action, label) = parse(&args)?;
        self.act(id, instance, permit, action, label, None).await
    }

    async fn act(&self,id:&str, instance:&str, permit:Permit, mut action:Action, label:&str, popup:Option<i64>) -> Result<Value,String> {
        let expired = "浏览器已断开";
        let state = {
            let mut tasks = lock(&self.tasks);
            let t = tasks.get_mut(id).filter(|t| t.instance.as_deref() == Some(instance)).ok_or(expired)?;
            permit.check()?;
            if popup.is_some() && t.state.active != popup { return Err("来源标签已变化".into()); }
            if t.state.active.is_none() {
                if let Action::Navigate(url) = action { action = Action::New(url); }
            }
            match &action {
                Action::New(_) if t.state.tabs.len() >= MAX_TABS => return Err("同时最多五个标签，请先关闭不需要的页面".into()),
                Action::New(_) | Action::Tabs => {}
                Action::Switch(tab) | Action::Close(tab) => {
                    let page = t.state.tabs.iter().find(|p| p.id == *tab).ok_or("标签未授权")?;
                    if matches!(action,Action::Close(_)) && page.owner == TabOwner::User {
                        return Err("用户移交的页面只能由用户关闭".into());
                    }
                }
                _ if t.state.active.is_none() => return Err("请先 open 一个网址".into()),
                _ => {}
            }
            t.state.activity = format!("正在{label}");
            t.state.clone()
        };
        self.publish();
        let desktop = self.desktop.get().ok_or(expired)?;
        let result = tokio::time::timeout(Duration::from_secs(20),
            desktop.execute(state.clone(), action.clone(), permit.clone())).await
            .unwrap_or_else(|_| Err("网页操作超时，请先确认页面状态".into()));
        {
            let mut tasks = lock(&self.tasks);
            let t = tasks.get(id).filter(|t| t.state.id == state.id && t.instance.as_deref()==Some(instance)).ok_or(expired)?;
            if !matches!(action, Action::Switch(tab) if t.state.active==Some(tab)) &&
               !matches!(action, Action::Close(tab) if !t.state.tabs.iter().any(|p|p.id==tab)) { permit.check()?; }
            let created = match (&result, &action) {
                (Ok(value),Action::New(url)) => {
                    let tab = value["tabId"].as_i64().ok_or("无法创建标签")?;
                    if tasks.values().any(|t| t.state.tabs.iter().any(|p|p.id==tab)) { return Err("标签已占用".into()); }
                    Some(BrowserTab {id:tab, owner:TabOwner::Agent, url:value["url"].as_str().unwrap_or(url).into(),
                        title:value["title"].as_str().unwrap_or_default().into(), loading:value["loading"]==true})
                }
                _ => None,
            };
            let t = tasks.get_mut(id).ok_or(expired)?;
            if let Some(page) = created {
                t.state.active = Some(page.id);
                t.state.tabs.push(page);
            }
            if let Ok(data) = &result {
                match action {
                    Action::Switch(tab) if t.state.tabs.iter().any(|p|p.id==tab) => t.state.active = Some(tab),
                    Action::Close(tab) => t.detach(tab),
                    Action::Tabs => {
                        for item in data["tabs"].as_array().into_iter().flatten() {
                            if let Some(page) = t.state.tabs.iter_mut().find(|p|item["id"]==p.id) {
                                if let Some(title)=item["title"].as_str() {page.title=title.into();}
                                if let Some(url)=item["url"].as_str() {page.url=url.into();}
                            }
                        }
                    }
                    _ => {}
                }
            }
            if !t.state.paused { t.state.activity = format!("{label}{}", if result.is_ok() { "完成" } else { "失败" }); }
        }
        self.publish();
        result
    }
}
