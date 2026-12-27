use super::super::{bridge::lock, coordinator::{Host, Runtime}, metadata, protocol::*, providers};
use super::antigravity::{
    antigravity_client_info, apply_provider_scope_to_view, detect_agy_cli_version, parse_semver3,
    resolve_acp_model, split_tiered_model, AcpModelResolution,
};
use super::protocol::{
    apply_session, format_acp_error, options, recoverable_missing_session, with_auth_hint, TIMEOUT,
};
use serde_json::{json, Value};
use std::sync::Arc;

impl Host {
    pub async fn initialize_acp(
        self: &Arc<Self>,
        id: &str,
        runtime: &Arc<Runtime>,
        require_resume: bool,
    ) -> Result<(), String> {
        let harness = self.view(id)?.binding.harness_id;
        let policy = self.host_tools_policy(&harness);
        let is_antigravity = super::super::driver::driver_for(&harness).is_antigravity();
        let client_info = if is_antigravity {
            antigravity_client_info(detect_agy_cli_version().await)
        } else {
            json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
        };
        let initialize = runtime
            .bridge
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": client_info,
                    "clientCapabilities": {
                        "fs": {
                            "readTextFile": !is_antigravity && policy.read != "deny",
                            "writeTextFile": !is_antigravity && policy.write != "deny"
                        },
                        "elicitation": { "form": true },
                        "terminal": false
                    }
                }),
                TIMEOUT,
            )
            .await
            .map_err(|error| {
                with_auth_hint(
                    &harness,
                    format_acp_error(&error, &runtime.bridge.diagnostic_tail()),
                )
            })?;
        if initialize.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
            return Err("代理返回了不兼容的协议版本".into());
        }
        let advertises_steering_rpc = initialize
            .pointer("/_meta/steering/supported")
            .and_then(Value::as_bool)
            .or_else(|| {
                initialize
                    .pointer("/agentCapabilities/_meta/steering/supported")
                    .and_then(Value::as_bool)
            })
            .unwrap_or(false);
        let is_codex = super::super::driver::driver_for(&harness).is_codex();
        let supports_steer = if advertises_steering_rpc {
            true
        } else if is_antigravity {
            initialize
                .pointer("/agentInfo/version")
                .and_then(Value::as_str)
                .and_then(parse_semver3)
                .is_some_and(|v| v >= (1, 5, 0))
        } else {
            is_codex
        };
        if let Some(acp) = runtime.acp_state() {
            acp.supports_steering_rpc
                .store(advertises_steering_rpc, std::sync::atomic::Ordering::Release);
            acp.supports_prompt_steer
                .store(supports_steer, std::sync::atomic::Ordering::Release);
        }
        if super::super::driver::driver_for(&harness).is_codex() {
            if let Some(provider) = providers::selected(self, &harness)? {
                providers::apply_codex(runtime, Some(&provider)).await?;
            }
        }
        let capabilities = initialize
            .get("agentCapabilities")
            .cloned()
            .unwrap_or(Value::Null);
        let supports_load = capabilities
            .get("loadSession")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let supports_resume_cap = capabilities
            .pointer("/sessionCapabilities/resume")
            .is_some_and(|v| !v.is_null());
        let supports_fork_cap = capabilities
            .pointer("/sessionCapabilities/fork")
            .is_some_and(|v| !v.is_null());
        let resume = supports_load || supports_resume_cap;
        let view = self.view(id)?;
        let imported_codex = super::super::driver::driver_for(&harness).is_codex() && view.binding.imported;
        let cwd = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| w.cwd.clone())
            .ok_or("工作目录不存在")?;
        let agy_ver = initialize
            .pointer("/agentInfo/version")
            .and_then(Value::as_str)
            .and_then(super::antigravity::parse_semver3);
        let agy_partial_fork_ok = !super::super::driver::driver_for(&harness).is_antigravity()
            || agy_ver.is_none_or(|ver| ver >= (1, 5, 28));
        self.update(id, Some(&runtime.instance), |v| {
            let base = super::super::driver::driver_for(&harness).baseline_capabilities();
            v.capabilities = Capabilities {
                supports_resume: resume,
                supports_fork: base.supports_fork && supports_fork_cap,
                supports_partial_fork: base.supports_partial_fork
                    && supports_fork_cap
                    && agy_partial_fork_ok,
                supports_live_fork: base.supports_live_fork && supports_fork_cap,
                supports_thinking: base.supports_thinking,
                supports_images: capabilities
                    .pointer("/promptCapabilities/image")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                supports_file_mentions: true,
                supports_queue: true,
                supports_model_selection: false,
                supports_skills: false,
                supports_live_steer: supports_steer,
                ..base
            };
        });
        let native = lock(&runtime.native_id).clone();
        let data_dir = self.directory.clone();
        let cwd_for_mcp = cwd.clone();
        let mcp_servers = tokio::task::spawn_blocking(move || {
            super::mcp::discover_acp_mcp_servers(&data_dir, &cwd_for_mcp)
        })
        .await
        .unwrap_or_default();
        let was_fresh = native.is_none();
        let mut recovered = false;
        let response = if let Some(native) = native {
            if !resume {
                return Err("该代理不支持恢复原生会话；请新建会话，原有绑定已保留".into());
            }
            if is_antigravity && supports_resume_cap {
                let res = runtime
                    .bridge
                    .request(
                        "session/resume",
                        json!({"sessionId":native,"cwd":cwd,"mcpServers":mcp_servers}),
                        TIMEOUT,
                    )
                    .await;
                match res {
                    Ok(v) => v,
                    Err(error) => {
                        if imported_codex || require_resume {
                            self.update(id, Some(&runtime.instance), |v| {
                                v.messages = view.messages.clone();
                                v.history_available = view.history_available;
                                v.history_offset = view.history_offset;
                            });
                        }
                        return Err(with_auth_hint(
                            &harness,
                            format_acp_error(&error, &runtime.bridge.diagnostic_tail()),
                        ));
                    }
                }
            } else {
                self.update(id, Some(&runtime.instance), |v| {
                    v.messages.clear();
                    v.history_available = false;
                });
                runtime
                    .loading_history
                    .store(true, std::sync::atomic::Ordering::Release);
                runtime.touch_activity();
                let loaded = runtime
                    .bridge
                    .request(
                        "session/load",
                        json!({"sessionId":native,"cwd":cwd,"mcpServers":mcp_servers}),
                        TIMEOUT,
                    )
                    .await;
                let drained = runtime.bridge.drain_events().await;
                runtime
                    .loading_history
                    .store(false, std::sync::atomic::Ordering::Release);
                if loaded.is_ok() {
                    drained?;
                }
                match loaded {
                    Ok(value) => value,
                    Err(error)
                        if !require_resume
                            && !imported_codex
                            && !is_antigravity
                            && recoverable_missing_session(&error) =>
                    {
                        recovered = true;
                        let prior_window = view
                            .context
                            .get("window")
                            .or_else(|| view.context.get("size"))
                            .and_then(Value::as_u64);
                        if let Some(replay_prefix) = super::protocol::build_bounded_acp_replay(
                            &view.messages,
                            prior_window,
                            is_antigravity,
                        ) {
                            if let Some(acp) = runtime.acp_state() {
                                *lock(&acp.pending_replay_prefix) = Some(replay_prefix);
                            }
                        }
                        *lock(&runtime.native_id) = None;
                        self.update(id, Some(&runtime.instance), |v| {
                            v.messages.clear();
                        });
                        runtime
                            .bridge
                            .request("session/new", json!({"cwd":cwd,"mcpServers":mcp_servers}), TIMEOUT)
                            .await
                            .map_err(|error| {
                                with_auth_hint(
                                    &harness,
                                    format_acp_error(&error, &runtime.bridge.diagnostic_tail()),
                                )
                            })?
                    }
                    Err(error) => {
                        if imported_codex || require_resume {
                            self.update(id, Some(&runtime.instance), |v| {
                                v.messages = view.messages.clone();
                                v.history_available = view.history_available;
                                v.history_offset = view.history_offset;
                            });
                        }
                        return Err(with_auth_hint(
                            &harness,
                            format_acp_error(&error, &runtime.bridge.diagnostic_tail()),
                        ));
                    }
                }
            }
        } else {
            runtime
                .bridge
                .request("session/new", json!({"cwd":cwd,"mcpServers":mcp_servers}), TIMEOUT)
                .await
                .map_err(|err| {
                    with_auth_hint(
                        &harness,
                        format_acp_error(&err, &runtime.bridge.diagnostic_tail()),
                    )
                })?
        };
        let native = response
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| lock(&runtime.native_id).clone())
            .ok_or("代理没有返回会话标识")?;
        if (imported_codex || require_resume)
            && view.binding.native_session_id.is_some()
            && view.binding.native_session_id.as_deref() != Some(native.as_str())
        {
            self.update(id, Some(&runtime.instance), |v| {
                v.messages = view.messages.clone();
                v.history_available = view.history_available;
                v.history_offset = view.history_offset;
            });
            return Err("代理返回的会话标识与原生历史不一致".into());
        }
        *lock(&runtime.native_id) = Some(native.clone());
        let native_for_model = native.clone();
        let (provider_label, allowed_models) =
            providers::acp_provider_scope(self, id, &harness, !was_fresh);
        let available_models = response
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
            .cloned();
        let inferred_agy_path = if is_antigravity {
            providers::agy_session_app_dir(self, id)
                .map(|root| root.join("conversations").join(format!("{native_for_model}.db")))
                .filter(|path| path.is_file())
                .or_else(|| {
                    providers::agy_roots(self)
                        .into_iter()
                        .map(|root| root.join("conversations").join(format!("{native_for_model}.db")))
                        .find(|path| path.is_file())
                })
                .map(|path| metadata::display_path(&path))
        } else {
            None
        };
        self.update(id, Some(&runtime.instance), |v| {
            v.binding.native_session_id = Some(native);
            if v.binding.native_session_path.is_none() {
                if let Some(path) = inferred_agy_path {
                    v.binding.native_session_path = Some(path);
                }
            }
            apply_session(v, &response);
            apply_provider_scope_to_view(
                v,
                &provider_label,
                allowed_models.as_deref(),
                available_models.as_deref(),
            );
            for m in &mut v.messages {
                m.streaming = false;
                if m.status == "streaming" {
                    m.status = "completed".into();
                }
            }
            v.history_loaded = true;
            if recovered {
                v.history_available = false;
                v.messages.push(Message {
                    id: new_id(),
                    kind: "notice".into(),
                    role: "system".into(),
                    text: "原代理会话已无法恢复，Codev 已建立新的原生会话；旧会话的原生记录未被修改。".into(),
                    status: "completed".into(),
                    created_at: now_ms(),
                    ..Message::default()
                });
            }
        });
        self.persist(id)?;
        let active_provider = providers::acp_session_provider(self, id, &harness, !was_fresh)?;
        let should_apply_default_model = match harness.as_str() {
            "acp:codex" => true,
            "acp:antigravity" => active_provider.is_some(),
            _ => false,
        };
        let prefs = self.view(id)?.binding.preferences;
        let harness_prefs = self.harness_preferences(&harness);
        let scoped_available: Option<Vec<Value>> = available_models.as_ref().map(|avail| {
            if let Some(ref allowed) = allowed_models {
                if !allowed.is_empty() {
                    let view_ids: std::collections::HashSet<String> = self
                        .view(id)
                        .map(|v| v.models.iter().map(|m| text(m, "id")).collect())
                        .unwrap_or_default();
                    return avail
                        .iter()
                        .filter(|m| {
                            let mid = text(m, "modelId");
                            let (base, _) = split_tiered_model(&mid, &[]);
                            view_ids.contains(&mid)
                                || base.is_some_and(|b| view_ids.contains(&b))
                                || allowed.iter().any(|a| a.eq_ignore_ascii_case(&mid))
                        })
                        .cloned()
                        .collect();
                }
            }
            avail.clone()
        });
        let saved_model = prefs.model_id.as_deref().filter(|s| !s.is_empty());
        let provider_default = if should_apply_default_model {
            active_provider
                .as_ref()
                .map(|p| p.model.trim())
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        let fresh_harness_model = if was_fresh && provider_default.is_none() {
            harness_prefs.model_id.as_deref().filter(|s| !s.is_empty())
        } else {
            None
        };
        let mut applied_explicit_model = false;
        if let Some(candidate) = saved_model.or(fresh_harness_model) {
            let view = self.view(id)?;
            if let Some(target) =
                resolve_acp_model(candidate, &view.models, scoped_available.as_deref())
            {
                let already = match &target {
                    AcpModelResolution::ConfigValue(mid) => {
                        let acp_target = view
                            .models
                            .iter()
                            .find(|m| text(m, "id") == *mid)
                            .and_then(|m| m.get("acpValue"))
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let cur = view.model.as_ref().map(|m| text(m, "id"));
                        cur == Some(mid.clone())
                            || acp_target.is_some_and(|v| cur == Some(v))
                    }
                    AcpModelResolution::AvailableModel {
                        model_id,
                        base_value,
                        ..
                    } => {
                        let cur = view.model.as_ref().map(|m| text(m, "id"));
                        cur == Some(model_id.clone())
                            || (base_value.is_some() && cur == *base_value)
                    }
                };
                let applied = if already {
                    self.update(id, Some(&runtime.instance), |v| {
                        if let Some(matched) = v
                            .models
                            .iter()
                            .find(|m| {
                                text(m, "id").eq_ignore_ascii_case(candidate)
                                    || text(m, "name").eq_ignore_ascii_case(candidate)
                            })
                            .cloned()
                        {
                            v.model = Some(matched);
                        }
                    });
                    true
                } else {
                    self.apply_acp_model_target(id, runtime, &native_for_model, target)
                        .await
                        .map_err(|error| format!("无法恢复会话模型 {candidate}：{error}"))?;
                    true
                };
                if applied {
                    applied_explicit_model = true;
                }
            }
        }
        if !applied_explicit_model {
            if let Some(default_model) = provider_default {
                let view = self.view(id)?;
                let target = resolve_acp_model(
                    default_model,
                    &view.models,
                    available_models.as_deref(),
                )
                .ok_or_else(|| {
                    if super::super::driver::driver_for(&harness).is_antigravity() {
                        format!(
                            "当前 Antigravity 供应商配置的默认模型“{}”不被 agy CLI 支持，请检查或改用受支持的 Gemini 模型（如 gemini-4-hydrogen）",
                            default_model
                        )
                    } else {
                        format!(
                            "供应商未返回模型 {}，请检查模型名称或供应商模型列表",
                            default_model
                        )
                    }
                })?;
                self.apply_acp_model_target(id, runtime, &native_for_model, target)
                    .await?;
            }
        }
        let view_after_model = self.view(id)?;
        let desired_thinking = prefs
            .thinking_level
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| {
                was_fresh
                    .then_some(harness_prefs.thinking_level.as_deref())
                    .flatten()
                    .filter(|s| !s.is_empty())
            });
        if let Some(tier) = desired_thinking {
            let thought_config_id = view_after_model
                .config_options
                .iter()
                .find(|c| {
                    matches!(text(c, "category").as_str(), "thought_level" | "thinking")
                        || text(c, "id").contains("thinking")
                        || text(c, "id") == "thought_level"
                })
                .map(|c| text(c, "id"))
                .unwrap_or_default();
            if !thought_config_id.is_empty()
                && view_after_model.thinking_levels.iter().any(|t| t == tier)
                && view_after_model.thinking_level != tier
            {
                self.set_acp_config(id, runtime, &thought_config_id, tier)
                    .await
                    .map_err(|error| format!("无法恢复会话思考等级 {tier}：{error}"))?;
            } else if thought_config_id.is_empty()
                && super::super::driver::driver_for(&harness).uses_managed_provider_catalog()
                && view_after_model.thinking_levels.iter().any(|t| t == tier)
                && (super::super::driver::driver_for(&harness).is_antigravity() || view_after_model.thinking_level != tier)
            {
                let _ = self.apply_thinking_fallback(id, runtime, tier).await;
            }
        }
        let mut desired_configs = if was_fresh {
            harness_prefs.configs
        } else {
            std::collections::BTreeMap::new()
        };
        for (cid, val) in prefs.configs {
            desired_configs.insert(cid, val);
        }
        if !desired_configs.is_empty() {
            let current_view = self.view(id)?;
            for (cid, val) in desired_configs {
                let Some(opt) = current_view
                    .config_options
                    .iter()
                    .find(|c| text(c, "id") == cid)
                else {
                    continue;
                };
                if text(opt, "currentValue") == val {
                    continue;
                }
                let allowed = if text(opt, "type") == "boolean" {
                    val == "true" || val == "false"
                } else {
                    options(opt.get("options").unwrap_or(&Value::Null))
                        .iter()
                        .any(|c| text(c, "value") == val)
                };
                if allowed {
                    let _ = self.set_acp_config(id, runtime, &cid, &val).await;
                }
            }
        }
        Ok(())
    }

    async fn apply_acp_model_target(
        &self,
        id: &str,
        runtime: &Arc<Runtime>,
        native_for_model: &str,
        target: AcpModelResolution,
    ) -> Result<(), String> {
        let view = self.view(id)?;
        let config_id = view
            .config_options
            .iter()
            .find(|c| text(c, "category") == "model" || text(c, "id") == "model")
            .map(|c| text(c, "id"))
            .unwrap_or_default();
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
        match target {
            AcpModelResolution::ConfigValue(model_id) => {
                let selected_model = view
                    .models
                    .iter()
                    .find(|m| text(m, "id") == model_id)
                    .cloned();
                let target_value = selected_model
                    .as_ref()
                    .and_then(|m| m.get("acpValue"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| model_id.clone());
                if config_id.is_empty() {
                    runtime
                        .bridge
                        .request(
                            "session/set_model",
                            json!({"sessionId":native_for_model,"modelId":target_value}),
                            TIMEOUT,
                        )
                        .await?;
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = selected_model.or_else(|| {
                            v.models
                                .iter()
                                .find(|m| text(m, "id") == model_id)
                                .cloned()
                        });
                    });
                } else {
                    self.set_acp_config(id, runtime, &config_id, &target_value)
                        .await?;
                    if let Some(model_obj) = selected_model {
                        self.update(id, Some(&runtime.instance), |v| {
                            v.model = Some(model_obj);
                        });
                    }
                }
            }
            AcpModelResolution::AvailableModel {
                model_id,
                base_value,
                thought_level,
            } => {
                if !config_id.is_empty() {
                    if let Some(base) = base_value {
                        self.set_acp_config(id, runtime, &config_id, &base).await?;
                        if let Some(tier) = thought_level {
                            if !thought_config_id.is_empty()
                                && self.view(id)?.thinking_levels.iter().any(|t| t == &tier)
                            {
                                let _ = self
                                    .set_acp_config(id, runtime, &thought_config_id, &tier)
                                    .await;
                            }
                        }
                        self.update(id, Some(&runtime.instance), |v| {
                            if let Some(matched) = v
                                .models
                                .iter()
                                .find(|m| {
                                    text(m, "id").eq_ignore_ascii_case(&model_id)
                                        || text(m, "acpValue").eq_ignore_ascii_case(&base)
                                })
                                .cloned()
                            {
                                v.model = Some(matched);
                            }
                        });
                    } else {
                        runtime
                            .bridge
                            .request(
                                "session/set_model",
                                json!({"sessionId":native_for_model,"modelId":model_id}),
                                TIMEOUT,
                            )
                            .await?;
                    }
                } else {
                    runtime
                        .bridge
                        .request(
                            "session/set_model",
                            json!({"sessionId":native_for_model,"modelId":model_id}),
                            TIMEOUT,
                        )
                        .await?;
                    self.update(id, Some(&runtime.instance), |v| {
                        v.model = v
                            .models
                            .iter()
                            .find(|m| text(m, "id") == model_id)
                            .cloned();
                    });
                }
            }
        }
        Ok(())
    }
}
