// Scrollbars stay thin and show only while something scrolls, like macOS overlay scrollbars.
// The pane being scrolled gets `is-scrolling` for a moment; style.css draws the thumb then.
(() => {
  const timers = new WeakMap();
  document.addEventListener('scroll', event => {
    const el = event.target === document ? document.scrollingElement : event.target;
    if (!(el instanceof Element)) return;
    el.classList.add('is-scrolling');
    clearTimeout(timers.get(el));
    timers.set(el, setTimeout(() => el.classList.remove('is-scrolling'), 900));
  }, { capture: true, passive: true });
})();
