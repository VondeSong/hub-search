use super::*;

const CHILD: &str = "./axis-pages/958c4861-76a3-44bb-8233-e68279006939.md";
const SECOND: &str = "./axis-pages/7ff504fc-846b-42e7-9564-917487ca8e26.md";
const BLANK: &str = "./axis-pages/546b96c1-0f02-4c08-9f05-5a4155608701.md";

fn owner(doc: &Document) -> PageOwner {
    PageOwner::Document {
        path: doc.path.clone(),
        expected_version: doc.version.clone(),
    }
}

#[test]
fn draft_child_tree_moves_with_actual_content_previews_and_attachments() {
    let n = Notes::new();
    let app = n.grants;
    let draft_id = "8c774407-c904-4e34-aa4e-41f8df2f41ba";
    let draft = PageOwner::Draft {
        draft_id: draft_id.into(),
    };
    let session = Session::default();
    assert!(session
        .resolve_child_page(&app, &draft, CHILD)
        .unwrap()
        .is_none());
    assert!(!app.exists());
    let original = session.open_child_page(&app, &draft, CHILD).unwrap();
    assert_eq!(original.content, "");
    let empty = session
        .resolve_child_page(&app, &draft, CHILD)
        .unwrap()
        .unwrap();
    assert_eq!(empty.title, "");
    assert_eq!(empty.excerpt, None);
    let nested = session
        .open_child_page(&app, &owner(&original), SECOND)
        .unwrap();
    let asset = session
        .with_attachment_store(&nested.path, true, |s| s.import("图.gif", b"GIF89a-child"))
        .unwrap();
    let body = format!(
        "# 深层页\r\n\r\n第一段有**重点**。\r\n\r\n{}",
        asset.markdown
    );
    session.save(&nested.path, &body, &nested.version).unwrap();
    let first = format!("# 标题\r\n\r\n子页面首段\r\n\r\n[[{SECOND}]]");
    session
        .save(&original.path, &first, &original.version)
        .unwrap();
    let preview = session
        .resolve_child_page(&app, &draft, CHILD)
        .unwrap()
        .unwrap();
    assert_eq!(
        (preview.title.as_str(), preview.excerpt.as_deref()),
        ("标题", Some("子页面首段"))
    );
    // The direct child is undone at first save, but its explicit receipt follows
    // this draft so redoing the card restores the edited child rather than a blank.
    let root_body = format!("[[{BLANK}]]");
    let root = session
        .save_as_draft_with_pages(
            &n.source,
            &root_body,
            &app,
            draft_id,
            &[],
            &[CHILD.into()],
            |_| true,
        )
        .unwrap()
        .unwrap();
    crate::draft_attachments::discard(&app, draft_id).unwrap();
    assert!(!original.path.exists());
    let redone = session
        .save(
            &root.path,
            &format!("[[{CHILD}]]\n\n{root_body}"),
            &root.version,
        )
        .unwrap();
    let fresh = Session::default();
    let reopened = fresh.open(&redone.path).unwrap();
    let child = fresh
        .open_child_page(&app, &owner(&reopened), CHILD)
        .unwrap();
    assert_eq!(child.content, first);
    let deep = fresh.open_child_page(&app, &owner(&child), SECOND).unwrap();
    assert_eq!(deep.content, body);
    assert_eq!(
        fs::read(deep.path.parent().unwrap().join(&asset.href)).unwrap(),
        b"GIF89a-child"
    );
    // Another note's document in the common axis-pages directory must stay behind.
    let other = reopened.path.parent().unwrap().join(SECOND);
    fs::write(&other, "无关内容").unwrap();
    let copied = fresh
        .save_as(
            &n.outside,
            &redone.content,
            Some(&reopened.path),
            Some(&reopened.version),
            |_| true,
        )
        .unwrap()
        .unwrap();
    assert!(!copied.path.parent().unwrap().join(BLANK).exists());
    assert!(!copied.path.parent().unwrap().join(SECOND).exists());
    let child = fresh.open_child_page(&app, &owner(&copied), CHILD).unwrap();
    let deep = fresh.open_child_page(&app, &owner(&child), SECOND).unwrap();
    assert_eq!(deep.content, body);
    assert_eq!(
        fs::read(deep.path.parent().unwrap().join(&asset.href)).unwrap(),
        b"GIF89a-child"
    );
}

