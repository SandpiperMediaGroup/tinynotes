// TinyNotes main window and sticky notes.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const windows = /Win/.test(navigator.platform);
// Name the file manager the way each system does.
for (const el of document.querySelectorAll('.reveal-label')) el.textContent = mac ? 'Show in Finder' : windows ? 'Show in File Explorer' : 'Show in folder';
const stickyPath = new URLSearchParams(location.search).get('note');
if (stickyPath) document.body.classList.add('sticky-note');
else if (mac) document.body.classList.add('mac-titlebar');
else document.body.classList.add('own-titlebar');

const ICON = {
  recent: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4"/></svg>',
  starred: '<svg viewBox="0 0 24 24"><path d="m12 3.5 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
  agents: '<svg viewBox="0 0 24 24"><path d="M12 3c.6 4.5 2.5 6.4 7 7-4.5.6-6.4 2.5-7 7-.6-4.5-2.5-6.4-7-7 4.5-.6 6.4-2.5 7-7z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3c.6 4.5 2.5 6.4 7 7-4.5.6-6.4 2.5-7 7-.6-4.5-2.5-6.4-7-7 4.5-.6 6.4-2.5 7-7z"/></svg>',
};
const VIEWS = { recent: 'All Notes', starred: 'Starred', agents: 'From Agents' };

const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

const state = {
  lib: null,
  notes: [],
  topics: [],
  view: store.get('view', { kind: 'recent' }),
  query: '',
  hits: null,
  selected: null,
  note: null, // { path, title, head, crlf, raw, modified, ownTopics, topics, starred, agent, props, backlinks }
  // Editing style: rich text, Markdown (syntax on the caret's line) or code (the whole file).
  mode: 'rich',
  rawMode: false,
  showProps: store.get('showProps', false),
  properties: { preview: true, topics: true, agent: true, updated: true, ...store.get('properties', {}) },
  collapsedGroups: new Set(store.get('collapsedGroups', [])),
  layout: { group: 'updated', groupDesc: true, order: 'updated', orderDesc: true, ...store.get('layout', {}) },
  openTopics: new Set(store.get('openTopics', [])),
  saving: Promise.resolve(),
};

// ---- helpers ----

// A small toast at the bottom of the window: it doesn't push anything down, fades after a few
// seconds (longer for errors to read), stays while the pointer is on it, and closes on click.
function notice(text) {
  const n = $('notice');
  clearTimeout(notice.timer);
  if (!text) { n.classList.remove('show'); return; }
  n.textContent = text;
  n.hidden = false;
  requestAnimationFrame(() => n.classList.add('show'));
  const hide = () => { n.classList.remove('show'); };
  const wait = Math.min(9000, 3000 + text.length * 40);
  notice.timer = setTimeout(hide, wait);
  n.onmouseenter = () => clearTimeout(notice.timer);
  n.onmouseleave = () => { notice.timer = setTimeout(hide, 2000); };
  n.onclick = hide;
}

async function call(cmd, args) {
  try { return await invoke(cmd, args); }
  catch (err) { notice(String(err)); throw err; }
}

function when(ms) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const mins = (now - d) / 60000;
  if (mins < 1) return 'now';
  if (mins < 60) return `${Math.floor(mins)}m`;
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((day(now) - day(d)) / 86400000);
  if (days === 0) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

function bucket(ms) {
  const now = new Date(), d = new Date(ms);
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((day(now) - day(d)) / 86400000);
  if (days <= 0) return [0, 'Today'];
  if (days === 1) return [1, 'Yesterday'];
  if (days < 7) return [2, 'This week'];
  if (days < 31) return [3, 'This month'];
  return [4, 'Earlier'];
}

const under = (topic, name) => { const t = topic.toLowerCase(), n = name.toLowerCase(); return t === n || t.startsWith(n + '/'); };
const topicLabel = name => name.split('/').pop();
const agentName = a => a ? a.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).replace(/^Claude Code$/i, 'Claude Code') : '';

function splitRaw(raw) {
  const crlf = raw.includes('\r\n');
  const text = crlf ? raw.replace(/\r\n/g, '\n') : raw;
  let head = '', body = text;
  const t = text.startsWith('﻿') ? text.slice(1) : text;
  const bom = text.length - t.length;
  if (t.startsWith('---\n')) {
    const lines = t.slice(4).split('\n');
    let off = 4;
    for (const l of lines) {
      if (l === '---' || l === '...') { head = text.slice(0, bom + off + l.length + 1); body = text.slice(head.length); break; }
      off += l.length + 1;
    }
  }
  return { head, body, crlf };
}

// ---- data ----

async function loadAll() {
  state.lib = await invoke('library_state');
  if (!state.lib.chosen || state.lib.missing) { state.notes = []; state.topics = []; }
  else {
    [state.notes, state.topics] = await Promise.all([invoke('list_notes'), invoke('list_topics')]);
  }
  if (state.view.kind === 'topic' && !state.topics.some(t => t.name.toLowerCase() === state.view.topic.toLowerCase())) state.view = { kind: 'recent' };
  if (state.query) state.hits = await invoke('search', { query: state.query }).catch(() => []);
}

function viewNotes() {
  const v = state.view;
  return state.notes.filter(n => v.kind === 'starred' ? n.starred : v.kind === 'agents' ? !!n.agent
    : v.kind === 'topic' ? n.topics.some(t => under(t, v.topic)) : true);
}

function viewTitle() {
  return state.view.kind === 'topic' ? topicLabel(state.view.topic) : VIEWS[state.view.kind] || 'All Notes';
}

// ---- rendering: sidebar ----

