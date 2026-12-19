//! CDP Accessibility Tree + DOM fallback (including same-origin iframes and cross-origin iframe bounds)
//! merged into a single backendDOMNodeId-deduplicated index.
use super::{ax::{self, AxNode, WalkEntry}, cdp::Page, *};
use codev_host::agent_host::browser::FindQuery;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Clone, Debug)]
pub(super) struct RefEntry {
    pub r#ref: String,
    pub backend_node_id: i64,
    pub role: String,
    pub name: String,
    pub display_name: String,
    pub nth: Option<usize>,
    pub state: Option<String>,
    pub source: &'static str,
}

#[derive(Clone, Debug)]
pub(super) struct TabSnapshot {
    pub url: String,
    pub generation: String,
    pub refs: HashMap<String, RefEntry>,
    pub order: Vec<String>,
    pub viewport: Value,
}

static SNAPSHOTS: OnceLock<Mutex<HashMap<i64, TabSnapshot>>> = OnceLock::new();
static VIEWPORT_OVERRIDES: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();

fn snapshots() -> &'static Mutex<HashMap<i64, TabSnapshot>> {
    SNAPSHOTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn viewport_overrides() -> &'static Mutex<HashSet<i64>> {
    VIEWPORT_OVERRIDES.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(super) fn get_snapshot(tab_id: i64) -> Option<TabSnapshot> {
    snapshots().lock().unwrap_or_else(|e| e.into_inner()).get(&tab_id).cloned()
}

pub(super) fn clear_tab(tab_id: i64) {
    snapshots().lock().unwrap_or_else(|e| e.into_inner()).remove(&tab_id);
    viewport_overrides().lock().unwrap_or_else(|e| e.into_inner()).remove(&tab_id);
}

const DOM_FALLBACK_EXPR: &str = r#"(() => {
  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const labelOf = el => clean(
    el.getAttribute('aria-label')
    || el.getAttribute('placeholder')
    || el.labels?.[0]?.innerText
    || el.getAttribute('title')
    || el.getAttribute('alt')
    || el.querySelector?.('svg[aria-label]')?.getAttribute('aria-label')
    || el.querySelector?.('img[alt]')?.getAttribute('alt')
    || el.innerText
    || el.textContent
    || el.name
  );
  const roleOf = (el, fallback) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const tag = el.localName;
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    return fallback;
  };
  const seen = new Set();
  const items = [];
  const nodes = [];
  const iframes = [];
  const collectDoc = (doc, frameDepth) => {
    if (!doc || frameDepth > 2) return;
    const win = doc.defaultView || window;
    const push = (el, kind) => {
      if (items.length >= 110 || seen.has(el) || !el.isConnected) return;
      if (el.matches(':disabled,[aria-disabled=true],[inert]') || (el.localName === 'input' && el.type === 'hidden')) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      if (el.checkVisibility && !el.checkVisibility({checkVisibilityCSS:true, checkOpacity:true})) return;
      const label = labelOf(el);
      const isForm = el.localName === 'input' || el.localName === 'textarea' || el.localName === 'select';
      if (!isForm && !label && !el.querySelector('svg,img,i')) return;
      if (!isForm && nodes.some(parent => parent.ownerDocument === doc && parent.contains(el) && labelOf(parent) === label)) return;
      seen.add(el);
      nodes.push(el);
      items.push({ role: roleOf(el, kind), name: label || (isForm ? '(输入框)' : '(图标控件)'), inFrame: frameDepth > 0 });
    };
    doc.querySelectorAll('input,textarea,select,button,a[href],summary,[role=button],[role=link],[role=textbox],[role=combobox],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=switch]').forEach(el => push(el, 'button'));
    doc.querySelectorAll('a:not([href]),[onclick],[tabindex="0"],[contenteditable="true"]').forEach(el => push(el, 'clickable'));
    doc.querySelectorAll('div,span,li,label,td,img,svg').forEach(el => {
      if (items.length >= 110) return;
      if (el.closest('a[href],button,input,textarea,select,[role=button],[role=link]')) return;
      try { if (win.getComputedStyle(el).cursor === 'pointer') push(el, 'clickable'); } catch {}
    });
    for (const frame of doc.querySelectorAll('iframe')) {
      const r = frame.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      if (frame.checkVisibility && !frame.checkVisibility({checkVisibilityCSS:true, checkOpacity:true})) continue;
      let sameOrigin = false;
      try {
        if (frame.contentDocument && frame.contentDocument.documentElement) {
          sameOrigin = true;
          collectDoc(frame.contentDocument, frameDepth + 1);
        }
      } catch {}
      if (!sameOrigin && iframes.length < 12) {
        let host = '';
        try { host = new URL(frame.src || '', location.href).host; } catch {}
        iframes.push({
          title: clean(frame.title || frame.getAttribute('aria-label') || frame.name || host || 'iframe'),
          src: host || clean(frame.src || '', 80),
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
          crossOrigin: true
        });
      }
    }
  };
  collectDoc(document, 0);
  globalThis.__codevFallback = nodes;
  return { items, iframes };
})()"#;

