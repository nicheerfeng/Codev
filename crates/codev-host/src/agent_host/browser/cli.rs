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
    let result = std::env::var("CODEV_SESSION_PORT").ok()
        .and_then(|s| s.parse::<u16>().ok()).filter(|p| *p != 0)
        .zip(std::env::var(super::super::session_refs::ACCESS_ENV).ok())
        .ok_or_else(|| "仅可在 Codev 桌面授权的 Agent 回合中使用".to_string())
        .and_then(|(port, key)| request(port, &key, &args));
    match result {
        Ok(output) => { println!("{output}"); std::process::exit(0); }
        Err(error) => { eprintln!("Codev: {error}"); std::process::exit(1); }
    }
}

pub(super) fn request(port: u16, key: &str, args: &[String]) -> Result<Value, String> {
    let client = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(70)).build();
    let response = client.post(&format!("http://127.0.0.1:{port}{ROUTE}"))
        .set("Authorization", &format!("Bearer {key}")).send_json(serde_json::json!(args));
    let mut value: Value = match response {
        Ok(res) => res.into_json().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(_, res)) => return Err(res.into_string().unwrap_or_default()),
        Err(ureq::Error::Transport(e)) => return Err(e.to_string()),
    };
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
