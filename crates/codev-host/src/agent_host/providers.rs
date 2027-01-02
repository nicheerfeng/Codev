pub mod agy_migrate;
mod catalog;
mod loopback;
pub use loopback::LoopbackRelay;
use super::{bridge::lock, coordinator::{Host, Runtime}, driver::{driver_for, ProviderBackend}, protocol::new_id};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};

pub(super) const CODEX_OFFICIAL: &str = "@official";
pub(super) const AGY_OFFICIAL: &str = "@official";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub models: Vec<String>,
}

fn preference(harness: &str) -> Result<String, String> {
    match driver_for(harness).provider_backend() {
        ProviderBackend::Codex | ProviderBackend::Antigravity => Ok(format!("providers:{harness}")),
        ProviderBackend::None => Err("不支持的代理".into()),
    }
}

#[derive(Default, Serialize, Deserialize)]
struct ProviderSettings {
    #[serde(default)]
    active: String,
    #[serde(default)]
    items: Vec<Provider>,
    #[serde(default)]
    native_models: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    legacy_imported: bool,
}

fn read(host: &Host, harness: &str) -> Result<ProviderSettings, String> {
    let key = preference(harness)?;
    Ok(lock(&host.store).preference(&key).map(serde_json::from_value).transpose().map_err(|e| e.to_string())?.unwrap_or_default())
}
fn write(host: &Host, harness: &str, settings: &ProviderSettings) -> Result<(), String> {
    lock(&host.store).set_preference(&preference(harness)?, &serde_json::to_value(settings).map_err(|e| e.to_string())?)
}

#[cfg(windows)]
mod secrets {
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};
    fn target(id: &str) -> Vec<u16> { format!("Codev/agent-provider/{id}").encode_utf16().chain(Some(0)).collect() }
    pub fn get(id: &str) -> Result<Option<String>, String> {
        let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
        if unsafe { CredReadW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            let error = std::io::Error::last_os_error();
            return if error.raw_os_error() == Some(1168) { Ok(None) } else { Err(format!("读取系统凭据失败：{error}")) };
        }
        let bytes = unsafe { std::slice::from_raw_parts((*credential).CredentialBlob, (*credential).CredentialBlobSize as usize) }.to_vec();
        unsafe { CredFree(credential.cast()) };
        String::from_utf8(bytes).map(Some).map_err(|_| "系统凭据编码无效".into())
    }
    pub fn set(id: &str, value: &str) -> Result<(), String> {
        let mut name = target(id);
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            CredentialBlobSize: value.len().try_into().map_err(|_| "密钥过长")?,
            CredentialBlob: value.as_ptr() as *mut u8,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        if unsafe { CredWriteW(&credential, 0) } == 0 { return Err(format!("保存系统凭据失败：{}", std::io::Error::last_os_error())); }
        Ok(())
    }
    pub fn delete(id: &str) -> Result<(), String> {
        if unsafe { CredDeleteW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(1168) { return Err(format!("删除系统凭据失败：{error}")); }
        }
        Ok(())
    }
}
#[cfg(not(windows))]
mod secrets {
    pub fn get(_: &str) -> Result<Option<String>, String> { Err("此平台暂不支持系统凭据存储".into()) }
    pub fn set(_: &str, _: &str) -> Result<(), String> { Err("此平台暂不支持系统凭据存储".into()) }
    pub fn delete(_: &str) -> Result<(), String> { Err("此平台暂不支持系统凭据存储".into()) }
}

fn codex_config_path() -> Result<PathBuf, String> {
    let home = match std::env::var_os("CODEX_HOME").filter(|value| !value.is_empty()) {
        Some(path) => PathBuf::from(path),
        None => match dirs::home_dir() {
            Some(home) => home.join(".codex"),
            None => return Err("无法定位 Codex 配置目录".into()),
        },
    };
    Ok(home.join("config.toml"))
}

fn codex_native_config() -> Value {
    let path = match codex_config_path() { Ok(path) => path, Err(_) => return json!({ "status": "unavailable" }) };
    let content = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return json!({ "status": "missing" }),
        Err(_) => return json!({ "status": "unavailable" }),
    };
    parse_codex_native_config(&content)
}

fn parse_codex_native_config(content: &str) -> Value {
    let config = match toml::from_str::<toml::Value>(content) {
        Ok(config) => config,
        Err(_) => return json!({ "status": "invalid" }),
    };
    let profile = config.get("profile").and_then(toml::Value::as_str)
        .and_then(|name| config.get("profiles").and_then(|p| p.get(name)));
    let id = profile.and_then(|p| p.get("model_provider")).and_then(toml::Value::as_str)
        .or_else(|| config.get("model_provider").and_then(toml::Value::as_str)).unwrap_or("openai");
    let provider = config.get("model_providers").and_then(|v| v.get(id));
    let name = provider.and_then(|v| v.get("name")).and_then(toml::Value::as_str).unwrap_or(id);
    let base_url = provider.and_then(|v| v.get("base_url")).and_then(toml::Value::as_str)
        .and_then(|value| url::Url::parse(value).ok())
        .and_then(|mut value| {
            if !matches!(value.scheme(), "http" | "https") { return None; }
            let _ = value.set_username("");
            let _ = value.set_password(None);
            value.set_query(None);
            value.set_fragment(None);
            Some(value.to_string())
        });
    let has_key = provider.and_then(|v| v.get("experimental_bearer_token")).and_then(toml::Value::as_str).is_some_and(|s| !s.is_empty());
    json!({ "status": "read", "providerId": id, "providerName": name, "baseUrl": base_url, "hasKey": has_key,
        "revision": super::auth::hash(content),
        "model": profile.and_then(|p| p.get("model")).and_then(toml::Value::as_str)
            .or_else(|| config.get("model").and_then(toml::Value::as_str)) })
}

