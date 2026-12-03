pub mod clipboard_files;
pub mod document;
pub mod draft_attachments;
#[path = "../../src-tauri/src/editor_attachments/mod.rs"]
pub mod editor_attachments;
pub mod layout;

// The shared v4 parser's tests import this name from the desktop host.
#[cfg(test)]
use layout as obsidian_edit;
