use super::*;
use crate::agent_host::bridge::Wire;
use crate::agent_host::tests::attach_runtime;
use codev_db::{bot, schedules};

#[tokio::test]
async fn cron_lifecycle_delivers_inbox_and_skips_misfire() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let sid = host.create(&ws.id, "pi", "caller").unwrap();
    let (_rt, _rx) = attach_runtime(&host, &sid, Wire::Pi);

    let now = now_ms() as i64;
    let job = host
        .create_cron_schedule(
            "喝水提醒".into(),
            "休息五分钟".into(),
            "at".into(),
            (now + 10_000).to_string(),
            "local".into(),
            "inbox".into(),
            "human".into(),
            Some(ws.id.clone()),
            SchedulePolicy::default(),
            sid.clone(),
        )
        .unwrap();

    // Advance past due time (within 2m misfire grace) -> delivers to Freedom Inbox and completes `at` job.
    host.process_due_cron_jobs(now + 15_000).await.unwrap();
    let after = host
        .app_db
        .with_conn(|conn| schedules::get_schedule(conn, &job.id))
        .unwrap()
        .unwrap();
    assert_eq!(after.status, "completed");
    assert!(!after.enabled);
    assert_eq!(after.run_count, 1);
    assert_eq!(after.recent_runs()[0].status, "ok");

    let inbox = host
        .app_db
        .with_conn(|conn| bot::list_inbox(conn, 20))
        .unwrap();
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].title, "喝水提醒");
    assert_eq!(inbox[0].kind, "cron_reminder");

    // Overdue recurring job with misfire=skip skips run without incrementing run_count.
    let recurring = host
        .create_cron_schedule(
            "巡检".into(),
            "检查状态".into(),
            "every".into(),
            "5m".into(),
            "local".into(),
            "inbox".into(),
            "human".into(),
            None,
            SchedulePolicy::default(),
            "human".into(),
        )
        .unwrap();
    let far_future = recurring.next_run_at.unwrap() + 10 * 60_000;
    host.process_due_cron_jobs(far_future).await.unwrap();
    let rec_after = host
        .app_db
        .with_conn(|conn| schedules::get_schedule(conn, &recurring.id))
        .unwrap()
        .unwrap();
    assert_eq!(rec_after.run_count, 0);
    assert_eq!(rec_after.last_status.as_deref(), Some("skipped"));
    assert!(rec_after.next_run_at.unwrap() > far_future);

    assert!(host.pause_cron_schedule(&recurring.id).unwrap());
    let resumed = host.resume_cron_schedule(&recurring.id).unwrap().unwrap();
    assert!(resumed.enabled);
    assert_eq!(resumed.status, "active");
    assert!(host.delete_cron_schedule(&recurring.id).unwrap());

    host.close_all();
}

#[tokio::test]
async fn bot_preset_schedules_default_paused_cannot_delete_and_alert_on_heartbeat_error() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let sid = host.create(&ws.id, "pi", "bot-owner").unwrap();
    let now = now_ms() as i64;
    let actor = bot::BotActorRow {
        id: "bot:ws-test".into(),
        role: "project".into(),
        workspace_id: ws.id.clone(),
        display_name: "Test-bot".into(),
        custom_name: false,
        avatar: "beacon".into(),
        home_dir: dir.path().join("bot-home").to_string_lossy().into_owned(),
        active_session_id: sid.clone(),
        preferred_harness: Some("pi".into()),
        preferred_model: None,
        rotation_epoch: 1,
        config_json: "{}".into(),
        created_at: now,
        updated_at: now,
    };
    host.app_db
        .with_conn(|conn| bot::upsert_actor(conn, &actor))
        .unwrap();

    host.ensure_bot_preset_schedules(&actor).unwrap();
    host.ensure_bot_preset_schedules(&actor).unwrap();

    let distill_id = crate::agent_host::bot::distill_schedule_id(&actor.id);
    let hb_id = crate::agent_host::bot::heartbeat_schedule_id(&actor.id);
    let distill = host
        .app_db
        .with_conn(|conn| schedules::get_schedule(conn, &distill_id))
        .unwrap()
        .unwrap();
    let hb = host
        .app_db
        .with_conn(|conn| schedules::get_schedule(conn, &hb_id))
        .unwrap()
        .unwrap();

    assert_eq!(distill.schedule_kind, "cron");
    assert_eq!(distill.schedule_expr, "0 6 * * *");
    assert!(!distill.enabled);
    assert_eq!(distill.status, "paused");
    assert!(!hb.enabled);
    assert_eq!(hb.status, "paused");

    // Protected preset schedules cannot be deleted through normal delete_cron_schedule.
    assert!(host.delete_cron_schedule(&distill_id).is_err());
    assert!(host.delete_cron_schedule(&hb_id).is_err());

    // Heartbeat error triggers offline alert in inbox and blackboard.
    let mut broken = actor.clone();
    broken.active_session_id = "missing-session".into();
    host.app_db
        .with_conn(|conn| bot::upsert_actor(conn, &broken))
        .unwrap();
    assert!(host.trigger_cron_now(&hb_id).await.is_err());

    let inbox = host
        .app_db
        .with_conn(|conn| bot::list_inbox(conn, 20))
        .unwrap();
    assert!(inbox
        .iter()
        .any(|i| i.request_id.as_deref() == Some("hb-offline:bot:ws-test")));
    let board = host
        .app_db
        .with_conn(|conn| bot::list_blackboard(conn, 20))
        .unwrap();
    assert!(board.iter().any(|b| b.kind == "blocker" && b.author_actor_id == "system"));

    // Internal force delete succeeds (used by bot.unbind).
    assert!(host.force_delete_cron_schedule(&distill_id).unwrap());
    assert!(host.force_delete_cron_schedule(&hb_id).unwrap());

    host.close_all();
}

