use super::{
    auth_http::{authorize, same_origin},
    ws_control::ws_send,
};
use crate::agent_host::{
    coordinator::Host,
    protocol::{Principal, MAX_FRAME_BYTES},
};
use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        Path as AxumPath, Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

pub(super) const PTY_MAX_UNACKED_BYTES: usize = 1024 * 1024;
// Plane B: Binary PTY WebSocket `/v1/pty/{id}/ws?cursor=<u64>`
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub(super) struct PtyWsQuery {
    cursor: Option<u64>,
}

pub(super) async fn pty_socket(
    State(host): State<Arc<Host>>,
    AxumPath(id): AxumPath<u32>,
    Query(query): Query<PtyWsQuery>,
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
    let Some(session) = host.pty.attach(id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"终端会话不存在"})),
        )
            .into_response();
    };
    let cursor = query.cursor.unwrap_or(0);
    ws.protocols(["codev-pty"])
        .max_message_size(MAX_FRAME_BYTES)
        .max_frame_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| pty_connection(host, principal, session, cursor, socket))
}

fn encode_pty_binary_frame(end_seq: u64, bytes: &[u8]) -> WsMessage {
    let mut frame = Vec::with_capacity(8 + bytes.len());
    frame.extend_from_slice(&end_seq.to_be_bytes());
    frame.extend_from_slice(bytes);
    WsMessage::Binary(frame.into())
}

async fn pty_connection(
    host: Arc<Host>,
    principal: Principal,
    view: crate::pty::RemoteView,
    cursor: u64,
    socket: WebSocket,
) {
    use crate::pty::PtyOutputEvent;
    let session = &view.session;
    let client = view.client.as_str();
    let (mut send, mut receive) = socket.split();
    let mut cursor = cursor.min(crate::util::lock_or_recover(&session.ring).end_seq());
    let mut acked = cursor;
    let mut exit = session.exit_code.clone();
    let mut tick = tokio::time::interval(Duration::from_secs(15));
    'stream: loop {
        let (snapshot, end, truncated, mut rx) = session.replay_and_subscribe(cursor);
        if truncated {
            acked = end - snapshot.len() as u64;
            if !ws_send(
                &mut send,
                WsMessage::Text(json!({"type":"lagged","resetSeq":acked}).to_string().into()),
            )
            .await
            {
                break;
            }
        }
        if !snapshot.is_empty()
            && !ws_send(&mut send, encode_pty_binary_frame(end, &snapshot)).await
        {
            break;
        }
        cursor = end;
        let finished = *exit.borrow_and_update();
        if let Some(code) = finished {
            let (tail, end, cut) = crate::util::lock_or_recover(&session.ring).replay_from(cursor);
            if cut {
                continue;
            }
            if !tail.is_empty() && !ws_send(&mut send, encode_pty_binary_frame(end, &tail)).await {
                break;
            }
            let _ = ws_send(
                &mut send,
                WsMessage::Text(json!({"type":"exit","code":code}).to_string().into()),
            )
            .await;
            break;
        }
        let mut control = true;
        let mut paused = false;
        loop {
            if control {
                let info = session.info();
                let frame = json!({"type":"control","owns":info.active_controller.as_deref()==Some(client),"cols":info.cols,"rows":info.rows});
                if !ws_send(&mut send, WsMessage::Text(frame.to_string().into())).await {
                    break 'stream;
                }
                control = false;
            }
            if cursor.saturating_sub(acked) >= PTY_MAX_UNACKED_BYTES as u64 {
                paused = true;
            }
            tokio::select! {
                _ = host.shutdown.notified() => break 'stream,
                _ = host.remote_disconnect.notified(), if !principal.desktop => break 'stream,
                msg = receive.next() => match msg {
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        if host.require_device_write(&principal).is_ok() {
                            let s=session.clone();
                            let _=tokio::task::spawn_blocking(move || s.write_input(&bytes)).await;
                        }
                    }
                    Some(Ok(WsMessage::Text(raw))) => {
                        let Ok(val)=serde_json::from_str::<Value>(&raw) else {continue};
                        match val["type"].as_str() {
                            Some("resize") if host.require_device_write(&principal).is_ok() => {
                                let (Some(c),Some(r))=(val["cols"].as_u64(),val["rows"].as_u64()) else {continue};
                                let force=val["force"].as_bool().unwrap_or(false);
                                let s=session.clone();
                                let id=client.to_owned();
                                let result = tokio::task::spawn_blocking(move || {
                                    s.resize(c.min(1000) as u16, r.min(500) as u16, &id, force)
                                }).await;
                                if !matches!(result, Ok(Ok(true))) { control = true; }
                            }
                            Some("ack") => {
                                if let Some(seq)=val["seq"].as_u64(){acked=acked.max(seq.min(cursor));}
                                if paused && cursor.saturating_sub(acked)<(PTY_MAX_UNACKED_BYTES/2) as u64 {continue 'stream;}
                            }
                            _=>{}
                        }
                    }
                    Some(Ok(WsMessage::Ping(bytes))) => {
                        if !ws_send(&mut send, WsMessage::Pong(bytes)).await {break 'stream;}
                    }
                    Some(Ok(WsMessage::Close(_))) | None | Some(Err(_)) => break 'stream,
                    _=>{}
                },
                // Pausing output must not pause termination. Replay the bounded tail
                // before exit even when the viewer sends no more acknowledgements.
                changed = exit.changed(), if paused => {
                    if changed.is_err() { break 'stream; }
                    continue 'stream;
                }
                ev = rx.recv(), if !paused => match ev {
                    Ok(PtyOutputEvent::Data { end_seq,bytes }) => {
                        if end_seq<=cursor {continue;}
                        if !ws_send(&mut send,encode_pty_binary_frame(end_seq,&bytes)).await {break 'stream;}
                        cursor=end_seq;
                    }
                    Ok(PtyOutputEvent::Control) => control=true,
                    Ok(PtyOutputEvent::Exit{code})=>{
                        let _=ws_send(&mut send,WsMessage::Text(json!({"type":"exit","code":code}).to_string().into())).await;
                        break 'stream;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>continue 'stream,
                    Err(_)=>break 'stream,
                },
                _ = tick.tick() => {
                    if !host.principal_active(&principal) || (!principal.desktop && !host.remote_active()) {break 'stream;}
                    if !ws_send(&mut send,WsMessage::Ping(Vec::new().into())).await {break 'stream;}
                }
            }
        }
    }
    let _ = send.close().await;
}

#[cfg(test)]
#[path = "pty_socket_tests.rs"]
mod tests;
