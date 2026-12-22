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
    let allow_subagent_browser = host.orchestration_settings().allow_subagent_browser;
    let active = || {
        !runtime.closing.load(Ordering::Acquire) && !runtime.cancelled.load(Ordering::Acquire)
            && lock(&host.state).sessions.get(&id).is_some_and(|v|
                (allow_subagent_browser || v.binding.subagent.is_none())
                    && v.instance_id.as_ref() == Some(&runtime.instance)
                    && v.state == "working")
    };
    if !active() { return Err(denied()); }
    let result = host.browser.run(&id, &runtime.instance, &args).await
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    if !active() { return Err(denied()); }
    Ok(Json(result))
}

fn parse_key_chord(raw: &str) -> Result<KeyChord, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("按键参数无效".into());
    }
    let normalized = if trimmed == "\x08" { "Backspace" } else { trimmed };
    let parts: Vec<&str> = normalized.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return Err("按键参数无效".into());
    }
    let mut modifiers: u8 = 0;
    let main_raw = *parts.last().unwrap();
    for &m in &parts[..parts.len() - 1] {
        match m.to_ascii_lowercase().as_str() {
            "alt" | "option" => modifiers |= 1,
            "ctrl" | "control" | "primary" => modifiers |= 2,
            "meta" | "cmd" | "command" | "win" | "super" => modifiers |= 4,
            "shift" => modifiers |= 8,
            _ => return Err(format!("不支持的修饰键：{m}")),
        }
    }
    let (key, code, vk, text) = match main_raw.to_ascii_lowercase().as_str() {
        "enter" | "return" => ("Enter".into(), "Enter".into(), 13u16, "\r".into()),
        "esc" | "escape" => ("Escape".into(), "Escape".into(), 27, String::new()),
        "tab" => ("Tab".into(), "Tab".into(), 9, String::new()),
        "backspace" | "bs" => ("Backspace".into(), "Backspace".into(), 8, String::new()),
        "delete" | "del" => ("Delete".into(), "Delete".into(), 46, String::new()),
        "space" => (" ".into(), "Space".into(), 32, " ".into()),
        "arrowup" | "up" => ("ArrowUp".into(), "ArrowUp".into(), 38, String::new()),
        "arrowdown" | "down" => ("ArrowDown".into(), "ArrowDown".into(), 40, String::new()),
        "arrowleft" | "left" => ("ArrowLeft".into(), "ArrowLeft".into(), 37, String::new()),
        "arrowright" | "right" => ("ArrowRight".into(), "ArrowRight".into(), 39, String::new()),
        "home" => ("Home".into(), "Home".into(), 36, String::new()),
        "end" => ("End".into(), "End".into(), 35, String::new()),
        "pageup" | "pgup" => ("PageUp".into(), "PageUp".into(), 33, String::new()),
        "pagedown" | "pgdn" => ("PageDown".into(), "PageDown".into(), 34, String::new()),
        s if s.starts_with('f') && s[1..].parse::<u8>().is_ok_and(|n| (1..=12).contains(&n)) => {
            let n: u8 = s[1..].parse().unwrap();
            let name = format!("F{n}");
            (name.clone(), name, 111 + u16::from(n), String::new())
        }
        _ => {
            let mut chars = main_raw.chars();
            let Some(ch) = chars.next() else { return Err("按键参数无效".into()); };
            if chars.next().is_some() || !ch.is_ascii() || ch.is_ascii_control() {
                return Err(format!("不支持的按键：{main_raw}"));
            }
            let (code, vk) = if ch.is_ascii_alphabetic() {
                let up = ch.to_ascii_uppercase();
                (format!("Key{up}"), up as u16)
            } else if ch.is_ascii_digit() {
                (format!("Digit{ch}"), ch as u16)
            } else {
                (String::new(), ch.to_ascii_uppercase() as u16)
            };
            let text = if (modifiers & (1 | 2 | 4)) == 0 { ch.to_string() } else { String::new() };
            (ch.to_string(), code, vk, text)
        }
    };
    Ok(KeyChord { raw: normalized.to_string(), key, code, vk, text, modifiers })
}

