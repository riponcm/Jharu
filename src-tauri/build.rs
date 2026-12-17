use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn generate_embedded_locales() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let locales_dir = manifest_dir.join("../src/locales");
    println!("cargo:rerun-if-changed={}", locales_dir.display());

    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(dir) = fs::read_dir(&locales_dir) {
        for entry in dir.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Some(code) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) {
                    println!("cargo:rerun-if-changed={}", path.display());
                    let canonical = fs::canonicalize(&path).unwrap_or(path);
                    entries.push((code, canonical));
                }
            }
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut code = String::from("pub static EMBEDDED_LOCALES: &[(&str, &str)] = &[\n");
    for (lang, path) in entries {
        let escaped = path.to_string_lossy().replace('\\', "/");
        code.push_str(&format!("    ({lang:?}, include_str!({escaped:?})),\n"));
    }
    code.push_str("];\n");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let dest = Path::new(&out_dir).join("locales.rs");
    fs::write(dest, code).expect("failed to write generated locales.rs");
}

fn main() {
    generate_embedded_locales();
    tauri_build::build()
}
