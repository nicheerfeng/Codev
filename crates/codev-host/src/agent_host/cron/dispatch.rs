//! Loopback HTTP dispatcher for `POST /v1/cron` with caller-scope guardrails.
use super::{cli::CronCliEnvelope, ROUTE};
use crate::agent_host::{
    auth, bridge::lock, builtin_skill, coordinator::Host,
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use codev_db::schedules::{self, SchedulePolicy};
use serde_json::{json, Value};
use std::{net::SocketAddr, sync::atomic::Ordering, sync::Arc};

const MAX_BODY_BYTES: usize = 64 * 1024;

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new()
        .route(ROUTE, post(dispatch))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

fn bad(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, msg.into())
}

fn forbidden(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::FORBIDDEN, msg.into())
}

fn authorize_caller(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<(String, Option<String>), (StatusCode, String)> {
    if !peer.ip().is_loopback() {
        return Err(forbidden("仅允许本机回环请求"));
    }
    let key =
        builtin_skill::extract_bearer_key(headers).ok_or_else(|| forbidden("缺少访问凭据"))?;
    let session_id = lock(&host.runtimes)
        .iter()
        .find_map(|(id, r)| {
            (auth::equal(key, &r.references.key) && !r.closing.load(Ordering::Acquire))
                .then(|| id.clone())
        })
        .ok_or_else(|| forbidden("无效或已过期的代理凭据"))?;
    if !host.cron_settings().enabled {
        return Err(forbidden("定时任务（Cron）已在设置中关闭"));
    }
    let ws = lock(&host.state)
        .sessions
        .get(&session_id)
        .map(|v| v.binding.workspace_id.clone());
    Ok((session_id, ws))
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == name {
            return args.get(i + 1).cloned();
        }
        i += 1;
    }
    None
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

async fn dispatch(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<CronCliEnvelope>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let (session_id, workspace_id) = authorize_caller(&host, peer, &headers)?;
    let caller_actor = host.find_bot_actor_by_session(&session_id);
    let is_chief = caller_actor.as_ref().is_some_and(|a| a.role == "chief");
    let args = &body.args;
    let cmd = args.first().map(String::as_str).unwrap_or("list");
    let rest = if args.len() > 1 { &args[1..] } else { &[] };

    match cmd {
        "list" => {
            let show_all = has_flag(rest, "--all");
            let ws_filter = flag_value(rest, "--workspace");
            let mut items = host
                .app_db
                .with_conn(|conn| {
                    schedules::list_schedules(conn, Some("cron"), ws_filter.as_deref(), 200)
                })
                .map_err(bad)?;
            if !show_all {
                items.retain(|r| r.enabled && r.status == "active");
            }
            Ok(Json(json!({ "jobs": items })))
        }
        "add" => {
            let title = flag_value(rest, "--title").ok_or_else(|| bad("缺少 --title"))?;
            let payload = flag_value(rest, "--payload").ok_or_else(|| bad("缺少 --payload"))?;
            let at = flag_value(rest, "--at");
            let every = flag_value(rest, "--every");
            let cron_expr = flag_value(rest, "--cron");
            let (schedule_kind, schedule_expr) = match (at, every, cron_expr) {
                (Some(v), None, None) => ("at".to_string(), v),
                (None, Some(v), None) => ("every".to_string(), v),
                (None, None, Some(v)) => ("cron".to_string(), v),
                _ => return Err(bad("必须且只能指定 --at、--every、--cron 之一")),
            };
            let tz = flag_value(rest, "--tz").unwrap_or_else(|| "local".into());
            let misfire = flag_value(rest, "--misfire").unwrap_or_else(|| "skip".into());
            let overlap = flag_value(rest, "--overlap").unwrap_or_else(|| "skip".into());
            let max_runs = flag_value(rest, "--max-runs")
                .map(|s| s.parse::<i64>().map_err(|_| bad("无效的 --max-runs")))
                .transpose()?;
            if max_runs.is_some_and(|n| n <= 0) {
                return Err(bad("--max-runs 必须大于 0"));
            }

            let target_kind = flag_value(rest, "--target").unwrap_or_else(|| {
                if caller_actor.is_some() {
                    "bot".into()
                } else {
                    "session".into()
                }
            });
            let requested_target_id = flag_value(rest, "--target-id");
            let target_id = match target_kind.as_str() {
                "inbox" => "human".to_string(),
                "session" => {
                    let tid = requested_target_id.unwrap_or_else(|| session_id.clone());
                    if tid != session_id && !is_chief {
                        return Err(forbidden("仅可向当前会话创建定时任务（总管家除外）"));
                    }
                    tid
                }
                "bot" => {
                    let own_id = caller_actor
                        .as_ref()
                        .map(|a| a.id.clone())
                        .ok_or_else(|| bad("当前会话未绑定 Bot，请改用 --target inbox 或 session"))?;
                    let tid = requested_target_id.unwrap_or_else(|| own_id.clone());
                    if tid != own_id && !is_chief {
                        return Err(forbidden("普通 Bot 仅可向自身创建定时任务"));
                    }
                    tid
                }
                other => return Err(bad(format!("不支持的目标类型：{other}"))),
            };
            let created_by = caller_actor
                .as_ref()
                .map(|a| a.id.clone())
                .unwrap_or_else(|| session_id.clone());
            let row = host
                .create_cron_schedule(
                    title,
                    payload,
                    schedule_kind,
                    schedule_expr,
                    tz,
                    target_kind,
                    target_id,
                    workspace_id,
                    SchedulePolicy {
                        misfire,
                        overlap,
                        max_runs,
                    },
                    created_by,
                )
                .map_err(bad)?;
            Ok(Json(json!({ "job": row })))
        }
        "pause" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            if !host.pause_cron_schedule(id).map_err(bad)? {
                return Err(bad("定时任务不存在"));
            }
            Ok(Json(json!({ "ok": true, "id": id, "status": "paused" })))
        }
        "resume" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            let row = host.resume_cron_schedule(id).map_err(bad)?;
            Ok(Json(json!({ "job": row })))
        }
        "run" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            host.trigger_cron_now(id).await.map_err(bad)?;
            Ok(Json(json!({ "ok": true, "id": id })))
        }
        "delete" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            if !host.delete_cron_schedule(id).map_err(bad)? {
                return Err(bad("定时任务不存在"));
            }
            Ok(Json(json!({ "ok": true, "id": id })))
        }
        other => Err(bad(format!("未知子命令：{other}（运行 codev cron help 查看用法）"))),
    }
}
