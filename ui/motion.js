// Motion: short and quiet, the same in TinyTasks and TinyNotes, and off when the computer asks
// for reduced motion. Rows glide to their new places instead of jumping, new rows fade in, and a
// view that changes as a whole fades in once.
window.motion = (() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const ease = 'cubic-bezier(.2, .8, .3, 1)';
  const on = () => !reduced.matches && !document.hidden;
  const visible = r => r.height > 0 && r.bottom > 0 && r.top < innerHeight;

  // Remembers where each keyed element sits, runs `change` (which redraws them), then slides every
  // element that moved from its old place to its new one and fades in the ones that are new.
  // A nested element only moves by what it moved inside its parent, so nothing slides twice.
  // Long lists skip it: measuring thousands of rows would cost more than the glide is worth.
  function flip(root, selector, key, change, { enter = true, limit = 400 } = {}) {
    if (!on() || !root || !root.isConnected) return change();
    const old = root.querySelectorAll(selector);
    if (old.length > limit) return change();
    const before = new Map();
    for (const el of old) {
      const r = el.getBoundingClientRect();
      if (r.height > 0) before.set(key(el), r.top);
    }
    const result = change();
    if (!before.size) return result;
    const moved = new Map();
    for (const el of root.querySelectorAll(selector)) {
      const k = key(el), r = el.getBoundingClientRect();
      if (r.height === 0) continue;
      if (before.has(k)) moved.set(el, before.get(k) - r.top);
      // Rows that already animate in on their own (like subtopics opening) keep their own motion.
      else if (enter && visible(r) && !el.getAnimations().length) {
        el.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' });
      }
    }
    for (const [el, dy] of moved) {
      const parent = el.parentElement?.closest(selector);
      const own = dy - (parent && moved.has(parent) ? moved.get(parent) : 0);
      if (Math.abs(own) < 1 || Math.abs(own) > innerHeight) continue;
      el.animate([{ transform: `translateY(${own}px)` }, { transform: 'none' }], { duration: 200, easing: ease });
    }
    return result;
  }

  // A whole view arriving: a quick fade, so switching lists or topics doesn't flash. Only content
  // fades: a box with its own background fades its contents instead, so its color never blinks.
  function fadeIn(el, duration = 160) {
    if (!on() || !el) return;
    const bg = getComputedStyle(el);
    if (bg.backgroundColor !== 'rgba(0, 0, 0, 0)' || bg.backgroundImage !== 'none') {
      for (const child of el.children) if (shown(child)) fadeIn(child, duration);
      return;
    }
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: 'ease-out' });
  }

  // A settings page or section arriving: fade in and rise a few pixels.
  function riseIn(el) {
    if (!on() || !el) return;
    el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: ease });
  }

  // Panes showing or hiding move like one physical sheet: the sidebar slides its whole width in or
  // out from the window's left edge, and the panes beside it travel with it on the same curve, so
  // they look attached. The sidebar's shown or hidden state changes at once; only its picture lingers
  // while it slides away.
  const slideCurve = 'cubic-bezier(.32, .72, 0, 1)', SLIDE = 320;
  const shown = el => el.getClientRects().length > 0;
  const leaving = new WeakMap();
  // `band` is the strip of sidebar color in the title bar above the sidebar: it slides with it.
  // `widths` are boxes whose width changes with the panes (a title bar section): they grow or shrink
  // on the same curve, so their right edges keep pace with the panes under them.
  function sidebar(sidebarEl, panes, change, { band, widths = [] } = {}) {
    panes = [panes].flat().filter(Boolean);
    leaving.get(sidebarEl)?.();
    if (!on() || !sidebarEl || !panes.length) return change();
    const wasShown = shown(sidebarEl), from = sidebarEl.getBoundingClientRect(), display = getComputedStyle(sidebarEl).display;
    const bandFrom = band && wasShown ? bandPicture(band) : null;
    const lefts = panes.map(el => shown(el) ? el.getBoundingClientRect().left : null);
    widths = widths.filter(Boolean);
    const oldWidths = widths.map(el => shown(el) ? el.getBoundingClientRect().width : null);
    const result = change();
    const timing = { duration: SLIDE, easing: slideCurve };
    // Panes that were already showing travel by however far they moved; a pane that just appeared
    // rides along with them, so everything moves as one sheet.
    const moves = panes.map((el, i) => !shown(el) ? null : lefts[i] == null ? undefined : lefts[i] - el.getBoundingClientRect().left);
    const sheet = moves.filter(dx => typeof dx === 'number').reduce((a, dx) => Math.abs(dx) > Math.abs(a) ? dx : a, 0);
    const fills = new Map();
    panes.forEach((el, i) => {
      const dx = moves[i] === undefined ? sheet : moves[i];
      if (dx == null || Math.abs(dx) < 1) return;
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], timing);
      // A pane pulled away from the window's edge would uncover what's behind it; fill that with the
      // color of the last pane in the row while they travel.
      if (el.parentElement) fills.set(el.parentElement, getComputedStyle(el).backgroundColor);
    });
    for (const [parent, color] of fills) {
      if (color === 'rgba(0, 0, 0, 0)' || color === getComputedStyle(parent).backgroundColor) continue;
      const saved = parent.style.getPropertyValue('background-color'), priority = parent.style.getPropertyPriority('background-color');
      parent.style.setProperty('background-color', color);
      setTimeout(() => parent.style.setProperty('background-color', saved, priority), SLIDE);
    }
    // When panes open, a box's right edge starts where the panes' edge starts, not at its own old
    // width, so it stays lined up with the panes under it all the way (its old width can be a small
    // floating island that has nothing to do with where the panes are).
    widths.forEach((el, i) => {
      const w = el.getBoundingClientRect().width;
      if (oldWidths[i] == null || !shown(el) || Math.abs(w - oldWidths[i]) < 1) return;
      const start = sheet < 0 ? Math.max(0, w + sheet) : oldWidths[i];
      el.animate([{ width: `${start}px`, flexBasis: 'auto', boxSizing: 'border-box' }, { width: `${w}px`, flexBasis: 'auto', boxSizing: 'border-box' }], timing);
    });
    const nowShown = shown(sidebarEl);
    if (!wasShown && nowShown) {
      // It rides with the panes: when the list opens with it, they travel further than its own
      // width, and it starts that far back so its edge stays on the list's edge.
      const off = Math.min(-sidebarEl.getBoundingClientRect().right, sheet);
      sidebarEl.animate([{ transform: `translateX(${off}px)` }, { transform: 'none' }], timing);
      if (band) slideBand(band, bandPicture(band), [`translateX(${off}px)`, 'none'], timing, true);
    } else if (wasShown && !nowShown) {
      if (bandFrom) slideBand(band, bandFrom, ['none', `translateX(${-from.right}px)`], timing, false);
      // Keep drawing the sidebar where it was, out of the layout, while it slides off the edge.
      const saved = sidebarEl.getAttribute('style');
      sidebarEl.style.cssText += `;display:${display}!important;position:fixed!important;left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;margin:0;z-index:30;pointer-events:none`;
      const slide = sidebarEl.animate([{ transform: 'none' }, { transform: `translateX(${-from.right}px)` }], timing);
      const restore = () => {
        if (leaving.get(sidebarEl) !== restore) return;
        leaving.delete(sidebarEl); slide.cancel();
        if (saved == null) sidebarEl.removeAttribute('style'); else sidebarEl.setAttribute('style', saved);
      };
      leaving.set(sidebarEl, restore);
      slide.finished.then(restore, restore);
    }
    return result;
  }

  // The band's look and place, so a stand-in can be drawn for it while it slides.
  function bandPicture(band) {
    const r = band.getBoundingClientRect(), cs = getComputedStyle(band);
    return r.width ? { r, background: cs.background } : null;
  }
  // A plain stand-in in the band's colors slides behind the title bar's buttons (z-index -1 inside
  // the band's parent, above that parent's own background), so the buttons themselves never move. While a shown band's stand-in slides in, the
  // real band's own color is held back.
  function slideBand(band, picture, frames, timing, entering) {
    const header = band.parentElement;
    if (!picture || !header) return;
    const h = header.getBoundingClientRect(), cs = getComputedStyle(header);
    const headerStyle = header.getAttribute('style'), bandStyle = band.getAttribute('style');
    if (cs.position === 'static') header.style.position = 'relative';
    if (cs.zIndex === 'auto') header.style.zIndex = '0';
    const ghost = document.createElement('div');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.cssText = `position:absolute;left:${picture.r.left - h.left}px;top:${picture.r.top - h.top}px;width:${picture.r.width}px;height:${picture.r.height}px;z-index:-1;pointer-events:none;background:${picture.background}`;
    header.prepend(ghost);
    if (entering) { band.style.setProperty('background', 'transparent', 'important'); band.style.setProperty('border-color', 'transparent', 'important'); }
    const done = () => {
      ghost.remove();
      if (headerStyle == null) header.removeAttribute('style'); else header.setAttribute('style', headerStyle);
      if (entering) { if (bandStyle == null) band.removeAttribute('style'); else band.setAttribute('style', bandStyle); }
    };
    ghost.animate(frames.map(transform => ({ transform })), timing).finished.then(done, done);
  }

  return { on, flip, fadeIn, riseIn, sidebar };
})();
