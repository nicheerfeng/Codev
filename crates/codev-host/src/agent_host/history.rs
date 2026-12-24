//! Read-only access to native session transcripts.
use super::protocol::*;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub fn pi_home() -> Option<PathBuf> {
    std::env::var_os("PI_CODING_AGENT_DIR")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".pi/agent")))
}

/// Convert ISO-8601 UTC/offset string or integer timestamp into Unix milliseconds.
pub fn parse_timestamp_ms(value: Option<&Value>) -> u64 {
    let Some(value) = value else {
        return 0;
    };
    if let Some(n) = value.as_u64() {
        return if n < 10_000_000_000 { n * 1000 } else { n };
    }
    if let Some(f) = value.as_f64() {
        if f > 0.0 {
            let n = f as u64;
            return if n < 10_000_000_000 { n * 1000 } else { n };
        }
    }
    let Some(s) = value.as_str() else {
        return 0;
    };
    parse_iso_ms(s)
}

fn parse_iso_ms(s: &str) -> u64 {
    let b = s.trim().as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b' ') {
        return 0;
    }
    let num = |range: std::ops::Range<usize>| -> Option<i64> {
        std::str::from_utf8(b.get(range)?).ok()?.parse::<i64>().ok()
    };
    let (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) = (
        num(0..4),
        num(5..7),
        num(8..10),
        num(11..13),
        num(14..16),
        num(17..19),
    ) else {
        return 0;
    };
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || hh > 23 || mm > 59 || ss > 60 {
        return 0;
    }
    let mut idx = 19;
    let mut ms = 0i64;
    if b.get(idx) == Some(&b'.') {
        idx += 1;
        let start = idx;
        while idx < b.len() && b[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac = std::str::from_utf8(&b[start..idx]).unwrap_or("");
        let padded = format!("{frac:0<3}");
        ms = padded[..3].parse::<i64>().unwrap_or(0);
    }
    let mut tz_offset_secs = 0i64;
    if let Some(&sign) = b.get(idx) {
        if (sign == b'+' || sign == b'-') && idx + 6 <= b.len() {
            let oh = std::str::from_utf8(&b[idx + 1..idx + 3])
                .ok()
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(0);
            let om = if b.get(idx + 3) == Some(&b':') {
                std::str::from_utf8(&b[idx + 4..idx + 6])
            } else {
                std::str::from_utf8(&b[idx + 3..idx + 5])
            }
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
            let total = oh * 3600 + om * 60;
            tz_offset_secs = if sign == b'+' { total } else { -total };
        }
    }
    // Howard Hinnant civil-to-days algorithm
    let y_adj = y - i64::from(m <= 2);
    let era = y_adj.div_euclid(400);
    let yoe = y_adj.rem_euclid(400);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hh * 3600 + mm * 60 + ss - tz_offset_secs;
    if secs < 0 {
        0
    } else {
        (secs as u64).saturating_mul(1000).saturating_add(ms as u64)
    }
}

pub fn structured_diff(value: Option<&Value>) -> Option<Value> {
    let value = value?;
    if value.is_null() {
        return None;
    }
    if let Some(s) = value.as_str() {
        return (!s.trim().is_empty()).then(|| json!({ "patch": s }));
    }
    if value.is_object() {
        return Some(value.clone());
    }
    None
}

pub fn content_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.into();
    }
    if let Some(content) = value.as_array() {
        return content
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
    }
    value
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub(super) const LIVE_IMAGE_MAX_BASE64: usize = 256 * 1024;
pub(super) const HISTORY_IMAGE_MAX_BASE64: usize = 5 * 1024 * 1024;
pub(super) const NATIVE_HISTORY_IMAGE_URI_PREFIX: &str = "native-history:";

fn mime_for_image_ext(ext: &str) -> Option<&'static str> {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

pub fn sniff_image_mime_bytes(bytes: &[u8], fallback_hint: Option<&str>) -> Option<String> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png".into());
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg".into());
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif".into());
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp".into());
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp".into());
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon".into());
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && matches!(&bytes[8..12], b"avif" | b"avis") {
        return Some("image/avif".into());
    }
    if let Ok(head) = std::str::from_utf8(&bytes[..bytes.len().min(512)]) {
        let lower = head.trim_start().to_ascii_lowercase();
        if lower.starts_with("<svg") || (lower.starts_with("<?xml") && lower.contains("<svg")) {
            return Some("image/svg+xml".into());
        }
    }
    fallback_hint.and_then(|hint| {
        if let Some(ext) = Path::new(hint).extension().and_then(|s| s.to_str()) {
            mime_for_image_ext(ext).map(str::to_string)
        } else {
            let trimmed = hint.trim();
            trimmed.starts_with("image/").then(|| trimmed.to_string())
        }
    })
}

pub fn parse_data_image_url(raw: &str) -> Option<(String, String)> {
    let rest = raw.trim().strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next()?.trim();
    if !mime.starts_with("image/") || !parts.any(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return None;
    }
    let data = payload.trim();
    if data.is_empty() {
        return None;
    }
    Some((mime.to_string(), data.to_string()))
}

