//! Latest chooser metadata is independent of a process's loaded model registry.
use super::{
    bridge::{lock, Wire},
    coordinator::{Host, Runtime},
    native_pi::public_model,
    pi_settings,
    protocol::*,
};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc, time::Duration};

#[derive(Clone, Default)]
pub(super) struct ModelCatalog {
    pub config: Value,
    pub models: Vec<Value>,
    pub revision: String,
    pub version: u64,
    pub error: Option<String>,
}

pub(super) fn same_model(left: &Value, right: &Value) -> bool {
    text(left, "id") == text(right, "id")
        && text(left, "provider") == text(right, "provider")
}

fn configured_model<'a>(config: &'a Value, model: &Value) -> Option<&'a Value> {
    config["providers"][text(model, "provider")]["models"].as_array()?
        .iter().find(|entry| text(entry, "id") == text(model, "id"))
}

/// Keep provenance after a process closes, so a deleted custom model cannot return as a built-in.
pub(super) fn loaded_models(models: &[Value], config: Option<&Value>) -> Vec<Value> {
    models.iter().map(|entry| {
        let mut model = public_model(entry);
        model["_configured"] = json!(config.is_some_and(|config| configured_model(config, entry).is_some()));
        model
    }).collect()
}

/// Whitelist chooser metadata; credentials and request headers never enter a session view.
pub(super) fn configured_models(config: &Value) -> Result<Vec<Value>, String> {
    if !config.is_object() { return Err("模型配置根节点必须是对象".into()); }
    let Some(providers) = config.get("providers") else { return Ok(Vec::new()) };
    let providers = providers.as_object().ok_or("providers 必须是对象")?;
    let mut output = Vec::new();
    let mut identities = HashSet::new();
    for (provider, settings) in providers {
        if provider.trim().is_empty() || !settings.is_object() {
            return Err("服务商名称不能为空，服务商配置必须是对象".into());
        }
        let Some(models) = settings.get("models") else { continue };
        let models = models.as_array().ok_or("服务商 models 必须是数组")?;
        for entry in models {
            let id = entry.get("id").and_then(Value::as_str).filter(|id| !id.trim().is_empty())
                .ok_or("每个模型必须具有非空的 id")?;
            if !identities.insert((provider.clone(), id.to_owned())) {
                return Err(format!("模型配置包含重复模型：{provider} / {id}"));
            }
            let mut model = public_model(entry);
            model["provider"] = json!(provider);
            if model.get("name").and_then(Value::as_str).is_none() { model["name"] = json!(id); }
            output.push(model);
        }
    }
    Ok(output)
}

fn read_catalog() -> Result<ModelCatalog, String> {
    let file = pi_settings::read_models()?;
    let content = file["content"].as_str().unwrap_or("{\"providers\":{}}");
    let config: Value = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("模型配置格式错误：{error}"))?;
    let models = configured_models(&config)?;
    Ok(ModelCatalog {
        revision: super::auth::hash(&config.to_string()),
        config, models, version: 0, error: None,
    })
}

impl Host {
    /// Serialize reads, retain the last good catalog on failure, and publish only changes.
    pub(super) fn refresh_pi_model_catalog(&self) -> Result<ModelCatalog, String> {
        let (snapshot, changed) = {
            let mut cache = lock(&self.pi_model_catalog);
            match read_catalog() {
                Ok(mut next) => {
                    let changed = cache.revision != next.revision || cache.error.is_some();
                    next.version = cache.version + u64::from(changed);
                    *cache = next;
                    (cache.clone(), changed)
                }
                Err(error) => {
                    let changed = cache.error.as_ref() != Some(&error);
                    cache.version += u64::from(changed);
                    cache.error = Some(error);
                    (cache.clone(), changed)
                }
            }
        };
        if changed {
            if super::pi_rust_install::resolve(&self.directory).is_ok()
                || super::pi_rust_install::profile_dir(&self.directory).exists()
            {
                let _ = super::pi_rust_install::sync_models(&self.directory);
            }
            let ids: Vec<String> = lock(&self.state).sessions.values()
                .filter(|view| matches!(view.binding.harness_id.as_str(), "pi" | "pi-rust")
                    && (view.instance_id.is_some() || !view.models.is_empty()))
                .map(|view| view.binding.id.clone()).collect();
            for id in ids { self.publish_pi_model_choices(&id, &snapshot); }
        }
        if let Some(error) = &snapshot.error { return Err(error.clone()); }
        Ok(snapshot)
    }

