// TinyNotes main window and sticky notes.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const windows = /Win/.test(navigator.platform);
const shortcut = (label, key, shift = false) =>
  `${label} (${mac ? (shift ? '⌘⇧' : '⌘') : (shift ? 'Ctrl+Shift+' : 'Ctrl+')}${key})`;
for (const id of ['new-note', 'new-sticky']) $(id).title = shortcut('New note', 'N');
$('search-toggle').title = shortcut('Search notes', 'K');
$('add-topic').title = shortcut('New topic', 'N', true);
$('size-down').title = shortcut('Smaller', '−');
$('size-up').title = shortcut('Bigger', '=');

// Leave candidate keys to the platform, including in nested editors and CodeMirror keymaps.
// Don't preventDefault here. Some webviews send 229 without isComposing.
const composing = new Set();
let compositionDone, finishComposition;
function startComposition(e) {
  if (!composing.size) compositionDone = new Promise(resolve => { finishComposition = resolve; });
  composing.add(e.target);
}
document.addEventListener('compositionstart', startComposition, true);
document.addEventListener('input', e => { if (e.isComposing) startComposition(e); }, true);
function endComposition(target) {
  if (!composing.delete(target) || composing.size) return;
  // Allow the final input event and CodeMirror's DOM observer to run before a waiting flush.
  setTimeout(finishComposition, 0);
}
document.addEventListener('compositionend', e => endComposition(e.target), true);
// Some webviews never send compositionend when focus leaves mid-composition or the field is
// removed. A composition stuck open would block saves and shortcuts, so leaving ends it too.
document.addEventListener('focusout', e => endComposition(e.target), true);
window.addEventListener('blur', () => { for (const t of [...composing]) endComposition(t); });
document.addEventListener('keydown', e => {
  if (composing.size || e.isComposing || e.keyCode === 229 || e.key === 'Dead' ||
      e.getModifierState('AltGraph') || e.defaultPrevented) e.stopImmediatePropagation();
}, true);

function onShortcut(handler) {
  document.addEventListener('keydown', e => { if (!e.defaultPrevented) handler(e); });
}

// Name the file manager the way each system does.
for (const el of document.querySelectorAll('.reveal-label')) el.textContent = mac ? 'Show in Finder' : windows ? 'Show in File Explorer' : 'Show in folder';
const stickyPath = new URLSearchParams(location.search).get('note');
if (stickyPath) document.body.classList.add('sticky-note');
else if (mac) document.body.classList.add('mac-titlebar');
else document.body.classList.add('own-titlebar');

const ICON = {
  recent: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4"/></svg>',
  starred: '<svg viewBox="0 0 24 24"><path d="m12 3.5 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
  stickies: '<svg viewBox="0 0 24 24"><path d="M5 4h14v10l-6 6H5zM13 20v-6h6"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 8.5 4.5 9.5 7a13 13 0 0 1-2.6 3.7M6.4 6.4C4.5 7.7 3.1 9.7 2.5 12c1 2.5 4.5 7 9.5 7 1.8 0 3.4-.6 4.8-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  agents: '<svg viewBox="0 0 24 24"><path d="M12 3c.6 4.5 2.5 6.4 7 7-4.5.6-6.4 2.5-7 7-.6-4.5-2.5-6.4-7-7 4.5-.6 6.4-2.5 7-7z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3c.6 4.5 2.5 6.4 7 7-4.5.6-6.4 2.5-7 7-.6-4.5-2.5-6.4-7-7 4.5-.6 6.4-2.5 7-7z"/></svg>',
};
const VIEWS = { recent: 'All Notes', stickies: 'Stickies', starred: 'Starred', agents: 'From Agents' };

const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

const state = {
  lib: null,
  notes: [],
  topics: [],
  view: store.get('view', { kind: 'recent' }),
  stickies: new Set(), // notes open as sticky notes
  query: '',
  hits: null,
  selected: null,
  note: null, // { path, title, head, crlf, raw, modified, ownTopics, topics, starred, agent, props, backlinks }
  // Editing style: rich text, Markdown (syntax on the caret's line) or code (the whole file).
  mode: 'rich',
  rawMode: false,
  showProps: store.get('showProps', false),
  wide: store.get('wideNotes', false) === true,
  properties: { preview: true, topics: true, agent: true, updated: true, ...store.get('properties', {}) },
  collapsedGroups: new Set(store.get('collapsedGroups', [])),
  layout: { group: 'updated', groupDesc: true, order: 'updated', orderDesc: true, ...store.get('layout', {}) },
  openTopics: new Set(store.get('openTopics', [])),
  saving: Promise.resolve(),
};

