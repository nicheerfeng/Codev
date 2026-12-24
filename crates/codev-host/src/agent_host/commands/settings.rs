use super::*;

impl Host {
    fn acp_setting_kind(
        view: &SessionView,
        operation: &str,
        payload: &Value,
    ) -> Result<(String, String), String> {
        if operation == "session.commands" {
            return Ok((String::new(), String::new()));
        }
        let config_id = if operation == "session.model" {
            view.config_options
                .iter()
                .find(|c| text(c, "category") == "model" || text(c, "id") == "model")
                .map(|c| text(c, "id"))
                .unwrap_or_default()
        } else if operation == "session.thinking" {
            view.config_options
                .iter()
                .find(|c| {
                    matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                        || text(c, "id").contains("thinking")
                        || text(c, "id") == "thought_level"
                })
                .map(|c| text(c, "id"))
                .unwrap_or_default()
        } else {
            text(payload, "configId")
        };
        let value = if operation == "session.model" {
            text(payload, "modelId")
        } else if operation == "session.thinking" {
            text(payload, "level")
        } else {
            text(payload, "value")
        };
        if config_id.is_empty() && operation == "session.model" {
            return Ok(("__model__".into(), value));
        }
        let driver = driver_for(&view.binding.harness_id);
        if config_id.is_empty()
            && operation == "session.thinking"
            && driver.supports_thinking_fallback()
        {
            if value.is_empty()
                || (!view.thinking_levels.is_empty() && !view.thinking_levels.contains(&value))
            {
                return Err("该模型不支持此思考等级".into());
            }
            return Ok(("__thinking_fallback__".into(), value));
        }
        if config_id.is_empty()
            || !view
                .config_options
                .iter()
                .any(|c| text(c, "id") == config_id)
        {
            return Err("该代理没有声明此配置选项".into());
        }
        Ok((config_id, value))
    }

    #[cfg(test)]
    pub(in crate::agent_host) fn acp_setting_kind_for_test(
        view: &SessionView,
        operation: &str,
        payload: &Value,
    ) -> Result<(String, String), String> {
        Self::acp_setting_kind(view, operation, payload)
    }