pub fn file_uri_to_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with(NATIVE_HISTORY_IMAGE_URI_PREFIX) {
        return None;
    }
    if trimmed.starts_with("file://") {
        return url::Url::parse(trimmed).ok()?.to_file_path().ok();
    }
    Some(PathBuf::from(trimmed))
}

fn infer_mime_from_value(value: &Value, uri: Option<&str>) -> String {
    value
        .get("mimeType")
        .or_else(|| value.get("mime_type"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            uri.and_then(|u| Path::new(u).extension().and_then(|s| s.to_str()))
                .and_then(mime_for_image_ext)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "image/png".into())
}

fn build_normalized_image(
    id: Option<String>,
    mime_type: String,
    data: Option<String>,
    thumbnail_data: Option<String>,
    uri: Option<String>,
    explicit_unavailable: bool,
) -> Value {
    let clean_thumb = thumbnail_data.filter(|s| !s.is_empty() && s.len() <= LIVE_IMAGE_MAX_BASE64);
    let clean_data = data.filter(|s| !s.is_empty() && s.len() < HISTORY_IMAGE_MAX_BASE64);
    let clean_uri = uri.filter(|s| !s.trim().is_empty());
    let unavailable =
        (explicit_unavailable && clean_data.is_none() && clean_thumb.is_none())
            || (clean_data.is_none() && clean_thumb.is_none() && clean_uri.is_none());

    let mut obj = serde_json::Map::new();
    obj.insert("type".into(), json!("image"));
    obj.insert("mimeType".into(), json!(mime_type));
    if let Some(id) = id.filter(|s| !s.is_empty()) {
        obj.insert("id".into(), json!(id));
    }
    if let Some(data) = clean_data {
        obj.insert("data".into(), json!(data));
    }
    if let Some(thumb) = clean_thumb {
        obj.insert("thumbnailData".into(), json!(thumb));
    }
    if let Some(uri) = clean_uri {
        obj.insert("uri".into(), json!(uri));
    }
    if unavailable {
        obj.insert("unavailable".into(), json!(true));
    }
    Value::Object(obj)
}

/// Normalize image/input_image/embedded-resource payloads across Pi, Codex, Antigravity, and generic ACP.
pub fn normalize_image_value(part: &Value) -> Option<Value> {
    let kind = text(part, "type");
    let id = part.get("id").and_then(Value::as_str).map(str::to_string);
    let explicit_unavailable = part
        .get("unavailable")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match kind.as_str() {
        "image" => {
            let mut uri = part
                .get("uri")
                .and_then(Value::as_str)
                .map(str::to_string);
            let mut mime = infer_mime_from_value(part, uri.as_deref());
            let mut data = part
                .get("data")
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(ref raw_data) = data {
                if let Some((parsed_mime, parsed_b64)) = parse_data_image_url(raw_data) {
                    mime = parsed_mime;
                    data = Some(parsed_b64);
                }
            }
            if uri.is_none() {
                if let Some(url_str) = part.get("url").and_then(Value::as_str) {
                    if let Some((parsed_mime, parsed_b64)) = parse_data_image_url(url_str) {
                        mime = parsed_mime;
                        if data.is_none() {
                            data = Some(parsed_b64);
                        }
                    } else if !url_str.trim().is_empty() {
                        uri = Some(url_str.trim().to_string());
                        mime = infer_mime_from_value(part, uri.as_deref());
                    }
                }
            }
            let thumb = part
                .get("thumbnailData")
                .or_else(|| part.get("thumbnail_data"))
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(build_normalized_image(
                id,
                mime,
                data,
                thumb,
                uri,
                explicit_unavailable,
            ))
        }
        "input_image" | "image_url" => {
            let url_val = part
                .get("image_url")
                .or_else(|| part.get("url"))
                .and_then(|v| v.as_str().or_else(|| v.get("url").and_then(Value::as_str)))?;
            if let Some((mime, b64)) = parse_data_image_url(url_val) {
                Some(build_normalized_image(
                    id,
                    mime,
                    Some(b64),
                    None,
                    None,
                    explicit_unavailable,
                ))
            } else {
                let uri = url_val.trim().to_string();
                if uri.is_empty() {
                    return None;
                }
                let mime = infer_mime_from_value(part, Some(&uri));
                Some(build_normalized_image(
                    id,
                    mime,
                    None,
                    None,
                    Some(uri),
                    explicit_unavailable,
                ))
            }
        }
        "resource" => {
            let res = part.get("resource")?;
            let uri = res.get("uri").and_then(Value::as_str).map(str::to_string);
            let mime = infer_mime_from_value(res, uri.as_deref());
            if !mime.starts_with("image/") {
                return None;
            }
            let data = res.get("blob").and_then(Value::as_str).map(str::to_string);
            Some(build_normalized_image(
                id,
                mime,
                data,
                None,
                uri,
                explicit_unavailable,
            ))
        }
        _ => None,
    }
}

/// Keep snapshot payloads compact while preserving `thumbnailData` and `uri` instead of destroying >256 KB images.
pub fn compact_live_image_for_view(image: &Value) -> Value {
    let data = image.get("data").and_then(Value::as_str);
    let too_large = data.is_some_and(|s| s.len() > LIVE_IMAGE_MAX_BASE64);
    if !too_large {
        return image.clone();
    }
    let thumb = image
        .get("thumbnailData")
        .or_else(|| image.get("thumbnail_data"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= LIVE_IMAGE_MAX_BASE64)
        .map(str::to_string);
    let uri = image
        .get("uri")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);
    let id = image.get("id").and_then(Value::as_str).map(str::to_string);
    let mime = infer_mime_from_value(image, uri.as_deref());
    build_normalized_image(id, mime, thumb.clone(), thumb, uri, false)
}

/// Strip UI-only fields (`thumbnailData`, `uri`, `id`) before sending standard image parts to agent runtimes.
pub fn prompt_wire_images(images: &[Value]) -> Vec<Value> {
    images
        .iter()
        .filter_map(|image| {
            let data = image.get("data").and_then(Value::as_str)?;
            let mime = image
                .get("mimeType")
                .or_else(|| image.get("mime_type"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())?;
            Some(json!({
                "type": "image",
                "data": data,
                "mimeType": mime,
            }))
        })
        .collect()
}

pub fn read_native_history_image(path: &Path, uri: &str) -> Result<Value, String> {
    let spec = uri
        .strip_prefix(NATIVE_HISTORY_IMAGE_URI_PREFIX)
        .ok_or("无效的历史图片标识")?;
    let (line_str, part_str) = spec.split_once(':').ok_or("无效的历史图片索引")?;
    let target_line: usize = line_str.parse().map_err(|_| "无效的历史图片行号")?;
    let target_part: usize = part_str.parse().map_err(|_| "无效的历史图片序号")?;
    let file = std::fs::File::open(path).map_err(|e| format!("无法打开原生历史文件：{e}"))?;
    let line = BufReader::new(file)
        .lines()
        .nth(target_line)
        .ok_or("历史记录行不存在")?
        .map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    let part = value
        .pointer(&format!("/message/content/{target_part}"))
        .or_else(|| value.pointer(&format!("/payload/content/{target_part}")))
        .ok_or("历史图片内容不存在")?;
    let normalized = normalize_image_value(part).ok_or("历史记录条目不是图片")?;
    let data = normalized
        .get("data")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("历史图片内容为空或超出限制")?;
    let mime = normalized
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("image/png");
    Ok(json!({ "data": data, "mimeType": mime }))
}

pub fn message_parts(value: &Value, id: &str) -> Vec<Message> {
    message_parts_with_line(value, id, None)
}

fn message_parts_with_line(value: &Value, id: &str, line_idx: Option<usize>) -> Vec<Message> {
    let role = text(value, "role");
    let content = value.get("content").cloned().unwrap_or(Value::Null);
    let created_at = parse_timestamp_ms(value.get("timestamp"));
    if role == "toolResult" {
        let is_error = value.get("isError") == Some(&json!(true));
        return vec![Message {
            id: id.into(),
            kind: "toolResult".into(),
            role: "tool".into(),
            text: content_text(&content),
            tool_call_id: text(value, "toolCallId"),
            tool_name: text(value, "toolName"),
            diff: structured_diff(value.pointer("/details/diff")),
            is_error,
            status: if is_error { "error" } else { "completed" }.into(),
            created_at,
            raw_kind: "message".into(),
            source_event_id: Some(id.into()),
            ..Message::default()
        }];
    }
    if role != "user" && role != "assistant" {
        return vec![];
    }
    let mut message = Message {
        id: id.into(),
        kind: "message".into(),
        role: role.clone(),
        text: content_text(&content),
        status: "completed".into(),
        created_at,
        raw_kind: "message".into(),
        source_event_id: Some(id.into()),
        ..Message::default()
    };
    let mut tools = vec![];
    if let Some(parts) = content.as_array() {
        for (i, part) in parts.iter().enumerate() {
            if let Some(mut image) = normalize_image_value(part) {
                if let Some(lidx) = line_idx {
                    let needs_ref = image
                        .get("data")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.len() > LIVE_IMAGE_MAX_BASE64)
                        && image.get("uri").and_then(Value::as_str).is_none();
                    if needs_ref {
                        if let Some(obj) = image.as_object_mut() {
                            obj.insert(
                                "uri".into(),
                                json!(format!("{NATIVE_HISTORY_IMAGE_URI_PREFIX}{lidx}:{i}")),
                            );
                        }
                        image = compact_live_image_for_view(&image);
                    }
                }
                message.images.push(image);
                continue;
            }
            match text(part, "type").as_str() {
                "thinking" => {
                    if let Some(t) = part.get("thinking").and_then(Value::as_str) {
                        message.thinking.push_str(t);
                    }
                }
                "toolCall" => {
                    let mut tool = Message {
                        id: format!("{id}:tool:{i}"),
                        kind: "toolCall".into(),
                        role: "tool".into(),
                        tool_name: text(part, "name"),
                        tool_call_id: text(part, "id"),
                        arguments: part.get("arguments").cloned().unwrap_or(Value::Null),
                        status: "completed".into(),
                        created_at,
                        raw_kind: "message".into(),
                        source_event_id: Some(id.into()),
                        ..Message::default()
                    };
                    tool.clamp_arguments_size();
                    tools.push(tool);
                }
                _ => {}
            }
        }
    }
    if value
        .get("errorMessage")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        message.is_error = true;
        message.status = "error".into();
    }
    let mut output = vec![];
    if !message.text.is_empty() || !message.thinking.is_empty() || !message.images.is_empty() {
        output.push(message);
    }
    output.extend(tools);
    output
}