// ---- topic icons ----
// Topics pick a symbol from the same set TinyTasks uses for lists (icons.js). Without one, a
// topic shows a plain #. The choice is kept in the library's .tinynotes/topics.json.
const TOPIC_ICONS = { hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>', ...LIST_ICON_PATHS };
const topicByName = name => state.topics.find(t => t.name.toLowerCase() === String(name).toLowerCase());
function topicIcon(topic) {
  const name = topic && Object.hasOwn(TOPIC_ICONS, topic.icon) ? topic.icon : 'hash';
  return `<span class="topic-symbol" aria-hidden="true"><svg viewBox="0 0 24 24">${TOPIC_ICONS[name]}</svg></span>`;
}

// ---- helpers ----

// A small toast at the bottom of the window: it doesn't push anything down, fades after a few
// seconds (longer for errors to read), stays while the pointer is on it, and closes on click.
// `action` ({ label, run }) adds a button to it, such as Undo, and gives time to reach it.
function notice(text, error = false, action = null) {
  const n = $('notice');
  clearTimeout(notice.timer);
  if (!text) { n.classList.remove('show'); return; }
  n.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => action.run();
    n.append(b);
  }
  // Sticky notes only show problems, such as a save that failed, and things to choose.
  n.classList.toggle('error', !!error);
  n.classList.toggle('has-action', !!action);
  n.hidden = false;
  requestAnimationFrame(() => n.classList.add('show'));
  const hide = () => { n.classList.remove('show'); };
  const wait = action ? 10000 : Math.min(9000, 3000 + text.length * 40);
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
/** As search compares text: lowercase and without accents. */
const folded = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
const topicLabel = name => name.split('/').pop();
// Agent names and logos come from TinyTasks' agents.js, so both apps show the same marks.
const agentName = a => a ? agentInfo(a).name : '';
const agentBadge = a => agentIcon(a).outerHTML;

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

/** The text to save when `next` (with plain \n line breaks, as editors give it) replaces `base`
 * (the file's text, whatever its line breaks). Only the part that was edited changes: untouched
 * lines keep their \r\n or \n endings, and typed line breaks take the file's usual kind. So
 * opening a Windows or mixed note and leaving it changes nothing. */
function keepNewlines(base, next) {
  if (!base.includes('\r')) return next;
  const norm = base.replace(/\r\n?/g, '\n');
  if (norm === next) return base;
  const max = Math.min(norm.length, next.length);
  let p = 0;
  while (p < max && norm[p] === next[p]) p++;
  let s = 0;
  while (s < max - p && norm[norm.length - 1 - s] === next[next.length - 1 - s]) s++;
  // Where position n of the normalized text is in the original.
  const at = n => { let b = 0; for (let k = 0; k < n; k++) b += base[b] === '\r' && base[b + 1] === '\n' ? 2 : 1; return b; };
  const crlf = (base.match(/\r\n/g) || []).length >= (base.match(/(^|[^\r])\n/g) || []).length;
  const middle = next.slice(p, next.length - s).replace(/\n/g, crlf ? '\r\n' : '\n');
  return base.slice(0, at(p)) + middle + base.slice(at(norm.length - s));
}
window.keepNewlines = keepNewlines; // for tests

// ---- data ----

async function loadAll() {
  state.lib = await invoke('library_state');
  // Someone who already has a folder when the app starts has been through the first start
  // (or set up before it asked about looks and AI apps), so it won't ask again.
  if (!loadAll.seen) {
    loadAll.seen = true;
    try { if (state.lib.chosen && !stickyPath && localStorage.getItem('onboarded') == null) localStorage.setItem('onboarded', '1'); } catch {}
  }
  if (!state.lib.chosen || state.lib.missing) { state.notes = []; state.topics = []; }
  else {
    [state.notes, state.topics] = await Promise.all([invoke('list_notes'), invoke('list_topics')]);
  }
  if (!stickyPath) {
    state.stickies = new Set(await invoke('open_sticky_notes').catch(() => []));
    state.stickiesHidden = await invoke('stickies_hidden').catch(() => false);
  }
  if (state.view.kind === 'topic' && !state.topics.some(t => t.name.toLowerCase() === state.view.topic.toLowerCase())) state.view = { kind: 'recent' };
  if (state.query && !composing.has($('search'))) await runSearch(true);
}

function viewNotes() {
  const v = state.view;
  return state.notes.filter(n => v.kind === 'starred' ? n.starred : v.kind === 'agents' ? !!n.agent
    : v.kind === 'stickies' ? state.stickies.has(n.path)
    : v.kind === 'topic' ? n.topics.some(t => under(t, v.topic)) : !n.transcript);
}

function viewTitle() {
  return state.view.kind === 'topic' ? topicLabel(state.view.topic) : VIEWS[state.view.kind] || 'All Notes';
}

// A click only counts when the button comes up on the element it went down on. Saving a title or
// text (which leaving the editor does) redraws the lists, so while the mouse is down on one of them
// that waits until the click has been handled.
let pressed = null, releasePress = () => {};
document.addEventListener('pointerdown', e => {
  if (stickyPath || e.button !== 0 || !e.target.closest('#sidebar, #list-pane')) return;
  releasePress();
  pressed = new Promise(resolve => { releasePress = () => { pressed = null; releasePress = () => {}; resolve(); }; });
}, true);
// Opening a right-click menu (Control-click on a Mac) can keep the button's release from the page.
for (const type of ['pointerup', 'pointercancel', 'contextmenu']) document.addEventListener(type, () => setTimeout(releasePress), true);
window.addEventListener('blur', () => releasePress());

/** Drawing a list again replaces its rows: call the result afterwards to put the keyboard focus
 * back on the row that had it. */
function keepFocus(root, rows, find) {
  const row = root.contains(document.activeElement) && document.activeElement.closest(rows);
  const selector = row && find(row);
  return () => { if (selector && document.activeElement === document.body) root.querySelector(selector)?.focus({ preventScroll: true }); };
}

// ---- rendering: sidebar ----

const sidebarMotionKey = el => el.dataset.topic != null ? `t${el.dataset.topic}` : `v${el.dataset.view}`;
function renderSidebar() {
  return motion.flip($('sidebar'), '#primary-nav > .nav-row, #topic-nav > .topic-row', sidebarMotionKey, renderSidebarNow);
}
function renderSidebarNow() {
  // A name being typed stays put; the sidebar is drawn again once it's done.
  if ($('topic-nav').querySelector('.rename-input:not([data-done])')) return;
  const refocus = keepFocus($('sidebar'), '[data-topic], [data-view]', el => el.dataset.topic != null ? `[data-topic="${CSS.escape(el.dataset.topic)}"]` : `[data-view="${el.dataset.view}"]`);
  const counts = { recent: state.notes.filter(n => !n.transcript).length, stickies: state.notes.filter(n => state.stickies.has(n.path)).length, starred: state.notes.filter(n => n.starred).length, agents: state.notes.filter(n => n.agent).length };
  // Stickies, Starred and From Agents only show once they have notes (or are the open view).
  const shown = id => id === 'recent' || counts[id] > 0 || state.view.kind === id;
  $('primary-nav').innerHTML = Object.entries(VIEWS).filter(([id]) => shown(id)).map(([id, label]) =>
    `<button class="nav-row" data-view="${id}"${state.view.kind === id ? ' aria-current="page"' : ''}><span class="nav-icon">${ICON[id]}</span><span class="label">${label}</span>${id === 'stickies' && state.stickiesHidden ? `<span class="stickies-eye" role="button" aria-label="Show sticky notes">${ICON.eyeOff}</span>` : ''}<span class="n">${counts[id].toLocaleString()}</span></button>`).join('');
  for (const b of $('primary-nav').children) b.onclick = e => {
    if (e.target.closest('.stickies-eye')) { setStickiesVisible(true); return; }
    setView({ kind: b.dataset.view });
  };
  // Right-click Stickies to hide or show every sticky note.
  const stickiesRow = $('primary-nav').querySelector('[data-view="stickies"]');
  if (stickiesRow) stickiesRow.oncontextmenu = e => { e.preventDefault(); openStickiesMenu(e.clientX, e.clientY); };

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
      const icon = `<span class="topic-icon" aria-label="Change icon">${topicIcon(t)}</span>`;
      const motion = state.toggled === key ? ' just-toggled' : state.toggled && parent === state.toggled ? ' entering' : '';
      rows.push(`<div class="nav-row topic-row${children.length ? ' has-children' : ''}${motion}" role="button" tabindex="0" data-topic="${esc(t.name)}" data-open="${open}" style="padding-left:${8 + depth * 16}px"${current ? ' aria-current="page"' : ''}>
        <span class="nav-icon">${icon}${children.length ? `<span class="chevron" role="button" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(t.label)}">${ICON.chevron}</span>` : ''}</span>
        <span class="label">${esc(t.label)}</span><span class="n">${t.count.toLocaleString()}</span>
        <button class="more" aria-label="Topic actions for ${esc(t.label)}">${ICON.more}</button></div>`);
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
      if (e.target.closest('.topic-icon')) { openTopicIconMenu(name, e.target.closest('.topic-icon')); return; }
      openTopic(row);
    };
    row.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTopic(row); }
      if (e.key === 'ArrowRight' && row.classList.contains('has-children') && row.dataset.open !== 'true') toggleTopic(name);
      if (e.key === 'ArrowLeft' && row.dataset.open === 'true') toggleTopic(name);
    };
    row.oncontextmenu = e => { e.preventDefault(); openTopicMenu(name, row); };
  }
  refocus();
}

// Clicking a topic with subtopics opens it and shows its subtopics; clicking it again while it's
// open folds them away (the topic stays open).
function openTopic(row) {
  const name = row.dataset.topic, key = name.toLowerCase();
  const current = state.view.kind === 'topic' && state.view.topic.toLowerCase() === key;
  if (row.classList.contains('has-children')) {
    if (current) { toggleTopic(name); return; }
    if (!state.openTopics.has(key)) { state.openTopics.add(key); store.set('openTopics', [...state.openTopics]); state.toggled = key; }
  }
  setView({ kind: 'topic', topic: name });
}

function toggleTopic(name) {
  const key = name.toLowerCase();
  if (state.openTopics.has(key)) state.openTopics.delete(key); else state.openTopics.add(key);
  store.set('openTopics', [...state.openTopics]);
  state.toggled = key;
  renderSidebar();
}

function setView(view) {
  const switching = JSON.stringify(view) !== JSON.stringify(state.view);
  state.view = view;
  if (state.drawer) { state.drawer = false; applyPanes(); }
  store.set('view', view);
  if (state.query) closeSearch();
  renderSidebar();
  listSwitching = switching;
  try { renderList(); } finally { listSwitching = false; }
  if (switching) motion.fadeIn($('list'));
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
  if (L.group === 'none') return [{ key: '', label: '', rows: sorted }];
  // Inside a topic, grouping by topic groups by the notes' other topics. A note filed in a
  // subtopic sits under that subtopic (Notes/Spec/Draft goes under Spec); otherwise it sits under
  // each topic it has outside this one. A note with several sits in each of their groups, as in
  // Notion and Linear. Subtopics come first, then other topics, and notes with nothing else last
  // under the topic's own name.
  const inside = state.view.kind === 'topic' ? state.view.topic : null;
  const canon = path => topicByName(path)?.name || path;
  const groupTopicsOf = n => {
    const base = inside.split('/').length;
    const subs = [...new Set(n.topics.filter(t => under(t, inside) && t.split('/').length > base)
      .map(t => canon(t.split('/').slice(0, base + 1).join('/'))))];
    if (subs.length) return { rank: 0, topics: subs };
    const others = n.topics.filter(t => !under(t, inside) && !under(inside, t));
    return { rank: 1, topics: [...new Set(rowTopics(others).map(canon))] };
  };
  const groups = new Map();
  const add = (key, label, n, extra) => { if (!groups.has(key)) groups.set(key, { key, label, rows: [], ...extra }); groups.get(key).rows.push(n); };
  for (const n of sorted) {
    if (L.group === 'updated') { const [k, label] = bucket(n.modified); add(-k, label, n); } // newest first when descending
    else if (L.group === 'agent') n.agent ? add('a' + agentName(n.agent).toLowerCase(), agentName(n.agent), n) : add('', 'You', n);
    else if (L.group === 'topic' && inside) {
      const { rank, topics } = groupTopicsOf(n);
      if (!topics.length) add('', topicByName(inside)?.name.split('/').pop() || topicLabel(inside), n, { topic: topicByName(inside), says: [inside] });
      for (const t of topics) add(t.toLowerCase(), topicLabel(t), n, { topic: topicByName(t), says: [t, inside], rank });
    }
    else if (L.group === 'topic') {
      const t = n.topics[0];
      if (!t) add('', 'No topic', n);
      else add(t.toLowerCase(), t.split('/').join(' › '), n, { topic: topicByName(t), says: [t] });
    }
  }
  const list = [...groups.values()];
  const missing = g => g.key === '';
  list.sort((a, b) => Number(missing(a)) - Number(missing(b)) || (a.rank || 0) - (b.rank || 0) ||
    (typeof a.key === 'number' ? a.key - b.key : a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })) * (L.groupDesc ? -1 : 1));
  return list;
}

// Rows show each topic by its own name and leave out a parent topic when one of its subtopics is
// also on the note ("Library" beside "Library/Payments"). The full path is in the hover and on the note.
const rowTopics = topics => topics.filter(t => !topics.some(o => o.toLowerCase() !== t.toLowerCase() && under(o, t)));

// A row also leaves out whatever its group header already says, as in TinyTasks: the group's topic
// (and the topics above it), or the agent. A note's other topics still show.
function rowHtml(n, hit, group) {
  const P = state.properties;
  const shown = rowTopics(n.topics).filter(t => !group?.says?.some(said => under(said, t)));
  const pre = hit ? `${esc(hit.snippet.pre)}<mark>${esc(hit.snippet.hit)}</mark>${esc(hit.snippet.post)}` : esc(n.preview);
  // More than three don't fit in a way that can be read: two, and how many more.
  const more = shown.length > 3 ? shown.slice(2) : [];
  const where = P.topics && shown.length
    ? shown.slice(0, shown.length - more.length).map(t => `<span class="row-topic" title="${esc(t.split('/').join(' › '))}">${topicIcon(topicByName(t))}<span>${esc(t.split('/').pop())}</span></span>`).join('') +
      (more.length ? `<span class="more-topics" title="${esc(more.map(t => t.split('/').join(' › ')).join('\n'))}">+${more.length}</span>` : '') : '';
  const agent = P.agent && n.agent && !(group && state.layout.group === 'agent') ? agentBadge(n.agent) : '';
  const time = P.updated ? esc(when(n.modified)) : '';
  const meta = (where ? `<span class="where">${where}</span>` : '') + agent + (time ? `<span class="time-sub">${time}</span>` : '');
  return `<div class="row" role="listitem" tabindex="0" data-path="${esc(n.path)}" aria-selected="${n.path === state.selected}">
    <div class="row-top"><span class="row-title">${esc(n.title)}</span>${n.starred ? `<span class="row-star" role="img" aria-label="Starred">${ICON.starred}</span>` : ''}<span class="row-end">${time ? `<span class="row-time">${time}</span>` : ''}<button class="row-more" tabindex="-1" aria-label="Note actions for ${esc(n.title)}" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button></span></div>
    ${P.preview || hit ? `<div class="row-preview">${pre || '&nbsp;'}</div>` : ''}
    ${meta ? `<div class="row-meta">${meta}</div>` : ''}
  </div>`;
}

// Rows glide to their new places when notes arrive, leave or reorder, and new ones fade in. A newly
// chosen view or topic fades in as a whole instead; search results just appear as you type.
let listSwitching = false;
const foldKey = g => JSON.stringify([state.view.kind === 'topic' ? 'topic:' + state.view.topic.toLowerCase() : state.view.kind, state.layout.group, g.key]);
/** Opens the group a note sits in, if it's folded, and scrolls to its row. */
function showInList(path) {
  const groups = groupsFor(viewNotes()).filter(g => g.label && g.rows.some(n => n.path === path)).map(foldKey);
  if (groups.length && groups.every(k => state.collapsedGroups.has(k))) {
    state.collapsedGroups.delete(groups[0]);
    store.set('collapsedGroups', [...state.collapsedGroups]);
    renderList();
  }
  rowOf(path)?.scrollIntoView({ block: 'nearest' });
}
const rowOf = path => $('list').querySelector(`.row[data-path="${CSS.escape(path)}"]`);
const listMotionKey = el => el.dataset.path != null ? `p${el.dataset.path}` : `g${el.dataset.fold}`;
function renderList() {
  if (listSwitching || state.query || stickyPath) return renderListNow();
  return motion.flip($('list'), '.row, .group-head', listMotionKey, renderListNow);
}
function renderListNow() {
  const list = $('list');
  const refocus = keepFocus(list, '.row, .group-head', el => el.dataset.path != null ? `.row[data-path="${CSS.escape(el.dataset.path)}"]` : `.group-head[data-fold="${CSS.escape(el.dataset.fold)}"]`);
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
      const fold = foldKey(g);
      const shut = !!g.label && state.collapsedGroups.has(fold);
      if (g.label) {
        const icon = g.topic ? topicIcon(g.topic)
          : state.layout.group === 'agent' && g.key ? agentBadge(g.rows[0].agent) : '';
        html += `<button class="group-head" data-fold="${esc(fold)}" aria-expanded="${!shut}" aria-label="${esc(g.label)}, ${g.rows.length} notes">${icon}<span class="group-label">${esc(g.label)}</span><span class="group-count" aria-hidden="true">${g.rows.length.toLocaleString()}</span><span class="group-chevron" aria-hidden="true">${ICON.chevron}</span></button>`;
      }
      if (!shut) html += g.rows.map(n => rowHtml(n, null, g.label ? g : null)).join('');
    }
    $('empty').textContent = state.view.kind === 'starred' ? 'Star notes to keep them here.'
      : state.view.kind === 'stickies' ? 'Notes you open as sticky notes show up here.'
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
    row.onclick = e => {
      const more = e.target.closest('.row-more');
      if (more) { e.stopPropagation(); const r = more.getBoundingClientRect(); openRowMenu(row.dataset.path, r.right, r.bottom + 4, more); return; }
      selectNote(row.dataset.path);
    };
    row.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); selectNote(row.dataset.path).then(ok => { if (ok) focusBody(); }); } if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveSelection(e.key === 'ArrowDown' ? 1 : -1, true); } };
    row.oncontextmenu = e => { e.preventDefault(); openRowMenu(row.dataset.path, e.clientX, e.clientY); };
  }
  refocus();
  renderHeader();
}

// Times on rows ("5m", "Yesterday") move on while the window stays open, and at midnight notes
// move to their new groups.
let listDay = new Date().toDateString();
function refreshTimes() {
  if (stickyPath || !state.lib?.chosen) return;
  const today = new Date().toDateString();
  if (today !== listDay) {
    listDay = today;
    if (!pressed) renderList(); else pressed.then(renderList);
    return;
  }
  const byPath = new Map(state.notes.map(n => [n.path, n]));
  for (const el of $('list').querySelectorAll('.row-time, .time-sub')) {
    const n = byPath.get(el.closest('.row').dataset.path), text = n && when(n.modified);
    if (n && el.textContent !== text) el.textContent = text;
  }
}
setInterval(refreshTimes, 30000);
window.addEventListener('focus', refreshTimes);

function moveSelection(step, focus, current) {
  const rows = [...$('list').querySelectorAll('.row')];
  if (!rows.length) return;
  const selected = current ? searchTarget : state.selected;
  // A note can sit in more than one group, so start from the focused row and skip its copies.
  let i = rows.indexOf(document.activeElement?.closest?.('.row'));
  if (i < 0 || rows[i].dataset.path !== selected) i = rows.findIndex(r => r.dataset.path === selected);
  if (i < 0) i = 0;
  else if (step) {
    let j = i + step;
    while (j >= 0 && j < rows.length && rows[j].dataset.path === selected) j += step;
    i = j < 0 || j >= rows.length ? i : j;
  }
  // Arrow navigation may still be reading its note when Enter arrives.
  const path = rows[i].dataset.path;
  if (current) searchTarget = path;
  rows[i].scrollIntoView({ block: 'nearest' });
  if (focus) rows[i].focus();
  return selectNote(path, { current });
}

function renderHeader() {
  $('heading').textContent = state.query ? 'Search' : viewTitle();
  const note = state.note;
  document.body.classList.toggle('has-note', !!note);
  applyPanes();
  window.TinyRecorder?.header();
  if (note) {
    $('star-toggle').setAttribute('aria-pressed', String(note.starred));
    $('star-toggle').ariaLabel = note.starred ? 'Unstar' : 'Star';
  }
  for (const b of $('note-menu').querySelectorAll('[data-mode]')) {
    b.setAttribute('aria-checked', String(b.dataset.mode === state.mode));
    b.hidden = !MODES.includes(b.dataset.mode);
  }
  $('props-toggle').setAttribute('aria-checked', String(state.showProps));
  $('wide-toggle').setAttribute('aria-checked', String(state.wide));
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
  shortcut,
  composing: () => composing.size > 0,
  revealSyntax: state.mode === 'markdown',
  onChange: body => save(body),
  onDirty: () => { editGen++; },
  onWikilink: target => openLink(target),
  onTime: secs => TinyRecorder.playFrom(secs),
  // A Markdown link to a note (`[B](B.md)`, no scheme) opens that note; other links open outside.
  onLink: url => isNoteLink(url) ? openLink(decodeURI(url), true) : call('open_link', { url }).catch(() => {}),
  askLink: url => askLink(url),
  recordItem: () => window.TinyRecorder?.menuItem(),
  pickNote: (done, anchor) => openPicker({ anchor, placeholder: 'Link to note…', items: q => noteItems(q), onPick: item => done(item.title) }),
  linkItems: q => noteItems(q),
  // Up from the first line goes to the end of the title.
  onLeaveTop: () => {
    const t = $('title'), sel = getSelection();
    if (t.contentEditable === 'false') return false;
    t.focus(); sel.selectAllChildren(t); sel.collapseToEnd();
    return true;
  },
  onText: () => { scheduleStatus(250); refreshFind(); },
});

window.tinyEditor = editor; // for tests

function askLink(url) {
  // Inline prompt for a URL; returns synchronously only when the clipboard holds one.
  const s = getSelection();
  const range = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
  openPicker({ anchor: editor.toolbar, placeholder: 'Paste a link and press Enter', value: url, items: q => [
    ...(q.trim() ? [{ title: q.trim(), hint: 'Link to this address' }] : []),
    ...(url ? [{ title: 'Remove link', remove: true }] : []),
  ], onPick: item => {
    if (editor.view) editor.view.focus(); // CodeMirror keeps its own selection
    else {
      $('editor').focus();
      if (range) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); }
    }
    editor.cmd('link', item.remove ? '' : /^[a-z][\w+.-]*:/i.test(item.title) ? item.title : `https://${item.title}`);
  } });
  return null;
}