fn action_signature(action: &Action) -> Option<String> {
    match action {
        Action::Click(t) => Some(format!("click:{t}")),
        Action::DoubleClick(t) => Some(format!("dblclick:{t}")),
        Action::Hover(t) => Some(format!("hover:{t}")),
        Action::Drag(a, b) => Some(format!("drag:{a}->{b}")),
        Action::Fill(t, _) => Some(format!("fill:{t}")),
        Action::Enter(t) => Some(format!("enter:{t}")),
        Action::Key(k) => Some(format!("key:{}", k.raw)),
        Action::Scroll(n) => Some(format!("scroll:{n}")),
        Action::Mouse(MouseAction::Click { x, y, button }) => {
            Some(format!("mclick:{button}:{}:{}", (x / 10.0).round() as i64, (y / 10.0).round() as i64))
        }
        Action::Mouse(MouseAction::Wheel { delta_x, delta_y, .. }) => Some(format!("mwheel:{delta_x}:{delta_y}")),
        _ => None,
    }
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
        ["find", rest @ ..] => {
            let mut text: Option<String> = None;
            let mut role: Option<String> = None;
            let mut selector: Option<String> = None;
            let mut i = 0;
            while i < rest.len() {
                match rest[i] {
                    "--role" => {
                        let v = rest.get(i + 1).ok_or("缺少 --role 参数")?.trim();
                        if v.is_empty() || v.len() > 40 { return Err("无效角色名".into()); }
                        role = Some(v.to_ascii_lowercase());
                        i += 2;
                    }
                    "--selector" => {
                        let v = rest.get(i + 1).ok_or("缺少 --selector 参数")?.trim();
                        if v.is_empty() || v.chars().count() > 240 { return Err("选择器需为 1–240 个字符".into()); }
                        selector = Some(v.to_string());
                        i += 2;
                    }
                    v if !v.starts_with("--") && text.is_none() => {
                        let v = v.trim();
                        if v.is_empty() || v.chars().count() > 100 { return Err("查找文字需为 1–100 个字符".into()); }
                        text = Some(v.to_string());
                        i += 1;
                    }
                    _ => return Err("无效 find 参数，支持 web find \"文字\" [--role R] [--selector CSS]".into()),
                }
            }
            if text.is_none() && selector.is_none() && role.is_none() {
                return Err("请提供查找文字、--role 或 --selector".into());
            }
            (Action::Find(FindQuery { text, role, selector }), "查找控件")
        }
        ["wait-for", rest @ ..] => {
            let mut cond = WaitCondition { text: None, selector: None, role: None, url: None, gone: false, timeout_ms: 8000 };
            let mut i = 0;
            while i < rest.len() {
                match rest[i] {
                    "--text" => {
                        let v = rest.get(i + 1).ok_or("缺少 --text 参数")?.trim();
                        if v.is_empty() || v.chars().count() > 120 { return Err("等待文字需为 1–120 个字符".into()); }
                        cond.text = Some(v.to_string());
                        i += 2;
                    }
                    "--selector" => {
                        let v = rest.get(i + 1).ok_or("缺少 --selector 参数")?.trim();
                        if v.is_empty() || v.chars().count() > 240 { return Err("选择器需为 1–240 个字符".into()); }
                        cond.selector = Some(v.to_string());
                        i += 2;
                    }
                    "--role" => {
                        let v = rest.get(i + 1).ok_or("缺少 --role 参数")?.trim();
                        if v.is_empty() || v.len() > 40 { return Err("无效角色名".into()); }
                        cond.role = Some(v.to_ascii_lowercase());
                        i += 2;
                    }
                    "--url" => {
                        let v = rest.get(i + 1).ok_or("缺少 --url 参数")?.trim();
                        if v.is_empty() || v.chars().count() > 240 { return Err("网址匹配需为 1–240 个字符".into()); }
                        cond.url = Some(v.to_string());
                        i += 2;
                    }
                    "--gone" => { cond.gone = true; i += 1; }
                    "--timeout" => {
                        let raw = rest.get(i + 1).ok_or("缺少 --timeout 参数")?;
                        let ms = raw.parse::<u64>().map_err(|_| "超时需为 200–15000 毫秒")?;
                        if !(200..=15_000).contains(&ms) { return Err("超时需为 200–15000 毫秒".into()); }
                        cond.timeout_ms = ms;
                        i += 2;
                    }
                    _ => return Err("无效 wait-for 参数，支持 --text/--selector/--role/--url [--gone] [--timeout ms]".into()),
                }
            }
            if cond.text.is_none() && cond.selector.is_none() && cond.role.is_none() && cond.url.is_none() {
                return Err("请至少指定 --text、--selector、--role 或 --url 之一".into());
            }
            (Action::WaitFor(cond), "等待页面条件")
        }
        ["reveal", target] => (Action::Reveal(target.to_string()), "滚动到目标"),
        ["delta"] => (Action::Delta, "读取变化"),
        ["inspect", target] => (Action::Inspect(target.to_string()), "查看局部"),
        ["snapshot"] => (Action::Snapshot, "读取页面"),
        ["click", target] => (Action::Click(target.to_string()), "点击"),
        ["dblclick", target] => (Action::DoubleClick(target.to_string()), "双击"),
        ["hover", target] => (Action::Hover(target.to_string()), "悬停"),
        ["drag", from, to] => (Action::Drag(from.to_string(), to.to_string()), "拖动"),
        ["fill", target, value] => (Action::Fill(target.to_string(), value.to_string()), "输入"),
        ["enter", target] => (Action::Enter(target.to_string()), "按下回车"),
        ["key", chord] => (Action::Key(parse_key_chord(chord)?), "按键"),
        ["scroll", n] => (Action::Scroll(n.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚动范围 ±2000")?), "滚动"),
        ["screenshot"] => (Action::Screenshot { annotate: false }, "截图"),
        ["screenshot", "--annotate"] => (Action::Screenshot { annotate: true }, "标注截图"),
        ["viewport", "--reset"] => (Action::Viewport(None), "恢复视口"),
        ["viewport", w, h] => {
            let w = w.parse::<u32>().ok().filter(|v| (320..=2560).contains(v)).ok_or("视口宽度范围 320–2560")?;
            let h = h.parse::<u32>().ok().filter(|v| (320..=2000).contains(v)).ok_or("视口高度范围 320–2000")?;
            (Action::Viewport(Some((w, h))), "调整视口")
        }
        ["mouse", "move", x, y] => {
            let x = x.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 X 坐标")?;
            let y = y.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 Y 坐标")?;
            (Action::Mouse(MouseAction::Move { x, y }), "移动指针")
        }
        ["mouse", "click", x, y] | ["mouse", "click", x, y, "--button", _] => {
            let x = x.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 X 坐标")?;
            let y = y.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 Y 坐标")?;
            let button = args.get(5).copied().unwrap_or("left").to_ascii_lowercase();
            if !matches!(button.as_str(), "left" | "right" | "middle") { return Err("按键仅支持 left/right/middle".into()); }
            (Action::Mouse(MouseAction::Click { x, y, button }), "坐标点击")
        }
        ["mouse", "wheel", dx, dy] => {
            let delta_x = dx.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚轮范围 ±2000")?;
            let delta_y = dy.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚轮范围 ±2000")?;
            (Action::Mouse(MouseAction::Wheel { x: None, y: None, delta_x, delta_y }), "滚轮")
        }
        ["mouse", "wheel", x, y, dx, dy] => {
            let x = x.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 X 坐标")?;
            let y = y.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).ok_or("无效 Y 坐标")?;
            let delta_x = dx.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚轮范围 ±2000")?;
            let delta_y = dy.parse::<i32>().ok().filter(|i| (-2000..=2000).contains(i)).ok_or("滚轮范围 ±2000")?;
            (Action::Mouse(MouseAction::Wheel { x: Some(x), y: Some(y), delta_x, delta_y }), "滚轮")
        }
        ["reload"] => (Action::Reload, "刷新"),
        ["back"] => (Action::Back, "后退"),
        _ => return Err("无效操作，请查看 web help".into()),
    })
}

