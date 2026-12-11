// Windows and Linux: Settings, Basics and the welcome guide have no system title bar.
// Their header is the title bar (drag it, double-click to maximize) with a close button.
(() => {
  if (/Mac/.test(navigator.platform)) return;
  document.body.classList.add('own-titlebar');
  let bar = document.querySelector('.settings-header');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'settings-header window-strip';
    bar.dataset.tauriDragRegion = 'deep';
    document.body.prepend(bar);
  }
  const spacer = document.createElement('span');
  spacer.className = 'spacer'; spacer.dataset.tauriDragRegion = 'deep';
  const controls = document.createElement('div');
  controls.id = 'win-controls';
  controls.innerHTML = '<button id="win-close" title="Close" aria-label="Close"><svg viewBox="0 0 10 10"><path d="m0 0 10 10M10 0 0 10"/></svg></button>';
  controls.firstChild.onclick = () => window.__TAURI__.window?.getCurrentWindow?.().close();
  bar.append(spacer, controls);
})();
