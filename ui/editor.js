// The note editor: rich text over Markdown. See markdown.js for how blocks keep their source.
(() => {
  const M = window.TinyMarkdown;

  // An element's content for change detection, ignoring inline styles browsers and tools add.
  function sig(el) {
    const c = el.cloneNode(true);
    c.removeAttribute('style');
    for (const n of c.querySelectorAll('[style]')) n.removeAttribute('style');
    return c.outerHTML;
  }

  class NoteEditor {
    constructor(root, opts = {}) {
      this.root = root;
      this.opts = opts;
      this.prefix = '';
      this.parts = { lead: '', blocks: [], seps: [] };
      this.snap = [];
      this.timer = null;
      root.contentEditable = 'true';
      root.spellcheck = true;
      root.setAttribute('role', 'textbox');
      root.setAttribute('aria-multiline', 'true');
      root.addEventListener('input', e => this.onInput(e));
      root.addEventListener('keydown', e => this.onKey(e));
      root.addEventListener('click', e => this.onClick(e));
      root.addEventListener('paste', e => this.onPaste(e));
      root.addEventListener('blur', () => this.flush());
      document.addEventListener('selectionchange', () => this.onSelection());
      try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
      this.toolbar = this.buildToolbar();
    }

    // ---- load and save ----

    /** Shows a note body. `title`: a leading `# title` heading is hidden (the title shows above). */
    load(body, title) {
      this.flushTimer();
      let parts = M.split(body);
      this.prefix = '';
      const first = parts.blocks[0];
      if (title && first && first.kind === 'heading' && /^#\s/.test(first.src) &&
          first.src.replace(/^#\s+/, '').trim().toLowerCase() === title.trim().toLowerCase()) {
        this.prefix = parts.lead + first.src + parts.seps[0];
        parts = { lead: '', blocks: parts.blocks.slice(1), seps: parts.seps.slice(1) };
      }
      this.parts = parts;
      const html = parts.blocks.map((b, i) => {
        const h = M.render(b);
        return h.replace(/^<(\w+)/, `<$1 data-i="${i}"`);
      }).join('');
      this.root.innerHTML = html || '<p><br></p>';
      this.snap = [...this.root.children].map(el => sig(el));
      this.dirty = false;
    }

    markdown() {
      const els = [...this.root.children];
      const used = new Set();
      const { blocks, seps, lead } = this.parts;
      const origOf = els.map(el => {
        const i = el.dataset.i;
        if (i == null || used.has(i)) return null;
        used.add(i);
        return parseInt(i, 10);
      });
      let out = this.prefix + lead;
      const pieces = [];
      els.forEach((el, k) => {
        const o = origOf[k];
        const same = o != null && (el.classList.contains('opaque') || sig(el) === this.snap[o]);
        let md = same ? blocks[o].src : M.toMd(el);
        if (o == null && !md.trim()) return; // empty lines the user left
        pieces.push({ md, o });
      });
      pieces.forEach((p, k) => {
        const next = pieces[k + 1];
        let sep;
        if (p.o != null && (next ? next.o === p.o + 1 : p.o === blocks.length - 1)) sep = seps[p.o];
        else if (next) sep = '\n\n';
        else sep = p.o != null && /\n/.test(seps[p.o] || '') ? seps[p.o] : '\n';
        out += p.md + sep;
      });
      if (!pieces.length && !this.prefix) return lead.trim() ? lead : '';
      return out;
    }

    changed() {
      this.dirty = true;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), this.opts.delay ?? 700);
      this.opts.onDirty?.();
    }

    flushTimer() { clearTimeout(this.timer); this.timer = null; }

    flush() {
      this.flushTimer();
      if (!this.dirty) return;
      this.dirty = false;
      this.opts.onChange?.(this.markdown());
    }

    focus(atEnd) {
      this.root.focus();
      if (atEnd) {
        const r = document.createRange();
        r.selectNodeContents(this.root);
        r.collapse(false);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    }

    // ---- typing ----

    block(node) {
      while (node && node.parentNode !== this.root) node = node.parentNode;
      return node && node.parentNode === this.root ? node : null;
    }

    caretLi() {
      const n = getSelection().anchorNode;
      const el = n && (n.nodeType === 1 ? n : n.parentElement);
      const li = el?.closest('li');
      return li && this.root.contains(li) ? li : null;
    }

    caretBlock() {
      const s = getSelection();
      if (!s.rangeCount || !this.root.contains(s.anchorNode)) return null;
      return this.block(s.anchorNode);
    }

    textBeforeCaret(el) {
      const s = getSelection();
      const r = document.createRange();
      r.setStart(el, 0);
      r.setEnd(s.anchorNode, s.anchorOffset);
      return r.toString();
    }

    replaceBlock(el, tag, attrs = {}) {
      const n = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      while (el.firstChild) n.appendChild(el.firstChild);
      if (!n.textContent && !n.querySelector('br')) n.appendChild(document.createElement('br'));
      el.replaceWith(n);
      return n;
    }

    caretAtStart(el) {
      const r = document.createRange();
      const first = el.querySelector('li') || el;
      let target = first;
      while (target.firstChild && target.firstChild.nodeType === 1 && !target.firstChild.classList?.contains('check') && target.firstChild.tagName !== 'BR') target = target.firstChild;
      const check = target.querySelector?.(':scope > .check');
      if (check) r.setStartAfter(check); else r.setStart(target, 0);
      r.collapse(true);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }

    stripPrefix(el, n) {
      // Removes the first n characters (the typed Markdown marker) from the block's text.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let left = n, t;
      while (left > 0 && (t = walker.nextNode())) {
        const take = Math.min(left, t.nodeValue.length);
        t.nodeValue = t.nodeValue.slice(take);
        left -= take;
      }
    }

    onInput(e) {
      if (e.inputType === 'insertText' && (e.data === ' ' || e.data === ' ')) this.shortcut();
      this.changed();
    }

    shortcut() {
      const el = this.caretBlock();
      if (!el || !/^(P|DIV)$/.test(el.tagName)) return;
      const before = this.textBeforeCaret(el).replace(/ /g, ' ');
      let m, made = null;
      if ((m = before.match(/^(#{1,4}) $/))) {
        this.stripPrefix(el, before.length);
        made = this.replaceBlock(el, 'h' + m[1].length);
      } else if (/^[-*+] $/.test(before) || /^1[.)] $/.test(before) || /^\[ ?\] $/.test(before)) {
        const ordered = /^1/.test(before), task = /^\[/.test(before);
        this.stripPrefix(el, before.length);
        const list = document.createElement(ordered ? 'ol' : 'ul');
        list.dataset.marker = ordered ? before[1] : (task ? '-' : before[0]);
        const li = document.createElement('li');
        if (task) { li.className = 'task'; li.dataset.checked = 'false'; li.innerHTML = '<span class="check" contenteditable="false"></span>'; }
        while (el.firstChild) li.appendChild(el.firstChild);
        if (!li.textContent) li.appendChild(document.createElement('br'));
        list.appendChild(li);
        el.replaceWith(list);
        made = list;
      } else if (before === '> ') {
        this.stripPrefix(el, 2);
        made = this.replaceBlock(el, 'blockquote');
      }
      if (made) this.caretAtStart(made);
    }

    onKey(e) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); this.cmd('bold'); return; }
        if (k === 'i') { e.preventDefault(); this.cmd('italic'); return; }
        if (k === 'e') { e.preventDefault(); this.cmd('code'); return; }
        if (k === 'u') { e.preventDefault(); return; } // Markdown has no underline
        if (k === 'k' && !getSelection().isCollapsed) { e.preventDefault(); e.stopPropagation(); this.cmd('link'); return; }
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); this.cmd('strike'); return; }
      const el = this.caretBlock();
      if (!el) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        if (/^(P|DIV)$/.test(el.tagName) && /^(```|~~~)[\w+-]*$/.test(el.textContent.trim())) {
          e.preventDefault();
          const pre = document.createElement('pre');
          pre.dataset.fence = el.textContent.trim();
          pre.innerHTML = '<code><br></code>';
          el.replaceWith(pre);
          this.caretAtStart(pre.firstChild);
          this.changed();
          return;
        }
        if (el.tagName === 'PRE') {
          e.preventDefault();
          if (/\n\n$/.test(el.textContent) && this.textBeforeCaret(el).length >= el.textContent.length - 1) {
            el.querySelector('code').textContent = el.textContent.replace(/\n+$/, '');
            const p = document.createElement('p'); p.innerHTML = '<br>';
            el.after(p); this.caretAtStart(p);
          } else document.execCommand('insertText', false, '\n');
          this.changed();
          return;
        }
        if (/^H\d$/.test(el.tagName) && this.textBeforeCaret(el).length >= el.textContent.length) {
          e.preventDefault();
          const p = document.createElement('p'); p.innerHTML = '<br>';
          el.after(p); this.caretAtStart(p);
          this.changed();
          return;
        }
        const li = this.caretLi();
        if (li && this.root.contains(li) && !li.textContent.trim() && !li.querySelector('ul,ol')) {
          // Enter on an empty item ends the list (or lifts a nested item one level).
          e.preventDefault();
          const list = li.parentElement;
          if (list.parentElement?.closest('li') && this.root.contains(list.parentElement)) {
            const parentLi = list.parentElement.closest('li');
            const after = [...list.children].slice([...list.children].indexOf(li) + 1);
            li.remove();
            parentLi.after(li);
            if (after.length) { const rest = list.cloneNode(false); after.forEach(x => rest.appendChild(x)); li.appendChild(rest); }
            if (!list.children.length) list.remove();
            this.caretAtStart(li);
          } else {
            const after = [...list.children].slice([...list.children].indexOf(li) + 1);
            li.remove();
            const p = document.createElement('p'); p.innerHTML = '<br>';
            list.after(p);
            if (after.length) { const rest = list.cloneNode(false); rest.removeAttribute('data-i'); after.forEach(x => rest.appendChild(x)); p.after(rest); }
            if (!list.children.length) list.remove();
            this.caretAtStart(p);
          }
          this.changed();
          return;
        }
        if (li && li.classList.contains('task')) {
          // New checklist items stay checklist items, unchecked.
          e.preventDefault();
          const r = getSelection().getRangeAt(0);
          r.deleteContents();
          const tail = document.createRange();
          tail.setStart(r.startContainer, r.startOffset);
          const nested = li.querySelector(':scope > ul, :scope > ol');
          if (nested) tail.setEndBefore(nested); else tail.setEnd(li, li.childNodes.length);
          const rest = tail.extractContents();
          const item = document.createElement('li');
          item.className = 'task';
          item.dataset.checked = 'false';
          item.innerHTML = '<span class="check" contenteditable="false"></span>';
          item.appendChild(rest);
          if (!item.textContent) item.appendChild(document.createElement('br'));
          if (!li.textContent) li.appendChild(document.createElement('br'));
          li.after(item);
          this.caretAtStart(item);
          this.changed();
          return;
        }
      }
      if (e.key === 'Backspace' && getSelection().isCollapsed && this.textBeforeCaret(el).length === 0) {
        if (/^(H\d|BLOCKQUOTE)$/.test(el.tagName)) {
          e.preventDefault();
          const p = this.replaceBlock(el, 'p'); this.caretAtStart(p); this.changed();
          return;
        }
      }
      if (e.key === 'Tab') {
        const li = this.caretLi();
        if (li && this.root.contains(li)) { e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); this.changed(); }
      }
    }

    onClick(e) {
      const check = e.target.closest('.check');
      if (check && this.root.contains(check)) {
        const li = check.closest('li');
        li.dataset.checked = li.dataset.checked === 'true' ? 'false' : 'true';
        this.changed();
        this.flush();
        return;
      }
      const link = e.target.closest('a');
      if (link && this.root.contains(link)) {
        e.preventDefault();
        if (link.classList.contains('wikilink')) this.opts.onWikilink?.(link.dataset.target || link.textContent);
        else if (link.dataset.href) this.opts.onLink?.(link.dataset.href);
      }
    }

    onPaste(e) {
      const text = e.clipboardData?.getData('text/plain');
      if (text == null) return;
      e.preventDefault();
      document.execCommand('insertText', false, text);
    }

    // ---- formatting ----

    wrap(tag, attrs = {}) {
      const s = getSelection();
      if (!s.rangeCount || s.isCollapsed) return null;
      const r = s.getRangeAt(0);
      if (!this.root.contains(r.commonAncestorContainer)) return null;
      const n = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      n.appendChild(r.extractContents());
      r.insertNode(n);
      s.removeAllRanges();
      const after = document.createRange(); after.selectNodeContents(n); s.addRange(after);
      return n;
    }

    unwrap(el) {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      el.remove();
    }

    cmd(name, arg) {
      this.root.focus({ preventScroll: true });
      const anchor = getSelection().anchorNode;
      const inside = tag => anchor && (anchor.nodeType === 1 ? anchor : anchor.parentElement)?.closest(tag);
      switch (name) {
        case 'bold': document.execCommand('bold'); break;
        case 'italic': document.execCommand('italic'); break;
        case 'strike': { const s = inside('s,del,strike'); if (s && this.root.contains(s)) this.unwrap(s); else this.wrap('s'); break; }
        case 'code': { const c = inside('code'); if (c && this.root.contains(c) && !c.closest('pre')) this.unwrap(c); else this.wrap('code'); break; }
        case 'link': {
          const a = inside('a');
          if (a && this.root.contains(a)) { this.unwrap(a); break; }
          const url = arg ?? this.opts.askLink?.();
          if (url) this.wrap('a', { class: 'link', 'data-href': url });
          break;
        }
        case 'image': {
          // An image goes in its own paragraph after the one you're in.
          const md = `![](${arg})`;
          const p = document.createElement('p');
          p.innerHTML = `<span class="embed embed-img" contenteditable="false" data-md="${M.esc(md)}">${M.imgTag(M.imageOf(md))}</span>`;
          const at = this.caretBlock();
          if (at && at.parentNode === this.root) at.after(p); else this.root.append(p);
          const r = document.createRange(); r.setStartAfter(p.firstChild); r.collapse(true);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
          break;
        }
        case 'wikilink': {
          const title = arg;
          if (!title) break;
          const s = getSelection();
          if (s.rangeCount && !s.isCollapsed) this.wrap('a', { class: 'wikilink', 'data-target': title, 'data-label': '1' });
          else document.execCommand('insertHTML', false, `<a class="wikilink" data-target="${M.esc(title)}">${M.esc(title)}</a>&nbsp;`);
          break;
        }
        case 'heading': {
          const b = this.caretBlock();
          document.execCommand('formatBlock', false, b && /^H\d$/.test(b.tagName) ? 'p' : 'h2');
          break;
        }
        case 'quote': {
          const b = this.caretBlock();
          document.execCommand('formatBlock', false, b && b.tagName === 'BLOCKQUOTE' ? 'p' : 'blockquote');
          break;
        }
        case 'bullets': document.execCommand('insertUnorderedList'); break;
        case 'checklist': {
          const b = this.caretBlock();
          if (!b || b.tagName !== 'UL') document.execCommand('insertUnorderedList');
          const li = this.caretLi();
          if (li) {
            if (li.classList.contains('task')) { li.classList.remove('task'); delete li.dataset.checked; li.querySelector(':scope > .check')?.remove(); }
            else { li.classList.add('task'); li.dataset.checked = 'false'; li.insertAdjacentHTML('afterbegin', '<span class="check" contenteditable="false"></span>'); }
          }
          break;
        }
      }
      this.changed();
      this.onSelection();
    }

    buildToolbar() {
      const bar = document.createElement('div');
      bar.className = 'format-bar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Formatting');
      bar.hidden = true;
      const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
      const buttons = [
        ['bold', 'Bold', '<b>B</b>'], ['italic', 'Italic', '<i>I</i>'], ['strike', 'Strikethrough', '<s>S</s>'],
        ['code', 'Inline code', icon('m8 8-4 4 4 4M16 8l4 4-4 4')],
        ['link', 'Link', icon('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1')],
        null,
        ['heading', 'Heading', '<b>H</b>'],
        ['bullets', 'Bulleted list', icon('M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01')],
        ['checklist', 'Checklist', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>'],
        ['quote', 'Quote', icon('M6 17h3l2-4V7H5v6h3zM14 17h3l2-4V7h-6v6h3z')],
        null,
        ['linknote', 'Link to another note', 'Link note'],
      ];
      for (const b of buttons) {
        if (!b) { const sep = document.createElement('span'); sep.className = 'sep'; bar.appendChild(sep); continue; }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.cmd = b[0];
        btn.setAttribute('aria-label', b[1]);
        btn.title = b[1];
        btn.innerHTML = b[2];
        if (b[0] === 'linknote') btn.className = 'wide';
        btn.addEventListener('mousedown', e => e.preventDefault()); // keep the selection
        btn.addEventListener('click', () => {
          if (b[0] === 'linknote') {
            const s = getSelection();
            this.savedRange = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
            this.opts.pickNote?.(title => {
              this.root.focus();
              if (this.savedRange) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(this.savedRange); }
              this.cmd('wikilink', title);
            }, btn);
          } else this.cmd(b[0]);
        });
        bar.appendChild(btn);
      }
      document.body.appendChild(bar);
      return bar;
    }

    onSelection() {
      const s = getSelection();
      const bar = this.toolbar;
      if (!s.rangeCount || s.isCollapsed || !this.root.contains(s.anchorNode) || !this.root.isContentEditable) {
        if (!bar.contains(document.activeElement)) bar.hidden = true;
        return;
      }
      const rect = s.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      bar.hidden = false;
      const w = bar.offsetWidth, h = bar.offsetHeight;
      const left = Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
      const top = rect.top - h - 8 < 8 ? rect.bottom + 8 : rect.top - h - 8;
      bar.style.left = `${left}px`;
      bar.style.top = `${top}px`;
    }

    setEditable(on) {
      this.root.contentEditable = on ? 'true' : 'false';
    }
  }

  window.NoteEditor = NoteEditor;
})();
