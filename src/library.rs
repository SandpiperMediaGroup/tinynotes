//! The library is a folder of Markdown files the user chose: a fresh folder, a cloud-synced one,
//! or an existing Obsidian vault. Every `.md` file outside hidden folders is a note, identified by
//! its path relative to the library. TinyNotes never moves or renames a file the user didn't
//! change, and edits only the lines it has to (see `frontmatter`).
//!
//! Topics (Slab's model) are the `topics` property: a note can be in several, and `Parent/Child`
//! names a subtopic. Empty topics and colors live in `<library>/.tinynotes/topics.json`.

use crate::frontmatter::{self as fm, Prop};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

pub type Res<T> = Result<T, String>;

// ---- where things live ----

/// `~/.tinynotes`: the chosen library, the write lock and the app heartbeat. Not AppData, for the
/// same reason as TinyTasks: sandboxed agents on Windows each get their own redirected AppData.
pub fn data_dir() -> PathBuf {
    let dir = std::env::var_os("TINYNOTES_DATA_DIR").map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(std::env::temp_dir).join(".tinynotes"));
    let _ = fs::create_dir_all(&dir);
    dir
}

/// The chosen library folder, if any. `TINYNOTES_LIBRARY` overrides it (tests, agents).
pub fn root() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("TINYNOTES_LIBRARY") {
        return Some(PathBuf::from(p));
    }
    let s = fs::read_to_string(data_dir().join("library")).ok()?;
    let s = s.trim();
    (!s.is_empty()).then(|| PathBuf::from(s))
}

pub fn set_root(dir: &Path) -> Res<()> {
    if !dir.is_dir() {
        return Err(format!("{} isn't a folder.", dir.display()));
    }
    fs::write(data_dir().join("library"), dir.to_string_lossy().as_bytes()).map_err(|e| e.to_string())
}

pub fn require_root() -> Res<PathBuf> {
    let r = root().ok_or("No notes folder is chosen yet. Open TinyNotes and choose one.")?;
    if !r.is_dir() {
        return Err(format!("The notes folder {} can't be found. Is the drive or sync folder available?", r.display()));
    }
    Ok(r)
}

fn app_dir(root: &Path) -> PathBuf {
    root.join(".tinynotes")
}

/// Writers on this computer (the app and every agent's MCP server) take turns.
pub fn lock() -> Res<fs::File> {
    let p = data_dir().join("notes.lock");
    let f = fs::OpenOptions::new().create(true).truncate(false).write(true).open(&p).map_err(|e| e.to_string())?;
    f.lock().map_err(|e| format!("Couldn't lock {}: {e}", p.display()))?;
    Ok(f)
}

// ---- paths ----

/// Something moved to `.trash/`: where it is in there, and where it was.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Trashed { pub trashed: String, pub path: String }

/// A note path from the window or an agent: relative, `/`-separated, ending in `.md`, inside the
/// library, not in a hidden folder.
pub fn check_rel(rel: &str) -> Res<()> {
    let p = Path::new(rel);
    let ok = is_md(rel)
        && !rel.contains('\\')
        && p.components().all(|c| matches!(c, Component::Normal(_)))
        && !p.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'));
    if ok { Ok(()) } else { Err(format!("{rel} isn't a note path in the library.")) }
}

/// A note's file, checked against the folder on disk as well as by name: no part of the path may
/// be a symbolic link (or a Windows junction), so a link can't lead a read or a write outside the
/// library, and an existing note must be a regular file. Parts that don't exist yet are fine, so
/// new notes can be written.
fn abs(root: &Path, rel: &str) -> Res<PathBuf> {
    check_rel(rel)?;
    abs_in(root, rel)
}

/// The same for a recording.
fn abs_audio(root: &Path, rel: &str) -> Res<PathBuf> {
    let ok = crate::images::is_audio(rel) && !rel.contains('\\')
        && Path::new(rel).components().all(|c| matches!(c, Component::Normal(n) if !n.to_string_lossy().starts_with('.')));
    if !ok { return Err(format!("{rel} isn't a recording in the library.")); }
    abs_in(root, rel)
}

fn abs_in(root: &Path, rel: &str) -> Res<PathBuf> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut p = root.to_path_buf();
    for (i, part) in parts.iter().enumerate() {
        p.push(part);
        let last = i + 1 == parts.len();
        match fs::symlink_metadata(&p) {
            Ok(m) if m.file_type().is_symlink() => return Err(format!("{rel} is a link to somewhere else, so TinyNotes won't open or change it.")),
            Ok(m) if last && !m.is_file() => return Err(format!("{rel} isn't a note file.")),
            Ok(m) if !last && !m.is_dir() => return Err(format!("{rel} isn't a note path in the library.")),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(e) => return Err(format!("Couldn't open {rel}: {e}")),
        }
    }
    Ok(root.join(rel))
}

/// A short fingerprint of a note's bytes. The editor sends back the one it loaded, so a save can
/// tell whether the file changed underneath it even when its modified time didn't (FNV-1a).
pub fn revision(bytes: &[u8]) -> String {
    let h = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
    format!("{h:016x}-{}", bytes.len())
}

fn not_text(rel: &str) -> String {
    format!("{rel} isn't saved as UTF-8 text, so TinyNotes shows it read-only and won't change it.")
}

fn rel_of(root: &Path, p: &Path) -> Option<String> {
    let r = p.strip_prefix(root).ok()?;
    Some(r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
}

/// Whether a file name or path ends in `.md`, in any letter case (`Journal.MD` is a note too).
pub fn is_md(name: &str) -> bool {
    name.len() > 3 && name.get(name.len() - 3..).is_some_and(|e| e.eq_ignore_ascii_case(".md"))
}

/// A name or path without its `.md` extension, whatever its letter case.
pub fn strip_md(name: &str) -> &str {
    if is_md(name) { &name[..name.len() - 3] } else { name }
}

pub(crate) fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// Every note file with its modified time and size.
pub fn scan(root: &Path) -> Vec<(String, i64, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if !skip_dir(&name) { stack.push(e.path()); }
            } else if ft.is_file() && is_md(&name) && !name.starts_with('.') {
                let Ok(meta) = e.metadata() else { continue };
                if let Some(rel) = rel_of(root, &e.path()) {
                    // The path exactly as it is on disk: on a case-sensitive drive `Journal.MD` and
                    // `Journal.md` are different files.
                    out.push((rel, mtime(&meta), meta.len()));
                }
            }
        }
    }
    out
}

fn mtime(meta: &fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ---- notes ----

#[derive(Debug, Clone, Serialize)]
pub struct Note {
    pub path: String,
    pub title: String,
    pub preview: String,
    /// The topics written in the note.
    pub topics: Vec<String>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub starred: bool,
    /// Sticky note color from the `color` property: one of [`STICKY_COLORS`], or empty for the theme's.
    pub color: String,
    pub agent: String,
    /// A recording's timecoded transcript, by its `transcript` property: left out of All Notes.
    pub transcript: bool,
    pub modified: i64,
    /// `[[wikilink]]` targets.
    #[serde(skip)]
    pub links: Vec<String>,
    /// Markdown link destinations to `.md` files, as written (relative to this note's folder).
    #[serde(skip)]
    pub md_links: Vec<String>,
    #[serde(skip)]
    pub body: String,
    /// Title, aliases, tags and body, lowercased, for search.
    #[serde(skip)]
    pub haystack: String,
}

pub fn stem(rel: &str) -> &str {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    strip_md(name)
}

fn folder(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

/// `#tags` in body text: a `#` at a word start followed by letters, digits, `_`, `-` or `/`, not all digits.
pub fn body_tags(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_code = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") { in_code = !in_code; continue; }
        if in_code || line.starts_with("    ") { continue; }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        let mut tick = false;
        while i < chars.len() {
            let c = chars[i];
            if c == '`' { tick = !tick; }
            if c == '#' && !tick && (i == 0 || chars[i - 1].is_whitespace() || chars[i - 1] == '(') {
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_alphanumeric() || "_-/".contains(chars[j])) { j += 1; }
                let tag: String = chars[i + 1..j].iter().collect();
                if !tag.is_empty() && !tag.chars().all(|c| c.is_ascii_digit()) {
                    out.push(tag.to_lowercase());
                }
                i = j;
                continue;
            }
            i += 1;
        }
    }
    out
}

/// The first line of text, without Markdown decoration.
pub fn preview(body: &str, title: &str) -> String {
    let mut in_code = false;
    for line in body.lines() {
        let t = line.trim();
        if t.starts_with("```") { in_code = !in_code; continue; }
        if in_code || t.is_empty() || t == "---" || t.starts_with("<!--") || t.starts_with('|') { continue; }
        let t = t.trim_start_matches(['#', '>', ' ']).trim_start_matches("- [ ] ").trim_start_matches("- [x] ")
            .trim_start_matches("- ").trim_start_matches("* ");
        if t.eq_ignore_ascii_case(title) { continue; }
        let plain = crate::links::plain(t);
        if plain.trim().is_empty() { continue; }
        return plain.chars().take(200).collect();
    }
    String::new()
}

/// What a save reports back to the editor.
#[derive(Debug, Clone)]
pub struct Saved {
    pub notice: Option<String>,
    pub revision: String,
    pub modified: i64,
    /// The text now in the file when it isn't the text sent (changes made elsewhere were merged
    /// in, or the file already had them), so the window can show it.
    pub text: Option<String>,
    /// The same lines changed here and elsewhere: nothing was written.
    pub conflict: Option<Conflict>,
}

/// A save that clashed with a change made elsewhere. The file keeps the other version; both are
/// kept in `.tinynotes/conflicts/<id>.json` until the person picks one.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Conflict {
    pub id: String,
    pub theirs: String,
    pub revision: String,
}

