//! Over other apps while recording: a small bar with the recording's time and buttons, the picker
//! that marks a screen or an area of it, and what shows around that area while a clip records.
//!
//! The bar shows whenever the main window isn't in front. The picker reads every screen the moment
//! Screenshot is clicked and shows those pictures to mark an area in, so what's in the note is what
//! was there then, menus and all. Neither is ever in a picture.
use crate::library::Res;
use crate::recorder::{Plan, Shot};
use crate::film::{self, Place};
use crate::screen::{self, Area, Picture};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const BAR: &str = "recorder-bar";
const WIDTH: f64 = 436.0;
const HEIGHT: f64 = 48.0;
/// From the top of the screen.
const TOP: f64 = 22.0;

// ---- the bar ----

/// One look at a time, and the last one asked for counts.
static LOOK: Mutex<()> = Mutex::new(());
static ASKED: AtomicU64 = AtomicU64::new(0);

/// A recording began or ended, or the main window came forward or went back.
pub fn refresh(app: &AppHandle) {
    let mine = ASKED.fetch_add(1, SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150)); // a click often moves the focus twice
        let _one = LOOK.lock().unwrap_or_else(|e| e.into_inner());
        if ASKED.load(SeqCst) == mine { look(&app); }
    });
}

fn look(app: &AppHandle) {
    let bar = app.get_webview_window(BAR);
    if !crate::recording::active() {
        if let Some(w) = bar { screen::close(&w); }
        return;
    }
    let in_front = app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(true));
    let wanted = !in_front && !picking();
    match bar {
        Some(w) if wanted => screen::show(&w, false),
        Some(w) => screen::hide(&w),
        None if wanted => { if let Err(e) = open(app) { eprintln!("the recording bar: {e}"); } }
        None => {}
    }
}

fn open(app: &AppHandle) -> Res<()> {
    let w = WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("bar.html".into()))
        .title("TinyNotes recording").inner_size(WIDTH, HEIGHT)
        // GTK makes a fixed window at least 200 high.
        .resizable(cfg!(target_os = "linux")).maximizable(false).minimizable(false)
        .decorations(false).shadow(true).always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
        .focusable(false).focused(false).accept_first_mouse(true).content_protected(true).visible(false)
        .disable_drag_drop_handler().build().map_err(|e| e.to_string())?;
    if let Some(m) = monitor(app) {
        let (p, z, s) = (*m.position(), *m.size(), m.scale_factor());
        let _ = w.set_position(PhysicalPosition::new(p.x + ((z.width as f64 - WIDTH * s) / 2.0) as i32, p.y + (TOP * s) as i32));
    }
    screen::float(&w, false);
    screen::show(&w, false);
    Ok(())
}

/// The screen with the pointer: that's where someone is working.
fn monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    app.cursor_position().ok().and_then(|c| app.monitor_from_point(c.x, c.y).ok().flatten()).or_else(|| app.primary_monitor().ok().flatten())
}

// ---- the picker ----

struct Pick { dir: PathBuf, plan: Plan, t: f64, screens: HashMap<String, (Picture, Place)>, front: isize }
static PICK: Mutex<Option<Pick>> = Mutex::new(None);
/// From the click until it's done or cancelled.
static PICKING: AtomicBool = AtomicBool::new(false);

fn pick<R>(f: impl FnOnce(&mut Option<Pick>) -> R) -> R { f(&mut PICK.lock().unwrap_or_else(|e| e.into_inner())) }
fn picking() -> bool { PICKING.load(SeqCst) }

/// Screenshot was clicked, or Clip. Returns once the picker is on its way.
#[tauri::command(async)]
pub fn take_screenshot(app: AppHandle, clip: Option<bool>) -> Res<()> {
    let (dir, plan, t) = crate::recording::current().ok_or("Nothing is being recorded.")?;
    if PICKING.swap(true, SeqCst) { return Ok(()); }
    let begun = begin(&app, dir, plan, t, clip == Some(true));
    if begun.is_err() { end(&app); }
    begun
}

