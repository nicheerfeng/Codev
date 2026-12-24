mod common;

use common::FsFixture;
use codev_lib::modules::fs::tree::{fs_read_dir, EntryKind};

#[test]
fn read_dir_orders_dirs_before_files_then_alpha() {
    let fx = FsFixture::new();
    fx.mkdir("zdir");
    fx.mkdir("adir");
    fx.mkdir("dir10");
    fx.mkdir("dir2");
    fx.write("zfile.txt", "");
    fx.write("afile.txt", "");
    fx.write("file10.txt", "");
    fx.write("file2.txt", "");

    let entries = fs_read_dir(fx.root_str(), false, None).expect("read_dir");
    let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "adir",
            "dir2",
            "dir10",
            "zdir",
            "afile.txt",
            "file2.txt",
            "file10.txt",
            "zfile.txt",
        ],
    );
    assert!(matches!(entries[0].kind, EntryKind::Dir));
    assert!(matches!(entries[4].kind, EntryKind::File));
}

#[test]
fn read_dir_hides_dotfiles_by_default() {
    let fx = FsFixture::new();
    fx.write(".secret", "");
    fx.write("visible.txt", "");

    let hidden_off = fs_read_dir(fx.root_str(), false, None).expect("read_dir");
    let names: Vec<&str> = hidden_off.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, vec!["visible.txt"]);

    let hidden_on = fs_read_dir(fx.root_str(), true, None).expect("read_dir");
    let names: Vec<&str> = hidden_on.iter().map(|e| e.name.as_str()).collect();
    assert!(names.contains(&".secret"));
}

#[test]
fn read_dir_returns_size_for_files() {
    let fx = FsFixture::new();
    fx.write("known.txt", "abcdef");

    let entries = fs_read_dir(fx.root_str(), false, None).expect("read_dir");
    let entry = entries.iter().find(|e| e.name == "known.txt").unwrap();
    assert_eq!(entry.size, 6);
    assert!(matches!(entry.kind, EntryKind::File));
}
