# Windows x64: install Rust MSVC and Visual Studio C++ Build Tools, then run
# npm ci in desktop. This script builds the production frontend and NSIS bundle.
[CmdletBinding()]
param ([switch]$TestOnly, [switch]$SmallInstaller)

$ErrorActionPreference = 'Stop'
$native = $PSScriptRoot
$desktop = Split-Path $native -Parent
$repo = Split-Path $desktop -Parent
$flags = @(
    "--remap-path-prefix=$repo=workspace",
    "--remap-path-prefix=$env:USERPROFILE=user",
    '-C', 'link-arg=/PDBALTPATH:%_PDB%'
)
$previousFlags = $env:CARGO_ENCODED_RUSTFLAGS
$previousTarget = $env:CARGO_TARGET_DIR
Push-Location -LiteralPath $native
try {
    $env:CARGO_ENCODED_RUSTFLAGS = ($flags -join [char]31)
    if ($TestOnly) {
        & cargo test --locked --release --target x86_64-pc-windows-msvc --lib
    } else {
        # The development Hub opens the Release executable from this checkout.
        # Keep package builds there even if Hub uses a shared Cargo cache.
        $env:CARGO_TARGET_DIR = Join-Path $native 'target'
        Push-Location -LiteralPath $desktop
        try {
            & './node_modules/.bin/vite.cmd' build --config vite.axis-editor.config.ts
            if ($LASTEXITCODE -ne 0) { throw 'Axis Editor frontend build failed.' }
        } finally {
            Pop-Location
        }
        $bundleArgs = @('build', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis')
        if ($SmallInstaller) {
            $bundleArgs += @('--config', (Join-Path $native 'small-installer.json'))
        }
        & '../node_modules/.bin/tauri.cmd' @bundleArgs -- --locked
    }
    if ($LASTEXITCODE -ne 0) { throw "Build command failed ($LASTEXITCODE)." }
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $previousFlags
    $env:CARGO_TARGET_DIR = $previousTarget
    Pop-Location
}