pub fn push_with_tool_merge(messages: &mut Vec<Message>, part: Message) {
    if part.kind == "toolResult" && !part.tool_call_id.is_empty() {
        if let Some(call) = messages
            .iter_mut()
            .rev()
            .find(|m| m.kind == "toolCall" && m.tool_call_id == part.tool_call_id)
        {
            if !part.text.is_empty() {
                call.text = part.text;
            }
            if part.diff.is_some() {
                call.diff = part.diff;
            }
            call.is_error = part.is_error;
            call.status = part.status;
            return;
        }
    }
    messages.push(part);
}

/// Follow the active parent chain instead of concatenating different Pi branches.
pub fn read_pi(path: &Path, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    read_pi_page(path, before, None)
}

pub(super) fn read_pi_page(
    path: &Path,
    before: Option<usize>,
    anchor_entry_id: Option<&str>,
) -> Result<(Vec<Message>, usize), String> {
    const PAGE_SIZE: usize = 200;
    const TAIL_WINDOWS: [u64; 3] = [2 * 1024 * 1024, 8 * 1024 * 1024, 32 * 1024 * 1024];

    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len > 128 * 1024 * 1024 {
        return Err("会话超过 128 MiB，请先使用 Pi 导出或缩减历史".into());
    }
    if file_len <= TAIL_WINDOWS[0] || (before.is_some() && anchor_entry_id.is_none()) {
        return read_pi_full(file, before, anchor_entry_id);
    }
    drop(file);

    for window in TAIL_WINDOWS {
        if window >= file_len {
            break;
        }
        if let Some(result) = read_pi_tail_window(path, file_len, window, anchor_entry_id, PAGE_SIZE)? {
            return Ok(result);
        }
    }

    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    read_pi_full(file, before, anchor_entry_id)
}

