use super::FsService;
use crate::util::lock_or_recover;
use crate::workspace::to_canon;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Arc;

/// Hard cap on entries a search/grep walker may visit before bailing. Protects
/// against pathological roots like $HOME where there's no .gitignore.
pub const MAX_SCANNED: usize = 200_000;

/// Directory names pruned unconditionally during explorer/host search & grep.
pub const PRUNE_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".turbo",
    ".cache",
    ".venv",
    "__pycache__",
    ".ruff_cache",
    "vendor",
    "artifacts",
    ".reference-cache",
    ".playwright-cli",
    "output",
];

pub fn keep_search_entry(dent: &ignore::DirEntry) -> bool {
    if dent.depth() == 0 {
        return true;
    }
    dent.file_name()
        .to_str()
        .map(|name| !PRUNE_DIRS.contains(&name))
        .unwrap_or(true)
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    pub path: String,
    #[ts(type = "number")]
    pub line_number: u64,
    #[ts(type = "number")]
    pub byte_offset: u64,
    pub line: String,
}

struct MatchSink<'a> {
    matches: &'a mut Vec<GrepMatch>,
    path: String,
    cancel: &'a AtomicBool,
    cap: usize,
}

impl Sink for MatchSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _: &Searcher, hit: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        if self.cancel.load(AtomicOrdering::Acquire) || self.matches.len() >= self.cap {
            return Ok(false);
        }
        let Ok(line) = std::str::from_utf8(hit.bytes()) else {
            return Ok(false);
        };
        self.matches.push(GrepMatch {
            path: self.path.clone(),
            line_number: hit.line_number().expect("line numbers enabled"),
            byte_offset: hit.absolute_byte_offset(),
            line: line.trim_end_matches(['\r', '\n']).chars().take(400).collect(),
        });
        Ok(self.matches.len() < self.cap)
    }
}

impl FsService {
    pub fn cancel_search(&self, request_id: &str) {
        if let Some(flag) = lock_or_recover(&self.search_cancels).remove(request_id) {
            flag.store(true, AtomicOrdering::Release);
        }
    }

    pub fn search_files(
        &self,
        root: &Path,
        query: &str,
        limit: usize,
        request_id: Option<&str>,
    ) -> Result<Vec<SearchHit>, String> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(rid) = request_id {
            lock_or_recover(&self.search_cancels).insert(rid.to_string(), cancel.clone());
        }
        let needle = query.trim().to_ascii_lowercase();
        let cap = limit.clamp(1, 500);
        let mut hits = Vec::new();
        let mut scanned: usize = 0;
        let walker = WalkBuilder::new(root)
            .hidden(false)
            .git_ignore(true)
            .max_depth(Some(12))
            .filter_entry(keep_search_entry)
            .build();
        for entry in walker.flatten() {
            if cancel.load(AtomicOrdering::Acquire) {
                break;
            }
            if entry.depth() == 0 {
                continue;
            }
            scanned += 1;
            if scanned > MAX_SCANNED {
                break;
            }
            let path = entry.path();
            let rel = path.strip_prefix(root).unwrap_or(path);
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let name = entry.file_name().to_string_lossy().into_owned();
            if needle.is_empty()
                || name.to_ascii_lowercase().contains(&needle)
                || rel_str.to_ascii_lowercase().contains(&needle)
            {
                hits.push(SearchHit {
                    path: to_canon(path),
                    rel_path: rel_str,
                    name,
                    is_dir: entry.file_type().is_some_and(|ft| ft.is_dir()),
                });
                if hits.len() >= cap {
                    break;
                }
            }
        }
        if let Some(rid) = request_id {
            lock_or_recover(&self.search_cancels).remove(rid);
        }
        Ok(hits)
    }

    pub fn grep(
        &self,
        root: &Path,
        pattern: &str,
        case_sensitive: bool,
        regex: bool,
        limit: usize,
        request_id: Option<&str>,
    ) -> Result<Vec<GrepMatch>, String> {
        if pattern.is_empty() {
            return Ok(Vec::new());
        }
        let raw_pattern = if regex {
            pattern.to_string()
        } else {
            regex_escape_literal(pattern)
        };
        let matcher = RegexMatcherBuilder::new()
            .case_insensitive(!case_sensitive)
            .build(&raw_pattern)
            .map_err(|e| format!("无效匹配表达式：{e}"))?;
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(rid) = request_id {
            lock_or_recover(&self.search_cancels).insert(rid.to_string(), cancel.clone());
        }
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .line_number(true)
            .build();
        let cap = limit.clamp(1, 500);
        let mut matches = Vec::new();
        let mut scanned: usize = 0;
        let walker = WalkBuilder::new(root)
            .hidden(false)
            .git_ignore(true)
            .max_depth(Some(12))
            .filter_entry(keep_search_entry)
            .build();
        for entry in walker.flatten() {
            if cancel.load(AtomicOrdering::Acquire) || matches.len() >= cap {
                break;
            }
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            scanned += 1;
            if scanned > MAX_SCANNED {
                break;
            }
            let path = entry.path();
            let mut sink = MatchSink {
                matches: &mut matches,
                path: to_canon(path),
                cancel: &cancel,
                cap,
            };
            let first = sink.matches.len();
            let _ = searcher.search_path(&matcher, path, &mut sink);
            // Like unreadable entries, skip files removed or changed during the walk.
            if matches.len() > first
                && map_disk_offsets(path, &mut matches[first..], &cancel).is_err()
            {
                matches.truncate(first);
            }
        }
        if let Some(rid) = request_id {
            lock_or_recover(&self.search_cancels).remove(rid);
        }
        Ok(matches)
    }
}

