use super::{
    auth::{BIND_MODE_ALL, BIND_MODE_TAILSCALE},
    bridge::lock,
    coordinator::{Host, SESSION_COOKIE_NAME},
    error::HostError,
    protocol::*,
    tailscale::{self, TailscaleSelf},
};
use axum::{
    body::Bytes,
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        ConnectInfo, DefaultBodyLimit, Extension, Path as AxumPath, Query, Request, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, oneshot, Semaphore},
};
use tower_http::{compression::CompressionLayer, services::ServeDir};

const WS_OUTBOUND_CAPACITY: usize = 64;
const WS_REPLAY_BATCH_THRESHOLD: usize = 32;
const PTY_MAX_UNACKED_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListenerSource {
    Tailscale,
    Loopback,
    All,
}

pub struct RemoteListener {
    pub port: u16,
    pub bind_mode: String,
    pub tailscale_ip: Option<Ipv4Addr>,
    pub stops: Vec<oneshot::Sender<()>>,
}
fn token(headers: &HeaderMap) -> Option<String> {
    headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::to_string)
        .or_else(|| {
            headers
                .get("sec-websocket-protocol")
                .and_then(|h| h.to_str().ok())
                .and_then(|s| {
                    s.split(',')
                        .map(str::trim)
                        .find_map(|s| s.strip_prefix("codev-token.").map(str::to_string))
                })
        })
}
fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn is_https_request(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("https"))
        || headers
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("https://"))
}

fn build_session_cookie(host: &Host, principal_id: &str, secure: bool) -> String {
    let value = host.sign_session_cookie(principal_id);
    if secure {
        format!("{SESSION_COOKIE_NAME}={value}; HttpOnly; SameSite=Strict; Path=/; Secure")
    } else {
        format!("{SESSION_COOKIE_NAME}={value}; HttpOnly; SameSite=Strict; Path=/")
    }
}

fn attach_session_cookie(mut response: Response, host: &Host, principal_id: &str, headers: &HeaderMap) -> Response {
    let cookie = build_session_cookie(host, principal_id, is_https_request(headers));
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        response.headers_mut().append(header::SET_COOKIE, val);
    }
    response
}

#[allow(clippy::result_large_err)]
fn authorize(host: &Host, headers: &HeaderMap) -> Result<Principal, Response> {
    token(headers)
        .and_then(|t| host.authenticate(&t))
        .or_else(|| {
            cookie_value(headers, SESSION_COOKIE_NAME)
                .and_then(|c| host.verify_session_cookie(&c))
        })
        .ok_or_else(|| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"设备未授权或已被吊销"})),
            )
                .into_response()
        })
}
fn error_response(error: String) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response()
}
fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get("origin").and_then(|h| h.to_str().ok()) else {
        return true;
    };
    if origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin == "https://tauri.localhost"
    {
        return true;
    }
    let Some(host) = headers.get("host").and_then(|h| h.to_str().ok()) else {
        return false;
    };
    if origin == format!("http://{host}") || origin == format!("https://{host}") {
        return true;
    }
    #[cfg(debug_assertions)]
    if origin == "http://localhost:1420" || origin == "http://127.0.0.1:1420" {
        return true;
    }
    false
}
async fn static_cache_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let mut response = next.run(req).await;
    if response.status().is_success() && !response.headers().contains_key(header::CACHE_CONTROL) {
        if path.starts_with("/assets/") {
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        } else if path.ends_with(".html")
            || path == "/"
            || path == "/sw.js"
            || path == "/manifest.webmanifest"
        {
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
    }
    response
}

fn router(host: Arc<Host>, source: ListenerSource) -> Router {
    let static_files = Router::new()
        .fallback_service(ServeDir::new(&host.web_directory))
        .layer(middleware::from_fn(static_cache_headers))
        .layer(CompressionLayer::new());
    let control_routes = Router::new()
        .route("/", get(|| async { Redirect::temporary("/mobile.html") }))
        .route(
            "/v1/health",
            get(|| async { Json(json!({"ok":true,"protocolVersion":PROTOCOL_VERSION})) }),
        )
        .route("/v1/bootstrap", get(bootstrap))
        .route("/v1/auth/session", post(auth_session))
        .route("/v1/ws", get(socket))
        .route("/v1/pty/{id}/ws", get(pty_socket))
        .route("/v1/sessions", get(sessions))
        .route("/v1/workspaces", get(workspaces))
        .route("/v1/pair/options", get(pair_options))
        .route("/v1/pair/request", post(pair_request))
        .route("/v1/pair/claim", post(pair_claim))
        .route("/v1/tailscale/sso", post(tailscale_sso))
        .layer(DefaultBodyLimit::max(64 * 1024));

    // Plane C: large text, binary blob streaming, and file uploads have higher body caps.
    let data_routes = Router::new()
        .route("/v1/fs/blob", get(fs_blob))
        .route("/v1/fs/preview", get(fs_preview))
        .route("/v1/fs/text", get(fs_text_get).put(fs_text_put))
        .route("/v1/fs/upload", post(fs_upload))
        .layer(DefaultBodyLimit::max(crate::fs::MAX_UPLOAD_BYTES));

    let control_routes = if source == ListenerSource::Loopback {
        control_routes.merge(super::browser::routes())
    } else { control_routes };
    control_routes
        .merge(super::session_refs::routes())
        .merge(super::orchestration::routes())
        .merge(super::bot::routes())
        .merge(super::cron::routes())
        .merge(data_routes)
        .layer(Extension(source))
        .fallback_service(static_files)
        .with_state(host)
}

