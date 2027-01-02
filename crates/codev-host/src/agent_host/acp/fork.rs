use super::super::{
    antigravity_history,
    bridge::{lock, Bridge, Wire},
    coordinator::{new_session_binding, Host},
    history, metadata,
    protocol::*,
    providers, registry,
};
use super::antigravity::{
    antigravity_client_info, apply_provider_scope_to_view, build_antigravity_fork_meta,
    detect_agy_cli_version, latest_completed_antigravity_assistant_entry, parse_semver3,
};
use super::codex::{
    build_codex_fork_meta, find_codex_rollout_path, latest_completed_codex_assistant_entry,
};
use super::protocol::{apply_session, format_acp_error, with_auth_hint, TIMEOUT};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

impl Host {
    pub(in crate::agent_host) async fn fork_acp(
        self: &Arc<Self>,
        id: &str,
        source: &SessionBinding,
        title: &str,
        mut entry_id: Option<String>,
        tmp_fork: bool,
    ) -> Result<SessionView, String> {
        let driver = crate::agent_host::driver::driver_for(&source.harness_id);
        let is_antigravity = driver.is_antigravity();
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        let snapshot = self.view(id)?;
        if matches!(snapshot.state.as_str(), "starting" | "compacting") {
            return Err("会话正在启动或压缩中，请稍后再分叉".into());
        }
        let live = snapshot.busy();
        if live && !driver.supports_live_fork() {
            return Err(if is_antigravity {
                "Antigravity 暂不支持运行中分叉，请等待当前回复完成"
            } else {
                "当前代理暂不支持运行中分叉，请等待当前回复完成"
            }
            .into());
        }
        if is_antigravity
            && snapshot
                .binding
                .native_session_path
                .as_deref()
                .is_some_and(antigravity_history::is_legacy_desktop_path)
        {
            return Err("已禁用 Antigravity 桌面端会话读写，请新建或使用 CLI 独立会话".into());
        }
        if is_antigravity
            && snapshot
                .binding
                .native_session_path
                .as_deref()
                .is_some_and(antigravity_history::is_legacy_isolated_agy_path)
        {
            let healed = snapshot
                .binding
                .native_session_id
                .as_deref()
                .and_then(|nid| {
                    providers::agy_global_cli_dir()
                        .map(|d| d.join("conversations").join(format!("{nid}.db")))
                })
                .filter(|p| p.is_file());
            if let Some(target_db) = healed {
                let target_str = metadata::display_path(&target_db);
                self.update(id, None, |v| {
                    v.binding.native_session_path = Some(target_str);
                });
                let _ = self.persist(id);
            } else {
                return Err("此历史线程位于旧隔离目录，请先前往「Agent 设置 → Antigravity」点击「一键迁移对话」后再分叉".into());
            }
        }
        let source_native_id = snapshot
            .binding
            .native_session_id
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("会话尚未写入可分叉的原生对话")?;
        if is_antigravity
            && snapshot.history_loaded
            && !snapshot
                .messages
                .iter()
                .any(|m| matches!(m.role.as_str(), "user" | "assistant"))
        {
            return Err("会话尚未写入可分叉的原生消息".into());
        }
        if live {
            if let Some(ref eid) = entry_id {
                let in_progress = snapshot.messages.iter().any(|m| {
                    (m.source_event_id.as_deref() == Some(eid.as_str()) || m.id == *eid)
                        && matches!(m.status.as_str(), "streaming" | "running" | "pending")
                });
                if in_progress {
                    if tmp_fork {
                        entry_id = None;
                    } else {
                        return Err("该消息仍在生成中，请等待完成或从已完成的历史回复分叉".into());
                    }
                }
            }
            if entry_id.is_none() {
                let resolved = if is_antigravity {
                    latest_completed_antigravity_assistant_entry(&snapshot.messages)
                } else {
                    latest_completed_codex_assistant_entry(&snapshot.messages)
                }
                .ok_or("首轮回复尚未完成，暂无可分叉的历史节点")?;
                entry_id = Some(resolved);
            }
        }
        let (fork_meta, fallback_messages, fallback_offset) = if let Some(ref eid) = entry_id {
            let (meta, target_idx) = if is_antigravity {
                build_antigravity_fork_meta(&snapshot.messages, eid)?
            } else {
                build_codex_fork_meta(&snapshot.messages, eid)?
            };
            (Some(meta), snapshot.messages[..=target_idx].to_vec(), 0)
        } else {
            (None, snapshot.messages.clone(), snapshot.history_offset)
        };

        let descriptor = self
            .harnesses()
            .into_iter()
            .find(|h| h.id == source.harness_id)
            .ok_or_else(|| format!("{} 代理配置不存在", source.harness_id))?;
        let (binary, mut args) = registry::launch(&descriptor)?;
        let policy = self.host_tools_policy(&source.harness_id);
        let mut environment: Vec<(&'static str, Option<String>)> = Vec::new();
        let mut agy_temp_dir: Option<PathBuf> = None;
        let mut agy_provider_id: Option<String> = None;
        let mut _agy_relay: Option<Arc<providers::LoopbackRelay>> = None;

        if !is_antigravity {
            super::super::codex_discovery::inject_codex_env(&descriptor, &mut environment);
            if providers::codex_official_selected(self)? {
                environment.push(("MODEL_PROVIDER", Some("openai".into())));
                environment.push(("OPENAI_BASE_URL", None));
            }
        }
        if is_antigravity {
            if args.iter().any(|arg| {
                arg.starts_with("--gemini-dir")
                    || arg.starts_with("--gemini_dir")
                    || arg.starts_with("--app-data-dir")
                    || arg.starts_with("--app_data_dir")
            }) {
                return Err("请移除自定义 gemini-dir / app-data-dir 参数后使用默认共享 CLI 目录".into());
            }
            if let Some(provider) = providers::agy_for_session(self, id, true)? {
                agy_provider_id = Some(provider.id.clone());
                let harness_prefs = self.harness_preferences(&descriptor.id);
                let initial_thinking = snapshot
                    .binding
                    .preferences
                    .thinking_level
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .or_else(|| harness_prefs.thinking_level.as_deref().filter(|s| !s.is_empty()))
                    .unwrap_or("medium");
                let (extra, env, relay) =
                    providers::agy_launch(self, &provider, Some(initial_thinking)).await?;
                _agy_relay = Some(relay);
                args.extend(extra);
                args.push("--disable-telemetry".into());
                args.extend(["--cloud_code_endpoint".into(), "http://127.0.0.1:0".into()]);
                environment = env;
                environment.push(("AGY_CLI_DISABLE_AUTO_UPDATE", Some("true".into())));
                environment.push(("PYTHONUNBUFFERED", Some("1".into())));
                environment.push(("AGY_ACP_FORCE_FILE_STORAGE", Some("1".into())));
            } else {
                environment.push(("AGY_CLI_DISABLE_AUTO_UPDATE", Some("true".into())));
                environment.push(("PYTHONUNBUFFERED", Some("1".into())));
            }
            let short_key: String = new_id()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(12)
                .collect();
            let temp_root = std::env::temp_dir().join(format!("cv-agy-fork-{short_key}"));
            if tokio::fs::create_dir_all(&temp_root).await.is_ok() {
                let temp_str = temp_root.to_string_lossy().into_owned();
                if cfg!(windows) {
                    environment.push(("TEMP", Some(temp_str.clone())));
                    environment.push(("TMP", Some(temp_str)));
                } else {
                    environment.push(("TMPDIR", Some(temp_str)));
                }
                agy_temp_dir = Some(temp_root);
            }
        }

        let spawn_cwd = PathBuf::from(&cwd);
        let spawned = tokio::task::spawn_blocking(move || {
            Bridge::spawn_configured(&binary, &args, &spawn_cwd, Wire::Acp, &environment, false)
        })
        .await
        .map_err(|error| error.to_string())?;
        let (bridge, mut frames) = match spawned {
            Ok(v) => v,
            Err(error) => {
                if let Some(dir) = agy_temp_dir.take() {
                    let _ = tokio::fs::remove_dir_all(dir).await;
                }
                return Err(error);
            }
        };
        if let Some(dir) = agy_temp_dir.take() {
            bridge.set_temp_dir(dir);
        }
        let drain = tokio::spawn(async move { while frames.recv().await.is_some() {} });

        let fork_result = async {
            let client_info = if is_antigravity {
                antigravity_client_info(detect_agy_cli_version().await)
            } else {
                json!({ "name": "Codev", "version": env!("CARGO_PKG_VERSION") })
            };
            let initialize = bridge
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
                            "terminal": false
                        }
                    }),
                    TIMEOUT,
                )
                .await
                .map_err(|error| {
                    with_auth_hint(
                        &source.harness_id,
                        format_acp_error(&error, &bridge.diagnostic_tail()),
                    )
                })?;
            if initialize.get("protocolVersion").and_then(Value::as_u64) != Some(1) {
                return Err("代理返回了不兼容的协议版本".into());
            }
            if initialize
                .pointer("/agentCapabilities/sessionCapabilities/fork")
                .is_none_or(Value::is_null)
            {
                return Err(if is_antigravity {
                    "当前 Antigravity CLI 版本不支持原生分叉，请升级 agy 至 1.5.23 或更高版本"
                } else {
                    "当前 Codex 适配器不支持原生分叉"
                }
                .into());
            }
            if is_antigravity && fork_meta.is_some() {
                if let Some(ver) = initialize
                    .pointer("/agentInfo/version")
                    .and_then(Value::as_str)
                    .and_then(parse_semver3)
                {
                    if ver < (1, 5, 28) {
                        return Err(
                            "当前 Antigravity CLI 版本不支持消息节点分叉，请升级 agy 至 1.5.28 或更高版本"
                                .into(),
                        );
                    }
                }
            }
            if !is_antigravity {
                if let Some(provider) = providers::selected(self, &source.harness_id)? {
                    providers::apply_codex_bridge(&bridge, Some(&provider)).await?;
                }
            }
            let data_dir = self.directory.clone();
            let cwd_for_mcp = cwd.clone();
            let mcp_servers = tokio::task::spawn_blocking(move || {
                super::mcp::discover_acp_mcp_servers(&data_dir, &cwd_for_mcp)
            })
            .await
            .unwrap_or_default();
            let mut params = json!({
                "sessionId": source_native_id,
                "cwd": cwd,
                "mcpServers": mcp_servers,
            });
            if let Some(meta) = fork_meta {
                params["_meta"] = meta;
            }
            let response = bridge
                .request("session/fork", params, TIMEOUT)
                .await
                .map_err(|error| {
                    with_auth_hint(
                        &source.harness_id,
                        format_acp_error(&error, &bridge.diagnostic_tail()),
                    )
                })?;
            let new_native_id = response
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .ok_or(if is_antigravity {
                    "Antigravity 没有返回新的分叉会话标识"
                } else {
                    "Codex 没有返回新的分叉会话标识"
                })?;
            Ok::<_, String>((new_native_id, response))
        }
        .await;

        let _ = tokio::task::spawn_blocking(move || bridge.close_gracefully()).await;
        drain.abort();
        drop(_agy_relay);
        let (new_native_id, fork_response) = fork_result?;

        let native_path = if is_antigravity {
            agy_provider_id
                .as_deref()
                .map(|pid| providers::agy_provider_dir(self, pid).join("antigravity-cli"))
                .or_else(|| providers::agy_session_app_dir(self, id))
                .map(|app_dir| app_dir.join("conversations").join(format!("{new_native_id}.db")))
                .filter(|path| path.is_file())
        } else {
            tokio::task::spawn_blocking({
                let native = new_native_id.clone();
                move || find_codex_rollout_path(&native)
            })
            .await
            .ok()
            .flatten()
        };
        let (messages, offset) = if is_antigravity {
            if !fallback_messages.is_empty() {
                (fallback_messages, fallback_offset)
            } else if let Some(path) = native_path.clone() {
                let native = new_native_id.clone();
                tokio::task::spawn_blocking(move || {
                    antigravity_history::read_for_session_path(&path, &native, None)
                })
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or((fallback_messages, 0))
            } else {
                (fallback_messages, 0)
            }
        } else {
            match native_path.as_ref() {
                Some(path) => {
                    let p = path.clone();
                    tokio::task::spawn_blocking(move || history::read_codex(&p, None))
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .filter(|(msgs, _)| !msgs.is_empty())
                        .unwrap_or((fallback_messages, 0))
                }
                None => (fallback_messages, 0),
            }
        };

        let next = new_id();
        let mut binding = new_session_binding(
            next.clone(),
            &source.workspace_id,
            &source.harness_id,
            title,
        );
        binding.native_session_id = Some(new_native_id);
        binding.native_session_path = native_path.as_deref().map(metadata::display_path);
        binding.preferences = source.preferences.clone();
        lock(&self.store).save_session(&binding)?;
        if let Some(pid) = agy_provider_id.as_deref() {
            let mut bindings = lock(&self.store)
                .preference("agySessionProviders")
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            if bindings.get(&next).and_then(Value::as_str) != Some(pid) {
                bindings.insert(next.clone(), Value::String(pid.to_string()));
                let _ = lock(&self.store).set_preference("agySessionProviders", &Value::Object(bindings));
            }
        }

        let mut view = SessionView::new(binding);
        view.messages = messages;
        view.history_loaded = true;
        view.history_available = true;
        view.history_offset = offset;
        view.capabilities = registry::baseline_capabilities(&source.harness_id, "acp");
        view.capabilities.supports_thinking = snapshot.capabilities.supports_thinking;
        view.capabilities.supports_context_usage = snapshot.capabilities.supports_context_usage;
        view.capabilities.supports_images = snapshot.capabilities.supports_images;
        view.context = snapshot.context.clone();
        apply_session(&mut view, &fork_response);
        let (provider_label, allowed_models) =
            providers::acp_provider_scope(self, &next, &source.harness_id, true);
        let available_models = fork_response
            .pointer("/models/availableModels")
            .and_then(Value::as_array)
            .cloned();
        apply_provider_scope_to_view(
            &mut view,
            &provider_label,
            allowed_models.as_deref(),
            available_models.as_deref(),
        );
        let needs_offline_choices = view.models.is_empty() || view.thinking_levels.is_empty();
        {
            let mut state = lock(&self.state);
            state.sessions.insert(next.clone(), view);
            state.global_dirty = true;
        }
        if needs_offline_choices {
            self.refresh_acp_offline_choices(&next);
        }
        self.view(&next)
    }
}
