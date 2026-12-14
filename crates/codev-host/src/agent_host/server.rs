use super::{
    auth::{BIND_MODE_ALL, BIND_MODE_TAILSCALE},
    bridge::lock,
    coordinator::Host,
    error::HostError,
    protocol::*,
    tailscale::{self, TailscaleSelf},
};
use axum::{
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        ConnectInfo, Extension, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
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
use tower_http::services::ServeDir;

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
#[allow(clippy::result_large_err)]
fn authorize(host: &Host, headers: &HeaderMap) -> Result<Principal, Response> {
    token(headers)
        .and_then(|t| host.authenticate(&t))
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
fn router(host: Arc<Host>, source: ListenerSource) -> Router {
    let static_files = ServeDir::new(&host.web_directory);
    Router::new()
        .route("/", get(|| async { Redirect::temporary("/mobile.html") }))
        .route(
            "/v1/health",
            get(|| async { Json(json!({"ok":true,"protocolVersion":PROTOCOL_VERSION})) }),
        )
        .route("/v1/bootstrap", get(bootstrap))
        .route("/v1/ws", get(socket))
        .route("/v1/sessions", get(sessions))
        .route("/v1/workspaces", get(workspaces))
        .route("/v1/pair/options", get(pair_options))
        .route("/v1/pair/request", post(pair_request))
        .route("/v1/pair/claim", post(pair_claim))
        .route("/v1/tailscale/sso", post(tailscale_sso))
        .layer(Extension(source))
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024))
        .fallback_service(static_files)
        .with_state(host)
}
async fn bootstrap(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => Json(host.snapshot_for(&principal)).into_response(),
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
async fn pair_options(
    State(host): State<Arc<Host>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Extension(source): Extension<ListenerSource>,
) -> Response {
    let tailscale_sso_available = source != ListenerSource::Loopback
        && host.tailscale_sso_enabled()
        && tailscale::is_tailscale_ip(peer.ip());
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
    if source == ListenerSource::Loopback {
        return error_response("请通过 Tailscale 地址访问以使用同账号直连".into());
    }
    if !host.tailscale_sso_enabled() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"桌面端未开启同账号 Tailscale 免配对接入"})),
        )
            .into_response();
    }
    if let Err(err) = lock(&host.auth).limit(&peer.ip().to_string()) {
        return error_response(err);
    }
    let peer_info = match tailscale::verify_same_account_peer(peer.ip()).await {
        Ok(info) => info,
        Err(err) => return error_response(err),
    };
    let device_name = tailscale::format_tailscale_device_name(&peer_info.node_name);
    match host.issue_device_token(&device_name) {
        Ok((device_id, token)) => Json(json!({
            "status": "approved",
            "deviceId": device_id,
            "deviceName": device_name,
            "token": token,
        }))
        .into_response(),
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
        Ok(v) => Json(v).into_response(),
        Err(e) => error_response(e),
    }
}
async fn socket(
    State(host): State<Arc<Host>>,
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
    ws.protocols(["codev-events"])
        .max_message_size(MAX_FRAME_BYTES)
        .max_frame_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| connection(host, principal, socket))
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

