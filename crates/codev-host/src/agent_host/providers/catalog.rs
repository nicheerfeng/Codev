use super::*;
use serde::Deserialize;
use std::io::Read;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyResource {
    alias: String,
    base_url: String,
    key: String,
}

// Stage every credential before publishing the catalog in a single SQLite write.
fn append(host: &Host, harness: &str, mut settings: ProviderSettings, rows: Vec<(Provider, String)>) -> Result<Value, String> {
    let mut staged = Vec::new();
    let result = (|| {
        for (resource, key) in rows {
            if !key.is_empty() {
                secrets::set(&resource.id, &key)?;
                staged.push(resource.id.clone());
            }
            settings.items.push(resource);
        }
        write(host, harness, &settings)
    })();
    if let Err(error) = result {
        for id in staged { secrets::delete(&id)?; }
        return Err(error);
    }
    list(host, harness)
}

pub(super) fn import_legacy(host: &Host) -> Result<Value, String> {
    let mut settings = read(host, "acp:codex")?;
    if settings.legacy_imported { return list(host, "acp:codex"); }
    let path = codex_config_path()?.with_file_name("codev.json");
    let bytes = std::fs::read(path).map_err(|_| "无法读取历史资源库 codev.json")?;
    let legacy: Vec<LegacyResource> = serde_json::from_slice(&bytes).map_err(|_| "历史资源库格式无效")?;
    let mut rows = Vec::new();
    for row in legacy {
        let name = row.alias.trim();
        if name.is_empty() { return Err("历史资源缺少别名".into()); }
        validate_base_url(&row.base_url)?;
        rows.push((Provider { id: new_id(), name: name.into(), base_url: row.base_url, model: String::new(), models: vec![] }, row.key));
    }
    settings.legacy_imported = true;
    append(host, "acp:codex", settings, rows)
}

fn native_connection() -> Result<(Provider, String), String> {
    let source = std::fs::read_to_string(codex_config_path()?).map_err(|_| "无法读取 Codex 原生资源")?;
    let native = parse_codex_native_config(&source);
    let id = native["providerId"].as_str().ok_or("Codex 配置格式无效")?;
    let config: toml::Table = toml::from_str(&source).map_err(|_| "Codex 配置格式无效")?;
    let table = config.get("model_providers").and_then(|p| p.get(id)).ok_or("此资源使用原生账号登录")?;
    let url = table.get("base_url").and_then(toml::Value::as_str).ok_or("此资源未设置 Base URL")?;
    validate_base_url(url)?;
    let key = if let Some(key) = table.get("experimental_bearer_token").and_then(toml::Value::as_str) {
        key.to_owned()
    } else if let Some(var) = table.get("env_key").and_then(toml::Value::as_str) {
        std::env::var(var).map_err(|_| "资源引用的密钥环境变量不可用")?
    } else {
        return Err("此资源使用外部认证，请在 Codex 中验证，或新增独立密钥资源".into());
    };
    let model = native["model"].as_str().unwrap_or_default().to_owned();
    Ok((Provider { id: String::new(), name: native["providerName"].as_str().unwrap_or(id).into(), base_url: url.into(), model, models: vec![] }, key))
}

fn connection(settings: &ProviderSettings, harness: &str, id: &str) -> Result<(Provider, String), String> {
    if id.is_empty() && super::super::driver::driver_for(harness).is_codex() {
        let (mut provider, key) = native_connection()?;
        if let Some(native_id) = codex_native_config()["providerId"].as_str() {
            provider.models = settings.native_models.get(native_id).cloned().unwrap_or_default();
        }
        return Ok((provider, key));
    }
    let provider = settings.items.iter().find(|p| p.id == id).ok_or("资源不存在")?.clone();
    let key = secrets::get(id)?.unwrap_or_default();
    Ok((provider, key))
}

pub(super) fn duplicate(host: &Host, harness: &str, id: &str) -> Result<Value, String> {
    let settings = read(host, harness)?;
    let (mut copy, key) = connection(&settings, harness, id)?;
    copy.id = new_id();
    copy.name.push_str(" 副本");
    append(host, harness, settings, vec![(copy, key)])
}

