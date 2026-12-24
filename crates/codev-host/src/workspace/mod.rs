//! Shared workspace path resolution, authorization registry, and WSL path helpers.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

// Short TTL keeps the auth-check TOCTOU window tight while still coalescing the
// burst of canonicalize calls within a single panel refresh (~100ms).
const CANONICAL_TTL: Duration = Duration::from_secs(1);
const CANONICAL_CACHE_CAP: usize = 256;

struct CanonicalEntry {
    canonical: PathBuf,
    inserted_at: Instant,
}

#[derive(Default)]
pub struct WorkspaceRegistry {
    roots: Mutex<HashSet<PathBuf>>,
    canonical_cache: Mutex<HashMap<PathBuf, CanonicalEntry>>,
}

impl WorkspaceRegistry {
    pub fn authorize<P: AsRef<Path>>(&self, path: P) -> std::io::Result<PathBuf> {
        let canonical = std::fs::canonicalize(path.as_ref())?;
        let mut set = self.roots.lock().expect("workspace registry poisoned");
        set.insert(canonical.clone());
        Ok(canonical)
    }

    pub fn is_authorized(&self, target: &Path) -> bool {
        let set = self.roots.lock().expect("workspace registry poisoned");
        set.iter().any(|root| target.starts_with(root))
    }

    pub fn roots(&self) -> Vec<PathBuf> {
        let set = self.roots.lock().expect("workspace registry poisoned");
        set.iter().cloned().collect()
    }

    /// Canonicalizes an existing path (or its nearest existing ancestor for creation targets)
    /// and verifies it stays strictly within an authorized workspace root.
    pub fn authorize_existing_or_parent(&self, target: &Path) -> Result<PathBuf, String> {
        let canonical = if target.exists() {
            self.canonicalize_cached(target)
                .map_err(|e| format!("无法访问路径 {}: {e}", target.display()))?
        } else {
            let mut cur = target;
            let mut tail = Vec::new();
            while !cur.exists() {
                let name = cur
                    .file_name()
                    .ok_or_else(|| format!("无效路径：{}", target.display()))?;
                tail.push(name.to_os_string());
                cur = cur
                    .parent()
                    .ok_or_else(|| format!("无效父目录：{}", target.display()))?;
            }
            let mut base = self
                .canonicalize_cached(cur)
                .map_err(|e| format!("无法访问父目录 {}: {e}", cur.display()))?;
            for part in tail.into_iter().rev() {
                if part == ".." {
                    return Err("路径不允许包含上级穿越组件".into());
                }
                base.push(part);
            }
            base
        };
        if !self.is_authorized(&canonical) {
            return Err(format!(
                "路径超出已授权工作区范围：{}",
                to_canon(&canonical)
            ));
        }
        Ok(canonical)
    }

    pub fn canonicalize_cached<P: AsRef<Path>>(&self, path: P) -> std::io::Result<PathBuf> {
        let key = path.as_ref().to_path_buf();
        {
            let cache = self
                .canonical_cache
                .lock()
                .expect("canonical cache poisoned");
            if let Some(entry) = cache.get(&key) {
                if entry.inserted_at.elapsed() < CANONICAL_TTL {
                    return Ok(entry.canonical.clone());
                }
            }
        }
        let canonical = std::fs::canonicalize(&key)?;
        let mut cache = self
            .canonical_cache
            .lock()
            .expect("canonical cache poisoned");
        if cache.len() >= CANONICAL_CACHE_CAP {
            cache.retain(|_, entry| entry.inserted_at.elapsed() < CANONICAL_TTL);
            if cache.len() >= CANONICAL_CACHE_CAP {
                cache.clear();
            }
        }
        cache.insert(
            key,
            CanonicalEntry {
                canonical: canonical.clone(),
                inserted_at: Instant::now(),
            },
        );
        Ok(canonical)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WorkspaceEnv {
    #[default]
    Local,
    Wsl {
        distro: String,
    },
}

impl WorkspaceEnv {
    pub fn from_option(workspace: Option<Self>) -> Self {
        workspace.unwrap_or_default()
    }

    pub fn is_wsl(&self) -> bool {
        matches!(self, Self::Wsl { .. })
    }
}

/// Normalizes a canonical filesystem path into forward-slash display form.
pub fn to_canon(p: impl AsRef<Path>) -> String {
    crate::util::to_canon(p)
}

#[cfg(windows)]
pub fn resolve_path(path: &str, workspace: &WorkspaceEnv) -> PathBuf {
    match workspace {
        WorkspaceEnv::Local => {
            if is_drive_letter_path(path) {
                return PathBuf::from(format!("{path}/"));
            }
            PathBuf::from(path)
        }
        WorkspaceEnv::Wsl { distro } => wsl_path_to_host(distro, path),
    }
}

#[cfg(not(windows))]
pub fn resolve_path(path: &str, _workspace: &WorkspaceEnv) -> PathBuf {
    PathBuf::from(path)
}

#[cfg(windows)]
fn is_drive_letter_path(path: &str) -> bool {
    let mut chars = path.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
        && chars.next() == Some(':')
        && chars.next().is_none()
}

#[cfg(windows)]
pub fn is_safe_distro_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 255 {
        return false;
    }
    if name == "." || name == ".." || name.starts_with('.') {
        return false;
    }
    name.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' '))
        && !name.contains("..")
}