#[test]
fn children_are_lazy_and_conflicts_do_not_overwrite_parent_or_child() {
    let n = Notes::new();
    let session = Session::default();
    let source = session.open(&n.source).unwrap();
    for bad in [
        "../axis-pages/note.md",
        "./axis-pages/../outside.md",
        "axis-pages/id.md",
        "./axis-pages/NUL.md",
    ] {
        assert!(session
            .open_child_page(&n.grants, &owner(&source), bad)
            .is_err());
    }
    let child_dir = n.source.with_file_name("axis-pages");
    assert!(!child_dir.exists());
    let parent_text = format!("[[{CHILD}|子页]]");
    let parent = session
        .save(&source.path, &parent_text, &source.version)
        .unwrap();
    assert!(session
        .open_child_page(&n.grants, &owner(&source), CHILD)
        .is_err());
    assert!(session
        .resolve_child_page(&n.grants, &owner(&parent), CHILD)
        .unwrap()
        .is_none());
    assert!(!child_dir.exists());
    let dst = n.outside.parent().unwrap().join(CHILD);
    fs::create_dir(dst.parent().unwrap()).unwrap();
    fs::write(&dst, "另一个同名子页").unwrap();
    for materialized in [false, true] {
        if materialized {
            let child = session
                .open_child_page(&n.grants, &owner(&parent), CHILD)
                .unwrap();
            session
                .save(&child.path, "# 我的子页", &child.version)
                .unwrap();
        }
        assert!(session
            .save_as(
                &n.outside,
                &parent_text,
                Some(&parent.path),
                Some(&parent.version),
                |_| true
            )
            .is_err());
        assert_eq!(fs::read_to_string(&n.outside).unwrap(), "外部目标的第一段");
        assert_eq!(fs::read_to_string(&dst).unwrap(), "另一个同名子页");
    }
    let leaf = child_dir.join(child_leaf(SECOND).unwrap());
    fs::hard_link(&n.outside, leaf).unwrap();
    assert!(session
        .open_child_page(&n.grants, &owner(&parent), SECOND)
        .is_err());
    assert!(session
        .resolve_child_page(&n.grants, &owner(&parent), SECOND)
        .is_err());
    assert_eq!(fs::read_to_string(&n.outside).unwrap(), "外部目标的第一段");
    fs::write(&parent.path, "外部改动").unwrap();
    assert!(session
        .open_child_page(&n.grants, &owner(&parent), BLANK)
        .is_err());
    assert!(!n.source.parent().unwrap().join(BLANK).exists());
}

#[test]
fn copied_children_use_visible_wikilinks_and_the_leading_title_only() {
    let links = format!("---\nprivate: '[[{SECOND}]]'\n---\n[[{CHILD}]]\n\n`[[{SECOND}]]`\n\n~~~\n[[{SECOND}]]\n~~~\n\n%%[[{SECOND}]]%%\n\n![[{SECOND}]]");
    assert_eq!(
        crate::layout::child_references(&links)
            .into_iter()
            .collect::<Vec<_>>(),
        [CHILD]
    );
    assert_eq!(children::content_title("  # 标题\r\n正文"), "标题");
    assert_eq!(
        crate::layout::page_excerpt(&format!("[[{CHILD}]]\n\n实际正文")).as_deref(),
        Some("实际正文")
    );
    for body in [
        "## 二级",
        "    # 缩进",
        "正文\n# 后面的标题",
        "~~~\n# 示例\n~~~",
    ] {
        assert_eq!(children::content_title(body), "");
    }
}