    pub(super) fn refresh_pi_model_choices(&self, id: &str) {
        let snapshot = lock(&self.pi_model_catalog).clone();
        self.publish_pi_model_choices(id, &snapshot);
    }

    fn publish_pi_model_choices(&self, id: &str, catalog: &ModelCatalog) {
        let runtime = lock(&self.runtimes).get(id).cloned();
        let started = runtime
            .as_ref()
            .and_then(|runtime| runtime.pi_state())
            .and_then(|pi| pi.models_at_start.as_ref());
        let pending = runtime.as_ref().map(|runtime| lock(&runtime.pending_config).clone());
        let harness_prefs = self
            .view(id)
            .ok()
            .map(|view| self.harness_preferences(&view.binding.harness_id));
        self.update(id, None, |view| {
            if !matches!(view.binding.harness_id.as_str(), "pi" | "pi-rust")
                || view.model_catalog_version > catalog.version { return; }
            view.model_catalog_version = catalog.version;
            view.model_catalog_error = catalog.error.clone();
            // An invalid edit must not clear the last usable chooser, including native models.
            if catalog.revision.is_empty() { return; }
            let mut choices = catalog.models.clone();
            for native in &view.runtime_models {
                if let Some(configured) = choices.iter_mut().find(|entry| same_model(entry, native)) {
                    let mut merged = public_model(native).as_object().cloned().unwrap_or_default();
                    merged.extend(configured.as_object().cloned().unwrap_or_default());
                    *configured = Value::Object(merged);
                } else if native["_configured"] != true
                    && started.is_none_or(|config| configured_model(config, native).is_none()) {
                    choices.push(public_model(native));
                }
            }
            for model in &mut choices {
                let provider = text(model, "provider");
                let id = text(model, "id");
                let overrides = &catalog.config["providers"][&provider]["modelOverrides"][&id];
                if let (Some(fields), Some(overrides)) = (model.as_object_mut(), public_model(overrides).as_object()) {
                    fields.extend(overrides.clone());
                    fields.insert("provider".into(), json!(provider));
                    fields.insert("id".into(), json!(id));
                }
                let loaded = view.runtime_models.iter().any(|entry| same_model(entry, model));
                let changed = started.is_some_and(|config| {
                    pi_settings::model_fingerprint(config, &text(model, "provider"), &text(model, "id"))
                        != pi_settings::model_fingerprint(&catalog.config, &text(model, "provider"), &text(model, "id"))
                });
                model["requiresReload"] = json!(runtime.is_some() && (!loaded || changed));
            }
            view.models = choices;
            if let Some(pending) = &pending { pending.overlay_on_view(view); }
            if view.model.is_none() && runtime.is_none() {
                let preferred = harness_prefs.as_ref().and_then(|prefs| {
                    let model_id = prefs.model_id.as_deref().filter(|s| !s.is_empty())?;
                    view.models.iter().find(|entry| {
                        text(entry, "id") == model_id
                            && prefs
                                .model_provider
                                .as_deref()
                                .filter(|s| !s.is_empty())
                                .is_none_or(|p| text(entry, "provider") == p)
                    })
                });
                view.model = preferred.or_else(|| view.models.first()).cloned();
            }
            if runtime.is_none() && view.thinking_levels.is_empty() {
                view.thinking_levels = ["off", "minimal", "low", "medium", "high", "xhigh"]
                    .into_iter()
                    .map(str::to_string)
                    .collect();
                if view.thinking_level.is_empty() {
                    if let Some(level) = harness_prefs
                        .as_ref()
                        .and_then(|p| p.thinking_level.as_deref())
                        .filter(|l| view.thinking_levels.iter().any(|v| v == l))
                    {
                        view.thinking_level = level.to_string();
                    }
                }
                view.capabilities.supports_thinking = true;
            }
            if let Some(selected) = &view.model {
                if let Some(current) = view.models.iter().find(|entry| same_model(entry, selected)) {
                    view.model = Some(current.clone());
                    view.model_selection_error = None;
                } else if view.instance_id.is_some() && view.state != "starting" {
                    view.model_selection_error = Some("所选模型已不在当前配置中，请重新选择；当前回合不受影响".into());
                }
            }
            let different = runtime.is_some()
                && view.model.as_ref().is_some_and(|selected| {
                    view.active_model.as_ref().is_none_or(|active| !same_model(active, selected))
                        || selected["requiresReload"] == true
                });
            view.model_pending = different || pending.as_ref().is_some_and(|pending| !pending.is_empty());
            if runtime.is_none() {
                if let Some(input) = view
                    .model
                    .as_ref()
                    .and_then(|m| m.get("input"))
                    .and_then(Value::as_array)
                {
                    view.capabilities.supports_images = input.iter().any(|v| v == "image");
                }
            }
            view.capabilities.supports_model_selection = true;
        });
    }