async function selectNote(path, opts = {}) {
  if (!path) return;
  const seq = ++selectNote.seq;
  const current = () => seq === selectNote.seq && (!opts.current || opts.current());
  // Unsaved edits stay on screen: the note doesn't change until they're saved.
  if (!(await leaveNote()) || !current()) return;
  const previous = state.note, gen = editGen;
  if (previous?.path === path) {
    state.compactList = false;
    applyPanes();
    return true;
  }
  let data;
  try { data = await invoke('read_note', { path }); }
  catch (err) { notice(String(err)); return; }
  // A later click won while this one was reading.
  if (!current() || previous !== state.note) return;
  // The previous editor was still live throughout the read.
  if ((editGen !== gen || composing.size) && !(await leaveNote())) return;
  if (!current() || previous !== state.note) return;
  const switching = state.selected !== path, left = emptyNote();
  showNote(data, opts);
  if (left && !stickyPath) discard(left).then(gone => { if (gone) refresh(); });
  if (switching) replay($('note'), 'note-enter');
  return true;
}

selectNote.seq = 0;

/** Restart a one-shot CSS animation on an element that stays in the page. */
function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// Where each note was left: its caret, undo history and scroll position, for coming back to it.
const places = new Map();
function keepPlace() {
  const note = state.note, pane = $('note-pane');
  if (!note || note.readOnly || note.gone) return;
  const place = { mode: state.rawMode, scroll: pane.scrollTop };
  if (state.rawMode) Object.assign(place, { text: $('raw').value, start: $('raw').selectionStart, end: $('raw').selectionEnd });
  else {
    Object.assign(place, editor.snapshot());
    const y = pane.getBoundingClientRect().top - editor.view.documentTop;
    if (y > 0) { const line = editor.view.lineBlockAtHeight(y); place.line = line.from; place.into = y - line.top; }
  }
  places.delete(note.path);
  places.set(note.path, place);
  if (places.size > 50) places.delete(places.keys().next().value);
}
function scrollToPlace(place) {
  const pane = $('note-pane');
  pane.scrollTop = place.scroll;
  if (place.line == null) return;
  // Lines out of sight only have a guessed height, so look again after each step.
  const view = editor.view;
  for (let i = 0; i < 5; i++) {
    view.measure?.();
    const top = view.documentTop + view.lineBlockAt(Math.min(place.line, view.state.doc.length)).top + place.into;
    const off = top - pane.getBoundingClientRect().top;
    if (Math.abs(off) < 1) break;
    pane.scrollTop += off;
  }
}

function showNote(data, opts = {}) {
  const { head, body, crlf } = splitRaw(data.raw);
  const another = state.note?.path !== data.path;
  if (another) keepPlace();
  if (opts.fresh) places.delete(data.path);
  const place = another && !data.readOnly && places.get(data.path)?.mode === state.rawMode ? places.get(data.path) : null;
  const fresh = !!opts.fresh || (!another && state.note.fresh);
  state.selected = data.path;
  state.compactList = false;
  for (const row of $('list').querySelectorAll('.row')) row.setAttribute('aria-selected', String(row.dataset.path === data.path));
  // `saved` is the text last known to be in the file; `raw` is the text last sent to be saved.
  state.note = { ...data, head, crlf, saved: data.raw, failed: false, fresh };
  $('note').hidden = false;
  $('no-note').hidden = true;
  setTitleText(opts.fresh || (fresh && data.title === 'Untitled') ? '' : data.title);
  renderChips();
  renderProps();
  if (state.rawMode) {
    $('raw').value = data.raw; $('raw').readOnly = !!data.readOnly;
    const same = place && place.text === $('raw').value;
    $('raw').setSelectionRange(same ? place.start : 0, same ? place.end : 0);
    drawRaw(); refreshFind();
  } else if (place) editor.restore(place, body, data.title);
  else editor.load(body, data.title, { readOnly: !!data.readOnly });
  editor.setTimed(data.transcript);
  if (data.readOnly) notice('This note isn’t saved as UTF-8 text, so it’s read-only here.');
  $('editor').hidden = state.rawMode;
  $('raw').hidden = $('raw-box').hidden = !state.rawMode;
  renderBacklinks();
  renderHeader();
  // A note opens where it was left, or at its top.
  if (place) scrollToPlace(place); else if (another) $('note-pane').scrollTop = 0;
  if (opts.fresh) {
    // A new note opens blank, with the caret in the title, ready to type.
    $('title').focus();
  } else if (opts.focusTitle) {
    const t = $('title'); t.focus();
    const r = document.createRange(); r.selectNodeContents(t);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }
  if (stickyPath) { document.title = `${data.title} — TinyNotes`; $('handle-title').textContent = data.title; }
  applyStickyColor();
  requestAnimationFrame(() => markScrolled());
}

function clearNote() {
  selectNote.seq++;
  keepPlace();
  state.note = null;
  state.selected = null;
  $('note').hidden = true;
  $('no-note').hidden = !!stickyPath || !state.lib?.chosen;
  document.body.classList.remove('note-title-up');
  closeFind();
  scheduleStatus();
  renderHeader();
}

// Saving. Saves run one at a time, in order. Each sends the text it was based on, and the app
// puts it together with anything saved meanwhile by other windows, agents or a synced folder
// (line by line). When both changed the same lines, nothing is written: the note shows a bar to
// keep one version or compare them, and nothing saves on its own until then. A save that fails
// leaves the note unsaved: the text stays in the editor, marked to save again, and leaving the
// note, closing its window or quitting waits until it's saved (or the user chooses to lose it).
function save(body) {
  const note = state.note;
  if (!note || note.readOnly) return state.saving;
  const raw = keepNewlines(note.raw, note.head + body);
  if (raw === note.raw && !note.failed) return state.saving;
  note.raw = raw;
  // A clash waits for the person: typing goes on, but isn't saved over either version.
  if (note.conflict) { note.failed = true; return state.saving; }
  state.saving = state.saving.then(() => sendSave(note, raw));
  return state.saving;
}

async function sendSave(note, raw, pick) {
  try {
    const r = await invoke('save_note', { path: note.path, raw, expectedRevision: pick ? pick.revision : note.revision,
      base: pick ? pick.theirs : note.saved, library: note.library });
    if (r.conflict) {
      note.failed = true;
      showConflict(note, r.conflict);
      return;
    }
    const sent = raw;
    note.saved = r.text ?? raw;
    note.revision = r.revision;
    note.modified = r.modified;
    note.failed = false;
    note.conflict = null;
    if (r.notice) notice(r.notice);
    if (r.text != null && state.note === note) {
      // The file also has changes made elsewhere: show them, keeping anything typed since.
      await takeText(note, sent, r.text, r.revision);
    } else if (note.raw === sent) note.raw = note.saved;
    if (state.note === note) renderConflict();
  } catch (err) {
    // Only the newest text matters: an older save failing doesn't undo a newer one.
    if (note.raw === raw) {
      note.failed = true;
      note.raw = note.saved;
      if (state.note === note && !state.rawMode) editor.markDirty();
    }
    notice(`Couldn’t save “${note.title}”. Your text is still here. ${err}`, true);
  }
}

/** The note's whole text as this window has it now, typing included, with the file's line breaks. */
function currentRaw(note) {
  return keepNewlines(note.raw, state.rawMode ? $('raw').value : note.head + editor.markdown());
}

/** Whether this window has text that isn't in the file yet. */
function unsaved(note = state.note) {
  if (!note || note.readOnly) return false;
  return note.failed || !!note.conflict || note.raw !== note.saved || editor.dirty || (state.rawMode && currentRaw(note) !== note.raw);
}

/** Shows `text` (a whole file) in the editor as small edits, so the caret, selection, scroll and
 * undo of what was typed here stay put. Doesn't save or mark anything unsaved. */
function showText(note, text) {
  const { head, body, crlf } = splitRaw(text);
  note.head = head; note.crlf = crlf;
  if (state.rawMode) {
    const box = $('raw'), mine = box.value, next = text.replace(/\r\n?/g, '\n');
    if (mine === next) return;
    const d = diffOne(mine, next), at = i => i <= d.from ? i : i >= d.to ? i + d.insert.length - (d.to - d.from) : d.from + d.insert.length;
    const [a, b, dir] = [box.selectionStart, box.selectionEnd, box.selectionDirection];
    box.value = next;
    box.setSelectionRange(at(a), at(b), dir);
    drawRaw(); refreshFind();
  } else editor.replaceText(body, note.title);
}

/** Takes in `theirs`, a newer version of the file, when this window's text was based on `base`.
 * With nothing typed since, it's shown as is; otherwise both are put together line by line and
 * the result saved after the usual pause. When both changed the same lines, a save is sent right
 * away so the app keeps both versions and the clash bar shows. */
async function takeText(note, base, theirs, revision) {
  for (let tries = 0; tries < 5; tries++) {
    while (composing.size) await compositionDone;
    if (state.note !== note) return;
    const mine = currentRaw(note);
    if (mine === base || mine === theirs) {
      showText(note, theirs);
      Object.assign(note, { raw: theirs, saved: theirs, revision });
      if (!state.rawMode) { editor.flushTimer(); editor.dirty = false; }
      else clearTimeout(rawTimer);
      return;
    }
    const merged = await invoke('merge_text', { base, mine, theirs }).catch(() => null);
    while (composing.size) await compositionDone;
    if (state.note !== note) return;
    if (currentRaw(note) !== mine) continue; // typed while merging: again with the newest text
    if (merged == null) {
      // Same lines on both sides: the save, still based on the older text, finds the clash in
      // the app, which keeps both versions and shows the bar. It never writes over theirs.
      Object.assign(note, { saved: base, revision: 'stale' });
      note.failed = true;
      if (!state.rawMode) editor.markDirty();
      if (state.rawMode) saveRaw(); else editor.flush();
      return;
    }
    showText(note, merged);
    Object.assign(note, { raw: theirs, saved: theirs, revision });
    if (merged !== theirs) {
      if (state.rawMode) { clearTimeout(rawTimer); rawTimer = setTimeout(saveRaw, 700); } else editor.changed();
    } else if (!state.rawMode) { editor.flushTimer(); editor.dirty = false; }
    return;
  }
}

/** Saves everything typed in this window (text, Code style text and title) and waits for it.
 * True when nothing is left unsaved. */
async function flushAll() {
  while (composing.size) await compositionDone;
  const gen = editGen;
  clearTimeout(titleTimer); clearTimeout(rawTimer);
  if (state.rawMode) saveRaw(); else editor.flush();
  await state.saving;
  const titled = await commitTitle();
  await state.saving;
  if (gen !== editGen || composing.size) return flushAll();
  const note = state.note;
  return !note || note.readOnly || (titled !== false && !unsaved(note));
}

/** Before showing another note (or none): true once this one is saved. */
async function leaveNote() {
  editor.tidy();
  if (await flushAll()) return true;
  notice(state.note?.conflict ? 'This note changed somewhere else too. Keep one version first.'
    : 'Your last edits couldn’t be saved, so this note stays open. Check the notes folder, then try again.', true);
  return false;
}

// Anything typed bumps this, so a reply that arrives later can tell the text moved on meanwhile.
let editGen = 0;

/** The one stretch where `a` and `b` differ: `a` from `from` to `to` becomes `insert`. Only used
 * to keep the caret in place when showing text; merging is done line by line by the app. */
