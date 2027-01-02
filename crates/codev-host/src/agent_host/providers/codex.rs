use super::super::auth;
use super::{list, model_catalog, read, validate_base_url, write, Provider, CODEX_OFFICIAL};
use crate::agent_host::{bridge::lock, coordinator::{Host, Runtime}};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};

pub(super) fn codex_config_path() -> Result<PathBuf, String> {
    let home = match std::env::var_os("CODEX_HOME").filter(|value| !value.is_empty()) {
        Some(path) => PathBuf::from(path),
        None => match dirs::home_dir() {
            Some(home) => home.join(".codex"),
            None => return Err("无法定位 Codex 配置目录".into()),
        },
    };
    Ok(home.join("config.toml"))
}

pub(super) fn codex_native_config() -> Value {
    let path = match codex_config_path() {
        Ok(path) => path,
        Err(_) => return json!({ "status": "unavailable" }),
    };
    let content = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return json!({ "status": "missing" })
        }
        Err(_) => return json!({ "status": "unavailable" }),
    };
    parse_codex_native_config(&content)
}

pub(super) fn parse_codex_native_config(content: &str) -> Value {
    let config = match toml::from_str::<toml::Value>(content) {
        Ok(config) => config,
        Err(_) => return json!({ "status": "invalid" }),
    };
    let profile = config
        .get("profile")
        .and_then(toml::Value::as_str)
        .and_then(|name| config.get("profiles").and_then(|p| p.get(name)));
    let id = profile
        .and_then(|p| p.get("model_provider"))
        .and_then(toml::Value::as_str)
        .or_else(|| config.get("model_provider").and_then(toml::Value::as_str))
        .unwrap_or("openai");
    let provider = config.get("model_providers").and_then(|v| v.get(id));
    let name = provider
        .and_then(|v| v.get("name"))
        .and_then(toml::Value::as_str)
        .unwrap_or(id);
    let base_url = provider
        .and_then(|v| v.get("base_url"))
        .and_then(toml::Value::as_str)
        .and_then(|value| url::Url::parse(value).ok())
        .and_then(|mut value| {
            if !matches!(value.scheme(), "http" | "https") {
                return None;
            }
            let _ = value.set_username("");
            let _ = value.set_password(None);
            value.set_query(None);
            value.set_fragment(None);
            Some(value.to_string())
        });
    let has_key = provider
        .and_then(|v| v.get("experimental_bearer_token"))
        .and_then(toml::Value::as_str)
        .is_some_and(|s| !s.is_empty());
    json!({
        "status": "read",
        "providerId": id,
        "providerName": name,
        "baseUrl": base_url,
        "hasKey": has_key,
        "revision": auth::hash(content),
        "model": profile
            .and_then(|p| p.get("model"))
            .and_then(toml::Value::as_str)
            .or_else(|| config.get("model").and_then(toml::Value::as_str))
    })
}

fn patch_codex_config(content: &str, payload: &Value) -> Result<String, String> {
    let mut doc = content
        .parse::<toml_edit::DocumentMut>()
        .map_err(|_| "Codex 配置文件格式无效")?;
    let profile = doc
        .get("profile")
        .and_then(toml_edit::Item::as_str)
        .map(str::to_owned);
    let current = profile
        .as_deref()
        .and_then(|name| doc.get("profiles").and_then(|p| p.get(name)))
        .and_then(|p| p.get("model_provider"))
        .and_then(toml_edit::Item::as_str)
        .or_else(|| doc.get("model_provider").and_then(toml_edit::Item::as_str))
        .unwrap_or("openai")
        .to_string();
    if payload.get("providerId").and_then(Value::as_str) != Some(current.as_str()) {
        return Err("Codex 当前供应商已发生变化，请重新读取配置".into());
    }
    let model = payload.get("model").and_then(Value::as_str).unwrap_or("").trim();
    if model.is_empty() {
        return Err("请输入模型名称".into());
    }
    if let Some(profile) = profile {
        let table = doc
            .get_mut("profiles")
            .and_then(|p| p.get_mut(&profile))
            .and_then(toml_edit::Item::as_table_like_mut)
            .ok_or("当前 Codex profile 不存在或格式无效")?;
        table.insert("model", toml_edit::value(model));
    } else {
        doc["model"] = toml_edit::value(model);
    }
    if current != "openai" {
        let name = payload.get("name").and_then(Value::as_str).unwrap_or("").trim();
        let base = payload.get("baseUrl").and_then(Value::as_str).unwrap_or("").trim();
        if name.is_empty() {
            return Err("请输入供应商名称".into());
        }
        validate_base_url(base)?;
        let table = doc
            .get_mut("model_providers")
            .and_then(|v| v.get_mut(&current))
            .and_then(toml_edit::Item::as_table_like_mut)
            .ok_or("未找到当前供应商的配置表")?;
        table.insert("name", toml_edit::value(name));
        table.insert("base_url", toml_edit::value(base));
        let key = payload.get("apiKey").and_then(Value::as_str).unwrap_or("").trim();
        if key.contains(['\r', '\n']) {
            return Err("密钥不能包含换行".into());
        }
        if !key.is_empty() {
            table.insert("experimental_bearer_token", toml_edit::value(key));
            table.insert("requires_openai_auth", toml_edit::value(false));
            table.remove("env_key");
            table.remove("auth");
            for field in ["http_headers", "env_http_headers"] {
                if let Some(headers) = table
                    .get_mut(field)
                    .and_then(toml_edit::Item::as_table_like_mut)
                {
                    let names: Vec<_> = headers
                        .iter()
                        .filter(|(name, _)| {
                            ["authorization", "x-api-key", "api-key"]
                                .contains(&name.to_ascii_lowercase().as_str())
                        })
                        .map(|(name, _)| name.to_string())
                        .collect();
                    for name in names {
                        headers.remove(&name);
                    }
                }
            }
        }
    }
    Ok(doc.to_string())
}