fn count_newlines_before(path: &Path, byte_end: u64) -> usize {
    let Ok(mut file) = std::fs::File::open(path) else {
        return 0;
    };
    let mut remaining = byte_end;
    let mut count = 0usize;
    let mut buf = [0u8; 64 * 1024];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let Ok(n) = file.read(&mut buf[..to_read]) else {
            break;
        };
        if n == 0 {
            break;
        }
        count += buf[..n].iter().filter(|&&b| b == b'\n').count();
        remaining -= n as u64;
    }
    count
}

fn build_pi_chain_messages(
    chain: &[(String, usize, Value)],
    line_offset: usize,
) -> Vec<Message> {
    let mut messages: Vec<Message> = vec![];
    let last_user_idx = chain.iter().rposition(|(_, _, entry)| {
        entry
            .get("message")
            .and_then(|v| v.get("role"))
            .and_then(Value::as_str)
            == Some("user")
    });
    for (idx, (id, line_idx, entry)) in chain.iter().enumerate() {
        let entry_ts = parse_timestamp_ms(entry.get("timestamp"));
        if text(entry, "type") == "context_edit" {
            if entry.get("replacement").is_none_or(Value::is_null) {
                let target = text(entry, "targetId");
                if !target.is_empty() {
                    messages.retain(|m| {
                        m.source_event_id.as_deref() != Some(target.as_str()) && m.id != target
                    });
                }
            }
        } else if let Some(value) = entry.get("message") {
            let parts = message_parts_with_line(value, id, Some(line_offset + *line_idx));
            if parts.is_empty() && value.get("role").and_then(Value::as_str) == Some("assistant") {
                if let Some(err_msg) = value
                    .get("errorMessage")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if last_user_idx.is_some_and(|u| idx < u) {
                        messages.push(Message {
                            id: id.clone(),
                            kind: "notice".into(),
                            role: "system".into(),
                            text: err_msg.to_string(),
                            is_error: true,
                            status: "error".into(),
                            created_at: entry_ts,
                            raw_kind: "error_notice".into(),
                            source_event_id: Some(id.clone()),
                            ..Message::default()
                        });
                    }
                }
            } else {
                for mut part in parts {
                    if part.created_at == 0 {
                        part.created_at = entry_ts;
                    }
                    push_with_tool_merge(&mut messages, part);
                }
            }
        } else if text(entry, "type") == "compaction" {
            messages.push(Message {
                id: id.clone(),
                kind: "notice".into(),
                role: "system".into(),
                text: "此处已由 Pi 压缩上下文".into(),
                status: "completed".into(),
                created_at: entry_ts,
                ..Message::default()
            });
        }
    }
    messages
}