#[tokio::test]
async fn cron_max_runs_with_overlap_skip_does_not_complete_prematurely() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let sid = host.create(&ws.id, "pi", "busy").unwrap();
    {
        let mut state = lock(&host.state);
        if let Some(view) = state.sessions.get_mut(&sid) {
            view.state = "working".into();
        }
    }

    let now = now_ms() as i64;
    let job = host
        .create_cron_schedule(
            "OneShotSkip".into(),
            "ping".into(),
            "every".into(),
            "1m".into(),
            "UTC".into(),
            "session".into(),
            sid.clone(),
            Some(ws.id.clone()),
            SchedulePolicy {
                misfire: "skip".into(),
                overlap: "skip".into(),
                max_runs: Some(1),
                execution_mode: "session".into(),
                quiet_suppress: false,
            },
            sid.clone(),
        )
        .unwrap();
    host.app_db
        .with_conn(|conn| {
            schedules::update_schedule_state(conn, &job.id, true, "active", Some(now - 1_000), now)
        })
        .unwrap();

    let _ = host.process_due_cron_jobs(now).await;

    let after = host
        .app_db
        .with_conn(|conn| schedules::get_schedule(conn, &job.id))
        .unwrap()
        .unwrap();
    assert_eq!(after.run_count, 0);
    assert!(after.enabled, "skipped run must not disable max_runs=1 job");
    assert_eq!(after.status, "active");
    assert_eq!(after.last_status.as_deref(), Some("skipped"));

    host.close_all();
}

#[test]
fn cron_quiet_reply_and_iana_tz_work() {
    assert!(scheduler::is_quiet_reply(""));
    assert!(scheduler::is_quiet_reply("  (no output)  "));
    assert!(scheduler::is_quiet_reply("HEARTBEAT_OK"));
    assert!(!scheduler::is_quiet_reply("发现 1 个构建失败"));

    let now = 1_700_000_000_000i64;
    assert!(expr::compute_next_run("cron", "0 9 * * *", "Asia/Shanghai", now, true).unwrap().is_some());
    assert!(expr::compute_next_run("cron", "0 9 * * *", "America/New_York", now, true).unwrap().is_some());
}

#[test]
fn update_cron_schedule_locks_builtin_title_and_validates_expr() {
    let dir = tempfile::tempdir().unwrap();
    let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
    let ws = host.workspace(dir.path().to_str().unwrap()).unwrap();
    let sid = host.create(&ws.id, "pi", "cron-edit").unwrap();

    let custom = host
        .create_cron_schedule(
            "OldTitle".into(),
            "old body".into(),
            "cron".into(),
            "0 9 * * *".into(),
            "UTC".into(),
            "session".into(),
            sid.clone(),
            Some(ws.id.clone()),
            SchedulePolicy::default(),
            "human".into(),
        )
        .unwrap();

    let updated = host
        .update_cron_schedule(
            &custom.id,
            Some("NewTitle"),
            Some("every"),
            Some("15m"),
            Some("new body"),
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.title, "NewTitle");
    assert_eq!(updated.schedule_kind, "every");
    assert_eq!(updated.schedule_expr, "15m");
    assert_eq!(updated.payload, "new body");
    assert!(updated.next_run_at.is_some());

    // Invalid expression must error without mutating stored schedule.
    assert!(host
        .update_cron_schedule(&custom.id, None, Some("cron"), Some("invalid"), None)
        .is_err());

    let builtin = host
        .create_cron_schedule(
            "总管家 心跳自检".into(),
            "old hb".into(),
            "every".into(),
            "30m".into(),
            "UTC".into(),
            "bot".into(),
            "bot:chief".into(),
            None,
            SchedulePolicy::default(),
            crate::agent_host::bot::PRESET_HEARTBEAT_CREATOR.into(),
        )
        .unwrap();

    let updated_builtin = host
        .update_cron_schedule(
            &builtin.id,
            Some("ShouldStayLocked"),
            Some("cron"),
            Some("0 6 * * *"),
            Some("new hb"),
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated_builtin.title, "总管家 心跳自检");
    assert_eq!(updated_builtin.schedule_kind, "cron");
    assert_eq!(updated_builtin.schedule_expr, "0 6 * * *");
    assert_eq!(updated_builtin.payload, "new hb");

    host.close_all();
}