pub fn save_codex_native(host: &Host, payload: &Value) -> Result<Value, String> {
    use std::io::Write;
    let path = codex_config_path()?;
    let content = std::fs::read_to_string(&path).map_err(|_| "无法读取 Codex 配置文件")?;
    let revision = payload
        .get("revision")
        .and_then(Value::as_str)
        .ok_or("缺少配置版本，请重新读取")?;
    if auth::hash(&content) != revision {
        return Err("Codex 配置已在外部更改，请重新读取后保存".into());
    }
    let updated = patch_codex_config(&content, payload)?;
    let mut settings = read(host, "acp:codex")?;
    let previous = settings.native_models.clone();
    if let Some(provider) = payload["providerId"].as_str() {
        settings.native_models.insert(
            provider.to_owned(),
            model_catalog(payload, payload["model"].as_str().unwrap_or("")),
        );
    }
    let parent = path.parent().ok_or("Codex 配置路径无效")?;
    let mut temp =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建配置临时文件")?;
    temp.write_all(updated.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "无法写入 Codex 配置")?;
    if std::fs::read_to_string(&path).map_err(|_| "无法读取 Codex 配置文件")? != content {
        return Err("Codex 配置已在外部更改，请重新读取后保存".into());
    }
    write(host, "acp:codex", &settings)?;
    if temp.persist(&path).is_err() {
        settings.native_models = previous;
        write(host, "acp:codex", &settings)?;
        return Err("无法替换 Codex 配置文件".into());
    }
    list(host, "acp:codex")
}

pub(in crate::agent_host) fn codex_official_selected(host: &Host) -> Result<bool, String> {
    Ok(read(host, "acp:codex")?.active == CODEX_OFFICIAL)
}

