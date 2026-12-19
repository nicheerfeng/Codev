pub mod apply;
pub mod assets;
mod feed;
mod network;

use apply::{
    compute_file_sha256, load_verified_staged_manifest, prune_old_staged_versions,
    sanitize_asset_filename, spawn_in_place_update, stage_cache_dir, version_stage_dir,
    write_manifest, StagedManifest,
};
use assets::{
    current_exe_prefers_opaque, detect_current_install_mode, is_newer_version, normalize_version,
    select_release_asset_with_variant, validate_download_url, InstallMode,
    MatchedAsset, ReleaseAsset, UpdaterPhase, UpdaterSnapshot,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const UPDATER_EVENT: &str = "codev://updater-state";

struct UpdaterInner {
    snapshot: UpdaterSnapshot,
    matched_asset: Option<MatchedAsset>,
    expected_sha256: Option<String>,
}

#[derive(Clone)]
pub struct UpdaterState {
    inner: Arc<Mutex<UpdaterInner>>,
    in_flight: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
}

impl Default for UpdaterState {
    fn default() -> Self {
        let current = normalize_version(env!("CARGO_PKG_VERSION"))
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
        Self {
            inner: Arc::new(Mutex::new(UpdaterInner {
                snapshot: UpdaterSnapshot::new(current, assets::InstallMode::ExternalManual),
                matched_asset: None,
                expected_sha256: None,
            })),
            in_flight: Arc::new(AtomicBool::new(false)),
            cancel_flag: Arc::new(AtomicBool::new(false)),
        }
    }
}

pub fn cleanup_startup_artifacts() {
    apply::cleanup_previous_swap_backup();
}

struct TaskGuard {
    flag: Arc<AtomicBool>,
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::Release);
    }
}

fn try_acquire_flight(flag: &Arc<AtomicBool>) -> Option<TaskGuard> {
    if flag
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        Some(TaskGuard {
            flag: Arc::clone(flag),
        })
    } else {
        None
    }
}

fn update_and_emit(
    app: &AppHandle,
    state: &UpdaterState,
    mutate: impl FnOnce(&mut UpdaterInner),
) -> UpdaterSnapshot {
    let snapshot = {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        mutate(&mut guard);
        guard.snapshot.clone()
    };
    let _ = app.emit(UPDATER_EVENT, &snapshot);
    snapshot
}

fn hydrate_idle_from_disk(state: &UpdaterState, identifier: &str) -> UpdaterSnapshot {
    let current = normalize_version(env!("CARGO_PKG_VERSION"))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
    let mode = detect_current_install_mode(identifier);
    let staged = if mode.can_in_place_update() {
        load_verified_staged_manifest(&current, mode)
    } else {
        None
    };

    let install_error = staged.as_ref().and_then(|(_, path)| apply::install_error(path));
    let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    guard.snapshot.current_version = current;
    guard.snapshot.install_mode = mode;
    guard.snapshot.can_in_place_update = mode.can_in_place_update();

    if matches!(guard.snapshot.phase, UpdaterPhase::Idle) {
        if let Some((manifest, staged_path)) = staged {
            guard.snapshot.phase = UpdaterPhase::Ready;
            guard.snapshot.error = install_error;
            guard.snapshot.latest_version = Some(manifest.version.clone());
            guard.snapshot.release_name = Some(format!("Codev v{}", manifest.version));
            guard.snapshot.asset_name = Some(manifest.asset_name);
            guard.snapshot.downloaded_bytes = manifest.total_bytes;
            guard.snapshot.total_bytes = Some(manifest.total_bytes);
            guard.snapshot.sha256_verified = manifest.sha256_verified;
            guard.snapshot.staged_path = Some(staged_path.to_string_lossy().to_string());
            guard.expected_sha256 = manifest.sha256;
        }
    }
    guard.snapshot.clone()
}

struct ParsedLatestRelease {
    version: String,
    name: Option<String>,
    published_at: Option<String>,
    notes: Option<String>,
    release_url: Option<String>,
    assets: Vec<ReleaseAsset>,
}

fn check_existing_staged_version(
    mode: InstallMode,
    version: &str,
    matched: &MatchedAsset,
) -> Option<(PathBuf, StagedManifest)> {
    let cache_root = stage_cache_dir().ok()?;
    let dir = version_stage_dir(&cache_root, mode, version).ok()?;
    let manifest_raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    let manifest = serde_json::from_str::<StagedManifest>(&manifest_raw).ok()?;
    if manifest.version != version
        || manifest.install_mode != mode
        || manifest.asset_name != matched.asset.name
        || !manifest.sha256_verified
    {
        return None;
    }
    // A release asset can be replaced without changing its filename or version.
    let expected = matched.expected_sha256.as_ref()?;
    if manifest.sha256.as_ref() != Some(expected) || manifest.file_name != matched.asset.name
        || matched.asset.size != Some(manifest.total_bytes) {
        return None;
    }
    let safe = sanitize_asset_filename(&manifest.file_name).ok()?;
    let staged = dir.join(safe);
    let meta = fs::metadata(&staged).ok()?;
    if !meta.is_file() || meta.len() != manifest.total_bytes || manifest.total_bytes == 0 {
        return None;
    }
    if compute_file_sha256(&staged).ok().as_deref() != Some(expected.as_str()) {
        return None;
    }
    Some((staged, manifest))
}

