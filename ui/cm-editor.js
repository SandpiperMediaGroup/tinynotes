// The editor: CodeMirror drawn to look like rich text, where the document is the
// Markdown text itself. Syntax is hidden on lines the cursor isn't on ("live preview", as in
// Obsidian and SilverBullet), so untouched text is saved byte-for-byte by construction.
(() => {
  if (!window.CM) return;
  const {
    EditorState, StateField, StateEffect, EditorView, Decoration, WidgetType, keymap, history, historyKeymap, defaultKeymap,
    indentWithTab, syntaxTree, ensureSyntaxTree, markdown, markdownLanguage, markdownKeymap, Strikethrough, Table,
    TaskList, EditorSelection, Prec,
  } = window.CM;
  const M = window.TinyMarkdown;

  // ---- widgets ----

  class CheckWidget extends WidgetType {
    constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
    eq(o) { return o.checked === this.checked && o.pos === this.pos; }
    toDOM() {
      const s = document.createElement('span');
      s.className = 'cm-check-wrap';
      s.innerHTML = `<span class="check" data-pos="${this.pos}" role="checkbox" aria-checked="${this.checked}"></span>`;
      return s;
    }
    ignoreEvent() { return false; }
  }

  class BulletWidget extends WidgetType {
    eq() { return true; }
    toDOM() { const s = document.createElement('span'); s.className = 'cm-bullet'; s.textContent = '•'; return s; }
  }

  class RuleWidget extends WidgetType {
    eq() { return true; }
    toDOM() { const s = document.createElement('span'); s.className = 'cm-hr'; return s; }
  }

  /** A block the classic engine also shows read-only (tables, callouts, embeds, math, HTML). */
  class BlockWidget extends WidgetType {
    constructor(block, from) { super(); this.block = block; this.from = from; }
    eq(o) { return o.block.src === this.block.src && o.from === this.from; }
    toDOM() {
      const d = document.createElement('div');
      d.className = 'cm-opaque';
      d.dataset.from = this.from;
      d.innerHTML = M.render(this.block).replace(/ contenteditable="false"/g, '');
      return d;
    }
    ignoreEvent() { return false; }
  }

  /** An inline image embed, shown in place of its Markdown. */
  class ImageWidget extends WidgetType {
    constructor(md, from) { super(); this.md = md; this.from = from; }
    eq(o) { return o.md === this.md; }
    toDOM() {
      const d = document.createElement('span');
      d.className = 'cm-img embed-img';
      d.dataset.from = this.from;
      d.innerHTML = M.imgTag(M.imageOf(this.md));
      return d;
    }
    ignoreEvent() { return false; }
  }

  // ---- what to show for the current text and selection ----

  const OPAQUE = new Set(['callout', 'table', 'embed', 'math', 'html']);
  const hide = Decoration.replace({});
  const line = cls => Decoration.line({ class: cls });
  const mark = (cls, attrs) => Decoration.mark({ class: cls, attributes: attrs });

  /** Block ranges from the classic splitter, so both engines agree on what a block is. */
  function blocksOf(text) {
    const parts = M.split(text);
    let pos = parts.lead.length;
    return parts.blocks.map((b, i) => {
      const r = { ...b, from: pos, to: pos + b.src.length };
      pos = r.to + (parts.seps[i] || '').length;
      return r;
    });
  }

  // Whether the editor has focus: syntax only shows on the caret's lines while you're typing.
  const setFocus = StateEffect.define();
  const focused = StateField.define({
    create: () => false,
    update: (v, tr) => { for (const e of tr.effects) if (e.is(setFocus)) v = e.value; return v; },
  });

  // Rich text: symbols never show and the caret steps over them. Markdown: they show on the caret's lines.
  const setReveal = StateEffect.define();
  const reveal = StateField.define({
    create: () => false,
    update: (v, tr) => { for (const e of tr.effects) if (e.is(setReveal)) v = e.value; return v; },
  });

  function build(state) {
    const doc = state.doc;
    const text = doc.toString();
    const caretLines = new Set();
    if (state.field(focused, false)) for (const r of state.selection.ranges) {
      for (let l = doc.lineAt(r.from).number; l <= doc.lineAt(r.to).number; l++) caretLines.add(l);
    }
    // Lines whose syntax shows. Tables, callouts and code fences still open as source under the caret
    // in rich text, because there is no other way to edit them.
    const active = state.field(reveal, false) ? caretLines : new Set();
    const hidden = [];
    const isActive = (from, to = from) => {
      for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) if (active.has(l)) return true;
      return false;
    };
    const decos = [];
    const add = (from, to, d) => {
      if (to < from) return;
      decos.push(d.range(from, to));
      if (d.spec.widget || d === hide) { if (to > from) hidden.push(Decoration.mark({}).range(from, to)); }
    };
    const covered = []; // ranges replaced by block widgets; nothing else is decorated inside them

    const caretIn = (from, to) => { for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) if (caretLines.has(l)) return true; return false; };
    for (const b of blocksOf(text)) {
      if (!OPAQUE.has(b.kind) || caretIn(b.from, b.to)) continue;
      add(b.from, b.to, Decoration.replace({ widget: new BlockWidget({ kind: b.kind, src: b.src }, b.from), block: true }));
      covered.push([b.from, b.to]);
    }
    const inCovered = pos => covered.some(([f, t]) => pos >= f && pos <= t);

    const tree = ensureSyntaxTree(state, doc.length, 200) || syntaxTree(state);
    const codeRanges = [];
    tree.iterate({
      enter: node => {
        const { name, from, to } = node;
        if (inCovered(from)) return false;
        const on = isActive(from, to);
        switch (name) {
          case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
            add(doc.lineAt(from).from, doc.lineAt(from).from, line('cm-h cm-h' + name.slice(-1)));
            break;
          case 'HeaderMark': {
            if (on) { add(from, to, mark('cm-syntax')); break; }
            const after = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
            add(from, after, hide);
            break;
          }
          case 'Blockquote':
            for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) add(doc.line(l).from, doc.line(l).from, line('cm-quote'));
            break;
          case 'QuoteMark': {
            if (on) { add(from, to, mark('cm-syntax')); break; }
            const after = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
            add(from, after, hide);
            break;
          }
          case 'FencedCode': case 'CodeBlock': {
            codeRanges.push([from, to]);
            const first = doc.lineAt(from).number, last = doc.lineAt(to).number;
            for (let l = first; l <= last; l++) {
              const fence = name === 'FencedCode' && (l === first || l === last) && /^\s*(```|~~~)/.test(doc.line(l).text);
              const cls = 'cm-codeblock' + (l === first ? ' cm-code-first' : '') + (l === last ? ' cm-code-last' : '') +
                (fence ? (caretIn(from, to) ? ' cm-fence' : ' cm-fence cm-fence-quiet') : '');
              add(doc.line(l).from, doc.line(l).from, line(cls));
            }
            return false;
          }
          case 'InlineCode': codeRanges.push([from, to]); add(from, to, mark('cm-icode')); break;
          case 'CodeMark': if (!on) add(from, to, hide); else add(from, to, mark('cm-syntax')); break;
          case 'Emphasis': add(from, to, mark('cm-em')); break;
          case 'StrongEmphasis': add(from, to, mark('cm-strong')); break;
          case 'Strikethrough': add(from, to, mark('cm-strike')); break;
          case 'EmphasisMark': case 'StrikethroughMark': if (!on) add(from, to, hide); else add(from, to, mark('cm-syntax')); break;
          case 'Link': {
            const url = node.node.getChild('URL');
            const marks = node.node.getChildren('LinkMark');
            if (!url || marks.length < 2) break;
            const href = doc.sliceString(url.from, url.to);
            add(marks[0].to, marks[1].from, mark('cm-link', { 'data-href': href }));
            if (!on) { add(marks[0].from, marks[0].to, hide); add(marks[1].from, to, hide); }
            else { add(marks[0].from, marks[0].to, mark('cm-syntax')); add(marks[1].from, to, mark('cm-syntax')); }
            return false;
          }
          case 'URL': if (node.node.parent?.name === 'Autolink' || node.node.parent?.name === 'Document' || node.node.parent?.name === 'Paragraph') add(from, to, mark('cm-link', { 'data-href': doc.sliceString(from, to) })); break;
          case 'HorizontalRule': if (!on) add(from, to, Decoration.replace({ widget: new RuleWidget() })); break;
          case 'ListItem': {
            const listMark = node.node.getChild('ListMark');
            if (!listMark) break;
            const ordered = node.node.parent?.name === 'OrderedList';
            const task = node.node.getChild('Task');
            const taskMarker = task?.getChild('TaskMarker');
            const ln = doc.lineAt(from);
            add(ln.from, ln.from, line('cm-li'));
            if (taskMarker) {
              const checked = /x/i.test(doc.sliceString(taskMarker.from, taskMarker.to));
              if (checked) add(taskMarker.to, doc.lineAt(taskMarker.to).to, mark('cm-task-done'));
              if (!on) {
                const end = doc.sliceString(taskMarker.to, taskMarker.to + 1) === ' ' ? taskMarker.to + 1 : taskMarker.to;
                add(listMark.from, end, Decoration.replace({ widget: new CheckWidget(checked, taskMarker.from) }));
              } else add(listMark.from, taskMarker.to, mark('cm-syntax'));
            } else if (ordered) {
              add(listMark.from, listMark.to, mark('cm-ol-mark'));
            } else if (!on) {
              const end = doc.sliceString(listMark.to, listMark.to + 1) === ' ' ? listMark.to + 1 : listMark.to;
              add(listMark.from, end, Decoration.replace({ widget: new BulletWidget() }));
            } else add(listMark.from, listMark.to, mark('cm-syntax'));
            break;
          }
        }
      },
    });

    // Obsidian syntax the CommonMark parser doesn't know: [[wikilinks]], #tags, ==highlights==.
    const inCode = pos => codeRanges.some(([f, t]) => pos >= f && pos < t);
    for (let l = 1; l <= doc.lines; l++) {
      const ln = doc.line(l);
      if (inCovered(ln.from)) continue;
      const on = active.has(l);
      const s = ln.text;
      for (const m of s.matchAll(/(!?)\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g)) {
        const from = ln.from + m.index, to = from + m[0].length;
        if (inCode(from) || m[1]) continue;
        const target = (m[2] + (m[3] || '')).trim();
        if (on) { add(from, to, mark('cm-wikilink', { 'data-target': target })); continue; }
        const labelFrom = m[4] ? to - 2 - m[4].length : from + 2;
        add(from, labelFrom, hide);
        add(labelFrom, to - 2, mark('cm-wikilink', { 'data-target': target }));
        add(to - 2, to, hide);
      }
      // Image embeds show as the image, unless you're editing that line's Markdown.
      for (const m of s.matchAll(/!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\)/g)) {
        const from = ln.from + m.index, to = from + m[0].length;
        if (on || inCode(from) || !M.imageOf(m[0])) continue;
        add(from, to, Decoration.replace({ widget: new ImageWidget(m[0], from) }));
      }
      for (const m of s.matchAll(/(^|[\s(])(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) {
        const from = ln.from + m.index + m[1].length;
        if (!inCode(from)) add(from, from + m[2].length, mark('cm-tag'));
      }
      for (const m of s.matchAll(/==([^=\n]+)==/g)) {
        const from = ln.from + m.index, to = from + m[0].length;
        if (inCode(from)) continue;
        add(from, to, mark('cm-highlight'));
        if (!on) { add(from, from + 2, hide); add(to - 2, to, hide); }
      }
      // Blank lines between blocks are small gaps, like paragraph spacing. They stay that size with the
      // caret on them, so clicking one doesn't push the text below down; typing there makes a full line.
      if (!s.trim() && !inCode(ln.from)) add(ln.from, ln.from, line(caretLines.has(l) ? 'cm-gap cm-gap-caret' : 'cm-gap'));
    }

    decos.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
    let all = Decoration.none, atoms = Decoration.none;
    try { all = Decoration.set(decos, true); } catch {}
    try { atoms = Decoration.set(hidden, true); } catch {}
    return { all, atoms };
  }

  const preview = StateField.define({
    create: state => build(state),
    update: (value, tr) => (tr.docChanged || tr.selection || tr.reconfigured || tr.effects.some(e => e.is(setFocus) || e.is(setReveal))) ? build(tr.state) : value,
    provide: f => [EditorView.decorations.from(f, v => v.all), EditorView.atomicRanges.of(view => view.state.field(f).atoms)],
  });

  // ---- commands ----

  function toggleWrap(view, open, close = open) {
    const changes = view.state.changeByRange(r => {
      const doc = view.state.doc;
      const before = doc.sliceString(r.from - open.length, r.from), after = doc.sliceString(r.to, r.to + close.length);
      if (before === open && after === close) {
        return { changes: [{ from: r.from - open.length, to: r.from }, { from: r.to, to: r.to + close.length }],
          range: EditorSelection.range(r.from - open.length, r.to - open.length) };
      }
      const inner = doc.sliceString(r.from, r.to);
      if (inner.startsWith(open) && inner.endsWith(close) && inner.length >= open.length + close.length) {
        return { changes: { from: r.from, to: r.to, insert: inner.slice(open.length, inner.length - close.length) },
          range: EditorSelection.range(r.from, r.to - open.length - close.length) };
      }
      return { changes: [{ from: r.from, insert: open }, { from: r.to, insert: close }],
        range: EditorSelection.range(r.from + open.length, r.to + open.length) };
    });
    view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  }

  /** Toggles a line prefix (heading, quote, bullet, checklist) on every selected line. */
  function toggleLine(view, re, prefix) {
    const { state } = view;
    const lines = new Set();
    for (const r of state.selection.ranges) for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
    const all = [...lines].map(n => state.doc.line(n));
    const on = all.every(l => re.test(l.text));
    const changes = all.map(l => {
      const m = l.text.match(/^(\s*)((?:[-*+]\s+\[[ xX]\]\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+)|(?:#{1,6}\s+)|(?:>\s?))?/);
      const indent = m[1].length, existing = (m[2] || '').length;
      return { from: l.from + indent, to: l.from + indent + existing, insert: on ? '' : prefix };
    });
    view.dispatch({ changes, userEvent: 'input.format' });
    return true;
  }

  class CMEditor {
    constructor(root, opts = {}) {
      this.root = root;
      this.opts = opts;
      this.prefix = '';
      this.timer = null;
      this.dirty = false;
      this.revealSyntax = !!opts.revealSyntax;
      this.loading = false;
      root.classList.add('cm-host');
      root.removeAttribute('contenteditable');
      const self = this;
      this.keys = [
        { key: 'Mod-b', run: v => toggleWrap(v, '**') },
        { key: 'Mod-i', run: v => toggleWrap(v, '*') },
        { key: 'Mod-e', run: v => toggleWrap(v, '`') },
        { key: 'Mod-Shift-x', run: v => toggleWrap(v, '~~') },
        { key: 'Mod-u', run: () => true }, // Markdown has no underline
        { key: 'Mod-k', run: v => { if (v.state.selection.main.empty) return false; self.cmd('link'); return true; } },
      ];
      this.view = new EditorView({
        parent: root,
        state: this.makeState(''),
        dispatch: (tr, view) => {
          view.update([tr]);
          if (tr.docChanged && !this.loading) this.changed();
          if (tr.selection || tr.docChanged) this.onSelection();
        },
      });
      this.view.dom.addEventListener('mousedown', e => this.onMouseDown(e), true);
      this.view.contentDOM.addEventListener('blur', () => { this.flush(); setTimeout(() => this.onSelection(), 0); });
      this.view.contentDOM.addEventListener('keydown', e => {
        // ⌘K with nothing selected stays the app's search shortcut.
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && this.view.state.selection.main.empty) return;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') e.stopPropagation();
      });
      this.toolbar = this.buildToolbar();
    }

    makeState(doc) {
      return EditorState.create({
        doc,
        extensions: [
          history(),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage, extensions: [Strikethrough, Table, TaskList], addKeymap: false }),
          Prec.high(keymap.of(this.keys)),
          keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          // "[] " at the start of a line becomes a checklist item, as the shortcuts guide says.
          EditorView.inputHandler.of((view, from, to, text) => {
            if (text !== ' ' || from !== to) return false;
            const ln = view.state.doc.lineAt(from);
            const before = view.state.doc.sliceString(ln.from, from);
            const m = /^(\s*)\[ ?\]$/.exec(before);
            if (!m) return false;
            view.dispatch({ changes: { from: ln.from, to: from, insert: m[1] + '- [ ] ' }, selection: { anchor: ln.from + m[1].length + 6 }, userEvent: 'input' });
            return true;
          }),
          EditorView.contentAttributes.of({ spellcheck: 'true', 'aria-label': 'Note text', 'aria-multiline': 'true' }),
          focused,
          reveal.init(() => this.revealSyntax),
          EditorView.focusChangeEffect.of((_, on) => setFocus.of(on)),
          preview,
        ],
      });
    }

    // ---- load and save ----

    load(body, title) {
      this.flushTimer();
      this.prefix = '';
      const parts = M.split(body);
      const first = parts.blocks[0];
      if (title && first && first.kind === 'heading' && /^#\s/.test(first.src) &&
          first.src.replace(/^#\s+/, '').trim().toLowerCase() === title.trim().toLowerCase()) {
        this.prefix = parts.lead + first.src + parts.seps[0];
      }
      this.loading = true;
      this.view.setState(this.makeState(body.slice(this.prefix.length)));
      this.loading = false;
      this.dirty = false;
    }

    /** Markdown mode shows syntax on the caret's lines; rich text never does. */
    setReveal(on) {
      this.revealSyntax = !!on;
      this.view.dispatch({ effects: setReveal.of(this.revealSyntax) });
    }

    markdown() { return this.prefix + this.view.state.doc.toString(); }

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
      this.view.focus();
      if (atEnd) this.view.dispatch({ selection: { anchor: this.view.state.doc.length } });
    }

    setEditable(on) {
      this.view.contentDOM.contentEditable = on ? 'true' : 'false';
    }

    // ---- clicks: checkboxes, links, read-only blocks ----

    onMouseDown(e) {
      const check = e.target.closest('.check[data-pos]');
      if (check) {
        e.preventDefault(); e.stopPropagation();
        const pos = +check.dataset.pos;
        const cur = this.view.state.doc.sliceString(pos, pos + 3);
        this.view.dispatch({ changes: { from: pos, to: pos + 3, insert: /x/i.test(cur) ? '[ ]' : '[x]' }, userEvent: 'input.toggle' });
        this.flush();
        return;
      }
      const wiki = e.target.closest('.cm-wikilink');
      const link = e.target.closest('.cm-link');
      const onActiveLine = el => {
        const pos = this.view.posAtDOM(el);
        const ln = this.view.state.doc.lineAt(pos).number;
        return this.view.state.selection.ranges.some(r => this.view.state.doc.lineAt(r.head).number === ln);
      };
      if ((wiki || link) && !(onActiveLine(wiki || link) && !(e.metaKey || e.ctrlKey))) {
        e.preventDefault(); e.stopPropagation();
        if (wiki) this.opts.onWikilink?.(wiki.dataset.target || wiki.textContent);
        else this.opts.onLink?.(link.dataset.href);
        return;
      }
      const block = e.target.closest('.cm-opaque');
      if (block) {
        e.preventDefault();
        this.view.focus();
        this.view.dispatch({ selection: { anchor: +block.dataset.from } });
      }
    }

    // ---- formatting (the same toolbar and commands as the classic engine) ----

    cmd(name, arg) {
      const v = this.view;
      v.focus();
      switch (name) {
        case 'bold': toggleWrap(v, '**'); break;
        case 'italic': toggleWrap(v, '*'); break;
        case 'strike': toggleWrap(v, '~~'); break;
        case 'code': toggleWrap(v, '`'); break;
        case 'link': {
          const url = arg ?? this.opts.askLink?.();
          if (!url) break;
          const r = v.state.selection.main;
          const text = v.state.doc.sliceString(r.from, r.to) || url;
          v.dispatch({ changes: { from: r.from, to: r.to, insert: `[${text}](${url})` }, selection: { anchor: r.from + text.length + url.length + 4 }, userEvent: 'input.format' });
          break;
        }
        case 'image': {
          // An image goes on its own line after the one you're in.
          const r = v.state.selection.main, ln = v.state.doc.lineAt(r.to);
          const insert = (ln.text.trim() ? '\n\n' : '') + `![](${arg})`;
          v.dispatch({ changes: { from: ln.to, insert }, selection: { anchor: ln.to + insert.length }, userEvent: 'input' });
          break;
        }
        case 'wikilink': {
          if (!arg) break;
          const r = v.state.selection.main;
          const sel = v.state.doc.sliceString(r.from, r.to);
          const insert = sel && sel !== arg ? `[[${arg}|${sel}]]` : `[[${arg}]]`;
          v.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length }, userEvent: 'input.format' });
          break;
        }
        case 'heading': toggleLine(v, /^\s*##\s/, '## '); break;
        case 'quote': toggleLine(v, /^\s*>\s?/, '> '); break;
        case 'bullets': toggleLine(v, /^\s*[-*+]\s+(?!\[[ xX]\])/, '- '); break;
        case 'checklist': toggleLine(v, /^\s*[-*+]\s+\[[ xX]\]\s/, '- [ ] '); break;
      }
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
        btn.addEventListener('mousedown', e => e.preventDefault());
        btn.addEventListener('click', () => {
          if (b[0] === 'linknote') {
            const keep = this.view.state.selection;
            this.opts.pickNote?.(title => {
              this.view.focus();
              this.view.dispatch({ selection: keep });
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
      const bar = this.toolbar;
      if (!bar) return;
      const r = this.view.state.selection.main;
      if (r.empty || !this.view.hasFocus) {
        if (!bar.contains(document.activeElement)) bar.hidden = true;
        return;
      }
      requestAnimationFrame(() => {
        const a = this.view.coordsAtPos(r.from), b = this.view.coordsAtPos(r.to);
        if (!a || !b) return;
        bar.hidden = false;
        const w = bar.offsetWidth, h = bar.offsetHeight;
        const top0 = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
        const mid = a.top === b.top ? (a.left + b.right) / 2 : this.view.contentDOM.getBoundingClientRect().left + 120;
        bar.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, mid - w / 2))}px`;
        bar.style.top = `${top0 - h - 8 < 8 ? bottom + 8 : top0 - h - 8}px`;
      });
    }
  }

  window.CMEditor = CMEditor;
})();
