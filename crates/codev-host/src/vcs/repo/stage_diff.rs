use super::*;

impl VcsService {
    pub fn diff(&self, root: &str, rel_path: &str, staged: bool) -> Result<VcsDiffPayload, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let rel = validate_rel_path(rel_path)?;
        let has_commit = has_head(&repo)?;

        let original_bytes = if staged {
            if has_commit {
                git_bytes(
                    &repo,
                    &["show", &format!("HEAD:{rel}")],
                    PromptPolicy::SilentRead,
                    READ_TIMEOUT,
                )
                .unwrap_or_default()
            } else {
                Vec::new()
            }
        } else {
            git_bytes(
                &repo,
                &["show", &format!(":{rel}")],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )
            .unwrap_or_else(|_| {
                if has_commit {
                    git_bytes(
                        &repo,
                        &["show", &format!("HEAD:{rel}")],
                        PromptPolicy::SilentRead,
                        READ_TIMEOUT,
                    )
                    .unwrap_or_default()
                } else {
                    Vec::new()
                }
            })
        };

        let modified_bytes = if staged {
            git_bytes(
                &repo,
                &["show", &format!(":{rel}")],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )
            .unwrap_or_default()
        } else {
            let full = repo.join(&rel);
            std::fs::read(&full).unwrap_or_default()
        };

        let (original, trunc_orig, bin_orig) = format_bytes_capped(&original_bytes);
        let (modified, trunc_mod, bin_mod) = format_bytes_capped(&modified_bytes);
        let binary = bin_orig || bin_mod;

        let unified = if binary {
            String::new()
        } else {
            let mut args = vec!["diff", "--no-color", "--no-ext-diff"];
            if staged {
                args.push("--cached");
            }
            args.push("--");
            args.push(&rel);
            let out = git(&repo, &args, PromptPolicy::SilentRead, READ_TIMEOUT).unwrap_or_default();
            if out.trim().is_empty() && !staged && original_bytes.is_empty() && !modified.is_empty() {
                // Untracked file unified synth
                let lines: Vec<String> = modified.lines().map(|l| format!("+{l}")).collect();
                format!(
                    "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{} @@\n{}",
                    lines.len(),
                    lines.join("\n")
                )
            } else if out.len() > MAX_DIFF_BYTES {
                out.chars().take(MAX_DIFF_BYTES).collect()
            } else {
                out
            }
        };

