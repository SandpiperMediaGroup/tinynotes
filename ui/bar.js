// The recording's bar over other apps (src/capture.rs shows and hides it).
(() => {
  const { invoke } = window.__TAURI__.core;
  let problem = '', until = 0;
  const failed = e => { problem = String(e || ''); until = Date.now() + 8000; if (last) update(last, problem); };
  const update = TinyRecorderBar.draw(document.getElementById('bar'),
    action => invoke('control_recording', { action }).catch(failed),
    () => invoke('take_screenshot').catch(failed),
    on => invoke(on ? 'stop_clip' : 'take_screenshot', on ? {} : { clip: true }).catch(failed));
  let last = null;
  const heard = r => {
    if (!r || ['done', 'failed', 'kept'].includes(r.state)) return;
    last = r;
    TinyRecorderBar.hear(r);
    if (Date.now() > until) problem = '';
    update(r, problem);
  };
  window.__TAURI__.event.listen('recording', e => heard(e.payload));
  window.__TAURI__.event.listen('screenshot-failed', e => failed(e.payload));
  invoke('recording_state').then(heard).catch(() => {});
  document.addEventListener('contextmenu', e => e.preventDefault());
})();
