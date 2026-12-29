//! Search held in memory: every note's text is already loaded, so a scan of a few thousand notes
//! is far quicker than a keystroke. A note matches when it contains every word of the query;
//! title matches rank first, then the most recently edited.

use crate::library::{Library, Note};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Snippet {
    pub pre: String,
    pub hit: String,
    pub post: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub path: String,
    pub title: String,
    pub topics: Vec<String>,
    pub snippet: Snippet,
    pub score: i64,
}

pub fn words(query: &str) -> Vec<String> {
    fold(query).split_whitespace().map(|w| w.trim_matches('"').to_string()).filter(|w| !w.is_empty()).collect()
}

fn score(n: &Note, words: &[String]) -> Option<i64> {
    if !words.iter().all(|w| n.haystack.contains(w.as_str())) { return None; }
    let title = fold(&n.title);
    let mut s = 0;
    for w in words {
        if title == *w { s += 100; } else if title.starts_with(w.as_str()) { s += 60; } else if title.contains(w.as_str()) { s += 40; }
        if n.aliases.iter().any(|a| fold(a).contains(w.as_str())) { s += 30; }
        if n.tags.iter().any(|t| fold(t) == w.trim_start_matches('#')) { s += 20; }
    }
    if words.len() > 1 && title.contains(&words.join(" ")) { s += 50; }
    Some(s)
}

/// The accents of Latin, Greek and Cyrillic letters. Marks other scripts depend on aren't here.
fn is_accent(c: char) -> bool { ('\u{300}'..='\u{36f}').contains(&c) }

/// `c` as search compares it: lowercase and without accents, so "emoji" finds "Émoji".
fn fold_char(c: char, mut push: impl FnMut(char)) {
    if c.is_ascii() { push(c.to_ascii_lowercase()); return; }
    for l in c.to_lowercase() {
        let (mut base, mut accents) = (None, true);
        unicode_normalization::char::decompose_canonical(l, |d| {
            if base.is_none() && !is_accent(d) { base = Some(d); } else { accents &= is_accent(d); }
        });
        // A letter made of more than a base and accents (a Korean syllable) stays whole.
        if !accents { push(l); } else if let Some(b) = base { push(b); }
    }
}

pub fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() { fold_char(c, |f| out.push(f)); }
    out
}

/// `text` folded, with where each of its bytes came from in `text`: the start and end of the
/// original character. Folding can grow or shrink characters (`İ` becomes two, `ẞ` changes
/// length), so offsets in the folded text can't be used on the original directly.
fn fold_with_map(text: &str) -> (String, Vec<(usize, usize)>) {
    let mut lower = String::with_capacity(text.len());
    let mut map = Vec::with_capacity(text.len());
    for (i, c) in text.char_indices() {
        let end = i + c.len_utf8();
        fold_char(c, |l| {
            lower.push(l);
            map.extend(std::iter::repeat_n((i, end), l.len_utf8()));
        });
    }
    (lower, map)
}

/// A line of context around the first match in the body (or the preview for title-only hits).
pub fn snippet(n: &Note, words: &[String]) -> Snippet {
    let body = &n.body;
    let (lower, map) = fold_with_map(body);
    let found = words.iter().filter(|w| !w.is_empty()).filter_map(|w| lower.find(w.as_str()).map(|i| (i, w.len()))).min();
    let Some((li, llen)) = found else {
        return Snippet { pre: n.preview.clone(), hit: String::new(), post: String::new() };
    };
    // The match in the original text: from the start of its first character to the end of its last.
    // Accents written as their own characters go with the letter before them.
    let (i, mut end_hit) = (map[li].0, map[li + llen - 1].1);
    end_hit += body[end_hit..].chars().take_while(|c| is_accent(*c)).map(char::len_utf8).sum::<usize>();
    let line_start = body[..i].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let line_end = body[end_hit..].find('\n').map(|p| end_hit + p).unwrap_or(body.len());
    let mut start = line_start.max(i.saturating_sub(60));
    while !body.is_char_boundary(start) { start += 1; }
    let mut end = line_end.min(end_hit + 140).max(end_hit);
    while !body.is_char_boundary(end) { end -= 1; }
    let tidy = |s: &str| crate::links::plain(s).trim_start_matches(['#', '>', '-', '*', ' ']).to_string();
    let pre = format!("{}{}", if start > line_start { "…" } else { "" }, open_link(&tidy(&body[start..i])));
    Snippet { pre, hit: body[i..end_hit].to_string(), post: close_link(&crate::links::plain(&body[end_hit..end])) }
}

/// A match inside a `[[link]]` cuts it in two, so neither half is a whole link that `plain` can
/// tidy. This drops the brackets left before the match (and a link's target when the match is in
/// its shown label), and `close_link` those after it.
fn open_link(pre: &str) -> String {
    match pre.rfind("[[") {
        Some(i) => format!("{}{}", &pre[..i], pre[i + 2..].split_once('|').map_or(&pre[i + 2..], |(_, label)| label)),
        None => pre.to_string(),
    }
}
fn close_link(post: &str) -> String {
    match (post.find("]]"), post.find("[[")) {
        (Some(i), open) if open.is_none_or(|o| i < o) => format!("{}{}", &post[..i], &post[i + 2..]),
        _ => post.to_string(),
    }
}

