// Scrollbars float over the content and show only while something scrolls, like macOS overlay
// scrollbars, on Mac and Windows alike. style.css hides the native ones, so they take no room
// and nothing moves when one shows. Each pane that scrolls gets a thumb in a fixed layer on top;
// it fades in on scroll or when the pointer nears the pane's edge, and it can be dragged.
(() => {
  const HIDE_AFTER = 900, EDGE = 12, MIN = 28, INSET = 2;
  const bars = new Map();
  let layer = null;

  const isRoot = el => el === document.scrollingElement || el === document.body;
  function box(el) {
    if (el === document.scrollingElement) return { top: 0, left: 0, width: el.clientWidth, height: el.clientHeight };
    const r = el.getBoundingClientRect();
    return { top: r.top + el.clientTop, left: r.left + el.clientLeft, width: el.clientWidth, height: el.clientHeight };
  }
  const overflowsY = el => el.scrollHeight > el.clientHeight + 1;
  const overflowsX = el => el.scrollWidth > el.clientWidth + 1;
  function scrollsY(el) {
    if (!overflowsY(el)) return false;
    if (el === document.scrollingElement) return true;
    const o = getComputedStyle(el).overflowY;
    return o === 'auto' || o === 'scroll';
  }

  function thumb(el, axis) {
    const t = document.createElement('div');
    t.className = `overlay-scrollbar ${axis}`;
    t.addEventListener('pointerdown', e => drag(e, el, axis, t));
    layer.append(t);
    return t;
  }
  // A list or box that closes takes its scrollbar with it at once.
  const gone = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const b = bars.get(target);
      if (b && b.y.matches('.visible') | b.x.matches('.visible') && target.getClientRects().length) place(target, b); // the window or pane was resized
      else if (b && !target.getClientRects().length) { b.y.classList.remove('visible'); b.x.classList.remove('visible'); }
    }
  });
  function bar(el) {
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'overlay-scrollbars';
      document.body.append(layer);
    }
    let b = bars.get(el);
    if (!b) { b = { y: thumb(el, 'y'), x: thumb(el, 'x'), timer: 0, dragging: false }; bars.set(el, b); gone.observe(el); }
    return b;
  }

  function place(el, b) {
    const r = box(el), color = getComputedStyle(isRoot(el) ? document.body : el).color;
    const y = overflowsY(el), x = overflowsX(el);
    for (const [t, on] of [[b.y, y], [b.x, x]]) { t.style.color = color; t.classList.toggle('visible', on); }
    if (y) {
      const track = r.height - INSET * 2 - (x ? 8 : 0);
      const size = Math.max(MIN, track * el.clientHeight / el.scrollHeight);
      const at = (track - size) * el.scrollTop / (el.scrollHeight - el.clientHeight);
      Object.assign(b.y.style, { top: `${r.top + INSET + at}px`, left: `${r.left + r.width - 10}px`, height: `${size}px` });
      b.y.dataset.track = track - size;
    }
    if (x) {
      const track = r.width - INSET * 2 - (y ? 8 : 0);
      const size = Math.max(MIN, track * el.clientWidth / el.scrollWidth);
      const at = (track - size) * Math.abs(el.scrollLeft) / (el.scrollWidth - el.clientWidth);
      Object.assign(b.x.style, { left: `${r.left + INSET + at}px`, top: `${r.top + r.height - 10}px`, width: `${size}px` });
      b.x.dataset.track = track - size;
    }
  }

  function show(el) {
    if (!el.isConnected) return;
    const b = bar(el);
    place(el, b);
    clearTimeout(b.timer);
    b.timer = setTimeout(() => hide(el), HIDE_AFTER);
  }
  function hide(el) {
    const b = bars.get(el);
    if (!b) return;
    if (b.dragging || b.y.matches(':hover') || b.x.matches(':hover')) { b.timer = setTimeout(() => hide(el), HIDE_AFTER); return; }
    b.y.classList.remove('visible'); b.x.classList.remove('visible');
    if (!el.isConnected) { gone.unobserve(el); b.y.remove(); b.x.remove(); bars.delete(el); }
  }

  function drag(event, el, axis, t) {
    if (event.button !== 0) return;
    event.preventDefault();
    const b = bars.get(el), start = axis === 'y' ? event.clientY : event.clientX;
    const from = axis === 'y' ? el.scrollTop : el.scrollLeft;
    const range = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
    const ratio = range / Math.max(1, Number(t.dataset.track));
    b.dragging = true; t.classList.add('dragging'); t.setPointerCapture(event.pointerId);
    const move = e => {
      const to = from + ((axis === 'y' ? e.clientY : e.clientX) - start) * ratio;
      if (axis === 'y') el.scrollTop = to; else el.scrollLeft = to;
    };
    const end = () => {
      b.dragging = false; t.classList.remove('dragging');
      t.removeEventListener('pointermove', move); show(el);
    };
    t.addEventListener('pointermove', move);
    t.addEventListener('pointerup', end, { once: true });
    t.addEventListener('pointercancel', end, { once: true });
  }

  document.addEventListener('scroll', event => {
    const el = event.target === document ? document.scrollingElement : event.target;
    if (el instanceof Element) show(el);
  }, { capture: true, passive: true });

  // Near the right edge of a pane that scrolls, the thumb shows so it can be grabbed.
  document.addEventListener('pointermove', event => {
    if (event.buttons || !(event.target instanceof Element) || event.target.closest('.overlay-scrollbars')) return;
    for (let el = event.target; el; el = el.parentElement) {
      if (!scrollsY(el)) continue;
      const r = box(el);
      if (event.clientX >= r.left + r.width - EDGE && event.clientX <= r.left + r.width) show(el);
      return;
    }
  }, { passive: true });
})();