#[test]
fn overlapping_folders_and_nested_collisions_preserve_the_original_tree() {
    let n = Notes::new();
    let session = Session::default();
    let source = session.open(&n.source).unwrap();
    let child = session
        .open_child_page(&n.grants, &owner(&source), CHILD)
        .unwrap();
    let content = format!("[[{CHILD}]]");
    let child = session.save(&child.path, &content, &child.version).unwrap();
    let nested_path = child.path.parent().unwrap().join(CHILD);
    let overlapping = child.path.with_file_name("尝试另存.md");
    assert!(session
        .save_as(
            &overlapping,
            &content,
            Some(&source.path),
            Some(&source.version),
            |_| true
        )
        .is_err());
    assert!(!overlapping.exists());
    assert!(!nested_path.exists());

    let nested = session
        .open_child_page(&n.grants, &owner(&child), CHILD)
        .unwrap();
    session
        .save(&nested.path, "真正的下级", &nested.version)
        .unwrap();
    let dest = n.outside.parent().unwrap().join(CHILD);
    let occupied = dest.parent().unwrap().join(CHILD);
    fs::create_dir_all(occupied.parent().unwrap()).unwrap();
    fs::write(&occupied, "已有的另一份").unwrap();
    assert!(session
        .save_as(
            &n.outside,
            &content,
            Some(&source.path),
            Some(&source.version),
            |_| true
        )
        .is_err());
    assert!(!dest.exists());
    assert_eq!(fs::read_to_string(&occupied).unwrap(), "已有的另一份");
    assert_eq!(fs::read_to_string(&n.outside).unwrap(), "外部目标的第一段");

    let alias = child.path.with_file_name("另一入口.md");
    fs::hard_link(&child.path, &alias).unwrap();
    assert!(session.save(&child.path, "修改", &child.version).is_err());
    assert_eq!(fs::read_to_string(alias).unwrap(), content);
}

#[test]
fn recovering_a_page_only_parent_can_preview_and_copy_after_consent() {
    let n = Notes::new();
    let session = Session::default();
    let source = session.open(&n.source).unwrap();
    let child = session
        .open_child_page(&n.grants, &owner(&source), CHILD)
        .unwrap();
    session
        .save(&child.path, "# 恢复的标题\n\n首段", &child.version)
        .unwrap();
    let recovered = Session::default();
    let content = format!("[[{CHILD}]]");
    assert!(recovered
        .recover_resource_access(&source.path, &source.version, &content, &[], &|_| false)
        .is_err());
    assert!(recovered
        .resolve_child_page(&n.grants, &owner(&source), CHILD)
        .is_err());
    recovered
        .recover_resource_access(&source.path, &source.version, "", &[CHILD.into()], &|_| {
            true
        })
        .unwrap();
    let preview = recovered
        .resolve_child_page(&n.grants, &owner(&source), CHILD)
        .unwrap()
        .unwrap();
    assert_eq!(preview.title, "恢复的标题");
    assert!(recovered
        .open_child_page(&n.grants, &owner(&source), BLANK)
        .is_err());
    let copied = recovered
        .save_as(
            &n.outside,
            &content,
            Some(&source.path),
            Some(&source.version),
            |_| true,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        recovered
            .open_child_page(&n.grants, &owner(&copied), CHILD)
            .unwrap()
            .content,
        "# 恢复的标题\n\n首段"
    );
}

struct Notes {
    _temp: tempfile::TempDir,
    source: PathBuf,
    child: PathBuf,
    outside: PathBuf,
    grants: PathBuf,
}

impl Notes {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let source = root.join("草稿").join("起点.md");
        let child = source.parent().unwrap().join("专题 A").join("目标.md");
        let outside = root.join("另一目录").join("目标.md");
        for file in [&child, &outside] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
        }
        fs::write(&source, "原稿").unwrap();
        fs::write(&child, "---\ntags: [private]\n---\n# 标题\n\n%%隐藏段落%%\n\n~~~js\nignore()\n~~~\n\n第一段有**粗体**与[链接](https://example.com)。\n续行\n\n第二段").unwrap();
        fs::write(&outside, "外部目标的第一段").unwrap();
        Self {
            _temp: temp,
            source,
            child,
            outside,
            grants: root.join("应用授权"),
        }
    }
    fn session(&self) -> Session {
        let session = Session::default();
        session.open(&self.source).unwrap();
        session
    }
}

#[test]
fn directory_shows_only_markdown_siblings_of_the_open_note() {
    let n = Notes::new();
    let dir = n.source.parent().unwrap();
    fs::write(dir.join("B.MARKDOWN"), "B").unwrap();
    fs::write(dir.join("a.md"), "A").unwrap();
    fs::write(dir.join("备注.txt"), "text").unwrap();
    let session = n.session();
    let notes = session.list_document_directory(&n.source).unwrap();
    assert_eq!(
        notes.iter().map(|n| n.target.as_str()).collect::<Vec<_>>(),
        ["./a.md", "./B.MARKDOWN", "./起点.md"]
    );
    assert!(session.list_document_directory(&n.outside).is_err());
    fs::rename(&n.source, dir.join("old.md")).unwrap();
    fs::write(&n.source, "原稿").unwrap();
    assert!(session.list_document_directory(&n.source).is_err());
}