pub fn search(lib: &Library, query: &str, limit: usize) -> Vec<Hit> {
    let ws = words(query);
    if ws.is_empty() { return Vec::new(); }
    let mut hits: Vec<(i64, i64, &Note)> = lib.notes.iter().filter_map(|n| score(n, &ws).map(|s| (s, n.modified, n))).collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    hits.into_iter().take(limit).map(|(s, _, n)| Hit {
        path: n.path.clone(),
        title: n.title.clone(),
        topics: lib.effective_topics(n),
        snippet: snippet(n, &ws),
        score: s,
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::temp_library;

    #[test]
    fn finds_all_words_title_first() {
        let root = temp_library(&[
            ("Launch day notes.md", "Everything for the release."),
            ("Redirect map.md", "Old paths move after launch day."),
            ("Other.md", "Nothing here about it."),
            ("Tagged.md", "---\ntags: [ops]\n---\nbody"),
        ]);
        let lib = Library::load(&root);
        let hits = search(&lib, "launch day", 10);
        let titles: Vec<&str> = hits.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(titles, vec!["Launch day notes", "Redirect map"]);
        let s = &hits[1].snippet;
        assert_eq!(s.hit.to_lowercase(), "launch");
        assert!(s.pre.starts_with("Old paths move after"));
        assert_eq!(search(&lib, "#ops", 10).len(), 1);
        assert!(search(&lib, "  ", 10).is_empty());
        assert!(search(&lib, "zzz", 10).is_empty());
    }

    #[test]
    fn matches_inside_links_show_no_brackets() {
        let root = temp_library(&[("A.md", "See [[Beta plan]] and [[Other]]."), ("B.md", "Read [[Notes/Long name|the gamma list]] today.")]);
        let lib = Library::load(&root);
        let s = |q: &str| { let s = search(&lib, q, 10).remove(0).snippet; format!("{}|{}|{}", s.pre, s.hit, s.post) };
        assert_eq!(s("beta"), "See |Beta| plan and Other.");
        assert_eq!(s("plan"), "See Beta |plan| and Other.");
        assert_eq!(s("gamma"), "Read the |gamma| list today.");
        assert_eq!(s("other"), "See Beta plan and |Other|.");
    }

    #[test]
    fn unicode_that_changes_length_when_lowercased() {
        // "İ" lowercases to two characters and "ẞ" to a shorter one: the total length can match
        // while the character boundaries don't.
        let root = temp_library(&[("A.md", "İaẞ"), ("B.md", "xİİİ ab ẞẞẞ"), ("C.md", "Straße ΣΑΣ")]);
        let lib = Library::load(&root);
        let hits = search(&lib, "a", 10);
        assert_eq!(hits.len(), 3);
        for h in &hits { assert_eq!(h.snippet.hit.to_lowercase(), "a"); }
        let b = search(&lib, "ab", 10);
        assert_eq!(b[0].snippet.hit, "ab");
        assert_eq!(b[0].snippet.pre, "xİİİ ");
        assert_eq!(search(&lib, "i̇", 10).iter().map(|h| h.path.as_str()).collect::<Vec<_>>().len(), 2);
    }

    #[test]
    fn accents_dont_matter() {
        // The second title and the last word are written with separate accent characters, as macOS does.
        let root = temp_library(&[("Émoji list.md", "Faces."), ("Cafe\u{301}.md", "Une crème brûlée, déjà vu, re\u{301}sume\u{301} sent."), ("Seoul.md", "한국어 과 ガ")]);
        let lib = Library::load(&root);
        let titles = |q: &str| search(&lib, q, 10).iter().map(|h| h.path.clone()).collect::<Vec<_>>();
        assert_eq!(titles("emoji"), ["Émoji list.md"]);
        assert_eq!(titles("ÉMOJI"), ["Émoji list.md"]);
        assert_eq!(titles("café"), ["Cafe\u{301}.md"]);
        let hit = |q: &str| search(&lib, q, 10).remove(0).snippet.hit;
        assert_eq!(hit("brulee"), "brûlée");
        assert_eq!(hit("resume"), "re\u{301}sume\u{301}");
        // Korean syllables are whole letters, not a base with accents.
        assert_eq!(hit("한국"), "한국");
        assert!(titles("하").is_empty());
    }

    #[test]
    fn many_notes_are_fast() {
        let files: Vec<(String, String)> = (0..5000).map(|i| (format!("n{i}.md"), format!("Note {i} about topic {} with some longer body text to scan through. ", i % 97).repeat(20))).collect();
        let refs: Vec<(&str, &str)> = files.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
        let root = temp_library(&refs);
        let lib = Library::load(&root);
        let t = std::time::Instant::now();
        let hits = search(&lib, "topic 42 longer", 20);
        let ms = t.elapsed().as_millis();
        assert!(!hits.is_empty());
        assert!(ms < 400, "search took {ms} ms");
    }
}