function renderSidebar() {
  const counts = { recent: state.notes.length, starred: state.notes.filter(n => n.starred).length, agents: state.notes.filter(n => n.agent).length };
  // Starred and From Agents only show once they have notes (or are the open view).
  const shown = id => id === 'recent' || counts[id] > 0 || state.view.kind === id;
  $('primary-nav').innerHTML = Object.entries(VIEWS).filter(([id]) => shown(id)).map(([id, label]) =>
    `<button class="nav-row" data-view="${id}"${state.view.kind === id ? ' aria-current="page"' : ''}><span class="nav-icon">${ICON[id]}</span><span class="label">${label}</span><span class="n">${counts[id].toLocaleString()}</span></button>`).join('');
  for (const b of $('primary-nav').children) b.onclick = () => setView({ kind: b.dataset.view });

  const kids = new Map();
  for (const t of state.topics) {
    const p = (t.parent || '').toLowerCase();
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(t);
  }
  const rows = [];
  const walk = (parent, depth) => {
    for (const t of kids.get(parent) || []) {
      const key = t.name.toLowerCase();
      const children = kids.get(key) || [];
      const open = state.openTopics.has(key);
      const current = state.view.kind === 'topic' && state.view.topic.toLowerCase() === key;
      const icon = depth === 0
        ? `<span class="topic-dot topic-icon" style="--topic:${esc(t.color)}" aria-hidden="true"><i>${esc(t.label[0]?.toUpperCase() || '')}</i></span>`
        : '<span class="sub-mark topic-icon" aria-hidden="true">#</span>';
      const motion = state.toggled === key ? ' just-toggled' : state.toggled && parent === state.toggled ? ' entering' : '';
      rows.push(`<div class="nav-row topic-row${children.length ? ' has-children' : ''}${motion}" role="button" tabindex="0" data-topic="${esc(t.name)}" data-open="${open}" style="padding-left:${8 + depth * 16}px"${current ? ' aria-current="page"' : ''}>
        <span class="nav-icon">${icon}${children.length ? `<span class="chevron" role="button" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(t.label)}">${ICON.chevron}</span>` : ''}</span>
        <span class="label">${esc(t.label)}</span><span class="n">${t.count.toLocaleString()}</span>
        <button class="more" aria-label="Topic actions for ${esc(t.label)}" title="Topic actions">${ICON.more}</button></div>`);
      if (open) walk(key, depth + 1);
    }
  };
  walk('', 0);
  state.toggled = null;
  const nav = $('topic-nav');
  nav.innerHTML = rows.join('');
  for (const row of nav.querySelectorAll('.topic-row')) {
    const name = row.dataset.topic;
    row.onclick = e => {
      if (e.target.closest('.chevron')) { toggleTopic(name); return; }
      if (e.target.closest('.more')) { openTopicMenu(name, e.target.closest('.more')); return; }
      setView({ kind: 'topic', topic: name });
    };
    row.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView({ kind: 'topic', topic: name }); }
      if (e.key === 'ArrowRight' && row.classList.contains('has-children') && row.dataset.open !== 'true') toggleTopic(name);
      if (e.key === 'ArrowLeft' && row.dataset.open === 'true') toggleTopic(name);
    };
    row.oncontextmenu = e => { e.preventDefault(); openTopicMenu(name, row); };
  }
}

function toggleTopic(name) {
  const key = name.toLowerCase();
  if (state.openTopics.has(key)) state.openTopics.delete(key); else state.openTopics.add(key);
  store.set('openTopics', [...state.openTopics]);
  state.toggled = key;
  renderSidebar();
}

function setView(view) {
  state.view = view;
  if (state.drawer) { state.drawer = false; applyPanes(); }
  store.set('view', view);
  if (state.query) closeSearch();
  renderSidebar();
  renderList();
  renderHeader();
}

// ---- rendering: list ----

// Grouping and ordering work as in TinyTasks: each note sits in one group, groups fold, and
// the group without a value (No topic, You) stays last whichever way the groups run.
function groupsFor(notes) {
  const L = state.layout;
  const titleCmp = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
  const sorted = [...notes].sort((a, b) => {
    const r = L.order === 'title' ? titleCmp(a, b) : a.modified - b.modified;
    return L.orderDesc ? -r : r;
  });
  // Inside a topic, grouping by topic would repeat the topic you picked, so it shows one list.
  if (L.group === 'none' || (L.group === 'topic' && state.view.kind === 'topic')) return [{ key: '', label: '', rows: sorted }];
  const groups = new Map();
  const add = (key, label, n, extra) => { if (!groups.has(key)) groups.set(key, { key, label, rows: [], ...extra }); groups.get(key).rows.push(n); };
  for (const n of sorted) {
    if (L.group === 'updated') { const [k, label] = bucket(n.modified); add(-k, label, n); } // newest first when descending
    else if (L.group === 'agent') n.agent ? add('a' + agentName(n.agent).toLowerCase(), agentName(n.agent), n) : add('', 'You', n);
    else if (L.group === 'topic') {
      const t = n.topics[0];
      if (!t) add('', 'No topic', n);
      else { const top = t.split('/')[0]; add(t.toLowerCase(), t.split('/').join(' › '), n, { topic: state.topics.find(x => x.name.toLowerCase() === top.toLowerCase()) }); }
    }
  }
  const list = [...groups.values()];
  const missing = g => g.key === '';
  list.sort((a, b) => Number(missing(a)) - Number(missing(b)) ||
    (typeof a.key === 'number' ? a.key - b.key : a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })) * (L.groupDesc ? -1 : 1));
  return list;
}

function rowHtml(n, hit) {
  const P = state.properties;
  const pre = hit ? `${esc(hit.snippet.pre)}<mark>${esc(hit.snippet.hit)}</mark>${esc(hit.snippet.post)}` : esc(n.preview);
  const where = P.topics && n.topics.length ? n.topics.map(t => t.split('/').join(' › ')).join(' · ') : '';
  const agent = P.agent && n.agent ? `<span class="agent-badge">${ICON.spark}${esc(agentName(n.agent))}</span>` : '';
  const time = P.updated ? esc(when(n.modified)) : '';
  const meta = (where ? `<span class="where">${esc(where)}</span>` : '') + agent + (time ? `<span class="time-sub">${time}</span>` : '');
  return `<div class="row" role="listitem" tabindex="0" data-path="${esc(n.path)}" aria-selected="${n.path === state.selected}">
    <div class="row-top"><span class="row-title">${esc(n.title)}</span>${n.starred ? `<span class="row-star" role="img" aria-label="Starred">${ICON.starred}</span>` : ''}${time ? `<span class="row-time">${time}</span>` : ''}</div>
    ${P.preview || hit ? `<div class="row-preview">${pre || '&nbsp;'}</div>` : ''}
    ${meta ? `<div class="row-meta">${meta}</div>` : ''}
  </div>`;
}

function renderList() {
  const list = $('list');
  let html = '';
  let count;
  if (state.query) {
    const byPath = new Map(state.notes.map(n => [n.path, n]));
    const hits = (state.hits || []).filter(h => byPath.has(h.path));
    count = hits.length;
    $('result-label').textContent = state.hits == null ? 'Searching…' : `${count.toLocaleString()} ${count === 1 ? 'note' : 'notes'} · title matches first`;
    html = hits.map(h => rowHtml(byPath.get(h.path), h)).join('');
    // Nothing called exactly this yet? Offer to write it.
    if (state.hits != null && !stickyPath && !state.notes.some(n => n.title.toLowerCase() === state.query.toLowerCase()))
      html += `<button class="create-row" data-title="${esc(state.query)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Create “${esc(state.query)}”</span></button>`;
    $('empty').textContent = 'Nothing matches.';
  } else {
    const notes = viewNotes();
    count = notes.length;
    for (const g of groupsFor(notes)) {
      const fold = JSON.stringify([state.view.kind, state.layout.group, g.key]);
      const shut = !!g.label && state.collapsedGroups.has(fold);
      if (g.label) {
        const icon = g.topic ? `<span class="topic-dot" style="--topic:${esc(g.topic.color)}" aria-hidden="true"><i>${esc(g.topic.label[0]?.toUpperCase() || '')}</i></span>`
          : state.layout.group === 'agent' && g.key ? `<span class="agent-badge">${ICON.spark}</span>` : '';
        html += `<button class="group-head" data-fold="${esc(fold)}" aria-expanded="${!shut}" aria-label="${esc(g.label)}, ${g.rows.length} notes">${icon}<span class="group-label">${esc(g.label)}</span><span class="n">${g.rows.length}</span><span class="group-chevron" aria-hidden="true">›</span></button>`;
      }
      if (!shut) html += g.rows.map(n => rowHtml(n)).join('');
    }
    $('empty').textContent = state.view.kind === 'starred' ? 'Star notes to keep them here.'
      : state.view.kind === 'agents' ? 'Notes your agents write will show up here.'
      : state.view.kind === 'topic' ? 'No notes in this topic yet. Press + to write one.'
      : state.lib?.chosen ? 'No notes yet. Press + to write one.' : '';
  }
  list.innerHTML = html;
  $('empty').hidden = !!html;
  state.listCount = count;
  for (const head of list.querySelectorAll('.group-head')) head.onclick = () => {
    const k = head.dataset.fold;
    state.collapsedGroups.has(k) ? state.collapsedGroups.delete(k) : state.collapsedGroups.add(k);
    store.set('collapsedGroups', [...state.collapsedGroups]);
    renderList();
    list.querySelector(`.group-head[data-fold="${CSS.escape(k)}"]`)?.focus();
  };
  for (const b of list.querySelectorAll('.create-row')) b.onclick = () => newNoteTitled(b.dataset.title);
  for (const row of list.querySelectorAll('.row')) {
    row.onclick = () => selectNote(row.dataset.path);
    row.onkeydown = e => { if (e.key === 'Enter') selectNote(row.dataset.path); if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moveSelection(e.key === 'ArrowDown' ? 1 : -1, true); };
    row.oncontextmenu = e => { e.preventDefault(); openRowMenu(row.dataset.path, e.clientX, e.clientY); };
  }
  renderHeader();
}

function moveSelection(step, focus) {
  const rows = [...$('list').querySelectorAll('.row')];
  if (!rows.length) return;
  let i = rows.findIndex(r => r.dataset.path === state.selected);
  i = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + step));
  selectNote(rows[i].dataset.path);
  rows[i].scrollIntoView({ block: 'nearest' });
  if (focus) rows[i].focus();
}

function renderHeader() {
  $('heading').textContent = state.query ? 'Search' : viewTitle();
  const note = state.note;
  document.body.classList.toggle('has-note', !!note);
  applyPanes();
  if (note) {
    $('edited').textContent = `Edited ${when(note.modified)}`;
    $('star-toggle').setAttribute('aria-pressed', String(note.starred));
    $('star-toggle').title = $('star-toggle').ariaLabel = note.starred ? 'Unstar' : 'Star';
  }
  for (const b of $('note-menu').querySelectorAll('[data-mode]')) {
    b.setAttribute('aria-checked', String(b.dataset.mode === state.mode));
    b.hidden = !MODES.includes(b.dataset.mode);
  }
  $('props-toggle').setAttribute('aria-checked', String(state.showProps));
  $('search-toggle').setAttribute('aria-pressed', String(!$('search-box').hidden));
  syncMenu();
}

