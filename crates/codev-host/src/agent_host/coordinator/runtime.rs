use super::*;

impl Host {
    pub async fn ensure_runtime(self: &Arc<Self>, id: &str) -> Result<Arc<Runtime>, String> {
        self.ensure_runtime_with_policy(id, false).await
    }
    pub(in crate::agent_host) async fn ensure_fork_runtime(
        self: &Arc<Self>,
        id: &str,
    ) -> Result<Arc<Runtime>, String> {
        self.ensure_runtime_with_policy(id, true).await
    }
    async fn ensure_runtime_with_policy(
        self: &Arc<Self>,
        id: &str,
        allow_readonly: bool,
    ) -> Result<Arc<Runtime>, String> {
        let _providers = self.provider_gate.read().await;
        self.start_runtime(id, allow_readonly, false, None).await
    }

    // Provider mutations hold provider_gate write lock across stop, startup and rollback,
    // while independent sessions hold concurrent read locks.
    pub(in crate::agent_host) async fn start_runtime(
        self: &Arc<Self>,
        id: &str,
        allow_readonly: bool,
        require_resume: bool,
        expected_instance: Option<&str>,
    ) -> Result<Arc<Runtime>, String> {
        // A caller joining a start must observe that start's failure, not silently retry it.
        let expected = expected_instance.map(str::to_owned).or_else(|| {
            self.view(id).ok().filter(|view| view.state == "starting").and_then(|view| view.instance_id)
        });
        let gate = {
            let mut gates = self.opening.lock().await;
            gates
                .entry(id.into())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _opening = gate.lock().await;
        let view = self.view(id)?;
        if expected.is_some() && expected != view.instance_id {
            return Err(view.error.unwrap_or_else(|| "会话运行实例已变化，消息未发送".into()));
        }
        let existing = lock(&self.runtimes).get(id).cloned();
        if let Some(runtime) = existing {
            if !allow_readonly { self.retry_receipts(Some(id)); }
            return Ok(runtime);
        }
        if view.binding.read_only && !allow_readonly {
            return Err("这份原生历史当前只读，请在对应命令行中继续，或新建会话".into());
        }
        let descriptor = self
            .harnesses()
            .into_iter()
            .find(|h| h.id == view.binding.harness_id)
            .ok_or("代理配置不存在")?;
        let (cwd, is_chat_ws) = lock(&self.state)
            .workspaces
            .get(&view.binding.workspace_id)
            .map(|w| (w.cwd.clone(), w.is_chat()))
            .ok_or("工作区不存在")?;
        if is_chat_ws {
            tokio::fs::create_dir_all(&cwd)
                .await
                .map_err(|e| format!("无法准备聊天隔离目录（{cwd}）：{e}"))?;
        }
        let is_pi_rust = descriptor.id == crate::agent_host::pi_rust_install::ID;
        let trust = if descriptor.kind == "nativePi" {
            let key = if is_pi_rust {
                crate::agent_host::pi_rust::EXTENSION_TRUST_KEY
            } else {
                "trustedPiExtensions"
            };
            lock(&self.store).preference(key)
                .and_then(|value| value.get(&cwd).and_then(Value::as_bool))
        } else {
            None
        };
        let _profile = if is_pi_rust { Some(self.pi_rust_profile.lock().await) } else { None };
        let (binary, mut args, mut environment) = if is_pi_rust {
            let binary = crate::agent_host::pi_rust_install::resolve(&self.directory)?;
            let (args, env) = crate::agent_host::pi_rust::launch_args(&self.directory, &view.binding, &cwd, trust.unwrap_or(true))?;
            (binary, args, env)
        } else {
            let (binary, args) = registry::launch(&descriptor)?;
            (binary, args, Vec::new())
        };
        let mut agy_temp_dir: Option<PathBuf> = None;
        let mut agy_relay: Option<Arc<crate::agent_host::providers::LoopbackRelay>> = None;
        crate::agent_host::codex_discovery::inject_codex_env(&descriptor, &mut environment);
        if descriptor.id == "acp:codex" && crate::agent_host::providers::codex_official_selected(self)? {
            environment.push(("MODEL_PROVIDER", Some("openai".into())));
            environment.push(("OPENAI_BASE_URL", None));
        }
        if descriptor.id == "acp:antigravity" {
            if view.binding.native_session_path.as_deref().is_some_and(antigravity_history::is_legacy_desktop_path) {
                return Err("已禁用 Antigravity 桌面端会话读写，请新建或使用 CLI 独立会话".into());
            }
            if view.binding.native_session_path.as_deref().is_some_and(antigravity_history::is_legacy_isolated_agy_path) {
                let healed = view
                    .binding
                    .native_session_id
                    .as_deref()
                    .and_then(|nid| {
                        crate::agent_host::providers::agy_global_cli_dir()
                            .map(|d| d.join("conversations").join(format!("{nid}.db")))
                    })
                    .filter(|p| p.is_file());
                if let Some(target_db) = healed {
                    let target_str = crate::agent_host::metadata::display_path(&target_db);
                    self.update(id, None, |v| {
                        v.binding.native_session_path = Some(target_str);
                    });
                    let _ = self.persist(id);
                } else {
                    return Err("此历史线程位于旧隔离目录，请先前往「Agent 设置 → Antigravity」点击「一键迁移对话」后再继续对话".into());
                }
            }
            if args.iter().any(|arg| arg.starts_with("--gemini-dir") || arg.starts_with("--gemini_dir") || arg.starts_with("--app-data-dir") || arg.starts_with("--app_data_dir")) {
                return Err("请移除自定义 gemini-dir / app-data-dir 参数后使用默认共享 CLI 目录".into());
            }
            if let Some(provider) = crate::agent_host::providers::agy_for_session(self, id, view.binding.native_session_id.is_some())? {
                let harness_prefs = self.harness_preferences(&descriptor.id);
                let initial_thinking = view
                    .binding
                    .preferences
                    .thinking_level
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .or_else(|| harness_prefs.thinking_level.as_deref().filter(|s| !s.is_empty()))
                    .unwrap_or("medium");
                let (extra, env, relay) = crate::agent_host::providers::agy_launch(self, &provider, Some(initial_thinking)).await?;
                agy_relay = Some(relay);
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
        }
        let wire = if descriptor.kind == "nativePi" {
            Wire::Pi
        } else {
            Wire::Acp
        };
        if wire == Wire::Pi && !is_pi_rust {
            args.extend(["--mode".into(), "rpc".into()]);
            if let Some(trusted) = trust {
                args.push(if trusted { "--approve" } else { "--no-approve" }.into());
            }
            if let Some(path) = &view.binding.native_session_path {
                args.extend(["--session".into(), path.clone()]);
            }
        }
        let pi_models_at_start = if wire == Wire::Pi {
            Some(self.refresh_pi_model_catalog()?.config)
        } else { None };
        let instance = new_id();
        let references = self.references.runtime(&mut environment);
        if descriptor.id == "acp:antigravity" {
            let short_key: String = instance.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
            let temp_root = std::env::temp_dir().join(format!("cv-agy-{short_key}"));
            if std::fs::create_dir_all(&temp_root).is_ok() {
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
        self.update(id, None, |v| {
            v.instance_id = Some(instance.clone());
            v.state = "starting".into();
            v.error = None;
            v.commands.clear();
            if wire == Wire::Pi {
                v.runtime_models.clear();
                v.active_model = None;
            }
        });
        let spawned = tokio::task::spawn_blocking(move || {
            Bridge::spawn_configured(&binary, &args, &PathBuf::from(cwd), wire, &environment, is_pi_rust)
        })
        .await
        .map_err(|e| e.to_string())?;
        let (bridge, mut frames) = match spawned {
            Ok(v) => v,
            Err(e) => {
                if let Some(dir) = agy_temp_dir.take() {
                    let _ = std::fs::remove_dir_all(dir);
                }
                self.update(id, Some(&instance), |v| {
                    v.state = "crashed".into();
                    v.instance_id = None;
                    v.error = Some(e.clone());
                });
                return Err(e);
            }
        };
        if let Some(dir) = agy_temp_dir.take() {
            bridge.set_temp_dir(dir);
        }
        let driver_state = if wire == Wire::Pi {
            DriverRuntimeState::Pi(PiRuntimeState {
                steering: Mutex::new(Vec::new()),
                running: AtomicBool::new(false),
                compacting: AtomicBool::new(false),
                models_at_start: pi_models_at_start,
            })
        } else {
            DriverRuntimeState::Acp(AcpRuntimeState {
                permission_ids: Mutex::new(HashMap::new()),
                elicitation_ids: Mutex::new(HashMap::new()),
                pending_replay_prefix: Mutex::new(None),
                fs_approvals: Mutex::new(HashMap::new()),
                session_auto_write: AtomicBool::new(false),
                supports_prompt_steer: AtomicBool::new(false),
                supports_steering_rpc: AtomicBool::new(false),
                update_steps_calls: Mutex::new(HashSet::new()),
                agy_relay,
            })
        };
        let runtime = Arc::new(Runtime {
            references,
            instance: instance.clone(),
            bridge,
            native_id: Mutex::new(view.binding.native_session_id),
            gate: tokio::sync::Mutex::new(()),
            reply_gate: tokio::sync::Mutex::new(()),
            cancelled: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            device_read_only: AtomicBool::new(false),
            loading_history: AtomicBool::new(false),
            active_prompts: AtomicUsize::new(0),
            cancel_seq: AtomicU64::new(0),
            last_activity_ms: AtomicU64::new(now_ms()),
            pending_config: Mutex::new(PendingRuntimeConfig::default()),
            driver_state,
        });
        lock(&self.runtimes).insert(id.into(), runtime.clone());
        let weak = Arc::downgrade(self);
        let sid = id.to_string();
        let run = Arc::downgrade(&runtime);
        tokio::spawn(async move {
            while let Some(frame) = frames.recv().await {
                let (Some(host), Some(run)) = (weak.upgrade(), run.upgrade()) else {
                    break;
                };
                if frame.get("type").and_then(Value::as_str) == Some("host_event_barrier") {
                    if let Some(id) = frame.get("id").and_then(Value::as_str) {
                        run.bridge.finish_event_barrier(id);
                    }
                    continue;
                }
                host.handle_frame(&sid, &run, frame);
            }
        });
        let weak = Arc::downgrade(self);
        let sid = id.to_string();
        let run = Arc::downgrade(&runtime);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(350)).await;
                let (Some(host), Some(run)) = (weak.upgrade(), run.upgrade()) else {
                    break;
                };
                if run.closing.load(std::sync::atomic::Ordering::Acquire) {
                    break;
                }
                match run.bridge.poll_exit() {
                    Ok(None) => {}
                    status => {
                        let diagnostic = run.bridge.diagnostic_tail();
                        let error = format!(
                            "代理进程已退出：{status:?}{}",
                            if diagnostic.is_empty() {
                                String::new()
                            } else {
                                format!("\n{diagnostic}")
                            }
                        );
                        host.runtime_failed(&sid, &run, &error);
                        break;
                    }
                }
            }
        });
        let budget = Duration::from_secs(if wire == Wire::Pi { 35 } else { 90 });
        let result = tokio::time::timeout(budget, async {
            if wire == Wire::Pi {
                self.initialize_pi(id, &runtime).await
            } else {
                self.initialize_acp(id, &runtime, require_resume).await
            }
        })
        .await
        .unwrap_or_else(|_| Err(format!("{} 会话初始化超时", descriptor.display_name)));
        if let Err(error) = result {
            let view = self.view(id)?;
            if view.instance_id.as_deref() != Some(instance.as_str()) {
                return Err(view.error.unwrap_or(error));
            }
            let diagnostic = runtime.bridge.diagnostic_tail();
            let error = if diagnostic.is_empty() {
                error
            } else {
                format!("{error}\n{diagnostic}")
            };
            self.runtime_failed(id, &runtime, &error);
            return Err(error);
        }
        self.update(id, Some(&instance), |v| {
            if v.state == "starting" {
                v.state = "idle".into();
            }
        });
        if wire == Wire::Pi { self.refresh_pi_model_choices(id); }
        self.persist(id)?;
        if wire == Wire::Pi && !allow_readonly {
            let host = self.clone();
            let id = id.to_owned();
            let runtime = runtime.clone();
            tokio::spawn(async move { host.refresh_pi_metadata(&id, &runtime).await });
        }
        if !allow_readonly { self.retry_receipts(Some(id)); }
        Ok(runtime)
    }
    pub(in crate::agent_host) fn pi_rust_runtimes(&self) -> Vec<(String, Arc<Runtime>)> {
        let state = lock(&self.state);
        lock(&self.runtimes).iter().filter_map(|(id, runtime)| {
            state.sessions.get(id)
                .filter(|view| crate::agent_host::driver::driver_for(&view.binding.harness_id).is_managed_pi())
                .map(|_| (id.clone(), runtime.clone()))
        }).collect()
    }