fn ends_with_ignore_ascii_case(value: &str, suffix: &str) -> bool {
    value.len() >= suffix.len()
        && value[value.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
}

fn catalog_probe_urls(base_url: &str, gemini: bool) -> Vec<String> {
    let base = base_url.trim().trim_end_matches('/');
    let mut urls = Vec::new();
    let mut push = |url: String| {
        if !urls.iter().any(|existing| existing == &url) {
            urls.push(url);
        }
    };
    if gemini {
        let root = normalize_agy_base_url(base);
        let explicit_v1beta = ends_with_ignore_ascii_case(base, "/v1beta");
        let explicit_v1 = ends_with_ignore_ascii_case(base, "/v1");
        if explicit_v1beta || explicit_v1 {
            push(format!("{base}/models"));
            if !explicit_v1beta {
                push(format!("{root}/v1beta/models"));
            }
            if !explicit_v1 {
                push(format!("{root}/v1/models"));
            }
            push(format!("{root}/models"));
        } else {
            push(format!("{root}/v1beta/models"));
            push(format!("{root}/v1/models"));
            push(format!("{root}/models"));
        }
    } else {
        push(format!("{base}/models"));
        if !ends_with_ignore_ascii_case(base, "/v1") {
            push(format!("{base}/v1/models"));
        }
    }
    urls
}

#[derive(Clone, Copy)]
enum CatalogAuth {
    Bearer,
    GoogleApiKey,
}

fn auth_candidates(url: &str, key: &str, gemini: bool) -> Vec<Option<CatalogAuth>> {
    if key.is_empty() {
        return vec![None];
    }
    if !gemini {
        return vec![Some(CatalogAuth::Bearer)];
    }
    if ends_with_ignore_ascii_case(url, "/v1/models") {
        vec![Some(CatalogAuth::Bearer), Some(CatalogAuth::GoogleApiKey)]
    } else {
        vec![Some(CatalogAuth::GoogleApiKey), Some(CatalogAuth::Bearer)]
    }
}

fn parse_catalog_models(body: &Value, gemini: bool) -> Result<Vec<String>, String> {
    let rows = if gemini {
        body["models"].as_array().or_else(|| body["data"].as_array())
    } else {
        body["data"].as_array()
    }
    .ok_or_else(|| "供应商未提供标准模型目录".to_string())?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            if gemini {
                row["name"]
                    .as_str()
                    .or_else(|| row["id"].as_str())
                    .or_else(|| row["displayName"].as_str())
                    .map(|value| value.strip_prefix("models/").unwrap_or(value))
            } else {
                row["id"].as_str()
            }
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect())
}

fn record_probe_error(best: &mut Option<(u8, String)>, priority: u8, message: String) {
    if best.as_ref().is_none_or(|(current, _)| priority > *current) {
        *best = Some((priority, message));
    }
}

pub(super) fn fetch_catalog_models(base_url: &str, key: &str, gemini: bool) -> Result<Vec<String>, String> {
    validate_base_url(base_url)?;
    let client = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(10))
        .redirects(0)
        .build();
    let mut best_error: Option<(u8, String)> = None;

    for url in catalog_probe_urls(base_url, gemini) {
        for auth in auth_candidates(&url, key, gemini) {
            let mut req = client.get(&url);
            if let Some(mode) = auth {
                req = match mode {
                    CatalogAuth::Bearer => req.set("Authorization", &format!("Bearer {key}")),
                    CatalogAuth::GoogleApiKey => req.set("x-goog-api-key", key),
                };
            }
            match req.call() {
                Ok(response) => {
                    let body: Value = match serde_json::from_reader(response.into_reader().take(2 * 1024 * 1024)) {
                        Ok(value) => value,
                        Err(_) => {
                            record_probe_error(&mut best_error, 2, "模型目录不是有效 JSON".into());
                            break;
                        }
                    };
                    match parse_catalog_models(&body, gemini) {
                        Ok(models) => return Ok(models),
                        Err(err) => {
                            record_probe_error(&mut best_error, 2, err);
                            break;
                        }
                    }
                }
                Err(ureq::Error::Status(code, _)) => {
                    let priority = match code {
                        401 | 403 => 3,
                        404 | 405 | 501 => 1,
                        _ => 2,
                    };
                    record_probe_error(&mut best_error, priority, format!("模型目录返回 HTTP {code}"));
                    if !matches!(code, 401 | 403) {
                        break;
                    }
                }
                Err(_) => return Err("无法连接模型目录".into()),
            }
        }
    }

    Err(best_error
        .map(|(_, message)| message)
        .unwrap_or_else(|| "无法连接模型目录".into()))
}

