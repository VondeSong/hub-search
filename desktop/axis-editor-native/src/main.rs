#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use axis_editor::{
    document::{Document, Session},
    layout::{self, Block},
};
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult};
use std::path::{Path, PathBuf};
use tauri::{State, WebviewWindow};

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

#[tauri::command]
async fn axis_save_document(
    window: WebviewWindow,
    path: PathBuf,
    content: String,
    expected_version: String,
    state: State<'_, Session>,
) -> Result<Document, String> {
    state.save_or_recover(&path, &content, &expected_version, Some(&|target| {
        MessageDialog::new().set_parent(&window).set_title("Axis Editor · 恢复草稿")
            .set_description(format!("允许将恢复的草稿保存回此文件吗？\n\n{}\n\n仅在原件与编辑前的版本一致时才会保存。", target.display()))
            .set_buttons(MessageButtons::YesNo).show() == MessageDialogResult::Yes
    }))
}

#[tauri::command]
async fn axis_save_document_as(
    window: WebviewWindow,
    state: State<'_, Session>,
    content: String,
    suggested_name: Option<String>,
    source_path: Option<PathBuf>,
    expected_version: Option<String>,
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
    state.save_as(
        &path,
        &content,
        source_path.as_deref(),
        expected_version.as_deref(),
        |target| {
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
        },
    )
}

#[tauri::command]
async fn axis_layout_document(content: String) -> Result<Vec<Block>, String> {
    Ok(layout::parse(&content))
}

#[tauri::command]
async fn axis_compose_document(content: String, rows: Vec<Block>) -> Result<String, String> {
    layout::compose(&content, &rows)
}

#[tauri::command]
async fn axis_source_draft(content: String, rows: Vec<Block>) -> Result<String, String> {
    layout::source_draft(&content, &rows)
}

fn main() {
    tauri::Builder::default()
        .manage(Session::default())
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
            axis_startup_document,
            axis_open_document,
            axis_save_document,
            axis_save_document_as,
            axis_layout_document,
            axis_compose_document,
            axis_source_draft
        ])
        .run(tauri::generate_context!())
        .expect("Axis Editor failed to start");
}
