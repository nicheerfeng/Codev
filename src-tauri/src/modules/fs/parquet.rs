use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

use arrow_array::{Array, RecordBatch};
use arrow_cast::display::{ArrayFormatter, FormatOptions};
use arrow_json::LineDelimitedWriter;
use arrow_schema::DataType;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use serde::Serialize;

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

fn format_data_type(dt: &DataType) -> String {
    match dt {
        DataType::Utf8 | DataType::LargeUtf8 | DataType::Utf8View => "string".to_string(),
        DataType::Int8 | DataType::Int16 | DataType::Int32 | DataType::Int64 => {
            dt.to_string().to_ascii_lowercase()
        }
        DataType::UInt8 | DataType::UInt16 | DataType::UInt32 | DataType::UInt64 => {
            dt.to_string().to_ascii_lowercase()
        }
        DataType::Float16 | DataType::Float32 | DataType::Float64 => {
            dt.to_string().to_ascii_lowercase()
        }
        DataType::Boolean => "bool".to_string(),
        DataType::Date32 | DataType::Date64 => "date".to_string(),
        DataType::Timestamp(unit, tz) => match tz {
            Some(zone) => format!("timestamp({unit:?}, {zone})").to_ascii_lowercase(),
            None => format!("timestamp({unit:?})").to_ascii_lowercase(),
        },
        DataType::Binary | DataType::LargeBinary | DataType::BinaryView => "binary".to_string(),
        DataType::Decimal128(p, s) | DataType::Decimal256(p, s) => format!("decimal({p},{s})"),
        DataType::List(_) | DataType::LargeList(_) => "list".to_string(),
        DataType::Struct(_) => "struct".to_string(),
        DataType::Map(_, _) => "map".to_string(),
        _ => dt.to_string(),
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    let truncated = chars.next().is_some();
    (prefix, truncated)
}

fn row_group_bounds(builder: &ParquetRecordBatchReaderBuilder<fs::File>) -> Vec<(usize, u64, u64)> {
    let mut bounds = Vec::with_capacity(builder.metadata().num_row_groups());
    let mut cursor = 0_u64;
    for (idx, rg) in builder.metadata().row_groups().iter().enumerate() {
        let len = rg.num_rows().max(0) as u64;
        bounds.push((idx, cursor, cursor + len));
        cursor += len;
    }
    bounds
}

fn read_parquet_metadata_sync(path: &Path) -> Result<ParquetMetadata, String> {
    let total_bytes = fs::metadata(path).map_err(|e| e.to_string())?.len();
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let builder =
        ParquetRecordBatchReaderBuilder::try_new(file).map_err(|e| format!("Parquet 解析失败：{e}"))?;
    let meta = builder.metadata();
    let schema = builder.schema();

    let columns = schema
        .fields()
        .iter()
        .map(|field| ParquetColumnMeta {
            name: field.name().clone(),
            data_type: format_data_type(field.data_type()),
            nullable: field.is_nullable(),
        })
        .collect();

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

fn make_formatters(batch: &RecordBatch) -> Result<Vec<ArrayFormatter<'_>>, String> {
    let options = FormatOptions::default();
    batch
        .columns()
        .iter()
        .map(|col| ArrayFormatter::try_new(col.as_ref(), &options).map_err(|e| e.to_string()))
        .collect()
}

fn read_batches_for_range(
    path: &Path,
    start_row: u64,
    limit: usize,
) -> Result<(u64, Vec<RecordBatch>), String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let builder =
        ParquetRecordBatchReaderBuilder::try_new(file).map_err(|e| format!("Parquet 解析失败：{e}"))?;
    let total_rows = builder.metadata().file_metadata().num_rows().max(0) as u64;
    if start_row >= total_rows || limit == 0 {
        return Ok((total_rows, Vec::new()));
    }

    let end_row = start_row.saturating_add(limit as u64).min(total_rows);
    let bounds = row_group_bounds(&builder);
    let selected: Vec<(usize, u64)> = bounds
        .into_iter()
        .filter(|&(_, rg_start, rg_end)| rg_end > start_row && rg_start < end_row)
        .map(|(idx, rg_start, _)| (idx, rg_start))
        .collect();
    if selected.is_empty() {
        return Ok((total_rows, Vec::new()));
    }

    let first_rg_start = selected[0].1;
    let rg_indices: Vec<usize> = selected.into_iter().map(|(idx, _)| idx).collect();
    let local_offset = (start_row - first_rg_start) as usize;

    let reader = builder
        .with_row_groups(rg_indices)
        .with_offset(local_offset)
        .with_limit(limit)
        .with_batch_size(limit.min(WINDOW_MAX_ROWS))
        .build()
        .map_err(|e| format!("Parquet 读取失败：{e}"))?;

    let mut batches = Vec::new();
    for item in reader {
        let batch = item.map_err(|e| format!("Parquet 解码失败：{e}"))?;
        if batch.num_rows() > 0 {
            batches.push(batch);
        }
    }
    Ok((total_rows, batches))
}