pub fn parse(rel: &str, text: &str, modified: i64) -> Note {
    let sp = fm::split(text);
    let props = sp.block.map(fm::props).unwrap_or_default();
    let title = fm::get(&props, "title").map(|p| p.text.trim().to_string()).filter(|t| !t.is_empty())
        .unwrap_or_else(|| stem(rel).to_string());
    let mut tags: Vec<String> = fm::list(&props, "tags").into_iter().map(|t| t.trim_start_matches('#').to_lowercase()).collect();
    for t in body_tags(sp.body) { if !tags.contains(&t) { tags.push(t); } }
    let aliases = fm::list(&props, "aliases");
    let topics = clean_topics(&fm::list(&props, "topics"));
    let starred = fm::get(&props, "starred").is_some_and(|p| p.text.eq_ignore_ascii_case("true"));
    let agent = fm::get(&props, "agent").map(|p| p.text.clone()).unwrap_or_default();
    let color = fm::get(&props, "color").map(|p| p.text.trim().to_lowercase()).filter(|c| STICKY_COLORS.contains(&c.as_str())).unwrap_or_default();
    let mut haystack = String::with_capacity(text.len() + 64);
    haystack.push_str(&crate::search::fold(&title));
    haystack.push('\n');
    for a in &aliases { haystack.push_str(&crate::search::fold(a)); haystack.push('\n'); }
    for t in &tags { haystack.push('#'); haystack.push_str(&crate::search::fold(t)); haystack.push(' '); }
    haystack.push('\n');
    haystack.push_str(&crate::search::fold(sp.body));
    Note {
        path: rel.to_string(),
        preview: preview(sp.body, &title),
        title,
        topics,
        tags,
        aliases,
        starred,
        color,
        agent,
        transcript: crate::transcripts::is_transcript(&props),
        modified,
        links: crate::links::extract(sp.body),
        md_links: crate::links::extract_md(sp.body),
        body: sp.body.to_string(),
        haystack,
    }
}

/// Sticky note colors a note can have in its `color` property. Any other value keeps the theme's.
pub const STICKY_COLORS: [&str; 6] = ["yellow", "green", "pink", "purple", "blue", "gray"];

// ---- topics ----

