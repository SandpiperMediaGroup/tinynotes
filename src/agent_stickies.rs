//! Sticky notes for agents: when the user asks their AI app to read, tidy or stack their sticky
//! notes. There's no button for it. The `tinynotes mcp` server is its own process and can't reach
//! the app's windows, so it leaves a request in `~/.tinynotes/sticky-requests/` and the running
//! app answers it there. Only the user's own account can write that folder, and the app checks
//! the AI access switch again before acting.
//!
//! Positions and sizes are logical pixels on the user's desktop (as the screens list says).

use crate::library::Res;
use crate::stickies::{self, is_sticky, path_of, Place, Rect};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

/// Requests and replies older than this are left over from an agent that gave up.
const STALE: Duration = Duration::from_secs(60);

fn dir() -> PathBuf {
    crate::library::data_dir().join("sticky-requests")
}

// ---- the MCP server's side ----

/// Asks the running app to do `op` with the sticky notes and waits for its answer. Starts the
/// app (quietly) when it isn't running.
pub fn ask(op: &str, args: Value) -> Res<Value> {
    let wait = if crate::launch::app_alive() { 10 } else {
        crate::launch::ensure_app_running();
        30
    };
    ask_in(&dir(), json!({"op": op, "args": args}), Duration::from_secs(wait))
        .map_err(|e| if e.is_empty() {
            "TinyNotes didn't answer. Sticky notes can only be changed while TinyNotes is running; ask the user to open it.".to_string()
        } else { e })
}

/// Writes the request and waits for the reply. An empty error means no answer came in time.
fn ask_in(dir: &Path, request: Value, wait: Duration) -> Res<Value> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let id = format!("{}-{nanos}", std::process::id());
    let ask = dir.join(format!("{id}.json"));
    write_whole(&ask, &request.to_string())?;
    let answer = dir.join(format!("{id}.reply"));
    let start = Instant::now();
    loop {
        if let Ok(text) = std::fs::read_to_string(&answer) {
            let _ = std::fs::remove_file(&answer);
            let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            return match v.get("error").and_then(Value::as_str) {
                Some(e) => Err(e.to_string()),
                None => Ok(v["ok"].clone()),
            };
        }
        if start.elapsed() > wait {
            let _ = std::fs::remove_file(&ask);
            return Err(String::new());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Written beside, then moved into place, so the other side never reads half a file.
fn write_whole(path: &Path, text: &str) -> Res<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

// ---- the app's side ----

/// Answers agents' sticky note requests while the app runs.
pub fn serve(app: AppHandle) {
    let _ = std::fs::create_dir_all(dir());
    std::thread::spawn(move || loop {
        serve_once(&dir(), |req| {
            if !crate::assistants::access_on() { return Err(crate::assistants::off_message()); }
            handle(&app, req)
        });
        std::thread::sleep(Duration::from_millis(250));
    });
}

fn old(path: &Path) -> bool {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
        .and_then(|t| t.elapsed().ok()).is_some_and(|age| age > STALE)
}

fn serve_once(dir: &Path, f: impl Fn(&Value) -> Res<Value>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for path in entries.flatten().map(|e| e.path()) {
        match path.extension().and_then(|e| e.to_str()) {
            Some("json") => {
                let stale = old(&path);
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                if std::fs::remove_file(&path).is_err() || stale { continue; }
                let result = serde_json::from_str::<Value>(&text).map_err(|e| e.to_string()).and_then(|r| f(&r));
                let reply = match result { Ok(v) => json!({"ok": v}), Err(e) => json!({"error": e}) };
                let _ = write_whole(&path.with_extension("reply"), &reply.to_string());
            }
            // Answers nobody picked up.
            Some("reply") | Some("tmp") if old(&path) => { let _ = std::fs::remove_file(&path); }
            _ => {}
        }
    }
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Res<&'a str> {
    args[key].as_str().filter(|s| !s.is_empty()).ok_or_else(|| format!("{key} is required"))
}

fn handle(app: &AppHandle, req: &Value) -> Res<Value> {
    let args = &req["args"];
    match req["op"].as_str().unwrap_or("") {
        "list" => return Ok(list(app)),
        "open" => open(app, str_arg(args, "path")?, str_arg(args, "title")?, args)?,
        "close" => close(app, str_arg(args, "path")?)?,
        "move" => {
            let w = stickies::holder(app, str_arg(args, "path")?).ok_or(NOT_OPEN)?;
            place(app, &w, args)?;
        }
        "arrange" => crate::arrange::arrange_stickies(app.clone())?,
        "stack" => stack(app, args)?,
        "unstack" => unstack(app, str_arg(args, "path")?, str_arg(args, "title")?)?,
        "show" => crate::arrange::set_stickies_visible(app.clone(), args["visible"].as_bool().unwrap_or(true))?,
        op => return Err(format!("Unknown sticky note request: {op}")),
    }
    // Let the windows settle (a stack reloads its front note) before saying where they are.
    std::thread::sleep(Duration::from_millis(200));
    Ok(list(app))
}

const NOT_OPEN: &str = "That note isn't open as a sticky note. Use list_stickies to see which are.";

fn sticky_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| is_sticky(l)).map(|(_, w)| w).collect()
}

