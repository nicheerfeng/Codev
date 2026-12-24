use super::{GUIDE, ROUTE};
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
    let result = super::super::cli_bridge::read_loopback_env("请在 Codev 代理的当前引用回合内执行此命令")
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
    super::super::cli_bridge::post_loopback_text(
        port,
        key,
        ROUTE,
        Duration::from_secs(30),
        &serde_json::json!(args),
    )
}
