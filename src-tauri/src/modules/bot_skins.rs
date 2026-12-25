use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const APPEARANCES_DIR: &str = "bot-appearances";
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_SPRITE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_WIDGET_HTML_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotAppearancePack {
    pub id: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// "image" (L2 circular image), "sprite" (L3 Codex sprite sheet), or "widget" (L4 sandboxed skin.html)
    pub kind: String,
    /// "managed" (<appData>/bot-appearances) or "codex" (~/.codex/pets read-only)
    pub source: String,
    pub asset_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html_content: Option<String>,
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
struct WidgetPackManifest {
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    description: Option<String>,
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
    path.components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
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

fn normalize_display_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    trimmed.chars().take(20).collect()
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

fn parse_png_dims(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((w, h))
}

fn parse_gif_dims(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 10 || (&bytes[0..6] != b"GIF87a" && &bytes[0..6] != b"GIF89a") {
        return None;
    }
    let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
    let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
    Some((w, h))
}

fn parse_webp_dims(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    match &bytes[12..16] {
        b"VP8X" if bytes.len() >= 30 => {
            let w = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]) + 1;
            let h = u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]) + 1;
            Some((w, h))
        }
        b"VP8L" if bytes.len() >= 25 && bytes[20] == 0x2f => {
            let b0 = bytes[21] as u32;
            let b1 = bytes[22] as u32;
            let b2 = bytes[23] as u32;
            let b3 = bytes[24] as u32;
            let w = (b0 | ((b1 & 0x3f) << 8)) + 1;
            let h = ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) + 1;
            Some((w, h))
        }
        b"VP8 " if bytes.len() >= 30 && &bytes[23..26] == b"\x9d\x01\x2a" => {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3fff) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3fff) as u32;
            Some((w, h))
        }
        _ => None,
    }
}

fn inspect_image_header(bytes: &[u8], ext: &str) -> Result<Option<(u32, u32)>, String> {
    match ext {
        "png" => {
            let dims = parse_png_dims(bytes).ok_or_else(|| "PNG 文件头无效或已损坏".to_string())?;
            if dims.0 == 0 || dims.1 == 0 {
                return Err("PNG 图片尺寸无效".to_string());
            }
            Ok(Some(dims))
        }
        "gif" => {
            let dims = parse_gif_dims(bytes).ok_or_else(|| "GIF 文件头无效或已损坏".to_string())?;
            if dims.0 == 0 || dims.1 == 0 {
                return Err("GIF 图片尺寸无效".to_string());
            }
            Ok(Some(dims))
        }
        "webp" => {
            if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
                return Err("WebP 文件头无效或已损坏".to_string());
            }
            Ok(parse_webp_dims(bytes))
        }
        "jpg" | "jpeg" => {
            if bytes.len() < 3 || &bytes[0..3] != b"\xff\xd8\xff" {
                return Err("JPEG 文件头无效或已损坏".to_string());
            }
            Ok(None)
        }
        "svg" => {
            let text = std::str::from_utf8(bytes)
                .map_err(|_| "SVG 文件不是有效的 UTF-8 文本".to_string())?;
            let lower = text.to_ascii_lowercase();
            if !lower.contains("<svg") {
                return Err("SVG 文件缺少 <svg> 根节点".to_string());
            }
            if lower.contains("<script") || lower.contains("javascript:") {
                return Err("SVG 包含不安全的脚本内容，已拒绝导入".to_string());
            }
            Ok(None)
        }
        _ => Err("仅支持 PNG / WebP / GIF / JPG / SVG 图片".to_string()),
    }
}

fn validate_sprite_dimensions(dims: (u32, u32), cols: u32, rows: u32) -> Result<(), String> {
    let (w, h) = dims;
    let min_w = cols.saturating_mul(16);
    let min_h = rows.saturating_mul(16);
    if w < min_w || h < min_h {
        return Err(format!(
            "精灵图尺寸过小（{w}×{h}），按 {cols}×{rows} 网格至少需要 {min_w}×{min_h}；若为普通单图，请改用「上传图片…」"
        ));
    }
    let cell_w = w as f64 / cols.max(1) as f64;
    let cell_h = h as f64 / rows.max(1) as f64;
    let ratio = cell_w / cell_h;
    if !(0.35..=3.0).contains(&ratio) {
        return Err(format!(
            "按 {cols}×{rows} 切分后的单帧比例异常（{:.0}×{:.0}），请检查 pet.json 网格配置；若为普通单图，请改用「上传图片…」",
            cell_w, cell_h
        ));
    }
    Ok(())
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
        display_name: normalize_display_name(&manifest.display_name, "自定义图片"),
        description: manifest.description,
        kind: "image".to_string(),
        source: "managed".to_string(),
        asset_path: asset.to_string_lossy().into_owned(),
        html_content: None,
        sprite_version: None,
        cols: None,
        rows: None,
        fps: None,
        pixelated: None,
    })
}

