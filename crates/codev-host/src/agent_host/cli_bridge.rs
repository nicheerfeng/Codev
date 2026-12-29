//! Unified CLI entrypoint, loopback HTTP client/auth extractor, flag parser,
//! and async SQLite offload helper shared by all built-in agent capabilities.
use super::{
    auth,
    bridge::lock,
    builtin_skill,
    coordinator::{Host, Runtime},
};
use axum::http::{HeaderMap, StatusCode};
use crate::app_db::HostAppDb;
use rusqlite::Connection;
use serde::Serialize;
use std::{net::SocketAddr, sync::atomic::Ordering, sync::Arc, time::Duration};

/// Dispatch built-in agent CLI subcommands before Tauri single-instance or server startup.
/// Exits the process when a recognized subcommand matches.
pub fn maybe_run_cli(include_desktop_web: bool) {
    if include_desktop_web {
        super::browser::run_web_cli();
    }
    super::run_session_cli();
    super::run_agent_cli();
    super::run_bot_cli();
    super::run_cron_cli();
    super::run_ui_cli();
}

pub(super) fn read_loopback_env(missing_msg: &str) -> Result<(u16, String), String> {
    builtin_skill::read_loopback_env(missing_msg)
}

pub(super) fn post_loopback_json<B: Serialize>(
    port: u16,
    key: &str,
    route: &str,
    timeout: Duration,
    body: &B,
) -> Result<ureq::Response, String> {
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(timeout)
        .build();
    match client
        .post(&format!("http://127.0.0.1:{port}{route}"))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(body)
    {
        Ok(res) => Ok(res),
        Err(ureq::Error::Status(status, res)) => {
            let body = res.into_string().unwrap_or_default();
            if body.trim().is_empty() {
                Err(format!("HTTP {status}"))
            } else {
                Err(body)
            }
        }
        Err(ureq::Error::Transport(e)) => Err(e.to_string()),
    }
}

pub(super) fn post_loopback_text<B: Serialize>(
    port: u16,
    key: &str,
    route: &str,
    timeout: Duration,
    body: &B,
) -> Result<String, String> {
    post_loopback_json(port, key, route, timeout, body)?
        .into_string()
        .map_err(|e| e.to_string())
}

pub(super) fn flag_value(args: &[String], name: &str) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == name {
            return args.get(i + 1).cloned();
        }
        i += 1;
    }
    None
}

pub(super) fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

pub(super) fn bad(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, msg.into())
}

pub(super) fn forbidden(msg: impl Into<String>) -> (StatusCode, String) {
    (StatusCode::FORBIDDEN, msg.into())
}

pub(super) struct LoopbackCaller {
    pub session_id: String,
    pub runtime: Arc<Runtime>,
}

/// Authenticate a loopback agent CLI request via constant-time bearer comparison.
pub(super) fn authorize_loopback_caller(
    host: &Host,
    peer: SocketAddr,
    headers: &HeaderMap,
) -> Result<LoopbackCaller, (StatusCode, String)> {
    if !peer.ip().is_loopback() {
        return Err(forbidden("仅允许本机回环请求"));
    }
    let key =
        builtin_skill::extract_bearer_key(headers).ok_or_else(|| forbidden("缺少访问凭据"))?;
    let (session_id, runtime) = lock(&host.runtimes)
        .iter()
        .find_map(|(id, r)| {
            (auth::equal(key, &r.references.key) && !r.closing.load(Ordering::Acquire))
                .then(|| (id.clone(), r.clone()))
        })
        .ok_or_else(|| forbidden("无效或已过期的代理凭据"))?;
    Ok(LoopbackCaller {
        session_id,
        runtime,
    })
}

/// Offload synchronous SQLite access off Tokio worker threads without pulling Tokio into `codev-db`.
pub(super) async fn with_db_async<T, F>(db: &Arc<HostAppDb>, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
{
    let db = db.clone();
    tokio::task::spawn_blocking(move || db.with_conn(f))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cli_flags() {
        let args: Vec<String> = ["--title", "hi", "--all", "--limit", "5"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(flag_value(&args, "--title").as_deref(), Some("hi"));
        assert_eq!(flag_value(&args, "--limit").as_deref(), Some("5"));
        assert_eq!(flag_value(&args, "--missing"), None);
        assert!(has_flag(&args, "--all"));
        assert!(!has_flag(&args, "--force"));
    }

    #[test]
    fn authorize_loopback_caller_rejects_non_loopback_and_missing_bearer() {
        let dir = tempfile::TempDir::new().expect("tmp");
        let host = Host::open(dir.path().join("host"), dir.path().join("web")).expect("open host");
        let headers = HeaderMap::new();
        let remote_peer: SocketAddr = "192.168.1.42:12345".parse().unwrap();
        let err = authorize_loopback_caller(&host, remote_peer, &headers)
            .err()
            .expect("must reject non-loopback");
        assert_eq!(err.0, StatusCode::FORBIDDEN);

        let local_peer: SocketAddr = "127.0.0.1:12345".parse().unwrap();
        let err2 = authorize_loopback_caller(&host, local_peer, &headers)
            .err()
            .expect("must reject missing bearer");
        assert_eq!(err2.0, StatusCode::FORBIDDEN);

        let (st, msg) = bad("invalid");
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert_eq!(msg, "invalid");
    }
}
