//! Links between notes: `[[Target]]`, `[[Target|label]]`, `[[Target#Heading]]`, `![[embed]]`, and
//! Markdown links to `.md` files. Resolution follows Obsidian: exact path, then file name (shortest
//! path wins), then title or alias.

use crate::library::{stem, Library};
use serde::Serialize;

/// Link targets written in a body, without labels or headings. Code is skipped.
pub fn extract(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_code = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") { in_code = !in_code; continue; }
        if in_code { continue; }
        let mut rest = line;
        while let Some(i) = rest.find("[[") {
            let after = &rest[i + 2..];
            let Some(j) = after.find("]]") else { break };
            let inner = &after[..j];
            let target = inner.split('|').next().unwrap_or("").split('#').next().unwrap_or("").trim();
            if !target.is_empty() { out.push(target.to_string()); }
            rest = &after[j + 2..];
        }
        let mut rest = line;
        while let Some(i) = rest.find("](") {
            let after = &rest[i + 2..];
            let Some(j) = after.find(')') else { break };
            let url = after[..j].trim().trim_start_matches('<').trim_end_matches('>');
            let path = url.split('#').next().unwrap_or("");
            if !path.contains("://") && path.to_ascii_lowercase().ends_with(".md") {
                out.push(path.replace("%20", " "));
            }
            rest = &after[j + 1..];
        }
    }
    out
}

fn normalize(target: &str, from: &str) -> String {
    let t = target.trim().trim_start_matches("./");
    // Relative Markdown links resolve against the linking note's folder.
    if t.starts_with("../") || (t.ends_with(".md") && t.contains('/') && !from.is_empty()) {
        let mut parts: Vec<&str> = from.rsplit_once('/').map(|(d, _)| d.split('/').collect()).unwrap_or_default();
        for seg in t.split('/') {
            match seg {
                ".." => { parts.pop(); }
                "." | "" => {}
                s => parts.push(s),
            }
        }
        return parts.join("/");
    }
    t.to_string()
}

/// The note a link points to, if any.
pub fn resolve(lib: &Library, target: &str, from: &str) -> Option<String> {
    let t = target.split('|').next()?.split('#').next()?.trim();
    if t.is_empty() { return None; }
    let candidates = [normalize(t, from), t.to_string()];
    for c in &candidates {
        let with_md = if c.to_ascii_lowercase().ends_with(".md") { c.clone() } else { format!("{c}.md") };
        if let Some(n) = lib.notes.iter().find(|n| n.path.eq_ignore_ascii_case(&with_md)) {
            return Some(n.path.clone());
        }
    }
    let name = t.rsplit('/').next().unwrap_or(t);
    let name = name.strip_suffix(".md").unwrap_or(name);
    // Path-suffix match (`folder/note`), then bare name; shortest path wins.
    let suffix = format!("/{}.md", t.trim_end_matches(".md")).to_lowercase();
    let mut by_suffix: Vec<&String> = lib.notes.iter().map(|n| &n.path).filter(|p| t.contains('/') && p.to_lowercase().ends_with(&suffix)).collect();
    by_suffix.sort_by_key(|p| p.len());
    if let Some(p) = by_suffix.first() { return Some((*p).clone()); }
    let mut by_name: Vec<&String> = lib.notes.iter().map(|n| &n.path).filter(|p| stem(p).eq_ignore_ascii_case(name)).collect();
    by_name.sort_by_key(|p| (p.matches('/').count(), p.len()));
    if let Some(p) = by_name.first() { return Some((*p).clone()); }
    lib.notes.iter()
        .find(|n| n.title.eq_ignore_ascii_case(name) || n.aliases.iter().any(|a| a.eq_ignore_ascii_case(name)))
        .map(|n| n.path.clone())
}

#[derive(Debug, Clone, Serialize)]
pub struct Backlink {
    pub path: String,
    pub title: String,
    pub topics: Vec<String>,
}