// ---- the open note ----

// The editor is CodeMirror, drawn to look like rich text (cm-editor.js).
const Engine = window.CMEditor;
document.body.dataset.engine = 'codemirror';
const MODES = ['rich', 'markdown', 'code'];
state.mode = MODES.includes(store.get('editMode', 'rich')) ? store.get('editMode', 'rich') : 'rich';
state.rawMode = state.mode === 'code';
const editor = new Engine($('editor'), {
  revealSyntax: state.mode === 'markdown',
  onChange: body => save(body),
  onWikilink: target => openLink(target),
  onLink: url => call('open_link', { url }).catch(() => {}),
  askLink: () => askLink(),
  pickNote: (done, anchor) => openPicker({ anchor, placeholder: 'Link to note…', items: q => noteItems(q), onPick: item => done(item.title) }),
  linkItems: q => noteItems(q),
  onText: () => { scheduleStatus(); refreshFind(); },
});

window.tinyEditor = editor; // for tests

function askLink() {
  // Inline prompt for a URL; returns synchronously only when the clipboard holds one.
  const s = getSelection();
  const range = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
  openPicker({ anchor: editor.toolbar, placeholder: 'Paste a link and press Enter', items: q => q.trim() ? [{ title: q.trim(), hint: 'Link to this address' }] : [], onPick: item => {
    if (editor.view) editor.view.focus(); // CodeMirror keeps its own selection
    else {
      $('editor').focus();
      if (range) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); }
    }
    editor.cmd('link', /^[a-z][\w+.-]*:/i.test(item.title) ? item.title : `https://${item.title}`);
  } });
  return null;
}

async function selectNote(path, opts = {}) {
  if (!path) return;
  editor.flush();
  await state.saving;
  let data;
  try { data = await invoke('read_note', { path }); }
  catch (err) { notice(String(err)); return; }
  const switching = state.selected !== path;
  state.selected = path;
  state.compactList = false;
  showNote(data, opts);
  if (switching) replay($('note'), 'note-enter');
  for (const row of $('list').querySelectorAll('.row')) row.setAttribute('aria-selected', String(row.dataset.path === path));
}

/** Restart a one-shot CSS animation on an element that stays in the page. */
function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function showNote(data, opts = {}) {
  const { head, body, crlf } = splitRaw(data.raw);
  state.note = { ...data, head, crlf };
  $('note').hidden = false;
  $('no-note').hidden = true;
  if (document.activeElement !== $('title') || opts.force) $('title').textContent = data.title;
  renderChips();
  renderProps();
  if (state.rawMode) { $('raw').value = data.raw; }
  else editor.load(body, data.title);
  $('editor').hidden = state.rawMode;
  $('raw').hidden = !state.rawMode;
  renderBacklinks();
  renderHeader();
  if (opts.fresh) {
    // A new note opens blank, with the caret in the title, ready to type.
    const t = $('title'); t.textContent = ''; t.focus();
  } else if (opts.focusTitle) {
    const t = $('title'); t.focus();
    const r = document.createRange(); r.selectNodeContents(t);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }
  if (stickyPath) document.title = `${data.title} — TinyNotes`;
}

function clearNote() {
  state.note = null;
  state.selected = null;
  $('note').hidden = true;
  $('no-note').hidden = !!stickyPath || !state.lib?.chosen;
  closeFind();
  scheduleStatus();
  renderHeader();
}

function save(body) {
  const note = state.note;
  if (!note) return;
  const text = note.head + body;
  const raw = note.crlf ? text.replace(/\n/g, '\r\n') : text;
  if (raw === note.raw) return;
  note.raw = raw;
  const path = note.path;
  state.saving = state.saving.then(async () => {
    try {
      const r = await invoke('save_note', { path, raw, expectedModified: note.modified });
      if (state.note?.path === path) state.note.modified = r.modified;
      if (r.notice) notice(r.notice);
    } catch (err) { notice(String(err)); }
  });
  return state.saving;
}

async function rereadCurrent(opts = {}) {
  if (!state.note) return;
  try { showNote(await invoke('read_note', { path: state.note.path }), opts); } catch {}
}

function renderChips() {
  const note = state.note;
  const own = new Set(note.ownTopics.map(t => t.toLowerCase()));
  const chips = note.topics.map(t => {
    const mine = own.has(t.toLowerCase());
    return `<span class="chip${mine ? '' : ' folder'}" title="${mine ? '' : 'From the note’s folder'}"><button class="open" data-topic="${esc(t)}">${esc(t.split('/').join(' › '))}</button>${mine ? `<button class="x" data-remove="${esc(t)}" aria-label="Remove ${esc(t)}">${ICON.x}</button>` : ''}</span>`;
  });
  $('chips').innerHTML = chips.join('') + '<button class="add-chip" id="add-chip" aria-label="Add topic">+ Topic</button>';
  for (const b of $('chips').querySelectorAll('[data-topic]')) b.onclick = () => { if (!stickyPath) setView({ kind: 'topic', topic: b.dataset.topic }); };
  for (const b of $('chips').querySelectorAll('[data-remove]')) b.onclick = () => setTopics(note.ownTopics.filter(t => t !== b.dataset.remove));
  $('add-chip').onclick = () => openPicker({
    anchor: $('add-chip'), placeholder: 'Add a topic…',
    items: q => {
      const have = new Set(note.topics.map(t => t.toLowerCase()));
      const ql = q.trim().toLowerCase();
      const list = state.topics.filter(t => !have.has(t.name.toLowerCase()) && (!ql || t.name.toLowerCase().includes(ql)))
        .slice(0, 30).map(t => ({ title: t.name, label: t.name.split('/').join(' › ') }));
      if (ql && !state.topics.some(t => t.name.toLowerCase() === ql)) list.push({ title: q.trim(), label: `Create “${q.trim()}”`, create: true });
      return list;
    },
    onPick: item => setTopics([...note.ownTopics, item.title]),
  });
}

async function setTopics(topics) {
  if (!state.note) return;
  editor.flush();
  await state.saving;
  try {
    await call('set_note_topics', { path: state.note.path, topics });
    await rereadCurrent();
    await refresh();
  } catch {}
}

function renderProps() {
  const props = state.note.props.filter(([k]) => !['title'].includes(k.toLowerCase()));
  $('props').innerHTML = props.length ? props.map(([k, v]) => `<dt title="${esc(k)}">${esc(k)}</dt><dd>${esc(v) || '&nbsp;'}</dd>`).join('') : '<dt>No properties</dt><dd></dd>';
  $('props').hidden = !state.showProps;
}

function renderBacklinks() {
  const b = state.note.backlinks;
  // Only shown when another note links here.
  $('backlinks').hidden = !b.length;
  $('backlinks').innerHTML = b.length ? `<h2>Linked mentions <span class="n">${b.length}</span></h2>` +
    b.map(x => `<button data-path="${esc(x.path)}"><b>${esc(x.title)}</b> <span class="where">${esc(x.topics.map(t => t.split('/').join(' › ')).join(' · '))}</span></button>`).join('') : '';
  for (const btn of $('backlinks').querySelectorAll('button')) btn.onclick = () => selectNote(btn.dataset.path);
  scheduleStatus();
}

async function openLink(target) {
  try {
    const path = await invoke('resolve_link', { target, from: state.note?.path || '' });
    if (stickyPath) { await call('open_sticky', { path }); return; }
    await selectNote(path);
  } catch (err) {
    const title = target.split('#')[0].split('/').pop();
    notice(`There’s no note called “${title}” yet.`);
  }
}

// Title edits: debounce, then retitle (which may rename a fresh note's file).
let titleTimer = null;
$('title').addEventListener('input', () => { clearTimeout(titleTimer); titleTimer = setTimeout(commitTitle, 700); });
$('title').addEventListener('blur', () => { clearTimeout(titleTimer); commitTitle(); });
$('title').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); clearTimeout(titleTimer); commitTitle(); editor.focus(true); }
});
$('title').addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData.getData('text/plain') || '').replace(/\s+/g, ' ')); });
let titleChain = Promise.resolve();
function commitTitle() {
  // One retitle at a time: Enter and the blur that follows must not both rename the same file.
  titleChain = titleChain.then(retitle, retitle);
  return titleChain;
}
async function retitle() {
  const note = state.note;
  if (!note) return;
  const title = $('title').textContent.replace(/\s+/g, ' ').trim();
  if (!title) { if (document.activeElement !== $('title')) $('title').textContent = note.title; return; }
  if (title === note.title) return;
  editor.flush();
  await state.saving;
  try {
    const r = await invoke('set_title', { path: note.path, title });
    state.selected = r.path;
    const data = await invoke('read_note', { path: r.path });
    const focused = document.activeElement === $('title');
    if (state.note === note) showNote(data);
    if (focused) $('title').focus();
    await refresh();
  } catch (err) { notice(String(err)); }
}

