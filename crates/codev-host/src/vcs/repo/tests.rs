    use super::*;
    use tempfile::tempdir;

    fn run_ok(cwd: &Path, args: &[&str]) {
        let out = git(cwd, args, PromptPolicy::SilentRead, Duration::from_secs(10));
        assert!(out.is_ok(), "git {:?} failed: {:?}", args, out);
    }

    fn init_sample_repo() -> tempfile::TempDir {
        let dir = tempdir().unwrap();
        let root = dir.path();
        run_ok(root, &["init", "-b", "main"]);
        run_ok(root, &["config", "user.name", "Codev Tester"]);
        run_ok(root, &["config", "user.email", "tester@codev.local"]);
        std::fs::write(root.join("README.md"), "hello\n").unwrap();
        run_ok(root, &["add", "README.md"]);
        run_ok(root, &["commit", "-m", "init"]);
        dir
    }

    #[tokio::test]
    async fn snapshot_stage_commit_and_log_roundtrip() {
        let dir = init_sample_repo();
        let root = dir.path().to_string_lossy().into_owned();
        let svc = VcsService::default();

        std::fs::write(dir.path().join("README.md"), "hello world\n").unwrap();
        std::fs::write(dir.path().join("new.txt"), "new line\n").unwrap();

        let snap = svc.snapshot(&root).unwrap().unwrap();
        assert_eq!(snap.branch, "main");
        assert_eq!(snap.counts.modified, 1);
        assert_eq!(snap.counts.untracked, 1);

        let diff = svc.diff(&root, "README.md", false).unwrap();
        assert_eq!(diff.original, "hello\n");
        assert_eq!(diff.modified, "hello world\n");

        svc.stage(&root, vec!["README.md".into(), "new.txt".into()], true)
            .await
            .unwrap();
        let staged_snap = svc.snapshot(&root).unwrap().unwrap();
        assert_eq!(staged_snap.counts.staged, 2);

        svc.commit(&root, "feat: add new file".into(), false)
            .await
            .unwrap();
        let commits = svc.log(&root, false, 10, None).unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].subject, "feat: add new file");
        assert_eq!(commits[0].parents.len(), 1);
    }

    #[tokio::test]
    async fn worktree_resolves_to_common_git_dir_and_turn_baseline() {
        let dir = init_sample_repo();
        let root = dir.path().to_string_lossy().into_owned();
        let svc = VcsService::default();

        let wt = svc
            .worktree_add(&root, "feat/wt-test".into(), true, None, Some("unit test".into()))
            .await
            .unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feat/wt-test"));
        assert!(wt.is_locked);

        let wt_ctx = resolve_repo_context(Path::new(&wt.path)).unwrap().unwrap();
        let main_ctx = resolve_repo_context(Path::new(&root)).unwrap().unwrap();
        assert!(wt_ctx.is_worktree);
        assert_eq!(wt_ctx.common_git_dir, main_ctx.common_git_dir);

        svc.capture_turn_baseline("sess-1", "turn-1", &wt.path);
        std::fs::write(Path::new(&wt.path).join("README.md"), "hello\nwt change\n").unwrap();
        let summary = svc.compute_turn_diff("sess-1", &wt.path).unwrap();
        assert_eq!(summary.changed_files.len(), 1);
        assert_eq!(summary.changed_files[0].path, "README.md");
        assert_eq!(summary.changed_files[0].additions, 1);
        assert_eq!(summary.changed_files[0].deletions, 0);

        svc.worktree_remove(&root, wt.path, true).await.unwrap();
    }

    #[test]
    fn reject_path_traversal_outside_repo() {
        let err = validate_rel_path("../secret.txt").unwrap_err();
        assert!(err.contains("非法"));
    }

    #[test]
    fn porcelain_v2_parses_branch_head_ab_and_entries() {
        let raw = concat!(
            "# branch.oid 0123456789abcdef0123456789abcdef01234567\0",
            "# branch.head feat/fast-git\0",
            "# branch.upstream origin/feat/fast-git\0",
            "# branch.ab +2 -1\0",
            "1 .M N... 100644 100644 100644 1111111 1111111 src/main.rs\0",
            "1 A. N... 000000 100644 100644 0000000 2222222 src/added.rs\0",
            "? new_dir/file.txt\0"
        );
        let parsed = parse_porcelain_v2_z(raw);
        assert!(parsed.has_commit);
        assert_eq!(parsed.head_oid, "0123456789ab");
        assert_eq!(parsed.branch, "feat/fast-git");
        assert_eq!(parsed.upstream.as_deref(), Some("origin/feat/fast-git"));
        assert_eq!(parsed.ahead, 2);
        assert_eq!(parsed.behind, 1);
        assert_eq!(parsed.counts.modified, 1);
        assert_eq!(parsed.counts.staged, 1);
        assert_eq!(parsed.counts.untracked, 1);
        assert_eq!(parsed.entries.len(), 3);
        assert_eq!(parsed.entries[0].path, "src/main.rs");
        assert_eq!(parsed.entries[0].index_status, " ");
        assert_eq!(parsed.entries[0].worktree_status, "M");
        assert!(parsed.entries[2].untracked);
    }

    #[test]
    fn late_baseline_does_not_overwrite_suppressed_finished_turn() {
        let dir = init_sample_repo();
        let root = dir.path().to_string_lossy().into_owned();
        let svc = VcsService::default();
        let snap = svc.snapshot(&root).unwrap().unwrap();
        svc.suppress_turn_baseline("sess-race", "turn-fast");
        svc.record_turn_baseline_from_snapshot("sess-race", "turn-fast", snap);
        assert!(svc.compute_turn_diff("sess-race", &root).is_none());
    }

    #[test]
    fn validate_git_ref_blocks_flags_and_whitespace() {
        for bad in ["--exec=calc", "-c", "--force", "foo bar", "foo\nbar", ""] {
            assert!(validate_git_ref(bad, "分支").is_err(), "expected err for {bad:?}");
        }
        for ok in ["main", "origin/feat/foo-bar", "v1.2.5", "HEAD~1", "stash@{0}"] {
            assert_eq!(validate_git_ref(ok, "分支").unwrap(), ok);
        }
    }

    #[tokio::test]
    async fn vcs_write_ops_reject_flag_injection() {
        let dir = init_sample_repo();
        let root = dir.path().to_string_lossy().into_owned();
        let svc = VcsService::default();
        assert!(svc.rebase(&root, "--exec=echo_pwn".into()).await.is_err());
        assert!(svc.checkout(&root, "--orphan=evil".into()).await.is_err());
        assert!(svc.merge(&root, "--strategy=evil".into()).await.is_err());
        assert!(svc.create_branch(&root, "-evil".into(), None, true).await.is_err());
    }
