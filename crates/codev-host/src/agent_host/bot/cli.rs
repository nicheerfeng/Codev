//! CLI entrypoint for `<codev> bot <op>` routed over loopback `/v1/bot`.
use super::{CHIEF_REFLECT_GUIDE, DISTILL_GUIDE, GUIDE, HANDOFF_GUIDE, ROUTE};
use serde::{Deserialize, Serialize};
use std::{io::Read, time::Duration};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BotCliEnvelope {
    pub(super) args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) stdin_content: Option<String>,
}

pub(super) fn extract_stdin_content(args: &[String], raw: &str) -> Result<Option<String>, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(raw).map_err(|err| format!("stdin JSON 格式错误：{err}"))?;
    let is_packet_json = args.iter().any(|arg| arg == "--packet-json");
    if is_packet_json {
        return Ok(Some(raw.trim().to_string()));
    }
    if let Some(content) = parsed.get("content").and_then(|v| v.as_str()) {
        return Ok(Some(content.to_string()));
    }
    if parsed.is_object() || parsed.is_array() {
        return Ok(Some(raw.trim().to_string()));
    }
    Ok(None)
}

/// Intercept `<codev> bot ...` when invoked inside a Bot agent runtime.
pub fn run_bot_cli() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("bot") {
        return;
    }
    let rest = &args[1..];
    if rest.is_empty() || matches!(rest[0].as_str(), "help" | "--help" | "-h") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    if rest.first().map(String::as_str) == Some("handoff")
        && matches!(
            rest.get(1).map(String::as_str),
            None | Some("help" | "--help" | "-h")
        )
    {
        println!("{HANDOFF_GUIDE}");
        std::process::exit(0);
    }
    if rest.first().map(String::as_str) == Some("harvest")
        && matches!(rest.get(1).map(String::as_str), Some("help" | "--help" | "-h"))
    {
        println!("{DISTILL_GUIDE}");
        std::process::exit(0);
    }
    if rest.first().map(String::as_str) == Some("packets")
        && matches!(rest.get(1).map(String::as_str), Some("help" | "--help" | "-h"))
    {
        println!("{CHIEF_REFLECT_GUIDE}");
        std::process::exit(0);
    }
    let stdin_content = if rest.iter().any(|arg| arg == "--stdin-json") {
        let mut raw = String::new();
        if let Err(err) = std::io::stdin()
            .take(512 * 1024)
            .read_to_string(&mut raw)
        {
            eprintln!("Codev bot: 读取 stdin 失败：{err}");
            std::process::exit(1);
        }
        match extract_stdin_content(rest, &raw) {
            Ok(v) => v,
            Err(err) => {
                eprintln!("Codev bot: {err}");
                std::process::exit(1);
            }
        }
    } else {
        None
    };
    let result = (|| -> Result<String, String> {
        let (port, key) = super::super::cli_bridge::read_loopback_env(
            "缺少运行态回环凭据（CODEV_SESSION_PORT / CODEV_SESSION_ACCESS）：请在 Codev Bot 会话中调用 codev bot",
        )?;
        let body = BotCliEnvelope {
            args: rest.to_vec(),
            stdin_content,
        };
        super::super::cli_bridge::post_loopback_text(
            port,
            &key,
            ROUTE,
            Duration::from_secs(30),
            &body,
        )
    })();
    match result {
        Ok(text) => {
            println!("{text}");
            std::process::exit(0);
        }
        Err(error) => {
            eprintln!("Codev bot: {error}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::extract_stdin_content;

    #[test]
    fn extract_stdin_content_handles_packet_json_and_content_envelope() {
        let packet_args = vec!["report".to_string(), "--packet-json".to_string(), "--stdin-json".to_string()];
        let packet_raw = r#"{"projectName":"Codev","window":{"from":"2026-01-01","to":"2026-01-02"}}"#;
        assert_eq!(
            extract_stdin_content(&packet_args, packet_raw).unwrap().as_deref(),
            Some(packet_raw)
        );

        let board_args = vec!["board".to_string(), "post".to_string(), "--stdin-json".to_string()];
        assert_eq!(
            extract_stdin_content(&board_args, r#"{"content":"hello world"}"#).unwrap().as_deref(),
            Some("hello world")
        );

        let raw_obj = r#"{"title":"t","items":[1,2]}"#;
        assert_eq!(
            extract_stdin_content(&board_args, raw_obj).unwrap().as_deref(),
            Some(raw_obj)
        );
    }
}
