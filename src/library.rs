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

/// A note path from the window or an agent: relative, `/`-separated, ending in `.md`, inside the
/// library, not in a hidden folder.
pub fn check_rel(rel: &str) -> Res<()> {
    let p = Path::new(rel);
    let ok = rel.ends_with(".md")
        && !rel.contains('\\')
        && p.components().all(|c| matches!(c, Component::Normal(_)))
        && !p.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'));
    if ok { Ok(()) } else { Err(format!("{rel} isn't a note path in the library.")) }
}

fn abs(root: &Path, rel: &str) -> Res<PathBuf> {
    check_rel(rel)?;
    Ok(root.join(rel))
}

fn rel_of(root: &Path, p: &Path) -> Option<String> {
    let r = p.strip_prefix(root).ok()?;
    Some(r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"))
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
            } else if name.to_ascii_lowercase().ends_with(".md") && !name.starts_with('.') {
                let Ok(meta) = e.metadata() else { continue };
                if let Some(rel) = rel_of(root, &e.path()) {
                    out.push((rel.replace(".MD", ".md"), mtime(&meta), meta.len()));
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
    pub agent: String,
    pub modified: i64,
    #[serde(skip)]
    pub links: Vec<String>,
    #[serde(skip)]
    pub body: String,
    /// Title, aliases, tags and body, lowercased, for search.
    #[serde(skip)]
    pub haystack: String,
}

pub fn stem(rel: &str) -> &str {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.strip_suffix(".md").or_else(|| name.strip_suffix(".MD")).unwrap_or(name)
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
    let mut haystack = String::with_capacity(text.len() + 64);
    haystack.push_str(&title.to_lowercase());
    haystack.push('\n');
    for a in &aliases { haystack.push_str(&a.to_lowercase()); haystack.push('\n'); }
    for t in &tags { haystack.push('#'); haystack.push_str(t); haystack.push(' '); }
    haystack.push('\n');
    haystack.push_str(&sp.body.to_lowercase());
    Note {
        path: rel.to_string(),
        preview: preview(sp.body, &title),
        title,
        topics,
        tags,
        aliases,
        starred,
        agent,
        modified,
        links: crate::links::extract(sp.body),
        body: sp.body.to_string(),
        haystack,
    }
}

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

fn read_json<T: for<'de> Deserialize<'de> + Default>(p: &Path) -> T {
    fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_json<T: Serialize>(p: &Path, v: &T) -> Res<()> {
    if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    atomic_write(p, &text)
}

pub fn organize(root: &Path) -> Option<Organize> {
    read_json::<LibraryFile>(&app_dir(root).join("library.json")).organize
}

pub fn set_organize(root: &Path, mode: Organize) -> Res<()> {
    let p = app_dir(root).join("library.json");
    let mut f: LibraryFile = read_json(&p);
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
}

impl Library {
    pub fn load(root: &Path) -> Library {
        let mut lib = Library { root: root.to_path_buf(), notes: Vec::new(), organize: None, saved_topics: Vec::new(), stamps: HashMap::new() };
        lib.refresh();
        lib
    }

    /// Re-reads only files whose time or size moved. Returns whether anything changed.
    pub fn refresh(&mut self) -> bool {
        let found = scan(&self.root);
        let mut changed = false;
        let mut by_path: HashMap<String, Note> = self.notes.drain(..).map(|n| (n.path.clone(), n)).collect();
        let mut stamps = HashMap::with_capacity(found.len());
        let mut notes = Vec::with_capacity(found.len());
        for (rel, m, len) in found {
            let keep = self.stamps.get(&rel) == Some(&(m, len));
            let note = match (keep, by_path.remove(&rel)) {
                (true, Some(n)) => n,
                _ => {
                    changed = true;
                    let text = fs::read(self.root.join(&rel)).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
                    parse(&rel, &text, m)
                }
            };
            stamps.insert(rel, (m, len));
            notes.push(note);
        }
        if !by_path.is_empty() { changed = true; }
        notes.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
        self.notes = notes;
        self.stamps = stamps;
        let organize = organize(&self.root);
        let saved = read_json::<TopicsFile>(&app_dir(&self.root).join("topics.json")).topics;
        if organize != self.organize || saved.len() != self.saved_topics.len() || saved.iter().zip(&self.saved_topics).any(|(a, b)| a.name != b.name || a.color != b.color || a.icon != b.icon) {
            changed = true;
        }
        self.organize = organize;
        self.saved_topics = saved;
        changed
    }

    pub fn get(&self, rel: &str) -> Option<&Note> {
        self.notes.iter().find(|n| n.path == rel)
    }

    /// A note's topics as shown: its own, plus its folder in "Use my folders" mode.
    pub fn effective_topics(&self, n: &Note) -> Vec<String> {
        let mut t = n.topics.clone();
        if self.organize == Some(Organize::Folders) {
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

    fn read_file(&self, rel: &str) -> Res<String> {
        let p = abs(&self.root, rel)?;
        fs::read(&p).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|_| format!("The note {rel} is gone."))
    }

    fn write_file(&mut self, rel: &str, text: &str) -> Res<()> {
        let p = abs(&self.root, rel)?;
        if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        atomic_write(&p, text)?;
        self.refresh();
        Ok(())
    }

    fn edit_props(&mut self, rel: &str, edits: &[(&str, Option<String>)]) -> Res<()> {
        let _l = lock()?;
        let mut text = self.read_file(rel)?;
        for (k, v) in edits { text = fm::set(&text, k, v.as_deref()); }
        self.write_file(rel, &text)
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

    /// Saves the full text of a note from the editor. If the file changed on disk since the editor
    /// loaded it (`expected` is the modified time it saw), the other version is kept in
    /// `.tinynotes/conflicts/` and the user's text wins.
    pub fn save(&mut self, rel: &str, raw: &str, expected: Option<i64>, agent: Option<&str>) -> Res<Option<String>> {
        let _l = lock()?;
        let p = abs(&self.root, rel)?;
        let mut notice = None;
        if let (Some(exp), Ok(meta)) = (expected, fs::metadata(&p)) {
            let on_disk = fs::read(&p).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
            if mtime(&meta) != exp && on_disk != raw && exp != 0 {
                let stamp = now_ms();
                let copy = app_dir(&self.root).join("conflicts").join(format!("{} {stamp}.md", stem(rel)));
                if let Some(d) = copy.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
                fs::write(&copy, on_disk).map_err(|e| e.to_string())?;
                notice = Some(format!("This note also changed somewhere else. Your version is saved; the other one is in {}.", copy.display()));
            }
        }
        let mut text = raw.to_string();
        if let Some(a) = agent.filter(|a| !a.is_empty()) { text = fm::set(&text, "agent", Some(&fm::scalar(a))); }
        self.write_file(rel, &text)?;
        Ok(notice)
    }

    pub fn raw(&self, rel: &str) -> Res<String> {
        self.read_file(rel)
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
        let mut text = self.read_file(rel)?;
        // Keep a leading `# Old title` heading in step.
        let body_start = text.len() - fm::split(&text).body.len();
        let body = &text[body_start..];
        let first = body.lines().next().unwrap_or("");
        if first.trim_start_matches('#').trim().eq_ignore_ascii_case(&note.title) && first.starts_with("# ") {
            let rest = &body[first.len()..];
            text = format!("{}# {new_title}{rest}", &text[..body_start]);
        }
        let props = fm::split(&text).block.map(fm::props).unwrap_or_default();
        let has_title_prop = fm::get(&props, "title").is_some();
        let renamable = !linked && !has_title_prop && stem(rel) == note.title;
        if renamable {
            let new_rel = self.path_for(folder(rel), new_title);
            if stem(&new_rel) == new_title {
                let to = abs(&self.root, &new_rel)?;
                atomic_write(&to, &text)?;
                fs::remove_file(abs(&self.root, rel)?).map_err(|e| e.to_string())?;
                self.refresh();
                return Ok(new_rel);
            }
        }
        let value = (stem(rel) != new_title).then(|| fm::scalar(new_title));
        text = fm::set(&text, "title", value.as_deref());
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

    pub fn set_starred(&mut self, rel: &str, starred: bool) -> Res<()> {
        self.edit_props(rel, &[("starred", starred.then(|| "true".to_string()))])
    }

    /// Moves a note to `<library>/.trash/`, the way Obsidian does.
    pub fn trash(&mut self, rel: &str) -> Res<()> {
        let _l = lock()?;
        let from = abs(&self.root, rel)?;
        if !from.exists() { return Err("That note is gone.".into()); }
        let mut to = self.root.join(".trash").join(rel);
        let mut i = 2;
        while to.exists() {
            to = self.root.join(".trash").join(format!("{} {i}.md", rel.trim_end_matches(".md")));
            i += 1;
        }
        if let Some(d) = to.parent() { fs::create_dir_all(d).map_err(|e| e.to_string())?; }
        fs::rename(&from, &to).map_err(|e| e.to_string())?;
        self.refresh();
        Ok(())
    }

    fn save_topics(&mut self, topics: Vec<SavedTopic>) -> Res<()> {
        write_json(&app_dir(&self.root).join("topics.json"), &TopicsFile { topics })?;
        self.refresh();
        Ok(())
    }

    pub fn create_topic(&mut self, name: &str) -> Res<String> {
        let name = valid_topic(name)?;
        let _l = lock()?;
        let mut saved = self.saved_topics.clone();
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
        let mut saved = self.saved_topics.clone();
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
        let map = |t: &str| -> String {
            if under(t, &name) { format!("{new_name}{}", &t[name.len()..]) } else { t.to_string() }
        };
        self.rewrite_topics(&name, |ts| ts.iter().map(|t| map(t)).collect())?;
        let _l = lock()?;
        let saved = self.saved_topics.iter().map(|s| SavedTopic { name: map(&s.name), ..s.clone() }).collect();
        self.save_topics(saved)
    }

    /// Removes a topic and its subtopics from every note and from `topics.json`. Notes stay.
    pub fn remove_topic(&mut self, name: &str) -> Res<()> {
        let name = clean_topic(name).ok_or("Which topic?")?;
        self.rewrite_topics(&name, |ts| ts.iter().filter(|t| !under(t, &name)).cloned().collect())?;
        let _l = lock()?;
        let saved = self.saved_topics.iter().filter(|s| !under(&s.name, &name)).cloned().collect();
        self.save_topics(saved)
    }

    fn rewrite_topics(&mut self, name: &str, f: impl Fn(&[String]) -> Vec<String>) -> Res<()> {
        let affected: Vec<(String, Vec<String>)> = self.notes.iter()
            .filter(|n| n.topics.iter().any(|t| under(t, name)))
            .map(|n| (n.path.clone(), clean_topics(&f(&n.topics))))
            .collect();
        for (rel, ts) in affected {
            self.edit_props(&rel, &[("topics", (!ts.is_empty()).then(|| fm::list_value(&ts)))])?;
        }
        Ok(())
    }

    pub fn props(&self, rel: &str) -> Res<Vec<Prop>> {
        let text = self.read_file(rel)?;
        Ok(fm::split(&text).block.map(fm::props).unwrap_or_default())
    }
}

/// Write to a temporary file beside the target, then rename over it, so readers (other apps,
/// sync clients) never see half a note.
pub fn atomic_write(p: &Path, text: &str) -> Res<()> {
    let dir = p.parent().ok_or("Bad path")?;
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.tinynotes-{}", std::process::id()));
    fs::write(&tmp, text).map_err(|e| format!("Couldn't save {}: {e}", p.display()))?;
    fs::rename(&tmp, p).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Couldn't save {}: {e}", p.display())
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
        // Linked notes keep their file name and get a title property instead.
        let linked = "Projects/Website refresh/Launch day notes.md";
        assert_eq!(lib.set_title(linked, "Launch day").unwrap(), linked);
        assert!(fs::read_to_string(root.join(linked)).unwrap().contains("title: Launch day\n"));
        // A leading heading follows the title.
        let rm = "Projects/Website refresh/Redirect map.md";
        lib.set_title(rm, "Redirects").unwrap();
        assert!(fs::read_to_string(root.join(lib.notes.iter().find(|n| n.title == "Redirects").unwrap().path.clone())).unwrap().ends_with("---\n# Redirects\n\nOld paths move. #launch\n"));
        lib.set_starred(&rel3, true).unwrap();
        assert!(lib.get(&rel3).unwrap().starred);
        lib.set_starred(&rel3, false).unwrap();
        assert_eq!(fs::read_to_string(root.join(&rel3)).unwrap(), "");
        lib.trash(&rel3).unwrap();
        assert!(root.join(".trash/Groceries.md").exists());
        assert!(lib.get(&rel3).is_none());
    }

    #[test]
    fn save_keeps_conflicts() {
        let root = vault();
        let mut lib = Library::load(&root);
        let rel = "Inbox.md";
        let seen = lib.modified_of(rel);
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.join(rel), "---\ntitle: My inbox\n---\nChanged elsewhere\n").unwrap();
        let notice = lib.save(rel, "---\ntitle: My inbox\n---\nMine\n", Some(seen), None).unwrap();
        assert!(notice.is_some());
        assert_eq!(fs::read_to_string(root.join(rel)).unwrap(), "---\ntitle: My inbox\n---\nMine\n");
        let conflicts: Vec<_> = fs::read_dir(root.join(".tinynotes/conflicts")).unwrap().collect();
        assert_eq!(conflicts.len(), 1);
        // A normal save has no notice.
        let seen = lib.modified_of(rel);
        assert!(lib.save(rel, "---\ntitle: My inbox\n---\nMine again\n", Some(seen), None).unwrap().is_none());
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