fn run_download_blocking(
    app: &AppHandle,
    state: &UpdaterState,
    install_mode: InstallMode,
    version: &str,
    matched: &MatchedAsset,
) -> UpdaterSnapshot {
    if let Err(err) = validate_download_url(&matched.asset.download_url) {
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some(err);
        });
    }

    state.cancel_flag.store(false, Ordering::Release);
    let total_hint = matched.asset.size;
    update_and_emit(app, state, |inner| {
        inner.snapshot.phase = UpdaterPhase::Downloading;
        inner.snapshot.downloaded_bytes = 0;
        inner.snapshot.total_bytes = total_hint;
        inner.snapshot.sha256_verified = false;
        inner.snapshot.staged_path = None;
        inner.snapshot.error = None;
    });

    let safe_name = match sanitize_asset_filename(&matched.asset.name) {
        Ok(name) => name,
        Err(err) => {
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Error;
                inner.snapshot.error = Some(err);
            });
        }
    };

    let Some(expected_sha256) = matched.expected_sha256.clone() else {
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some(
                "未获取到发行包的 SHA-256 校验值，已拒绝原地更新；请前往 Release 页面手动核验下载"
                    .to_string(),
            );
        });
    };
    let cache_root = match stage_cache_dir() {
        Ok(dir) => dir,
        Err(err) => {
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Error;
                inner.snapshot.error = Some(err);
            });
        }
    };
    let version_dir = match version_stage_dir(&cache_root, install_mode, version) {
        Ok(dir) => dir,
        Err(err) => {
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Error;
                inner.snapshot.error = Some(err);
            });
        }
    };
    let part_path = version_dir.join(format!("{safe_name}.part"));
    let final_path = version_dir.join(&safe_name);

    let mut reader = match network::get(
        &matched.asset.download_url,
        Duration::from_secs(300),
    ) {
        Ok(resp) => resp,
        Err(err) => {
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Error;
                inner.snapshot.error = Some(format!("下载更新包失败：{err}"));
            });
        }
    };

    let total_bytes = total_hint;

    let mut file = match fs::File::create(&part_path) {
        Ok(f) => f,
        Err(err) => {
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Error;
                inner.snapshot.error = Some(format!("创建本地缓存文件失败：{err}"));
            });
        }
    };

    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    loop {
        if state.cancel_flag.load(Ordering::Acquire) {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return update_and_emit(app, state, |inner| {
                inner.snapshot.phase = UpdaterPhase::Available;
                inner.snapshot.downloaded_bytes = 0;
                inner.snapshot.error = None;
            });
        }

        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if total_bytes.is_some_and(|total| downloaded + n as u64 > total) {
                    drop(file);
                    let _ = fs::remove_file(&part_path);
                    return update_and_emit(app, state, |inner| {
                        inner.snapshot.phase = UpdaterPhase::Error;
                        inner.snapshot.error = Some("安装包超过签名清单声明的大小".into());
                    });
                }
                if let Err(err) = file.write_all(&buf[..n]) {
                    drop(file);
                    let _ = fs::remove_file(&part_path);
                    return update_and_emit(app, state, |inner| {
                        inner.snapshot.phase = UpdaterPhase::Error;
                        inner.snapshot.error = Some(format!("写入更新缓存失败：{err}"));
                    });
                }
                hasher.update(&buf[..n]);
                downloaded += n as u64;
                if last_emit.elapsed() >= Duration::from_millis(150) {
                    update_and_emit(app, state, |inner| {
                        inner.snapshot.downloaded_bytes = downloaded;
                        inner.snapshot.total_bytes = total_bytes;
                    });
                    last_emit = Instant::now();
                }
            }
            Err(err) => {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return update_and_emit(app, state, |inner| {
                    inner.snapshot.phase = UpdaterPhase::Error;
                    inner.snapshot.error = Some(format!("读取更新流中断：{err}"));
                });
            }
        }
    }

    if let Err(err) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&part_path);
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some(format!("刷新缓存文件失败：{err}"));
        });
    }
    drop(file);

    if downloaded == 0 || total_bytes.is_some_and(|expected| downloaded != expected) {
        let _ = fs::remove_file(&part_path);
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some("安装包下载大小不完整".to_string());
        });
    }

    let actual_sha256: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if actual_sha256 != expected_sha256 {
        let _ = fs::remove_file(&part_path);
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some("更新包 SHA-256 校验失败，已清理缓存".to_string());
        });
    }

    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    if let Err(err) = fs::rename(&part_path, &final_path) {
        let _ = fs::remove_file(&part_path);
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some(format!("落盘安装包失败：{err}"));
        });
    }

    let manifest = StagedManifest {
        version: version.to_string(),
        install_mode,
        asset_name: matched.asset.name.clone(),
        file_name: safe_name,
        sha256: Some(actual_sha256.clone()),
        sha256_verified: true,
        total_bytes: downloaded,
    };
    let save = fs::write(version_dir.join("signed-release.json"), &matched.asset.signed_feed)
        .map_err(|e| format!("保存签名清单失败：{e}"))
        .and_then(|_| write_manifest(&version_dir, &manifest));
    if let Err(err) = save {
        let _ = fs::remove_file(&final_path);
        return update_and_emit(app, state, |inner| {
            inner.snapshot.phase = UpdaterPhase::Error;
            inner.snapshot.error = Some(err);
        });
    }
    prune_old_staged_versions(&cache_root, install_mode, version);

    update_and_emit(app, state, |inner| {
        inner.snapshot.phase = UpdaterPhase::Ready;
        inner.snapshot.downloaded_bytes = downloaded;
        inner.snapshot.total_bytes = Some(downloaded);
        inner.snapshot.sha256_verified = true;
        inner.snapshot.staged_path = Some(final_path.to_string_lossy().to_string());
        inner.snapshot.error = None;
        inner.expected_sha256 = Some(actual_sha256);
    })
}