pub(in crate::agent_host) fn codex_offline_catalog(host: &Host) -> (String, String, Vec<String>) {
    if let Ok(Some(provider)) = super::selected(host, "acp:codex") {
        return (provider.name, provider.model, provider.models);
    }
    let settings = read(host, "acp:codex").ok();
    if settings
        .as_ref()
        .is_some_and(|s| s.active == CODEX_OFFICIAL)
    {
        let models = settings
            .and_then(|s| s.native_models.get(CODEX_OFFICIAL).cloned())
            .unwrap_or_default();
        return ("OpenAI Official".into(), String::new(), models);
    }
    let native = codex_native_config();
    let provider_name = native["providerName"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("Codex")
        .to_string();
    let default_model = native["model"].as_str().unwrap_or("").trim().to_string();
    let native_models = native["providerId"]
        .as_str()
        .and_then(|pid| settings.and_then(|s| s.native_models.get(pid).cloned()))
        .unwrap_or_default();
    (provider_name, default_model, native_models)
}

pub async fn apply_codex_bridge(
    bridge: &Arc<super::super::bridge::Bridge>,
    provider: Option<&Provider>,
) -> Result<(), String> {
    match provider {
        Some(provider) => {
            let key = super::secrets::get(&provider.id)?.ok_or("供应商密钥不存在")?;
            bridge.protect_secret(&key);
            bridge
                .request(
                    "providers/set",
                    json!({
                        "providerId": "openai",
                        "providerName": provider.name,
                        "apiType": "openai",
                        "baseUrl": provider.base_url,
                        "headers": { "Authorization": format!("Bearer {key}") }
                    }),
                    Duration::from_secs(120),
                )
                .await
                .map_err(|error| error.replace(&key, "[已隐藏]"))?;
        }
        None => {
            bridge
                .request(
                    "providers/disable",
                    json!({ "providerId": "openai" }),
                    Duration::from_secs(120),
                )
                .await?;
        }
    }
    Ok(())
}

pub async fn apply_codex(
    runtime: &Arc<Runtime>,
    provider: Option<&Provider>,
) -> Result<(), String> {
    apply_codex_bridge(&runtime.bridge, provider).await
}

pub(super) async fn set_codex_model(
    host: &Host,
    id: &str,
    runtime: &Arc<Runtime>,
    model: &str,
) -> Result<(), String> {
    let view = host.view(id)?;
    let config_id = view
        .config_options
        .iter()
        .find(|v| {
            v.get("category").and_then(Value::as_str) == Some("model")
                || v.get("id").and_then(Value::as_str) == Some("model")
        })
        .and_then(|v| v.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if config_id.is_empty() {
        let native = lock(&runtime.native_id).clone();
        runtime
            .bridge
            .request(
                "session/set_model",
                json!({ "sessionId": native, "modelId": model }),
                Duration::from_secs(120),
            )
            .await?;
        host.update(id, Some(&runtime.instance), |v| {
            v.model = v
                .models
                .iter()
                .find(|m| m.get("id").and_then(Value::as_str) == Some(model))
                .cloned()
        });
    } else {
        host.set_acp_config(id, runtime, config_id, model).await?;
    }
    Ok(())
}

#[cfg(test)]
mod codex_config_tests {
    use super::{parse_codex_native_config, patch_codex_config};
    use serde_json::json;

    #[test]
    fn reads_full_codex_document_without_exposing_secrets() {
        let config = r#"
model_provider = "custom"
model = "example-model"

[model_providers.custom]
name = "Example Relay"
base_url = "https://relay.example/v1"
experimental_bearer_token = "secret-token"

[plugins."example@marketplace"]
enabled = true

[projects.'d:\work\project']
trust_level = "trusted"
"#;
        let result = parse_codex_native_config(config);
        assert_eq!(result["status"], "read");
        assert_eq!(result["providerId"], "custom");
        assert_eq!(result["providerName"], "Example Relay");
        assert_eq!(result["model"], "example-model");
        assert_eq!(result["baseUrl"], "https://relay.example/v1");
        assert!(!result.to_string().contains("secret-token"));
    }

    #[test]
    fn reports_invalid_documents_and_redacts_url_credentials() {
        assert_eq!(parse_codex_native_config("model = [")["status"], "invalid");
        let result = parse_codex_native_config("model_provider = 'custom'\n[model_providers.custom]\nbase_url = 'https://user:secret@relay.example/v1?key=secret#fragment'\n");
        assert_eq!(result["baseUrl"], "https://relay.example/v1");
    }

    #[test]
    fn editing_native_provider_preserves_unrelated_settings_and_existing_key() {
        let original = "# user config\nmodel_provider = 'relay'\nmodel = 'old'\n\n[model_providers.relay]\nname = 'Relay'\nbase_url = 'https://old.example/v1'\nexperimental_bearer_token = 'keep-secret'\nwire_api = 'responses'\n\n[plugins.example]\nenabled = true\n";
        let updated = patch_codex_config(original, &json!({"providerId":"relay","name":"New Relay","baseUrl":"https://new.example/v1","model":"new-model","apiKey":""})).unwrap();
        let parsed: toml::Value = toml::from_str(&updated).unwrap();
        assert_eq!(parsed["model"].as_str(), Some("new-model"));
        assert_eq!(parsed["model_providers"]["relay"]["experimental_bearer_token"].as_str(), Some("keep-secret"));
        assert_eq!(parsed["plugins"]["example"]["enabled"].as_bool(), Some(true));
        assert!(updated.contains("# user config"));
    }

    #[test]
    fn editing_selected_profile_and_replacing_key_uses_effective_provider() {
        let original = "model_provider = 'root'\nmodel = 'root-model'\nprofile = 'work'\n[profiles.work]\nmodel_provider = 'relay'\nmodel = 'old'\n[model_providers.relay]\nname = 'Relay'\nbase_url = 'https://old.example'\nenv_key = 'OLD_KEY'\nrequires_openai_auth = true\n";
        let updated = patch_codex_config(original, &json!({"providerId":"relay","name":"Relay","baseUrl":"https://new.example","model":"new","apiKey":"new-secret"})).unwrap();
        let parsed: toml::Value = toml::from_str(&updated).unwrap();
        assert_eq!(parsed["model"].as_str(), Some("root-model"));
        assert_eq!(parsed["profiles"]["work"]["model"].as_str(), Some("new"));
        assert_eq!(parsed["model_providers"]["relay"]["experimental_bearer_token"].as_str(), Some("new-secret"));
        assert!(parsed["model_providers"]["relay"].get("env_key").is_none());
        assert_eq!(parse_codex_native_config(&updated)["providerId"], "relay");
    }
}
