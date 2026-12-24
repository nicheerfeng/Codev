//! CLI entrypoint for `<codev> cron <op>` routed over loopback `/v1/cron`.
use super::{GUIDE, ROUTE};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CronCliEnvelope {
    pub(super) args: Vec<String>,
}

/// Intercept `<codev> cron ...` when invoked inside an agent runtime.
pub fn run_cron_cli() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("cron") {
        return;
    }
    let rest = &args[1..];
    if rest.is_empty() || matches!(rest[0].as_str(), "help" | "--help" | "-h") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    let result = (|| -> Result<String, String> {
        let (port, key) = super::super::builtin_skill::read_loopback_env(
            "缺少运行态回环凭据（CODEV_SESSION_PORT / CODEV_SESSION_ACCESS）：请在 Codev 会话中调用 codev cron",
        )?;
        let body = CronCliEnvelope {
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
            eprintln!("Codev cron: {error}");
            std::process::exit(1);
        }
    }
}