fn patch_codex_config(content: &str, payload: &Value) -> Result<String, String> {
    let mut doc = content.parse::<toml_edit::DocumentMut>().map_err(|_| "Codex 配置文件格式无效")?;
    let profile = doc.get("profile").and_then(toml_edit::Item::as_str).map(str::to_owned);
    let current = profile.as_deref().and_then(|name| doc.get("profiles").and_then(|p| p.get(name)))
        .and_then(|p| p.get("model_provider")).and_then(toml_edit::Item::as_str)
        .or_else(|| doc.get("model_provider").and_then(toml_edit::Item::as_str)).unwrap_or("openai").to_string();
    if payload.get("providerId").and_then(Value::as_str) != Some(current.as_str()) { return Err("Codex 当前供应商已发生变化，请重新读取配置".into()); }
    let model = payload.get("model").and_then(Value::as_str).unwrap_or("").trim();
    if model.is_empty() { return Err("请输入模型名称".into()); }
    if let Some(profile) = profile {
        let table = doc.get_mut("profiles").and_then(|p| p.get_mut(&profile))
            .and_then(toml_edit::Item::as_table_like_mut).ok_or("当前 Codex profile 不存在或格式无效")?;
        table.insert("model", toml_edit::value(model));
    } else {
        doc["model"] = toml_edit::value(model);
    }
    if current != "openai" {
        let name = payload.get("name").and_then(Value::as_str).unwrap_or("").trim();
        let base = payload.get("baseUrl").and_then(Value::as_str).unwrap_or("").trim();
        if name.is_empty() { return Err("请输入供应商名称".into()); }
        validate_base_url(base)?;
        let table = doc.get_mut("model_providers").and_then(|v| v.get_mut(&current))
            .and_then(toml_edit::Item::as_table_like_mut).ok_or("未找到当前供应商的配置表")?;
        table.insert("name", toml_edit::value(name));
        table.insert("base_url", toml_edit::value(base));
        let key = payload.get("apiKey").and_then(Value::as_str).unwrap_or("").trim();
        if key.contains(['\r', '\n']) { return Err("密钥不能包含换行".into()); }
        if !key.is_empty() {
            table.insert("experimental_bearer_token", toml_edit::value(key));
            table.insert("requires_openai_auth", toml_edit::value(false));
            table.remove("env_key");
            table.remove("auth");
            for field in ["http_headers", "env_http_headers"] {
                if let Some(headers) = table.get_mut(field).and_then(toml_edit::Item::as_table_like_mut) {
                    let names: Vec<_> = headers.iter().filter(|(name, _)| ["authorization", "x-api-key", "api-key"].contains(&name.to_ascii_lowercase().as_str())).map(|(name, _)| name.to_string()).collect();
                    for name in names { headers.remove(&name); }
                }
            }
        }
    }
    Ok(doc.to_string())
}

fn validate_base_url(base: &str) -> Result<(), String> {
    let url = url::Url::parse(base).map_err(|_| "Base URL 无效")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() { return Err("Base URL 必须是无凭据、无查询参数的 HTTP(S) 地址".into()); }
    Ok(())
}

