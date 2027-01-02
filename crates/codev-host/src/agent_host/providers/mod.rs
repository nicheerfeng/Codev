pub mod agy_migrate;
mod agy;
mod catalog;
mod codex;
mod loopback;

pub use agy::{
    agy_for_session, agy_global_cli_dir, agy_launch, agy_model_display_name, agy_provider_dir,
    agy_roots, agy_roots_in, agy_session_app_dir, normalize_agy_base_url,
};
#[cfg(test)]
pub(super) use agy::refresh_agy_session_models_for_test;
use agy::{ensure_dir_link, is_dir_link, refresh_agy_session_models};
pub use codex::{apply_codex, apply_codex_bridge, save_codex_native};
use codex::{codex_config_path, codex_native_config, parse_codex_native_config, set_codex_model};
pub(super) use codex::{codex_offline_catalog, codex_official_selected};
pub use loopback::LoopbackRelay;

use super::{
    bridge::lock,
    coordinator::{Host, Runtime},
    driver::{driver_for, ProviderBackend},
    protocol::new_id,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Arc};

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
        ProviderBackend::Codex | ProviderBackend::Antigravity => {
            Ok(format!("providers:{harness}"))
        }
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
    Ok(lock(&host.store)
        .preference(&key)
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default())
}

fn write(host: &Host, harness: &str, settings: &ProviderSettings) -> Result<(), String> {
    lock(&host.store).set_preference(
        &preference(harness)?,
        &serde_json::to_value(settings).map_err(|e| e.to_string())?,
    )
}

