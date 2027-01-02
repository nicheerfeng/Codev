mod auth_http;
mod fs_http;
#[path = "../pty_socket.rs"]
mod pty_stream;
mod ws_control;

use super::{
    auth::{BIND_MODE_ALL, BIND_MODE_TAILSCALE},
    bridge::lock,
    coordinator::Host,
    protocol::PROTOCOL_VERSION,
    tailscale::{self, TailscaleSelf},
};
use auth_http::{
    auth_session, bootstrap, pair_claim, pair_options, pair_request, sessions,
    static_cache_headers, tailscale_sso, workspaces,
};
use axum::{
    extract::DefaultBodyLimit,
    middleware,
    response::Redirect,
    routing::{get, post},
    Extension, Json, Router,
};
use fs_http::{fs_blob, fs_preview, fs_text_get, fs_text_put, fs_upload};
use pty_stream::pty_socket;
use serde_json::{json, Value};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};
use tokio::{net::TcpListener, sync::oneshot};
use tower_http::{compression::CompressionLayer, services::ServeDir};
use ws_control::socket;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ListenerSource {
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
    } else {
        control_routes
    };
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
    use auth_http::same_origin;
    use axum::{
        body::Bytes,
        body::to_bytes,
        extract::{ConnectInfo, Extension, Query, State},
        http::{header, HeaderMap, HeaderValue, StatusCode},
    };
    use fs_http::{PathQuery, PreviewQuery};
    use serde_json::Value;
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
    use tempfile::TempDir;
    use ws_control::WS_REPLAY_BATCH_THRESHOLD;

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

        let resp = tailscale_sso(
            State(host.clone()),
            ts_peer,
            Extension(ListenerSource::Loopback),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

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

        let preview = |path: &std::path::Path, headers| {
            fs_preview(
                State(host.clone()),
                Query(PreviewQuery {
                    path: path.to_string_lossy().into_owned(),
                    line: 0,
                    offset: 0,
                }),
                headers,
            )
        };
        assert_eq!(
            preview(&file, HeaderMap::new()).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            preview(&secret_file, cookie_headers.clone()).await.status(),
            StatusCode::FORBIDDEN
        );
        let page = preview(&file, cookie_headers.clone()).await;
        assert_eq!(page.status(), StatusCode::OK);
        let body = to_bytes(page.into_body(), 4096).await.unwrap();
        let page: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(page["lines"][0]["preview"], "initial content");
        assert_eq!(page["hasMore"], false);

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
        let dir = TempDir::new().unwrap();
        let host = Host::open(dir.path().to_path_buf(), dir.path().to_path_buf()).unwrap();
        for i in 1..=10 {
            host.emit_event("test.ping", json!({ "n": i }));
        }
        let delta = host
            .replay_events_since(6, WS_REPLAY_BATCH_THRESHOLD)
            .unwrap();
        assert_eq!(delta.len(), 4);
        assert_eq!(delta.first().unwrap().sequence, 7);
        assert_eq!(delta.last().unwrap().sequence, 10);

        assert!(host.replay_events_since(2, 3).is_none());
    }

    #[tokio::test]
    async fn static_files_apply_compression_and_cache_headers() {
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
