//! Tailscale network detection and same-account peer verification (`tailscale status` / `whois`).
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;
use tokio::process::Command;

const CLI_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscaleSelf {
    pub ip: Option<Ipv4Addr>,
    pub user_id: u64,
    pub login_name: Option<String>,
    pub host_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscalePeer {
    pub node_id: u64,
    pub node_name: String,
    pub user_id: u64,
    pub login_name: Option<String>,
}

pub fn is_tailscale_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            octets[0] == 100 && (octets[1] & 0xC0) == 64
        }
        IpAddr::V6(v6) => {
            let segments = v6.segments();
            // Tailscale ULA prefix: fd7a:115c:a1e0::/48
            segments[0] == 0xfd7a && segments[1] == 0x115c && segments[2] == 0xa1e0
        }
    }
}

pub fn detect_tailscale_ip() -> Option<Ipv4Addr> {
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect("100.100.100.100:80").ok()?;
    let addr = socket.local_addr().ok()?;
    if let IpAddr::V4(v4) = addr.ip() {
        if is_tailscale_ip(IpAddr::V4(v4)) {
            return Some(v4);
        }
    }
    None
}

fn resolve_tailscale_binaries() -> Vec<String> {
    let mut candidates = vec!["tailscale".to_string()];
    #[cfg(target_os = "windows")]
    {
        for path in [
            r"C:\Program Files\Tailscale\tailscale.exe",
            r"C:\Program Files (x86)\Tailscale\tailscale.exe",
        ] {
            if std::path::Path::new(path).is_file() {
                candidates.push(path.to_string());
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for path in [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
        ] {
            if std::path::Path::new(path).is_file() {
                candidates.push(path.to_string());
            }
        }
    }
    candidates
}

async fn run_tailscale_json(args: &[&str]) -> Result<Value, String> {
    let mut last_err = String::from("未找到 tailscale 命令行程序");
    for bin in resolve_tailscale_binaries() {
        let mut cmd = Command::new(&bin);
        cmd.args(args);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let output = match tokio::time::timeout(CLI_TIMEOUT, cmd.output()).await {
            Ok(Ok(out)) => out,
            Ok(Err(err)) => {
                last_err = format!("执行 {bin} 失败：{err}");
                continue;
            }
            Err(_) => {
                return Err("查询 Tailscale 状态超时".into());
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "Tailscale 未运行或未登录".into()
            } else {
                stderr
            });
        }
        return serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("解析 Tailscale 状态失败：{e}"));
    }
    Err(last_err)
}

pub fn parse_local_identity(raw: &Value) -> Option<TailscaleSelf> {
    if raw.get("BackendState").and_then(Value::as_str) != Some("Running") {
        return None;
    }
    let self_node = raw.get("Self")?;
    let user_id = self_node.get("UserID").and_then(Value::as_u64)?;
    let ip = self_node
        .get("TailscaleIPs")
        .and_then(Value::as_array)
        .or_else(|| raw.get("TailscaleIPs").and_then(Value::as_array))
        .and_then(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .filter_map(|s| s.parse::<Ipv4Addr>().ok())
                .find(|v4| is_tailscale_ip(IpAddr::V4(*v4)))
        });
    let user_key = user_id.to_string();
    let login_name = raw
        .get("User")
        .and_then(|u| u.get(&user_key))
        .and_then(|profile| profile.get("LoginName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let host_name = self_node
        .get("HostName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(TailscaleSelf {
        ip,
        user_id,
        login_name,
        host_name,
    })
}

pub fn parse_whois_peer(raw: &Value) -> Option<TailscalePeer> {
    let node = raw.get("Node")?;
    let user_profile = raw.get("UserProfile")?;
    let user_id = user_profile
        .get("ID")
        .and_then(Value::as_u64)
        .or_else(|| node.get("User").and_then(Value::as_u64))?;
    let node_id = node.get("ID").and_then(Value::as_u64)?;
    let computed = node
        .get("ComputedName")
        .and_then(Value::as_str)
        .or_else(|| node.get("Hostinfo").and_then(|h| h.get("Hostname")).and_then(Value::as_str))
        .or_else(|| node.get("Name").and_then(Value::as_str))
        .unwrap_or("Tailscale 设备")
        .trim_end_matches('.')
        .trim();
    let node_name = if computed.is_empty() {
        "Tailscale 设备".to_string()
    } else {
        computed.to_string()
    };
    let login_name = user_profile
        .get("LoginName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(TailscalePeer {
        node_id,
        node_name,
        user_id,
        login_name,
    })
}