fn begin(app: &AppHandle, dir: PathBuf, plan: Plan, t: f64, clip: bool) -> Res<()> {
    screen::allowed()?;
    let front = screen::front();
    // Windows leaves the bar out of pictures by itself; elsewhere it has to be gone first.
    if let Some(bar) = app.get_webview_window(BAR) {
        screen::hide(&bar);
        if !cfg!(windows) { std::thread::sleep(Duration::from_millis(120)); }
    }
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let mut screens = HashMap::new();
    for (i, m) in monitors.iter().enumerate() {
        let (p, z) = (*m.position(), *m.size());
        let whole = Area { x: 0, y: 0, width: z.width, height: z.height };
        screens.insert(format!("pick-{i}"), (screen::read(app, m)?, Place { x: p.x, y: p.y, width: z.width, height: z.height, scale: m.scale_factor(), area: whole }));
    }
    if screens.is_empty() { return Err("The screen couldn’t be read.".into()); }
    pick(|p| *p = Some(Pick { dir, plan, t, screens, front }));
    let filming = clipping();
    let page = if filming { "pick.html?still" } else if clip { "pick.html?clip" } else { "pick.html" };
    for (i, m) in monitors.iter().enumerate() {
        let (p, z, s) = (*m.position(), *m.size(), m.scale_factor());
        let w = WebviewWindowBuilder::new(app, format!("pick-{i}"), WebviewUrl::App(page.into()))
            .title("Screenshot").inner_size(z.width as f64 / s, z.height as f64 / s).position(p.x as f64 / s, p.y as f64 / s)
            .decorations(false).shadow(false).always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
            .accept_first_mouse(true).content_protected(filming).visible(false).disable_drag_drop_handler().build().map_err(|e| e.to_string())?;
        // Again in the screen's own pixels: the first may have been read at another screen's scale.
        let _ = w.set_position(p);
        let _ = w.set_size(z);
        screen::float(&w, true);
    }
    Ok(())
}

/// The picture for a picker window, for `screen://` in it. Nothing for any other window.
pub fn picture(label: &str) -> Option<Vec<u8>> { pick(|p| Some(p.as_ref()?.screens.get(label)?.0.bmp())) }

/// A picker has drawn its picture, so showing it changes nothing but the light.
#[tauri::command(async)]
pub fn pick_ready(window: WebviewWindow) {
    if !picking() { return; }
    let app = window.app_handle();
    let here = monitor(app).is_some_and(|m| window.outer_position().is_ok_and(|p| p == *m.position()));
    let only = pick(|p| p.as_ref().is_some_and(|p| p.screens.len() == 1));
    screen::show(&window, true);
    if here || only { return; }
    // The keyboard goes to the one with the pointer, whichever was ready first.
    let there = app.webview_windows().into_values().find(|w| w.label().starts_with("pick-") && w.is_visible().unwrap_or(false)
        && monitor(app).is_some_and(|m| w.outer_position().is_ok_and(|p| p == *m.position())));
    if let Some(w) = there { screen::show(&w, true); }
}

#[tauri::command(async)]
pub fn cancel_screenshot(app: AppHandle) { end(&app); }

/// Closes the picker, and gives back what was marked in.
fn end(app: &AppHandle) -> Option<Pick> {
    let pick = pick(Option::take);
    if let Some(p) = &pick { screen::give_back(app, p.front); }
    for (label, w) in app.webview_windows() { if label.starts_with("pick-") { screen::close(&w); } }
    PICKING.store(false, SeqCst);
    refresh(app);
    pick
}

/// Takes `area` of the window's screen, or all of it, into the note. `name` is the file's name; the
/// window knows the local time.
#[tauri::command(async)]
pub fn finish_screenshot(app: AppHandle, window: WebviewWindow, area: Option<Area>, name: String) {
    let label = window.label().to_string();
    let Some(mut pick) = end(&app) else { return };
    let Some((picture, _)) = pick.screens.remove(&label) else { return };
    if let Err(e) = keep(&app, &pick, &picture, area, &name) { let _ = app.emit("screenshot-failed", e); }
}

