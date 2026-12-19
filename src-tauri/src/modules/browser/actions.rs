//! Wait-for conditions, viewport override, annotated screenshots (unified @eN refs), and guarded coordinate mouse actions.
use super::{cdp::Page, pointer::{Point, Visual}, snapshot, *};
use codev_host::agent_host::browser::{MouseAction, WaitCondition};

impl Page {
    /// Bounded, cancellable wait for a page condition (distinct from human `web wait`).
    pub(super) async fn wait_for(&self, cond: &WaitCondition) -> Result<Value, String> {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(cond.timeout_ms);
        let mut checks = 0u32;
        loop {
            self.permit.check()?;
            checks += 1;
            let frame = self.call("Page.getFrameTree", json!({})).await;
            let current_url = frame
                .as_ref()
                .ok()
                .and_then(|f| f["frameTree"]["frame"]["url"].as_str())
                .unwrap_or_default()
                .to_string();

            let url_ok = match &cond.url {
                Some(pattern) => current_url.contains(pattern.as_str()),
                None => true,
            };

            let dom_ok = if cond.text.is_some() || cond.selector.is_some() || cond.role.is_some() {
                match self.context().await {
                    Ok(ctx) => {
                        let res = self.evaluate(ctx, json!({
                            "op": "check_wait",
                            "text": cond.text,
                            "selector": cond.selector,
                            "role": cond.role,
                        })).await;
                        res.ok().and_then(|v| v["matched"].as_bool()).unwrap_or(false)
                    }
                    Err(_) => false,
                }
            } else {
                true
            };

            let present = url_ok && dom_ok;
            let satisfied = if cond.gone { !present } else { present };
            if satisfied {
                return Ok(json!({
                    "satisfied": true,
                    "gone": cond.gone,
                    "checks": checks,
                    "url": current_url,
                }));
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(format!(
                    "WAIT_TIMEOUT: 在 {}ms 内未满足等待条件（gone={}）",
                    cond.timeout_ms, cond.gone
                ));
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    }

    /// Adjust or reset the CDP viewport without distorting the user's workbench layout.
    pub(super) async fn set_viewport(&self, tab_id: i64, size: Option<(u32, u32)>) -> Result<Value, String> {
        match size {
            Some((width, height)) => {
                self.call("Emulation.setDeviceMetricsOverride", json!({
                    "width": width,
                    "height": height,
                    "deviceScaleFactor": 0,
                    "mobile": false,
                })).await?;
                snapshot::viewport_overrides().lock().unwrap_or_else(|e| e.into_inner()).insert(tab_id);
                Ok(json!({"viewport": {"width": width, "height": height}, "override": true}))
            }
            None => {
                let _ = self.call("Emulation.clearDeviceMetricsOverride", json!({})).await;
                snapshot::viewport_overrides().lock().unwrap_or_else(|e| e.into_inner()).remove(&tab_id);
                let metrics = self.call("Page.getLayoutMetrics", json!({})).await.ok();
                Ok(json!({
                    "override": false,
                    "viewport": metrics.map(|m| json!({
                        "width": m["cssVisualViewport"]["clientWidth"],
                        "height": m["cssVisualViewport"]["clientHeight"],
                    }))
                }))
            }
        }
    }

    /// Clear any active CDP viewport override for a tab (e.g., on handoff/pause/end).
    pub(super) fn reset_viewport_sync(view: &tauri::Webview, tab_id: i64) {
        let had = snapshot::viewport_overrides().lock().unwrap_or_else(|e| e.into_inner()).remove(&tab_id);
        if !had {
            return;
        }
        let _ = view.with_webview(|platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let done = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(
                &windows::core::HSTRING::from("Emulation.clearDeviceMetricsOverride"),
                &windows::core::HSTRING::from("{}"),
                &done,
            );
        });
    }

    /// Capture JPEG screenshot, optionally painting numbered badges tied to unified `@eN` refs.
    pub(super) async fn capture_screenshot(&self, tab_id: i64, annotate: bool) -> Result<Value, String> {
        if !annotate {
            let mut image = self.call("Page.captureScreenshot", json!({"format": "jpeg", "quality": 82})).await?;
            return Ok(json!({"jpeg": image["data"].take()}));
        }

        let frame = self.call("Page.getFrameTree", json!({})).await?;
        let url = frame["frameTree"]["frame"]["url"].as_str().ok_or("页面尚未加载")?.to_string();
        safe_url(&url)?;
        let ctx = self.context().await?;

        // Ensure unified snapshot matches current URL & generation.
        let need_refresh = match snapshot::get_snapshot(tab_id) {
            Some(s) => s.url != url || s.generation != self.permit.generation(),
            None => true,
        };
        if need_refresh {
            let _ = self.build_ax_snapshot(tab_id, ctx, &url).await?;
        }
        let snap = snapshot::get_snapshot(tab_id).ok_or("无法生成标注快照")?;

        let mut candidates = Vec::new();
        for ref_id in &snap.order {
            if candidates.len() >= 48 {
                break;
            }
            let Some(entry) = snap.refs.get(ref_id) else { continue };
            let Some(geom) = self.node_geometry(entry.backend_node_id).await else { continue };
            if !geom.in_viewport {
                continue;
            }
            candidates.push(json!({
                "number": candidates.len() + 1,
                "ref": entry.r#ref,
                "role": entry.role,
                "name": entry.display_name,
                "box": {"x": geom.x, "y": geom.y, "width": geom.width, "height": geom.height},
            }));
        }

        // Paint temporary non-overlapping numbered badges (inspired by Opensky numbers.js), capture, then always remove.
        let _ = self.evaluate(ctx, json!({"op": "annotate_show", "items": candidates})).await;
        let capture = self.call("Page.captureScreenshot", json!({"format": "jpeg", "quality": 84})).await;
        let _ = self.evaluate(ctx, json!({"op": "annotate_clear"})).await;

        let mut image = capture?;
        Ok(json!({
            "jpeg": image["data"].take(),
            "viewport": snap.viewport,
            "annotations": candidates,
        }))
    }

    /// Coordinate-based mouse control bound to current CSS viewport with policy/safety guard on click.
    pub(super) async fn mouse_input(&self, ctx: i64, id: &str, mouse: MouseAction, prepare: bool) -> Result<Value, String> {
        let meta = self.evaluate(ctx, json!({"op": "meta"})).await?;
        let vw = meta["viewport"]["width"].as_f64().ok_or("无法读取视口宽度")?;
        let vh = meta["viewport"]["height"].as_f64().ok_or("无法读取视口高度")?;
        let reduced = meta["reduced"].as_bool().unwrap_or(false);

        let check_bounds = |x: f64, y: f64| -> Result<Point, String> {
            if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 || x >= vw || y >= vh {
                return Err(format!("OUT_OF_BOUNDS: 坐标 ({x}, {y}) 超出当前视口 ({vw}x{vh})"));
            }
            Ok(Point { x, y, width: vw, height: vh, reduced })
        };

        match mouse {
            MouseAction::Move { x, y } => {
                if prepare {
                    return Ok(json!({"policy": "allow"}));
                }
                let p = check_bounds(x, y)?;
                let (visible, diag) = self.present_point(p, Visual::Hover, true).await?;
                self.dispatch_mouse_move(p, false).await?;
                let mut res = json!({"dispatched": true, "x": x, "y": y, "pointer": if visible {"displayed"} else if diag.is_some() {"degraded"} else {"background"}});
                if let Some(note) = diag { res["pointerDiagnostic"] = json!(note); }
                Ok(res)
            }
            MouseAction::Wheel { x, y, delta_x, delta_y } => {
                if prepare {
                    return Ok(json!({"policy": "allow"}));
                }
                let p = check_bounds(x.unwrap_or(vw / 2.0), y.unwrap_or(vh / 2.0))?;
                let (visible, diag) = self.present_point(p, Visual::Scroll(if delta_y != 0 { delta_y } else { delta_x }), true).await?;
                self.dispatch_mouse_move(p, false).await?;
                self.call("Input.dispatchMouseEvent", json!({
                    "type": "mouseWheel",
                    "x": p.x,
                    "y": p.y,
                    "deltaX": delta_x,
                    "deltaY": delta_y
                })).await?;
                let mut res = json!({"dispatched": true, "x": p.x, "y": p.y, "deltaX": delta_x, "deltaY": delta_y, "pointer": if visible {"displayed"} else if diag.is_some() {"degraded"} else {"background"}});
                if let Some(note) = diag { res["pointerDiagnostic"] = json!(note); }
                Ok(res)
            }
            MouseAction::Click { x, y, button } => {
                let p = check_bounds(x, y)?;
                if prepare {
                    // Inspect DOM target under (x, y) so coordinates can never bypass secret/review policy.
                    return self.evaluate(ctx, json!({
                        "op": "prepare_point",
                        "x": x,
                        "y": y,
                        "button": button,
                        "action": id
                    })).await;
                }
                // Re-verify the target context hasn't navigated or shifted before committing click.
                self.evaluate(ctx, json!({
                    "op": "verify_point",
                    "x": x,
                    "y": y,
                    "action": id
                })).await?;
                let (visible, diag) = self.present_point(p, Visual::Move, true).await?;
                self.dispatch_mouse_move(p, false).await?;
                if visible { let _ = self.present_point(p, Visual::Pressed, false).await?; }
                let mask = match button.as_str() { "right" => 2, "middle" => 4, _ => 1 };
                self.call("Input.dispatchMouseEvent", json!({
                    "type": "mousePressed", "x": p.x, "y": p.y, "button": button, "buttons": mask, "clickCount": 1
                })).await?;
                self.call("Input.dispatchMouseEvent", json!({
                    "type": "mouseReleased", "x": p.x, "y": p.y, "button": button, "buttons": 0, "clickCount": 1
                })).await?;
                let mut res = json!({"dispatched": true, "x": x, "y": y, "button": button, "pointer": if visible {"displayed"} else if diag.is_some() {"degraded"} else {"background"}});
                if let Some(note) = diag { res["pointerDiagnostic"] = json!(note); }
                Ok(res)
            }
        }
    }
}
