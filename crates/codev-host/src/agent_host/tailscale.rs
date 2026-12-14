//! Tailscale network detection, `tailscale serve` HTTPS discovery, and same-account peer verification.
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;
use tokio::process::Command;

// 3.5s CLI timeout tuned for Windows `tailscale.exe` cold starts (with kill_on_drop).
const CLI_TIMEOUT: Duration = Duration::from_millis(3500);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscaleSelf {
    pub ip: Option<Ipv4Addr>,
    pub user_id: u64,
    pub host_name: Option<String>,
    pub dns_name: Option<String>,
    pub login_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TailscalePeer {
    pub node_id: u64,
    pub node_name: String,
    pub user_id: u64,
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

/// Classifies and redacts raw `tailscale` CLI stderr so secrets (`tskey-...`) or sensitive node info never leak.
pub fn classify_tailscale_stderr(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("failed to connect") || lower.contains("not running") || lower.contains("daemon") {
        "Tailscale 服务未运行".into()
    } else if lower.contains("not logged in") || lower.contains("needslogin") || lower.contains("logged out") {
        "Tailscale 尚未登录账号".into()
    } else if lower.contains("permission denied") || lower.contains("access is denied") || lower.contains("must be run as") {
        "缺少执行 Tailscale 命令的系统权限".into()
    } else if lower.contains("no existing handler") || lower.contains("not enabled") || lower.contains("serve is not enabled") {
        "尚未配置 Tailscale Serve 代理".into()
    } else {
        "Tailscale 状态异常或未就绪".into()
    }
}

async fn run_tailscale_json(args: &[&str]) -> Result<Value, String> {
    let mut last_err = String::from("未找到 tailscale 命令行程序");
    for bin in resolve_tailscale_binaries() {
        let mut cmd = Command::new(&bin);
        cmd.args(args);
        cmd.kill_on_drop(true);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = match cmd
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
        {
            Ok(child) => child,
            Err(err) => {
                last_err = format!("执行 {bin} 失败：{err}");
                continue;
            }
        };
        #[cfg(windows)]
        let _job = child
            .id()
            .and_then(|pid| crate::proc::job::ProcessJob::create_for(pid).ok());
        let output = match tokio::time::timeout(CLI_TIMEOUT, child.wait_with_output()).await {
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
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(classify_tailscale_stderr(&stderr));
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
    let host_name = self_node
        .get("HostName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let dns_name = self_node
        .get("DNSName")
        .and_then(Value::as_str)
        .map(|s| s.trim().trim_end_matches('.'))
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let login_name = raw
        .get("User")
        .and_then(|users| users.get(user_id.to_string()))
        .and_then(|u| u.get("LoginName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(TailscaleSelf {
        ip,
        user_id,
        host_name,
        dns_name,
        login_name,
    })
}

/// Parses `tailscale serve status --json` and returns HTTPS URLs proxying to `local_port`.
pub fn parse_serve_https_urls(raw: &Value, local_port: u16) -> Vec<String> {
    let mut urls = Vec::new();
    let Some(web) = raw.get("Web").and_then(Value::as_object) else {
        return urls;
    };
    let port_suffix = format!(":{local_port}");
    for (host_port, entry) in web {
        let Some(handlers) = entry.get("Handlers").and_then(Value::as_object) else {
            continue;
        };
        let matches_port = handlers.values().any(|handler| {
            handler
                .get("Proxy")
                .and_then(Value::as_str)
                .is_some_and(|proxy| {
                    let trimmed = proxy.trim_end_matches('/');
                    trimmed.ends_with(&port_suffix)
                        && (trimmed.contains("127.0.0.1") || trimmed.contains("localhost"))
                })
        });
        if !matches_port {
            continue;
        }
        let host = host_port.trim().trim_end_matches('.');
        let url = if let Some(bare) = host.strip_suffix(":443") {
            format!("https://{bare}")
        } else {
            format!("https://{host}")
        };
        if !urls.contains(&url) {
            urls.push(url);
        }
    }
    urls
}

pub async fn query_serve_https_urls(local_port: u16) -> Vec<String> {
    match run_tailscale_json(&["serve", "status", "--json"]).await {
        Ok(raw) => parse_serve_https_urls(&raw, local_port),
        Err(_) => Vec::new(),
    }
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
    Some(TailscalePeer {
        node_id,
        node_name,
        user_id,
    })
}

pub async fn query_local_identity() -> Option<TailscaleSelf> {
    let json = run_tailscale_json(&["status", "--json"]).await.ok()?;
    let mut identity = parse_local_identity(&json)?;
    if identity.ip.is_none() {
        identity.ip = detect_tailscale_ip();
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

/// Verifies a same-account peer arriving via `tailscale serve` local reverse proxy
/// using the proxy-injected `Tailscale-User-Login` header and confirming `tailscale serve`
/// is actively forwarding to `local_port`.
pub async fn verify_serve_proxy_peer(
    local_port: u16,
    user_login_header: &str,
    user_name_header: Option<&str>,
) -> Result<TailscalePeer, String> {
    let login = user_login_header.trim();
    if login.is_empty() {
        return Err("缺少 Tailscale Serve 身份头".into());
    }
    let serve_urls = query_serve_https_urls(local_port).await;
    if serve_urls.is_empty() {
        return Err("未检测到指向当前端口的 Tailscale Serve 代理".into());
    }
    let status_json = run_tailscale_json(&["status", "--json"]).await?;
    let local = parse_local_identity(&status_json)
        .ok_or_else(|| "本机 Tailscale 未连接或未处于运行状态".to_string())?;
    let Some(local_login) = local.login_name.as_deref() else {
        return Err("无法读取本机 Tailscale 登录账号".into());
    };
    if !local_login.eq_ignore_ascii_case(login) {
        return Err("访问设备不属于当前 Tailscale 账号，请改用配对码或令牌连接".into());
    }
    let display = user_name_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(login);
    Ok(TailscalePeer {
        node_id: 0,
        node_name: display.to_string(),
        user_id: local.user_id,
    })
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
        assert!(is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 64, 12, 34))));
        assert!(is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 127, 255, 254))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 63, 255, 255))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(100, 128, 0, 1))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))));
        assert!(!is_tailscale_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));

        let ts_v6: Ipv6Addr = "fd7a:115c:a1e0::1".parse().unwrap();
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
                "HostName": "host-alpha",
                "UserID": 10001u64,
                "TailscaleIPs": ["100.64.0.10", "fd7a:115c:a1e0::1"]
            }
        });
        let local = parse_local_identity(&status).expect("local identity");
        assert_eq!(local.ip, Some(Ipv4Addr::new(100, 64, 0, 10)));
        assert_eq!(local.user_id, 10001u64);
        assert_eq!(local.host_name.as_deref(), Some("host-alpha"));

        let whois = json!({
            "Node": {
                "ID": 20001u64,
                "Name": "peer-beta.tail00000.ts.net.",
                "ComputedName": "peer-beta",
                "User": 10001u64
            },
            "UserProfile": {
                "ID": 10001u64
            }
        });
        let peer = parse_whois_peer(&whois).expect("whois peer");
        assert_eq!(peer.node_id, 20001u64);
        assert_eq!(peer.node_name, "peer-beta");
        assert_eq!(peer.user_id, 10001u64);
        assert_eq!(
            format_tailscale_device_name(&peer.node_name),
            "peer-beta (Tailscale)"
        );
    }

    #[test]
    fn formats_tailscale_device_name_within_80_chars() {
        let long = "a".repeat(120);
        let formatted = format_tailscale_device_name(&long);
        assert!(formatted.chars().count() <= 80);
        assert!(formatted.ends_with(" (Tailscale)"));
    }

    #[test]
    fn redacts_stderr_secrets_and_parses_serve_https_urls() {
        let redacted = classify_tailscale_stderr("failed to connect with tskey-auth-secret-12345");
        assert!(!redacted.contains("tskey"));
        assert!(redacted.contains("未运行"));

        let serve = json!({
            "Web": {
                "workstation.tail1234.ts.net:443": {
                    "Handlers": {
                        "/": { "Proxy": "http://127.0.0.1:7331" }
                    }
                },
                "other.tail1234.ts.net:443": {
                    "Handlers": {
                        "/": { "Proxy": "http://127.0.0.1:9999" }
                    }
                }
            }
        });
        assert_eq!(
            parse_serve_https_urls(&serve, 7331),
            vec!["https://workstation.tail1234.ts.net".to_string()]
        );
    }
}
