use super::*;

impl Host {
    pub fn flush(&self) {
        let (mut outgoing, global_payload) = {
            let mut state = lock(&self.state);
            let mut events_to_send = Vec::new();
            let ids = state.dirty.drain().collect::<Vec<_>>();
            for id in ids {
                let Some((view, order, changed, summary_val, instance_id, base_revision)) = ({
                    let state_ref = &mut *state;
                    state_ref.sessions.get(&id).map(|session| {
                        let dirty_set = state_ref.dirty_messages.remove(&id);
                        let base_revision = state_ref.published_revisions.insert(id.clone(), session.revision);
                        let published = state_ref.published_messages.entry(id.clone()).or_default();
                        let mut changed = Vec::new();
                        let mut order = Vec::with_capacity(session.messages.len());
                        let mut current_ids = HashSet::with_capacity(session.messages.len());
                        let full_check = published.is_empty() && !session.messages.is_empty();
                        for m in &session.messages {
                            order.push(m.id.clone());
                            current_ids.insert(m.id.clone());
                            let candidate = full_check
                                || dirty_set.as_ref().is_none_or(|d| d.contains(&m.id))
                                || !published.contains_key(&m.id);
                            if candidate && published.get(&m.id) != Some(m) {
                                changed.push(m.clone());
                                published.insert(m.id.clone(), m.clone());
                            }
                        }
                        if published.len() > current_ids.len() {
                            published.retain(|mid, _| current_ids.contains(mid));
                        }
                        let view = session.clone_without_messages();
                        let mut summary_val = summary(session);
                        let unread = self.orchestration.unread_mail_for(&session.binding.id);
                        if unread > 0 {
                            if let Some(obj) = summary_val.as_object_mut() {
                                obj.insert("unreadMail".into(), json!(unread));
                            }
                        }
                        let instance_id = session.instance_id.clone();
                        (view, order, changed, summary_val, instance_id, base_revision)
                    })
                }) else {
                    state.dirty_messages.remove(&id);
                    continue;
                };
                state.sequence += 1;
                events_to_send.push(Event {
                    protocol_version: PROTOCOL_VERSION,
                    sequence: state.sequence,
                    kind: "session.patch".into(),
                    session_id: Some(id),
                    instance_id,
                    payload: json!({
                        "baseRevision": base_revision,
                        "view": view,
                        "messageOrder": order,
                        "messageUpserts": changed,
                        "summary": summary_val,
                    }),
                });
            }
            let global_payload = if state.global_dirty {
                state.global_dirty = false;
                state.sequence += 1;
                Some((
                    state.sequence,
                    state.workspaces.values().cloned().collect::<Vec<_>>(),
                    state.sessions.values().map(summary).collect::<Vec<_>>(),
                ))
            } else {
                None
            };
            (events_to_send, global_payload)
        };
        if let Some((seq, workspaces, sessions)) = global_payload {
            let harnesses = self.harnesses();
            outgoing.push(Event {
                protocol_version: PROTOCOL_VERSION,
                sequence: seq,
                kind: "host.changed".into(),
                session_id: None,
                instance_id: None,
                payload: json!({
                    "workspaces": workspaces,
                    "sessions": sessions,
                    "harnesses": harnesses,
                }),
            });
        }
        for event in outgoing {
            self.publish_event(event);
        }
    }
    pub fn snapshot(&self) -> Value {
        let harnesses = self.harnesses();
        let (unread_ids, needs_attention, attention_prefs) = self.attention_snapshot_fields();
        let state = lock(&self.state);
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "serverId": self.id,
            "sequence": state.sequence,
            "workspaces": state.workspaces.values().collect::<Vec<_>>(),
            "sessions": state.sessions.values().map(summary).collect::<Vec<_>>(),
            "harnesses": harnesses,
            "vcsSnapshots": self.vcs.cached_snapshots(),
            "forgeInboxes": self.forge.all_cached(),
            "unreadSessionIds": unread_ids,
            "needsAttentionCount": needs_attention,
            "attentionPrefs": attention_prefs,
        })
    }

    /// Remote clients get identities and capability flags, never local command lines.
    /// If a device is explicitly marked read-only in `remoteReadOnlyDevices`, its projected sessions reflect `readOnly: true`.
    pub fn snapshot_for(&self, principal: &Principal) -> Value {
        if principal.desktop {
            return self.snapshot();
        }
        let read_only = self.is_device_read_only(principal);
        let harnesses = self.harnesses().iter().map(remote_harness).collect::<Vec<_>>();
        let (unread_ids, needs_attention, attention_prefs) = self.attention_snapshot_fields();
        let state = lock(&self.state);
        let sessions = state
            .sessions
            .values()
            .map(|view| {
                let mut item = summary(view);
                let unread = self.orchestration.unread_mail_for(&view.binding.id);
                if unread > 0 {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("unreadMail".into(), json!(unread));
                    }
                }
                if read_only {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("readOnly".into(), Value::Bool(true));
                    }
                }
                item
            })
            .collect::<Vec<_>>();
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "serverId": self.id,
            "sequence": state.sequence,
            "workspaces": state.workspaces.values().collect::<Vec<_>>(),
            "sessions": sessions,
            "harnesses": harnesses,
            "vcsSnapshots": self.vcs.cached_snapshots(),
            "unreadSessionIds": unread_ids,
            "needsAttentionCount": needs_attention,
            "attentionPrefs": attention_prefs,
            "forgeInboxes": self.forge.all_cached(),
        })
    }
    pub fn view(&self, id: &str) -> Result<SessionView, String> {
        lock(&self.state)
            .sessions
            .get(id)
            .cloned()
            .ok_or_else(|| "会话不存在".into())
    }
    pub fn update(&self, id: &str, instance: Option<&str>, f: impl FnOnce(&mut SessionView)) {
        let mut state = lock(&self.state);
        let dirty_ids = if let Some(view) = state.sessions.get_mut(id) {
            if instance.is_some() && view.instance_id.as_deref() != instance {
                return;
            }
            let prev_len = view.messages.len();
            let prev_tail = view.messages.last().map(|m| (
                m.id.clone(),
                m.text.len(),
                m.thinking.len(),
                m.streaming,
                m.status.clone(),
                m.tool_call_id.clone(),
                m.is_error,
                m.locations.len(),
                m.diff.is_some(),
                m.images.len(),
                m.arguments.to_string().len(),
                m.source_event_id.clone(),
            ));
            f(view);
            view.revision += 1;
            // Bound the live presentation. Native history remains intact and pageable.
            if view.messages.len() > 600 {
                let remove = view.messages.len() - 600;
                view.messages.drain(..remove);
                view.truncated = true;
            }
            let mut bytes = 0usize;
            for message in view.messages.iter_mut().rev() {
                for content in [&mut message.text, &mut message.thinking] {
                    if content.len() > 256 * 1024 {
                        let mut end = 256 * 1024;
                        while !content.is_char_boundary(end) {
                            end -= 1;
                        }
                        content.truncate(end);
                        content.push_str("\n[实时展示已截断，完整内容保留在原生历史中]");
                        view.truncated = true;
                    }
                    bytes += content.len();
                }
                if matches!(message.arguments, Value::String(ref s) if s.len() > 128 * 1024) {
                    message.clamp_arguments_size();
                    view.truncated = true;
                }
                for image in &mut message.images {
                    *image = history::compact_live_image_for_view(image);
                }
            }
            while bytes > 4 * 1024 * 1024 && view.messages.len() > 1 {
                let first = view.messages.remove(0);
                bytes = bytes.saturating_sub(first.text.len() + first.thinking.len());
                view.truncated = true;
            }
            let mut tracked: Vec<String> = Vec::new();
            let tail_same_id = prev_tail.as_ref().is_some_and(|(tid, ..)| {
                view.messages.len() == prev_len
                    && view.messages.last().is_some_and(|m| m.id == *tid)
            });
            let tail_changed = tail_same_id
                && prev_tail.as_ref().is_some_and(|prev| {
                    view.messages.last().is_some_and(|m| {
                        (
                            m.id.as_str(),
                            m.text.len(),
                            m.thinking.len(),
                            m.streaming,
                            m.status.as_str(),
                            m.tool_call_id.as_str(),
                            m.is_error,
                            m.locations.len(),
                            m.diff.is_some(),
                            m.images.len(),
                            m.arguments.to_string().len(),
                            m.source_event_id.as_deref(),
                        ) != (
                            prev.0.as_str(),
                            prev.1,
                            prev.2,
                            prev.3,
                            prev.4.as_str(),
                            prev.5.as_str(),
                            prev.6,
                            prev.7,
                            prev.8,
                            prev.9,
                            prev.10,
                            prev.11.as_deref(),
                        )
                    })
                });
            if tail_changed {
                if let Some(last) = view.messages.last() {
                    tracked.push(last.id.clone());
                }
            } else if prev_len > 0 && view.messages.len() > prev_len {
                for m in &view.messages[prev_len.saturating_sub(1)..] {
                    tracked.push(m.id.clone());
                }
            } else if !tail_same_id || prev_len != view.messages.len() {
                for m in &view.messages {
                    tracked.push(m.id.clone());
                }
            } else {
                // Same length and tail looks untouched: either a non-message field changed or an earlier message changed.
                for m in &view.messages {
                    tracked.push(m.id.clone());
                }
            }
            Some(tracked)
        } else {
            None
        };
        if let Some(tracked) = dirty_ids {
            state.dirty.insert(id.to_string());
            let entry = state.dirty_messages.entry(id.to_string()).or_default();
            for mid in tracked {
                entry.insert(mid);
            }
        }
    }
    pub fn persist(&self, id: &str) -> Result<(), String> {
        let binding = self.view(id)?.binding;
        lock(&self.store).save_session(&binding)
    }
    pub fn harnesses(&self) -> Vec<HarnessDescriptor> {
        let mut all = registry::defaults();
        if let Some(value) = lock(&self.store).preference("harnesses") {
            if let Ok(mut custom) = serde_json::from_value::<Vec<HarnessDescriptor>>(value) {
                let before = custom.len();
                custom.retain(|d| d.id != crate::agent_host::pi_rust_install::ID && !RETIRED_HARNESSES.contains(&d.id.as_str()));
                if custom.len() != before {
                    let _ = lock(&self.store).set_preference("harnesses", &json!(custom));
                }
                for mut d in custom {
                    let baseline = registry::baseline_capabilities(&d.id, &d.kind);
                    if d.capabilities == Capabilities::default() {
                        d.capabilities = baseline;
                    }
                    if let Some(old) = all.iter_mut().find(|p| p.id == d.id) {
                        d.installed = registry::launch(&d).is_ok();
                        *old = d;
                    } else {
                        d.installed = registry::resolve_binary(&d.command).is_some();
                        all.push(d);
                    }
                }
            }
        }
        if let Some(descriptor) = all.iter_mut().find(|d| d.id == crate::agent_host::pi_rust_install::ID) {
            descriptor.installed = crate::agent_host::pi_rust_install::resolve(&self.directory).is_ok();
        }
        all
    }

    /// Retire harnesses removed from the product without touching native transcripts.
    pub fn retire_removed_harnesses(&self) -> Result<(), String> {
        let retired: Vec<String> = lock(&self.state)
            .sessions
            .values()
            .filter(|view| RETIRED_HARNESSES.contains(&view.binding.harness_id.as_str()))
            .map(|view| view.binding.id.clone())
            .collect();
        for id in retired {
            self.update(&id, None, |view| {
                view.binding.archived = true;
                view.binding.read_only = true;
            });
            self.persist(&id)?;
        }
        Ok(())
    }
    pub fn workspace(&self, cwd: &str) -> Result<Workspace, String> {
        let path = metadata::canonical_workspace(cwd)?;
        let cwd = metadata::display_path(&path);
        let id = metadata::stable_id("workspace", &cwd);
        let workspace = Workspace {
            id: id.clone(),
            title: path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| cwd.clone()),
            cwd,
            manual: true,
            kind: "regular".into(),
        };
        let (hidden, saved) = {
            let store = lock(&self.store);
            store.save_workspace(&workspace)?;
            let hidden = store
                .preference("hiddenNativeSessions")
                .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
                .unwrap_or_default();
            let saved = store.sessions()?;
            (hidden, saved)
        };
        let _ = self.workspace_registry.authorize(&path);
        let mut state = lock(&self.state);
        state.workspaces.insert(id.clone(), workspace.clone());
        for mut binding in saved {
            if binding.workspace_id != id || hidden.contains(&native_session_key(&binding)) {
                continue;
            }
            let missing = binding.harness_id != crate::agent_host::pi_rust_install::ID
                && binding.native_session_path.as_ref().is_some_and(|path| {
                    std::fs::metadata(path)
                        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                });
            if missing {
                continue;
            }
            if crate::agent_host::driver::driver_for(&binding.harness_id).is_codex()
                && binding.imported
                && binding.native_session_id.is_some()
            {
                binding.read_only = false;
            }
            state
                .sessions
                .entry(binding.id.clone())
                .or_insert_with(|| SessionView::new(binding));
        }
        state.global_dirty = true;
        drop(state);
        self.sync_vcs_watchers();
        Ok(workspace)
    }
    pub async fn refresh_native_history(self: &Arc<Self>) -> Result<(), String> {
        let _gate = self.native_refresh.lock().await;
        let workspaces: Vec<Workspace> = lock(&self.state)
            .workspaces
            .values()
            .filter(|w| !w.is_chat())
            .cloned()
            .collect();
        if workspaces.is_empty() { return Ok(()); }
        let host = self.clone();
        let (discovered, errors) = tokio::task::spawn_blocking(move || {
            let pi_rust_roots = crate::agent_host::pi_rust::session_roots(&host.directory);
            let agy_roots = crate::agent_host::providers::agy_roots(&host);
            lock(&host.native_history).scan(&workspaces, &pi_rust_roots, &agy_roots)
        }).await.map_err(|error| error.to_string())?;
        self.apply_native_history(discovered)?;
        if errors.is_empty() { Ok(()) } else { Err(errors.join("\n")) }
    }
    pub(in crate::agent_host) fn apply_native_history(&self, discovered: Vec<(PathBuf, SessionBinding)>) -> Result<(), String> {
        let (hidden, saved_sessions) = {
            let store = lock(&self.store);
            let hidden = store.preference("hiddenNativeSessions")
                .and_then(|value| serde_json::from_value::<HashSet<String>>(value).ok())
                .unwrap_or_default();
            let saved = store.sessions()?;
            (hidden, saved)
        };
        let saved_ids: HashSet<String> = saved_sessions.iter().map(|session| session.id.clone()).collect();
        let saved_by_native: HashMap<String, &SessionBinding> = saved_sessions.iter()
            .filter(|session| session.native_session_id.is_some())
            .map(|session| (native_session_key(session), session)).collect();
        let normalize = |path: &str| {
            let value = path.replace('\\', "/").trim_end_matches('/').to_string();
            if cfg!(windows) { value.to_lowercase() } else { value }
        };
        let mut state = lock(&self.state);
        let mut changed = false;
        let mut updated_saved = Vec::new();
        for (cwd, mut binding) in discovered {
            if hidden.contains(&native_session_key(&binding)) { continue; }
            let cwd = normalize(&metadata::display_path(&cwd));
            let workspace = state
                .workspaces
                .values()
                .filter(|workspace| !workspace.is_chat())
                .filter_map(|workspace| {
                let root = normalize(&workspace.cwd);
                let matches = cwd == root
                    || (crate::agent_host::driver::driver_for(&binding.harness_id).is_antigravity()
                        && cwd.strip_prefix(&root).is_some_and(|rest| rest.starts_with('/')));
                matches.then_some((root.len(), workspace.id.clone()))
            }).max_by_key(|(length, _)| *length).map(|(_, id)| id);
            let Some(workspace_id) = workspace else { continue };
            binding.workspace_id = workspace_id;
            if let Some(existing) = state.sessions.values_mut().find(|session| {
                session.binding.harness_id == binding.harness_id
                    && (session.binding.id == binding.id
                        || (session.binding.native_session_id.is_some()
                            && session.binding.native_session_id == binding.native_session_id)
                        || (session.binding.native_session_path.is_some()
                            && session.binding.native_session_path == binding.native_session_path))
            }) {
                if existing.instance_id.is_none() && existing.binding.native_session_path != binding.native_session_path {
                    existing.binding.native_session_path = binding.native_session_path.clone();
                    changed = true;
                }
                if existing.instance_id.is_none() {
                    let is_saved = saved_ids.contains(&existing.binding.id);
                    let can_update_title = !is_saved
                        || ((existing.binding.title_is_placeholder || existing.binding.title == "新会话")
                            && !binding.title_is_placeholder
                            && binding.title != "新会话");
                    if can_update_title
                        && (existing.binding.title != binding.title
                            || existing.binding.title_is_placeholder != binding.title_is_placeholder)
                    {
                        existing.binding.title = binding.title;
                        existing.binding.title_is_placeholder = binding.title_is_placeholder;
                        changed = true;
                        if is_saved {
                            updated_saved.push(existing.binding.clone());
                        }
                    }
                    if binding.updated_at > 0 && existing.binding.updated_at != binding.updated_at {
                        existing.binding.updated_at = binding.updated_at;
                        changed = true;
                        if is_saved && !updated_saved.iter().any(|b| b.id == existing.binding.id) {
                            updated_saved.push(existing.binding.clone());
                        }
                    }
                }
                continue;
            }
            if let Some(saved) = saved_by_native.get(&native_session_key(&binding)) {
                binding.id = saved.id.clone();
                let keep_native_title = (saved.title_is_placeholder || saved.title == "新会话")
                    && !binding.title_is_placeholder
                    && binding.title != "新会话";
                if keep_native_title {
                    let mut updated = (*saved).clone();
                    updated.title = binding.title.clone();
                    updated.title_is_placeholder = false;
                    updated_saved.push(updated);
                } else {
                    binding.title = saved.title.clone();
                    binding.title_is_placeholder = saved.title_is_placeholder;
                }
                binding.pinned = saved.pinned;
                binding.archived = saved.archived;
                binding.read_only =
                    if crate::agent_host::driver::driver_for(&binding.harness_id).is_codex() && saved.imported {
                        false
                    } else {
                        saved.read_only
                    };
                binding.imported = saved.imported;
                binding.preferences = saved.preferences.clone();
            }
            state.sessions.insert(binding.id.clone(), SessionView::new(binding));
            changed = true;
        }
        let legacy_desktop: Vec<String> = state
            .sessions
            .values()
            .filter(|session| {
                session.instance_id.is_none()
                    && crate::agent_host::driver::driver_for(&session.binding.harness_id).is_antigravity()
                    && session
                        .binding
                        .native_session_path
                        .as_deref()
                        .is_some_and(antigravity_history::is_legacy_desktop_path)
            })
            .map(|session| session.binding.id.clone())
            .collect();
        let missing: Vec<String> = state.sessions.values().filter(|session| {
            !crate::agent_host::driver::driver_for(&session.binding.harness_id).is_managed_pi() && session.instance_id.is_none() && session.binding.native_session_path.as_ref().is_some_and(|path| {
                std::fs::metadata(path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
            })
        }).map(|session| session.binding.id.clone()).collect();
        for id in missing.into_iter().chain(legacy_desktop.iter().cloned()) {
            self.browser.remove(&id);
            state.sessions.remove(&id);
            state.dirty.remove(&id);
            state.dirty_messages.remove(&id);
            state.published_messages.remove(&id);
            state.published_revisions.remove(&id);
            changed = true;
        }
        state.global_dirty |= changed;
        drop(state);
        if !legacy_desktop.is_empty() || !updated_saved.is_empty() {
            let store = lock(&self.store);
            for id in legacy_desktop {
                let _ = store.remove_session(&id);
            }
            for binding in updated_saved {
                let _ = store.save_session(&binding);
            }
        }
        Ok(())
    }
    pub fn create(&self, workspace_id: &str, harness: &str, title: &str) -> Result<String, String> {
        if !lock(&self.state).workspaces.contains_key(workspace_id) {
            return Err("请先选择工作区".into());
        }
        self.require_creatable_harness(harness)?;
        let id = new_id();
        self.insert_session(id.clone(), workspace_id, harness, title)?;
        Ok(id)
    }

    pub fn chat_sessions_root(&self) -> PathBuf {
        self.directory.join("chat-sessions")
    }

    fn require_creatable_harness(&self, harness: &str) -> Result<(), String> {
        if harness == crate::agent_host::pi_rust_install::ID {
            crate::agent_host::pi_rust_install::resolve(&self.directory)?;
        } else if !self.harnesses().iter().any(|h| h.id == harness) {
            return Err("代理未注册".into());
        }
        Ok(())
    }

    /// Creates an isolated per-session chat sandbox workspace without eagerly creating its directory.
    pub fn create_chat_session(&self, harness: &str, title: &str) -> Result<String, String> {
        self.require_creatable_harness(harness)?;
        let session_id = new_id();
        let scratch = self
            .chat_sessions_root()
            .join(utc_date_folder())
            .join(&session_id);
        let cwd = metadata::display_path(&scratch);
        let workspace_id = format!("chat:{session_id}");
        let workspace = Workspace {
            id: workspace_id.clone(),
            cwd,
            title: "聊天".into(),
            manual: true,
            kind: "chat".into(),
        };
        {
            let store = lock(&self.store);
            store.save_workspace(&workspace)?;
        }
        if let Err(err) = self.insert_session_with_workspace(workspace, session_id.clone(), harness, title) {
            let _ = lock(&self.store).remove_workspace(&workspace_id);
            return Err(err);
        }
        Ok(session_id)
    }

    fn insert_session(
        &self,
        id: String,
        workspace_id: &str,
        harness: &str,
        title: &str,
    ) -> Result<(), String> {
        let mut binding = new_session_binding(id.clone(), workspace_id, harness, title);
        binding.temporary = true;
        if crate::agent_host::driver::driver_for(harness).is_pi_family() {
            binding.preferences = self.harness_preferences(harness);
        }
        lock(&self.store).save_session(&binding)?;
        let mut state = lock(&self.state);
        state.sessions.insert(id, SessionView::new(binding));
        state.global_dirty = true;
        Ok(())
    }

    fn insert_session_with_workspace(
        &self,
        workspace: Workspace,
        id: String,
        harness: &str,
        title: &str,
    ) -> Result<(), String> {
        let mut binding = new_session_binding(id.clone(), &workspace.id, harness, title);
        binding.temporary = true;
        if crate::agent_host::driver::driver_for(harness).is_pi_family() {
            binding.preferences = self.harness_preferences(harness);
        }
        lock(&self.store).save_session(&binding)?;
        let mut state = lock(&self.state);
        state.workspaces.insert(workspace.id.clone(), workspace);
        state.sessions.insert(id, SessionView::new(binding));
        state.global_dirty = true;
        Ok(())
    }

    /// Retire only metadata. Files in the workspace belong to the user.
    pub fn retire_chat_workspace_if_unused(&self, workspace_id: &str) {
        {
            let mut state = lock(&self.state);
            let is_chat = state
                .workspaces
                .get(workspace_id)
                .is_some_and(Workspace::is_chat);
            if !is_chat
                || state
                    .sessions
                    .values()
                    .any(|s| s.binding.workspace_id == workspace_id)
            {
                return;
            }
            state.workspaces.remove(workspace_id);
            state.global_dirty = true;
        }
        let _ = lock(&self.store).remove_workspace(workspace_id);
    }

    pub(super) fn prune_unused_chat_workspaces(&self) {
        let orphan_ids = {
            let mut state = lock(&self.state);
            let used_ids: HashSet<String> = state
                .sessions
                .values()
                .map(|s| s.binding.workspace_id.clone())
                .collect();
            let orphan_ids: Vec<String> = state
                .workspaces
                .iter()
                .filter(|(id, ws)| ws.is_chat() && !used_ids.contains(*id))
                .map(|(id, _)| id.clone())
                .collect();
            if !orphan_ids.is_empty() {
                for id in &orphan_ids {
                    state.workspaces.remove(id);
                }
                state.global_dirty = true;
            }
            orphan_ids
        };
        let store = lock(&self.store);
        for id in orphan_ids {
            let _ = store.remove_workspace(&id);
        }
    }
    pub async fn load_history(&self, id: &str, before: Option<usize>) -> Result<Value, String> {
        let mut view = self.view(id)?;
        let driver = crate::agent_host::driver::driver_for(&view.binding.harness_id);
        let is_pi_rust = driver.is_managed_pi();
        if is_pi_rust {
            let cwd = self.session_cwd(id).ok_or("工作目录不存在")?;
            if let Some(path) = crate::agent_host::pi_rust::recover(&self.directory, &view.binding, &cwd)? {
                if view.binding.native_session_path.is_none() {
                    view.binding.native_session_path = Some(metadata::display_path(&path));
                    self.update(id, None, |target| {
                        target.binding.native_session_id = Some(id.into());
                        target.binding.native_session_path = view.binding.native_session_path.clone();
                    });
                    self.persist(id)?;
                }
            }
        }
        if view.binding.native_session_path.is_none() && driver.is_antigravity() {
            if let Some(sid) = view.binding.native_session_id.as_deref() {
                let inferred = crate::agent_host::providers::agy_session_app_dir(self, id)
                    .map(|root| root.join("conversations").join(format!("{sid}.db")))
                    .filter(|path| path.is_file())
                    .or_else(|| {
                        crate::agent_host::providers::agy_roots(self)
                            .into_iter()
                            .map(|root| root.join("conversations").join(format!("{sid}.db")))
                            .find(|path| path.is_file())
                    });
                if let Some(inferred) = inferred {
                    let inferred_str = metadata::display_path(&inferred);
                    self.update(id, None, |v| {
                        v.binding.native_session_path = Some(inferred_str);
                    });
                    self.persist(id)?;
                    view = self.view(id)?;
                }
            }
        }
        let Some(ref path) = view.binding.native_session_path else {
            self.update(id, None, |v| {
                v.history_loaded = true;
                v.history_available = !v.messages.is_empty();
            });
            return Ok(json!({"offset":0}));
        };
        let previous_instance = view.instance_id.clone();
        let previous_revision = view.revision;
        let pi = driver.is_pi_family();
        let indexed_agy = antigravity_history::has_indexed_history(&view.binding);
        let native_id = view.binding.native_session_id.clone();
        let anchor_entry_id = before.and_then(|_| {
            view.messages
                .first()
                .map(|m| m.source_event_id.clone().unwrap_or_else(|| m.id.clone()))
        });
        let path = PathBuf::from(path);
        let ((messages, offset), pi_tail) = tokio::task::spawn_blocking(move || -> Result<_, String> {
            if pi {
                let res = history::read_pi_page(&path, before, anchor_entry_id.as_deref())?;
                let tail = if before.is_none() {
                    let (_, usage) = history::pi_tail_summary(&path);
                    let err = history::pi_tail_error(&path);
                    Some((usage, err))
                } else {
                    None
                };
                Ok((res, tail))
            } else if indexed_agy {
                Ok((
                    antigravity_history::read_for_session_path(
                        &path,
                        native_id.as_deref().ok_or("缺少 Antigravity 会话标识")?,
                        before,
                    )?,
                    None,
                ))
            } else {
                Ok((history::read_codex(&path, before)?, None))
            }
        })
        .await
        .map_err(|e| e.to_string())??;
        self.update(id, None, |v| {
            if before.is_some()
                || v.instance_id != previous_instance
                || v.revision != previous_revision
            {
                let mut older = messages;
                older.retain(|m| {
                    !v.messages.iter().any(|live| {
                        live.id == m.id
                            || (live.optimistic_id.is_some()
                                && live.optimistic_id == m.optimistic_id)
                            || (live.source_event_id.is_some()
                                && live.source_event_id == m.source_event_id)
                            || (live.source_event_id.is_none()
                                && live.role == m.role
                                && live.text == m.text
                                && !m.text.is_empty())
                    })
                });
                older.append(&mut v.messages);
                let mut seen = HashSet::new();
                older.retain(|m| seen.insert(m.id.clone()));
                v.messages = older;
            } else {
                if !messages.is_empty() || v.messages.is_empty() {
                    v.messages = messages;
                }
                if let Some((tail_usage, tail_error)) = pi_tail {
                    let context_missing_or_zero = v.context.is_null()
                        || v.context.get("tokens").and_then(Value::as_u64) == Some(0);
                    if context_missing_or_zero {
                        if let Some(usage) = tail_usage {
                            v.context = crate::agent_host::native_pi::build_context_value(&usage, &v.model);
                        }
                    }
                    if v.error.is_none() {
                        if let Some(err) = tail_error {
                            v.error = Some(err);
                        }
                    }
                }
            }
            v.history_loaded = true;
            v.history_available = true;
            v.history_offset = offset;
        });
        Ok(json!({"offset":offset}))
    }
}
