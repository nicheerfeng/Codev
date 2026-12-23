use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

use parquet::basic::{ConvertedType, LogicalType, Repetition, TimeUnit, Type as PhysicalType};
use parquet::data_type::Decimal;
use parquet::file::metadata::ParquetMetaData;
use parquet::file::reader::{FileReader, SerializedFileReader};
use parquet::record::{Field, Row};
use parquet::schema::types::Type as SchemaType;
use serde::Serialize;
use serde_json::{Map as JsonMap, Number, Value};

use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const WINDOW_DEFAULT_ROWS: usize = 50;
const WINDOW_MAX_ROWS: usize = 100;
const CELL_PREVIEW_CHARS: usize = 240;
const JSON_PREVIEW_CHARS: usize = 360;
const SEARCH_MAX_MATCHES: usize = 2_000;
const COPY_MAX_ROWS: usize = 500;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetColumnMeta {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetMetadata {
    pub total_bytes: u64,
    pub total_rows: u64,
    pub row_group_count: usize,
    pub columns: Vec<ParquetColumnMeta>,
    pub compression: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetCell {
    pub preview: String,
    pub is_null: bool,
    pub truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetRowPreview {
    pub row_index: u64,
    pub cells: Vec<ParquetCell>,
    pub json_preview: String,
    pub json_truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetWindow {
    pub start_row: u64,
    pub rows: Vec<ParquetRowPreview>,
    pub total_rows: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetDetailField {
    pub name: String,
    pub data_type: String,
    pub is_null: bool,
    pub value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetRowDetail {
    pub row_index: u64,
    pub json: String,
    pub fields: Vec<ParquetDetailField>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetSearchMatch {
    pub row: u64,
    pub col_index: usize,
    pub col_name: String,
    pub column: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParquetSearchResult {
    pub matches: Vec<ParquetSearchMatch>,
    pub total: u64,
    pub truncated: bool,
}

fn format_time_unit(unit: &TimeUnit) -> &'static str {
    match unit {
        TimeUnit::MILLIS => "millisecond",
        TimeUnit::MICROS => "microsecond",
        TimeUnit::NANOS => "nanosecond",
    }
}

fn format_schema_type(ty: &SchemaType) -> String {
    let info = ty.get_basic_info();
    if let Some(logical) = info.logical_type_ref() {
        return match logical {
            LogicalType::String => "string".to_string(),
            LogicalType::Integer(i) => {
                format!("{}{}", if i.is_signed { "int" } else { "uint" }, i.bit_width)
            }
            LogicalType::Decimal(d) => format!("decimal({},{})", d.precision, d.scale),
            LogicalType::Date => "date".to_string(),
            LogicalType::Time(t) => format!("time({})", format_time_unit(&t.unit)),
            LogicalType::Timestamp(t) => format!("timestamp({})", format_time_unit(&t.unit)),
            LogicalType::Float16 => "float16".to_string(),
            LogicalType::List => "list".to_string(),
            LogicalType::Map => "map".to_string(),
            LogicalType::Uuid => "uuid".to_string(),
            LogicalType::Json => "json".to_string(),
            other => format!("{other:?}").to_ascii_lowercase(),
        };
    }

    match info.converted_type() {
        ConvertedType::UTF8 => return "string".to_string(),
        ConvertedType::INT_8 => return "int8".to_string(),
        ConvertedType::INT_16 => return "int16".to_string(),
        ConvertedType::INT_32 => return "int32".to_string(),
        ConvertedType::INT_64 => return "int64".to_string(),
        ConvertedType::UINT_8 => return "uint8".to_string(),
        ConvertedType::UINT_16 => return "uint16".to_string(),
        ConvertedType::UINT_32 => return "uint32".to_string(),
        ConvertedType::UINT_64 => return "uint64".to_string(),
        ConvertedType::DATE => return "date".to_string(),
        ConvertedType::TIME_MILLIS => return "time(millisecond)".to_string(),
        ConvertedType::TIME_MICROS => return "time(microsecond)".to_string(),
        ConvertedType::TIMESTAMP_MILLIS => return "timestamp(millisecond)".to_string(),
        ConvertedType::TIMESTAMP_MICROS => return "timestamp(microsecond)".to_string(),
        ConvertedType::DECIMAL => match ty {
            SchemaType::PrimitiveType {
                precision, scale, ..
            } => {
                return format!("decimal({},{})", (*precision).max(0), (*scale).max(0));
            }
            _ => return "decimal".to_string(),
        },
        ConvertedType::LIST => return "list".to_string(),
        ConvertedType::MAP | ConvertedType::MAP_KEY_VALUE => return "map".to_string(),
        ConvertedType::JSON => return "json".to_string(),
        _ => {}
    }

    match ty {
        SchemaType::GroupType { .. } => "struct".to_string(),
        SchemaType::PrimitiveType { physical_type, .. } => match physical_type {
            PhysicalType::BOOLEAN => "bool".to_string(),
            PhysicalType::INT32 => "int32".to_string(),
            PhysicalType::INT64 => "int64".to_string(),
            PhysicalType::INT96 => "int96".to_string(),
            PhysicalType::FLOAT => "float32".to_string(),
            PhysicalType::DOUBLE => "float64".to_string(),
            PhysicalType::BYTE_ARRAY | PhysicalType::FIXED_LEN_BYTE_ARRAY => "binary".to_string(),
        },
    }
}

fn extract_columns(meta: &ParquetMetaData) -> Vec<ParquetColumnMeta> {
    meta.file_metadata()
        .schema_descr()
        .root_schema()
        .get_fields()
        .iter()
        .map(|field| {
            let info = field.get_basic_info();
            ParquetColumnMeta {
                name: info.name().to_string(),
                data_type: format_schema_type(field.as_ref()),
                nullable: info.repetition() != Repetition::REQUIRED,
            }
        })
        .collect()
}

fn format_decimal(decimal: &Decimal) -> String {
    let raw = decimal.data();
    let scale = decimal.scale().max(0) as usize;
    let value: i128 = match decimal {
        Decimal::Int32 { value, .. } => i32::from_be_bytes(*value) as i128,
        Decimal::Int64 { value, .. } => i64::from_be_bytes(*value) as i128,
        Decimal::Bytes { .. } => {
            if raw.len() <= 16 {
                let mut padded = if raw.first().is_some_and(|b| b & 0x80 != 0) {
                    [0xFF; 16]
                } else {
                    [0x00; 16]
                };
                padded[16 - raw.len()..].copy_from_slice(raw);
                i128::from_be_bytes(padded)
            } else {
                let hex = raw.iter().map(|b| format!("{b:02x}")).collect::<String>();
                return format!("0x{hex}");
            }
        }
    };
    if scale == 0 {
        return value.to_string();
    }
    let negative = value < 0;
    let digits = value.unsigned_abs().to_string();
    let formatted = if digits.len() <= scale {
        format!("0.{}{}", "0".repeat(scale - digits.len()), digits)
    } else {
        let split = digits.len() - scale;
        format!("{}.{}", &digits[..split], &digits[split..])
    };
    if negative {
        format!("-{formatted}")
    } else {
        formatted
    }
}

fn format_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => {
            let mut hex = String::with_capacity(bytes.len().saturating_mul(2) + 2);
            hex.push_str("0x");
            for b in bytes {
                let _ = write!(&mut hex, "{b:02x}");
            }
            hex
        }
    }
}

fn field_to_json(field: &Field) -> Value {
    match field {
        Field::Null => Value::Null,
        Field::Bool(v) => Value::Bool(*v),
        Field::Byte(v) => Value::Number(Number::from(*v)),
        Field::Short(v) => Value::Number(Number::from(*v)),
        Field::Int(v) => Value::Number(Number::from(*v)),
        Field::Long(v) => Value::Number(Number::from(*v)),
        Field::UByte(v) => Value::Number(Number::from(*v)),
        Field::UShort(v) => Value::Number(Number::from(*v)),
        Field::UInt(v) => Value::Number(Number::from(*v)),
        Field::ULong(v) => Value::Number(Number::from(*v)),
        Field::Float16(v) => Number::from_f64(v.to_f64())
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Field::Float(v) => Number::from_f64(*v as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Field::Double(v) => Number::from_f64(*v)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Field::Decimal(v) => Value::String(format_decimal(v)),
        Field::Str(s) => Value::String(s.clone()),
        Field::Bytes(b) => Value::String(format_bytes(b.data())),
        Field::Date(v) => Value::Number(Number::from(*v)),
        Field::TimeMillis(v) => Value::Number(Number::from(*v)),
        Field::TimeMicros(v) => Value::Number(Number::from(*v)),
        Field::TimestampMillis(v) => Value::Number(Number::from(*v)),
        Field::TimestampMicros(v) => Value::Number(Number::from(*v)),
        Field::Group(row) => row_to_json_value(row),
        Field::ListInternal(list) => Value::Array(list.elements().iter().map(field_to_json).collect()),
        Field::MapInternal(map) => {
            let mut obj = JsonMap::with_capacity(map.entries().len());
            for (k, v) in map.entries() {
                let mut key = String::new();
                format_field_value(k, &mut key);
                obj.insert(key, field_to_json(v));
            }
            Value::Object(obj)
        }
    }
}

fn row_to_json_value(row: &Row) -> Value {
    let mut obj = JsonMap::new();
    for (name, field) in row.get_column_iter() {
        obj.insert(name.clone(), field_to_json(field));
    }
    Value::Object(obj)
}

fn row_to_json_line(row: &Row) -> Result<String, String> {
    serde_json::to_string(&row_to_json_value(row))
        .map_err(|e| format!("Parquet 转 JSON 失败：{e}"))
}

fn format_field_value(field: &Field, out: &mut String) {
    match field {
        Field::Null => {}
        Field::Bool(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Byte(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Short(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Int(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Long(v) => {
            let _ = write!(out, "{v}");
        }
        Field::UByte(v) => {
            let _ = write!(out, "{v}");
        }
        Field::UShort(v) => {
            let _ = write!(out, "{v}");
        }
        Field::UInt(v) => {
            let _ = write!(out, "{v}");
        }
        Field::ULong(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Float16(v) => {
            let _ = write!(out, "{}", v.to_f32());
        }
        Field::Float(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Double(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Decimal(v) => out.push_str(&format_decimal(v)),
        Field::Str(s) => out.push_str(s),
        Field::Bytes(b) => out.push_str(&format_bytes(b.data())),
        Field::Date(v) => {
            let _ = write!(out, "{v}");
        }
        Field::TimeMillis(v) => {
            let _ = write!(out, "{v}");
        }
        Field::TimeMicros(v) => {
            let _ = write!(out, "{v}");
        }
        Field::TimestampMillis(v) => {
            let _ = write!(out, "{v}");
        }
        Field::TimestampMicros(v) => {
            let _ = write!(out, "{v}");
        }
        Field::Group(_) | Field::ListInternal(_) | Field::MapInternal(_) => {
            if let Ok(text) = serde_json::to_string(&field_to_json(field)) {
                out.push_str(&text);
            }
        }
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    let truncated = chars.next().is_some();
    (prefix, truncated)
}

fn row_group_bounds(meta: &ParquetMetaData) -> Vec<(usize, u64, u64)> {
    let mut bounds = Vec::with_capacity(meta.num_row_groups());
    let mut cursor = 0_u64;
    for (idx, rg) in meta.row_groups().iter().enumerate() {
        let len = rg.num_rows().max(0) as u64;
        bounds.push((idx, cursor, cursor + len));
        cursor += len;
    }
    bounds
}

fn open_reader(path: &Path) -> Result<SerializedFileReader<fs::File>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    SerializedFileReader::new(file).map_err(|e| format!("Parquet 解析失败：{e}"))
}

fn read_parquet_metadata_sync(path: &Path) -> Result<ParquetMetadata, String> {
    let total_bytes = fs::metadata(path).map_err(|e| e.to_string())?.len();
    let reader = open_reader(path)?;
    let meta = reader.metadata();
    let columns = extract_columns(meta);

    let mut codecs = BTreeSet::new();
    for rg in meta.row_groups() {
        for col in rg.columns() {
            codecs.insert(format!("{:?}", col.compression()));
        }
    }
    let compression = if codecs.is_empty() {
        "NONE".to_string()
    } else {
        codecs.into_iter().collect::<Vec<_>>().join(", ")
    };

    Ok(ParquetMetadata {
        total_bytes,
        total_rows: meta.file_metadata().num_rows().max(0) as u64,
        row_group_count: meta.num_row_groups(),
        columns,
        compression,
    })
}

fn read_rows_for_range(
    path: &Path,
    start_row: u64,
    limit: usize,
) -> Result<(u64, Vec<ParquetColumnMeta>, Vec<Row>), String> {
    let reader = open_reader(path)?;
    let meta = reader.metadata();
    let total_rows = meta.file_metadata().num_rows().max(0) as u64;
    let columns = extract_columns(meta);
    if start_row >= total_rows || limit == 0 {
        return Ok((total_rows, columns, Vec::new()));
    }

    let end_row = start_row.saturating_add(limit as u64).min(total_rows);
    let bounds = row_group_bounds(meta);
    let mut rows = Vec::with_capacity(limit.min(WINDOW_MAX_ROWS));

    for (rg_idx, rg_start, rg_end) in bounds {
        if rg_end <= start_row || rg_start >= end_row {
            continue;
        }
        let rg_reader = reader
            .get_row_group(rg_idx)
            .map_err(|e| format!("Parquet 读取失败：{e}"))?;
        let iter = rg_reader
            .get_row_iter(None)
            .map_err(|e| format!("Parquet 读取失败：{e}"))?;
        let skip = start_row.saturating_sub(rg_start) as usize;
        for row_res in iter.skip(skip) {
            if rows.len() >= limit {
                break;
            }
            let row = row_res.map_err(|e| format!("Parquet 解码失败：{e}"))?;
            rows.push(row);
        }
        if rows.len() >= limit {
            break;
        }
    }

    Ok((total_rows, columns, rows))
}

fn read_parquet_window_sync(
    path: &Path,
    start_row: u64,
    max_rows: u64,
    preview_chars: usize,
) -> Result<ParquetWindow, String> {
    let limit = (max_rows as usize).clamp(1, WINDOW_MAX_ROWS);
    let char_limit = preview_chars.clamp(32, 512);
    let (total_rows, _columns, raw_rows) = read_rows_for_range(path, start_row, limit)?;
    if raw_rows.is_empty() {
        return Ok(ParquetWindow {
            start_row: start_row.min(total_rows),
            rows: Vec::new(),
            total_rows,
        });
    }

    let mut rows = Vec::with_capacity(raw_rows.len());
    let mut cell_buf = String::with_capacity(128);

    for (offset, row) in raw_rows.iter().enumerate() {
        let mut cells = Vec::with_capacity(row.len());
        for (_, field) in row.get_column_iter() {
            if matches!(field, Field::Null) {
                cells.push(ParquetCell {
                    preview: String::new(),
                    is_null: true,
                    truncated: false,
                });
            } else {
                cell_buf.clear();
                format_field_value(field, &mut cell_buf);
                let (preview, truncated) = truncate_chars(&cell_buf, char_limit);
                cells.push(ParquetCell {
                    preview,
                    is_null: false,
                    truncated,
                });
            }
        }

        let raw_json = row_to_json_line(row)?;
        let (json_preview, json_truncated) = truncate_chars(&raw_json, JSON_PREVIEW_CHARS);

        rows.push(ParquetRowPreview {
            row_index: start_row + offset as u64,
            cells,
            json_preview,
            json_truncated,
        });
    }

    Ok(ParquetWindow {
        start_row,
        rows,
        total_rows,
    })
}

fn read_parquet_row_detail_sync(path: &Path, row_index: u64) -> Result<ParquetRowDetail, String> {
    let (total_rows, columns, rows) = read_rows_for_range(path, row_index, 1)?;
    let row = rows
        .into_iter()
        .next()
        .ok_or_else(|| format!("行索引 {row_index} 超出总行数 {total_rows}"))?;

    let mut fields = Vec::with_capacity(row.len());
    let mut buf = String::new();

    for (col_idx, (name, field)) in row.get_column_iter().enumerate() {
        let is_null = matches!(field, Field::Null);
        buf.clear();
        if !is_null {
            format_field_value(field, &mut buf);
        }
        let data_type = columns
            .get(col_idx)
            .map(|c| c.data_type.clone())
            .unwrap_or_else(|| "unknown".to_string());
        fields.push(ParquetDetailField {
            name: name.clone(),
            data_type,
            is_null,
            value: buf.clone(),
        });
    }

    let json = serde_json::to_string_pretty(&row_to_json_value(&row))
        .unwrap_or_else(|_| "{}".to_string());

    Ok(ParquetRowDetail {
        row_index,
        json,
        fields,
    })
}

fn read_parquet_full_rows_sync(path: &Path, row_indices: &[u64]) -> Result<String, String> {
    if row_indices.is_empty() {
        return Ok(String::new());
    }
    let mut sorted = row_indices.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    sorted.truncate(COPY_MAX_ROWS);

    // 合并连续行号区间以减少文件打开与 Row Group 解压次数。
    let mut ranges: Vec<(u64, usize)> = Vec::new();
    for row in sorted {
        if let Some((start, count)) = ranges.last_mut() {
            if row == *start + *count as u64 && *count < WINDOW_MAX_ROWS {
                *count += 1;
                continue;
            }
        }
        ranges.push((row, 1));
    }

    let mut lines = Vec::new();
    for (start, count) in ranges {
        let (_, _, rows) = read_rows_for_range(path, start, count)?;
        for row in &rows {
            lines.push(row_to_json_line(row)?);
        }
    }
    Ok(lines.join("\n"))
}

fn contains_literal(haystack: &str, needle: &str, needle_lower: &str, case_sensitive: bool) -> bool {
    if case_sensitive {
        haystack.contains(needle)
    } else if haystack.is_ascii() && needle.is_ascii() {
        let hay = haystack.as_bytes();
        let ned = needle_lower.as_bytes();
        if ned.is_empty() {
            return true;
        }
        hay.windows(ned.len())
            .any(|window| window.eq_ignore_ascii_case(ned))
    } else {
        haystack.to_lowercase().contains(needle_lower)
    }
}

fn find_parquet_sync(
    path: &Path,
    query: &str,
    case_sensitive: bool,
    max_matches: usize,
) -> Result<ParquetSearchResult, String> {
    if query.is_empty() {
        return Ok(ParquetSearchResult {
            matches: Vec::new(),
            total: 0,
            truncated: false,
        });
    }

    let reader = open_reader(path)?;
    let meta = reader.metadata();
    let bounds = row_group_bounds(meta);
    let col_names: Vec<String> = extract_columns(meta).into_iter().map(|c| c.name).collect();

    let needle_lower = if case_sensitive {
        String::new()
    } else {
        query.to_lowercase()
    };

    let mut matches = Vec::with_capacity(max_matches.min(128));
    let mut truncated = false;
    let mut cell_buf = String::with_capacity(128);

    'outer: for (rg_idx, rg_start, _) in bounds {
        let rg_reader = reader
            .get_row_group(rg_idx)
            .map_err(|e| format!("Parquet 搜索失败：{e}"))?;
        let iter = rg_reader
            .get_row_iter(None)
            .map_err(|e| format!("Parquet 搜索失败：{e}"))?;

        for (row_offset, row_res) in iter.enumerate() {
            let row = row_res.map_err(|e| format!("Parquet 解码失败：{e}"))?;
            let global_row_one_based = rg_start + row_offset as u64 + 1;
            for (col_idx, (_, field)) in row.get_column_iter().enumerate() {
                if matches!(field, Field::Null) {
                    continue;
                }
                cell_buf.clear();
                format_field_value(field, &mut cell_buf);
                if contains_literal(&cell_buf, query, &needle_lower, case_sensitive) {
                    if matches.len() >= max_matches {
                        truncated = true;
                        break 'outer;
                    }
                    matches.push(ParquetSearchMatch {
                        row: global_row_one_based,
                        col_index: col_idx,
                        col_name: col_names.get(col_idx).cloned().unwrap_or_default(),
                        column: col_idx as u64 + 1,
                    });
                }
            }
        }
    }

    let total = matches.len() as u64;
    Ok(ParquetSearchResult {
        matches,
        total,
        truncated,
    })
}

async fn run_blocking<T, F>(path: PathBuf, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(move || f(&path))
        .await
        .map_err(|e| format!("后台读取任务异常：{e}"))?
}

/// 读取 Parquet 文件 Footer 元数据（总行数、Schema、压缩算法），不解压行数据。
#[tauri::command]
pub async fn fs_read_parquet_metadata(
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<ParquetMetadata, String> {
    let target = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
    run_blocking(target, read_parquet_metadata_sync).await
}

/// 按行号窗口流式读取 Parquet 数据行，仅定位命中的 Row Group，避免全量加载。
#[tauri::command]
pub async fn fs_read_parquet_window(
    path: String,
    start_row: u64,
    max_rows: Option<u64>,
    preview_chars: Option<u64>,
    workspace: Option<WorkspaceEnv>,
) -> Result<ParquetWindow, String> {
    let target = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
    let limit = max_rows.unwrap_or(WINDOW_DEFAULT_ROWS as u64);
    let chars = preview_chars.unwrap_or(CELL_PREVIEW_CHARS as u64) as usize;
    run_blocking(target, move |p| read_parquet_window_sync(p, start_row, limit, chars)).await
}

/// 读取单行完整字段与美化 JSON，供查看长字段或行详情使用。
#[tauri::command]
pub async fn fs_read_parquet_row_detail(
    path: String,
    row_index: u64,
    workspace: Option<WorkspaceEnv>,
) -> Result<ParquetRowDetail, String> {
    let target = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
    run_blocking(target, move |p| read_parquet_row_detail_sync(p, row_index)).await
}

/// 按行号回读完整 JSONL 文本，仅在用户复制选区时触发。
#[tauri::command]
pub async fn fs_read_parquet_full_rows(
    path: String,
    row_indices: Vec<u64>,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    let target = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
    run_blocking(target, move |p| read_parquet_full_rows_sync(p, &row_indices)).await
}

/// 流式检索 Parquet 全列内容；对齐 JSONL 的 2000 条上限并在超限时提前终止解压。
#[tauri::command]
pub async fn fs_find_parquet(
    path: String,
    query: String,
    case_sensitive: Option<bool>,
    max_matches: Option<usize>,
    workspace: Option<WorkspaceEnv>,
) -> Result<ParquetSearchResult, String> {
    if query.is_empty() {
        return Ok(ParquetSearchResult {
            matches: Vec::new(),
            total: 0,
            truncated: false,
        });
    }
    let target = resolve_path(&path, &WorkspaceEnv::from_option(workspace));
    let sensitive = case_sensitive.unwrap_or(false);
    let limit = max_matches
        .unwrap_or(SEARCH_MAX_MATCHES)
        .clamp(1, SEARCH_MAX_MATCHES);
    run_blocking(target, move |p| find_parquet_sync(p, &query, sensitive, limit)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use parquet::basic::Compression;
    use parquet::column::writer::ColumnWriter;
    use parquet::data_type::ByteArray;
    use parquet::file::properties::WriterProperties;
    use parquet::file::writer::SerializedFileWriter;
    use parquet::schema::parser::parse_message_type;

    fn write_sample_parquet(path: &Path, row_groups: usize, rows_per_group: usize) {
        let message_type = "
            message sample {
                REQUIRED INT64 id;
                OPTIONAL BINARY label (UTF8);
            }
        ";
        let schema = Arc::new(parse_message_type(message_type).unwrap());
        let props = Arc::new(
            WriterProperties::builder()
                .set_compression(Compression::ZSTD(Default::default()))
                .set_max_row_group_row_count(Some(rows_per_group))
                .build(),
        );
        let file = fs::File::create(path).unwrap();
        let mut writer = SerializedFileWriter::new(file, schema, props).unwrap();

        let mut next_id = 0_i64;
        for _ in 0..row_groups {
            let mut ids = Vec::with_capacity(rows_per_group);
            let mut def_levels = Vec::with_capacity(rows_per_group);
            let mut labels: Vec<ByteArray> = Vec::with_capacity(rows_per_group);
            for _ in 0..rows_per_group {
                ids.push(next_id);
                if next_id % 10 == 0 {
                    def_levels.push(0_i16);
                } else if next_id == 42 {
                    def_levels.push(1_i16);
                    labels.push(ByteArray::from("target-needle-value"));
                } else {
                    def_levels.push(1_i16);
                    labels.push(ByteArray::from(
                        format!("row-{next_id}-{}", "x".repeat(300)).into_bytes(),
                    ));
                }
                next_id += 1;
            }

            let mut rg_writer = writer.next_row_group().unwrap();
            {
                let mut col = rg_writer.next_column().unwrap().unwrap();
                match col.untyped() {
                    ColumnWriter::Int64ColumnWriter(ref mut w) => {
                        w.write_batch(&ids, None, None).unwrap();
                    }
                    _ => panic!("expected Int64ColumnWriter"),
                }
                col.close().unwrap();
            }
            {
                let mut col = rg_writer.next_column().unwrap().unwrap();
                match col.untyped() {
                    ColumnWriter::ByteArrayColumnWriter(ref mut w) => {
                        w.write_batch(&labels, Some(&def_levels), None).unwrap();
                    }
                    _ => panic!("expected ByteArrayColumnWriter"),
                }
                col.close().unwrap();
            }
            rg_writer.close().unwrap();
        }
        writer.close().unwrap();
    }

    #[test]
    fn reads_metadata_and_seeks_across_row_groups() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.parquet");
        write_sample_parquet(&file, 4, 25);

        let meta = read_parquet_metadata_sync(&file).unwrap();
        assert_eq!(meta.total_rows, 100);
        assert_eq!(meta.row_group_count, 4);
        assert_eq!(meta.columns.len(), 2);
        assert!(meta.compression.contains("ZSTD"));

        // Seek across row group boundary (RG 2 [50..75) -> RG 3 [75..100))
        let window = read_parquet_window_sync(&file, 70, 10, 80).unwrap();
        assert_eq!(window.start_row, 70);
        assert_eq!(window.rows.len(), 10);
        assert_eq!(window.rows[0].row_index, 70);
        assert_eq!(window.rows[0].cells[0].preview, "70");
        assert!(window.rows[0].cells[1].is_null);
        assert!(!window.rows[1].cells[1].is_null);
        assert!(window.rows[1].cells[1].truncated);
        assert_eq!(window.rows[9].row_index, 79);
    }

    #[test]
    fn reads_full_row_detail_and_jsonl_copy() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("detail.parquet");
        write_sample_parquet(&file, 2, 25);

        let detail = read_parquet_row_detail_sync(&file, 42).unwrap();
        assert_eq!(detail.row_index, 42);
        assert_eq!(detail.fields[0].value, "42");
        assert_eq!(detail.fields[1].value, "target-needle-value");
        assert!(detail.json.contains("target-needle-value"));

        let copied = read_parquet_full_rows_sync(&file, &[42, 1]).unwrap();
        let lines: Vec<_> = copied.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("\"id\":1"));
        assert!(lines[1].contains("\"id\":42"));
    }

    #[test]
    fn searches_all_columns_and_truncates_at_limit() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("search.parquet");
        write_sample_parquet(&file, 5, 500);

        let targeted = find_parquet_sync(&file, "NEEDLE", false, SEARCH_MAX_MATCHES).unwrap();
        assert!(!targeted.truncated);
        assert_eq!(targeted.total, 1);
        assert_eq!(targeted.matches[0].row, 43);
        assert_eq!(targeted.matches[0].col_index, 1);
        assert_eq!(targeted.matches[0].col_name, "label");

        let capped = find_parquet_sync(&file, "row-", false, SEARCH_MAX_MATCHES).unwrap();
        assert!(capped.truncated);
        assert_eq!(capped.total as usize, SEARCH_MAX_MATCHES);
        assert_eq!(capped.matches.len(), SEARCH_MAX_MATCHES);
    }
}
