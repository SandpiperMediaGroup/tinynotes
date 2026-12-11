//! Rich copy: puts HTML and plain text on the system clipboard together, so a note pastes into
//! OneNote, Word, Outlook or mail with its formatting and into plain-text places as Markdown.

use crate::library::{self, Res};
use std::sync::Mutex;

/// Kept open for the life of the app: on Linux, what we copied is only offered while the
/// clipboard object that copied it is alive.
static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

#[tauri::command]
pub fn copy_rich(html: String, text: String) -> Res<()> {
    let mut guard = CLIPBOARD.lock().map_err(|_| "The clipboard is busy. Try again.".to_string())?;
    if guard.is_none() { *guard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?); }
    guard.as_mut().unwrap().set_html(html, Some(text)).map_err(|e| e.to_string())
}

/// Largest image put into copied HTML; bigger ones are copied as their file name.
const MAX_IMAGE: u64 = 8 * 1024 * 1024;

/// An image embedded in a note, as a data: URI for copied HTML. None when it can't be found
/// or is too big.
#[tauri::command]
pub fn image_data(note: String, target: String) -> Res<Option<String>> {
    use base64::Engine;
    let root = library::require_root()?;
    library::check_rel(&note)?;
    let Some(path) = crate::images::resolve(&root, &note, target.trim()) else { return Ok(None) };
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(u64::MAX) > MAX_IMAGE { return Ok(None); }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Some(format!("data:{};base64,{}", mime(&path), base64::engine::general_purpose::STANDARD.encode(bytes))))
}

fn mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("avif") => "image/avif",
        _ => "image/png",
    }
}

#[cfg(test)]
mod tests {
    use super::mime;
    use std::path::Path;

    #[test]
    fn mime_follows_the_extension() {
        assert_eq!(mime(Path::new("a/b.JPG")), "image/jpeg");
        assert_eq!(mime(Path::new("x.svg")), "image/svg+xml");
        assert_eq!(mime(Path::new("Pasted image.png")), "image/png");
        assert_eq!(mime(Path::new("noext")), "image/png");
    }
}
