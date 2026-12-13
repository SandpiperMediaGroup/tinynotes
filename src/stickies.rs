//! Sticky note windows: opening them, placing a new one beside the note it came from, and
//! remembering which are open (and where) so they come back after a restart, like Windows
//! Sticky Notes.
//!
//! Kept free of note storage so TinyTasks can share it: the caller passes the path (the
//! window's identity) and its title. Remembered per computer and per library in
//! `~/.tinynotes/stickies.json`, not in the synced library, because screen positions only make
//! sense on the screen they were made on.

use crate::library::{self, Res};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Default size of a sticky note, in logical pixels.
const WIDTH: f64 = 340.0;
const HEIGHT: f64 = 360.0;
/// Space between a sticky note and the new one made from it, in logical pixels.
const GAP: f64 = 12.0;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub path: String,
    /// Outer position and inner size, in physical pixels.
    pub x: i32,
    pub y: i32,
    pub w: u32,
    /// Open height, also while the note is rolled up to its strip.
    pub h: u32,
    /// Rolled up to its title strip (see arrange.rs).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub collapsed: bool,
    /// Notes stacked behind this one, furthest first (see stacks.rs).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stack: Vec<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    /// Library folder → its open sticky notes, oldest first.
    #[serde(default)]
    libraries: BTreeMap<String, Vec<Entry>>,
}

static LOCK: Mutex<()> = Mutex::new(());
/// Open sticky window label → the note it shows now (a renamed note keeps its window).
static OPEN: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());
/// Rolled-up sticky window label → its open height (physical pixels).
static COLLAPSED: Mutex<BTreeMap<String, u32>> = Mutex::new(BTreeMap::new());
/// Sticky window label → the notes stacked behind its front note, furthest first.
static STACKS: Mutex<BTreeMap<String, Vec<String>>> = Mutex::new(BTreeMap::new());

/// The notes stacked behind a sticky window's front note, furthest first.
pub fn behind(label: &str) -> Vec<String> {
    STACKS.lock().ok().and_then(|m| m.get(label).cloned()).unwrap_or_default()
}

/// Sets which note is in front of a sticky window and which are stacked behind it, and saves it.
pub fn set_stack(window: &WebviewWindow, front: &str, stack: Vec<String>) {
    let old = path_of(window);
    if let Ok(mut m) = OPEN.lock() { m.insert(window.label().to_string(), front.to_string()); }
    if let Ok(mut m) = STACKS.lock() {
        if stack.is_empty() { m.remove(window.label()); } else { m.insert(window.label().to_string(), stack); }
    }
    // The saved entry is keyed by the front note, so a new front replaces the old entry.
    if let Some(old) = old.filter(|o| o != front) { forget(&old); }
    remember(window);
    changed(window.app_handle());
}

/// Every open sticky window holding a note, in front or stacked behind.
pub fn holder(app: &AppHandle, path: &str) -> Option<WebviewWindow> {
    if let Some(w) = window_for(app, path) { return Some(w); }
    let l = STACKS.lock().ok().and_then(|m| m.iter().find(|(_, s)| s.iter().any(|p| p == path)).map(|(l, _)| l.clone()))?;
    app.get_webview_window(&l)
}

/// A rolled-up sticky window's open height (physical pixels), or None when it is open.
pub fn rolled_up(label: &str) -> Option<u32> {
    COLLAPSED.lock().ok().and_then(|m| m.get(label).copied())
}

/// Notes that a sticky window was rolled up (with its open height) or opened again.
pub fn set_collapsed(window: &WebviewWindow, open_height: Option<u32>) {
    if let Ok(mut m) = COLLAPSED.lock() {
        match open_height { Some(h) => { m.insert(window.label().to_string(), h); } None => { m.remove(window.label()); } }
    }
    remember(window);
}

fn file() -> std::path::PathBuf {
    library::data_dir().join("stickies.json")
}

fn library_key() -> Option<String> {
    library::root().map(|r| r.to_string_lossy().into_owned())
}

