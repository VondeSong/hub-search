use crate::editor_attachments::{NoteFolder, Store};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    sync::Mutex,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

const BOM: &[u8] = b"\xef\xbb\xbf";
const CONFLICT: &str = "CONFLICT: 原文件已变更、移动或被占用。草稿可另存为新文件。";
const RESOURCE_CONFLICT: &str =
    "无法复制草稿中的子页面或附件。请确认原笔记仍在原位置，且与恢复前的版本一致。";

mod pages;
pub(crate) use pages::child_leaf;
pub use pages::{DirectoryNote, PageChoice, PageOwner, Workspace, WorkspaceEntry, WorkspaceFolder};

#[derive(Debug, Serialize)]
pub struct Document {
    pub path: PathBuf,
    pub name: String,
    pub content: String,
    pub version: String,
}

// Separately launched windows get separate grants and share only the OS file lock.
#[derive(Default)]
pub struct Session(Mutex<HashMap<PathBuf, Grant>>);

#[derive(Clone)]
struct Grant {
    version: String,
    attachments_only: bool,
    checked_path: bool,
}

fn io_message(error: io::Error) -> String {
    error.to_string()
}

fn file_error(error: io::Error) -> String {
    if matches!(error.raw_os_error(), Some(2 | 3 | 32 | 33)) {
        CONFLICT.into()
    } else {
        io_message(error)
    }
}

fn markdown(path: &Path) -> Result<(), String> {
    let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("文件名不是有效的 Unicode 文本。")?;
    if name.contains(':')
        || !(ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
    {
        return Err("请选择 .md 或 .markdown 文件。".into());
    }
    Ok(())
}

fn existing_path(path: &Path) -> Result<PathBuf, String> {
    markdown(path)?;
    let real = dunce::canonicalize(path).map_err(file_error)?;
    markdown(&real)?;
    if !fs::metadata(&real).map_err(file_error)?.is_file() {
        return Err("所选路径不是普通文件。".into());
    }
    Ok(real)
}

fn bytes(file: &mut File) -> io::Result<Vec<u8>> {
    file.rewind()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn identity(file: &File) -> Result<String, String> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The File keeps this handle alive for the entire Win32 call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io_message(io::Error::last_os_error()));
    }
    Ok(format!(
        "{:08x}-{:08x}{:08x}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}

fn version(id: &str, bytes: &[u8]) -> String {
    let encoding = if bytes.starts_with(BOM) {
        "bom"
    } else {
        "utf8"
    };
    format!("{encoding}:{id}:{:x}", Sha256::digest(bytes))
}

fn encoded(content: &str, bom: bool) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(content.len() + if bom { BOM.len() } else { 0 });
    if bom {
        bytes.extend_from_slice(BOM);
    }
    bytes.extend_from_slice(content.as_bytes());
    bytes
}

fn document(path: &Path, id: &str, raw: &[u8]) -> Result<Document, String> {
    let content = std::str::from_utf8(raw.strip_prefix(BOM).unwrap_or(raw))
        .map_err(|_| "仅支持 UTF-8 Markdown，请检查原文件编码。")?;
    if content.contains('\0') {
        return Err("文件含 NUL 字符，请检查是否为 UTF-8 Markdown。".into());
    }
    Ok(Document {
        path: path.to_owned(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        content: content.into(),
        version: version(id, raw),
    })
}

fn read(path: &Path) -> Result<Document, String> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .map_err(file_error)?;
    document(
        path,
        &identity(&file)?,
        &bytes(&mut file).map_err(io_message)?,
    )
}

fn write_and_verify(file: &mut File, data: &[u8]) -> io::Result<()> {
    file.rewind()?;
    file.write_all(data)?;
    file.set_len(data.len() as u64)?;
    file.sync_all()?;
    if bytes(file)? != data {
        return Err(io::Error::other("写入后回读不一致"));
    }
    Ok(())
}

fn overwrite(
    path: &Path,
    content: &str,
    expected: &str,
    bom: bool,
    protected: bool,
) -> Result<Document, String> {
    // Zero sharing excludes writers and path replacement for the complete compare/write.
    // A flushed recovery copy survives interruption; in-place writes preserve ACLs and ADS.
    let _folder = protected.then(|| NoteFolder::for_note(path)).transpose()?;
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .custom_flags(if protected {
            FILE_FLAG_OPEN_REPARSE_POINT
        } else {
            0
        })
        .open(path)
        .map_err(file_error)?;
    if protected {
        pages::check_page_file(&file)?;
    }
    let id = identity(&file)?;
    let before = bytes(&mut file).map_err(io_message)?;
    if version(&id, &before) != expected {
        return Err(CONFLICT.into());
    }
    let after = encoded(content, bom);
    let result = document(path, &id, &after)?;
    if before == after {
        return Ok(result);
    }
    let recovery_name: String = result.name.chars().take(40).collect();
    let mut original = tempfile::Builder::new()
        .prefix(&format!(".axis-editor-recovery-{recovery_name}-"))
        .suffix(".bak")
        .tempfile_in(path.parent().ok_or("无法确定文件夹。")?)
        .map_err(io_message)?;
    write_and_verify(original.as_file_mut(), &before).map_err(io_message)?;
    if let Err(error) = write_and_verify(&mut file, &after) {
        if write_and_verify(&mut file, &before).is_err() {
            original.disable_cleanup(true);
            let destination = original.path().display();
            return Err(format!(
                "写入和恢复失败。原件副本位于 {destination}。{error}"
            ));
        }
        return Err(format!("写入失败，已恢复原文件。{error}"));
    }
    Ok(result)
}

fn create(path: &Path, content: &str, bom: bool) -> Result<Document, String> {
    let parent = path.parent().ok_or("无法确定文件夹。")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(io_message)?;
    let data = encoded(content, bom);
    let result = document(path, &identity(temp.as_file())?, &data)?;
    write_and_verify(temp.as_file_mut(), &data).map_err(io_message)?;
    // A second process may have created the target while the picker was closing.
    publish_new(temp, path)?;
    Ok(result)
}

fn publish_new(temp: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    temp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == io::ErrorKind::AlreadyExists {
            CONFLICT.into()
        } else {
            file_error(e.error)
        }
    })?;
    Ok(())
}