fn batch_to_json_lines(batch: &RecordBatch) -> Result<Vec<String>, String> {
    let mut buf = Vec::new();
    let mut writer = LineDelimitedWriter::new(&mut buf);
    writer
        .write(batch)
        .map_err(|e| format!("Parquet 转 JSON 失败：{e}"))?;
    writer
        .finish()
        .map_err(|e| format!("Parquet 转 JSON 失败：{e}"))?;
    let text = String::from_utf8(buf).map_err(|e| format!("Parquet JSON 编码无效：{e}"))?;
    Ok(text.lines().map(str::to_string).collect())
}

fn read_parquet_window_sync(
    path: &Path,
    start_row: u64,
    max_rows: u64,
    preview_chars: usize,
) -> Result<ParquetWindow, String> {
    let limit = (max_rows as usize).clamp(1, WINDOW_MAX_ROWS);
    let char_limit = preview_chars.clamp(32, 512);
    let (total_rows, batches) = read_batches_for_range(path, start_row, limit)?;
    if batches.is_empty() {
        return Ok(ParquetWindow {
            start_row: start_row.min(total_rows),
            rows: Vec::new(),
            total_rows,
        });
    }

    let mut rows = Vec::with_capacity(limit);
    let mut cell_buf = String::with_capacity(128);
    let mut current_row = start_row;

    for batch in &batches {
        let formatters = make_formatters(batch)?;
        let json_lines = batch_to_json_lines(batch)?;

        for row_offset in 0..batch.num_rows() {
            let mut cells = Vec::with_capacity(batch.num_columns());
            for (col_idx, col) in batch.columns().iter().enumerate() {
                if col.is_null(row_offset) {
                    cells.push(ParquetCell {
                        preview: String::new(),
                        is_null: true,
                        truncated: false,
                    });
                } else {
                    cell_buf.clear();
                    let _ = write!(&mut cell_buf, "{}", formatters[col_idx].value(row_offset));
                    let (preview, truncated) = truncate_chars(&cell_buf, char_limit);
                    cells.push(ParquetCell {
                        preview,
                        is_null: false,
                        truncated,
                    });
                }
            }

            let raw_json = json_lines
                .get(row_offset)
                .map(String::as_str)
                .unwrap_or("{}");
            let (json_preview, json_truncated) = truncate_chars(raw_json, JSON_PREVIEW_CHARS);

            rows.push(ParquetRowPreview {
                row_index: current_row,
                cells,
                json_preview,
                json_truncated,
            });
            current_row += 1;
        }
    }

    Ok(ParquetWindow {
        start_row,
        rows,
        total_rows,
    })
}

