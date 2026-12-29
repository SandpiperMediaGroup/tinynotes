// Marks what a screenshot or a clip takes, in a picture of the screen from the moment it was asked for: drag
// an area, or click for the whole screen, choose which of the two it is, then Start. The area can be moved
// and resized until then.
(() => {
  const { invoke, convertFileSrc } = window.__TAURI__.core, { emit, listen } = window.__TAURI__.event;
  const $ = id => document.getElementById(id);
  const me = location.search + Math.random();
  const img = $('screen'), box = $('area'), actions = $('pick-actions');
  const SMALL = 5; // a click that slips isn't a drag
  let area = null, drag = null, over = false; // area: { x, y, w, h } in the page

  // What it was the last time.
  let clip = false;
  try { clip = localStorage.getItem('snip') === 'clip'; } catch { /* it starts with a screenshot */ }
  const icon = TinyRecorderBar.icon;
  $('still').innerHTML = icon(TinyRecorderBar.CAMERA) + 'Screenshot';
  $('clip').innerHTML = icon(TinyRecorderBar.FILM) + 'Clip';
  $('cancel').innerHTML = icon('M6 6l12 12M18 6 6 18');
  function choose(on) {
    clip = on;
    for (const [id, is] of [['still', !on], ['clip', on]]) { $(id).setAttribute('aria-checked', is); $(id).tabIndex = is ? 0 : -1; }
    try { localStorage.setItem('snip', on ? 'clip' : 'still'); } catch { /* only for next time */ }
  }
  choose(clip);
  const wide = () => document.documentElement.clientWidth, high = () => document.documentElement.clientHeight;
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const all = () => ({ x: 0, y: 0, w: wide(), h: high() }), whole = a => a.w >= wide() && a.h >= high();
  /** The marked area in the picture's own pixels. */
  const pixels = a => {
    const kx = img.naturalWidth / wide(), ky = img.naturalHeight / high();
    const x = Math.round(a.x * kx), y = Math.round(a.y * ky);
    return { x, y, width: Math.round((a.x + a.w) * kx) - x, height: Math.round((a.y + a.h) * ky) - y };
  };

  function draw() {
    box.hidden = $('shade').hidden = !area;
    $('shade').hidden = !!area; // the area's own shadow dims the rest
    actions.hidden = !area || drag?.fresh;
    if (!area) return;
    Object.assign(box.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px` });
    const p = pixels(area);
    $('area-size').textContent = `${p.width} × ${p.height}`;
    $('area-size').classList.toggle('inside', area.y < 28);
    // Under the area, or in it where there's no room below.
    const w = actions.offsetWidth, h = actions.offsetHeight, below = area.y + area.h + 14;
    actions.style.left = `${clamp(area.x + area.w / 2 - w / 2, wide() - w - 8)}px`;
    actions.style.top = `${below + h + 8 <= high() ? below : area.y - h - 34 >= 8 ? area.y - h - 34 : area.y + area.h - h - 14}px`;
  }

  function finish() {
    if (over) return;
    over = true;
    const d = new Date(), two = n => String(n).padStart(2, '0');
    const name = `${clip ? 'Clip' : 'Screenshot'} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
    invoke(clip ? 'record_clip' : 'finish_screenshot', { area: area && !whole(area) ? pixels(area) : null, name });
  }
  const cancel = () => { if (!over) { over = true; invoke('cancel_screenshot'); } };
  $('still').onclick = () => choose(false);
  $('clip').onclick = () => choose(true);
  $('start').onclick = finish;
  $('cancel').onclick = cancel;

  document.addEventListener('pointerdown', e => {
    if (e.button || over || e.target.closest('#pick-actions')) return;
    e.preventDefault();
    const edge = e.target.dataset?.edge || (e.target.closest('#area') && !whole(area) ? 'move' : '');
    drag = { x: e.clientX, y: e.clientY, from: area, edge, fresh: !edge };
    document.documentElement.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!(e.buttons & 1)) return end(e); // let go outside
    const x = clamp(e.clientX, wide()), y = clamp(e.clientY, high()), dx = x - drag.x, dy = y - drag.y, f = drag.from;
    if (drag.edge === 'move') area = { ...f, x: clamp(f.x + dx, wide() - f.w), y: clamp(f.y + dy, high() - f.h) };
    else {
      if (!drag.moved && Math.hypot(dx, dy) < SMALL) return;
      if (!drag.moved && drag.fresh) emit('pick-here', me); // an area on another screen goes
      drag.moved = true;
      // Two opposite corners; dragging one past the other turns the area around.
      let [x1, y1, x2, y2] = drag.fresh ? [drag.x, drag.y, x, y] : [f.x, f.y, f.x + f.w, f.y + f.h];
      if (drag.edge.includes('w')) x1 = clamp(x1 + dx, wide());
      if (drag.edge.includes('e')) x2 = clamp(x2 + dx, wide());
      if (drag.edge.includes('n')) y1 = clamp(y1 + dy, high());
      if (drag.edge.includes('s')) y2 = clamp(y2 + dy, high());
      area = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.max(1, Math.abs(x2 - x1)), h: Math.max(1, Math.abs(y2 - y1)) };
    }
    draw();
  });
  function end() {
    if (!drag) return;
    const click = drag.fresh && !drag.moved, had = drag.from;
    drag = null;
    // The whole screen, or beside an area: start over.
    if (click) { area = had && !whole(had) ? null : all(); if (area) emit('pick-here', me); }
    draw();
  }
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && !e.repeat && !e.target.closest('button')) { e.preventDefault(); finish(); }
    else if (/^Arrow(Left|Right)$/.test(e.key) && area) { e.preventDefault(); choose(e.key === 'ArrowRight'); if (e.target.closest('#pick-kind')) $(clip ? 'clip' : 'still').focus(); }
  });
  listen('pick-here', e => { if (e.payload !== me) { area = drag = null; draw(); } });

  img.onload = () => { draw(); invoke('pick_ready'); };
  img.onerror = cancel;
  img.src = convertFileSrc('', 'screen');
})();
