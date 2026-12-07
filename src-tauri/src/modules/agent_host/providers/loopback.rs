use axum::{
    body::Body,
    extract::{Request, State},
    http::{HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use futures_util::stream;
use serde_json::{json, Value};
use std::{
    io::Read,
    sync::{Arc, LazyLock, RwLock},
    time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, oneshot},
};

pub struct LoopbackRelay {
    pub local_url: String,
    thinking_level: Arc<RwLock<Option<String>>>,
    stop: Option<oneshot::Sender<()>>,
}

impl LoopbackRelay {
    pub fn set_thinking_level(&self, level: Option<&str>) {
        if let Ok(mut guard) = self.thinking_level.write() {
            *guard = level
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
    }
}

impl Drop for LoopbackRelay {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

#[derive(Clone)]
struct RelayState {
    upstream_base: Arc<String>,
    agent: ureq::Agent,
    thinking_level: Arc<RwLock<Option<String>>>,
}

static RELAY_AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(600))
        .timeout_write(Duration::from_secs(60))
        .redirects(0)
        .build()
});

/// Antigravity's Enterprise Gateway rejects plain `http://` unless the host is loopback (`localhost`, `127.0.0.0/8`, or `::1`).
pub fn needs_loopback_relay(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    if !parsed.scheme().eq_ignore_ascii_case("http") {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Domain(host)) => !host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => !ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => !ip.is_loopback(),
        None => false,
    }
}

fn is_hop_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "connection"
            | "content-length"
            | "transfer-encoding"
            | "keep-alive"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "upgrade"
    )
}

fn thinking_budget_for_level(level: &str) -> Option<u64> {
    match level.trim().to_ascii_lowercase().as_str() {
        "none" | "off" => Some(0),
        "minimal" => Some(512),
        "low" => Some(1024),
        "medium" => Some(8192),
        "high" => Some(24576),
        "xhigh" | "max" => Some(32768),
        _ => None,
    }
}

fn apply_thinking_to_genai_body(
    method: &str,
    path_query: &str,
    body: &[u8],
    level: Option<&str>,
) -> Option<Vec<u8>> {
    if !method.eq_ignore_ascii_case("POST") || body.is_empty() {
        return None;
    }
    let path = path_query.split('?').next().unwrap_or(path_query);
    if !path.contains(":generateContent") && !path.contains(":streamGenerateContent") {
        return None;
    }
    let budget = level.and_then(thinking_budget_for_level)?;
    let mut doc = serde_json::from_slice::<Value>(body).ok()?;
    let root = doc.as_object_mut()?;
    let gen_cfg = root
        .entry("generationConfig")
        .or_insert_with(|| json!({}));
    if !gen_cfg.is_object() {
        *gen_cfg = json!({});
    }
    let gen_obj = gen_cfg.as_object_mut()?;
    let thinking_cfg = if budget == 0 {
        json!({ "includeThoughts": false, "thinkingBudget": 0 })
    } else {
        json!({ "includeThoughts": true, "thinkingBudget": budget })
    };
    gen_obj.insert("thinkingConfig".into(), thinking_cfg);
    serde_json::to_vec(&doc).ok()
}

pub async fn spawn_session_forwarder(
    upstream_base: &str,
    initial_thinking: Option<&str>,
) -> Result<Arc<LoopbackRelay>, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法启动 Antigravity 本地网关转发器：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法读取 Antigravity 本地转发端口：{e}"))?
        .port();
    let local_url = format!("http://127.0.0.1:{port}");
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let thinking_level = Arc::new(RwLock::new(
        initial_thinking
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    ));
    let state = RelayState {
        upstream_base: Arc::new(upstream_base.trim_end_matches('/').to_string()),
        agent: RELAY_AGENT.clone(),
        thinking_level: thinking_level.clone(),
    };
    let app = Router::new()
        .fallback(any(forward_request))
        .with_state(state);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await;
    });
    Ok(Arc::new(LoopbackRelay {
        local_url,
        thinking_level,
        stop: Some(stop_tx),
    }))
}

