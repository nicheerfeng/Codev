use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const APPEARANCES_DIR: &str = "bot-appearances";
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_SPRITE_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAppearancePack {
    pub id: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// "image" (L2 PNG/WebP/GIF/SVG) or "sprite" (L3 Codex Pets sprite sheet)
    pub kind: String,
    /// "managed" (<appData>/bot-appearances) or "codex" (~/.codex/pets read-only)
    pub source: String,
    pub asset_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sprite_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cols: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pixelated: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImagePackManifest {
    id: String,
    display_name: String,
    #[serde(default)]
    description: Option<String>,
    asset_file: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexPetManifest {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    sprite_version_number: Option<u32>,
    #[serde(default)]
    spritesheet_path: Option<String>,
    #[serde(default)]
    cols: Option<u32>,
    #[serde(default)]
    rows: Option<u32>,
    #[serde(default)]
    fps: Option<u32>,
    #[serde(default)]
    pixelated: Option<bool>,
}

fn appearances_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join(APPEARANCES_DIR))
}

fn is_safe_relative_file(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return false;
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return false;
    }
    path.components().all(|c| {
        matches!(c, Component::Normal(_) | Component::CurDir)
    })
}

fn is_safe_pack_id(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.contains('\0')
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn slugify(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if (ch == '-' || ch == '_' || ch == ' ') && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 32 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "custom".to_string()
    } else {
        trimmed.to_string()
    }
}

fn load_image_pack(dir: &Path) -> Option<BotAppearancePack> {
    let manifest_path = dir.join("pack.json");
    let raw = std::fs::read_to_string(&manifest_path).ok()?;
    let manifest: ImagePackManifest = serde_json::from_str(&raw).ok()?;
    if !is_safe_relative_file(&manifest.asset_file) {
        return None;
    }
    let asset = dir.join(&manifest.asset_file);
    if !asset.is_file() {
        return None;
    }
    Some(BotAppearancePack {
        id: manifest.id,
        display_name: manifest.display_name,
        description: manifest.description,
        kind: "image".to_string(),
        source: "managed".to_string(),
        asset_path: asset.to_string_lossy().into_owned(),
        sprite_version: None,
        cols: None,
        rows: None,
        fps: None,
        pixelated: None,
    })
}

fn load_codex_pet_pack(dir: &Path, source: &str, id_override: Option<String>) -> Option<BotAppearancePack> {
    let manifest_path = dir.join("pet.json");
    let raw = std::fs::read_to_string(&manifest_path).ok()?;
    let manifest: CodexPetManifest = serde_json::from_str(&raw).ok()?;
    let sheet_rel = manifest.spritesheet_path.unwrap_or_else(|| "spritesheet.webp".to_string());
    if !is_safe_relative_file(&sheet_rel) {
        return None;
    }
    let asset = dir.join(&sheet_rel);
    if !asset.is_file() {
        return None;
    }
    let folder_name = dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("pet")
        .to_string();
    let version = manifest.sprite_version_number.unwrap_or(2).clamp(1, 2);
    let cols = manifest.cols.unwrap_or(8).clamp(1, 32);
    let default_rows = if version >= 2 { 11 } else { 9 };
    let rows = manifest.rows.unwrap_or(default_rows).clamp(1, 32);
    let fps = manifest.fps.unwrap_or(8).clamp(1, 24);
    let id = id_override.unwrap_or_else(|| {
        let base = manifest.id.unwrap_or_else(|| folder_name.clone());
        if source == "codex" {
            format!("codex:{}", slugify(&base))
        } else {
            folder_name.clone()
        }
    });
    Some(BotAppearancePack {
        id,
        display_name: manifest.display_name.unwrap_or(folder_name),
        description: manifest.description,
        kind: "sprite".to_string(),
        source: source.to_string(),
        asset_path: asset.to_string_lossy().into_owned(),
        sprite_version: Some(version),
        cols: Some(cols),
        rows: Some(rows),
        fps: Some(fps),
        pixelated: manifest.pixelated,
    })
}

fn scan_managed_dir(root: &Path) -> Vec<BotAppearancePack> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut packs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let folder_id = entry.file_name().to_string_lossy().into_owned();
        if path.join("pack.json").is_file() {
            if let Some(mut pack) = load_image_pack(&path) {
                pack.id = folder_id;
                packs.push(pack);
            }
        } else if path.join("pet.json").is_file() {
            if let Some(pack) = load_codex_pet_pack(&path, "managed", Some(folder_id)) {
                packs.push(pack);
            }
        }
    }
    packs
}

fn scan_codex_pets_dir() -> Vec<BotAppearancePack> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let root = home.join(".codex").join("pets");
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut packs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && path.join("pet.json").is_file() {
            if let Some(pack) = load_codex_pet_pack(&path, "codex", None) {
                packs.push(pack);
            }
        }
    }
    packs
}

