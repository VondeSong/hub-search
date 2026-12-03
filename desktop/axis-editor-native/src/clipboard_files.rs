use crate::editor_attachments::{check_size, image_mime, MAX_BYTES};
use serde::Serialize;
use std::{
    ffi::OsString,
    fs::OpenOptions,
    io::Read,
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        GetFileType, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        FILE_TYPE_DISK,
    },
    System::{
        DataExchange::{
            CloseClipboard, GetClipboardData, GetClipboardSequenceNumber,
            IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
        },
        Memory::{GlobalLock, GlobalSize, GlobalUnlock},
        Ole::{CF_DIB, CF_DIBV5, CF_HDROP},
    },
    UI::Shell::DragQueryFileW,
};

mod screenshot;

const CHANGED: &str = "剪贴板内容已更改，请重新粘贴。";
const INVALID: &str = "剪贴板中的文件数据无效。";
const SCREENSHOT: &str = "截图.png";
const BATCH_LIMIT: &str = "一次最多粘贴 128 MiB 的剪贴板文件，请分批粘贴。";

#[derive(Serialize)]
pub struct Snapshot {
    sequence: u32,
    names: Vec<String>,
}

#[derive(Clone, Copy)]
enum Format {
    Files,
    Png,
    Dib,
}

fn format(available: impl Fn(u32) -> bool, png: u32, mime_png: u32) -> Option<(Format, u32)> {
    [
        (Format::Files, u32::from(CF_HDROP)),
        (Format::Png, png),
        (Format::Png, mime_png),
        (Format::Dib, u32::from(CF_DIBV5)),
        (Format::Dib, u32::from(CF_DIB)),
    ]
    .into_iter()
    .find(|&(_, id)| id != 0 && available(id))
}

struct Clipboard;
impl Clipboard {
    fn open() -> Result<Self, String> {
        // Another application (often the copy source) can briefly hold the lock.
        for attempt in 0..6 {
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                return Ok(Self);
            }
            if attempt < 5 {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        Err("剪贴板正被占用，请重试。".into())
    }

    fn data(&self) -> Result<Option<(Format, HANDLE)>, String> {
        let selected = unsafe {
            format(
                |id| IsClipboardFormatAvailable(id) != 0,
                RegisterClipboardFormatW(windows_sys::w!("PNG")),
                RegisterClipboardFormatW(windows_sys::w!("image/png")),
            )
        };
        let Some((kind, id)) = selected else {
            return Ok(None);
        };
        // This also materializes delayed formats before capturing their sequence.
        let handle = unsafe { GetClipboardData(id) };
        if handle.is_null() {
            return Err(INVALID.into());
        }
        Ok(Some((kind, handle)))
    }
}
impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

fn snapshot() -> Result<Snapshot, String> {
    let clipboard = Clipboard::open()?;
    let names = match clipboard.data()? {
        None => vec![],
        Some((Format::Files, handle)) => {
            let count = file_count(handle)?;
            (0..count)
                .map(|index| {
                    let path = dropped_path(handle, index)?;
                    Ok(file_name(&path)?.to_owned())
                })
                .collect::<Result<_, String>>()?
        }
        Some(_) => vec![SCREENSHOT.to_owned()],
    };
    let sequence = unsafe { GetClipboardSequenceNumber() };
    if sequence == 0 && !names.is_empty() {
        return Err(CHANGED.into());
    }
    Ok(Snapshot { sequence, names })
}

fn check_sequence(expected: u32, actual: u32) -> Result<(), String> {
    if expected == 0 || expected != actual {
        Err(CHANGED.into())
    } else {
        Ok(())
    }
}

fn file_count(handle: HANDLE) -> Result<u32, String> {
    with_bytes(handle, MAX_BYTES, |data| {
        // DragQueryFileW performs code-page conversion for legacy ANSI drops.
        // Validate the DROPFILES offset and double terminator in-bounds before
        // handing the memory to Shell, which doesn't take a buffer length.
        let header = data.get(..20).ok_or(INVALID)?;
        let offset = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
        let wide = header[16..20] != [0; 4];
        if offset < 20 || wide && offset % 2 != 0 {
            return Err(INVALID.into());
        }
        let names = data.get(offset..).ok_or(INVALID)?;
        let mut count = 0;
        let mut length = 0;
        for unit in names.chunks_exact(if wide { 2 } else { 1 }) {
            if unit.iter().all(|&b| b == 0) {
                if length == 0 {
                    return if count == 0 {
                        Err(INVALID.into())
                    } else {
                        Ok(count)
                    };
                }
                count += 1;
                length = 0;
                if count > 4096 {
                    return Err("剪贴板文件数量过多。".into());
                }
            } else {
                length += 1;
                if length > 32767 {
                    return Err(INVALID.into());
                }
            }
        }
        Err(INVALID.into())
    })
}

fn dropped_path(handle: HANDLE, index: u32) -> Result<PathBuf, String> {
    let len = unsafe { DragQueryFileW(handle, index, ptr::null_mut(), 0) };
    if !(1..=32767).contains(&len) {
        return Err(INVALID.into());
    }
    let mut wide = vec![0; len as usize + 1];
    if unsafe { DragQueryFileW(handle, index, wide.as_mut_ptr(), len + 1) } != len {
        return Err(INVALID.into());
    }
    Ok(PathBuf::from(OsString::from_wide(&wide[..len as usize])))
}

fn file_name(path: &Path) -> Result<&str, String> {
    let mut components = path.components();
    let normal_volume = match components.next() {
        Some(Component::Prefix(p)) => match p.kind() {
            Prefix::Disk(_) | Prefix::VerbatimDisk(_) => true,
            Prefix::UNC(_, share) | Prefix::VerbatimUNC(_, share) => !["pipe", "mailslot"]
                .iter()
                .any(|s| share.eq_ignore_ascii_case(s)),
            _ => false,
        },
        _ => false,
    };
    if !normal_volume
        || !path.is_absolute()
        || components.any(|c| match c {
            Component::RootDir => false,
            Component::Normal(name) => name.to_str().is_none_or(|s| s.contains([':', '/', '\\'])),
            _ => true,
        })
    {
        return Err("剪贴板需要普通磁盘文件。".into());
    }
    path.file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| INVALID.into())
}

