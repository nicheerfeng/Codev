//! Loopback HTTP dispatcher for `POST /v1/bot` with hard role enforcement.
use super::{
    cli::BotCliEnvelope, inbox_row_to_json, make_blackboard_row, CHIEF_ACTOR_ID, HANDOFF_GUIDE,
    ROUTE,
};
use crate::agent_host::{
    cli_bridge::{authorize_loopback_caller, bad, flag_value, forbidden, with_db_async},
    coordinator::Host,
    protocol::{new_id, now_ms},
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use codev_db::bot::{self, BotActorRow, FreedomInboxRow};
use serde_json::{json, Value};
use std::{net::SocketAddr, sync::Arc};

const MAX_BODY_BYTES: usize = 256 * 1024;

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new()
        .route(ROUTE, post(dispatch))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

fn authorize_bot(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<(String, BotActorRow), (StatusCode, String)> {
    let caller = authorize_loopback_caller(host, peer, headers)?;
    if !host.bot_config().enabled {
        return Err(forbidden("Bot 管家机制未启用"));
    }
    let actor = host
        .find_bot_actor_by_session(&caller.session_id)
        .ok_or_else(|| forbidden("当前会话未绑定任何 Bot 身份"))?;
    Ok((caller.session_id, actor))
}

async fn dispatch(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<BotCliEnvelope>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let (session_id, actor) = authorize_bot(&host, peer, &headers)?;
    let args = &body.args;
    let cmd = args.first().map(String::as_str).unwrap_or("status");

    match cmd {
        "status" => {
            let entries = with_db_async(&host.app_db, |conn| bot::list_blackboard(conn, 100))
                .await
                .map_err(bad)?;
            let active = entries.iter().filter(|e| e.status == "active").count();
            let flagged = entries.iter().filter(|e| e.status == "flagged").count();
            Ok(Json(json!({
                "actor": actor,
                "blackboard": { "active": active, "flagged": flagged }
            })))
        }
        "board" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("read");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            match sub {
                "read" => {
                    let status_filter = flag_value(rest, "--status");
                    let limit = flag_value(rest, "--limit")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(30)
                        .clamp(1, 200);
                    let mut items = with_db_async(&host.app_db, move |conn| bot::list_blackboard(conn, limit))
                        .await
                        .map_err(bad)?;
                    if let Some(st) = status_filter {
                        items.retain(|e| e.status == st);
                    }
                    Ok(Json(json!({ "entries": items })))
                }
                "post" => {
                    let kind = flag_value(rest, "--kind").unwrap_or_else(|| "note".into());
                    let content = flag_value(rest, "--content")
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| bad("board post 必须提供 --content"))?;
                    let safe_kind = if matches!(kind.as_str(), "milestone" | "blocker" | "decision" | "note") {
                        kind
                    } else {
                        "note".into()
                    };
                    // Zero-Wake Blackboard: append only, never triggers another Bot turn.
                    let row = make_blackboard_row(
                        actor.id,
                        actor.display_name,
                        Some(actor.workspace_id),
                        safe_kind,
                        content.trim().into(),
                    );
                    let row_clone = row.clone();
                    with_db_async(&host.app_db, move |conn| bot::insert_blackboard(conn, &row_clone))
                        .await
                        .map_err(bad)?;
                    host.emit_bot_changed();
                    Ok(Json(json!({ "entry": row, "wake": false })))
                }
                "flag" => {
                    let entry_id = rest
                        .first()
                        .filter(|s| !s.starts_with("--"))
                        .ok_or_else(|| bad("board flag 必须指定条目 ID"))?;
                    let reason = flag_value(rest, "--reason")
                        .unwrap_or_else(|| "请求总管家治理核对".into());
                    let is_chief = actor.role == "chief" || actor.id == CHIEF_ACTOR_ID;
                    let entry_id_owned = entry_id.to_owned();
                    let actor_id_owned = actor.id.clone();
                    with_db_async(&host.app_db, move |conn| {
                        bot::flag_blackboard(conn, &entry_id_owned, &actor_id_owned, is_chief, &reason)
                    })
                    .await
                    .map_err(forbidden)?;
                    host.emit_bot_changed();
                    Ok(Json(json!({ "ok": true, "wake": false })))
                }
                "resolve" | "purge" => {
                    if actor.role != "chief" && actor.id != CHIEF_ACTOR_ID {
                        return Err(forbidden("仅总管家可执行 board resolve / purge"));
                    }
                    let entry_id = rest
                        .first()
                        .filter(|s| !s.starts_with("--"))
                        .ok_or_else(|| bad("必须指定条目 ID"))?;
                    let entry_id_owned = entry_id.to_owned();
                    let sub_owned = sub.to_owned();
                    let name_owned = actor.display_name.clone();
                    with_db_async(&host.app_db, move |conn| {
                        bot::govern_blackboard(conn, &entry_id_owned, &sub_owned, &name_owned)
                    })
                    .await
                    .map_err(bad)?;
                    host.emit_bot_changed();
                    Ok(Json(json!({ "ok": true, "status": sub, "noAck": true })))
                }
                other => Err(bad(format!("未知 board 子命令：{other}"))),
            }
        }
        "report" => {
            let title = flag_value(args, "--title")
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| bad("report 必须提供 --title"))?;
            let summary = flag_value(args, "--summary").unwrap_or_default();
            let row = FreedomInboxRow {
                id: format!("inbox-{}", new_id()),
                actor_id: actor.id,
                actor_name: actor.display_name,
                session_id: Some(session_id),
                request_id: None,
                severity: "fyi".into(),
                kind: "digest".into(),
                title: title.trim().into(),
                summary,
                options_json: None,
                status: "open".into(),
                answer: None,
                created_at: now_ms() as i64,
                resolved_at: None,
            };
            let saved = with_db_async(&host.app_db, move |conn| bot::insert_or_coalesce_inbox(conn, &row))
                .await
                .map_err(bad)?;
            host.emit_bot_changed();
            Ok(Json(json!({ "item": inbox_row_to_json(saved), "noAck": true })))
        }
        "inbox" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("post");
            if sub != "post" {
                return Err(bad("inbox 仅支持 post 子命令"));
            }
            let title = flag_value(args, "--title")
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| bad("inbox post 必须提供 --title"))?;
            let severity = if flag_value(args, "--severity").as_deref() == Some("needs_you") {
                "needs_you"
            } else {
                "fyi"
            };
            let kind = flag_value(args, "--kind").unwrap_or_else(|| "decision".into());
            let safe_kind = if matches!(kind.as_str(), "approval" | "decision" | "handoff" | "digest") {
                kind
            } else {
                "decision".into()
            };
            let row = FreedomInboxRow {
                id: format!("inbox-{}", new_id()),
                actor_id: actor.id,
                actor_name: actor.display_name,
                session_id: Some(session_id),
                request_id: None,
                severity: severity.into(),
                kind: safe_kind,
                title: title.trim().into(),
                summary: flag_value(args, "--summary").unwrap_or_default(),
                options_json: None,
                status: "open".into(),
                answer: None,
                created_at: now_ms() as i64,
                resolved_at: None,
            };
            let saved = with_db_async(&host.app_db, move |conn| bot::insert_or_coalesce_inbox(conn, &row))
                .await
                .map_err(bad)?;
            host.emit_bot_changed();
            Ok(Json(inbox_row_to_json(saved)))
        }
        "handoff" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("help");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            match sub {
                "help" | "--help" | "-h" => Ok(Json(json!({ "guide": HANDOFF_GUIDE }))),
                "save" => {
                    let content = flag_value(rest, "--content")
                        .or_else(|| body.stdin_content.clone())
                        .ok_or_else(|| bad("handoff save 必须提供 --content 或 --stdin-json"))?;
                    host.save_handoff_draft_from_cli(&session_id, &actor, &content)
                        .map(Json)
                        .map_err(bad)
                }
                other => Err(bad(format!("未知 handoff 子命令：{other}（支持 help|save）"))),
            }
        }
        other => Err(bad(format!("未知 bot 子命令：{other}（支持 status|board|report|inbox|handoff）"))),
    }
}
