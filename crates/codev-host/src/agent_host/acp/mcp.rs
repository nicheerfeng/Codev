//! Discover enabled MCP server definitions and normalize them into ACP `mcpServers` format.
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn expand_plugin_root(value: &Value, plugin_root: &str) -> Value {
    match value {
        Value::String(s) => Value::String(s.replace("${PLUGIN_ROOT}", plugin_root)),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| expand_plugin_root(item, plugin_root))
                .collect(),
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), expand_plugin_root(v, plugin_root)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn normalize_env_array(env: Option<&Value>) -> Vec<Value> {
    let Some(obj) = env.and_then(Value::as_object) else {
        return Vec::new();
    };
    obj.iter()
        .filter_map(|(k, v)| {
            let val = v.as_str()?;
            Some(json!({ "name": k, "value": val }))
        })
        .collect()
}

fn normalize_mcp_entry(name: &str, raw: &Value, plugin_root: Option<&str>) -> Option<Value> {
    let expanded = match plugin_root {
        Some(root) => expand_plugin_root(raw, root),
        None => raw.clone(),
    };
    let obj = expanded.as_object()?;
    if obj.get("disabled").and_then(Value::as_bool) == Some(true)
        || obj.get("enabled").and_then(Value::as_bool) == Some(false)
    {
        return None;
    }
    if let Some(url) = obj
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let transport = obj
            .get("type")
            .or_else(|| obj.get("transport"))
            .and_then(Value::as_str)
            .unwrap_or("sse");
        let kind = if transport.eq_ignore_ascii_case("http")
            || transport.eq_ignore_ascii_case("streamable-http")
            || transport.eq_ignore_ascii_case("streamable_http")
        {
            "http"
        } else {
            "sse"
        };
        let headers: Vec<Value> = obj
            .get("headers")
            .and_then(Value::as_object)
            .map(|map| {
                map.iter()
                    .filter_map(|(k, v)| Some(json!({ "name": k, "value": v.as_str()? })))
                    .collect()
            })
            .unwrap_or_default();
        return Some(json!({
            "type": kind,
            "name": name,
            "url": url,
            "headers": headers,
        }));
    }
    let command = obj
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let args: Vec<Value> = obj
        .get("args")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter(|v| v.is_string()).cloned().collect())
        .unwrap_or_default();
    let env = normalize_env_array(obj.get("env"));
    Some(json!({
        "name": name,
        "command": command,
        "args": args,
        "env": env,
    }))
}

fn load_mcp_file(path: &Path, plugin_root: Option<&str>, out: &mut BTreeMap<String, Value>) {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let servers = parsed
        .get("mcpServers")
        .or_else(|| parsed.get("servers"))
        .and_then(Value::as_object)
        .or_else(|| parsed.as_object());
    let Some(servers) = servers else {
        return;
    };
    for (name, cfg) in servers {
        if !cfg.is_object() {
            continue;
        }
        if let Some(entry) = normalize_mcp_entry(name, cfg, plugin_root) {
            out.insert(name.clone(), entry);
        } else {
            out.remove(name);
        }
    }
}

/// Discover enabled MCP servers in precedence order (later overrides earlier):
/// 1. `<data_dir>/agent-runtimes/pi-rust/agent/mcp.json`
/// 2. `~/.agents/plugins/*/mcp.json` (Agent Plugins 1.0, `${PLUGIN_ROOT}` expanded)
/// 3. `~/.codev/mcp.json`
/// 4. `<cwd>/.mcp.json`
pub fn discover_acp_mcp_servers(data_dir: &Path, cwd: &str) -> Vec<Value> {
    let mut merged = BTreeMap::<String, Value>::new();
    load_mcp_file(
        &data_dir
            .join("agent-runtimes")
            .join("pi-rust")
            .join("agent")
            .join("mcp.json"),
        None,
        &mut merged,
    );
    if let Some(home) = dirs::home_dir() {
        let plugins_dir = home.join(".agents").join("plugins");
        if let Ok(entries) = std::fs::read_dir(&plugins_dir) {
            let mut plugin_dirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            plugin_dirs.sort();
            for dir in plugin_dirs {
                let mcp_path = dir.join("mcp.json");
                if mcp_path.is_file() {
                    let root = dir.to_string_lossy().into_owned();
                    load_mcp_file(&mcp_path, Some(&root), &mut merged);
                }
            }
        }
        load_mcp_file(&home.join(".codev").join("mcp.json"), None, &mut merged);
    }
    if !cwd.trim().is_empty() {
        load_mcp_file(&Path::new(cwd).join(".mcp.json"), None, &mut merged);
    }
    merged.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_and_merges_mcp_servers_with_plugin_root_expansion() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let ws_dir = dir.path().join("ws");
        std::fs::create_dir_all(data_dir.join("agent-runtimes/pi-rust/agent")).unwrap();
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::write(
            data_dir.join("agent-runtimes/pi-rust/agent/mcp.json"),
            r#"{"mcpServers":{"alpha":{"command":"npx","args":["a"],"env":{"K":"1"}},"beta":{"command":"npx","args":["b"]}}}"#,
        )
        .unwrap();
        std::fs::write(
            ws_dir.join(".mcp.json"),
            r#"{"mcpServers":{"beta":{"url":"https://example.com/sse","type":"sse"},"gamma":{"command":"node","disabled":true}}}"#,
        )
        .unwrap();

        let servers = discover_acp_mcp_servers(&data_dir, ws_dir.to_str().unwrap());
        let names: Vec<_> = servers.iter().filter_map(|v| v["name"].as_str()).collect();
        assert_eq!(names, vec!["alpha", "beta"]);
        let beta = servers.iter().find(|v| v["name"] == "beta").unwrap();
        assert_eq!(beta["type"], "sse");
        assert_eq!(beta["url"], "https://example.com/sse");

        let expanded = expand_plugin_root(&json!({"args":["${PLUGIN_ROOT}/srv.js"]}), "/p/my");
        assert_eq!(expanded["args"][0], "/p/my/srv.js");
    }
}