fn load_widget_pack(dir: &Path, folder_id: String) -> Option<BotAppearancePack> {
    let html_path = dir.join("skin.html");
    let meta = std::fs::metadata(&html_path).ok()?;
    if meta.len() == 0 || meta.len() > MAX_WIDGET_HTML_BYTES {
        return None;
    }
    let html = std::fs::read_to_string(&html_path).ok()?;
    if html.trim().is_empty() {
        return None;
    }
    let manifest: Option<WidgetPackManifest> = dir
        .join("pack.json")
        .is_file()
        .then(|| std::fs::read_to_string(dir.join("pack.json")).ok())
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok());
    let display_name = normalize_display_name(
        manifest
            .as_ref()
            .and_then(|m| m.display_name.as_deref())
            .unwrap_or(&folder_id),
        &folder_id,
    );
    let description = manifest
        .and_then(|m| m.description)
        .or_else(|| Some("可编程动态皮肤（skin.html 沙箱）".to_string()));
    Some(BotAppearancePack {
        id: folder_id,
        display_name,
        description,
        kind: "widget".to_string(),
        source: "managed".to_string(),
        asset_path: html_path.to_string_lossy().into_owned(),
        html_content: Some(html),
        sprite_version: None,
        cols: None,
        rows: None,
        fps: None,
        pixelated: None,
    })
}

fn infer_sprite_version_and_rows(
    manifest_version: Option<u32>,
    manifest_rows: Option<u32>,
    cols: u32,
    dims: Option<(u32, u32)>,
) -> (u32, u32) {
    if let Some(rows) = manifest_rows {
        let clamped_rows = rows.clamp(1, 16);
        let version = manifest_version
            .unwrap_or(if clamped_rows >= 11 { 2 } else { 1 })
            .clamp(1, 2);
        return (version, clamped_rows);
    }
    if let Some(version) = manifest_version {
        let clamped_v = version.clamp(1, 2);
        let rows = if clamped_v >= 2 { 11 } else { 9 };
        return (clamped_v, rows);
    }
    // Codex Pets v1 sheets are 8×9 (1536×1872, h/w ≈ 1.22); v2 sheets are 8×11 (1536×2288, h/w ≈ 1.49).
    if let Some((w, h)) = dims {
        if w > 0 && cols == 8 {
            let ratio = h as f64 / w as f64;
            if ratio >= 1.35 {
                return (2, 11);
            }
            return (1, 9);
        }
    }
    (1, 9)
}

fn read_asset_header_dims(asset: &Path) -> Option<(u32, u32)> {
    let ext = asset
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mut file = std::fs::File::open(asset).ok()?;
    let mut buf = [0u8; 64];
    let n = std::io::Read::read(&mut file, &mut buf).ok()?;
    inspect_image_header(&buf[..n], &ext).ok().flatten()
}

