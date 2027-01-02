use super::ListenerSource;
use crate::agent_host::{
    coordinator::{Host, SESSION_COOKIE_NAME},
    protocol::Principal,
    tailscale,
};
use axum::{
    extract::{ConnectInfo, Extension, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use crate::agent_host::bridge::lock;

pub(super) fn token(headers: &HeaderMap) -> Option<String> {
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

fn attach_session_cookie(
    mut response: Response,
    host: &Host,
    principal_id: &str,
    headers: &HeaderMap,
) -> Response {
    let cookie = build_session_cookie(host, principal_id, is_https_request(headers));
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        response.headers_mut().append(header::SET_COOKIE, val);
    }
    response
}

#[allow(clippy::result_large_err)]
pub(super) fn authorize(host: &Host, headers: &HeaderMap) -> Result<Principal, Response> {
    token(headers)
        .and_then(|t| host.authenticate(&t))
        .or_else(|| {
            cookie_value(headers, SESSION_COOKIE_NAME).and_then(|c| host.verify_session_cookie(&c))
        })
        .ok_or_else(|| {
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"设备未授权或已被吊销"})),
            )
                .into_response()
        })
}

pub(super) fn error_response(error: String) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response()
}

pub(super) fn same_origin(headers: &HeaderMap) -> bool {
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

pub(super) async fn static_cache_headers(req: Request, next: Next) -> Response {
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

pub(super) async fn auth_session(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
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

pub(super) async fn bootstrap(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => Json(host.snapshot_for(&principal)).into_response(),
        // A revoked credential must not trigger automatic Tailscale re-enrollment.
        Err(_)
            if token(&headers)
                .is_some_and(|t| lock(&host.store).device_revoked(&crate::agent_host::auth::hash(&t))) =>
        {
            StatusCode::FORBIDDEN.into_response()
        }
        Err(e) => e,
    }
}

pub(super) async fn sessions(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => Json(host.snapshot_for(&principal)["sessions"].clone()).into_response(),
        Err(e) => e,
    }
}

pub(super) async fn workspaces(State(host): State<Arc<Host>>, headers: HeaderMap) -> Response {
    match authorize(&host, &headers) {
        Ok(principal) => Json(host.snapshot_for(&principal)["workspaces"].clone()).into_response(),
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

pub(super) async fn pair_options(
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

pub(super) async fn tailscale_sso(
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
    let rate_key = if let Some(ip) =
        parse_forwarded_ip(&headers).filter(|_| source == ListenerSource::Loopback)
    {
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

pub(super) async fn pair_request(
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

pub(super) async fn pair_claim(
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
