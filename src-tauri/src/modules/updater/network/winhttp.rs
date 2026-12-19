//! WinHTTP automatic mode evaluates the user's static proxy, bypass list and PAC per URL.
use super::Response;
use std::{ffi::c_void, io::{self, Read}, ptr::{null, null_mut}, time::Duration};
use url::{Position, Url};
use windows_sys::Win32::Networking::WinHttp::*;

struct Handle(*mut c_void);
impl Handle {
    fn new(raw: *mut c_void) -> Result<Self, String> {
        if raw.is_null() { Err(error()) } else { Ok(Self(raw)) }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { WinHttpCloseHandle(self.0); }
    }
}

struct Body {
    request: Handle,
    _connection: Handle,
    _session: Handle,
}
impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut n = 0;
        if unsafe { WinHttpReadData(self.request.0, buf.as_mut_ptr().cast(), buf.len().min(u32::MAX as usize) as u32, &mut n) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(n as usize)
    }
}

fn error() -> String {
    match io::Error::last_os_error().raw_os_error() {
        Some(12002) => "更新请求超时".into(),
        Some(12007) => "更新主机或代理域名解析失败".into(),
        Some(12029) => "无法连接更新服务器或系统代理".into(),
        Some(12175) => "更新服务器证书验证失败".into(),
        code => format!("Windows 更新请求失败（WinHTTP {}）", code.unwrap_or_default()),
    }
}

pub(super) fn get(url: &Url, timeout: Duration) -> Result<Response, String> {
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let host = wide(url.host_str().ok_or("缺少更新主机")?);
    let path = wide(&url[Position::BeforePath..Position::AfterQuery]);
    let ms = timeout.as_millis().clamp(1, i32::MAX as u128) as i32;
    // Synchronous handles stay on the updater worker. Redirects are checked by network::get.
    unsafe {
        let session = Handle::new(WinHttpOpen(wide("Codev").as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0))?;
        if WinHttpSetTimeouts(session.0, ms, ms.min(8000), ms, ms) == 0 { return Err(error()); }
        let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), 443, 0))?;
        let request = Handle::new(WinHttpOpenRequest(connection.0, null(), path.as_ptr(), null(), null(), null(), WINHTTP_FLAG_SECURE))?;
        let disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES;
        if WinHttpSetOption(request.0, WINHTTP_OPTION_DISABLE_FEATURE, (&disable as *const u32).cast(), 4) == 0
            || WinHttpSendRequest(request.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0 {
            return Err(error());
        }
        let mut status = 0u32;
        let mut len = 4;
        if WinHttpQueryHeaders(request.0, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, null(), (&mut status as *mut u32).cast(), &mut len, null_mut()) == 0 {
            return Err(error());
        }
        let location = if (300..400).contains(&status) {
            let mut buffer = vec![0u16; 16384];
            len = (buffer.len() * 2) as u32;
            if WinHttpQueryHeaders(request.0, WINHTTP_QUERY_LOCATION, null(), buffer.as_mut_ptr().cast(), &mut len, null_mut()) == 0 {
                return Err(error());
            }
            Some(String::from_utf16(&buffer[..len as usize / 2]).map_err(|_| "更新重定向编码无效")?)
        } else { None };
        Ok(Response { status: status as u16, location, body: Box::new(Body {request, _connection: connection, _session: session}) })
    }
}
