use super::auth_http::{authorize, same_origin};
use crate::agent_host::{
    bridge::lock,
    coordinator::Host,
    error::HostError,
    protocol::{Command, Event, Principal, MAX_FRAME_BYTES},
};
use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio::sync::{mpsc, Semaphore};

const WS_OUTBOUND_CAPACITY: usize = 64;
pub(super) const WS_REPLAY_BATCH_THRESHOLD: usize = 32;

fn is_priority_event(event: &Event) -> bool {
    if matches!(
        event.kind.as_str(),
        "host.changed"
            | "host.attention.changed"
            | "bot.changed"
            | "cron.changed"
            | "cron.triggered"
            | "host.devices.changed"
            | "vcs.changed"
            | "forge.updated"
            | "pty.changed"
    ) {
        return true;
    }
    if event.kind == "session.patch" {
        return event
            .payload
            .get("view")
            .and_then(|v| v.get("pendingRequests"))
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
    }
    false
}

#[derive(Deserialize)]
pub(super) struct WsQuery {
    #[serde(rename = "sinceSeq")]
    since_seq: Option<u64>,
    #[serde(rename = "serverId")]
    server_id: Option<String>,
}

pub(super) async fn socket(
    State(host): State<Arc<Host>>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let principal = match authorize(&host, &headers) {
        Ok(p) => p,
        Err(e) => return e,
    };
    let since_seq = query.since_seq;
    let server_id = query.server_id;
    ws.protocols(["codev-events"])
        .max_message_size(MAX_FRAME_BYTES)
        .max_frame_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| connection(host, principal, since_seq, server_id, socket))
}

pub(super) async fn ws_send(
    send: &mut futures_util::stream::SplitSink<WebSocket, WsMessage>,
    msg: WsMessage,
) -> bool {
    tokio::time::timeout(Duration::from_secs(10), send.send(msg))
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false)
}