// The caller pins the ancestors first and retains this handle through the operation.
fn verified_note(path: &Path, expected: &str, check_content: bool) -> Result<File, String> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(file_error)?;
    let meta = file.metadata().map_err(file_error)?;
    let id = identity(&file)?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || expected.split(':').nth(1) != Some(&id)
        || (check_content && version(&id, &bytes(&mut file).map_err(io_message)?) != expected)
    {
        return Err(CONFLICT.into());
    }
    Ok(file)
}

fn confirm_recovery(
    path: &Path,
    expected: &str,
    confirm: Option<&dyn Fn(&Path) -> bool>,
    cancelled: &str,
) -> Result<(), String> {
    if !path.is_absolute() || !(expected.starts_with("bom:") || expected.starts_with("utf8:")) {
        return Err(CONFLICT.into());
    }
    markdown(path)?;
    let confirm = confirm.ok_or(CONFLICT)?;
    if !confirm(path) {
        return Err(cancelled.into());
    }
    Ok(())
}

impl Session {
    fn grant(&self, path: &Path) -> Result<Option<Grant>, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "文件会话异常。")?
            .get(path)
            .cloned())
    }

    pub fn recover_attachment_access(
        &self,
        path: &Path,
        expected: &str,
        content: &str,
        confirm: &dyn Fn(&Path) -> bool,
    ) -> Result<(), String> {
        self.recover_resource_access(path, expected, content, &[], confirm)
    }

    pub fn recover_resource_access(
        &self,
        path: &Path,
        expected: &str,
        content: &str,
        imported_pages: &[String],
        confirm: &dyn Fn(&Path) -> bool,
    ) -> Result<(), String> {
        if crate::layout::attachment_references(content).is_empty()
            && crate::layout::child_references(content).is_empty()
            && imported_pages.is_empty()
        {
            return Ok(());
        }
        match self.grant(path)? {
            Some(grant) if grant.version != expected => return Err(CONFLICT.into()),
            Some(_) => {}
            None => confirm_recovery(path, expected, Some(confirm), "已取消读取子页面和附件。")?,
        }
        let _folder = NoteFolder::for_note(path)?;
        let _note = verified_note(path, expected, true)?;
        // Do not downgrade an existing open document or replace a newer grant.
        let mut grants = self.0.lock().map_err(|_| "文件会话异常。")?;
        let grant = grants.entry(path.to_owned()).or_insert_with(|| Grant {
            version: expected.to_owned(),
            attachments_only: true,
            checked_path: false,
        });
        if grant.version != expected {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    pub fn with_attachment_store<T>(
        &self,
        path: &Path,
        create: bool,
        action: impl FnOnce(&Store) -> Result<T, String>,
    ) -> Result<T, String> {
        let grant = self.grant(path)?.ok_or("请先用此窗口打开笔记。")?;
        if create && grant.attachments_only {
            return Err("恢复的附件只读。请先保存草稿或另存副本，再插入附件。".into());
        }
        let folder = NoteFolder::for_note(path)?;
        let _note = verified_note(path, &grant.version, create || grant.attachments_only)?;
        action(&folder.store(create)?)
    }

    fn copy_resources(
        &self,
        source: Option<&Path>,
        expected: Option<&str>,
        target: &Path,
        content: &str,
        children: BTreeSet<String>,
        imported_pages: &[String],
    ) -> Result<(), String> {
        let Some(source) = source else {
            return pages::copy_children(None, target, children, imported_pages);
        };
        if source.parent() == target.parent() {
            return Ok(());
        }
        let hrefs = crate::layout::attachment_references(content);
        let has_children = !children.is_empty() || !imported_pages.is_empty();
        if hrefs.is_empty() && !has_children {
            return Ok(());
        }
        let grant = self
            .grant(source)?
            .ok_or("跨目录另存需要复制子页面或附件，请先授权读取原笔记。")?;
        if Some(grant.version.as_str()) != expected {
            return Err(RESOURCE_CONFLICT.into());
        }
        let folder = NoteFolder::for_note(source)?;
        // For a normally opened file, Save As can salvage its content-addressed
        // attachments after an external edit. Recovery consent is version-specific.
        let _note = if grant.attachments_only || has_children {
            Some(
                verified_note(source, &grant.version, grant.attachments_only).map_err(|error| {
                    if error == CONFLICT {
                        RESOURCE_CONFLICT.into()
                    } else {
                        error
                    }
                })?,
            )
        } else {
            None
        };
        if !hrefs.is_empty() {
            let original = folder.store(false)?;
            let destination = NoteFolder::for_note(target)?.store(true)?;
            for href in hrefs {
                original.copy_to(&destination, &href)?;
            }
        }
        if has_children {
            pages::copy_children(Some(source), target, children, imported_pages)?;
        }
        Ok(())
    }

    fn remember(&self, doc: Document) -> Result<Document, String> {
        self.remember_path(doc, false)
    }

    fn remember_path(&self, doc: Document, checked_path: bool) -> Result<Document, String> {
        let mut grants = self.0.lock().map_err(|_| "文件会话异常。")?;
        let checked_path = checked_path || grants.get(&doc.path).is_some_and(|g| g.checked_path);
        grants.insert(
            doc.path.clone(),
            Grant {
                version: doc.version.clone(),
                attachments_only: false,
                checked_path,
            },
        );
        Ok(doc)
    }

    pub fn open(&self, path: &Path) -> Result<Document, String> {
        self.remember(read(&existing_path(path)?)?)
    }

    pub fn save(&self, path: &Path, content: &str, expected: &str) -> Result<Document, String> {
        self.save_or_recover(path, content, expected, None)
    }

    pub fn save_or_recover(
        &self,
        path: &Path,
        content: &str,
        expected: &str,
        confirm: Option<&dyn Fn(&Path) -> bool>,
    ) -> Result<Document, String> {
        let grant = self.grant(path)?;
        match &grant {
            Some(grant) if grant.version != expected => return Err(CONFLICT.into()),
            Some(grant) if !grant.attachments_only => {}
            _ => confirm_recovery(path, expected, confirm, "已取消恢复保存，草稿仍保留。")?,
        }
        // A restored draft does not grant access by itself. Check the real identity
        // and bytes in overwrite's exclusive handle even after native confirmation.
        // For managed pages, overwrite checks the caller's exact pinned path.
        // Canonicalization here would follow a replacement junction first.
        let protected = pages::managed_note(path) || grant.is_some_and(|g| g.checked_path);
        let real = if protected {
            path.to_owned()
        } else {
            existing_path(path)?
        };
        self.remember(overwrite(
            &real,
            content,
            expected,
            expected.starts_with("bom:"),
            protected,
        )?)
    }

    pub fn save_as(
        &self,
        selected: &Path,
        content: &str,
        source: Option<&Path>,
        expected: Option<&str>,
        confirm: impl FnOnce(&Path) -> bool,
    ) -> Result<Option<Document>, String> {
        self.save_as_with_pages(selected, content, source, expected, &[], confirm)
    }

    pub fn save_as_with_pages(
        &self,
        selected: &Path,
        content: &str,
        source: Option<&Path>,
        expected: Option<&str>,
        imported_pages: &[String],
        confirm: impl FnOnce(&Path) -> bool,
    ) -> Result<Option<Document>, String> {
        let children = crate::layout::child_references(content);
        let protected =
            !children.is_empty() || !imported_pages.is_empty() || pages::managed_note(selected);
        self.save_as_with(
            selected,
            content,
            source,
            expected,
            protected,
            confirm,
            |target| {
                self.copy_resources(source, expected, target, content, children, imported_pages)
            },
        )
    }

    pub fn save_as_draft(
        &self,
        selected: &Path,
        content: &str,
        app_data: &Path,
        draft_id: &str,
        imported_hrefs: &[String],
        confirm: impl FnOnce(&Path) -> bool,
    ) -> Result<Option<Document>, String> {
        self.save_as_draft_with_pages(
            selected,
            content,
            app_data,
            draft_id,
            imported_hrefs,
            &[],
            confirm,
        )
    }

    pub fn save_as_draft_with_pages(
        &self,
        selected: &Path,
        content: &str,
        app_data: &Path,
        draft_id: &str,
        imported_hrefs: &[String],
        imported_pages: &[String],
        confirm: impl FnOnce(&Path) -> bool,
    ) -> Result<Option<Document>, String> {
        let refs = crate::layout::child_references(content);
        let protected =
            !refs.is_empty() || !imported_pages.is_empty() || pages::managed_note(selected);
        self.save_as_with(
            selected,
            content,
            None,
            None,
            protected,
            confirm,
            |target| {
                crate::draft_attachments::copy_into(
                    app_data,
                    draft_id,
                    target,
                    content,
                    imported_hrefs,
                )?;
                if refs.is_empty() && imported_pages.is_empty() {
                    return Ok(());
                }
                let source = crate::draft_attachments::draft_note(app_data, draft_id, false)?;
                pages::copy_children(source.as_deref(), target, refs, imported_pages)
            },
        )
    }

    fn save_as_with(
        &self,
        selected: &Path,
        content: &str,
        source: Option<&Path>,
        expected: Option<&str>,
        protected: bool,
        confirm: impl FnOnce(&Path) -> bool,
        copy: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<Option<Document>, String> {
        markdown(selected)?;
        let _selected_folder = protected
            .then(|| NoteFolder::for_note(selected))
            .transpose()?;
        let bom = expected.is_some_and(|v| v.starts_with("bom:"));
        let dir = dunce::canonicalize(selected.parent().ok_or("无法确定文件夹。")?)
            .map_err(io_message)?;
        let target = dir.join(selected.file_name().ok_or("无效文件名。")?);
        let same_path =
            |a: &Path, b: &Path| a == b || a.as_os_str().eq_ignore_ascii_case(b.as_os_str());
        let same_source = |path: &Path| source.is_some_and(|p| same_path(p, path));
        let doc = match fs::symlink_metadata(&target) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if same_source(&target) {
                    return Err(CONFLICT.into());
                }
                copy(&target)?;
                create(&target, content, bom)?
            }
            Err(e) => return Err(file_error(e)),
            Ok(_) => {
                let (real, disk) = if protected {
                    (target.clone(), pages::read_regular(&target)?)
                } else {
                    let real = existing_path(&target)?;
                    let disk = read(&real)?;
                    (real, disk)
                };
                // Also recognize the source through case variants or another hard link.
                let same_file =
                    expected.and_then(|v| v.split(':').nth(1)) == disk.version.split(':').nth(1);
                if same_source(&real) || same_file {
                    return self
                        .save(&real, content, expected.ok_or(CONFLICT)?)
                        .map(Some);
                }
                // Bind explicit replacement to the version displayed by this confirmation.
                if !confirm(&real) {
                    return Ok(None);
                }
                copy(&real)?;
                overwrite(&real, content, &disk.version, bom, protected)?
            }
        };
        self.remember(doc).map(Some)
    }
}

