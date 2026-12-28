//! Images in notes: finding the file an embed points at, and saving pasted or dropped images.

use crate::library::skip_dir;
use std::fs;
use std::path::{Component, Path, PathBuf};

type Res<T> = Result<T, String>;

pub const EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

pub fn is_image(name: &str) -> bool {
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

pub fn is_audio(name: &str) -> bool {
    const AUDIO: &[&str] = &["mp3", "m4a", "wav", "ogg", "flac"];
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| AUDIO.contains(&e.to_ascii_lowercase().as_str()))
}

pub fn is_video(name: &str) -> bool {
    const VIDEO: &[&str] = &["mp4", "m4v", "mov", "webm"];
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| VIDEO.contains(&e.to_ascii_lowercase().as_str()))
}

/// Decodes %XX escapes, as Markdown links write spaces as %20.
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) { out.push(v); i += 3; continue; }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A path inside the library, or None if it would leave it.
fn inside(root: &Path, base: &Path, rel: &str) -> Option<PathBuf> {
    let mut p = base.to_path_buf();
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(x) => p.push(x),
            Component::CurDir => {}
            Component::ParentDir => { if !p.pop() { return None; } }
            _ => return None,
        }
    }
    (p.starts_with(root) && p.is_file() && really_inside(root, &p)).then_some(p)
}

/// Whether a path, with every link on the way followed, still ends up inside the library. Paths
/// are first checked by name; this catches a link (or Windows junction) that leads outside.
pub fn really_inside(root: &Path, p: &Path) -> bool {
    match (fs::canonicalize(root), fs::canonicalize(p)) {
        (Ok(r), Ok(p)) => p.starts_with(r),
        _ => false,
    }
}

/// Finds the image an embed refers to: relative to the note, then to the library, then (as
/// Obsidian does for `![[name.png]]`) any file in the library with that name.
pub fn resolve(root: &Path, note: &str, target: &str) -> Option<PathBuf> { find(root, note, target, is_image) }

/// The same for a recording's playbar.
pub fn resolve_audio(root: &Path, note: &str, target: &str) -> Option<PathBuf> { find(root, note, target, is_audio) }

/// And for a clip.
pub fn resolve_video(root: &Path, note: &str, target: &str) -> Option<PathBuf> { find(root, note, target, is_video) }

fn find(root: &Path, note: &str, target: &str, wanted: fn(&str) -> bool) -> Option<PathBuf> {
    let t = target.trim().trim_start_matches('<').trim_end_matches('>');
    let t = t.split(['#', '?']).next().unwrap_or(t);
    let t = percent_decode(t);
    if t.is_empty() || !wanted(&t) || Path::new(&t).is_absolute() { return None; }
    let note_dir = root.join(note).parent().map(Path::to_path_buf).unwrap_or_else(|| root.to_path_buf());
    if let Some(p) = inside(root, &note_dir, &t).or_else(|| inside(root, root, &t)) { return Some(p); }
    let name = Path::new(&t).file_name()?.to_string_lossy().to_lowercase();
    // Prefer the match closest to the note: same folder, then shortest path.
    let mut best: Option<PathBuf> = None;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() { if !skip_dir(&n) { stack.push(e.path()); } }
            else if ft.is_file() && n.to_lowercase() == name {
                let p = e.path();
                let better = match &best {
                    None => true,
                    Some(b) => (p.parent() == Some(&note_dir), std::cmp::Reverse(p.components().count()))
                        > (b.parent() == Some(&note_dir), std::cmp::Reverse(b.components().count())),
                };
                if better { best = Some(p); }
            }
        }
    }
    best
}

/// Saves image bytes next to the note in `attachments/` and returns the Markdown link target,
/// relative to the note, with spaces escaped.
pub fn save(root: &Path, note: &str, name: &str, bytes: &[u8]) -> Res<String> { keep(root, note, name, &mut &bytes[..]) }

/// The same for a clip's file.
pub fn save_clip(root: &Path, note: &str, name: &str, from: &Path) -> Res<String> {
    keep(root, note, name, &mut fs::File::open(from).map_err(|e| e.to_string())?)
}

