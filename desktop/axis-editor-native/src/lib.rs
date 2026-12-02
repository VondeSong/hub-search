pub mod document;
pub mod layout;

// The shared v4 parser's tests import this name from the desktop host.
#[cfg(test)]
use layout as obsidian_edit;
