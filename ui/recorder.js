// Voice notes: the microphone button, and the bars drawn where a note links to a recording. While
// that file is being recorded the bar shows the time and has Pause and Stop; afterwards it plays.
// The recording itself runs in a process of its own (src/recorder.rs), so nothing here can end it
// by accident: this file only shows `recording` events and sends Pause, Resume and Stop.
// Under a playbar without a transcript it offers one, and shows how it's coming along.
const TinyRecorder = (() => {
  const { icon, clock, make, button, levels, hear } = TinyRecorderBar;
  const PLAY = icon('M8 5v14l11-7z', true), PAUSE = icon('M7 5h3.6v14H7zM13.4 5H17v14h-3.6z', true);
  const SHAPE = 96, SPEEDS = [1, 1.25, 1.5, 2];
  const mic = $('mic'), M = window.TinyMarkdown;
  let live = null, starting = false;

  const fileName = ref => { try { return decodeURIComponent(ref).split(/[\\/]/).pop(); } catch { return ref.split('/').pop(); } };
  const here = (r = live) => !!r && state.note?.path === r.note && state.note?.library === r.library;
  const send = action => invoke('control_recording', { action }).catch(err => notice(String(err), true));
  const shoot = () => invoke('take_screenshot').catch(err => notice(String(err), true));
  const film = on => invoke(on ? 'stop_clip' : 'take_screenshot', on ? {} : { clip: true }).catch(err => notice(String(err), true));

  // ---- bars in the note ----

  const bars = new Map(); // element -> its update function
  function scan(root) {
    for (const el of root.querySelectorAll('.note-rec:not([data-drawn])')) draw(el);
    for (const el of root.querySelectorAll('.note-clip:not([data-drawn])')) clip(el);
    for (const el of bars.keys()) if (!el.isConnected) bars.delete(el);
  }
  function draw(el) {
    el.dataset.drawn = '1';
    if (el.nextElementSibling?.matches('.rec-more')) el.nextElementSibling.remove();
    // A press on the bar isn't a press in the text.
    el.onmousedown = e => { e.stopPropagation(); e.preventDefault(); };
    if (here() && fileName(el.dataset.ref) === fileName(live.file)) recorderBar(el);
    else playbar(el);
  }
  const redraw = () => { for (const el of $('note').querySelectorAll('.note-rec')) draw(el); };

  function recorderBar(el) {
    el.className = '';
    const show = TinyRecorderBar.draw(el, send, shoot, film), update = () => { if (live) show(live); };
    bars.set(el, update);
    update();
  }

  // One player for the whole window, so a bar drawn again (scrolled away and back) doesn't stop it.
  const player = new Audio();
  player.preload = 'metadata';
  let playing = null, frame = 0; // `playing`: { path, note, secs }
  const speed = () => { const s = +store.get('playSpeed', 1); return SPEEDS.includes(s) ? s : 1; };
  const updateAll = () => { for (const [el, update] of bars) if (el.isConnected) update(); };
  function tick() {
    cancelAnimationFrame(frame);
    // Another note was opened: its sound has no bar left to stop it with.
    if (!player.paused && playing?.note !== state.note?.path) player.pause();
    updateAll();
    if (!player.paused) frame = requestAnimationFrame(tick);
  }
  for (const e of ['play', 'pause', 'seeked', 'ended', 'loadedmetadata']) player.addEventListener(e, tick);
  player.addEventListener('error', async () => {
    const p = playing;
    if (!p) return;
    // Linux's web view can't stream from the notes folder, so there the file is read whole first.
    if (!p.whole) {
      p.whole = true;
      const blob = await fetch(toSrc(p.path)).then(r => r.ok ? r.blob() : null).catch(() => null);
      if (playing !== p) return;
      if (blob) {
        p.url = URL.createObjectURL(blob);
        player.src = p.url;
        player.currentTime = p.from || 0;
        if (p.wanted) player.play().catch(() => {});
        return;
      }
    }
    playing = null;
    updateAll();
    notice('This recording can’t be played.', true);
  });
  const toSrc = p => /^(data|blob|https?):/.test(p) ? p : window.__TAURI__?.core?.convertFileSrc?.(p) || p;

  // ---- transcripts ----

  let speech = null; // whether this computer can make them, and the speech model's download
  const percent = n => `${Math.floor((n || 0) * 100)}%`;
  const megabytes = n => `${Math.round(n / 1e7) * 10} MB`;
  /** What to say under a playbar: { text, bar, act: [label, run], other: [label, run], no }, or null for nothing. */
  function transcriptRow(rec, note) {
    if (!speech?.available || state.note?.readOnly) return null;
    const job = rec.transcript?.state, target = rec.target;
    const ask = async () => {
      try {
        await invoke('transcribe', { note, target });
        if (!speech.installed) await invoke('download_model');
      } catch (err) { notice(String(err), true); }
    };
    const locate = ['Locate…', async () => {
      try { if (await invoke('locate_model')) await invoke('transcribe', { note, target }); }
      catch (err) { notice(String(err), true); }
    }];
    if (job === 'working') return { text: `Transcribing, ${percent(rec.transcript.progress)}`, bar: rec.transcript.progress };
    if (job === 'waiting' && speech.installed) return { text: live ? 'Transcribing after this recording' : 'Transcribing…', bar: 0 };
    if (rec.hasTranscript) return null;
    if (job === 'failed') return { text: rec.transcript.error, act: ['Try again', ask] };
    if (speech.downloading) return job !== 'waiting' ? null
      : { text: `Downloading speech model, ${percent(speech.progress)}`, bar: speech.progress, act: ['Cancel', () => invoke('cancel_download')] };
    if (job === 'waiting' && speech.error) return { text: speech.error, act: ['Try again', ask], other: locate, no: () => invoke('cancel_download') };
    if (!rec.recorded || stickyPath) return null;
    if (speech.installed) return { text: 'No transcript yet.', act: ['Transcribe', ask] };
    if (store.get('noTranscriptFor', []).includes(rec.file)) return null; // closed under this one only
    return { text: 'Get a transcript.', act: [`Download speech model, ${megabytes(speech.size)}`, ask], other: locate,
      no: () => { store.set('noTranscriptFor', [...store.get('noTranscriptFor', []).slice(-199), rec.file]); updateAll(); } };
  }
  /** Draws that row after `el`, and keeps it up to date. */
  function transcriptUnder(el, rec, note) {
    let row = null, shown = '', act = null, other = null, no = null;
    return () => {
      const want = transcriptRow(rec, note);
      if (!want) { row?.remove(); row = null; shown = ''; return; }
      act = want.act?.[1]; other = want.other?.[1]; no = want.no;
      const kind = JSON.stringify([want.act?.[0], want.other?.[0], want.bar != null, !!no]);
      if (!row || shown !== kind) {
        shown = kind;
        const fresh = make('rec-more');
        fresh.onmousedown = e => { e.stopPropagation(); e.preventDefault(); };
        fresh.onkeydown = e => e.stopPropagation();
        const text = make('rec-more-text');
        text.setAttribute('role', 'status');
        fresh.append(text);
        if (want.bar != null) { const track = make('rec-track'); track.append(document.createElement('i')); fresh.append(track); }
        if (want.act) fresh.append(button('rec-button', '', M.esc(want.act[0]), () => act()));
        if (want.other) fresh.append(button('rec-button', '', M.esc(want.other[0]), () => other()));
        if (no) fresh.append(button('rec-icon', 'Close', icon('M7 7l10 10M17 7L7 17'), () => no()));
        if (row) row.replaceWith(fresh); else el.after(fresh);
        row = fresh;
      }
      const text = row.firstChild;
      if (text.textContent !== want.text) text.textContent = want.text;
      if (want.bar != null) row.querySelector('.rec-track i').style.width = percent(want.bar);
    };
  }
  listen('speech', e => { speech = e.payload; updateAll(); });
  invoke('speech_state').then(s => { speech = s; updateAll(); }).catch(() => {});
  listen('transcript', e => {
    const t = e.payload;
    if (t.library !== state.lib?.root) return;
    for (const rec of recordings.values()) {
      if (rec.file !== t.file) continue;
      rec.transcript = t;
      if (t.state === 'done') rec.hasTranscript = true;
    }
    updateAll();
  });
  const recordings = new Map(); // element -> what `resolve_audio` found

  /** In a transcript's own note: play its recording from `secs`. */
  function playFrom(secs) {
    const el = $('note').querySelector('.rec-play');
    if (!el) return;
    el.dispatchEvent(new CustomEvent('rec-from', { detail: secs }));
  }

  async function playbar(el) {
    bars.delete(el);
    const note = state.note?.path, name = fileName(el.dataset.ref);
    const found = note ? await invoke('resolve_audio', { note, target: el.dataset.ref }).catch(() => null) : null;
    if (!el.isConnected || state.note?.path !== note) return;
    // Its line was removed and is back, with an undo: so is the file.
    if (!found && await window.TinyBlocks?.restore(name)) return playbar(el);
    if (live && here() && name === fileName(live.file)) return recorderBar(el);
    if (!found) {
      el.className = 'note-rec rec-missing';
      el.textContent = `${name} isn’t in your notes folder.`;
      return;
    }
    el.className = 'note-rec rec-play';
    found.target = el.dataset.ref;
    recordings.set(el, found);
    for (const old of recordings.keys()) if (!old.isConnected) recordings.delete(old);
    const more = transcriptUnder(el, found, note);
    const mine = () => playing?.path === found.path;
    const length = () => (mine() && isFinite(player.duration) && player.duration) || found.secs || 0;
    const load = () => {
      if (mine()) return;
      leaveClip();
      player.pause();
      if (playing?.url) URL.revokeObjectURL(playing.url);
      playing = { path: found.path, note };
      player.src = toSrc(found.path);
      player.playbackRate = player.defaultPlaybackRate = speed();
    };
    const toggle = button('rec-toggle', 'Play', PLAY, () => {
      load();
      if (player.paused) leaveClip(); // it goes on by itself
      playing.wanted = player.paused;
      if (player.paused) player.play().catch(() => {}); else player.pause();
    });
    const wave = make('rec-wave'), time = make('rec-time'), text = document.createTextNode('');
    time.append(text);
    const peaks = found.peaks?.length ? found.peaks : null;
    for (let i = 0; i < SHAPE; i++) {
      const bar = document.createElement('i');
      bar.style.height = `${peaks ? Math.max(3, Math.round(peaks[Math.floor(i * peaks.length / SHAPE)] * 28)) : 3}px`;
      wave.append(bar);
    }
    wave.tabIndex = 0;
    wave.setAttribute('role', 'slider');
    wave.setAttribute('aria-label', 'Position');
    wave.setAttribute('aria-valuemin', '0');
    const seek = t => { load(); leaveClip(); player.currentTime = playing.from = Math.max(0, Math.min(length() || Infinity, t)); updateAll(); };
    el.addEventListener('rec-from', e => { seek(e.detail); playing.wanted = true; player.play().catch(() => {}); });
    wave.onpointerdown = e => {
      if (e.button) return;
      const to = ev => { const r = wave.getBoundingClientRect(); seek((ev.clientX - r.left) / r.width * length()); };
      wave.setPointerCapture(e.pointerId);
      wave.onpointermove = to;
      wave.onpointerup = wave.onpointercancel = () => { wave.onpointermove = null; };
      to(e);
    };
    el.onkeydown = e => {
      e.stopPropagation(); // typing belongs to the note, not to a focused bar
      const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
      if (e.target === wave && step) { e.preventDefault(); seek((mine() ? player.currentTime : 0) + step); }
      if (e.target === wave && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); toggle.click(); }
    };
    const rate = button('rec-speed', '', '', () => {
      const next = SPEEDS[(SPEEDS.indexOf(speed()) + 1) % SPEEDS.length];
      store.set('playSpeed', next);
      player.playbackRate = player.defaultPlaybackRate = next;
      if (playing?.clip) playing.clip.playbackRate = next;
      updateAll();
    });
    el.replaceChildren(toggle, wave, time, rate);
    let shown = null;
    const update = () => {
      const on = mine() && !player.paused, at = mine() ? player.currentTime : 0, all = length();
      if (shown !== on) { shown = on; toggle.innerHTML = on ? PAUSE : PLAY; toggle.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
      const t = all ? `${clock(at)} / ${clock(all)}` : clock(at);
      if (text.data !== t) { text.data = t; wave.setAttribute('aria-valuenow', Math.floor(at)); wave.setAttribute('aria-valuemax', Math.floor(all)); wave.setAttribute('aria-valuetext', t); }
      const s = `${speed()}×`;
      if (rate.textContent !== s) { rate.textContent = s; rate.setAttribute('aria-label', `Speed ${s}`); }
      const done = all ? at / all * SHAPE : 0;
      [...wave.children].forEach((b, i) => b.classList.toggle('on', i < done));
      if (mine()) editor.spoken?.(at || on ? at : null);
      more();
    };
    bars.set(el, update);
    update();
  }

  // ---- clips ----

  /** The narration goes on without the clip that was playing with it. */
  function leaveClip() { const v = playing?.clip; if (v) { playing.clip = null; v.pause(); } }
  player.addEventListener('pause', () => { if (!player.ended) playing?.clip?.pause(); });

  /** A clip: its first picture until it's clicked, then it plays with what was said meanwhile. */
  async function clip(el) {
    el.dataset.drawn = '1';
    el.onmousedown = e => { e.stopPropagation(); e.preventDefault(); };
    el.onkeydown = e => e.stopPropagation();
    const note = state.note?.path, name = fileName(el.dataset.ref);
    const find = () => note ? invoke('resolve_clip', { note, target: el.dataset.ref }).catch(() => null) : null;
    const found = await find();
    if (!el.isConnected || state.note?.path !== note) return;
    if (!found) {
      el.className = 'note-rec rec-missing';
      el.textContent = `${name} isn’t in your notes folder.`;
      return;
    }
    const video = document.createElement('video'), time = make('clip-time');
    const play = button('clip-play', 'Play clip', PLAY, () => start());
    video.preload = 'metadata';
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.src = `${toSrc(found.path)}#t=0.001`; // Safari shows no picture without a time
    el.replaceChildren(video, play, time);
    const show = () => {
      const on = !video.paused && !video.ended, all = isFinite(video.duration) ? video.duration : 0;
      el.classList.toggle('playing', on);
      play.setAttribute('aria-label', on ? 'Pause clip' : 'Play clip');
      const t = all ? clock(on || video.currentTime > .01 && !video.ended ? video.currentTime : Math.max(1, Math.round(all))) : '';
      if (time.textContent !== t) time.textContent = t;
      time.hidden = !t;
    };
    // Linux's web view can't stream from the notes folder (see the player above).
    let whole = null;
    video.addEventListener('error', async () => {
      if (whole) { if (el.isConnected) play.hidden = true; return; }
      whole = fetch(toSrc(found.path)).then(r => r.ok ? r.blob() : null).catch(() => null);
      const blob = await whole;
      if (blob && el.isConnected) video.src = URL.createObjectURL(blob);
    });
    const mine = () => playing?.clip === video;
    async function start() {
      if (!video.paused) { video.pause(); return; }
      if (video.ended || video.currentTime < .01) video.currentTime = 0;
      // The recording may have been saved since this was drawn.
      const said = (await find())?.narration;
      if (!said || !el.isConnected) { video.playbackRate = 1; video.play().catch(() => {}); return; }
      player.pause();
      if (playing?.path !== said.path) {
        if (playing?.url) URL.revokeObjectURL(playing.url);
        playing = { path: said.path, note };
        player.src = toSrc(said.path);
        player.playbackRate = player.defaultPlaybackRate = speed();
      }
      playing.from = player.currentTime = said.t + video.currentTime;
      playing.wanted = true;
      playing.clip = video;
      playing.began = said.t;
      video.playbackRate = speed();
      // Together, and without the narration if that can't be played.
      const go = () => { clearTimeout(late); player.removeEventListener('playing', go); if (mine() && el.isConnected) video.play().catch(() => {}); };
      const late = setTimeout(go, 4000);
      player.addEventListener('playing', go);
      player.play().catch(() => {});
    }
    video.addEventListener('timeupdate', () => {
      show();
      if (!mine() || player.paused || player.seeking) return;
      const at = player.currentTime - playing.began;
      if (Math.abs(at - video.currentTime) > .3 && at > 0 && at < video.duration) video.currentTime = at;
    });
    video.addEventListener('ratechange', show);
    for (const e of ['loadedmetadata', 'play', 'seeked']) video.addEventListener(e, show);
    for (const e of ['pause', 'ended']) video.addEventListener(e, () => {
      if (mine()) { playing.clip = null; player.pause(); }
      show();
    });
    video.onclick = () => start();
    show();
  }

  // ---- the microphone button ----

  function header() {
    const away = !!live && !here();
    mic.hidden = !live && !!state.note?.readOnly;
    mic.classList.toggle('on', !!live);
    mic.classList.toggle('away', away);
    offer();
    const t = away ? clock(live.t) : '';
    if ($('mic-time').textContent !== t) $('mic-time').textContent = t;
    $('mic-time').hidden = !away;
    const label = !live ? 'Record' : away ? 'Recording. Go to its note' : 'Recording. Show it';
    if (mic.getAttribute('aria-label') !== label) mic.setAttribute('aria-label', label);
  }

  async function start() {
    const note = state.note;
    let ok = true;
    if (starting || live || !note || note.readOnly) return;
    starting = true;
    mic.disabled = true;
    player.pause();
    const d = new Date(), two = n => String(n).padStart(2, '0');
    const name = `Recording ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
    try {
      const r = await invoke('start_recording', { note: note.path, name, library: note.library });
      levels.length = 0;
      if (!live) live = r;
      await write(r, `![${fileName(r.file).replace(/\.mp3$/, '')}](${r.link})\n${M.REC_END}`);
    } catch (err) { ok = false; notice(String(err), true); }
    starting = false;
    mic.disabled = false;
    header();
    return ok;
  }
  /** Puts the recording's line in the note it was started in, even if another one is open by now. */
  async function write(r, md) {
    while (composing.size) await compositionDone;
    if (here(r)) {
      if (!state.rawMode) { editor.cmd('recording', md); return; }
      const raw = $('raw'), caret = raw.selectionStart;
      const at = M.frames(raw.value).find(f => caret >= f.from && caret <= f.end + M.REC_END.length)?.end ?? caret, end = (raw.value + '\n').indexOf('\n', at);
      const line = raw.value.slice(raw.value.lastIndexOf('\n', at - 1) + 1, end);
      raw.setRangeText((line.trim() ? '\n\n' : '') + md + '\n', end, end, 'end');
      raw.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const n = await invoke('read_note', { path: r.note });
    const text = n.raw.replace(/\n*$/, '');
    await invoke('save_note', { path: r.note, raw: `${text}${text ? '\n\n' : ''}${md}\n`, expectedRevision: n.revision, base: n.raw, library: r.library });
  }
  async function show() {
    const to = live;
    if (!here(to)) {
      if (to.library !== state.lib?.root) { notice('That note is in another notes folder.'); return; }
      await selectNote(to.note);
    }
    const el = [...$('note').querySelectorAll('.note-rec')].find(e => fileName(e.dataset.ref) === fileName(to.file));
    el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  mic.onmousedown = e => e.preventDefault(); // the caret stays where the recording goes
  mic.onclick = () => live ? show() : start();

  // ---- "Record here" in the right-click menu ----

  // The menu is the system's, and the app adds the item (src/notemenu.rs), so it's told what to
  // offer before the menu opens: when the pointer comes over the text, or a recording starts or ends.
  let inText = false, offered = '', spot = null;
  const offers = () => live ? 'stop' : state.note && !state.note.readOnly ? 'record' : '';
  function offer(el) {
    if (stickyPath) return;
    if (el) inText = !!el.closest?.('#editor, #raw');
    const want = inText ? offers() : '';
    if (want !== offered) { offered = want; invoke('offer_recording', { offer: want }).catch(() => {}); }
  }
  for (const type of ['pointerover', 'pointerdown']) document.addEventListener(type, e => offer(e.target), true);
  document.addEventListener('keydown', e => { if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) offer(document.activeElement); }, true);
  document.addEventListener('contextmenu', e => {
    spot = state.note && e.target.closest?.('#editor') ? { note: state.note.path, at: editor.posAt(e.clientX, e.clientY) } : null;
  }, true);
  /** Records where the menu was opened, or stops. */
  function recordHere() {
    if (live) return send('stop');
    if (spot && spot.note === state.note?.path && !state.rawMode) editor.caretAt(spot.at);
    return start();
  }
  /** The same for a menu of the app's own (a table's): [label, run], or null. */
  const menuItem = () => stickyPath || !offers() ? null : [live ? 'Stop recording' : 'Record here', recordHere];

  // ---- what the recorder says ----

  const title = r => r.note.split('/').pop().replace(/\.md$/i, '');
  function heard(r) {
    if (r.rescued) return rescued(r);
    if (['done', 'failed', 'kept'].includes(r.state)) {
      live = null;
      redraw(); header();
      if (r.state !== 'done' && !stickyPath) notice(r.error || 'Nothing was recorded.', true);
      return;
    }
    const known = live && live.file === r.file;
    live = r;
    hear(r);
    if (!known) redraw();
    updateAll(); header();
  }
  /** One that was cut short, finished when TinyNotes started again. */
  function rescued(r) {
    if (live?.file === r.file) live = null;
    redraw(); header();
    if (stickyPath) return;
    if (r.state === 'kept') notice(r.error, true);
    else if (r.state === 'done') {
      const where = here(r) ? 'this note' : `“${title(r)}”`;
      notice(`Your last recording was cut short. What was recorded, ${clock(r.t)}, is saved in ${where}.`, false,
        here(r) || r.library !== state.lib?.root ? null : { label: 'Open', run: () => selectNote(r.note) });
    }
  }
  listen('screenshot-failed', e => { if (!stickyPath) notice(e.payload, true); });
  // The hotkey was pressed, maybe with TinyNotes out of sight: it records in the open note, or a new one.
  listen('record-hotkey', async () => {
    if (stickyPath || live || starting || !state.lib?.chosen || state.lib.missing) return;
    if (!state.note || state.note.readOnly) await createNote('Untitled', true);
    if (await start() === false) invoke('show_main');
  });
  listen('recording', e => heard(e.payload));
  invoke('recording_state').then(r => { if (r && !live) heard(r); }).catch(() => {});
  new MutationObserver(() => scan($('note'))).observe($('note'), { childList: true, subtree: true });
  scan($('note')); header();

  /** Its recording is being removed. */
  function stopPlaying(path) { if (path && playing?.path === path) { player.pause(); player.removeAttribute('src'); playing = null; } }
  const isLive = name => !!live && here() && fileName(live.file) === name;

  return { get live() { return !!live; }, isLive, stopPlaying, redraw, header, playFrom, toggle: () => live ? send('stop') : start(), here: recordHere, menuItem };
})();
window.TinyRecorder = TinyRecorder;
