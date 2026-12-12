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

  // A whole view arriving: a quick fade, so switching lists or topics doesn't flash.
  function fadeIn(el, duration = 140) {
    if (!on() || !el) return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: 'ease-out' });
  }

  // A settings page or section arriving: fade in and rise a few pixels.
  function riseIn(el) {
    if (!on() || !el) return;
    el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: ease });
  }

  // Panes showing or hiding: the panes beside them glide over instead of jumping, and a sidebar
  // that appears slides in from the left edge.
  const shown = el => el.getClientRects().length > 0;
  function sidebar(sidebarEl, panes, change) {
    panes = [panes].flat().filter(Boolean);
    if (!on() || !sidebarEl || !panes.length) return change();
    const wasHidden = !shown(sidebarEl), lefts = panes.map(el => shown(el) ? el.getBoundingClientRect().left : null);
    const result = change();
    panes.forEach((el, i) => {
      if (lefts[i] == null || !shown(el)) return;
      const dx = lefts[i] - el.getBoundingClientRect().left;
      if (Math.abs(dx) >= 1) el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 200, easing: ease });
    });
    if (wasHidden && shown(sidebarEl)) {
      sidebarEl.animate([{ opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: ease });
    }
    return result;
  }

  return { on, flip, fadeIn, riseIn, sidebar };
})();