fn keep(app: &AppHandle, pick: &Pick, picture: &Picture, area: Option<Area>, name: &str) -> Res<()> {
    let png = picture.png(area)?;
    into_note(app, &pick.dir, &pick.plan, pick.t, |root, note| crate::images::save(root, note, &format!("{name}.png"), &png))
}

/// `save` puts the file beside the note and gives its link, which goes into the note and into the
/// recording's list of what was taken when.
fn into_note(app: &AppHandle, dir: &Path, plan: &Plan, t: f64, save: impl Fn(&Path, &str) -> Res<String>) -> Res<()> {
    // The note may have been renamed since the recording began.
    let plan = Plan::read(dir).unwrap_or_else(|_| plan.clone());
    let (link, file) = crate::app::in_library(app, &plan.library, |l| {
        let link = save(&l.root, &plan.note)?;
        let folder = plan.note.rsplit_once('/').map_or(String::new(), |(d, _)| format!("{d}/"));
        let file = format!("{folder}{}", crate::images::percent_decode(&link));
        Ok((link, file))
    })?;
    let before = crate::recorder::shots(dir, &plan);
    crate::recorder::add_shot(dir, &plan, &Shot { t, file })?;
    let changed = crate::app::in_library(app, &plan.library, |l| crate::transcripts::add_shot(l, &plan.note, &plan.file, &before, &link))?;
    crate::app::changed_notes(app, &changed, false);
    Ok(())
}


// ---- clips ----

const PILL: &str = "clip-bar";
const PILL_SIZE: (f64, f64) = (172.0, 44.0);

struct Clip { stop: Sender<()>, /** In the recording's time, once there's a picture. */ began: f64 }
/// From the click until it's in the note.
static CLIP: Mutex<Option<Clip>> = Mutex::new(None);
fn clip<R>(f: impl FnOnce(&mut Option<Clip>) -> R) -> R { f(&mut CLIP.lock().unwrap_or_else(|e| e.into_inner())) }

pub fn clipping() -> bool { clip(|c| c.is_some()) }
pub fn clip_began() -> Option<f64> { clip(|c| c.as_ref().map(|c| c.began)) }

/// Clips are made here and moved into the notes folder whole.
fn unfinished() -> PathBuf { crate::library::data_dir().join("clips") }

/// Records `area` of the picker's screen, or all of it.
#[tauri::command(async)]
pub fn record_clip(app: AppHandle, window: WebviewWindow, area: Option<Area>, name: String) {
    let label = window.label().to_string();
    let Some(mut pick) = end(&app) else { return };
    let Some((picture, mut place)) = pick.screens.remove(&label) else { return };
    if let Some(a) = area {
        // Marked in the picture's pixels, which are the screen's unless the system says otherwise.
        let (kx, ky) = (place.width as f64 / picture.width as f64, place.height as f64 / picture.height as f64);
        let (x, y) = (((a.x as f64 * kx) as u32).min(place.width - 1), ((a.y as f64 * ky) as u32).min(place.height - 1));
        place.area = Area { x, y, width: ((a.width as f64 * kx) as u32).clamp(1, place.width - x), height: ((a.height as f64 * ky) as u32).clamp(1, place.height - y) };
    }
    let (stop, stopped) = channel();
    let began = crate::recording::time().map_or(pick.t, |t| t.0);
    if !clip(|c| if c.is_some() { false } else { *c = Some(Clip { stop, began }); true }) { return; }
    std::thread::spawn(move || {
        let made = make_clip(&app, &pick, place, &name, &stopped);
        clip(|c| *c = None);
        if let Err(e) = made { let _ = app.emit("screenshot-failed", e); }
    });
}