async fn auth_session(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let principal = match authorize(&host, &headers) {
        Ok(p) => p,
        Err(e) => return e,
    };
    let resp = Json(json!({
        "ok": true,
        "principalId": principal.id,
        "readOnly": host.is_device_read_only(&principal),
    }))
    .into_response();
    attach_session_cookie(resp, &host, &principal.id, &headers)
}
async fn bootstrap(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => Json(host.snapshot_for(&principal)).into_response(),
        // A revoked credential must not trigger automatic Tailscale re-enrollment.
        Err(_) if token(&headers).is_some_and(|t| {
            lock(&host.store).device_revoked(&super::auth::hash(&t))
        }) => StatusCode::FORBIDDEN.into_response(),
        Err(e) => e,
    }
}
async fn sessions(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => {
            Json(host.snapshot_for(&principal)["sessions"].clone()).into_response()
        }
        Err(e) => e,
    }
}
async fn workspaces(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => {
            Json(host.snapshot_for(&principal)["workspaces"].clone()).into_response()
        }
        Err(e) => e,
    }
}
fn extract_tailscale_serve_login(source: ListenerSource, headers: &HeaderMap) -> Option<&str> {
    if source != ListenerSource::Loopback {
        return None;
    }
    headers
        .get("tailscale-user-login")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn parse_forwarded_ip(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .and_then(|s| s.trim().parse::<IpAddr>().ok())
}

async fn pair_options(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(source): Extension<ListenerSource>,
    headers: HeaderMap,
) -> Response {
    let direct_ts = source != ListenerSource::Loopback && tailscale::is_tailscale_ip(peer.ip());
    let serve_ts = extract_tailscale_serve_login(source, &headers).is_some();
    let tailscale_sso_available = host.tailscale_sso_enabled() && (direct_ts || serve_ts);
    Json(json!({
        "tailscaleSsoAvailable": tailscale_sso_available,
        "allowCodeOnly": true,
    }))
    .into_response()
}
async fn tailscale_sso(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(source): Extension<ListenerSource>,
    headers: HeaderMap,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let serve_login = extract_tailscale_serve_login(source, &headers).map(str::to_string);
    if source == ListenerSource::Loopback && serve_login.is_none() {
        return error_response("请通过 Tailscale 地址访问以使用同账号直连".into());
    }
    if !host.tailscale_sso_enabled() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"桌面端未开启同账号 Tailscale 免配对接入"})),
        )
            .into_response();
    }
    let rate_key = if let Some(ip) = parse_forwarded_ip(&headers).filter(|_| source == ListenerSource::Loopback) {
        ip.to_string()
    } else {
        peer.ip().to_string()
    };
    if let Err(err) = lock(&host.auth).limit(&rate_key) {
        return error_response(err);
    }
    let peer_info = if let Some(login) = serve_login {
        let forwarded_ip = parse_forwarded_ip(&headers);
        let node_hint = headers
            .get("tailscale-node-name")
            .or_else(|| headers.get("tailscale-user-name"))
            .and_then(|v| v.to_str().ok());
        match tailscale::verify_same_account_login(&login, forwarded_ip, node_hint).await {
            Ok(info) => info,
            Err(err) => return error_response(err),
        }
    } else {
        match tailscale::verify_same_account_peer(peer.ip()).await {
            Ok(info) => info,
            Err(err) => return error_response(err),
        }
    };
    let device_name = tailscale::format_tailscale_device_name(&peer_info.node_name);
    match host.issue_or_rotate_tailscale_device_token(&device_name) {
        Ok((device_id, token)) => {
            let resp = Json(json!({
                "status": "approved",
                "deviceId": device_id,
                "deviceName": device_name,
                "token": token,
            }))
            .into_response();
            attach_session_cookie(resp, &host, &device_id, &headers)
        }
        Err(err) => error_response(err),
    }
}
async fn pair_request(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(params): Json<Value>,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match host.request_device(&peer.ip().to_string(), params) {
        Ok(v) => Json(v).into_response(),
        Err(e) => error_response(e),
    }
}
async fn pair_claim(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(params): Json<Value>,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match host.claim_device(&peer.ip().to_string(), params) {
        Ok(v) => {
            let device_id = v.get("deviceId").and_then(Value::as_str).map(str::to_string);
            let resp = Json(v).into_response();
            if let Some(id) = device_id {
                attach_session_cookie(resp, &host, &id, &headers)
            } else {
                resp
            }
        }
        Err(e) => error_response(e),
    }
}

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
struct WsQuery {
    #[serde(rename = "sinceSeq")]
    since_seq: Option<u64>,
    #[serde(rename = "serverId")]
    server_id: Option<String>,
}