#[cfg(windows)]
pub fn validate_wsl_distro_name(distro: &str) -> Result<(), String> {
    if is_safe_distro_name(distro) {
        Ok(())
    } else {
        Err(format!("unsafe WSL distro name: {distro}"))
    }
}

#[cfg(windows)]
pub fn wsl_drvfs_to_windows(path: &str) -> Option<PathBuf> {
    let normalized = path.replace('\\', "/");
    let rest = normalized.strip_prefix("/mnt/")?;
    let mut parts = rest.splitn(2, '/');
    let drive = parts.next()?;
    if drive.len() != 1 {
        return None;
    }
    let drive = drive.chars().next()?;
    if !drive.is_ascii_alphabetic() {
        return None;
    }
    let suffix = parts.next().unwrap_or("").replace('/', "\\");
    let mut host = format!("{}:\\", drive.to_ascii_uppercase());
    if !suffix.is_empty() {
        host.push_str(&suffix);
    }
    Some(PathBuf::from(host))
}

#[cfg(windows)]
pub fn wsl_path_to_unc(distro: &str, path: &str) -> PathBuf {
    if !is_safe_distro_name(distro) {
        return PathBuf::from(r"\\wsl.localhost\__codev_invalid_distro__");
    }
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_start_matches('/');
    let primary = PathBuf::from(format!(
        r"\\wsl.localhost\{}\{}",
        distro,
        trimmed.replace('/', r"\")
    ));
    if primary.exists() {
        return primary;
    }
    PathBuf::from(format!(r"\\wsl$\{}\{}", distro, trimmed.replace('/', r"\")))
}

#[cfg(windows)]
pub fn wsl_path_to_host(distro: &str, path: &str) -> PathBuf {
    wsl_drvfs_to_windows(path).unwrap_or_else(|| wsl_path_to_unc(distro, path))
}

/// Lists browseable top-level roots on the host for remote directory pickers
/// (Windows drive letters + user home; Unix `/` + user home).
pub fn list_host_roots() -> Vec<String> {
    let mut roots = Vec::new();
    if let Some(home) = dirs::home_dir() {
        roots.push(to_canon(&home));
    }
    #[cfg(windows)]
    {
        for letter in b'A'..=b'Z' {
            let candidate = format!("{}:/", letter as char);
            if Path::new(&candidate).is_dir() && !roots.iter().any(|r| r.eq_ignore_ascii_case(&candidate)) {
                roots.push(candidate);
            }
        }
    }
    #[cfg(not(windows))]
    {
        if !roots.iter().any(|r| r == "/") {
            roots.push("/".to_string());
        }
    }
    roots
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn authorize_existing_or_parent_blocks_outside_and_allows_children() {
        let dir = TempDir::new().unwrap();
        let allowed = dir.path().join("allowed");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let reg = WorkspaceRegistry::default();
        reg.authorize(&allowed).unwrap();

        assert!(reg.authorize_existing_or_parent(&allowed.join("new.txt")).is_ok());
        assert!(reg.authorize_existing_or_parent(&allowed.join("a/b/c.txt")).is_ok());
        assert!(reg.authorize_existing_or_parent(&outside.join("secret.txt")).is_err());
        assert!(reg.authorize_existing_or_parent(&allowed.join("../outside/secret.txt")).is_err());
    }
}
