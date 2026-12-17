//! File encoding is independent of the file name. Keep the BOM out of editor text.
use chardetng::EncodingDetector;
use encoding_rs::{Encoding, GB18030, GBK, UTF_16BE, UTF_16LE, UTF_8};
use std::borrow::Cow;

#[derive(Clone, Copy, Debug)]
pub struct TextCodec {
    encoding: &'static Encoding,
    bom: &'static [u8],
}

fn signature(encoding: &'static Encoding) -> Option<&'static [u8]> {
    if encoding == UTF_8 {
        Some(b"\xef\xbb\xbf")
    } else if encoding == UTF_16LE {
        Some(b"\xff\xfe")
    } else if encoding == UTF_16BE {
        Some(b"\xfe\xff")
    } else {
        None
    }
}

fn utf16_without_bom(bytes: &[u8]) -> Option<&'static Encoding> {
    let mut little = 0;
    let mut big = 0;
    for pair in bytes.chunks_exact(2) {
        match pair {
            [1..=127, 0] => little += 1,
            [0, 1..=127] => big += 1,
            _ => {}
        }
    }
    let threshold = (bytes.len() / 16).max(2);
    if little >= threshold && big == 0 {
        Some(UTF_16LE)
    } else if big >= threshold && little == 0 {
        Some(UTF_16BE)
    } else {
        None
    }
}

impl TextCodec {
    /// A page probe can end halfway through a multibyte character.
    pub fn detect(bytes: &[u8], complete: bool) -> Option<Self> {
        if let Some((encoding, _)) = Encoding::for_bom(bytes) {
            return Some(Self { encoding, bom: signature(encoding)? });
        }
        let sample = &bytes[..bytes.len().min(8192)];
        let encoding = if sample.contains(&0) {
            utf16_without_bom(sample)?
        } else {
            if sample.iter().filter(|&&b| matches!(b, 0..=8 | 14..=31)).count() * 20 > sample.len() {
                return None;
            }
            match std::str::from_utf8(bytes) {
                Ok(_) => UTF_8,
                Err(err) if !complete && err.error_len().is_none() => UTF_8,
                Err(_) => {
                    let mut detector = EncodingDetector::new();
                    detector.feed(bytes, complete);
                    // Chinese Windows exports often have too little text for statistical detection.
                    let guessed = detector.guess(Some(b"cn"), false);
                    if guessed == GBK && bytes.windows(4).any(|s| {
                        matches!(s, [0x81..=0xfe, b'0'..=b'9', 0x81..=0xfe, b'0'..=b'9'])
                    }) {
                        GB18030
                    } else {
                        guessed
                    }
                }
            }
        };
        Some(Self { encoding, bom: &[] })
    }

    pub fn from_label(label: &str) -> Result<Self, String> {
        let (name, bom) = match label.strip_suffix("+BOM") {
            Some(name) => (name, true),
            None => (label, false),
        };
        let encoding = Encoding::for_label_no_replacement(name.as_bytes()).ok_or("未知文本编码")?;
        Ok(Self {
            encoding,
            bom: if bom { signature(encoding).ok_or("无效的编码标记")? } else { &[] },
        })
    }

    pub fn label(self) -> String {
        let mut name = self.encoding.name().to_owned();
        if !self.bom.is_empty() {
            name.push_str("+BOM");
        }
        name
    }

    pub fn bom(self) -> &'static [u8] {
        self.bom
    }

    pub fn newline(self) -> &'static [u8] {
        if self.encoding == UTF_16LE {
            b"\n\0"
        } else if self.encoding == UTF_16BE {
            b"\0\n"
        } else {
            b"\n"
        }
    }

    pub fn decode<'a>(self, bytes: &'a [u8]) -> Option<Cow<'a, str>> {
        let text = self.encoding.decode_without_bom_handling_and_without_replacement(bytes)?;
        (!text.contains('\0')).then_some(text)
    }

    pub fn encode<'a>(self, text: &'a str) -> Result<Cow<'a, [u8]>, String> {
        if self.encoding == UTF_8 {
            return Ok(Cow::Borrowed(text.as_bytes()));
        }
        if self.encoding == UTF_16LE || self.encoding == UTF_16BE {
            let little = self.encoding == UTF_16LE;
            let bytes = text.encode_utf16().flat_map(|unit| {
                if little { unit.to_le_bytes() } else { unit.to_be_bytes() }
            });
            return Ok(Cow::Owned(bytes.collect()));
        }
        let (bytes, _, errors) = self.encoding.encode(text);
        if errors || self.decode(&bytes).as_deref() != Some(text) {
            return Err(format!("{} 无法表示部分字符，未覆盖原文件", self.encoding.name()));
        }
        Ok(bytes)
    }

    pub fn encode_file(self, text: &str) -> Result<Vec<u8>, String> {
        let bytes = self.encode(text)?;
        if self.bom.is_empty() {
            return Ok(bytes.into_owned());
        }
        Ok([self.bom, bytes.as_ref()].concat())
    }
}

pub fn decode_file(bytes: Vec<u8>) -> Option<(String, String)> {
    let codec = TextCodec::detect(&bytes, true)?;
    let content = if codec.encoding == UTF_8 && codec.bom.is_empty() {
        if bytes.contains(&0) { return None; }
        String::from_utf8(bytes).ok()?
    } else {
        codec.decode(&bytes[codec.bom.len()..])?.into_owned()
    };
    Some((content, codec.label()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_bytes_survive_editor_round_trip() {
        for (label, text) in [
            ("UTF-8", ""), ("UTF-8+BOM", "中文"), ("UTF-16LE+BOM", "中文\r\nHello"),
            ("UTF-16BE+BOM", "文本"), ("UTF-16LE", "hello 中文"),
            ("GBK", "中文文本\r\nHello"), ("GBK", "你好"), ("gb18030", "中文文本🦀"),
        ] {
            let bytes = TextCodec::from_label(label).unwrap().encode_file(text).unwrap();
            let (decoded, detected) = decode_file(bytes.clone()).unwrap();
            assert_eq!(decoded, text, "{label} detected as {detected}");
            assert_eq!(TextCodec::from_label(&detected).unwrap().encode_file(&decoded).unwrap(), bytes);
        }
        assert!(TextCodec::from_label("GBK").unwrap().encode_file("🦀").is_err());
        assert!(decode_file(b"PNG\0\x89image".to_vec()).is_none());
    }
}
