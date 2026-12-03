use super::*;

#[test]
fn lists_one_level_and_opens_exact_nested_unicode_markdown_with_normal_save() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("管理");
    let nested = root.join("新 项目 #1");
    fs::create_dir_all(nested.join("深层")).unwrap();
    fs::write(root.join("笔记.md"), "独立的同名首页").unwrap();
    fs::write(root.join("忽略.txt"), "文本").unwrap();
    let path = nested.join("笔记.MARKDOWN");
    fs::write(&path, "\u{feff}# 中文\r\n").unwrap();
    let workspace = Workspace::default();
    let session = Session::default();
    assert!(workspace.list(&root, "").is_err());
    let folder = workspace.select(&root).unwrap();
    assert_eq!(folder.name, "管理");
    assert_eq!(folder.path, root);
    let entries = workspace.list(&root, "").unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries[0].directory);
    assert!(!entries[1].directory);
    assert_eq!(entries[0].relative, "新 项目 #1");
    assert_eq!(entries[1].name, "笔记.md");
    let children = workspace.list(&root, &entries[0].relative).unwrap();
    assert_eq!(children[0].relative, "新 项目 #1/深层");
    assert_eq!(children[1].relative, "新 项目 #1/笔记.MARKDOWN");
    assert!(workspace
        .list(&root, &children[0].relative)
        .unwrap()
        .is_empty());
    let doc = workspace
        .open_document(&session, &root, &children[1].relative)
        .unwrap();
    assert_eq!(doc.path, path);
    assert_eq!(doc.content, "# 中文\r\n");
    session.save(&doc.path, "新内容\r\n", &doc.version).unwrap();
    assert_eq!(fs::read(&path).unwrap(), "\u{feff}新内容\r\n".as_bytes());
    assert_eq!(
        fs::read_to_string(root.join("笔记.md")).unwrap(),
        "独立的同名首页"
    );
}

#[test]
fn replaced_or_unknown_root_and_non_relative_paths_are_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    let other = temp.path().join("other");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&other).unwrap();
    fs::write(root.join("note.md"), "inside").unwrap();
    let workspace = Workspace::default();
    let session = Session::default();
    workspace.select(&root).unwrap();
    assert!(workspace.select(&root.join("missing")).is_err());
    assert!(workspace.list(&root, "").is_ok());
    assert!(workspace.list(&other, "").is_err());
    for bad in [
        "../other/note.md",
        r"other\note.md",
        "/note.md",
        "a/./note.md",
        "a//note.md",
        "a/../b",
        "C:/notes",
        "NUL.md",
    ] {
        assert!(workspace.list(&root, bad).is_err(), "{bad}");
        assert!(
            workspace.open_document(&session, &root, bad).is_err(),
            "{bad}"
        );
    }
    assert!(workspace
        .open_document(&session, &root, "ignored.txt")
        .is_err());
    assert!(workspace
        .open_document(&session, &root, "missing.md")
        .is_err());
    fs::rename(&root, temp.path().join("old")).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(root.join("note.md"), "replacement").unwrap();
    assert!(workspace.list(&root, "").is_err());
    assert!(workspace.open_document(&session, &root, "note.md").is_err());
    workspace.select(&root).unwrap();
    assert_eq!(
        workspace
            .open_document(&session, &root, "note.md")
            .unwrap()
            .content,
        "replacement"
    );
    workspace.select(&other).unwrap();
    assert!(workspace.list(&root, "").is_err());
}

#[test]
fn junctions_and_hardlinks_are_never_read_or_written_through_the_folder() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("root");
    let outside = temp.path().join("outside");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&outside).unwrap();
    let straight = root.join("old.md");
    fs::write(&straight, "original").unwrap();
    let workspace = Workspace::default();
    let session = Session::default();
    workspace.select(&root).unwrap();
    let doc = workspace.open_document(&session, &root, "old.md").unwrap();
    let alias = outside.join("note.md");
    fs::hard_link(&straight, &alias).unwrap();
    assert!(workspace.open_document(&session, &root, "old.md").is_err());
    assert!(session.save(&doc.path, "changed", &doc.version).is_err());
    assert_eq!(fs::read_to_string(&alias).unwrap(), "original");
    let link = root.join("junction");
    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference='Stop'\nNew-Item -ItemType Junction -Path $env:AXIS_TEST_LINK -Target $env:AXIS_TEST_DESTINATION | Out-Null"])
        .env("AXIS_TEST_LINK", &link).env("AXIS_TEST_DESTINATION", &outside).status().unwrap();
    assert!(status.success());
    assert!(workspace
        .list(&root, "")
        .unwrap()
        .iter()
        .all(|e| e.name != "junction"));
    assert!(workspace.list(&root, "junction").is_err());
    assert!(workspace
        .open_document(&session, &root, "junction/note.md")
        .is_err());
    assert!(workspace.select(&link).is_err());
}