/// Reads, changes and writes the current library's list.
fn update(f: impl FnOnce(&mut Vec<Entry>)) {
    if let Some(key) = library_key() { update_in(&key, f); }
}

/// Changes the saved list for one library. If `stickies.json` can't be read (damaged, locked,
/// half written by a sync), it is left as it is rather than replaced with only what's open now.
fn update_in(key: &str, f: impl FnOnce(&mut Vec<Entry>)) {
    if let Err(e) = try_update_in(key, f) { eprintln!("TinyNotes: sticky notes weren't remembered: {e}"); }
}

fn try_update_in(key: &str, f: impl FnOnce(&mut Vec<Entry>)) -> Res<()> {
    try_update_at(&file(), key, f)
}

fn try_update_at(file: &std::path::Path, key: &str, f: impl FnOnce(&mut Vec<Entry>)) -> Res<()> {
    let key = key.to_string();
    let _guard = LOCK.lock().map_err(|_| "busy".to_string())?;
    let mut saved = read_saved_at(file)?;
    let list = saved.libraries.entry(key.clone()).or_default();
    let before = list.clone();
    f(list);
    if *list == before { return Ok(()); }
    if list.is_empty() { saved.libraries.remove(&key); }
    let json = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
    library::atomic_write(file, &json)
}

/// `stickies.json`: empty when it doesn't exist yet, an error when it can't be read.
fn read_saved() -> Res<Saved> {
    read_saved_at(&file())
}

fn read_saved_at(file: &std::path::Path) -> Res<Saved> {
    match std::fs::read_to_string(file) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("{} can't be read: {e}", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(e) => Err(format!("Couldn't read {}: {e}", file.display())),
    }
}

fn saved_list() -> Vec<Entry> {
    library_key().map(|k| saved_in(&k)).unwrap_or_default()
}

fn saved_in(key: &str) -> Vec<Entry> {
    read_saved().ok().and_then(|s| s.libraries.get(key).cloned()).unwrap_or_default()
}

/// The window label for a note's sticky window.
pub fn label(path: &str) -> String {
    let h = path.bytes().fold(1469598103934665603u64, |h, b| (h ^ b as u64).wrapping_mul(1099511628211));
    format!("note-{h:016x}")
}

pub fn is_sticky(label: &str) -> bool {
    label.starts_with("note-")
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect()
}

/// Which note a sticky window shows now, falling back to the note it opened with.
pub fn path_of(window: &WebviewWindow) -> Option<String> {
    if let Some(p) = OPEN.lock().ok().and_then(|m| m.get(window.label()).cloned()) { return Some(p); }
    let url = window.url().ok()?;
    url.query_pairs().find(|(k, _)| k == "note").map(|(_, v)| v.into_owned())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect { pub x: i32, pub y: i32, pub w: i32, pub h: i32 }

impl Rect {
    fn overlaps(&self, o: &Rect) -> bool {
        self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }
    fn inside(&self, area: &Rect) -> bool {
        self.x >= area.x && self.y >= area.y && self.x + self.w <= area.x + area.w && self.y + self.h <= area.y + area.h
    }
}

/// Where a new sticky note goes, given the note it came from (`from`, outer rect), the screen
/// area it's on, the other sticky notes already open, and the spacing. Tries to the right of
/// `from`, then further right past other sticky notes, then to the left, and otherwise sits a
/// little down and to the right of `from`.
pub fn beside(from: Rect, area: Rect, taken: &[Rect], gap: i32) -> (i32, i32) {
    let (w, h) = (from.w, from.h);
    let y = from.y.clamp(area.y, (area.y + area.h - h).max(area.y));
    let free = |r: &Rect| r.inside(&area) && !taken.iter().any(|t| t.overlaps(r));
    let mut x = from.x + w + gap;
    while x + w <= area.x + area.w {
        let r = Rect { x, y, w, h };
        if free(&r) { return (x, y); }
        x += w + gap;
    }
    let mut x = from.x - gap - w;
    while x >= area.x {
        let r = Rect { x, y, w, h };
        if free(&r) { return (x, y); }
        x -= w + gap;
    }
    let step = gap * 3;
    let x = (from.x + step).clamp(area.x, (area.x + area.w - w).max(area.x));
    let y = (from.y + step).clamp(area.y, (area.y + area.h - h).max(area.y));
    (x, y)
}

fn outer_rect(w: &WebviewWindow) -> Option<Rect> {
    let p = w.outer_position().ok()?;
    let s = w.outer_size().ok()?;
    Some(Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 })
}

