fn main() {
    // The MP3 encoder's Intel code asks the processor what it can do through clang's runtime
    // library, which Rust doesn't link by itself on macOS.
    let target = |key: &str| std::env::var(format!("CARGO_CFG_TARGET_{key}")).unwrap_or_default();
    if target("OS") == "macos" && target("ARCH") == "x86_64" {
        let out = std::process::Command::new("clang").arg("--print-resource-dir").output().expect("clang from Xcode");
        println!("cargo:rustc-link-arg={}/lib/darwin/libclang_rt.osx.a", String::from_utf8_lossy(&out.stdout).trim());
    }
    tauri_build::build()
}