/// Notes that link to `rel`.
pub fn backlinks(lib: &Library, rel: &str) -> Vec<Backlink> {
    let Some(target) = lib.get(rel) else { return Vec::new() };
    let mut names: Vec<String> = vec![stem(rel).to_lowercase(), target.title.to_lowercase(), rel.to_lowercase(), rel.trim_end_matches(".md").to_lowercase()];
    names.extend(target.aliases.iter().map(|a| a.to_lowercase()));
    lib.notes.iter()
        .filter(|n| n.path != rel)
        .filter(|n| n.links.iter().any(|l| {
            let base = l.rsplit('/').next().unwrap_or(l).trim_end_matches(".md").to_lowercase();
            let quick = names.contains(&l.to_lowercase()) || names.contains(&base);
            quick && resolve(lib, l, &n.path).as_deref() == Some(rel)
        }))
        .map(|n| Backlink { path: n.path.clone(), title: n.title.clone(), topics: lib.effective_topics(n) })
        .collect()
}

/// Text with link and emphasis syntax removed, for previews and snippets.
pub fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find("[[") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        match after.find("]]") {
            Some(j) => {
                let inner = &after[..j];
                let label = inner.split_once('|').map(|(_, l)| l).unwrap_or_else(|| inner.split('#').next().unwrap_or(inner));
                out.push_str(label);
                rest = &after[j + 2..];
            }
            None => { out.push_str("[["); rest = after; }
        }
    }
    out.push_str(rest);
    // [label](url) → label
    let mut s2 = String::with_capacity(out.len());
    let mut r = out.as_str();
    while let Some(i) = r.find('[') {
        let after = &r[i + 1..];
        if let Some(j) = after.find("](") {
            if let Some(k) = after[j + 2..].find(')') {
                s2.push_str(&r[..i]);
                s2.push_str(&after[..j]);
                r = &after[j + 2 + k + 1..];
                continue;
            }
        }
        s2.push_str(&r[..i + 1]);
        r = after;
    }
    s2.push_str(r);
    s2.replace("**", "").replace("__", "").replace('`', "").replace("~~", "").replace("==", "")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::temp_library;

    #[test]
    fn extracts() {
        let l = extract("See [[A]], [[B|bee]], [[C#Part]] and ![[img.png]] [x](Folder/D.md) [w](https://x.md)\n```\n[[Not]]\n```");
        assert_eq!(l, vec!["A", "B", "C", "img.png", "Folder/D.md"]);
    }

    #[test]
    fn resolves_and_backlinks() {
        let root = temp_library(&[
            ("A.md", "Links [[B]] and [[Deep/B]] and [x](sub/C.md)"),
            ("Deep/B.md", "deep"),
            ("B.md", "shallow"),
            ("sub/C.md", "---\naliases: [See]\n---\nc"),
            ("sub/E.md", "[up](../A.md) [[See]]"),
        ]);
        let lib = Library::load(&root);
        assert_eq!(resolve(&lib, "B", "A.md").as_deref(), Some("B.md"));
        assert_eq!(resolve(&lib, "Deep/B", "A.md").as_deref(), Some("Deep/B.md"));
        assert_eq!(resolve(&lib, "sub/C.md", "A.md").as_deref(), Some("sub/C.md"));
        assert_eq!(resolve(&lib, "../A.md", "sub/E.md").as_deref(), Some("A.md"));
        assert_eq!(resolve(&lib, "See", "sub/E.md").as_deref(), Some("sub/C.md"));
        assert_eq!(resolve(&lib, "Missing", "A.md"), None);
        let back: Vec<String> = backlinks(&lib, "sub/C.md").into_iter().map(|b| b.path).collect();
        assert_eq!(back.len(), 2);
        assert!(back.contains(&"A.md".to_string()) && back.contains(&"sub/E.md".to_string()));
        assert_eq!(backlinks(&lib, "B.md").len(), 1);
    }

    #[test]
    fn plain_text() {
        assert_eq!(plain("The [[Redirect map|map]] is **final**, see [docs](https://x)."), "The map is final, see docs.");
    }
}