impl Page {
    pub(super) async fn build_ax_snapshot(&self, tab_id: i64, ctx: i64, url: &str) -> Result<Value, String> {
        let _ = self.call("DOM.enable", json!({})).await;
        let _ = self.call("Accessibility.enable", json!({})).await;
        let ax_raw = self.call("Accessibility.getFullAXTree", json!({})).await?;
        let ax_nodes: Vec<AxNode> = serde_json::from_value(ax_raw["nodes"].clone()).unwrap_or_default();

        let mut entries = Vec::new();
        ax::walk_ax(&ax_nodes, &mut entries);

        let existing_ids: HashSet<i64> = entries
            .iter()
            .filter(|e| e.interactive && e.backend_node_id > 0)
            .map(|e| e.backend_node_id)
            .collect();

        let mut iframes: Vec<Value> = Vec::new();
        // Supplement with DOM controls (including same-origin iframes) deduplicated by backendDOMNodeId.
        if let Ok(fallback) = self.call("Runtime.evaluate", json!({
            "contextId": ctx,
            "expression": DOM_FALLBACK_EXPR,
            "returnByValue": true
        })).await {
            if let Some(list) = fallback["result"]["value"]["iframes"].as_array() {
                iframes = list.clone();
            }
            if let Some(items) = fallback["result"]["value"]["items"].as_array() {
                for (idx, item) in items.iter().enumerate() {
                    let obj = self.call("Runtime.evaluate", json!({
                        "contextId": ctx,
                        "expression": format!("globalThis.__codevFallback[{idx}]")
                    })).await;
                    let Some(object_id) = obj.ok().and_then(|v| v["result"]["objectId"].as_str().map(str::to_owned)) else {
                        continue;
                    };
                    let desc = self.call("DOM.describeNode", json!({"objectId": object_id})).await;
                    let _ = self.call("Runtime.releaseObject", json!({"objectId": object_id})).await;
                    let Some(backend_id) = desc.ok().and_then(|v| v["node"]["backendNodeId"].as_i64()) else {
                        continue;
                    };
                    if existing_ids.contains(&backend_id) {
                        continue;
                    }
                    entries.push(WalkEntry {
                        backend_node_id: backend_id,
                        role: item["role"].as_str().unwrap_or("clickable").to_string(),
                        name: item["name"].as_str().unwrap_or("(图标控件)").to_string(),
                        state: None,
                        depth: if item["inFrame"] == true { 1 } else { 0 },
                        interactive: true,
                        source: if item["inFrame"] == true { "iframe" } else { "dom" },
                    });
                }
            }
            let _ = self.call("Runtime.evaluate", json!({
                "contextId": ctx,
                "expression": "delete globalThis.__codevFallback",
                "returnByValue": true
            })).await;
        }

        // Build unified @eN refs + ordinal suffixes for duplicates.
        let mut counts: HashMap<String, usize> = HashMap::new();
        let mut refs: HashMap<String, RefEntry> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        let mut lines: Vec<String> = Vec::new();
        let mut controls: Vec<Value> = Vec::new();
        let mut seq = 0usize;

        for entry in entries {
            let indent = "  ".repeat(entry.depth);
            if entry.interactive && entry.backend_node_id > 0 {
                seq += 1;
                let ref_id = format!("@e{seq}");
                let key = format!("{}:{}", entry.role, entry.name);
                let occ = counts.entry(key).and_modify(|c| *c += 1).or_insert(1);
                let nth = if *occ > 1 { Some(*occ) } else { None };
                let display_name = match nth {
                    Some(n) => format!("{} ({})", entry.name, ax::ordinal(n)),
                    None => entry.name.clone(),
                };
                let state_suffix = entry.state.as_deref().map(|s| format!(" [{s}]")).unwrap_or_default();
                lines.push(format!("{indent}[{ref_id}] {} \"{}\"{state_suffix}", entry.role, display_name));
                controls.push(json!({
                    "ref": ref_id,
                    "role": entry.role,
                    "name": display_name,
                    "state": entry.state,
                    "source": entry.source,
                }));
                refs.insert(ref_id.clone(), RefEntry {
                    r#ref: ref_id.clone(),
                    backend_node_id: entry.backend_node_id,
                    role: entry.role,
                    name: entry.name,
                    display_name,
                    nth,
                    state: entry.state,
                    source: entry.source,
                });
                order.push(ref_id);
            } else {
                lines.push(format!("{indent}{} \"{}\"", entry.role, entry.name));
            }
        }

        // Surface cross-origin iframe bounds so the Agent can inspect visually or target by coordinates.
        for f in &iframes {
            let title = f["title"].as_str().unwrap_or("iframe");
            let x = f["x"].as_i64().unwrap_or(0);
            let y = f["y"].as_i64().unwrap_or(0);
            let w = f["width"].as_i64().unwrap_or(0);
            let h = f["height"].as_i64().unwrap_or(0);
            lines.push(format!("iframe [cross-origin] \"{title}\" (x={x}, y={y}, {w}x{h})"));
        }

        let meta = self.evaluate(ctx, json!({"op": "meta"})).await.unwrap_or_else(|_| json!({}));
        let tree = lines.join("\n");
        let snapshot_state = TabSnapshot {
            url: url.to_string(),
            generation: self.permit.generation().to_string(),
            refs,
            order,
            viewport: meta["viewport"].clone(),
        };
        snapshots().lock().unwrap_or_else(|e| e.into_inner()).insert(tab_id, snapshot_state);

        let mut res = json!({
            "full": true,
            "title": meta["title"],
            "page": meta["page"],
            "viewport": meta["viewport"],
            "tree": tree,
            "controls": controls,
            "truncated": controls.len() >= 450,
        });
        if !iframes.is_empty() {
            res["iframes"] = Value::Array(iframes);
        }
        Ok(res)
    }

