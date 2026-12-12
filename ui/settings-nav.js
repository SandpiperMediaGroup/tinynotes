// Settings sections: a sidebar of sections, and the chosen section's settings beside it.
// Generic on purpose so TinyTasks can use the same file: buttons with data-section in
// .settings-nav, and a .settings-page with id "<section>-page" for each. Remembers the last section.
(() => {
  const nav = document.querySelector('.settings-nav');
  if (!nav) return;
  const buttons = [...nav.querySelectorAll('[data-section]')];
  const body = document.querySelector('.settings-body');
  const storeKey = 'settings-section';
  let current = null, shown = false;
  function show(id, { focus = false } = {}) {
    const button = buttons.find(b => b.dataset.section === id) || buttons[0];
    if (!button) return null;
    current = button.dataset.section;
    for (const b of buttons) {
      const on = b === button;
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      const page = document.getElementById(`${b.dataset.section}-page`);
      if (page) {
        if (on && page.hidden && shown) window.motion?.riseIn(page);
        page.hidden = !on;
      }
    }
    shown = true;
    if (body) body.scrollTop = 0;
    if (focus) button.focus();
    try { localStorage.setItem(storeKey, current); } catch {}
    document.dispatchEvent(new CustomEvent('settingssection', { detail: current }));
    return current;
  }
  for (const b of buttons) {
    // Narrow windows hide the labels, so keep each section's name on its button.
    const label = b.querySelector('.label')?.textContent.trim();
    if (label) { b.setAttribute('aria-label', label); }
    b.addEventListener('click', () => show(b.dataset.section));
  }
  nav.addEventListener('keydown', e => {
    const i = buttons.indexOf(document.activeElement);
    if (i < 0) return;
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    show(buttons[(next + buttons.length) % buttons.length].dataset.section, { focus: true });
  });
  let saved = null;
  try { saved = localStorage.getItem(storeKey); } catch {}
  show(buttons.some(b => b.dataset.section === saved) ? saved : buttons[0].dataset.section);
  window.settingsNav = { show, get current() { return current; } };
})();
