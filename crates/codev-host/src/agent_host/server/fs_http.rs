use super::auth_http::{authorize, error_response, same_origin};
use crate::agent_host::coordinator::Host;
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize)]
pub(super) struct PathQuery {
    pub(super) path: String,
    pub(super) force: Option<bool>,
}

#[derive(Deserialize)]
pub(super) struct UploadQuery {
    pub(super) dir: String,
    pub(super) name: String,
}

#[derive(Deserialize)]
pub(super) struct PreviewQuery {
    pub(super) path: String,
    pub(super) offset: u64,
    pub(super) line: u64,
}

async fn authorize_path(host: &Arc<Host>, raw: String) -> Result<std::path::PathBuf, Response> {
    let host = host.clone();
    match tokio::task::spawn_blocking(move || {
        let resolved =
            crate::workspace::resolve_path(&raw, &crate::workspace::WorkspaceEnv::Local);
        host.workspace_registry
            .authorize_existing_or_parent(&resolved)
    })
    .await
    {
        Ok(Ok(p)) => Ok(p),
        Ok(Err(err)) => Err((StatusCode::FORBIDDEN, Json(json!({"error": err}))).into_response()),
        Err(err) => Err(error_response(err.to_string())),
    }
}

pub(super) async fn fs_blob(
    State(host): State<Arc<Host>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let canonical = match authorize_path(&host, query.path).await {
        Ok(p) => p,
        Err(resp) => return resp,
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
            Ok(Some((
                axum::body::Bytes::from(buf),
                (f, remaining - n as u64),
            )))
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

pub(super) async fn fs_preview(
    State(host): State<Arc<Host>>,
    Query(query): Query<PreviewQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let result = tokio::task::spawn_blocking(move || {
        let path = host
            .resolve_authorized_fs_path(&query.path)
            .map_err(|e| (StatusCode::FORBIDDEN, e))?;
        if !path.is_file() {
            return Err((StatusCode::NOT_FOUND, "文件不存在".to_owned()));
        }
        crate::fs::text_rows::read_text_line_previews_sync(&path, query.line, query.offset, 80, 0)
            .map_err(|e| (StatusCode::BAD_REQUEST, e))
    })
    .await;
    match result {
        Ok(Ok(page)) => Json(page).into_response(),
        Ok(Err((status, error))) => (status, Json(json!({"error": error}))).into_response(),
        Err(err) => error_response(err.to_string()),
    }
}

pub(super) async fn fs_text_get(
    State(host): State<Arc<Host>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = authorize(&host, &headers) {
        return e;
    }
    let canonical = match authorize_path(&host, query.path).await {
        Ok(p) => p,
        Err(resp) => return resp,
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

pub(super) async fn fs_text_put(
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
    let canonical = match authorize_path(&host, query.path).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    let expected_etag = headers
        .get(header::IF_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let fs = host.fs.clone();
    let encoding = headers
        .get("x-codev-encoding")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    match tokio::task::spawn_blocking(move || {
        let text = std::str::from_utf8(&body)
            .map_err(|e| crate::fs::WriteFileError::Io(e.to_string()))?;
        fs.write_text(
            &canonical,
            text,
            encoding.as_deref(),
            expected_etag.as_deref(),
            None,
        )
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

pub(super) async fn fs_upload(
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
    let name = query.name.trim().to_string();
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name == "."
        || name == ".."
    {
        return error_response("无效上传文件名".into());
    }
    let dir = query.dir;
    let fs = host.fs.clone();
    let data = body.to_vec();
    let host_clone = host.clone();
    match tokio::task::spawn_blocking(move || {
        let dir_resolved =
            crate::workspace::resolve_path(&dir, &crate::workspace::WorkspaceEnv::Local);
        let target = dir_resolved.join(name);
        let canonical = host_clone
            .workspace_registry
            .authorize_existing_or_parent(&target)
            .map_err(|e| (StatusCode::FORBIDDEN, e))?;
        fs.write_file(&canonical, &data, None, None)
            .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err((status, err))) => (status, Json(json!({"error": err}))).into_response(),
        Err(err) => error_response(err.to_string()),
    }
}
