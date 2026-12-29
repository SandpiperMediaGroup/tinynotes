// Blocks: every paragraph, list item, table, image and recording has a handle beside it. Drag it to
// move the block, click it for a menu. A note stays plain Markdown: moving a block moves its lines,
// and nothing else in the text changes except list numbers.
// The first half works on text only (tested in scripts/blocks-smoke.cjs); the second is the handle.
const TinyBlocks = (() => {
  const M = window.TinyMarkdown;
  const ITEM = /^([ \t]*)([-*+]|(\d+)([.)]))(?=[ \t]|$)/;
  const leadOf = t => /^[ \t]*/.exec(t)[0];
  const width = lead => [...lead].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);
  const base = ref => { try { ref = decodeURIComponent(ref); } catch {} return ref.split(/[\\/]/).pop(); };
  const recordingOf = t => { const a = M.audioOf(t.trim()); return a && base(a.ref); };

  // ---- the text ----

  /** The note's blocks in order, each { kind, text, from, to, indent }, with what stands between them.
   * A line of a paragraph is a block, because the editor shows every line break. What's indented
   * under a list item, other than items, belongs to it. A recording and its transcript link are one. */
  function parse(text) {
    const parts = M.split(text), list = [];
    let pos = parts.lead.length;
    const add = (kind, t, from) => {
      const last = list[list.length - 1];
      if (kind === 'indented' && last?.kind === 'list' && ITEM.test(t)) kind = 'list';
      const item = kind === 'list' ? ITEM.exec(t) : null;
      const under = last?.kind === 'list' && !item && leadOf(t);
      const underline = last?.kind === 'para' && last.to + 1 === from && /^(=+|-+)\s*$/.test(t);
      const link = last?.kind === 'recording' && /^\[\[([^\]|#]+) transcript(\|[^\]]*)?\]\]\s*$/.exec(t);
      const linked = link && base(link[1]) === last.name.replace(/\.[^.]*$/, '');
      if (under || underline || linked) {
        last.text += text.slice(last.to, from) + t;
        last.to = from + t.length;
        if (underline) last.kind = 'heading';
        if (linked) last.link = `${link[1]} transcript`;
        return;
      }
      const b = { kind, text: t, from, to: from + t.length, indent: item ? width(item[1]) : 0 };
      const name = recordingOf(t);
      if (name) Object.assign(b, { kind: 'recording', name });
      else if (item) Object.assign(b, { num: item[3] && +item[3], mark: item[4] || '-' });
      // Without its closing line it would take in whatever it's moved above.
      else if (kind === 'fence' || kind === 'math') b.open = !closed(kind, t);
      list.push(b);
    };
    parts.blocks.forEach((b, i) => {
      if (['para', 'footnote', 'list', 'indented'].includes(b.kind) && !(b.kind === 'indented' && !(list[list.length - 1]?.kind === 'list'))) {
        let at = pos;
        for (const l of b.src.split('\n')) { add(b.kind === 'footnote' ? 'para' : b.kind, l, at); at += l.length + 1; }
      } else add(b.kind, b.src, pos);
      pos += b.src.length + (parts.seps[i] || '').length;
    });
    const seps = list.map((b, i) => text.slice(b.to, list[i + 1]?.from ?? text.length));
    return { lead: list.length ? text.slice(0, list[0].from) : text, list, seps };
  }
  function closed(kind, t) {
    const lines = t.split('\n'), last = lines[lines.length - 1];
    if (kind === 'math') return /^\$\$.+\$\$\s*$/.test(t) || (lines.length > 1 && /\$\$\s*$/.test(last));
    return lines.length > 1 && last.startsWith(/^(`+|~+)/.exec(t)[1]);
  }
  const write = d => d.lead + d.list.map((b, i) => b.text + d.seps[i]).join('');

  /** Where recording `i`'s block ends, or -1 if nothing marks that. */
  function endOf(d, i) {
    if (d.list[i]?.kind !== 'recording') return -1;
    const k = d.list.findIndex((b, k) => k > i && ['recend', 'recording'].includes(b.kind));
    return d.list[k]?.kind === 'recend' ? k : -1;
  }
  /** The recording whose block `i` is in, as [first, last], or null. */
  function frameOf(d, i) {
    for (let k = i; k >= 0; k--) if (d.list[k].kind === 'recording') { const end = endOf(d, k); return end >= i ? [k, end] : null; }
    return null;
  }

  /** The last block that goes along with block `i`: what's nested under a list item, or captured
   * during a recording. */
  function lastOf(d, i) {
    if (endOf(d, i) > i) return endOf(d, i);
    let j = i;
    if (d.list[i].kind === 'list') while (d.list[j + 1]?.kind === 'list' && d.list[j + 1].indent > d.list[i].indent) j++;
    return j;
  }

  const plain = b => ['para', 'heading', 'recording', 'embed'].includes(b.kind);
  /** Two blocks that would become one without a blank line between them. */
  function apart(a, b) {
    if (a.kind === 'list' && b.kind === 'list') return false;
    if (a.kind === 'heading') return b.kind === 'indented';
    return !(plain(a) && (plain(b) || b.kind === 'fence' || (b.kind === 'list' && b.num == null)));
  }
  const newlines = s => s.split('\n').length - 1;
  const between = (sep, a, b, moved) => b.kind === 'recend' ? '\n' : newlines(sep) < 2 && (apart(a, b) || (moved && (a.kind === 'list') !== (b.kind === 'list'))) ? `\n${sep || '\n'}` : sep || '\n';

  const lists = (a, b) => a?.kind === 'list' && b?.kind === 'list';
  /** `own` stood beside what's taken; `tight` stands between it and other items. */
  function take(d, i, j) {
    const before = i ? d.seps[i - 1] : null, after = d.seps[j], last = j === d.list.length - 1;
    const tight = lists(d.list[i - 1], d.list[i]) ? before : lists(d.list[j], d.list[j + 1]) ? after : '\n';
    const taken = d.list.splice(i, j - i + 1);
    d.seps.splice(i, j - i + 1);
    if (i && last) d.seps[i - 1] = after;
    else if (i) d.seps[i - 1] = between(newlines(before) > newlines(after) ? before : after, d.list[i - 1], d.list[i]);
    else if (last) d.lead += after;
    return { taken, own: before ?? (last ? '\n\n' : after), tight };
  }
  function put(d, at, blocks, own, tight = own) {
    const a = d.list[at - 1], b = d.list[at], first = blocks[0], last = blocks[blocks.length - 1];
    const gap = b?.kind === 'recend' ? '\n\n' : a && b ? d.seps[at - 1] : own;
    const inner = blocks.map((x, i) => blocks[i + 1] ? x.sep : '');
    const into = lists(a, b), side = (x, y) => lists(x, y) && !into ? tight : between(gap, x, y, true);
    let above = a && side(a, first), below = b && side(last, b);
    // A blank line on one side only would look odd, except where it joins a list.
    if (a && b && newlines(above) > newlines(below) && !lists(last, b) && b.kind !== 'recend') below = above;
    if (a && b && newlines(below) > newlines(above) && !lists(a, first)) above = below;
    inner[inner.length - 1] = b ? below : d.seps[at - 1] ?? '';
    if (a) d.seps[at - 1] = above;
    d.list.splice(at, 0, ...blocks);
    d.seps.splice(at, 0, ...inner);
  }

  /** The items numbered together with block `k`. */
  function group(d, k) {
    const me = d.list[k], out = [me];
    if (me?.kind !== 'list' || me.num == null) return [];
    for (const step of [-1, 1]) for (let i = k + step; d.list[i]?.kind === 'list' && d.list[i].indent >= me.indent; i += step) {
      if (d.list[i].indent > me.indent) continue;
      if (d.list[i].mark !== me.mark) break;
      if (step < 0) out.unshift(d.list[i]); else out.push(d.list[i]);
    }
    return out;
  }
  const setNum = (b, n) => { b.text = b.text.replace(/^([ \t]*)\d+/, `$1${n}`); b.num = n; };
  function renumber(items, start) { items.forEach((b, i) => { if (b.num !== start + i) setNum(b, start + i); }); }

  /** Takes blocks i..j out, keeping the numbers of the list they were in going. */
  function without(d, i, j) {
    const items = group(d, i), start = items[0]?.num, same = items.length > 1 && items.every(b => b.num === start);
    const left = items.filter(b => b !== d.list[i]);
    const out = take(d, i, j);
    return { ...out, left, start, same };
  }

  function remove(text, i, alone) {
    const d = parse(text), o = without(d, i, alone ? i : lastOf(d, i));
    if (o.left.length && !o.same) renumber(o.left, o.start);
    return write(d);
  }

  /** Where block `i` can go: positions between blocks, 0 being above the first. */
  function places(d, i) {
    const j = lastOf(d, i), item = d.list[i].kind === 'list', out = [];
    // Indented code right under a list would become part of it.
    const joins = (a, b) => a?.kind === 'list' && b?.kind === 'indented';
    if (d.list[i].kind === 'recend' || joins(d.list[i - 1], d.list[j + 1])) return [i];
    for (let at = 0; at <= d.list.length; at++) {
      if (at > i && at <= j) continue;
      const next = d.list[at];
      if (at !== i && at !== j + 1 && (joins(d.list[at - 1], d.list[i]) || joins(d.list[i], next))) continue;
      // One recording doesn't go into another, and nothing goes into one that captured nothing.
      const into = next && at !== i && at !== j + 1 && frameOf(d, at);
      if (into && into[0] < at && (d.list[i].kind === 'recording' || into[1] === into[0] + 1)) continue;
      if (d.list[at - 1]?.open) continue; // nothing is after it as long as it isn't closed
      if (!item && next?.kind === 'list' && next.indent && at !== i) continue; // it would cut an item from its parent
      out.push(at);
    }
    return out;
  }

  function move(text, i, at) {
    const d = parse(text), j = lastOf(d, i);
    if (at >= i && at <= j + 1) return text;
    const seps = d.seps.slice(i, j + 1);
    const { taken, own, tight, left, start, same } = without(d, i, j);
    taken.forEach((b, k) => { b.sep = seps[k]; });
    if (at > j) at -= j - i + 1;
    const me = taken[0];
    if (me.kind === 'list') {
      // It joins the list it lands in, at that level.
      const beside = [d.list[at], d.list[at - 1]].find(b => b?.kind === 'list');
      const was = leadOf(me.text), now = beside ? leadOf(beside.text) : '';
      if (was !== now) for (const b of taken) {
        b.text = b.text.split('\n').map(l => !l.trim() ? l : now + (l.startsWith(was) ? l.slice(was.length) : ' '.repeat(Math.max(0, width(leadOf(l)) - width(was))) + l.trimStart())).join('\n');
        b.indent = width(leadOf(b.text));
      }
    }
    put(d, at, taken, own, tight);
    const now = group(d, d.list.indexOf(me)), others = now.filter(b => b !== me);
    const home = others.some(b => left.includes(b));
    if (now.length) {
      if (home ? same : others.length > 1 && others.every(b => b.num === others[0].num)) setNum(me, others[0].num);
      else renumber(now, home ? start : others.length ? Math.min(...others.map(b => b.num)) : 1);
    }
    if (left.length && !home && !same) renumber(left, start);
    return write(d);
  }

  function duplicate(text, i) {
    const d = parse(text), j = lastOf(d, i), own = i ? d.seps[i - 1] : j < d.list.length - 1 ? d.seps[j] : '\n\n';
    const copy = d.list.slice(i, j + 1).map((b, k) => ({ ...b, sep: d.seps[i + k] }));
    const items = group(d, i), start = items[0]?.num, same = items.length > 1 && items.every(b => b.num === start);
    put(d, j + 1, copy, own, lists(d.list[i - 1], d.list[i]) ? own : '\n');
    if (items.length && !same) renumber(group(d, i), start);
    return write(d);
  }

  /** The paragraphs a recording's transcript put in the note, as they were written (transcripts.rs). */
  function said(transcript) {
    const time = /^\*\*(?:\d+:)?\d+:\d\d\*\* /;
    return transcript.replace(/\r/g, '').split(/\n\s*\n/).map(p => p.trim().split('\n').map(l => l.trim())).filter(p => p.every(l => time.test(l)))
      .map(p => p.map(l => l.replace(time, '')).join(' ')).filter(t => !/^!\[/.test(t))
      .map(t => /^\d+[.)]/.test(t) ? t.replace(/^\d+/, '$&\\') : /^[#\-+>*|`=]/.test(t) ? `\\${t}` : t);
  }
  /** Which blocks after recording `i` are its words, unedited. */
  function wordsOf(d, i, transcript) {
    const want = said(transcript), out = [];
    for (let k = i + 1; k < d.list.length; k++) {
      const at = want.indexOf(d.list[k].text.trimEnd());
      if (at >= 0) { want.splice(0, at + 1); out.push(k); }
    }
    return out;
  }
  function removeAll(text, indexes) { return [...indexes].sort((a, b) => b - a).reduce((t, i) => remove(t, i, true), text); }

  // ---- the handle ----

  const pane = $('note-pane'), menu = $('block-menu');
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.id = 'block-handle';
  handle.tabIndex = -1;
  handle.hidden = true;
  handle.setAttribute('aria-label', 'Move or remove this block');
  handle.setAttribute('aria-haspopup', 'menu');
  handle.innerHTML = '<svg viewBox="0 0 24 24">' + [6, 12, 18].map(y => `<circle cx="9" cy="${y}" r="1.7"/><circle cx="15" cy="${y}" r="1.7"/>`).join('') + '</svg>';
  document.body.append(handle);
  let on = null, onDoc = null, drag = null, parsed = null; // `on`: the index of the block the handle is for

  const view = () => editor.view, text = () => view().state.doc.toString();
  const usable = () => !!state.note && !state.note.readOnly && !state.note.conflict && !state.rawMode && !!view();
  function blocks() {
    const doc = view().state.doc;
    if (parsed?.doc !== doc) parsed = { doc, d: parse(doc.toString()) };
    return parsed.d;
  }
  const lineBox = pos => { const v = view(), b = v.lineBlockAt(pos); return { top: b.top + v.documentTop, bottom: b.bottom + v.documentTop }; };
  function boxOf(d, i, j = i) { return { top: lineBox(d.list[i].from).top, bottom: lineBox(d.list[j].to).bottom }; }
  /** Being recorded: it can't be moved or removed until it's done. */
  const live = b => b.kind === 'recording' && !!TinyRecorder?.isLive(b.name);

  function at(y) {
    const v = view(), h = y - v.documentTop;
    if (h < 0 || h > v.contentHeight) return -1;
    const pos = v.lineBlockAtHeight(h).from;
    return blocks().list.findIndex(b => pos >= b.from && pos <= b.to);
  }
  // The frame around a recording's block. It scrolls with the text, so it only follows changes to it.
  const frame = document.createElement('div');
  frame.id = 'rec-frame';
  let framing = null;
  /** A recording that captured nothing yet is only its bar. */
  const framed = f => !!f && f[1] > f[0] + 1;
  function outline(f) {
    const v = view(), d = blocks();
    framing = framed(f) ? d.list[f[0]].name : null;
    frame.classList.toggle('on', !!framing);
    if (!framing) return;
    if (frame.parentElement !== v.dom) { v.dom.append(frame); sizes.disconnect(); sizes.observe(v.contentDOM); }
    const top = v.dom.getBoundingClientRect().top;
    frame.style.top = `${lineBox(d.list[f[0]].from).top - top - 5}px`;
    frame.style.height = `${lineBox(d.list[f[1] - 1].to).bottom - lineBox(d.list[f[0]].from).top + 15}px`;
  }
  const sizes = new ResizeObserver(() => {
    if (!framing || !view()) return;
    const d = blocks(), i = d.list.findIndex(b => b.name === framing);
    outline(i < 0 ? null : frameOf(d, i));
  });
  function hide() { if (!drag && menu.hidden) { handle.hidden = true; on = null; } }
  function show(i) {
    const d = blocks(), b = d.list[i], v = view(), edge = v.contentDOM.getBoundingClientRect().left;
    if (!b || b.open || live(b) || b.kind === 'recend') return hide();
    const top = lineBox(b.from).top;
    let mid = top + 14, inset = 0;
    if (b.kind === 'recording') mid = top + 30;
    else if (['para', 'heading', 'list', 'quote'].includes(b.kind)) {
      const c = v.coordsAtPos(b.from, 1);
      if (c && c.bottom - c.top < 60) mid = (c.top + c.bottom) / 2;
      const node = v.domAtPos(b.from).node, ln = (node.nodeType === 1 ? node : node.parentElement)?.closest?.('.cm-line');
      if (b.kind === 'list' && ln) inset = parseFloat(getComputedStyle(ln).paddingLeft) - 22 || 0;
    }
    const area = pane.getBoundingClientRect();
    if (mid < area.top + 8 || mid > area.bottom - 8) return hide();
    on = i; onDoc = v.state.doc;
    handle.hidden = false;
    const w = handle.offsetWidth, out = framed(frameOf(d, i)) ? 10 : 0; // clear of the frame
    handle.style.left = `${Math.max(area.left + 1, edge + inset - w - 4 - out)}px`;
    handle.style.top = `${mid - handle.offsetHeight / 2}px`;
  }
  document.addEventListener('pointermove', e => {
    if (drag || !menu.hidden || e.buttons) return;
    if (e.target === handle || handle.contains(e.target)) return;
    const over = !!state.note && !state.rawMode && !!view() && e.pointerType !== 'touch' && pane.contains(e.target);
    const i = over ? at(e.clientY) : -1;
    if (view()) outline(i < 0 ? null : frameOf(blocks(), i));
    if (!over || !usable()) return hide();
    if (i < 0) return hide();
    if (i !== on || onDoc !== view().state.doc || handle.hidden) show(i);
  });
  document.documentElement.addEventListener('pointerleave', () => { if (!drag && view()) outline(null); hide(); });
  document.addEventListener('scroll', e => { if (e.target.contains?.(pane) || pane.contains(e.target)) { if (drag) aim(); else hide(); } }, true);
  document.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(false); } else if (!drag) hide();
  }, true);

  function commit(next) {
    editor.rewrite(next);
    parsed = null;
    handle.hidden = true; on = null;
  }

  // ---- dragging ----

  handle.onpointerdown = e => {
    e.preventDefault();
    if (e.button || on == null) return;
    if (onDoc !== view().state.doc) return hide();
    const open = !menu.hidden && menu.dataset.for === String(on);
    closeMenus();
    const x = e.clientX, y = e.clientY, i = on;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = ev => {
      if (!drag && Math.hypot(ev.clientX - x, ev.clientY - y) > 4) start(i);
      if (drag) { drag.x = ev.clientX; drag.y = ev.clientY; aim(); }
    };
    handle.onpointerup = () => { const d = drag; stop(true); if (!d && !open) openMenu(i); };
    handle.onpointercancel = () => stop(false);
  };
  handle.onmousedown = e => { e.preventDefault(); e.stopPropagation(); }; // the caret stays where it is

  const part = cls => { const el = document.createElement('div'); el.className = cls; document.body.append(el); return el; };
  function start(i) {
    const v = view(), d = blocks(), j = lastOf(d, i), box = boxOf(d, i, j), host = v.contentDOM.getBoundingClientRect();
    const ghost = part('editor cm-host block-ghost');
    ghost.innerHTML = '<div class="cm-editor"><div class="cm-scroller"><div class="cm-content"></div></div></div>';
    ghost.style.width = `${host.width}px`;
    for (const el of v.contentDOM.children) {
      const r = el.getBoundingClientRect();
      if (r.height && r.top >= box.top - 1 && r.bottom <= box.bottom + 1) ghost.querySelector('.cm-content').append(el.cloneNode(true));
    }
    drag = { i, j, d, doc: v.state.doc, at: null, places: places(d, i), ghost, shade: part('block-shade'), line: part('block-line'), left: host.left, width: host.width, frame: 0 };
    document.body.classList.add('block-dragging');
  }
  /** Shows where it would go, and scrolls near the top and bottom. */
  function aim() {
    if (!drag) return;
    if (drag.doc !== view().state.doc) return stop(false); // the note changed underneath
    const { d, i, j, y } = drag, n = d.list.length;
    let best = null;
    for (const p of drag.places) {
      const above = p ? boxOf(d, p - 1).bottom : null, below = p < n ? boxOf(d, p).top : null;
      const edge = above == null ? below - 5 : below == null ? above + 5 : (above + below) / 2;
      if (!best || Math.abs(edge - y) < Math.abs(best.edge - y)) best = { p, edge };
    }
    drag.at = best.p;
    const stay = best.p >= i && best.p <= j + 1, src = boxOf(d, i, j);
    const into = stay || best.p >= n ? null : frameOf(d, best.p);
    outline(into && into[0] < best.p ? into : null); // it goes in there
    drag.line.hidden = stay;
    Object.assign(drag.line.style, { left: `${drag.left}px`, width: `${drag.width}px`, top: `${best.edge - 1.5}px` });
    Object.assign(drag.shade.style, { left: `${drag.left}px`, width: `${drag.width}px`, top: `${src.top}px`, height: `${src.bottom - src.top}px` });
    Object.assign(drag.ghost.style, { left: `${drag.x + 14}px`, top: `${y + 10}px` });
    Object.assign(handle.style, { left: `${drag.x - handle.offsetWidth / 2}px`, top: `${y - handle.offsetHeight / 2}px` });
    cancelAnimationFrame(drag.frame);
    const area = pane.getBoundingClientRect(), near = 48;
    const by = y < area.top + near ? y - area.top - near : y > area.bottom - near ? y - area.bottom + near : 0;
    if (by) drag.frame = requestAnimationFrame(() => { const was = pane.scrollTop; pane.scrollTop += Math.max(-16, Math.min(16, by / 3)); if (pane.scrollTop !== was) aim(); });
  }
  function stop(drop) {
    handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
    const g = drag;
    if (!g) return;
    drag = null;
    outline(null);
    cancelAnimationFrame(g.frame);
    for (const el of [g.ghost, g.shade, g.line]) el.remove();
    document.body.classList.remove('block-dragging');
    if (drop && g.at != null && g.doc === view().state.doc) {
      const now = text(), next = move(now, g.i, g.at);
      if (next !== now) return commit(next);
    }
    handle.hidden = true; on = null;
  }

  // ---- the menu ----

  async function openMenu(i) {
    const d = blocks(), b = d.list[i], doc = view().state.doc, note = state.note;
    if (!b) return;
    const rec = b.kind === 'recording', end = endOf(d, i);
    let found = null, words = [];
    if (rec) {
      found = await invoke('resolve_audio', { note: note.path, target: M.audioOf(b.text.split('\n')[0].trim()).ref }).catch(() => null);
      const path = b.link && await invoke('resolve_link', { target: b.link, from: note.path }).catch(() => null);
      const own = path && await invoke('read_note', { path }).catch(() => null);
      if (end > i) words = d.list.slice(i + 1, end).map((_, k) => i + 1 + k);
      else if (own) words = wordsOf(d, i, own.raw);
      if (state.note !== note || view().state.doc !== doc) return;
    }
    for (const el of menu.querySelectorAll('[data-action]')) el.hidden = {
      duplicate: rec, remove: rec, reveal: !found, 'remove-recording': !rec, 'remove-words': !words.length,
    }[el.dataset.action];
    menu.querySelector('[data-action="remove-words"]').lastChild.data = end > i ? 'Remove recording and what’s in it' : 'Remove recording and its text';
    menu.querySelector('.menu-sep').hidden = rec && !found;
    menu.dataset.for = String(i);
    menu.pick = action => {
      if (state.note !== note || view().state.doc !== doc) return;
      const now = text();
      if (action === 'duplicate') commit(duplicate(now, i));
      if (action === 'remove') commit(remove(now, i));
      if (action === 'reveal') invoke('reveal_recording', { file: found.file }).catch(err => notice(String(err), true));
      if (action === 'remove-recording') removeRecording(b, found, end > i ? [i, end] : [i]);
      if (action === 'remove-words') removeRecording(b, found, end > i ? [i, ...words, end] : [i, ...words]);
    };
    const r = handle.getBoundingClientRect();
    placeFloating(menu, r.left, r.bottom + 4);
    handle.setAttribute('aria-expanded', 'true');
    menuFrom = () => view().contentDOM;
    menu.querySelector('button:not([hidden])').focus({ preventScroll: true });
  }
  menu.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    closeMenus();
    menu.pick?.(b.dataset.action);
    hide();
    if (!e.detail) backFromMenu();
  };
  new MutationObserver(() => { if (menu.hidden) { handle.removeAttribute('aria-expanded'); hide(); } }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });

  // ---- recordings that were removed ----

  const removed = new Map(); // audio file's name -> what went to the trash, to bring back with undo
  async function removeRecording(b, found, indexes) {
    const note = state.note, library = note.library, first = b.text.split('\n')[0];
    TinyRecorder?.stopPlaying(found?.path);
    editor.tidy();
    commit(removeAll(text(), indexes));
    const undo = editor.undoable(), after = text();
    notice('Recording removed', false, { label: 'Undo', run: async () => {
      notice('');
      await gone;
      await restore(b.name);
      if (state.note?.path !== note.path) { await selectNote(note.path); if (state.note?.path !== note.path) return; }
      if (text().includes(first) || undo.back()) return; // undone already, or now
      editor.rewrite(text() === after ? undo.before : `${text().trimEnd()}\n\n${b.text}\n`);
    } });
    const gone = (async () => {
      if (!found || !(await flushAll())) return;
      const items = await invoke('remove_recording', { file: found.file, library });
      if (items.length) removed.set(b.name, { items, library });
    })().catch(err => notice(String(err), true));
    await gone;
    // Undone with the keyboard before the file had gone.
    if (state.note?.path === note.path && text().includes(first)) { if (await restore(b.name)) TinyRecorder?.redraw(); }
  }
  /** Brings a removed recording's files back, when its line is in a note again. True if it did. */
  async function restore(name) {
    const r = removed.get(name);
    if (!r) return false;
    removed.delete(name);
    return invoke('restore_recording', r).then(() => true, err => { removed.set(name, r); notice(String(err), true); return false; });
  }

  return { parse, places, frameOf, move, remove, duplicate, wordsOf, removeAll, restore, hide };
})();
window.TinyBlocks = TinyBlocks;
