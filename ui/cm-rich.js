// Rich text editing over Markdown text. In the Rich text style the symbols (**, `, [ ](url)) are
// hidden, so every edit has to act on what the reader sees: Backspace after a bold word deletes its
// last letter, not the hidden "**", and no edit may leave half a pair behind. This file works out
// where the hidden symbols are and keeps them whole; cm-editor.js draws the note.
(() => {
  if (!window.CM) return;
  const M = window.TinyMarkdown;
  const { EditorState, StateField, StateEffect, EditorSelection, syntaxTree } = window.CM;
  const Transaction = EditorState.create({}).update({}).constructor;

  // ---- line prefixes ----

  // A line's block prefix: indent, then a list marker (with a task box) or a quote mark, then one space.
  const LIST_RE = /^(\s*)((?:[-*+]|\d+[.)])(?: \[[ xX]\])?)( |$)/;
  function prefixOf(text) {
    let m = LIST_RE.exec(text);
    if (m) return { kind: 'list', indent: m[1].length, marker: m[2], end: m[0].length };
    m = /^(\s*)(>)( |$)/.exec(text);
    if (m) return { kind: 'quote', indent: m[1].length, end: m[0].length };
    m = /^(#{1,6})( |$)/.exec(text);
    if (m) return { kind: 'heading', indent: 0, end: m[0].length };
    return null;
  }
  const inCodeAt = (state, pos) => {
    for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) if (/^(FencedCode|CodeBlock|HTMLBlock)$/.test(n.name)) return true;
    return false;
  };
  /** Where a line's own text starts: after quote marks, indent, list marker, checkbox or #s. */
  function contentStart(state, ln) {
    let at = 0, listed = false;
    const text = ln.text;
    if (!/^[\s>#\d*+-]/.test(text) || inCodeAt(state, ln.from + (/^\s*/.exec(text)[0].length || 1))) return ln.from;
    for (let p; !listed && (p = prefixOf(text.slice(at))); at += p.end) listed = p.kind !== 'quote';
    if (!at && /^\s+\S/.test(text)) {
      // The second line of a list item is indented under the item's text.
      for (let n = syntaxTree(state).resolveInner(ln.to, -1); n; n = n.parent) if (n.name === 'ListItem') return ln.from + /^\s*/.exec(text)[0].length;
    }
    return ln.from + at;
  }

  // ---- inline formats ----

  // Typing at the end of these carries on in the same format, as in any rich text editor. Links end
  // where their label ends.
  const TOGGLES = { strong: '**', em: '*', strike: '~~', highlight: '==' };
  const NODES = { StrongEmphasis: 'strong', Emphasis: 'em', Strikethrough: 'strike', InlineCode: 'code' };

  /** Inline formats on the lines from..to, inner ones after the ones around them. Each has its hidden
   * opening symbols [from, openTo) and closing symbols [closeFrom, to). */
  function spansIn(state, from, to) {
    const doc = state.doc, out = [], code = [];
    from = doc.lineAt(from).from; to = doc.lineAt(to).to;
    syntaxTree(state).iterate({
      from, to,
      enter: ({ name, node }) => {
        if (/^(FencedCode|CodeBlock|HTMLBlock|CommentBlock)$/.test(name)) { code.push([node.from, node.to]); return false; }
        if (name === 'Table') return false;
        if (name === 'Escape') { out.push({ kind: 'escape', from: node.from, openTo: node.from + 1, closeFrom: node.to, to: node.to }); return false; }
        if (NODES[name]) {
          const a = node.firstChild, b = node.lastChild;
          if (a && b && a.from === node.from && b.to === node.to && a.to <= b.from) out.push({ kind: NODES[name], from: node.from, openTo: a.to, closeFrom: b.from, to: node.to });
          if (name === 'InlineCode') { code.push([node.from, node.to]); return false; }
        }
        if (name === 'Link') {
          const marks = node.getChildren('LinkMark'), url = node.getChild('URL');
          if (url && marks.length > 1 && marks[0].to < marks[1].from) out.push({ kind: 'link', from: node.from, openTo: marks[0].to, closeFrom: marks[1].from, to: node.to, url: [url.from, url.to] });
        }
        return undefined;
      },
    });
    const clear = (a, b) => !code.some(([x, y]) => a < y && b > x);
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
      const ln = doc.line(n);
      if (/\[\[/.test(ln.text)) for (const m of ln.text.matchAll(/(!?)\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g)) {
        const a = ln.from + m.index, b = a + m[0].length;
        if (m[1] || !(m[2] + (m[3] || '')).trim() || !clear(a, b)) continue;
        out.push({ kind: 'wikilink', from: a, openTo: m[4] ? b - 2 - m[4].length : a + 2, closeFrom: b - 2, to: b });
      }
      if (/==/.test(ln.text)) for (const m of ln.text.matchAll(/==([^=\n]+)==/g)) {
        const a = ln.from + m.index, b = a + m[0].length;
        if (clear(a, b)) out.push({ kind: 'highlight', from: a, openTo: a + 2, closeFrom: b - 2, to: b });
      }
    }
    return out.sort((x, y) => x.from - y.from || y.to - x.to);
  }
  const marksOf = spans => spans.flatMap(s => [[s.from, s.openTo], [s.closeFrom, s.to]]).filter(([a, b]) => b > a);

  /** The far side of the hidden symbols touching pos in one direction. */
  function skipMarks(marks, pos, dir) {
    for (let hit = true; hit;) {
      hit = false;
      for (const [a, b] of marks) if (dir < 0 ? b === pos : a === pos) { pos = dir < 0 ? a : b; hit = true; }
    }
    return pos;
  }

  /** Several places in the text can look like the same caret spot (before or after a hidden "**").
   * This is the one to use: typing there takes the format of the letter before it, except that a
   * link isn't carried on. Inline code keeps both, since its box shows which side you're on. */
  function settle(state, pos) {
    const ln = state.doc.lineAt(pos), start = contentStart(state, ln);
    if (pos <= start) return start;
    const spans = spansIn(state, pos, pos), marks = marksOf(spans);
    for (const [a, b] of marks) if (a < pos && pos < b) pos = b;
    const left = Math.max(start, skipMarks(marks, pos, -1)), right = skipMarks(marks, pos, 1);
    if (left === right) return pos;
    if (spans.some(s => s.kind === 'code' && [s.from, s.openTo, s.closeFrom, s.to].some(x => x >= left && x <= right))) return pos;
    let at = left;
    for (const s of spans) if (/link$/.test(s.kind) && s.openTo <= left && s.from < left && s.closeFrom >= left && s.closeFrom <= right) at = Math.max(at, s.to);
    return at;
  }

  // ---- formats waiting for the next letter ----
  // ⌘B with nothing selected puts nothing in the note yet (Markdown has no empty bold). The next letters
  // typed at `pos` get it. `join` is a format ended by a space ("**bold** "), which the next word
  // carries on with; Markdown can't have the space inside.

  const setPending = StateEffect.define();
  const pending = StateField.define({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(setPending)) return e.value;
      return v && !tr.docChanged && (!tr.selection || (tr.state.selection.main.empty && tr.state.selection.main.head === v.pos)) ? v : null;
    },
  });

  // ---- edits that keep symbols whole ----

  /** The text of from..to as it's shown, without hidden symbols. */
  function shown(state, from, to) {
    const marks = marksOf(spansIn(state, from, to));
    let out = '';
    for (let i = from; i < to; i++) if (!marks.some(([a, b]) => i >= a && i < b)) out += state.sliceDoc(i, i + 1);
    return out;
  }
  /** Whether Markdown would show symbols after a change that should leave exactly `want` in view. */
  function leaks(state, change, want) {
    if (want.length > 2000) return false;
    const next = state.update({ changes: change, filter: false }).state;
    return shown(next, change.from, change.from + change.insert.length) !== want;
  }

  /** Replaces from..to with `insert` in one go, keeping formats whole: symbols of a format that loses
   * part of its text stay around the rest, a format left empty goes, and spaces at a format's edge
   * move outside it ("**bold **" isn't bold in Markdown). Null when no format is involved. */
  function reshape(state, from, to, insert) {
    const all = spansIn(state, from, to), left = skipMarks(marksOf(all), from, -1), right = skipMarks(marksOf(all), to, 1);
    let near = all.filter(s => s.from <= right && s.to >= left);
    if (!near.length) return null;
    // Everything inside the formats around the edit counts too, or its symbols would pass for text.
    let lo = from, hi = to;
    for (let n = 0; n !== near.length;) {
      n = near.length;
      lo = Math.min(lo, ...near.map(s => s.from)); hi = Math.max(hi, ...near.map(s => s.to));
      near = spansIn(state, lo, hi).filter(s => s.from <= Math.max(right, hi - 1) && s.to >= Math.min(left, lo + 1));
    }
    const old = state.sliceDoc(lo, hi);
    // The text as a row of letters and symbols (each symbol knows its format), with the caret in it.
    const symbols = new Map();
    for (const s of near) {
      const gone = to > from && from <= s.openTo && to >= s.closeFrom;
      // Typing over exactly a format's text keeps the format.
      const over = gone && insert.trim() && from >= s.from && to <= s.to && !(from === s.from && to === s.to);
      s.keep = !gone || over;
      if (over) from = Math.max(from, s.openTo);
      if (s.openTo > s.from) symbols.set(s.from, { span: s, open: true, text: state.sliceDoc(s.from, s.openTo) });
      if (s.to > s.closeFrom) symbols.set(s.closeFrom, { span: s, open: false, text: state.sliceDoc(s.closeFrom, s.to) });
    }
    let row = [];
    const caret = { caret: true, text: '' };
    const put = () => { for (const c of insert) row.push({ text: c }); row.push(caret); };
    let placed = false;
    for (let i = lo; i <= hi;) {
      if (!placed && i >= from) { put(); placed = true; }
      if (i === hi) break;
      const sym = symbols.get(i);
      if (sym) { if (sym.span.keep) row.push(sym); i += sym.text.length; continue; }
      if (i < from || i >= to) row.push({ text: old[i - lo] });
      i++;
    }
    const letter = x => !x.span && !x.caret, space = x => letter(x) && /\s/.test(x.text);
    const spans = near.filter(s => s.keep);
    const find = (s, open) => row.findIndex(x => x.span === s && x.open === open);
    /** The item next to row[i], looking past the caret. */
    const beside = (i, d) => { i += d; return row[i]?.caret ? i + d : i; };
    for (let again = true; again;) {
      again = false;
      for (const s of [...spans].reverse()) {
        if (!spans.includes(s)) continue; // joined to another just now
        if (s.kind === 'escape') { if (!row.slice(find(s, true) + 1).some(letter)) { row = row.filter(x => x.span !== s); spans.splice(spans.indexOf(s), 1); again = true; } continue; }
        const o = find(s, true), c = find(s, false), text = row.slice(o + 1, c).filter(letter);
        if (!text.length || (TOGGLES[s.kind] && text.every(space))) {
          row = row.filter(x => x.span !== s); spans.splice(spans.indexOf(s), 1); again = true; continue;
        }
        if (!TOGGLES[s.kind] && s.kind !== 'code') continue;
        const last = beside(c, -1), first = beside(o, 1);
        if (s.kind === 'code') { /* spaces in code are its own */ } else if (space(row[last])) { const [mark] = row.splice(c, 1); mark.moved = true; row.splice(last, 0, mark); again = true; continue; } else if (space(row[first])) { const [mark] = row.splice(o, 1); row.splice(first, 0, mark); again = true; continue; }
        // Two of the same format that now touch become one, or "****" would show between them.
        const n = row[beside(c, 1)];
        if (n?.open && n.span !== s && n.span.kind === s.kind && n.text === row[c].text) {
          const end = row[find(n.span, false)], other = n.span;
          row = row.filter(x => x !== n && x !== row[c]);
          end.span = s; spans.splice(spans.indexOf(other), 1); again = true;
        }
      }
    }
    // After deleting, the caret is where the letter before it is, so typing keeps that letter's format.
    if (!insert) for (let i = row.indexOf(caret); i > 0 && row[i - 1].span && (row[i - 1].open || TOGGLES[row[i - 1].span.kind]); i--) { row[i] = row[i - 1]; row[i - 1] = caret; }
    const whole = { from: lo, to: hi, insert: '' }, want = row.filter(x => !x.span).map(x => x.text).join('');
    const reads = r => !leaks(state, { ...whole, insert: r.map(x => x.text).join('') }, want);
    if (!reads(row)) {
      // "**a***b*" reads two ways; "**a**_b_" doesn't. If nothing else helps, the format gives way.
      const tries = [row.map(x => x.span?.kind === 'em' && x.text === '*' ? { ...x, text: '_' } : x), ...spans.filter(s => TOGGLES[s.kind]).map(s => row.filter(x => x.span !== s)), row.filter(x => !TOGGLES[x.span?.kind])];
      row = tries.find(reads) || row;
    }
    const at = i => row.slice(0, i).reduce((n, x) => n + x.text.length, lo);
    const here = row.indexOf(caret), text = row.map(x => x.text).join('');
    // A space just typed after a format: the next word carries on in it.
    let join = null, w = here;
    while (w > 0 && space(row[w - 1]) && row[w - 1].text !== '\n') w--;
    let m = w;
    while (m > 0 && row[m - 1].moved) m--;
    if (w < here && m < w) join = { pos: at(here), from: at(m), to: at(w) };
    let p = 0; while (p < old.length && p < text.length && old[p] === text[p]) p++;
    let q = 0; while (q < old.length - p && q < text.length - p && old[old.length - 1 - q] === text[text.length - 1 - q]) q++;
    return { changes: { from: lo + p, to: hi - q, insert: text.slice(p, text.length - q) }, caret: at(here), join };
  }

  /** Enter inside a format: the format ends on this line and starts again on the next one. */
  function splitAt(state, pos, spans) {
    const marks = marksOf(spans);
    pos = skipMarks(spans.map(s => [s.closeFrom, s.to]).filter(([a, b]) => b > a), skipMarks(marks, pos, -1), 1);
    const around = [];
    for (const s of spans) {
      if (s.openTo >= pos || s.closeFrom <= pos) continue;
      if (/^(wikilink|escape)$/.test(s.kind)) return { pos: Math.max(s.to, ...around.map(o => o.to)), close: '', open: '' };
      // Nothing but spaces on one side of the break: the format stays on the other side.
      if (!state.sliceDoc(pos, s.closeFrom).trim()) return { pos: s.to, close: '', open: '' };
      if (!state.sliceDoc(s.openTo, pos).trim()) return { pos: s.from, close: '', open: '' };
      around.push(s);
    }
    return {
      pos,
      close: [...around].reverse().map(s => state.sliceDoc(s.closeFrom, s.to)).join(''),
      open: around.map(s => state.sliceDoc(s.from, s.openTo)).join(''),
    };
  }

  /** Every typed or deleted character passes through here in the Rich text style. */
  const wholeEdits = reveal => EditorState.transactionFilter.of(tr => {
    const state = tr.startState;
    if (state.field(reveal, false)) return tr;
    if (!tr.docChanged) return moveFilter(tr, state);
    const typed = tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose');
    const event = tr.annotation(Transaction.userEvent);
    if (!typed && !/^(input|input\.paste|input\.drop|delete|delete\.(backward|forward|selection|cut|line|group))$/.test(event || '')) return tr;
    const list = [];
    tr.changes.iterChanges((from, to, _a, _b, text) => list.push({ from, to, insert: text.toString() }), true);
    const again = (changes, caret, effects = []) => ({
      changes, selection: caret == null ? tr.selection : EditorSelection.cursor(caret), userEvent: event, scrollIntoView: tr.scrollIntoView,
      effects: [...tr.effects, ...effects],
    });
    const [one] = list;
    // Enter and pasted lines.
    if (/^\s*\n/.test(one.insert) && !state.sliceDoc(one.from, one.to).trim()) {
      const spans = spansIn(state, one.from, one.from).filter(s => s.from <= one.from && s.to >= one.from);
      if (!spans.length) return tr;
      const cut = splitAt(state, one.from, spans);
      if (cut.pos === one.from && !cut.close && !cut.open) return tr;
      if (!cut.close) return again([{ from: cut.pos, insert: one.insert }, ...list.slice(1)], cut.pos + one.insert.length);
      // Spaces around the break stay outside the format's symbols.
      const at = cut.pos === one.from ? one : { from: cut.pos, to: cut.pos };
      const back = /[ \t]*$/.exec(state.sliceDoc(state.doc.lineAt(at.from).from, at.from))[0];
      const on = /^\s*/.exec(state.sliceDoc(at.to, Math.max(at.to, ...spans.map(s => s.closeFrom))))[0];
      return again([{ from: at.from - back.length, to: at.to + on.length, insert: cut.close + back + one.insert + on + cut.open }, ...list.slice(1)],
        at.from + cut.close.length + one.insert.length);
    }
    if (list.length !== 1) return tr;
    const wait = state.field(pending, false);
    if (typed && wait && one.from === one.to && one.from === wait.pos) {
      if (!one.insert.trim()) {
        const next = { ...wait, pos: wait.pos + one.insert.length };
        const plain = reshape(state, one.from, one.to, one.insert);
        return plain ? again(plain.changes, plain.caret, [setPending.of({ ...wait, pos: plain.caret })]) : again(one, next.pos, [setPending.of(next)]);
      }
      if (wait.join) {
        const { from, to } = wait.join, mark = state.sliceDoc(from, to), gap = state.sliceDoc(to, wait.pos);
        return again({ from, to: wait.pos, insert: gap + one.insert + mark }, from + gap.length + one.insert.length);
      }
      const base = reshape(state, one.from, one.to, one.insert);
      let changes = state.changes(base ? base.changes : one), caret = base ? base.caret : one.from + one.insert.length;
      for (const kind of wait.kinds) {
        const mid = state.update({ changes, filter: false }).state;
        const more = toggleChanges(mid, kind, caret - one.insert.length, caret);
        if (!more) continue;
        const set = mid.changes(more);
        changes = changes.compose(set);
        caret = set.mapPos(caret, -1);
      }
      return again(changes, caret);
    }
    if (typed && one.insert.trim()) {
      // Text right above a "---" divider would make it a heading, so a blank line stays between.
      const ln = state.doc.lineAt(one.from), next = ln.number < state.doc.lines ? state.doc.line(ln.number + 1) : null;
      if (!ln.text.trim() && next && /^ {0,3}-/.test(next.text) && isRule(state, next)) return again({ from: one.from, to: one.to, insert: one.insert + '\n' }, one.from + one.insert.length);
    }
    const made = reshape(state, one.from, one.to, one.insert);
    if (!made) return tr;
    return again(made.changes, made.caret, [setPending.of(typed || /^delete/.test(event) ? made.join && { pos: made.join.pos, join: made.join, kinds: [] } : null)]);
  });

  // ---- where the caret can be ----

  /** The code block a line is part of: its fence lines, and whether the last one closes it. */
  function fenceAt(state, pos) {
    const ln = state.doc.lineAt(pos);
    for (let n = syntaxTree(state).resolveInner(Math.min(ln.to, ln.from + /^\s*/.exec(ln.text)[0].length + 1), -1); n; n = n.parent) {
      if (n.name !== 'FencedCode') continue;
      const first = state.doc.lineAt(n.from), last = state.doc.lineAt(n.to);
      return { from: n.from, to: n.to, first: first.number, last: last.number, closed: n.getChildren('CodeMark').length > 1 && last.number > first.number };
    }
    return null;
  }
  const isRule = (state, ln) => {
    if (!/^ {0,3}([-*_])( *\1){2,}\s*$/.test(ln.text)) return false;
    for (let n = syntaxTree(state).resolveInner(ln.from + /^\s*/.exec(ln.text)[0].length + 1, -1); n; n = n.parent) if (n.name === 'HorizontalRule') return true;
    return false;
  };
  /** A line with nothing to type on: a divider, the end of a recording's block, or the hidden ``` lines around code. */
  function noText(state, ln) {
    if (ln.text.trimEnd() === M.REC_END || isRule(state, ln)) return true;
    if (!/^\s*(```|~~~)/.test(ln.text)) return false;
    const f = fenceAt(state, ln.from);
    return !!f && f.closed && f.last > f.first + 1 && (ln.number === f.first || ln.number === f.last);
  }

  /** Clicks and arrow keys: the caret stays off hidden symbols and lines without text. */
  function moveFilter(tr, state) {
    if (!tr.selection || !tr.isUserEvent('select')) return tr;
    const r = tr.newSelection.main, was = state.selection.main;
    if (tr.newSelection.ranges.length > 1) return tr;
    if (!r.empty) {
      // Shift+Home stops at a list item's text, not at its bullet.
      const ln = state.doc.lineAt(r.head);
      if (tr.isUserEvent('select.pointer') || r.head > r.anchor || r.anchor > ln.to || was.head <= r.head) return tr;
      const start = contentStart(state, ln);
      return r.head < start && r.anchor >= start ? [tr, { selection: EditorSelection.range(r.anchor, start) }] : tr;
    }
    let ln = state.doc.lineAt(r.head), pos = r.head;
    if (noText(state, ln)) {
      let dir = tr.isUserEvent('select.pointer') ? 0 : r.head >= was.head ? 1 : -1;
      if (!dir) { const f = fenceAt(state, ln.from); dir = f && ln.number === f.last ? -1 : 1; }
      const go = d => { for (let n = ln.number + d; n >= 1 && n <= state.doc.lines; n += d) if (!noText(state, state.doc.line(n))) return state.doc.line(n); return null; };
      const to = go(dir) || go(-dir);
      if (!to) return tr;
      pos = to.number > ln.number ? to.from : to.to;
      ln = to;
    }
    pos = settle(state, pos);
    return pos === r.head ? tr : [tr, { selection: EditorSelection.cursor(pos) }];
  }

  // ---- turning formats on and off ----

  /** The changes that turn a format on or off for from..to: off when all of its text has it. */
  function toggleChanges(state, kind, from, to) {
    const doc = state.doc, mark = kind === 'code' ? '`' : TOGGLES[kind];
    const lines = [];
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      const ln = doc.line(n), a = Math.max(from, contentStart(state, ln)), b = Math.min(to, ln.to);
      if (a < b && !inCodeAt(state, ln.from + 1) && !noText(state, ln) && !/^\s*\|/.test(ln.text)) lines.push([a, b, ln]);
    }
    if (!lines.length) return null;
    const spans = spansIn(state, from, to), own = spans.filter(s => s.kind === kind), others = spans.filter(s => s.kind !== kind);
    const marks = marksOf(spans);
    const seen = i => !marks.some(([a, b]) => i >= a && i < b) && /\S/.test(doc.sliceString(i, i + 1));
    const has = i => own.some(s => i >= s.openTo && i < s.closeFrom);
    let on = true, any = false;
    for (const [a, b] of lines) for (let i = a; i < b; i++) if (seen(i)) { any = true; if (!has(i)) on = false; }
    if (!any) return null;
    const changes = [];
    for (const [a, b, ln] of lines) {
      const mine = own.filter(s => s.from <= b && s.to >= a);
      // Code and note links take a format whole: it can't start in their middle.
      const solid = kind === 'code' ? [] : others.filter(s => /^(code|wikilink)$/.test(s.kind));
      const picked = i => (i >= a && i < b) || solid.some(s => i >= s.from && i < s.to && s.from < b && s.to > a);
      const want = i => picked(i) ? !on : mine.some(s => i >= s.openTo && i < s.closeFrom);
      const lo = Math.max(ln.from, Math.min(a, ...mine.map(s => s.from), ...solid.filter(s => s.from < b && s.to > a).map(s => s.from)));
      const hi = Math.min(ln.to, Math.max(b, ...mine.map(s => s.to), ...solid.filter(s => s.from < b && s.to > a).map(s => s.to)));
      const runs = [];
      let run = null;
      for (let i = lo; i < hi; i++) {
        if (!seen(i)) continue;
        if (!want(i)) { run = null; continue; }
        if (!run) runs.push(run = [i, i]);
        run[1] = i + 1;
      }
      // Formats must nest: where a run only partly covers another format, it's split at its edge.
      const fit = [];
      const place = ([x, y]) => {
        for (const o of others) {
          if (kind === 'code' && o.kind !== 'link') continue;
          if (x < o.openTo && y > o.openTo && y < o.closeFrom) { place([x, lastSeen(x, o.from)]); place([firstSeen(o.openTo, y), y]); return; }
          if (x > o.openTo && x < o.closeFrom && y > o.closeFrom) { place([x, lastSeen(x, o.closeFrom)]); place([firstSeen(o.to, y), y]); return; }
        }
        // A run around all of another format goes outside its symbols.
        for (let again = true; again;) {
          again = false;
          for (const o of others) {
            const solidOne = /^(code|wikilink|escape)$/.test(o.kind) && kind !== 'code';
            if (x === o.openTo && o.from < x && (y > o.closeFrom || solidOne)) { x = o.from; again = true; }
            if (y === o.closeFrom && o.to > y && (x < o.openTo || solidOne)) { y = o.to; again = true; }
          }
        }
        // Markdown can't start or end a format between a letter and punctuation: x(a)y can only be x(**a**)y.
        const word = i => /[\p{L}\p{N}]/u.test(doc.sliceString(i, i + 1)), dot = i => /[\p{P}\p{S}]/u.test(doc.sliceString(i, i + 1));
        if (kind !== 'code' && !marks.some(([a, b]) => a >= x && b <= y)) {
          while (x < y && dot(x) && x > ln.from && word(x - 1)) x++;
          while (y > x && dot(y - 1) && y < ln.to && word(y)) y--;
        }
        if (x < y) fit.push([x, y]);
      };
      const firstSeen = (i, end) => { while (i < end && !seen(i)) i++; return i; };
      const lastSeen = (start, i) => { while (i > start && !seen(i - 1)) i--; return i; };
      runs.forEach(place);
      const same = fit.filter(([x, y]) => mine.some(s => s.openTo === x && s.closeFrom === y));
      for (const s of mine) if (!same.some(([x, y]) => s.openTo === x && s.closeFrom === y)) changes.push({ from: s.from, to: s.openTo }, { from: s.closeFrom, to: s.to });
      for (const f of fit) {
        if (same.includes(f)) continue;
        changes.push({ from: f[0], insert: mark }, { from: f[1], insert: mark });
        // Inside code, other symbols would show as typed.
        if (kind === 'code') for (const o of others) if (o.kind !== 'link' && o.from >= f[0] && o.to <= f[1]) changes.push({ from: o.from, to: o.openTo }, { from: o.closeFrom, to: o.to });
      }
    }
    const done = new Set();
    const list = changes.filter(c => (c.insert || c.to > c.from) && !done.has(`${c.from},${c.to},${c.insert}`) && done.add(`${c.from},${c.to},${c.insert}`));
    // "***a**b**c***" can be read two ways. Written with some _ in place of *, it can't.
    const lo = lines[0][2].from, hi = lines[lines.length - 1][2].to, want = shown(state, lo, hi);
    const reads = l => { const set = state.changes(l), next = state.update({ changes: set, filter: false }).state; return shown(next, set.mapPos(lo, -1), set.mapPos(hi, 1)) === want; };
    if (want.length > 5000 || reads(list)) return list;
    const swap = kinds => [
      ...list.map(c => c.insert === mark && kinds.includes(kind) ? { ...c, insert: mark.replace(/\*/g, '_') } : c),
      ...others.filter(s => kinds.includes(s.kind) && /\*/.test(doc.sliceString(s.from, s.openTo)))
        .flatMap(s => [[s.from, s.openTo], [s.closeFrom, s.to]].map(([f, t]) => ({ from: f, to: t, insert: '_'.repeat(t - f) }))),
    ];
    for (const kinds of [['em'], ['strong'], ['em', 'strong']]) { const other = swap(kinds); if (reads(other)) return other; }
    if (kind === 'code') { // code beside a letter can't be bold too
      const alone = [...list, ...others.filter(s => TOGGLES[s.kind] && changes.some(c => c.insert && c.from === s.openTo) && changes.some(c => c.insert && c.from === s.closeFrom))
        .flatMap(s => [{ from: s.from, to: s.openTo }, { from: s.closeFrom, to: s.to }])];
      if (reads(alone)) return alone;
    }
    return null; // Markdown has no way to write it
  }

  /** Turns bold, italic, strikethrough, highlight or code on or off for the selection. With nothing
   * selected, it's for what's typed next. */
  function toggleFormat(view, kind) {
    const { state } = view, r = state.selection.main;
    if (!r.empty) {
      const changes = toggleChanges(state, kind, r.from, r.to);
      if (!changes) return true;
      const set = state.changes(changes);
      const a = set.mapPos(r.from, 1), b = Math.max(a, set.mapPos(r.to, -1));
      view.dispatch({ changes: set, selection: r.anchor <= r.head ? { anchor: a, head: b } : { anchor: b, head: a }, scrollIntoView: true, userEvent: 'input.format' });
      return true;
    }
    if (inCodeAt(state, r.head)) return true;
    const pos = r.head, wait = state.field(pending, false);
    if (wait) {
      const kinds = wait.join ? heldKinds(state, wait.join) : wait.kinds;
      const next = kinds.includes(kind) ? kinds.filter(k => k !== kind) : [...kinds, kind];
      view.dispatch({ effects: setPending.of(next.length ? { pos, kinds: next } : null) });
      return true;
    }
    const spans = spansIn(state, pos, pos);
    const own = spans.find(s => s.kind === kind && s.openTo <= pos && s.closeFrom >= pos);
    if (own && pos === own.closeFrom) {
      // Step out of the format; what was inside it carries on.
      const inner = spans.filter(s => s !== own && TOGGLES[s.kind] && s.from >= own.from && s.to <= own.to && s.openTo <= pos && s.closeFrom >= pos).map(s => s.kind);
      view.dispatch({ selection: { anchor: own.to }, effects: setPending.of(inner.length ? { pos: own.to, kinds: inner } : null) });
      return true;
    }
    const left = !own && spans.find(s => s.kind === kind && s.to === pos);
    if (left) { view.dispatch({ selection: { anchor: left.closeFrom } }); return true; }
    view.dispatch({ effects: setPending.of({ pos, kinds: [kind] }) });
    return true;
  }
  const heldKinds = (state, join) => spansIn(state, join.from, join.from).filter(s => s.closeFrom >= join.from && s.to <= join.to).map(s => s.kind);

  /** The formats all of from..to has, for the toolbar's pressed buttons. */
  function activeIn(state, from, to) {
    const spans = spansIn(state, from, to), marks = marksOf(spans), on = new Set(spans.map(s => s.kind));
    const doc = state.doc;
    if (to - from > 5000) return new Set();
    for (let i = from; i < to && on.size; i++) {
      if (!/\S/.test(doc.sliceString(i, i + 1)) || marks.some(([a, b]) => i >= a && i < b)) continue;
      if (i < contentStart(state, doc.lineAt(i))) continue;
      for (const k of [...on]) if (!spans.some(s => s.kind === k && i >= s.openTo && i < s.closeFrom)) on.delete(k);
    }
    return on;
  }

  /** The Markdown for part of a note, with formats cut by the selection's edges made whole. */
  function wholeSlice(state, from, to) {
    const spans = spansIn(state, from, to).filter(s => s.from < to && s.to > from && !(from <= s.from && to >= s.to));
    if (!spans.length) return state.sliceDoc(from, to);
    const inside = spans.filter(s => Math.max(from, s.openTo) < Math.min(to, s.closeFrom));
    const head = inside.filter(s => s.from < from || (s.openTo > from && s.from < from)), tail = inside.filter(s => s.to > to);
    let a = from, b = to;
    for (const s of spans) { // half a symbol pair at an edge goes
      if (s.from < from && a < s.openTo) a = s.openTo;
      if (a >= s.closeFrom && a < s.to) a = s.to;
      if (s.to > to && b > s.closeFrom) b = s.closeFrom;
      if (b > s.from && b <= s.openTo) b = s.from;
    }
    if (a >= b) return '';
    return head.map(s => state.sliceDoc(s.from, s.openTo)).join('') + state.sliceDoc(a, b) +
      [...tail].reverse().map(s => state.sliceDoc(s.closeFrom, s.to)).join('');
  }

  window.TinyRich = {
    prefixOf, inCodeAt, contentStart, spansIn, marksOf, skipMarks, settle, pending, wholeEdits,
    toggleFormat, activeIn, wholeSlice, fenceAt, noText, isRule,
  };
})();
