//! Loopback HTTP dispatcher for `POST /v1/bot` with hard role enforcement.
use super::{
    cli::BotCliEnvelope,
    harvest::{collect_workspace_harvest, parse_since_arg, HarvestOptions},
    inbox_row_to_json, make_blackboard_row,
    snapshots::{
        list_actor_doc_snapshots, restore_actor_doc_snapshot, search_bot_docs, snapshot_actor_docs,
    },
    CHIEF_ACTOR_ID, CHIEF_REFLECT_GUIDE, DISTILL_GUIDE, HANDOFF_GUIDE, ROUTE,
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
use codev_db::{
    bot::{self, BotActorRow, FreedomInboxRow},
    bot_knowledge::{self, BotHarvestPacketRow},
};
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    sync::{atomic::Ordering, Arc},
};

const MAX_BODY_BYTES: usize = 512 * 1024;

pub(in crate::agent_host) fn routes() -> Router<Arc<Host>> {
    Router::new()
        .route(ROUTE, post(dispatch))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

async fn authorize_bot(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<(String, BotActorRow, bool), (StatusCode, String)> {
    let caller = authorize_loopback_caller(host, peer, headers)?;
    if !host.bot_config().enabled {
        return Err(forbidden("Bot 管家机制未启用"));
    }
    let read_only = caller.runtime.device_read_only.load(Ordering::Acquire);
    let session_id = caller.session_id;
    let session_id_q = session_id.clone();
    let actor = with_db_async(&host.app_db, move |conn| {
        bot::find_actor_by_session(conn, &session_id_q)
    })
    .await
    .map_err(bad)?
    .ok_or_else(|| forbidden("当前会话未绑定任何 Bot 身份"))?;
    Ok((session_id, actor, read_only))
}

fn parse_inbox_options(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok("[]".into());
    }
    if trimmed.starts_with('[') {
        let parsed: Vec<String> = serde_json::from_str(trimmed)
            .map_err(|e| format!("--options JSON 数组格式无效：{e}"))?;
        let cleaned: Vec<String> = parsed
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        return serde_json::to_string(&cleaned).map_err(|e| e.to_string());
    }
    let cleaned: Vec<String> = trimmed
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    serde_json::to_string(&cleaned).map_err(|e| e.to_string())
}

async fn dispatch(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<BotCliEnvelope>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let (session_id, actor, read_only) = authorize_bot(&host, peer, &headers).await?;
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
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止写入共享白板"));
                    }
                    let kind = flag_value(rest, "--kind").unwrap_or_else(|| "note".into());
                    let content = flag_value(rest, "--content")
                        .or_else(|| body.stdin_content.clone())
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| bad("board post 必须提供 --content 或 --stdin-json"))?;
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
                    host.emit_bot_changed_async().await;
                    Ok(Json(json!({ "entry": row, "wake": false })))
                }
                "flag" => {
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止修改共享白板"));
                    }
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
                    host.emit_bot_changed_async().await;
                    Ok(Json(json!({ "ok": true, "wake": false })))
                }
                "resolve" | "purge" => {
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止治理共享白板"));
                    }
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
                    host.emit_bot_changed_async().await;
                    Ok(Json(json!({ "ok": true, "status": sub, "noAck": true })))
                }
                other => Err(bad(format!("未知 board 子命令：{other}"))),
            }
        }
        "report" => {
            if read_only {
                return Err(forbidden("当前只读设备会话禁止提交报告"));
            }
            if args.iter().any(|a| a == "--packet-json") {
                let raw_json = flag_value(args, "--packet-json")
                    .filter(|s| !s.starts_with("--") && !s.trim().is_empty())
                    .or_else(|| body.stdin_content.clone())
                    .ok_or_else(|| {
                        bad("report --packet-json 必须提供 JSON 内容或结合 --stdin-json")
                    })?;
                let parsed: Value = serde_json::from_str(&raw_json)
                    .map_err(|e| bad(format!("HarvestPacket JSON 格式无效：{e}")))?;
                let project_name = parsed
                    .get("projectName")
                    .and_then(Value::as_str)
                    .unwrap_or(&actor.display_name)
                    .to_string();
                let window_start = parsed
                    .get("window")
                    .and_then(|w| w.get("from"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let window_end = parsed
                    .get("window")
                    .and_then(|w| w.get("to"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let packet = BotHarvestPacketRow {
                    id: format!("pkt-{}", new_id()),
                    actor_id: actor.id,
                    workspace_id: actor.workspace_id,
                    project_name,
                    window_start,
                    window_end,
                    payload_json: raw_json,
                    status: "pending".into(),
                    created_at: now_ms() as i64,
                    digested_at: None,
                };
                let packet_out = packet.clone();
                with_db_async(&host.app_db, move |conn| {
                    bot_knowledge::insert_harvest_packet(conn, &packet)
                })
                .await
                .map_err(bad)?;
                host.emit_bot_changed_async().await;
                return Ok(Json(json!({ "packet": packet_out, "wake": false, "noAck": true })));
            }
            let title = flag_value(args, "--title")
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| bad("report 必须提供 --title 或 --packet-json"))?;
            let summary = flag_value(args, "--summary")
                .or_else(|| body.stdin_content.clone())
                .unwrap_or_default();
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
            host.emit_bot_changed_async().await;
            Ok(Json(json!({ "item": inbox_row_to_json(saved), "noAck": true })))
        }
        "harvest" => {
            let rest = if args.len() > 1 { &args[1..] } else { &[] };
            if matches!(rest.first().map(String::as_str), Some("help" | "--help" | "-h")) {
                return Ok(Json(json!({ "guide": DISTILL_GUIDE })));
            }
            let now_millis = now_ms() as i64;
            let since_ms = flag_value(rest, "--since")
                .and_then(|raw| parse_since_arg(&raw, now_millis))
                .or_else(|| {
                    flag_value(rest, "--days")
                        .and_then(|raw| parse_since_arg(&format!("{raw}d"), now_millis))
                });
            let max_sessions = flag_value(rest, "--limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(20);
            let all_workspaces = rest.iter().any(|a| a == "--all-workspaces");
            let evidence = collect_workspace_harvest(
                &host,
                &actor,
                HarvestOptions {
                    since_ms,
                    max_sessions,
                    all_workspaces,
                },
            )
            .await
            .map_err(bad)?;
            Ok(Json(json!(evidence)))
        }
        "snapshot" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("list");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            match sub {
                "capture" => {
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止生成文档快照"));
                    }
                    let result = snapshot_actor_docs(&host, &actor, "cli_capture")
                        .await
                        .map_err(bad)?;
                    Ok(Json(json!(result)))
                }
                "list" => {
                    let kind = flag_value(rest, "--kind");
                    let rows = list_actor_doc_snapshots(&host, &actor.id, kind)
                        .await
                        .map_err(bad)?;
                    Ok(Json(json!({ "snapshots": rows })))
                }
                "restore" => {
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止恢复文档快照"));
                    }
                    let snap_id = rest
                        .first()
                        .filter(|s| !s.starts_with("--"))
                        .ok_or_else(|| bad("snapshot restore 必须指定快照 ID"))?;
                    let restored = restore_actor_doc_snapshot(&host, &actor, snap_id)
                        .await
                        .map_err(bad)?;
                    Ok(Json(json!({ "restored": restored })))
                }
                other => Err(bad(format!("未知 snapshot 子命令：{other}（支持 list|capture|restore）"))),
            }
        }
        "memory" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("search");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            if sub != "search" {
                return Err(bad("memory 仅支持 search 子命令"));
            }
            let search_all = rest.iter().any(|a| a == "--all");
            if search_all && actor.role != "chief" && actor.id != CHIEF_ACTOR_ID {
                return Err(forbidden("仅总管家支持 --all 跨项目记忆检索"));
            }
            let limit = flag_value(rest, "--limit")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(15);
            let query = rest
                .iter()
                .filter(|a| !a.starts_with("--"))
                .cloned()
                .collect::<Vec<_>>()
                .join(" ");
            if query.trim().is_empty() {
                return Err(bad("memory search 必须提供关键词"));
            }
            let scope_actor = if search_all { None } else { Some(actor.id.clone()) };
            let hits = search_bot_docs(&host, &query, scope_actor, limit)
                .await
                .map_err(bad)?;
            Ok(Json(json!({ "query": query, "hits": hits })))
        }
        "packets" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("list");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            if matches!(sub, "help" | "--help" | "-h") {
                return Ok(Json(json!({ "guide": CHIEF_REFLECT_GUIDE })));
            }
            if actor.role != "chief" && actor.id != CHIEF_ACTOR_ID {
                return Err(forbidden("仅总管家可读取或消化跨项目上供包"));
            }
            match sub {
                "list" => {
                    let status = flag_value(rest, "--status");
                    let limit = flag_value(rest, "--limit")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(30);
                    let rows = with_db_async(&host.app_db, move |conn| {
                        bot_knowledge::list_harvest_packets(conn, status.as_deref(), limit)
                    })
                    .await
                    .map_err(bad)?;
                    Ok(Json(json!({ "packets": rows })))
                }
                "digest" => {
                    let ids: Vec<String> = rest
                        .iter()
                        .filter(|a| !a.starts_with("--"))
                        .cloned()
                        .collect();
                    if ids.is_empty() {
                        return Err(bad("packets digest 必须提供至少一个 packet ID"));
                    }
                    let count = with_db_async(&host.app_db, move |conn| {
                        bot_knowledge::mark_harvest_packets_status(conn, &ids, "digested")
                    })
                    .await
                    .map_err(bad)?;
                    host.emit_bot_changed_async().await;
                    Ok(Json(json!({ "digested": count, "noAck": true })))
                }
                other => Err(bad(format!("未知 packets 子命令：{other}（支持 list|digest|help）"))),
            }
        }
        "inbox" => {
            if read_only {
                return Err(forbidden("当前只读设备会话禁止投递信息箱条目"));
            }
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
            let safe_kind = if matches!(
                kind.as_str(),
                "approval" | "decision" | "handoff" | "digest" | "transfer" | "mirror" | "growth"
            ) {
                kind
            } else {
                "decision".into()
            };
            let options_json = flag_value(args, "--options")
                .map(|raw| parse_inbox_options(&raw))
                .transpose()
                .map_err(bad)?;
            let row = FreedomInboxRow {
                id: format!("inbox-{}", new_id()),
                actor_id: actor.id,
                actor_name: actor.display_name,
                session_id: Some(session_id),
                request_id: None,
                severity: severity.into(),
                kind: safe_kind,
                title: title.trim().into(),
                summary: flag_value(args, "--summary")
                    .or_else(|| body.stdin_content.clone())
                    .unwrap_or_default(),
                options_json,
                status: "open".into(),
                answer: None,
                created_at: now_ms() as i64,
                resolved_at: None,
            };
            let saved = with_db_async(&host.app_db, move |conn| bot::insert_or_coalesce_inbox(conn, &row))
                .await
                .map_err(bad)?;
            host.emit_bot_changed_async().await;
            Ok(Json(inbox_row_to_json(saved)))
        }
        "handoff" => {
            let sub = args.get(1).map(String::as_str).unwrap_or("help");
            let rest = if args.len() > 2 { &args[2..] } else { &[] };
            match sub {
                "help" | "--help" | "-h" => Ok(Json(json!({ "guide": HANDOFF_GUIDE }))),
                "save" => {
                    if read_only {
                        return Err(forbidden("当前只读设备会话禁止保存交接草稿"));
                    }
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
        other => Err(bad(format!(
            "未知 bot 子命令：{other}（支持 status|board|report|harvest|snapshot|memory|packets|inbox|handoff）"
        ))),
    }
}
