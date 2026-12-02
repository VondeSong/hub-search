fn main() {
    println!("cargo:rerun-if-changed=../axis-editor-dist");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build();
}