function diffOne(a, b) {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

// ---- clashes ----

/** Both this window and somewhere else changed the same lines. The file keeps the other version;
 * this window keeps its text. Nothing saves until the person picks. */
function showConflict(note, c) {
  note.conflict = c;
  if (state.note === note) renderConflict();
}

function renderConflict() {
  const c = state.note?.conflict;
  $('conflict').hidden = !c;
  if (!c) { $('compare').hidden = true; return; }
  if (!$('compare').hidden) renderCompare();
}

/** The other version beside this one, line by line: lines only theirs has are marked. */
function renderCompare() {
  const note = state.note, c = note?.conflict;
  if (!c) return;
  const mine = new Set(currentRaw(note).replace(/\r\n?/g, '\n').split('\n'));
  const lines = c.theirs.replace(/\r\n?/g, '\n').split('\n');
  $('compare-text').innerHTML = lines.map(l => `<span class="${mine.has(l) ? '' : 'theirs'}">${esc(l) || ' '}</span>`).join('\n');
}

$('conflict-compare').onclick = () => { $('compare').hidden = !$('compare').hidden; renderConflict(); };
$('conflict-mine').onclick = async () => {
  const note = state.note, c = note?.conflict;
  if (!c) return;
  // This window's text, saved over the other version on purpose (that one stays in the record).
  clearTimeout(rawTimer); editor.flushTimer?.();
  const raw = currentRaw(note);
  note.raw = raw;
  state.saving = state.saving.then(() => sendSave(note, raw, c));
  await state.saving;
  if (!note.conflict && !state.rawMode) editor.dirty = false;
};
$('conflict-theirs').onclick = () => {
  const note = state.note, c = note?.conflict;
  if (!c) return;
  showText(note, c.theirs);
  Object.assign(note, { saved: c.theirs, raw: c.theirs, revision: c.revision, failed: false, conflict: null });
  clearTimeout(rawTimer);
  if (!state.rawMode) { editor.flushTimer(); editor.dirty = false; }
  renderConflict();
};

/** Shows the note again as it is on disk. With `reload` (switching editing styles) the editor
 * starts over when nothing is unsaved; otherwise the newer text is taken in place. Replies that
 * come back out of order are dropped, so an older read never wins. */
let readSeq = 0;
async function rereadCurrent(opts = {}) {
  const note = state.note;
  if (!note) return;
  const seq = ++readSeq, gen = editGen, saving = state.saving;
  let data;
  try { data = await invoke('read_note', { path: note.path }); } catch { return; }
  while (composing.size) await compositionDone;
  if (state.note !== note || seq !== readSeq) return;
  // A save started while reading: read again once it's done, so the text compared is current.
  if (state.saving !== saving) { await state.saving; return rereadCurrent(opts); }
  // Switching styles: everything was saved first (the other style's text box isn't shown yet).
  if (opts.reload && gen === editGen && !note.failed && !note.conflict && note.raw === note.saved) { showNote(data, opts); return; }
  await takeFromDisk(note, data);
}

/** Every open window showing a note follows changes saved anywhere else (another window, an
 * agent, a synced folder) right away, as small edits, so the caret and what's being typed stay. */
async function takeFromDisk(note, data) {
  const renamed = note.path !== data.path;
  Object.assign(note, { path: data.path, title: data.title, topics: data.topics, ownTopics: data.ownTopics, starred: data.starred,
    agent: data.agent, props: data.props, backlinks: data.backlinks, modified: data.modified });
  // The title box follows too unless something new is being typed in it.
  const untitled = !$('title').textContent && ($('title') === document.activeElement || (note.fresh && data.title === 'Untitled'));
  if (!note.titleDirty && !untitled) {
    setTitleText(data.title);
    if (stickyPath) { document.title = `${data.title} — TinyNotes`; $('handle-title').textContent = data.title; }
  }
  if (renamed) {
    state.selected = data.path;
    if (stickyPath) history.replaceState(null, '', '?note=' + encodeURIComponent(data.path));
  }
  renderChips(); renderProps(); renderBacklinks(); renderHeader();
  // This window's own save (or nothing new): the text is already right.
  if (data.revision === note.revision) { if (!state.rawMode) editor.retitlePrefix?.(data.title); return; }
  if (note.conflict) {
    // Still clashing: the newest other version is the one to compare with.
    note.conflict = { ...note.conflict, theirs: data.raw, revision: data.revision };
    renderConflict();
    return;
  }
  await takeText(note, note.saved, data.raw, data.revision);
}

function renderChips() {
  const note = state.note;
  const own = new Set(note.ownTopics.map(t => t.toLowerCase()));
  const chips = note.topics.map(t => {
    const mine = own.has(t.toLowerCase());
    return `<span class="chip${mine ? '' : ' folder'}"><button class="open" data-topic="${esc(t)}">${esc(t.split('/').join(' › '))}</button>${mine ? `<button class="x" data-remove="${esc(t)}" aria-label="Remove ${esc(t)}">${ICON.x}</button>` : ''}</span>`;
  });
  $('chips').innerHTML = chips.join('') + '<button class="add-chip" id="add-chip" aria-label="Add topic">+ Topic</button>';
  $('add-chip').onmousedown = e => e.preventDefault();
  for (const b of $('chips').querySelectorAll('[data-topic]')) b.onclick = () => { if (!stickyPath) setView({ kind: 'topic', topic: b.dataset.topic }); };
  for (const b of $('chips').querySelectorAll('[data-remove]')) b.onclick = () => setTopics(note.ownTopics.filter(t => t !== b.dataset.remove));
  $('add-chip').onclick = () => openPicker({
    anchor: $('add-chip'), placeholder: 'Add a topic…',
    items: q => {
      const have = new Set(note.topics.map(t => t.toLowerCase()));
      const ql = q.trim().toLowerCase();
      const list = state.topics.filter(t => !have.has(t.name.toLowerCase()) && (!ql || folded(t.name).includes(folded(ql))))
        .slice(0, 30).map(t => ({ title: t.name, label: t.name.split('/').join(' › ') }));
      if (ql && !state.topics.some(t => t.name.toLowerCase() === ql)) list.push({ title: q.trim(), label: `Create “${q.trim()}”`, create: true });
      return list;
    },
    onPick: item => setTopics([...note.ownTopics, item.title]),
  });
}

async function setTopics(topics) {
  if (!state.note) return;
  if (!(await leaveNote())) return;
  try {
    await call('set_note_topics', { path: state.note.path, topics, library: state.note.library });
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

function isNoteLink(url) {
  return !/^[a-z][a-z0-9+.-]*:/i.test(url) && /\.md$/i.test(url.split('#')[0]);
}

async function openLink(target, markdown = false) {
  try {
    const path = await invoke('resolve_link', { target, from: state.note?.path || '', markdown });
    if (stickyPath) { await call('open_sticky', { path }); return; }
    await selectNote(path);
  } catch (err) {
    const file = target.split('|')[0].split('#')[0];
    const title = file.split('/').pop().replace(/\.md$/i, '').trim();
    if (!title) return;
    // A Markdown link with a path from this note's folder needs its file right there.
    const fixed = markdown && /^\.{0,2}\//.test(file);
    notice(`There’s no note called “${title}” yet.`, false, fixed ? null : { label: 'Create note', run: () => createLinked(title) });
  }
}
async function createLinked(title) {
  if (!stickyPath) { await createNote(title, false); return; }
  try {
    const { path } = await call('create_note', { title, topics: state.note?.ownTopics || [] });
    await call('open_sticky', { path });
  } catch {}
}

// Title edits: debounce, then retitle (which may rename a fresh note's file).
function setTitleText(text) {
  const t = $('title'), old = t.textContent;
  if (text === old) return;
  const sel = getSelection();
  const keep = document.activeElement === t && t.contains(sel.anchorNode) && t.contains(sel.focusNode);
  const offset = (node, i) => {
    const r = document.createRange();
    r.setStart(t, 0); r.setEnd(node, i);
    return r.toString().length;
  };
  const a = keep && offset(sel.anchorNode, sel.anchorOffset);
  const b = keep && offset(sel.focusNode, sel.focusOffset);
  t.textContent = text;
  if (keep) {
    const d = diffOne(old, text);
    const map = i => i <= d.from ? i : i >= d.to ? i + text.length - old.length : d.from + d.insert.length;
    sel.setBaseAndExtent(t.firstChild || t, map(a), t.firstChild || t, map(b));
  }
}
let titleTimer = null, titleGen = 0;
$('title').addEventListener('input', e => {
  editGen++; titleGen++;
  // Deleting everything can leave a line break behind, which would hide the faint "Untitled".
  if (!e.isComposing && !$('title').textContent.trim() && $('title').childNodes.length && !/ $/.test($('title').textContent)) $('title').replaceChildren();
  if (state.note) state.note.titleDirty = true;
  clearTimeout(titleTimer); titleTimer = setTimeout(commitTitle, 700);
  // A stacked sticky note shows its title in its strip, so typing a new one changes it there too.
  if (stickyPath) $('handle-title').textContent = $('title').textContent.replace(/\s+/g, ' ').trim();
});
$('title').addEventListener('blur', () => { clearTimeout(titleTimer); commitTitle(); });
$('title').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[biu]$/i.test(e.key)) e.preventDefault();
  if (e.key === 'Enter') { e.preventDefault(); clearTimeout(titleTimer); commitTitle(); focusBody('start'); }
  if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    // From the title's last row, down goes into the note.
    const s = getSelection(), r = s.rangeCount && s.isCollapsed && s.getRangeAt(0).getClientRects()[0], box = $('title').getBoundingClientRect();
    if (!r || r.bottom > box.bottom - r.height) { e.preventDefault(); focusBody('top'); }
  }
});
$('title').addEventListener('beforeinput', e => {
  if (/^format|^insertFromDrop/.test(e.inputType)) e.preventDefault();
});
$('title').addEventListener('drop', e => e.preventDefault());
$('title').addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData.getData('text/plain') || '').replace(/\s+/g, ' ')); });
let titleChain = Promise.resolve(true);
function commitTitle() {
  // One retitle at a time: Enter and the blur that follows must not both rename the same file.
  titleChain = titleChain.then(retitle, retitle);
  return titleChain;
}
/** Saves a new title. True when there was nothing to do or it was saved. */
async function retitle() {
  const note = state.note;
  if (!note || note.readOnly) return true;
  while (composing.size) await compositionDone;
  if (note !== state.note) return true;
  const gen = titleGen;
  const title = $('title').textContent.replace(/\s+/g, ' ').trim();
  if (!title || title === note.title) {
    note.titleDirty = false;
    if (!title && document.activeElement !== $('title') && !(note.fresh && note.title === 'Untitled')) setTitleText(note.title);
    return true;
  }
  if (state.rawMode) saveRaw(); else editor.flush();
  await state.saving;
  if (note.failed) return false;
  try {
    // With the title this window knew, so a rename made elsewhere isn't undone.
    const r = await invoke('set_title', { path: note.path, title, expectedTitle: note.title, library: note.library });
    // From here on, saves go to the note's new path, even before it's read again.
    const moved = r.path !== note.path;
    note.path = r.path;
    state.selected = r.path;
    if (stickyPath && moved) history.replaceState(null, '', '?note=' + encodeURIComponent(r.path));
    if (gen === titleGen) note.titleDirty = false;
    if (state.note === note) await rereadCurrent();
    await refresh();
    return true;
  } catch (err) {
    notice(String(err), true);
    if (/somewhere else/.test(String(err)) && state.note === note) {
      if (gen === titleGen) note.titleDirty = false;
      await rereadCurrent();
      return true;
    }
    return false;
  }
}

$('raw').addEventListener('input', () => {
  editGen++;
  drawRaw(); refreshFind();
  clearTimeout(rawTimer);
  rawTimer = setTimeout(saveRaw, 700);
});
$('raw').addEventListener('blur', () => { clearTimeout(rawTimer); saveRaw(); });
let rawTimer = null;
function saveRaw() {
  if (composing.size) return;
  const note = state.note;
  // The text box gives every line break as \n; compare and save against the file's own.
  if (!note || !state.rawMode || note.readOnly || (keepNewlines(note.raw, $('raw').value) === note.raw && !note.failed)) return;
  const { head, body, crlf } = splitRaw($('raw').value);
  note.head = head; note.crlf = crlf;
  return save(body);
}

async function setMode(mode) {
  if (!MODES.includes(mode) || mode === state.mode) return;
  if (!(await leaveNote())) return;
  state.mode = mode;
  store.set('editMode', mode);
  editor.setReveal?.(mode === 'markdown');
  const wasRaw = state.rawMode;
  state.rawMode = mode === 'code';
  if (wasRaw !== state.rawMode) {
    (wasRaw ? rawFind : editor).clearFind();
    if (state.note) await rereadCurrent({ reload: true });
    runFind(true);
  }
  scheduleStatus();
  renderHeader();
  if (state.note) focusBody();
}

function focusBody(atEnd = false) {
  if (!state.note) return;
  state.peekList = state.compactList = false;
  applyPanes();
  if (state.rawMode) {
    const raw = $('raw');
    raw.focus();
    if (atEnd === true) raw.setSelectionRange(raw.value.length, raw.value.length);
    else if (atEnd) { const at = splitRaw(raw.value).head.length; raw.setSelectionRange(at, at); }
  } else if (typeof atEnd === 'string') editor.focusStart(atEnd === 'start');
  else editor.focus(atEnd);
}