/// Trims each `/` segment, drops empties, and removes case-insensitive duplicates.
pub fn clean_topic(name: &str) -> Option<String> {
    let parts: Vec<&str> = name.split('/').map(str::trim).filter(|s| !s.is_empty()).collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

pub fn clean_topics(names: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    names.iter().filter_map(|n| clean_topic(n)).filter(|n| seen.insert(n.to_lowercase())).collect()
}

pub fn valid_topic(name: &str) -> Res<String> {
    let n = clean_topic(name).ok_or("A topic needs a name.")?;
    if n.contains(['[', ']', ',', '\n', '\r', '#']) || n.split('/').any(|s| s.chars().count() > 80) {
        return Err("Topic names can't contain [ ] , or #, and each part is at most 80 characters.".into());
    }
    Ok(n)
}

/// The topic and all its ancestors: `A/B/C` → `A`, `A/B`, `A/B/C`.
fn with_ancestors(name: &str) -> Vec<String> {
    let parts: Vec<&str> = name.split('/').collect();
    (1..=parts.len()).map(|i| parts[..i].join("/")).collect()
}

fn under(topic: &str, name: &str) -> bool {
    let (t, n) = (topic.to_lowercase(), name.to_lowercase());
    t == n || t.starts_with(&format!("{n}/"))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SavedTopic {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// A symbol from the app's icon set (the same set TinyTasks uses for lists).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct TopicsFile {
    #[serde(default)]
    topics: Vec<SavedTopic>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Topic {
    pub name: String,
    pub label: String,
    pub parent: Option<String>,
    pub color: String,
    pub icon: Option<String>,
    pub count: usize,
}

const COLORS: &[&str] = &["#9a6510", "#a2452f", "#6a56a3", "#246d93", "#3f6b4b", "#8a5a2b", "#2f6f6a", "#93466e", "#5b6b2f"];

fn color_for(name: &str) -> String {
    let h = name.to_lowercase().bytes().fold(7u32, |h, b| h.wrapping_mul(31).wrapping_add(b as u32));
    COLORS[(h as usize) % COLORS.len()].to_string()
}

// ---- organize mode ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Organize {
    Agent,
    Folders,
    Flat,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct LibraryFile {
    #[serde(default)]
    organize: Option<Organize>,
}

/// Reads one of the library's own settings files. A file that isn't there yet reads as the
/// defaults; one that can't be read or parsed (half synced, damaged, locked) is an error, so
/// nothing replaces it with defaults and loses what it held.
fn read_json<T: for<'de> Deserialize<'de> + Default>(p: &Path) -> Res<T> {
    match fs::read_to_string(p) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!(
            "{} can't be read ({e}), so TinyNotes won't change it. Fix or remove that file, then try again.", p.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("Couldn't read {}: {e}", p.display())),
    }
}

/// Replaces a settings file, keeping the version it replaces as `<name>.bak` beside it.
fn write_json<T: Serialize>(p: &Path, v: &T) -> Res<()> {
    if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    if let Ok(old) = fs::read(p) {
        let mut bak = p.as_os_str().to_owned();
        bak.push(".bak");
        let _ = atomic_write_with(Path::new(&bak), &old, 0o666);
    }
    atomic_write(p, &text)
}

pub fn organize(root: &Path) -> Res<Option<Organize>> {
    Ok(read_json::<LibraryFile>(&app_dir(root).join("library.json"))?.organize)
}

pub fn set_organize(root: &Path, mode: Organize) -> Res<()> {
    let p = app_dir(root).join("library.json");
    let _l = lock()?;
    let mut f: LibraryFile = read_json(&p)?;
    f.organize = Some(mode);
    write_json(&p, &f)
}

pub fn agent_prompt(root: &Path) -> String {
    format!(
        "Organize my notes in {} for TinyNotes. Suggest 5 to 12 topics, with subtopics where they help (write a subtopic as Parent/Child), and show me the plan first. Then add topics: [...] to each file's front matter properties. A note can have more than one topic. Keep every other property and all note text as it is. Don't move or rename files.",
        root.display()
    )
}

// ---- the library in memory ----

pub struct Library {
    pub root: PathBuf,
    pub notes: Vec<Note>,
    pub organize: Option<Organize>,
    saved_topics: Vec<SavedTopic>,
    stamps: HashMap<String, (i64, u64)>,
    /// Changes to other notes that a write's refresh took in: the watcher still announces them,
    /// so a window showing one of those notes isn't left stale.
    unreported: Changes,
}

/// What a refresh found: the notes whose files changed or went away, and whether the library's
/// own settings (organize mode, saved topics) changed.
#[derive(Debug, Default, Clone)]
pub struct Changes {
    pub paths: Vec<String>,
    pub settings: bool,
    /// Notes whose files were renamed or moved outside TinyNotes, old path then new path. Both
    /// are in `paths` too.
    pub renamed: Vec<(String, String)>,
}

impl Changes {
    pub fn any(&self) -> bool { self.settings || !self.paths.is_empty() }
}

/// The slow half of a refresh, done without holding the shared library: walks the folder and
/// reads the files whose time or size differ from `stamps`. `Library::apply` then takes it in.
pub struct Scanned {
    root: PathBuf,
    found: Vec<(String, i64, u64)>,
    parsed: HashMap<String, Note>,
    organize: Res<Option<Organize>>,
    topics: Res<Vec<SavedTopic>>,
}

pub fn scan_changes(root: &Path, stamps: &HashMap<String, (i64, u64)>) -> Scanned {
    let found = scan(root);
    let parsed = found.iter()
        .filter(|(rel, m, len)| stamps.get(rel) != Some(&(*m, *len)))
        .map(|(rel, m, _)| (rel.clone(), read_note_file(root, rel, *m)))
        .collect();
    Scanned {
        root: root.to_path_buf(),
        found,
        parsed,
        organize: organize(root),
        topics: read_json::<TopicsFile>(&app_dir(root).join("topics.json")).map(|f| f.topics),
    }
}

fn read_note_file(root: &Path, rel: &str, modified: i64) -> Note {
    let text = fs::read(root.join(rel)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    parse(rel, &text, modified)
}

impl Library {
    pub fn load(root: &Path) -> Library {
        let mut lib = Library { root: root.to_path_buf(), notes: Vec::new(), organize: None, saved_topics: Vec::new(), stamps: HashMap::new(), unreported: Changes::default() };
        lib.refresh();
        lib
    }

    /// Each note file's modified time and size as last read, for `scan_changes`.
    pub fn stamps(&self) -> HashMap<String, (i64, u64)> {
        self.stamps.clone()
    }

    /// Re-reads only files whose time or size moved. Returns whether anything changed.
    pub fn refresh(&mut self) -> bool {
        self.refresh_changes().any()
    }

    pub fn refresh_changes(&mut self) -> Changes {
        let scanned = scan_changes(&self.root, &self.stamps);
        self.apply(scanned)
    }

    /// Takes in a scan made with `scan_changes`. A file that changed again after that scan read
    /// it is picked up by the next one.
    pub fn apply(&mut self, scanned: Scanned) -> Changes {
        let mut changes = Changes::default();
        if scanned.root != self.root { return changes; }
        let Scanned { found, mut parsed, organize, topics, .. } = scanned;
        let mut by_path: HashMap<String, Note> = self.notes.drain(..).map(|n| (n.path.clone(), n)).collect();
        let mut stamps = HashMap::with_capacity(found.len());
        let mut notes = Vec::with_capacity(found.len());
        for (rel, m, len) in found {
            let keep = self.stamps.get(&rel) == Some(&(m, len));
            let note = match (keep, by_path.remove(&rel)) {
                (true, Some(n)) => n,
                _ => {
                    changes.paths.push(rel.clone());
                    parsed.remove(&rel).unwrap_or_else(|| read_note_file(&self.root, &rel, m))
                }
            };
            stamps.insert(rel, (m, len));
            notes.push(note);
        }
        changes.renamed = self.moved(&by_path, &notes, &stamps);
        changes.paths.extend(by_path.into_keys());
        notes.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
        self.notes = notes;
        self.stamps = stamps;
        // A settings file that can't be read right now keeps what was last read from it.
        let organize = organize.unwrap_or(self.organize);
        let saved = topics.unwrap_or_else(|_| self.saved_topics.clone());
        if organize != self.organize || saved.len() != self.saved_topics.len() || saved.iter().zip(&self.saved_topics).any(|(a, b)| a.name != b.name || a.color != b.color || a.icon != b.icon) {
            changes.settings = true;
        }
        self.organize = organize;
        self.saved_topics = saved;
        changes
    }

    /// Pairs each note that went away with the new file that has its text, size and modified time:
    /// that's the same note under another name. Two files that fit equally well are left alone.
    /// Call before `self.stamps` moves on.
    fn moved(&self, gone: &HashMap<String, Note>, notes: &[Note], stamps: &HashMap<String, (i64, u64)>) -> Vec<(String, String)> {
        if gone.is_empty() { return Vec::new(); }
        let new: Vec<&Note> = notes.iter().filter(|n| !self.stamps.contains_key(&n.path)).collect();
        let fits = |old: &Note, n: &Note| self.stamps.get(&old.path) == stamps.get(&n.path) && old.body == n.body;
        gone.values().filter_map(|old| {
            let mut found = new.iter().filter(|n| fits(old, n));
            let (Some(n), None) = (found.next(), found.next()) else { return None };
            if gone.values().filter(|o| fits(o, n)).count() > 1 { return None; }
            // The scan can be older than a rename TinyNotes made itself, so check the folder now.
            (!self.root.join(&old.path).exists() && self.root.join(&n.path).exists()).then(|| (old.path.clone(), n.path.clone()))
        }).collect()
    }

    pub fn get(&self, rel: &str) -> Option<&Note> {
        self.notes.iter().find(|n| n.path == rel)
    }

    /// A note's topics as shown: its own, plus its folder in "Use my folders" mode.
    pub fn effective_topics(&self, n: &Note) -> Vec<String> {
        let mut t = n.topics.clone();
        if self.organize == Some(Organize::Folders) && !n.transcript {
            let f = folder(&n.path);
            if !f.is_empty() && !t.iter().any(|x| x.eq_ignore_ascii_case(f)) {
                t.push(f.to_string());
            }
        }
        t
    }

    /// The topic tree: every topic named anywhere, plus its ancestors, with counts that include
    /// subtopics (each note once).
    pub fn topics(&self) -> Vec<Topic> {
        let mut names: BTreeMap<String, String> = BTreeMap::new(); // lowercase -> display
        let add = |n: &str, names: &mut BTreeMap<String, String>| {
            for a in with_ancestors(n) { names.entry(a.to_lowercase()).or_insert(a); }
        };
        for s in &self.saved_topics { if let Some(n) = clean_topic(&s.name) { add(&n, &mut names); } }
        let effective: Vec<Vec<String>> = self.notes.iter().map(|n| self.effective_topics(n)).collect();
        for ts in &effective { for t in ts { add(t, &mut names); } }
        // Count each note once per topic, across its own and its subtopics.
        let mut counts: HashMap<String, usize> = HashMap::new();
        for ts in &effective {
            let mut mine: HashSet<String> = HashSet::new();
            for t in ts { for a in with_ancestors(t) { mine.insert(a.to_lowercase()); } }
            for k in mine { *counts.entry(k).or_default() += 1; }
        }
        let mut out: Vec<Topic> = names.into_iter().map(|(key, name)| {
            let parent = name.rsplit_once('/').map(|(p, _)| p.to_string());
            let label = name.rsplit('/').next().unwrap_or(&name).to_string();
            let saved = self.saved_topics.iter().find(|s| s.name.eq_ignore_ascii_case(&name));
            let color = saved.and_then(|s| s.color.clone())
                .unwrap_or_else(|| color_for(name.split('/').next().unwrap_or(&name)));
            let icon = saved.and_then(|s| s.icon.clone());
            Topic { count: counts.get(&key).copied().unwrap_or(0), name, label, parent, color, icon }
        }).collect();
        // Display parents with the same spelling as the parent entry.
        let display: HashMap<String, String> = out.iter().map(|t| (t.name.to_lowercase(), t.name.clone())).collect();
        for t in &mut out {
            if let Some(p) = &t.parent { if let Some(d) = display.get(&p.to_lowercase()) { t.parent = Some(d.clone()); } }
        }
        out.sort_by(|a, b| a.name.to_lowercase().split('/').cmp(b.name.to_lowercase().split('/')));
        out
    }

    pub fn in_topic(&self, n: &Note, topic: &str) -> bool {
        self.effective_topics(n).iter().any(|t| under(t, topic))
    }

    // ---- writes (each takes the lock, writes, and refreshes) ----

    fn read_bytes(&self, rel: &str) -> Res<Vec<u8>> {
        let p = abs(&self.root, rel)?;
        fs::read(&p).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("The note {rel} is gone."),
            _ => format!("Couldn't read {rel}: {e}"),
        })
    }

    /// A note's text for editing. Files that aren't valid UTF-8 are refused, so no edit can turn
    /// their bytes into replacement characters.
    fn read_file(&self, rel: &str) -> Res<String> {
        String::from_utf8(self.read_bytes(rel)?).map_err(|_| not_text(rel))
    }

    /// A note's text for showing, its revision, and whether it can be edited (false when it isn't
    /// valid UTF-8 and was decoded lossily).
    pub fn read_for_display(&self, rel: &str) -> Res<(String, String, bool)> {
        let bytes = self.read_bytes(rel)?;
        let rev = revision(&bytes);
        Ok(match String::from_utf8(bytes) {
            Ok(text) => (text, rev, true),
            Err(e) => (String::from_utf8_lossy(e.as_bytes()).into_owned(), rev, false),
        })
    }

    /// Reads a note, applies `f` to its text and writes the result once, all while holding the
    /// write lock, so no other writer can slip in between the read and the write. Nothing is
    /// written when `f` fails or changes nothing.
    pub fn transact(&mut self, rel: &str, f: impl FnOnce(&str) -> Res<String>) -> Res<()> {
        let _l = lock()?;
        let text = self.read_file(rel)?;
        let new = f(&text)?;
        if new != text { self.write_file(rel, &new)?; }
        Ok(())
    }

    fn write_file(&mut self, rel: &str, text: &str) -> Res<()> {
        let p = abs(&self.root, rel)?;
        if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        atomic_write(&p, text)?;
        self.note_written(rel);
        Ok(())
    }

    /// After a write: takes the change in, and keeps any other change the scan found for the
    /// watcher to announce.
    fn note_written(&mut self, rel: &str) {
        let c = self.refresh_changes();
        for p in c.paths { if p != rel && !self.unreported.paths.contains(&p) { self.unreported.paths.push(p); } }
        self.unreported.settings |= c.settings;
        self.unreported.renamed.extend(c.renamed);
    }

    /// What writes took in without announcing (see `note_written`).
    pub fn take_unreported(&mut self) -> Changes {
        std::mem::take(&mut self.unreported)
    }

    fn edit_props(&mut self, rel: &str, edits: &[(&str, Option<String>)]) -> Res<()> {
        self.transact(rel, |text| {
            let mut text = text.to_string();
            for (k, v) in edits { text = fm::set(&text, k, v.as_deref()); }
            Ok(text)
        })
    }

    pub fn modified_of(&self, rel: &str) -> i64 {
        self.get(rel).map(|n| n.modified).unwrap_or(0)
    }

    /// A unique note path for a title, in `dir` ("" = library root).
    pub fn path_for(&self, dir: &str, title: &str) -> String {
        let mut base: String = title.trim().chars().map(|c| if "/\\:*?\"<>|#^[]".contains(c) || c.is_control() { '-' } else { c }).collect();
        base = base.trim_start_matches('.').trim().chars().take(120).collect();
        if base.is_empty() { base = "Untitled".into(); }
        let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
        let exists = |rel: &str| self.root.join(rel).exists() || self.notes.iter().any(|n| n.path.eq_ignore_ascii_case(rel));
        let mut rel = format!("{prefix}{base}.md");
        let mut i = 2;
        while exists(&rel) { rel = format!("{prefix}{base} {i}.md"); i += 1; }
        rel
    }

    pub fn find_by_title(&self, title: &str) -> Option<&Note> {
        self.notes.iter().find(|n| n.title.eq_ignore_ascii_case(title.trim()))
    }

    pub fn create(&mut self, title: &str, body: &str, topics: &[String], agent: Option<&str>) -> Res<String> {
        let title = title.trim();
        let title = if title.is_empty() { "Untitled" } else { title };
        let _l = lock()?;
        let rel = self.path_for("", title);
        let mut text = String::new();
        let topics = clean_topics(topics);
        let mut edits: Vec<(&str, Option<String>)> = Vec::new();
        if stem(&rel) != title { edits.push(("title", Some(fm::scalar(title)))); }
        if !topics.is_empty() { edits.push(("topics", Some(fm::list_value(&topics)))); }
        if let Some(a) = agent.filter(|a| !a.is_empty()) { edits.push(("agent", Some(fm::scalar(a)))); }
        text.push_str(body);
        if !text.is_empty() && !text.ends_with('\n') { text.push('\n'); }
        for (k, v) in &edits { text = fm::set(&text, k, v.as_deref()); }
        self.write_file(&rel, &text)?;
        Ok(rel)
    }

    /// Writes a note TinyNotes makes itself at a path of its choosing, in a folder it may have to make.
    pub fn write_new(&mut self, rel: &str, text: &str) -> Res<()> {
        let _l = lock()?;
        if let Some(d) = abs(&self.root, rel)?.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        self.write_file(rel, text)
    }

    /// Saves the full text of a note from the editor. `expected` is the revision the editor loaded
    /// (see `revision`). If the file changed on disk since then, its bytes are kept as they were in
    /// `.tinynotes/conflicts/` and the user's text wins. If it disappeared, the user's text is
    /// written back. A file that can't be read, or isn't UTF-8 text, is left alone and the save
    /// fails, so the editor keeps the text.
    /// The one way a window's edits reach a note's file. `expected` is the revision the text
    /// was based on and `base` that text itself. Under the lock the file is read again: if it's
    /// still that version, the text is written; if it changed meanwhile (another window, an
    /// agent, a sync client), the two sets of changes are merged line by line, and only when they
    /// touch the same lines is nothing written: the clash is returned and recorded instead, so no
    /// edit is ever written over unseen.
    pub fn save(&mut self, rel: &str, raw: &str, expected: Option<&str>, base: Option<&str>, agent: Option<&str>) -> Res<Saved> {
        let _l = lock()?;
        let p = abs(&self.root, rel)?;
        let mut raw = raw.to_string();
        if let Some(a) = agent.filter(|a| !a.is_empty()) { raw = fm::set(&raw, "agent", Some(&fm::scalar(a))); }
        // A sync client can replace the file between deciding and renaming; then decide again.
        for _ in 0..5 {
            let mut notice = None;
            let current = match fs::read(&p) {
                Ok(b) => Some(b),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(format!("Couldn't check {rel} before saving: {e}")),
            };
            let text = match &current {
                None => {
                    if expected.is_some() {
                        notice = Some("This note was moved or deleted somewhere else, so TinyNotes saved your version again.".to_string());
                    }
                    raw.clone()
                }
                Some(bytes) => {
                    let Ok(cur) = std::str::from_utf8(bytes) else { return Err(not_text(rel)); };
                    let fresh = expected.is_none_or(|exp| exp == revision(bytes));
                    if cur == raw || (!fresh && base == Some(raw.as_str())) {
                        // Nothing of ours to add: already there, or only the other side changed.
                        return Ok(Saved { notice: None, revision: revision(bytes), modified: self.modified_of(rel),
                            text: (cur != raw).then(|| cur.to_string()), conflict: None });
                    }
                    if fresh { raw.clone() } else {
                        match base.and_then(|b| crate::merge::merge3(b, &raw, cur)) {
                            Some(merged) => merged,
                            None => {
                                let id = self.keep_conflict(rel, base.unwrap_or(""), &raw, cur)?;
                                return Ok(Saved { notice: None, revision: revision(bytes), modified: self.modified_of(rel), text: None,
                                    conflict: Some(Conflict { id, theirs: cur.to_string(), revision: revision(bytes) }) });
                            }
                        }
                    }
                }
            };
            if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
            let expect = match &current { Some(b) => Expect::Bytes(b), None => Expect::Missing };
            if !atomic_replace(&p, text.as_bytes(), 0o666, Some(expect))? { continue; }
            self.note_written(rel);
            return Ok(Saved { notice, revision: revision(text.as_bytes()), modified: self.modified_of(rel),
                text: (text != raw).then_some(text), conflict: None });
        }
        Err(format!("{rel} keeps changing on disk (a sync client may be busy). Your text is still here; it'll be saved on the next try."))
    }

    /// Keeps both sides of a clash under `.tinynotes/conflicts/`, with a name no other save
    /// (on this computer or another) can take. Returns its id.
    fn keep_conflict(&self, rel: &str, base: &str, mine: &str, theirs: &str) -> Res<String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = app_dir(&self.root).join("conflicts");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let stamp = now_ms();
        let nonce = revision(format!("{}-{}-{stamp}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed), rel).as_bytes());
        let id = format!("{} {stamp} {}", stem(rel), &nonce[..8]);
        let record = serde_json::json!({ "path": rel, "at": stamp, "base": base, "mine": mine, "theirs": theirs });
        atomic_write(&dir.join(format!("{id}.json")), &serde_json::to_string_pretty(&record).unwrap_or_default())
            .map_err(|e| format!("Couldn't keep both versions of {rel}: {e}"))?;
        Ok(id)
    }

    /// Retitles a note. If the file name was the title and nothing links to it, the file follows
    /// the new title (same folder); otherwise the `title` property is written. Returns the path.
    pub fn set_title(&mut self, rel: &str, new_title: &str) -> Res<String> {
        let new_title = new_title.trim();
        if new_title.is_empty() { return Err("A note needs a title.".into()); }
        let note = self.get(rel).ok_or("That note is gone.")?.clone();
        if note.title == new_title { return Ok(rel.to_string()); }
        let linked = !crate::links::backlinks(self, rel).is_empty();
        let _l = lock()?;
        let text = self.read_file(rel)?;
        let text = retitle_heading(&text, &note.title, new_title);
        let props = fm::split(&text).block.map(fm::props).unwrap_or_default();
        let has_title_prop = fm::get(&props, "title").is_some();
        // A second new note is "Untitled 2.md" with `title: Untitled`: that property is ours, there
        // only because the plain name was taken, so its first real title still names the file.
        let numbered = note.title == "Untitled" && stem(rel).strip_prefix("Untitled ").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let renamable = !linked && (numbered || (!has_title_prop && stem(rel) == note.title));
        if renamable {
            let new_rel = self.path_for(folder(rel), new_title);
            if stem(&new_rel) == new_title {
                let to = abs(&self.root, &new_rel)?;
                let text = if numbered { fm::set(&text, "title", None) } else { text };
                atomic_write(&to, &text)?;
                fs::remove_file(abs(&self.root, rel)?).map_err(|e| e.to_string())?;
                self.refresh();
                return Ok(new_rel);
            }
        }
        let text = title_prop(&text, rel, new_title);
        self.write_file(rel, &text)?;
        Ok(rel.to_string())
    }

    pub fn set_topics(&mut self, rel: &str, topics: &[String], agent: Option<&str>) -> Res<()> {
        let mut clean = Vec::new();
        for t in topics { clean.push(valid_topic(t)?); }
        let clean = clean_topics(&clean);
        let mut edits = vec![("topics", (!clean.is_empty()).then(|| fm::list_value(&clean)))];
        if let Some(a) = agent.filter(|a| !a.is_empty()) { edits.push(("agent", Some(fm::scalar(a)))); }
        self.edit_props(rel, &edits)
    }

    /// Stars or unstars a note. An agent that does it is recorded, as for any other change it makes.
    pub fn set_starred(&mut self, rel: &str, starred: bool, agent: Option<&str>) -> Res<()> {
        let mut edits = vec![("starred", starred.then(|| "true".to_string()))];
        if let Some(a) = agent.filter(|a| !a.is_empty()) { edits.push(("agent", Some(fm::scalar(a)))); }
        self.transact(rel, |text| {
            let mut new = text.to_string();
            for (k, v) in &edits { new = fm::set(&new, k, v.as_deref()); }
            // Starring something already starred changes nothing, so it isn't the agent's change.
            Ok(if fm::set(text, "starred", edits[0].1.as_deref()) == text { text.to_string() } else { new })
        })
    }

    /// Sets the `color` property, or removes it for the theme's color.
    pub fn set_color(&mut self, rel: &str, color: Option<&str>) -> Res<()> {
        let color = color.map(|c| c.trim().to_lowercase()).filter(|c| !c.is_empty());
        if let Some(c) = &color { if !STICKY_COLORS.contains(&c.as_str()) { return Err(format!("Color must be one of {}.", STICKY_COLORS.join(", "))); } }
        self.edit_props(rel, &[("color", color)])
    }

    /// Moves a note to `<library>/.trash/`, the way Obsidian does. Returns where it went in there,
    /// for `untrash`.
    pub fn trash(&mut self, rel: &str) -> Res<String> {
        let _l = lock()?;
        let from = abs(&self.root, rel)?;
        if !from.exists() { return Err("That note is gone.".into()); }
        let mut to = self.root.join(".trash").join(rel);
        let mut i = 2;
        while to.exists() {
            to = self.root.join(".trash").join(format!("{} {i}.md", strip_md(rel)));
            i += 1;
        }
        if let Some(d) = to.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        fs::rename(&from, &to).map_err(|e| e.to_string())?;
        self.refresh();
        Ok(rel_of(&self.root.join(".trash"), &to).unwrap_or_else(|| rel.to_string()))
    }

    /// Puts a note `trash` moved back at `rel`, or beside it when that path has been taken since.
    /// Returns the note's path.
    pub fn untrash(&mut self, trashed: &str, rel: &str) -> Res<String> {
        let _l = lock()?;
        let from = abs(&self.root.join(".trash"), trashed)?;
        if !from.exists() { return Err("That note isn't in the trash any more.".into()); }
        let mut to = abs(&self.root, rel)?;
        let mut back = rel.to_string();
        if to.exists() {
            back = self.path_for(folder(rel), stem(rel));
            to = abs(&self.root, &back)?;
        }
        if let Some(d) = to.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        fs::rename(&from, &to).map_err(|e| e.to_string())?;
        self.refresh();
        Ok(back)
    }

    /// Moves a recording and its transcript to `.trash/`, and says where they went in there, for
    /// `untrash_recording`. While any note still has the recording or links to the transcript, both stay.
    pub fn trash_recording(&mut self, file: &str) -> Res<Vec<Trashed>> {
        self.refresh();
        let from = abs_audio(&self.root, file)?;
        let name = crate::transcripts::name_for(file);
        let own = self.notes.iter().find(|n| n.transcript && stem(&n.path) == name).map(|n| n.path.clone());
        let link = format!("[[{name}").to_lowercase();
        if self.notes.iter().any(|n| Some(&n.path) != own.as_ref() && (crate::transcripts::has_recording(&n.body, file) || n.body.to_lowercase().contains(&link))) { return Ok(vec![]); }
        let mut out = Vec::new();
        if from.exists() {
            let _l = lock()?;
            let (at, ext) = file.rsplit_once('.').unwrap_or((file, ""));
            let bin = self.root.join(".trash");
            let to = (1..).map(|i| if i == 1 { file.to_string() } else { format!("{at} {i}.{ext}") }).find(|p| !bin.join(p).exists()).unwrap_or_default();
            if let Some(d) = bin.join(&to).parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
            fs::rename(&from, bin.join(&to)).map_err(|e| format!("The recording couldn't be moved to the trash: {e}"))?;
            out.push(Trashed { trashed: to, path: file.to_string() });
        }
        if let Some(path) = own { out.push(Trashed { trashed: self.trash(&path)?, path }); }
        Ok(out)
    }

    /// Puts back what `trash_recording` moved. Nothing that has taken a place since is replaced.
    pub fn untrash_recording(&mut self, items: &[Trashed]) -> Res<()> {
        for t in items {
            if is_md(&t.path) { self.untrash(&t.trashed, &t.path)?; continue; }
            let _l = lock()?;
            let (from, to) = (abs_audio(&self.root.join(".trash"), &t.trashed)?, abs_audio(&self.root, &t.path)?);
            if !from.exists() { return Err("That recording isn't in the trash any more.".into()); }
            if to.exists() { return Err("Another recording has that name now, so this one stays in the trash.".into()); }
            if let Some(d) = to.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
            fs::rename(&from, &to).map_err(|e| e.to_string())?;
        }
        self.refresh();
        Ok(())
    }

    /// Removes a new note that was left without a title or text. Only a note that is still as
    /// `create` made it, and still at `expected`, goes; anything else stays. True when it's gone.
    pub fn discard_empty(&mut self, rel: &str, expected: &str) -> Res<bool> {
        let _l = lock()?;
        let bytes = self.read_bytes(rel)?;
        let Ok(text) = std::str::from_utf8(&bytes) else { return Ok(false) };
        let sp = fm::split(text);
        let ours = sp.block.map(fm::props).unwrap_or_default().iter()
            .all(|p| p.key == "topics" || (p.key == "title" && p.text == "Untitled"));
        let untitled = stem(rel).strip_prefix("Untitled").is_some_and(|n| n.trim().bytes().all(|b| b.is_ascii_digit()));
        if revision(&bytes) != expected || !sp.body.trim().is_empty() || !ours || !untitled { return Ok(false); }
        fs::remove_file(abs(&self.root, rel)?).map_err(|e| e.to_string())?;
        self.refresh();
        Ok(true)
    }

    /// `topics.json` as it is now. Call with the write lock held, then change and save it.
    fn read_topics(&self) -> Res<Vec<SavedTopic>> {
        Ok(read_json::<TopicsFile>(&app_dir(&self.root).join("topics.json"))?.topics)
    }

    fn save_topics(&mut self, topics: Vec<SavedTopic>) -> Res<()> {
        write_json(&app_dir(&self.root).join("topics.json"), &TopicsFile { topics })?;
        self.refresh();
        Ok(())
    }

    pub fn create_topic(&mut self, name: &str) -> Res<String> {
        let name = valid_topic(name)?;
        let _l = lock()?;
        let mut saved = self.read_topics()?;
        if !saved.iter().any(|s| s.name.eq_ignore_ascii_case(&name)) {
            saved.push(SavedTopic { name: name.clone(), ..Default::default() });
        }
        self.save_topics(saved)?;
        Ok(name)
    }

    /// Sets or clears a topic's icon in `topics.json`. Notes don't change.
    pub fn set_topic_icon(&mut self, name: &str, icon: Option<&str>) -> Res<()> {
        let name = clean_topic(name).ok_or("Which topic?")?;
        let icon = icon.map(str::trim).filter(|i| !i.is_empty());
        if let Some(i) = icon {
            if i.len() > 40 || !i.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { return Err("That isn't an icon.".into()); }
        }
        let _l = lock()?;
        let mut saved = self.read_topics()?;
        match saved.iter_mut().find(|s| s.name.eq_ignore_ascii_case(&name)) {
            Some(s) => s.icon = icon.map(String::from),
            None => saved.push(SavedTopic { name, icon: icon.map(String::from), ..Default::default() }),
        }
        self.save_topics(saved)
    }

    /// Renames a topic and its subtopics in every note that has them and in `topics.json`.
    pub fn rename_topic(&mut self, name: &str, new_name: &str) -> Res<()> {
        let new_name = valid_topic(new_name)?;
        let name = clean_topic(name).ok_or("Which topic?")?;
        // Replace whole `/` segments: a differently cased spelling can have another byte length.
        let depth = name.split('/').count();
        let map = |t: &str| -> String {
            if !under(t, &name) { return t.to_string(); }
            std::iter::once(new_name.as_str()).chain(t.split('/').skip(depth)).collect::<Vec<_>>().join("/")
        };
        let _l = lock()?;
        let saved = self.read_topics()?;
        self.rewrite_topics(&name, |ts| ts.iter().map(|t| map(t)).collect())?;
        let saved = saved.iter().map(|s| SavedTopic { name: map(&s.name), ..s.clone() }).collect();
        self.save_topics(saved)
    }

    /// Removes a topic and its subtopics from every note and from `topics.json`. Notes stay.
    pub fn remove_topic(&mut self, name: &str) -> Res<()> {
        let name = clean_topic(name).ok_or("Which topic?")?;
        let _l = lock()?;
        let saved = self.read_topics()?;
        self.rewrite_topics(&name, |ts| ts.iter().filter(|t| !under(t, &name)).cloned().collect())?;
        let saved = saved.into_iter().filter(|s| !under(&s.name, &name)).collect();
        self.save_topics(saved)
    }

    /// Rewrites the `topics` property of every note with a topic under `name`, as one batch:
    /// the caller holds the write lock, each note is read and written once, and the library is
    /// refreshed once at the end. A note that can't be changed doesn't stop the others; the error
    /// names every one that failed, and running the same change again finishes them.
    fn rewrite_topics(&mut self, name: &str, f: impl Fn(&[String]) -> Vec<String>) -> Res<()> {
        let candidates: Vec<String> = self.notes.iter()
            .filter(|n| n.topics.iter().any(|t| under(t, name)))
            .map(|n| n.path.clone())
            .collect();
        let mut failed = Vec::new();
        for rel in &candidates {
            let done = (|| -> Res<()> {
                let text = self.read_file(rel)?;
                let props = fm::split(&text).block.map(fm::props).unwrap_or_default();
                let topics = clean_topics(&fm::list(&props, "topics"));
                if !topics.iter().any(|t| under(t, name)) { return Ok(()); }
                let ts = clean_topics(&f(&topics));
                let new = fm::set(&text, "topics", (!ts.is_empty()).then(|| fm::list_value(&ts)).as_deref());
                if new != text { atomic_write(&abs(&self.root, rel)?, &new)?; }
                Ok(())
            })();
            if let Err(e) = done { failed.push(format!("{rel} ({e})")); }
        }
        self.refresh();
        if failed.is_empty() { return Ok(()); }
        Err(format!("Couldn't change the topic in {} of {} notes: {}. Try again to finish.", failed.len(), candidates.len(), failed.join("; ")))
    }

    pub fn props(&self, rel: &str) -> Res<Vec<Prop>> {
        let (text, _, _) = self.read_for_display(rel)?;
        Ok(fm::split(&text).block.map(fm::props).unwrap_or_default())
    }
}

/// Keeps a leading `# Old title` heading in step with a new title.
pub fn retitle_heading(text: &str, old_title: &str, new_title: &str) -> String {
    let body_start = text.len() - fm::split(text).body.len();
    let body = &text[body_start..];
    let first = body.lines().next().unwrap_or("");
    if first.starts_with("# ") && first.trim_start_matches('#').trim().eq_ignore_ascii_case(old_title) {
        let rest = &body[first.len()..];
        return format!("{}# {new_title}{rest}", &text[..body_start]);
    }
    text.to_string()
}

/// Sets the `title` property, or removes it when the file name already says the title.
pub fn title_prop(text: &str, rel: &str, new_title: &str) -> String {
    let value = (stem(rel) != new_title).then(|| fm::scalar(new_title));
    fm::set(text, "title", value.as_deref())
}

/// Write to a temporary file beside the target, then rename over it, so readers (other apps,
/// sync clients) never see half a note. The temporary file is new (never an existing file or
/// link), starts private to this user, and takes the original file's permissions before it
/// replaces it, so a save never opens a file up to other users.
pub fn atomic_write(p: &Path, text: &str) -> Res<()> {
    atomic_write_with(p, text.as_bytes(), 0o666)
}

/// `atomic_write` with the permissions a brand-new file gets on macOS and Linux (before the
/// umask): 0o666 for notes, 0o600 for files that may hold other apps' secrets.
pub fn atomic_write_with(p: &Path, bytes: &[u8], new_mode: u32) -> Res<()> {
    atomic_replace(p, bytes, new_mode, None).map(|_| ())
}

/// What a guarded replace expects to find at the target right before it renames over it.
pub enum Expect<'a> { Bytes(&'a [u8]), Missing }