pub fn save_codex_native(host: &Host, payload: &Value) -> Result<Value, String> {
    use std::io::Write;
    let path = codex_config_path()?;
    let content = std::fs::read_to_string(&path).map_err(|_| "无法读取 Codex 配置文件")?;
    let revision = payload.get("revision").and_then(Value::as_str).ok_or("缺少配置版本，请重新读取")?;
    if super::auth::hash(&content) != revision { return Err("Codex 配置已在外部更改，请重新读取后保存".into()); }
    let updated = patch_codex_config(&content, payload)?;
    let mut settings = read(host, "acp:codex")?;
    let previous = settings.native_models.clone();
    if let Some(provider) = payload["providerId"].as_str() {
        settings.native_models.insert(provider.to_owned(), model_catalog(payload, payload["model"].as_str().unwrap_or("")));
    }
    let parent = path.parent().ok_or("Codex 配置路径无效")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法创建配置临时文件")?;
    temp.write_all(updated.as_bytes()).and_then(|_| temp.as_file().sync_all()).map_err(|_| "无法写入 Codex 配置")?;
    if std::fs::read_to_string(&path).map_err(|_| "无法读取 Codex 配置文件")? != content { return Err("Codex 配置已在外部更改，请重新读取后保存".into()); }
    write(host, "acp:codex", &settings)?;
    if temp.persist(&path).is_err() {
        settings.native_models = previous;
        write(host, "acp:codex", &settings)?;
        return Err("无法替换 Codex 配置文件".into());
    }
    list(host, "acp:codex")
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

pub fn list(host: &Host, harness: &str) -> Result<Value, String> {
    let settings = read(host, harness)?;
    let items = settings.items.iter().map(|p| Ok(json!({"id":p.id,"name":p.name,"baseUrl":p.base_url,"model":p.model,"models":p.models,"hasKey":secrets::get(&p.id)?.is_some()}))).collect::<Result<Vec<_>, String>>()?;
    let native = super::driver::driver_for(harness).is_codex().then(|| {
        let mut config = codex_native_config();
        if let Some(id) = config["providerId"].as_str() {
            let models = settings.native_models.get(id).cloned().unwrap_or_default();
            config["models"] = json!(models);
        }
        config
    });
    let can_import = super::driver::driver_for(harness).is_codex() && !settings.legacy_imported
        && codex_config_path().is_ok_and(|p| p.with_file_name("codev.json").is_file());
    let active = if super::driver::driver_for(harness).is_antigravity()
        && (settings.active == AGY_OFFICIAL
            || (settings.active.is_empty() && settings.items.is_empty()))
    {
        AGY_OFFICIAL
    } else if settings.active == CODEX_OFFICIAL {
        CODEX_OFFICIAL
    } else {
        &settings.active
    };
    Ok(json!({"active": active, "items": items, "native": native, "canImport":can_import}))
}

pub fn catalog_action(host: &Host, harness: &str, payload: &Value, action: &str) -> Result<Value, String> {
    let id = payload["id"].as_str().unwrap_or_default();
    match action {
        "harness.providers.import" if super::driver::driver_for(harness).is_codex() => catalog::import_legacy(host),
        "harness.providers.duplicate" => catalog::duplicate(host, harness, id),
        "harness.providers.discover" => catalog::discover(host, harness, id, payload),
        _ => Err("不支持此资源操作".into()),
    }
}

fn model_catalog(payload: &Value, default_model: &str) -> Vec<String> {
    let mut models = Vec::new();
    for name in std::iter::once(default_model).chain(payload["models"].as_array().into_iter().flatten().filter_map(Value::as_str)) {
        let name = name.trim();
        if !name.is_empty() && !models.iter().any(|v| v == name) { models.push(name.to_owned()); }
    }
    models
}

pub fn save(host: &Host, harness: &str, payload: &Value) -> Result<Value, String> {
    let mut settings = read(host, harness)?;
    let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
    let id = if id.is_empty() { new_id() } else if settings.items.iter().any(|p| p.id == id) { id.to_string() } else { return Err("供应商不存在".into()) };
    let field = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let model = field("model");
    let item = Provider { id: id.clone(), name: field("name"), base_url: field("baseUrl"), models: model_catalog(payload, &model), model };
    if item.name.is_empty() || item.model.is_empty() { return Err("请输入供应商名称和模型".into()); }
    validate_base_url(&item.base_url)?;
    let key = payload.get("apiKey").and_then(Value::as_str).unwrap_or("").trim();
    if key.contains(['\r', '\n']) { return Err("密钥不能包含换行".into()); }
    if key.is_empty() && secrets::get(&id)?.is_none() { return Err("请输入 API Key".into()); }
    let old_key = if key.is_empty() { None } else { secrets::get(&id)? };
    if !key.is_empty() { secrets::set(&id, key)?; }
    if let Some(old) = settings.items.iter_mut().find(|p| p.id == id) { *old = item; } else { settings.items.push(item); }
    if super::driver::driver_for(harness).is_antigravity() && settings.active.is_empty() {
        settings.active = id.clone();
    }
    if let Err(error) = write(host, harness, &settings) {
        if !key.is_empty() {
            let restored = match old_key { Some(value) => secrets::set(&id, &value), None => secrets::delete(&id) };
            if restored.is_err() { return Err(format!("保存失败：{error}；恢复原凭据失败，请重新填写密钥")); }
        }
        return Err(error);
    }
    let result = list(host, harness);
    if super::driver::driver_for(harness).is_antigravity() {
        refresh_agy_session_models(host);
    }
    result
}

pub fn remove(host: &Host, harness: &str, id: &str) -> Result<Value, String> {
    let mut settings = read(host, harness)?;
    if !settings.items.iter().any(|p| p.id == id) { return Err("资源不存在".into()); }
    if settings.active == id { return Err("请先切换到其他供应商".into()); }
    let session_ids: std::collections::HashSet<_> = lock(&host.state).sessions.keys().cloned().collect();
    if super::driver::driver_for(harness).is_antigravity() && lock(&host.store).preference("agySessionProviders").and_then(|v| v.as_object().cloned()).is_some_and(|m| m.iter().any(|(session, v)| session_ids.contains(session) && v.as_str() == Some(id))) {
        return Err("此供应商仍有绑定的 Antigravity 线程，请保留配置以便恢复会话".into());
    }
    settings.items.retain(|p| p.id != id);
    write(host, harness, &settings)?;
    secrets::delete(id)?;
    list(host, harness)
}

pub fn selected(host: &Host, harness: &str) -> Result<Option<Provider>, String> {
    let settings = read(host, harness)?;
    let driver = super::driver::driver_for(harness);
    if settings.active.is_empty()
        || (driver.is_codex() && settings.active == CODEX_OFFICIAL)
        || (driver.is_antigravity() && settings.active == AGY_OFFICIAL)
    {
        return Ok(None);
    }
    settings.items.into_iter().find(|p| p.id == settings.active).map(Some).ok_or("当前供应商不存在".into())
}

pub(super) fn codex_official_selected(host: &Host) -> Result<bool, String> {
    Ok(read(host, "acp:codex")?.active == CODEX_OFFICIAL)
}

pub fn normalize_agy_base_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let without_version = ["/v1beta", "/v1"]
        .into_iter()
        .find_map(|suffix| {
            (trimmed.len() >= suffix.len()
                && trimmed[trimmed.len() - suffix.len()..].eq_ignore_ascii_case(suffix))
            .then(|| &trimmed[..trimmed.len() - suffix.len()])
        })
        .unwrap_or(trimmed);
    without_version.trim_end_matches('/').to_string()
}

fn is_channel_tag(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        && (segment.contains('_')
            || (segment.len() >= 4
                && segment.bytes().filter(|b| b.is_ascii_uppercase()).count() >= 2))
}

pub fn agy_model_display_name(model_id: &str) -> String {
    let cleaned = model_id
        .trim()
        .strip_prefix("models/")
        .unwrap_or(model_id.trim());
    if cleaned.is_empty() {
        return String::new();
    }
    let base = cleaned
        .rsplit_once('-')
        .and_then(|(prefix, suffix)| (!prefix.is_empty() && is_channel_tag(suffix)).then_some(prefix))
        .unwrap_or(cleaned);
    let formatted: Vec<String> = base
        .split('-')
        .filter(|part| !part.is_empty())
        .map(|part| {
            if part.eq_ignore_ascii_case("gpt") {
                return "GPT".to_string();
            }
            if part.eq_ignore_ascii_case("xhigh") {
                return "XHigh".to_string();
            }
            if part.starts_with(|c: char| c.is_ascii_digit()) {
                return part.to_string();
            }
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect();
    if formatted.is_empty() {
        cleaned.to_string()
    } else {
        formatted.join(" ")
    }
}

pub fn agy_global_cli_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".gemini").join("antigravity-cli"))
}