async fn socket(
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

async fn ws_send(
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
    let server_matches = server_id
        .as_deref()
        .is_none_or(|id| id == host.id);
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
                .send(WsMessage::Text(json!({"type":"event","event":ev}).to_string().into()))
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

// ---------------------------------------------------------------------------
#[path = "pty_socket.rs"]
mod pty_stream;
use pty_stream::pty_socket;

// Plane C: HTTP Blob Streaming, Optimistic-Lock Text I/O, and File Upload
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct PathQuery {
    path: String,
    force: Option<bool>,
}

#[derive(Deserialize)]
struct UploadQuery {
    dir: String,
    name: String,
}

async fn fs_blob(
    State(host): State<Arc<Host>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let resolved = crate::workspace::resolve_path(&query.path, &crate::workspace::WorkspaceEnv::Local);
    let canonical = match host.workspace_registry.authorize_existing_or_parent(&resolved) {
        Ok(p) => p,
        Err(err) => return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response(),
    };
    let meta = match tokio::fs::metadata(&canonical).await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, Json(json!({"error":"文件不存在"}))).into_response(),
    };
    let mime = crate::fs::sniff_mime(&canonical);
    let size = meta.len();
    let mtime = crate::fs::mtime_millis(&meta);
    let etag = format!("\"{mtime}-{size}\"");
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == etag)
    {
        return StatusCode::NOT_MODIFIED.into_response();
    }

    // Parse optional single byte Range header (`bytes=start-end`)
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("bytes="))
        .and_then(|spec| {
            let (start_s, end_s) = spec.split_once('-')?;
            let start = start_s.parse::<u64>().ok()?;
            let end = if end_s.is_empty() {
                size.saturating_sub(1)
            } else {
                end_s.parse::<u64>().ok()?.min(size.saturating_sub(1))
            };
            (start <= end && start < size).then_some((start, end))
        });

    let (start, content_len) = match range {
        Some((s, e)) => (s, e - s + 1),
        None => (0, size),
    };
    let mut file = match tokio::fs::File::open(&canonical).await {
        Ok(f) => f,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error":"读取文件失败"})),
            )
                .into_response()
        }
    };
    if start > 0 {
        use tokio::io::AsyncSeekExt;
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error":"读取文件失败"})),
            )
                .into_response();
        }
    }
    const BLOB_CHUNK_BYTES: usize = 64 * 1024;
    let stream = futures_util::stream::try_unfold(
        (file, content_len),
        |(mut f, remaining)| async move {
            use tokio::io::AsyncReadExt;
            if remaining == 0 {
                return Ok::<_, std::io::Error>(None);
            }
            let to_read = (remaining as usize).min(BLOB_CHUNK_BYTES);
            let mut buf = vec![0u8; to_read];
            let n = f.read(&mut buf).await?;
            if n == 0 {
                return Ok(None);
            }
            buf.truncate(n);
            Ok(Some((axum::body::Bytes::from(buf), (f, remaining - n as u64))))
        },
    );

    let mut builder = axum::http::Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ETAG, etag)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, content_len.to_string())
        .header("X-Content-Type-Options", "nosniff");
    if mime.starts_with("text/html") || mime.starts_with("image/svg") {
        // Isolate raw HTML/SVG blobs rendered directly in browser to prevent XSS token theft.
        builder = builder.header(
            header::CONTENT_SECURITY_POLICY,
            "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
        );
    }
    if let Some((start, end)) = range {
        builder = builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    } else {
        builder = builder.status(StatusCode::OK);
    }
    builder
        .body(axum::body::Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[derive(Deserialize)]
struct PreviewQuery {
    path: String,
    offset: u64,
    line: u64,
}

async fn fs_preview(
    State(host): State<Arc<Host>>,
    Query(query): Query<PreviewQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let result = tokio::task::spawn_blocking(move || {
        let path = host.resolve_authorized_fs_path(&query.path)
            .map_err(|e| (StatusCode::FORBIDDEN, e))?;
        if !path.is_file() {
            return Err((StatusCode::NOT_FOUND, "文件不存在".to_owned()));
        }
        crate::fs::text_rows::read_text_line_previews_sync(&path, query.line, query.offset, 80, 0)
            .map_err(|e| (StatusCode::BAD_REQUEST, e))
    }).await;
    match result {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err((status, error))) => (status, Json(json!({"error": error}))).into_response(),
        Err(err) => error_response(err.to_string()),
    }
}

