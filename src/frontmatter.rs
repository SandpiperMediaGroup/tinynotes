//! Front matter, read and edited line by line so a note's other properties keep their exact text.
//!
//! Obsidian and other tools write many YAML shapes. TinyNotes only needs to *read* simple ones
//! (scalars and lists) and to *write* the few keys it owns (`topics`, `starred`, `agent`, `title`).
//! Writing a key replaces just that key's lines; every other line stays byte-for-byte.

/// A note split into its front matter block (without the `---` fences) and its body.
pub struct Split<'a> {
    /// The lines between the fences, or `None` when the note has no front matter.
    pub block: Option<&'a str>,
    pub body: &'a str,
    /// Newline style of the file, so edits don't mix `\r\n` and `\n`.
    pub nl: &'static str,
    /// Where `block` starts in the text: just after the opening fence line.
    pub block_start: usize,
}

pub fn split(text: &str) -> Split<'_> {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let t = text.strip_prefix('\u{feff}').unwrap_or(text);
    let after = match t.strip_prefix("---\r\n").or_else(|| t.strip_prefix("---\n")) {
        Some(rest) => rest,
        None => return Split { block: None, body: text, nl, block_start: 0 },
    };
    let block_start = text.len() - after.len();
    // The closing fence: a line that is exactly `---` (or `...`).
    let mut offset = 0;
    for line in after.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\r', '\n']);
        if bare == "---" || bare == "..." {
            let block = &after[..offset];
            let body = &after[offset + line.len()..];
            return Split { block: Some(block), body, nl, block_start };
        }
        offset += line.len();
    }
    Split { block: None, body: text, nl, block_start: 0 }
}

/// A property as written: its key and its value as display text, plus list items if it is a list.
#[derive(Debug, Clone, PartialEq)]
pub struct Prop {
    pub key: String,
    pub text: String,
    pub list: Option<Vec<String>>,
}

fn unquote(s: &str) -> String {
    let s = s.trim();
    if s.len() >= 2 && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\''))) {
        let inner = &s[1..s.len() - 1];
        if s.starts_with('"') { inner.replace("\\\"", "\"").replace("\\\\", "\\") } else { inner.replace("''", "'") }
    } else {
        s.to_string()
    }
}

/// Splits `[a, "b, c", d]` into items, honoring quotes.
fn inline_list(s: &str) -> Vec<String> {
    let inner = s.trim().trim_start_matches('[').trim_end_matches(']');
    let mut items = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in inner.chars() {
        match (quote, ch) {
            (None, '"') | (None, '\'') => { quote = Some(ch); cur.push(ch); }
            (Some(q), c) if c == q => { quote = None; cur.push(ch); }
            (None, ',') => { items.push(unquote(&cur)); cur.clear(); }
            _ => cur.push(ch),
        }
    }
    if !cur.trim().is_empty() { items.push(unquote(&cur)); }
    items.into_iter().filter(|s| !s.is_empty()).collect()
}

/// A block sequence item (`- x`, or a bare `-`), as opposed to a key that starts with a hyphen.
fn is_item(line: &str) -> bool {
    let t = line.trim_end_matches(['\r', '\n']);
    t == "-" || t.starts_with("- ") || t.starts_with("-\t")
}

fn key_of(line: &str) -> Option<(&str, &str)> {
    if line.starts_with([' ', '\t', '#']) || is_item(line) { return None; }
    let (k, v) = line.split_once(':')?;
    let k = k.trim();
    if k.is_empty() || k.contains(' ') && !k.starts_with('"') { return None; }
    Some((k.trim_matches('"'), v))
}

/// Top-level properties, in file order.
pub fn props(block: &str) -> Vec<Prop> {
    let mut out: Vec<Prop> = Vec::new();
    for raw in block.lines() {
        let line = raw.trim_end_matches('\r');
        if let Some((k, v)) = key_of(line) {
            let v = v.trim();
            let list = v.starts_with('[').then(|| inline_list(v));
            let text = match &list { Some(l) => l.join(", "), None => unquote(v) };
            out.push(Prop { key: k.to_string(), text, list });
        } else if let Some(last) = out.last_mut() {
            let t = line.trim_start();
            if let Some(item) = t.strip_prefix("- ").or_else(|| (t == "-").then_some("")) {
                let item = unquote(item);
                let list = last.list.get_or_insert_with(Vec::new);
                if !item.is_empty() { list.push(item); }
                last.text = list.join(", ");
            } else if !t.is_empty() && !t.starts_with('#') {
                // A folded scalar or a nested map: show it as text.
                if !last.text.is_empty() { last.text.push(' '); }
                last.text.push_str(t);
            }
        }
    }
    out
}