async fn connection(
    host: Arc<Host>,
    principal: Principal,
    since_seq: Option<u64>,
    server_id: Option<String>,
    socket: WebSocket,
) {
    let (mut ws_sink, mut receive) = socket.split();
    let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<WsMessage>(WS_OUTBOUND_CAPACITY);
    let (bulk_tx, mut bulk_rx) = mpsc::channel::<WsMessage>(WS_OUTBOUND_CAPACITY);
    let writer = tokio::spawn(async move {
        loop {
            let next_msg = tokio::select! {
                biased;
                msg = ctrl_rx.recv() => msg,
                msg = bulk_rx.recv() => msg,
            };
            let Some(msg) = next_msg else { break };
            if !ws_send(&mut ws_sink, msg).await {
                break;
            }
        }
        let _ = ws_sink.close().await;
    });

    let mut events = host.events.subscribe();
    let (replies, mut response) = mpsc::channel::<Value>(32);
    let capacity = Arc::new(Semaphore::new(24));
    let mut subscribed = HashSet::<String>::new();
    let mut tick = tokio::time::interval(Duration::from_secs(15));

    let mut sequence: u64;
    let server_matches = server_id.as_deref().is_none_or(|id| id == host.id);
    let replayed = if server_matches {
        since_seq.and_then(|seq| {
            if seq == 0 {
                return None;
            }
            host.replay_events_since(seq, WS_REPLAY_BATCH_THRESHOLD)
        })
    } else {
        None
    };
    if let Some(batch) = replayed {
        sequence = since_seq.unwrap_or(0);
        for mut ev in batch {
            if ev.sequence <= sequence {
                continue;
            }
            sequence = ev.sequence;
            if !principal.desktop {
                redact_event(&mut ev, host.is_device_read_only(&principal));
            }
            if ctrl_tx
                .send(WsMessage::Text(
                    json!({"type":"event","event":ev}).to_string().into(),
                ))
                .await
                .is_err()
            {
                return;
            }
        }
        let current_seq = lock(&host.state).sequence.max(sequence);
        if ctrl_tx
            .send(WsMessage::Text(
                json!({
                    "type": "replay_ready",
                    "protocolVersion": 1,
                    "serverId": host.id,
                    "sequence": current_seq,
                })
                .to_string()
                .into(),
            ))
            .await
            .is_err()
        {
            return;
        }
    } else {
        let snapshot = host.snapshot_for(&principal);
        sequence = snapshot["sequence"].as_u64().unwrap_or(0);
        if ctrl_tx
            .send(WsMessage::Text(
                json!({"type":"snapshot","snapshot":snapshot})
                    .to_string()
                    .into(),
            ))
            .await
            .is_err()
        {
            return;
        }
    }

    let mut resync_pending = false;
    loop {
        tokio::select! {
            _=host.shutdown.notified()=>break,
            _=host.remote_disconnect.notified(), if !principal.desktop => break,
            message=receive.next()=>{
                match message{
                    Some(Ok(WsMessage::Text(raw)))=>{
                        let command=match serde_json::from_str::<Command>(&raw){
                            Ok(c)=>c,
                            Err(e)=>{
                                if ctrl_tx.try_send(WsMessage::Text(json!({"type":"protocol.error","error":e.to_string()}).to_string().into())).is_err() {
                                    break;
                                }
                                continue;
                            }
                        };
                        if !host.principal_active(&principal){break;}
                        if matches!(
                            command.operation.as_str(),
                            "session.open" | "runtime.subscribe" | "session.connect" | "session.prompt"
                        ) {
                            if let Some(id) = &command.session_id {
                                subscribed.insert(id.clone());
                            }
                        }
                        if command.operation=="runtime.unsubscribe"{
                            if let Some(id)=&command.session_id{subscribed.remove(id);}
                            if ctrl_tx.send(WsMessage::Text(json!({"type":"response","requestId":command.request_id,"ok":true,"data":{}}).to_string().into())).await.is_err() {
                                break;
                            }
                            continue;
                        }
                        let Ok(permit)=capacity.clone().try_acquire_owned()else{
                            let wire = HostError::RateLimited("并发请求过多".into()).to_wire();
                            if ctrl_tx.try_send(WsMessage::Text(json!({"type":"response","requestId":command.request_id,"ok":false,"error":wire.message,"errorCode":wire.code,"retryable":wire.retryable}).to_string().into())).is_err() {
                                break;
                            }
                            continue;
                        };
                        let host=host.clone();let principal=principal.clone();let replies=replies.clone();
                        tokio::spawn(async move{
                            let request_id=command.request_id.clone();
                            let result=host.dispatch(&principal,command).await;
                            let value=match result{
                                Ok(data)=>json!({"type":"response","requestId":request_id,"ok":true,"data":data}),
                                Err(error)=>{
                                    let wire = HostError::classify(error).to_wire();
                                    json!({"type":"response","requestId":request_id,"ok":false,"error":wire.message,"errorCode":wire.code,"retryable":wire.retryable})
                                }
                            };
                            let _=replies.send(value).await;
                            drop(permit);
                        });
                    },
                    Some(Ok(WsMessage::Close(_)))|None|Some(Err(_))=>break,
                    Some(Ok(WsMessage::Ping(bytes)))=>{let _ = ctrl_tx.try_send(WsMessage::Pong(bytes));},
                    _=>{}
                }
            },
            Some(reply)=response.recv()=>{
                if ctrl_tx.send(WsMessage::Text(reply.to_string().into())).await.is_err() {break;}
            },
            event=events.recv()=>{
                let (payload, priority) = match event{
                    Ok(mut event)=>{
                        if event.sequence<=sequence{continue;}
                        sequence=event.sequence;
                        if event.kind=="session.patch" && !event.session_id.as_ref().map(|id|subscribed.contains(id)).unwrap_or(false){
                            event.kind="session.summary".into();
                            event.payload=event.payload.get("summary").cloned().unwrap_or(Value::Null);
                        }
                        if !principal.desktop{
                            redact_event(&mut event, host.is_device_read_only(&principal));
                        }
                        let prio = is_priority_event(&event);
                        (json!({"type":"event","event":event}), prio)
                    },
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>{
                        let snapshot=host.snapshot_for(&principal);
                        sequence=snapshot["sequence"].as_u64().unwrap_or(0);
                        resync_pending = false;
                        (json!({"type":"resync","snapshot":snapshot}), true)
                    },
                    Err(_)=>break,
                };
                let target_tx = if priority { &ctrl_tx } else { &bulk_tx };
                match target_tx.try_send(WsMessage::Text(payload.to_string().into())) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => {
                        if !resync_pending {
                            resync_pending = true;
                            let _ = ctrl_tx.try_send(WsMessage::Text(
                                json!({"type":"resync_required","sequence":sequence}).to_string().into()
                            ));
                        }
                    }
                    Err(mpsc::error::TrySendError::Closed(_)) => break,
                }
            },
            _=tick.tick()=>{
                if !host.principal_active(&principal){break;}
                if !principal.desktop && !host.remote_active(){break;}
                if resync_pending {
                    let snapshot = host.snapshot_for(&principal);
                    sequence = snapshot["sequence"].as_u64().unwrap_or(0);
                    if ctrl_tx.try_send(WsMessage::Text(json!({"type":"resync","snapshot":snapshot}).to_string().into())).is_ok() {
                        resync_pending = false;
                    }
                }
                let _ = ctrl_tx.try_send(WsMessage::Ping(Vec::new().into()));
            }
        }
    }
    drop(ctrl_tx);
    drop(bulk_tx);
    let _ = writer.await;
}

fn redact_event(event: &mut Event, device_read_only: bool) {
    match event.kind.as_str() {
        "session.patch" => {
            if let Some(view) = event.payload.get_mut("view").and_then(Value::as_object_mut) {
                view.remove("nativeSessionId");
                view.remove("nativeSessionPath");
                if device_read_only {
                    view.insert("readOnly".into(), Value::Bool(true));
                }
            }
            if device_read_only {
                if let Some(summary) = event
                    .payload
                    .get_mut("summary")
                    .and_then(Value::as_object_mut)
                {
                    summary.insert("readOnly".into(), Value::Bool(true));
                }
            }
        }
        "session.summary" => {
            if device_read_only {
                if let Some(summary) = event.payload.as_object_mut() {
                    summary.insert("readOnly".into(), Value::Bool(true));
                }
            }
        }
        "host.changed" => {
            if let Some(harnesses) = event
                .payload
                .get_mut("harnesses")
                .and_then(Value::as_array_mut)
            {
                for harness in harnesses {
                    if let Some(object) = harness.as_object_mut() {
                        object.remove("command");
                        object.remove("args");
                    }
                }
            }
            if device_read_only {
                if let Some(sessions) = event
                    .payload
                    .get_mut("sessions")
                    .and_then(Value::as_array_mut)
                {
                    for session in sessions {
                        if let Some(object) = session.as_object_mut() {
                            object.insert("readOnly".into(), Value::Bool(true));
                        }
                    }
                }
            }
        }
        "host.devices.changed" => {
            event.payload = json!({});
        }
        _ => {}
    }
}