impl BrowserService {
    // Popup requests from a shared page follow the original click, never an unrelated turn.
    pub fn popup(&self, source: i64) -> Option<(String, String, Permit)> {
        let tasks = lock(&self.tasks);
        let t = tasks.values().find(|t| t.state.working_tab == Some(source) && !t.state.paused)?;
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
            ["handoff", ..] => {
                let reason = args[1..].join(" ");
                {
                    let mut tasks = lock(&self.tasks);
                    permit.check()?;
                    tasks.get_mut(id).ok_or(expired)?.request_assist(if reason.is_empty() { "请完成网页登录，完成后将自动继续" } else { &reason });
                }
                self.publish();
                return Ok(json!({"paused":true,"autoResume":true}));
            }
            ["wait"] => {
                for _ in 0..480 {
                    let paused = lock(&self.tasks).get(id).filter(|t| t.state.id == state.id && t.instance.as_deref()==Some(instance)).ok_or(expired)?.state.paused;
                    if !paused { return Ok(json!({"paused":false})); }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                return Ok(json!({"paused":true}));
            }
            ["batch", raw_steps] => {
                let steps: Vec<Vec<String>> = serde_json::from_str(raw_steps)
                    .map_err(|_| "batch 需要 JSON 二维数组，例如 [[\"fill\",\"@e1\",\"abc\"],[\"click\",\"@e2\"]]")?;
                if steps.is_empty() || steps.len() > 5 {
                    return Err("batch 仅支持 1–5 个连续动作".into());
                }
                let _guard = gate.try_lock().map_err(|_| "上一步尚未结束")?;
                let mut parsed = Vec::with_capacity(steps.len());
                for step in &steps {
                    let refs: Vec<&str> = step.iter().map(String::as_str).collect();
                    let (act, label) = parse(&refs)?;
                    let allowed = matches!(act,
                        Action::Click(_) | Action::DoubleClick(_) | Action::Hover(_) | Action::Drag(_, _)
                        | Action::Fill(_, _) | Action::Enter(_) | Action::Key(_) | Action::Scroll(_)
                        | Action::Reveal(_) | Action::WaitFor(_) | Action::Mouse(_)
                    );
                    if !allowed {
                        return Err("batch 仅支持交互、滚动、按键、定位与等待动作".into());
                    }
                    parsed.push((act, label));
                }
                let planned = parsed.len();
                let mut results = Vec::with_capacity(planned);
                for (idx, (act, label)) in parsed.into_iter().enumerate() {
                    let live_permit = lock(&self.tasks)
                        .get(id)
                        .filter(|t| t.state.id == state.id && t.instance.as_deref() == Some(instance))
                        .ok_or(expired)?
                        .permit
                        .clone();
                    live_permit.check()?;
                    match self.act(id, instance, live_permit, act, label, None).await {
                        Ok(val) => results.push(val),
                        Err(err) => {
                            return Ok(json!({
                                "status": "aborted",
                                "plannedSteps": planned,
                                "completedSteps": idx,
                                "failedStep": idx + 1,
                                "error": err,
                                "results": results,
                            }));
                        }
                    }
                }
                return Ok(json!({
                    "status": "completed",
                    "plannedSteps": planned,
                    "completedSteps": planned,
                    "results": results,
                }));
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
            if popup.is_some() && t.state.working_tab != popup { return Err("来源标签已变化".into()); }
            if t.state.working_tab.is_none() {
                if let Action::Navigate(url) = action { action = Action::New(url); }
            }
            match &action {
                Action::New(_) if t.state.tabs.len() >= MAX_TABS => return Err("同时最多五个标签，请先关闭不需要的页面".into()),
                Action::New(_) | Action::Tabs => {}
                Action::Switch(tab) | Action::Close(tab) => {
                    t.state.tabs.iter().find(|p| p.id == *tab).ok_or("标签未授权")?;
                }
                _ if t.state.working_tab.is_none() => return Err("请先 open 一个网址".into()),
                _ => {}
            }
            t.state.action_id = Some(new_id());
            t.state.activity = format!("正在{label}");
            t.state.clone()
        };
        self.publish();
        let sig = action_signature(&action);
        let mut result = self.execute(state.clone(), permit.clone(), action.clone(), label).await;
        let mut hint: Option<&'static str> = None;
        {
            let mut tasks = lock(&self.tasks);
            let t = tasks.get(id).filter(|t| t.state.id == state.id && t.instance.as_deref()==Some(instance)).ok_or(expired)?;
            if !matches!(action, Action::Close(tab) if !t.state.tabs.iter().any(|p|p.id==tab)) { permit.check()?; }
            let created = match (&result, &action) {
                (Ok(value),Action::New(url)) => {
                    let tab = value["tabId"].as_i64().ok_or("无法创建标签")?;
                    if tasks.values().any(|t| t.state.tabs.iter().any(|p|p.id==tab)) { return Err("标签已占用".into()); }
                    Some(BrowserTab {id:tab, owner:TabOwner::Agent, url:collaboration::source_url(value["url"].as_str().unwrap_or(url)),
                        title:value["title"].as_str().unwrap_or_default().into(), loading:value["loading"]==true})
                }
                _ => None,
            };
            let t = tasks.get_mut(id).ok_or(expired)?;
            if let Some(page) = created {
                t.state.working_tab = Some(page.id);
                t.state.tabs.push(page);
            }
            if let Ok(data) = &result {
                match action {
                    Action::Switch(tab) if t.state.tabs.iter().any(|p|p.id==tab) => t.state.working_tab = Some(tab),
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
            if !t.state.paused {
                hint = t.coordination.track_progress(sig, &result);
                if let Some(tab) = t.state.working_tab { t.record_source(tab); }
                t.complete(label, &result);
            }
        }
        if let (Some(h), Ok(Value::Object(map))) = (hint, &mut result) {
            map.insert("hint".into(), json!(h));
        }
        self.publish();
        result
    }
}