$('raw').addEventListener('input', () => {
  clearTimeout(rawTimer);
  rawTimer = setTimeout(saveRaw, 700);
});
$('raw').addEventListener('blur', () => { clearTimeout(rawTimer); saveRaw(); });
let rawTimer = null;
function saveRaw() {
  const note = state.note;
  if (!note || !state.rawMode || $('raw').value === note.raw) return;
  const { head, body, crlf } = splitRaw($('raw').value);
  note.head = head; note.crlf = crlf;
  return save(body);
}

async function setMode(mode) {
  if (!MODES.includes(mode) || mode === state.mode) return;
  if (state.rawMode) saveRaw(); else editor.flush();
  await state.saving;
  state.mode = mode;
  store.set('editMode', mode);
  editor.setReveal?.(mode === 'markdown');
  const wasRaw = state.rawMode;
  state.rawMode = mode === 'code';
  if (state.rawMode) closeFind();
  if (state.note && wasRaw !== state.rawMode) await rereadCurrent();
  scheduleStatus();
  renderHeader();
  if (state.note) { if (state.rawMode) $('raw').focus(); else editor.focus(); }
}
for (const b of $('note-menu').querySelectorAll('[data-mode]')) b.onclick = () => { closeMenus(); setMode(b.dataset.mode); };
$('star-toggle').onclick = () => toggleStar(state.note?.path, !state.note?.starred);
async function toggleStar(path, on) {
  if (!path) return;
  if (state.note?.path === path) { editor.flush(); await state.saving; }
  try { await call('set_starred', { path, starred: on }); if (state.note?.path === path) await rereadCurrent(); await refresh(); } catch {}
}
$('sticky-open').onclick = () => { closeMenus(); state.note && call('open_sticky', { path: state.note.path }).catch(() => {}); };
$('add-topic-menu').onclick = () => { closeMenus(); $('add-chip')?.click(); };
$('props-toggle').onclick = () => { state.showProps = !state.showProps; store.set('showProps', state.showProps); closeMenus(); if (state.note) renderProps(); renderHeader(); };
$('reveal-note').onclick = () => { closeMenus(); state.note && call('reveal_note', { path: state.note.path }).catch(() => {}); };
$('trash-note').onclick = () => { closeMenus(); state.note && trash(state.note.path); };
async function trash(path) {
  if (state.note?.path === path) { editor.flush(); await state.saving; }
  try {
    await call('trash_note', { path });
    if (state.note?.path === path) clearNote();
    notice('Moved to trash');
    await refresh();
  } catch {}
}

// ---- new note ----

async function newNote() {
  if (!state.lib?.chosen || state.lib.missing) return;
  editor.flush();
  await state.saving;
  const topics = state.view.kind === 'topic' ? [state.view.topic] : [];
  try {
    const data = await call('create_note', { title: 'Untitled', topics });
    if (state.query) closeSearch();
    state.selected = data.path;
    await refresh();
    state.compactList = false;
    showNote(data, { fresh: true, force: true });
  } catch {}
}
$('new-note').onclick = newNote;

// ---- search ----

let searchTimer = null, searchSeq = 0;
function openSearch() {
  if (stickyPath) return;
  state.peekList = true; applyPanes();
  $('search-box').hidden = false;
  $('search').focus();
  $('search').select();
  renderHeader();
}
function closeSearch() {
  state.peekList = false; applyPanes();
  $('search-box').hidden = true;
  $('search').value = '';
  state.query = '';
  state.hits = null;
  renderList();
}
$('search-toggle').onclick = () => { if ($('search-box').hidden) openSearch(); else closeSearch(); };
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 60);
});
async function runSearch() {
  const q = $('search').value;
  state.query = q.trim();
  if (!state.query) { state.hits = null; renderList(); return; }
  const seq = ++searchSeq;
  const hits = await invoke('search', { query: state.query }).catch(() => []);
  if (seq !== searchSeq) return;
  state.hits = hits;
  renderList();
}
$('search').addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveSelection(e.key === 'ArrowDown' ? 1 : -1, false); }
  if (e.key === 'Enter') { e.preventDefault(); if (!state.selected || !$('list').querySelector(`[aria-selected="true"]`)) moveSelection(0, false); editor.focus(); }
});
$('search-kbd').textContent = mac ? '⌘K' : 'Ctrl K';

// ---- menus ----

function closeMenus(except) {
  for (const id of ['group-menu', 'display-menu', 'note-menu', 'topic-menu', 'row-menu', 'layout-options', 'picker']) {
    if (id !== except && !$(id).hidden) $(id).hidden = true;
  }
  for (const [button, menu] of [['group', 'group-menu'], ['display', 'display-menu'], ['note-actions', 'note-menu']]) $(button).setAttribute('aria-expanded', String(!$(menu).hidden));
}
function toggleMenu(button, menu) {
  const open = $(menu).hidden;
  closeMenus();
  $(menu).hidden = !open;
  $(button).setAttribute('aria-expanded', String(open));
  if (open) $(menu).querySelector('button')?.focus({ preventScroll: true });
}
$('group').onclick = e => { e.stopPropagation(); renderLayout(); toggleMenu('group', 'group-menu'); };
$('note-actions').onclick = e => { e.stopPropagation(); toggleMenu('note-actions', 'note-menu'); };
// Display properties, as in TinyTasks: pills that show or hide parts of each row.
function renderProperties() {
  for (const b of $('display-menu').querySelectorAll('[data-property]')) b.setAttribute('aria-pressed', String(!!state.properties[b.dataset.property]));
}
$('display').onclick = e => { e.stopPropagation(); renderProperties(); toggleMenu('display', 'display-menu'); };
$('display-menu').onclick = e => {
  const b = e.target.closest('[data-property]');
  if (!b) return;
  state.properties[b.dataset.property] = !state.properties[b.dataset.property];
  store.set('properties', state.properties);
  renderProperties();
  renderList();
};
document.addEventListener('mousedown', e => {
  if (!e.target.closest('.menu, .icon, .view-btn, .more, .add-chip, .format-bar')) closeMenus();
});

function placeFloating(menu, x, y) {
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`;
  menu.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y))}px`;
}

// Grouping and ordering, like TinyTasks.
const LAYOUT = {
  group: [['updated', 'Updated'], ['topic', 'Topic'], ['agent', 'Agent'], ['none', 'None']],
  order: [['updated', 'Updated'], ['title', 'Title']],
};
function renderLayout() {
  const L = state.layout;
  $('group-field').querySelector('.choice-label').textContent = LAYOUT.group.find(x => x[0] === L.group)[1];
  $('order-field').querySelector('.choice-label').textContent = LAYOUT.order.find(x => x[0] === L.order)[1];
  $('group-direction').dataset.descending = String(L.groupDesc);
  $('order-direction').dataset.descending = String(L.orderDesc);
  $('group-direction').disabled = L.group === 'none';
}
function setLayout(change) {
  state.layout = { ...state.layout, ...change };
  store.set('layout', state.layout);
  renderLayout();
  renderList();
}
$('group-direction').onclick = () => setLayout({ groupDesc: !state.layout.groupDesc });
$('order-direction').onclick = () => setLayout({ orderDesc: !state.layout.orderDesc });
for (const field of ['group', 'order']) {
  $(`${field}-field`).onclick = e => {
    e.stopPropagation();
    const menu = $('layout-options');
    menu.innerHTML = LAYOUT[field].map(([id, label]) => `<button role="menuitemradio" aria-checked="${state.layout[field] === id}" data-id="${id}">${label}</button>`).join('');
    for (const b of menu.children) b.onclick = () => {
      menu.hidden = true;
      const id = b.dataset.id;
      setLayout(field === 'order' ? { order: id, orderDesc: id === 'updated' } : { group: id, groupDesc: id === 'updated' });
    };
    const r = e.currentTarget.getBoundingClientRect();
    placeFloating(menu, r.left, r.bottom + 4);
  };
}

