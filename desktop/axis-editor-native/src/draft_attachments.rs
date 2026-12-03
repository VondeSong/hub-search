use crate::editor_attachments::{NoteFolder, Store};
use std::{fs, io, path::Path};

const ROOT: &str = "draft-attachments-v1";

// A random v4 UUID is the capability persisted with one recoverable note.
// IPC never accepts a filesystem path for a draft, or enumerates capabilities.
pub(crate) fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(b),
        })
}

fn validate(id: &str) -> Result<(), String> {
    if valid_id(id) {
        Ok(())
    } else {
        Err("草稿附件标识无效。".into())
    }
}

pub(crate) fn directory_exists(path: &Path, create: bool) -> Result<bool, String> {
    // The caller pins the parent. Pin the returned directory before using its contents.
    if create {
        match fs::create_dir(path) {
            Ok(()) => return Ok(true),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) fn draft_note(
    app_data: &Path,
    id: &str,
    create: bool,
) -> Result<Option<std::path::PathBuf>, String> {
    validate(id)?;
    let root = app_data.join(ROOT);
    let dir = root.join(id);
    if create {
        fs::create_dir_all(app_data).map_err(|e| e.to_string())?;
    } else if !directory_exists(app_data, false)? {
        return Ok(None);
    }
    let _app_pin = NoteFolder::for_note(&root)?;
    if !directory_exists(&root, create)? {
        return Ok(None);
    }
    let _root_pin = NoteFolder::for_note(&dir)?;
    if !directory_exists(&dir, create)? {
        return Ok(None);
    }
    Ok(Some(dir.join("draft.md")))
}

pub fn with_store<T>(
    app_data: &Path,
    id: &str,
    create: bool,
    action: impl FnOnce(&Store) -> Result<T, String>,
) -> Result<T, String> {
    let note = draft_note(app_data, id, create)?.ok_or("找不到草稿附件目录。")?;
    action(&NoteFolder::for_note(&note)?.store(create)?)
}

pub fn discard(app_data: &Path, id: &str) -> Result<(), String> {
    validate(id)?;
    let dir = app_data.join(ROOT).join(id);
    match fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(_) => {}
    }
    let _root_pin = NoteFolder::for_note(&dir)?;
    {
        let _dir_pin = NoteFolder::for_note(&dir.join("draft.md"))?;
        // Only this capability's two managed directories belong to us.
        for name in ["axis-attachments", "axis-pages"] {
            match fs::remove_dir_all(dir.join(name)) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                result => result.map_err(|e| e.to_string())?,
            }
        }
    }
    fs::remove_dir(dir).map_err(|e| e.to_string())
}

pub(crate) fn copy_into(
    app_data: &Path,
    id: &str,
    target: &Path,
    content: &str,
    imported_hrefs: &[String],
) -> Result<(), String> {
    validate(id)?;
    let root = app_data.join(ROOT);
    if target
        .ancestors()
        .any(|p| p.as_os_str().eq_ignore_ascii_case(root.as_os_str()))
    {
        return Err("请选择草稿暂存目录以外的位置保存笔记。".into());
    }
    let mut refs = crate::layout::attachment_references(content);
    // The editor records native import receipts even when a later undo removes
    // the Markdown link. Only this draft's verified, content-addressed files can move.
    for href in imported_hrefs {
        if crate::editor_attachments::leaf(href).is_none() {
            return Err("草稿附件引用无效。".into());
        }
        refs.insert(href.clone());
    }
    if refs.is_empty() {
        return Ok(());
    }
    with_store(app_data, id, false, |source| {
        let destination = NoteFolder::for_note(target)?.store(true)?;
        for href in refs {
            source.copy_to(&destination, &href)?;
        }
        Ok(())
    })
}

#[cfg(test)]
#[path = "../tests/draft_attachments/mod.rs"]
mod tests;