pub async fn query_local_identity() -> Option<TailscaleSelf> {
    let json = run_tailscale_json(&["status", "--json"]).await.ok()?;
    let mut identity = parse_local_identity(&json)?;
    if identity.ip.is_none() {
        identity.ip = detect_tailscale_ip();
    }
    if identity.login_name.is_none() {
        if let Some(ip) = identity.ip {
            if let Ok(whois) = run_tailscale_json(&["whois", "--json", &ip.to_string()]).await {
                if let Some(peer) = parse_whois_peer(&whois) {
                    identity.login_name = peer.login_name;
                }
            }
        }
    }
    Some(identity)
}

pub async fn verify_same_account_peer(peer_ip: IpAddr) -> Result<TailscalePeer, String> {
    if !is_tailscale_ip(peer_ip) {
        return Err("仅支持通过 Tailscale 虚拟网络使用同账号直连".into());
    }
    let status_json = run_tailscale_json(&["status", "--json"]).await?;
    let local = parse_local_identity(&status_json)
        .ok_or_else(|| "本机 Tailscale 未连接或未处于运行状态".to_string())?;
    let peer_arg = peer_ip.to_string();
    let whois_json = run_tailscale_json(&["whois", "--json", &peer_arg]).await?;
    let peer = parse_whois_peer(&whois_json)
        .ok_or_else(|| "无法识别访问来源的 Tailscale 节点身份".to_string())?;
    if peer.user_id != local.user_id {
        return Err("访问设备不属于当前 Tailscale 账号，请改用配对码或令牌连接".into());
    }
    Ok(peer)
}

pub fn format_tailscale_device_name(node_name: &str) -> String {
    let suffix = " (Tailscale)";
    let max_prefix = 80usize.saturating_sub(suffix.chars().count());
    let prefix: String = node_name.trim().chars().take(max_prefix).collect();
    let base = if prefix.is_empty() {
        "设备".to_string()
    } else {
        prefix
    };
    format!("{base}{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::Ipv6Addr;

    #[test]
    fn tailscale_ip_range_detection_matches_cgnat_and_ula_only() {
        assert!(is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))));
        assert!(is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 104, 42, 89))));
        assert!(is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 127, 255, 254))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 63, 255, 255))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 128, 0, 1))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));

        let ts_v6: Ipv6Addr = "fd7a:115c:a1e0::e01:2af9".parse().unwrap();
        assert!(is_tailscale_ip(IpAddr::V6(ts_v6)));
        assert!(!is_tailscale_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
    }

    #[test]
    fn parses_tailscale_status_and_whois_payloads() {
        let stopped = json!({ "BackendState": "Stopped" });
        assert!(parse_local_identity(&stopped).is_none());

        let status = json!({
            "BackendState": "Running",
            "Self": {
                "HostName": "desktop-nmk17hq",
                "UserID": 2345365441431688u64,
                "TailscaleIPs": ["100.104.42.89", "fd7a:115c:a1e0::e01:2af9"]
            },
            "User": {
                "2345365441431688": {
                    "LoginName": "ahbtdf63214@gmail.com"
                }
            }
        });
        let local = parse_local_identity(&status).expect("local identity");
        assert_eq!(local.ip, Some(Ipv4Addr::new(100, 104, 42, 89)));
        assert_eq!(local.user_id, 2345365441431688u64);
        assert_eq!(local.login_name.as_deref(), Some("ahbtdf63214@gmail.com"));

        let whois = json!({
            "Node": {
                "ID": 1844054144061373u64,
                "Name": "nicheer.tail5c3660.ts.net.",
                "ComputedName": "nicheer",
                "User": 2345365441431688u64
            },
            "UserProfile": {
                "ID": 2345365441431688u64,
                "LoginName": "ahbtdf63214@gmail.com"
            }
        });
        let peer = parse_whois_peer(&whois).expect("whois peer");
        assert_eq!(peer.node_id, 1844054144061373u64);
        assert_eq!(peer.node_name, "nicheer");
        assert_eq!(peer.user_id, 2345365441431688u64);
        assert_eq!(
            format_tailscale_device_name(&peer.node_name),
            "nicheer (Tailscale)"
        );
    }

    #[test]
    fn formats_tailscale_device_name_within_80_chars() {
        let long = "a".repeat(120);
        let formatted = format_tailscale_device_name(&long);
        assert!(formatted.chars().count() <= 80);
        assert!(formatted.ends_with(" (Tailscale)"));
    }
}