async fn connection(host: Arc<Host>, principal: Principal, socket: WebSocket) {
    let (mut send, mut receive) = socket.split();
    let mut events = host.events.subscribe();
    let (replies, mut response) = mpsc::channel::<Value>(32);
    let capacity = Arc::new(Semaphore::new(24));
    let mut subscribed = HashSet::<String>::new();
    let mut tick = tokio::time::interval(Duration::from_secs(15));
    let snapshot = host.snapshot_for(&principal);
    let mut sequence = snapshot["sequence"].as_u64().unwrap_or(0);
    if !ws_send(
        &mut send,
        WsMessage::Text(
            json!({"type":"snapshot","snapshot":snapshot})
                .to_string()
                .into(),
        ),
    )
    .await
    {
        return;
    }
    loop {
        tokio::select! {
            _=host.shutdown.notified()=>break,
            message=receive.next()=>{
                match message{
                    Some(Ok(WsMessage::Text(raw)))=>{
                        let command=match serde_json::from_str::<Command>(&raw){
                            Ok(c)=>c,
                            Err(e)=>{
                                if !ws_send(&mut send, WsMessage::Text(json!({"type":"protocol.error","error":e.to_string()}).to_string().into())).await {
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
                            if !ws_send(&mut send, WsMessage::Text(json!({"type":"response","requestId":command.request_id,"ok":true,"data":{}}).to_string().into())).await {
                                break;
                            }
                            continue;
                        }
                        let Ok(permit)=capacity.clone().try_acquire_owned()else{
                            let wire = HostError::RateLimited("并发请求过多".into()).to_wire();
                            if !ws_send(&mut send, WsMessage::Text(json!({"type":"response","requestId":command.request_id,"ok":false,"error":wire.message,"errorCode":wire.code,"retryable":wire.retryable}).to_string().into())).await {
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
                    Some(Ok(WsMessage::Ping(bytes)))=>{if !ws_send(&mut send, WsMessage::Pong(bytes)).await {break;}},
                    _=>{}
                }
            },
            Some(reply)=response.recv()=>{if !ws_send(&mut send, WsMessage::Text(reply.to_string().into())).await {break;}},
            event=events.recv()=>{
                let event=match event{
                    Ok(mut event)=>{if event.sequence<=sequence{continue;}sequence=event.sequence;
                        if event.kind=="session.patch" && !event.session_id.as_ref().map(|id|subscribed.contains(id)).unwrap_or(false){event.kind="session.summary".into();event.payload=event.payload.get("summary").cloned().unwrap_or(Value::Null);}
                        if !principal.desktop{redact_event(&mut event, host.is_device_read_only(&principal));}
                        json!({"type":"event","event":event})
                    },
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>{let snapshot=host.snapshot_for(&principal);sequence=snapshot["sequence"].as_u64().unwrap_or(0);json!({"type":"resync","snapshot":snapshot})},
                    Err(_)=>break,
                };
                if !ws_send(&mut send, WsMessage::Text(event.to_string().into())).await {break;}
            },
            _=tick.tick()=>{
                if !host.principal_active(&principal){break;}
                if !principal.desktop && !host.remote_active(){break;}
                if !ws_send(&mut send, WsMessage::Ping(Vec::new().into())).await {break;}
            }
        }
    }
    let _ = send.close().await;
}

pub async fn start_local(host: Arc<Host>) -> Result<u16, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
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
                "encrypted": bind_mode == BIND_MODE_TAILSCALE && active_ts_ip.is_some(),
                "tailscaleIp": active_ts_ip.map(|ip| ip.to_string()),
            })
        } else {
            json!({
                "enabled": false,
                "configuredPort": cfg.port,
                "bindMode": cfg.bind_mode,
                "autoStart": cfg.auto_start,
                "tailscaleSso": cfg.tailscale_sso,
                "tailscaleIp": tailscale_ip_str,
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
    use super::{pair_options, same_origin, tailscale_sso, ListenerSource};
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
        )
        .await;
        let body = to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tailscaleSsoAvailable"], false);
        assert_eq!(json["allowCodeOnly"], true);

        // Non-Tailscale LAN peer does not get Tailscale SSO.
        let resp = pair_options(State(host.clone()), lan_peer, Extension(ListenerSource::All)).await;
        let body = to_bytes(resp.into_body(), 4096).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["tailscaleSsoAvailable"], false);

        // Tailscale listener + Tailscale peer + enabled flag => advertised.
        let resp = pair_options(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Tailscale),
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
        host.save_remote_config(&RemoteConfig::default()).unwrap();
        let resp = tailscale_sso(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Tailscale),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }
}
