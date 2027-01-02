//! Workspace, harness configuration, usage, models, assets and remote device command handlers.
//! Extracted from `commands.rs` to establish clean per-domain command boundaries.

use super::{
    adapter::QUERY_TIMEOUT,
    driver::driver_for,
    bridge::{lock, Wire},
    coordinator::Host,
    protocol::*,
    registry,
};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

impl Host {
    pub(super) async fn execute_workspace_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let payload = &command.payload;
        match command.operation.as_str() {
            "workspace.list" => Ok(json!(lock(&self.state)
                .workspaces
                .values()
                .collect::<Vec<_>>())),
            "workspace.add" => {
                self.require_device_write(principal)?;
                let workspace = self.workspace(&text(payload, "cwd"))?;
                let host = self.clone();
                tokio::spawn(async move {
                    if let Err(error) = host.refresh_native_history().await {
                        log::warn!("原生会话刷新失败：{error}");
                    }
                });
                Ok(json!(workspace))
            }
            "workspace.sessions.refresh" => {
                self.refresh_native_history().await?;
                Ok(json!({}))
            }
            "workspace.remove" => {
                self.require_device_write(principal)?;
                let wid = text(payload, "workspaceId");
                let has_busy = lock(&self.state)
                    .sessions
                    .values()
                    .any(|v| v.binding.workspace_id == wid && v.busy());
                if has_busy {
                    return Err("该工作区有正在运行的会话，请先停止".into());
                }
                let ids: Vec<String> = lock(&self.state)
                    .sessions
                    .values()
                    .filter(|v| v.binding.workspace_id == wid)
                    .map(|v| v.binding.id.clone())
                    .collect();
                for sid in &ids {
                    let _ = self.stop_runtime_async(sid, false).await;
                }
                {
                    let mut opening = self.opening.lock().await;
                    for sid in &ids {
                        opening.remove(sid);
                    }
                }
                // Removing a workspace only unmounts it from scanning/runtime; keep session metadata and physical files intact.
                lock(&self.store).remove_workspace(&wid)?;
                let mut st = lock(&self.state);
                for sid in &ids {
                    st.sessions.remove(sid);
                    st.published_messages.remove(sid);
                    st.published_revisions.remove(sid);
                    st.dirty.remove(sid);
                    st.dirty_messages.remove(sid);
                }
                st.workspaces.remove(&wid);
                st.global_dirty = true;
                drop(st);
                self.sync_vcs_watchers();
                Ok(json!({}))
            }
            "workspace.skills" => {
                let wid = text(payload, "workspaceId");
                let driver = driver_for(&text(payload, "harnessId"));
                if !driver.supports_workspace_skill_scan() {
                    return Err("该代理的技能由运行时提供".into());
                }
                let cwd = lock(&self.state)
                    .workspaces
                    .get(&wid)
                    .map(|w| w.cwd.clone())
                    .ok_or("工作区不存在")?;
                let session = self.view(command.session_id.as_deref().ok_or("缺少会话标识")?)?;
                if session.binding.workspace_id != wid
                    || driver_for(&session.binding.harness_id).family_key() != driver.family_key()
                {
                    return Err("技能目录与当前会话不匹配".into());
                }
                let skills = tokio::task::spawn_blocking(move || {
                    let home = dirs::home_dir().unwrap_or_default();
                    let gemini = match std::env::var_os("GEMINI_HOME") {
                        Some(value) if !value.is_empty() => {
                            let path = std::path::PathBuf::from(value);
                            if let Ok(rest) = path.strip_prefix("~") {
                                home.join(rest)
                            } else {
                                path
                            }
                        }
                        _ => home.join(".gemini"),
                    };
                    let cwd = std::path::PathBuf::from(cwd);
                    let roots = [
                        (gemini.join("config/skills"), "全局"),
                        (cwd.join(".gemini/skills"), "项目"),
                        (gemini.join("antigravity-cli/skills"), "CLI"),
                        (cwd.join(".agents/skills"), "项目"),
                    ];
                    let mut list = vec![];
                    let mut seen = std::collections::HashSet::new();
                    for (root, source) in roots {
                        let Ok(entries) = std::fs::read_dir(&root) else {
                            continue;
                        };
                        for entry in entries.flatten() {
                            let skill_md = entry.path().join("SKILL.md");
                            if !skill_md.is_file() {
                                continue;
                            }
                            let directory = entry.file_name().to_string_lossy().into_owned();
                            if directory.starts_with('.') {
                                continue;
                            }
                            let Ok(content) = std::fs::read_to_string(&skill_md) else {
                                continue;
                            };
                            let Some(frontmatter) = content
                                .strip_prefix("---\n")
                                .or_else(|| content.strip_prefix("---\r\n"))
                                .and_then(|body| body.split_once("\n---").map(|(header, _)| header))
                            else {
                                continue;
                            };
                            let Ok(metadata) = serde_yaml::from_str::<serde_yaml::Value>(frontmatter)
                            else {
                                continue;
                            };
                            let Some(name) = metadata
                                .get("name")
                                .and_then(serde_yaml::Value::as_str)
                                .map(str::trim)
                                .filter(|name| !name.is_empty() && !name.chars().any(char::is_whitespace))
                            else {
                                continue;
                            };
                            let description = metadata
                                .get("description")
                                .and_then(serde_yaml::Value::as_str)
                                .unwrap_or("");
                            if seen.insert(name.to_lowercase()) {
                                list.push(json!({
                                    "name": name,
                                    "description": description,
                                    "path": super::metadata::display_path(&skill_md),
                                    "source": source,
                                }));
                            }
                        }
                    }
                    list
                })
                .await
                .map_err(|e| e.to_string())?;
                Ok(json!({ "skills": skills }))
            }
            op => Err(format!("不支持的工作区操作：{op}")),
        }
    }

    pub(super) async fn execute_harness_and_settings_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let operation = command.operation.as_str();
        let payload = &command.payload;
        match operation {
            "harness.pi_rust.status" => {
                principal.require_desktop()?;
                Ok(super::pi_rust_install::status(&self.directory, self.pi_rust_installing.try_lock().is_err()))
            }
            "harness.pi_rust.install" => {
                principal.require_desktop()?;
                if !super::pi_rust_install::installation_enabled() {
                    return Err("当前构建未开放 Pi Rust 安装入口".into());
                }
                let _installing = self.pi_rust_installing.try_lock().map_err(|_| "Pi Rust 正在安装或卸载")?;
                let _profile = self.pi_rust_profile.lock().await;
                let runtimes = self.pi_rust_runtimes();
                let mut guards = Vec::with_capacity(runtimes.len());
                for (_, runtime) in &runtimes {
                    guards.push(runtime.gate.try_lock().map_err(|_| "Pi Rust 正在处理操作，请稍后更新")?);
                }
                if runtimes.iter().any(|(id, _)| self.view(id).is_ok_and(|view| view.busy())) {
                    return Err("请先停止正在运行的 Pi Rust 会话，再安装或更新".into());
                }
                let host = self.clone();
                let ids: Vec<_> = runtimes.iter().map(|(id, _)| id.clone()).collect();
                let result = tokio::task::spawn_blocking(move || {
                    for id in ids { let _ = host.stop_runtime(&id); }
                    super::pi_rust_install::install(&host.directory)
                }).await;
                drop(guards);
                lock(&self.state).global_dirty = true;
                result.map_err(|error| error.to_string())?
            }
            "harness.pi_rust.uninstall" => {
                principal.require_desktop()?;
                let _installing = self.pi_rust_installing.try_lock().map_err(|_| "Pi Rust 正在安装或卸载")?;
                let _profile = self.pi_rust_profile.lock().await;
                let runtimes = self.pi_rust_runtimes();
                let mut guards = Vec::with_capacity(runtimes.len());
                for (_, runtime) in &runtimes {
                    guards.push(runtime.gate.try_lock().map_err(|_| "Pi Rust 正在处理操作，请稍后卸载")?);
                }
                if runtimes.iter().any(|(id, _)| self.view(id).is_ok_and(|view| view.busy())) {
                    return Err("请先停止正在运行的 Pi Rust 会话，再卸载".into());
                }
                let host = self.clone();
                let ids: Vec<_> = runtimes.iter().map(|(id, _)| id.clone()).collect();
                let result = tokio::task::spawn_blocking(move || {
                    for id in ids { host.stop_runtime(&id)?; }
                    super::pi_rust_install::uninstall(&host.directory)
                }).await;
                drop(guards);
                lock(&self.state).global_dirty = true;
                result.map_err(|error| error.to_string())?
            }
            "harness.list" => {
                let harnesses = self.harnesses();
                if principal.desktop { Ok(json!(harnesses)) }
                else { Ok(json!(harnesses.iter().map(super::coordinator::remote_harness).collect::<Vec<_>>())) }
            }
            "usage.sync" => {
                principal.require_desktop()?;
                let _guard = self.usage_sync.lock().await;
                let directory = self.directory.clone();
                tokio::task::spawn_blocking(move || super::usage::sync(&directory))
                    .await
                    .map_err(|e| e.to_string())?
            }
            "usage.query" => {
                principal.require_desktop()?;
                let directory = self.directory.clone();
                let options = payload.clone();
                tokio::task::spawn_blocking(move || super::usage::query(&directory, &options))
                    .await
                    .map_err(|e| e.to_string())?
            }
            "pi.models.read" => {
                principal.require_desktop()?;
                super::pi_settings::read_models()
            }
            "pi.version" => {
                principal.require_desktop()?;
                let descriptor = self
                    .harnesses()
                    .into_iter()
                    .find(|h| h.id == "pi")
                    .ok_or("Pi 未配置")?;
                let (binary, mut args) = registry::launch(&descriptor)?;
                args.push("--version".into());
                let version = tokio::task::spawn_blocking(move || {
                    super::pi_settings::run_command(&binary, &args, Duration::from_secs(10))
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "version": version }))
            }
            "pi.models.save" => {
                principal.require_desktop()?;
                let mut result = super::pi_settings::save_models(payload)?;
                // Saving refreshes chooser metadata, never an active generation.
                result["catalogError"] = json!(self.refresh_pi_model_catalog().err());
                Ok(result)
            }
            "pi.models.test" => {
                principal.require_desktop()?;
                let provider = text(payload, "provider");
                let model = text(payload, "modelId");
                if provider.is_empty() || model.is_empty() {
                    return Err("请选择已保存的服务商和模型".into());
                }
                let descriptor = self
                    .harnesses()
                    .into_iter()
                    .find(|h| h.id == "pi")
                    .ok_or("Pi 未配置")?;
                let (binary, mut args) = registry::launch(&descriptor)?;
                args.extend([
                    "--mode".into(),
                    "rpc".into(),
                    "--no-session".into(),
                    "--no-tools".into(),
                    "--no-extensions".into(),
                    "--no-skills".into(),
                    "--no-prompt-templates".into(),
                    "--no-context-files".into(),
                ]);
                let cwd = super::history::pi_home()
                    .filter(|p| p.is_dir())
                    .or_else(dirs::home_dir)
                    .ok_or("无法定位工作目录")?;
                let (bridge, mut frames) = tokio::task::spawn_blocking(move || {
                    super::bridge::Bridge::spawn(&binary, &args, &cwd, Wire::Pi)
                })
                .await
                .map_err(|e| e.to_string())??;
                let started = std::time::Instant::now();
                let result = tokio::time::timeout(Duration::from_secs(60), async {
                    bridge
                        .request(
                            "set_model",
                            json!({"provider": provider, "modelId": model}),
                            QUERY_TIMEOUT,
                        )
                        .await?;
                    bridge
                        .request("prompt", json!({"message": "Reply only OK."}), QUERY_TIMEOUT)
                        .await?;
                    let mut received_text = false;
                    while let Some(frame) = frames.recv().await {
                        if frame.get("type").and_then(Value::as_str) == Some("message_end") {
                            if let Some(message) = frame.get("message") {
                                if let Some(error) = message
                                    .get("errorMessage")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                                {
                                    return Err(error.to_string());
                                }
                                if message.get("role").and_then(Value::as_str) == Some("assistant") {
                                    received_text |= !super::history::content_text(
                                        message.get("content").unwrap_or(&Value::Null),
                                    )
                                    .trim()
                                    .is_empty();
                                }
                            }
                        }
                        if frame.get("type").and_then(Value::as_str) == Some("agent_end") {
                            return if received_text {
                                Ok(())
                            } else {
                                Err("模型没有返回文本".into())
                            };
                        }
                    }
                    Err("Pi 测试进程已退出".into())
                })
                .await;
                bridge.close();
                result.map_err(|_| "模型测试超时".to_string())??;
                Ok(json!({ "elapsedMs": started.elapsed().as_millis() as u64 }))
            }
            "pi.assets.list" => {
                principal.require_desktop()?;
                let workspace_id = text(payload, "workspaceId");
                let cwd = lock(&self.state)
                    .workspaces
                    .get(&workspace_id)
                    .map(|w| w.cwd.clone());
                let kind = text(payload, "kind");
                tokio::task::spawn_blocking(move || super::pi_settings::assets(&kind, cwd.as_deref()))
                    .await
                    .map_err(|e| e.to_string())?
            }
            "harness.assets.list" => {
                principal.require_desktop()?;
                let workspace_id = text(payload, "workspaceId");
                let cwd = lock(&self.state)
                    .workspaces
                    .get(&workspace_id)
                    .map(|w| w.cwd.clone());
                let harness = text(payload, "harnessId");
                let kind = text(payload, "kind");
                let profile = super::driver::driver_for(&harness).is_managed_pi()
                    .then(|| super::pi_rust_install::profile_dir(&self.directory));
                tokio::task::spawn_blocking(move || match kind.as_str() {
                    _ if profile.is_some() => super::pi_settings::managed_inventory(profile.as_deref().unwrap(), &kind, cwd.as_deref()),
                    "skills" => super::asset_inventory::skills(&harness, cwd.as_deref()),
                    "plugins" => super::asset_inventory::plugins(&harness),
                    _ => Err("不支持的资源类型".into()),
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "harness.providers.list" => {
                principal.require_desktop()?;
                let host = self.clone();
                let harness = text(payload, "harnessId");
                tokio::task::spawn_blocking(move || super::providers::list(&host, &harness))
                    .await
                    .map_err(|e| e.to_string())?
            }
            "harness.providers.save" => {
                principal.require_desktop()?;
                let _gate = self.provider_gate.write().await;
                let host = self.clone();
                let harness = text(payload, "harnessId");
                let payload = payload.clone();
                tokio::task::spawn_blocking(move || {
                    super::providers::save(&host, &harness, &payload)
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "harness.providers.native.save" => {
                principal.require_desktop()?;
                let _gate = self.provider_gate.write().await;
                let host = self.clone();
                let payload = payload.clone();
                tokio::task::spawn_blocking(move || {
                    super::providers::save_codex_native(&host, &payload)
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "harness.providers.import"
            | "harness.providers.duplicate"
            | "harness.providers.discover" => {
                principal.require_desktop()?;
                let harness = text(payload, "harnessId");
                let payload = payload.clone();
                let host = self.clone();
                let op = operation.to_owned();
                let _gate = if operation == "harness.providers.discover" {
                    None
                } else {
                    Some(self.provider_gate.write().await)
                };
                tokio::task::spawn_blocking(move || {
                    super::providers::catalog_action(&host, &harness, &payload, &op)
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "harness.providers.remove" => {
                principal.require_desktop()?;
                let _gate = self.provider_gate.write().await;
                super::providers::remove(self, &text(payload, "harnessId"), &text(payload, "id"))
            }
            "harness.providers.activate" => {
                principal.require_desktop()?;
                let _gate = self.provider_gate.write().await;
                super::providers::activate(self, &text(payload, "harnessId"), &text(payload, "id"))
                    .await
            }
            "harness.providers.agy.migration.status" => {
                principal.require_desktop()?;
                let host = self.clone();
                tokio::task::spawn_blocking(move || super::providers::agy_migrate::status(&host))
                    .await
                    .map_err(|e| e.to_string())?
            }
            "harness.providers.agy.migration.run" => {
                principal.require_desktop()?;
                let _gate = self.provider_gate.write().await;
                let report = super::providers::agy_migrate::run(self).await?;
                let _ = self.refresh_native_history().await;
                Ok(report)
            }
            "harness.providers.reconnect" => {
                principal.require_desktop()?;
                let harness = text(payload, "harnessId");
                let id = text(payload, "id");
                let ids = {
                    let _providers = self.provider_gate.write().await;
                    super::providers::prepare_reconnect(self, &harness, &id).await?
                };
                let mut failures = Vec::new();
                for id in &ids {
                    if let Err(error) = self.ensure_runtime(id).await {
                        failures.push(format!(
                            "{}：{}",
                            self.view(id)
                                .map(|v| v.binding.title)
                                .unwrap_or_else(|_| id.clone()),
                            error
                        ));
                    }
                }
                if !failures.is_empty() {
                    return Err(format!(
                        "配置已保存，但部分线程重新连接失败：{}",
                        failures.join("；")
                    ));
                }
                Ok(json!({"count": ids.len()}))
            }
            "pi.plugins.install" => {
                principal.require_desktop()?;
                let package = text(payload, "package");
                let allowed = [
                    "pi-mcp-adapter",
                    "pi-lens",
                    "pi-subagents",
                    "@ogulcancelik/pi-codex-subagents",
                    "pi-intercom",
                    "pi-feishu-lark",
                    "pi-hide-providers",
                    "pi-rename-session",
                ];
                if !allowed.contains(&package.as_str()) {
                    return Err("不支持的推荐插件".into());
                }
                let descriptor = self
                    .harnesses()
                    .into_iter()
                    .find(|h| h.id == "pi")
                    .ok_or("Pi 未配置")?;
                let (binary, mut args) = registry::launch(&descriptor)?;
                args.extend(["install".into(), format!("npm:{package}")]);
                let message = tokio::task::spawn_blocking(move || {
                    super::pi_settings::run_command(&binary, &args, Duration::from_secs(180))
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(json!({ "message": message }))
            }
            "harness.diagnose" => {
                let list = self.harnesses();
                let items = list
                    .iter()
                    .map(|descriptor| if descriptor.id == super::pi_rust_install::ID {
                        let status = super::pi_rust_install::status(&self.directory, self.pi_rust_installing.try_lock().is_err());
                        json!({"id": descriptor.id, "displayName": descriptor.display_name, "installed": descriptor.installed,
                            "verdict": if descriptor.installed { "ready" } else { "missing_binary" }, "message": status["error"]})
                    } else { registry::diagnose_harness(descriptor) })
                    .collect::<Vec<_>>();
                Ok(json!({ "items": items }))
            }
            "harness.runtime.status" => {
                principal.require_desktop()?;
                let harness_id = text(payload, "harnessId");
                let check_remote = payload
                    .get("checkRemote")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let descriptor = self
                    .harnesses()
                    .into_iter()
                    .find(|d| d.id == harness_id)
                    .ok_or("代理配置不存在")?;
                let host_dir = self.directory.clone();
                let pi_rust_installing = self.pi_rust_installing.try_lock().is_err();
                let updating = lock(&self.runtime_updating).contains(&harness_id);
                let status = tokio::task::spawn_blocking(move || {
                    super::runtime_updates::check_harness_runtime(
                        &host_dir,
                        &descriptor,
                        pi_rust_installing,
                        updating,
                        check_remote,
                    )
                })
                .await
                .map_err(|e| e.to_string())?;
                serde_json::to_value(status).map_err(|e| e.to_string())
            }
            "harness.runtime.update" => {
                principal.require_desktop()?;
                let harness_id = text(payload, "harnessId");
                let status = super::runtime_updates::execute_runtime_update(self, &harness_id).await?;
                serde_json::to_value(status).map_err(|e| e.to_string())
            }
            "harness.save" => {
                principal.require_desktop()?;
                let descriptor: HarnessDescriptor =
                    serde_json::from_value(payload.clone()).map_err(|e| e.to_string())?;
                if descriptor.id == super::pi_rust_install::ID { return Err("Pi Rust 使用固定的托管配置".into()); }
                registry::validate_descriptor(&descriptor)?;
                if descriptor.id == "pi" && descriptor.kind != "nativePi" {
                    return Err("Pi 必须使用原生协议".into());
                }
                let mut list = self.harnesses();
                if let Some(existing) = list.iter_mut().find(|d| d.id == descriptor.id) {
                    *existing = descriptor;
                } else {
                    list.push(descriptor);
                }
                list.retain(|d| d.id != super::pi_rust_install::ID);
                lock(&self.store).set_preference("harnesses", &json!(list))?;
                lock(&self.state).global_dirty = true;
                Ok(json!({}))
            }
            "harness.delete" => {
                principal.require_desktop()?;
                let id = text(payload, "id");
                if !id.starts_with("acp:custom-") {
                    return Err("内置代理不可删除；若修改过命令可使用“恢复默认”".into());
                }
                let mut list = self.harnesses();
                list.retain(|d| d.id != id && d.id != super::pi_rust_install::ID);
                lock(&self.store).set_preference("harnesses", &json!(list))?;
                lock(&self.state).global_dirty = true;
                Ok(json!({}))
            }
            "harness.reset" => {
                principal.require_desktop()?;
                let id = text(payload, "id");
                if id == super::pi_rust_install::ID { return Err("Pi Rust 使用固定的托管配置".into()); }
                let defaults = registry::defaults();
                let def = defaults
                    .into_iter()
                    .find(|d| d.id == id)
                    .ok_or("仅内置代理支持恢复默认")?;
                let mut list = self.harnesses();
                if let Some(existing) = list.iter_mut().find(|d| d.id == id) {
                    *existing = def;
                }
                list.retain(|d| d.id != super::pi_rust_install::ID);
                lock(&self.store).set_preference("harnesses", &json!(list))?;
                lock(&self.state).global_dirty = true;
                Ok(json!({}))
            }
            "harness.docs.read" => {
                principal.require_desktop()?;
                let directory = self.directory.clone();
                tokio::task::spawn_blocking(move || {
                    let pi_home = super::history::pi_home();
                    let pi_append_path = pi_home.as_ref().map(|p| p.join("APPEND_SYSTEM.md"));
                    let pi_rust_append_path = super::pi_rust::append_system_path(&directory);
                    let pi_rust_append = super::pi_rust::effective_append_system(&pi_rust_append_path);
                    let pi_models_path = pi_home.as_ref().map(|p| p.join("models.json"));
                    let codex_agents_path = dirs::home_dir().map(|h| h.join(".codex/AGENTS.md"));
                    let antigravity_agents_path = dirs::home_dir().map(|h| h.join(".gemini/AGENTS.md"));
                    let read_opt = |p: Option<&std::path::PathBuf>| -> Result<String, String> {
                        let Some(path) = p else {
                            return Ok(String::new());
                        };
                        match std::fs::read_to_string(path) {
                            Ok(content) => Ok(content),
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                                Ok(String::new())
                            }
                            Err(error) => Err(format!("读取 {} 失败：{error}", path.display())),
                        }
                    };
                    let pi_models_providers = pi_models_path
                        .as_ref()
                        .and_then(|p| std::fs::read_to_string(p).ok())
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                        .and_then(|v| {
                            v.get("providers")
                                .and_then(|p| p.as_object())
                                .map(|o| o.keys().cloned().collect::<Vec<_>>())
                        })
                        .unwrap_or_default();
                    let pi_append_str = read_opt(pi_append_path.as_ref())?;
                    let codex_agents_str = read_opt(codex_agents_path.as_ref())?;
                    let agy_agents_str = read_opt(antigravity_agents_path.as_ref())?;
                    let pi_append_disp = pi_append_path.as_ref().map(|p| super::metadata::display_path(p)).unwrap_or_default();
                    let pi_rust_disp = super::metadata::display_path(&pi_rust_append_path);
                    let codex_disp = codex_agents_path.as_ref().map(|p| super::metadata::display_path(p)).unwrap_or_default();
                    let agy_disp = antigravity_agents_path.as_ref().map(|p| super::metadata::display_path(p)).unwrap_or_default();
                    let docs = json!([
                        {
                            "harnessId": "pi",
                            "target": "piAppendSystem",
                            "label": "Pi global appended instructions",
                            "path": pi_append_disp,
                            "content": pi_append_str,
                            "error": Value::Null,
                        },
                        {
                            "harnessId": "pi-rust",
                            "target": "piRustAppendSystem",
                            "label": "Pi Rust global appended instructions",
                            "path": pi_rust_disp,
                            "content": pi_rust_append.as_ref().ok(),
                            "error": pi_rust_append.as_ref().err(),
                        },
                        {
                            "harnessId": "acp:codex",
                            "target": "codexAgents",
                            "label": "Codex global instructions",
                            "path": codex_disp,
                            "content": codex_agents_str,
                            "error": Value::Null,
                        },
                        {
                            "harnessId": "acp:antigravity",
                            "target": "antigravityAgents",
                            "label": "Antigravity global instructions",
                            "path": agy_disp,
                            "content": agy_agents_str,
                            "error": Value::Null,
                        },
                    ]);
                    Ok(json!({
                        "docs": docs,
                        "piAppendSystemPath": pi_append_disp,
                        "piAppendSystem": pi_append_str,
                        "piRustAppendSystemPath": pi_rust_disp,
                        "piRustAppendSystem": pi_rust_append.as_ref().ok(),
                        "piRustAppendSystemError": pi_rust_append.as_ref().err(),
                        "piModelsPath": pi_models_path.as_ref().map(|p| super::metadata::display_path(p)).unwrap_or_default(),
                        "piModelsProviders": pi_models_providers,
                        "codexAgentsPath": codex_disp,
                        "codexAgents": codex_agents_str,
                        "antigravityAgentsPath": agy_disp,
                        "antigravityAgents": agy_agents_str,
                    }))
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "harness.docs.save" => {
                principal.require_desktop()?;
                let target = text(payload, "target");
                let content = text(payload, "content");
                let expected = payload.get("expected").and_then(Value::as_str).map(str::to_owned);
                let directory = self.directory.clone();
                if content.len() > 256 * 1024 {
                    return Err("配置文本超过 256 KiB 限制".into());
                }
                tokio::task::spawn_blocking(move || {
                    let path = match target.as_str() {
                        "piAppendSystem" => super::history::pi_home()
                            .map(|p| p.join("APPEND_SYSTEM.md"))
                            .ok_or("找不到 Pi 配置目录")?,
                        "piRustAppendSystem" => super::pi_rust::append_system_path(&directory),
                        "codexAgents" => dirs::home_dir()
                            .map(|h| h.join(".codex/AGENTS.md"))
                            .ok_or("找不到 Codex 主目录")?,
                        "antigravityAgents" => dirs::home_dir()
                            .map(|h| h.join(".gemini/AGENTS.md"))
                            .ok_or("找不到 Antigravity 主目录")?,
                        _ => return Err("不支持的配置文件目标".into()),
                    };
                    if let Some(expected) = expected.as_deref() {
                        let current = if target == "piRustAppendSystem" {
                            super::pi_rust::effective_append_system(&path)?
                        } else {
                            match std::fs::read_to_string(&path) {
                                Ok(content) => content,
                                Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
                                Err(error) => return Err(format!("读取配置失败：{error}")),
                            }
                        };
                        if current != expected {
                            return Err("配置文件已被其他程序修改，请重新打开设置后再保存".into());
                        }
                    }
                    if let Some(parent) = path.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                        let mut file =
                            tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
                        std::io::Write::write_all(&mut file, content.as_bytes())
                            .map_err(|e| e.to_string())?;
                        file.persist(&path).map_err(|e| e.error.to_string())?;
                    } else {
                        return Err("无法定位配置目录".into());
                    }
                    Ok(json!({ "saved": super::metadata::display_path(&path) }))
                })
                .await
                .map_err(|e| e.to_string())?
            }
            op => Err(format!("不支持的代理配置操作：{op}")),
        }
    }

    pub fn notepad_changed(&self, revision: u32) {
        self.emit_event("host.notepad.changed", json!(codev_db::notepad::NotepadChanged { revision }));
    }

    pub(super) async fn execute_host_admin_command(
        self: &Arc<Self>,
        principal: &Principal,
        command: &Command,
    ) -> Result<Value, String> {
        let operation = command.operation.as_str();
        let payload = &command.payload;
        match operation {
            "host.orchestration.get" => {
                serde_json::to_value(self.orchestration_settings()).map_err(|e| e.to_string())
            }
            "host.builtin_skills.list" => {
                serde_json::to_value(self.list_builtin_skills()).map_err(|e| e.to_string())
            }
            "host.orchestration.set" => {
                principal.require_desktop()?;
                let next: super::protocol::OrchestrationSettings =
                    serde_json::from_value(payload.clone()).map_err(|_| "编排设置格式无效")?;
                let saved = self.set_orchestration_settings(next)?;
                serde_json::to_value(saved).map_err(|e| e.to_string())
            }
            "host.quick_harnesses.get" => Ok(lock(&self.store)
                .preference("quickHarnesses")
                .unwrap_or(Value::Null)),
            "host.quick_harnesses.set" => {
                principal.require_desktop()?;
                let ids = payload
                    .get("harnessIds")
                    .and_then(Value::as_array)
                    .ok_or("缺少代理列表")?;
                let available = self.harnesses();
                if ids.iter().any(|id| {
                    !id.as_str()
                        .is_some_and(|id| available.iter().any(|h| h.id == id))
                }) {
                    return Err("代理列表包含未注册的代理".into());
                }
                lock(&self.store).set_preference("quickHarnesses", &json!(ids))?;
                Ok(json!({}))
            }
            "host.project_harnesses.get" => Ok(lock(&self.store)
                .preference("projectHarnesses")
                .unwrap_or(Value::Null)),
            "host.project_harnesses.set" => {
                principal.require_desktop()?;
                let workspace_id = text(payload, "workspaceId");
                if !lock(&self.state).workspaces.contains_key(&workspace_id) {
                    return Err("工作区不存在".into());
                }
                let ids = payload
                    .get("harnessIds")
                    .and_then(Value::as_array)
                    .ok_or("缺少代理列表")?;
                let available = self.harnesses();
                if ids.iter().any(|id| {
                    !id.as_str()
                        .is_some_and(|id| available.iter().any(|h| h.id == id))
                }) {
                    return Err("代理列表包含未注册的代理".into());
                }
                let store = lock(&self.store);
                let mut all = store
                    .preference("projectHarnesses")
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                all.insert(workspace_id, json!(ids));
                store.set_preference("projectHarnesses", &Value::Object(all))?;
                Ok(json!({}))
            }
            "host.policy.get" => {
                let raw = lock(&self.store)
                    .preference("hostToolsPolicy")
                    .and_then(|v| v.as_object().cloned())
                    .unwrap_or_default();
                let mut normalized = serde_json::Map::new();
                for (harness_id, entry) in raw {
                    let policy = super::protocol::HostToolsPolicy::from_value(&entry);
                    normalized.insert(
                        harness_id,
                        serde_json::to_value(&policy).map_err(|e| e.to_string())?,
                    );
                }
                let (trusted, trusted_rust) = {
                    let store = lock(&self.store);
                    (
                        store.preference("trustedPiExtensions").unwrap_or_else(|| json!({})),
                        store.preference(super::pi_rust::EXTENSION_TRUST_KEY).unwrap_or_else(|| json!({})),
                    )
                };
                let git_ui_enabled = self.vcs_background_enabled();
                Ok(json!({
                    "policies": Value::Object(normalized),
                    "trustedPiExtensions": trusted,
                    "trustedPiRustExtensions": trusted_rust,
                    "gitUiEnabled": git_ui_enabled,
                }))
            }
            "host.policy.set" => {
                principal.require_desktop()?;
                if let Some(harness_id) = payload.get("harnessId").and_then(Value::as_str) {
                    let mut policy = self.host_tools_policy(harness_id);
                    if let Some(read) = payload.get("read").and_then(Value::as_str) {
                        if matches!(read, "deny" | "ask" | "allow") {
                            policy.read = read.into();
                        }
                    } else if let Some(read) = payload.get("read").and_then(Value::as_bool) {
                        policy.read = if read { "allow" } else { "deny" }.into();
                    }
                    if let Some(write) = payload.get("write").and_then(Value::as_str) {
                        if matches!(write, "deny" | "ask" | "allow") {
                            policy.write = write.into();
                        }
                    }
                    if let Some(permission) = payload.get("permission").and_then(Value::as_str) {
                        if matches!(permission, "ask" | "allow_read" | "allow_all" | "deny") {
                            policy.permission = permission.into();
                        }
                    }
                    if let Some(allow_outside) =
                        payload.get("allowOutsideWorkspace").and_then(Value::as_bool)
                    {
                        policy.allow_outside_workspace = allow_outside;
                    }
                    let store = lock(&self.store);
                    let mut all = store
                        .preference("hostToolsPolicy")
                        .and_then(|v| v.as_object().cloned())
                        .unwrap_or_default();
                    all.insert(
                        harness_id.into(),
                        serde_json::to_value(&policy).map_err(|e| e.to_string())?,
                    );
                    store.set_preference("hostToolsPolicy", &Value::Object(all))?;
                }
                if let Some(cwd) = payload.get("trustWorkspaceCwd").and_then(Value::as_str) {
                    let trust_key = match payload["trustHarnessId"].as_str() {
                        Some(super::pi_rust_install::ID) => super::pi_rust::EXTENSION_TRUST_KEY,
                        None | Some("pi") => "trustedPiExtensions",
                        Some(_) => return Err("未知的 Pi 运行器".into()),
                    };
                    let store = lock(&self.store);
                    let mut all = store
                        .preference(trust_key)
                        .and_then(|v| v.as_object().cloned())
                        .unwrap_or_default();
                    if let Some(trusted) = payload.get("trusted").and_then(Value::as_bool) {
                        all.insert(cwd.into(), json!(trusted));
                    } else {
                        all.remove(cwd);
                    }
                    store.set_preference(trust_key, &Value::Object(all))?;
                }
                if let Some(enabled) = payload.get("gitUiEnabled").and_then(Value::as_bool) {
                    self.set_vcs_background_enabled(enabled)?;
                }
                Ok(json!({}))
            }
            "host.remote.status" => {
                principal.require_desktop()?;
                Ok(self.remote_status_detailed().await)
            }
            "host.remote.enable" => {
                principal.require_desktop()?;
                let port = match payload.get("port").and_then(Value::as_u64) {
                    Some(p) if (1..=65535).contains(&p) => Some(p as u16),
                    Some(_) => return Err("端口必须在 1–65535 之间".into()),
                    None => None,
                };
                let bind_mode = payload.get("bindMode").and_then(Value::as_str);
                self.enable_remote(port, bind_mode).await
            }
            "host.remote.disable" => {
                principal.require_desktop()?;
                self.disable_remote();
                Ok(self.remote_status_detailed().await)
            }
            "host.remote.config.set" => {
                principal.require_desktop()?;
                let prev = self.remote_config();
                let mut next = prev.clone();
                if let Some(auto_start) = payload.get("autoStart").and_then(Value::as_bool) {
                    next.auto_start = auto_start;
                }
                if let Some(sso) = payload.get("tailscaleSso").and_then(Value::as_bool) {
                    next.tailscale_sso = sso;
                }
                if let Some(mode) = payload.get("bindMode").and_then(Value::as_str) {
                    if mode != super::auth::BIND_MODE_TAILSCALE
                        && mode != super::auth::BIND_MODE_ALL
                    {
                        return Err("不支持的监听范围".into());
                    }
                    next.bind_mode = mode.to_string();
                }
                if let Some(p) = payload.get("port").and_then(Value::as_u64) {
                    if !(1..=65535).contains(&p) {
                        return Err("端口必须在 1–65535 之间".into());
                    }
                    next.port = p as u16;
                }
                let need_rebind = lock(&self.remote).is_some()
                    && (next.port != prev.port || next.bind_mode != prev.bind_mode);
                if need_rebind {
                    self.save_remote_config(&next)?;
                    self.disable_remote();
                    if let Err(err) = self.enable_remote(Some(next.port), Some(&next.bind_mode)).await {
                        // Roll back previous listener & config if the new bind target failed.
                        let _ = self.save_remote_config(&prev);
                        let _ = self
                            .enable_remote(Some(prev.port), Some(&prev.bind_mode))
                            .await;
                        return Err(err);
                    }
                } else {
                    self.save_remote_config(&next)?;
                }
                Ok(self.remote_status_detailed().await)
            }
            "host.remote.reset" => {
                principal.require_desktop()?;
                self.disable_remote();
                let _ = self.save_remote_config(&super::auth::RemoteConfig::default());
                {
                    let store = lock(&self.store);
                    let devices = store.devices()?;
                    for device in devices {
                        let revoked = device
                            .get("revoked")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        if !revoked {
                            if let Some(id) = device.get("id").and_then(Value::as_str) {
                                let _ = store.revoke_device(id);
                            }
                        }
                    }
                    let _ = store.set_preference("remoteReadOnlyDevices", &json!([]));
                }
                self.emit_devices_changed();
                Ok(self.remote_status_detailed().await)
            }
            "host.remote.disconnect_all" => {
                principal.require_desktop()?;
                self.disconnect_all_remote_sessions();
                Ok(json!({ "disconnected": true }))
            }
            "host.notepad.load" => {
                let db = self.app_db.clone();
                let mut pad = tokio::task::spawn_blocking(move || db.load_notepad())
                    .await.map_err(|e| e.to_string())??;
                pad.read_only = self.is_device_read_only(principal);
                Ok(json!(pad))
            }
            "host.notepad.save" => {
                self.require_device_write(principal)?;
                let pad = serde_json::from_value(payload.clone()).map_err(|_| "记事本数据无效")?;
                let db = self.app_db.clone();
                let revision = tokio::task::spawn_blocking(move || db.save_notepad(&pad))
                    .await.map_err(|e| e.to_string())??;
                self.notepad_changed(revision);
                Ok(json!(revision))
            }
            "host.org.get" => {
                let scope = text(payload, "scope");
                let db = self.app_db.clone();
                tokio::task::spawn_blocking(move || {
                    if scope == "agent" {
                        db.load_agent_org()
                    } else {
                        db.load_workspace_org()
                    }
                })
                .await
                .map_err(|e| e.to_string())?
            }
            "host.org.set" => {
                self.require_device_write(principal)?;
                let scope = if text(payload, "scope") == "agent" {
                    "agent"
                } else {
                    "workspace"
                };
                let org = payload
                    .get("organization")
                    .cloned()
                    .unwrap_or_else(|| payload.clone());
                let db = self.app_db.clone();
                let org_for_db = org.clone();
                let is_agent = scope == "agent";
                tokio::task::spawn_blocking(move || {
                    if is_agent {
                        db.save_agent_org(&org_for_db)
                    } else {
                        db.save_workspace_org(&org_for_db)
                    }
                })
                .await
                .map_err(|e| e.to_string())??;
                self.emit_event(
                    "host.org.changed",
                    json!({ "scope": scope, "organization": org }),
                );
                Ok(json!({ "ok": true }))
            }
            "host.pair.start" => {
                principal.require_desktop()?;
                self.begin_pairing()
            }
            "host.devices" => {
                principal.require_desktop()?;
                self.device_snapshot()
            }
            "host.device.token.create" => {
                principal.require_desktop()?;
                self.create_device_token(&text(payload, "deviceName"))
            }
            "host.device.write" => {
                principal.require_desktop()?;
                let list = self.set_device_write(
                    &text(payload, "id"),
                    payload
                        .get("enabled")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                )?;
                self.emit_devices_changed();
                Ok(json!({ "remoteReadOnlyDevices": list }))
            }
            "host.device.approve" | "host.device.deny" => {
                principal.require_desktop()?;
                self.decide_device(&text(payload, "id"), operation == "host.device.approve")
            }
            "host.device.revoke" => {
                principal.require_desktop()?;
                lock(&self.store).revoke_device(&text(payload, "id"))?;
                self.emit_devices_changed();
                Ok(json!({}))
            }
            op => Err(format!("不支持的主机管理操作：{op}")),
        }
    }
}