/// How a new sticky window is placed.
pub enum Place {
    /// Where the system puts new windows (opened from the main window).
    Default,
    /// Beside the sticky window it was made from, as a new note ready for its title.
    Beside(WebviewWindow),
    /// Beside a sticky window, as an existing note (taken out of a stack): not a new one.
    Next(WebviewWindow),
    /// Where it was before the app quit.
    Saved(Entry),
    /// With its top left at this screen point (physical pixels), as when dragged out of a stack.
    At(i32, i32),
}

/// Opens (or brings forward) the sticky window for a note. A note stacked behind another comes
/// to the front of its stack, so a note is never in two sticky windows.
pub fn open(app: &AppHandle, path: &str, title: &str, place: Place) -> Res<()> {
    open_window(app, path, title, place, true, true)
}

/// Like `open`, for an agent: the sticky note appears without taking the keyboard from whatever
/// the person is typing in.
pub fn open_quietly(app: &AppHandle, path: &str, title: &str, place: Place) -> Res<()> {
    open_window(app, path, title, place, true, false)
}

/// Shows a sticky window that's hidden or minimized without making it the active window, so
/// typing elsewhere carries on. One already showing is left as it is.
pub fn show_quietly(w: &WebviewWindow) {
    if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) { return; }
    // A window that can't take focus isn't activated as it's shown (Windows); it can be clicked
    // into again right after.
    let _ = w.set_focusable(false);
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focusable(true);
}

/// A physical screen point in the logical pixels of the screen it's on.
fn logical_at(app: &AppHandle, x: i32, y: i32) -> (f64, f64) {
    let scale = app.available_monitors().unwrap_or_default().into_iter().find(|m| {
        let (p, s) = (m.position(), m.size());
        x >= p.x && x < p.x + s.width as i32 && y >= p.y && y < p.y + s.height as i32
    }).map(|m| m.scale_factor()).unwrap_or(1.0);
    (x as f64 / scale, y as f64 / scale)
}

