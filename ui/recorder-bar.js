// The bar of a running recording: time, sound, Pause, the snip button and Stop. The note draws it where
// the recording is, and bar.html draws the same one over other apps.
window.TinyRecorderBar = (() => {
  const icon = (d, solid) => `<svg viewBox="0 0 24 24" aria-hidden="true"${solid ? ' class="solid"' : ''}><path d="${d}"/></svg>`;
  const CAMERA = 'M4 8.5A1.5 1.5 0 0 1 5.5 7h2L9 5h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM15 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0z';
  const FILM = 'M4 8a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 15 8v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 4 16zM15 10.7l5-2.7v8l-5-2.7';
  const SNIP = 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M9 12h6M12 9v6';
  const LEVELS = 72;

  const clock = secs => {
    const s = Math.max(0, Math.floor(secs || 0)), two = n => String(n).padStart(2, '0');
    return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  };
  const make = (cls, tag = 'span') => { const e = document.createElement(tag); e.className = cls; return e; };
  function button(cls, label, html, run) {
    const b = make(cls, 'button');
    b.type = 'button';
    b.innerHTML = html;
    if (label) b.setAttribute('aria-label', label);
    b.onclick = run;
    return b;
  }

  /** The last moments of sound, one number from 0 to 1 for each event. */
  const levels = [];
  function hear(r) {
    if (r.state === 'recording') { levels.push(Math.min(1, Math.sqrt(r.level || 0))); if (levels.length > LEVELS) levels.shift(); }
  }

  /** Fills `el`. `send` passes on pause, resume and stop, `snip` is for a screenshot or clip
   * and `cut` stops the clip that's running. Returns a function that shows a recording, with
   * `problem` in place of the sound if there is one to tell. */
  function draw(el, send, snip, cut) {
    el.classList.add('note-rec', 'rec-live');
    const time = make('rec-time'), text = document.createTextNode(''), wave = make('rec-wave'), message = make('rec-message');
    time.append(text);
    for (let i = 0; i < LEVELS; i++) wave.append(document.createElement('i'));
    const pause = button('rec-icon', 'Pause', icon('M9 6v12M15 6v12'), () => send('pause'));
    const resume = button('rec-button', '', icon('M8 5v14l11-7z') + 'Resume', () => send('resume'));
    const frame = button('rec-icon', 'Screenshot or clip', icon(SNIP), snip);
    const end = button('rec-button', '', '<b></b>Stop clip', cut);
    const stop = button('rec-button', '', '<b></b>Stop', () => {
      // It comes up right where Stop clip was: the second half of a double click isn't for this one.
      if (performance.now() - cutAt < 700) return;
      stop.disabled = true; send('stop');
    });
    let cutAt = -1e4; // when a clip was last running
    message.setAttribute('role', 'status');
    el.replaceChildren(make('rec-dot'), time, wave, message, pause, resume, frame, end, stop);
    return (r, problem = '') => {
      const paused = r.state === 'paused', saving = r.state === 'saving';
      problem = saving ? '' : problem || r.error || (r.silent ? 'Can’t hear anything. Is the microphone muted?' : '');
      const t = saving ? 'Saving' : (paused ? 'Paused at ' : '') + clock(r.t);
      if (text.data !== t) text.data = t;
      el.classList.toggle('paused', paused || saving);
      el.classList.toggle('bad', !!r.error && !saving);
      if (message.textContent !== problem) message.textContent = problem;
      message.hidden = !problem; wave.hidden = !!problem;
      pause.hidden = paused || saving || !!r.error; resume.hidden = !paused; stop.hidden = saving;
      const filming = r.clip != null;
      // Only the clip can be stopped until it's done, so that doesn't end the recording by mistake.
      if (filming) { stop.hidden = true; cutAt = performance.now(); }
      frame.hidden = saving || filming; end.hidden = saving || !filming;
      for (let i = 0; i < LEVELS; i++) wave.children[i].style.height = `${Math.max(3, Math.round((levels[levels.length - LEVELS + i] || 0) * 26))}px`;
    };
  }
  return { icon, clock, make, button, levels, hear, draw, CAMERA, FILM };
})();