    pub(in crate::agent_host) fn recover_pi_rust_binding(&self, id: &str) -> Result<(), String> {
        let view = self.view(id)?;
        let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
        if let Some(path) = crate::agent_host::pi_rust::recover(&self.directory, &view.binding, &cwd)? {
            crate::agent_host::pi_rust::mark_saved(&self.directory, &view.binding)?;
            self.update(id, view.instance_id.as_deref(), |target| {
                target.binding.native_session_id = Some(id.into());
                target.binding.native_session_path = Some(metadata::display_path(&path));
            });
            self.persist(id)?;
        } else if view.messages.iter().any(|message| {
            message.role == "assistant"
                && message.raw_kind != "command_output"
                && !message.is_error
                && !message.streaming
        }) {
            crate::agent_host::pi_rust::mark_saved(&self.directory, &view.binding)?;
            return Err("Pi Rust 尚未生成存档，已保留会话绑定".into());
        }
        Ok(())
    }

    pub(in crate::agent_host) async fn refresh_pi_runtime_for_send(
        self: &Arc<Self>,
        id: &str,
        runtime: Arc<Runtime>,
    ) -> Result<Arc<Runtime>, String> {
        self.prepare_pi_model_runtime(id, runtime).await
    }

    pub fn runtime_failed(self: &Arc<Self>, id: &str, runtime: &Arc<Runtime>, error: &str) {
        self.orchestration.clear_session(id);
        self.injections.clear_session(id);
        self.browser.finish(id, &runtime.instance);
        self.settle_bot_mail_asks(id);
        runtime.closing.store(true, Ordering::Release);
        runtime.cancel_seq.fetch_add(1, Ordering::AcqRel);
        runtime.active_prompts.store(0, Ordering::Release);
        runtime.drain_fs_approvals();
        let bridge = runtime.bridge.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn_blocking(move || bridge.close());
        } else {
            bridge.close();
        }
        {
            let mut runtimes = lock(&self.runtimes);
            if runtimes
                .get(id)
                .map(|r| r.instance == runtime.instance)
                .unwrap_or(false)
            {
                runtimes.remove(id);
            }
        }
        let mut crashed_subagent = false;
        self.update(id, Some(&runtime.instance), |v| {
            v.state = "crashed".into();
            v.instance_id = None;
            v.error = Some(error.into());
            v.pending_requests.clear();
            crashed_subagent = v.binding.subagent.is_some();
            settle_unfinished_turn_messages(v, true);
        });
        if crashed_subagent {
            self.settle_run(id, RunOutcome::Failed, Some(error));
        }
    }
    pub fn stop_runtime(&self, id: &str) -> Result<(), String> {
        self.stop_runtime_with_queue(id, false)
    }

    fn prepare_stop_runtime(&self, id: &str) -> Option<(Arc<Runtime>, bool)> {
        let runtime = lock(&self.runtimes).remove(id)?;
        self.orchestration.clear_session(id);
        self.injections.clear_session(id);
        self.browser.finish(id, &runtime.instance);
        runtime.closing.store(true, Ordering::Release);
        runtime.cancel_seq.fetch_add(1, Ordering::AcqRel);
        runtime.active_prompts.store(0, Ordering::Release);
        runtime.drain_fs_approvals();
        let is_pi_rust = self
            .view(id)
            .is_ok_and(|view| crate::agent_host::driver::driver_for(&view.binding.harness_id).is_managed_pi());
        Some((runtime, is_pi_rust))
    }

    fn finish_stop_runtime(&self, id: &str, preserve_queue: bool) {
        self.update(id, None, |v| {
            v.state = "stopped".into();
            v.instance_id = None;
            v.pending_requests.clear();
            if !preserve_queue {
                v.queue.clear();
                v.queue_paused = false;
            }
            settle_unfinished_turn_messages(v, true);
            if let Some(meta) = v.binding.subagent.as_mut() {
                if meta.run_seq > meta.completed_seq {
                    meta.completed_seq = meta.run_seq;
                    meta.last_outcome = Some(RunOutcome::Cancelled);
                }
            }
        });
    }

    pub(in crate::agent_host) fn stop_runtime_with_queue(&self, id: &str, preserve_queue: bool) -> Result<(), String> {
        if let Some((runtime, is_pi_rust)) = self.prepare_stop_runtime(id) {
            if is_pi_rust {
                runtime.bridge.close_gracefully();
                let _ = self.recover_pi_rust_binding(id);
            } else {
                runtime.bridge.close();
            }
        }
        self.finish_stop_runtime(id, preserve_queue);
        Ok(())
    }

    pub(in crate::agent_host) async fn stop_runtime_async(&self, id: &str, preserve_queue: bool) -> Result<(), String> {
        if let Some((runtime, is_pi_rust)) = self.prepare_stop_runtime(id) {
            let bridge = runtime.bridge.clone();
            tokio::task::spawn_blocking(move || {
                if is_pi_rust {
                    bridge.close_gracefully();
                } else {
                    bridge.close();
                }
            })
            .await
            .map_err(|e| e.to_string())?;
            if is_pi_rust {
                let _ = self.recover_pi_rust_binding(id);
            }
        }
        self.finish_stop_runtime(id, preserve_queue);
        Ok(())
    }
    pub fn close_all(&self) {
        let ids = lock(&self.runtimes).keys().cloned().collect::<Vec<_>>();
        for id in ids {
            let _ = self.stop_runtime(&id);
        }
        if let Some(remote) = lock(&self.remote).take() {
            for stop in remote.stops {
                let _ = stop.send(());
            }
        }
        self.pty.shutdown_all();
        self.vcs_watcher.shutdown();
        self.remote_disconnect.notify_waiters();
        self.shutdown.notify_waiters();
    }
}
