use crate::{
    document::{Document, Session},
    editor_attachments::Imported,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

const ORIGINAL: &[u8] = include_bytes!("../fixtures/recovery/original.md");
const PNG: &[u8] = include_bytes!("../fixtures/recovery/preview.png");

// Copies of the Markdown and image from the interrupted-window acceptance case.
struct Draft {
    _dir: tempfile::TempDir,
    note: Document,
    image: Imported,
    content: String,
    destination: PathBuf,
}

impl Draft {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("原位置");
        let dest_dir = dir.path().join("另存位置");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&dest_dir).unwrap();
        let path = source.join("Recovery from interrupted window.md");
        fs::write(&path, ORIGINAL).unwrap();
        let session = Session::default();
        let note = session.open(&path).unwrap();
        let image = session
            .with_attachment_store(&note.path, true, |store| {
                store.import("Recover me.png", PNG)
            })
            .unwrap();
        let content = format!("未保存的文字\n\n{}\n\n{}", image.markdown, note.content);
        Self {
            _dir: dir,
            note,
            image,
            content,
            destination: dest_dir.join("副本.md"),
        }
    }

    fn recover(&self, session: &Session, confirm: &dyn Fn(&Path) -> bool) -> Result<(), String> {
        session.recover_attachment_access(
            &self.note.path,
            &self.note.version,
            &self.content,
            confirm,
        )
    }

    fn preview(&self, session: &Session) -> Result<Vec<u8>, String> {
        session.with_attachment_store(&self.note.path, false, |store| {
            Ok(store.preview(&self.image.href)?.bytes)
        })
    }

    fn copy(&self, session: &Session) -> Result<Option<Document>, String> {
        session.save_as(
            &self.destination,
            &self.content,
            Some(&self.note.path),
            Some(&self.note.version),
            |_| panic!("new destination"),
        )
    }
}

#[test]
fn recover_unsaved_image_after_denial_and_save_as_without_writing_original() {
    let draft = Draft::new();
    let session = Session::default();
    assert!(draft
        .recover(&session, &|p| {
            assert_eq!(p, draft.note.path);
            false
        })
        .is_err());
    assert!(draft.preview(&session).is_err());
    assert!(draft.copy(&session).is_err());
    assert!(!draft.destination.exists());
    draft.recover(&session, &|p| p == draft.note.path).unwrap();
    assert_eq!(draft.preview(&session).unwrap(), PNG);
    assert!(session
        .with_attachment_store(&draft.note.path, true, |_| Ok(()))
        .is_err());
    assert!(session
        .save_or_recover(
            &draft.note.path,
            &draft.content,
            &draft.note.version,
            Some(&|p| {
                assert_eq!(p, draft.note.path);
                false
            })
        )
        .is_err());
    assert!(session
        .save_as(
            &draft.note.path,
            &draft.content,
            Some(&draft.note.path),
            Some(&draft.note.version),
            |_| panic!()
        )
        .is_err());
    assert_eq!(
        draft.copy(&session).unwrap().unwrap().content,
        draft.content
    );
    assert_eq!(
        fs::read(&draft.destination).unwrap(),
        draft.content.as_bytes()
    );
    assert_eq!(
        fs::read(draft.destination.parent().unwrap().join(draft.image.href)).unwrap(),
        PNG
    );
    assert_eq!(fs::read(draft.note.path).unwrap(), ORIGINAL);
}

#[test]
fn changed_replaced_and_missing_original_reject_access_and_preserve_each_disk_state() {
    for change in ["modify", "replace", "remove"] {
        for after_grant in [false, true] {
            let draft = Draft::new();
            let session = Session::default();
            let change_file = |path: &Path| {
                match change {
                    "modify" => fs::write(path, b"external").unwrap(),
                    "replace" => {
                        fs::rename(path, path.with_extension("previous")).unwrap();
                        fs::write(path, ORIGINAL).unwrap();
                    }
                    _ => fs::remove_file(path).unwrap(),
                }
                true
            };
            if after_grant {
                draft.recover(&session, &|_| true).unwrap();
                change_file(&draft.note.path);
            } else {
                assert!(draft
                    .recover(&session, &change_file)
                    .unwrap_err()
                    .starts_with("CONFLICT:"));
            }
            assert!(draft.preview(&session).is_err());
            assert!(draft.copy(&session).is_err());
            assert!(!draft.destination.exists());
            assert!(!draft
                .destination
                .parent()
                .unwrap()
                .join("axis-attachments")
                .exists());
            assert!(session
                .save_or_recover(
                    &draft.note.path,
                    &draft.content,
                    &draft.note.version,
                    Some(&|_| true)
                )
                .unwrap_err()
                .starts_with("CONFLICT:"));
            match change {
                "modify" => assert_eq!(fs::read(&draft.note.path).unwrap(), b"external"),
                "replace" => assert_eq!(fs::read(&draft.note.path).unwrap(), ORIGINAL),
                _ => assert!(!draft.note.path.exists()),
            }
        }
    }
}

#[test]
fn recovery_ignores_inert_links_and_preserves_an_already_opened_grant() {
    let draft = Draft::new();
    let session = Session::default();
    session
        .recover_attachment_access(
            &draft.note.path,
            &draft.note.version,
            &format!("~~~md\n{}\n~~~", draft.image.markdown),
            &|_| panic!("code sample"),
        )
        .unwrap();
    assert!(draft.preview(&session).is_err());
    session.open(&draft.note.path).unwrap();
    draft
        .recover(&session, &|_| panic!("already opened"))
        .unwrap();
    session
        .save(&draft.note.path, &draft.content, &draft.note.version)
        .unwrap();
    assert_eq!(
        fs::read(&draft.note.path).unwrap(),
        draft.content.as_bytes()
    );
}