#[cfg(test)]
#[path = "../tests/attachment_recovery/mod.rs"]
mod attachment_recovery_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Barrier, thread};

    #[test]
    fn no_op_and_changed_saves_keep_bom_and_source_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("笔记.Markdown");
        let body = "---\r\nx: 1\n---\r\n\r\n旧词\n\n![[private]]\r\n";
        fs::write(&path, encoded(body, true)).unwrap();
        let session = Session::default();
        let doc = session.open(&path).unwrap();
        assert_eq!(doc.content, body);
        let same = session.save(&doc.path, body, &doc.version).unwrap();
        assert_eq!(same.version, doc.version);
        let changed = body.replace("旧词", "新词");
        let result = session.save(&doc.path, &changed, &doc.version).unwrap();
        assert_eq!(fs::read(path).unwrap(), encoded(&changed, true));
        assert_ne!(result.version, same.version);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn editor_attachment_save_as_copies_only_managed_references_and_preserves_source() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("输入.md");
        fs::write(&input, encoded("原文", true)).unwrap();
        let fresh_dir = dir.path().join("另一个位置");
        fs::create_dir(&fresh_dir).unwrap();
        let output = fresh_dir.join("另存.md");
        let session = Session::default();
        assert!(session
            .with_attachment_store(&input, true, |_| Ok(()))
            .is_err());
        let note = session.open(&input).unwrap();
        let bytes = b"\x89PNG\r\n\x1a\ntest";
        let (image, unused) = session
            .with_attachment_store(&note.path, true, |store| {
                Ok((
                    store.import("图片.png", bytes)?,
                    store.import("别的.txt", b"unused")?,
                ))
            })
            .unwrap();
        let changed = format!(
            "---\r\nkey: '{}'\r\n---\r\n{}\r\n\r\n~~~\n{}\n~~~\r\n\r\n%%\n{}\n%%\r\n\r\n[旧链接](../notes/h.md)",
            unused.markdown, image.markdown, unused.markdown, unused.markdown
        );
        fs::write(&note.path, b"external").unwrap();
        assert!(session
            .with_attachment_store(&note.path, true, |_| Ok(()))
            .is_err());
        assert!(Session::default()
            .save_as(
                &output,
                &changed,
                Some(&note.path),
                Some(&note.version),
                |_| true
            )
            .is_err());
        assert!(!output.exists());
        let copied = session
            .save_as(
                &output,
                &changed,
                Some(&note.path),
                Some(&note.version),
                |_| true,
            )
            .unwrap()
            .unwrap();
        assert_eq!(copied.content, changed);
        assert_eq!(fs::read(&copied.path).unwrap(), encoded(&changed, true));
        assert_eq!(fs::read(&note.path).unwrap(), b"external");
        assert_eq!(fs::read(fresh_dir.join(&image.href)).unwrap(), bytes);
        assert!(!fresh_dir.join(&unused.href).exists());
        assert_eq!(
            session
                .with_attachment_store(&copied.path, false, |store| store.preview(&image.href))
                .unwrap()
                .bytes,
            bytes
        );

        fs::write(fresh_dir.join(&image.href), b"unrelated bytes").unwrap();
        let second = fresh_dir.join("再存.md");
        assert!(session
            .save_as(
                &second,
                &changed,
                Some(&note.path),
                Some(&note.version),
                |_| true
            )
            .is_err());
        assert!(!second.exists());
        assert_eq!(
            fs::read(fresh_dir.join(&image.href)).unwrap(),
            b"unrelated bytes"
        );
    }

    #[test]
    fn two_instances_cannot_overwrite_one_another() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("race.md");
        fs::write(&path, b"base").unwrap();
        let gate = Barrier::new(2);
        thread::scope(|scope| {
            let handles: Vec<_> = ["first", "second"]
                .into_iter()
                .map(|text| {
                    let gate = &gate;
                    let path = &path;
                    scope.spawn(move || {
                        let session = Session::default();
                        let doc = session.open(path).unwrap();
                        gate.wait();
                        session.save(path, text, &doc.version)
                    })
                })
                .collect();
            let results: Vec<_> = handles.into_iter().map(|job| job.join().unwrap()).collect();
            assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
            assert_eq!(
                results
                    .iter()
                    .filter(|r| r.as_ref().is_err_and(|e| e.starts_with("CONFLICT:")))
                    .count(),
                1
            );
            assert_eq!(
                fs::read_to_string(&path).unwrap(),
                results.into_iter().find_map(Result::ok).unwrap().content
            );
        });
    }

    #[test]
    fn external_changes_and_file_replacement_even_with_same_bytes_are_detected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.md");
        fs::write(&path, b"base").unwrap();
        let session = Session::default();
        let doc = session.open(&path).unwrap();
        fs::write(&path, b"new").unwrap();
        assert!(session
            .save(&path, "my edit", &doc.version)
            .unwrap_err()
            .starts_with("CONFLICT:"));
        let doc = session.open(&path).unwrap();
        fs::rename(&path, dir.path().join("old.md")).unwrap();
        fs::write(&path, &doc.content).unwrap();
        assert!(session
            .save(&path, "my edit", &doc.version)
            .unwrap_err()
            .starts_with("CONFLICT:"));
        assert_eq!(fs::read(&path).unwrap(), b"new");
    }

    #[test]
    fn a_recovered_draft_can_save_as_without_grant_or_original() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("input.md");
        fs::write(&source, encoded("base", true)).unwrap();
        let doc = Session::default().open(&source).unwrap();
        fs::remove_file(&source).unwrap();
        let destination = dir.path().join("recovered.md");
        let fresh = Session::default();
        assert!(fresh
            .save_as(&source, "draft", Some(&source), Some(&doc.version), |_| {
                true
            })
            .is_err());
        let saved = fresh
            .save_as(
                &destination,
                "draft",
                Some(&source),
                Some(&doc.version),
                |_| panic!(),
            )
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(&saved.path).unwrap(), encoded("draft", true));
        fresh
            .save(&destination, "continued", &saved.version)
            .unwrap();
    }

    #[test]
    fn save_as_will_not_replace_changes_after_overwrite_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.md");
        fs::write(&path, b"current").unwrap();
        let session = Session::default();
        assert!(session
            .save_as(&path, "draft", None, None, |_| false)
            .unwrap()
            .is_none());
        let result = session.save_as(&path, "draft", None, None, |p| {
            fs::write(p, b"changed during confirmation").unwrap();
            true
        });
        assert!(result.unwrap_err().starts_with("CONFLICT:"));
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "changed during confirmation"
        );
    }

    #[test]
    fn save_as_to_source_and_publish_to_existing_name_preserve_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.md");
        fs::write(&path, b"before").unwrap();
        let session = Session::default();
        let doc = session.open(&path).unwrap();
        fs::write(&path, b"external").unwrap();
        let result = session.save_as(
            &path,
            "draft",
            Some(&path),
            Some(&doc.version),
            |_| panic!(),
        );
        assert!(result.unwrap_err().starts_with("CONFLICT:"));
        assert!(create(&path, "other window", false)
            .unwrap_err()
            .starts_with("CONFLICT:"));
        assert_eq!(fs::read(&path).unwrap(), b"external");
    }

    #[test]
    fn rejects_other_types_invalid_utf8_and_unopened_targets() {
        let dir = tempfile::tempdir().unwrap();
        let session = Session::default();
        let path = dir.path().join("broken.md");
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(session.open(&path).is_err());
        fs::write(&path, b"base").unwrap();
        assert!(session.save(&path, "other", "crafted version").is_err());
        assert!(session
            .save_as(&dir.path().join("other.txt"), "other", None, None, |_| true)
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), b"base");
    }

    #[test]
    fn recovery_needs_fresh_consent_and_then_can_save_normally() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("restored.md");
        fs::write(&path, encoded("original", true)).unwrap();
        let old = Session::default().open(&path).unwrap();
        let fresh = Session::default();
        assert!(fresh
            .save(&old.path, "draft", &old.version)
            .unwrap_err()
            .starts_with("CONFLICT:"));
        assert_eq!(fs::read(&path).unwrap(), encoded("original", true));
        assert!(fresh
            .save_or_recover(&old.path, "draft", &old.version, Some(&|_| false))
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), encoded("original", true));
        let result = fresh
            .save_or_recover(&old.path, "draft", &old.version, Some(&|p| p == old.path))
            .unwrap();
        fresh
            .save_or_recover(
                &result.path,
                "next",
                &result.version,
                Some(&|_| panic!("already granted")),
            )
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), encoded("next", true));
    }

    #[test]
    fn recovery_confirmation_cannot_bypass_version_and_identity() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("restored.md");
        fs::write(&path, b"original").unwrap();
        let old = Session::default().open(&path).unwrap();
        let fresh = Session::default();
        fs::write(&path, b"external").unwrap();
        let changed = fresh.save_or_recover(&old.path, "draft", &old.version, Some(&|_| true));
        assert!(changed.unwrap_err().starts_with("CONFLICT:"));
        assert_eq!(fs::read(&path).unwrap(), b"external");
        fs::write(&path, b"original").unwrap();
        let result = fresh.save_or_recover(
            &old.path,
            "draft",
            &old.version,
            Some(&|p| {
                fs::rename(p, dir.path().join("previous.md")).unwrap();
                fs::write(p, b"original").unwrap();
                true
            }),
        );
        assert!(result.unwrap_err().starts_with("CONFLICT:"));
        assert!(fresh.save(&old.path, "draft", &old.version).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
}