// A pending debounce may have fired while the input method was still open.
document.addEventListener('compositionend', () => {
  if (state.rawMode) {
    clearTimeout(rawTimer); rawTimer = setTimeout(saveRaw, 700);
  } else if (editor.dirty) editor.scheduleSave();
});
for (const b of $('note-menu').querySelectorAll('[data-mode]')) b.onclick = () => { closeMenus(); setMode(b.dataset.mode); };
$('star-toggle').onclick = () => toggleStar(state.note?.path, !state.note?.starred);
async function toggleStar(path, on) {
  if (!path) return;
  if (state.note?.path === path && !(await leaveNote())) return;
  try { await call('set_starred', { path, starred: on, library: state.note?.path === path ? state.note.library : state.lib?.root }); if (state.note?.path === path) await rereadCurrent(); await refresh(); } catch {}
}
$('copy-note').onclick = () => { closeMenus(); copyNote(); };
$('sticky-open').onclick = () => { closeMenus(); state.note && call('open_sticky', { path: state.note.path }).catch(() => {}); };
$('add-topic-menu').onclick = () => { closeMenus(); $('add-chip')?.click(); };
$('props-toggle').onclick = () => { state.showProps = !state.showProps; store.set('showProps', state.showProps); closeMenus(); if (state.note) renderProps(); renderHeader(); };
// Wide width is one switch for the whole app: every note fills the pane, or every note keeps the reading width.
function setWide(on) {
  state.wide = !!on; store.set('wideNotes', state.wide);
  document.body.classList.toggle('wide-notes', state.wide && !stickyPath);
  editor.view?.requestMeasure?.();
  renderHeader();
}
document.body.classList.toggle('wide-notes', state.wide && !stickyPath);
$('wide-toggle').onclick = () => { closeMenus(); setWide(!state.wide); };
$('reveal-note').onclick = () => { closeMenus(); state.note && call('reveal_note', { path: state.note.path }).catch(() => {}); };
$('trash-note').onclick = () => { closeMenus(); state.note && trash(state.note.path); };
async function trash(path) {
  const open = state.note?.path === path;
  if (open) { await flushAll(); path = state.note.path; } // saving the title can rename it
  const library = state.lib?.root, sticky = state.stickies.has(path), row = !!rowOf(path)?.contains(document.activeElement);
  // The note after it in the list opens in its place (or the one before the last).
  const paths = [...new Set([...$('list').querySelectorAll('.row')].map(r => r.dataset.path))], i = paths.indexOf(path);
  const next = paths[i + 1] || paths[i - 1];
  const data = open && next ? await invoke('read_note', { path: next }).catch(() => null) : null;
  try {
    const trashed = await call('trash_note', { path, library });
    if (state.note?.path === path) {
      selectNote.seq++;
      clearTimeout(rawTimer); clearTimeout(titleTimer);
      if (data) showNote(data); else clearNote();
    }
    notice('Moved to trash', false, { label: 'Undo', run: async () => {
      try {
        const back = await call('untrash_note', { trashed, path, library });
        notice('');
        await refresh();
        if (sticky) call('open_sticky', { path: back }).catch(() => {});
        if (open) await selectNote(back);
      } catch {}
    } });
    await refresh();
    if (row && next) rowOf(next)?.focus();
  } catch {}
}

// ---- new note ----

/** The open note, if it's a new one still without a title or text. Leaving it removes it. */
function emptyNote() {
  const note = state.note;
  if (!note?.fresh || note.readOnly || note.conflict || note.title !== 'Untitled' || $('title').textContent.trim()) return null;
  if (!stickyPath && state.stickies.has(note.path)) return null; // its sticky note is still open
  return splitRaw(currentRaw(note)).body.trim() ? null : note;
}
/** True when it's gone. The app keeps a note that has anything in it after all. */
async function discard(note) {
  note.gone = await invoke('discard_note', { path: note.path, revision: note.revision, library: note.library }).catch(() => false) === true;
  return note.gone;
}

function newNote() { return createNote('Untitled', true); }
async function createNote(title, fresh) {
  if (!title || !state.lib?.chosen || state.lib.missing) return;
  closeMenus();
  const seq = ++selectNote.seq;
  if (!(await leaveNote())) return;
  const gen = editGen;
  // Starred and the other views only hold some notes, and a new one isn't among them yet.
  if (!['recent', 'topic'].includes(state.view.kind)) { state.view = { kind: 'recent' }; store.set('view', state.view); }
  const topics = state.view.kind === 'topic' ? [state.view.topic] : [];
  const left = emptyNote();
  if (left && fresh && left.ownTopics.join('\n') === topics.join('\n')) {
    // The open note is already a new, empty one.
    if (!$('search-box').hidden) closeSearch();
    renderSidebar(); renderList();
    showInList(left.path);
    state.compactList = false; applyPanes();
    $('title').focus();
    return;
  }
  if (left) await discard(left);
  try {
    const data = await call('create_note', { title, topics });
    if (!$('search-box').hidden) closeSearch();
    await refresh();
    if (!state.notes.some(n => n.path === data.path)) await refresh(); // one already under way missed it
    if ((gen !== editGen || composing.size) && !(await leaveNote())) return;
    if (seq !== selectNote.seq) return;
    showNote(data, { fresh });
    showInList(data.path);
    if (!fresh) focusBody(true);
  } catch { if (state.note?.gone) clearNote(); }
}
$('new-note').onclick = newNote;
$('create-new').onclick = newNote;

// ---- search ----

// CodeMirror maps its own selection while blurred. Native fields need their selection back.
function rememberFocus(restoreNote = false) {
  const el = document.activeElement, note = state.note;
  const sel = getSelection();
  const selection = el === editor.view.contentDOM && editor.view.state.selection;
  const range = el.isContentEditable && !selection && sel.rangeCount &&
    el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  const titleOffsets = range && el === $('title') && sel.anchorNode === el.firstChild &&
    sel.focusNode === el.firstChild && [sel.anchorOffset, sel.focusOffset];
  const input = el.selectionStart != null && [el.selectionStart, el.selectionEnd, el.selectionDirection];
  return async () => {
    // Search arrows preview other notes. On cancellation restore the original writing position.
    if (note !== state.note && $('note').contains(el)) {
      if (!restoreNote || !note || !(await selectNote(note.path))) return;
      if (selection && selection.main.to <= editor.view.state.doc.length)
        editor.view.dispatch({ selection, scrollIntoView: true });
    }
    if (!el.isConnected) return;
    if (selection) { focusBody(); return; }
    el.focus({ preventScroll: true });
    if (input) el.setSelectionRange(...input);
    if (titleOffsets && el.firstChild && Math.max(...titleOffsets) <= el.firstChild.length) {
      sel.setBaseAndExtent(el.firstChild, titleOffsets[0], el.firstChild, titleOffsets[1]);
    } else if (range && el.contains(range.commonAncestorContainer)) {
      sel.removeAllRanges(); sel.addRange(range);
    }
  };
}

let searchTimer, searchRequest, searchOrigin, searchTarget, searchSeq = 0;
function openSearch() {
  if (stickyPath) return;
  if (document.activeElement !== $('search')) searchOrigin = rememberFocus(true);
  state.peekList = true; applyPanes();
  $('search-box').hidden = false;
  $('search').focus();
  $('search').select();
  renderHeader();
}
function closeSearch(cancel = false) {
  invalidateSearch();
  state.peekList = false; applyPanes();
  $('search-box').hidden = true;
  $('search').value = '';
  state.query = '';
  state.hits = null;
  renderList();
  if (cancel) searchOrigin?.();
  searchOrigin = null;
}
$('search-toggle').onmousedown = e => e.preventDefault();
$('search-toggle').onclick = () => { if ($('search-box').hidden) openSearch(); else closeSearch(); };
function invalidateSearch() {
  searchSeq++;
  searchTarget = null;
  searchRequest = null;
  clearTimeout(searchTimer);
}
function queueSearch() {
  invalidateSearch();
  if (!composing.has($('search'))) searchTimer = setTimeout(runSearch, 60);
}
$('search').addEventListener('input', queueSearch);
$('search').addEventListener('compositionend', queueSearch);
async function runSearch(refresh = false) {
  clearTimeout(searchTimer);
  if (searchRequest) return searchRequest;
  const seq = searchSeq, query = $('search').value.trim();
  if (!refresh && query === state.query && state.hits != null) return;
  const request = query ? invoke('search', { query }).catch(() => []) : Promise.resolve(null);
  searchRequest = request;
  const hits = await request;
  if (seq !== searchSeq) return;
  searchRequest = null;
  state.query = query; state.hits = hits;
  renderList();
}
$('search').addEventListener('keydown', async e => {
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(true); return; }
  if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
  e.preventDefault();
  const seq = searchSeq;
  const current = () => seq === searchSeq && document.activeElement === $('search') && !composing.size;
  await runSearch();
  if (!current()) return;
  const step = e.key === 'Enter' ? 0 : e.key === 'ArrowDown' ? 1 : -1;
  if (await moveSelection(step, false, current) && !step && current()) focusBody();
});
$('search-kbd').textContent = mac ? '⌘K' : 'Ctrl K';

// ---- menus ----

function closeMenus(except) {
  for (const id of ['group-menu', 'display-menu', 'note-menu', 'topic-menu', 'stickies-menu', 'topic-icon-menu', 'row-menu', 'block-menu', 'stack-menu', 'sticky-menu', 'layout-options', 'picker']) {
    if (id !== except && !$(id).hidden) { $(id).hidden = true; $(id).classList.remove('by-key'); }
  }
  for (const [button, menu] of [['group', 'group-menu'], ['display', 'display-menu'], ['note-actions', 'note-menu'], ['sticky-color', 'sticky-menu']]) $(button).setAttribute('aria-expanded', String(!$(menu).hidden));
  if ($('row-menu').hidden) for (const b of $('list').querySelectorAll('.row-more[aria-expanded="true"]')) b.setAttribute('aria-expanded', 'false');
}
// What Escape goes back to: the button or row the open menu came from.
let menuFrom = null;
const backFromMenu = () => { const el = menuFrom?.(); menuFrom = null; el?.focus({ preventScroll: true }); };
function toggleMenu(button, menu) {
  const open = $(menu).hidden;
  closeMenus();
  menuFrom = () => $(button);
  $(menu).hidden = !open;
  $(button).setAttribute('aria-expanded', String(open));
  if (open) $(menu).querySelector('button')?.focus({ preventScroll: true });
}
$('group').onclick = e => { e.stopPropagation(); renderLayout(); toggleMenu('group', 'group-menu'); };
$('note-actions').onclick = e => { e.stopPropagation(); markSwatches($('note-menu'), colorOf(state.note?.path)); toggleMenu('note-actions', 'note-menu'); };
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
// Arrow keys move through a menu. Buttons side by side (styles, colors, text size) are one stop:
// left and right move among them.
document.addEventListener('keydown', e => {
  const cur = document.activeElement, menu = cur?.closest?.('.menu');
  if (!menu || ['picker', 'topic-icon-menu'].includes(menu.id) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const items = [...menu.querySelectorAll('button')].filter(b => !b.disabled && b.closest('.menu') === menu && b.getClientRects().length);
  const line = b => b.closest('.menu-row, .swatches, .layout-setting, .property-options') || b;
  const i = items.indexOf(cur), d = ['ArrowDown', 'ArrowRight'].includes(e.key) ? 1 : -1;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const beside = items[i + d];
    if (beside && line(beside) === line(cur)) beside.focus();
    return;
  }
  const lines = [...new Set(items.map(line))], at = lines.indexOf(line(cur));
  const to = lines[e.key === 'Home' ? 0 : e.key === 'End' ? lines.length - 1 : (at + d + lines.length) % lines.length];
  const inside = items.filter(b => line(b) === to);
  (inside.find(b => b.getAttribute('aria-checked') === 'true') || inside[0]).focus();
});
// WebKit doesn't count focus moved by a script as visible, so the menu says when keys are in use.
for (const type of ['keydown', 'pointermove']) document.addEventListener(type, e => {
  document.activeElement?.closest?.('.menu')?.classList.toggle('by-key', e.type === 'keydown');
}, true);

document.addEventListener('mousedown', e => {
  if (!e.target.closest('.menu, .icon[aria-haspopup], .view-btn, .more, .add-chip, .format-bar')) closeMenus();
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
    const button = e.currentTarget;
    for (const b of menu.children) b.onclick = () => {
      menu.hidden = true;
      button.focus();
      const id = b.dataset.id;
      setLayout(field === 'order' ? { order: id, orderDesc: id === 'updated' } : { group: id, groupDesc: id === 'updated' });
    };
    const r = e.currentTarget.getBoundingClientRect();
    placeFloating(menu, r.left, r.bottom + 4);
    menu.querySelector('[aria-checked="true"]')?.focus();
  };
}

// Topic actions.
async function setStickiesVisible(visible) {
  closeMenus();
  try { await invoke('set_stickies_visible', { visible }); }
  catch (err) { notice(`Couldn't ${visible ? 'show' : 'hide'} sticky notes: ${err}`, true); }
}
function openStickiesMenu(x, y) {
  closeMenus();
  const menu = $('stickies-menu');
  menu.querySelector('button').textContent = state.stickiesHidden ? 'Show sticky notes' : 'Hide sticky notes';
  placeFloating(menu, x, y);
  menuFrom = () => $('primary-nav').querySelector('[data-view="stickies"]');
  menu.querySelector('button').focus();
}
$('stickies-menu').onclick = e => { if (e.target.closest('button')) setStickiesVisible(state.stickiesHidden); };

function openTopicMenu(name, anchor) {
  closeMenus();
  const menu = $('topic-menu');
  menu.dataset.topic = name;
  const remove = menu.querySelector('[data-action="remove"]');
  remove.textContent = 'Remove topic';
  delete remove.dataset.confirm;
  const r = anchor.getBoundingClientRect();
  placeFloating(menu, r.left, r.bottom + 4);
  menuFrom = () => $('topic-nav').querySelector(`[data-topic="${CSS.escape(name)}"]`);
  menu.querySelector('button').focus();
}
$('topic-menu').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const name = $('topic-menu').dataset.topic;
  const topic = state.topics.find(t => t.name === name);
  if (b.dataset.action === 'sub') { closeMenus(); inlineTopicInput({ parent: name }); }
  if (b.dataset.action === 'rename') { closeMenus(); inlineTopicInput({ rename: name }); }
  if (b.dataset.action === 'icon') {
    const row = $('topic-nav').querySelector(`[data-topic="${CSS.escape(name)}"]`);
    closeMenus(); openTopicIconMenu(name, row?.querySelector('.nav-icon') || row || $('topic-nav'));
  }
  if (b.dataset.action === 'remove') {
    if (!b.dataset.confirm && topic?.count) {
      b.dataset.confirm = '1';
      b.textContent = `Remove from ${topic.count} ${topic.count === 1 ? 'note' : 'notes'}?`;
      return;
    }
    closeMenus();
    if (state.note && !(await leaveNote())) return;
    try {
      await call('remove_topic', { name });
      if (state.view.kind === 'topic' && under(state.view.topic, name)) setView({ kind: 'recent' });
      await refresh();
      await rereadCurrent();
    } catch {}
  }
};