#[cfg(windows)]
mod secrets {
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };
    fn target(id: &str) -> Vec<u16> {
        format!("Codev/agent-provider/{id}")
            .encode_utf16()
            .chain(Some(0))
            .collect()
    }
    pub fn get(id: &str) -> Result<Option<String>, String> {
        let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
        if unsafe { CredReadW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            let error = std::io::Error::last_os_error();
            return if error.raw_os_error() == Some(1168) {
                Ok(None)
            } else {
                Err(format!("读取系统凭据失败：{error}"))
            };
        }
        let bytes = unsafe {
            std::slice::from_raw_parts(
                (*credential).CredentialBlob,
                (*credential).CredentialBlobSize as usize,
            )
        }
        .to_vec();
        unsafe { CredFree(credential.cast()) };
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "系统凭据编码无效".into())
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
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err(format!(
                "保存系统凭据失败：{}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    pub fn delete(id: &str) -> Result<(), String> {
        if unsafe { CredDeleteW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(1168) {
                return Err(format!("删除系统凭据失败：{error}"));
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod secrets {
    pub fn get(_: &str) -> Result<Option<String>, String> {
        Err("此平台暂不支持系统凭据存储".into())
    }
    pub fn set(_: &str, _: &str) -> Result<(), String> {
        Err("此平台暂不支持系统凭据存储".into())
    }
    pub fn delete(_: &str) -> Result<(), String> {
        Err("此平台暂不支持系统凭据存储".into())
    }
}

fn validate_base_url(base: &str) -> Result<(), String> {
    let url = url::Url::parse(base).map_err(|_| "Base URL 无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Base URL 必须是无凭据、无查询参数的 HTTP(S) 地址".into());
    }
    Ok(())
}

fn model_catalog(payload: &Value, default_model: &str) -> Vec<String> {
    let mut models = Vec::new();
    for name in std::iter::once(default_model).chain(
        payload["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str),
    ) {
        let name = name.trim();
        if !name.is_empty() && !models.iter().any(|v| v == name) {
            models.push(name.to_owned());
        }
    }
    models
}

pub fn list(host: &Host, harness: &str) -> Result<Value, String> {
    let settings = read(host, harness)?;
    let backend = driver_for(harness).provider_backend();
    let items = settings
        .items
        .iter()
        .map(|p| {
            Ok(json!({
                "id": p.id,
                "name": p.name,
                "baseUrl": p.base_url,
                "model": p.model,
                "models": p.models,
                "hasKey": secrets::get(&p.id)?.is_some()
            }))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let native = (backend == ProviderBackend::Codex).then(|| {
        let mut config = codex_native_config();
        if let Some(id) = config["providerId"].as_str() {
            let models = settings.native_models.get(id).cloned().unwrap_or_default();
            config["models"] = json!(models);
        }
        config
    });
    let can_import = backend == ProviderBackend::Codex
        && !settings.legacy_imported
        && codex_config_path().is_ok_and(|p| p.with_file_name("codev.json").is_file());
    let active = if backend == ProviderBackend::Antigravity
        && (settings.active == AGY_OFFICIAL
            || (settings.active.is_empty() && settings.items.is_empty()))
    {
        AGY_OFFICIAL
    } else if settings.active == CODEX_OFFICIAL {
        CODEX_OFFICIAL
    } else {
        &settings.active
    };
    Ok(json!({ "active": active, "items": items, "native": native, "canImport": can_import }))
}

pub fn catalog_action(
    host: &Host,
    harness: &str,
    payload: &Value,
    action: &str,
) -> Result<Value, String> {
    let id = payload["id"].as_str().unwrap_or_default();
    match action {
        "harness.providers.import"
            if driver_for(harness).provider_backend() == ProviderBackend::Codex =>
        {
            catalog::import_legacy(host)
        }
        "harness.providers.duplicate" => catalog::duplicate(host, harness, id),
        "harness.providers.discover" => catalog::discover(host, harness, id, payload),
        _ => Err("不支持此资源操作".into()),
    }
}

pub fn save(host: &Host, harness: &str, payload: &Value) -> Result<Value, String> {
    let backend = driver_for(harness).provider_backend();
    let mut settings = read(host, harness)?;
    let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
    let id = if id.is_empty() {
        new_id()
    } else if settings.items.iter().any(|p| p.id == id) {
        id.to_string()
    } else {
        return Err("供应商不存在".into());
    };
    let field = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let model = field("model");
    let item = Provider {
        id: id.clone(),
        name: field("name"),
        base_url: field("baseUrl"),
        models: model_catalog(payload, &model),
        model,
    };
    if item.name.is_empty() || item.model.is_empty() {
        return Err("请输入供应商名称和模型".into());
    }
    validate_base_url(&item.base_url)?;
    let key = payload
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if key.contains(['\r', '\n']) {
        return Err("密钥不能包含换行".into());
    }
    if key.is_empty() && secrets::get(&id)?.is_none() {
        return Err("请输入 API Key".into());
    }
    let old_key = if key.is_empty() {
        None
    } else {
        secrets::get(&id)?
    };
    if !key.is_empty() {
        secrets::set(&id, key)?;
    }
    if let Some(old) = settings.items.iter_mut().find(|p| p.id == id) {
        *old = item;
    } else {
        settings.items.push(item);
    }
    if backend == ProviderBackend::Antigravity && settings.active.is_empty() {
        settings.active = id.clone();
    }
    if let Err(error) = write(host, harness, &settings) {
        if !key.is_empty() {
            let restored = match old_key {
                Some(value) => secrets::set(&id, &value),
                None => secrets::delete(&id),
            };
            if restored.is_err() {
                return Err(format!("保存失败：{error}；恢复原凭据失败，请重新填写密钥"));
            }
        }
        return Err(error);
    }
    let result = list(host, harness);
    if backend == ProviderBackend::Antigravity {
        refresh_agy_session_models(host);
    }
    result
}

pub fn remove(host: &Host, harness: &str, id: &str) -> Result<Value, String> {
    let mut settings = read(host, harness)?;
    if !settings.items.iter().any(|p| p.id == id) {
        return Err("资源不存在".into());
    }
    if settings.active == id {
        return Err("请先切换到其他供应商".into());
    }
    let session_ids: std::collections::HashSet<_> =
        lock(&host.state).sessions.keys().cloned().collect();
    if driver_for(harness).provider_backend() == ProviderBackend::Antigravity
        && lock(&host.store)
            .preference("agySessionProviders")
            .and_then(|v| v.as_object().cloned())
            .is_some_and(|m| {
                m.iter()
                    .any(|(session, v)| session_ids.contains(session) && v.as_str() == Some(id))
            })
    {
        return Err("此供应商仍有绑定的 Antigravity 线程，请保留配置以便恢复会话".into());
    }
    settings.items.retain(|p| p.id != id);
    write(host, harness, &settings)?;
    secrets::delete(id)?;
    list(host, harness)
}

pub fn selected(host: &Host, harness: &str) -> Result<Option<Provider>, String> {
    let settings = read(host, harness)?;
    let backend = driver_for(harness).provider_backend();
    if settings.active.is_empty()
        || (backend == ProviderBackend::Codex && settings.active == CODEX_OFFICIAL)
        || (backend == ProviderBackend::Antigravity && settings.active == AGY_OFFICIAL)
    {
        return Ok(None);
    }
    settings
        .items
        .into_iter()
        .find(|p| p.id == settings.active)
        .map(Some)
        .ok_or("当前供应商不存在".into())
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
    let backend = driver_for(harness).provider_backend();
    match acp_session_provider(host, session_id, harness, native) {
        Ok(Some(provider)) => {
            let models = (backend == ProviderBackend::Antigravity && !provider.models.is_empty())
                .then_some(provider.models);
            (provider.name, models)
        }
        _ => {
            let label = match backend {
                ProviderBackend::Antigravity => "Antigravity Official",
                ProviderBackend::Codex if codex_official_selected(host).unwrap_or(false) => {
                    "OpenAI Official"
                }
                _ => harness,
            };
            (label.to_string(), None)
        }
    }
}

pub async fn prepare_reconnect(
    host: &Host,
    harness: &str,
    provider_id: &str,
) -> Result<Vec<String>, String> {
    let backend = driver_for(harness).provider_backend();
    let settings = read(host, harness)?;
    if backend == ProviderBackend::Codex && settings.active != provider_id {
        return Err("请先切换到此供应商，再应用到线程".into());
    }
    if backend == ProviderBackend::Antigravity
        && !provider_id.is_empty()
        && provider_id != AGY_OFFICIAL
        && !settings.items.iter().any(|p| p.id == provider_id)
    {
        return Err("供应商不存在".into());
    }
    let bindings = lock(&host.store)
        .preference("agySessionProviders")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let runtimes: Vec<_> = {
        let state = lock(&host.state);
        lock(&host.runtimes)
            .iter()
            .filter(|(id, _)| {
                state.sessions.get(*id).is_some_and(|v| {
                    v.binding.harness_id == harness
                        && (backend == ProviderBackend::Codex
                            || bindings
                                .get(*id)
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .unwrap_or(settings.active.as_str())
                                == provider_id)
                })
            })
            .map(|(id, runtime)| (id.clone(), runtime.clone()))
            .collect()
    };
    let mut guards = Vec::new();
    for (_, runtime) in &runtimes {
        guards.push(
            runtime
                .gate
                .try_lock()
                .map_err(|_| "线程正在应用配置，请稍后重试")?,
        );
    }
    if runtimes
        .iter()
        .any(|(id, _)| host.view(id).map(|v| v.busy() || !v.queue.is_empty()).unwrap_or(true))
    {
        return Err("相关线程正在运行，请等待任务结束后应用".into());
    }
    for (id, _) in &runtimes {
        host.stop_runtime(id)?;
    }
    Ok(runtimes.iter().map(|(id, _)| id.clone()).collect())
}

pub async fn activate(host: &Arc<Host>, harness: &str, id: &str) -> Result<Value, String> {
    let backend = driver_for(harness).provider_backend();
    let is_agy = backend == ProviderBackend::Antigravity;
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
    if let Some(ref provider) = next {
        secrets::get(&provider.id)?.ok_or("供应商密钥不存在")?;
    }
    let previous = settings
        .items
        .iter()
        .find(|p| p.id == settings.active)
        .cloned();
    if backend == ProviderBackend::Codex {
        let runtimes: Vec<_> = {
            let state = lock(&host.state);
            lock(&host.runtimes)
                .iter()
                .filter(|(id, _)| {
                    state
                        .sessions
                        .get(*id)
                        .is_some_and(|v| v.binding.harness_id == harness)
                })
                .map(|(id, r)| (id.clone(), r.clone()))
                .collect()
        };
        let mut guards = Vec::new();
        for (_, runtime) in &runtimes {
            guards.push(
                runtime
                    .gate
                    .try_lock()
                    .map_err(|_| "会话正在应用配置，请稍后切换")?,
            );
        }
        if runtimes
            .iter()
            .any(|(id, _)| host.view(id).map(|v| v.busy() || !v.queue.is_empty()).unwrap_or(true))
        {
            return Err("Codex 有运行中的会话，请等待完成后切换".into());
        }
        let mut applied: Vec<(String, Arc<Runtime>, Option<String>)> = Vec::new();
        for (id, runtime) in &runtimes {
            let old_model = host
                .view(id)?
                .model
                .as_ref()
                .and_then(|v| v.get("id"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let change = async {
                apply_codex(runtime, next.as_ref()).await?;
                if let Some(provider) = &next {
                    set_codex_model(host, id, runtime, &provider.model).await?;
                }
                Ok::<(), String>(())
            }
            .await;
            if let Err(error) = change {
                let mut rollback_failed = false;
                applied.push((id.clone(), runtime.clone(), old_model));
                for (session, done, model) in &applied {
                    if apply_codex(done, previous.as_ref()).await.is_err()
                        || match model {
                            Some(model) => set_codex_model(host, session, done, model).await.is_err(),
                            None => false,
                        }
                    {
                        rollback_failed = true;
                        let _ = host.stop_runtime(session);
                    }
                }
                return Err(if rollback_failed {
                    format!("切换失败：{error}；部分会话回滚失败，请重新连接")
                } else {
                    format!("切换失败，已恢复原供应商：{error}")
                });
            }
            applied.push((id.clone(), runtime.clone(), old_model));
        }
        settings.active = id.into();
        if let Err(error) = write(host, harness, &settings) {
            for (session, runtime, model) in &applied {
                if apply_codex(runtime, previous.as_ref()).await.is_err()
                    || match model {
                        Some(model) => set_codex_model(host, session, runtime, model).await.is_err(),
                        None => false,
                    }
                {
                    let _ = host.stop_runtime(session);
                }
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
