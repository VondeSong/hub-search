pub mod clipboard_files;
pub mod document;
pub mod draft_attachments;
#[path = "../../src-tauri/src/editor_attachments/mod.rs"]
pub mod editor_attachments;
#[allow(dead_code)]
#[path = "../../src-tauri/src/http_body.rs"]
mod http_body;
pub mod layout;
#[path = "../../src-tauri/src/public_web_net.rs"]
mod public_web_net;
#[path = "../../src-tauri/src/web_link_preview.rs"]
pub mod web_link_preview;

// The shared v4 parser's tests import this name from the desktop host.
#[cfg(test)]
use layout as obsidian_edit;