        Ok(VcsDiffPayload {
            path: rel,
            original_label: if staged { "HEAD".into() } else { "暂存区 / Index".into() },
            modified_label: if staged { "暂存区 / Index".into() } else { "工作区 / Working Tree".into() },
            original,
            modified,
            unified,
            truncated: trunc_orig || trunc_mod,
            binary,
        })
    }

    pub async fn stage(&self, root: &str, paths: Vec<String>, staged: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let clean: Vec<String> = paths
            .into_iter()
            .filter_map(|p| validate_rel_path(&p).ok())
            .collect();
        if clean.is_empty() {
            return Ok(());
        }
        tokio::task::spawn_blocking(move || {
            let mut args: Vec<String> = if staged {
                vec!["add".into(), "-A".into(), "--".into()]
            } else if has_head(&repo)? {
                vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
            } else {
                vec!["rm".into(), "--cached".into(), "-r".into(), "-q".into(), "--".into()]
            };
            args.extend(clean);
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            git(&repo, &refs, PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn stage_all(&self, root: &str, staged: bool) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            if staged {
                git(&repo, &["add", "-A"], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            } else if has_head(&repo)? {
                git(&repo, &["reset", "-q", "HEAD"], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            } else {
                git(&repo, &["rm", "--cached", "-r", "-q", "."], PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn apply_hunk_patch(
        &self,
        root: &str,
        patch: String,
        cached: bool,
        reverse: bool,
    ) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        tokio::task::spawn_blocking(move || {
            let mut args = vec!["apply", "--unidiff-zero", "--whitespace=nowarn"];
            if cached {
                args.push("--cached");
            }
            if reverse {
                args.push("--reverse");
            }
            args.push("-");
            let patch_bytes = if patch.ends_with('\n') {
                patch
            } else {
                format!("{patch}\n")
            };
            git_with_stdin(
                &repo,
                &args,
                patch_bytes.as_bytes(),
                PromptPolicy::SilentRead,
                WRITE_TIMEOUT,
            )?;
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn discard_files(&self, root: &str, paths: Vec<String>) -> Result<(), String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let clean: Vec<String> = paths
            .into_iter()
            .filter_map(|p| validate_rel_path(&p).ok())
            .collect();
        if clean.is_empty() {
            return Ok(());
        }
        tokio::task::spawn_blocking(move || {
            let status_raw = git(
                &repo,
                &["status", "--porcelain=v1", "-z", "-uall"],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )?;
            let (entries, _, _) = parse_status_z(&status_raw);
            let mut tracked = Vec::new();
            let mut untracked = Vec::new();
            for p in clean {
                if entries.iter().any(|e| e.path == p && e.untracked) {
                    untracked.push(p);
                } else {
                    tracked.push(p);
                }
            }
            if !tracked.is_empty() {
                let mut args = vec!["checkout".to_string(), "--".to_string()];
                args.extend(tracked);
                let refs: Vec<&str> = args.iter().map(String::as_str).collect();
                git(&repo, &refs, PromptPolicy::SilentRead, WRITE_TIMEOUT)?;
            }
            for rel in untracked {
                let target = repo.join(&rel);
                if target.exists()
                    && trash::delete(&target).is_err() {
                        if target.is_dir() {
                            std::fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
                        } else {
                            std::fs::remove_file(&target).map_err(|e| e.to_string())?;
                        }
                    }
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub async fn commit(&self, root: &str, message: String, amend: bool) -> Result<String, String> {
        let ctx = ensure_repo_context_async(root).await?;
        let slot = self.write_slot(&ctx.common_git_dir);
        let _guard = slot.lock().await;
        let repo = PathBuf::from(&ctx.worktree_root);
        let msg = message.trim().to_string();
        if msg.is_empty() {
            return Err("请输入提交说明".into());
        }
        tokio::task::spawn_blocking(move || {
            let mut args = vec!["commit", "-F", "-"];
            if amend {
                args.push("--amend");
            }
            git_with_stdin(
                &repo,
                &args,
                msg.as_bytes(),
                PromptPolicy::SilentRead,
                COMMIT_TIMEOUT,
            )
        })
        .await
        .map_err(|e| e.to_string())?
    }

    pub fn log(
        &self,
        root: &str,
        all_branches: bool,
        limit: usize,
        search: Option<String>,
    ) -> Result<Vec<VcsCommit>, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        if !has_head(&repo)? {
            return Ok(vec![]);
        }
        let head_branch = git(
            &repo,
            &["branch", "--show-current"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

        let bounded = limit.clamp(10, 400).to_string();
        let mut args = vec![
            "log".to_string(),
            "-n".into(),
            bounded,
            "--date=relative".into(),
            "--topo-order".into(),
            "--format=%x1e%H%x1f%h%x1f%P%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%at%x1f%cr%x1f%D".into(),
        ];
        if all_branches {
            args.push("--all".into());
        }
        if let Some(q) = search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            args.push(format!("--grep={q}"));
            args.push("--regexp-ignore-case".into());
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let raw = git(&repo, &refs, PromptPolicy::SilentRead, READ_TIMEOUT)?;
        let mut commits = Vec::new();
        for record in raw.split('\x1e').filter(|r| !r.trim().is_empty()) {
            let cols: Vec<&str> = record.split('\x1f').collect();
            if cols.len() < 10 {
                continue;
            }
            let hash = cols[0].trim().to_string();
            let short_hash = cols[1].trim().to_string();
            let parents: Vec<String> = cols[2]
                .split_whitespace()
                .map(str::to_string)
                .collect();
            let subject = cols[3].trim().to_string();
            let body = cols[4].trim().to_string();
            let author = cols[5].trim().to_string();
            let email = cols[6].trim().to_string();
            let timestamp = cols[7].trim().parse::<i64>().unwrap_or(0);
            let date_display = cols[8].trim().to_string();
            let refs_badges = parse_ref_badges(cols[9].trim(), &head_branch);
            commits.push(VcsCommit {
                hash,
                short_hash,
                parents,
                subject,
                body,
                author,
                email,
                timestamp,
                date_display,
                refs: refs_badges,
            });
        }
        Ok(commits)
    }

    pub fn commit_detail(&self, root: &str, hash: &str) -> Result<VcsCommitDetail, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let hash = validate_git_ref(hash, "提交哈希")?;
        let head_branch = git(
            &repo,
            &["branch", "--show-current"],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
        let raw_meta = git(
            &repo,
            &[
                "show",
                "-s",
                "--date=relative",
                "--format=%H%x1f%h%x1f%P%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%at%x1f%cr%x1f%D",
                &hash,
            ],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let cols: Vec<&str> = raw_meta.split('\x1f').collect();
        if cols.len() < 10 {
            return Err("无法解析提交信息".into());
        }
        let commit = VcsCommit {
            hash: cols[0].trim().to_string(),
            short_hash: cols[1].trim().to_string(),
            parents: cols[2].split_whitespace().map(str::to_string).collect(),
            subject: cols[3].trim().to_string(),
            body: cols[4].trim().to_string(),
            author: cols[5].trim().to_string(),
            email: cols[6].trim().to_string(),
            timestamp: cols[7].trim().parse::<i64>().unwrap_or(0),
            date_display: cols[8].trim().to_string(),
            refs: parse_ref_badges(cols[9].trim(), &head_branch),
        };
        let stat_raw = git(
            &repo,
            &["show", "--numstat", "--format=", &hash],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let ns_raw = git(
            &repo,
            &["show", "--name-status", "--format=", &hash],
            PromptPolicy::SilentRead,
            READ_TIMEOUT,
        )?;
        let mut status_map: HashMap<String, (String, Option<String>)> = HashMap::new();
        for line in ns_raw.lines().filter(|l| !l.trim().is_empty()) {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 && (parts[0].starts_with('R') || parts[0].starts_with('C')) {
                status_map.insert(
                    parts[2].to_string(),
                    (parts[0][..1].to_string(), Some(parts[1].to_string())),
                );
            } else if parts.len() >= 2 {
                status_map.insert(parts[1].to_string(), (parts[0].to_string(), None));
            }
        }
        let mut files = Vec::new();
        for line in stat_raw.lines().filter(|l| !l.trim().is_empty()) {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() < 3 {
                continue;
            }
            let additions = parts[0].parse::<u32>().unwrap_or(0);
            let deletions = parts[1].parse::<u32>().unwrap_or(0);
            let path = parts[2].to_string();
            let (status, old_path) = status_map
                .get(&path)
                .cloned()
                .unwrap_or_else(|| ("M".into(), None));
            files.push(VcsCommitFile {
                path,
                status,
                old_path,
                additions,
                deletions,
            });
        }
        Ok(VcsCommitDetail { commit, files })
    }

    pub fn commit_file_diff(&self, root: &str, hash: &str, rel_path: &str) -> Result<VcsDiffPayload, String> {
        let ctx = ensure_repo_context(Path::new(root))?;
        let repo = PathBuf::from(&ctx.worktree_root);
        let hash = validate_git_ref(hash, "提交哈希")?;
        let rel = validate_rel_path(rel_path)?;
        let parent_spec = format!("{hash}^:{rel}");
        let cur_spec = format!("{hash}:{rel}");
        let orig_bytes = git_bytes(&repo, &["show", &parent_spec], PromptPolicy::SilentRead, READ_TIMEOUT)
            .unwrap_or_default();
        let mod_bytes = git_bytes(&repo, &["show", &cur_spec], PromptPolicy::SilentRead, READ_TIMEOUT)
            .unwrap_or_default();
        let (original, to, bo) = format_bytes_capped(&orig_bytes);
        let (modified, tm, bm) = format_bytes_capped(&mod_bytes);
        let unified = if bo || bm {
            String::new()
        } else {
            git(
                &repo,
                &["show", "--format=", &hash, "--", &rel],
                PromptPolicy::SilentRead,
                READ_TIMEOUT,
            )
            .unwrap_or_default()
        };
        Ok(VcsDiffPayload {
            path: rel,
            original_label: format!("{}^", hash.chars().take(7).collect::<String>()),
            modified_label: hash.chars().take(7).collect(),
            original,
            modified,
            unified,
            truncated: to || tm,
            binary: bo || bm,
        })
    }

}
