use super::super::{bridge::lock, coordinator::{Host, Runtime}, protocol::*, providers};
use super::antigravity::{apply_provider_scope_with_preferred, strip_models_prefix};
use super::codex::codex_effort_from_model_id;
use super::protocol::{apply_config, TIMEOUT};
use serde_json::{json, Value};
use std::sync::Arc;

impl Host {
    pub(in crate::agent_host) fn refresh_acp_offline_choices(&self, id: &str) {
        let Ok(current_view) = self.view(id) else {
            return;
        };
        let harness = current_view.binding.harness_id.clone();
        if current_view.instance_id.is_some()
            || !super::super::driver::driver_for(&harness).uses_managed_provider_catalog()
        {
            return;
        }
        let native = current_view.binding.native_session_id.is_some();
        let harness_prefs = self.harness_preferences(&harness);
        let prefs = current_view.binding.preferences.clone();
        let saved_model = prefs.model_id.as_deref().filter(|s| !s.is_empty());
        let fresh_harness_model = (!native)
            .then_some(harness_prefs.model_id.as_deref())
            .flatten()
            .filter(|s| !s.is_empty());

        let (provider_label, default_model, configured_ids) = if super::super::driver::driver_for(&harness).is_antigravity() {
            match providers::agy_for_session(self, id, native) {
                Ok(Some(provider)) => (provider.name, provider.model, provider.models),
                _ => return,
            }
        } else {
            providers::codex_offline_catalog(self)
        };

        let mut model_ids: Vec<String> = Vec::new();
        let mut push_id = |candidate: &str| {
            let clean = strip_models_prefix(candidate);
            if !clean.is_empty() && !model_ids.iter().any(|existing| existing == clean) {
                model_ids.push(clean.to_string());
            }
        };
        for item in &configured_ids {
            push_id(item);
        }
        push_id(&default_model);
        if let Some(candidate) = saved_model.or(fresh_harness_model) {
            push_id(candidate);
        }

        let models: Vec<Value> = model_ids
            .iter()
            .map(|mid| {
                let name = if super::super::driver::driver_for(&harness).is_antigravity() {
                    providers::agy_model_display_name(mid)
                } else {
                    mid.clone()
                };
                json!({
                    "id": mid,
                    "name": name,
                    "provider": provider_label,
                    "configId": "model",
                })
            })
            .collect();

        let preferred_id = saved_model
            .or_else(|| {
                let trimmed = default_model.trim();
                (!trimmed.is_empty()).then_some(trimmed)
            })
            .or(fresh_harness_model);
        let selected_model = preferred_id
            .and_then(|target| {
                let clean = strip_models_prefix(target);
                models
                    .iter()
                    .find(|m| {
                        text(m, "id").eq_ignore_ascii_case(clean)
                            || text(m, "name").eq_ignore_ascii_case(clean)
                    })
                    .cloned()
            })
            .or_else(|| models.first().cloned());

        let selected_model_id = selected_model.as_ref().map(|m| text(m, "id"));

        self.update(id, None, |v| {
            if v.instance_id.is_some() {
                return;
            }
            v.models = models;
            v.model = selected_model;
            v.capabilities.supports_images = true;
            v.capabilities.supports_model_selection = !v.models.is_empty() || v.model.is_some();
            if v.thinking_levels.is_empty() {
                v.thinking_levels = ["low", "medium", "high", "xhigh"]
                    .into_iter()
                    .map(str::to_string)
                    .collect();
            }
            let desired_thinking = prefs
                .thinking_level
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    (!native)
                        .then_some(harness_prefs.thinking_level.as_deref())
                        .flatten()
                        .filter(|s| !s.is_empty())
                });
            if let Some(level) = desired_thinking
                .filter(|l| v.thinking_levels.iter().any(|t| t == *l))
            {
                v.thinking_level = level.to_string();
            } else if super::super::driver::driver_for(&harness).is_codex() {
                if let Some(level) = selected_model_id
                    .as_deref()
                    .and_then(codex_effort_from_model_id)
                    .filter(|l| v.thinking_levels.iter().any(|t| t == l))
                {
                    v.thinking_level = level;
                } else if v.thinking_level.is_empty()
                    || !v.thinking_levels.contains(&v.thinking_level)
                {
                    v.thinking_level = "medium".into();
                }
            } else if v.thinking_level.is_empty()
                || !v.thinking_levels.contains(&v.thinking_level)
            {
                v.thinking_level = "medium".into();
            }
            v.capabilities.supports_thinking = v.thinking_levels.len() > 1;
        });
    }

    pub async fn set_acp_config(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        config_id: &str,
        value: &str,
    ) -> Result<Value, String> {
        let native = lock(&runtime.native_id).clone().ok_or("会话尚未初始化")?;
        let response = if config_id == "$mode" {
            runtime
                .bridge
                .request(
                    "session/set_mode",
                    json!({"sessionId":native,"modeId":value}),
                    TIMEOUT,
                )
                .await?
        } else {
            runtime
                .bridge
                .request(
                    "session/set_config_option",
                    json!({"sessionId":native,"configId":config_id,"value":value}),
                    TIMEOUT,
                )
                .await?
        };
        let (provider_label, allowed_models) = self.view(id).ok().map_or_else(
            || (String::new(), None),
            |v| {
                providers::acp_provider_scope(
                    self,
                    id,
                    &v.binding.harness_id,
                    v.binding.native_session_id.is_some(),
                )
            },
        );
        self.update(id, Some(&runtime.instance), |v| {
            let previous_model_id = v
                .model
                .as_ref()
                .map(|m| text(m, "id"))
                .filter(|s| !s.is_empty());
            if let Some(config) = response.get("configOptions").and_then(Value::as_array) {
                apply_config(v, config.clone());
            } else if let Some(option) = v
                .config_options
                .iter_mut()
                .find(|c| text(c, "id") == config_id)
            {
                option["currentValue"] = json!(value);
                let config = v.config_options.clone();
                apply_config(v, config);
            }
            if !provider_label.is_empty() {
                apply_provider_scope_with_preferred(
                    v,
                    &provider_label,
                    allowed_models.as_deref(),
                    None,
                    previous_model_id.as_deref(),
                );
            }
        });
        Ok(response)
    }

    pub(in crate::agent_host) async fn apply_thinking_fallback(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        level: &str,
    ) -> Result<Value, String> {
        let view = self.view(id)?;
        let thought_config_id = view
            .config_options
            .iter()
            .find(|c| {
                matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                    || text(c, "id").contains("thinking")
                    || text(c, "id") == "thought_level"
            })
            .map(|c| text(c, "id"))
            .unwrap_or_default();
        if !thought_config_id.is_empty() {
            return self
                .set_acp_config(id, runtime, &thought_config_id, level)
                .await;
        }
        if crate::agent_host::driver::driver_for(&view.binding.harness_id).is_antigravity() {
            if let Some(relay) = runtime.acp_state().and_then(|acp| acp.agy_relay.as_ref()) {
                relay.set_thinking_level(Some(level));
            }
            self.update(id, Some(&runtime.instance), |v| {
                v.thinking_level = level.to_string();
            });
            return Ok(json!({ "ok": true }));
        }
        let native = lock(&runtime.native_id).clone().ok_or("会话尚未初始化")?;
        if let Some(model_id) = view
            .model
            .as_ref()
            .map(|m| text(m, "id"))
            .filter(|s| !s.is_empty())
        {
            let base = model_id.split('/').next().unwrap_or(&model_id);
            let tiered = format!("{base}/{level}");
            if let Ok(res) = runtime
                .bridge
                .request(
                    "session/set_model",
                    json!({ "sessionId": native, "modelId": tiered }),
                    TIMEOUT,
                )
                .await
            {
                self.update(id, Some(&runtime.instance), |v| {
                    v.thinking_level = level.to_string();
                });
                return Ok(res);
            }
        }
        self.update(id, Some(&runtime.instance), |v| {
            v.thinking_level = level.to_string();
        });
        Ok(json!({ "ok": true }))
    }
}