#[test]
fn chooses_precise_relative_markdown_and_reopens_the_saved_wikilink() {
    let n = Notes::new();
    let session = n.session();
    assert!(session
        .resolve_page(&n.grants, &n.source, "./专题 A/目标.md")
        .is_none());
    let choice = session.choose_page(&n.grants, &n.source, &n.child).unwrap();
    assert_eq!(choice.target, "./专题 A/目标.md");
    assert_eq!(choice.title, "目标");
    assert_eq!(choice.excerpt.as_deref(), Some("第一段有粗体与链接。 续行"));
    let old = session.open(&n.source).unwrap();
    session
        .save(
            &n.source,
            &format!("[[{}|{}]]", choice.target, choice.title),
            &old.version,
        )
        .unwrap();
    let fresh = Session::default();
    assert_eq!(
        fresh.open(&n.source).unwrap().content,
        "[[./专题 A/目标.md|目标]]"
    );
    let file = fresh
        .open_page(&n.grants, &n.source, &choice.target, &|| {
            panic!("explicit permission persisted")
        })
        .unwrap()
        .unwrap();
    assert_eq!(file.path, n.child);
    assert!(file.content.contains("第二段"));
    let other_source = n.source.with_file_name("另一篇.md");
    fs::write(&other_source, "[[./专题 A/目标.md]]").unwrap();
    fresh.open(&other_source).unwrap();
    assert!(fresh
        .resolve_page(&n.grants, &other_source, &choice.target)
        .is_none());
}

#[test]
fn cross_folder_consent_survives_reopening_only_for_the_selected_pair() {
    let n = Notes::new();
    let session = n.session();
    let target = "../另一目录/目标.md";
    assert!(session.resolve_page(&n.grants, &n.source, target).is_none());
    assert!(session
        .open_page(&n.grants, &n.source, target, &|| None)
        .unwrap()
        .is_none());
    assert!(session
        .open_page(&n.grants, &n.source, target, &|| Some(n.child.clone()))
        .is_err());
    let choice = session
        .choose_page(&n.grants, &n.source, &n.outside)
        .unwrap();
    assert_eq!(choice.target, target);
    assert_eq!(choice.excerpt.as_deref(), Some("外部目标的第一段"));
    let fresh = n.session();
    let file = fresh
        .open_page(&n.grants, &n.source, target, &|| {
            panic!("permission persisted")
        })
        .unwrap()
        .unwrap();
    assert_eq!(file.path, n.outside);
    let other_source = n.source.with_file_name("其他笔记.md");
    fs::write(&other_source, "[[../另一目录/目标.md]]").unwrap();
    fresh.open(&other_source).unwrap();
    assert!(fresh
        .resolve_page(&n.grants, &other_source, target)
        .is_none());
    let other_target = n.outside.with_file_name("相邻.md");
    fs::write(&other_target, "未授权").unwrap();
    assert!(fresh
        .resolve_page(&n.grants, &n.source, "../另一目录/相邻.md")
        .is_none());
    fs::rename(&n.outside, n.outside.with_extension("old")).unwrap();
    fs::write(&n.outside, "替换的文件").unwrap();
    assert!(fresh.resolve_page(&n.grants, &n.source, target).is_none());
    let rebound = fresh
        .open_page(&n.grants, &n.source, target, &|| Some(n.outside.clone()))
        .unwrap()
        .unwrap();
    assert_eq!(rebound.content, "替换的文件");
    fs::rename(&n.source, n.source.with_extension("old")).unwrap();
    fs::write(&n.source, "[[../另一目录/目标.md]]").unwrap();
    assert!(n
        .session()
        .resolve_page(&n.grants, &n.source, target)
        .is_none());
}

