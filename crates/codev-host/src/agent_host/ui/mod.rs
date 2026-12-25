//! Built-in OpenUI chat rendering skill (`codev ui help`).

pub(super) const GUIDE: &str = include_str!("SKILL.md");

/// Intercept `<codev> ui [help]` and print the auto-generated OpenUI skill guide.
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
    eprintln!("Codev ui: 未知子命令 `{}`（可用：codev ui help）", rest[0]);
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
        assert!(GUIDE.contains("@Filter("));
        assert!(GUIDE.contains("@Each("));
    }
}
