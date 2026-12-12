//! Putting two people's edits of the same note together. Line by line and conservative, like
//! Joplin and `diff3`: changes to different lines are both kept, and any two changes that touch
//! the same lines (or sit right next to each other) are a conflict for the person to settle,
//! never a guess. Word-level merging can splice words into new ones ("car" + "bat" = "bar"),
//! so it isn't attempted.

/// `base` is the text both sides started from, `mine` and `theirs` the two edited versions.
/// Returns the text with both sets of changes, or None when they touch the same lines.
pub fn merge3(base: &str, mine: &str, theirs: &str) -> Option<String> {
    if mine == theirs || theirs == base { return Some(mine.to_string()); }
    if mine == base { return Some(theirs.to_string()); }
    diffy::merge(base, mine, theirs).ok()
}

#[cfg(test)]
mod tests {
    use super::merge3;

    #[test]
    fn same_line_conflicts() {
        assert_eq!(merge3("cat", "car", "bat"), None, "no word splicing");
        assert_eq!(merge3("cat\n", "car\n", "bat\n"), None);
        assert_eq!(merge3("😀\n", "😃\n", "😄\n"), None);
    }

    #[test]
    fn trivial_cases() {
        assert_eq!(merge3("a\n", "a\n", "b\n").as_deref(), Some("b\n"));
        assert_eq!(merge3("a\n", "b\n", "a\n").as_deref(), Some("b\n"));
        assert_eq!(merge3("a\n", "b\n", "b\n").as_deref(), Some("b\n"));
    }

    #[test]
    fn separate_lines_both_kept() {
        let base = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
        let mine = "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n";
        let theirs = "one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n";
        assert_eq!(merge3(base, mine, theirs).as_deref(), Some("ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n"));
    }

    #[test]
    fn three_hunks_survive() {
        let base: String = (0..30).map(|i| format!("line {i}\n")).collect();
        let edit = |s: &str, i: usize, to: &str| s.replacen(&format!("line {i}\n"), &format!("{to}\n"), 1);
        let mine = edit(&edit(&base, 2, "mine a"), 15, "mine b");
        let theirs = edit(&edit(&base, 8, "theirs a"), 26, "theirs b");
        let out = merge3(&base, &mine, &theirs).unwrap();
        for t in ["mine a", "mine b", "theirs a", "theirs b"] { assert!(out.contains(t), "{t} kept"); }
    }

    #[test]
    fn appends_at_both_ends() {
        let base = "a\nb\nc\nd\ne\n";
        let out = merge3(base, "top\na\nb\nc\nd\ne\n", "a\nb\nc\nd\ne\nbottom\n").unwrap();
        assert_eq!(out, "top\na\nb\nc\nd\ne\nbottom\n");
    }

    #[test]
    fn both_adding_at_the_same_spot_conflicts() {
        assert_eq!(merge3("a\nb\n", "a\nmine\nb\n", "a\ntheirs\nb\n"), None);
    }

    #[test]
    fn crlf_and_unicode_kept_byte_for_byte() {
        let base = "é one\r\ntwo\r\nthree\r\nfour\r\nfive 🧪\r\n";
        let mine = "é ONE\r\ntwo\r\nthree\r\nfour\r\nfive 🧪\r\n";
        let theirs = "é one\r\ntwo\r\nthree\r\nfour\r\nfive 🧪 e\u{301}\r\n";
        assert_eq!(merge3(base, mine, theirs).as_deref(), Some("é ONE\r\ntwo\r\nthree\r\nfour\r\nfive 🧪 e\u{301}\r\n"));
    }

    #[test]
    fn no_final_newline() {
        let base = "a\nb\nc\nd\ne";
        assert_eq!(merge3(base, "A\nb\nc\nd\ne", "a\nb\nc\nd\nE").as_deref(), Some("A\nb\nc\nd\nE"));
    }

    /// Small, dependency-free random generator so the property test is repeatable.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self, n: usize) -> usize {
            self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17;
            (self.0 % n as u64) as usize
        }
    }

    /// Edits made on lines far apart, generated without the diff code, always both survive,
    /// and merging never loses or invents text: every line of the result comes from one side.
    #[test]
    fn property_disjoint_edits() {
        let mut rng = Rng(0x9e3779b97f4a7c15);
        for round in 0..400 {
            let n = 12 + rng.next(30);
            let base: Vec<String> = (0..n).map(|i| format!("base {round} {i}")).collect();
            // Mine edits the first half, theirs the second, with a gap of untouched lines between.
            let half = n / 2;
            let mut mine = base.clone();
            let mut theirs = base.clone();
            let mut tags = Vec::new();
            for k in 0..1 + rng.next(3) {
                let i = rng.next(half.saturating_sub(2).max(1));
                let tag = format!("mine {round} {k}");
                if rng.next(2) == 0 && mine[i].starts_with("base") { mine[i] = tag.clone(); } else { mine.insert(i, tag.clone()); }
                tags.push(tag);
            }
            for k in 0..1 + rng.next(3) {
                let i = half + 2 + rng.next(n - half - 2);
                let i = i.min(theirs.len());
                let tag = format!("theirs {round} {k}");
                if rng.next(2) == 0 && i < theirs.len() && theirs[i].starts_with("base") { theirs[i] = tag.clone(); } else { theirs.insert(i, tag.clone()); }
                tags.push(tag);
            }
            let j = |v: &Vec<String>| v.iter().map(|l| format!("{l}\n")).collect::<String>();
            let (b, m, t) = (j(&base), j(&mine), j(&theirs));
            let out = merge3(&b, &m, &t).unwrap_or_else(|| panic!("round {round} should merge:\n{m}\n---\n{t}"));
            for tag in &tags { assert!(out.contains(tag.as_str()), "round {round}: {tag} kept"); }
            for line in out.lines() { assert!(b.contains(line) || m.contains(line) || t.contains(line), "round {round}: invented {line}"); }
            assert_eq!(merge3(&b, &b, &t).as_deref(), Some(t.as_str()));
            assert_eq!(merge3(&b, &m, &b).as_deref(), Some(m.as_str()));
        }
    }
}
