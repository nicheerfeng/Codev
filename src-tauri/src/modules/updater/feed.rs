use super::{apply::StagedManifest, assets, network, ParsedLatestRelease, ReleaseAsset};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;
use std::{io::Read, time::Duration};

const REPO: &str = "https://github.com/nicheerfeng/Codev";
const PRIMARY: &str = "https://github.com/nicheerfeng/Codev/releases/latest/download/latest.json";
const LIMIT: u64 = 256 * 1024;

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
struct Feed {
    version: String,
    published_at: String,
    notes: Option<String>,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    sha256: String,
}

fn parse(raw: &str) -> Result<ParsedLatestRelease, String> {
    let envelope: Envelope = serde_json::from_str(raw).map_err(|_| "更新清单格式无效")?;
    let key = STANDARD.decode(include_str!("update.pub").trim()).map_err(|_| "更新公钥无效")?;
    let signature = STANDARD.decode(envelope.signature).map_err(|_| "更新签名格式无效")?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(envelope.payload.as_bytes(), &signature)
        .map_err(|_| "更新清单签名验证失败")?;
    let feed: Feed = serde_json::from_str(&envelope.payload).map_err(|_| "更新清单内容无效")?;
    let version = feed.version;
    if assets::normalize_version(&version).as_ref() != Some(&version) || feed.assets.is_empty() {
        return Err("更新版本或附件列表无效".into());
    }
    let mut assets = Vec::new();
    for asset in feed.assets {
        let name = asset.name;
        let digest = format!("sha256:{}", asset.sha256);
        if !name.starts_with(&format!("Codev-{version}-")) || name.contains("..")
            || !name.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || asset.size == 0 || assets::parse_digest_sha256(&digest).is_none() {
            return Err("更新附件描述无效".into());
        }
        assets.push(ReleaseAsset {
            signed_feed: raw.to_owned(),
            download_url: format!("{REPO}/releases/download/v{version}/{name}"),
            name,
            size: Some(asset.size),
            digest: Some(digest),
        });
    }
    Ok(ParsedLatestRelease {
        name: Some(format!("Codev {version}")),
        published_at: Some(feed.published_at),
        notes: feed.notes,
        release_url: Some(format!("{REPO}/releases/tag/v{version}")),
        version,
        assets,
    })
}

pub(super) fn authorizes(raw: &str, manifest: &StagedManifest) -> bool {
    let Ok(feed) = parse(raw) else { return false };
    let matched = assets::select_release_asset_with_variant(
        manifest.install_mode, std::env::consts::ARCH, &feed.assets, assets::current_exe_prefers_opaque(),
    );
    feed.version == manifest.version && matched.is_some_and(|m| {
        m.asset.name == manifest.file_name && m.asset.name == manifest.asset_name
            && m.asset.size == Some(manifest.total_bytes) && m.expected_sha256 == manifest.sha256
    })
}

fn load(url: &str) -> Result<ParsedLatestRelease, String> {
    let mut raw = String::new();
    network::get(url, Duration::from_secs(10))?.take(LIMIT + 1)
        .read_to_string(&mut raw).map_err(|_| "无法读取更新清单")?;
    if raw.len() as u64 > LIMIT { return Err("更新清单过大".into()); }
    parse(&raw)
}

pub(super) fn fetch() -> Result<ParsedLatestRelease, String> {
    load(PRIMARY).or_else(|first| {
        load(network::MIRROR).map_err(|second| format!("检查更新失败：{first}；备用源：{second}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_untrusted_release() {
        assert!(parse(r#"{"payload":"{}","signature":"AAAA"}"#).is_err());
    }

    #[test]
    #[ignore = "requires network access to published release assets"]
    fn verify_published_feed() {
        use sha2::{Digest, Sha256};
        let source = std::env::var("CODEV_TEST_SOURCE").unwrap();
        let feed = load(match source.as_str() {
            "mirror" => network::MIRROR,
            "primary" => PRIMARY,
            _ => panic!("unknown feed"),
        }).unwrap();
        let matched = assets::select_release_asset(assets::InstallMode::WindowsNsis, "x86_64", &feed.assets).unwrap();
        let mut stream = network::get(&matched.asset.download_url, Duration::from_secs(90)).unwrap();
        let mut digest = Sha256::new();
        let count = std::io::copy(&mut stream, &mut digest).unwrap();
        assert_eq!(Some(count), matched.asset.size);
        assert_eq!(Some(format!("{:x}", digest.finalize())), matched.expected_sha256);
    }

    #[test]
    #[ignore = "requires a generated release manifest"]
    fn verify_release() {
        let raw = std::fs::read_to_string(std::env::var("CODEV_TEST_FEED").unwrap()).unwrap();
        let feed = parse(&raw).unwrap();
        assert_eq!(feed.version, env!("CARGO_PKG_VERSION"));
        assert!(parse(&raw.replace(&feed.version, "0.0.0")).is_err());
        let m = assets::select_release_asset(assets::InstallMode::WindowsNsis, "x86_64", &feed.assets).unwrap();
        let mut cached = StagedManifest {
            version: feed.version, install_mode: assets::InstallMode::WindowsNsis,
            asset_name: m.asset.name.clone(), file_name: m.asset.name,
            sha256: m.expected_sha256, sha256_verified: true, total_bytes: m.asset.size.unwrap(),
        };
        assert!(authorizes(&raw, &cached));
        cached.sha256 = Some("0".repeat(64));
        assert!(!authorizes(&raw, &cached));
    }
}
