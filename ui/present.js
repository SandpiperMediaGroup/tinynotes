// The slide window: presents a Marp deck (a note with `marp: true`) full screen. Read-only:
// it renders the note with Marp (ui/vendor/marp.js) and never writes to it.
const { invoke, convertFileSrc } = window.__TAURI__?.core || {};
const { listen } = window.__TAURI__?.event || {};
const $ = id => document.getElementById(id);

let path = decodeURIComponent(location.hash.slice(1));
let slides = [];
let index = 0;
let raw = null;

const marp = new MarpCore.Marp({
  script: false, // the SVG polyfill comes from the bundle (observe below)
  math: { lib: 'katex', katexFontPath: 'vendor/katex/' },
  // Emoji stay as text: Twemoji images would come from the web.
  emoji: { shortcode: true, unicode: false },
});
let stopPolyfill = null;

function message(text) {
  $('present-message').textContent = text;
  $('present-message').hidden = !text;
}

async function load(keepPlace) {
  let note;
  try { note = await invoke('read_note', { path }); }
  catch { slides = []; $('deck').innerHTML = ''; message('This note could not be opened. Press Esc to go back.'); update(); return; }
  if (keepPlace && note.raw === raw) return;
  raw = note.raw;
  document.title = `${note.title} — TinyNotes`;
  const { html, css } = marp.render(raw);
  // Built-in themes ask for web fonts; slides keep to the fonts on this computer, so nothing loads from the web.
  $('marp-css').textContent = css.replace(/@import\s+(url\()?["']?https?:[^;]*;/gi, '');
  $('deck').innerHTML = html;
  stopPolyfill?.();
  stopPolyfill = MarpCore.observe?.($('deck')) || null;
  slides = [...$('deck').querySelectorAll('svg[data-marpit-svg]')];
  message(slides.length ? '' : 'This deck has no slides yet.');
  fixImages();
  go(keepPlace ? index : 0);
}

// Pictures in a deck are usually beside the note: point them at the file, as notes do.
const found = new Map();
function local(ref) {
  return ref && !/^(https?:|data:|blob:|asset:|#)/i.test(ref);
}
async function fileUrl(ref) {
  const target = decodeURI(ref);
  const key = `${path}\n${target}`;
  if (!found.has(key)) found.set(key, invoke('resolve_image', { note: path, target }).catch(() => null));
  const p = await found.get(key);
  return p ? (convertFileSrc && !/^data:/.test(p) ? convertFileSrc(p) : p) : null;
}
function fixImages() {
  for (const img of $('deck').querySelectorAll('img[src]')) {
    const ref = img.getAttribute('src');
    if (local(ref)) fileUrl(ref).then(u => { if (u) img.src = u; });
  }
  for (const el of $('deck').querySelectorAll('[style*="url("]')) {
    const style = el.getAttribute('style');
    const refs = [...style.matchAll(/url\((["']?)(.*?)\1\)/g)].map(m => m[2]).filter(local);
    if (!refs.length) continue;
    Promise.all(refs.map(fileUrl)).then(urls => {
      let s = el.getAttribute('style');
      refs.forEach((r, i) => { if (urls[i]) s = s.split(r).join(urls[i]); });
      el.setAttribute('style', s);
    });
  }
}

function go(n) {
  index = Math.max(0, Math.min(n, slides.length - 1));
  slides.forEach((s, i) => s.classList.toggle('current', i === index));
  update();
}
function update() {
  $('present-count').textContent = slides.length ? `${index + 1} / ${slides.length}` : '';
  $('present-prev').disabled = index <= 0;
  $('present-next').disabled = index >= slides.length - 1;
}
const next = () => go(index + 1);
const prev = () => go(index - 1);
const close = () => invoke('close_presentation').catch(() => window.close());

document.addEventListener('keydown', e => {
  if (e.altKey) return;
  const k = e.key;
  if (k === 'Escape' || ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'w')) { e.preventDefault(); close(); return; }
  if (e.metaKey || e.ctrlKey) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(k)) { e.preventDefault(); e.shiftKey && k === ' ' ? prev() : next(); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(k)) { e.preventDefault(); prev(); }
  else if (k === 'Home') { e.preventDefault(); go(0); }
  else if (k === 'End') { e.preventDefault(); go(slides.length - 1); }
});

// A click on the slide moves on; links open in the browser instead.
$('deck').addEventListener('click', e => {
  const a = e.target.closest('a[href]');
  if (a) {
    e.preventDefault();
    const href = a.getAttribute('href');
    if (/^(https?|mailto):/i.test(href)) invoke('open_link', { url: href }).catch(() => {});
    return;
  }
  next();
});
$('deck').addEventListener('contextmenu', e => { e.preventDefault(); prev(); });
$('present-prev').onclick = prev;
$('present-next').onclick = next;
$('present-close').onclick = close;

// Controls and the pointer show while the mouse moves, and hide when it rests.
let idleTimer = 0;
function wake() {
  document.body.classList.add('active');
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if ($('present-bar').matches(':hover')) return wake();
    document.body.classList.remove('active');
    document.body.classList.add('idle');
  }, 2200);
}
document.addEventListener('mousemove', wake);

// Edits made while presenting (here, in another app or by an agent) show up on the same slide.
listen?.('notes-changed', e => {
  const paths = e.payload?.paths;
  if (!paths || paths.includes(path)) load(true);
});
listen?.('present-note', e => { path = e.payload; raw = null; load(false); });

load(false);