// grep-searcher reports offsets in decoded UTF-8. Only BOM files need adjustment.
fn map_disk_offsets(path: &Path, hits: &mut [GrepMatch], cancel: &AtomicBool) -> Result<(), String> {
    use std::io::Read;
    let mut prefix = [0; 3];
    let len = std::fs::File::open(path)
        .and_then(|mut file| file.read(&mut prefix))
        .map_err(|err| err.to_string())?;
    match &prefix[..len] {
        [0xef, 0xbb, 0xbf] => {
            for hit in hits {
                hit.byte_offset += 3;
            }
            return Ok(());
        }
        [0xff, 0xfe, ..] | [0xfe, 0xff, ..] => {}
        _ => return Ok(()),
    }
    let mut rows = super::text_rows::TextRows::new(path)?;
    let mut buf = Vec::new();
    let mut line = 1;
    for hit in hits {
        while line < hit.line_number {
            if cancel.load(AtomicOrdering::Acquire) {
                return Ok(());
            }
            let Some(text) = rows.next(&mut buf)? else {
                return Err("文件已变化".into());
            };
            if text.ends_with('\n') {
                line += 1;
            }
        }
        hit.byte_offset = rows.offset;
    }
    Ok(())
}

fn regex_escape_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        if matches!(
            ch,
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::text_rows::read_text_line_previews_sync;

    #[test]
    fn bom_offsets_refer_to_disk_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("bom.txt");
        let text = "中文🙂\r\nneedle\n";
        let utf16 = text.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>();
        for bytes in [&[b"\xef\xbb\xbf".as_slice(), text.as_bytes()].concat(),
                      &[b"\xff\xfe".as_slice(), &utf16].concat()] {
            std::fs::write(&file, bytes).unwrap();
            let hits = FsService::new().grep(dir.path(), "needle", false, false, 5, None).unwrap();
            let page = read_text_line_previews_sync(&file, 1, hits[0].byte_offset, 1, 0).unwrap();
            assert_eq!(page.lines[0].preview, "needle");
        }
    }

    #[test]
    fn search_results_open_the_matching_page_without_reading_the_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("记录.log");
        std::fs::write(&file, "第一行\r\nneedle.*\r\nend").unwrap();
        let fs = FsService::new();
        let names = fs.search_files(dir.path(), "记录", 10, None).unwrap();
        let hits = fs.grep(dir.path(), "NEEDLE.*", false, false, 10, None).unwrap();
        assert_eq!(names[0].path, hits[0].path);
        assert_eq!(hits[0].line_number, 2);
        let page = read_text_line_previews_sync(&file, 1, hits[0].byte_offset, 1, 0).unwrap();
        assert_eq!(page.lines[0].preview, "needle.*");
        assert!(page.has_more);
        let next = read_text_line_previews_sync(&file, 2, page.next_offset, 1, 0).unwrap();
        assert_eq!(next.lines[0].preview, "end");
        assert!(!next.has_more);
    }

    #[test]
    fn prunes_heavy_dirs_even_without_gitignore() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "needle_here").unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("node_modules/pkg/main.rs"), "needle_here").unwrap();
        std::fs::create_dir_all(root.join("target/debug")).unwrap();
        std::fs::write(root.join("target/debug/main.rs"), "needle_here").unwrap();
        let fs = FsService::new();
        let files = fs.search_files(root, "main.rs", 20, None).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].rel_path, "src/main.rs");
        let greps = fs.grep(root, "needle_here", false, false, 20, None).unwrap();
        assert_eq!(greps.len(), 1);
        assert!(greps[0].path.ends_with("src/main.rs"));
    }
}
