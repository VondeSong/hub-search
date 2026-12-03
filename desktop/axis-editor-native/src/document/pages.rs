use super::*;
use std::path::{Component, Prefix};
use windows_sys::Win32::{
    Storage::FileSystem::GetDriveTypeW,
    System::WindowsProgramming::{DRIVE_CDROM, DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE},
};

const MISSING: &str = "找不到这个页面。请核对双链中的相对目录和文件名。";
const AMBIGUOUS: &str = "同一位置有多个同名 Markdown 页面，请在双链中写明扩展名。";
const INVALID: &str = "页面双链需要本地 Markdown 文件的相对路径。";

mod children;
mod workspace;
pub use children::PageOwner;
pub(crate) use children::{child_leaf, copy_children, managed_note};
pub use workspace::{Workspace, WorkspaceEntry, WorkspaceFolder};

#[derive(Debug, Serialize)]
pub struct DirectoryNote {
    pub name: String,
    pub target: String,
}

#[derive(Debug, Serialize)]
pub struct PageChoice {
    pub target: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
}

fn safe_component(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let port = base
        .strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"));
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name.contains([':', '\\', '/', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
        && !matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
        )
        && !port.is_some_and(|n| {
            n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
        })
}

// Do not touch UNC, device paths, or mapped network drives. Every ancestor
// below this drive is pinned separately before the final file is opened.
fn local_path(path: &Path) -> Result<(), String> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(INVALID.into());
    };
    let Prefix::Disk(drive) = prefix.kind() else {
        return Err(INVALID.into());
    };
    if parts.next() != Some(Component::RootDir)
        || !parts
            .all(|p| matches!(p, Component::Normal(s) if s.to_str().is_some_and(safe_component)))
    {
        return Err(INVALID.into());
    }
    let root = [u16::from(drive), b':' as u16, b'\\' as u16, 0];
    // root is a live, terminated drive-root string.
    if !matches!(
        unsafe { GetDriveTypeW(root.as_ptr()) },
        DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK | DRIVE_CDROM
    ) {
        return Err("页面双链只支持本机磁盘上的 Markdown 文件。".into());
    }
    Ok(())
}

fn portable_component(name: &str) -> bool {
    safe_component(name)
        && !name.contains(['#', '^', '[', ']', '`'])
        && !name.contains("==")
        && !name.contains("%%")
}

fn relative_target(source: &Path, selected: &Path) -> Result<String, String> {
    let base = source.parent().ok_or(INVALID)?;
    for (up, common) in base.ancestors().enumerate() {
        if let Ok(rest) = selected.strip_prefix(common) {
            let mut target = if up == 0 {
                "./".into()
            } else {
                "../".repeat(up)
            };
            let names = rest
                .iter()
                .map(|s| {
                    s.to_str()
                        .filter(|n| portable_component(n))
                        .ok_or("该文件路径包含双链保留字符，无法写成可移植的页面链接。")
                })
                .collect::<Result<Vec<_>, _>>()?;
            target.push_str(&names.join("/"));
            return Ok(target);
        }
    }
    Err("请选择与当前笔记同一磁盘上的 Markdown 文件，以便保存相对双链。".into())
}

fn candidates(source: &Path, target: &str) -> Result<Vec<PathBuf>, String> {
    let mut dir = source.parent().ok_or(INVALID)?.to_owned();
    let mut parts = target.split('/').peekable();
    if parts.peek() == Some(&".") {
        parts.next();
    }
    while parts.peek() == Some(&"..") {
        if !dir.pop() {
            return Err(INVALID.into());
        }
        parts.next();
    }
    let mut leaf = None;
    for part in parts {
        if !portable_component(part) {
            return Err(INVALID.into());
        }
        dir.push(part);
        leaf = Some(part);
    }
    let leaf = leaf.ok_or(INVALID)?;
    if markdown(&dir).is_ok() {
        return Ok(vec![dir]);
    }
    Ok(["md", "markdown"]
        .map(|ext| dir.with_file_name(format!("{leaf}.{ext}")))
        .into())
}