async fn fs_text_get(
    State(host): State<Arc<Host>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let resolved = crate::workspace::resolve_path(&query.path, &crate::workspace::WorkspaceEnv::Local);
    let canonical = match host.workspace_registry.authorize_existing_or_parent(&resolved) {
        Ok(p) => p,
        Err(err) => return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response(),
    };
    let force = query.force.unwrap_or(false);
    let fs = host.fs.clone();
    match tokio::task::spawn_blocking(move || fs.read_text(&canonical, force)).await {
        Ok(Ok(res)) => {
            let etag = format!("\"{}\"", res.etag);
            let mut resp = Json(res).into_response();
            if let Ok(val) = HeaderValue::from_str(&etag) {
                resp.headers_mut().insert(header::ETAG, val);
            }
            resp
        }
        Ok(Err(err)) => error_response(err),
        Err(err) => error_response(err.to_string()),
    }
}

async fn fs_text_put(
    State(host): State<Arc<Host>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let principal = match authorize(&host, &headers) {
        Ok(p) => p,
        Err(e) => return e,
    };
    if let Err(err) = host.require_device_write(&principal) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response();
    }
    let resolved = crate::workspace::resolve_path(&query.path, &crate::workspace::WorkspaceEnv::Local);
    let canonical = match host.workspace_registry.authorize_existing_or_parent(&resolved) {
        Ok(p) => p,
        Err(err) => return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response(),
    };
    let expected_etag = headers
        .get(header::IF_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let fs = host.fs.clone();
    let encoding = headers.get("x-codev-encoding").and_then(|v| v.to_str().ok()).map(str::to_owned);
    match tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body)
            .map_err(|e| crate::fs::WriteFileError::Io(e.to_string()))?;
        fs.write_text(&canonical, text, encoding.as_deref(), expected_etag.as_deref(), None)
    })
    .await
    {
        Ok(Ok(res)) => {
            let etag = format!("\"{}\"", res.etag);
            let mut resp = Json(res).into_response();
            if let Ok(val) = HeaderValue::from_str(&etag) {
                resp.headers_mut().insert(header::ETAG, val);
            }
            resp
        }
        Ok(Err(crate::fs::WriteFileError::Conflict(conflict))) => {
            (StatusCode::CONFLICT, Json(conflict)).into_response()
        }
        Ok(Err(crate::fs::WriteFileError::Io(err))) => error_response(err),
        Err(err) => error_response(err.to_string()),
    }
}

async fn fs_upload(
    State(host): State<Arc<Host>>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let principal = match authorize(&host, &headers) {
        Ok(p) => p,
        Err(e) => return e,
    };
    if let Err(err) = host.require_device_write(&principal) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response();
    }
    let name = query.name.trim();
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name == "."
        || name == ".."
    {
        return error_response("无效上传文件名".into());
    }
    let dir_resolved = crate::workspace::resolve_path(&query.dir, &crate::workspace::WorkspaceEnv::Local);
    let target = dir_resolved.join(name);
    let canonical = match host.workspace_registry.authorize_existing_or_parent(&target) {
        Ok(p) => p,
        Err(err) => return (StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response(),
    };
    let fs = host.fs.clone();
    let data = body.to_vec();
    match tokio::task::spawn_blocking(move || fs.write_file(&canonical, &data, None, None)).await {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(err)) => error_response(err.to_string()),
        Err(err) => error_response(err.to_string()),
    }
}

