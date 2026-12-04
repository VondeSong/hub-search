#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use axis_editor::{
    document::{
        DirectoryNote, Document, PageChoice, PageOwner, Session, Workspace, WorkspaceEntry,
        WorkspaceFolder,
    },
    draft_attachments,
    editor_attachments::{Imported, Store, Upload},
    layout::{self, Block},
};
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult};
use std::path::{Path, PathBuf};
use tauri::{Manager, State, WebviewWindow};

#[derive(Clone, serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum AttachmentTarget {
    Document {
        path: PathBuf,
    },
    Draft {
        #[serde(rename = "draftId")]
        draft_id: String,
    },
}

fn app_data(window: &WebviewWindow) -> Result<PathBuf, String> {
    window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())
}

impl AttachmentTarget {
    fn with_store<T>(
        &self,
        session: &Session,
        window: &WebviewWindow,
        create: bool,
        action: impl FnOnce(&Store) -> Result<T, String>,
    ) -> Result<T, String> {
        match self {
            Self::Document { path } => session.with_attachment_store(path, create, action),
            Self::Draft { draft_id } => {
                draft_attachments::with_store(&app_data(window)?, draft_id, create, action)
            }
        }
    }
}

#[tauri::command]
async fn axis_editor_import_attachment(
    window: WebviewWindow,
    state: State<'_, Session>,
    request: tauri::ipc::Request<'_>,
) -> Result<Imported, String> {
    let upload = Upload::<AttachmentTarget>::parse(&request)?;
    upload
        .target
        .clone()
        .with_store(&state, &window, true, |store| upload.save(store))
}

#[tauri::command]
async fn axis_editor_read_attachment(
    window: WebviewWindow,
    state: State<'_, Session>,
    target: AttachmentTarget,
    href: String,
    raw: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    target.with_store(&state, &window, false, |store| {
        store.preview(&href)?.response(raw)
    })
}

#[tauri::command]
async fn axis_editor_attachment_size(
    window: WebviewWindow,
    state: State<'_, Session>,
    target: AttachmentTarget,
    href: String,
) -> Result<u64, String> {
    target.with_store(&state, &window, false, |store| store.size(&href))
}

#[tauri::command]
async fn axis_editor_open_attachment(
    window: WebviewWindow,
    state: State<'_, Session>,
    target: AttachmentTarget,
    href: String,
) -> Result<(), String> {
    target.with_store(&state, &window, false, |store| store.open(&href))
}

#[tauri::command]
async fn axis_discard_draft_attachments(
    window: WebviewWindow,
    draft_id: String,
) -> Result<(), String> {
    draft_attachments::discard(&app_data(&window)?, &draft_id)
}

#[tauri::command]
async fn axis_close_draft(window: WebviewWindow, draft_id: String) -> Result<(), String> {
    let root = app_data(&window)?;
    window.destroy().map_err(|e| e.to_string())?;
    // The durable journal also retries this if the last window exits first.
    let _ = draft_attachments::discard(&root, &draft_id);
    Ok(())
}

#[tauri::command]
async fn axis_startup_document(state: State<'_, Session>) -> Result<Option<Document>, String> {
    std::env::args_os()
        .nth(1)
        .map(|arg| state.open(Path::new(&arg)))
        .transpose()
}

fn picker(window: &WebviewWindow) -> FileDialog {
    FileDialog::new()
        .set_parent(window)
        .add_filter("Markdown", &["md", "markdown"])
}

#[tauri::command]
async fn axis_open_document(
    window: WebviewWindow,
    state: State<'_, Session>,
) -> Result<Option<Document>, String> {
    let chosen = tauri::async_runtime::spawn_blocking(move || picker(&window).pick_file())
        .await
        .map_err(|e| e.to_string())?;
    chosen.map(|path| state.open(&path)).transpose()
}