fn load_codex_pet_pack(
    dir: &Path,
    source: &str,
    id_override: Option<String>,
) -> Option<BotAppearancePack> {
    let manifest_path = dir.join("pet.json");
    let raw = std::fs::read_to_string(&manifest_path).ok()?;
    let manifest: CodexPetManifest = serde_json::from_str(&raw).ok()?;
    let sheet_rel = manifest
        .spritesheet_path
        .unwrap_or_else(|| "spritesheet.webp".to_string());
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
    let cols = manifest.cols.unwrap_or(8).clamp(1, 16);
    let dims = read_asset_header_dims(&asset);
    let (version, rows) = infer_sprite_version_and_rows(
        manifest.sprite_version_number,
        manifest.rows,
        cols,
        dims,
    );
    let fps = manifest.fps.unwrap_or(8).clamp(2, 16);
    let id = id_override.unwrap_or_else(|| {
        let base = manifest.id.unwrap_or_else(|| folder_name.clone());
        if source == "codex" {
            format!("codex:{}", slugify(&base))
        } else {
            folder_name.clone()
        }
    });
    let display_name = normalize_display_name(
        manifest.display_name.as_deref().unwrap_or(&folder_name),
        &folder_name,
    );
    Some(BotAppearancePack {
        id,
        display_name,
        description: manifest.description,
        kind: "sprite".to_string(),
        source: source.to_string(),
        asset_path: asset.to_string_lossy().into_owned(),
        html_content: None,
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
        if path.join("skin.html").is_file() {
            if let Some(pack) = load_widget_pack(&path, folder_id) {
                packs.push(pack);
            }
        } else if path.join("pack.json").is_file() {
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
        packs.sort_by_key(|a| a.display_name.to_lowercase());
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
        if meta.len() == 0 {
            return Err("图片文件为空".to_string());
        }
        if meta.len() > MAX_IMAGE_BYTES {
            return Err("图片大小超过 20 MiB 上限".to_string());
        }
        let bytes = std::fs::read(&src).map_err(|e| e.to_string())?;
        let _dims = inspect_image_header(&bytes, &ext)?;

        let raw_stem = src
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom");
        let display_name = normalize_display_name(raw_stem, "自定义图片");
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let id = format!("img-{}-{ts}", slugify(raw_stem));
        let dest_dir = root.join(&id);
        std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
        let asset_file = format!("asset.{ext}");
        let dest_asset = dest_dir.join(&asset_file);
        std::fs::write(&dest_asset, &bytes).map_err(|e| e.to_string())?;

        let manifest = serde_json::json!({
            "id": id,
            "displayName": display_name,
            "description": "自定义圆形头像（自动居中裁切）",
            "shape": "circle",
            "assetFile": asset_file,
        });
        std::fs::write(
            dest_dir.join("pack.json"),
            serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;

        Ok(BotAppearancePack {
            id,
            display_name,
            description: Some("自定义圆形头像（自动居中裁切）".to_string()),
            kind: "image".to_string(),
            source: "managed".to_string(),
            asset_path: dest_asset.to_string_lossy().into_owned(),
            html_content: None,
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
        let ext = src_sheet
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "png" | "webp" | "gif") {
            return Err("桌宠精灵图仅支持透明 PNG / WebP / GIF 格式；普通图片请用「上传图片…」".to_string());
        }
        let meta = std::fs::metadata(&src_sheet).map_err(|e| e.to_string())?;
        if meta.len() == 0 {
            return Err("精灵图文件为空".to_string());
        }
        if meta.len() > MAX_SPRITE_BYTES {
            return Err("精灵图大小超过 25 MiB 上限".to_string());
        }
        let sheet_bytes = std::fs::read(&src_sheet).map_err(|e| e.to_string())?;
        let dims = inspect_image_header(&sheet_bytes, &ext)?;
        let cols = parsed.cols.unwrap_or(8).clamp(1, 16);
        let (_version, rows) = infer_sprite_version_and_rows(
            parsed.sprite_version_number,
            parsed.rows,
            cols,
            dims,
        );
        if let Some(d) = dims {
            validate_sprite_dimensions(d, cols, rows)?;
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
        std::fs::write(dest_dir.join("pet.json"), &raw_manifest).map_err(|e| e.to_string())?;
        std::fs::write(&dest_sheet, &sheet_bytes).map_err(|e| e.to_string())?;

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

    fn fake_png_bytes(w: u32, h: u32) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(24);
        bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&w.to_be_bytes());
        bytes.extend_from_slice(&h.to_be_bytes());
        bytes
    }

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

        // Infer v1 (9 rows) vs v2 (11 rows) from image aspect ratio when manifest omits version/rows.
        assert_eq!(infer_sprite_version_and_rows(None, None, 8, Some((1536, 1872))), (1, 9));
        assert_eq!(infer_sprite_version_and_rows(None, None, 8, Some((1536, 2288))), (2, 11));
    }

    #[test]
    fn validates_image_headers_and_sprite_grid_dimensions() {
        assert!(inspect_image_header(b"not a png", "png").is_err());
        assert!(inspect_image_header(b"<svg><script>alert(1)</script></svg>", "svg").is_err());
        assert_eq!(
            inspect_image_header(&fake_png_bytes(1536, 2288), "png").unwrap(),
            Some((1536, 2288))
        );
        assert!(validate_sprite_dimensions((1536, 2288), 8, 11).is_ok());
        assert!(validate_sprite_dimensions((64, 64), 8, 11).is_err());
        assert!(validate_sprite_dimensions((1600, 180), 8, 11).is_err());
    }
}