// Topic actions.
function openTopicMenu(name, anchor) {
  closeMenus();
  const menu = $('topic-menu');
  menu.dataset.topic = name;
  const remove = menu.querySelector('[data-action="remove"]');
  remove.textContent = 'Remove topic';
  delete remove.dataset.confirm;
  const r = anchor.getBoundingClientRect();
  placeFloating(menu, r.left, r.bottom + 4);
  menu.querySelector('button').focus();
}
$('topic-menu').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const name = $('topic-menu').dataset.topic;
  const topic = state.topics.find(t => t.name === name);
  if (b.dataset.action === 'sub') { closeMenus(); inlineTopicInput({ parent: name }); }
  if (b.dataset.action === 'rename') { closeMenus(); inlineTopicInput({ rename: name }); }
  if (b.dataset.action === 'remove') {
    if (!b.dataset.confirm && topic?.count) {
      b.dataset.confirm = '1';
      b.textContent = `Remove from ${topic.count} ${topic.count === 1 ? 'note' : 'notes'}?`;
      return;
    }
    closeMenus();
    if (state.note) { editor.flush(); await state.saving; }
    try {
      await call('remove_topic', { name });
      if (state.view.kind === 'topic' && under(state.view.topic, name)) setView({ kind: 'recent' });
      await refresh();
      await rereadCurrent();
    } catch {}
  }
};

function inlineTopicInput({ parent, rename }) {
  let input;
  if (rename) {
    const row = $('topic-nav').querySelector(`[data-topic="${CSS.escape(rename)}"]`);
    if (!row) return;
    input = document.createElement('input');
    input.className = 'rename-input';
    input.value = topicLabel(rename);
    row.replaceWith(input);
  } else {
    if (parent) { state.openTopics.add(parent.toLowerCase()); store.set('openTopics', [...state.openTopics]); renderSidebar(); }
    $('new-topic').hidden = false;
    input = $('new-topic-name');
    input.value = '';
    input.placeholder = parent ? `Subtopic of ${topicLabel(parent)}` : 'Topic name';
    input.dataset.parent = parent || '';
  }
  input.focus();
  input.select();
  let done = false;
  const finish = async ok => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (!rename) { $('new-topic').hidden = true; }
    if (ok && value) {
      try {
        if (rename) {
          const base = rename.includes('/') ? rename.slice(0, rename.lastIndexOf('/') + 1) : '';
          const newName = base + value;
          if (state.note) { editor.flush(); await state.saving; }
          await call('rename_topic', { name: rename, newName });
          if (state.view.kind === 'topic' && under(state.view.topic, rename)) state.view = { kind: 'topic', topic: newName + state.view.topic.slice(rename.length) };
          await rereadCurrent();
        } else {
          const name = (parent ? parent + '/' : '') + value;
          await call('create_topic', { name });
          state.view = { kind: 'topic', topic: name };
          store.set('view', state.view);
        }
      } catch {}
    }
    await refresh();
  };
  input.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
}
$('add-topic').onclick = () => inlineTopicInput({});
$('new-topic').onsubmit = e => e.preventDefault();

// Row actions.
function openRowMenu(path, x, y) {
  closeMenus();
  const note = state.notes.find(n => n.path === path);
  const menu = $('row-menu');
  menu.dataset.path = path;
  menu.querySelector('[data-action="star"]').textContent = note?.starred ? 'Unstar' : 'Star';
  placeFloating(menu, x, y);
}
$('row-menu').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  const path = $('row-menu').dataset.path;
  const note = state.notes.find(n => n.path === path);
  closeMenus();
  if (b.dataset.action === 'sticky') call('open_sticky', { path }).catch(() => {});
  if (b.dataset.action === 'star') toggleStar(path, !note?.starred);
  if (b.dataset.action === 'trash') trash(path);
  if (b.dataset.action === 'reveal') call('reveal_note', { path }).catch(() => {});
  if (b.dataset.action === 'open-file') call('open_note_file', { path }).catch(() => {});
  if (b.dataset.action === 'copy-path') call('note_file_path', { path }).then(p => navigator.clipboard.writeText(p)).catch(() => {});
};

// A small search-as-you-type picker (topics, notes to link, a URL).
function openPicker({ anchor, placeholder, items, onPick }) {
  closeMenus('picker');
  const picker = $('picker'), input = $('picker-input'), list = $('picker-list');
  input.value = '';
  input.placeholder = placeholder;
  let current = [], index = 0;
  const draw = () => {
    current = items(input.value);
    index = Math.min(index, Math.max(0, current.length - 1));
    list.innerHTML = current.length ? current.map((it, i) => `<button role="option" aria-selected="${i === index}" data-i="${i}">${esc(it.label || it.title)}${it.hint ? ` <span class="n">${esc(it.hint)}</span>` : ''}</button>`).join('')
      : `<div class="hint">${input.value ? 'No matches' : 'Type to search'}</div>`;
    for (const b of list.querySelectorAll('button')) {
      b.onmousedown = e => e.preventDefault();
      b.onclick = () => choose(current[+b.dataset.i]);
    }
  };
  const choose = it => { if (!it) return; picker.hidden = true; onPick(it); };
  input.oninput = () => { index = 0; draw(); };
  input.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); index = Math.max(0, Math.min(current.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); choose(current[index]); }
    if (e.key === 'Escape') { e.preventDefault(); picker.hidden = true; }
  };
  input.onblur = () => setTimeout(() => { if (!picker.contains(document.activeElement)) picker.hidden = true; }, 120);
  draw();
  const r = anchor.getBoundingClientRect();
  placeFloating(picker, r.left, r.bottom + 6);
  input.focus();
}

function noteItems(q) {
  const ql = q.trim().toLowerCase();
  return state.notes.filter(n => n.path !== state.note?.path && (!ql || n.title.toLowerCase().includes(ql)))
    .slice(0, 30).map(n => ({ title: n.title, hint: n.topics[0]?.split('/').join(' › ') }));
}

// ---- folder and onboarding ----

async function pickFolder() {
  try {
    const lib = await call('pick_library');
    if (!lib) return;
    await librarySwitched();
    showOnboarding(false);
  } catch {}
}
async function librarySwitched() {
  clearNote();
  state.view = { kind: 'recent' };
  await refresh();
  const first = $('list').querySelector('.row');
  if (first) await selectNote(first.dataset.path);
}
listen('library-switched', () => librarySwitched());

// Before a folder is chosen the window shows only a way to open the guide; the guide is its own window.
// The main window's own state follows the folder on every refresh, whichever window picked it.
function showFolderState() {
  const lib = state.lib;
  if (stickyPath || !lib) { $('onboard').hidden = true; return false; }
  const needFolder = !lib.chosen || lib.missing;
  document.body.classList.toggle('no-folder', needFolder);
  $('onboard').hidden = !needFolder;
  $('onboard-title').textContent = lib.missing ? `${lib.root} can’t be found. Reconnect it, or choose another folder.` : 'Choose a folder of Markdown notes to start.';
  return needFolder;
}
function showOnboarding(force) {
  const lib = state.lib;
  if (stickyPath || !lib) { $('onboard').hidden = true; return; }
  const needFolder = showFolderState();
  const needOrganize = !needFolder && (lib.organize == null && lib.noteCount > 0 && state.topics.length === 0);
  if (force || needFolder || needOrganize) call('open_welcome').catch(() => {});
}
$('open-welcome').onclick = () => call('open_welcome').catch(() => {});

// ---- keeping up with the folder ----

let refreshing = null;
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try { await loadAll(); } catch (err) { notice(String(err)); }
    if (!stickyPath) { showFolderState(); renderSidebar(); renderList(); }
    renderHeader();
  })().finally(() => { refreshing = null; });
  return refreshing;
}

async function onLibraryChanged() {
  await refresh();
  const note = state.note;
  if (!note) return;
  const summary = state.notes.find(n => n.path === note.path);
  if (!summary) {
    if (!state.lib?.chosen) return;
    notice('This note was moved or deleted outside TinyNotes.');
    clearNote();
    return;
  }
  const typing = editor.dirty || document.activeElement === $('title') || (state.rawMode && document.activeElement === $('raw'));
  if (summary.modified !== note.modified && !typing) {
    await state.saving;
    const pane = $('note-pane'), top = pane.scrollTop;
    const focused = $('editor').contains(document.activeElement);
    if (!focused) { await rereadCurrent(); pane.scrollTop = top; }
  }
}
listen('notes-changed', () => onLibraryChanged());
listen('new-note', () => newNote());
listen('flush-before-quit', () => editor.flush());
window.addEventListener('blur', () => editor.flush());
window.addEventListener('beforeunload', () => editor.flush());

