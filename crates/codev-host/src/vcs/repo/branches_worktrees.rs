use super::*;

impl VcsService {
    pub fn branches(&self, root: &str) -> Result<Vec<VcsBranch>, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        if !has_head(&repo)? {
            return Ok(vec![]);
        }
        let wt_raw = git(
            &repo,
            &["worktree", "list", "--porcelain"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )
        .unwrap_or_default();
        let mut branch_to_wt: HashMap<String, String> = HashMap::new();
        let mut current_wt: Option<String> = None;
        for line in wt_raw.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                current_wt = Some(display_path(Path::new(p.trim())));
            } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
                if let Some(ref wt) = current_wt {
                    branch_to_wt.insert(b.trim().to_string(), wt.clone());
                }
            } else if line.trim().is_empty() {
                current_wt = None;
            }
        }

        let fmt = "%(HEAD)%09%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track,nobracket)%09%(objectname:short=8)%09%(contents:subject)";
        let raw = git(
            &repo,
            &["for-each-ref", &format!("--format={fmt}"), "refs/heads", "refs/remotes"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let mut list = Vec::new();
        for line in raw.lines() {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 7 {
                continue;
            }
            let full_name = cols[1].to_string();
            let short = cols[2].to_string();
            if full_name.ends_with("/HEAD") {
                continue;
            }
            let is_remote = full_name.starts_with("refs/remotes/");
            let remote = if is_remote {
                short.split('/').next().map(str::to_string)
            } else {
                None
            };
            let track = cols[4];
            let mut ahead = 0u32;
            let mut behind = 0u32;
            for part in track.split(',') {
                let p = part.trim();
                if let Some(n) = p.strip_prefix("ahead ") {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = p.strip_prefix("behind ") {
                    behind = n.parse().unwrap_or(0);
                }
            }
            let wt_path = if !is_remote {
                branch_to_wt.get(&short).cloned()
            } else {
                None
            };
            list.push(VcsBranch {
                name: short.clone(),
                full_name,
                remote,
                is_current: cols[0].trim() == "*",
                is_remote,
                upstream: (!cols[3].is_empty()).then(|| cols[3].to_string()),
                ahead,
                behind,
                commit_oid: cols[5].to_string(),
                subject: cols[6].to_string(),
                worktree_path: wt_path,
            });
        }
        Ok(list)
    }

    pub async fn checkout(&self, root: &str, target: String) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let branch = validate_git_ref(&target, "目标分支")?;
        tokio::task::spawn_blocking(move || {
            git(&repo, &["checkout", &branch], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn create_branch(
        &self,
        root: &str,
        name: String,
        start_point: Option<String>,
        checkout: bool,
    ) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let branch = validate_git_ref(&name, "新分支名称")?;
        let start = start_point
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| validate_git_ref(s, "起点引用"))
            .transpose()?;
        tokio::task::spawn_blocking(move || {
            let mut args = if checkout {
                vec!["checkout", "-b", &branch]
            } else {
                vec!["branch", &branch]
            };
            if let Some(ref s) = start {
                args.push(s);
            }
            git(&repo, &args, PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn delete_branch(
        &self,
        root: &str,
        name: String,
        force: bool,
        delete_remote: bool,
    ) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let branch = validate_git_ref(&name, "分支名称")?;
        tokio::task::spawn_blocking(move || {
            if delete_remote {
                if let Some((remote, rbranch)) = branch.split_once('/') {
                    let remote = validate_git_ref(remote, "远程仓库名")?;
                    let rbranch = validate_git_ref(rbranch, "远程分支名")?;
                    git(
                        &repo,
                        &["push", &remote, "--delete", &rbranch],
                        PromptPolicy::InteractiveRemote,
                        REMOTE_TIMEOUT,
                    )?;
                    return Ok::<(), String>(());
                }
            }
            let flag = if force { "-D" } else { "-d" };
            git(&repo, &["branch", flag, &branch], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn merge(&self, root: &str, source: String) -> Result<String, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let source = validate_git_ref(&source, "合并源分支")?;
        tokio::task::spawn_blocking(move || {
            git(&repo, &["merge", &source], PromptPolicy::SilentRead, WRITE_TIMEOUT)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn rebase(&self, root: &str, upstream: String) -> Result<String, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let upstream = validate_git_ref(&upstream, "变基目标分支")?;
        tokio::task::spawn_blocking(move || {
            git(&repo, &["rebase", &upstream], PromptPolicy::SilentRead, WRITE_TIMEOUT)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn cherry_pick(&self, root: &str, hash: String) -> Result<String, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let hash = validate_git_ref(&hash, "提交哈希")?;
        tokio::task::spawn_blocking(move || {
            git(&repo, &["cherry-pick", &hash], PromptPolicy::SilentRead, WRITE_TIMEOUT)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn revert_commit(&self, root: &str, hash: String) -> Result<String, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let hash = validate_git_ref(&hash, "提交哈希")?;
        tokio::task::spawn_blocking(move || {
            git(
                &repo,
                &["revert", "--no-edit", &hash],
                PromptPolicy::SilentRead,
                WRITE_TIMEOUT,
            )
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn continue_or_abort(&self, root: &str, abort: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let git_dir = PathBuf::from(&ctx.git_dir);
        let action = if abort { "--abort" } else { "--continue" };
        let cmd_name = if git_dir.join("MERGE_HEAD").exists() {
            "merge"
        } else if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
            "rebase"
        } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
            "cherry-pick"
        } else if git_dir.join("REVERT_HEAD").exists() {
            "revert"
        } else {
            return Err("当前仓库没有进行中的合并或变基操作".into());
        };
        tokio::task::spawn_blocking(move || {
            let mut cmd = command(&repo, &[cmd_name, action], PromptPolicy::SilentRead, false);
            if !abort {
                cmd.env("GIT_EDITOR", "true");
            }
            let (ok, _, err) = run_raw(cmd, None, WRITE_TIMEOUT)?;
            if ok {
                Ok::<(), String>(())
            } else {
                Err(classify_error(&err).to_wire())
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub fn conflict_versions(&self, root: &str, rel_path: &str) -> Result<VcsConflictVersions, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let rel = validate_rel_path(rel_path)?;
        let stage_text = |stage: u8| -> String {
            git_bytes(
                &repo,
                &["show", &format!(":{stage}:{rel}")],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )
            .map(|b| format_bytes_capped(&b).0)
            .unwrap_or_default()
        };
        let working = std::fs::read_to_string(repo.join(&rel)).unwrap_or_default();
        let base = stage_text(1);
        let ours = stage_text(2);
        let theirs = stage_text(3);
        Ok(VcsConflictVersions {
            path: rel,
            base,
            ours,
            theirs,
            working,
            ours_label: "当前分支 (Ours)".into(),
            theirs_label: "引入更改 (Theirs)".into(),
        })
    }

    pub async fn resolve_conflict(
        &self,
        root: &str,
        rel_path: &str,
        strategy: String,
        content: Option<String>,
    ) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let rel = validate_rel_path(rel_path)?;
        tokio::task::spawn_blocking(move || {
            match strategy.as_str() {
                "ours" => {
                    git(&repo, &["checkout", "--ours", "--", &rel], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
                }
                "theirs" => {
                    git(&repo, &["checkout", "--theirs", "--", &rel], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
                }
                "custom" => {
                    let body = content.ok_or("缺少解决后的文件内容")?;
                    std::fs::write(repo.join(&rel), body).map_err(|e| e.to_string())?;
                }
                _ => return Err("未知的冲突解决策略".into()),
            }
            git(&repo, &["add", "--", &rel], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub fn stash_list(&self, root: &str) -> Result<Vec<VcsStashEntry>, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let out = git(
            &repo,
            &["stash", "list", "--date=relative", "--format=%gd%x09%gs%x09%cr"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )
        .unwrap_or_default();
        let entries = out
            .lines()
            .enumerate()
            .filter_map(|(idx, line)| {
                let cols: Vec<&str> = line.split('\t').collect();
                if cols.len() < 3 {
                    return None;
                }
                let subject = cols[1].trim();
                let branch = subject
                    .strip_prefix("WIP on ")
                    .or_else(|| subject.strip_prefix("On "))
                    .and_then(|s| s.split(':').next())
                    .map(str::trim)
                    .map(str::to_string);
                Some(VcsStashEntry {
                    index: idx,
                    ref_name: cols[0].trim().to_string(),
                    message: subject.to_string(),
                    branch,
                    date_display: cols[2].trim().to_string(),
                })
            })
            .collect();
        Ok(entries)
    }

    pub async fn stash_push(
        &self,
        root: &str,
        message: Option<String>,
        include_untracked: bool,
    ) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            let mut args = vec!["stash", "push"];
            if include_untracked {
                args.push("-u");
            }
            let msg = message.unwrap_or_default();
            if !msg.trim().is_empty() {
                args.push("-m");
                args.push(msg.trim());
            }
            git(&repo, &args, PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn stash_apply(&self, root: &str, index: usize, pop: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let ref_name = format!("stash@{{{index}}}");
        tokio::task::spawn_blocking(move || {
            let op = if pop { "pop" } else { "apply" };
            git(&repo, &["stash", op, &ref_name], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn stash_drop(&self, root: &str, index: usize) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let ref_name = format!("stash@{{{index}}}");
        tokio::task::spawn_blocking(move || {
            git(&repo, &["stash", "drop", &ref_name], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub fn worktree_list(
        &self,
        root: &str,
        sessions: &[(String, String)],
        workspace_cwds: &HashMap<String, String>,
    ) -> Result<Vec<VcsWorktree>, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let raw = git(
            &repo,
            &["worktree", "list", "--porcelain"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let mut by_wt: HashMap<String, Vec<String>> = HashMap::new();
        for (sid, wid) in sessions {
            if let Some(cwd) = workspace_cwds.get(wid) {
                let key = path_key(Path::new(cwd));
                by_wt.entry(key).or_default().push(sid.clone());
            }
        }

        let mut list = Vec::new();
        let mut current: Option<VcsWorktree> = None;
        for line in raw.lines().chain(std::iter::once("")) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                if let Some(mut wt) = current.take() {
                    let key = path_key(Path::new(&wt.path));
                    wt.session_ids = by_wt.get(&key).cloned().unwrap_or_default();
                    list.push(wt);
                }
                continue;
            }
            if let Some(p) = trimmed.strip_prefix("worktree ") {
                let path = display_path(Path::new(p.trim()));
                current = Some(VcsWorktree {
                    path,
                    head_oid: String::new(),
                    branch: None,
                    is_main: list.is_empty(),
                    is_locked: false,
                    lock_reason: None,
                    prunable: false,
                    session_ids: vec![],
                });
            } else if let Some(ref mut wt) = current {
                if let Some(head) = trimmed.strip_prefix("HEAD ") {
                    wt.head_oid = head.chars().take(12).collect();
                } else if let Some(b) = trimmed.strip_prefix("branch ") {
                    wt.branch = Some(
                        b.trim()
                            .strip_prefix("refs/heads/")
                            .unwrap_or(b.trim())
                            .to_string(),
                    );
                } else if let Some(rest) = trimmed.strip_prefix("locked") {
                    wt.is_locked = true;
                    let r = rest.trim();
                    if !r.is_empty() {
                        wt.lock_reason = Some(r.to_string());
                    }
                } else if trimmed.starts_with("prunable") {
                    wt.prunable = true;
                }
            }
        }
        Ok(list)
    }

    pub async fn worktree_add(
        &self,
        root: &str,
        branch: String,
        create_branch: bool,
        start_point: Option<String>,
        reason: Option<String>,
    ) -> Result<VcsWorktree, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let main_root = PathBuf::from(&ctx.common_git_dir)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| repo.clone());
        let parent_dir = main_root.parent().unwrap_or(&main_root).to_path_buf();
        let slug = slugify_branch_segment(&branch);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() % 10000)
            .unwrap_or(0);
        let wt_container = parent_dir.join(".codev-worktrees");
        let target_dir = wt_container.join(format!("{}-{}-{}", slugify_branch_segment(&ctx.repo_name), slug, stamp));
        let branch_clean = validate_git_ref(&branch, "Worktree 分支名")?;
        let start = start_point
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| validate_git_ref(s, "起点引用"))
            .transpose()?;
        let reason_text = reason
            .filter(|r| !r.trim().is_empty())
            .unwrap_or_else(|| format!("Codev worktree for {branch_clean}"));

        let created_path = tokio::task::spawn_blocking(move || {
            std::fs::create_dir_all(&wt_container).map_err(|e| e.to_string())?;
            let target_str = target_dir.to_string_lossy().into_owned();
            let mut args: Vec<String> = vec![
                "worktree".into(),
                "add".into(),
                "--lock".into(),
                "--reason".into(),
                reason_text,
            ];
            if create_branch {
                args.push("-b".into());
                args.push(branch_clean.clone());
            }
            args.push(target_str.clone());
            if create_branch {
                if let Some(sp) = start {
                    args.push(sp);
                }
            } else {
                args.push(branch_clean.clone());
            }
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            if let Err(err) = git(&repo, &refs, PromptPolicy::SilentRead, WRITE_TIMEOUT) {
                let _ = std::fs::remove_dir_all(&target_dir);
                return Err(err);
            }
            Ok::<PathBuf, String>(target_dir)
        })
        .await
        .map_err(|e| e.to_string())??;

        let svc = self.clone();
        let snap_root = display_path(&created_path);
        let new_snap = tokio::task::spawn_blocking(move || svc.snapshot(&snap_root))
            .await
            .map_err(|e| e.to_string())??
            .ok_or("Worktree 创建后读取失败")?;
        Ok(VcsWorktree {
            path: new_snap.worktree_root,
            head_oid: new_snap.head_oid,
            branch: Some(new_snap.branch),
            is_main: false,
            is_locked: true,
            lock_reason: None,
            prunable: false,
            session_ids: vec![],
        })
    }

    pub async fn worktree_remove(&self, root: &str, wt_path: String, force: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let main_root = ctx.worktree_root.clone();
        let is_worktree = ctx.is_worktree;
        tokio::task::spawn_blocking(move || {
            let wt_canon = display_path(&canon_path(Path::new(&wt_path))?);
            let target_key = path_key(Path::new(&wt_canon));
            if target_key == path_key(Path::new(&main_root)) && !is_worktree {
                return Err("不能移除主工作树".into());
            }
            let listed = git(
                &repo,
                &["worktree", "list", "--porcelain"],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )?;
            let belongs = listed.lines().any(|line| {
                let Some(p) = line.strip_prefix("worktree ") else {
                    return false;
                };
                canon_path(Path::new(p))
                    .map(|c| path_key(Path::new(&display_path(&c))) == target_key)
                    .unwrap_or_else(|_| path_key(Path::new(p)) == target_key)
            });
            if !belongs {
                return Err("目标路径不属于当前仓库的 worktree".into());
            }
            let _ = git(&repo, &["worktree", "unlock", &wt_canon], PromptPolicy::SilentRead, READ_TIMEOUT);
            let mut args = vec!["worktree", "remove"];
            if force {
                args.push("--force");
            }
            args.push(&wt_canon);
            git(&repo, &args, PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn fetch(&self, root: &str, prune: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            let mut args = vec!["fetch", "--no-recurse-submodules"];
            if prune {
                args.push("--prune");
            }
            git(&repo, &args, PromptPolicy::InteractiveRemote, REMOTE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn pull(&self, root: &str, rebase: Option<bool>) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            let args: Vec<&str> = match rebase {
                Some(true) => vec!["pull", "--rebase", "--no-recurse-submodules"],
                Some(false) => vec!["pull", "--ff-only", "--no-recurse-submodules"],
                None => vec!["pull", "--no-recurse-submodules"],
            };
            git(&repo, &args, PromptPolicy::InteractiveRemote, REMOTE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn push(&self, root: &str, set_upstream: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            if set_upstream {
                let branch = git(
                    &repo,
                    &["symbolic-ref", "--short", "-q", "HEAD"],
                    PromptPolicy::SilentRead,
                    READ_TIMEOUT,
                )?;
                let b = branch.trim();
                if b.is_empty() {
                    return Err(VcsError::new(
                        VcsErrorCode::DetachedHead,
                        "当前处于游离 HEAD 状态，无法自动关联上游推送",
                        "请先基于当前提交创建一个本地分支后再推送。",
                    )
                    .to_wire());
                }
                git(
                    &repo,
                    &["push", "-u", "origin", b, "--recurse-submodules=no"],
                    PromptPolicy::InteractiveRemote,
                    REMOTE_TIMEOUT,
                )?;
            } else {
                git(
                    &repo,
                    &["push", "--recurse-submodules=no"],
                    PromptPolicy::InteractiveRemote,
                    REMOTE_TIMEOUT,
                )?;
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn init_repo(&self, root: &str, default_branch: Option<String>) -> Result<VcsSnapshot, String> {
        let target = canon_path(Path::new(root))?;
        if !target.is_dir() {
            return Err("目标目录不存在".into());
        }
        let branch = validate_git_ref(
            default_branch
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("main"),
            "默认分支名称",
        )?;
        let target_clone = target.clone();
        tokio::task::spawn_blocking(move || {
            let mut cmd = std::process::Command::new(git_binary());
            cmd.current_dir(&target_clone)
                .args(["init", "-b", &branch]);
            crate::proc::hide_console(&mut cmd);
            let (ok, _, err) = run_raw(cmd, None, WRITE_TIMEOUT)?;
            if ok {
                Ok::<(), String>(())
            } else {
                Err(classify_error(&err).to_wire())
            }
        })
        .await
        .map_err(|e| e.to_string())??;
        let svc = self.clone();
        let snap_root = display_path(&target);
        tokio::task::spawn_blocking(move || svc.snapshot(&snap_root))
            .await
            .map_err(|e| e.to_string())??
            .ok_or_else(|| "初始化 Git 仓库失败".into())
    }
}
