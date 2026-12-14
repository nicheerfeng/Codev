//! Lightweight semantic version parsing, extraction, and ordering helpers.
//! Modeled after `cc-switch`'s version comparison rules (including u64 patch
//! segments for Codex timestamped tags and skipping `+local` dev builds).

use std::cmp::Ordering;

pub(super) fn is_dev_local(local: &str) -> bool {
    let bytes = local.as_bytes();
    // Matches git-describe style `<digits>.g<hex4+>`
    if let Some(dot) = bytes.iter().position(|&b| b == b'.') {
        if dot > 0
            && bytes[..dot].iter().all(u8::is_ascii_digit)
            && bytes.get(dot + 1) == Some(&b'g')
            && bytes.len() >= dot + 6
            && bytes[dot + 2..]
                .iter()
                .take_while(|b| b.is_ascii_hexdigit())
                .count()
                >= 4
        {
            return true;
        }
    }
    let lower = local.to_ascii_lowercase();
    lower.split('.').any(|seg| {
        matches!(
            seg,
            "canary" | "nightly" | "dev" | "dirty" | "snapshot"
        )
    })
}

pub(super) fn parse_semver(raw: &str) -> Option<([u64; 3], Vec<String>)> {
    let trimmed = raw.trim().strip_prefix('v').or_else(|| raw.trim().strip_prefix('V')).unwrap_or_else(|| raw.trim());
    if let Some((_, local)) = trimmed.split_once('+') {
        if is_dev_local(local) {
            return None;
        }
    }
    let core_and_pre = trimmed.split('+').next().unwrap_or("");
    let (core, pre) = match core_and_pre.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (core_and_pre, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let pre_segments = pre
        .map(|p| {
            p.split('.')
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    Some(([major, minor, patch], pre_segments))
}

pub(super) fn compare_semver(a: &str, b: &str) -> Option<Ordering> {
    let (ac, ap) = parse_semver(a)?;
    let (bc, bp) = parse_semver(b)?;
    for i in 0..3 {
        match ac[i].cmp(&bc[i]) {
            Ordering::Equal => continue,
            other => return Some(other),
        }
    }
    match (ap.is_empty(), bp.is_empty()) {
        (true, true) => return Some(Ordering::Equal),
        (true, false) => return Some(Ordering::Greater),
        (false, true) => return Some(Ordering::Less),
        (false, false) => {}
    }
    for (x, y) in ap.iter().zip(bp.iter()) {
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(xv), Ok(yv)) => xv.cmp(&yv),
            (Ok(_), Err(_)) => Ordering::Less,
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => x.as_str().cmp(y.as_str()),
        };
        if ord != Ordering::Equal {
            return Some(ord);
        }
    }
    Some(ap.len().cmp(&bp.len()))
}

pub(super) fn is_newer(latest: &str, current: &str) -> bool {
    compare_semver(current, latest) == Some(Ordering::Less)
}

/// Extract the first `X.Y.Z[-pre][+local]` token from CLI `--version` output or paths.
pub(super) fn extract_version(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // Scan d+.d+.d+
        let start = i;
        let mut dots = 0;
        let mut j = i;
        let mut valid_segment = true;
        let mut seg_len = 0;
        while j < bytes.len() {
            let b = bytes[j];
            if b.is_ascii_digit() {
                seg_len += 1;
                j += 1;
            } else if b == b'.' && dots < 2 && seg_len > 0 {
                dots += 1;
                seg_len = 0;
                j += 1;
            } else {
                break;
            }
        }
        if dots != 2 || seg_len == 0 {
            valid_segment = false;
        }
        if !valid_segment {
            i = j.max(i + 1);
            continue;
        }
        // Optional -prerelease and +build metadata
        for prefix in [b'-', b'+'] {
            if j < bytes.len() && bytes[j] == prefix {
                let mark = j;
                j += 1;
                while j < bytes.len()
                    && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'.' | b'-' | b'_'))
                {
                    j += 1;
                }
                if j == mark + 1 {
                    j = mark;
                }
            }
        }
        let candidate = &raw[start..j];
        if candidate.split('.').count() >= 3 {
            return Some(candidate.to_string());
        }
        i = j.max(i + 1);
    }
    None
}

#[allow(dead_code)]
pub(super) fn pick_max_version<'a>(versions: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    let mut best: Option<&'a str> = None;
    for v in versions {
        if parse_semver(v).is_none() {
            continue;
        }
        match best {
            None => best = Some(v),
            Some(current) if compare_semver(v, current) == Some(Ordering::Greater) => {
                best = Some(v);
            }
            _ => {}
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_compares_versions() {
        assert_eq!(extract_version("codex-cli 0.177.4"), Some("0.177.4".into()));
        assert_eq!(extract_version("1.7.0\n"), Some("1.7.0".into()));
        assert_eq!(
            extract_version("antigravity 1.5.30-beta.2"),
            Some("1.5.30-beta.2".into())
        );
        assert_eq!(
            compare_semver("0.177.4", "0.171.0"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_semver("0.1.2505172116", "0.177.4"),
            Some(Ordering::Less)
        );
        assert!(is_newer("0.177.4", "0.171.0"));
        assert!(!is_newer("0.177.4", "0.177.4"));
        assert!(parse_semver("0.22.1+238.g8211bb9").is_none());
    }
}
