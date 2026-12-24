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