fn read_pi_tail_window(
    path: &Path,
    file_len: u64,
    window: u64,
    anchor_entry_id: Option<&str>,
    page_size: usize,
) -> Result<Option<(Vec<Message>, usize)>, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let seek_start = file_len.saturating_sub(window);
    if seek_start == 0 {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(seek_start))
        .map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    drop(file);

    let Some(nl_pos) = buf.iter().position(|&b| b == b'\n') else {
        return Ok(None);
    };
    let slice_start = seek_start + nl_pos as u64 + 1;
    let slice = &buf[nl_pos + 1..];

    let mut records: HashMap<String, (Option<String>, usize, Value)> = HashMap::new();
    let mut leaf = None;
    for (local_idx, raw_line) in slice.split(|&b| b == b'\n').enumerate() {
        let trimmed = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_slice::<Value>(trimmed) else {
            continue;
        };
        let id = text(&value, "id");
        if id.is_empty() || value.get("type").and_then(Value::as_str) == Some("session") {
            continue;
        }
        let parent = value
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::to_string);
        leaf = Some(id.clone());
        records.insert(id, (parent, local_idx, value));
    }

    let mut cursor = leaf;
    let mut seen = HashSet::new();
    let mut seen_anchor = anchor_entry_id.is_none();
    let mut chain = vec![];
    let mut hit_cutoff = false;
    while let Some(id) = cursor {
        if !seen.insert(id.clone()) {
            break;
        }
        let Some((parent, local_idx, value)) = records.get(&id) else {
            hit_cutoff = true;
            break;
        };
        if !seen_anchor {
            if anchor_entry_id == Some(id.as_str()) {
                seen_anchor = true;
            }
            cursor = parent.clone();
            continue;
        }
        chain.push((id, *local_idx, value.clone()));
        cursor = parent.clone();
    }
    if !seen_anchor {
        return Ok(None);
    }

    chain.reverse();
    let mut messages = build_pi_chain_messages(&chain, 0);
    if hit_cutoff && messages.len() < page_size {
        return Ok(None);
    }
    let start = messages.len().saturating_sub(page_size);
    if messages[start..].iter().any(|m| !m.images.is_empty()) {
        let line_offset = count_newlines_before(path, slice_start);
        messages = build_pi_chain_messages(&chain, line_offset);
    }
    let page = messages[start..].to_vec();
    let offset = if hit_cutoff { start.max(1) } else { start };
    Ok(Some((page, offset)))
}

pub(super) fn pi_transcript(path: &Path) -> Result<Vec<Message>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 * 1024 {
        return Err("Pi history exceeds 128 MiB".into());
    }
    pi_chain(file, None)
}

fn read_pi_full(
    file: std::fs::File,
    before: Option<usize>,
    anchor_entry_id: Option<&str>,
) -> Result<(Vec<Message>, usize), String> {
    let messages = pi_chain(file, anchor_entry_id)?;
    Ok(history_page(messages, if anchor_entry_id.is_some() { None } else { before }))
}

fn pi_chain(file: std::fs::File, anchor_entry_id: Option<&str>) -> Result<Vec<Message>, String> {
    let mut records: HashMap<String, (Option<String>, usize, Value)> = HashMap::new();
    let mut leaf = None;
    for (line_idx, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|e| e.to_string())?;
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = text(&value, "id");
        if id.is_empty() || value.get("type").and_then(Value::as_str) == Some("session") {
            continue;
        }
        let parent = value
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::to_string);
        leaf = Some(id.clone());
        records.insert(id, (parent, line_idx, value));
    }
    let mut chain = vec![];
    let mut seen = HashSet::new();
    let mut seen_anchor = anchor_entry_id.is_none();
    while let Some(id) = leaf {
        if !seen.insert(id.clone()) {
            break;
        }
        let Some((parent, line_idx, value)) = records.remove(&id) else {
            break;
        };
        if !seen_anchor {
            if anchor_entry_id == Some(id.as_str()) {
                seen_anchor = true;
            }
            leaf = parent;
            continue;
        }
        chain.push((id, line_idx, value));
        leaf = parent;
    }
    chain.reverse();
    Ok(build_pi_chain_messages(&chain, 0))
}

pub(super) fn history_page(mut messages: Vec<Message>, before: Option<usize>) -> (Vec<Message>, usize) {
    if let Some(end) = before {
        messages.truncate(end);
    }
    let start = messages.len().saturating_sub(200);
    (messages.split_off(start), start)
}

pub(crate) fn usage_total_tokens(usage: &Value) -> u64 {
    let summed = ["input", "output", "cacheRead", "cacheWrite"]
        .iter()
        .filter_map(|k| usage.get(k).and_then(Value::as_u64))
        .sum::<u64>();
    usage
        .get("totalTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .max(summed)
}

pub(crate) fn is_valid_pi_usage(message: Option<&Value>, usage: &Value) -> bool {
    if let Some(msg) = message {
        let stop = text(msg, "stopReason");
        if matches!(stop.as_str(), "error" | "aborted") {
            return false;
        }
    }
    usage_total_tokens(usage) > 0
}

pub(crate) fn pi_tail_error(path: &Path) -> Option<String> {
    let records = tail_records_progressive(path, |recs| {
        recs.iter().any(|r| r.get("message").is_some())
    });
    let mut last_error: Option<String> = None;
    for record in &records {
        if let Some(message) = record.get("message") {
            let role = text(message, "role");
            if role == "user" {
                last_error = None;
            } else if role == "assistant" {
                if let Some(err) = message
                    .get("errorMessage")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    last_error = Some(err.into());
                } else {
                    last_error = None;
                }
            }
        }
    }
    last_error
}

