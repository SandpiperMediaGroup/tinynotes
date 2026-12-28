//! `tinynotes mcp`: a small stdio MCP server agents use to search, read, create and update the
//! user's notes. Writes go straight into the Markdown files (same rules as the app); the desktop
//! app notices them within a couple of seconds. The app doesn't need to be running.

use crate::library::{self, Library, Res};
use crate::{links, search};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

const INSTRUCTIONS: &str = "TinyNotes is the user's Markdown notes library. Search before creating to avoid duplicates, and prefer updating an existing note. Organize with topics (write a subtopic as Parent/Child) and reuse existing topics from list_topics. A note can be in several topics. Never move or rename files; note paths are stable identifiers relative to the library. The sticky note tools (list_stickies and the others) change windows on the user's screen: use them only when the user asks to put something on a sticky note or to look at or organize their sticky notes.";

pub fn run() {
    let mut client = String::from("agent");
    let mut lib: Option<Library> = None;
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                reply(&mut out, json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":e.to_string()}}));
                continue;
            }
        };
        let Some(id) = msg.get("id").cloned() else { continue }; // notifications need no reply
        let method = msg["method"].as_str().unwrap_or("");
        let params = &msg["params"];
        let result = match method {
            "initialize" => {
                if let Some(name) = params["clientInfo"]["name"].as_str() {
                    client = name.to_string();
                }
                Ok(json!({
                    "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "tinynotes", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": INSTRUCTIONS
                }))
            }
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": tools() })),
            "tools/call" if !crate::assistants::access_on() => Ok(text(crate::assistants::off_message(), true)),
            "tools/call" => Ok(call(&client, &mut lib, params)),
            _ => Err(json!({"code": -32601, "message": format!("method not found: {method}")})),
        };
        let resp = match result {
            Ok(r) => json!({"jsonrpc":"2.0","id":id,"result":r}),
            Err(e) => json!({"jsonrpc":"2.0","id":id,"error":e}),
        };
        reply(&mut out, resp);
    }
}