// The marker name binds consent to this source's path AND file identity and to
// one exact destination. Its content pins the destination's file identity too.
// No user-controlled Markdown path becomes a path in the permission store.
fn grant_path(store: &Path, source: &Path, source_id: &str, target: &Path) -> PathBuf {
    let mut key = Sha256::new();
    for part in [
        source.as_os_str().as_encoded_bytes(),
        source_id.as_bytes(),
        target.as_os_str().as_encoded_bytes(),
    ] {
        key.update(part);
        key.update([0]);
    }
    store.join(format!("{:x}", key.finalize()))
}

struct PageFile {
    path: PathBuf,
    file: File,
    id: String,
    _folder: NoteFolder,
}

pub(super) fn check_page_file(file: &File) -> Result<(), String> {
    let meta = file.metadata().map_err(io_message)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io_message(io::Error::last_os_error()));
    }
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
    {
        return Err("页面必须是普通本地文件，不能通过符号链接、联接或硬链接访问。".into());
    }
    Ok(())
}

pub(super) fn read_regular(path: &Path) -> Result<Document, String> {
    let mut page = PageFile::open(path)?.ok_or(MISSING)?;
    document(
        &page.path,
        &page.id,
        &bytes(&mut page.file).map_err(io_message)?,
    )
}

impl PageFile {
    fn open(path: &Path) -> Result<Option<Self>, String> {
        let folder = NoteFolder::for_note(path)?;
        Self::open_in(path, folder)
    }

    fn open_in(path: &Path, folder: NoteFolder) -> Result<Option<Self>, String> {
        let file = match OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(file_error(e)),
        };
        check_page_file(&file)?;
        let id = identity(&file)?;
        Ok(Some(Self {
            path: path.to_owned(),
            file,
            id,
            _folder: folder,
        }))
    }

    fn choice(&mut self, target: &str) -> Result<PageChoice, String> {
        // Many rows can request a preview. Read only the front of each note.
        const LIMIT: u64 = 64 * 1024;
        let mut raw = Vec::new();
        (&mut self.file)
            .take(LIMIT + 1)
            .read_to_end(&mut raw)
            .map_err(io_message)?;
        let truncated = raw.len() as u64 > LIMIT;
        raw.truncate(LIMIT as usize);
        let utf8 = raw.strip_prefix(BOM).unwrap_or(&raw);
        let text = match std::str::from_utf8(utf8) {
            Ok(s) => s,
            Err(e) if truncated && e.error_len().is_none() => {
                std::str::from_utf8(&utf8[..e.valid_up_to()]).unwrap()
            }
            _ => return Err("页面需要使用 UTF-8 Markdown 编码。".into()),
        };
        if text.contains('\0') {
            return Err("页面包含无效文本。".into());
        }
        Ok(PageChoice {
            target: target.into(),
            title: if child_leaf(target).is_some() {
                children::content_title(text).into()
            } else {
                self.path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            },
            excerpt: crate::layout::page_excerpt(text),
        })
    }
}

impl Session {
    fn page_source(&self, source: &Path) -> Result<(NoteFolder, File, String), String> {
        let grant = self
            .grant(source)?
            .filter(|g| !g.attachments_only)
            .ok_or("请先打开或保存当前笔记。")?;
        local_path(source)?;
        let folder = NoteFolder::for_note(source)?;
        let file = verified_note(source, &grant.version, false)?;
        let id = identity(&file)?;
        Ok((folder, file, id))
    }

    pub fn list_document_directory(&self, source: &Path) -> Result<Vec<DirectoryNote>, String> {
        let (_folder, _source, _) = self.page_source(source)?;
        let entries = fs::read_dir(source.parent().ok_or(INVALID)?).map_err(io_message)?;
        let mut notes = Vec::new();
        for entry in entries {
            let entry = entry.map_err(io_message)?;
            let path = entry.path();
            if markdown(&path).is_err() {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                continue;
            }
            if let Ok(target) = relative_target(source, &path) {
                notes.push(DirectoryNote {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    target,
                });
            }
        }
        notes.sort_by_cached_key(|note| (note.name.to_lowercase(), note.name.clone()));
        Ok(notes)
    }

