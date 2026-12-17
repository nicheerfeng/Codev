//! The preview, copy and search paths must agree on row boundaries and disk offsets.
use super::text_codec::TextCodec;
use serde::Serialize;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

const CHUNK: usize = 64 * 1024;

pub struct TextRows {
    reader: BufReader<File>,
    pub codec: TextCodec,
    pub offset: u64,
    pub size: u64,
}

impl TextRows {
    pub fn open(path: &Path) -> Result<Option<Self>, String> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        let mut reader = BufReader::with_capacity(CHUNK, file);
        let sample = reader.fill_buf().map_err(|e| e.to_string())?;
        let Some(codec) = TextCodec::detect(sample, sample.len() as u64 == size) else {
            return Ok(None);
        };
        let skip = codec.bom().len();
        reader.consume(skip);
        Ok(Some(Self { reader, codec, offset: skip as u64, size }))
    }

    pub fn new(path: &Path) -> Result<Self, String> {
        Self::open(path)?.ok_or_else(|| "该文件不是可识别的文本".to_owned())
    }

    pub fn seek(&mut self, offset: u64) -> Result<(), String> {
        let start = offset.min(self.size).max(self.codec.bom().len() as u64);
        if start != self.offset {
            self.reader.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
            self.offset = start;
        }
        Ok(())
    }

    /// Continue extremely long lines in bounded rows instead of discarding their tail.
    pub fn next<'a>(&mut self, bytes: &'a mut Vec<u8>) -> Result<Option<std::borrow::Cow<'a, str>>, String> {
        bytes.clear();
        let newline = self.codec.newline();
        while bytes.len() < CHUNK {
            let remaining = CHUNK - bytes.len();
            let n = (&mut self.reader).take(remaining as u64)
                .read_until(b'\n', bytes).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            // A UTF-16 code unit may contain 0x0A without being a newline.
            if newline.len() == 2 && !bytes.len().is_multiple_of(2) {
                let mut tail = [0];
                self.reader.read_exact(&mut tail).map_err(|e| e.to_string())?;
                bytes.push(tail[0]);
            }
            if bytes.ends_with(newline) { break; }
        }
        if bytes.is_empty() { return Ok(None); }
        let mut end = bytes.len();
        let decoded = loop {
            if let Some(text) = self.codec.decode(&bytes[..end]) { break text; }
            // UTF-8/GB18030 use up to four bytes; UTF-16 can split a surrogate pair.
            if bytes.len() != CHUNK || self.offset + bytes.len() as u64 >= self.size || bytes.len() - end >= 3 {
                return Err(format!("无法按 {} 解码文本", self.codec.label()));
            }
            end -= 1;
        };
        if end != bytes.len() {
            self.reader.seek_relative(end as i64 - bytes.len() as i64).map_err(|e| e.to_string())?;
        }
        self.offset += end as u64;
        Ok(Some(decoded))
    }
}

const LINE_PREVIEW_MAX: u64 = 80;
const LINE_PREVIEW_SCAN_MAX: u64 = 2 * 1024 * 1024;

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct TextLinePreview {
    pub preview: String,
    #[ts(type = "number")]
    pub offset: u64,
    #[ts(type = "number")]
    pub next_offset: u64,
    pub truncated: bool,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct TextLinePreviewWindow {
    #[ts(type = "number")]
    pub start_line: u64,
    pub lines: Vec<TextLinePreview>,
    #[ts(type = "number")]
    pub next_offset: u64,
    #[ts(type = "number")]
    pub total_bytes: u64,
    pub has_more: bool,
}

/// 普通文本按完整行分块；记录型预览可指定字符上限。
pub fn read_text_line_previews_sync(
    path: &Path,
    start_line: u64,
    start_offset: u64,
    max_lines: u64,
    preview_chars: usize,
) -> Result<TextLinePreviewWindow, String> {
    let mut rows = TextRows::new(path)?;
    rows.seek(start_offset)?;
    let start = rows.offset;
    let mut bytes = Vec::new();
    let mut lines = Vec::new();
    let limit = max_lines.clamp(1, LINE_PREVIEW_MAX) as usize;
    while lines.len() < limit && rows.offset - start < LINE_PREVIEW_SCAN_MAX {
        let offset = rows.offset;
        let Some(text) = rows.next(&mut bytes)? else { break };
        let text = text.trim_end_matches(['\r', '\n']);
        let cut = if preview_chars == 0 {
            None
        } else {
            text.char_indices().nth(preview_chars.clamp(32, 512))
        };
        lines.push(TextLinePreview {
            preview: text[..cut.map_or(text.len(), |(i, _)| i)].to_owned(),
            offset,
            next_offset: rows.offset,
            truncated: cut.is_some(),
        });
    }
    Ok(TextLinePreviewWindow {
        start_line,
        lines,
        next_offset: rows.offset,
        total_bytes: rows.size,
        has_more: rows.offset < rows.size,
    })
}
