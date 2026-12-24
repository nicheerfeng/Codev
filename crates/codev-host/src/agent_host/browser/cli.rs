use super::{GUIDE, ROUTE};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::time::Duration;

pub fn run_web_cli() {
    let mut args = std::env::args_os().skip(1);
    let cmd = args.next();
    if !matches!(
        cmd.as_deref().and_then(|s| s.to_str()),
        Some("web" | "browser")
    ) {
        return;
    }
    let args: Vec<_> = args.map(|a| a.to_string_lossy().into_owned()).collect();
    if args.is_empty() || matches!(args[0].as_str(), "help" | "-h" | "--help") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    let result = super::super::cli_bridge::read_loopback_env("仅可在 Codev 桌面授权的 Agent 回合中使用")
        .and_then(|(port, key)| request(port, &key, &args));
    match result {
        Ok(output) => { println!("{output}"); std::process::exit(0); }
        Err(error) => { eprintln!("Codev: {error}"); std::process::exit(1); }
    }
}

pub(super) fn request(port: u16, key: &str, args: &[String]) -> Result<Value, String> {
    let response = super::super::cli_bridge::post_loopback_json(
        port,
        key,
        ROUTE,
        Duration::from_secs(70),
        &serde_json::json!(args),
    )?;
    let mut value: Value = response.into_json().map_err(|e| e.to_string())?;
    if let Some(data) = value.get_mut("jpeg") {
        let bytes = STANDARD.decode(data.as_str().ok_or("无效截图")?).map_err(|e| e.to_string())?;
        let mut file = tempfile::Builder::new().prefix("codev-web-").suffix(".jpg")
            .tempfile().map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut file, &bytes).map_err(|e| e.to_string())?;
        let (_, path) = file.keep().map_err(|e| e.to_string())?;
        if let Some(obj) = value.as_object_mut() {
            obj.remove("jpeg");
            obj.insert("screenshot".into(), serde_json::json!(path));
        } else {
            value = serde_json::json!({"screenshot": path});
        }
    }
    Ok(value)
}