/// Every sticky note window, top to bottom and left to right, and the screens they're on.
fn list(app: &AppHandle) -> Value {
    let mut notes: Vec<(i32, i32, Value)> = sticky_windows(app).into_iter().filter_map(|w| {
        let front = path_of(&w)?;
        let scale = w.scale_factor().unwrap_or(1.0);
        let p = w.outer_position().ok()?.to_logical::<f64>(scale);
        let s = w.outer_size().ok().filter(|s| s.width > 0).or_else(|| w.inner_size().ok())?.to_logical::<f64>(scale);
        let (x, y) = (p.x.round() as i32, p.y.round() as i32);
        Some((y, x, json!({
            "front": front,
            // Furthest first, as their title strips show above the front note.
            "behind": stickies::behind(w.label()),
            "x": x, "y": y, "width": s.width.round(), "height": s.height.round(),
            "rolled_up": stickies::rolled_up(w.label()).is_some(),
            "showing": w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false),
        })))
    }).collect();
    notes.sort_by_key(|(y, x, _)| (*y, *x));
    let screens: Vec<Value> = app.available_monitors().unwrap_or_default().iter().map(|m| {
        let s = m.scale_factor();
        let a = m.work_area();
        let p = a.position.to_logical::<f64>(s);
        let z = a.size.to_logical::<f64>(s);
        json!({"x": p.x.round(), "y": p.y.round(), "width": z.width.round(), "height": z.height.round()})
    }).collect();
    json!({"hidden": crate::startup::stickies_hidden(), "screens": screens, "stickies": notes.into_iter().map(|(_, _, v)| v).collect::<Vec<_>>()})
}

/// A desktop point in logical pixels, in the physical pixels of the screen it's on.
fn physical(app: &AppHandle, x: f64, y: f64) -> (i32, i32) {
    let monitors = app.available_monitors().unwrap_or_default();
    let scale = monitors.iter().find(|m| {
        let s = m.scale_factor();
        let (p, z) = (m.position().to_logical::<f64>(s), m.size().to_logical::<f64>(s));
        x >= p.x && x < p.x + z.width && y >= p.y && y < p.y + z.height
    }).or(monitors.first()).map(|m| m.scale_factor()).unwrap_or(1.0);
    ((x * scale).round() as i32, (y * scale).round() as i32)
}

/// Moves and sizes a sticky window to what the request gives (any of x, y, width, height).
fn place(app: &AppHandle, w: &WebviewWindow, args: &Value) -> Res<()> {
    let e = |e: tauri::Error| e.to_string();
    let scale = w.scale_factor().unwrap_or(1.0);
    let (x, y) = (args["x"].as_f64(), args["y"].as_f64());
    if x.is_some() || y.is_some() {
        let p = w.outer_position().map_err(e)?.to_logical::<f64>(scale);
        let (x, y) = (x.unwrap_or(p.x), y.unwrap_or(p.y));
        let (px, py) = physical(app, x, y);
        w.set_position(PhysicalPosition::new(px, py)).map_err(e)?;
    }
    let (width, height) = (args["width"].as_f64(), args["height"].as_f64());
    if width.is_some() || height.is_some() {
        if stickies::rolled_up(w.label()).is_some() { return Err("That sticky note is rolled up to its title strip, so it can't be resized.".into()); }
        let s = w.inner_size().map_err(e)?.to_logical::<f64>(scale);
        w.set_size(LogicalSize::new(width.unwrap_or(s.width).max(240.0), height.unwrap_or(s.height).max(180.0))).map_err(e)?;
    }
    stickies::remember(w);
    Ok(())
}

/// Opens a note as a sticky note (or brings its sticky note forward, to the front of its stack).
/// Without a position it goes beside the other sticky notes rather than on top of them.
fn open(app: &AppHandle, path: &str, title: &str, args: &Value) -> Res<()> {
    if let Some(w) = stickies::holder(app, path) {
        if path_of(&w).as_deref() != Some(path) { to_front(app, &w, path); }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return place(app, &w, args);
    }
    let at = match (args["x"].as_f64(), args["y"].as_f64()) {
        (Some(x), Some(y)) => Some(physical(app, x, y)),
        _ => free_spot(app),
    };
    stickies::open(app, path, title, at.map(|(x, y)| Place::At(x, y)).unwrap_or(Place::Default))?;
    match stickies::window_for(app, path) {
        Some(w) => place(app, &w, &json!({"width": args["width"], "height": args["height"]})),
        None => Ok(()),
    }
}