pub async fn start_local(host: Arc<Host>) -> Result<u16, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    host.references.set_port(port);
    tokio::spawn(async move {
        let cloned = host.clone();
        let result = axum::serve(
            listener,
            router(cloned, ListenerSource::Loopback)
                .into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move { host.shutdown.notified().await })
        .await;
        if let Err(e) = result {
            log::error!("agent host listener: {e}");
        }
    });
    Ok(port)
}
impl Host {
    pub async fn enable_remote(
        self: &Arc<Self>,
        port_override: Option<u16>,
        bind_mode_override: Option<&str>,
    ) -> Result<Value, String> {
        let mut cfg = self.remote_config();
        if let Some(p) = port_override {
            if p == 0 {
                return Err("请输入 1–65535 的端口".into());
            }
            cfg.port = p;
        }
        if let Some(mode) = bind_mode_override {
            if mode != BIND_MODE_TAILSCALE && mode != BIND_MODE_ALL {
                return Err("不支持的监听范围".into());
            }
            cfg.bind_mode = mode.to_string();
        }
        let port = cfg.port;
        if lock(&self.remote).is_some() {
            return Ok(self.remote_status_detailed().await);
        }

        let identity = tailscale::query_local_identity().await;
        let detected_ts = identity
            .as_ref()
            .and_then(|id| id.ip)
            .or_else(tailscale::detect_tailscale_ip);

        let mut bound: Vec<(TcpListener, ListenerSource)> = Vec::new();
        if cfg.bind_mode == BIND_MODE_TAILSCALE {
            let ts_ip = detected_ts.ok_or_else(|| {
                "未检测到在线的 Tailscale 网卡，请先登录 Tailscale 或将监听范围切换为“所有网络接口”"
                    .to_string()
            })?;
            let ts_listener = TcpListener::bind((ts_ip, port))
                .await
                .map_err(|e| format!("无法监听 Tailscale 地址 {ts_ip}:{port}：{e}"))?;
            bound.push((ts_listener, ListenerSource::Tailscale));
            let local_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
                .await
                .map_err(|e| format!("无法监听本机地址 127.0.0.1:{port}：{e}"))?;
            bound.push((local_listener, ListenerSource::Loopback));
        } else {
            let any_listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
                .await
                .map_err(|e| format!("无法监听手机连接端口：{e}"))?;
            bound.push((any_listener, ListenerSource::All));
        }

        self.save_remote_config(&cfg)?;

        let mut stops = Vec::with_capacity(bound.len());
        let mut tasks = Vec::with_capacity(bound.len());
        for (listener, source) in bound {
            let (stop_tx, stop_rx) = oneshot::channel();
            stops.push(stop_tx);
            tasks.push((listener, source, stop_rx));
        }

        let inserted = {
            let mut remote = lock(&self.remote);
            if remote.is_some() {
                false
            } else {
                *remote = Some(RemoteListener {
                    port,
                    bind_mode: cfg.bind_mode.clone(),
                    tailscale_ip: detected_ts,
                    stops,
                });
                true
            }
        };
        if !inserted {
            drop(tasks);
            return Ok(self.remote_status_detailed().await);
        }

        for (listener, source, mut stopped) in tasks {
            let host = self.clone();
            tokio::spawn(async move {
                let state = host.clone();
                let _ = axum::serve(
                    listener,
                    router(state, source).into_make_service_with_connect_info::<SocketAddr>(),
                )
                .with_graceful_shutdown(async move {
                    tokio::select! {_=host.shutdown.notified()=>{},_=&mut stopped=>{}}
                })
                .await;
            });
        }
        self.remote_enabled
            .store(true, std::sync::atomic::Ordering::Release);
        Ok(self.remote_status_with(identity.as_ref()))
    }
    pub fn disable_remote(&self) {
        self.remote_enabled
            .store(false, std::sync::atomic::Ordering::Release);
        if let Some(listener) = lock(&self.remote).take() {
            for stop in listener.stops {
                let _ = stop.send(());
            }
        }
        let mut auth = lock(&self.auth);
        auth.challenge = None;
        auth.pending.clear();
    }
    pub async fn remote_status_detailed(&self) -> Value {
        let identity = tailscale::query_local_identity().await;
        self.remote_status_with(identity.as_ref())
    }
    pub fn remote_status(&self) -> Value {
        self.remote_status_with(None)
    }
    fn remote_status_with(&self, identity: Option<&TailscaleSelf>) -> Value {
        let cfg = self.remote_config();
        let tailscale_ip = identity
            .and_then(|id| id.ip)
            .or_else(tailscale::detect_tailscale_ip);
        let tailscale_ip_str = tailscale_ip.map(|ip| ip.to_string());
        let tailscale_dns_name = identity.and_then(|id| id.dns_name.clone());
        let https_url = tailscale_dns_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|d| format!("https://{d}"));
        if let Some(listener) = lock(&self.remote).as_ref() {
            let port = listener.port;
            let bind_mode = listener.bind_mode.clone();
            let active_ts_ip = tailscale_ip.or(listener.tailscale_ip);
            let mut addresses: Vec<String> = Vec::new();
            if let Some(v4) = active_ts_ip {
                addresses.push(format!("http://{v4}:{port}"));
            }
            if bind_mode == BIND_MODE_ALL {
                // Discover the route's LAN address without opening an outbound connection.
                if let Ok(socket) = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) {
                    if socket.connect("192.0.2.1:80").is_ok() {
                        if let Ok(addr) = socket.local_addr() {
                            let ip = addr.ip();
                            if !ip.is_loopback()
                                && ip != IpAddr::V4(Ipv4Addr::UNSPECIFIED)
                                && !is_proxy_tun_ip(ip)
                            {
                                let lan_url = format!("http://{ip}:{port}");
                                if !addresses.contains(&lan_url) {
                                    addresses.push(lan_url);
                                }
                            }
                        }
                    }
                }
            }
            addresses.push(format!("http://127.0.0.1:{port}"));
            json!({
                "enabled": true,
                "port": port,
                "configuredPort": cfg.port,
                "bindMode": bind_mode,
                "autoStart": cfg.auto_start,
                "tailscaleSso": cfg.tailscale_sso,
                "addresses": addresses,
                "tailscaleIp": active_ts_ip.map(|ip| ip.to_string()),
                "tailscaleDnsName": tailscale_dns_name,
                "httpsUrl": https_url,
            })
        } else {
            json!({
                "enabled": false,
                "configuredPort": cfg.port,
                "bindMode": cfg.bind_mode,
                "autoStart": cfg.auto_start,
                "tailscaleSso": cfg.tailscale_sso,
                "tailscaleIp": tailscale_ip_str,
                "tailscaleDnsName": tailscale_dns_name,
                "httpsUrl": https_url,
            })
        }
    }
}

