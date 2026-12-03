use crate::{document::Session, draft_attachments::*};
use std::fs;

const A: &str = "958c4861-76a3-44bb-8233-e68279006939";
const B: &str = "7ff504fc-846b-42e7-9564-917487ca8e26";

#[test]
fn first_save_copies_visible_and_undone_attachments_and_cleanup_is_per_draft() {
    let temp = tempfile::tempdir().unwrap();
    let app = temp.path().join("axis-data");
    let image = with_store(&app, A, true, |s| s.import("截图.gif", b"GIF89adraft")).unwrap();
    let undone = with_store(&app, A, true, |s| s.import("已撤销.gif", b"GIF89aundone")).unwrap();
    let receipts = [undone.href.clone()];
    let interrupted = with_store(&app, A, true, |s| {
        s.import("未收到回执.txt", b"interrupted")
    })
    .unwrap();
    let file = with_store(&app, A, true, |s| s.import("附件.pdf", b"draft pdf")).unwrap();
    let other = with_store(&app, B, true, |s| s.import("保留.txt", b"other")).unwrap();
    let paths = |id: &str, href: &str| app.join(ROOT).join(id).join(href);
    let target = temp.path().join("正式笔记.md");
    let body = format!("图片\n\n{}\n\n{}\n\n新输入", image.markdown, file.markdown);
    fs::write(&target, b"original").unwrap();
    let session = Session::default();
    assert!(session
        .save_as_draft(&target, &body, &app, A, &receipts, |_| false)
        .unwrap()
        .is_none());
    assert_eq!(fs::read(&target).unwrap(), b"original");
    assert!(!temp.path().join("axis-attachments").exists());
    // A fresh process can address only the recovered draft's store.
    assert_eq!(
        with_store(&app, A, false, |s| s.preview(&image.href))
            .unwrap()
            .bytes,
        b"GIF89adraft"
    );
    assert!(with_store(&app, B, false, |s| s.preview(&image.href)).is_err());
    let saved = session
        .save_as_draft(&target, &body, &app, A, &receipts, |_| true)
        .unwrap()
        .unwrap();
    assert_eq!(fs::read_to_string(&saved.path).unwrap(), body);
    assert_eq!(
        fs::read(temp.path().join(&image.href)).unwrap(),
        b"GIF89adraft"
    );
    assert_eq!(
        fs::read(temp.path().join(&file.href)).unwrap(),
        b"draft pdf"
    );
    discard(&app, A).unwrap();
    discard(&app, A).unwrap();
    assert!(!paths(A, "").exists());
    assert_eq!(fs::read(paths(B, &other.href)).unwrap(), b"other");
    assert!(!temp.path().join(&other.href).exists());
    assert!(!temp.path().join(&interrupted.href).exists());
    let redone = format!("{body}\n\n{}", undone.markdown);
    session.save(&saved.path, &redone, &saved.version).unwrap();
    let fresh = Session::default();
    let reopened = fresh.open(&target).unwrap();
    assert_eq!(reopened.content, redone);
    let bytes = fresh
        .with_attachment_store(&reopened.path, false, |s| s.preview(&undone.href))
        .unwrap();
    assert_eq!(bytes.bytes, b"GIF89aundone");
}

#[test]
fn invalid_target_or_unavailable_attachment_never_replaces_markdown() {
    let temp = tempfile::tempdir().unwrap();
    let app = temp.path().join("axis-data");
    for id in [
        "",
        "../other",
        A.trim_end_matches('9'),
        "C:\\temp",
        "draft/axis-attachments",
    ] {
        assert!(with_store(&app, id, true, |_| Ok(())).is_err());
        assert!(discard(&app, id).is_err());
    }
    assert!(!app.exists());
    let asset = with_store(&app, A, true, |s| s.import("文件.txt", b"before")).unwrap();
    let target = temp.path().join("existing.md");
    fs::write(&target, b"keep").unwrap();
    let dir = app.join(ROOT).join(A);
    fs::write(dir.join(&asset.href), b"modified").unwrap();
    let session = Session::default();
    assert!(session
        .save_as_draft(&target, &asset.markdown, &app, A, &[], |_| true)
        .is_err());
    assert_eq!(fs::read(&target).unwrap(), b"keep");
    assert!(session
        .save_as_draft(&dir.join("private.md"), "", &app, A, &[], |_| true)
        .is_err());
    assert!(!dir.join("private.md").exists());
    assert!(session
        .save_as_draft(&target, "", &app, A, &["../other.txt".into()], |_| true)
        .is_err());
    assert_eq!(fs::read(&target).unwrap(), b"keep");
}