fn read_parquet_row_detail_sync(path: &Path, row_index: u64) -> Result<ParquetRowDetail, String> {
    let (total_rows, batches) = read_batches_for_range(path, row_index, 1)?;
    let batch = batches
        .into_iter()
        .find(|b| b.num_rows() > 0)
        .ok_or_else(|| format!("行索引 {row_index} 超出总行数 {total_rows}"))?;

    let formatters = make_formatters(&batch)?;
    let schema = batch.schema();
    let mut fields = Vec::with_capacity(batch.num_columns());
    let mut buf = String::new();

    for (col_idx, col) in batch.columns().iter().enumerate() {
        let field = schema.field(col_idx);
        let is_null = col.is_null(0);
        buf.clear();
        if !is_null {
            let _ = write!(&mut buf, "{}", formatters[col_idx].value(0));
        }
        fields.push(ParquetDetailField {
            name: field.name().clone(),
            data_type: format_data_type(field.data_type()),
            is_null,
            value: buf.clone(),
        });
    }

    let json = batch_to_json_lines(&batch)?
        .into_iter()
        .next()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|val| serde_json::to_string_pretty(&val).ok())
        .unwrap_or_else(|| "{}".to_string());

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
        let (_, batches) = read_batches_for_range(path, start, count)?;
        for batch in batches {
            lines.extend(batch_to_json_lines(&batch)?);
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

    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let meta_builder =
        ParquetRecordBatchReaderBuilder::try_new(file).map_err(|e| format!("Parquet 解析失败：{e}"))?;
    let bounds = row_group_bounds(&meta_builder);
    let col_names: Vec<String> = meta_builder
        .schema()
        .fields()
        .iter()
        .map(|f| f.name().clone())
        .collect();
    drop(meta_builder);

    let needle_lower = if case_sensitive {
        String::new()
    } else {
        query.to_lowercase()
    };

    let mut matches = Vec::with_capacity(max_matches.min(128));
    let mut truncated = false;
    let mut cell_buf = String::with_capacity(128);

    'outer: for (rg_idx, rg_start, _) in bounds {
        let rg_file = fs::File::open(path).map_err(|e| e.to_string())?;
        let builder = ParquetRecordBatchReaderBuilder::try_new(rg_file)
            .map_err(|e| format!("Parquet 解析失败：{e}"))?;
        let reader = builder
            .with_row_groups(vec![rg_idx])
            .with_batch_size(512)
            .build()
            .map_err(|e| format!("Parquet 搜索失败：{e}"))?;

        let mut rg_row_cursor = rg_start;
        for batch_res in reader {
            let batch = batch_res.map_err(|e| format!("Parquet 解码失败：{e}"))?;
            let formatters = make_formatters(&batch)?;
            for row_offset in 0..batch.num_rows() {
                let global_row_one_based = rg_row_cursor + row_offset as u64 + 1;
                for (col_idx, col) in batch.columns().iter().enumerate() {
                    if col.is_null(row_offset) {
                        continue;
                    }
                    cell_buf.clear();
                    let _ = write!(&mut cell_buf, "{}", formatters[col_idx].value(row_offset));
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
            rg_row_cursor += batch.num_rows() as u64;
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
    use arrow_array::{Int64Array, StringArray};
    use arrow_schema::{Field, Schema};
    use parquet::arrow::ArrowWriter;
    use parquet::basic::Compression;
    use parquet::file::properties::WriterProperties;

    fn write_sample_parquet(path: &Path, row_groups: usize, rows_per_group: usize) {
        let schema = Arc::new(Schema::new(vec![
            Field::new("id", DataType::Int64, false),
            Field::new("label", DataType::Utf8, true),
        ]));
        let props = WriterProperties::builder()
            .set_compression(Compression::ZSTD(Default::default()))
            .set_max_row_group_row_count(Some(rows_per_group))
            .build();
        let file = fs::File::create(path).unwrap();
        let mut writer = ArrowWriter::try_new(file, schema.clone(), Some(props)).unwrap();

        let mut next_id = 0_i64;
        for _ in 0..row_groups {
            let mut ids = Vec::with_capacity(rows_per_group);
            let mut labels: Vec<Option<String>> = Vec::with_capacity(rows_per_group);
            for _ in 0..rows_per_group {
                ids.push(next_id);
                if next_id % 10 == 0 {
                    labels.push(None);
                } else if next_id == 42 {
                    labels.push(Some("target-needle-value".to_string()));
                } else {
                    labels.push(Some(format!("row-{next_id}-{}", "x".repeat(300))));
                }
                next_id += 1;
            }
            let batch = RecordBatch::try_new(
                schema.clone(),
                vec![
                    Arc::new(Int64Array::from(ids)),
                    Arc::new(StringArray::from(labels)),
                ],
            )
            .unwrap();
            writer.write(&batch).unwrap();
            writer.flush().unwrap();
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