#[tauri::command]
pub async fn bot_appearances_dir(app: tauri::AppHandle) -> Result<String, String> {
    let root = appearances_root(&app)?;
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        Ok(root.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bot_appearances_list(
    app: tauri::AppHandle,
    include_codex_pets: Option<bool>,
) -> Result<Vec<BotAppearancePack>, String> {
    let root = appearances_root(&app)?;
    let include_codex = include_codex_pets.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        let mut packs = scan_managed_dir(&root);
        if include_codex {
            packs.extend(scan_codex_pets_dir());
        }
        packs.sort_by(|a, b| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()));
        Ok(packs)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bot_appearance_import_image(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<BotAppearancePack, String> {
    let root = appearances_root(&app)?;
    tokio::task::spawn_blocking(move || -> Result<BotAppearancePack, String> {
        let src = PathBuf::from(source_path.trim());
        if !src.is_file() {
            return Err("所选图片文件不存在".to_string());
        }
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .ok_or_else(|| "不支持的图片格式".to_string())?;
        if !matches!(ext.as_str(), "png" | "webp" | "gif" | "jpg" | "jpeg" | "svg") {
            return Err("仅支持 PNG / WebP / GIF / JPG / SVG 图片".to_string());
        }
        let meta = std::fs::metadata(&src).map_err(|e| e.to_string())?;
        if meta.len() > MAX_IMAGE_BYTES {
            return Err("图片大小超过 20 MiB 上限".to_string());
        }
        let stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom")
            .to_string();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let id = format!("img-{}-{ts}", slugify(&stem));
        let dest_dir = root.join(&id);
        std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
        let asset_file = format!("asset.{ext}");
        let dest_asset = dest_dir.join(&asset_file);
        std::fs::copy(&src, &dest_asset).map_err(|e| e.to_string())?;

        let manifest = serde_json::json!({
            "id": id,
            "displayName": stem,
            "description": "自定义上传图片",
            "assetFile": asset_file,
        });
        std::fs::write(
            dest_dir.join("pack.json"),
            serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;

        Ok(BotAppearancePack {
            id,
            display_name: stem,
            description: Some("自定义上传图片".to_string()),
            kind: "image".to_string(),
            source: "managed".to_string(),
            asset_path: dest_asset.to_string_lossy().into_owned(),
            sprite_version: None,
            cols: None,
            rows: None,
            fps: None,
            pixelated: None,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bot_appearance_import_pet_dir(
    app: tauri::AppHandle,
    source_dir: String,
) -> Result<BotAppearancePack, String> {
    let root = appearances_root(&app)?;
    tokio::task::spawn_blocking(move || -> Result<BotAppearancePack, String> {
        let src_dir = PathBuf::from(source_dir.trim());
        if !src_dir.is_dir() {
            return Err("所选桌宠目录不存在".to_string());
        }
        let manifest_path = src_dir.join("pet.json");
        if !manifest_path.is_file() {
            return Err("目录中未找到 pet.json（兼容 Codex Pets v1/v2 格式）".to_string());
        }
        let raw_manifest = std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
        let parsed: CodexPetManifest =
            serde_json::from_str(&raw_manifest).map_err(|e| format!("pet.json 解析失败: {e}"))?;
        let sheet_rel = parsed
            .spritesheet_path
            .clone()
            .unwrap_or_else(|| "spritesheet.webp".to_string());
        if !is_safe_relative_file(&sheet_rel) {
            return Err("pet.json 中的 spritesheetPath 不安全".to_string());
        }
        let src_sheet = src_dir.join(&sheet_rel);
        if !src_sheet.is_file() {
            return Err(format!("缺少精灵图文件: {sheet_rel}"));
        }
        let meta = std::fs::metadata(&src_sheet).map_err(|e| e.to_string())?;
        if meta.len() > MAX_SPRITE_BYTES {
            return Err("精灵图大小超过 25 MiB 上限".to_string());
        }
        let base_id = parsed
            .id
            .as_deref()
            .or_else(|| src_dir.file_name().and_then(|s| s.to_str()))
            .unwrap_or("pet");
        let pack_id = format!("pet-{}", slugify(base_id));
        let dest_dir = root.join(&pack_id);
        let dest_sheet = dest_dir.join(&sheet_rel);
        if let Some(parent) = dest_sheet.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(&manifest_path, dest_dir.join("pet.json")).map_err(|e| e.to_string())?;
        std::fs::copy(&src_sheet, &dest_sheet).map_err(|e| e.to_string())?;

        load_codex_pet_pack(&dest_dir, "managed", Some(pack_id))
            .ok_or_else(|| "导入桌宠包后无法读取".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bot_appearance_delete(app: tauri::AppHandle, pack_id: String) -> Result<(), String> {
    if !is_safe_pack_id(&pack_id) {
        return Err("无效的外观包 ID".to_string());
    }
    let root = appearances_root(&app)?;
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let target = root.join(&pack_id);
        if target.is_dir() {
            std::fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_paths_and_pack_ids() {
        assert!(is_safe_relative_file("spritesheet.webp"));
        assert!(is_safe_relative_file("assets/sheet.png"));
        assert!(!is_safe_relative_file("../secret.png"));
        assert!(!is_safe_relative_file("/etc/passwd"));
        assert!(!is_safe_relative_file(""));

        assert!(is_safe_pack_id("img-cat-123"));
        assert!(is_safe_pack_id("pet-neko_v2"));
        assert!(!is_safe_pack_id("../oops"));
        assert!(!is_safe_pack_id("a/b"));
        assert!(!is_safe_pack_id("a\\b"));
    }

    #[test]
    fn parses_codex_pet_v2_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let sheet = dir.path().join("spritesheet.webp");
        std::fs::write(&sheet, b"fake").unwrap();
        std::fs::write(
            dir.path().join("pet.json"),
            r#"{"id":"neko","displayName":"Neko","spriteVersionNumber":2,"spritesheetPath":"spritesheet.webp"}"#,
        )
        .unwrap();
        let pack = load_codex_pet_pack(dir.path(), "codex", None).unwrap();
        assert_eq!(pack.id, "codex:neko");
        assert_eq!(pack.kind, "sprite");
        assert_eq!(pack.cols, Some(8));
        assert_eq!(pack.rows, Some(11));
        assert_eq!(pack.sprite_version, Some(2));
    }
}