/// `show` false leaves a restored note out of sight until sticky notes are shown again. `focus`
/// false (an agent's request, or restoring at startup) never takes the keyboard.
fn open_window(app: &AppHandle, path: &str, title: &str, place: Place, show: bool, focus: bool) -> Res<()> {
    // Opening a sticky note while they're hidden brings them all back out.
    if show && !matches!(place, Place::Saved(_)) && crate::startup::stickies_hidden() {
        let _ = crate::arrange::set_stickies_visible(app.clone(), true);
    }
    if let Some(window) = holder(app, path) {
        if let Some(front) = path_of(&window).filter(|f| f != path) {
            let mut stack = behind(window.label());
            stack.retain(|p| p != path);
            stack.push(front);
            set_stack(&window, path, stack);
            let _ = app.emit("stack-changed", window.label());
        }
        if !focus { show_quietly(&window); return Ok(()); }
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    // A renamed note keeps its window's label, so a new note may need another one.
    let mut label = label(path);
    let mut n = 1;
    while app.get_webview_window(&label).is_some() { n += 1; label = format!("{}-{n}", self::label(path)); }
    let restoring = matches!(place, Place::Saved(_));
    let focus = focus && !restoring;
    let fresh = match &place { Place::Beside(_) => "&fresh=1", Place::Saved(e) if e.collapsed => "&collapsed=1", _ => "" };
    if let Ok(mut m) = OPEN.lock() { m.insert(label.clone(), path.to_string()); }
    if let (Place::Saved(e), Ok(mut m)) = (&place, STACKS.lock()) { if !e.stack.is_empty() { m.insert(label.clone(), e.stack.clone()); } }
    // Shown as it's made when it mustn't take focus: on Windows only a window that starts visible
    // and unfocused is shown without being activated, so it's made in its place already.
    let quiet = show && !focus;
    let mut builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(format!("index.html?note={}{fresh}", encode(path)).into()))
        .title(format!("{title} — TinyNotes"))
        .inner_size(WIDTH, HEIGHT)
        .min_inner_size(240.0, 180.0)
        .decorations(false)
        .shadow(true)
        // Sticky notes aren't taskbar windows; the main window is.
        .skip_taskbar(true)
        .visible(quiet)
        .focused(focus)
        .disable_drag_drop_handler();
    if quiet {
        let at = match &place { Place::At(x, y) => Some((*x, *y)), Place::Saved(e) => Some((e.x, e.y)), _ => None };
        if let Some((x, y)) = at { let (lx, ly) = logical_at(app, x, y); builder = builder.position(lx, ly); }
        if let Place::Saved(e) = &place {
            let (lx, ly) = logical_at(app, e.x, e.y);
            let scale = if lx != 0.0 { e.x as f64 / lx } else if ly != 0.0 { e.y as f64 / ly } else { 1.0 };
            builder = builder.inner_size(e.w as f64 / scale, e.h as f64 / scale);
        }
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    crate::corner::watch(&window);
    match place {
        Place::Default => {}
        Place::At(x, y) => { let _ = window.set_position(PhysicalPosition::new(x, y)); }
        Place::Beside(from) | Place::Next(from) => {
            if let (Some(src), Ok(size)) = (outer_rect(&from), from.inner_size()) {
                let _ = window.set_size(PhysicalSize::new(size.width, size.height));
                let scale = from.scale_factor().unwrap_or(1.0);
                let area = from.current_monitor().ok().flatten().map(|m| {
                    let a = m.work_area();
                    Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 }
                }).unwrap_or(Rect { x: src.x - 10_000, y: src.y - 10_000, w: 20_000, h: 20_000 });
                let me = window.label().to_string();
                let taken: Vec<Rect> = app.webview_windows().into_iter()
                    .filter(|(l, w)| is_sticky(l) && *l != me && w.is_visible().unwrap_or(false))
                    .filter_map(|(_, w)| outer_rect(&w)).collect();
                let (x, y) = beside(src, area, &taken, (GAP * scale).round() as i32);
                let _ = window.set_position(PhysicalPosition::new(x, y));
            }
        }
        Place::Saved(e) => {
            let _ = window.set_size(PhysicalSize::new(e.w, e.h));
            // Only go back to a spot that is still on a screen (a monitor may have gone away).
            let on_screen = app.available_monitors().unwrap_or_default().iter().any(|m| {
                let a = m.work_area();
                let area = Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 };
                // The top strip (where the note is dragged from) must be reachable.
                area.overlaps(&Rect { x: e.x + 8, y: e.y, w: (e.w as i32 - 16).max(1), h: 24 })
            });
            if on_screen { let _ = window.set_position(PhysicalPosition::new(e.x, e.y)); }
        }
    }
    if show && !quiet { window.show().map_err(|e| e.to_string())?; }
    if focus { let _ = window.set_focus(); }
    remember(&window);
    changed(app);
    Ok(())
}

/// Saves where a sticky window is now. Called when it opens, moves or is resized.
pub fn remember(window: &WebviewWindow) {
    if !is_sticky(window.label()) || window.is_minimized().unwrap_or(false) { return; }
    let (Some(path), Ok(pos), Ok(size)) = (path_of(window), window.outer_position(), window.inner_size()) else { return };
    let open_h = COLLAPSED.lock().ok().and_then(|m| m.get(window.label()).copied());
    let stack = behind(window.label());
    let entry = Entry { path, x: pos.x, y: pos.y, w: size.width, h: open_h.unwrap_or(size.height), collapsed: open_h.is_some(), stack };
    update(|list| match list.iter_mut().find(|e| e.path == entry.path) {
        Some(e) => *e = entry,
        None => list.push(entry),
    });
}

