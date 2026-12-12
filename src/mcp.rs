//! `tinynotes mcp`: a small stdio MCP server agents use to search, read, create and update the
//! user's notes. Writes go straight into the Markdown files (same rules as the app); the desktop
//! app notices them within a couple of seconds. The app doesn't need to be running.

use crate::library::{self, Library, Res};
use crate::{links, search};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

const INSTRUCTIONS: &str = "TinyNotes is the user's Markdown notes library. Search before creating to avoid duplicates, and prefer updating an existing note. Organize with topics (write a subtopic as Parent/Child) and reuse existing topics from list_topics. A note can be in several topics. Never move or rename files; note paths are stable identifiers relative to the library. A note can be a slide deck in Marp format (marp: true in its front matter; create one with create_note slides=true) that the user presents from TinyNotes; present_slides opens it full screen when the user asks.";

/// How to write a Marp deck, for the tools that make one.
const MARP: &str = "Marp Markdown: slides are separated by a line with only ---. The first slide starts right after the front matter. Global settings go in the front matter, which TinyNotes keeps: theme (default, gaia or uncover), paginate: true, size (16:9 or 4:3), backgroundColor, color, header, footer. Per-slide settings are HTML comments such as <!-- _class: lead --> (a centered title slide in gaia and uncover), <!-- _paginate: false --> or <!-- _backgroundColor: #123 -->. Images: ![w:400](path) sizes one, ![bg](path) fills the background, ![bg right:40%](path) splits the slide. Paths are relative to the note's folder, or https URLs. Text inside <!-- --> that isn't a setting is a speaker note. Keep each slide short: a heading and a few bullets.";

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
        {"name":"list_notes","description":"List notes, newest first. Optionally only those in a topic (including its subtopics), only starred ones, or only slide decks.","inputSchema":{"type":"object","properties":{
            "topic":{"type":"string"},"starred":{"type":"boolean"},"slides":{"type":"boolean","description":"Only Marp slide decks."},"limit":{"type":"integer","minimum":1,"maximum":500}}}},
        {"name":"search_notes","description":"Full-text search over titles, aliases, tags and note text. Every word must match; title matches rank first.","inputSchema":{"type":"object","properties":{
            "query":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":200}},"required":["query"]}},
        {"name":"read_note","description":"Read a note's Markdown body, properties, topics and the notes that link to it. Give path, or title.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"title":{"type":"string"}}}},
        {"name":"create_note","description":"Create a new note at the library root. Search first: this fails if a note with the same title exists. Body is Markdown; [[Wikilinks]] to other notes are fine.","inputSchema":{"type":"object","properties":{
            "title":{"type":"string"},"body":{"type":"string"},"topics":topics.clone(),
            "slides":{"type":"boolean","description":format!("Make the note a Marp slide deck (adds marp: true to its front matter) that the user can present from TinyNotes. Write the body as slides. {MARP}")}},"required":["title"]}},
        {"name":"update_note","description":"Change a note: replace its body, or append a paragraph, retitle it, or add/remove topics. Front matter properties you don't change are kept.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"body":{"type":"string","description":"Replaces the whole body (front matter is kept)."},
            "append":{"type":"string","description":"Markdown added at the end of the note."},
            "title":{"type":"string"},"add_topics":topics.clone(),"remove_topics":topics,
            "slides":{"type":"boolean","description":"true makes the note a Marp slide deck (marp: true in its front matter); false makes it an ordinary note again."}},"required":["path"]}},
        {"name":"present_slides","description":"Open a Marp slide deck full screen in TinyNotes, starting TinyNotes if needed. Only when the user asks to present or see the slides. Give path, or title.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"title":{"type":"string"}}}},
        {"name":"star_note","description":"Star or unstar a note.","inputSchema":{"type":"object","properties":{
            "path":path,"starred":{"type":"boolean"}},"required":["path","starred"]}}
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
#[allow(clippy::too_many_arguments)]
fn update_text(raw: &str, rel: &str, body: Option<&str>, append: Option<&str>, add: &[String], remove: &[String], title: Option<&str>, slides: Option<bool>, client: &str) -> Res<String> {
    use crate::frontmatter as fm;
    let mut text = raw.to_string();
    if let Some(on) = slides {
        let now = library::parse(rel, &text, 0).marp;
        if on != now { text = fm::set(&text, "marp", on.then_some("true")); }
    }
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
            let slides = args["slides"].as_bool().unwrap_or(false);
            let n = limit(args, 50, 500);
            let out: Vec<Value> = lib.notes.iter()
                .filter(|x| topic.is_none_or(|t| lib.in_topic(x, t)))
                .filter(|x| !starred || x.starred)
                .filter(|x| !slides || x.marp)
                .take(n)
                .map(|x| json!({"path": x.path, "title": x.title, "topics": lib.effective_topics(x), "modified": x.modified, "agent": x.agent, "starred": x.starred, "slides": x.marp}))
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
            Ok(json!({"path": rel, "title": n.title, "topics": lib.effective_topics(n), "properties": props, "body": n.body,
                "backlinks": links::backlinks(lib, &rel).into_iter().map(|b| json!({"path": b.path, "title": b.title})).collect::<Vec<_>>()}))
        }
        "create_note" => {
            let title = str_arg(args, "title").map(str::trim).filter(|t| !t.is_empty()).ok_or("title is required")?;
            if let Some(existing) = lib.find_by_title(title) {
                return Err(format!("A note titled {title} already exists at {}. Update it with update_note instead.", existing.path));
            }
            let topics = strings(args, "topics")?;
            for t in &topics { library::valid_topic(t)?; }
            let slides = args["slides"].as_bool().unwrap_or(false);
            let rel = lib.create_with(title, str_arg(args, "body").unwrap_or(""), &topics, Some(client), slides)?;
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
            // Everything is checked above; the change is one read and one write under the lock,
            // so another agent's write can't land in between and nothing is half done.
            let slides = args["slides"].as_bool();
            lib.transact(&rel, |raw| update_text(raw, &rel, body, append, &add, &remove, title, slides, client))?;
            Ok(json!({"path": rel}))
        }
        "star_note" => {
            let rel = note_path(lib, args)?;
            let on = args["starred"].as_bool().ok_or("starred must be true or false")?;
            lib.set_starred(&rel, on, Some(client))?;
            Ok(json!({"path": rel}))
        }
        "present_slides" => {
            let rel = note_path(lib, args)?;
            if !lib.get(&rel).is_some_and(|n| n.marp) {
                return Err(format!("{rel} isn't a slide deck. Make it one with update_note slides=true first."));
            }
            crate::present::request(&rel, &lib.root.to_string_lossy())?;
            crate::launch::ensure_app_running();
            Ok(json!(format!("Presenting {rel} in TinyNotes. The user moves through it with the arrow keys and leaves with Esc.")))
        }
        _ => Err(format!("Unknown tool {name}.")),
    }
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
        assert!(run_tool("agent", &mut lib, "update_note", &json!({"path": "Plan.md", "append": "x", "add_topics": ["a, b"]})).is_err());
        assert_eq!(fs::read(root.join("Plan.md")).unwrap(), before);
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