pub(super) fn discover(host: &Host, harness: &str, id: &str, payload: &Value) -> Result<Value, String> {
    let gemini = super::super::driver::driver_for(harness).is_antigravity();
    let models = if let Some(base) = payload.get("baseUrl") {
        // A draft URL must never receive a stored resource's key.
        preference(harness)?;
        let base = base.as_str().unwrap_or_default().trim();
        let key = payload["apiKey"].as_str().unwrap_or_default().trim();
        if key.is_empty() { return Err("请输入 API Key".into()); }
        if key.contains(['\r', '\n']) { return Err("密钥不能包含换行".into()); }
        fetch_catalog_models(base, key, gemini)?
    } else {
        let (provider, key) = connection(&read(host, harness)?, harness, id)?;
        fetch_catalog_models(&provider.base_url, &key, gemini)?
    };
    Ok(json!({ "models": models }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn spawn_mock_catalog(responses: impl Fn(&str, &str) -> (&'static str, &'static str) + Send + Sync + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(match stream.try_clone() {
                    Ok(clone) => clone,
                    Err(_) => continue,
                });
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                let path = request_line.split_whitespace().nth(1).unwrap_or("");
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() || line == "\r\n" || line.is_empty() {
                        break;
                    }
                    headers.push_str(&line);
                }
                let (status, body) = responses(path, &headers);
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let mut stream = stream;
                let _ = stream.write_all(reply.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn discover_unsaved_provider_without_creating_a_resource() {
        let dir = tempfile::tempdir().unwrap();
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
        let base = spawn_mock_catalog(|path, headers| {
            if path == "/v1/models" && headers.to_ascii_lowercase().contains("authorization: bearer test-only") {
                ("200 OK", r#"{"data":[{"id":"example-model"}]}"#)
            } else {
                ("404 Not Found", "{}")
            }
        });
        for harness in ["acp:codex", "acp:antigravity"] {
            let draft = json!({"baseUrl": format!("{base}/v1"), "apiKey": "test-only"});
            let result = catalog_action(&host, harness, &draft, "harness.providers.discover").unwrap();
            assert_eq!(result["models"], json!(["example-model"]));
            assert!(read(&host, harness).unwrap().items.is_empty());
        }
        host.close_all();
    }

    #[test]
    fn gemini_discover_falls_back_from_v1beta_404_to_openai_v1_models() {
        let base = spawn_mock_catalog(|path, headers| {
            let lower = headers.to_ascii_lowercase();
            if path == "/v1/models" && lower.contains("authorization: bearer sk-relay") {
                ("200 OK", r#"{"object":"list","data":[{"id":"gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2"}]}"#)
            } else {
                ("404 Not Found", r#"{"error":"not found"}"#)
            }
        });
        let models = fetch_catalog_models(&format!("{base}/"), "sk-relay", true).unwrap();
        assert_eq!(models, vec!["gemini-4-hydrogen-BBWW_GEMINI_DIRECT_2"]);
    }

    #[test]
    fn gemini_discover_retries_bearer_when_v1beta_rejects_goog_header() {
        let base = spawn_mock_catalog(|path, headers| {
            let lower = headers.to_ascii_lowercase();
            if path == "/v1beta/models" && lower.contains("authorization: bearer sk-relay") {
                ("200 OK", r#"{"models":[{"name":"models/gemini-2.5-pro"}]}"#)
            } else if path == "/v1beta/models" {
                ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
            } else {
                ("404 Not Found", r#"{"error":"not found"}"#)
            }
        });
        let models = fetch_catalog_models(&base, "sk-relay", true).unwrap();
        assert_eq!(models, vec!["gemini-2.5-pro"]);
    }

    #[test]
    fn gemini_discover_reports_404_when_all_candidate_paths_fail() {
        let base = spawn_mock_catalog(|_, _| ("404 Not Found", r#"{"error":"missing"}"#));
        let err = fetch_catalog_models(&base, "sk-relay", true).unwrap_err();
        assert_eq!(err, "模型目录返回 HTTP 404");
    }

    #[test]
    fn gemini_discover_skips_html_spa_fallback_on_v1beta_and_uses_v1_models() {
        let base = spawn_mock_catalog(|path, headers| {
            let lower = headers.to_ascii_lowercase();
            if path == "/v1/models" && lower.contains("authorization: bearer sk-relay") {
                ("200 OK", r#"{"data":[{"id":"gemini-2.5-flash"}]}"#)
            } else {
                ("200 OK", "<!doctype html><html><body>SPA</body></html>")
            }
        });
        let models = fetch_catalog_models(&base, "sk-relay", true).unwrap();
        assert_eq!(models, vec!["gemini-2.5-flash"]);
    }
}