    pub(in crate::agent_host) fn queue_session_setting(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        operation: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        if runtime.bridge.wire == Wire::Pi {
            let mut pending = lock(&runtime.pending_config);
            match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if !view
                        .models
                        .iter()
                        .any(|m| text(m, "provider") == provider && text(m, "id") == model)
                    {
                        return Err("模型不在当前 Pi 运行时清单中".into());
                    }
                    pending.model = Some((provider, model));
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    if !view.thinking_levels.contains(&level) {
                        return Err("该模型不支持此思考等级".into());
                    }
                    pending.thinking = Some(level);
                }
                _ => return Err("Pi 使用原生模型和思考等级设置".into()),
            }
            drop(pending);
            self.update(id, Some(&runtime.instance), |v| match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if let Some(found) = v
                        .models
                        .iter()
                        .find(|m| text(m, "provider") == provider && text(m, "id") == model)
                        .cloned()
                    {
                        v.model = Some(found);
                    }
                }
                "session.thinking" => {
                    v.thinking_level = text(payload, "level");
                }
                _ => {}
            });
            return Ok(());
        }
        let (config_id, value) = Self::acp_setting_kind(&view, operation, payload)?;
        let mut pending = lock(&runtime.pending_config);
        match operation {
            "session.model" => {
                pending.model = Some((String::new(), value.clone()));
            }
            "session.thinking" => {
                pending.thinking = Some(value.clone());
            }
            _ => {
                if let Some(existing) = pending.configs.iter_mut().find(|(cid, _)| cid == &config_id)
                {
                    existing.1 = value.clone();
                } else {
                    pending.configs.push((config_id.clone(), value.clone()));
                }
            }
        }
        drop(pending);
        self.update(id, Some(&runtime.instance), |v| {
            if operation == "session.model" {
                if let Some(found) = v.models.iter().find(|m| text(m, "id") == value).cloned() {
                    v.model = Some(found);
                }
            } else if operation == "session.thinking" {
                v.thinking_level = value.clone();
            } else if let Some(opt) = v
                .config_options
                .iter_mut()
                .find(|c| text(c, "id") == config_id)
            {
                if let Some(obj) = opt.as_object_mut() {
                    obj.insert("currentValue".into(), json!(value));
                }
            }
        });
        Ok(())
    }

    pub(in crate::agent_host) async fn apply_session_setting(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        operation: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        if runtime.bridge.wire == Wire::Pi {
            let (method, params) = match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    if !self
                        .view(id)?
                        .models
                        .iter()
                        .any(|m| text(m, "provider") == provider && text(m, "id") == model)
                    {
                        return Err("模型不在当前 Pi 运行时清单中".into());
                    }
                    lock(&runtime.pending_config).model = None;
                    ("set_model", json!({"provider": provider, "modelId": model}))
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    if !self.view(id)?.thinking_levels.contains(&level) {
                        return Err("该模型不支持此思考等级".into());
                    }
                    lock(&runtime.pending_config).thinking = None;
                    ("set_thinking_level", json!({"level": level}))
                }
                "session.compact" => (
                    "compact",
                    json!({"customInstructions": payload.get("instructions")}),
                ),
                "session.commands" => ("get_commands", json!({})),
                _ => return Err("Pi 使用原生模型和思考等级设置".into()),
            };
            if operation == "session.compact" {
                self.update(id, Some(&runtime.instance), |v| {
                    v.state = SessionPhase::Compacting.as_str().into()
                });
            }
            let result = runtime
                .bridge
                .request(
                    method,
                    params,
                    if operation == "session.compact" {
                        Duration::from_secs(3600)
                    } else {
                        Duration::from_secs(12)
                    },
                )
                .await;
            if operation == "session.compact" {
                self.update(id, Some(&runtime.instance), |v| {
                    v.state = SessionPhase::Idle.as_str().into()
                });
            }
            let result = result?;
            self.refresh_pi(id, runtime, operation == "session.compact")
                .await?;
            if operation == "session.model" {
                Ok(json!({"model": self.view(id)?.model}))
            } else {
                Ok(result)
            }
        } else {
            let view = self.view(id)?;
            if operation == "session.compact" {
                return Err("该代理没有声明压缩能力".into());
            }
            if operation == "session.commands" {
                return Ok(json!(view.commands));
            }
            let (config_id, value) = Self::acp_setting_kind(&view, operation, payload)?;
            if config_id == "__model__" {
                lock(&runtime.pending_config).model = None;
                let native = lock(&runtime.native_id).clone();
                let result = runtime
                    .bridge
                    .request(
                        "session/set_model",
                        json!({"sessionId": native, "modelId": value}),
                        QUERY_TIMEOUT,
                    )
                    .await?;
                self.update(id, Some(&runtime.instance), |v| {
                    v.model = v.models.iter().find(|m| text(m, "id") == value).cloned()
                });
                return Ok(result);
            }
            if config_id == "__thinking_fallback__" {
                lock(&runtime.pending_config).thinking = None;
                return self.apply_thinking_fallback(id, runtime, &value).await;
            }
            if operation == "session.model" {
                let model_id = text(payload, "modelId");
                let selected_model = view.models.iter().find(|m| text(m, "id") == model_id);
                let target_value = selected_model
                    .and_then(|m| m.get("acpValue"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| model_id.clone());
                lock(&runtime.pending_config).model = None;
                let res = self
                    .set_acp_config(id, runtime, &config_id, &target_value)
                    .await?;
                if let Some(model_obj) = selected_model.cloned() {
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = Some(model_obj);
                    });
                }
                return Ok(res);
            }
            {
                let mut pending = lock(&runtime.pending_config);
                if operation == "session.thinking" {
                    pending.thinking = None;
                } else {
                    pending.configs.retain(|(cid, _)| cid != &config_id);
                }
            }
            self.set_acp_config(id, runtime, &config_id, &value).await
        }
    }

    pub(in crate::agent_host) fn save_setting_preference(
        &self,
        id: &str,
        wire: Wire,
        view: &SessionView,
        operation: &str,
        payload: &Value,
        save_harness: bool,
    ) -> Result<(), String> {
        if wire == Wire::Pi {
            return match operation {
                "session.model" => {
                    let provider = text(payload, "provider");
                    let model = text(payload, "modelId");
                    self.record_session_preference(id, save_harness, |prefs| {
                        prefs.model_provider = (!provider.is_empty()).then(|| provider.clone());
                        prefs.model_id = (!model.is_empty()).then(|| model.clone());
                    })
                }
                "session.thinking" => {
                    let level = text(payload, "level");
                    self.record_session_preference(id, save_harness, |prefs| {
                        prefs.thinking_level = (!level.is_empty()).then(|| level.clone());
                    })
                }
                _ => Ok(()),
            };
        }
        let (config_id, value) = Self::acp_setting_kind(view, operation, payload)?;
        let is_model = operation == "session.model"
            || config_id == "__model__"
            || view.config_options.iter().any(|c| {
                text(c, "id") == config_id
                    && (text(c, "category") == "model" || text(c, "id") == "model")
            });
        let is_thinking = !is_model
            && (operation == "session.thinking"
                || view.config_options.iter().any(|c| {
                    text(c, "id") == config_id
                        && (matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                            || text(c, "id").contains("thinking")
                            || text(c, "id") == "thought_level")
                }));
        if is_model {
            let provider = text(payload, "provider");
            return self.record_session_preference(id, save_harness, |prefs| {
                prefs.model_id = (!value.is_empty()).then(|| value.clone());
                prefs.model_provider = if !provider.is_empty() {
                    Some(provider.clone())
                } else {
                    Some(view.binding.harness_id.clone())
                };
            });
        }
        if is_thinking {
            return self.record_session_preference(id, save_harness, |prefs| {
                prefs.thinking_level = (!value.is_empty()).then(|| value.clone());
            });
        }
        self.record_session_preference(id, save_harness, |prefs| {
            if value.is_empty() {
                prefs.configs.remove(&config_id);
            } else {
                prefs.configs.insert(config_id.clone(), value.clone());
            }
        })
    }

    pub async fn apply_pending_config(&self, id: &str, runtime: &Arc<Runtime>) -> Result<(), String> {
        let mut pending = std::mem::take(&mut *lock(&runtime.pending_config));
        if pending.is_empty() {
            return Ok(());
        }
        let result = async {
            if let Some((provider, model_id)) = &pending.model {
                self.apply_session_setting(id, runtime, "session.model", &json!({ "provider": provider, "modelId": model_id })).await?;
                pending.model = None;
            }
            if let Some(level) = &pending.thinking {
                self.apply_session_setting(id, runtime, "session.thinking", &json!({ "level": level })).await?;
                pending.thinking = None;
            }
            while let Some((config_id, value)) = pending.configs.first() {
                self.apply_session_setting(id, runtime, "session.config", &json!({ "configId": config_id, "value": value })).await?;
                pending.configs.remove(0);
            }
            Ok(())
        }.await;
        if result.is_err() {
            *lock(&runtime.pending_config) = pending;
        }
        if runtime.bridge.wire == Wire::Pi { self.refresh_pi_model_choices(id); }
        result
    }

}
