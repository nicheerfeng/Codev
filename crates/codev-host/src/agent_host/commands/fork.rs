use super::*;

impl Host {
    pub(in crate::agent_host) async fn fork_session_raw(
        self: &Arc<Self>,
        id: &str,
        title: &str,
        mut entry_id: Option<String>,
        tmp_fork: bool,
    ) -> Result<String, String> {
        let source = self.view(id)?;
        let driver = driver_for(&source.binding.harness_id);
        if !driver.supports_native_fork() {
            return Err("当前代理不支持分叉".into());
        }
        if matches!(source.state.as_str(), "starting" | "compacting") {
            return Err("会话正在启动或压缩中，请稍后再分叉".into());
        }
        let live = source.busy();
        if live && !driver.supports_live_fork() {
            return Err("当前代理暂不支持运行中分叉，请等待当前回复完成".into());
        }
        if live {
            if let Some(ref eid) = entry_id {
                let in_progress = source.messages.iter().any(|m| {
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
        }
        if driver.uses_acp_fork() {
            let view = self
                .fork_acp(id, &source.binding, title, entry_id, tmp_fork)
                .await?;
            return Ok(view.binding.id);
        }
        let managed = driver.is_managed_pi();
        if !managed
            && (source.binding.native_session_path.is_none()
                || !source
                    .messages
                    .iter()
                    .any(|m| m.role == "user" || m.role == "assistant"))
        {
            return Err("会话尚未写入可分叉的原生消息".into());
        }
        if managed {
            let view = self
                .fork_pi_rust(id, &source.binding, title, entry_id, live)
                .await?;
            return Ok(view.binding.id);
        }
        if live && entry_id.is_none() {
            let source_file = source
                .binding
                .native_session_path
                .as_ref()
                .map(std::path::PathBuf::from)
                .ok_or("会话尚未写入可分叉的原生消息")?;
            let completed = tokio::task::spawn_blocking(move || {
                crate::agent_host::history::pi_latest_completed_assistant_entry(&source_file)
            })
            .await
            .map_err(|error| error.to_string())??
            .ok_or("首轮回复尚未完成，暂无可分叉的历史节点")?;
            entry_id = Some(completed);
        }
        let source_path = source.binding.native_session_path.clone();
        let branch_entry = entry_id
            .as_deref()
            .filter(|eid| {
                source_path
                    .as_deref()
                    .and_then(|path| {
                        crate::agent_host::history::pi_entry_is_user(std::path::Path::new(path), eid)
                    })
                    != Some(true)
            })
            .map(str::to_string);
        if let Some(eid) = branch_entry {
            let source_file = source_path
                .map(std::path::PathBuf::from)
                .ok_or("会话尚未写入可分叉的原生消息")?;
            let parent = source_file.parent().ok_or("会话目录不存在")?.to_path_buf();
            let native_id = new_id();
            let stamp = crate::agent_host::history::utc_timestamp_iso().replace(':', "-");
            let dest = parent.join(format!("{stamp}_{native_id}.jsonl"));
            let write_src = source_file.clone();
            let write_dest = dest.clone();
            let write_eid = eid.clone();
            let write_native = native_id.clone();
            let write_title = title.to_string();
            if let Err(error) = tokio::task::spawn_blocking(move || {
                crate::agent_host::history::write_pi_branch_until(
                    &write_src,
                    &write_dest,
                    &write_eid,
                    &write_native,
                    Some(&write_title),
                )
            })
            .await
            .map_err(|error| error.to_string())
            .and_then(|res| res)
            {
                let _ = trash::delete(&dest);
                return Err(error);
            }
            let next = self.create(&source.binding.workspace_id, "pi", title)?;
            let cleanup_branch_fork = |next_id: &str| {
                self.remove_uncommitted_session(next_id);
                let _ = trash::delete(&dest);
            };
            self.update(&next, None, |v| {
                v.binding.native_session_id = Some(native_id);
                v.binding.native_session_path = Some(crate::agent_host::metadata::display_path(&dest));
                v.binding.preferences = source.binding.preferences.clone();
                v.binding.read_only = false;
                v.binding.title_is_placeholder = false;
            });
            if let Err(error) = self.persist(&next) {
                cleanup_branch_fork(&next);
                return Err(error);
            }
            let runtime = match self.ensure_runtime(&next).await {
                Ok(rt) => rt,
                Err(error) => {
                    cleanup_branch_fork(&next);
                    return Err(error);
                }
            };
            let _gate = runtime.gate.lock().await;
            let title_owned = title.to_string();
            let prepared = async {
                self.refresh_pi(&next, &runtime, true).await?;
                self.update(&next, Some(&runtime.instance), |v| {
                    v.binding.read_only = false;
                    v.binding.title = title_owned;
                    v.binding.title_is_placeholder = false;
                });
                self.persist(&next)?;
                Ok(next.clone())
            }
            .await;
            drop(_gate);
            if prepared.is_err() {
                cleanup_branch_fork(&next);
            }
            return prepared;
        }
        let next = self.create(&source.binding.workspace_id, "pi", title)?;
        self.update(&next, None, |v| {
            v.binding.native_session_path = source.binding.native_session_path.clone();
            v.binding.preferences = source.binding.preferences.clone();
            v.binding.read_only = true;
        });
        self.persist(&next)?;
        let runtime = match self.ensure_fork_runtime(&next).await {
            Ok(rt) => rt,
            Err(error) => {
                self.remove_uncommitted_session(&next);
                return Err(error);
            }
        };
        let _gate = runtime.gate.lock().await;
        let title_owned = title.to_string();
        let prepared = async {
            request_pi_fork(&runtime.bridge, entry_id).await?;
            self.refresh_pi(&next, &runtime, true).await?;
            let new_path = self.view(&next)?.binding.native_session_path;
            if new_path.is_none() || new_path == source.binding.native_session_path {
                return Err("Pi 没有生成独立会话，分叉已撤销".into());
            }
            let _ = runtime
                .bridge
                .request(
                    "set_session_name",
                    json!({"name": &title_owned}),
                    Duration::from_secs(5),
                )
                .await;
            self.update(&next, Some(&runtime.instance), |v| {
                v.binding.read_only = false;
                v.binding.title = title_owned;
                v.binding.title_is_placeholder = false;
            });
            self.persist(&next)?;
            Ok(next.clone())
        }
        .await;
        drop(_gate);
        if prepared.is_err() {
            self.remove_uncommitted_session(&next);
        }
        prepared
    }

    pub(super) async fn fork_pi_session(
        self: &Arc<Self>,
        id: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        let source = self.view(id)?;
        let entry_id = payload
            .get("entryId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let source_subagent = source.binding.subagent.clone();
        let as_subagent = payload
            .get("asSubagent")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if as_subagent {
            let max_depth = self.orchestration_settings().max_depth;
            let parent_depth = source_subagent.as_ref().map(|m| m.depth).unwrap_or(0);
            if u32::from(parent_depth.saturating_add(1)) >= max_depth {
                return Err(format!(
                    "已达最大递归层级上限（max_depth={}，含顶层主会话）。如需更深层级，请在「设置 → 无限进化 → 子代理编排」调整最大递归层级（最高 5）。",
                    max_depth
                ));
            }
        }
        let tmp_fork = payload
            .get("tmpFork")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let quoted_excerpt = payload
            .get("quotedExcerpt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(4000).collect::<String>());
        let title = {
            let state = lock(&self.state);
            crate::agent_host::session_ops::next_fork_title(&state, &source.binding)
        };
        let anchor_entry_id = entry_id.clone().filter(|eid| {
            !(tmp_fork
                && source.busy()
                && source.messages.iter().any(|m| {
                    (m.source_event_id.as_deref() == Some(eid.as_str()) || m.id == *eid)
                        && matches!(m.status.as_str(), "streaming" | "running" | "pending")
                }))
        });
        let next_id = self
            .fork_session_raw(id, &title, entry_id.clone(), tmp_fork)
            .await?;
        let view = if tmp_fork {
            self.update(&next_id, None, |v| {
                v.binding.tmp_fork = Some(crate::agent_host::protocol::TmpForkMeta {
                    parent_session_id: id.to_string(),
                    anchor_entry_id,
                    quoted_excerpt: quoted_excerpt.clone(),
                });
                v.binding.updated_at = now();
            });
            self.persist(&next_id)?;
            self.view(&next_id)?
        } else if as_subagent {
            self.attach_subagent(&next_id, id, None, None)?
        } else if let Some(meta) = source_subagent.as_ref() {
            self.attach_forked_subagent(meta, &next_id)?
        } else {
            self.view(&next_id)?
        };
        Ok(json!(view))
    }

    async fn fork_pi_rust(
        self: &Arc<Self>,
        id: &str,
        source: &SessionBinding,
        title: &str,
        entry_id: Option<String>,
        live: bool,
    ) -> Result<SessionView, String> {
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        let next = new_id();
        let data = self.directory.clone();
        let runtime = if live {
            None
        } else {
            lock(&self.runtimes).get(id).cloned()
        };
        let source_gate = match runtime.as_ref() {
            Some(runtime) => Some(runtime.gate.lock().await),
            None => None,
        };
        let current = self.view(id)?;
        if matches!(current.state.as_str(), "starting" | "compacting") {
            return Err("会话正在启动或压缩中，请稍后再分叉".into());
        }
        let prepare_live = live || current.busy();
        let prepare = (data.clone(), source.clone(), next.clone(), cwd.clone(), entry_id);
        let (workspace, rpc_entry_id) = tokio::task::spawn_blocking(move || {
            crate::agent_host::pi_rust::ForkWorkspace::prepare(
                &prepare.0,
                &prepare.1,
                &prepare.2,
                &prepare.3,
                prepare.4.as_deref(),
                prepare_live,
            )
        }).await.map_err(|error| error.to_string())??;
        drop(source_gate);
        let _profile = self.pi_rust_profile.lock().await;
        let (bridge, mut frames) = workspace.launch(&data, &cwd)?;
        let drain = tokio::spawn(async move { while frames.recv().await.is_some() {} });
        let fork = async {
            request_pi_fork(&bridge, rpc_entry_id).await?;
            bridge.request("set_session_name", json!({"name": title}), QUERY_TIMEOUT).await?;
            let state = bridge.request("get_state", json!({}), QUERY_TIMEOUT).await?;
            let path = workspace.branch_path(&state)?;
            let entries = if path.exists() {
                None
            } else {
                let response = bridge.request("get_entries", json!({}), QUERY_TIMEOUT).await?;
                Some(response["entries"].as_array().cloned().ok_or("Pi Rust 未返回分叉条目")?)
            };
            Ok::<_, String>((state, path, entries))
        }.await;
        tokio::task::spawn_blocking(move || bridge.close_gracefully())
            .await.map_err(|error| error.to_string())?;
        drain.abort();
        drop(_profile);
        let (state, path, entries) = fork?;
        let native_id = text(&state, "sessionId");
        let path = tokio::task::spawn_blocking(move || {
            workspace.publish(&path, &native_id, entries.as_deref(), &cwd)
        }).await.map_err(|error| error.to_string())??;
        let (messages, offset) = match tokio::task::spawn_blocking({
            let path = path.clone();
            move || crate::agent_host::history::read_pi(&path, None)
        }).await {
            Ok(Ok(history)) => history,
            error => {
                let _ = trash::delete(&path);
                return Err(format!("无法读取新分叉：{error:?}"));
            }
        };
        let mut binding = crate::agent_host::coordinator::new_session_binding(next.clone(), &source.workspace_id, &source.harness_id, title);
        binding.native_session_id = Some(next.clone());
        binding.native_session_path = Some(crate::agent_host::metadata::display_path(&path));
        binding.preferences = source.preferences.clone();
        if let Err(error) = lock(&self.store).save_session(&binding) {
            let _ = trash::delete(&path);
            return Err(error);
        }
        let mut view = SessionView::new(binding);
        view.messages = messages;
        view.history_loaded = true;
        view.history_available = true;
        view.history_offset = offset;
        let mut state = lock(&self.state);
        state.sessions.insert(next, view.clone());
        state.global_dirty = true;
        Ok(view)
    }

}

async fn request_pi_fork(
    bridge: &Bridge,
    entry_id: Option<String>,
) -> Result<Value, String> {
    let result = match entry_id {
        Some(entry_id) => bridge.request("fork", json!({"entryId": entry_id}), Duration::from_secs(25)).await?,
        None => bridge.request("clone", json!({}), Duration::from_secs(25)).await?,
    };
    if result["cancelled"] == true {
        return Err("Pi 已取消分叉".into());
    }
    Ok(result)
}