    pub(super) async fn select_pi_model(
        self: &Arc<Self>, id: &str, payload: &Value,
    ) -> Result<Value, String> {
        let _providers = self.provider_gate.read().await;
        self.refresh_pi_model_catalog()?;
        self.refresh_pi_model_choices(id);
        let wanted = json!({"provider": text(payload, "provider"), "id": text(payload, "modelId")});
        let selected = self.view(id)?.models.into_iter().find(|entry| same_model(entry, &wanted))
            .ok_or("模型已不在最新配置目录中，请刷新后重新选择")?;
        if self.view(id)?.instance_id.is_none() {
            if super::driver::driver_for(&self.view(id)?.binding.harness_id).is_managed_pi() {
                self.check_pi_rust_provider_concurrency(id, Some(&text(&selected, "provider")))?;
            }
            self.record_session_preference(id, true, |prefs| {
                prefs.model_provider = Some(text(&selected, "provider"));
                prefs.model_id = Some(text(&selected, "id"));
            })?;
            self.update(id, None, |view| {
                if let Some(input) = selected.get("input").and_then(Value::as_array) {
                    view.capabilities.supports_images = input.iter().any(|v| v == "image");
                }
                view.model = Some(selected.clone());
                view.model_pending = false;
                view.model_selection_error = None;
            });
            return Ok(json!({ "deferred": false, "model": selected }));
        }
        let runtime = self.start_runtime(id, false, false, None).await?;
        let profile = if super::driver::driver_for(&self.view(id)?.binding.harness_id).is_managed_pi() {
            Some(self.pi_rust_profile.lock().await)
        } else { None };
        let gate = runtime.gate.lock().await;
        if self.view(id)?.instance_id.as_deref() != Some(&runtime.instance) {
            return Err("会话运行实例已变化，请重新选择模型".into());
        }
        self.refresh_pi_model_catalog()?;
        self.refresh_pi_model_choices(id);
        let selected = self.view(id)?.models.into_iter().find(|entry| same_model(entry, &wanted))
            .ok_or("模型配置已变化，请重新选择模型")?;
        if profile.is_some() {
            self.check_pi_rust_provider_concurrency(id, Some(&text(&selected, "provider")))?;
        }
        let provider = text(&selected, "provider");
        let model_id = text(&selected, "id");
        self.record_session_preference(id, true, |prefs| {
            prefs.model_provider = Some(provider.clone());
            prefs.model_id = Some(model_id.clone());
        })?;
        lock(&runtime.pending_config).model = Some((provider, model_id));
        self.update(id, Some(&runtime.instance), |view| {
            view.model = Some(selected);
            view.model_pending = true;
            view.model_selection_error = None;
            view.error = None;
        });
        let busy = self.view(id)?.busy();
        drop(gate);
        drop(profile);
        if !busy {
            let result = async {
                let runtime = self.prepare_pi_model_runtime(id, runtime).await?;
                let _gate = runtime.gate.lock().await;
                if !self.view(id)?.busy() { self.apply_pending_config(id, &runtime).await?; }
                Ok::<(), String>(())
            }.await;
            if let Err(error) = result {
                self.update(id, None, |view| {
                    view.error = Some(error.clone());
                    if !view.queue.is_empty() {
                        view.queue_paused = true;
                    }
                });
                return Err(error);
            }
        }
        self.refresh_pi_model_choices(id);
        let view = self.view(id)?;
        Ok(json!({"deferred": view.model_pending, "model": view.model}))
    }