/// Writes `bytes` to a temporary file beside `p`, flushes it to disk, then renames it over `p`.
/// With `expect`, the target is read again just before the rename, and if it no longer holds
/// what the caller decided from (a sync client or another editor replaced it meanwhile) nothing
/// is replaced and this returns false, so the caller can decide again. That narrows the gap to
/// the rename itself; nothing on Windows or macOS can close it against apps that don't take our
/// lock.
pub fn atomic_replace(p: &Path, bytes: &[u8], new_mode: u32, expect: Option<Expect>) -> Res<bool> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let fail = |e: std::io::Error| format!("Couldn't save {}: {e}", p.display());
    let dir = p.parent().ok_or("Bad path")?;
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let original = fs::metadata(p).ok().filter(|m| m.is_file());
    // Windows: a new file takes its folder's permissions (ACLs) and the mode bits don't apply.
    #[cfg(not(unix))]
    let _ = (new_mode, &original);
    let (tmp, mut file) = loop {
        let tmp = dir.join(format!(".{name}.tinynotes-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(if original.is_some() { 0o600 } else { new_mode });
        }
        match opts.open(&tmp) {
            Ok(f) => break (tmp, f),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(fail(e)),
        }
    };
    let done = (|| {
        file.write_all(bytes)?;
        #[cfg(unix)]
        if let Some(m) = &original { file.set_permissions(m.permissions())?; }
        file.sync_all()?;
        drop(file);
        let still = match &expect {
            None => true,
            Some(Expect::Bytes(b)) => fs::read(p).is_ok_and(|now| now == *b),
            Some(Expect::Missing) => !p.exists(),
        };
        if !still { let _ = fs::remove_file(&tmp); return Ok(false); }
        fs::rename(&tmp, p).map(|_| true)
    })();
    done.map_err(|e| {
        let _ = fs::remove_file(&tmp);
        fail(e)
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn temp_library(files: &[(&str, &str)]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tinynotes-test-{}-{}", std::process::id(), now_ms() ^ rand_suffix()));
        fs::create_dir_all(&dir).unwrap();
        for (rel, text) in files {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
        std::env::set_var("TINYNOTES_DATA_DIR", std::env::temp_dir().join("tinynotes-test-data"));
        dir
    }

    fn rand_suffix() -> i64 {
        use std::sync::atomic::{AtomicI64, Ordering};
        static N: AtomicI64 = AtomicI64::new(0);
        N.fetch_add(1, Ordering::SeqCst) * 7919
    }

    fn vault() -> PathBuf {
        temp_library(&[
            (".obsidian/app.json", "{}"),
            (".trash/Old.md", "old"),
            ("Projects/Website refresh/Launch day notes.md", "---\nstatus: final\ntopics: [Launches]\n---\nThe [[Redirect map]] is final. #launch\n"),
            ("Projects/Website refresh/Redirect map.md", "# Redirect map\n\nOld paths move. #launch\n"),
            ("Daily/2026-12-07.md", "Walked through [[Launch day notes]].\n"),
            ("Inbox.md", "---\ntitle: My inbox\n---\nThings\n"),
        ])
    }

    #[test]
    fn scans_and_parses() {
        let lib = Library::load(&vault());
        let mut paths: Vec<&str> = lib.notes.iter().map(|n| n.path.as_str()).collect();
        paths.sort();
        assert_eq!(paths, vec!["Daily/2026-12-07.md", "Inbox.md", "Projects/Website refresh/Launch day notes.md", "Projects/Website refresh/Redirect map.md"]);
        let inbox = lib.get("Inbox.md").unwrap();
        assert_eq!(inbox.title, "My inbox");
        let ld = lib.get("Projects/Website refresh/Launch day notes.md").unwrap();
        assert_eq!(ld.title, "Launch day notes");
        assert_eq!(ld.topics, vec!["Launches"]);
        assert_eq!(ld.tags, vec!["launch"]);
        assert_eq!(ld.preview, "The Redirect map is final. #launch");
        assert_eq!(lib.get("Projects/Website refresh/Redirect map.md").unwrap().preview, "Old paths move. #launch");
    }

    #[test]
    fn folder_topics_only_in_folders_mode() {
        let root = vault();
        let mut lib = Library::load(&root);
        let names: Vec<String> = lib.topics().into_iter().map(|t| t.name).collect();
        assert_eq!(names, vec!["Launches"]);
        set_organize(&root, Organize::Folders).unwrap();
        lib.refresh();
        let topics = lib.topics();
        let names: Vec<&str> = topics.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["Daily", "Launches", "Projects", "Projects/Website refresh"]);
        assert_eq!(topics.iter().find(|t| t.name == "Projects").unwrap().count, 2);
        let web = topics.iter().find(|t| t.name == "Projects/Website refresh").unwrap();
        assert_eq!(web.parent.as_deref(), Some("Projects"));
        assert_eq!(web.label, "Website refresh");
    }

    #[test]
    fn topics_round_trip_and_rename() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Projects/Website refresh/Launch day notes.md";
        let before = fs::read_to_string(root.join(rel)).unwrap();
        lib.set_topics(rel, &["Projects/Web".into(), "Launches".into(), "launches".into()], None).unwrap();
        let after = fs::read_to_string(root.join(rel)).unwrap();
        assert_eq!(after, before.replace("topics: [Launches]", "topics: [Projects/Web, Launches]"));
        lib.create_topic("Projects/Empty").unwrap();
        let t = lib.topics();
        assert_eq!(t.iter().find(|t| t.name == "Projects").unwrap().count, 1);
        assert!(t.iter().any(|t| t.name == "Projects/Empty" && t.count == 0));
        // Icons live in topics.json, follow renames, and leave notes alone.
        let note = fs::read_to_string(root.join(rel)).unwrap();
        lib.set_topic_icon("Projects/Empty", Some("rocket")).unwrap();
        lib.set_topic_icon("Launches", Some("flag")).unwrap();
        assert!(lib.set_topic_icon("Launches", Some("<svg>")).is_err());
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), note);
        assert_eq!(Library::load(&root).topics().iter().find(|t| t.name == "Launches").unwrap().icon.as_deref(), Some("flag"));
        lib.rename_topic("Projects", "Work").unwrap();
        assert_eq!(lib.get(rel).unwrap().topics, vec!["Work/Web", "Launches"]);
        assert_eq!(lib.topics().iter().find(|t| t.name == "Work/Empty").unwrap().icon.as_deref(), Some("rocket"));
        lib.set_topic_icon("Launches", None).unwrap();
        assert_eq!(lib.topics().iter().find(|t| t.name == "Launches").unwrap().icon, None);
        lib.remove_topic("Work").unwrap();
        assert_eq!(lib.get(rel).unwrap().topics, vec!["Launches"]);
        assert!(!lib.topics().iter().any(|t| t.name.starts_with("Work")));
    }

    #[test]
    fn create_title_star_trash() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = lib.create("Plan: Q1", "Hello\n", &["Ideas".into()], Some("claude-code")).unwrap();
        assert_eq!(rel, "Plan- Q1.md");
        let text = fs::read_to_string(root.join(&rel)).unwrap();
        assert_eq!(text, "---\ntitle: \"Plan: Q1\"\ntopics: [Ideas]\nagent: claude-code\n---\nHello\n");
        assert_eq!(lib.get(&rel).unwrap().title, "Plan: Q1");
        let rel2 = lib.create("Untitled", "", &[], None).unwrap();
        assert_eq!(rel2, "Untitled.md");
        let rel3 = lib.set_title(&rel2, "Groceries").unwrap();
        assert_eq!(rel3, "Groceries.md");
        assert!(!root.join("Untitled.md").exists());
        // The same for a new note made while another is still untitled.
        lib.create("Untitled", "", &[], None).unwrap();
        let second = lib.create("Untitled", "Hi\n", &["Ideas".into()], None).unwrap();
        assert_eq!(second, "Untitled 2.md");
        assert_eq!(lib.set_title(&second, "Packing").unwrap(), "Packing.md");
        assert_eq!(fs::read_to_string(root.join("Packing.md")).unwrap(), "---\ntopics: [Ideas]\n---\nHi\n");
        // Linked notes keep their file name and get a title property instead.
        let linked = "Projects/Website refresh/Launch day notes.md";
        assert_eq!(lib.set_title(linked, "Launch day").unwrap(), linked);
        assert!(fs::read_to_string(root.join(linked)).unwrap().contains("title: Launch day\n"));
        // A leading heading follows the title.
        let rm = "Projects/Website refresh/Redirect map.md";
        lib.set_title(rm, "Redirects").unwrap();
        assert!(fs::read_to_string(root.join(lib.notes.iter().find(|n| n.title == "Redirects").unwrap().path.clone())).unwrap().ends_with("---\n# Redirects\n\nOld paths move. #launch\n"));
        lib.set_starred(&rel3, true, None).unwrap();
        assert!(lib.get(&rel3).unwrap().starred);
        lib.set_starred(&rel3, false, None).unwrap();
        assert_eq!(fs::read_to_string(root.join(&rel3)).unwrap(), "");
        // The sticky note color is a plain `color` property; the theme's color removes it.
        lib.set_color(&rel3, Some("Purple")).unwrap();
        assert_eq!(fs::read_to_string(root.join(&rel3)).unwrap(), "---\ncolor: purple\n---\n");
        assert_eq!(lib.get(&rel3).unwrap().color, "purple");
        assert!(lib.set_color(&rel3, Some("chartreuse")).is_err());
        lib.set_color(&rel3, None).unwrap();
        assert_eq!(fs::read_to_string(root.join(&rel3)).unwrap(), "");
        lib.trash(&rel3).unwrap();
        assert!(root.join(".trash/Groceries.md").exists());
        assert!(lib.get(&rel3).is_none());
    }

    #[test]
    fn a_removed_recording_goes_to_the_trash_with_its_transcript() {
        let root = temp_library(&[("A.md", "![R](Recordings/R.mp3)\n"), ("B.md", "x\n"), ("Recordings/R transcript.md", "---\ntranscript: true\n---\n![R](R.mp3)\n")]);
        fs::write(root.join("Recordings/R.mp3"), "sound").unwrap();
        let mut l = Library::load(&root);
        assert!(l.trash_recording("Recordings/R.mp3").unwrap().is_empty(), "a note still has it");
        fs::write(root.join("A.md"), "\n").unwrap();
        fs::write(root.join("B.md"), "See [[R transcript|this]].\n").unwrap();
        assert!(l.trash_recording("Recordings/R.mp3").unwrap().is_empty(), "a note links to its transcript");
        fs::write(root.join("B.md"), "x\n").unwrap();
        fs::create_dir_all(root.join(".trash/Recordings")).unwrap();
        fs::write(root.join(".trash/Recordings/R.mp3"), "older").unwrap();
        let gone = l.trash_recording("Recordings/R.mp3").unwrap();
        assert_eq!(gone.iter().map(|t| t.trashed.as_str()).collect::<Vec<_>>(), ["Recordings/R 2.mp3", "Recordings/R transcript.md"]);
        assert!(!root.join("Recordings/R.mp3").exists() && l.get("Recordings/R transcript.md").is_none());
        l.untrash_recording(&gone).unwrap();
        assert_eq!(fs::read_to_string(root.join("Recordings/R.mp3")).unwrap(), "sound");
        assert!(l.get("Recordings/R transcript.md").is_some());
        for bad in ["../R.mp3", ".trash/R.mp3", "/tmp/R.mp3", "A.md"] { assert!(l.trash_recording(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn trash_can_be_undone() {
        let root = temp_library(&[("Work/Plan.md", "One\n"), ("B.md", "Two\n")]);
        let mut lib = Library::load(&root);
        let trashed = lib.trash("Work/Plan.md").unwrap();
        assert_eq!(trashed, "Work/Plan.md");
        assert_eq!(lib.untrash(&trashed, "Work/Plan.md").unwrap(), "Work/Plan.md");
        assert_eq!(lib.get("Work/Plan.md").unwrap().body, "One\n");
        // Something else took its place meanwhile: both are kept.
        let trashed = lib.trash("B.md").unwrap();
        fs::write(root.join("B.md"), "New\n").unwrap();
        assert_eq!(lib.untrash(&trashed, "B.md").unwrap(), "B 2.md");
        assert_eq!(fs::read_to_string(root.join("B.md")).unwrap(), "New\n");
        assert_eq!(fs::read_to_string(root.join("B 2.md")).unwrap(), "Two\n");
        assert!(lib.untrash(&trashed, "B.md").is_err());
        assert!(lib.untrash("../B.md", "C.md").is_err());
    }

    #[test]
    fn only_untouched_new_notes_are_discarded() {
        let root = temp_library(&[("Mine.md", "")]);
        let mut lib = Library::load(&root);
        let mut try_it = |rel: &str, text: Option<&str>| {
            if let Some(t) = text { fs::write(root.join(rel), t).unwrap(); }
            let rev = revision(&fs::read(root.join(rel)).unwrap());
            lib.refresh();
            lib.discard_empty(rel, &rev).unwrap()
        };
        assert!(!try_it("Mine.md", None), "a note with a name stays");
        assert!(!try_it("Untitled.md", Some("Hello\n")));
        assert!(!try_it("Untitled.md", Some("---\nstarred: true\n---\n")));
        assert!(try_it("Untitled.md", Some("---\ntopics: [Work]\n---\n\n")));
        assert!(!root.join("Untitled.md").exists());
        assert!(try_it("Untitled 2.md", Some("---\ntitle: Untitled\n---\n")));
        // Changed since the window read it.
        let rel = lib.create("Untitled", "", &[], None).unwrap();
        assert!(!lib.discard_empty(&rel, "other").unwrap());
        assert!(root.join(&rel).exists());
    }

    #[test]
    fn a_file_renamed_outside_is_the_same_note() {
        let root = temp_library(&[("A.md", "Alpha\n"), ("Same 1.md", "x\n"), ("Same 2.md", "x\n")]);
        let mut lib = Library::load(&root);
        fs::create_dir_all(root.join("Work")).unwrap();
        fs::rename(root.join("A.md"), root.join("Work/Better name.md")).unwrap();
        let c = lib.refresh_changes();
        assert_eq!(c.renamed, vec![("A.md".to_string(), "Work/Better name.md".to_string())]);
        assert_eq!(c.paths.len(), 2);
        // Deleted, and an unrelated note added: not a rename.
        fs::remove_file(root.join("Work/Better name.md")).unwrap();
        fs::write(root.join("Other.md"), "Beta\n").unwrap();
        assert!(lib.refresh_changes().renamed.is_empty());
        // A rename taken in by one of TinyNotes' own writes is still announced.
        fs::rename(root.join("Other.md"), root.join("Third.md")).unwrap();
        lib.create("New", "", &[], None).unwrap();
        assert_eq!(lib.take_unreported().renamed, vec![("Other.md".to_string(), "Third.md".to_string())]);
        // A new title is TinyNotes' own rename.
        lib.set_title("Third.md", "Fourth").unwrap();
        assert!(lib.refresh_changes().renamed.is_empty());
    }

    #[test]
    fn upper_case_extensions_keep_their_paths() {
        let root = temp_library(&[("Journal.MD", "# Journal\n"), ("Archive.MD/Old.Md", "old\n")]);
        let mut lib = Library::load(&root);
        let mut paths: Vec<&str> = lib.notes.iter().map(|n| n.path.as_str()).collect();
        paths.sort();
        assert_eq!(paths, vec!["Archive.MD/Old.Md", "Journal.MD"]);
        assert_eq!(lib.get("Journal.MD").unwrap().title, "Journal");
        assert_eq!(lib.get("Archive.MD/Old.Md").unwrap().title, "Old");
        lib.set_starred("Archive.MD/Old.Md", true, None).unwrap();
        assert!(fs::read_to_string(root.join("Archive.MD/Old.Md")).unwrap().contains("starred: true"));
        assert!(check_rel("a.txt").is_err());
    }

    #[test]
    fn a_damaged_topics_file_is_kept() {
        let root = vault();
        let mut lib = Library::load(&root);
        lib.create_topic("Saved").unwrap();
        lib.set_topic_icon("Saved", Some("rocket")).unwrap();
        let p = root.join(".tinynotes/topics.json");
        let good = fs::read_to_string(&p).unwrap();
        // Half synced: the app keeps what it read last and won't overwrite the file.
        fs::write(&p, "{\"topics\": [").unwrap();
        lib.refresh();
        assert!(lib.topics().iter().any(|t| t.name == "Saved" && t.icon.as_deref() == Some("rocket")));
        assert!(lib.create_topic("Other").is_err());
        assert!(lib.rename_topic("Launches", "Releases").is_err());
        assert_eq!(fs::read_to_string(&p).unwrap(), "{\"topics\": [");
        assert_eq!(lib.get("Projects/Website refresh/Launch day notes.md").unwrap().topics, vec!["Launches"]);
        fs::write(&p, &good).unwrap();
        lib.create_topic("Other").unwrap();
        // The version replaced is kept beside it.
        assert_eq!(fs::read_to_string(root.join(".tinynotes/topics.json.bak")).unwrap(), good);
    }

    #[test]
    fn topic_renames_write_each_note_once_and_report_failures() {
        let root = temp_library(&[("a.md", "---\ntopics: [Work]\n---\nA\n"), ("b.md", "---\ntopics: [Work/Sub, Home]\n---\nB\n"), ("c.md", "C\n")]);
        let mut lib = Library::load(&root);
        lib.rename_topic("work", "Job").unwrap();
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "---\ntopics: [Job]\n---\nA\n");
        assert_eq!(fs::read_to_string(root.join("b.md")).unwrap(), "---\ntopics: [Job/Sub, Home]\n---\nB\n");
        assert_eq!(fs::read_to_string(root.join("c.md")).unwrap(), "C\n");
        // A note that can't be changed is named, the rest still change, and trying again finishes.
        fs::write(root.join("a.md"), b"---\ntopics: [Job]\n---\n\xff\n").unwrap();
        lib.refresh();
        let err = lib.remove_topic("Job").unwrap_err();
        assert!(err.contains("a.md") && err.contains("1 of 2"), "{err}");
        assert_eq!(fs::read_to_string(root.join("b.md")).unwrap(), "---\ntopics: [Home]\n---\nB\n");
    }

    #[test]
    fn a_refresh_reads_changed_files_outside_the_library() {
        let root = vault();
        let mut lib = Library::load(&root);
        fs::write(root.join("New.md"), "new\n").unwrap();
        fs::remove_file(root.join("Inbox.md")).unwrap();
        let scanned = scan_changes(&root, &lib.stamps());
        let mut changes = lib.apply(scanned);
        changes.paths.sort();
        assert_eq!(changes.paths, vec!["Inbox.md", "New.md"]);
        assert!(lib.get("New.md").is_some() && lib.get("Inbox.md").is_none());
        assert!(!lib.refresh_changes().any());
    }

    #[test]
    fn starring_records_the_agent() {
        let root = vault();
        let mut lib = Library::load(&root);
        lib.set_starred("Inbox.md", true, Some("bot")).unwrap();
        assert_eq!(lib.get("Inbox.md").unwrap().agent, "bot");
        // Starring it again changes nothing, so it isn't written.
        let before = fs::read_to_string(root.join("Inbox.md")).unwrap();
        lib.set_starred("Inbox.md", true, Some("other")).unwrap();
        assert_eq!(fs::read_to_string(root.join("Inbox.md")).unwrap(), before);
    }

    fn rev_of(root: &Path, rel: &str) -> String {
        revision(&fs::read(root.join(rel)).unwrap())
    }

    fn conflict_records(root: &Path) -> Vec<serde_json::Value> {
        fs::read_dir(root.join(".tinynotes/conflicts")).map(|d| d.flatten()
            .map(|e| serde_json::from_str(&fs::read_to_string(e.path()).unwrap()).unwrap()).collect()).unwrap_or_default()
    }

    #[test]
    fn a_save_on_the_newest_version_just_writes() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Inbox.md";
        let base = fs::read_to_string(root.join(rel)).unwrap();
        let saved = lib.save(rel, "---\ntitle: My inbox\n---\nMine\n", Some(&revision(base.as_bytes())), Some(&base), None).unwrap();
        assert!(saved.conflict.is_none() && saved.text.is_none() && saved.notice.is_none());
        assert_eq!(saved.revision, rev_of(&root, rel));
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), "---\ntitle: My inbox\n---\nMine\n");
    }

    #[test]
    fn edits_to_different_lines_are_merged() {
        let root = temp_library(&[("Plan.md", "one\ntwo\nthree\nfour\nfive\n")]);
        let mut lib = Library::load(&root);
        let base = "one\ntwo\nthree\nfour\nfive\n";
        // Another window saved first, at the bottom; this one edited the top from the same base.
        fs::write(root.join("Plan.md"), "one\ntwo\nthree\nfour\nFIVE\n").unwrap();
        let saved = lib.save("Plan.md", "ONE\ntwo\nthree\nfour\nfive\n", Some(&revision(base.as_bytes())), Some(base), None).unwrap();
        assert!(saved.conflict.is_none());
        assert_eq!(fs::read_to_string(root.join("Plan.md")).unwrap(), "ONE\ntwo\nthree\nfour\nFIVE\n");
        assert_eq!(saved.text.as_deref(), Some("ONE\ntwo\nthree\nfour\nFIVE\n"), "the window is told what's in the file now");
        assert_eq!(saved.revision, rev_of(&root, "Plan.md"));
        assert!(conflict_records(&root).is_empty());
    }

    #[test]
    fn edits_to_the_same_line_write_nothing_and_keep_both() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Inbox.md";
        let base = fs::read_to_string(root.join(rel)).unwrap();
        let theirs = "---\ntitle: My inbox\n---\nChanged elsewhere\n";
        fs::write(root.join(rel), theirs).unwrap();
        let mine = "---\ntitle: My inbox\n---\nMine\n";
        let saved = lib.save(rel, mine, Some(&revision(base.as_bytes())), Some(&base), None).unwrap();
        let c = saved.conflict.expect("a clash");
        assert_eq!(c.theirs, theirs);
        assert_eq!(c.revision, rev_of(&root, rel));
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), theirs, "the file isn't touched");
        let records = conflict_records(&root);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["mine"], mine);
        assert_eq!(records[0]["theirs"], theirs);
        assert_eq!(records[0]["base"], base.as_str());
        // Picking this window's version is a save based on theirs: it writes.
        let saved = lib.save(rel, mine, Some(&c.revision), Some(&c.theirs), None).unwrap();
        assert!(saved.conflict.is_none());
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), mine);
    }

    #[test]
    fn conflict_records_never_share_a_name() {
        let root = temp_library(&[("A.md", "x\n")]);
        let mut lib = Library::load(&root);
        for i in 0..20 {
            fs::write(root.join("A.md"), format!("theirs {i}\n")).unwrap();
            let saved = lib.save("A.md", &format!("mine {i}\n"), Some(&revision(b"x\n")), Some("x\n"), None).unwrap();
            assert!(saved.conflict.is_some());
        }
        assert_eq!(conflict_records(&root).len(), 20);
    }

    #[test]
    fn a_save_without_a_base_never_overwrites_a_newer_version() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Inbox.md";
        let seen = rev_of(&root, rel);
        fs::write(root.join(rel), "---\ntitle: My inbox\n---\nChanged elsewhere\n").unwrap();
        let saved = lib.save(rel, "---\ntitle: My inbox\n---\nMine\n", Some(&seen), None, None).unwrap();
        assert!(saved.conflict.is_some());
        assert!(fs::read_to_string(root.join(rel)).unwrap().contains("Changed elsewhere"));
    }

    #[test]
    fn only_the_other_side_changed() {
        let root = temp_library(&[("A.md", "theirs\n")]);
        let mut lib = Library::load(&root);
        // This window's text is still the base: nothing of ours to write.
        let saved = lib.save("A.md", "base\n", Some(&revision(b"base\n")), Some("base\n"), None).unwrap();
        assert!(saved.conflict.is_none());
        assert_eq!(saved.text.as_deref(), Some("theirs\n"));
        assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "theirs\n");
    }

    #[test]
    fn conflicts_are_found_even_when_the_modified_time_is_kept() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Inbox.md";
        let p = root.join(rel);
        let base = fs::read_to_string(&p).unwrap();
        let mtime = fs::metadata(&p).unwrap().modified().unwrap();
        // A sync client swaps the file and puts the old time back.
        fs::write(&p, "---\ntitle: My inbox\n---\nFrom the other computer\n").unwrap();
        fs::File::options().write(true).open(&p).unwrap().set_modified(mtime).unwrap();
        let saved = lib.save(rel, "---\ntitle: My inbox\n---\nMine\n", Some(&revision(base.as_bytes())), Some(&base), None).unwrap();
        assert!(saved.conflict.unwrap().theirs.contains("From the other computer"));
    }

    #[test]
    fn a_replace_checks_the_target_right_before_renaming() {
        let root = temp_library(&[("A.md", "old\n")]);
        let p = root.join("A.md");
        assert!(!atomic_replace(&p, b"mine\n", 0o666, Some(Expect::Bytes(b"something else\n"))).unwrap());
        assert_eq!(fs::read_to_string(&p).unwrap(), "old\n", "a changed target isn't replaced");
        assert!(atomic_replace(&p, b"mine\n", 0o666, Some(Expect::Bytes(b"old\n"))).unwrap());
        assert_eq!(fs::read_to_string(&p).unwrap(), "mine\n");
        assert!(!atomic_replace(&p, b"x\n", 0o666, Some(Expect::Missing)).unwrap());
        // No temporary files are left behind.
        assert_eq!(fs::read_dir(&root).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".tinynotes-")).count(), 0);
    }

    /// Several writers (threads with their own library, like the app and agents' MCP servers)
    /// add tagged lines to one note at once, each from its own possibly stale copy, while a
    /// "sync client" rewrites the file with the same text and the old modified time. Every tag
    /// must end up in the note or in a conflict record: none silently lost.
    #[test]
    fn many_writers_lose_nothing() {
        let root = temp_library(&[("Shared.md", "start\n")]);
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut handles = Vec::new();
        for w in 0..4 {
            let root = root.clone();
            handles.push(std::thread::spawn(move || {
                let mut lib = Library::load(&root);
                let mut tags = Vec::new();
                let mut base = fs::read_to_string(root.join("Shared.md")).unwrap();
                for i in 0..40 {
                    let tag = format!("w{w} n{i}");
                    // Writers add at different spots so most saves merge; some clash.
                    let mine = if w % 2 == 0 { format!("{tag}\n{base}") } else { format!("{base}{tag}\n") };
                    let saved = lib.save("Shared.md", &mine, Some(&revision(base.as_bytes())), Some(&base), None).unwrap();
                    tags.push(tag);
                    base = match saved.conflict {
                        Some(c) => c.theirs,
                        None => saved.text.unwrap_or(mine),
                    };
                }
                tags
            }));
        }
        let sync = {
            let (root, stop) = (root.clone(), stop.clone());
            std::thread::spawn(move || {
                let p = root.join("Shared.md");
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    // It takes the lock: a writer that doesn't (Drive, another editor) can still
                    // replace the file in the instant before a rename, which no lock can stop.
                    let _l = lock().unwrap();
                    if let (Ok(text), Ok(meta)) = (fs::read(&p), fs::metadata(&p)) {
                        let tmp = root.join(".sync-tmp");
                        if fs::write(&tmp, &text).is_ok() {
                            let _ = fs::rename(&tmp, &p);
                            if let (Ok(f), Ok(m)) = (fs::File::options().write(true).open(&p), meta.modified()) { let _ = f.set_modified(m); }
                        }
                    }
                    drop(_l);
                    std::thread::sleep(std::time::Duration::from_millis(3));
                }
            })
        };
        let tags: Vec<String> = handles.into_iter().flat_map(|h| h.join().unwrap()).collect();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        sync.join().unwrap();
        let file = fs::read_to_string(root.join("Shared.md")).unwrap();
        let records: String = conflict_records(&root).iter().map(|r| r["mine"].as_str().unwrap_or("").to_string()).collect();
        for tag in &tags {
            assert!(file.lines().any(|l| l == tag) || records.lines().any(|l| l == tag), "{tag} was lost");
        }
    }

    #[test]
    fn a_note_deleted_while_open_is_written_back() {
        let root = vault();
        let mut lib = Library::load(&root);
        let seen = rev_of(&root, "Inbox.md");
        fs::remove_file(root.join("Inbox.md")).unwrap();
        let saved = lib.save("Inbox.md", "Mine\n", Some(&seen), None, None).unwrap();
        assert!(saved.notice.is_some());
        assert_eq!(fs::read_to_string(root.join("Inbox.md")).unwrap(), "Mine\n");
    }

    #[test]
    fn notes_that_are_not_utf8_are_never_rewritten() {
        let bytes: &[u8] = b"---\ntopics: [A]\n---\nCaf\xe9 cr\xe8me\n";
        let root = temp_library(&[("Ok.md", "x")]);
        fs::write(root.join("Legacy.md"), bytes).unwrap();
        let mut lib = Library::load(&root);
        // Listed and searchable, shown read-only.
        assert!(lib.get("Legacy.md").is_some());
        let (text, rev, editable) = lib.read_for_display("Legacy.md").unwrap();
        assert!(!editable);
        assert!(text.contains('\u{fffd}'));
        assert!(lib.set_starred("Legacy.md", true, None).is_err());
        assert!(lib.set_topics("Legacy.md", &["B".into()], None).is_err());
        assert!(lib.save("Legacy.md", &text, Some(&rev), None, None).is_err());
        assert!(lib.set_title("Legacy.md", "New").is_err());
        assert_eq!(fs::read(root.join("Legacy.md")).unwrap(), bytes);
    }

    #[test]
    fn untouched_props_change_nothing() {
        let root = vault();
        let mut lib = Library::load(&root);
        let before = fs::read(root.join("Inbox.md")).unwrap();
        lib.set_starred("Inbox.md", false, None).unwrap();
        assert_eq!(fs::read(root.join("Inbox.md")).unwrap(), before);
    }

    #[test]
    fn rename_topic_with_other_spellings() {
        let root = temp_library(&[("A.md", "---\ntopics: [K/Sub]\n---\nx\n"), ("B.md", "---\ntopics: [k]\n---\ny\n"), ("C.md", "---\ntopics: [İx/y]\n---\nz\n")]);
        let mut lib = Library::load(&root);
        lib.rename_topic("k", "Kelvin").unwrap();
        assert_eq!(lib.get("A.md").unwrap().topics, vec!["Kelvin/Sub"]);
        assert_eq!(lib.get("B.md").unwrap().topics, vec!["Kelvin"]);
        lib.rename_topic("i̇x", "Ix").unwrap();
        assert_eq!(lib.get("C.md").unwrap().topics, vec!["Ix/y"]);
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_library_are_not_notes() {
        let root = temp_library(&[("In.md", "inside\n"), ("Dir/Real.md", "real\n")]);
        let outside = std::env::temp_dir().join(format!("tinynotes-outside-{}-{}", std::process::id(), now_ms()));
        fs::create_dir_all(outside.join("folder")).unwrap();
        fs::write(outside.join("Secret.md"), "secret\n").unwrap();
        fs::write(outside.join("folder/Deep.md"), "deep\n").unwrap();
        std::os::unix::fs::symlink(outside.join("Secret.md"), root.join("Linked.md")).unwrap();
        std::os::unix::fs::symlink(outside.join("folder"), root.join("Folder")).unwrap();
        let mut lib = Library::load(&root);
        let mut paths: Vec<&str> = lib.notes.iter().map(|n| n.path.as_str()).collect();
        paths.sort();
        assert_eq!(paths, vec!["Dir/Real.md", "In.md"]);
        assert!(lib.read_for_display("Linked.md").is_err());
        assert!(lib.save("Linked.md", "overwritten\n", None, None, None).is_err());
        assert!(lib.save("Folder/Deep.md", "overwritten\n", None, None, None).is_err());
        assert!(lib.save("Folder/New.md", "new\n", None, None, None).is_err());
        assert_eq!(fs::read_to_string(outside.join("Secret.md")).unwrap(), "secret\n");
        assert_eq!(fs::read_to_string(outside.join("folder/Deep.md")).unwrap(), "deep\n");
        assert!(!outside.join("folder/New.md").exists());
    }

    #[cfg(unix)]
    #[test]
    fn saving_keeps_file_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_library(&[("Private.md", "x\n")]);
        let p = root.join("Private.md");
        fs::set_permissions(&p, fs::Permissions::from_mode(0o600)).unwrap();
        atomic_write(&p, "y\n").unwrap();
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        fs::set_permissions(&p, fs::Permissions::from_mode(0o640)).unwrap();
        atomic_write(&p, "z\n").unwrap();
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o640);
        // A new secrets file starts private; no temporary files are left behind.
        let cfg = root.join("config.json");
        atomic_write_with(&cfg, b"{}", 0o600).unwrap();
        assert_eq!(fs::metadata(&cfg).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(fs::read_dir(&root).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains(".tinynotes-")));
    }

    #[test]
    fn rejects_bad_paths() {
        assert!(check_rel("../x.md").is_err());
        assert!(check_rel("/etc/x.md").is_err());
        assert!(check_rel(".trash/x.md").is_err());
        assert!(check_rel("a/b.txt").is_err());
        assert!(check_rel("a/b.md").is_ok());
        assert!(valid_topic("a, b").is_err());
        assert_eq!(valid_topic(" A / B ").unwrap(), "A/B");
    }

    #[test]
    fn body_tags_skip_code_and_headings() {
        assert_eq!(body_tags("# Heading\nA #tag and #2 and x#no `#code` #nested/tag"), vec!["tag", "nested/tag"]);
    }
}