/// Beside the last sticky note, where nothing else is.
fn free_spot(app: &AppHandle) -> Option<(i32, i32)> {
    let rect = |w: &WebviewWindow| -> Option<Rect> {
        let p = w.outer_position().ok()?;
        let s = w.outer_size().ok().filter(|s| s.width > 0).or_else(|| w.inner_size().ok())?;
        Some(Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 })
    };
    let showing: Vec<WebviewWindow> = sticky_windows(app).into_iter().filter(|w| w.is_visible().unwrap_or(false)).collect();
    let from = showing.last()?;
    let src = rect(from)?;
    let monitor = from.current_monitor().ok().flatten()?;
    let a = monitor.work_area();
    let area = Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 };
    let taken: Vec<Rect> = showing.iter().filter_map(rect).collect();
    let gap = (12.0 * from.scale_factor().unwrap_or(1.0)).round() as i32;
    Some(stickies::beside(src, area, &taken, gap))
}

/// Brings a note stacked behind to the front of its stack.
fn to_front(app: &AppHandle, w: &WebviewWindow, path: &str) {
    let Some(front) = path_of(w) else { return };
    let mut behind = stickies::behind(w.label());
    behind.retain(|p| p != path);
    behind.push(front);
    stickies::set_stack(w, path, behind);
    let _ = app.emit("stack-changed", w.label());
}

fn close(app: &AppHandle, path: &str) -> Res<()> {
    let w = stickies::holder(app, path).ok_or(NOT_OPEN)?;
    // In a stack only that note leaves; the others stay.
    if crate::stacks::let_go(app, path) { return Ok(()); }
    w.close().map_err(|e| e.to_string())
}

/// Puts notes in one sticky window, the first in front and the rest behind it in the order given.
/// It's the window of the first of them that's open already (so it stays where the user had it);
/// the others' sticky notes close, saving what was typed first.
fn stack(app: &AppHandle, args: &Value) -> Res<()> {
    let mut paths: Vec<String> = args["paths"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| seen.insert(p.clone()));
    if paths.len() < 2 { return Err("Give at least two notes to stack.".into()); }
    let front = paths[0].clone();
    let target = match paths.iter().find_map(|p| stickies::holder(app, p)) {
        Some(w) => w,
        None => {
            let title = args["titles"][&front].as_str().unwrap_or("");
            open(app, &front, title, &json!({}))?;
            stickies::window_for(app, &front).ok_or("Couldn't open the sticky note.")?
        }
    };
    // Take the notes out of any other sticky windows.
    for p in &paths {
        let Some(h) = stickies::holder(app, p) else { continue };
        if h.label() == target.label() { continue; }
        if crate::stacks::let_go(app, p) { continue; }
        if !crate::app::flush_windows(app, &[h.label().to_string()]).is_empty() {
            return Err(format!("The sticky note for {p} has edits that couldn't be saved, so it wasn't stacked."));
        }
        stickies::forget(p);
        stickies::closed(h.label());
        let _ = h.destroy();
    }
    let mut behind: Vec<String> = stickies::behind(target.label());
    behind.extend(path_of(&target));
    behind.retain(|p| !paths.contains(p));
    behind.extend(paths[1..].iter().rev().cloned());
    stickies::set_stack(&target, &front, behind);
    let _ = app.emit("stack-changed", target.label());
    let _ = target.unminimize();
    let _ = target.show();
    let _ = target.set_focus();
    Ok(())
}

fn unstack(app: &AppHandle, path: &str, title: &str) -> Res<()> {
    let w = stickies::holder(app, path).ok_or(NOT_OPEN)?;
    if stickies::behind(w.label()).is_empty() { return Err("That sticky note isn't in a stack.".into()); }
    tauri::async_runtime::block_on(crate::stacks::unstack(app.clone(), w, path.to_string(), title.to_string(), None, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_gets_its_answer() {
        let dir = std::env::temp_dir().join(format!("tinynotes-sticky-requests-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let server = dir.clone();
        let t = std::thread::spawn(move || for _ in 0..50 {
            serve_once(&server, |r| match r["op"].as_str() { Some("list") => Ok(json!({"stickies": []})), _ => Err("nope".into()) });
            std::thread::sleep(Duration::from_millis(50));
        });
        assert_eq!(ask_in(&dir, json!({"op": "list"}), Duration::from_secs(5)).unwrap(), json!({"stickies": []}));
        assert_eq!(ask_in(&dir, json!({"op": "x"}), Duration::from_secs(5)).unwrap_err(), "nope");
        t.join().unwrap();
        // Nothing is left behind.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_answer_takes_the_request_back() {
        let dir = std::env::temp_dir().join(format!("tinynotes-sticky-quiet-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(ask_in(&dir, json!({"op": "list"}), Duration::from_millis(200)).unwrap_err(), "");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
