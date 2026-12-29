// The small bar beside the area a clip records (src/capture.rs shows and closes it).
(() => {
  const { invoke } = window.__TAURI__.core, { clock, make, button } = TinyRecorderBar;
  const bar = document.getElementById('bar'), time = make('rec-time');
  const stop = button('rec-button', '', '<b></b>Stop clip', () => { stop.disabled = true; invoke('stop_clip'); });
  time.textContent = clock(0);
  for (const e of [time, bar]) e.setAttribute('data-tauri-drag-region', '');
  bar.replaceChildren(make('rec-dot'), time, stop);
  const heard = r => {
    if (r?.clip == null) return;
    const t = clock(r.clip);
    if (time.textContent !== t) time.textContent = t;
    bar.classList.toggle('paused', r.state === 'paused');
  };
  window.__TAURI__.event.listen('recording', e => heard(e.payload));
  invoke('recording_state').then(heard).catch(() => {});
  document.addEventListener('contextmenu', e => e.preventDefault());
})();