#[test]
fn unresolved_and_ambiguous_names_cannot_open_or_preview_an_unrelated_note() {
    let n = Notes::new();
    let session = n.session();
    assert!(session.resolve_page(&n.grants, &n.source, "目标").is_none());
    let sibling = n.source.with_file_name("目标.md");
    fs::write(&sibling, "同目录笔记").unwrap();
    let target = "./目标";
    assert_eq!(
        session
            .resolve_page(&n.grants, &n.source, target)
            .unwrap()
            .title,
        "目标"
    );
    let other = sibling.with_extension("markdown");
    fs::write(&other, "# 只有标题").unwrap();
    assert!(session.resolve_page(&n.grants, &n.source, target).is_none());
    assert!(session
        .open_page(&n.grants, &n.source, target, &|| panic!())
        .unwrap_err()
        .contains("同名"));
    let choice = session.choose_page(&n.grants, &n.source, &other).unwrap();
    assert!(choice.excerpt.is_none());
    assert_eq!(choice.target, "./目标.markdown");
    assert!(!n.grants.exists());
    assert_eq!(
        session
            .open_page(&n.grants, &n.source, &choice.target, &|| panic!())
            .unwrap()
            .unwrap()
            .path,
        other
    );
    for target in [
        r"C:\untrusted.md",
        "C:/untrusted",
        "//server/share/note",
        r"\\server\share",
        "file:///C:/test",
        "https://example.com/a",
        "a//b",
        "./NUL.md",
        "COM¹.txt",
        "a/../../secret",
        "a:stream.md",
        "a /x",
        "x./a",
        "a.md:stream",
        "foo|alias",
        "a#section",
        "../",
    ] {
        assert!(
            session.resolve_page(&n.grants, &n.source, target).is_none(),
            "{target}"
        );
        assert!(
            session
                .open_page(&n.grants, &n.source, target, &|| panic!(
                    "invalid: {target}"
                ))
                .is_err(),
            "{target}"
        );
    }
    assert!(Session::default()
        .resolve_page(&n.grants, &n.source, &choice.target)
        .is_none());
    assert!(session
        .choose_page(&n.grants, &n.source, Path::new(r"\\server\share\note.md"))
        .is_err());
    assert!(session
        .choose_page(&n.grants, &n.source, &other.with_extension("txt"))
        .is_err());
    assert!(relative_target(Path::new(r"C:\notes\a.md"), Path::new(r"D:\notes\b.md")).is_err());
}

#[test]
fn hardlinks_and_directory_junctions_cannot_escape_the_note_folder() {
    let n = Notes::new();
    let session = n.session();
    let dir = n.source.parent().unwrap();
    fs::hard_link(&n.outside, dir.join("hard.md")).unwrap();
    assert!(session
        .resolve_page(&n.grants, &n.source, "hard.md")
        .is_none());
    assert!(session
        .open_page(&n.grants, &n.source, "hard.md", &|| panic!())
        .is_err());
    let junction = dir.join("junction");
    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference='Stop'\nNew-Item -ItemType Junction -Path $env:AXIS_TEST_LINK -Target $env:AXIS_TEST_DESTINATION | Out-Null"])
        .env("AXIS_TEST_LINK", &junction).env("AXIS_TEST_DESTINATION", n.outside.parent().unwrap()).status().unwrap();
    assert!(status.success());
    assert!(session
        .resolve_page(&n.grants, &n.source, "junction/目标.md")
        .is_none());
    assert!(session
        .open_page(&n.grants, &n.source, "junction/目标.md", &|| Some(
            junction.join("目标.md")
        ))
        .is_err());
    assert!(session
        .choose_page(&n.grants, &n.source, &junction.join("目标.md"))
        .is_err());
    let note = session.open(&n.source).unwrap();
    let root = dir.join("axis-pages");
    fs::rename(junction, &root).unwrap();
    assert!(session
        .open_child_page(&n.grants, &owner(&note), CHILD)
        .is_err());
    assert!(session
        .resolve_child_page(&n.grants, &owner(&note), CHILD)
        .is_err());
    assert!(session
        .save_as(
            &root.join("不写入.md"),
            &format!("[[{CHILD}]]"),
            Some(&note.path),
            Some(&note.version),
            |_| true
        )
        .is_err());
    assert!(!n.outside.with_file_name("不写入.md").exists());
    assert!(!n
        .outside
        .with_file_name(child_leaf(CHILD).unwrap())
        .exists());
}
