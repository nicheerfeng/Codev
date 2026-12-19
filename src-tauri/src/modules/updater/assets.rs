use serde::{Deserialize, Serialize};
use std::path::Path;

const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github-releases.githubusercontent.com",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallMode {
    WindowsPortable,
    WindowsNsis,
    LinuxAppImage,
    ExternalManual,
}

impl InstallMode {
    pub fn can_in_place_update(self) -> bool {
        !matches!(self, Self::ExternalManual)
    }

    pub fn cache_key(self) -> &'static str {
        match self {
            Self::WindowsPortable => "windows-portable",
            Self::WindowsNsis => "windows-nsis",
            Self::LinuxAppImage => "linux-appimage",
            Self::ExternalManual => "external-manual",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdaterPhase {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Ready,
    Installing,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterSnapshot {
    pub phase: UpdaterPhase,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_name: Option<String>,
    pub published_at: Option<String>,
    pub notes: Option<String>,
    pub release_url: Option<String>,
    pub install_mode: InstallMode,
    pub can_in_place_update: bool,
    pub asset_name: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub sha256_verified: bool,
    pub staged_path: Option<String>,
    pub error: Option<String>,
}

impl UpdaterSnapshot {
    pub fn new(current_version: String, install_mode: InstallMode) -> Self {
        Self {
            phase: UpdaterPhase::Idle,
            current_version,
            latest_version: None,
            release_name: None,
            published_at: None,
            notes: None,
            release_url: None,
            install_mode,
            can_in_place_update: install_mode.can_in_place_update(),
            asset_name: None,
            downloaded_bytes: 0,
            total_bytes: None,
            sha256_verified: false,
            staged_path: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseAsset {
    pub signed_feed: String,
    pub name: String,
    pub download_url: String,
    pub size: Option<u64>,
    pub digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchedAsset {
    pub asset: ReleaseAsset,
    pub expected_sha256: Option<String>,
    pub checksum_asset: Option<ReleaseAsset>,
}

pub fn normalize_version(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    for start in 0..bytes.len() {
        if !bytes[start].is_ascii_digit() {
            continue;
        }
        let rest = &raw[start..];
        let end = rest
            .find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(rest.len());
        let candidate = rest[..end].trim_end_matches('.');
        let mut parts = candidate.split('.');
        let first = parts.next();
        let second = parts.next();
        if first.is_some_and(|p| !p.is_empty())
            && second.is_some_and(|p| !p.is_empty())
            && candidate.split('.').all(|p| !p.is_empty())
        {
            return Some(candidate.to_string());
        }
    }
    None
}

pub fn is_newer_version(latest: &str, current: &str) -> bool {
    let parse_parts = |value: &str| -> Vec<u64> {
        value
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let a = parse_parts(latest);
    let b = parse_parts(current);
    let len = a.len().max(b.len());
    for i in 0..len {
        let av = a.get(i).copied().unwrap_or(0);
        let bv = b.get(i).copied().unwrap_or(0);
        if av != bv {
            return av > bv;
        }
    }
    false
}

pub fn detect_install_mode_for(
    os: &str,
    identifier: &str,
    current_exe: &Path,
    has_uninstaller: bool,
    appimage_env: Option<&str>,
    is_debug: bool,
) -> InstallMode {
    if is_debug {
        return InstallMode::ExternalManual;
    }
    match os {
        "windows" => {
            let exe_name = current_exe
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let exe_path_lower = current_exe.to_string_lossy().to_ascii_lowercase();
            if identifier.ends_with(".portable") || exe_name.contains("portable") {
                InstallMode::WindowsPortable
            } else if has_uninstaller || exe_path_lower.contains("\\appdata\\local\\codev\\") {
                InstallMode::WindowsNsis
            } else {
                InstallMode::WindowsPortable
            }
        }
        "linux" => {
            if appimage_env.is_some_and(|v| !v.trim().is_empty()) {
                InstallMode::LinuxAppImage
            } else {
                InstallMode::ExternalManual
            }
        }
        _ => InstallMode::ExternalManual,
    }
}

pub fn detect_current_install_mode(identifier: &str) -> InstallMode {
    let current_exe = std::env::current_exe().unwrap_or_default();
    let has_uninstaller = current_exe
        .parent()
        .is_some_and(|dir| dir.join("uninstall.exe").is_file());
    let appimage_env = std::env::var("APPIMAGE").ok();
    detect_install_mode_for(
        std::env::consts::OS,
        identifier,
        &current_exe,
        has_uninstaller,
        appimage_env.as_deref(),
        cfg!(debug_assertions),
    )
}

pub fn validate_download_url(raw: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw).map_err(|e| format!("无效的下载地址：{e}"))?;
    if parsed.scheme() != "https" || parsed.port().is_some() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("仅允许通过 HTTPS 下载更新包".to_string());
    }
    let host = parsed
        .host_str()
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "下载地址缺少主机名".to_string())?;
    if !ALLOWED_DOWNLOAD_HOSTS.iter().any(|allowed| *allowed == host) {
        return Err(format!("拒绝从非 GitHub 发布域名下载更新：{host}"));
    }
    Ok(())
}

pub fn parse_digest_sha256(digest: &str) -> Option<String> {
    let hex = digest.trim().strip_prefix("sha256:")?;
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn parse_sha256_checksum(text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.to_ascii_lowercase();
    let mut single_hash: Option<String> = None;
    let mut non_empty_lines = 0usize;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        non_empty_lines += 1;
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };
        if first.len() != 64 || !first.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let hex = first.to_ascii_lowercase();
        if let Some(rest) = parts.next() {
            let file_token = rest.trim_start_matches('*');
            let base = Path::new(file_token)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(file_token)
                .to_ascii_lowercase();
            if base == target {
                return Some(hex);
            }
        } else {
            single_hash = Some(hex);
        }
    }

    if non_empty_lines == 1 {
        single_hash
    } else {
        None
    }
}

fn arch_matches(asset_lower: &str, arch: &str) -> bool {
    match arch {
        "x86_64" => {
            !asset_lower.contains("arm64") && !asset_lower.contains("aarch64")
        }
        "aarch64" => asset_lower.contains("arm64") || asset_lower.contains("aarch64"),
        _ => true,
    }
}

fn find_checksum_asset(asset_name: &str, assets: &[ReleaseAsset]) -> Option<ReleaseAsset> {
    let exact_sidecar = format!("{}.sha256", asset_name.to_ascii_lowercase());
    assets
        .iter()
        .find(|a| a.name.to_ascii_lowercase() == exact_sidecar)
        .or_else(|| {
            assets.iter().find(|a| {
                let lower = a.name.to_ascii_lowercase();
                lower == "sha256sums.txt" || lower == "sha256sums"
            })
        })
        .cloned()
}

pub fn current_exe_prefers_opaque() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().and_then(|s| s.to_str()).map(str::to_ascii_lowercase))
        .is_some_and(|name| name.contains("opaque"))
}

pub fn select_release_asset(
    mode: InstallMode,
    arch: &str,
    assets: &[ReleaseAsset],
) -> Option<MatchedAsset> {
    select_release_asset_with_variant(mode, arch, assets, false)
}

pub fn select_release_asset_with_variant(
    mode: InstallMode,
    arch: &str,
    assets: &[ReleaseAsset],
    prefer_opaque: bool,
) -> Option<MatchedAsset> {
    if !mode.can_in_place_update() {
        return None;
    }

    let matched = assets
        .iter()
        .filter(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            if lower.ends_with(".sig") || lower.ends_with(".sha256") || !arch_matches(&lower, arch) {
                return false;
            }
            match mode {
                InstallMode::WindowsPortable => {
                    lower.ends_with(".exe") && lower.contains("portable")
                }
                InstallMode::WindowsNsis => {
                    lower.ends_with(".exe")
                        && !lower.contains("portable")
                        && (lower.contains("setup") || lower.contains("nsis"))
                }
                InstallMode::LinuxAppImage => lower.ends_with(".appimage"),
                InstallMode::ExternalManual => false,
            }
        })
        .min_by_key(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            let is_opaque = lower.contains("opaque");
            if is_opaque == prefer_opaque { 0 } else { 1 }
        })?
        .clone();