fn make_clip(app: &AppHandle, pick: &Pick, place: Place, name: &str, stop: &Receiver<()>) -> Res<()> {
    std::fs::create_dir_all(unfinished()).map_err(|e| e.to_string())?;
    let file = unfinished().join(format!("{}.mp4", crate::library::now_ms()));
    // The picker is off the screen by then.
    std::thread::sleep(Duration::from_millis(200));
    let outline = screen::outline(app, &place).ok();
    if let Err(e) = open_pill(app, &place) { eprintln!("the clip's bar: {e}"); }
    let (made, result) = film::run(place, &file, &screen::numbers(app, |l| ![BAR, PILL].contains(&l) && !l.starts_with("pick-")), stop, crate::recording::time);
    if let Some(o) = outline { screen::end_outline(app, o); }
    if let Some(w) = app.get_webview_window(PILL) { screen::close(&w); }
    // What there is goes into the note, also when it broke off.
    let kept = made.map_or(Ok(()), |m| into_note(app, &pick.dir, &pick.plan, m.t, |root, note| crate::images::save_clip(root, note, &format!("{name}.mp4"), &file)));
    let _ = std::fs::remove_file(&file);
    result.and(kept)
}

/// The clip's time and Stop clip, under the area, over it, or in it where there's no room.
fn open_pill(app: &AppHandle, p: &Place) -> Res<()> {
    if let Some(old) = app.get_webview_window(PILL) { screen::close(&old); }
    let (w, h) = PILL_SIZE;
    let win = WebviewWindowBuilder::new(app, PILL, WebviewUrl::App("clip.html".into()))
        .title("TinyNotes clip").inner_size(w, h)
        .resizable(cfg!(target_os = "linux")).maximizable(false).minimizable(false)
        .decorations(false).shadow(true).always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
        .focusable(false).focused(false).accept_first_mouse(true).content_protected(true).visible(false)
        .disable_drag_drop_handler().build().map_err(|e| e.to_string())?;
    let _ = win.set_position(beside(p, (w * p.scale) as i32, (h * p.scale) as i32));
    screen::float(&win, false);
    screen::show(&win, false);
    Ok(())
}

fn beside(p: &Place, w: i32, h: i32) -> PhysicalPosition<i32> {
    let gap = (12.0 * p.scale) as i32;
    let (left, top, bottom) = (p.x + p.area.x as i32, p.y + p.area.y as i32, p.y + (p.area.y + p.area.height) as i32);
    let x = (left + (p.area.width as i32 - w) / 2).clamp(p.x + gap, (p.x + p.width as i32 - w - gap).max(p.x + gap));
    let y = if bottom + gap + h <= p.y + p.height as i32 { bottom + gap } else if top - gap - h >= p.y { top - gap - h } else { bottom - gap - h };
    PhysicalPosition::new(x, y)
}

#[tauri::command]
pub fn stop_clip() { clip(|c| if let Some(c) = c { let _ = c.stop.send(()); }); }

/// Stops it and waits until it's in the note. Not from the main thread.
pub fn finish_clip() {
    stop_clip();
    let start = std::time::Instant::now();
    while clipping() && start.elapsed() < Duration::from_secs(60) { std::thread::sleep(Duration::from_millis(20)); }
}

/// On start: a clip that was cut short can't be played.
pub fn init() {
    for f in std::fs::read_dir(unfinished()).into_iter().flatten().flatten() { let _ = std::fs::remove_file(f.path()); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_clips_bar_stands_where_there_is_room() {
        let at = |x, y, width, height| { let p = beside(&Place { x: 100, y: 0, width: 1000, height: 800, scale: 1.0, area: Area { x, y, width, height } }, 172, 44); (p.x, p.y) };
        assert_eq!(at(200, 100, 400, 300), (414, 412));
        assert_eq!(at(0, 500, 60, 280), (112, 444), "over it, and on this screen");
        assert_eq!(at(0, 0, 1000, 800), (514, 744), "in it");
    }
}
