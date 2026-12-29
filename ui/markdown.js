// Markdown ⇄ editable HTML, block by block.
//
// A note's body is split into top-level blocks, each rendered to an element that remembers its
// original Markdown. When the note is saved, a block whose HTML hasn't changed writes back its
// original text, so notes from Obsidian and other editors keep their exact spelling (list markers,
// emphasis style, spacing) except where the user actually typed. Blocks the editor can't format
// (tables, callouts, HTML, math, embeds) are shown read-only and always written back unchanged.
(() => {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const attr = esc;

  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?/;
  const isBlank = l => /^\s*$/.test(l);

  // Image embeds: Obsidian's ![[photo.png|300]] and Markdown's ![alt](photo.png "title").
  // The app fills in src once it has found the file (see TinyImages in app.js).
  const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  const AUDIO_EXT = /\.(mp3|m4a|wav|ogg|flac)$/i;
  const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
  const imageOf = md => embedOf(md, IMAGE_EXT, true);
  /** A recording's embed, drawn as its playbar (see recorder.js). */
  const audioOf = md => embedOf(md, AUDIO_EXT, false);
  /** A clip's embed, or any other video in the notes folder. */
  const videoOf = md => embedOf(md, VIDEO_EXT, false);
  function embedOf(md, ext, web) {
    let m = md.match(/^!\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]$/);
    if (m) {
      const ref = m[1].trim(), size = (m[2] || '').match(/^(\d+)(?:x(\d+))?$/);
      return ext.test(ref.split('#')[0]) ? { ref, alt: ref.split('/').pop(), width: size ? +size[1] : null } : null;
    }
    m = md.match(/^!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\s*\)$/);
    if (!m) return null;
    const ref = m[2].replace(/^<|>$/g, '');
    const remote = /^https?:\/\//i.test(ref);
    const alt = m[1].replace(/\|\d+(x\d+)?$/, ''), size = m[1].match(/\|(\d+)(?:x\d+)?$/);
    return (remote ? web : ext.test(ref.split(/[?#]/)[0])) ? { ref, alt, width: size ? +size[1] : null } : null;
  }
  function imgTag(img) {
    return `<img class="note-img" data-ref="${attr(img.ref)}" alt="${attr(img.alt || '')}"${img.width ? ` width="${img.width}"` : ''} draggable="false">`;
  }

  // The name shows until the playbar is drawn, and is what's copied as text.
  const audioTag = a => `<span class="note-rec" data-ref="${attr(a.ref)}">${esc(a.alt || a.ref.split('/').pop())}</span>`;

  const videoTag = a => audioTag(a).replace('note-rec', 'note-clip');
  /** Whichever of the two `md` embeds, as its HTML. */
  const mediaTag = md => { const a = audioOf(md), v = !a && videoOf(md); return a ? audioTag(a) : v ? videoTag(v) : null; };

  // A recording and what was captured during it are one block: it starts at the recording's line and
  // ends at this one, which every Markdown app leaves out of sight (transcripts.rs writes it too).
  const REC_END = '<!-- /recording -->';
  const isRecEnd = line => line.trimEnd() === REC_END;
  /** Those blocks: where the recording's line starts, its text, and where the line that ends the block does. */
  function frames(text) {
    const out = [];
    if (!text.includes(REC_END)) return out;
    let at = 0, start = null, fence = '';
    for (const line of text.split('\n')) {
      const f = /^(```+|~~~+)/.exec(line)?.[1];
      if (fence) { if (line.startsWith(fence)) fence = ''; }
      else if (f) fence = f;
      else if (isRecEnd(line)) { if (start) out.push({ ...start, end: at }); start = null; }
      else if (line.startsWith('![') && audioOf(line.trim())) start = { from: at, line: line.trim() };
      at += line.length + 1;
    }
    return out;
  }

  function kindOf(line) {
    if (isRecEnd(line)) return 'recend';
    if (/^#{1,6}\s/.test(line)) return 'heading';
    if (/^(```|~~~)/.test(line)) return 'fence';
    if (/^\$\$/.test(line)) return 'math';
    if (/^ {0,3}([-*_])( *\1){2,}\s*$/.test(line)) return 'rule';
    if (/^>\s?\[!/.test(line)) return 'callout';
    if (/^>/.test(line)) return 'quote';
    if (LIST.test(line) && !/^ {4,}|^\t/.test(line)) return 'list';
    if (/^\s*\|/.test(line)) return 'table';
    if (/^<(?!https?:)[a-zA-Z!/]/.test(line)) return 'html';
    if (/^!\[\[[^\]]+\]\]\s*$/.test(line)) return 'embed';
    if (/^\[\^[^\]]+\]:/.test(line)) return 'footnote';
    if (/^( {4}|\t)/.test(line)) return 'indented';
    return 'para';
  }

  // Splits a body into { lead, blocks: [{kind, src}], seps: [string] } so that
  // body === lead + src0 + sep0 + src1 + sep1 + ... exactly.
  function split(body) {
    const lines = body.split('\n');
    const offs = [];
    let o = 0;
    for (const l of lines) { offs.push(o); o += l.length + 1; }
    const endOf = i => offs[i] + lines[i].length; // end of line i, before its newline
    const ranges = [];
    let i = 0;
    while (i < lines.length) {
      if (isBlank(lines[i])) { i++; continue; }
      const start = i, kind = kindOf(lines[i]);
      if (kind === 'fence') {
        const fence = lines[i].match(/^(```+|~~~+)/)[1];
        i++;
        while (i < lines.length && !lines[i].startsWith(fence)) i++;
        if (i < lines.length) i++;
      } else if (kind === 'math') {
        const oneLine = /^\$\$.+\$\$\s*$/.test(lines[i]);
        i++;
        if (!oneLine) { while (i < lines.length && !/\$\$\s*$/.test(lines[i])) i++; if (i < lines.length) i++; }
      } else if (kind === 'heading' || kind === 'rule' || kind === 'embed' || kind === 'recend') {
        i++;
      } else if (kind === 'quote' || kind === 'callout') {
        while (i < lines.length && /^>/.test(lines[i])) i++;
      } else if (kind === 'table') {
        while (i < lines.length && /^\s*\|/.test(lines[i])) i++;
      } else if (kind === 'list') {
        i++;
        while (i < lines.length && !isBlank(lines[i]) && (LIST.test(lines[i]) || /^\s+\S/.test(lines[i]))) i++;
      } else if (kind === 'html') {
        while (i < lines.length && !isBlank(lines[i])) i++;
      } else if (kind === 'indented') {
        while (i < lines.length && /^( {4}|\t)/.test(lines[i])) i++;
      } else {
        // Paragraphs (and footnote definitions) run until a blank line or another kind of block.
        i++;
        while (i < lines.length && !isBlank(lines[i]) && ['para', 'footnote', 'indented'].includes(kindOf(lines[i]))) i++;
      }
      ranges.push({ kind, from: offs[start], to: endOf(i - 1) });
    }
    const blocks = ranges.map(r => ({ kind: r.kind, src: body.slice(r.from, r.to) }));
    const seps = ranges.map((r, k) => body.slice(r.to, k + 1 < ranges.length ? ranges[k + 1].from : body.length));
    const lead = ranges.length ? body.slice(0, ranges[0].from) : body;
    return { lead, blocks, seps };
  }

  // ---- inline ----

  function inline(md) {
    const out = [];
    let i = 0;
    const text = s => out.push(esc(s));
    while (i < md.length) {
      const rest = md.slice(i);
      let m;
      if ((m = rest.match(/^\\([\\`*_{}\[\]()#+\-.!~=|<>])/))) {
        out.push(`<span class="raw-inline" data-md="${attr(m[0])}" data-text="${attr(m[1])}">${esc(m[1])}</span>`);
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^(`+)([\s\S]*?[^`])\1(?!`)/))) {
        out.push(`<code>${esc(m[2])}</code>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^!\[\[([^\]\n]+)\]\]/)) || (m = rest.match(/^!\[([^\]\n]*)\]\(([^)\n]+)\)/))) {
        const img = imageOf(m[0]), rec = !img && mediaTag(m[0]);
        out.push(rec ? `<span class="embed embed-rec" contenteditable="false" data-md="${attr(m[0])}">${rec}</span>` : img ? `<span class="embed embed-img" contenteditable="false" data-md="${attr(m[0])}">${imgTag(img)}</span>`
          : `<span class="embed" contenteditable="false" data-md="${attr(m[0])}">${esc(m[1] || m[2] || 'embed')}</span>`);
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^\[\[([^\]\n|#]*)(#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/))) {
        const target = m[1] + (m[2] || ''), label = m[3] ?? target;
        out.push(`<a class="wikilink" data-target="${attr(target)}"${m[3] != null ? ' data-label="1"' : ''}>${esc(label)}</a>`);
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^\[([^\]\n]+)\]\(([^)\s]+)(\s+"[^"]*")?\)/))) {
        out.push(`<a class="link" data-href="${attr(m[2])}"${m[3] ? ` data-title="${attr(m[3])}"` : ''}>${inline(m[1])}</a>`);
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^<(https?:\/\/[^>\s]+)>/))) {
        out.push(`<a class="link" data-href="${attr(m[1])}" data-auto="1">${esc(m[1])}</a>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1/))) {
        out.push(`<strong data-m="${m[1]}">${inline(m[2])}</strong>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\1(?![*_\w])/)) && (m[1] === '*' || i === 0 || !/\w/.test(md[i - 1]))) {
        out.push(`<em data-m="${m[1]}">${inline(m[2])}</em>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^~~(?=\S)([\s\S]*?\S)~~/))) {
        out.push(`<s>${inline(m[1])}</s>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^==(?=\S)([\s\S]*?\S)==/))) {
        out.push(`<mark>${inline(m[1])}</mark>`); i += m[0].length; continue;
      }
      if ((m = rest.match(/^\$(?=\S)([^$\n]*?\S)\$(?!\d)/)) || (m = rest.match(/^\[\^[^\]\n]+\]/)) || (m = rest.match(/^<\/?[a-zA-Z][^>\n]*>/))) {
        out.push(`<span class="raw-inline code-ish" contenteditable="false" data-md="${attr(m[0])}">${esc(m[0])}</span>`);
        i += m[0].length; continue;
      }
      if ((m = rest.match(/^#[\p{L}\p{N}_\-\/]+/u)) && (i === 0 || /[\s(]/.test(md[i - 1])) && !/^#\d+$/.test(m[0])) {
        out.push(`<span class="tag">${esc(m[0])}</span>`); i += m[0].length; continue;
      }
      if (md[i] === '\n') { out.push('<br>'); i++; continue; }
      const next = rest.slice(1).search(/[\\`!\[<*_~=$#\n]/);
      const n = next < 0 ? rest.length : next + 1;
      text(rest.slice(0, n));
      i += n;
    }
    return out.join('');
  }

  function inlineMd(node) {
    let s = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { s += c.nodeValue.replace(/ /g, ' ').replace(/​/g, ''); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName.toLowerCase();
      if (c.dataset.md != null) {
        s += c.dataset.text != null && c.textContent !== c.dataset.text ? c.textContent : c.dataset.md;
        continue;
      }
      if (tag === 'br') { s += '\n'; continue; }
      if (c.classList.contains('check')) continue;
      const inner = inlineMd(c);
      if (!inner && tag !== 'a') continue;
      const wrap = w => {
        // Keep surrounding spaces outside the markers so the Markdown stays valid.
        const m = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
        return m[2] ? `${m[1]}${w}${m[2]}${w}${m[3]}` : inner;
      };
      if (tag === 'strong' || tag === 'b') s += wrap(c.dataset.m || '**');
      else if (tag === 'em' || tag === 'i') s += wrap(c.dataset.m || '*');
      else if (tag === 's' || tag === 'del' || tag === 'strike') s += wrap('~~');
      else if (tag === 'mark') s += wrap('==');
      else if (tag === 'code') s += '`' + c.textContent + '`';
      else if (tag === 'a' && c.classList.contains('wikilink')) {
        const target = c.dataset.target || c.textContent;
        s += c.dataset.label || c.textContent !== target ? `[[${target}|${c.textContent}]]` : `[[${target}]]`;
      } else if (tag === 'a') {
        const href = c.dataset.href || c.getAttribute('href') || '';
        s += c.dataset.auto && c.textContent === href ? `<${href}>` : `[${inner}](${href}${c.dataset.title || ''})`;
      } else s += inner;
    }
    return s;
  }

  // ---- blocks ----

  function listItems(src) {
    // Returns nested structure [{marker, check, text, children:[...]}] from list source.
    const lines = src.split('\n');
    const root = { indent: -1, children: [] };
    const stack = [root];
    let last = null;
    for (const line of lines) {
      const m = line.match(LIST);
      if (m) {
        const indent = m[1].replace(/\t/g, '    ').length;
        while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
        const item = { indent, marker: m[2], check: m[4] ? /x/i.test(m[4]) : null, text: line.slice(m[0].length), children: [] };
        stack[stack.length - 1].children.push(item);
        stack.push(item);
        last = item;
      } else if (last && !isBlank(line)) {
        last.text += '\n' + line.trim();
      }
    }
    return root.children;
  }

  function renderList(items) {
    if (!items.length) return '';
    const ordered = /\d/.test(items[0].marker);
    const tag = ordered ? 'ol' : 'ul';
    const start = ordered && parseInt(items[0].marker, 10) !== 1 ? ` start="${parseInt(items[0].marker, 10)}"` : '';
    const lis = items.map(it => {
      const check = it.check != null;
      return `<li${check ? ` class="task" data-checked="${it.check}"` : ''}>${check ? '<span class="check" contenteditable="false"></span>' : ''}${inline(it.text) || '<br>'}${renderList(it.children)}</li>`;
    }).join('');
    return `<${tag} data-marker="${attr(ordered ? items[0].marker.slice(-1) : items[0].marker)}"${start}>${lis}</${tag}>`;
  }

  function calloutHtml(src) {
    const lines = src.split('\n').map(l => l.replace(/^>\s?/, ''));
    const m = lines[0].match(/^\[!(\w+)\][+-]?\s*(.*)$/) || [null, 'note', ''];
    const title = m[2] || m[1].charAt(0).toUpperCase() + m[1].slice(1);
    return `<div class="callout" data-callout="${attr(m[1].toLowerCase())}"><div class="callout-title">${esc(title)}</div><div>${inline(lines.slice(1).join('\n'))}</div></div>`;
  }

  function tableHtml(src) {
    const rows = src.split('\n').filter(l => l.trim()).map(l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
    const body = rows.filter((r, i) => !(i === 1 && r.every(c => /^:?-+:?$/.test(c))));
    return `<table>${body.map((r, i) => `<tr>${r.map(c => `<${i ? 'td' : 'th'}>${inline(c)}</${i ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</table>`;
  }

  function render(block) {
    const { kind, src } = block;
    switch (kind) {
      case 'heading': {
        const m = src.match(/^(#{1,6})\s+(.*?)(\s+#+\s*)?$/);
        const level = Math.min(m[1].length, 4);
        return `<h${level} data-level="${m[1].length}">${inline(m[2]) || '<br>'}</h${level}>`;
      }
      case 'para': return `<p>${inline(src)}</p>`;
      case 'quote': return `<blockquote>${inline(src.split('\n').map(l => l.replace(/^>\s?/, '')).join('\n'))}</blockquote>`;
      case 'list': return renderList(listItems(src));
      case 'recend': return '';
      case 'rule': return '<hr contenteditable="false">';
      case 'fence': {
        const lines = src.split('\n');
        const open = lines[0];
        const closed = lines.length > 1 && /^(```|~~~)/.test(lines[lines.length - 1]);
        const code = lines.slice(1, closed ? -1 : undefined).join('\n');
        return `<pre data-fence="${attr(open)}"><code>${esc(code) || '<br>'}</code></pre>`;
      }
      case 'callout': return `<div class="opaque" contenteditable="false">${calloutHtml(src)}</div>`;
      case 'table': return `<div class="opaque" contenteditable="false">${tableHtml(src)}</div>`;
      case 'embed': {
        const img = imageOf(src.trim()), rec = !img && mediaTag(src.trim());
        return rec ? `<div class="opaque embed-block embed-rec" contenteditable="false">${rec}</div>` : img ? `<div class="opaque embed-block embed-img-block" contenteditable="false">${imgTag(img)}</div>`
          : `<div class="opaque embed-block" contenteditable="false">${esc(src.slice(3, -2))}</div>`;
      }
      default: return `<div class="opaque raw" contenteditable="false"><pre>${esc(src)}</pre></div>`;
    }
  }

  function listMd(el, indent) {
    const ordered = el.tagName.toLowerCase() === 'ol';
    const marker = el.dataset.marker || (ordered ? '.' : '-');
    let n = parseInt(el.getAttribute('start') || '1', 10);
    const out = [];
    let lastInner = indent + '  ';
    for (const li of el.children) {
      const childTag = li.tagName.toLowerCase();
      // Browsers' indent command can put a list directly inside a list: nest it under the item above.
      if (childTag === 'ul' || childTag === 'ol') { out.push(listMd(li, lastInner)); continue; }
      if (childTag !== 'li') continue;
      const nested = [...li.children].filter(c => /^(ul|ol)$/i.test(c.tagName));
      const clone = li.cloneNode(true);
      for (const c of [...clone.children]) if (/^(ul|ol)$/i.test(c.tagName)) c.remove();
      const check = li.classList.contains('task') ? (li.dataset.checked === 'true' ? '[x] ' : '[ ] ') : '';
      const bullet = ordered ? `${n++}${marker}` : marker;
      const inner = indent + ' '.repeat(bullet.length + 1);
      lastInner = inner;
      const text = inlineMd(clone).replace(/\n$/, '').replace(/\n/g, '\n' + inner);
      out.push(`${indent}${bullet} ${check}${text}`);
      for (const sub of nested) out.push(listMd(sub, inner));
    }
    return out.join('\n');
  }

  // Markdown for one editor element (used only for elements that changed).
  function toMd(el) {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const t = parseInt(tag[1], 10), orig = parseInt(el.dataset.level || tag[1], 10);
      return '#'.repeat(t === 4 && orig > 4 ? orig : t) + ' ' + inlineMd(el).replace(/\n/g, ' ').trim();
    }
    if (tag === 'ul' || tag === 'ol') return listMd(el, '');
    if (tag === 'blockquote') return inlineMd(el).replace(/\n$/, '').split('\n').map(l => '> ' + l).join('\n');
    if (tag === 'pre') {
      const fence = el.dataset.fence || '```';
      const marker = fence.match(/^(```+|~~~+)/)[1];
      return `${fence}\n${el.textContent.replace(/\n$/, '')}\n${marker}`;
    }
    if (tag === 'hr') return '---';
    // Paragraphs, and stray divs the browser creates.
    const md = inlineMd(el).replace(/\n$/, '');
    // A line that would read as another block when written alone gets escaped.
    return md.replace(/^(#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/gm, '\\$1');
  }

  window.TinyMarkdown = { split, render, inline, inlineMd, toMd, esc, imageOf, imgTag, audioOf, videoOf, mediaTag, frames, REC_END };
})();
