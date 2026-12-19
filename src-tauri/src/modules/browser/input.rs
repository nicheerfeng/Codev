//! All pointing actions share the native presentation path and the same CDP input guard.
use super::{cdp::Page, pointer::{self, Point, Visual}, *};

const MOUSE: &str = "Input.dispatchMouseEvent";

// A cancelled future must not leave a mouse button down. Never synthesize another press.
struct HeldButton<'a> {
    page: &'a Page,
    armed: bool,
}

impl Drop for HeldButton<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.page.cancel_press();
        }
    }
}

impl Page {
    pub(super) async fn present_point(&self, point: Point, visual: Visual, glide: bool) -> Result<(bool, Option<String>), String> {
        let draw = pointer::show(&self.view, &self.permit, point, visual, glide);
        let result = tokio::time::timeout(Duration::from_millis(750), draw).await;
        self.permit.check()?;
        match result {
            Ok(Ok(visible)) => Ok((visible, None)),
            Ok(Err(error)) => {
                pointer::hide(&self.view);
                log::warn!("WebView2 pointer degraded: {error}");
                Ok((false, Some(format!("degraded: {error}"))))
            }
            Err(_) => {
                pointer::hide(&self.view);
                log::warn!("WebView2 pointer timed out");
                Ok((false, Some("degraded: timeout".into())))
            }
        }
    }

    pub(super) async fn dispatch_mouse_move(&self, p: Point, held: bool) -> Result<(), String> {
        self.call(MOUSE, json!({"type":"mouseMoved", "x":p.x, "y":p.y,
            "button":if held {"left"} else {"none"}, "buttons":u8::from(held)})).await?;
        Ok(())
    }

    async fn press(&self, p: Point, count: u8, end: Option<Point>, visible: bool) -> Result<(), String> {
        let mut button = HeldButton { page: self, armed: true };
        self.call(MOUSE, json!({"type":"mousePressed", "x":p.x, "y":p.y, "button":"left",
            "buttons":1, "clickCount":count})).await?;
        if let Some(end) = end {
            for step in 1..=12 {
                let point = p.between(end, f64::from(step) / 12.0);
                if visible { let _ = self.present_point(point, Visual::Pressed, false).await?; }
                self.dispatch_mouse_move(point, true).await?;
                tokio::time::sleep(Duration::from_millis(16)).await;
            }
        }
        let up = end.unwrap_or(p);
        self.call(MOUSE, json!({"type":"mouseReleased", "x":up.x, "y":up.y,
            "button":"left", "buttons":0, "clickCount":count})).await?;
        button.armed = false;
        Ok(())
    }

    pub(super) async fn input(&self, tab_id: i64, ctx: i64, id: &str, action: Action, prepare: bool) -> Result<Value, String> {
        if let Action::Mouse(mouse) = action {
            return self.mouse_input(ctx, id, mouse, prepare).await;
        }
        if let Action::Key(chord) = action {
            if prepare {
                return Ok(json!({"policy": "allow"}));
            }
            for kind in ["keyDown", "keyUp"] {
                let mut payload = json!({
                    "type": kind,
                    "key": chord.key,
                    "windowsVirtualKeyCode": chord.vk,
                    "nativeVirtualKeyCode": chord.vk,
                    "modifiers": chord.modifiers,
                });
                if !chord.code.is_empty() {
                    payload["code"] = json!(chord.code);
                }
                if kind == "keyDown" && !chord.text.is_empty() {
                    payload["text"] = json!(chord.text);
                    payload["unmodifiedText"] = json!(chord.text);
                }
                self.call("Input.dispatchKeyEvent", payload).await?;
            }
            return Ok(json!({"dispatched": true, "key": chord.raw}));
        }
        let (op, target) = match &action {
            Action::Click(t) => ("click", t.as_str()),
            Action::DoubleClick(t) => ("dblclick", t.as_str()),
            Action::Drag(t, _) => ("drag", t.as_str()),
            Action::Hover(t) => ("hover", t.as_str()),
            Action::Fill(t, _) => ("fill", t.as_str()),
            Action::Enter(t) => ("enter", t.as_str()),
            Action::Scroll(_) => ("scroll", ""),
            _ => return Err("无效网页操作".into()),
        };
        if !target.is_empty() {
            let _ = self.bind_ref_in_context(tab_id, ctx, target).await?;
        }
        let to = match &action {
            Action::Drag(_, to) => {
                let _ = self.bind_ref_in_context(tab_id, ctx, to).await?;
                Some(to)
            }
            _ => None,
        };
        let request = |phase: &str| json!({"op":op,"target":target,"to":to,"action":id,"phase":phase});
        if prepare { return self.evaluate(ctx, request("prepare")).await; }
        let point: Point = serde_json::from_value(self.evaluate(ctx, request("point")).await?)
            .map_err(|_| "目标坐标无效")?;
        let initial_visual = match action {
            Action::Hover(_) => Visual::Hover,
            Action::Scroll(delta) => Visual::Scroll(delta),
            _ => Visual::Move,
        };
        let (visible, diag) = self.present_point(point, initial_visual, true).await?;
        self.dispatch_mouse_move(point, false).await?;
        let mut result = json!({
            "dispatched": true,
            "pointer": if visible { "displayed" } else if diag.is_some() { "degraded" } else { "background" }
        });
        if let Some(note) = diag { result["pointerDiagnostic"] = json!(note); }
        match action {
            Action::Hover(_) => return Ok(result),
            Action::Scroll(delta) => {
                self.call(MOUSE, json!({"type":"mouseWheel","x":point.x,"y":point.y,"deltaX":0,"deltaY":delta})).await?;
                return Ok(result);
            }
            _ => {}
        }
        // Real hover can replace the target or open a menu. Geometry must be checked after it.
        let commit = self.evaluate(ctx, request("commit")).await?;
        match &action {
            Action::Click(_) | Action::DoubleClick(_) | Action::Drag(_, _) => {
                let end: Option<Point> = serde_json::from_value(commit["end"].clone()).map_err(|_| "拖动终点无效")?;
                if visible { let _ = self.present_point(point, Visual::Pressed, false).await?; }
                self.press(point, 1, end, visible).await?;
                if matches!(action, Action::DoubleClick(_)) {
                    self.evaluate(ctx, request("commit")).await?;
                    self.press(point, 2, None, visible).await?;
                }
                if visible && end.is_some() {
                    let _ = self.present_point(end.unwrap_or(point), Visual::Move, false).await?;
                }
            }
            Action::Fill(_, text) => { self.call("Input.insertText", json!({"text":text})).await?; }
            Action::Enter(_) => {
                for kind in ["keyDown", "keyUp"] {
                    self.call("Input.dispatchKeyEvent", json!({"type":kind,"key":"Enter","code":"Enter",
                        "windowsVirtualKeyCode":13,"text":if kind=="keyDown" {"\r"} else {""}})).await?;
                }
            }
            _ => unreachable!(),
        }
        Ok(result)
    }
}