/// The user closed this sticky note: don't bring it back next time.
pub fn forget(path: &str) {
    update(|list| list.retain(|e| e.path != path));
}

#[cfg(test)]
fn forget_in(key: &str, path: &str) {
    update_in(key, |list| list.retain(|e| e.path != path));
}

pub fn forget_window(window: &WebviewWindow) {
    if let Some(p) = path_of(window) { forget(&p); }
}

/// A sticky window is gone (closed by the user, or the app is quitting).
/// Every note open as a sticky note, in front or stacked behind, hidden or not.
#[tauri::command]
pub fn open_sticky_notes() -> Vec<String> {
    let mut paths: Vec<String> = OPEN.lock().map(|m| m.values().cloned().collect()).unwrap_or_default();
    if let Ok(m) = STACKS.lock() { for v in m.values() { paths.extend(v.iter().cloned()); } }
    paths.sort();
    paths.dedup();
    paths
}

/// Tells the main window which notes are open as sticky notes changed (its Stickies view).
pub fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", "stickies-changed", ());
}

pub fn closed(label: &str) {
    if let Ok(mut m) = OPEN.lock() { m.remove(label); }
    if let Ok(mut m) = COLLAPSED.lock() { m.remove(label); }
    if let Ok(mut m) = STACKS.lock() { m.remove(label); }
}

/// The sticky window showing a note, if one is open.
pub fn window_for(app: &AppHandle, path: &str) -> Option<WebviewWindow> {
    let l = OPEN.lock().ok().and_then(|m| m.iter().find(|(_, p)| *p == path).map(|(l, _)| l.clone()))?;
    app.get_webview_window(&l)
}

/// A note was renamed (its file moved), so its saved sticky follows it.
pub fn renamed(old: &str, new: &str) {
    if let Ok(mut m) = OPEN.lock() { for p in m.values_mut().filter(|p| *p == old) { *p = new.to_string(); } }
    if let Ok(mut m) = STACKS.lock() { for p in m.values_mut().flatten().filter(|p| *p == old) { *p = new.to_string(); } }
    if let Some(key) = library_key() { renamed_in(&key, old, new); }
}

fn renamed_in(key: &str, old: &str, new: &str) {
    if old == new { return; }
    update_in(key, |list| for e in list.iter_mut() {
        if e.path == old { e.path = new.to_string(); }
        for p in e.stack.iter_mut().filter(|p| *p == old) { *p = new.to_string(); }
    });
}