/// Fast tail scan of a Pi JSONL session for `source_event_id` backfills and latest valid usage.
pub fn pi_tail_summary(path: &Path) -> (Vec<(String, String, String)>, Option<Value>) {
    let records = tail_records_progressive(path, |recs| {
        let mut msg_count = 0usize;
        let mut has_usage = false;
        for record in recs {
            if let Some(message) = record.get("message") {
                let role = text(message, "role");
                if role == "user" || role == "assistant" {
                    msg_count += 1;
                }
                if role == "assistant"
                    && message
                        .get("usage")
                        .is_some_and(|u| is_valid_pi_usage(Some(message), u))
                {
                    has_usage = true;
                }
            }
        }
        msg_count >= 4 && has_usage
    });
    let mut entries = vec![];
    let mut latest_usage = None;
    for record in &records {
        let id = text(record, "id");
        if let Some(message) = record.get("message") {
            let role = text(message, "role");
            if role == "assistant" {
                if let Some(usage) = message
                    .get("usage")
                    .filter(|u| is_valid_pi_usage(Some(message), u))
                {
                    latest_usage = Some(usage.clone());
                }
            }
            if !id.is_empty() && (role == "user" || role == "assistant") {
                entries.push((
                    id,
                    role,
                    content_text(message.get("content").unwrap_or(&Value::Null)),
                ));
            }
        }
    }
    (entries, latest_usage)
}

/// Latest non-empty `session_info` display name near the tail of a Pi JSONL session.
pub fn pi_tail_session_name(path: &Path) -> Option<String> {
    tail_records_progressive(path, |recs| {
        recs.iter().any(|r| text(r, "type") == "session_info") || recs.len() >= 8
    })
    .into_iter()
    .rev()
    .filter(|record| text(record, "type") == "session_info")
    .filter_map(|record| {
        let name = text(&record, "name").trim().to_string();
        (!name.is_empty()).then_some(name)
    })
    .next()
}

pub fn utc_timestamp_iso() -> String {
    let ms = now_ms();
    let secs = (ms / 1000) as i64;
    let millis = ms % 1000;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    // Howard Hinnant days-from-civil inverse algorithm.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{millis:03}Z")
}

/// Returns whether `entry_id` in a Pi JSONL file is a `user` message (`None` if not found).
pub fn pi_entry_is_user(path: &Path, entry_id: &str) -> Option<bool> {
    let file = std::fs::File::open(path).ok()?;
    for line in BufReader::new(file).lines().skip(1) {
        let Ok(line) = line else { return None };
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        if entry.get("id").and_then(Value::as_str) == Some(entry_id) {
            return Some(
                text(&entry, "type") == "message"
                    && entry
                        .get("message")
                        .and_then(|m| m.get("role"))
                        .and_then(Value::as_str)
                        == Some("user"),
            );
        }
    }
    None
}

type ParsedPiJsonl = (Value, Vec<Value>, HashMap<String, usize>);

fn parse_pi_jsonl_complete(source: &Path) -> Result<ParsedPiJsonl, String> {
    let metadata = std::fs::metadata(source).map_err(|error| error.to_string())?;
    if metadata.len() > 128 * 1024 * 1024 {
        return Err("会话文件过大，请缩减后再分叉".into());
    }
    let content = std::fs::read_to_string(source).map_err(|error| error.to_string())?;
    let mut lines = content.lines().filter(|line| !line.trim().is_empty());
    let header_line = lines.next().ok_or("会话文件为空")?;
    let header: Value = serde_json::from_str(header_line).map_err(|error| error.to_string())?;
    if text(&header, "type") != "session" {
        return Err("会话头无效".into());
    }

    let body_lines: Vec<&str> = lines.collect();
    let last_idx = body_lines.len().saturating_sub(1);
    let mut entries = Vec::new();
    let mut index = HashMap::new();
    for (i, line) in body_lines.iter().enumerate() {
        let entry: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            // Tolerate a truncated/unflushed trailing JSON line while reading a live session.
            Err(_) if i == last_idx => continue,
            Err(error) => return Err(error.to_string()),
        };
        if let Some(id) = entry.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            index.insert(id.to_string(), entries.len());
        }
        entries.push(entry);
    }
    Ok((header, entries, index))
}

fn is_completed_pi_assistant_entry(entry: &Value) -> bool {
    if text(entry, "type") != "message" {
        return false;
    }
    let Some(id) = entry.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return false;
    };
    let _ = id;
    let Some(msg) = entry.get("message") else {
        return false;
    };
    if msg.get("role").and_then(Value::as_str) != Some("assistant") {
        return false;
    }
    let stop_reason = msg.get("stopReason").and_then(Value::as_str).unwrap_or_default();
    if matches!(stop_reason, "toolUse" | "aborted" | "error") {
        return false;
    }
    if msg
        .get("errorMessage")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        return false;
    }
    let has_content = msg.get("content").is_some_and(|content| {
        if !content_text(content).trim().is_empty() {
            return true;
        }
        content.as_array().is_some_and(|parts| {
            parts.iter().any(|part| {
                if matches!(
                    part.get("type").and_then(Value::as_str),
                    Some("toolCall" | "tool_use")
                ) {
                    return false;
                }
                if part.get("type").and_then(Value::as_str) == Some("thinking") {
                    return part
                        .get("thinking")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                }
                normalize_image_value(part).is_some()
            })
        })
    });
    if !has_content {
        return false;
    }
    if let Some(parts) = msg.get("content").and_then(Value::as_array) {
        if parts.iter().any(|part| {
            matches!(
                part.get("type").and_then(Value::as_str),
                Some("toolCall" | "tool_use")
            )
        }) {
            return false;
        }
    }
    true
}