// The icon picker, as TinyTasks has for lists: a grid of symbols, arrow keys move.
function openTopicIconMenu(name, anchor) {
  closeMenus();
  const menu = $('topic-icon-menu');
  menu.dataset.topic = name;
  const current = topicByName(name)?.icon;
  $('topic-icon-options').replaceChildren(...Object.keys(TOPIC_ICONS).map(icon => {
    const b = document.createElement('button');
    b.dataset.icon = icon;
    b.setAttribute('aria-label', icon === 'hash' ? 'No icon' : icon[0].toUpperCase() + icon.slice(1));
    b.setAttribute('aria-pressed', String(icon === (Object.hasOwn(TOPIC_ICONS, current) ? current : 'hash')));
    b.innerHTML = `<svg viewBox="0 0 24 24">${TOPIC_ICONS[icon]}</svg>`;
    return b;
  }));
  const r = anchor.getBoundingClientRect();
  placeFloating(menu, r.left, r.bottom + 4);
  (menu.querySelector('[aria-pressed="true"]') || menu.querySelector('button')).focus();
}
$('topic-icon-options').onclick = async e => {
  const b = e.target.closest('button[data-icon]');
  if (!b) return;
  const name = $('topic-icon-menu').dataset.topic;
  closeMenus();
  try {
    state.topics = await call('set_topic_icon', { name, icon: b.dataset.icon === 'hash' ? null : b.dataset.icon });
    renderSidebar(); renderList(); renderHeader();
  } catch {}
  $('topic-nav').querySelector(`[data-topic="${CSS.escape(name)}"]`)?.focus();
};
$('topic-icon-menu').onkeydown = e => {
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    const name = $('topic-icon-menu').dataset.topic;
    closeMenus();
    $('topic-nav').querySelector(`[data-topic="${CSS.escape(name)}"]`)?.focus();
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  const options = [...$('topic-icon-options').querySelectorAll('button')];
  const i = options.indexOf(document.activeElement);
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[e.key];
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : i < 0 ? 0 : Math.max(0, Math.min(options.length - 1, i + step));
  options[next]?.focus();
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
    if (parent) { state.openTopics.add(parent.toLowerCase()); store.set('openTopics', [...state.openTopics]); renderSidebarNow(); }
    const row = parent && $('topic-nav').querySelector(`[data-topic="${CSS.escape(parent)}"]`);
    if (row) {
      // A subtopic is typed where it will be: under its parent, one step in.
      input = document.createElement('input');
      input.className = 'rename-input';
      input.maxLength = 160;
      input.setAttribute('aria-label', 'New subtopic name');
      const step = parseFloat(row.style.paddingLeft) + 16;
      input.style.cssText = `margin-left: ${step}px; width: calc(100% - ${step}px)`;
      row.after(input);
    } else {
      $('new-topic').hidden = false;
      input = $('new-topic-name');
      input.value = '';
    }
    input.placeholder = parent ? `Subtopic of ${topicLabel(parent)}` : 'Topic name';
  }
  input.focus();
  input.select();
  let done = false;
  const finish = async ok => {
    if (done) return;
    done = true;
    input.dataset.done = '1';
    const value = input.value.trim();
    if (!rename) { $('new-topic').hidden = true; }
    if (ok && value) {
      try {
        if (rename) {
          const base = rename.includes('/') ? rename.slice(0, rename.lastIndexOf('/') + 1) : '';
          const newName = base + value;
          if (state.note && !(await leaveNote())) return;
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
  input.onblur = async () => {
    while (composing.has(input)) await compositionDone;
    if (document.activeElement !== input) finish(true);
  };
}
$('add-topic').onclick = () => inlineTopicInput({});
$('new-topic').onsubmit = e => e.preventDefault();

// Row actions.
function openRowMenu(path, x, y, button) {
  closeMenus();
  for (const b of $('list').querySelectorAll('.row-more[aria-expanded="true"]')) b.setAttribute('aria-expanded', 'false');
  button?.setAttribute('aria-expanded', 'true');
  const note = state.notes.find(n => n.path === path);
  const menu = $('row-menu');
  menu.dataset.path = path;
  menu.querySelector('[data-action="star"]').textContent = note?.starred ? 'Unstar' : 'Star';
  menu.hidden = false;
  placeFloating(menu, button ? x - menu.offsetWidth : x, y); // from the ⋯, the menu's right edge lines up with it
  menuFrom = () => rowOf(path);
  menu.querySelector('button').focus({ preventScroll: true }); // or arrow keys would move the list behind it
}
$('row-menu').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  const path = $('row-menu').dataset.path;
  const note = state.notes.find(n => n.path === path);
  closeMenus();
  if (!e.detail) backFromMenu(); // picked with the keyboard: stay on the row
  if (b.dataset.action === 'sticky') call('open_sticky', { path }).catch(() => {});
  if (b.dataset.action === 'star') toggleStar(path, !note?.starred);
  if (b.dataset.action === 'trash') trash(path);
  if (b.dataset.action === 'reveal') call('reveal_note', { path }).catch(() => {});
  if (b.dataset.action === 'open-file') call('open_note_file', { path }).catch(() => {});
  if (b.dataset.action === 'copy-note') copyNote(path);
  if (b.dataset.action === 'copy-path') call('note_file_path', { path }).then(p => navigator.clipboard.writeText(p)).catch(() => {});
};

// A small search-as-you-type picker (topics, notes to link, a URL).
function openPicker({ anchor, placeholder, items, onPick, value = '' }) {
  const restore = rememberFocus();
  closeMenus('picker');
  const picker = $('picker'), input = $('picker-input'), list = $('picker-list');
  input.value = value;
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
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const choose = it => { if (!it) return; picker.hidden = true; onPick(it); };
  input.oninput = () => { index = 0; draw(); };
  input.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); index = Math.max(0, Math.min(current.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); choose(current[index]); }
    if (e.key === 'Escape') { e.preventDefault(); picker.hidden = true; restore(); }
  };
  input.onblur = () => setTimeout(() => { if (!picker.contains(document.activeElement)) picker.hidden = true; }, 120);
  draw();
  const r = anchor.getBoundingClientRect();
  placeFloating(picker, r.left, r.bottom + 6);
  input.focus();
  input.select();
}

function noteItems(q) {
  const ql = folded(q.trim());
  return state.notes.filter(n => n.path !== state.note?.path && (!ql || folded(n.title).includes(ql)))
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
  // The edits were saved (or the user chose to lose them) before the folder changed.
  editor.load('', '');
  clearNote();
  places.clear();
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
  // Asked once for a folder. Organize topics in the menu brings it back.
  const asked = store.get('organizeAsked', []);
  const needOrganize = !needFolder && lib.organize == null && lib.noteCount > 0 && state.topics.length === 0 && !asked.includes(lib.root);
  if (needOrganize) store.set('organizeAsked', [...asked, lib.root].slice(-20));
  if (force || needFolder || needOrganize) call('open_welcome').catch(() => {});
}
$('open-welcome').onclick = () => call('open_welcome').catch(() => {});

// ---- keeping up with the folder ----

let refreshing = null;
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try { await loadAll(); } catch (err) { notice(String(err)); }
    while (pressed) await pressed;
    if (!stickyPath) { showFolderState(); renderSidebar(); renderList(); }
    renderHeader();
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// Every save anywhere says which notes changed. A sticky note only cares about its own note, and
// bursts (typing pauses in several windows, an agent writing many notes) are taken in together.
let changedPaths = new Set(), changedAll = false, changedTimer = null;
function libraryChanged(payload) {
  const paths = payload?.paths;
  // The open note was retitled in another window and its file renamed: follow it.
  const [from, to] = payload?.renamed || [];
  if (places.has(from)) { places.set(to, places.get(from)); places.delete(from); }
  if (from && to && from !== to && state.note?.path === from) {
    state.note.path = to;
    if (state.selected === from) state.selected = to;
    if (stickyPath) history.replaceState(null, '', '?note=' + encodeURIComponent(to));
  }
  if (!Array.isArray(paths)) { changedAll = true; TinyImages.clear(); }
  else for (const p of paths) changedPaths.add(p);
  clearTimeout(changedTimer);
  changedTimer = setTimeout(() => {
    const all = changedAll, mine = !!state.note && (all || changedPaths.has(state.note.path));
    changedPaths = new Set(); changedAll = false;
    if (stickyPath && !mine) return;
    onLibraryChanged(mine).then(applyStickyColor);
  }, 150);
}

/** `mine`: the open note may have changed, so it's read again and any newer text taken in,
 * whichever window or app saved it, even while this window has the caret in it. */
async function onLibraryChanged(mine) {
  await refresh();
  const note = state.note;
  if (!note || note.gone) return;
  const summary = state.notes.find(n => n.path === note.path);
  if (!summary) {
    if (!state.lib?.chosen) return;
    // Text that isn't saved yet is kept: the next save writes the note back.
    // A sync client can take a file away for a moment: the note stays as it is.
    if (composing.size || note.titleDirty || unsaved(note)) return;
    notice('This note was moved or deleted outside TinyNotes.');
    clearNote();
    return;
  }
  if (mine || summary.modified !== note.modified) {
    await state.saving;
    if (state.note === note) await rereadCurrent();
  }
}
listen('notes-changed', e => libraryChanged(e.payload));
// A sticky note opened, closed or joined a stack, or they were hidden or shown: update Stickies.
if (!stickyPath) listen('stickies-changed', async () => {
  state.stickies = new Set(await invoke('open_sticky_notes').catch(() => []));
  state.stickiesHidden = await invoke('stickies_hidden').catch(() => false);
  while (pressed) await pressed;
  renderSidebar(); if (state.view.kind === 'stickies') renderList();
});
listen('new-note', () => { if (!composing.size) newNote(); });
// Quitting, closing this window, stacking it or switching folders: save everything, then say so.
listen('flush-request', async e => {
  let ok = false;
  try { ok = await flushAll(); } catch {}
  const left = ok && !stickyPath && emptyNote();
  if (left && await discard(left)) { clearNote(); refresh(); }
  invoke('flush_done', { id: e.payload, ok }).catch(() => {});
});
window.addEventListener('blur', () => editor.flush());
// Coming back to a window: check its note against the file, in case a change wasn't announced
// (a sync client that kept the size and modified time).
window.addEventListener('focus', () => { if (state.note && !state.note.conflict) rereadCurrent(); });
window.addEventListener('beforeunload', () => editor.flush());

// ---- keyboard ----

onShortcut(e => {
  const mod = !e.altKey && (e.metaKey || e.ctrlKey);
  const key = e.key.toLowerCase();
  if (document.body.classList.contains('no-folder') && mod && (key === 'k' || key === 'n')) { e.preventDefault(); return; }
  if (mod && key === 'k' && !($('editor').contains(document.activeElement) && !getSelection().isCollapsed)) { e.preventDefault(); openSearch(); }
  else if (mod && key === 'n' && !e.shiftKey && stickyPath) { e.preventDefault(); newSticky(); }
  else if (mod && key === 'n' && !e.shiftKey && !stickyPath) { e.preventDefault(); runMenu('new-note'); }
  else if (!e.shiftKey && !e.altKey && (mac ? e.metaKey : e.ctrlKey) && key === 'f') { e.preventDefault(); openFind(); }
  else if (mod && key === ',') { e.preventDefault(); runMenu('settings'); }
  else if (mod && key === 'w' && stickyPath) { e.preventDefault(); closeSticky(); }
  else if (mod && e.shiftKey && key === 'm' && state.note) { e.preventDefault(); setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]); }
  else if (e.key === 'Escape') { const open = document.activeElement?.closest?.('.menu'); closeMenus(); if (open) backFromMenu(); }
});

