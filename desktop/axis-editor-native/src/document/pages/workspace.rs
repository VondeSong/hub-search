use super::*;

#[derive(Serialize)]
pub struct WorkspaceFolder {
    pub path: PathBuf,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct WorkspaceEntry {
    pub name: String,
    pub relative: String,
    pub directory: bool,
}

struct SelectedRoot {
    path: PathBuf,
    identity: String,
}

#[derive(Default)]
pub struct Workspace {
    selected: Mutex<Option<SelectedRoot>>,
}

fn validate_relative(relative: &str) -> Result<(), String> {
    if !relative.is_empty() && !relative.split('/').all(safe_component) {
        return Err("无效的文件夹相对路径。".into());
    }
    Ok(())
}

impl Workspace {
    /// Called only with the result of the native folder chooser.
    pub fn select(&self, root: &Path) -> Result<WorkspaceFolder, String> {
        local_path(root)?;
        let folder = NoteFolder::for_directory(root)?;
        let new_root = SelectedRoot {
            path: root.to_owned(),
            identity: identity(folder.directory_handle())?,
        };
        *self.selected.lock().map_err(|_| "文件夹会话异常。")? = Some(new_root);
        Ok(WorkspaceFolder {
            path: root.into(),
            name: root
                .file_name()
                .unwrap_or(root.as_os_str())
                .to_string_lossy()
                .into_owned(),
        })
    }

    fn directory(&self, root: &Path, relative: &str) -> Result<(PathBuf, NoteFolder), String> {
        validate_relative(relative)?;
        let selected = self.selected.lock().map_err(|_| "文件夹会话异常。")?;
        let grant = selected
            .as_ref()
            .filter(|g| g.path == root)
            .ok_or("请先选择这个文件夹。")?;
        let root_pin = NoteFolder::for_directory(root)?;
        if identity(root_pin.directory_handle())? != grant.identity {
            return Err("原文件夹已被替换，请重新选择。".into());
        }
        if relative.is_empty() {
            return Ok((root.to_owned(), root_pin));
        }
        // Hold the verified root until the descendant's own pins cover the entire path.
        let path = relative
            .split('/')
            .fold(root.to_owned(), |dir, name| dir.join(name));
        let folder = NoteFolder::for_directory(&path)?;
        Ok((path, folder))
    }

    pub fn list(&self, root: &Path, relative: &str) -> Result<Vec<WorkspaceEntry>, String> {
        let (dir, _pin) = self.directory(root, relative)?;
        let mut entries = Vec::new();
        for entry in fs::read_dir(dir).map_err(io_message)? {
            let entry = entry.map_err(io_message)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if !safe_component(&name)
                || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || !(metadata.is_dir() || metadata.is_file() && markdown(Path::new(&name)).is_ok())
            {
                continue;
            }
            let relative = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            entries.push(WorkspaceEntry {
                name,
                relative,
                directory: metadata.is_dir(),
            });
        }
        entries.sort_by_cached_key(|e| (!e.directory, e.name.to_lowercase(), e.name.clone()));
        Ok(entries)
    }

    pub fn open_document(
        &self,
        session: &Session,
        root: &Path,
        relative: &str,
    ) -> Result<Document, String> {
        validate_relative(relative)?;
        let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
        markdown(Path::new(name))?;
        let (parent, folder) = self.directory(root, parent)?;
        let mut page = PageFile::open_in(&parent.join(name), folder)?
            .ok_or("找不到这篇笔记，请刷新文件夹。")?;
        let doc = document(
            &page.path,
            &page.id,
            &bytes(&mut page.file).map_err(io_message)?,
        )?;
        session.remember_path(doc, true)
    }
}

#[cfg(test)]
#[path = "../../../tests/workspace_folder/mod.rs"]
mod tests;