fn page_grants(window: &WebviewWindow) -> Result<PathBuf, String> {
    window
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("page-grants-v1"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn axis_choose_workspace_folder(
    window: WebviewWindow,
) -> Result<Option<WorkspaceFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = FileDialog::new()
            .set_parent(&window)
            .set_title("打开 Markdown 文件夹")
            .pick_folder();
        chosen
            .map(|path| window.state::<Workspace>().select(&path))
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn axis_list_workspace_folder(
    window: WebviewWindow,
    root: PathBuf,
    relative: String,
) -> Result<Vec<WorkspaceEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || window.state::<Workspace>().list(&root, &relative))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn axis_open_workspace_document(
    window: WebviewWindow,
    root: PathBuf,
    relative: String,
) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Workspace>()
            .open_document(&window.state::<Session>(), &root, &relative)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn axis_list_document_directory(
    window: WebviewWindow,
    source: PathBuf,
) -> Result<Vec<DirectoryNote>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<Session>().list_document_directory(&source)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn axis_choose_page(
    window: WebviewWindow,
    state: State<'_, Session>,
    source: PathBuf,
) -> Result<Option<PageChoice>, String> {
    let store = page_grants(&window)?;
    let selected = tauri::async_runtime::spawn_blocking(move || {
        picker(&window)
            .set_title("选择要链接的 Markdown 页面")
            .pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    selected
        .map(|path| state.choose_page(&store, &source, &path))
        .transpose()
}

#[tauri::command]
async fn axis_resolve_page(
    window: WebviewWindow,
    state: State<'_, Session>,
    source: PathBuf,
    target: String,
) -> Result<Option<PageChoice>, String> {
    Ok(state.resolve_page(&page_grants(&window)?, &source, &target))
}

#[tauri::command]
async fn axis_open_page(
    window: WebviewWindow,
    source: PathBuf,
    target: String,
) -> Result<Option<Document>, String> {
    let store = page_grants(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Session>();
        state.open_page(&store, &source, &target, &|| {
            picker(&window)
                .set_title(format!("定位并允许读取页面 · {target}"))
                .pick_file()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn axis_resolve_child_page(
    window: WebviewWindow,
    state: State<'_, Session>,
    owner: PageOwner,
    target: String,
) -> Result<Option<PageChoice>, String> {
    state.resolve_child_page(&app_data(&window)?, &owner, &target)
}

#[tauri::command]
async fn axis_open_child_page(
    window: WebviewWindow,
    state: State<'_, Session>,
    owner: PageOwner,
    target: String,
) -> Result<Document, String> {
    state.open_child_page(&app_data(&window)?, &owner, &target)
}

#[tauri::command]
async fn axis_recover_attachment_access(
    window: WebviewWindow,
    path: PathBuf,
    expected_version: String,
    content: String,
    imported_pages: Option<Vec<String>>,
    state: State<'_, Session>,
) -> Result<(), String> {
    state.recover_resource_access(
        &path,
        &expected_version,
        &content,
        imported_pages.as_deref().unwrap_or_default(),
        &|target| {
            confirm_recovery_action(
                &window,
                target,
                "允许读取此笔记的子页面和草稿附件吗？",
                "将核对原笔记的版本，再读取子页面和附件供预览或另存副本。",
            )
        },
    )
}

fn confirm_recovery_action(
    window: &WebviewWindow,
    target: &Path,
    question: &str,
    detail: &str,
) -> bool {
    MessageDialog::new()
        .set_parent(window)
        .set_title("Axis Editor · 恢复草稿")
        .set_description(format!("{question}\n\n{}\n\n{detail}", target.display()))
        .set_buttons(MessageButtons::YesNo)
        .show()
        == MessageDialogResult::Yes
}

#[tauri::command]
async fn axis_save_document(
    window: WebviewWindow,
    path: PathBuf,
    content: String,
    expected_version: String,
    automatic: Option<bool>,
    state: State<'_, Session>,
) -> Result<Document, String> {
    if automatic.unwrap_or(false) {
        return state.save(&path, &content, &expected_version);
    }
    state.save_or_recover(
        &path,
        &content,
        &expected_version,
        Some(&|target| {
            confirm_recovery_action(
                &window,
                target,
                "允许将恢复的草稿保存回此文件吗？",
                "仅在原件与编辑前的版本一致时才会保存。",
            )
        }),
    )
}

#[tauri::command]
async fn axis_save_document_as(
    window: WebviewWindow,
    state: State<'_, Session>,
    content: String,
    suggested_name: Option<String>,
    source_path: Option<PathBuf>,
    expected_version: Option<String>,
    draft_id: Option<String>,
    imported_hrefs: Option<Vec<String>>,
    imported_pages: Option<Vec<String>>,
) -> Result<Option<Document>, String> {
    let owner = window.clone();
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        let name = suggested_name
            .as_deref()
            .and_then(|s| Path::new(s).file_name())
            .and_then(|n| n.to_str())
            .filter(|s| !s.contains([':', '\\', '/']))
            .unwrap_or("未命名.md");
        picker(&owner).set_file_name(name).save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(mut path) = chosen else {
        return Ok(None);
    };
    if path.extension().is_none() {
        path.set_extension("md");
    }
    let confirm = |target: &Path| {
        MessageDialog::new()
            .set_parent(&window)
            .set_title("Axis Editor")
            .set_description(format!(
                "将用当前草稿替换以下文件的现有内容：\n{}",
                target.display()
            ))
            .set_buttons(MessageButtons::YesNo)
            .show()
            == MessageDialogResult::Yes
    };
    if let Some(id) = draft_id {
        if source_path.is_some() || expected_version.is_some() {
            return Err("暂存附件只能用于未命名笔记。".into());
        }
        state.save_as_draft_with_pages(
            &path,
            &content,
            &app_data(&window)?,
            &id,
            imported_hrefs.as_deref().unwrap_or_default(),
            imported_pages.as_deref().unwrap_or_default(),
            confirm,
        )
    } else {
        state.save_as_with_pages(
            &path,
            &content,
            source_path.as_deref(),
            expected_version.as_deref(),
            imported_pages.as_deref().unwrap_or_default(),
            confirm,
        )
    }
}

#[tauri::command]
async fn axis_layout_document(
    content: String,
    layout_version: Option<u8>,
) -> Result<Vec<Block>, String> {
    layout::parse_version(&content, layout_version.unwrap_or(5))
}

#[tauri::command]
async fn axis_compose_document(
    content: String,
    rows: Vec<Block>,
    layout_version: Option<u8>,
) -> Result<String, String> {
    layout::compose_version(&content, &rows, layout_version.unwrap_or(5))
}

#[tauri::command]
async fn axis_source_draft(
    content: String,
    rows: Vec<Block>,
    layout_version: Option<u8>,
) -> Result<String, String> {
    layout::source_draft_version(&content, &rows, layout_version.unwrap_or(5))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = axis_editor::web_link_preview::browser_url(&url)?;
    open::that_detached(url.as_str()).map_err(|_| "无法用系统浏览器打开此链接。".into())
}

fn main() {
    tauri::Builder::default()
        .manage(Session::default())
        .manage(Workspace::default())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation")
                .on_navigation(|_, url| {
                    url.scheme() == "http"
                        && url.host_str() == Some("tauri.localhost")
                        && url.port().is_none()
                        && url.path() == "/axis-editor.html"
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            axis_editor::web_link_preview::axis_web_link_preview,
            open_external_url,
            axis_editor::clipboard_files::axis_editor_clipboard_snapshot,
            axis_editor::clipboard_files::axis_editor_clipboard_file,
            axis_startup_document,
            axis_open_document,
            axis_choose_workspace_folder,
            axis_list_workspace_folder,
            axis_open_workspace_document,
            axis_choose_page,
            axis_list_document_directory,
            axis_resolve_page,
            axis_open_page,
            axis_resolve_child_page,
            axis_open_child_page,
            axis_recover_attachment_access,
            axis_discard_draft_attachments,
            axis_close_draft,
            axis_save_document,
            axis_save_document_as,
            axis_editor_import_attachment,
            axis_editor_read_attachment,
            axis_editor_attachment_size,
            axis_editor_open_attachment,
            axis_layout_document,
            axis_compose_document,
            axis_source_draft
        ])
        .run(tauri::generate_context!())
        .expect("Axis Editor failed to start");
}