fn check_budget(len: u64, remaining: usize) -> Result<(), String> {
    check_size(len)?;
    if len > remaining as u64 {
        Err(BATCH_LIMIT.into())
    } else {
        Ok(())
    }
}

fn read_file(path: &Path, remaining: usize) -> Result<Vec<u8>, String> {
    file_name(path)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || unsafe { GetFileType(file.as_raw_handle()) } != FILE_TYPE_DISK
    {
        return Err("仅支持粘贴普通文件。".into());
    }
    check_budget(meta.len(), remaining)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_BYTES.min(remaining) as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    check_budget(bytes.len() as u64, remaining)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp")
        && image_mime(&ext, &bytes).is_none()
    {
        return Err("图片内容与扩展名不一致。".into());
    }
    Ok(bytes)
}

fn with_bytes<T>(
    handle: HANDLE,
    max: usize,
    action: impl FnOnce(&[u8]) -> Result<T, String>,
) -> Result<T, String> {
    let size = unsafe { GlobalSize(handle) };
    if size == 0 || size > max {
        return Err("剪贴板数据为空或超出大小限制。".into());
    }
    let data = unsafe { GlobalLock(handle) }.cast::<u8>();
    if data.is_null() {
        return Err(INVALID.into());
    }
    struct Unlock(HANDLE);
    impl Drop for Unlock {
        fn drop(&mut self) {
            unsafe { GlobalUnlock(self.0) };
        }
    }
    let _lock = Unlock(handle);
    // The opened clipboard owns this handle. The slice cannot escape the closure.
    action(unsafe { std::slice::from_raw_parts(data, size) })
}

fn read(sequence: u32, index: u32, remaining: usize) -> Result<Vec<u8>, String> {
    let clipboard = Clipboard::open()?;
    check_sequence(sequence, unsafe { GetClipboardSequenceNumber() })?;
    let (kind, handle) = clipboard.data()?.ok_or(CHANGED)?;
    check_sequence(sequence, unsafe { GetClipboardSequenceNumber() })?;
    let bytes = match kind {
        Format::Files if index < file_count(handle)? => {
            let path = dropped_path(handle, index)?;
            drop(clipboard);
            read_file(&path, remaining)?
        }
        Format::Png if index == 0 => {
            let bytes = with_bytes(handle, MAX_BYTES, |data| {
                check_budget(data.len() as u64, remaining)?;
                Ok(data.to_vec())
            })?;
            drop(clipboard);
            screenshot::validate_png(&bytes)?;
            bytes
        }
        Format::Dib if index == 0 => {
            let dib = with_bytes(handle, screenshot::MAX_DIB_BYTES, |data| Ok(data.to_vec()))?;
            drop(clipboard);
            screenshot::dib_to_png(&dib)?
        }
        _ => return Err(INVALID.into()),
    };
    check_sequence(sequence, unsafe { GetClipboardSequenceNumber() })?;
    check_budget(bytes.len() as u64, remaining)?;
    Ok(bytes)
}

#[tauri::command]
pub async fn axis_editor_clipboard_snapshot() -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(snapshot)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn axis_editor_clipboard_file(
    sequence: u32,
    index: u32,
    remaining_bytes: Option<usize>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read(sequence, index, remaining_bytes.unwrap_or(MAX_BYTES))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests;
