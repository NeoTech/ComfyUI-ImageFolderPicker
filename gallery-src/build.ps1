# Rebuilds the precompiled gallery into ../web/js/gallery. Needs Rust, the wasm32-unknown-unknown target
# and wasm-bindgen-cli matching the wasm-bindgen version in Cargo.lock. End users do not need any of this.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
cargo build --release --target wasm32-unknown-unknown
if ($LASTEXITCODE) { exit $LASTEXITCODE }
wasm-bindgen --target web --no-typescript --out-dir ../web/js/gallery --out-name gallery target/wasm32-unknown-unknown/release/gallery.wasm