fn keep(root: &Path, note: &str, name: &str, bytes: &mut dyn std::io::Read) -> Res<String> {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\\' || c == ':' || c.is_control() { '-' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    let clean = if clean.is_empty() { "image.png".to_string() } else { clean };
    if !is_image(&clean) && !is_video(&clean) { return Err(format!("{clean} isn't an image TinyNotes can show.")); }
    let note_dir = root.join(note).parent().map(Path::to_path_buf).unwrap_or_else(|| root.to_path_buf());
    let dir = note_dir.join("attachments");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !really_inside(root, &dir) { return Err("The attachments folder leads outside the notes folder, so the image wasn't saved.".into()); }
    let p = Path::new(&clean);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
    let ext = p.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "png".into());
    let mut file = format!("{stem}.{ext}");
    let mut n = 2;
    // A new file only: never write through an existing file or link of the same name.
    let mut out = loop {
        match fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&file)) {
            Ok(f) => break f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => { file = format!("{stem} {n}.{ext}"); n += 1; }
            Err(e) => return Err(e.to_string()),
        }
    };
    if let Err(e) = std::io::copy(bytes, &mut out) {
        drop(out);
        let _ = fs::remove_file(dir.join(&file)); // half a file, made just now
        return Err(e.to_string());
    }
    Ok(format!("attachments/{}", file.replace('%', "%25").replace(' ', "%20").replace('(', "%28").replace(')', "%29")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lib() -> PathBuf {
        let d = std::env::temp_dir().join(format!("tn-img-{}-{}", std::process::id(), crate::library::now_ms()));
        fs::create_dir_all(d.join("Trips/Rome")).unwrap();
        fs::create_dir_all(d.join("Assets")).unwrap();
        fs::write(d.join("Trips/Rome/Notes.md"), "x").unwrap();
        fs::write(d.join("Trips/Rome/map.png"), b"png").unwrap();
        fs::write(d.join("Assets/Cover Photo.JPG"), b"jpg").unwrap();
        fs::write(d.join("secret.txt"), b"no").unwrap();
        d
    }

    #[test]
    fn resolves_relative_root_and_by_name() {
        let root = lib();
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "map.png"), Some(root.join("Trips/Rome/map.png")));
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "Assets/Cover%20Photo.JPG"), Some(root.join("Assets/Cover Photo.JPG")));
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "cover photo.jpg"), Some(root.join("Assets/Cover Photo.JPG")));
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "<map.png>"), Some(root.join("Trips/Rome/map.png")));
    }

    #[test]
    fn never_leaves_the_library_or_serves_other_files() {
        let root = lib();
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "../../../secret.txt"), None);
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "../../../../etc/x.png"), None);
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "/etc/x.png"), None);
    }

    #[test]
    fn saves_next_to_the_note_without_overwriting() {
        let root = lib();
        assert_eq!(save(&root, "Trips/Rome/Notes.md", "Pasted image.png", b"a").unwrap(), "attachments/Pasted%20image.png");
        assert_eq!(save(&root, "Trips/Rome/Notes.md", "Pasted image.png", b"b").unwrap(), "attachments/Pasted%20image%202.png");
        assert_eq!(fs::read(root.join("Trips/Rome/attachments/Pasted image.png")).unwrap(), b"a");
        assert!(save(&root, "Trips/Rome/Notes.md", "script.sh", b"x").is_err());
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "attachments/Pasted%20image%202.png"), Some(root.join("Trips/Rome/attachments/Pasted image 2.png")));
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_library_are_refused() {
        let root = lib();
        let outside = std::env::temp_dir().join(format!("tn-img-out-{}-{}", std::process::id(), crate::library::now_ms()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("leak.png"), b"secret").unwrap();
        std::os::unix::fs::symlink(outside.join("leak.png"), root.join("Trips/Rome/leak.png")).unwrap();
        assert_eq!(resolve(&root, "Trips/Rome/Notes.md", "leak.png"), None);
        // An attachments folder that is a link to somewhere else gets no writes.
        std::os::unix::fs::symlink(&outside, root.join("Assets/attachments")).unwrap();
        fs::write(root.join("Assets/Note.md"), "x").unwrap();
        assert!(save(&root, "Assets/Note.md", "a.png", b"x").is_err());
        assert!(!outside.join("a.png").exists());
    }
}