    /// Run only at a turn boundary. Selection during a turn never changes that turn's process.
    pub(super) async fn prepare_pi_model_runtime(
        self: &Arc<Self>, id: &str, mut runtime: Arc<Runtime>,
    ) -> Result<Arc<Runtime>, String> {
        if runtime.bridge.wire != Wire::Pi { return Ok(runtime); }
        for attempt in 0..2 {
            let profile = if super::driver::driver_for(&self.view(id)?.binding.harness_id).is_managed_pi() {
                Some(self.pi_rust_profile.lock().await)
            } else { None };
            let gate = tokio::time::timeout(Duration::from_secs(12), runtime.gate.lock())
                .await.map_err(|_| "等待 Pi 会话配置超时，消息未发送")?;
            let view = self.view(id)?;
            if view.instance_id.as_deref() != Some(&runtime.instance) {
                drop(gate);
                drop(profile);
                runtime = self.start_runtime(id, false, false, None).await?;
                continue;
            }
            if view.busy() { return Ok(runtime.clone()); }
            let catalog = self.refresh_pi_model_catalog()?;
            self.refresh_pi_model_choices(id);
            let view = self.view(id)?;
            if let Some(error) = view.model_selection_error { return Err(error); }
            let selected = view.model.as_ref().ok_or("没有可用模型，请先选择模型；消息未发送")?;
            let provider = text(selected, "provider");
            let model_id = text(selected, "id");
            if profile.is_some() { self.check_pi_rust_provider_concurrency(id, Some(&provider))?; }
            let loaded = view.runtime_models.iter().any(|entry| same_model(entry, selected));
            let started = runtime
                .pi_state()
                .and_then(|pi| pi.models_at_start.as_ref())
                .ok_or("Pi 进程配置记录缺失，请重新连接")?;
            let resource_changed = pi_settings::model_fingerprint(started, &provider, &model_id)
                != pi_settings::model_fingerprint(&catalog.config, &provider, &model_id);
            let newly_added = configured_model(started, selected).is_none()
                && configured_model(&catalog.config, selected).is_some();
            if !loaded && !newly_added && !resource_changed {
                return Err("运行器没有加载所选模型，请检查模型配置及认证信息；消息未发送".into());
            }
            if (loaded || !newly_added) && !resource_changed {
                if view.active_model.as_ref().is_none_or(|active| !same_model(active, selected)) {
                    lock(&runtime.pending_config).model = Some((provider, model_id));
                }
                return Ok(runtime.clone());
            }
            if attempt != 0 {
                return Err("模型配置在连接期间发生变化，请重试；消息未发送".into());
            }
            let pending = lock(&runtime.pending_config).clone();
            self.record_session_preference(id, false, |prefs| {
                prefs.model_provider = Some(provider.clone());
                prefs.model_id = Some(model_id.clone());
            })?;
            self.stop_runtime_with_queue(id, true)?;
            drop(gate);
            drop(profile);
            runtime = match self.start_runtime(id, false, false, None).await {
                Ok(replacement) => replacement,
                Err(error) => {
                    self.update(id, None, |view| {
                        if !view.queue.is_empty() {
                            view.queue_paused = true;
                        }
                        view.error = Some(error.clone());
                    });
                    return Err(error);
                }
            };
            // Startup applies the saved target. Do not restore an older model choice
            // over a selection made while the replacement was connecting.
            let _gate = runtime.gate.lock().await;
            let current = self.view(id)?;
            let mut waiting = lock(&runtime.pending_config);
            if waiting.thinking.is_none() {
                waiting.thinking = pending.thinking.filter(|level| {
                    current.binding.preferences.thinking_level.as_ref() == Some(level)
                        && current.thinking_level != *level
                });
            }
        }
        Err("模型配置尚未准备完成，消息未发送".into())
    }
}