pub fn get<'a>(props: &'a [Prop], key: &str) -> Option<&'a Prop> {
    props.iter().find(|p| p.key.eq_ignore_ascii_case(key))
}

/// A list property; a plain comma-separated string counts too.
pub fn list(props: &[Prop], key: &str) -> Vec<String> {
    match get(props, key) {
        Some(Prop { list: Some(l), .. }) => l.clone(),
        Some(p) if !p.text.is_empty() => p.text.split(',').map(|s| unquote(s)).filter(|s| !s.is_empty()).collect(),
        _ => Vec::new(),
    }
}

/// How a value is written: quoted only when YAML would misread it.
pub fn scalar(s: &str) -> String {
    let needs = s.is_empty()
        || s.starts_with([' ', '-', '[', '{', '!', '&', '*', '>', '|', '%', '@', '`', '#', '"', '\''])
        || s.ends_with(' ')
        || s.contains(": ") || s.contains(" #") || s.contains(['\n', ','])
        || matches!(s.to_ascii_lowercase().as_str(), "true" | "false" | "yes" | "no" | "null" | "~")
        || s.parse::<f64>().is_ok();
    if needs { format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")) } else { s.to_string() }
}

pub fn list_value(items: &[String]) -> String {
    format!("[{}]", items.iter().map(|s| scalar(s)).collect::<Vec<_>>().join(", "))
}

/// Sets (`Some(value)`, already formatted) or removes (`None`) a top-level key, returning the new
/// file text. Only that key's lines change.
pub fn set(text: &str, key: &str, value: Option<&str>) -> String {
    let sp = split(text);
    let nl = sp.nl;
    let Some(block) = sp.block else {
        return match value {
            None => text.to_string(),
            Some(v) => {
                let bom = if text.starts_with('\u{feff}') { "\u{feff}" } else { "" };
                let rest = text.strip_prefix('\u{feff}').unwrap_or(text);
                format!("{bom}---{nl}{key}: {v}{nl}---{nl}{rest}")
            }
        };
    };
    let mut lines: Vec<String> = block.split_inclusive('\n').map(String::from).collect();
    let start = lines.iter().position(|line| {
        key_of(line.trim_end_matches(['\r', '\n'])).is_some_and(|(k, _)| k.eq_ignore_ascii_case(key))
    });
    let new_line = value.map(|v| format!("{key}: {v}{nl}"));
    match start {
        Some(i) => {
            // The key's own line plus any indented or list continuation lines.
            let mut end = i + 1;
            while end < lines.len() && (lines[end].starts_with([' ', '\t']) || is_item(&lines[end])) {
                end += 1;
            }
            lines.splice(i..end, new_line);
        }
        // Removing a key that isn't there changes nothing.
        None if value.is_none() => return text.to_string(),
        None => {
            if let Some(l) = new_line {
                if let Some(last) = lines.last_mut() {
                    if !last.ends_with('\n') { last.push_str(nl); }
                }
                lines.push(l);
            }
        }
    }
    let new_block: String = lines.concat();
    // Rebuild from the split's own positions: the opening fence (and BOM) exactly as written, the
    // new block, then the closing fence line and body exactly as written.
    let open = &text[..sp.block_start];
    let close_start = sp.block_start + block.len();
    let rest = &text[close_start..];
    if new_block.trim().is_empty() && value.is_none() && props(&new_block).is_empty() {
        // Removing the last property: drop the empty front matter entirely.
        let bom = if text.starts_with('\u{feff}') { "\u{feff}" } else { "" };
        return format!("{bom}{}", sp.body);
    }
    format!("{open}{new_block}{rest}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "---\ntitle: Launch\naliases:\n  - LD\n# a comment\ntopics: [Projects/Web, \"Launches\"]\nstatus: final\ncssclasses: [wide]\n---\n# Launch\n\nBody\n";

    #[test]
    fn reads_props() {
        let sp = split(NOTE);
        let p = props(sp.block.unwrap());
        assert_eq!(list(&p, "topics"), vec!["Projects/Web", "Launches"]);
        assert_eq!(list(&p, "aliases"), vec!["LD"]);
        assert_eq!(get(&p, "status").unwrap().text, "final");
        assert_eq!(sp.body, "# Launch\n\nBody\n");
    }

    #[test]
    fn set_replaces_only_that_key() {
        let out = set(NOTE, "topics", Some(&list_value(&["Ideas".into()])));
        assert_eq!(out, NOTE.replace("topics: [Projects/Web, \"Launches\"]", "topics: [Ideas]"));
        let out = set(NOTE, "aliases", Some("[X]"));
        assert_eq!(out, NOTE.replace("aliases:\n  - LD\n", "aliases: [X]\n"));
    }

    #[test]
    fn set_appends_and_removes() {
        let out = set(NOTE, "starred", Some("true"));
        assert!(out.contains("cssclasses: [wide]\nstarred: true\n---\n# Launch"));
        assert_eq!(set(&out, "starred", None), NOTE);
    }

    #[test]
    fn adds_and_drops_front_matter() {
        let plain = "Just text\n";
        let with = set(plain, "topics", Some("[A]"));
        assert_eq!(with, "---\ntopics: [A]\n---\nJust text\n");
        assert_eq!(set(&with, "topics", None), plain);
    }

    #[test]
    fn crlf_is_kept() {
        let t = "---\r\nstatus: x\r\n---\r\nHi\r\n";
        let out = set(t, "starred", Some("true"));
        assert_eq!(out, "---\r\nstatus: x\r\nstarred: true\r\n---\r\nHi\r\n");
    }

    #[test]
    fn not_front_matter() {
        let t = "---\nno closing fence\n";
        assert!(split(t).block.is_none());
        assert!(split("Text\n---\nmore").block.is_none());
    }

    #[test]
    fn empty_front_matter() {
        // The new property goes inside the fences, not before them.
        assert_eq!(set("---\n---\nHello\n", "starred", Some("true")), "---\nstarred: true\n---\nHello\n");
        assert_eq!(set("---\r\n---\r\nHi\r\n", "starred", Some("true")), "---\r\nstarred: true\r\n---\r\nHi\r\n");
        assert_eq!(set("\u{feff}---\n---\nHello\n", "topics", Some("[A]")), "\u{feff}---\ntopics: [A]\n---\nHello\n");
        // Removing a key that isn't there leaves every byte alone, empty block included.
        assert_eq!(set("---\n---\nHello\n", "starred", None), "---\n---\nHello\n");
        assert_eq!(set(NOTE, "nothing", None), NOTE);
        // Front matter whose block text also appears earlier can't confuse the rebuild.
        let t = "---\na: 1\n---\na: 1\n";
        assert_eq!(set(t, "b", Some("2")), "---\na: 1\nb: 2\n---\na: 1\n");
    }

    #[test]
    fn hyphen_keys_are_not_list_items() {
        let t = "---\ntopics:\n- A\n-  B\n-weird: kept\nstatus: x\n---\nBody\n";
        let out = set(t, "topics", Some("[C]"));
        assert_eq!(out, "---\ntopics: [C]\n-weird: kept\nstatus: x\n---\nBody\n");
        let p = props(split(t).block.unwrap());
        assert_eq!(list(&p, "topics"), vec!["A", "B"]);
        assert_eq!(get(&p, "-weird").unwrap().text, "kept");
    }

    #[test]
    fn quoting() {
        assert_eq!(scalar("plain"), "plain");
        assert_eq!(scalar("a: b"), "\"a: b\"");
        assert_eq!(scalar("true"), "\"true\"");
        assert_eq!(scalar("#tag"), "\"#tag\"");
        assert_eq!(list_value(&["A/B".into(), "x, y".into()]), "[A/B, \"x, y\"]");
    }
}