/// Find the latest completed assistant message entry on the active branch of a Pi JSONL session.
pub fn pi_latest_completed_assistant_entry(path: &Path) -> Result<Option<String>, String> {
    let (_header, entries, index) = parse_pi_jsonl_complete(path)?;
    let Some(last) = entries.last() else {
        return Ok(None);
    };
    let mut seen = HashSet::new();
    let mut current: Option<&Value> = Some(last);
    while let Some(entry) = current {
        let entry_id = entry.get("id").and_then(Value::as_str).filter(|s| !s.is_empty());
        if let Some(id) = entry_id {
            if !seen.insert(id.to_string()) {
                return Err("会话分支引用存在环".into());
            }
        }
        if is_completed_pi_assistant_entry(entry) {
            return Ok(entry_id.map(str::to_string));
        }
        let parent_id = entry
            .get("parentId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        current = parent_id.and_then(|pid| index.get(pid).and_then(|&idx| entries.get(idx)));
    }
    Ok(None)
}

/// Copy a Pi JSONL file preserving the header and complete valid JSON lines (dropping a truncated tail).
pub fn copy_pi_jsonl_complete_lines(source: &Path, dest: &Path) -> Result<(), String> {
    let (header, entries, _index) = parse_pi_jsonl_complete(source)?;
    let mut output = header.to_string();
    output.push('\n');
    for entry in entries {
        output.push_str(&entry.to_string());
        output.push('\n');
    }
    std::fs::write(dest, output).map_err(|error| error.to_string())
}

/// Write a branched Pi v3 JSONL session containing the ancestor path up to and including `entry_id`.
pub fn write_pi_branch_until(
    source: &Path,
    dest: &Path,
    entry_id: &str,
    branch_session_id: &str,
    title: Option<&str>,
) -> Result<(), String> {
    let (mut header, entries, index) = parse_pi_jsonl_complete(source)?;
    let timestamp = utc_timestamp_iso();
    header["id"] = json!(branch_session_id);
    header["timestamp"] = json!(timestamp);
    header["parentSession"] = json!(super::metadata::display_path(source));

    let mut chain = Vec::new();
    let mut cursor = Some(entry_id.to_string());
    let mut seen = HashSet::new();
    while let Some(current_id) = cursor {
        if !seen.insert(current_id.clone()) {
            return Err("会话分支引用存在环".into());
        }
        let idx = index
            .get(&current_id)
            .copied()
            .ok_or("找不到分叉位置，请等本轮写入后再试")?;
        let entry = entries[idx].clone();
        cursor = entry
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.is_empty());
        chain.push(entry);
    }
    chain.reverse();

    let mut path: Vec<Value> = chain
        .into_iter()
        .filter(|entry| text(entry, "type") != "label")
        .collect();
    if path.is_empty() {
        return Err("找不到分叉位置，请等本轮写入后再试".into());
    }

    let kept: HashSet<String> = path
        .iter()
        .filter_map(|entry| entry.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let mut parent = Value::Null;
    for entry in &mut path {
        entry["parentId"] = parent.clone();
        if text(entry, "type") == "compaction" {
            if let Some(first_kept) = entry.get("firstKeptEntryId").and_then(Value::as_str) {
                if !kept.contains(first_kept) {
                    if let Some(own_id) = entry.get("id").and_then(Value::as_str).map(str::to_string) {
                        entry["firstKeptEntryId"] = json!(own_id);
                    }
                }
            }
        }
        parent = entry.get("id").cloned().unwrap_or(Value::Null);
    }

    if let Some(name) = title.map(str::trim).filter(|s| !s.is_empty()) {
        let info_id: String = new_id().chars().take(8).collect();
        path.push(json!({
            "type": "session_info",
            "id": info_id,
            "parentId": parent,
            "timestamp": timestamp,
            "name": name,
        }));
    }

    let mut output = header.to_string();
    output.push('\n');
    for entry in path {
        output.push_str(&entry.to_string());
        output.push('\n');
    }
    std::fs::write(dest, output).map_err(|error| error.to_string())
}

pub(super) fn tail_records_window(path: &Path, window: u64) -> Vec<Value> {
    let Ok(mut file) = std::fs::File::open(path) else {
        return vec![];
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(window);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return vec![];
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return vec![];
    }
    let slice = if start > 0 {
        // Seeking mid-file can land inside a partial JSON line or multi-byte UTF-8 sequence;
        // advance past the first newline so every remaining line is complete.
        match buf.iter().position(|&b| b == b'\n') {
            Some(pos) => &buf[pos + 1..],
            None => return vec![],
        }
    } else {
        &buf[..]
    };
    slice
        .split(|&b| b == b'\n')
        .filter_map(|line| {
            let trimmed = line.strip_suffix(b"\r").unwrap_or(line);
            if trimmed.is_empty() {
                return None;
            }
            serde_json::from_slice::<Value>(trimmed).ok()
        })
        .collect()
}

pub(super) fn tail_records_progressive(
    path: &Path,
    ready: impl Fn(&[Value]) -> bool,
) -> Vec<Value> {
    let file_len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if file_len == 0 {
        return vec![];
    }
    const WINDOWS: [u64; 4] = [64 * 1024, 512 * 1024, 4 * 1024 * 1024, 32 * 1024 * 1024];
    for window in WINDOWS {
        let records = tail_records_window(path, window);
        if window >= file_len || ready(&records) {
            return records;
        }
    }
    tail_records_window(path, file_len)
}
pub fn read_codex(path: &Path, before: Option<usize>) -> Result<(Vec<Message>, usize), String> {
    Ok(history_page(codex_transcript(path)?, before))
}

pub(super) fn codex_transcript(path: &Path) -> Result<Vec<Message>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > 128 * 1024 * 1024 {
        return Err("历史过大，请在原生命令行中打开".into());
    }
    let mut output: Vec<Message> = vec![];
    for (i, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|e| e.to_string())?;
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let ts = parse_timestamp_ms(v.get("timestamp"));
        if text(&v, "type") != "response_item" {
            continue;
        }
        let Some(payload) = v.get("payload") else {
            continue;
        };
        let ptype = text(payload, "type");
        match ptype.as_str() {
            "reasoning" => {
                let summary = payload
                    .get("summary")
                    .or_else(|| payload.get("content"))
                    .map(content_text)
                    .unwrap_or_default();
                if summary.trim().is_empty() {
                    continue;
                }
                if let Some(last) = output.last_mut().filter(|m| {
                    m.kind == "message" && m.role == "assistant" && m.thinking.is_empty()
                }) {
                    last.thinking = summary;
                } else {
                    output.push(Message {
                        id: format!("codex:{i}:reasoning"),
                        kind: "message".into(),
                        role: "assistant".into(),
                        thinking: summary,
                        status: "completed".into(),
                        created_at: ts,
                        raw_kind: ptype,
                        ..Message::default()
                    });
                }
            }
            "function_call" | "custom_tool_call" => {
                let call_id = text(payload, "call_id");
                let name = text(payload, "name");
                let raw_args = payload
                    .get("arguments")
                    .or_else(|| payload.get("input"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let arguments = if let Some(s) = raw_args.as_str() {
                    serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({ "input": s }))
                } else {
                    raw_args.clone()
                };
                let diff = if name == "apply_patch" {
                    raw_args.as_str().and_then(|s| structured_diff(Some(&json!(s))))
                } else {
                    None
                };
                let mut tool = Message {
                    id: format!("codex:{i}"),
                    kind: "toolCall".into(),
                    role: "tool".into(),
                    tool_name: name,
                    tool_call_id: call_id,
                    arguments,
                    diff,
                    status: "completed".into(),
                    created_at: ts,
                    raw_kind: ptype,
                    ..Message::default()
                };
                tool.clamp_arguments_size();
                output.push(tool);
            }
            "function_call_output" | "custom_tool_call_output" => {
                let call_id = text(payload, "call_id");
                let raw_out = payload.get("output").cloned().unwrap_or(Value::Null);
                let (out_text, is_error) = if let Some(s) = raw_out.as_str() {
                    if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                        let exit_err = parsed
                            .pointer("/metadata/exit_code")
                            .and_then(Value::as_i64)
                            .is_some_and(|code| code != 0);
                        let body = parsed
                            .get("output")
                            .and_then(Value::as_str)
                            .unwrap_or(s)
                            .to_string();
                        (body, exit_err)
                    } else {
                        (s.to_string(), false)
                    }
                } else {
                    (content_text(&raw_out), false)
                };
                if let Some(call) = output
                    .iter_mut()
                    .rev()
                    .find(|m| m.kind == "toolCall" && !call_id.is_empty() && m.tool_call_id == call_id)
                {
                    if !out_text.is_empty() {
                        call.text = out_text;
                    }
                    call.is_error = is_error;
                    call.status = if is_error { "error" } else { "completed" }.into();
                } else {
                    output.push(Message {
                        id: format!("codex:{i}"),
                        kind: "toolResult".into(),
                        role: "tool".into(),
                        tool_call_id: call_id,
                        text: out_text,
                        is_error,
                        status: if is_error { "error" } else { "completed" }.into(),
                        created_at: ts,
                        raw_kind: ptype,
                        ..Message::default()
                    });
                }
            }
            _ => {
                for mut part in message_parts_with_line(payload, &format!("codex:{i}"), Some(i)) {
                    if part.created_at == 0 {
                        part.created_at = ts;
                    }
                    output.push(part);
                }
            }
        }
    }
    Ok(output)
}