// ---- sticky note colors ----
// Like Windows Sticky Notes: a row of colors in a sticky note's ⋯, and under Style in a note's
// menu (not the list's right-click menu, which stays short). The color is the note's own `color` property, so it travels with the note; the main
// window shows notes the same whatever their color.
const COLORS = [['', 'Theme color'], ['yellow', 'Yellow'], ['green', 'Green'], ['pink', 'Pink'], ['purple', 'Purple'], ['blue', 'Blue'], ['gray', 'Gray']];
for (const box of document.querySelectorAll('.swatches')) {
  box.innerHTML = COLORS.map(([id, name]) => `<button class="swatch" role="menuitemradio" aria-checked="false" data-color="${id}" aria-label="${name}" style="--sw: var(${id ? `--sticky-${id}` : '--theme-note-surface'})"></button>`).join('');
  box.onclick = e => {
    const b = e.target.closest('.swatch');
    if (!b) return;
    const path = state.note?.path;
    closeMenus();
    setColor(path, b.dataset.color);
  };
}
function colorOf(path) {
  const summary = state.notes?.find(n => n.path === path);
  return (summary ? summary.color : state.note?.path === path ? state.note.color : '') || '';
}
function markSwatches(menu, color) {
  for (const b of menu.querySelectorAll('.swatch')) b.setAttribute('aria-checked', String(b.dataset.color === (color || '')));
}
async function setColor(path, color) {
  if (!path || colorOf(path) === color) return;
  try {
    await call('set_color', { path, color: color || null, library: state.note?.path === path ? state.note.library : state.lib?.root });
    if (state.note?.path === path) await rereadCurrent();
    await refresh();
  } catch {}
  applyStickyColor();
}
/** A note's own sticky color as a CSS value, for its strip and preview in a stack. */
function noteTone(path) {
  const color = colorOf(path);
  return color ? `var(--sticky-${color})` : 'var(--theme-note-bg)';
}
function applyStickyColor() {
  if (!stickyPath) return;
  if (state.stack?.length) renderStack();
  const color = colorOf(state.note?.path);
  if (color) document.body.dataset.color = color; else delete document.body.dataset.color;
}

// ---- sticky note ----

if (stickyPath) {
  $('note-handle').hidden = false;
  $('note-handle').addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button') || atCorner(e)) return;
    // A press and drag moves it, and letting go over another sticky note stacks them.
    dragWindow(e);
  });
  // A double-click collapses the note to its title strip.
  $('note-handle').addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleCollapsed(); });
  $('close-note').onclick = () => closeSticky();
  $('new-sticky').onclick = newSticky;
  $('copy-sticky').onclick = () => copyNote();
  $('sticky-color').onclick = e => {
    e.stopPropagation();
    const menu = $('sticky-menu');
    if (!menu.hidden) { closeMenus(); return; }
    closeMenus();
    markSwatches(menu, colorOf(state.note?.path));
    const r = $('sticky-color').getBoundingClientRect();
    menu.hidden = false;
    placeFloating(menu, r.right - menu.offsetWidth, r.bottom + 2);
    $('sticky-color').setAttribute('aria-expanded', 'true');
    menu.querySelector('[aria-checked="true"]')?.focus();
  };
  // Double-click the bottom-right corner: back to the default sticky note size.
  $('size-reset').hidden = false;
  const resetSize = () => {
    if (document.body.classList.contains('collapsed')) return;
    const extra = state.stack.length * TAB;
    invoke('collapse_note', { collapsed: false, height: 360 + extra, min: 180 + extra, width: 340 }).catch(() => {});
  };
  // Double-click any corner (the corners of the page, where resizing starts).
  addEventListener('dblclick', e => {
    if (!atCorner(e)) return;
    e.preventDefault(); e.stopPropagation();
    resetSize();
  }, true);
  // On Windows the corner you grab is outside the page, so the app passes its double-click on.
  listen('size-reset', e => { if (e.payload === myLabel) resetSize(); });
  // Right-click a strip (the front note's or one behind) to unstack that note, copy the stack, or
  // unstack all of it.
  for (const el of [$('note-handle'), $('stack-tabs')]) el.addEventListener('contextmenu', e => {
    if (!state.stack.length) return;
    e.preventDefault();
    closeMenus();
    $('stack-menu').dataset.path = e.target.closest('.stack-tab')?.dataset.path || state.note?.path || '';
    $('stack-menu').hidden = false;
    placeFloating($('stack-menu'), e.clientX, e.clientY);
  });
  $('stack-menu').onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    $('stack-menu').hidden = true;
    if (b.dataset.action === 'unstack') unstackNote($('stack-menu').dataset.path);
    if (b.dataset.action === 'copy-stack') copyStack();
    if (b.dataset.action === 'unstack-all') unstackAll();
  };
  listen('stack-hover', e => document.body.classList.toggle('stack-target', !!e.payload && e.payload === myLabel));
  listen('stack-changed', e => { if (e.payload === myLabel) loadStack(true); });
}

/** Whether a pointer event is on one of the window's corners (within 10px of both edges). */
function atCorner(e) {
  const n = 10;
  return (e.clientX <= n || e.clientX >= innerWidth - n) && (e.clientY <= n || e.clientY >= innerHeight - n);
}

/** Moves the sticky window with the pointer (our own drag, so dropping on another note can stack). */
function dragWindow(e) {
  const el = e.currentTarget, x0 = e.screenX, y0 = e.screenY;
  el.setPointerCapture(e.pointerId);
  let frame = 0, last = null, started = invoke('drag_start').catch(() => {});
  const move = ev => {
    last = { dx: ev.screenX - x0, dy: ev.screenY - y0 };
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; const d = last; started.then(() => invoke('drag_to', d)).catch(() => {}); });
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    cancelAnimationFrame(frame);
    const d = last;
    started.then(() => d && invoke('drag_to', d)).then(() => invoke('drag_end')).catch(() => {});
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/** X or Cmd+W on a sticky note: it closes once its text is saved. */
async function closeSticky() {
  if (!(await leaveNote())) return;
  const left = emptyNote();
  if (left) await discard(left);
  invoke('close_note').catch(() => {});
}

// ---- stacks ----
// Several notes in one sticky window. The notes behind the front one show as title strips above
// it, furthest first. Click a strip to bring that note forward; drag it out of the window to
// take it out of the stack.
const TAB = 30;
state.stack = [];
const titleOf = path => state.notes.find(n => n.path === path)?.title || path.split('/').pop().replace(/\.md$/, '');

async function loadStack(changed) {
  if (!stickyPath) return;
  let s = null;
  try { s = await invoke('stack_state'); } catch {}
  const before = state.stack.length;
  state.stack = s?.behind || [];
  if (changed && s?.front && s.front !== state.note?.path) { await selectNote(s.front); }
  renderStack();
  // A restored stack's window already has room for its strips; it only needs its minimum size.
  if (!changed) { if (state.stack.length && !startCollapsed) fitStack(state.stack.length); }
  else if (state.stack.length !== before) fitStack(before);
}

function renderStack() {
  const box = $('stack-tabs');
  box.replaceChildren(...state.stack.map((path, i) => {
    const b = document.createElement('button');
    b.className = 'stack-tab';
    b.dataset.path = path;
    b.textContent = titleOf(path);
    b.style.zIndex = String(i + 1);
    b.style.setProperty('--tab-bg', noteTone(path)); // each note keeps its own color in a stack
    b.addEventListener('pointerdown', tabDown);
    b.addEventListener('mouseenter', () => previewSoon(path));
    b.addEventListener('mouseleave', endPreview);
    return b;
  }));
  box.hidden = !state.stack.length;
  document.body.classList.toggle('stacked', !!state.stack.length);
  document.body.style.setProperty('--stack-h', state.stack.length * TAB + 'px');
}

/** The window grows or shrinks by one strip per note added to or taken from the stack. */
function fitStack(before) {
  const delta = (state.stack.length - before) * TAB, extra = state.stack.length * TAB;
  if (document.body.classList.contains('collapsed')) {
    openHeight = (openHeight || 360) + delta;
    invoke('collapse_note', { collapsed: true, height: STRIP + extra, openHeight }).catch(() => {});
  } else {
    invoke('collapse_note', { collapsed: false, height: window.innerHeight + delta, min: 180 + extra }).catch(() => {});
  }
}

/** A strip: a click brings that note forward; a drag moves the whole stack, like the front strip. */
function tabDown(e) {
  // A corner is for double-clicking back to the default size, not for picking a note.
  if (e.button !== 0 || atCorner(e)) return;
  const tab = e.currentTarget, path = tab.dataset.path, x0 = e.screenX, y0 = e.screenY;
  let moved = false;
  const move = ev => { if (!moved && Math.hypot(ev.screenX - x0, ev.screenY - y0) > 4) { moved = true; endPreview(); } };
  tab.addEventListener('pointermove', move);
  tab.addEventListener('pointerup', () => { tab.removeEventListener('pointermove', move); if (!moved) bringForward(path); }, { once: true });
  dragWindow(e);
}

async function bringForward(path) {
  endPreview();
  if (!(await leaveNote())) return;
  try { await invoke('stack_front', { path }); } catch { return; }
  await loadStack(true);
  replay($('note'), 'stack-swap');
}

// Resting on a title for a moment shows that note's text in place of the front note's.
let previewTimer = 0, previewFor = '';
function previewSoon(path) {
  clearTimeout(previewTimer);
  if (document.body.classList.contains('collapsed')) return;
  previewTimer = setTimeout(() => showPreview(path), 1000);
}
async function showPreview(path) {
  previewFor = path;
  let data;
  try { data = await invoke('read_note', { path }); } catch { return; }
  if (previewFor !== path) return;
  const p = $('stack-preview');
  p.style.setProperty('--tab-bg', noteTone(path));
  p.querySelector('h2').textContent = data.title;
  p.querySelector('.preview-body').innerHTML = TinyClipboard.htmlNow(TinyClipboard.stripTitle(splitRaw(data.raw).body, data.title));
  p.hidden = false;
  requestAnimationFrame(() => p.classList.add('show'));
}
function endPreview() {
  clearTimeout(previewTimer);
  previewFor = '';
  const p = $('stack-preview');
  p.classList.remove('show');
  setTimeout(() => { if (!previewFor) p.hidden = true; }, 180);
}

async function unstackNote(path, x, y) {
  try { await invoke('unstack', { path, title: titleOf(path), x: x ?? null, y: y ?? null }); } catch {}
  await loadStack(true);
}

async function unstackAll() {
  for (const path of [...state.stack]) {
    try { await invoke('unstack', { path, title: titleOf(path), x: null, y: null }); } catch {}
  }
  await loadStack(true);
}

/** Every note in the stack, as it shows top to bottom, each under its title. */
async function copyStack() {
  try {
    const notes = [];
    for (const p of [...state.stack, state.note?.path].filter(Boolean)) notes.push(await noteForCopy(p));
    await invoke('copy_rich', { html: notes.map(n => n.html).join(''), text: notes.map(n => n.text).join('\n') });
    copied('Stack copied.');
  } catch (err) { notice(`Couldn’t copy the stack: ${err}`); }
}
// A sticky note that was rolled up when the app quit comes back rolled up.
const startCollapsed = new URLSearchParams(location.search).has('collapsed');

/** The + on a sticky note: a new note in the same topics, as a sticky note beside this one. */
async function newSticky() {
  await flushAll();
  try { await call('new_sticky', { topics: state.note?.ownTopics || [] }); } catch {}
}

// Collapsing keeps only the strip at the top, with the note's title in it, like a rolled-up
// window; opening it again brings back the height it had.
const STRIP = 28;
let openHeight = 0;
function toggleCollapsed(force) {
  const collapse = force ?? !document.body.classList.contains('collapsed');
  if (collapse === document.body.classList.contains('collapsed')) return;
  if (collapse) { editor.flush(); openHeight = window.innerHeight; }
  $('handle-title').textContent = state.note?.title || '';
  document.body.classList.toggle('collapsed', collapse);
  const extra = state.stack.length * TAB;
  invoke('collapse_note', collapse ? { collapsed: true, height: STRIP + extra, openHeight }
    : { collapsed: false, height: openHeight || 360 + extra, min: 180 + extra }).catch(() => {});
}

// ---- copy as rich text ----
// Copy Note puts the whole note (title and text) on the clipboard as formatted text for OneNote,
// Word or mail, with the Markdown beside it for plain-text places. Copy All Sticky Notes does the
// same for every open sticky note, one after another.

async function noteForCopy(path) {
  if (path === state.note?.path) await flushAll();
  const data = await invoke('read_note', { path });
  const { body } = splitRaw(data.raw);
  const image = ref => invoke('image_data', { note: path, target: ref });
  return { html: await TinyClipboard.noteHtml(data.title, body, { image }), text: TinyClipboard.noteText(data.title, body) };
}

async function copyNote(path = state.note?.path) {
  if (!path) return;
  try {
    const { html, text } = await noteForCopy(path);
    await invoke('copy_rich', { html, text });
    copied('Note copied. Paste it into OneNote, Word or an email.');
  } catch (err) { notice(`Couldn’t copy the note: ${err}`); }
}

async function copyAllStickies() {
  try {
    const paths = await invoke('sticky_paths');
    if (!paths.length) { notice('No sticky notes are open.'); return; }
    const notes = [];
    for (const p of paths) { try { notes.push(await noteForCopy(p)); } catch {} }
    await invoke('copy_rich', { html: notes.map(n => n.html).join(''), text: notes.map(n => n.text).join('\n') });
    notice(notes.length === 1 ? '1 sticky note copied.' : `${notes.length} sticky notes copied, each under its title.`);
  } catch (err) { notice(`Couldn’t copy the sticky notes: ${err}`); }
}

function copied(text) {
  if (!stickyPath) { notice(text); return; }
  // Copy is in the sticky note's ⋯: it says Copied for a moment, then the menu closes.
  const b = $('copy-sticky'), label = b.querySelector('span');
  if ($('sticky-menu').hidden) return;
  b.classList.add('done');
  label.textContent = 'Copied';
  clearTimeout(copied.timer);
  copied.timer = setTimeout(() => { $('sticky-menu').hidden = true; $('sticky-color').setAttribute('aria-expanded', 'false'); b.classList.remove('done'); label.textContent = 'Copy note'; }, 700);
}