// ---- keyboard ----

document.addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (document.body.classList.contains('no-folder') && mod && (key === 'k' || key === 'n')) { e.preventDefault(); return; }
  if (mod && key === 'k' && !($('editor').contains(document.activeElement) && !getSelection().isCollapsed)) { e.preventDefault(); openSearch(); }
  else if (mod && key === 'n' && !e.shiftKey && !stickyPath) { e.preventDefault(); runMenu('new-note'); }
  else if (mod && key === ',') { e.preventDefault(); runMenu('settings'); }
  else if (mod && key === 'w' && stickyPath) { e.preventDefault(); editor.flush(); state.saving.then(() => invoke('close_note')); }
  else if (mod && e.shiftKey && key === 'm' && state.note) { e.preventDefault(); setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]); }
  else if (e.key === 'Escape') closeMenus();
});

// ---- sticky note ----

if (stickyPath) {
  $('note-handle').hidden = false;
  $('note-handle').addEventListener('mousedown', e => { if (!e.target.closest('button')) invoke('drag_note'); });
  $('close-note').onclick = () => { editor.flush(); state.saving.then(() => invoke('close_note')); };
}

// ---- start ----

(async () => {
  await refresh();
  if (stickyPath) {
    await selectNote(stickyPath);
    return;
  }
  showOnboarding(false);
  const first = $('list').querySelector('.row');
  if (first && state.lib?.chosen) await selectNote(first.dataset.path);
  else clearNote();
})();

// ---- double-click empty space, as in TinyTasks ----
// Empty space in the note list (below the rows) or an empty note pane starts a new note;
// empty space in the sidebar starts a new topic.
$('list-pane').ondblclick = e => {
  if (stickyPath || ![$('list-pane'), $('list'), $('empty')].includes(e.target)) return;
  newNote();
};
$('note-pane').ondblclick = e => {
  if (stickyPath || !$('note').hidden || document.body.classList.contains('no-folder')) return;
  newNote();
};
$('sidebar').ondblclick = e => {
  if (document.body.classList.contains('no-folder') || e.target.closest('button, input, a, .topic-row, .nav-row, form, [contenteditable]')) return;
  inlineTopicInput({});
};


// ---- panes: sidebar, note list, note ----
// The header button steps through three columns, two (no sidebar), and one (just the note).
// Narrow windows drop the sidebar (its topics move into the header menu); very narrow windows
// show the list or the note, and the button switches between them.
const sideRoom = matchMedia('(min-width: 861px)'), compactMQ = matchMedia('(max-width: 640px)');
{
  const legacy = store.get('sidebar', true) === false ? 2 : 3;
  state.panes = [1, 2, 3].includes(store.get('panes', legacy)) ? store.get('panes', legacy) : 3;
}
state.compactList = true;
function applyPanes() {
  if (stickyPath) return;
  const compact = compactMQ.matches;
  // Entering the narrow layout shows the open note; leaving it shows every column again.
  if (compact !== state.wasCompact) { state.wasCompact = compact; state.compactList = !state.note; }
  let side = state.panes >= 3 && sideRoom.matches;
  let list = state.panes >= 2 || !!state.peekList;
  if (compact) { side = false; list = !state.note || state.compactList || !!state.peekList; }
  const b = document.body.classList;
  b.toggle('no-sidebar', !side); b.toggle('no-list', !list); b.toggle('compact', compact);
  b.toggle('compact-list', compact && list);
  // Without room for the sidebar, it opens as a drawer over the list instead.
  if (side || !list) state.drawer = false;
  b.toggle('sidebar-drawer', !!state.drawer);
  const btn = $('panes-toggle');
  const label = state.drawer ? 'Hide sidebar' : compact ? (list ? 'Show sidebar' : 'Show notes list')
    : !sideRoom.matches ? (list ? 'Show sidebar' : 'Show notes list')
    : state.panes === 3 ? 'Hide sidebar' : state.panes >= 2 ? 'Hide notes list' : 'Show sidebar and notes list';
  btn.setAttribute('aria-label', label);
  btn.title = `${label} (${mac ? '⌘\\' : 'Ctrl+\\'})`;
  btn.dataset.panes = side || state.drawer ? 3 : list ? 2 : 1;
}
function stepPanes() {
  const listShown = !document.body.classList.contains('no-list');
  if (compactMQ.matches) {
    if (!listShown) state.compactList = true; else state.drawer = !state.drawer;
    applyPanes(); syncMenu(); return;
  }
  if (!sideRoom.matches) {
    if (listShown) state.drawer = !state.drawer; else state.panes = 2;
    store.set('panes', state.panes); applyPanes(); syncMenu(); return;
  }
  state.panes = state.panes === 3 ? 2 : state.panes === 2 ? 1 : 3;
  store.set('panes', state.panes);
  closeMenus(); applyPanes(); syncMenu();
}
$('panes-toggle').onclick = stepPanes;
document.addEventListener('keydown', e => {
  if ((mac ? e.metaKey : e.ctrlKey) && e.key === '\\' && !stickyPath) { e.preventDefault(); stepPanes(); }
});
addEventListener('resize', () => applyPanes());

// Drag the column edges, as in TinyTasks. Double-click resets; arrow keys nudge.
function resizable(id, cssVar, key, min, max, def, paneId) {
  const handle = $(id);
  const clamp = w => Math.round(Math.max(min, Math.min(max, innerWidth * .45, w)));
  const set = (w, persist = true) => {
    const px = clamp(w);
    document.documentElement.style.setProperty(cssVar, `${px}px`);
    handle.setAttribute('aria-valuenow', px); handle.setAttribute('aria-valuemin', min); handle.setAttribute('aria-valuemax', max);
    if (persist) store.set(key, px);
    return px;
  };
  let current = set(Number(store.get(key, def)) || def, false);
  handle.onkeydown = e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    current = set(e.key === 'Home' ? min : e.key === 'End' ? max : current + (e.key === 'ArrowLeft' ? -12 : 12));
  };
  handle.ondblclick = () => { current = set(def); };
  handle.onpointerdown = e => {
    if (e.button !== 0) return;
    e.preventDefault(); closeMenus();
    const original = current, pointer = e.pointerId, left = $(paneId).getBoundingClientRect().left;
    handle.setPointerCapture(pointer);
    document.body.classList.add('resizing');
    const move = ev => { if (ev.pointerId === pointer) current = set(ev.clientX - left, false); };
    const end = ev => {
      if (ev.pointerId !== pointer) return;
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', end); document.removeEventListener('keydown', cancel);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      document.body.classList.remove('resizing');
      current = set(ev.type === 'pointercancel' ? original : current);
    };
    const cancel = ev => { if (ev.key === 'Escape') { ev.preventDefault(); end({ pointerId: pointer, type: 'pointercancel' }); } };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end); document.addEventListener('keydown', cancel);
  };
}
resizable('sidebar-resizer', '--sidebar-width', 'sidebarWidth', 160, 360, 220, 'sidebar');
resizable('list-resizer', '--list-width', 'listWidth', 260, 520, 320, 'list-pane');
applyPanes();

