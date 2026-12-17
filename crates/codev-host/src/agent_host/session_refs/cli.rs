use super::{ACCESS_ENV, GUIDE, ROUTE};
use std::time::Duration;

/// Enter CLI mode before Tauri's single-instance handler or the standalone server.
pub fn run_session_cli() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("session")) {
        return;
    }
    let args: Vec<_> = args.map(|a| a.to_string_lossy().into_owned()).collect();
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    let result = std::env::var("CODEV_SESSION_PORT").ok()
        .and_then(|s| s.parse::<u16>().ok()).filter(|p| *p != 0)
        .zip(std::env::var(ACCESS_ENV).ok())
        .ok_or_else(|| "请在 Codev 代理的当前引用回合内执行此命令".to_owned())
        .and_then(|(port, key)| request(port, &key, &args));
    match result {
        Ok(output) => println!("{output}"),
        Err(error) => {
            eprintln!("Codev: {error}");
            std::process::exit(1);
        }
    }
    std::process::exit(0);
}

pub(super) fn request(port: u16, key: &str, args: &[String]) -> Result<String, String> {
    super::query::Query::parse(args)?;
    let client = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(30)).build();
    let response = client.post(&format!("http://127.0.0.1:{port}{ROUTE}"))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(serde_json::json!(args));
    match response {
        Ok(res) => res.into_string().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(_, res)) => Err(res.into_string().unwrap_or_default()),
        Err(ureq::Error::Transport(e)) => Err(e.to_string()),
    }
}