fn reply(out: &mut impl Write, v: Value) {
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

fn tools() -> Value {
    let path = json!({"type":"string","description":"The note's path relative to the library, as returned by list_notes or search_notes (e.g. \"Projects/Launch day notes.md\")."});
    let topics = json!({"type":"array","items":{"type":"string"},"description":"Topic names. Write a subtopic as Parent/Child."});
    json!([
        {"name":"list_topics","description":"List every topic and subtopic with how many notes each holds (subtopics included).","inputSchema":{"type":"object","properties":{}}},
        {"name":"list_notes","description":"List notes, newest first. Optionally only those in a topic (including its subtopics) or only starred ones.","inputSchema":{"type":"object","properties":{
            "topic":{"type":"string"},"starred":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":500}}}},
        {"name":"search_notes","description":"Full-text search over titles, aliases, tags and note text. Every word must match; title matches rank first.","inputSchema":{"type":"object","properties":{
            "query":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200}},"required":["query"]}},
        {"name":"read_note","description":"Read a note's Markdown body, properties, topics, the notes that link to it, and its revision (pass that to update_note when replacing the body). Give path, or title.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"title":{"type":"string"}}}},
        {"name":"create_note","description":"Create a new note at the library root. Search first: this fails if a note with the same title exists. Body is Markdown; [[Wikilinks]] to other notes are fine.","inputSchema":{"type":"object","properties":{
            "title":{"type":"string"},"body":{"type":"string"},"topics":topics.clone()},"required":["title"]}},
        {"name":"update_note","description":"Change a note: replace its body, or append a paragraph, retitle it, add/remove topics, or set its sticky note color. Front matter properties you don't change are kept.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"body":{"type":"string","description":"Replaces the whole body (front matter is kept). Needs revision."},
            "revision":{"type":"string","description":"The revision read_note gave. Required with body: if the note changed since (someone typing in it, say), nothing is replaced and you're asked to read it again."},
            "append":{"type":"string","description":"Markdown added at the end of the note."},
            "title":{"type":"string"},"add_topics":topics.clone(),"remove_topics":topics,
            "color":{"type":"string","enum":["yellow","green","pink","purple","blue","gray","theme"],"description":"The note's sticky note color; theme goes back to the theme's."}},"required":["path"]}},
        {"name":"star_note","description":"Star or unstar a note.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"starred":{"type":"boolean"}},"required":["path","starred"]}},
        {"name":"trash_note","description":"Move a note to the trash (.trash in the notes folder, where the user can get it back). Its sticky note closes. Only when the user asks to delete a note.","annotations":{"destructiveHint":true},"inputSchema":{"type":"object","properties":{
            "path":path.clone()},"required":["path"]}},
        {"name":"list_stickies","description":"See the user's sticky notes: each sticky note window on their desktop, top to bottom, with its front note, the notes stacked behind it (furthest first), where it is and its size, and the screens' usable areas. Positions and sizes are logical pixels. Read a note's text with read_note. Use the sticky note tools only when the user asks about their sticky notes.","annotations":{"readOnlyHint":true},"inputSchema":{"type":"object","properties":{}}},
        {"name":"open_sticky","description":"Put a note on the user's desktop as a sticky note, or bring its sticky note forward (to the front of its stack). For \"put that on a sticky note\", find the note with search_notes (or make it with create_note) and then open it here. Without x and y it goes beside the other sticky notes. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"title":{"type":"string"},"x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number","minimum":240},"height":{"type":"number","minimum":180}}}},
        {"name":"move_sticky","description":"Move or resize the sticky note window holding a note (a stack moves as one). Give any of x, y (its top left), width and height, in logical pixels; see list_stickies for the screens. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number","minimum":240},"height":{"type":"number","minimum":180}},"required":["path"]}},
        {"name":"arrange_stickies","description":"Line up every sticky note in rows from the top right of the screen, keeping their sizes and reading order (the same as Arrange Sticky Notes in the app). Only when the user asks.","inputSchema":{"type":"object","properties":{}}},
        {"name":"stack_stickies","description":"Stack notes into one sticky note window: the first in front, the rest behind it in the order given. Uses the window of the first of them that's already a sticky note; notes that aren't sticky notes yet join the stack. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "paths":{"type":"array","items":{"type":"string"},"minItems":2,"description":"Note paths, front first."}},"required":["paths"]}},
        {"name":"unstack_sticky","description":"Take a note out of its stack as its own sticky note, beside the stack. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "path":path.clone()},"required":["path"]}},
        {"name":"close_sticky","description":"Close a note's sticky note (only that note, when it's in a stack). The note itself stays in the library. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "path":path},"required":["path"]}},
        {"name":"show_stickies","description":"Hide every sticky note, or show them all again. Only when the user asks.","inputSchema":{"type":"object","properties":{
            "visible":{"type":"boolean"}},"required":["visible"]}}
    ])
}

fn text(s: impl Into<String>, is_error: bool) -> Value {
    json!({"content":[{"type":"text","text":s.into()}],"isError":is_error})
}

fn call(client: &str, lib: &mut Option<Library>, params: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or("");
    let args = &params["arguments"];
    let root = match library::require_root() {
        Ok(r) => r,
        Err(e) => return text(e, true),
    };
    if lib.as_ref().is_none_or(|l| l.root != root) {
        *lib = Some(Library::load(&root));
    } else if let Some(l) = lib.as_mut() {
        l.refresh();
    }
    let lib = lib.as_mut().unwrap();
    let result = run_tool(client, lib, name, args);
    if result.is_ok() && ["create_note", "update_note", "star_note"].contains(&name) {
        crate::launch::ensure_app_running();
    }
    match result {
        Ok(v) => text(if v.is_string() { v.as_str().unwrap().to_string() } else { serde_json::to_string_pretty(&v).unwrap_or_default() }, false),
        Err(e) => text(e, true),
    }
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args[key].as_str()
}

fn strings(args: &Value, key: &str) -> Res<Vec<String>> {
    match &args[key] {
        Value::Null => Ok(Vec::new()),
        Value::Array(a) => a.iter().map(|v| v.as_str().map(String::from).ok_or_else(|| format!("{key} must be a list of strings"))).collect(),
        Value::String(s) => Ok(vec![s.clone()]),
        _ => Err(format!("{key} must be a list of strings")),
    }
}

fn limit(args: &Value, default: u64, max: u64) -> usize {
    args["limit"].as_u64().unwrap_or(default).clamp(1, max) as usize
}

fn note_path(lib: &Library, args: &Value) -> Res<String> {
    if let Some(p) = str_arg(args, "path") {
        library::check_rel(p)?;
        return lib.get(p).map(|n| n.path.clone()).ok_or_else(|| format!("No note at {p}. Use search_notes to find it."));
    }
    if let Some(t) = str_arg(args, "title") {
        return lib.find_by_title(t).map(|n| n.path.clone())
            .or_else(|| links::resolve(lib, t, ""))
            .ok_or_else(|| format!("No note titled {t}. Use search_notes to find it."));
    }
    Err("Give the note's path (or title).".into())
}

/// The new text of a note for update_note. The path never changes: a new title goes in the
/// `title` property (and a leading `# Title` heading), never the file name.
#[allow(clippy::too_many_arguments)]
fn update_text(raw: &str, rel: &str, body: Option<&str>, append: Option<&str>, add: &[String], remove: &[String], title: Option<&str>, client: &str) -> Res<String> {
    use crate::frontmatter as fm;
    let mut text = raw.to_string();
    if body.is_some() || append.is_some() {
        let sp = fm::split(&text);
        let nl = sp.nl;
        let mut head = text[..text.len() - sp.body.len()].to_string();
        // A closing fence at the very end of the file has no newline yet.
        if !head.is_empty() && !head.ends_with('\n') { head.push_str(nl); }
        let with_nl = |s: &str| if nl == "\r\n" { s.replace("\r\n", "\n").replace('\n', "\r\n") } else { s.to_string() };
        let new_body = match (body, append) {
            (Some(b), _) => with_nl(b),
            (_, Some(a)) => {
                // Keep the existing body exactly; add only the line breaks needed for a new paragraph.
                let mut s = sp.body.to_string();
                if !s.trim().is_empty() {
                    if !s.ends_with('\n') { s.push_str(nl); }
                    if !(s.ends_with("\n\n") || s.ends_with("\n\r\n")) { s.push_str(nl); }
                }
                s.push_str(&with_nl(a.trim_end()));
                s
            }
            _ => unreachable!(),
        };
        text = format!("{head}{new_body}");
        if !text.ends_with('\n') { text.push_str(nl); }
    }
    if !add.is_empty() || !remove.is_empty() {
        let props = fm::split(&text).block.map(fm::props).unwrap_or_default();
        let mut ts = fm::list(&props, "topics");
        ts.retain(|t| !remove.iter().any(|r| r.trim().eq_ignore_ascii_case(t.trim())));
        ts.extend(add.iter().cloned());
        let mut clean = Vec::new();
        for t in &ts { clean.push(library::valid_topic(t)?); }
        let clean = library::clean_topics(&clean);
        text = fm::set(&text, "topics", (!clean.is_empty()).then(|| fm::list_value(&clean)).as_deref());
    }
    if let Some(t) = title {
        let old = library::parse(rel, &text, 0).title;
        if old != t {
            text = library::retitle_heading(&text, &old, t);
            text = library::title_prop(&text, rel, t);
        }
    }
    if text != raw && !client.is_empty() { text = fm::set(&text, "agent", Some(&fm::scalar(client))); }
    Ok(text)
}

fn run_tool(client: &str, lib: &mut Library, name: &str, args: &Value) -> Res<Value> {
    match name {
        "list_topics" => Ok(json!(lib.topics().into_iter().map(|t| json!({"name": t.name, "count": t.count})).collect::<Vec<_>>())),
        "list_notes" => {
            let topic = str_arg(args, "topic");
            let starred = args["starred"].as_bool().unwrap_or(false);
            let n = limit(args, 50, 500);
            let out: Vec<Value> = lib.notes.iter()
                .filter(|x| topic.is_none_or(|t| lib.in_topic(x, t)))
                .filter(|x| !starred || x.starred)
                .take(n)
                .map(|x| json!({"path": x.path, "title": x.title, "topics": lib.effective_topics(x), "modified": x.modified, "agent": x.agent, "starred": x.starred}))
                .collect();
            Ok(json!(out))
        }
        "search_notes" => {
            let q = str_arg(args, "query").ok_or("query is required")?;
            let hits = search::search(lib, q, limit(args, 20, 200));
            Ok(json!(hits.into_iter().map(|h| json!({"path": h.path, "title": h.title, "topics": h.topics,
                "snippet": format!("{}{}{}", h.snippet.pre, h.snippet.hit, h.snippet.post)})).collect::<Vec<_>>()))
        }
        "read_note" => {
            let rel = note_path(lib, args)?;
            let n = lib.get(&rel).unwrap();
            let props: serde_json::Map<String, Value> = lib.props(&rel)?.into_iter().map(|p| (p.key, json!(p.text))).collect();
            let (_, revision, _) = lib.read_for_display(&rel)?;
            Ok(json!({"path": rel, "title": n.title, "topics": lib.effective_topics(n), "properties": props, "body": n.body, "revision": revision,
                "backlinks": links::backlinks(lib, &rel).into_iter().map(|b| json!({"path": b.path, "title": b.title})).collect::<Vec<_>>()}))
        }
        "create_note" => {
            let title = str_arg(args, "title").map(str::trim).filter(|t| !t.is_empty()).ok_or("title is required")?;
            if let Some(existing) = lib.find_by_title(title) {
                return Err(format!("A note titled {title} already exists at {}. Update it with update_note instead.", existing.path));
            }
            let topics = strings(args, "topics")?;
            for t in &topics { library::valid_topic(t)?; }
            let rel = lib.create(title, str_arg(args, "body").unwrap_or(""), &topics, Some(client))?;
            Ok(json!({"path": rel}))
        }
        "update_note" => {
            let rel = note_path(lib, args)?;
            let body = str_arg(args, "body");
            let append = str_arg(args, "append");
            if body.is_some() && append.is_some() { return Err("Give body (replace) or append, not both.".into()); }
            let add = strings(args, "add_topics")?;
            let remove = strings(args, "remove_topics")?;
            for t in &add { library::valid_topic(t)?; }
            let title = match str_arg(args, "title").map(str::trim) {
                Some("") => return Err("A note needs a title.".into()),
                t => t,
            };
            // Replacing the whole body from an older read would wipe whatever was saved since
            // (a person typing in the note), so it needs the revision that read gave.
            let color = match str_arg(args, "color").map(|c| c.trim().to_lowercase()) {
                None => None,
                Some(c) if c == "theme" || c.is_empty() => Some(None),
                Some(c) if library::STICKY_COLORS.contains(&c.as_str()) => Some(Some(c)),
                Some(_) => return Err(format!("color must be one of {}, or theme.", library::STICKY_COLORS.join(", "))),
            };
            let revision = str_arg(args, "revision");
            if body.is_some() && revision.is_none() {
                return Err("Replacing the body needs the revision from read_note. Read the note, then send its revision with the new body.".into());
            }
            // Everything is checked above; the change is one read and one write under the lock,
            // so another agent's write can't land in between and nothing is half done.
            lib.transact(&rel, |raw| {
                if let Some(r) = revision.filter(|_| body.is_some()) {
                    if library::revision(raw.as_bytes()) != r {
                        return Err("This note changed since you read it (someone may be editing it). Read it again and redo your change, keeping theirs.".into());
                    }
                }
                let text = update_text(raw, &rel, body, append, &add, &remove, title, client)?;
                Ok(match &color {
                    Some(c) => {
                        let new = crate::frontmatter::set(&text, "color", c.as_deref());
                        if new != text && !client.is_empty() { crate::frontmatter::set(&new, "agent", Some(&crate::frontmatter::scalar(client))) } else { new }
                    }
                    None => text,
                })
            })?;
            Ok(json!({"path": rel}))
        }
        "star_note" => {
            let rel = note_path(lib, args)?;
            let on = args["starred"].as_bool().ok_or("starred must be true or false")?;
            lib.set_starred(&rel, on, Some(client))?;
            Ok(json!({"path": rel}))
        }
        "trash_note" => {
            let rel = note_path(lib, args)?;
            // Its sticky note closes first (saving anything typed in it), when the app is running.
            if crate::launch::app_alive() { let _ = crate::agent_stickies::ask("close", json!({"path": rel})); }
            lib.trash(&rel)?;
            Ok(json!({"trashed": rel}))
        }
        "list_stickies" | "open_sticky" | "move_sticky" | "arrange_stickies" | "stack_stickies" | "unstack_sticky" | "close_sticky" | "show_stickies" => stickies(lib, name, args),
        _ => Err(format!("Unknown tool {name}.")),
    }
}

/// The sticky note tools: the running app does the work (see agent_stickies.rs); here the notes
/// are checked first and the answer gets their titles.
fn stickies(lib: &Library, name: &str, args: &Value) -> Res<Value> {
    use crate::agent_stickies::ask;
    let title = |p: &str| lib.get(p).map(|n| n.title.clone()).unwrap_or_default();
    let geometry = |mut v: Value| {
        for k in ["x", "y", "width", "height"] { if let Some(n) = args[k].as_f64() { v[k] = json!(n); } }
        v
    };
    let answer = match name {
        "list_stickies" => ask("list", json!({}))?,
        "open_sticky" => { let p = note_path(lib, args)?; ask("open", geometry(json!({"path": p, "title": title(&p)})))? }
        "move_sticky" => { let p = note_path(lib, args)?; ask("move", geometry(json!({"path": p})))? }
        "arrange_stickies" => ask("arrange", json!({}))?,
        "stack_stickies" => {
            let mut paths = Vec::new();
            for p in strings(args, "paths")? { paths.push(note_path(lib, &json!({"path": p}))?); }
            let titles: serde_json::Map<String, Value> = paths.iter().map(|p| (p.clone(), json!(title(p)))).collect();
            ask("stack", json!({"paths": paths, "titles": titles}))?
        }
        "unstack_sticky" => { let p = note_path(lib, args)?; ask("unstack", json!({"path": p, "title": title(&p)}))? }
        "close_sticky" => { let p = note_path(lib, args)?; ask("close", json!({"path": p}))? }
        _ => ask("show", json!({"visible": args["visible"].as_bool().ok_or("visible must be true or false")?}))?,
    };
    Ok(with_titles(answer, &title))
}

/// The sticky notes list with each note's title beside its path.
fn with_titles(mut v: Value, title: &dyn Fn(&str) -> String) -> Value {
    let note = |p: &Value| json!({"path": p, "title": title(p.as_str().unwrap_or(""))});
    if let Some(list) = v["stickies"].as_array_mut() {
        for s in list {
            s["front"] = note(&s["front"]);
            if let Some(b) = s["behind"].as_array() { s["behind"] = json!(b.iter().map(note).collect::<Vec<_>>()); }
        }
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::temp_library;
    use std::fs;

    #[test]
    fn a_rejected_update_changes_nothing() {
        let root = temp_library(&[("Plan.md", "---\ntopics: [A]\n---\nBody  \n")]);
        let mut lib = Library::load(&root);
        let before = fs::read(root.join("Plan.md")).unwrap();
        assert!(run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "body": "New", "title": "  "})).is_err());
        assert!(run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "body": "New"})).is_err(), "a body replace needs a revision");
        assert!(run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "append": "x", "add_topics": ["a, b"]})).is_err());
        assert_eq!(fs::read(root.join("Plan.md")).unwrap(), before);
    }

    #[test]
    fn a_body_replace_from_a_stale_read_changes_nothing() {
        let root = temp_library(&[("Plan.md", "Old\n")]);
        let mut lib = Library::load(&root);
        let read = run_tool("agent", &mut lib, "read_note", &json!({"path": "Plan.md"})).unwrap();
        let rev = read["revision"].as_str().unwrap().to_string();
        // A person types in the note meanwhile.
        fs::write(root.join("Plan.md"), "Old\nTyped by a person\n").unwrap();
        lib.refresh();
        assert!(run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "body": "Rewritten", "revision": rev})).is_err());
        assert_eq!(fs::read_to_string(root.join("Plan.md")).unwrap(), "Old\nTyped by a person\n");
        let fresh = run_tool("agent", &mut lib, "read_note", &json!({"path": "Plan.md"})).unwrap();
        run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "body": "Rewritten", "revision": fresh["revision"]})).unwrap();
        assert!(fs::read_to_string(root.join("Plan.md")).unwrap().ends_with("Rewritten\n"));
    }

    #[test]
    fn one_update_is_one_write_and_keeps_the_path() {
        let root = temp_library(&[("Plan.md", "---\ntopics: [A]\n---\n# Plan\n\nLine with a hard break  \n")]);
        let mut lib = Library::load(&root);
        let r = run_tool("bot", &mut lib, "update_note", &json!({"path": "Plan.md", "append": "More", "title": "Roadmap", "add_topics": ["B"], "remove_topics": ["a"]})).unwrap();
        assert_eq!(r["path"], "Plan.md");
        assert_eq!(fs::read_to_string(root.join("Plan.md")).unwrap(),
            "---\ntopics: [B]\ntitle: Roadmap\nagent: bot\n---\n# Roadmap\n\nLine with a hard break  \n\nMore\n");
    }

    #[test]
    fn appends_keep_crlf_and_a_closing_fence_at_the_end() {
        let root = temp_library(&[("W.md", "---\r\na: 1\r\n---\r\nOne\r\n"), ("F.md", "---\na: 1\n---")]);
        let mut lib = Library::load(&root);
        run_tool("bot", &mut lib, "update_note", &json!({"path": "W.md", "append": "Two\nThree"})).unwrap();
        assert_eq!(fs::read_to_string(root.join("W.md")).unwrap(), "---\r\na: 1\r\nagent: bot\r\n---\r\nOne\r\n\r\nTwo\r\nThree\r\n");
        run_tool("bot", &mut lib, "update_note", &json!({"path": "F.md", "append": "Hi"})).unwrap();
        assert_eq!(fs::read_to_string(root.join("F.md")).unwrap(), "---\na: 1\nagent: bot\n---\nHi\n");
    }

    #[test]
    fn concurrent_appends_all_land() {
        let root = temp_library(&[("Log.md", "Start\n")]);
        let handles: Vec<_> = (0..8).map(|i| {
            let root = root.clone();
            std::thread::spawn(move || {
                let mut lib = Library::load(&root);
                run_tool("bot", &mut lib, "update_note", &json!({"path": "Log.md", "append": format!("Entry {i}")})).unwrap();
            })
        }).collect();
        for h in handles { h.join().unwrap(); }
        let text = fs::read_to_string(root.join("Log.md")).unwrap();
        for i in 0..8 { assert!(text.contains(&format!("Entry {i}")), "missing entry {i} in {text}"); }
    }
}