// ---- images ----
// Rendered embeds carry data-ref; find each file once per note and point the <img> at it.
const TinyImages = (() => {
  const cache = new Map();
  const toSrc = p => /^https?:\/\//i.test(p) ? p : window.__TAURI__?.core?.convertFileSrc ? window.__TAURI__.core.convertFileSrc(p) : p;
  async function fill(img) {
    const note = state.note?.path;
    if (!note || img.dataset.loading) return;
    img.dataset.loading = '1';
    const key = `${note}\n${img.dataset.ref}`;
    try {
      if (!cache.has(key)) cache.set(key, invoke('resolve_image', { note, target: img.dataset.ref }));
      const p = await cache.get(key);
      if (p) img.src = toSrc(p);
      else missing(img);
    } catch { missing(img); }
  }
  // A file that can't be found shows as its name, not a broken-image icon.
  function missing(img) {
    const s = document.createElement('span');
    s.className = 'note-img-missing';
    s.textContent = img.dataset.ref;
    s.title = `Can’t find ${img.dataset.ref} in your notes folder`;
    img.replaceWith(s);
  }
  const scan = root => { for (const img of root.querySelectorAll('img.note-img:not([src])')) fill(img); };
  new MutationObserver(() => scan($('note'))).observe($('note'), { childList: true, subtree: true });
  // Paste or drop an image: save it beside the note in attachments/ and insert its link.
  const imageFiles = dt => [...(dt?.files || [])].filter(f => /^image\//.test(f.type));
  const b64 = f => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = fail; r.readAsDataURL(f); });
  async function addImages(files) {
    const note = state.note?.path;
    if (!note || !files.length) return;
    for (const f of files) {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', ' ');
      const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${stamp}.${ext}`;
      try { editor.cmd('image', await invoke('save_image', { note, name, data: await b64(f) })); }
      catch (err) { notice(`Couldn’t add the image: ${err}`); }
    }
  }
  $('editor').addEventListener('paste', e => {
    const files = imageFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault(); e.stopImmediatePropagation(); addImages(files);
  }, true);
  $('editor').addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) e.preventDefault(); }, true);
  $('editor').addEventListener('drop', e => {
    const files = imageFiles(e.dataTransfer);
    if (!files.length) return;
    e.preventDefault(); e.stopImmediatePropagation();
    // Put the caret where the image was dropped.
    if (editor.view) { const pos = editor.view.posAtCoords({ x: e.clientX, y: e.clientY }); if (pos != null) editor.view.dispatch({ selection: { anchor: pos } }); }
    else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } }
    addImages(files);
  }, true);
  return { scan, clear: () => cache.clear() };
})();
listen('notes-changed', () => TinyImages.clear()).catch?.(() => {});

document.addEventListener('mousedown', e => {
  if (state.drawer && !e.target.closest('#sidebar, #panes-toggle, .menu')) { state.drawer = false; applyPanes(); }
});

// ---- text size ----
const SIZES = ['small', 'default', 'large', 'larger'];
const SCALE = { small: 0.9, default: 1, large: 1.12, larger: 1.25 };
state.textSize = SIZES.includes(store.get('textSize', 'default')) ? store.get('textSize', 'default') : 'default';
function setTextSize(size) {
  state.textSize = SIZES.includes(size) ? size : 'default';
  store.set('textSize', state.textSize);
  document.documentElement.style.setProperty('--ts', SCALE[state.textSize]);
  editor.view?.requestMeasure?.();
  syncMenu();
}
const stepSize = d => setTextSize(SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(state.textSize) + d))]);
$('size-up').onclick = () => stepSize(1);
$('size-down').onclick = () => stepSize(-1);
setTextSize(state.textSize);

// ---- the menu bar ----
// Check marks in the native menu follow the window's state.
var menuTimer = null;
function syncMenu() {
  clearTimeout(menuTimer);
  menuTimer = setTimeout(() => {
    if (stickyPath || typeof state.panes !== 'number') return;
    invoke('sync_menu', {
      view: state.view.kind === 'topic' ? '' : state.view.kind,
      sidebar: !document.body.classList.contains('no-sidebar') || !!state.drawer,
      props: !!state.showProps, mode: state.mode, group: state.layout.group, order: state.layout.order, size: state.textSize || 'default',
    }).catch(() => {});
  }, 50);
}
function toggleSidebar() {
  if (sideRoom.matches && !compactMQ.matches) { state.panes = state.panes === 3 ? 2 : 3; store.set('panes', state.panes); }
  else state.drawer = !state.drawer;
  applyPanes(); syncMenu();
}
// A key can reach both the native menu and the page; act on it once.
var lastMenu = { id: "", at: 0 };
function runMenu(id) {
  const now = Date.now();
  if (lastMenu.id === id && now - lastMenu.at < 250) return;
  lastMenu = { id, at: now };
  const [kind, arg] = id.split(':');
  const ready = !!state.lib?.chosen && !state.lib.missing;
  switch (kind) {
    case 'view': if (ready) setView({ kind: arg }); break;
    case 'mode': setMode(arg); break;
    case 'group': setLayout({ group: arg }); break;
    case 'order': setLayout({ order: arg }); break;
    case 'size': setTextSize(arg); break;
    case 'size-up': stepSize(1); break;
    case 'size-down': stepSize(-1); break;
    case 'size-reset': setTextSize('default'); break;
    case 'group-reverse': setLayout({ groupDesc: !state.layout.groupDesc }); break;
    case 'order-reverse': setLayout({ orderDesc: !state.layout.orderDesc }); break;
    case 'mode-next': setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]); break;
    case 'new-note': if (ready) newNote(); break;
    case 'new-topic': if (ready) { if (document.body.classList.contains('no-sidebar')) { state.drawer = true; applyPanes(); } inlineTopicInput({}); } break;
    case 'sticky': $('sticky-open').click(); break;
    case 'find': if (ready) openSearch(); break;
    case 'find-note': openFind(); break;
    case 'commands': if (!stickyPath) openCommands(); break;
    case 'toggle-sidebar': toggleSidebar(); break;
    case 'toggle-props': $('props-toggle').click(); break;
    case 'change-folder': pickFolder(); break;
    case 'reveal-folder': call('reveal_library').catch(() => {}); break;
    case 'organize': if (ready) showOnboarding(true); break;
    case 'settings': call('open_settings').catch(() => {}); break;
    case 'updates': call('open_settings', { section: 'updates' }).catch(() => {}); break;
    case 'about': call('open_settings', { section: 'about' }).catch(() => {}); break;
    case 'shortcuts': call('open_settings', { section: 'shortcuts' }).catch(() => {}); break;
    case 'agents': call('open_settings', { section: 'agents' }).catch(() => {}); break;
    case 'basics': call('open_basics').catch(() => {}); break;
    case 'github': call('open_about_link', { destination: 'source' }).catch(() => {}); break;
  }
}
listen('menu', e => runMenu(String(e.payload)));
// The same shortcuts when no native menu catches them (tests, other platforms).
document.addEventListener('keydown', e => {
  if (!(mac ? e.metaKey : e.ctrlKey) || stickyPath) return;
  if (!e.shiftKey && !e.altKey && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); runMenu('view:' + ['recent', 'starred', 'agents'][+e.key - 1]); }
  else if (e.key === '=' || e.key === '+') { e.preventDefault(); runMenu('size-up'); }
  else if (e.key === '-') { e.preventDefault(); runMenu('size-down'); }
  else if (e.key === '0') { e.preventDefault(); runMenu('size-reset'); }
});

// ---- Windows and Linux: the header is the title bar ----
// No system title bar or menu row: the menu opens from a header button, and the
// window buttons sit at the header's right end, as in Obsidian.
if (document.body.classList.contains('own-titlebar')) {
  const win = window.__TAURI__.window?.getCurrentWindow?.();
  $('app-menu').hidden = false;
  $('win-controls').hidden = false;
  const openAppMenu = () => {
    const r = $('app-menu').getBoundingClientRect();
    closeMenus();
    invoke('show_app_menu', { x: r.left, y: r.bottom + 2 }).catch(() => {});
  };
  $('app-menu').onclick = openAppMenu;
  $('win-min').onclick = () => win?.minimize();
  $('win-max').onclick = () => win?.toggleMaximize();
  $('win-close').onclick = () => win?.close();
  const syncMax = async () => {
    const on = !!(await win?.isMaximized?.().catch(() => false));
    document.body.classList.toggle('maximized', on);
    $('win-max').setAttribute('aria-label', on ? 'Restore' : 'Maximize'); $('win-max').title = on ? 'Restore' : 'Maximize';
  };
  win?.onResized?.(syncMax); syncMax();
  // Shortcuts the menu shows; without a menu bar nothing else catches them.
  document.addEventListener('keydown', e => {
    if (!e.ctrlKey || e.metaKey || stickyPath) return;
    const k = e.key.toLowerCase();
    const id = e.shiftKey && !e.altKey && k === 'n' ? 'new-topic'
      : e.shiftKey && !e.altKey && k === 's' ? 'toggle-sidebar'
      : e.altKey && !e.shiftKey && k === 's' ? 'sticky'
      : e.altKey && !e.shiftKey && k === 'p' ? 'toggle-props'
      : !e.altKey && !e.shiftKey && k === '/' ? 'mode-next'
      : !e.altKey && !e.shiftKey && k === 'q' ? 'quit' : null;
    if (!id) return;
    e.preventDefault();
    if (id === 'quit') { editor.flush(); state.saving.then(() => invoke('quit_app')); } else runMenu(id);
  });
}

// ---- click anywhere in the note to write ----
// Empty space around and below the text puts the caret on the nearest line (or at the end),
// so a short or empty note doesn't need an exact click on its first line.
$('note-pane').addEventListener('mousedown', e => {
  if (e.button !== 0 || $('note').hidden || stickyPath && e.target.closest('#note-handle')) return;
  if (e.target.closest('#title, .note-meta, #props, #backlinks, button, a, input, textarea, [contenteditable="true"], .cm-content, .cm-scroller > :not(.cm-content), .menu')) return;
  if (state.rawMode) { e.preventDefault(); $('raw').focus(); return; }
  const view = editor.view;
  if (!view) return;
  const box = view.contentDOM.getBoundingClientRect();
  e.preventDefault();
  if (e.clientY >= box.bottom) { editor.focus(true); return; }
  if (e.clientY < box.top) { editor.focus(); view.dispatch({ selection: { anchor: 0 } }); return; }
  const x = Math.min(Math.max(e.clientX, box.left + 1), box.right - 1);
  const pos = view.posAtCoords({ x, y: e.clientY }, false);
  view.focus();
  view.dispatch({ selection: { anchor: pos ?? view.state.doc.length } });
});

// Once the note scrolls under the header strip, Star and ⋯ get a small island behind them.
const markScrolled = () => document.body.classList.toggle('note-scrolled', $('note-pane').scrollTop > 2);
$('note-pane').addEventListener('scroll', markScrolled, { passive: true });

// ---- touches borrowed from Obsidian: create from search, find in note, counts, all commands ----

async function newNoteTitled(title) {
  title = title.trim();
  if (!title || !state.lib?.chosen || state.lib.missing) return;
  editor.flush();
  await state.saving;
  const topics = state.view.kind === 'topic' ? [state.view.topic] : [];
  try {
    const data = await call('create_note', { title, topics });
    closeSearch();
    state.selected = data.path;
    await refresh();
    state.compactList = false;
    showNote(data, { force: true });
    editor.focus(true);
  } catch {}
}

// Backlinks, words and characters, quiet in the bottom corner.
var statusFrame = 0;
function scheduleStatus() {
  cancelAnimationFrame(statusFrame);
  statusFrame = requestAnimationFrame(renderStatus);
}
function renderStatus() {
  const el = $('note-status');
  if (!state.note || stickyPath || state.rawMode) { el.hidden = true; return; }
  const { words, chars } = editor.counts();
  const links = state.note.backlinks?.length || 0;
  const n = (k, one, many) => `<span>${k.toLocaleString()} ${k === 1 ? one : many}</span>`;
  el.innerHTML = (links ? n(links, 'backlink', 'backlinks') : '') + n(words, 'word', 'words') + n(chars, 'character', 'characters');
  el.hidden = false;
}

// Find and replace inside the open note, from the ⋯ menu.
var findOpts = { matchCase: false };
function showFindCount(res) {
  const q = $('find-input').value;
  $('find-count').textContent = !q ? '' : res.count ? `${res.index + 1} of ${res.count.toLocaleString()}` : 'No matches';
  $('find-bar').classList.toggle('none', !!q && !res.count);
}
function openFind() {
  if (!state.note || state.rawMode) return;
  closeMenus();
  const bar = $('find-bar');
  bar.hidden = false;
  const r = editor.view.state.selection.main;
  const sel = r.empty ? '' : editor.view.state.doc.sliceString(r.from, r.to);
  if (sel && !sel.includes('\n')) $('find-input').value = sel;
  $('find-input').focus();
  $('find-input').select();
  runFind(true);
}
function runFind(reveal) {
  if ($('find-bar').hidden) return;
  showFindCount(editor.setFind($('find-input').value, { ...findOpts, reveal }));
}
var findTimer = null;
function refreshFind() {
  if ($('find-bar').hidden) return;
  clearTimeout(findTimer);
  findTimer = setTimeout(() => runFind(false), 120);
}
function closeFind(refocus) {
  if ($('find-bar').hidden) return;
  $('find-bar').hidden = true;
  editor.clearFind();
  if (refocus) editor.focus();
}
$('find-note').onclick = () => openFind();
$('find-bar').onsubmit = e => e.preventDefault();
$('find-input').addEventListener('input', () => runFind(true));
$('find-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); showFindCount(editor.stepFind(e.shiftKey ? -1 : 1)); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(true); }
});
$('replace-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); showFindCount(editor.replaceFind($('replace-input').value, false)); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(true); }
});
$('find-next').onclick = () => showFindCount(editor.stepFind(1));
$('find-prev').onclick = () => showFindCount(editor.stepFind(-1));
$('find-case').onclick = () => {
  findOpts.matchCase = !findOpts.matchCase;
  $('find-case').setAttribute('aria-pressed', String(findOpts.matchCase));
  runFind(true);
};
$('replace-one').onclick = () => showFindCount(editor.replaceFind($('replace-input').value, false));
$('replace-all').onclick = () => showFindCount(editor.replaceFind($('replace-input').value, true));
$('find-close').onclick = () => closeFind(true);

// Every command in one searchable list, opened from the menu.
function commandList() {
  const ready = !!state.lib?.chosen && !state.lib.missing;
  const note = !!state.note;
  const all = [
    ['new-note', 'New note', ready],
    ['new-topic', 'New topic', ready],
    ['find', 'Search notes', ready],
    ['find-note', 'Find in note', note && !state.rawMode],
    ['sticky', 'Open as sticky note', note],
    ['toggle-props', state.showProps ? 'Hide properties' : 'Show properties', note],
    ['mode:rich', 'Editing style: Rich text', note],
    ['mode:markdown', 'Editing style: Markdown', note],
    ['mode:code', 'Editing style: Code', note],
    ['view:recent', 'Go to All Notes', ready],
    ['view:starred', 'Go to Starred', ready],
    ['view:agents', 'Go to From Agents', ready],
    ['toggle-sidebar', document.body.classList.contains('no-sidebar') ? 'Show sidebar' : 'Hide sidebar', true],
    ['group:updated', 'Group by: Updated', ready], ['group:topic', 'Group by: Topic', ready], ['group:agent', 'Group by: Agent', ready], ['group:none', 'Group by: None', ready],
    ['order:updated', 'Order by: Updated', ready], ['order:title', 'Order by: Title', ready],
    ['size-up', 'Text size: Bigger', true], ['size-down', 'Text size: Smaller', true], ['size-reset', 'Text size: Default', true],
    ['change-folder', 'Change notes folder', true],
    ['reveal-folder', 'Show notes folder', ready],
    ['organize', 'Organize topics', ready],
    ['settings', 'Settings', true],
    ['agents', 'Connect your agents', true],
    ['basics', 'TinyNotes basics', true],
    ['updates', 'Check for updates', true],
  ];
  return all.filter(c => c[2]).map(([id, label]) => ({ id, label }));
}
var commandIndex = 0, commandItems = [];
function drawCommands() {
  const q = $('commands-input').value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  commandItems = commandList().filter(c => words.every(w => c.label.toLowerCase().includes(w)));
  commandIndex = Math.min(commandIndex, Math.max(0, commandItems.length - 1));
  $('commands-list').innerHTML = commandItems.length
    ? commandItems.map((c, i) => `<button role="option" data-i="${i}" aria-selected="${i === commandIndex}">${esc(c.label)}</button>`).join('')
    : '<div class="hint">No matching commands</div>';
  for (const b of $('commands-list').querySelectorAll('button')) {
    b.onmousedown = e => e.preventDefault();
    b.onclick = () => runCommand(commandItems[+b.dataset.i]);
  }
  $('commands-list').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}
function openCommands() {
  closeMenus();
  $('commands').hidden = false;
  $('commands-input').value = '';
  commandIndex = 0;
  drawCommands();
  $('commands-input').focus();
}
function closeCommands() { $('commands').hidden = true; }
function runCommand(c) {
  if (!c) return;
  closeCommands();
  runMenu(c.id);
}
$('commands-input').addEventListener('input', () => { commandIndex = 0; drawCommands(); });
$('commands-input').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); commandIndex = Math.max(0, Math.min(commandItems.length - 1, commandIndex + (e.key === 'ArrowDown' ? 1 : -1))); drawCommands(); }
  if (e.key === 'Enter') { e.preventDefault(); runCommand(commandItems[commandIndex]); }
  if (e.key === 'Escape') { e.preventDefault(); closeCommands(); }
});
$('commands').addEventListener('mousedown', e => { if (e.target === $('commands')) closeCommands(); });