    let expected_sha256 = matched.digest.as_deref().and_then(parse_digest_sha256);
    let checksum_asset = if expected_sha256.is_none() {
        find_checksum_asset(&matched.name, assets)
    } else {
        None
    };

    Some(MatchedAsset {
        asset: matched,
        expected_sha256,
        checksum_asset,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn asset(name: &str, digest: Option<&str>) -> ReleaseAsset {
        ReleaseAsset {
            signed_feed: String::new(),
            name: name.to_string(),
            download_url: format!(
                "https://github.com/nicheerfeng/Codev/releases/download/v1.2.6/{name}"
            ),
            size: Some(1024),
            digest: digest.map(str::to_string),
        }
    }

    #[test]
    fn normalizes_and_compares_versions() {
        assert_eq!(normalize_version("v1.2.6"), Some("1.2.6".to_string()));
        assert_eq!(normalize_version("Codev 1.10.0-beta"), Some("1.10.0".to_string()));
        assert!(is_newer_version("1.2.10", "1.2.5"));
        assert!(is_newer_version("1.3.0", "1.2.99"));
        assert!(!is_newer_version("1.2.5", "1.2.5"));
        assert!(!is_newer_version("1.2.4", "1.2.5"));
    }

    #[test]
    fn detects_windows_and_linux_install_modes() {
        assert_eq!(
            detect_install_mode_for(
                "windows",
                "app.teague.codev.portable",
                Path::new(r"D:\Tools\Codev.exe"),
                false,
                None,
                false,
            ),
            InstallMode::WindowsPortable
        );
        assert_eq!(
            detect_install_mode_for(
                "windows",
                "app.teague.codev",
                Path::new(r"C:\Users\u\AppData\Local\Codev\codev.exe"),
                true,
                None,
                false,
            ),
            InstallMode::WindowsNsis
        );
        assert_eq!(
            detect_install_mode_for(
                "linux",
                "app.teague.codev",
                Path::new("/tmp/.mount_Codev/usr/bin/codev"),
                false,
                Some("/home/u/Applications/Codev.AppImage"),
                false,
            ),
            InstallMode::LinuxAppImage
        );
        assert_eq!(
            detect_install_mode_for(
                "macos",
                "app.teague.codev",
                Path::new("/Applications/Codev.app/Contents/MacOS/Codev"),
                false,
                None,
                false,
            ),
            InstallMode::ExternalManual
        );
        assert_eq!(
            detect_install_mode_for(
                "windows",
                "app.teague.codev.portable",
                Path::new(r"C:\dev\debug\codev.exe"),
                false,
                None,
                true,
            ),
            InstallMode::ExternalManual
        );
    }

    #[test]
    fn selects_matching_release_asset_and_checksum() {
        let digest = format!("sha256:{}", "a".repeat(64));
        let assets = vec![
            asset("Codev-1.2.6-Windows-x64-Setup.exe", None),
            asset("Codev-1.2.6-Windows-x64-Portable.exe", Some(&digest)),
            asset("Codev-1.2.6-Windows-x64-Portable-Opaque.exe", None),
            asset("Codev_1.2.6_amd64.AppImage", None),
            asset("Codev_1.2.6_amd64.AppImage.sig", None),
            asset("SHA256SUMS.txt", None),
        ];

        let portable =
            select_release_asset(InstallMode::WindowsPortable, "x86_64", &assets).unwrap();
        assert_eq!(portable.asset.name, "Codev-1.2.6-Windows-x64-Portable.exe");
        assert_eq!(portable.expected_sha256, Some("a".repeat(64)));
        assert!(portable.checksum_asset.is_none());

        let portable_opaque = select_release_asset_with_variant(
            InstallMode::WindowsPortable,
            "x86_64",
            &assets,
            true,
        )
        .unwrap();
        assert_eq!(
            portable_opaque.asset.name,
            "Codev-1.2.6-Windows-x64-Portable-Opaque.exe"
        );

        let setup = select_release_asset(InstallMode::WindowsNsis, "x86_64", &assets).unwrap();
        assert_eq!(setup.asset.name, "Codev-1.2.6-Windows-x64-Setup.exe");
        assert_eq!(
            setup.checksum_asset.as_ref().map(|a| a.name.as_str()),
            Some("SHA256SUMS.txt")
        );

        let appimage =
            select_release_asset(InstallMode::LinuxAppImage, "x86_64", &assets).unwrap();
        assert_eq!(appimage.asset.name, "Codev_1.2.6_amd64.AppImage");
    }

    #[test]
    fn enforces_https_and_github_host_allowlist() {
        assert!(validate_download_url(
            "https://github.com/nicheerfeng/Codev/releases/download/v1.2.6/Codev.exe"
        )
        .is_ok());
        assert!(validate_download_url("https://objects.githubusercontent.com/github-production/x").is_ok());
        assert!(validate_download_url("http://github.com/nicheerfeng/Codev/x.exe").is_err());
        assert!(validate_download_url("https://evilgithub.com/x.exe").is_err());
    }

    #[test]
    fn parses_multi_entry_and_single_entry_sha256sums() {
        let h1 = "0123456789abcdef".repeat(4);
        let h2 = "FEDCBA9876543210".repeat(4);
        let list = format!("{h1}  Codev-1.2.6-Windows-x64-Setup.exe\n{h2} *Codev-1.2.6-Windows-x64-Portable.exe\n");
        assert_eq!(
            parse_sha256_checksum(&list, "Codev-1.2.6-Windows-x64-Portable.exe"),
            Some(h2.to_ascii_lowercase())
        );
        assert_eq!(
            parse_sha256_checksum(&format!("{h1}\n"), "any-asset.exe"),
            Some(h1)
        );
        let _unused = PathBuf::new();
    }
}
