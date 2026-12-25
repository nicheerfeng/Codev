//! Zero-dependency syntax checker for `codev ui check [path | -]`.
//! Validates balanced quotes/brackets, entry statement, known components,
//! `@Func`/`@Action` names, and catches accidental `key: value` named args inside calls.

use super::catalog_names::{KNOWN_COMPONENTS, KNOWN_CUSTOM_ACTIONS, ROOT_COMPONENT};

const BUILTIN_CALLS: &[&str] = &["Action", "Query", "Mutation"];
const BUILTIN_AT_NAMES: &[&str] = &[
    // Built-in functions
    "Count",
    "First",
    "Last",
    "Sum",
    "Avg",
    "Min",
    "Max",
    "Sort",
    "Filter",
    "Round",
    "Abs",
    "Floor",
    "Ceil",
    "Each",
    // Built-in action steps
    "Run",
    "ToAssistant",
    "OpenUrl",
    "Set",
    "Reset",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CheckReport {
    pub statements: usize,
    pub entry: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DelimKind {
    Paren { is_comp_call: bool, ternary_depth: usize },
    Bracket,
    Brace,
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

/// Extract concatenated ```` ```openui ```` / ```` ```openui-lang ```` fenced blocks if present;
/// otherwise return the raw input unchanged.
fn extract_openui_source(input: &str) -> String {
    let mut blocks: Vec<String> = Vec::new();
    let mut current: Option<Vec<&str>> = None;
    for line in input.lines() {
        let trimmed = line.trim_start();
        if let Some(ref mut buf) = current {
            if trimmed.starts_with("```") && trimmed.trim_end().chars().all(|c| c == '`') {
                blocks.push(buf.join("\n"));
                current = None;
            } else {
                buf.push(line);
            }
        } else if let Some(rest) = trimmed.strip_prefix("```") {
            let lang = rest.split_whitespace().next().unwrap_or("");
            if matches!(lang, "openui" | "openui-lang") {
                current = Some(Vec::new());
            }
        }
    }
    if let Some(buf) = current {
        blocks.push(buf.join("\n"));
    }
    if blocks.is_empty() {
        input.to_string()
    } else {
        blocks.join("\n")
    }
}

pub(super) fn validate_openui(input: &str) -> Result<CheckReport, Vec<String>> {
    let source = extract_openui_source(input);
    let bytes = source.as_bytes();
    let mut errors: Vec<String> = Vec::new();
    let mut stack: Vec<(DelimKind, usize)> = Vec::new();

    let mut i = 0usize;
    let mut line = 1usize;
    let mut at_stmt_start = true;
    let mut statement_count = 0usize;
    let mut has_root = false;
    let mut fallback_entry: Option<String> = None;

    // Statement LHS tracking (when at depth 0)
    let mut last_ident: Option<String> = None;
    let mut current_lhs: Option<String> = None;
    let mut expecting_entry_call = false;
    let mut prev_was_at = false;
    let mut prev_was_dot = false;
    let mut prev_was_ident = false;
    let mut prev_ident_text = String::new();
    let mut prev_ident_line = 1usize;
    let mut top_ternary_depth = 0usize;

    while i < bytes.len() {
        let b = bytes[i];

        // Newlines
        if b == b'\n' {
            line += 1;
            if stack.is_empty() && top_ternary_depth == 0 {
                at_stmt_start = true;
                current_lhs = None;
                expecting_entry_call = false;
            }
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            i += 1;
            continue;
        }

        // Whitespace
        if b == b' ' || b == b'\t' || b == b'\r' {
            i += 1;
            continue;
        }

        // Line comments (`//` or `#`) outside strings
        if (b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/') || b == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Strings (`"..."` or `'...'`) with backslash escapes
        if b == b'"' || b == b'\'' {
            let quote = b;
            let start_line = line;
            i += 1;
            let mut closed = false;
            while i < bytes.len() {
                let c = bytes[i];
                if c == b'\\' {
                    if i + 1 < bytes.len() {
                        if bytes[i + 1] == b'\n' {
                            line += 1;
                        }
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                if c == b'\n' {
                    line += 1;
                }
                if c == quote {
                    closed = true;
                    i += 1;
                    break;
                }
                i += 1;
            }
            if !closed {
                errors.push(format!("L{start_line}: 未闭合的字符串（缺少 {quote}）", quote = quote as char));
            }
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            continue;
        }

        // `@` prefix for functions/actions
        if b == b'@' {
            prev_was_at = true;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            i += 1;
            continue;
        }

        // Identifiers / component names / $state vars
        if is_ident_start(b) {
            let start = i;
            let ident_line = line;
            i += 1;
            while i < bytes.len() && is_ident_char(bytes[i]) {
                i += 1;
            }
            let ident = &source[start..i];
            let mut peek = i;
            while peek < bytes.len() && (bytes[peek] == b' ' || bytes[peek] == b'\t') {
                peek += 1;
            }
            let next_byte = bytes.get(peek).copied();

            // Check statement LHS: `id = expr` at depth 0
            if at_stmt_start && stack.is_empty() && next_byte == Some(b'=') && bytes.get(peek + 1) != Some(&b'=') {
                statement_count += 1;
                current_lhs = Some(ident.to_string());
                if ident == "root" {
                    has_root = true;
                }
                expecting_entry_call = !ident.starts_with('$');
                at_stmt_start = false;
                prev_was_at = false;
                prev_was_dot = false;
                prev_was_ident = false;
                last_ident = Some(ident.to_string());
                i = peek + 1;
                continue;
            }

            if expecting_entry_call && ident == ROOT_COMPONENT && next_byte == Some(b'(') && fallback_entry.is_none() {
                if let Some(ref lhs) = current_lhs {
                    fallback_entry = Some(lhs.clone());
                }
            }
            expecting_entry_call = false;

            if prev_was_at {
                if !BUILTIN_AT_NAMES.contains(&ident) && !KNOWN_CUSTOM_ACTIONS.contains(&ident) {
                    errors.push(format!("L{ident_line}: 未知的 @ 函数或动作 `@{ident}`"));
                }
            } else if !prev_was_dot && next_byte == Some(b'(') {
                let first_is_upper = ident.as_bytes().first().is_some_and(u8::is_ascii_uppercase);
                if first_is_upper
                    && !KNOWN_COMPONENTS.contains(&ident)
                    && !BUILTIN_CALLS.contains(&ident)
                {
                    errors.push(format!("L{ident_line}: 未知组件 `{ident}`"));
                }
            }

            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = true;
            prev_ident_text = ident.to_string();
            prev_ident_line = ident_line;
            last_ident = Some(ident.to_string());
            at_stmt_start = false;
            continue;
        }

        // Opening delimiters
        if b == b'(' || b == b'[' || b == b'{' {
            let kind = match b {
                b'(' => DelimKind::Paren {
                    is_comp_call: prev_was_ident
                        && prev_ident_text
                            .as_bytes()
                            .first()
                            .is_some_and(u8::is_ascii_uppercase),
                    ternary_depth: 0,
                },
                b'[' => DelimKind::Bracket,
                _ => DelimKind::Brace,
            };
            stack.push((kind, line));
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            i += 1;
            continue;
        }

        // Closing delimiters
        if b == b')' || b == b']' || b == b'}' {
            let matches = matches!(
                (stack.last().map(|(k, _)| *k), b),
                (Some(DelimKind::Paren { .. }), b')')
                    | (Some(DelimKind::Bracket), b']')
                    | (Some(DelimKind::Brace), b'}')
            );
            if matches {
                stack.pop();
            } else {
                errors.push(format!("L{line}: 多余或不匹配的闭合符 `{}`", b as char));
            }
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            i += 1;
            continue;
        }

        // Ternary `?`
        if b == b'?' {
            if let Some((DelimKind::Paren { ternary_depth, .. }, _)) = stack.last_mut() {
                *ternary_depth += 1;
            } else if stack.is_empty() {
                top_ternary_depth += 1;
            }
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            i += 1;
            continue;
        }

        // Colon `:` — ternary separator, object key separator, OR accidental named arg `foo: bar`
        if b == b':' {
            match stack.last_mut() {
                Some((DelimKind::Paren { is_comp_call, ternary_depth }, _)) => {
                    if *ternary_depth > 0 {
                        *ternary_depth -= 1;
                    } else if *is_comp_call && prev_was_ident {
                        errors.push(format!(
                            "L{prev_ident_line}: 禁止在组件调用中使用命名参数 `{prev_ident_text}:`，请改用严格位置参数（跳过可选参数传 null）"
                        ));
                    }
                }
                None if top_ternary_depth > 0 => {
                    top_ternary_depth -= 1;
                }
                _ => {}
            }
            prev_was_at = false;
            prev_was_dot = false;
            prev_was_ident = false;
            expecting_entry_call = false;
            at_stmt_start = false;
            i += 1;
            continue;
        }

        prev_was_dot = b == b'.';
        prev_was_at = false;
        prev_was_ident = false;
        if b != b' ' && b != b'\t' {
            expecting_entry_call = false;
            at_stmt_start = false;
        }
        i += 1;
    }

    for (kind, open_line) in stack {
        let ch = match kind {
            DelimKind::Paren { .. } => '(',
            DelimKind::Bracket => '[',
            DelimKind::Brace => '{',
        };
        errors.push(format!("L{open_line}: 未闭合的 `{ch}`"));
    }

    if statement_count == 0 {
        errors.push("未检测到任何 `identifier = Expression` 语句".to_string());
    } else if !has_root && fallback_entry.is_none() {
        let _ = last_ident;
        errors.push(format!(
            "缺少入口语句 `root = {ROOT_COMPONENT}(...)`（也未找到调用 {ROOT_COMPONENT} 的语句）"
        ));
    }

    if errors.is_empty() {
        let entry = if has_root {
            "root".to_string()
        } else {
            fallback_entry.unwrap_or_else(|| "root".to_string())
        };
        Ok(CheckReport {
            statements: statement_count,
            entry,
        })
    } else {
        Err(errors)
    }
}

#[cfg(test)]
mod tests {
    use super::validate_openui;

    #[test]
    fn accepts_valid_iris_scatter_and_fenced_block() {
        let fenced = r#"说明文字
```openui
root = Col([Heading("Iris", 2), chart], "sm")
s1 = ScatterSeries("setosa", [[1.4, 0.2, "S1"], [1.5, 0.2, "S2"]])
s2 = ScatterSeries("versicolor", [{x: 4.7, y: 1.4, label: "V1"}])
chart = ScatterChart([s1, s2], "花瓣长", "花瓣宽", "分布")
```
结束文字"#;
        let report = validate_openui(fenced).expect("should pass");
        assert_eq!(report.entry, "root");
        assert_eq!(report.statements, 4);
    }

    #[test]
    fn accepts_ternary_objects_and_canvas_strings() {
        let code = r#"
root = Col([filter, c], "sm")
$mode = "a"
label = $mode == "a" ? "甲" : "乙"
filter = FormControl(label, Select("m", [SelectItem("a", "A")], null, {required: true}, $mode))
c = Canvas("<script>const o={x:1};if(o.x>0){console.log('hi:there')}</script>", 200, "Demo", {mode: $mode})
"#;
        let report = validate_openui(code).expect("should pass");
        assert_eq!(report.entry, "root");
        assert_eq!(report.statements, 5);
    }

    #[test]
    fn rejects_named_arg_syntax_unknown_component_and_unknown_at() {
        let code = r#"
root = Col([bad, x])
bad = UnknownCard(title: "nope")
x = @DoesNotExist(1)
"#;
        let errs = validate_openui(code).expect_err("should fail");
        assert!(errs.iter().any(|e| e.contains("UnknownCard")));
        assert!(errs.iter().any(|e| e.contains("命名参数 `title:`")));
        assert!(errs.iter().any(|e| e.contains("@DoesNotExist")));
    }

    #[test]
    fn rejects_unclosed_quote_bracket_and_missing_root() {
        let code = r#"card = Card([Heading("unclosed)"#;
        let errs = validate_openui(code).expect_err("should fail");
        assert!(errs.iter().any(|e| e.contains("未闭合的字符串")));
        assert!(errs.iter().any(|e| e.contains("未闭合的 `(`")));
        assert!(errs.iter().any(|e| e.contains("未闭合的 `[`")));
        assert!(errs.iter().any(|e| e.contains("缺少入口语句")));
    }
}