#[tauri::command]
pub async fn updater_get_state(
    app: AppHandle,
    state: tauri::State<'_, UpdaterState>,
) -> Result<UpdaterSnapshot, String> {
    let state_cloned = state.inner().clone();
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || hydrate_idle_from_disk(&state_cloned, &identifier))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    state: tauri::State<'_, UpdaterState>,
    auto_download: bool,
) -> Result<UpdaterSnapshot, String> {
    let state_cloned = state.inner().clone();
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(_guard) = try_acquire_flight(&state_cloned.in_flight) else {
            return hydrate_idle_from_disk(&state_cloned, &identifier);
        };

        let current_snap = hydrate_idle_from_disk(&state_cloned, &identifier);
        if current_snap.phase == UpdaterPhase::Installing {
            return current_snap;
        }
        let current_version = current_snap.current_version.clone();
        let install_mode = current_snap.install_mode;

        update_and_emit(&app, &state_cloned, |inner| {
            inner.snapshot.phase = UpdaterPhase::Checking;
            inner.snapshot.error = None;
        });

        let release = match feed::fetch() {
            Ok(r) => r,
            Err(err) => {
                return update_and_emit(&app, &state_cloned, |inner| {
                    inner.snapshot.phase = UpdaterPhase::Error;
                    inner.snapshot.error = Some(err);
                });
            }
        };

        if !is_newer_version(&release.version, &current_version) {
            return update_and_emit(&app, &state_cloned, |inner| {
                inner.snapshot.phase = UpdaterPhase::UpToDate;
                inner.snapshot.latest_version = Some(release.version);
                inner.snapshot.release_name = release.name;
                inner.snapshot.published_at = release.published_at;
                inner.snapshot.notes = release.notes;
                inner.snapshot.release_url = release.release_url;
                inner.snapshot.asset_name = None;
                inner.snapshot.downloaded_bytes = 0;
                inner.snapshot.total_bytes = None;
                inner.snapshot.staged_path = None;
                inner.snapshot.sha256_verified = false;
                inner.snapshot.error = None;
                inner.matched_asset = None;
            });
        }

        let prefer_opaque = current_exe_prefers_opaque();
        let matched = select_release_asset_with_variant(
            install_mode,
            std::env::consts::ARCH,
            &release.assets,
            prefer_opaque,
        );
        if let Some(ref m) = matched {
            if let Some((staged_path, manifest)) =
                check_existing_staged_version(install_mode, &release.version, m)
            {
                let install_error = apply::install_error(&staged_path);
                return update_and_emit(&app, &state_cloned, |inner| {
                    inner.snapshot.phase = UpdaterPhase::Ready;
                    inner.snapshot.latest_version = Some(release.version);
                    inner.snapshot.release_name = release.name;
                    inner.snapshot.published_at = release.published_at;
                    inner.snapshot.notes = release.notes;
                    inner.snapshot.release_url = release.release_url;
                    inner.snapshot.asset_name = Some(manifest.asset_name);
                    inner.snapshot.downloaded_bytes = manifest.total_bytes;
                    inner.snapshot.total_bytes = Some(manifest.total_bytes);
                    inner.snapshot.sha256_verified = manifest.sha256_verified;
                    inner.snapshot.staged_path = Some(staged_path.to_string_lossy().to_string());
                    inner.snapshot.error = install_error;
                    inner.expected_sha256 = manifest.sha256;
                    inner.matched_asset = matched;
                });
            }
        }

        let snap = update_and_emit(&app, &state_cloned, |inner| {
            inner.snapshot.phase = UpdaterPhase::Available;
            inner.snapshot.latest_version = Some(release.version.clone());
            inner.snapshot.release_name = release.name;
            inner.snapshot.published_at = release.published_at;
            inner.snapshot.notes = release.notes;
            inner.snapshot.release_url = release.release_url;
            inner.snapshot.can_in_place_update = matched.is_some();
            inner.snapshot.asset_name = matched.as_ref().map(|m| m.asset.name.clone());
            inner.snapshot.downloaded_bytes = 0;
            inner.snapshot.total_bytes = matched.as_ref().and_then(|m| m.asset.size);
            inner.snapshot.staged_path = None;
            inner.snapshot.sha256_verified = false;
            inner.snapshot.error = None;
            inner.matched_asset = matched.clone();
        });

        if auto_download && install_mode.can_in_place_update() {
            if let Some(ref m) = matched {
                return run_download_blocking(&app, &state_cloned, install_mode, &release.version, m);
            }
        }
        snap
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn updater_download(
    app: AppHandle,
    state: tauri::State<'_, UpdaterState>,
) -> Result<UpdaterSnapshot, String> {
    let state_cloned = state.inner().clone();
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(_guard) = try_acquire_flight(&state_cloned.in_flight) else {
            return hydrate_idle_from_disk(&state_cloned, &identifier);
        };

        let (version, matched, current_snap) = {
            let guard = state_cloned.inner.lock().unwrap_or_else(|e| e.into_inner());
            (
                guard.snapshot.latest_version.clone(),
                guard.matched_asset.clone(),
                guard.snapshot.clone(),
            )
        };

        let (Some(version), Some(matched)) = (version, matched) else {
            return current_snap;
        };
        if !current_snap.can_in_place_update || current_snap.phase != UpdaterPhase::Available {
            return current_snap;
        }

        run_download_blocking(
            &app,
            &state_cloned,
            current_snap.install_mode,
            &version,
            &matched,
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn updater_cancel_download(
    state: tauri::State<'_, UpdaterState>,
) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub async fn updater_install_and_restart(
    app: AppHandle,
    state: tauri::State<'_, UpdaterState>,
) -> Result<(), String> {
    let state_cloned = state.inner().clone();
    let app_for_blocking = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let _flight = try_acquire_flight(&state_cloned.in_flight)
            .ok_or_else(|| "其他更新操作尚未结束，请稍后重试".to_string())?;
        let (snapshot, expected_sha) = {
            let guard = state_cloned.inner.lock().unwrap_or_else(|e| e.into_inner());
            (guard.snapshot.clone(), guard.expected_sha256.clone())
        };

        if snapshot.phase != UpdaterPhase::Ready {
            return Err("更新尚未下载就绪".to_string());
        }
        if !snapshot.sha256_verified {
            return Err("更新包未通过 SHA-256 校验，禁止原地覆盖安装".to_string());
        }
        let expected = expected_sha
            .ok_or_else(|| "缺少更新包 SHA-256 摘要，请重新下载".to_string())?;
        let version = snapshot.latest_version.as_deref()
            .ok_or_else(|| "缺少目标版本".to_string())?;
        let staged = snapshot.staged_path
            .map(PathBuf::from)
            .ok_or_else(|| "找不到已下载的更新安装包".to_string())?;

        let actual = compute_file_sha256(&staged)?;
        if actual != expected {
            return Err("本地预下载安装包校验失败，请重新下载".to_string());
        }
        update_and_emit(&app_for_blocking, &state_cloned, |inner| {
            inner.snapshot.phase = UpdaterPhase::Installing;
            inner.snapshot.error = None;
        });
        if let Err(error) = spawn_in_place_update(snapshot.install_mode, &staged, version, std::process::id()) {
            update_and_emit(&app_for_blocking, &state_cloned, |inner| {
                inner.snapshot.phase = UpdaterPhase::Ready;
                inner.snapshot.error = Some(error.clone());
            });
            return Err(error);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;

    crate::quit_app(&app);
    Ok(())
}
