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
        if let Err(err) = std::io::stdin().take(1024 * 1024).read_to_string(&mut raw) {
            eprintln!("Codev bot: 读取 stdin 失败：{err}");
            std::process::exit(1);
        }
        let parsed: serde_json::Value = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(err) => {
                eprintln!("Codev bot: stdin JSON 格式错误：{err}");
                std::process::exit(1);
            }
        };
        parsed
            .get("content")
            .and_then(|v| v.as_str())
            .map(str::to_string)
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
