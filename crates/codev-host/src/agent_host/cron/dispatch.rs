//! Loopback HTTP dispatcher for `POST /v1/cron` with caller-scope guardrails.
use super::{cli::CronCliEnvelope, ROUTE};
use crate::agent_host::{
    bridge::lock,
    cli_bridge::{authorize_loopback_caller, bad, flag_value, forbidden, has_flag, with_db_async},
    coordinator::Host,
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use codev_db::{
    bot::{self, BotActorRow},
    schedules::{self, SchedulePolicy, ScheduleRow},
};
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    sync::{atomic::Ordering, Arc},
};

const MAX_BODY_BYTES: usize = 64 * 1024;

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new()
        .route(ROUTE, post(dispatch))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

struct CronCaller {
    session_id: String,
    workspace_id: Option<String>,
    read_only: bool,
}

fn authorize_caller(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<CronCaller, (StatusCode, String)> {
    let caller = authorize_loopback_caller(host, peer, headers)?;
    if !host.cron_settings().enabled {
        return Err(forbidden("定时任务（Cron）已在设置中关闭"));
    }
    let read_only = caller.runtime.device_read_only.load(Ordering::Acquire);
    let workspace_id = lock(&host.state)
        .sessions
        .get(&caller.session_id)
        .map(|v| v.binding.workspace_id.clone());
    Ok(CronCaller {
        session_id: caller.session_id,
        workspace_id,
        read_only,
    })
}

fn ensure_schedule_access(
    row: &ScheduleRow,
    caller: &CronCaller,
    caller_actor: Option<&BotActorRow>,
    is_chief: bool,
    is_delete: bool,
) -> Result<(), (StatusCode, String)> {
    if is_delete && crate::agent_host::bot::is_protected_preset_creator(&row.created_by) {
        return Err(forbidden(
            "该定时任务为 Bot 系统预设任务，不可删除；如暂不需要请点击暂停关闭",
        ));
    }
    if is_chief {
        return Ok(());
    }
    let owns_preset = crate::agent_host::bot::is_protected_preset_creator(&row.created_by)
        && row.target_kind == "bot"
        && caller_actor.is_some_and(|a| a.id == row.target_id);
    if crate::agent_host::bot::is_protected_preset_creator(&row.created_by) && !owns_preset {
        return Err(forbidden("无权操作其他 Bot 的系统预设任务"));
    }
    let allowed = match row.target_kind.as_str() {
        "session" => row.target_id == caller.session_id,
        "bot" => caller_actor.is_some_and(|a| a.id == row.target_id),
        "inbox" => row.workspace_id.as_deref() == caller.workspace_id.as_deref(),
        _ => false,
    };
    if !allowed {
        return Err(forbidden("无权操作其他会话或 Bot 的定时任务"));
    }
    Ok(())
}

async fn load_and_authorize_schedule(
    host: &Arc<Host>,
    id: &str,
    caller: &CronCaller,
    caller_actor: Option<&BotActorRow>,
    is_chief: bool,
    is_delete: bool,
) -> Result<ScheduleRow, (StatusCode, String)> {
    let id_owned = id.to_owned();
    let row = with_db_async(&host.app_db, move |conn| schedules::get_schedule(conn, &id_owned))
        .await
        .map_err(bad)?
        .ok_or_else(|| (StatusCode::NOT_FOUND, "定时任务不存在".into()))?;
    ensure_schedule_access(&row, caller, caller_actor, is_chief, is_delete)?;
    Ok(row)
}

async fn dispatch(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<CronCliEnvelope>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let caller = authorize_caller(&host, peer, &headers)?;
    let session_id = caller.session_id.clone();
    let caller_actor = with_db_async(&host.app_db, move |conn| {
        bot::find_actor_by_session(conn, &session_id)
    })
    .await
    .map_err(bad)?;
    let is_chief = caller_actor.as_ref().is_some_and(|a| a.role == "chief");
    let args = &body.args;
    let cmd = args.first().map(String::as_str).unwrap_or("list");
    let rest = if args.len() > 1 { &args[1..] } else { &[] };

    if matches!(cmd, "add" | "pause" | "resume" | "run" | "delete") && caller.read_only {
        return Err(forbidden("当前只读设备会话禁止修改定时任务"));
    }

    match cmd {
        "list" => {
            let show_all = has_flag(rest, "--all");
            let ws_filter = flag_value(rest, "--workspace");
            let mut items = with_db_async(&host.app_db, move |conn| {
                schedules::list_schedules(conn, Some("cron"), ws_filter.as_deref(), 200)
            })
            .await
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
            let execution_mode = flag_value(rest, "--mode")
                .map(|m| if m == "isolated" { "isolated".into() } else { "session".into() })
                .unwrap_or_else(|| "session".into());
            let quiet_suppress = has_flag(rest, "--quiet");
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
                    let tid = requested_target_id.unwrap_or_else(|| caller.session_id.clone());
                    if tid != caller.session_id && !is_chief {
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
                .unwrap_or_else(|| caller.session_id.clone());
            let workspace_id = caller.workspace_id.clone();
            let host_clone = Arc::clone(&host);
            let row = tokio::task::spawn_blocking(move || {
                host_clone.create_cron_schedule(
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
                        execution_mode,
                        quiet_suppress,
                    },
                    created_by,
                )
            })
            .await
            .map_err(|e| bad(e.to_string()))?
            .map_err(bad)?;
            Ok(Json(json!({ "job": row })))
        }
        "pause" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            load_and_authorize_schedule(&host, id, &caller, caller_actor.as_ref(), is_chief, false)
                .await?;
            let id_owned = id.to_owned();
            let host_clone = Arc::clone(&host);
            let ok = tokio::task::spawn_blocking(move || host_clone.pause_cron_schedule(&id_owned))
                .await
                .map_err(|e| bad(e.to_string()))?
                .map_err(bad)?;
            if !ok {
                return Err((StatusCode::NOT_FOUND, "定时任务不存在".into()));
            }
            Ok(Json(json!({ "ok": true, "id": id, "status": "paused" })))
        }
        "resume" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            load_and_authorize_schedule(&host, id, &caller, caller_actor.as_ref(), is_chief, false)
                .await?;
            let id_owned = id.to_owned();
            let host_clone = Arc::clone(&host);
            let row = tokio::task::spawn_blocking(move || host_clone.resume_cron_schedule(&id_owned))
                .await
                .map_err(|e| bad(e.to_string()))?
                .map_err(bad)?;
            Ok(Json(json!({ "job": row })))
        }
        "run" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            load_and_authorize_schedule(&host, id, &caller, caller_actor.as_ref(), is_chief, false)
                .await?;
            host.trigger_cron_now(id).await.map_err(bad)?;
            Ok(Json(json!({ "ok": true, "id": id })))
        }
        "delete" => {
            let id = rest.first().ok_or_else(|| bad("缺少任务 ID"))?;
            load_and_authorize_schedule(&host, id, &caller, caller_actor.as_ref(), is_chief, true)
                .await?;
            let id_owned = id.to_owned();
            let host_clone = Arc::clone(&host);
            let ok = tokio::task::spawn_blocking(move || host_clone.delete_cron_schedule(&id_owned))
                .await
                .map_err(|e| bad(e.to_string()))?
                .map_err(bad)?;
            if !ok {
                return Err((StatusCode::NOT_FOUND, "定时任务不存在".into()));
            }
            Ok(Json(json!({ "ok": true, "id": id })))
        }
        other => Err(bad(format!("未知子命令：{other}（运行 codev cron help 查看用法）"))),
    }
}