/// Reopens the sticky notes that were open when the app last quit. `title` looks up a note's
/// title, or None if the note is gone (then it's forgotten). With `show` false they come back
/// hidden (they were hidden when the app quit). If none of the saved notes can be found, the
/// library is more likely not there yet (a drive still mounting) than every note deleted, so
/// nothing is forgotten and this returns false to be tried again later.
pub fn restore(app: &AppHandle, title: impl Fn(&str) -> Option<String>, show: bool) -> bool {
    let saved = saved_list();
    if !saved.is_empty() && !saved.iter().any(|e| title(&e.path).is_some() || e.stack.iter().any(|p| title(p).is_some())) {
        return false;
    }
    for mut e in saved {
        e.stack.retain(|p| title(p).is_some());
        // The front note is gone but others were stacked behind it: the nearest comes forward.
        if title(&e.path).is_none() {
            if let Some(next) = e.stack.pop() { forget(&e.path); e.path = next; }
        }
        match title(&e.path) {
            Some(t) => { let _ = open_window(app, &e.path.clone(), &t, Place::Saved(e), show, false); }
            None => forget(&e.path),
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect { x: 0, y: 0, w: 1920, h: 1040 };

    #[test]
    fn new_note_goes_to_the_right() {
        let from = Rect { x: 100, y: 200, w: 340, h: 360 };
        assert_eq!(beside(from, SCREEN, &[from], 12), (452, 200));
    }

    #[test]
    fn skips_past_notes_already_there() {
        let from = Rect { x: 100, y: 200, w: 340, h: 360 };
        let next = Rect { x: 452, y: 200, w: 340, h: 360 };
        assert_eq!(beside(from, SCREEN, &[from, next], 12), (804, 200));
    }

    #[test]
    fn goes_left_at_the_right_edge() {
        let from = Rect { x: 1500, y: 100, w: 340, h: 360 };
        assert_eq!(beside(from, SCREEN, &[from], 12), (1148, 100));
    }

    #[test]
    fn steps_down_when_the_row_is_full() {
        let from = Rect { x: 10, y: 100, w: 900, h: 360 };
        let other = Rect { x: 922, y: 100, w: 900, h: 360 };
        assert_eq!(beside(from, SCREEN, &[from, other], 12), (46, 136));
    }

    #[test]
    fn stays_on_screen_near_the_bottom() {
        let from = Rect { x: 100, y: 900, w: 340, h: 360 };
        assert_eq!(beside(from, SCREEN, &[], 12).1, 1040 - 360);
    }

    #[test]
    fn remembers_per_library_and_follows_renames() {
        std::env::set_var("TINYNOTES_DATA_DIR", std::env::temp_dir().join("tinynotes-test-data"));
        let key = format!("/test/library-{}-{}", std::process::id(), library::now_ms());
        let other = format!("{key}-other");
        update_in(&key, |l| l.push(Entry { path: "a.md".into(), x: 1, y: 2, w: 3, h: 4 , collapsed: false, stack: vec![] }));
        update_in(&key, |l| l.push(Entry { path: "b.md".into(), x: 5, y: 6, w: 7, h: 8 , collapsed: false, stack: vec![] }));
        update_in(&other, |l| l.push(Entry { path: "b.md".into(), x: 0, y: 0, w: 1, h: 1 , collapsed: false, stack: vec![] }));
        renamed_in(&key, "a.md", "c.md");
        forget_in(&key, "b.md");
        assert_eq!(saved_in(&key), vec![Entry { path: "c.md".into(), x: 1, y: 2, w: 3, h: 4 , collapsed: false, stack: vec![] }]);
        assert_eq!(saved_in(&other).len(), 1);
        forget_in(&key, "c.md");
        forget_in(&other, "b.md");
        assert!(saved_in(&key).is_empty());
    }

    #[test]
    fn a_damaged_file_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("tinynotes-stickies-bad-{}-{}", std::process::id(), library::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("stickies.json");
        std::fs::write(&f, "{\"libraries\": {\"/x\": [").unwrap();
        assert!(try_update_at(&f, "/x", |l| l.push(Entry { path: "a.md".into(), x: 0, y: 0, w: 1, h: 1, collapsed: false, stack: vec![] })).is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{\"libraries\": {\"/x\": [");
        std::fs::remove_file(&f).unwrap();
        try_update_at(&f, "/x", |l| l.push(Entry { path: "a.md".into(), x: 0, y: 0, w: 1, h: 1, collapsed: false, stack: vec![] })).unwrap();
        assert_eq!(read_saved_at(&f).unwrap().libraries["/x"].len(), 1);
    }

    #[test]
    fn renames_reach_stacked_notes() {
        std::env::set_var("TINYNOTES_DATA_DIR", std::env::temp_dir().join("tinynotes-test-data"));
        let key = format!("/test/stacks-{}-{}", std::process::id(), library::now_ms());
        update_in(&key, |l| l.push(Entry { path: "a.md".into(), x: 1, y: 2, w: 3, h: 4, collapsed: false, stack: vec!["b.md".into(), "c.md".into()] }));
        renamed_in(&key, "b.md", "d.md");
        assert_eq!(saved_in(&key)[0].stack, vec!["d.md".to_string(), "c.md".to_string()]);
        update_in(&key, |l| l.clear());
    }
}
