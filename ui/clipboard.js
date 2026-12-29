// Copying notes as rich text, so they paste into OneNote, Word, Outlook, Teams and mail with
// their formatting instead of as Markdown symbols.
//
// The clipboard gets two versions: HTML for apps that take formatting, and the Markdown itself
// for plain-text places (and for pasting back into TinyNotes or Obsidian). The HTML is plain and
// semantic (headings, lists, tables, links) with a few inline styles, because OneNote and Word
// ignore classes and style sheets.
(() => {
  const M = window.TinyMarkdown;
  const esc = s => M.esc(s);

  // Styles OneNote and Word keep when pasting. Fonts are left alone so the text takes the
  // destination's own font.
  const CODE = 'font-family:Consolas,Menlo,monospace';
  const CELL = 'border:1px solid #a6a6a6;padding:4px 8px;vertical-align:top';

  /**
   * Clean, portable HTML for some Markdown.
   * `image(ref)` may return a src (a data: URI) for an embedded image, or null to show its name.
   */
  async function html(md, { image } = {}) {
    const box = build(md);
    await images(box, image);
    return box.innerHTML;
  }

  /** The same without waiting: images stored beside notes appear as their file names. */
  function htmlNow(md) {
    const box = build(md);
    for (const img of [...box.querySelectorAll('img')]) {
      if (/^https?:\/\//i.test(img.dataset.ref || '')) img.setAttribute('src', img.dataset.ref);
      else img.replaceWith(document.createTextNode(img.dataset.ref || img.alt || ''));
    }
    return strip(box).innerHTML;
  }

  /** True when some Markdown embeds an image file from the notes folder. */
  function hasLocalImages(md) {
    const box = build(md);
    return [...box.querySelectorAll('img')].some(img => !/^https?:\/\//i.test(img.dataset.ref || ''));
  }

  // Built in a document of its own that loads nothing, so copying a note with a web image
  // doesn't fetch it (the app that gets the paste decides that).
  const inert = document.implementation.createHTMLDocument('');

  // Import only text and supported formatting. Never attach clipboard nodes to the page
  // or trust editor-specific classes, attributes or data-md from another application.
  function fromHtml(html) {
    if (!html || html.includes('<!--TinyNotes-->')) return '';
    const box = inert.createElement('div');
    box.innerHTML = html;
    for (const el of box.querySelectorAll('script,style,link,meta,title,iframe,object,svg,template,[hidden]')) el.remove();
    if (box.querySelector('table,pre')) return ''; // keep the literal text / spreadsheet path
    let formatted = false;
    // Google Docs wraps everything it copies in a <b> that isn't bold.
    for (const el of [...box.querySelectorAll('b,strong')]) if (/^(normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...el.childNodes);
    const boxOf = li => {
      if (li.getAttribute('role') === 'checkbox') return li.getAttribute('aria-checked') === 'true';
      const input = li.querySelector('input[type="checkbox"]');
      if (!input || input.closest('li') !== li) return null;
      const on = input.hasAttribute('checked');
      input.remove();
      return on;
    };
    const tasks = new Map([...box.querySelectorAll('li')].map(li => [li, boxOf(li)]).filter(([, on]) => on != null));
    for (const li of box.querySelectorAll('li')) while (li.firstChild?.nodeType === 3 && !li.firstChild.nodeValue.trim()) li.firstChild.remove();
    for (const el of [...box.querySelectorAll('*')]) {
      const tag = el.localName;
      const href = el.getAttribute('href')?.trim();
      const { fontWeight, fontStyle } = el.style, struck = /line-through/.test(el.style.textDecoration || el.style.textDecorationLine);
      const word = tag === 'p' && (/MsoListParagraph/i.test(el.className) || /mso-list:/i.test(el.getAttribute('style')));
      const heading = tag === 'p' && el.className.match(/MsoHeading([1-6])/i);
      for (const attr of [...el.attributes]) if (attr.name !== 'start') el.removeAttribute(attr.name);
      if (tag === 'a') {
        if (!/^(https?:\/\/|mailto:)/i.test(href) || /[\x00-\x1f]/.test(href)) {
          el.replaceWith(...el.childNodes); continue;
        }
        el.setAttribute('href', href.replace(/[ ()]/g, c => '%' + c.charCodeAt(0).toString(16)));
        formatted = true;
      }
      if (/^(h[1-6]|strong|b|i|em|ul|ol|code|s|del)$/.test(tag)) formatted = true;
      if (word) el.dataset.list = 'true';
      if (heading) el.dataset.heading = heading[1];
      if (word || heading) formatted = true;
      if (tag === 'span') {
        for (const name of [fontStyle === 'italic' && 'em', (fontWeight === 'bold' || +fontWeight >= 600) && 'strong', struck && 's']) {
          if (!name) continue;
          const wrap = inert.createElement(name);
          wrap.append(...el.childNodes); el.append(wrap); formatted = true;
        }
      }
    }
    if (!formatted) return '';
    for (const [li, on] of tasks) { li.className = 'task'; li.dataset.checked = String(on); if (li.firstChild?.nodeType === 3) li.firstChild.nodeValue = li.firstChild.nodeValue.trimStart(); }
    const out = [];
    let previousList = false;
    function emit(text, list = false) {
      if (!text.trim()) return;
      if (out.length) out.push(list && previousList ? '\n' : '\n\n');
      out.push(text.trim());
      previousList = list;
    }
    function visit(parent) {
      const inline = inert.createElement('span');
      const flush = () => { emit(M.inlineMd(inline)); inline.replaceChildren(); };
      for (const node of [...parent.childNodes]) {
        if (node.nodeType !== 1 || !node.matches('p,div,section,article,main,h1,h2,h3,h4,h5,h6,ul,ol,blockquote')) {
          inline.append(node); continue;
        }
        flush();
        if (node.matches('div,section,article,main')) visit(node);
        else if (node.dataset.list) {
          const s = M.inlineMd(node).trim();
          emit(/^\d+[.)]\s/.test(s) ? s : '- ' + s.replace(/^(?:[•·§▪\uf0b7-]\s*|o\s+)/, ''), true);
        } else if (node.dataset.heading) emit('#'.repeat(+node.dataset.heading) + ' ' + M.inlineMd(node).trim());
        else emit(M.toMd(node));
      }
      flush();
    }
    visit(box);
    return out.join('');
  }
  function build(md) {
    const box = inert.createElement('div');
    box.innerHTML = M.split(md).blocks.map(b => M.render(b)).join('');
    return clean(box);
  }

  async function images(root, image) {
    for (const img of [...root.querySelectorAll('img')]) {
      const ref = img.dataset.ref;
      let src = null;
      if (/^https?:\/\//i.test(ref || '')) src = ref;
      else if (image && ref) { try { src = await image(ref); } catch { src = null; } }
      if (!src) { img.replaceWith(document.createTextNode(ref || img.alt || '')); continue; }
      img.setAttribute('src', src);
    }
    return strip(root);
  }

  function clean(root) {
    // Read-only wrappers the editor draws around tables, callouts and embeds.
    for (const el of [...root.querySelectorAll('.opaque')]) el.replaceWith(...el.childNodes);

    for (const el of [...root.querySelectorAll('.raw-inline, .tag')]) {
      el.replaceWith(document.createTextNode(el.dataset.text ?? el.textContent));
    }
    for (const el of [...root.querySelectorAll('.embed:not(.embed-img)')]) el.replaceWith(document.createTextNode(el.textContent));
    for (const el of [...root.querySelectorAll('.embed-img')]) el.replaceWith(...el.childNodes);

    // Links: real links keep their address; wikilinks become plain text (they mean nothing elsewhere).
    for (const a of [...root.querySelectorAll('a')]) {
      if (a.classList.contains('wikilink')) { a.replaceWith(...a.childNodes); continue; }
      const href = a.dataset.href || '';
      if (/^(https?:|mailto:)/i.test(href)) a.setAttribute('href', href);
      else { a.replaceWith(...a.childNodes); }
    }

    // Checklists: a box character in front of the item, since a pasted checkbox isn't kept.
    for (const li of [...root.querySelectorAll('li.task')]) {
      li.querySelector(':scope > .check')?.remove();
      li.insertBefore(document.createTextNode(li.dataset.checked === 'true' ? '☑ ' : '☐ '), li.firstChild);
      if (li.dataset.checked === 'true') {
        // Keep nested lists outside the strike-through.
        const s = document.createElement('s');
        for (const n of [...li.childNodes]) if (!(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))) s.appendChild(n);
        li.insertBefore(s, li.firstChild);
      }
    }

    // Callouts read as a quote with a bold title.
    for (const c of [...root.querySelectorAll('.callout')]) {
      const q = document.createElement('blockquote');
      const title = c.querySelector('.callout-title');
      const b = document.createElement('b');
      b.textContent = title?.textContent || '';
      q.appendChild(b);
      const rest = title?.nextElementSibling;
      if (rest && rest.textContent.trim()) { q.appendChild(document.createElement('br')); q.append(...rest.childNodes); }
      c.replaceWith(q);
    }

    for (const t of root.querySelectorAll('table')) {
      t.setAttribute('border', '1');
      t.setAttribute('cellpadding', '4');
      t.setAttribute('style', 'border-collapse:collapse;margin:0 0 12px');
      for (const c of t.querySelectorAll('th, td')) c.setAttribute('style', CELL + (c.tagName === 'TH' ? ';font-weight:bold' : ''));
    }
    for (const pre of root.querySelectorAll('pre')) pre.setAttribute('style', CODE);
    for (const code of root.querySelectorAll('code')) if (!code.closest('pre')) code.setAttribute('style', CODE);
    for (const m of [...root.querySelectorAll('mark')]) {
      const span = document.createElement('span');
      span.setAttribute('style', 'background-color:#ffff00');
      span.append(...m.childNodes);
      m.replaceWith(span);
    }
    for (const q of root.querySelectorAll('blockquote')) q.setAttribute('style', 'margin:0 0 0 12px;padding-left:10px;border-left:3px solid #c8c8c8');

    return root;
  }

  // Nothing app-only goes along.
  function strip(root) {
    for (const el of root.querySelectorAll('*')) {
      for (const a of [...el.attributes]) {
        if (a.name === 'class' || a.name === 'contenteditable' || a.name === 'draggable' || a.name.startsWith('data-')) el.removeAttribute(a.name);
      }
    }
    return root;
  }

  /** A whole note: its title as a heading, then the body. */
  async function noteHtml(title, body, opts) {
    const inner = await html(stripTitle(body, title), opts);
    return `<h1>${esc(title)}</h1>${inner}<!--TinyNotes-->`;
  }

  /** Drops a first "# Title" line that only repeats the note's title. */
  function stripTitle(body, title) {
    const m = body.match(/^\s*#\s+(.+?)\s*#*\s*(\n|$)/);
    return m && m[1].trim().toLowerCase() === String(title || '').trim().toLowerCase() ? body.slice(m[0].length).replace(/^\n+/, '') : body;
  }

  /** The Markdown that goes with a whole note on the clipboard. */
  function noteText(title, body) {
    return `# ${title}\n\n${stripTitle(body, title).trim()}\n`;
  }

  window.TinyClipboard = { html, htmlNow, fromHtml, hasLocalImages, noteHtml, noteText, stripTitle };
})();
