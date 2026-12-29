// A mocked Tauri backend for browser tests and documentation screenshots.
// Pass { files: { path: { ago: ms, raw } }, topics: [] } for custom sample notes.
function installMock(sample) {
  /** Like merge.rs: line by line, and any two changes that touch the same or neighboring lines
   * are a clash (null). */
  function mockMerge(base, mine, theirs) {
    if (mine === base || theirs === mine) return theirs;
    if (theirs === base) return mine;
    const split = s => s.match(/[^\n]*\n|[^\n]+$/g) || [];
    const B = split(base);
    const hunks = other => {
      const O = split(other), n = B.length, m = O.length;
      const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = B[i] === O[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      const out = [];
      let i = 0, j = 0, cur = null;
      const flush = () => { if (cur) { out.push(cur); cur = null; } };
      while (i < n || j < m) {
        if (i < n && j < m && B[i] === O[j]) { flush(); i++; j++; }
        else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { cur = cur || { from: i, to: i, lines: [] }; cur.lines.push(O[j]); j++; }
        else { cur = cur || { from: i, to: i, lines: [] }; cur.to = ++i; }
      }
      flush();
      return out;
    };
    const hm = hunks(mine), ht = hunks(theirs);
    for (const x of hm) for (const y of ht) if (x.from <= y.to && y.from <= x.to) return null;
    const all = [...hm, ...ht].sort((x, y) => x.from - y.from);
    let out = '', at = 0;
    for (const h of all) { out += B.slice(at, h.from).join('') + h.lines.join(''); at = h.to; }
    return out + B.slice(at).join('');
  }
  /** Like library.rs `save`: the text is based on `base` (revision `expectedRevision`); if the
   * file changed since, both are merged, and on a clash nothing is written. */
  function mockSave(files, a, rev) {
    const f = files[a.path];
    const cur = f?.raw;
    const write = text => { files[a.path] = { ...(f || {}), m: Date.now(), raw: text }; window.__saved?.(a.path, text); };
    if (cur == null) { write(a.raw); return { path: a.path, modified: files[a.path].m, revision: rev(a.raw), notice: null, text: null, conflict: null }; }
    const fresh = !a.expectedRevision || a.expectedRevision === rev(cur);
    if (cur === a.raw || (!fresh && a.base === a.raw)) return { path: a.path, modified: f.m, revision: rev(cur), notice: null, text: cur !== a.raw ? cur : null, conflict: null };
    const text = fresh ? a.raw : a.base != null ? mockMerge(a.base, a.raw, cur) : null;
    if (text == null) return { path: a.path, modified: f.m, revision: rev(cur), notice: null, text: null, conflict: { id: `c${Date.now()}`, theirs: cur, revision: rev(cur) } };
    write(text);
    return { path: a.path, modified: files[a.path].m, revision: rev(text), notice: null, text: text !== a.raw ? text : null, conflict: null };
  }
  window.__mockMerge = mockMerge;
  window.__mockSave = mockSave;
  const now = Date.now();
  const day = 86400000;
  const files = sample ? Object.fromEntries(Object.entries(sample.files).map(([p, f]) => [p, { m: now - f.ago, raw: f.raw }])) : {
    'Projects/Website refresh/Launch day notes.md': { m: now - 2 * 3600e3, raw: '---\nstatus: final\nowner: "[[Jo Park]]"\ntopics: [Projects/Website refresh, Launches]\nagent: claude-code\nstarred: true\n---\nEverything we decided for launch day. The [[Redirect map]] is final. #launch\n\n## Order of events\n\n- [x] Freeze content edits\n- [ ] Merge the release branch\n\n| Who | What |\n|---|---|\n| Jo | Redirects |\n\n> [!warning] Rollback\n> Sam reverts the deploy.\n' },
    'Projects/Website refresh/Redirect map.md': { m: now - 2 * day, raw: '---\ntopics: [Projects/Website refresh]\n---\n# Redirect map\n\nOld blog paths move under /journal.\n\n* `/blog/*` goes to `/journal/*`\n* `/features` goes to `/tour`\n' },
    'Daily/2026-12-07.md': { m: now - 30 * 60e3, raw: 'Walked through [[Launch day notes]] with Jo.\n' },
    'Reading/Books.md': { m: now - 40 * day, raw: '---\ntopics: [Reading]\n---\nA reading list. Nothing about launches.\n' },
  };
  const listeners = {};
  const saved = { topics: sample?.topics || ['Ideas'], organize: null, icons: sample?.icons || { 'projects': 'briefcase', 'reading': 'book' } };
  if (location.search.includes('noTopics')) { for (const f of Object.values(files)) f.raw = f.raw.replace(/topics: \[[^\]]*\]\n/, ''); saved.topics = []; }
  const split = raw => {
    const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
    return { fm: m ? m[1] : '', body: m ? raw.slice(m[0].length) : raw };
  };
  const props = raw => split(raw).fm.split('\n').filter(l => /^\w+:/.test(l)).map(l => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '')]; });
  const prop = (raw, k) => props(raw).find(p => p[0] === k)?.[1];
  const topicsOf = raw => (prop(raw, 'topics') || '').split(',').map(s => s.trim()).filter(Boolean);
  const stem = p => p.split('/').pop().replace(/\.md$/, '');
  const summary = p => {
    const f = files[p];
    const body = split(f.raw).body;
    const t = topicsOf(f.raw);
    const folder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const topics = saved.organize === 'folders' && folder && !t.some(x => x.toLowerCase() === folder.toLowerCase()) ? [...t, folder] : t;
    return { path: p, title: prop(f.raw, 'title') || stem(p), preview: body.split('\n').find(l => l.trim() && !l.startsWith('#'))?.replace(/\[\[|\]\]/g, '') || '',
      topics, ownTopics: t, tags: [], starred: prop(f.raw, 'starred') === 'true', color: ['yellow', 'green', 'pink', 'purple', 'blue', 'gray'].includes(prop(f.raw, 'color')) ? prop(f.raw, 'color') : '', agent: prop(f.raw, 'agent') || '', transcript: prop(f.raw, 'transcript') === 'true', modified: f.m };
  };
  const rev = raw => { let h = 0; for (const c of raw) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return `${h}-${raw.length}`; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const all = () => Object.keys(files).map(summary).sort((a, b) => b.modified - a.modified);
  const COLORS = ['#9a6510', '#a2452f', '#6a56a3', '#246d93', '#3f6b4b', '#8a5a2b', '#2f6f6a', '#93466e', '#5b6b2f'];
  // Same as library.rs color_for: a stable color per top-level topic.
  const colorFor = n => { let h = 7; for (const b of new TextEncoder().encode(n.toLowerCase())) h = (Math.imul(h, 31) + b) >>> 0; return COLORS[h % COLORS.length]; };
  const topicList = () => {
    const names = new Map();
    const add = n => { const parts = n.split('/'); for (let i = 1; i <= parts.length; i++) { const x = parts.slice(0, i).join('/'); if (!names.has(x.toLowerCase())) names.set(x.toLowerCase(), x); } };
    saved.topics.forEach(add);
    all().forEach(n => n.topics.forEach(add));
    return [...names.values()].sort().map(name => ({ name, label: name.split('/').pop(), parent: name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : null, color: colorFor(name.split('/')[0]), icon: saved.icons[name.toLowerCase()] ?? null,
      count: all().filter(n => n.topics.some(t => t.toLowerCase() === name.toLowerCase() || t.toLowerCase().startsWith(name.toLowerCase() + '/'))).length }));
  };
  const setProp = (p, k, v) => {
    let { fm, body } = split(files[p].raw);
    const lines = fm ? fm.split('\n').filter(l => !l.startsWith(k + ':')) : [];
    if (v != null) lines.push(`${k}: ${v}`);
    files[p].raw = (lines.length ? `---\n${lines.join('\n')}\n---\n` : '') + body;
    files[p].m = Date.now();
  };
  window.testState = { files, saved, calls: [], emit: () => listeners['notes-changed']?.(), menu: id => listeners.menu?.({ payload: id }), fire: (e, payload) => listeners[e]?.({ payload }) };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.testClipboard = t; } } });
  window.__TAURI__ = {
    event: { listen: async (e, cb) => { listeners[e] = cb; }, emit: async (e, payload) => listeners[e]?.({ payload }) },
    core: { invoke: async (cmd, a = {}) => {
      testState.calls.push({ cmd, a });
      switch (cmd) {
        case 'library_state': return location.search.includes('noFolder') && !testState.picked ? { chosen: false, missing: false, root: '', short: '', noteCount: 0, organize: null, isVault: false } : { chosen: true, missing: false, root: '/Users/you/Notes', short: 'you › Notes', noteCount: Object.keys(files).length, organize: saved.organize, isVault: true };
        case 'list_notes': return all();
        case 'note_file_path': return '/Users/you/Notes/' + a.path;
        case 'reveal_note': case 'open_note_file': case 'new_sticky': case 'close_note': case 'drag_note': return null;
        case 'resolve_image': return /missing/.test(a.target) ? null : 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#7aa6c2"/><text x="20" y="66" font-size="20" fill="white">' + a.target.replace(/[<&>]/g, '') + '</text></svg>');
        case 'save_image': { testState.images = (testState.images || []).concat(a.name); return 'attachments/' + encodeURIComponent(a.name).replace(/%2F/g, '/'); }
        // A recording runs as long as the test says: fire('recording', {...}) is the recorder talking.
        case 'start_recording':
          if (testState.micError) throw testState.micError;
          testState.recording = { note: a.note, library: a.library, file: `Recordings/${a.name}.m4a`, state: 'recording', t: 0, level: 0, silent: false, error: '' };
          return { ...testState.recording, link: `${'../'.repeat(a.note.split('/').length - 1)}Recordings/${a.name.replace(/ /g, '%20')}.m4a` };
        case 'recording_state': return testState.recording || null;
        case 'control_recording': testState.controls = (testState.controls || []).concat(a.action); return null;
        case 'resolve_audio': return testState.audio?.[decodeURIComponent(a.target).split('/').pop()] || null;
        case 'resolve_clip': return testState.clips?.[decodeURIComponent(a.target).split('/').pop()] || null;
        case 'record_clip': case 'stop_clip': return null;
        case 'speech_state': return testState.speech || null;
        case 'record_hotkey': return testState.hotkey || null;
        case 'set_record_hotkey': if (testState.hotkeyError) throw testState.hotkeyError; testState.hotkey = a.keys; return null;
        case 'snip_hotkey': return testState.snipKeys || null;
        case 'set_snip_hotkey': if (testState.hotkeyError) throw testState.hotkeyError; testState.snipKeys = a.keys; return null;
        case 'snip': if (testState.shotError) throw testState.shotError; return null;
        case 'pick_ready': case 'cancel_screenshot': case 'finish_screenshot': case 'show_main': case 'download_model': case 'cancel_download': case 'remove_model': case 'transcribe': case 'set_microphone': return null;
        case 'locate_model': if (testState.locateError) throw testState.locateError; testState.fire('speech', Object.assign(testState.speech, { installed: true, located: 'parakeet-v3-int8' })); return true;
        case 'microphones': return { chosen: null, all: [{ id: 'a', name: 'Studio microphone' }] };
        case 'copy_rich': testState.rich = { html: a.html, text: a.text }; return null;
        case 'image_data': return /missing/.test(a.target) ? null : 'data:image/png;base64,iVBORw0KGgo=';
        case 'get_open_at_start': return testState.openAtStart ?? true;
        case 'set_open_at_start': testState.openAtStart = a.on; return null;
        case 'get_show_tray': return testState.showTray ?? true;
        case 'set_show_tray': testState.showTray = a.on; return null;
        case 'stickies_hidden': return !!testState.stickiesHidden;
        case 'set_stickies_visible': testState.stickiesHidden = !a.visible; setTimeout(() => testState.fire('stickies-changed')); return null;
        case 'open_sticky_notes': return testState.openStickies || [];
        case 'sticky_paths': return testState.stickies || [];
        case 'stack_state': return testState.stack || null;
        case 'stack_front': { const s = testState.stack; s.behind = s.behind.filter(p => p !== a.path).concat(s.front); s.front = a.path; return null; }
        case 'unstack': { const s = testState.stack; s.behind = s.behind.filter(p => p !== a.path); return null; }
        case 'list_topics': return topicList();
        case 'agent_prompt': return 'Organize my notes in /Users/you/Notes for TinyNotes. … Don\'t move or rename files.';
        case 'set_organize': saved.organize = a.mode; return { chosen: true, missing: false, root: '/Users/you/Notes', short: 'you › Notes', noteCount: 4, organize: a.mode, isVault: true };
        case 'search': {
          if (testState.searchDelay) await sleep(testState.searchDelay);
          const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
          return all().filter(n => words.every(w => (n.title + '\n' + files[n.path].raw).toLowerCase().includes(w))).map(n => {
            const body = split(files[n.path].raw).body.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1'), i = body.toLowerCase().indexOf(words[0]);
            return { path: n.path, title: n.title, topics: n.topics, score: 0, snippet: i < 0 ? { pre: n.preview, hit: '', post: '' } : { pre: body.slice(Math.max(0, i - 30), i), hit: body.slice(i, i + words[0].length), post: body.slice(i + words[0].length, i + 80) } };
          });
        }
        case 'read_note': {
          if (testState.readDelay) await sleep(testState.readDelay);
          if (!files[a.path]) throw new Error('That note is gone.');
          const s = summary(a.path);
          const backlinks = all().filter(n => n.path !== a.path && files[n.path].raw.includes(`[[${s.title}]]`)).map(n => ({ path: n.path, title: n.title, topics: n.topics }));
          return { ...s, raw: files[a.path].raw, props: props(files[a.path].raw), backlinks, revision: rev(files[a.path].raw), library: '/Users/you/Notes', readOnly: !!files[a.path].readOnly };
        }
        case 'resolve_link': { const hit = Object.keys(files).find(p => stem(p).toLowerCase() === a.target.replace(/\.md$/i, '').toLowerCase()); if (!hit) throw new Error('missing'); return hit; }
        case 'create_note': { const base = a.title || 'Untitled'; let p = `${base}.md`, i = 2; while (files[p]) p = `${base} ${i++}.md`; files[p] = { m: Date.now(), raw: a.topics.length ? `---\ntopics: [${a.topics.join(', ')}]\n---\n` : '' }; return { ...summary(p), raw: files[p].raw, props: props(files[p].raw), backlinks: [], revision: rev(files[p].raw), library: '/Users/you/Notes' }; }
        // testState.failSaves makes saves fail (a locked file, a full disk); saveDelay slows them.
        case 'save_note': {
          if (testState.saveDelay) await sleep(testState.saveDelay);
          if (testState.failSaves) throw 'Couldn’t save: the file is locked.';
          if (a.library && a.library !== '/Users/you/Notes') throw 'This note is from a notes folder that is no longer open.';
          const r = mockSave(files, a, rev);
          if (r.conflict) testState.conflicts = (testState.conflicts || []).concat(r.conflict.theirs);
          return r;
        }
        case 'merge_text': return mockMerge(a.base, a.mine, a.theirs);
        case 'flush_done': testState.flushed = (testState.flushed || []).concat({ id: a.id, ok: a.ok }); return null;
        case 'quit_app': testState.quit = true; return null;
        case 'set_title': {
          if (testState.titleDelay) await sleep(testState.titleDelay); const np = a.path.replace(/[^/]*\.md$/, a.title + '.md'); files[np] = files[a.path]; if (np !== a.path) delete files[a.path]; files[np].m = Date.now(); window.__saved?.(np, files[np].raw, a.path); return { path: np, modified: files[np].m }; }
        case 'set_note_topics': setProp(a.path, 'topics', a.topics.length ? `[${a.topics.join(', ')}]` : null); return { path: a.path, modified: files[a.path].m };
        case 'set_color': setProp(a.path, 'color', a.color || null); return { path: a.path, modified: files[a.path].m };
        case 'set_starred': setProp(a.path, 'starred', a.starred ? 'true' : null); return { path: a.path, modified: files[a.path].m };
        case 'trash_note': (testState.trash = testState.trash || {})[a.path] = files[a.path]; delete files[a.path]; return a.path;
        // Like library.rs `trash_recording`: both stay while a note still has it.
        case 'remove_recording': {
          const name = a.file.split('/').pop(), own = Object.keys(files).find(p => stem(p) === name.replace(/\.[^.]*$/, '') + ' transcript');
          if (Object.entries(files).some(([p, f]) => p !== own && decodeURIComponent(f.raw.replace(/%(?![0-9a-f]{2})/gi, '%25')).includes(name + ')'))) return [];
          const out = [{ trashed: a.file, path: a.file }];
          (testState.bin = testState.bin || {})[name] = testState.audio[name]; delete testState.audio[name];
          if (own) { (testState.trash = testState.trash || {})[own] = files[own]; delete files[own]; out.push({ trashed: own, path: own }); }
          return out;
        }
        case 'restore_recording':
          for (const t of a.items) { const n = t.path.split('/').pop(); if (testState.bin[n]) { testState.audio[n] = testState.bin[n]; delete testState.bin[n]; } else { files[t.path] = testState.trash[t.trashed]; } }
          return null;
        case 'reveal_recording': return null;
        case 'untrash_note': files[a.path] = testState.trash[a.trashed]; delete testState.trash[a.trashed]; return a.path;
        // Like library.rs `discard_empty`.
        case 'discard_note': {
          const f = files[a.path];
          if (!f || rev(f.raw) !== a.revision || !/^Untitled( \d+)?$/.test(stem(a.path)) || split(f.raw).body.trim() || props(f.raw).some(([k]) => k !== 'topics')) return false;
          delete files[a.path]; return true;
        }
        case 'create_topic': saved.topics.push(a.name); return topicList();
        case 'rename_topic': case 'remove_topic': return topicList();
        case 'set_topic_icon': if (a.icon) saved.icons[a.name.toLowerCase()] = a.icon; else delete saved.icons[a.name.toLowerCase()]; return topicList();
        case 'pick_library': testState.picked = true; return { chosen: true, missing: false, root: '/Users/you/Notes', short: 'you › Notes', noteCount: 0, organize: null, isVault: false };
        case 'ai_access': testState.assistants = testState.assistants || { on: true, apps: [
          { id: 'claude', name: 'Claude', found: true, status: 'off', after: 'Quit and reopen Claude to finish.' },
          { id: 'codex', name: 'Codex', found: true, status: 'on', after: 'New Codex sessions will have it.' },
          { id: 'cursor', name: 'Cursor', found: false, status: 'off', after: '' }] }; return JSON.parse(JSON.stringify(testState.assistants));
        case 'set_ai_access': testState.assistants.on = a.on; return null;
        case 'set_assistant': if (testState.assistantDelay) await sleep(testState.assistantDelay); if (testState.assistantNoop) return null; testState.assistants.apps.find(x => x.id === a.id).status = a.on ? 'on' : 'off'; return null;
        case 'app_info': return { version: '0.1.0', updates: { can_install: testState.canInstall !== false, app: 'TinyNotes' }, library: '/Users/you/Notes', mcp: { mcpServers: { tinynotes: { command: '/Applications/TinyNotes.app/Contents/MacOS/tinynotes', args: ['mcp'] } } } };
        case 'check_for_updates': return testState.update || { current_version: '0.1.0', latest_version: '0.1.0', update_available: false };
        case 'install_update': {
          testState.installs = (testState.installs || 0) + 1;
          listeners['update-progress']?.({ payload: { stage: 'downloading', percent: 40 } });
          if (testState.installError) throw testState.installError;
          return new Promise(() => {}); // the app restarts
        }
        case 'other_apps': return [
          { id: 'tinytasks', name: 'TinyTasks', line: 'A task list for you and your agents', installed: !!testState.tinytasksInstalled },
          { id: 'timecal', name: 'TimeCal', line: 'Your calendar on a zoomable timeline', installed: false }];
        case 'open_other_app': testState.openedApp = a.id; return null;
        default: return null;
      }
    } },
  };
}

module.exports = { installMock };
