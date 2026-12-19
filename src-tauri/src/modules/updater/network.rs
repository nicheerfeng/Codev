use super::assets::validate_download_url;
use std::{io::Read, time::{Duration, Instant}};
use url::Url;

#[cfg(windows)]
mod winhttp;

pub(super) const MIRROR: &str = "https://raw.githubusercontent.com/nicheerfeng/Codev/update-channel/latest.json";

struct Response {
    status: u16,
    location: Option<String>,
    body: Box<dyn Read>,
}

fn bypass(host: &str, rules: &str) -> bool {
    rules.split(',').any(|rule| {
        let rule = rule.trim().trim_end_matches(":443").trim_start_matches("*.").trim_start_matches('.').to_ascii_lowercase();
        rule == "*" || host == rule || host.ends_with(&format!(".{rule}"))
    })
}

fn request(url: &Url, timeout: Duration) -> Result<Response, String> {
    let host = url.host_str().ok_or("缺少更新主机")?;
    let var = |key: &str| std::env::var(key).ok().filter(|v| !v.trim().is_empty());
    let direct = ["no_proxy", "NO_PROXY"].into_iter().find_map(var).is_some_and(|rules| bypass(host, &rules));
    let proxy = ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "http_proxy", "HTTP_PROXY"].into_iter().find_map(var);
    #[cfg(windows)]
    if !direct && proxy.is_none() {
        return winhttp::get(url, timeout);
    }
    let mut builder = ureq::AgentBuilder::new().try_proxy_from_env(false).redirects(0).timeout(timeout);
    if let Some(proxy) = proxy.filter(|_| !direct) {
        builder = builder.proxy(ureq::Proxy::new(proxy).map_err(|_| "更新代理地址或协议不受支持")?);
    }
    let response = match builder.build().get(url.as_str()).set("User-Agent", "Codev").call() {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(ureq::Error::Transport(e)) => return Err(format!("连接 {host} 失败：{:?}", e.kind())),
    };
    Ok(Response {status: response.status(), location: response.header("Location").map(str::to_owned), body: response.into_reader()})
}

pub(super) fn get(initial: &str, timeout: Duration) -> Result<Box<dyn Read>, String> {
    let mut url = Url::parse(initial).map_err(|_| "更新地址无效")?;
    let start = Instant::now();
    for _ in 0..8 {
        if url.as_str() != MIRROR || initial != MIRROR {
            validate_download_url(url.as_str())?;
        }
        let remaining = timeout.checked_sub(start.elapsed()).ok_or("更新请求超时")?;
        let response = request(&url, remaining)?;
        match response.status {
            200 => return Ok(response.body),
            301 | 302 | 303 | 307 | 308 => {
                let next = response.location.ok_or("更新重定向缺少地址")?;
                url = url.join(&next).map_err(|_| "更新重定向地址无效")?;
            }
            407 => return Err("系统或环境代理要求身份验证".into()),
            code => return Err(format!("{} 返回 HTTP {code}", url.host_str().unwrap_or_default())),
        }
    }
    Err("更新重定向次数过多".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn proxy_exclusions_match_domain_boundaries() {
        assert!(super::bypass("github.com", "localhost,.github.com:443"));
        assert!(super::bypass("raw.githubusercontent.com", "*.githubusercontent.com"));
        assert!(!super::bypass("notgithub.com", "github.com"));
    }
}
