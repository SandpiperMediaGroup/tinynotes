//! `tinynotes mcp`: a small stdio MCP server agents use to search, read, create and update the
//! user's notes. Writes go straight into the Markdown files (same rules as the app); the desktop
//! app notices them within a couple of seconds. The app doesn't need to be running.

use crate::library::{self, Library, Res};
use crate::{links, search};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

const INSTRUCTIONS: &str = "TinyNotes is the user's Markdown notes library. Search before creating to avoid duplicates, and prefer updating an existing note. Organize with topics (write a subtopic as Parent/Child) and reuse existing topics from list_topics. A note can be in several topics. Never move or rename files; note paths are stable identifiers relative to the library.";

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
            "tools/call" if !crate::assistants::access_on() => Ok(text(crate::assistants::off_message().to_string(), true)),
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
        {"name":"read_note","description":"Read a note's Markdown body, properties, topics and the notes that link to it. Give path, or title.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"title":{"type":"string"}}}},
        {"name":"create_note","description":"Create a new note at the library root. Search first: this fails if a note with the same title exists. Body is Markdown; [[Wikilinks]] to other notes are fine.","inputSchema":{"type":"object","properties":{
            "title":{"type":"string"},"body":{"type":"string"},"topics":topics.clone()},"required":["title"]}},
        {"name":"update_note","description":"Change a note: replace its body, or append a paragraph, retitle it, or add/remove topics. Front matter properties you don't change are kept.","inputSchema":{"type":"object","properties":{
            "path":path.clone(),"body":{"type":"string","description":"Replaces the whole body (front matter is kept)."},
            "append":{"type":"string","description":"Markdown added at the end of the note."},
            "title":{"type":"string"},"add_topics":topics.clone(),"remove_topics":topics},"required":["path"]}},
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
            let rel = lib.create(title, str_arg(args, "body").unwrap_or(""), &topics, Some(client))?;
            Ok(json!({"path": rel}))
        }
        "update_note" => {
            let mut rel = note_path(lib, args)?;
            let body = str_arg(args, "body");
            let append = str_arg(args, "append");
            if body.is_some() && append.is_some() { return Err("Give body (replace) or append, not both.".into()); }
            let add = strings(args, "add_topics")?;
            let remove = strings(args, "remove_topics")?;
            for t in &add { library::valid_topic(t)?; }
            if body.is_some() || append.is_some() {
                let raw = lib.raw(&rel)?;
                let sp = crate::frontmatter::split(&raw);
                let head = &raw[..raw.len() - sp.body.len()];
                let new_body = match (body, append) {
                    (Some(b), _) => b.to_string(),
                    (_, Some(a)) => {
                        let mut s = sp.body.trim_end().to_string();
                        if !s.is_empty() { s.push_str("\n\n"); }
                        s.push_str(a.trim_end());
                        s
                    }
                    _ => unreachable!(),
                };
                let mut text = format!("{head}{new_body}");
                if !text.ends_with('\n') { text.push('\n'); }
                lib.save(&rel, &text, None, Some(client))?;
            }
            if !add.is_empty() || !remove.is_empty() {
                let mut ts = lib.get(&rel).map(|n| n.topics.clone()).unwrap_or_default();
                ts.retain(|t| !remove.iter().any(|r| r.trim().eq_ignore_ascii_case(t)));
                ts.extend(add);
                lib.set_topics(&rel, &ts, Some(client))?;
            }
            if let Some(t) = str_arg(args, "title") {
                rel = lib.set_title(&rel, t)?;
            }
            Ok(json!({"path": rel}))
        }
        "star_note" => {
            let rel = note_path(lib, args)?;
            let on = args["starred"].as_bool().ok_or("starred must be true or false")?;
            lib.set_starred(&rel, on)?;
            Ok(json!({"path": rel}))
        }
        _ => Err(format!("Unknown tool {name}.")),
    }
}
