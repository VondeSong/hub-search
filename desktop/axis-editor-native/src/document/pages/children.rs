use super::*;
use crate::draft_attachments::{directory_exists, draft_note, valid_id};
use std::collections::{BTreeSet, HashSet};

const INVALID_CHILD: &str = "子页面链接需要有效的本地页面标识。";
const CHILD_CONFLICT: &str = "目标目录已有不同的同名子页面。请选择其他位置保存。";

#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum PageOwner {
    Document {
        path: PathBuf,
        #[serde(rename = "expectedVersion")]
        expected_version: String,
    },
    Draft {
        #[serde(rename = "draftId")]
        draft_id: String,
    },
}

pub(crate) fn child_leaf(target: &str) -> Option<&str> {
    let leaf = target.strip_prefix("./axis-pages/")?;
    valid_id(leaf.strip_suffix(".md")?).then_some(leaf)
}

pub(crate) fn managed_note(path: &Path) -> bool {
    path.parent()
        .and_then(Path::file_name)
        .is_some_and(|dir| dir.eq_ignore_ascii_case("axis-pages"))
        && path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(valid_id)
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

pub(super) fn content_title(content: &str) -> &str {
    let line = content.split(['\r', '\n']).next().unwrap_or("");
    let heading = line.trim_start_matches(' ');
    if line.len() - heading.len() > 3 {
        return "";
    }
    heading
        .strip_prefix('#')
        .filter(|rest| rest.starts_with([' ', '\t']))
        .map(str::trim)
        .unwrap_or("")
}

// The generated leaf is the only user-controlled component. Pin ancestors
// before accessing the fixed child directory and keep them pinned through IO.
fn child_slot(
    parent: &Path,
    leaf: &str,
    create_dir: bool,
) -> Result<Option<(PathBuf, NoteFolder)>, String> {
    let dir = parent.with_file_name("axis-pages");
    let _parent_pin = NoteFolder::for_note(&dir)?;
    if !directory_exists(&dir, create_dir)? {
        return Ok(None);
    }
    let path = dir.join(leaf);
    let folder = NoteFolder::for_note(&path)?;
    Ok(Some((path, folder)))
}

fn child_file(parent: &Path, leaf: &str, create_file: bool) -> Result<Option<PageFile>, String> {
    let Some((path, folder)) = child_slot(parent, leaf, create_file)? else {
        return Ok(None);
    };
    if create_file {
        if let Some(existing) = PageFile::open(&path)? {
            return Ok(Some(existing));
        }
        // create_new never truncates, including when another window just entered this card.
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)
        {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(file_error(error)),
        }
    }
    PageFile::open_in(&path, folder)
}

impl PageOwner {
    fn with_parent<T>(
        &self,
        session: &Session,
        app_data: &Path,
        create: bool,
        action: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        match self {
            Self::Draft { draft_id } => draft_note(app_data, draft_id, create)?
                .map(|p| action(&p))
                .transpose(),
            Self::Document {
                path,
                expected_version,
            } => {
                let grant = session
                    .grant(path)?
                    .filter(|g| g.version == *expected_version)
                    .ok_or(CONFLICT)?;
                if create && grant.attachments_only {
                    return Err("请先保存恢复的父页面，再进入子页面。".into());
                }
                local_path(path)?;
                let _folder = NoteFolder::for_note(path)?;
                let _parent =
                    verified_note(path, &grant.version, create || grant.attachments_only)?;
                action(path).map(Some)
            }
        }
    }
}

impl Session {
    pub fn resolve_child_page(
        &self,
        app_data: &Path,
        owner: &PageOwner,
        target: &str,
    ) -> Result<Option<PageChoice>, String> {
        let leaf = child_leaf(target).ok_or(INVALID_CHILD)?;
        Ok(owner
            .with_parent(self, app_data, false, |parent| {
                child_file(parent, leaf, false)?
                    .map(|mut file| file.choice(target))
                    .transpose()
            })?
            .flatten())
    }