    pub fn choose_page(
        &self,
        store: &Path,
        source: &Path,
        selected: &Path,
    ) -> Result<PageChoice, String> {
        self.selected_page(store, source, selected)
            .map(|(_, choice)| choice)
    }

    fn selected_page(
        &self,
        store: &Path,
        source: &Path,
        selected: &Path,
    ) -> Result<(PageFile, PageChoice), String> {
        let (_folder, _note, source_id) = self.page_source(source)?;
        local_path(selected)?;
        markdown(selected)?;
        let target = relative_target(source, selected)?;
        let mut file = PageFile::open(selected)?.ok_or(MISSING)?;
        let choice = file.choice(&target)?;
        if selected.parent() != source.parent() {
            fs::create_dir_all(store).map_err(io_message)?;
            let mut marker = tempfile::NamedTempFile::new_in(store).map_err(io_message)?;
            marker.write_all(file.id.as_bytes()).map_err(io_message)?;
            marker
                .persist(grant_path(store, source, &source_id, selected))
                .map_err(|e| io_message(e.error))?;
        }
        Ok((file, choice))
    }

    fn linked_file(
        &self,
        store: &Path,
        source: &Path,
        target: &str,
        locate: Option<&dyn Fn() -> Option<PathBuf>>,
    ) -> Result<Option<PageFile>, String> {
        let (_folder, _note, source_id) = self.page_source(source)?;
        let paths = candidates(source, target)?;
        let same_folder = paths[0].parent() == source.parent();
        let mut found = None;
        for path in &paths {
            // An extensionless cross-directory link could also mean the other
            // extension. Choosing it once for some other link is insufficient.
            if !same_folder && paths.len() > 1 {
                break;
            }
            let expected = if same_folder {
                None
            } else {
                // Do not even probe an outside path until a user has picked it.
                match fs::read_to_string(grant_path(store, source, &source_id, path)) {
                    Ok(id) => Some(id),
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(io_message(e)),
                }
            };
            let Some(file) = PageFile::open(path)? else {
                continue;
            };
            if expected.is_some_and(|id| id != file.id) {
                continue;
            }
            if found.is_some() {
                return Err(AMBIGUOUS.into());
            }
            found = Some(file);
        }
        if found.is_some() {
            return Ok(found);
        }
        if same_folder {
            return Err(MISSING.into());
        }
        // The native picker may stay open. Release source locks until the
        // selection is available, then validate the source again.
        drop(_note);
        drop(_folder);
        let Some(selected) = locate.and_then(|pick| pick()) else {
            return Ok(None);
        };
        if !paths.contains(&selected) {
            return Err("所选文件与双链的相对路径不符，当前笔记已保留。".into());
        }
        self.selected_page(store, source, &selected)
            .map(|(file, _)| Some(file))
    }

    pub fn resolve_page(&self, store: &Path, source: &Path, target: &str) -> Option<PageChoice> {
        self.linked_file(store, source, target, None)
            .ok()
            .flatten()?
            .choice(target)
            .ok()
    }

    pub fn open_page(
        &self,
        store: &Path,
        source: &Path,
        target: &str,
        locate: &dyn Fn() -> Option<PathBuf>,
    ) -> Result<Option<Document>, String> {
        let Some(mut page) = self.linked_file(store, source, target, Some(locate))? else {
            return Ok(None);
        };
        let grant = self.grant(source)?.ok_or("请先打开当前笔记。")?;
        let path = if grant.version.split(':').nth(1) == Some(&page.id) {
            source
        } else {
            &page.path
        };
        let doc = document(path, &page.id, &bytes(&mut page.file).map_err(io_message)?)?;
        self.remember(doc).map(Some)
    }
}

#[cfg(test)]
#[path = "../../tests/page_links/mod.rs"]
mod tests;