    /// Resolve a unified `@eN` ref into a live DOM object in `ctx`.
    pub(super) async fn bind_ref_in_context(&self, tab_id: i64, ctx: i64, target: &str) -> Result<bool, String> {
        if !target.starts_with("@e") || !target[2..].chars().all(|c| c.is_ascii_digit()) {
            return Ok(false);
        }
        let Some(snap) = get_snapshot(tab_id) else {
            return Err("STALE_REF: 当前页面还没有快照，请先执行 web snapshot".into());
        };
        if snap.generation != self.permit.generation() {
            return Err("STALE_REF: 授权轮次已变化，请重新 web snapshot".into());
        }
        let Some(entry) = snap.refs.get(target).cloned() else {
            return Err(format!("INVALID_REF: 未找到引用 {target}，请先 web snapshot 或 web find"));
        };
        let frame = self.call("Page.getFrameTree", json!({})).await?;
        let current_url = frame["frameTree"]["frame"]["url"].as_str().unwrap_or_default();
        if current_url != snap.url {
            return Err("NAVIGATED: 页面地址已变化，请重新 web snapshot".into());
        }
        let _ = self.call("DOM.enable", json!({})).await;
        let backend_id = match self.call("DOM.describeNode", json!({"backendNodeId": entry.backend_node_id})).await {
            Ok(_) => entry.backend_node_id,
            Err(_) => {
                match self.recover_backend_node(&entry).await {
                    Some(recovered) => {
                        if let Some(mut locked) = snapshots().lock().ok() {
                            if let Some(s) = locked.get_mut(&tab_id) {
                                if let Some(r) = s.refs.get_mut(target) {
                                    r.backend_node_id = recovered;
                                }
                            }
                        }
                        recovered
                    }
                    None => return Err(format!("STALE_REF: 元素 {target} ({}) 已从页面移除，请重新 web snapshot", entry.display_name)),
                }
            }
        };
        let resolved = self.call("DOM.resolveNode", json!({
            "backendNodeId": backend_id,
            "executionContextId": ctx
        })).await.map_err(|_| format!("STALE_REF: 无法解析节点 {target}，请重新 web snapshot"))?;
        let object_id = resolved["object"]["objectId"]
            .as_str()
            .ok_or_else(|| format!("STALE_REF: 节点 {target} 不可达，请重新 web snapshot"))?;
        let bind_fn = r#"function(refId, gen, role, label) {
            if (globalThis.codev?.generation !== gen) {
                globalThis.codev = {generation: gen, prefix: 'ax', seq: 0, refs: new Map(), elements: new WeakMap()};
            }
            const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
            const name = el => clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.labels?.[0]?.innerText || el.innerText || el.title || el.getAttribute('alt') || el.name || label);
            const key = JSON.stringify([this.localName, this.type, this.getAttribute('role'), name(this), this.href, this.form?.action, this.formAction, this.name]);
            const item = {el: this, key, ref: refId, role, url: location.href, axName: label};
            globalThis.codev.refs.set(refId, item);
            return true;
        }"#;
        let bind_res = self.call("Runtime.callFunctionOn", json!({
            "objectId": object_id,
            "functionDeclaration": bind_fn,
            "arguments": [
                {"value": target},
                {"value": self.permit.generation()},
                {"value": entry.role},
                {"value": entry.name}
            ],
            "returnByValue": true
        })).await;
        let _ = self.call("Runtime.releaseObject", json!({"objectId": object_id})).await;
        bind_res.map_err(|_| format!("STALE_REF: 无法绑定节点 {target}"))?;
        Ok(true)
    }

    async fn recover_backend_node(&self, entry: &RefEntry) -> Option<i64> {
        let _ = self.call("Accessibility.enable", json!({})).await;
        let ax_raw = self.call("Accessibility.getFullAXTree", json!({})).await.ok()?;
        let ax_nodes: Vec<AxNode> = serde_json::from_value(ax_raw["nodes"].clone()).ok()?;
        let mut entries = Vec::new();
        ax::walk_ax(&ax_nodes, &mut entries);
        let matches: Vec<i64> = entries
            .into_iter()
            .filter(|e| e.interactive && e.backend_node_id > 0 && e.role == entry.role && e.name == entry.name)
            .map(|e| e.backend_node_id)
            .collect();
        if matches.len() == 1 && entry.nth.is_none() {
            Some(matches[0])
        } else {
            None
        }
    }

    /// Find matching controls by text, role, and/or CSS selector, returning unified refs.
    pub(super) async fn find_controls(&self, tab_id: i64, ctx: i64, url: &str, query: &FindQuery) -> Result<Value, String> {
        if let Some(sel) = &query.selector {
            let expr = format!(
                r#"(() => {{
                  const sel = {sel_json};
                  const needle = {needle_json};
                  const roleFilter = {role_json};
                  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
                  const nameOf = el => clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.labels?.[0]?.innerText || el.innerText || el.title || el.getAttribute('alt') || el.name);
                  const nodes = [], out = [];
                  const searchDoc = (doc, dx, dy, depth) => {{
                    if (!doc || depth > 2 || out.length >= 12) return;
                    let list;
                    try {{ list = Array.from(doc.querySelectorAll(sel)); }}
                    catch (e) {{ if (depth === 0) throw e; return; }}
                    for (const el of list) {{
                      if (out.length >= 12) break;
                      if (!el.isConnected || el.matches(':disabled,[aria-disabled=true],[inert]')) continue;
                      if (el.checkVisibility && !el.checkVisibility({{checkVisibilityCSS:true, checkOpacity:true}})) continue;
                      const r = el.getBoundingClientRect();
                      if (r.width <= 0 || r.height <= 0) continue;
                      const nm = nameOf(el);
                      if (needle && !nm.toLowerCase().includes(needle)) continue;
                      const rl = (el.getAttribute('role') || (el.localName === 'a' ? 'link' : el.localName)).toLowerCase();
                      if (roleFilter && rl !== roleFilter) continue;
                      const left = r.left + dx, top = r.top + dy, right = r.right + dx, bottom = r.bottom + dy;
                      nodes.push(el);
                      out.push({{
                        name: nm || '(未命名)', role: rl,
                        inViewport: bottom > 0 && top < innerHeight && right > 0 && left < innerWidth,
                        x: Math.round(left), y: Math.round(top)
                      }});
                    }}
                    for (const frame of doc.querySelectorAll('iframe')) {{
                      try {{
                        if (frame.contentDocument) {{
                          const fr = frame.getBoundingClientRect();
                          searchDoc(frame.contentDocument, dx + fr.left, dy + fr.top, depth + 1);
                        }}
                      }} catch {{}}
                    }}
                  }};
                  try {{ searchDoc(document, 0, 0, 0); }}
                  catch (e) {{ return {{error: 'INVALID_SELECTOR: ' + e.message}}; }}
                  globalThis.__codevSelectorMatches = nodes;
                  return {{
                    items: out,
                    viewport: {{width:innerWidth, height:innerHeight, scrollX, scrollY, pageWidth:document.documentElement.scrollWidth, pageHeight:document.documentElement.scrollHeight}}
                  }};
                }})()"#,
                sel_json = serde_json::to_string(sel).unwrap_or_else(|_| "\"\"".into()),
                needle_json = serde_json::to_string(query.text.as_deref().unwrap_or("").to_ascii_lowercase().as_str()).unwrap_or_else(|_| "\"\"".into()),
                role_json = serde_json::to_string(query.role.as_deref().unwrap_or("")).unwrap_or_else(|_| "\"\"".into()),
            );
            let eval = self.call("Runtime.evaluate", json!({"contextId": ctx, "expression": expr, "returnByValue": true})).await?;
            let val = &eval["result"]["value"];
            if let Some(err) = val["error"].as_str() {
                return Err(err.to_string());
            }
            let _ = self.call("DOM.enable", json!({})).await;
            let items = val["items"].as_array().cloned().unwrap_or_default();
            let mut matches = Vec::new();
            let mut next_seq = {
                let mut locked_snap = snapshots().lock().unwrap_or_else(|e| e.into_inner());
                let snap = locked_snap.entry(tab_id).or_insert_with(|| TabSnapshot {
                    url: url.to_string(),
                    generation: self.permit.generation().to_string(),
                    refs: HashMap::new(),
                    order: Vec::new(),
                    viewport: val["viewport"].clone(),
                });
                if snap.url != url || snap.generation != self.permit.generation() {
                    snap.url = url.to_string();
                    snap.generation = self.permit.generation().to_string();
                    snap.refs.clear();
                    snap.order.clear();
                }
                snap.order.len()
            };

            for (idx, item) in items.iter().enumerate() {
                let obj = self.call("Runtime.evaluate", json!({
                    "contextId": ctx,
                    "expression": format!("globalThis.__codevSelectorMatches[{idx}]")
                })).await;
                let Some(object_id) = obj.ok().and_then(|v| v["result"]["objectId"].as_str().map(str::to_owned)) else {
                    continue;
                };
                let desc = self.call("DOM.describeNode", json!({"objectId": object_id})).await;
                let _ = self.call("Runtime.releaseObject", json!({"objectId": object_id})).await;
                let Some(backend_id) = desc.ok().and_then(|v| v["node"]["backendNodeId"].as_i64()) else {
                    continue;
                };
                next_seq += 1;
                let ref_id = format!("@e{next_seq}");
                let role = item["role"].as_str().unwrap_or("element").to_string();
                let name = item["name"].as_str().unwrap_or("(未命名)").to_string();
                {
                    let mut locked = snapshots().lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(s) = locked.get_mut(&tab_id) {
                        s.refs.insert(ref_id.clone(), RefEntry {
                            r#ref: ref_id.clone(),
                            backend_node_id: backend_id,
                            role: role.clone(),
                            name: name.clone(),
                            display_name: name.clone(),
                            nth: None,
                            state: None,
                            source: "selector",
                        });
                        s.order.push(ref_id.clone());
                    }
                }
                matches.push(json!({
                    "ref": ref_id,
                    "role": role,
                    "name": name,
                    "inViewport": item["inViewport"],
                    "x": item["x"],
                    "y": item["y"],
                }));
            }
            let _ = self.call("Runtime.evaluate", json!({
                "contextId": ctx,
                "expression": "delete globalThis.__codevSelectorMatches",
                "returnByValue": true
            })).await;
            let status = if matches.len() > 1 { "multiple" } else if matches.len() == 1 { "found" } else { "not_found" };
            return Ok(json!({"matches": matches, "viewport": val["viewport"], "status": status}));
        }

        let _ = self.build_ax_snapshot(tab_id, ctx, url).await?;
        let snap = get_snapshot(tab_id).ok_or("无法读取页面快照")?;
        let needle = query.text.as_deref().unwrap_or("").trim().to_ascii_lowercase();
        let role_filter = query.role.as_deref().map(str::to_ascii_lowercase);
        let mut matches = Vec::new();
        for ref_id in &snap.order {
            if matches.len() >= 12 {
                break;
            }
            let Some(entry) = snap.refs.get(ref_id) else { continue };
            if let Some(rf) = &role_filter {
                if entry.role.to_ascii_lowercase() != *rf {
                    continue;
                }
            }
            if !needle.is_empty() && !entry.name.to_ascii_lowercase().contains(&needle) {
                continue;
            }
            let geom = self.node_geometry(entry.backend_node_id).await;
            matches.push(json!({
                "ref": entry.r#ref,
                "role": entry.role,
                "name": entry.display_name,
                "state": entry.state,
                "source": entry.source,
                "inViewport": geom.as_ref().map(|g| g.in_viewport).unwrap_or(false),
                "x": geom.as_ref().map(|g| g.x).unwrap_or(0),
                "y": geom.as_ref().map(|g| g.y).unwrap_or(0),
            }));
        }
        if matches.is_empty() {
            if let Some(text) = &query.text {
                return self.evaluate(ctx, json!({"op": "find", "target": text, "role": query.role})).await;
            }
        }
        let status = if matches.len() > 1 { "multiple" } else if matches.len() == 1 { "found" } else { "not_found" };
        Ok(json!({
            "matches": matches,
            "viewport": snap.viewport,
            "status": status,
        }))
    }

    pub(super) async fn node_geometry(&self, backend_node_id: i64) -> Option<NodeGeom> {
        let box_res = self.call("DOM.getBoxModel", json!({"backendNodeId": backend_node_id})).await.ok()?;
        let quad = box_res["model"]["border"].as_array()?;
        if quad.len() < 8 {
            return None;
        }
        let x1 = quad[0].as_f64()?;
        let y1 = quad[1].as_f64()?;
        let x3 = quad[4].as_f64()?;
        let y3 = quad[5].as_f64()?;
        let metrics = self.call("Page.getLayoutMetrics", json!({})).await.ok();
        let vw = metrics.as_ref().and_then(|m| m["cssVisualViewport"]["clientWidth"].as_f64()).unwrap_or(1200.0);
        let vh = metrics.as_ref().and_then(|m| m["cssVisualViewport"]["clientHeight"].as_f64()).unwrap_or(800.0);
        let in_viewport = x3 > 0.0 && y3 > 0.0 && x1 < vw && y1 < vh && (x3 - x1) > 0.5 && (y3 - y1) > 0.5;
        Some(NodeGeom {
            x: x1.round() as i64,
            y: y1.round() as i64,
            width: (x3 - x1).round() as i64,
            height: (y3 - y1).round() as i64,
            in_viewport,
        })
    }
}

pub(super) struct NodeGeom {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
    pub in_viewport: bool,
}
