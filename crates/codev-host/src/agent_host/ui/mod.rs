//! Built-in OpenUI chat rendering skill (`codev ui help` / `codev ui check`).

mod catalog_names;
mod check;

use std::io::Read;

pub(super) const GUIDE: &str = include_str!("SKILL.md");

/// Intercept `<codev> ui [help | check [path|-]]`.
pub fn run_ui_cli() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("ui") {
        return;
    }
    let rest = &args[1..];
    if rest.is_empty() || matches!(rest[0].as_str(), "help" | "--help" | "-h") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    if rest[0] == "check" {
        let content = match rest.get(1).map(String::as_str) {
            None | Some("-") => {
                let mut buf = String::new();
                if let Err(err) = std::io::stdin().read_to_string(&mut buf) {
                    eprintln!("Codev ui check: 读取 stdin 失败：{err}");
                    std::process::exit(1);
                }
                buf
            }
            Some(path) => match std::fs::read_to_string(path) {
                Ok(text) => text,
                Err(err) => {
                    eprintln!("Codev ui check: 读取文件 `{path}` 失败：{err}");
                    std::process::exit(1);
                }
            },
        };
        match check::validate_openui(&content) {
            Ok(report) => {
                println!("OK ({} statements, root={})", report.statements, report.entry);
                std::process::exit(0);
            }
            Err(errors) => {
                eprintln!("Codev ui check: 发现 {} 处问题：", errors.len());
                for err in errors {
                    eprintln!("  - {err}");
                }
                std::process::exit(1);
            }
        }
    }
    eprintln!(
        "Codev ui: 未知子命令 `{}`（可用：codev ui help | codev ui check [path|-]）",
        rest[0]
    );
    std::process::exit(1);
}

#[cfg(test)]
mod tests {
    use super::GUIDE;

    #[test]
    fn guide_contains_openui_fence_and_canvas_spec() {
        assert!(GUIDE.contains("```openui"));
        assert!(GUIDE.contains("Canvas("));
        assert!(GUIDE.contains("Svg("));
        assert!(GUIDE.contains("ScatterChart("));
        assert!(GUIDE.contains("codev ui check"));
        assert!(GUIDE.contains("@Filter("));
        assert!(GUIDE.contains("@Each("));
    }
}
