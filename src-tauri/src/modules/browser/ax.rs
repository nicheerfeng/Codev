//! Accessibility tree deserialization and walking for unified browser snapshots.
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AxNode {
    pub node_id: String,
    #[serde(default)]
    pub backend_dom_node_id: Option<i64>,
    #[serde(default)]
    pub role: Option<AxValue>,
    #[serde(default)]
    pub name: Option<AxValue>,
    #[serde(default)]
    pub properties: Vec<AxProperty>,
    #[serde(default)]
    pub child_ids: Vec<String>,
    #[serde(default)]
    pub ignored: bool,
}

#[derive(Deserialize)]
pub(super) struct AxValue {
    #[serde(default)]
    pub value: Value,
}

#[derive(Deserialize)]
pub(super) struct AxProperty {
    pub name: String,
    pub value: AxValue,
}

pub(super) struct WalkEntry {
    pub backend_node_id: i64,
    pub role: String,
    pub name: String,
    pub state: Option<String>,
    pub depth: usize,
    pub interactive: bool,
    pub source: &'static str,
}

fn is_interactive_role(role: &str) -> bool {
    matches!(
        role,
        "button" | "link" | "textbox" | "searchbox" | "combobox" | "checkbox" | "radio"
            | "switch" | "slider" | "spinbutton" | "menuitem" | "menuitemcheckbox"
            | "menuitemradio" | "tab" | "option" | "treeitem"
    )
}

fn is_landmark_role(role: &str) -> bool {
    matches!(
        role,
        "banner" | "navigation" | "main" | "complementary" | "contentinfo" | "region" | "form" | "search"
    )
}

fn is_skip_role(role: &str) -> bool {
    matches!(role, "none" | "presentation" | "generic" | "InlineTextBox" | "LineBreak")
}

pub(super) fn clean_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut prev_ws = false;
    for ch in raw.chars() {
        let ws = ch.is_whitespace() || ch.is_control();
        if ws {
            if !out.is_empty() && !prev_ws {
                out.push(' ');
            }
            prev_ws = true;
        } else {
            out.push(ch);
            prev_ws = false;
        }
        if out.chars().count() >= max_chars {
            break;
        }
    }
    out.trim().to_string()
}

fn extract_ax_state(node: &AxNode) -> (Option<String>, bool) {
    let mut states = Vec::new();
    let mut disabled = false;
    for prop in &node.properties {
        match prop.name.as_str() {
            "disabled" if prop.value.value == Value::Bool(true) => {
                disabled = true;
            }
            "expanded" => {
                if let Some(b) = prop.value.value.as_bool() {
                    states.push(format!("expanded={b}"));
                }
            }
            "selected" if prop.value.value == Value::Bool(true) => states.push("selected".into()),
            "checked" => match &prop.value.value {
                Value::Bool(true) => states.push("checked".into()),
                Value::String(s) if s == "true" || s == "mixed" => states.push(format!("checked={s}")),
                _ => {}
            },
            "pressed" if prop.value.value == Value::Bool(true) => states.push("pressed".into()),
            _ => {}
        }
    }
    (if states.is_empty() { None } else { Some(states.join(",")) }, disabled)
}

pub(super) fn walk_ax(nodes: &[AxNode], out: &mut Vec<WalkEntry>) {
    let Some(root) = nodes.first() else { return };
    let map: HashMap<&str, &AxNode> = nodes.iter().map(|n| (n.node_id.as_str(), n)).collect();
    let mut visited = HashSet::new();
    walk_node(root, &map, &mut visited, 0, out);
}

fn walk_node<'a>(
    node: &'a AxNode,
    map: &HashMap<&'a str, &'a AxNode>,
    visited: &mut HashSet<&'a str>,
    depth: usize,
    out: &mut Vec<WalkEntry>,
) {
    if out.len() >= 450 || !visited.insert(node.node_id.as_str()) {
        return;
    }
    if node.ignored {
        for cid in &node.child_ids {
            if let Some(child) = map.get(cid.as_str()) {
                walk_node(child, map, visited, depth, out);
            }
        }
        return;
    }
    let role = node.role.as_ref().and_then(|v| v.value.as_str()).unwrap_or("");
    let name = clean_text(node.name.as_ref().and_then(|v| v.value.as_str()).unwrap_or(""), 100);
    if is_skip_role(role) {
        for cid in &node.child_ids {
            if let Some(child) = map.get(cid.as_str()) {
                walk_node(child, map, visited, depth, out);
            }
        }
        return;
    }
    if is_landmark_role(role) {
        out.push(WalkEntry {
            backend_node_id: node.backend_dom_node_id.unwrap_or(0),
            role: role.to_string(),
            name: if name.is_empty() { role.to_string() } else { name },
            state: None,
            depth: depth.min(6),
            interactive: false,
            source: "ax",
        });
        for cid in &node.child_ids {
            if let Some(child) = map.get(cid.as_str()) {
                walk_node(child, map, visited, depth + 1, out);
            }
        }
        return;
    }
    if role == "heading" && !name.is_empty() {
        out.push(WalkEntry {
            backend_node_id: node.backend_dom_node_id.unwrap_or(0),
            role: "heading".into(),
            name,
            state: None,
            depth: depth.min(6),
            interactive: false,
            source: "ax",
        });
        return;
    }
    if is_interactive_role(role) {
        let (state, disabled) = extract_ax_state(node);
        if !disabled {
            if let Some(backend_id) = node.backend_dom_node_id {
                out.push(WalkEntry {
                    backend_node_id: backend_id,
                    role: role.to_string(),
                    name: if name.is_empty() { "(未命名)".into() } else { name },
                    state,
                    depth: depth.min(6),
                    interactive: true,
                    source: "ax",
                });
                return;
            }
        }
    }
    if matches!(role, "StaticText" | "staticText") && !name.is_empty() {
        out.push(WalkEntry {
            backend_node_id: node.backend_dom_node_id.unwrap_or(0),
            role: "text".into(),
            name,
            state: None,
            depth: depth.min(6),
            interactive: false,
            source: "ax",
        });
        return;
    }
    for cid in &node.child_ids {
        if let Some(child) = map.get(cid.as_str()) {
            walk_node(child, map, visited, depth, out);
        }
    }
}

pub(super) fn ordinal(n: usize) -> String {
    match n % 100 {
        11..=13 => format!("{n}th"),
        _ => match n % 10 {
            1 => format!("{n}st"),
            2 => format!("{n}nd"),
            3 => format!("{n}rd"),
            _ => format!("{n}th"),
        },
    }
}