// A selection with images from the notes folder: copy again once the images are read.
$('editor').addEventListener('tiny-rich-copy', async e => {
  const md = e.detail, path = state.note?.path;
  if (!path) return;
  try {
    const html = await TinyClipboard.html(md, { image: ref => invoke('image_data', { note: path, target: ref }) });
    await invoke('copy_rich', { html: html + '<!--TinyNotes-->', text: md });
  } catch {}
});

// Copy Note from the menu acts on the window in front.
const myLabel = window.__TAURI__.webviewWindow?.getCurrentWebviewWindow?.().label || (stickyPath ? '' : 'main');
let lastCopyNote = 0;
function copyNoteOnce() {
  if (Date.now() - lastCopyNote < 250) return;
  lastCopyNote = Date.now();
  copyNote();
}
listen('copy-note', e => { if (!composing.size && String(e.payload) === myLabel) copyNoteOnce(); });
onShortcut(e => {
  if ((mac ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') { e.preventDefault(); copyNoteOnce(); }
});

// ---- start ----

(async () => {
  await refresh();
  if (stickyPath) {
    await selectNote(stickyPath, { fresh: new URLSearchParams(location.search).has('fresh') });
    await loadStack(false);
    if (startCollapsed) toggleCollapsed(true);
    // Reloading shows the note as it is now, not as a new note.
    history.replaceState(null, '', '?note=' + encodeURIComponent(stickyPath));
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
}
// Showing or hiding a pane: the panes beside it glide over (ui/motion.js).
const movePanes = () => motion.sidebar($('sidebar'), [$('list-pane'), $('note-pane'), $('title-label')], applyPanes, { band: document.querySelector('header .head-side'), widths: [document.querySelector('header .head-left')] });
function stepPanes() {
  const listShown = !document.body.classList.contains('no-list');
  if (compactMQ.matches) {
    if (!listShown) state.compactList = true; else state.drawer = !state.drawer;
    movePanes(); syncMenu(); return;
  }
  if (!sideRoom.matches) {
    if (listShown) state.drawer = !state.drawer; else state.panes = 2;
    store.set('panes', state.panes); movePanes(); syncMenu(); return;
  }
  state.panes = state.panes === 3 ? 2 : state.panes === 2 ? 1 : 3;
  store.set('panes', state.panes);
  closeMenus(); movePanes(); syncMenu();
}
$('panes-toggle').onclick = stepPanes;
onShortcut(e => {
  if ((mac ? e.metaKey : e.ctrlKey) && !e.altKey && e.key === '\\' && !stickyPath) { e.preventDefault(); stepPanes(); }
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
  // Images on the web load only when asked: fetching one tells its server the note was opened.
  const allowed = new Set();
  async function fill(img) {
    const note = state.note?.path;
    if (!note || img.dataset.loading) return;
    const ref = img.dataset.ref || '';
    if (/^https?:\/\//i.test(ref)) {
      if (allowed.has(ref)) img.src = ref;
      else remote(img, ref);
      return;
    }
    img.dataset.loading = '1';
    const key = `${note}\n${img.dataset.ref}`;
    try {
      if (!cache.has(key)) cache.set(key, invoke('resolve_image', { note, target: img.dataset.ref }));
      const p = await cache.get(key);
      if (p) img.src = toSrc(p);
      else missing(img);
    } catch { missing(img); }
  }
  function remote(img, ref) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'note-img-remote';
    let host = ref;
    try { host = new URL(ref).host; } catch {}
    b.textContent = `Load image from ${host}`;
    b.contentEditable = 'false';
    b.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      allowed.add(ref);
      const real = img.cloneNode(false);
      delete real.dataset.loading;
      real.src = ref;
      b.replaceWith(real);
    });
    img.replaceWith(b);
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
    const current = state.note, note = current?.path;
    if (!note || !files.length) return;
    for (const f of files) {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', ' ');
      const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${stamp}.${ext}`;
      try {
        const link = await invoke('save_image', { note, name, data: await b64(f), library: current.library });
        while (composing.size) await compositionDone;
        // The link goes only into the note the image was saved beside.
        if (state.note !== current) { notice(`The image was saved beside “${current.title}”, which is no longer open.`); return; }
        editor.cmd('image', link);
      }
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
      props: !!state.showProps, wide: !!state.wide, mode: state.mode, group: state.layout.group, order: state.layout.order, size: state.textSize || 'default',
    }).catch(() => {});
  }, 50);
}
function toggleSidebar() {
  if (sideRoom.matches && !compactMQ.matches) { state.panes = state.panes === 3 ? 2 : 3; store.set('panes', state.panes); }
  else state.drawer = !state.drawer;
  movePanes(); syncMenu();
}
// A key can reach both the native menu and the page; act on it once.
var lastMenu = { id: "", at: 0 };
function runMenu(id) {
  if (composing.size) return;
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
    case 'stickies-copy': if (!stickyPath) copyAllStickies(); break;
    case 'find': if (ready) openSearch(); break;
    case 'record': if (!stickyPath) TinyRecorder.toggle(); break;
    case 'record-here': if (!stickyPath) TinyRecorder.here(); break;
    case 'insert-table': if (state.note && !state.rawMode) editor.cmd('table'); break;
    case 'find-note': openFind(); break;
    case 'commands': if (!stickyPath) openCommands(); break;
    case 'toggle-sidebar': toggleSidebar(); break;
    case 'toggle-props': $('props-toggle').click(); break;
    case 'toggle-wide': setWide(!state.wide); break;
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
onShortcut(e => {
  if (!(mac ? e.metaKey : e.ctrlKey) || e.altKey || stickyPath) return;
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
    $('win-max').setAttribute('aria-label', on ? 'Restore' : 'Maximize');
  };
  win?.onResized?.(syncMax); syncMax();
  // Shortcuts the menu shows; without a menu bar nothing else catches them.
  onShortcut(e => {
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
    if (id === 'quit') invoke('quit_app'); else runMenu(id);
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
  if (e.clientY < box.top) { editor.focusStart(); return; }
  const x = Math.min(Math.max(e.clientX, box.left + 1), box.right - 1);
  const pos = view.posAtCoords({ x, y: e.clientY }, false);
  view.focus();
  view.dispatch({ selection: { anchor: pos ?? view.state.doc.length }, userEvent: 'select.pointer' });
});

// Once the note scrolls under the header strip, Star and ⋯ get a small island behind them. Once the
// title itself has scrolled out of sight, it fades into the header as one line.
const markScrolled = () => {
  const pane = $('note-pane'), title = $('title');
  document.body.classList.toggle('note-scrolled', pane.scrollTop > 2);
  const header = document.querySelector('header');
  const up = pane.scrollTop > 0 && !$('note').hidden && !document.body.classList.contains('sticky-note') &&
    title.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom;
  if (up) $('scroll-title').textContent = title.textContent.trim() || 'Untitled';
  document.body.classList.toggle('note-title-up', up);
};
$('note-pane').addEventListener('scroll', markScrolled, { passive: true });
$('title').addEventListener('input', markScrolled);

// ---- touches borrowed from Obsidian: create from search, find in note, counts, all commands ----

function newNoteTitled(title) { return createNote(title.trim(), false); }

// Backlinks, words and characters, quiet in the bottom corner.
var statusTimer;
function scheduleStatus(delay = 0) {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(renderStatus, delay);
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
/** Code style's text box, found in the same way as the editor: `drawRaw` marks the matches behind it. */
const rawFind = {
  q: '', matchCase: false, ranges: [], index: 0,
  setFind(q, { matchCase = false, reveal, from } = {}) {
    const same = q === this.q && matchCase === this.matchCase;
    const at = from ?? (same ? this.ranges[this.index]?.[0] : null) ?? $('raw').selectionStart;
    const ranges = Engine.matches($('raw').value, q, matchCase), index = Math.max(0, ranges.findIndex(r => r[0] >= at));
    Object.assign(this, { q, matchCase, ranges, index });
    drawRaw(reveal);
    return { count: ranges.length, index };
  },
  stepFind(d) {
    if (!this.ranges.length) return { count: 0, index: 0 };
    this.index = (this.index + d + this.ranges.length) % this.ranges.length;
    drawRaw(true);
    return { count: this.ranges.length, index: this.index };
  },
  replaceFind(text, all) {
    const raw = $('raw'), hit = this.ranges[this.index];
    if (!hit || raw.readOnly || composing.size) return { count: this.ranges.length, index: this.index };
    let [from, to] = hit, insert = text;
    if (all) {
      from = this.ranges[0][0]; to = this.ranges.at(-1)[1];
      insert = this.ranges.map(([a], i) => (i ? raw.value.slice(this.ranges[i - 1][1], a) : '') + text).join('');
    }
    // As if typed, so Undo takes it back.
    const back = document.activeElement;
    raw.focus({ preventScroll: true });
    raw.setSelectionRange(from, to);
    document.execCommand(insert ? 'insertText' : 'delete', false, insert);
    back?.focus({ preventScroll: true });
    return this.setFind(this.q, { matchCase: this.matchCase, from: from + insert.length, reveal: true });
  },
  clearFind() { Object.assign(this, { q: '', ranges: [], index: 0 }); drawRaw(); },
};
function drawRaw(reveal) {
  const text = $('raw').value, { ranges, index } = rawFind, box = $('raw-marks');
  let html = '', at = 0;
  // Every match counts; only those near the current one are marked.
  const lo = Math.max(0, index - 1000);
  for (const [i, [a, b]] of ranges.slice(lo, lo + 2000).entries()) {
    if (a < at || b > text.length) continue;
    html += `${esc(text.slice(at, a))}<mark class="cm-find${i + lo === index ? ' cm-find-current' : ''}">${esc(text.slice(a, b))}</mark>`;
    at = b;
  }
  box.innerHTML = html + esc(text.slice(at)) + '\u200b'; // keeps a last empty line its height
  if (reveal) box.querySelector('.cm-find-current')?.scrollIntoView({ block: 'center' });
}
const finder = () => state.rawMode ? rawFind : editor;
function openFind() {
  if (!state.note || document.body.classList.contains('collapsed')) return;
  closeMenus();
  const bar = $('find-bar');
  bar.hidden = false;
  const r = editor.view.state.selection.main, raw = $('raw');
  const sel = state.rawMode ? raw.value.slice(raw.selectionStart, raw.selectionEnd) : r.empty ? '' : editor.view.state.doc.sliceString(r.from, r.to);
  if (sel && !sel.includes('\n')) $('find-input').value = sel;
  $('find-input').focus();
  $('find-input').select();
  runFind(true);
}
function runFind(reveal) {
  if ($('find-bar').hidden || composing.has($('find-input'))) return;
  showFindCount(finder().setFind($('find-input').value, { ...findOpts, reveal }));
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
  const at = state.rawMode && rawFind.ranges[rawFind.index];
  finder().clearFind();
  if (refocus) focusBody();
  if (refocus && at) $('raw').setSelectionRange(...at);
}
$('find-note').onclick = () => openFind();
listen('find-note', e => { if (String(e.payload) === myLabel) openFind(); });
$('find-bar').onsubmit = e => e.preventDefault();
$('find-input').addEventListener('input', () => runFind(true));
$('find-input').addEventListener('compositionend', () => runFind(true));
$('find-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); showFindCount(finder().stepFind(e.shiftKey ? -1 : 1)); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(true); }
});
$('replace-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); showFindCount(finder().replaceFind($('replace-input').value, false)); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(true); }
});
$('find-next').onclick = () => showFindCount(finder().stepFind(1));
$('find-prev').onclick = () => showFindCount(finder().stepFind(-1));
$('find-case').onclick = () => {
  findOpts.matchCase = !findOpts.matchCase;
  $('find-case').setAttribute('aria-pressed', String(findOpts.matchCase));
  runFind(true);
};
$('replace-one').onclick = () => showFindCount(finder().replaceFind($('replace-input').value, false));
$('replace-all').onclick = () => showFindCount(finder().replaceFind($('replace-input').value, true));
$('find-close').onclick = () => closeFind(true);

// Every command in one searchable list, opened from the menu.
function commandList() {
  const ready = !!state.lib?.chosen && !state.lib.missing;
  const note = !!state.note;
  const all = [
    ['new-note', 'New note', ready],
    ['new-topic', 'New topic', ready],
    ['find', 'Search notes', ready],
    ['find-note', 'Find in note', note],
    ['sticky', 'Open as sticky note', note],
    ['record', TinyRecorder.live ? 'Stop recording' : 'Record in this note', TinyRecorder.live || (note && !state.note.readOnly)],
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
let commandOrigin;
function openCommands() {
  commandOrigin = rememberFocus();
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
  commandOrigin?.(); // back to where the caret was, unless the command goes somewhere itself
  runMenu(c.id);
}
$('commands-input').addEventListener('input', () => { commandIndex = 0; drawCommands(); });
$('commands-input').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); commandIndex = Math.max(0, Math.min(commandItems.length - 1, commandIndex + (e.key === 'ArrowDown' ? 1 : -1))); drawCommands(); }
  if (e.key === 'Enter') { e.preventDefault(); runCommand(commandItems[commandIndex]); }
  if (e.key === 'Escape') { e.preventDefault(); closeCommands(); commandOrigin?.(); }
});
$('commands').addEventListener('mousedown', e => { if (e.target === $('commands')) { e.preventDefault(); closeCommands(); commandOrigin?.(); } });

if (!stickyPath) starCard.start({ name: 'TinyNotes', notice: text => notice(text, true), ready: () => !document.body.classList.contains('no-folder') });