fn is_proxy_tun_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            octets[0] == 198 && (octets[1] == 18 || octets[1] == 19)
        }
        IpAddr::V6(_) => false,
    }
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
                if let Some(summary) = event.payload.get_mut("summary").and_then(Value::as_object_mut) {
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
            if let Some(harnesses) = event.payload.get_mut("harnesses").and_then(Value::as_array_mut) {
                for harness in harnesses {
                    if let Some(object) = harness.as_object_mut() {
                        object.remove("command");
                        object.remove("args");
                    }
                }
            }
            if device_read_only {
                if let Some(sessions) = event.payload.get_mut("sessions").and_then(Value::as_array_mut) {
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

pub fn find_web_directory() -> PathBuf {
    if let Some(directory) = std::env::var_os("CODEV_WEB_DIR") {
        return PathBuf::from(directory);
    }
    #[cfg(debug_assertions)]
    {
        let workspace_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist");
        if workspace_dist.join("mobile.html").is_file() {
            return workspace_dist;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            for path in [
                parent.join("web"),
                parent.join("resources/web"),
                parent.join("../Resources/web"),
            ] {
                if path.join("mobile.html").is_file() {
                    return path;
                }
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist")
}

pub async fn run_standalone() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let mut port = 3080u16;
    let mut bind = Ipv4Addr::LOCALHOST.to_string();
    let mut workspaces = vec![];
    let mut directory = std::env::var_os("CODEV_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::data_local_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("codev-agent-host")
        });
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => {
                port = args
                    .next()
                    .ok_or("缺少端口")?
                    .parse()
                    .map_err(|_| "端口无效")?
            }
            "--host" => bind = args.next().ok_or("缺少绑定地址")?,
            "--workspace" => workspaces.push(args.next().ok_or("缺少工作区路径")?),
            "--data-dir" => directory = PathBuf::from(args.next().ok_or("缺少数据目录")?),
            "--help" | "-h" => {
                println!("codev-server [--host 127.0.0.1] [--port 3080] [--workspace PATH] [--data-dir PATH]\nCODEV_WEB_DIR 指定包含 mobile.html 的前端产物目录");
                return Ok(());
            }
            _ => return Err(format!("未知参数：{arg}")),
        }
    }
    let host = Host::open(directory, find_web_directory())?;
    host.remote_enabled
        .store(true, std::sync::atomic::Ordering::Release);
    host.start_background();
    for path in workspaces {
        host.workspace(&path)?;
    }
    if let Err(error) = host.refresh_native_history().await {
        log::warn!("原生会话刷新失败：{error}");
    }
    let listener = TcpListener::bind(format!("{bind}:{port}"))
        .await
        .map_err(|e| e.to_string())?;
    println!(
        "Codev Agent Host: http://{bind}:{port}\nAccess token: {}\n关闭终端前请先停止运行任务。",
        host.desktop_token
    );
    let cloned = host.clone();
    let stopping = host.clone();
    let source = if bind == "127.0.0.1" || bind == "localhost" {
        ListenerSource::Loopback
    } else {
        ListenerSource::All
    };
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    if addr.ip().is_unspecified() || addr.ip() == Ipv4Addr::LOCALHOST {
        host.references.set_port(addr.port());
    } else {
        super::session_refs::bind_local(host.clone()).await?;
    }
    let result = axum::serve(
        listener,
        router(cloned, source).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        let _ = tokio::signal::ctrl_c().await;
        stopping.close_all();
    })
    .await;
    host.close_all();
    result.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_host::{auth::RemoteConfig, Host};
    use axum::{
        body::to_bytes,
        extract::{ConnectInfo, Extension, State},
        http::{HeaderMap, HeaderValue, StatusCode},
    };
    use serde_json::Value;
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
    use tempfile::TempDir;

    #[test]
    fn same_origin_checks_tauri_and_host_headers() {
        let mut headers = HeaderMap::new();
        assert!(same_origin(&headers));

        headers.insert("origin", HeaderValue::from_static("tauri://localhost"));
        assert!(same_origin(&headers));

        headers.insert("origin", HeaderValue::from_static("https://evil.example"));
        headers.insert("host", HeaderValue::from_static("192.168.1.10:3080"));
        assert!(!same_origin(&headers));

        headers.insert("origin", HeaderValue::from_static("http://192.168.1.10:3080"));
        assert!(same_origin(&headers));
    }

    #[tokio::test]
    async fn bootstrap_distinguishes_stale_and_revoked_credentials() {
        let dir = TempDir::new().unwrap();
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
        let (id, token) = host.issue_device_token("test").unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_static("Bearer stale"));
        let response = bootstrap(State(host.clone()), headers.clone()).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        lock(&host.store).revoke_device(&id).unwrap();
        headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
        let response = bootstrap(State(host), headers).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn pair_options_and_tailscale_sso_enforce_source_and_config_gates() {
        let dir = TempDir::new().unwrap();
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).unwrap();
        host.save_remote_config(&RemoteConfig {
            auto_start: false,
            port: 7331,
            bind_mode: "tailscale".into(),
            tailscale_sso: true,
        })
        .unwrap();

        let ts_peer = ConnectInfo(SocketAddr::V4(SocketAddrV4::new(
            Ipv4Addr::new(100, 64, 0, 20),
            44123,
        )));
        let lan_peer = ConnectInfo(SocketAddr::V4(SocketAddrV4::new(
            Ipv4Addr::new(192, 168, 1, 20),
            44123,
        )));

        // Loopback listener never advertises Tailscale SSO even for 100.x peer.
        let resp = pair_options(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Loopback),
            HeaderMap::new(),
        )
        .await;
        let body = to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tailscaleSsoAvailable"], false);
        assert_eq!(json["allowCodeOnly"], true);

        // Non-Tailscale LAN peer does not get Tailscale SSO.
        let resp = pair_options(
            State(host.clone()),
            lan_peer,
            Extension(ListenerSource::All),
            HeaderMap::new(),
        )
        .await;
        let body = to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tailscaleSsoAvailable"], false);

        // Tailscale listener + Tailscale peer + enabled flag => advertised.
        let resp = pair_options(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Tailscale),
            HeaderMap::new(),
        )
        .await;
        let body = to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tailscaleSsoAvailable"], true);

        // Cross-origin request to /v1/tailscale/sso is forbidden.
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert("origin", HeaderValue::from_static("https://evil.example"));
        bad_headers.insert("host", HeaderValue::from_static("100.64.0.10:7331"));
        let resp = tailscale_sso(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Tailscale),
            bad_headers,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Loopback listener rejects /v1/tailscale/sso.
        let resp = tailscale_sso(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Loopback),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Disabled tailscale_sso returns 403 Forbidden.
        host.save_remote_config(&RemoteConfig {
            tailscale_sso: false,
            ..RemoteConfig::default()
        })
        .unwrap();
        let resp = tailscale_sso(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Tailscale),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn plane_c_cookie_auth_blob_streaming_text_optimistic_lock_and_kill_switch() {
        use axum::body::to_bytes;
        use axum::http::HeaderValue;
        use tempfile::TempDir;

        let dir = TempDir::new().unwrap();
        let ws_dir = dir.path().join("workspace");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let file = ws_dir.join("hello.txt");
        std::fs::write(&file, "initial content").unwrap();
        let secret_file = outside.join("secret.txt");
        std::fs::write(&secret_file, "nope").unwrap();

        let host = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
        host.workspace(&ws_dir.to_string_lossy()).unwrap();
        let issued = host.create_device_token("TestLaptop").unwrap();
        let device_token = issued["token"].as_str().unwrap().to_string();

        // 1. Exchange Bearer token for HttpOnly SameSite=Strict session cookie
        let mut auth_headers = HeaderMap::new();
        auth_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {device_token}")).unwrap(),
        );
        let resp = auth_session(State(host.clone()), auth_headers).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let set_cookie = resp
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Strict"));
        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

        let mut cookie_headers = HeaderMap::new();
        cookie_headers.insert(header::COOKIE, HeaderValue::from_str(&cookie_pair).unwrap());

        let preview = |path: &std::path::Path, headers| fs_preview(
            State(host.clone()),
            Query(PreviewQuery { path: path.to_string_lossy().into_owned(), line: 0, offset: 0 }),
            headers,
        );
        assert_eq!(preview(&file, HeaderMap::new()).await.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(preview(&secret_file, cookie_headers.clone()).await.status(), StatusCode::FORBIDDEN);
        let page = preview(&file, cookie_headers.clone()).await;
        assert_eq!(page.status(), StatusCode::OK);
        let body = to_bytes(page.into_body(), 4096).await.unwrap();
        let page: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(page["lines"][0]["preview"], "initial content");
        assert_eq!(page["hasMore"], false);

        // 2. GET /v1/fs/blob authenticates via Cookie and supports Range requests
        let mut range_headers = cookie_headers.clone();
        range_headers.insert(header::RANGE, HeaderValue::from_static("bytes=0-6"));
        let blob_resp = fs_blob(
            State(host.clone()),
            Query(PathQuery {
                path: file.to_string_lossy().into_owned(),
                force: None,
            }),
            range_headers,
        )
        .await;
        assert_eq!(blob_resp.status(), StatusCode::PARTIAL_CONTENT);
        let chunk = to_bytes(blob_resp.into_body(), 1024).await.unwrap();
        assert_eq!(&chunk[..], b"initial");

        // 3. Outside workspace path is forbidden (403)
        let outside_resp = fs_blob(
            State(host.clone()),
            Query(PathQuery {
                path: secret_file.to_string_lossy().into_owned(),
                force: None,
            }),
            cookie_headers.clone(),
        )
        .await;
        assert_eq!(outside_resp.status(), StatusCode::FORBIDDEN);

        // 4. GET /v1/fs/text returns ETag; PUT /v1/fs/text enforces If-Match optimistic lock (409 on stale)
        let get_resp = fs_text_get(
            State(host.clone()),
            Query(PathQuery {
                path: file.to_string_lossy().into_owned(),
                force: None,
            }),
            cookie_headers.clone(),
        )
        .await;
        assert_eq!(get_resp.status(), StatusCode::OK);
        let etag1 = get_resp
            .headers()
            .get(header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();

        let mut put_ok_headers = cookie_headers.clone();
        put_ok_headers.insert(header::IF_MATCH, HeaderValue::from_str(&etag1).unwrap());
        let put_ok = fs_text_put(
            State(host.clone()),
            Query(PathQuery {
                path: file.to_string_lossy().into_owned(),
                force: None,
            }),
            put_ok_headers,
            Bytes::from_static(b"updated content"),
        )
        .await;
        assert_eq!(put_ok.status(), StatusCode::OK);

        // Reusing stale etag1 must fail with 409 Conflict
        let mut put_stale_headers = cookie_headers.clone();
        put_stale_headers.insert(header::IF_MATCH, HeaderValue::from_str(&etag1).unwrap());
        let put_stale = fs_text_put(
            State(host.clone()),
            Query(PathQuery {
                path: file.to_string_lossy().into_owned(),
                force: None,
            }),
            put_stale_headers,
            Bytes::from_static(b"clobber attempt"),
        )
        .await;
        assert_eq!(put_stale.status(), StatusCode::CONFLICT);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "updated content");

        // 5. Kill-switch rotates cookie secret so existing session cookie immediately yields 401
        host.disconnect_all_remote_sessions();
        let after_kill = fs_text_get(
            State(host.clone()),
            Query(PathQuery {
                path: file.to_string_lossy().into_owned(),
                force: None,
            }),
            cookie_headers,
        )
        .await;
        assert_eq!(after_kill.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn host_event_replay_window_serves_incremental_deltas_and_falls_back_when_exceeded() {
        use tempfile::TempDir;

        let dir = TempDir::new().unwrap();
        let host = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
        for i in 1..=10 {
            host.emit_event("test.ping", json!({ "n": i }));
        }
        let delta = host.replay_events_since(6, WS_REPLAY_BATCH_THRESHOLD).unwrap();
        assert_eq!(delta.len(), 4);
        assert_eq!(delta.first().unwrap().sequence, 7);
        assert_eq!(delta.last().unwrap().sequence, 10);

        // Exceeding max_batch forces full snapshot resync (None)
        assert!(host.replay_events_since(2, 3).is_none());
    }

    #[tokio::test]
    async fn static_files_apply_compression_and_cache_headers() {
        use tempfile::TempDir;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;

        let dir = TempDir::new().unwrap();
        let web_dir = dir.path().join("web");
        let assets_dir = web_dir.join("assets");
        std::fs::create_dir_all(&assets_dir).unwrap();
        let js_body = "export const value = 'hello-codev-mobile-payload';\n".repeat(100);
        let html_body = "<!doctype html><html><head><title>Codev</title></head><body>".to_string()
            + &"<!-- padding -->".repeat(150)
            + "</body></html>";
        std::fs::write(assets_dir.join("mobile-test.js"), &js_body).unwrap();
        std::fs::write(web_dir.join("mobile.html"), &html_body).unwrap();

        let host = Host::open(dir.path().join("host"), web_dir).unwrap();
        let app = router(host, ListenerSource::Tailscale)
            .into_make_service_with_connect_info::<SocketAddr>();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        async fn raw_get(addr: SocketAddr, path: &str, accept_encoding: &str) -> (String, Vec<u8>) {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let req = format!(
                "GET {path} HTTP/1.1\r\nHost: {addr}\r\nAccept-Encoding: {accept_encoding}\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            stream.read_to_end(&mut buf).await.unwrap();
            let split = buf.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
            let headers = String::from_utf8_lossy(&buf[..split]).to_ascii_lowercase();
            let body = buf[split + 4..].to_vec();
            (headers, body)
        }

        let (js_gzip_headers, js_gzip_body) =
            raw_get(addr, "/assets/mobile-test.js", "gzip").await;
        assert!(js_gzip_headers.starts_with("http/1.1 200 ok"));
        assert!(js_gzip_headers.contains("content-encoding: gzip"));
        assert!(js_gzip_headers.contains("cache-control: public, max-age=31536000, immutable"));
        assert!(js_gzip_body.len() < js_body.len());

        let (js_br_headers, js_br_body) = raw_get(addr, "/assets/mobile-test.js", "br").await;
        assert!(js_br_headers.starts_with("http/1.1 200 ok"));
        assert!(js_br_headers.contains("content-encoding: br"));
        assert!(js_br_body.len() < js_body.len());

        let (html_gzip_headers, html_gzip_body) = raw_get(addr, "/mobile.html", "gzip").await;
        assert!(html_gzip_headers.starts_with("http/1.1 200 ok"));
        assert!(html_gzip_headers.contains("content-encoding: gzip"));
        assert!(html_gzip_headers.contains("cache-control: no-cache"));
        assert!(html_gzip_body.len() < html_body.len());

        server.abort();
    }
}
