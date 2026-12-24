//! CLI entrypoint for `<codev> bot <op>` routed over loopback `/v1/bot`.
use super::{GUIDE, ROUTE};
use serde::{Deserialize, Serialize};
use std::time::Duration;

fn read_env_trimmed(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BotCliEnvelope {
    pub(super) args: Vec<String>,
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
    let result = (|| -> Result<String, String> {
        let port: u16 = read_env_trimmed("CODEV_SESSION_PORT")
            .ok_or("缺少 CODEV_SESSION_PORT：请在 Codev Bot 会话中调用 codev bot")?
            .parse()
            .map_err(|_| "无效的 CODEV_SESSION_PORT")?;
        let key = read_env_trimmed("CODEV_SESSION_KEY")
            .ok_or("缺少 CODEV_SESSION_KEY：请在 Codev Bot 会话中调用 codev bot")?;
        let body = BotCliEnvelope {
            args: rest.to_vec(),
        };
        let client = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_secs(30))
            .build();
        let response = client
            .post(&format!("http://127.0.0.1:{port}{ROUTE}"))
            .set("Authorization", &format!("Bearer {key}"))
            .send_json(&body);
        match response {
            Ok(res) => res.into_string().map_err(|e| e.to_string()),
            Err(ureq::Error::Status(_, res)) => Err(res.into_string().unwrap_or_default()),
            Err(ureq::Error::Transport(e)) => Err(e.to_string()),
        }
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