    pub fn open_child_page(
        &self,
        app_data: &Path,
        owner: &PageOwner,
        target: &str,
    ) -> Result<Document, String> {
        let leaf = child_leaf(target).ok_or(INVALID_CHILD)?;
        owner
            .with_parent(self, app_data, true, |parent| {
                let mut file = child_file(parent, leaf, true)?.ok_or(MISSING)?;
                self.remember(document(
                    &file.path,
                    &file.id,
                    &bytes(&mut file.file).map_err(io_message)?,
                )?)
            })?
            .ok_or_else(|| MISSING.into())
    }
}

pub(crate) fn copy_children(
    source: Option<&Path>,
    target: &Path,
    mut refs: BTreeSet<String>,
    imported_pages: &[String],
) -> Result<(), String> {
    for href in imported_pages {
        child_leaf(href).ok_or(INVALID_CHILD)?;
        refs.insert(href.clone());
    }
    let mut pending: Vec<_> = refs
        .into_iter()
        .map(|href| (source.map(Path::to_owned), target.to_owned(), href))
        .collect();
    struct Copy {
        doc: Option<Document>,
        parent: PathBuf,
        leaf: String,
    }
    let mut copies = Vec::new();
    let mut visited = HashSet::new();
    let mut source_pages = HashSet::new();
    // Read the tree before creating any new paths. Save As can select a
    // descendant of the source folder, including one of its own page folders.
    while let Some((from, to, href)) = pending.pop() {
        let leaf = child_leaf(&href).ok_or(INVALID_CHILD)?;
        let dest = to.with_file_name("axis-pages").join(leaf);
        if !visited.insert(dest.clone()) {
            continue;
        }
        let doc = if let Some(parent) = &from {
            source_pages.insert(
                parent
                    .with_file_name("axis-pages")
                    .join(leaf)
                    .to_string_lossy()
                    .to_lowercase(),
            );
            child_file(parent, leaf, false)?
                .map(|mut file| {
                    document(
                        &file.path,
                        &file.id,
                        &bytes(&mut file.file).map_err(io_message)?,
                    )
                })
                .transpose()?
        } else {
            None
        };
        if let Some(doc) = &doc {
            for href in crate::layout::child_references(&doc.content) {
                pending.push((Some(doc.path.clone()), dest.clone(), href));
            }
        }
        copies.push(Copy {
            doc,
            parent: to,
            leaf: leaf.into(),
        });
    }
    if visited
        .iter()
        .map(PathBuf::as_path)
        .chain(std::iter::once(target))
        .any(|p| source_pages.contains(&p.to_string_lossy().to_lowercase()))
    {
        return Err("保存位置与原笔记的子页面重叠。请选择其他位置。".into());
    }
    // Stage new Markdown until all referenced pages, collisions and attachments
    // have been checked. Retrying a copy accepts existing byte-identical pages.
    let mut staged = Vec::new();
    for Copy { doc, parent, leaf } in copies {
        let Some(doc) = doc else {
            if child_file(&parent, &leaf, false)?.is_some() {
                return Err(CHILD_CONFLICT.into());
            }
            continue;
        };
        let (dest, folder) = child_slot(&parent, &leaf, true)?.ok_or(MISSING)?;
        let data = encoded(&doc.content, doc.version.starts_with("bom:"));
        if let Some(mut existing) = PageFile::open(&dest)? {
            if bytes(&mut existing.file).map_err(io_message)? != data {
                return Err(CHILD_CONFLICT.into());
            }
        } else {
            let mut temp = tempfile::NamedTempFile::new_in(dest.parent().ok_or(INVALID_CHILD)?)
                .map_err(io_message)?;
            write_and_verify(temp.as_file_mut(), &data).map_err(io_message)?;
            staged.push((temp, dest.clone(), folder));
        }
        let attachments = crate::layout::attachment_references(&doc.content);
        if !attachments.is_empty() {
            let from = NoteFolder::for_note(&doc.path)?.store(false)?;
            let to = NoteFolder::for_note(&dest)?.store(true)?;
            for href in attachments {
                from.copy_to(&to, &href)?;
            }
        }
    }
    for (temp, path, _pin) in staged {
        publish_new(temp, &path)?;
    }
    Ok(())
}