async fn forward_request(State(state): State<RelayState>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let path_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");
    let target_url = format!("{}{}", state.upstream_base, path_query);
    let body_bytes = match axum::body::to_bytes(body, 64 * 1024 * 1024).await {
        Ok(bytes) => bytes,
        Err(err) => {
            return (StatusCode::BAD_REQUEST, format!("请求体读取失败：{err}")).into_response();
        }
    };
    let method = parts.method.as_str().to_string();
    let level = state
        .thinking_level
        .read()
        .ok()
        .and_then(|guard| guard.clone());
    let forward_body =
        apply_thinking_to_genai_body(&method, path_query, &body_bytes, level.as_deref())
            .unwrap_or_else(|| body_bytes.to_vec());

    let req_headers: Vec<(String, String)> = parts
        .headers
        .iter()
        .filter_map(|(name, value)| {
            let key = name.as_str();
            if is_hop_header(key) || key.eq_ignore_ascii_case("accept-encoding") {
                return None;
            }
            value
                .to_str()
                .ok()
                .map(|val| (key.to_string(), val.to_string()))
        })
        .collect();
    let agent = state.agent.clone();
    let (head_tx, head_rx) = oneshot::channel::<
        Result<
            (
                StatusCode,
                Vec<(HeaderName, HeaderValue)>,
                mpsc::Receiver<Result<Vec<u8>, std::io::Error>>,
            ),
            String,
        >,
    >();

    tokio::task::spawn_blocking(move || {
        let mut upstream = agent.request(&method, &target_url);
        for (name, value) in &req_headers {
            upstream = upstream.set(name, value);
        }
        upstream = upstream.set("accept-encoding", "identity");
        let call = if forward_body.is_empty() && matches!(method.as_str(), "GET" | "HEAD" | "DELETE") {
            upstream.call()
        } else {
            upstream.send_bytes(&forward_body)
        };
        let resp = match call {
            Ok(resp) | Err(ureq::Error::Status(_, resp)) => resp,
            Err(ureq::Error::Transport(err)) => {
                let _ = head_tx.send(Err(format!("中转网关连接失败：{err}")));
                return;
            }
        };
        let status = StatusCode::from_u16(resp.status()).unwrap_or(StatusCode::BAD_GATEWAY);
        let mut resp_headers = Vec::new();
        for name in resp.headers_names() {
            if is_hop_header(&name) {
                continue;
            }
            let Ok(header_name) = HeaderName::from_bytes(name.as_bytes()) else {
                continue;
            };
            for value in resp.all(&name) {
                if let Ok(header_value) = HeaderValue::from_str(value) {
                    resp_headers.push((header_name.clone(), header_value));
                }
            }
        }
        let (body_tx, body_rx) = mpsc::channel(32);
        if head_tx.send(Ok((status, resp_headers, body_rx))).is_err() {
            return;
        }
        let mut reader = resp.into_reader();
        let mut buf = vec![0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if body_tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(err) => {
                    let _ = body_tx.blocking_send(Err(err));
                    break;
                }
            }
        }
    });

    match head_rx.await {
        Ok(Ok((status, resp_headers, body_rx))) => {
            let mut builder = Response::builder().status(status);
            for (name, value) in resp_headers {
                builder = builder.header(name, value);
            }
            let body_stream = stream::unfold(body_rx, |mut rx| async move {
                rx.recv().await.map(|chunk| (chunk, rx))
            });
            builder
                .body(Body::from_stream(body_stream))
                .unwrap_or_else(|e| (StatusCode::BAD_GATEWAY, e.to_string()).into_response())
        }
        Ok(Err(err)) => (StatusCode::BAD_GATEWAY, err).into_response(),
        Err(_) => (StatusCode::BAD_GATEWAY, "中转转发任务异常终止").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::post;

    #[test]
    fn detects_plain_http_non_loopback_urls() {
        assert!(needs_loopback_relay("http://139.9.157.145:5000"));
        assert!(needs_loopback_relay("http://relay.internal:8080/api"));
        assert!(!needs_loopback_relay("https://139.9.157.145:5000"));
        assert!(!needs_loopback_relay("http://localhost:5000"));
        assert!(!needs_loopback_relay("http://127.0.0.1:5000"));
        assert!(!needs_loopback_relay("http://[::1]:5000"));
    }

    #[test]
    fn injects_thinking_config_on_generate_content_preserving_existing_fields() {
        let input = br#"{"contents":[],"generationConfig":{"maxOutputTokens":65535}}"#;
        let rewritten = apply_thinking_to_genai_body(
            "POST",
            "/v1beta/models/gemini-4-hydrogen-GLOBALAI_GEMINI:streamGenerateContent?alt=sse",
            input,
            Some("high"),
        )
        .unwrap();
        let parsed: Value = serde_json::from_slice(&rewritten).unwrap();
        assert_eq!(parsed["generationConfig"]["maxOutputTokens"], 65535);
        assert_eq!(
            parsed["generationConfig"]["thinkingConfig"],
            json!({ "includeThoughts": true, "thinkingBudget": 24576 })
        );
        assert!(apply_thinking_to_genai_body("GET", "/v1beta/models", b"{}", Some("high")).is_none());
    }

    #[tokio::test]
    #[allow(clippy::result_large_err)]
    async fn loopback_forwarder_proxies_headers_prefix_and_thinking_updates() {
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        let upstream_app = Router::new().route(
            "/custom/v1beta/models/gemini:generateContent",
            post(|headers: axum::http::HeaderMap, body: axum::body::Bytes| async move {
                let key = headers
                    .get("x-goog-api-key")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                let parsed: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
                let budget = parsed["generationConfig"]["thinkingConfig"]["thinkingBudget"]
                    .as_u64()
                    .unwrap_or(0);
                (StatusCode::CREATED, format!("key={key};budget={budget}"))
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_app).await;
        });

        let relay = spawn_session_forwarder(
            &format!("http://127.0.0.1:{upstream_port}/custom"),
            Some("low"),
        )
        .await
        .unwrap();
        let local_url = relay.local_url.clone();
        let response = tokio::task::spawn_blocking(move || {
            RELAY_AGENT
                .post(&format!("{local_url}/v1beta/models/gemini:generateContent?alt=sse"))
                .set("x-goog-api-key", "secret-123")
                .send_string(r#"{"contents":[]}"#)
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response.status(), 201);
        assert_eq!(response.into_string().unwrap(), "key=secret-123;budget=1024");

        relay.set_thinking_level(Some("xhigh"));
        let local_url2 = relay.local_url.clone();
        let response2 = tokio::task::spawn_blocking(move || {
            RELAY_AGENT
                .post(&format!("{local_url2}/v1beta/models/gemini:generateContent?alt=sse"))
                .set("x-goog-api-key", "secret-123")
                .send_string(r#"{"contents":[]}"#)
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response2.into_string().unwrap(), "key=secret-123;budget=32768");
    }
}