pub fn agy_provider_dir(host: &Host, provider_id: &str) -> PathBuf {
    host.directory.join("agent-providers").join("agy").join(provider_id)
}

pub fn agy_roots_in(directory: &std::path::Path) -> Vec<PathBuf> {
    let root = directory.join("agent-providers").join("agy");
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .map(|entry| entry.path().join("antigravity-cli"))
        .filter(|app_dir| app_dir.is_dir() && !is_dir_link(app_dir))
        .collect();
    dirs.sort();
    dirs
}

pub fn agy_roots(host: &Host) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(global) = agy_global_cli_dir() {
        if global.is_dir() {
            dirs.push(global);
        }
    }
    for dir in agy_roots_in(&host.directory) {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    for sibling in super::metadata::sibling_app_data_dirs(&host.directory) {
        for dir in agy_roots_in(&sibling) {
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    dirs
}

fn agy_provider_id_from_session_path(host: &Host, path: &std::path::Path) -> Option<String> {
    let mut roots = vec![host.directory.clone()];
    roots.extend(super::metadata::sibling_app_data_dirs(&host.directory));
    for root in roots {
        let base = root.join("agent-providers").join("agy");
        let Ok(rel) = path.strip_prefix(&base) else {
            continue;
        };
        let mut components = rel.components();
        let Some(provider_id) = components.next().and_then(|c| c.as_os_str().to_str()) else {
            continue;
        };
        let Some(app_dir) = components.next().and_then(|c| c.as_os_str().to_str()) else {
            continue;
        };
        if app_dir == "antigravity-cli" && !provider_id.is_empty() {
            return Some(provider_id.to_string());
        }
    }
    None
}

pub fn agy_session_app_dir(host: &Host, session_id: &str) -> Option<PathBuf> {
    if let Some(global) = agy_global_cli_dir() {
        return Some(global);
    }
    if let Ok(Some(provider)) = agy_for_session(host, session_id, true) {
        return Some(agy_provider_dir(host, &provider.id).join("antigravity-cli"));
    }
    None
}

pub(super) fn codex_offline_catalog(host: &Host) -> (String, String, Vec<String>) {
    if let Ok(Some(provider)) = selected(host, "acp:codex") {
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

pub fn acp_session_provider(
    host: &Host,
    session_id: &str,
    harness: &str,
    native: bool,
) -> Result<Option<Provider>, String> {
    match driver_for(harness).provider_backend() {
        ProviderBackend::Codex => selected(host, harness),
        ProviderBackend::Antigravity => agy_for_session(host, session_id, native),
        ProviderBackend::None => Ok(None),
    }
}

pub fn acp_provider_scope(
    host: &Host,
    session_id: &str,
    harness: &str,
    native: bool,
) -> (String, Option<Vec<String>>) {
    match acp_session_provider(host, session_id, harness, native) {
        Ok(Some(provider)) => {
            let models = (super::driver::driver_for(harness).is_antigravity() && !provider.models.is_empty()).then_some(provider.models);
            (provider.name, models)
        }
        _ => {
            let label = match driver_for(harness).provider_backend() {
                ProviderBackend::Antigravity => "Antigravity Official",
                ProviderBackend::Codex if codex_official_selected(host).unwrap_or(false) => "OpenAI Official",
                _ => harness,
            };
            (label.to_string(), None)
        }
    }
}

pub fn agy_for_session(host: &Host, session_id: &str, _native: bool) -> Result<Option<Provider>, String> {
    let settings = read(host, "acp:antigravity")?;
    let bindings = lock(&host.store).preference("agySessionProviders").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let path_provider = host
        .view(session_id)
        .ok()
        .and_then(|v| v.binding.native_session_path)
        .and_then(|p| agy_provider_id_from_session_path(host, std::path::Path::new(&p)));
    if let Some(explicit) = bindings.get(session_id).and_then(Value::as_str).filter(|s| !s.is_empty()) {
        if explicit == AGY_OFFICIAL {
            return Ok(None);
        }
        return settings
            .items
            .into_iter()
            .find(|p| p.id == explicit)
            .map(Some)
            .ok_or("会话绑定的 Antigravity 供应商不存在".into());
    }
    if settings.active == AGY_OFFICIAL || (settings.active.is_empty() && settings.items.is_empty()) {
        if let Some(pid) = path_provider {
            if let Some(found) = settings.items.into_iter().find(|p| p.id == pid) {
                return Ok(Some(found));
            }
        }
        return Ok(None);
    }
    let id = path_provider.unwrap_or_else(|| settings.active.clone());
    if id.is_empty() || id == AGY_OFFICIAL {
        return Ok(None);
    }
    settings
        .items
        .into_iter()
        .find(|p| p.id == id)
        .map(Some)
        .ok_or("会话绑定的 Antigravity 供应商不存在".into())
}

fn is_dir_link(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return false };
    #[cfg(windows)]
    {
        if meta.file_type().is_symlink() {
            return true;
        }
        use std::os::windows::fs::MetadataExt;
        (meta.file_attributes() & 0x400) != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn remove_link(link: &std::path::Path) -> Result<(), String> {
    std::fs::remove_file(link)
        .or_else(|_| std::fs::remove_dir(link))
        .map_err(|e| format!("移除旧目录联接失败（{}）：{e}", link.display()))
}

fn merge_dir_into(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let Ok(entries) = std::fs::read_dir(src) else { return Ok(()) };
    for entry in entries.flatten() {
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type().is_ok_and(|ft| ft.is_dir()) {
            merge_dir_into(&from, &to)?;
            let _ = std::fs::remove_dir(&from);
        } else if !to.exists()
            && std::fs::rename(&from, &to).is_err() {
                std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
                std::fs::remove_file(&from).map_err(|e| e.to_string())?;
            }
    }
    Ok(())
}

fn ensure_dir_link(shared: &std::path::Path, link: &std::path::Path, err_msg: &str) -> Result<(), String> {
    #[cfg(not(windows))]
    let _ = err_msg;
    if is_dir_link(link) {
        if std::fs::read_link(link).ok().as_deref() == Some(shared) {
            return Ok(());
        }
        remove_link(link)?;
    } else if link.is_dir() {
        merge_dir_into(link, shared)?;
        std::fs::remove_dir_all(link).map_err(|e| e.to_string())?;
    } else if std::fs::symlink_metadata(link).is_ok() {
        return Err("目标路径已存在同名文件，无法创建 Antigravity 共享目录联接".into());
    }
    if let Some(parent) = link.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    if std::os::windows::fs::symlink_dir(shared, link).is_err() {
        use std::os::windows::process::CommandExt;
        let link_arg = link.to_string_lossy();
        let shared_arg = shared.to_string_lossy();
        if link_arg.contains(['%', '!', '"', '\r', '\n']) || shared_arg.contains(['%', '!', '"', '\r', '\n']) {
            return Err("共享目录路径包含无法用于目录联接的字符".into());
        }
        let mut command = std::process::Command::new("cmd.exe");
        command.args(["/D", "/V:OFF", "/S", "/C"]).raw_arg(format!("\"mklink /J \"{link_arg}\" \"{shared_arg}\"\""));
        crate::proc::hide_console(&mut command);
        let status = command.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().map_err(|e| e.to_string())?;
        if !status.success() { return Err(err_msg.into()); }
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(shared, link).map_err(|e| e.to_string())?;
    Ok(())
}

fn sync_shared_file(target: &std::path::Path, link: &std::path::Path) -> Result<(), String> {
    if let Ok(meta) = std::fs::symlink_metadata(link) {
        if meta.file_type().is_symlink() {
            if std::fs::read_link(link).ok().as_deref() == Some(target) {
                return Ok(());
            }
            remove_link(link)?;
        } else if meta.is_dir() {
            return Ok(());
        } else {
            let _ = std::fs::remove_file(link);
        }
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).map_err(|e| e.to_string())
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_file(target, link).is_ok() {
            return Ok(());
        }
        if std::fs::hard_link(target, link).is_ok() {
            return Ok(());
        }
        std::fs::copy(target, link).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn write_json_if_changed(path: &std::path::Path, value: &Value) -> Result<(), String> {
    let parent = path.parent().ok_or("Antigravity 配置路径无效")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    if std::fs::read(path).ok().as_deref() == Some(bytes.as_slice()) {
        return Ok(());
    }
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    file.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

fn prepare_agy_private_config(
    private_config: &std::path::Path,
    shared_config: &std::path::Path,
    provider: &Provider,
    gateway_url: &str,
    key: &str,
) -> Result<(), String> {
    std::fs::create_dir_all(shared_config).map_err(|e| e.to_string())?;
    if is_dir_link(private_config) {
        remove_link(private_config)?;
    }
    std::fs::create_dir_all(private_config).map_err(|e| e.to_string())?;

    let mut shared_names = std::collections::HashSet::new();
    for entry in std::fs::read_dir(shared_config).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        if name == "config.json" {
            continue;
        }
        let target = entry.path();
        let link = private_config.join(&name);
        shared_names.insert(name);
        if target.is_dir() {
            if std::fs::symlink_metadata(&link).is_ok() && !is_dir_link(&link) && link.is_dir() {
                continue;
            }
            ensure_dir_link(&target, &link, "无法连接 Antigravity 共享配置目录")?;
        } else if target.is_file() {
            sync_shared_file(&target, &link)?;
        }
    }

    for entry in std::fs::read_dir(private_config).map_err(|e| e.to_string())?.flatten() {
        let link = entry.path();
        let is_link = std::fs::symlink_metadata(&link)
            .is_ok_and(|meta| meta.file_type().is_symlink() || is_dir_link(&link));
        if is_link && !shared_names.contains(&entry.file_name()) {
            let _ = remove_link(&link);
        }
    }

    let shared_doc = shared_config.join("config.json");
    let mut doc = match std::fs::read(&shared_doc) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.to_string()),
    };
    if !doc.is_object() {
        doc = json!({});
    }
    let obj = doc.as_object_mut().ok_or("Antigravity 配置格式错误")?;
    obj.remove("gateway");
    obj.remove("models");
    obj.remove("caCertPath");
    if gateway_url.trim().is_empty() {
        return Err("请先设置 Antigravity 中转 Base URL".into());
    }
    obj.insert(
        "gateway".into(),
        json!({
            "enabled": true,
            "url": gateway_url,
            "apiKey": key,
            "wireProtocol": "genai",
            "customHeaders": {
                "x-goog-api-key": key
            }
        }),
    );
    let mut model_ids = Vec::new();
    for candidate in std::iter::once(provider.model.as_str()).chain(provider.models.iter().map(String::as_str)) {
        let candidate = candidate.trim();
        if !candidate.is_empty() && !model_ids.iter().any(|existing: &String| existing == candidate) {
            model_ids.push(candidate.to_string());
        }
    }
    if let Some(default_model) = model_ids.first() {
        let list: Vec<Value> = model_ids
            .iter()
            .map(|id| {
                json!({
                    "modelId": id,
                    "displayName": agy_model_display_name(id),
                })
            })
            .collect();
        obj.insert(
            "models".into(),
            json!({
                "defaultModelId": default_model,
                "list": list,
            }),
        );
    }
    write_json_if_changed(&private_config.join("config.json"), &doc)
}

fn prepare_agy_profile_dir(
    dir: &std::path::Path,
    shared_config: &std::path::Path,
    shared_cli_dir: &std::path::Path,
    provider: &Provider,
    gateway_url: &str,
    key: &str,
) -> Result<(), String> {
    std::fs::create_dir_all(shared_cli_dir).map_err(|e| e.to_string())?;
    let target_app = dir.join("antigravity-cli");
    if is_dir_link(&target_app) {
        if std::fs::read_link(&target_app).ok().as_deref() != Some(shared_cli_dir) {
            remove_link(&target_app)?;
            ensure_dir_link(shared_cli_dir, &target_app, "无法连接共享 Antigravity CLI 目录")?;
        }
    } else if target_app.is_dir() {
        if agy_migrate::has_unmigrated_conversations(&target_app) {
            return Err("检测到旧隔离目录仍有未迁移的历史对话，请先在「Agent 设置 → Antigravity」点击「一键迁移对话」".into());
        }
        // Empty shell dir without conversations: link directly to shared CLI dir.
        let backup = target_app.with_file_name("antigravity-cli.empty-bak");
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&target_app, &backup).map_err(|e| format!("整理旧隔离空目录失败：{e}"))?;
        if let Err(err) = ensure_dir_link(shared_cli_dir, &target_app, "无法连接共享 Antigravity CLI 目录") {
            let _ = std::fs::rename(&backup, &target_app);
            return Err(err);
        }
    } else {
        ensure_dir_link(shared_cli_dir, &target_app, "无法连接共享 Antigravity CLI 目录")?;
    }
    let settings = shared_cli_dir.join("settings.json");
    let mut config = match std::fs::read(&settings) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.to_string()),
    };
    if !config.is_object() {
        config = json!({});
    }
    let object = config.as_object_mut().ok_or("Antigravity 配置格式错误")?;
    let removed_legacy = object.remove("modelProvider").is_some() | object.remove("model").is_some();
    if removed_legacy || !settings.exists() {
        write_json_if_changed(&settings, &config)?;
    }
    prepare_agy_private_config(&dir.join("config"), shared_config, provider, gateway_url, key)
}

pub async fn agy_launch(
    host: &Host,
    provider: &Provider,
    initial_thinking: Option<&str>,
) -> Result<(Vec<String>, Vec<(&'static str, Option<String>)>, Arc<LoopbackRelay>), String> {
    let dir = agy_provider_dir(host, &provider.id);
    let gemini_home = dirs::home_dir().ok_or("无法定位用户目录")?.join(".gemini");
    let shared_config = gemini_home.join("config");
    let shared_cli_dir = gemini_home.join("antigravity-cli");
    let provider_id = provider.id.clone();
    let key = tokio::task::spawn_blocking(move || {
        secrets::get(&provider_id)?.ok_or_else(|| "供应商密钥不存在".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let normalized = normalize_agy_base_url(&provider.base_url);
    if normalized.is_empty() {
        return Err("请先设置 Antigravity 中转 Base URL".into());
    }
    let relay = loopback::spawn_session_forwarder(&normalized, initial_thinking).await?;
    let file_gateway_url = if loopback::needs_loopback_relay(&normalized) {
        relay.local_url.clone()
    } else {
        normalized
    };
    let dir_for_prep = dir.clone();
    let provider_for_prep = provider.clone();
    let key_for_prep = key;
    tokio::task::spawn_blocking(move || {
        prepare_agy_profile_dir(
            &dir_for_prep,
            &shared_config,
            &shared_cli_dir,
            &provider_for_prep,
            &file_gateway_url,
            &key_for_prep,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok((
        vec!["--gemini-dir".into(), dir.to_string_lossy().into_owned()],
        vec![
            ("GEMINI_API_KEY", None),
            ("GOOGLE_GEMINI_BASE_URL", None),
            ("GEMINI_MODEL", None),
            ("AGY_LLM_GATEWAY_URL", Some(relay.local_url.clone())),
            ("AGY_LLM_GATEWAY_API_KEY", None),
            ("AGY_LLM_GATEWAY_WIRE_PROTOCOL", None),
            ("AGY_LLM_GATEWAY_MODELS", None),
            ("AGY_LLM_GATEWAY_HEADERS", None),
            ("AGY_LLM_GATEWAY_CA_CERT", None),
        ],
        relay,
    ))
}

pub async fn apply_codex_bridge(
    bridge: &Arc<super::bridge::Bridge>,
    provider: Option<&Provider>,
) -> Result<(), String> {
    match provider {
        Some(provider) => {
            let key = secrets::get(&provider.id)?.ok_or("供应商密钥不存在")?;
            bridge.protect_secret(&key);
            bridge
                .request(
                    "providers/set",
                    json!({"providerId":"openai","providerName":provider.name,"apiType":"openai","baseUrl":provider.base_url,"headers":{"Authorization":format!("Bearer {key}")}}),
                    Duration::from_secs(120),
                )
                .await
                .map_err(|error| error.replace(&key, "[已隐藏]"))?;
        }
        None => {
            bridge
                .request("providers/disable", json!({"providerId":"openai"}), Duration::from_secs(120))
                .await?;
        }
    }
    Ok(())
}

pub async fn apply_codex(runtime: &Arc<Runtime>, provider: Option<&Provider>) -> Result<(), String> {
    apply_codex_bridge(&runtime.bridge, provider).await
}

pub async fn prepare_reconnect(host: &Host, harness: &str, provider_id: &str) -> Result<Vec<String>, String> {
    let settings = read(host, harness)?;
    if super::driver::driver_for(harness).is_codex() && settings.active != provider_id { return Err("请先切换到此供应商，再应用到线程".into()); }
    if super::driver::driver_for(harness).is_antigravity()
        && !provider_id.is_empty()
        && provider_id != AGY_OFFICIAL
        && !settings.items.iter().any(|p| p.id == provider_id)
    {
        return Err("供应商不存在".into());
    }
    let bindings = lock(&host.store).preference("agySessionProviders").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let runtimes: Vec<_> = {
        let state = lock(&host.state);
        lock(&host.runtimes).iter().filter(|(id, _)| {
            state.sessions.get(*id).is_some_and(|v| v.binding.harness_id == harness &&
                (super::driver::driver_for(harness).is_codex() || bindings.get(*id).and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(settings.active.as_str()) == provider_id))
        }).map(|(id, runtime)| (id.clone(), runtime.clone())).collect()
    };
    let mut guards = Vec::new();
    for (_, runtime) in &runtimes { guards.push(runtime.gate.try_lock().map_err(|_| "线程正在应用配置，请稍后重试")?); }
    if runtimes.iter().any(|(id, _)| host.view(id).map(|v| v.busy() || !v.queue.is_empty()).unwrap_or(true)) { return Err("相关线程正在运行，请等待任务结束后应用".into()); }
    for (id, _) in &runtimes { host.stop_runtime(id)?; }
    Ok(runtimes.iter().map(|(id, _)| id.clone()).collect())
}

async fn set_codex_model(host: &Host, id: &str, runtime: &Arc<Runtime>, model: &str) -> Result<(), String> {
    let view = host.view(id)?;
    let config_id = view.config_options.iter().find(|v| v.get("category").and_then(Value::as_str) == Some("model") || v.get("id").and_then(Value::as_str) == Some("model")).and_then(|v| v.get("id")).and_then(Value::as_str).unwrap_or("");
    if config_id.is_empty() {
        let native = lock(&runtime.native_id).clone();
        runtime.bridge.request("session/set_model", json!({"sessionId":native,"modelId":model}), Duration::from_secs(120)).await?;
        host.update(id, Some(&runtime.instance), |v| v.model = v.models.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(model)).cloned());
    } else {
        host.set_acp_config(id, runtime, config_id, model).await?;
    }
    Ok(())
}

pub async fn activate(host: &Arc<Host>, harness: &str, id: &str) -> Result<Value, String> {
    let is_agy = super::driver::driver_for(harness).is_antigravity();
    let effective_id = if is_agy && (id.is_empty() || id == AGY_OFFICIAL) {
        AGY_OFFICIAL
    } else {
        id
    };
    let mut settings = read(host, harness)?;
    let next = if effective_id.is_empty() || (is_agy && effective_id == AGY_OFFICIAL) {
        None
    } else {
        Some(
            settings
                .items
                .iter()
                .find(|p| p.id == effective_id)
                .cloned()
                .ok_or("供应商不存在")?,
        )
    };
    if let Some(ref provider) = next { secrets::get(&provider.id)?.ok_or("供应商密钥不存在")?; }
    let previous = settings.items.iter().find(|p| p.id == settings.active).cloned();
    if super::driver::driver_for(harness).is_codex() {
        let runtimes: Vec<_> = { let state = lock(&host.state); lock(&host.runtimes).iter().filter(|(id, _)| state.sessions.get(*id).is_some_and(|v| v.binding.harness_id == harness)).map(|(id, r)| (id.clone(), r.clone())).collect() };
        let mut guards = Vec::new();
        for (_, runtime) in &runtimes { guards.push(runtime.gate.try_lock().map_err(|_| "会话正在应用配置，请稍后切换")?); }
        if runtimes.iter().any(|(id, _)| host.view(id).map(|v| v.busy() || !v.queue.is_empty()).unwrap_or(true)) { return Err("Codex 有运行中的会话，请等待完成后切换".into()); }
        let mut applied: Vec<(String, Arc<Runtime>, Option<String>)> = Vec::new();
        for (id, runtime) in &runtimes {
            let old_model = host.view(id)?.model.as_ref().and_then(|v| v.get("id")).and_then(Value::as_str).map(str::to_string);
            let change = async {
                apply_codex(runtime, next.as_ref()).await?;
                if let Some(provider) = &next {
                    set_codex_model(host, id, runtime, &provider.model).await?;
                }
                Ok::<(), String>(())
            }.await;
            if let Err(error) = change {
                let mut rollback_failed = false;
                applied.push((id.clone(), runtime.clone(), old_model));
                for (session, done, model) in &applied {
                    if apply_codex(done, previous.as_ref()).await.is_err() || match model { Some(model) => set_codex_model(host, session, done, model).await.is_err(), None => false } {
                        rollback_failed = true;
                        let _ = host.stop_runtime(session);
                    }
                }
                return Err(if rollback_failed { format!("切换失败：{error}；部分会话回滚失败，请重新连接") } else { format!("切换失败，已恢复原供应商：{error}") });
            }
            applied.push((id.clone(), runtime.clone(), old_model));
        }
        settings.active = id.into();
        if let Err(error) = write(host, harness, &settings) {
            for (session, runtime, model) in &applied {
                if apply_codex(runtime, previous.as_ref()).await.is_err() || match model { Some(model) => set_codex_model(host, session, runtime, model).await.is_err(), None => false } { let _ = host.stop_runtime(session); }
            }
            return Err(format!("保存供应商选择失败：{error}"));
        }
        drop(guards);
        return list(host, harness);
    }
    settings.active = effective_id.into();
    write(host, harness, &settings)?;
    let result = list(host, harness);
    if is_agy {
        refresh_agy_session_models(host);
    }
    result
}

#[cfg(test)]
pub(super) fn refresh_agy_session_models_for_test(host: &Host) {
    refresh_agy_session_models(host);
}

fn refresh_agy_session_models(host: &Host) {
    let ids: Vec<String> = {
        let state = lock(&host.state);
        state
            .sessions
            .iter()
            .filter(|(_, v)| super::driver::driver_for(&v.binding.harness_id).is_antigravity())
            .map(|(id, _)| id.clone())
            .collect()
    };
    for sid in ids {
        let Ok(view) = host.view(&sid) else { continue };
        if view.instance_id.is_none() && view.config_options.is_empty() {
            host.refresh_acp_offline_choices(&sid);
            continue;
        }
        if view.config_options.is_empty() && view.models.is_empty() {
            continue;
        }
        let native = view.binding.native_session_id.is_some();
        let (label, allowed) = acp_provider_scope(host, &sid, "acp:antigravity", native);
        host.update(&sid, None, |v| {
            super::acp::refresh_view_provider_scope(v, &label, allowed.as_deref());
        });
    }
}

#[cfg(test)]
mod agy_gateway_tests {
    use super::*;

    #[test]
    fn agy_profile_uses_private_gateway_config_and_unlinks_legacy_junctions() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("host/agent-providers/agy/p1");
        let shared_config = tmp.path().join("home/.gemini/config");
        let shared_cli_dir = tmp.path().join("home/.gemini/antigravity-cli");
        std::fs::create_dir_all(&shared_cli_dir).unwrap();
        std::fs::create_dir_all(shared_cli_dir.join("conversations")).unwrap();
        std::fs::write(shared_cli_dir.join("conversations/keep.db"), b"keep").unwrap();
        write_json_if_changed(
            &shared_cli_dir.join("settings.json"),
            &json!({"modelProvider": "gemini", "model": "old-model", "theme": "dark"}),
        )
        .unwrap();

        std::fs::create_dir_all(shared_config.join("skills/demo")).unwrap();
        std::fs::write(shared_config.join("skills/demo/SKILL.md"), "demo").unwrap();
        std::fs::write(shared_config.join("mcp_config.json"), r#"{"mcpServers":{}}"#).unwrap();
        let original_shared = r#"{
  "plugins": { "swarm": { "enabled": true } },
  "gateway": { "enabled": false, "url": "https://old.example" },
  "caCertPath": "/old/ca.pem"
}"#;
        std::fs::write(shared_config.join("config.json"), original_shared).unwrap();

        let app_dir = dir.join("antigravity-cli");
        ensure_dir_link(&shared_config, &dir.join("config"), "link config").unwrap();

        let provider = Provider {
            id: "p1".into(),
            name: "Relay".into(),
            base_url: "https://relay.example/v1beta/".into(),
            model: "gemini-2.5-pro".into(),
            models: vec!["gemini-2.5-pro".into(), "gemini-2.5-flash".into()],
        };
        let gateway_url = normalize_agy_base_url(&provider.base_url);

        // Unmigrated real conversations must refuse silently linking/deleting.
        std::fs::create_dir_all(app_dir.join("conversations")).unwrap();
        std::fs::write(app_dir.join("conversations/legacy.db"), b"legacy").unwrap();
        assert!(prepare_agy_profile_dir(&dir, &shared_config, &shared_cli_dir, &provider, &gateway_url, "secret-key").is_err());
        assert!(app_dir.join("conversations/legacy.db").is_file(), "legacy db must stay untouched");

        // Once empty, linking to shared CLI dir succeeds and isolates only config/.
        std::fs::remove_file(app_dir.join("conversations/legacy.db")).unwrap();
        prepare_agy_profile_dir(&dir, &shared_config, &shared_cli_dir, &provider, &gateway_url, "secret-key").unwrap();

        assert!(is_dir_link(&app_dir), "antigravity-cli must link to shared CLI dir");
        assert!(shared_cli_dir.join("conversations/keep.db").is_file(), "linking must preserve shared target files");
        assert!(!is_dir_link(&dir.join("config")), "private config/ must become a real directory");
        assert!(dir.join("config/skills/demo/SKILL.md").is_file(), "shared skills must stay linked");
        assert!(dir.join("config/mcp_config.json").is_file(), "shared mcp_config.json must stay synced");

        let cli_settings: Value = serde_json::from_slice(&std::fs::read(shared_cli_dir.join("settings.json")).unwrap()).unwrap();
        assert!(cli_settings.get("modelProvider").is_none());
        assert!(cli_settings.get("model").is_none());
        assert_eq!(cli_settings["theme"], "dark");

        let shared_after = std::fs::read_to_string(shared_config.join("config.json")).unwrap();
        assert_eq!(shared_after, original_shared, "shared ~/.gemini/config/config.json must stay untouched");

        let private_cfg: Value = serde_json::from_slice(&std::fs::read(dir.join("config/config.json")).unwrap()).unwrap();
        assert_eq!(private_cfg["plugins"]["swarm"]["enabled"], true);
        assert!(private_cfg.get("caCertPath").is_none());
        assert_eq!(
            private_cfg["gateway"],
            json!({
                "enabled": true,
                "url": "https://relay.example",
                "apiKey": "secret-key",
                "wireProtocol": "genai",
                "customHeaders": { "x-goog-api-key": "secret-key" }
            })
        );
        assert_eq!(
            private_cfg["models"],
            json!({
                "defaultModelId": "gemini-2.5-pro",
                "list": [
                    { "modelId": "gemini-2.5-pro", "displayName": "Gemini 2.5 Pro" },
                    { "modelId": "gemini-2.5-flash", "displayName": "Gemini 2.5 Flash" }
                ]
            })
        );
    }

    #[test]
    fn formats_agy_display_names_without_channel_suffixes() {
        assert_eq!(agy_model_display_name("gemini-4-hydrogen-GLOBALAI_GEMINI"), "Gemini 4 Hydrogen");
        assert_eq!(agy_model_display_name("gemini-4-carbon-GLOBALAI_GEMINI"), "Gemini 4 Carbon");
        assert_eq!(agy_model_display_name("gemini-2.5-pro"), "Gemini 2.5 Pro");
        assert_eq!(agy_model_display_name("gpt-5.4"), "GPT 5.4");
        assert_eq!(agy_model_display_name("O3"), "O3");
    }

    #[test]
    fn normalize_agy_base_url_strips_v1_and_v1beta_once() {
        assert_eq!(normalize_agy_base_url("https://relay.example/"), "https://relay.example");
        assert_eq!(normalize_agy_base_url("https://relay.example/v1/"), "https://relay.example");
        assert_eq!(normalize_agy_base_url("https://relay.example/v1beta/"), "https://relay.example");
        assert_eq!(normalize_agy_base_url("https://proxy.example/custom/v1beta"), "https://proxy.example/custom");
        assert_eq!(normalize_agy_base_url("https://relay.example/v1/v1"), "https://relay.example/v1");
    }
}
