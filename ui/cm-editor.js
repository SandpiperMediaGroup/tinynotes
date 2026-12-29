// The editor: CodeMirror drawn to look like rich text, where the document is the
// Markdown text itself. Syntax is hidden on lines the cursor isn't on ("live preview", as in
// Obsidian and SilverBullet), so untouched text is saved byte-for-byte by construction.
(() => {
  if (!window.CM) return;
  const { prefixOf, inCodeAt, contentStart, spansIn, marksOf, skipMarks, toggleFormat, activeIn, wholeSlice, fenceAt, noText, isRule: isDivider, pending, wholeEdits } = window.TinyRich;
  const {
    EditorState, StateField, StateEffect, EditorView, Decoration, WidgetType, keymap, history, historyKeymap, defaultKeymap,
    indentWithTab, syntaxTree, markdown, markdownLanguage, markdownKeymap, Strikethrough, Table,
    TaskList, EditorSelection, Prec, drawSelection, ViewPlugin,
  } = window.CM;
  const M = window.TinyMarkdown;

  /** `text` lowercased, with, for each UTF-16 unit of the result, where the character it came
   * from starts and ends in `text`. */
  function lowerWithMap(text) {
    let hay = '';
    const from = [], to = [];
    for (let i = 0; i < text.length;) {
      const cp = text.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      const low = ch.toLowerCase();
      const end = i + ch.length;
      hay += low;
      for (let k = 0; k < low.length; k++) { from.push(i); to.push(end); }
      i = end;
    }
    return { hay, from, to };
  }

  // ---- widgets ----

  class CheckWidget extends WidgetType {
    constructor(checked, offset) { super(); this.checked = checked; this.offset = offset; }
    eq(o) { return o.checked === this.checked && o.offset === this.offset; }
    toDOM() {
      const s = document.createElement('span');
      s.className = 'cm-check-wrap';
      s.innerHTML = `<span class="check" data-offset="${this.offset}" role="checkbox" aria-checked="${this.checked}"></span>`;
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
  // An image or a playbar gets its size after it's drawn. In a note shorter than the window the text
  // area's own height doesn't change then, so CodeMirror wouldn't notice, and clicks below would land
  // on the wrong line.
  function watchSize(d, view) {
    let last = null;
    new ResizeObserver(() => {
      const h = d.offsetHeight;
      if (h === last || !d.isConnected) return;
      last = h;
      view.viewState.mustMeasureContent = true;
      view.requestMeasure();
    }).observe(d);
    return d;
  }

  class BlockWidget extends WidgetType {
    constructor(block) { super(); this.block = block; }
    eq(o) { return o.block.src === this.block.src && o.block.kind === this.block.kind; }
    toDOM(view) {
      const d = document.createElement('div');
      d.className = 'cm-opaque';
      d.innerHTML = M.render(this.block).replace(/ contenteditable="false"/g, '');
      return this.block.kind === 'embed' ? watchSize(d, view) : d;
    }
    ignoreEvent() { return this.block.kind === 'embed' && !!M.mediaTag(this.block.src.trim()); }
  }

  // ---- tables: edited in place as a grid ----
  // A table stays drawn as a table, and each cell edits as rich text. A change rewrites only the
  // rows it touches, so untouched rows keep their exact original line. Grips on the top and left
  // edges open a column's or row's menu, or drag it somewhere else; the + bars add a column or row.

  const cellsOf = line => {
    const t = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1');
    const out = []; let cur = '';
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; continue; }
      if (t[i] === '|') { out.push(cur.trim()); cur = ''; continue; }
      cur += t[i];
    }
    out.push(cur.trim());
    return out;
  };
  const isRule = cells => cells.length > 0 && cells.every(c => /^:?-+:?$/.test(c));
  /** A real table: a header row, then a delimiter row such as |---|:---:|. */
  const isTableSrc = src => { const l = src.split('\n'); return l.length > 1 && isRule(cellsOf(l[1])); };
  const alignOf = rule => /^:-+:$/.test(rule) ? 'center' : /-:$/.test(rule) ? 'right' : /^:/.test(rule) ? 'left' : '';
  const ruleFor = (align, like) => {
    const dash = '-'.repeat(Math.max(3, (like || '').replace(/:/g, '').length));
    return align === 'center' ? `:${dash}:` : align === 'right' ? `${dash}:` : align === 'left' ? `:${dash}` : dash;
  };
  function parseTable(src) {
    const lines = src.split('\n');
    const rows = lines.map((l, i) => ({ line: l, cells: cellsOf(l), rule: i === 1 && isRule(cellsOf(l)) }));
    const width = Math.max(...rows.map(r => r.cells.length));
    const aligns = Array.from({ length: width }, (_, c) => rows[1]?.rule ? alignOf(rows[1].cells[c] || '') : '');
    return { rows, width, aligns };
  }
  const rowLine = (cells, like) => {
    const lead = /^\s*\|/.test(like ?? '|') ? '| ' : '';
    const tail = /\|\s*$/.test(like ?? '|') ? ' |' : '';
    return lead + cells.join(' | ') + tail;
  };
  // A line break inside a cell is stored as <br>, the only way Markdown tables allow one.
  const cellMd = el => M.inlineMd(el).replace(/\n+$/, '').replace(/\n/g, '<br>').replace(/(?<!\\)\|/g, '\\|').trim();
  const cellHtml = md => M.inline(md.replace(/<br\s*\/?>/gi, '\n'));
  const plainMd = text => text.replace(/\r?\n/g, '<br>').replace(/(?<!\\)\|/g, '\\|').trim();
  const cellText = md => { const s = document.createElement('span'); s.innerHTML = cellHtml(md); return s.textContent.trim(); };
  const histRun = key => historyKeymap.find(b => b.key === key)?.run;

  /** Tab-separated text, as spreadsheets copy it (quoted cells may hold tabs and newlines). */
  function parseTSV(text) {
    const rows = [[]]; let cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; continue; }
      if (ch === '"' && cur === '') q = true;
      else if (ch === '\t') { rows[rows.length - 1].push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; rows[rows.length - 1].push(cur); cur = ''; rows.push([]); }
      else cur += ch;
    }
    rows[rows.length - 1].push(cur);
    while (rows.length && rows[rows.length - 1].every(c => c === '')) rows.pop();
    return rows;
  }
  /** Markdown for a new table from rows of plain text; the first row is the header. */
  function tableMd(rows) {
    const width = Math.max(2, ...rows.map(r => r.length));
    const line = r => '| ' + Array.from({ length: width }, (_, i) => plainMd(r[i] ?? '')).join(' | ') + ' |';
    return [line(rows[0] || []), '| ' + Array(width).fill('---').join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n');
  }

  class TableWidget extends WidgetType {
    constructor(src) { super(); this.src = src; }
    eq(o) { return o.src === this.src; }
    ignoreEvent() { return true; }
    ignoreMutation() { return true; }
    // The grid's current text lives on its element, so edits typed into it don't redraw it.
    toDOM(view) {
      const d = document.createElement('div');
      d.className = 'cm-opaque cm-table';
      d._src = this.src;
      T.wire(d, view);
      T.draw(d);
      return d;
    }
    updateDOM(d) {
      if (d._src !== this.src) { d._src = this.src; T.draw(d); } // changed elsewhere (undo, another app)
      return true;
    }
  }

  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; };
  const DOTS_H = '<svg viewBox="0 0 16 8" aria-hidden="true"><circle cx="4" cy="4" r="1.2"/><circle cx="8" cy="4" r="1.2"/><circle cx="12" cy="4" r="1.2"/></svg>';
  const DOTS_V = '<svg viewBox="0 0 8 16" aria-hidden="true"><circle cx="4" cy="4" r="1.2"/><circle cx="4" cy="8" r="1.2"/><circle cx="4" cy="12" r="1.2"/></svg>';
  const PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4v8M4 8h8"/></svg>';

  const T = {
    /** Listeners live on the widget's element, so redrawing the grid never doubles them. */
    wire(d, view) {
      d._view = view;
      d.addEventListener('mousedown', e => { e.stopPropagation(); if (e.target.closest('.cm-grip, .cm-add')) e.preventDefault(); });
      const commit = e => {
        const c = e.target.closest?.('th, td');
        if (c && !e.isComposing && !view._tn.opts.composing?.()) T.commit(d, c);
      };
      d.addEventListener('input', commit);
      d.addEventListener('compositionend', commit);
      d.addEventListener('keydown', e => T.key(d, e));
      d.addEventListener('contextmenu', e => T.cellMenu(d, e));
      d.addEventListener('paste', e => T.paste(d, e));
      d.addEventListener('mouseover', e => { const c = e.target.closest('th, td'); if (c && !d._drag) T.hover(d, c); });
      d.addEventListener('focusin', e => { const c = e.target.closest('th, td'); if (c && !d._drag) T.hover(d, c); });
      d.addEventListener('mouseleave', () => { if (!d._menu && !d._drag && !d.contains(document.activeElement)) d.classList.remove('hovering'); });
      d.addEventListener('focusout', () => setTimeout(() => {
        if (!d._menu && !d._drag && !d.contains(document.activeElement) && !d.matches(':hover')) d.classList.remove('hovering');
      }));
      d.addEventListener('pointerdown', e => {
        const g = e.target.closest('.cm-grip');
        if (g && e.button === 0) T.gripDown(d, g.dataset.kind, e);
      });
      d.addEventListener('click', e => {
        const a = e.target.closest('.cm-add');
        if (!a) return;
        const { rows, width } = parseTable(d._src);
        if (a.dataset.kind === 'col') T.addCol(d, width - 1, 1, 0);
        else T.addRow(d, rows.length - 1, 1, 0);
      });
    },
    draw(d, focus) {
      const { rows, width, aligns } = parseTable(d._src);
      const table = document.createElement('table');
      rows.forEach((r, ri) => {
        if (r.rule) return;
        const tr = table.insertRow();
        for (let c = 0; c < width; c++) {
          const cell = document.createElement(ri === 0 ? 'th' : 'td');
          cell.contentEditable = 'true';
          cell.spellcheck = true;
          cell.dataset.r = ri; cell.dataset.c = c;
          if (aligns[c]) cell.setAttribute('align', aligns[c]);
          cell.innerHTML = cellHtml(r.cells[c] ?? '');
          tr.appendChild(cell);
        }
      });
      const grip = kind => { const b = el('button', `cm-grip cm-grip-${kind}`, kind === 'col' ? DOTS_H : DOTS_V); b.type = 'button'; b.tabIndex = -1; b.dataset.kind = kind; b.ariaLabel = kind === 'col' ? 'Column' : 'Row'; return b; };
      const add = kind => { const b = el('button', `cm-add cm-add-${kind}`, PLUS); b.type = 'button'; b.tabIndex = -1; b.dataset.kind = kind; b.ariaLabel = kind === 'col' ? 'Add column' : 'Add row'; return b; };
      d.replaceChildren(table, grip('col'), grip('row'), add('col'), add('row'));
      table.addEventListener('scroll', () => d._hover && T.hover(d, T.cellAt(d, d._hover.r, d._hover.c)));
      d._hover = null;
      if (focus) {
        const cell = T.cellAt(d, focus[0], focus[1]) || d.querySelector('td, th');
        placeCaret(cell, focus[2] ?? 'end');
      }
    },
    cellAt(d, r, c) { return d.querySelector(`[data-r="${r}"][data-c="${c}"]`); },
    rowsIn(d) { return [...d.querySelectorAll('tr')].map(tr => +tr.firstChild.dataset.r); },
    width(d) { return d.querySelector('tr')?.children.length || 0; },
    activeCell() { const a = document.activeElement; return a?.matches?.('.cm-table th, .cm-table td') ? a : null; },

    /** Puts the column grip over the hovered cell's column and the row grip beside its row. */
    hover(d, cell) {
      if (!cell) return;
      const r = +cell.dataset.r, c = +cell.dataset.c;
      d._hover = { r, c };
      d.classList.add('hovering');
      const box = d.getBoundingClientRect(), tb = d.querySelector('table').getBoundingClientRect();
      const head = T.cellAt(d, 0, c).getBoundingClientRect(), row = cell.parentElement.getBoundingClientRect();
      const cg = d.querySelector('.cm-grip-col'), rg = d.querySelector('.cm-grip-row');
      const left = Math.max(tb.left, Math.min(tb.right, head.left + head.width / 2));
      cg.style.left = `${left - box.left}px`; cg.style.top = `${tb.top - box.top}px`;
      cg.hidden = head.right < tb.left || head.left > tb.right;
      rg.style.left = `${tb.left - box.left}px`; rg.style.top = `${row.top - box.top + row.height / 2}px`;
      const ac = d.querySelector('.cm-add-col'), ar = d.querySelector('.cm-add-row');
      ac.style.left = `${tb.right - box.left + 4}px`; ac.style.top = `${tb.top - box.top}px`; ac.style.height = `${tb.height}px`;
      ar.style.left = `${tb.left - box.left}px`; ar.style.top = `${tb.bottom - box.top + 4}px`; ar.style.width = `${tb.width}px`;
    },

    range(d) {
      const from = d._view.posAtDOM(d);
      return { from, to: from + d._src.length };
    },
    /** Writes the table's new text as the smallest change, so typing in a cell undoes like typing. */
    write(d, src) {
      const old = d._src;
      if (src === old) return;
      const { from } = T.range(d);
      let a = 0; while (a < old.length && a < src.length && old[a] === src[a]) a++;
      let b = 0; while (b < old.length - a && b < src.length - a && old[old.length - 1 - b] === src[src.length - 1 - b]) b++;
      d._src = src;
      d._view.dispatch({ changes: { from: from + a, to: from + old.length - b, insert: src.slice(a, src.length - b) }, userEvent: 'input.table' });
    },
    commit(d, cell) {
      const { rows, width } = parseTable(d._src);
      const r = rows[+cell.dataset.r];
      if (!r) return;
      const cells = Array.from({ length: width }, (_, i) => r.cells[i] ?? '');
      const md = cellMd(cell);
      if (cells[+cell.dataset.c] === md && r.cells.length === width) return;
      cells[+cell.dataset.c] = md;
      const lines = rows.map(x => x.line);
      lines[+cell.dataset.r] = rowLine(cells, r.line);
      T.write(d, lines.join('\n'));
    },
    /** Structural edits redraw the grid and put the caret back in a cell. */
    reshape(d, fn, focus) {
      const { rows, width } = parseTable(d._src);
      const grid = rows.map(r => ({ line: r.line, rule: r.rule, cells: Array.from({ length: width }, (_, i) => r.cells[i] ?? (r.rule ? '---' : '')), touched: r.cells.length !== width }));
      fn(grid, width);
      // A delimiter row keeps its own spacing style (|---|---| or | --- | --- |).
      const line = r => !r.touched ? r.line : r.rule && /\|-|\|:|^[-:]/.test(r.line.trim()) ? (/^\s*\|/.test(r.line) ? '|' : '') + r.cells.join('|') + (/\|\s*$/.test(r.line) ? '|' : '') : rowLine(r.cells, r.line);
      T.write(d, grid.map(line).join('\n'));
      T.draw(d, focus);
    },
    /** Source indexes of the body rows (everything below the delimiter row). */
    body(grid) { return grid.map((r, i) => i).filter(i => i > 0 && !grid[i].rule); },

    addRow(d, r, dir, focusCol) {
      let at = 0;
      T.reshape(d, (grid, width) => {
        at = r + (dir > 0 ? 1 : 0);
        if (at <= 1 && grid[1]?.rule) at = 2; // never above the header's delimiter row
        const like = grid[Math.min(at, grid.length - 1)]?.rule ? grid[0].line : grid[Math.min(at, grid.length - 1)].line;
        grid.splice(at, 0, { line: like, cells: Array(width).fill(''), touched: true });
      }, null);
      placeCaret(T.cellAt(d, at, focusCol), 'end');
    },
    addCol(d, c, dir, focusRow = 0) {
      const at = c + (dir > 0 ? 1 : 0);
      T.reshape(d, grid => { for (const row of grid) { row.cells.splice(at, 0, row.rule ? '---' : ''); row.touched = true; } }, [focusRow, at]);
    },
    delRow(d, r) {
      let focus = r;
      T.reshape(d, grid => {
        const body = T.body(grid);
        if (body.length <= 1) { grid[r].cells = grid[r].cells.map(() => ''); grid[r].touched = true; return; } // keep one row
        const i = body.indexOf(r);
        focus = i < body.length - 1 ? r : body[i - 1]; // rows below move up one
        grid.splice(r, 1);
      }, null);
      placeCaret(T.cellAt(d, focus, 0), 'end');
    },
    delCol(d, c) {
      if (T.width(d) <= 1) return;
      T.reshape(d, grid => { for (const row of grid) { row.cells.splice(c, 1); row.touched = true; } }, [0, Math.max(0, c - 1)]);
    },
    moveRow(d, r, to) { // to: the source index the row should end up before (body rows only)
      let landed = r;
      T.reshape(d, grid => {
        const [row] = grid.splice(r, 1);
        const at = to > r ? to - 1 : to;
        grid.splice(at, 0, row);
        landed = at;
      }, null);
      placeCaret(T.cellAt(d, landed, d._hover?.c ?? 0), 'end');
    },
    moveCol(d, c, to) { // to: the column index the column should end up before
      const at = to > c ? to - 1 : to;
      T.reshape(d, grid => { for (const row of grid) { const [x] = row.cells.splice(c, 1); row.cells.splice(at, 0, x); row.touched = true; } }, [0, at]);
    },
    dupRow(d, r) {
      T.reshape(d, grid => { grid.splice(r + 1, 0, { ...grid[r], cells: [...grid[r].cells] }); }, [r + 1, 0]);
    },
    clear(d, kind, i) {
      T.reshape(d, grid => {
        if (kind === 'row') { grid[i].cells = grid[i].cells.map(() => ''); grid[i].touched = true; return; }
        for (const row of grid) if (!row.rule && row.cells[i] !== '') { row.cells[i] = ''; row.touched = true; }
      }, kind === 'row' ? [i, 0] : [0, i]);
    },
    align(d, c, align) {
      T.reshape(d, grid => {
        if (!grid[1]?.rule) return;
        const now = alignOf(grid[1].cells[c]);
        if (now === align || (align === 'left' && now === '')) return;
        grid[1].cells[c] = ruleFor(align === 'left' ? '' : align, grid[1].cells[c]);
        grid[1].touched = true;
      }, [d._hover?.r ?? 0, c]);
    },
    sort(d, c, dir) {
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      T.reshape(d, grid => {
        const body = T.body(grid);
        const rows = body.map(i => grid[i]);
        rows.sort((a, b) => {
          const x = cellText(a.cells[c]), y = cellText(b.cells[c]);
          if (!x !== !y) return x ? -1 : 1; // empty cells go last either way
          return dir * coll.compare(x, y);
        });
        body.forEach((i, k) => { grid[i] = rows[k]; });
      }, [0, c]);
    },
    deleteTable(d) {
      const view = d._view, { from, to } = T.range(d), doc = view.state.doc;
      const end = Math.min(doc.length, to + (doc.sliceString(to, to + 1) === '\n' ? 1 : 0));
      view.dispatch({ changes: { from, to: end }, selection: { anchor: from }, userEvent: 'delete.table' });
      view.focus();
    },
    /** Leaves the table for the text before or after it. */
    leave(d, after) {
      const view = d._view, { from, to } = T.range(d), doc = view.state.doc;
      let pos = after ? Math.min(doc.length, to + 1) : Math.max(0, from - 1);
      if (after && to >= doc.length) { view.dispatch({ changes: { from: doc.length, insert: '\n' } }); pos = view.state.doc.length; }
      view.focus();
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    },

    key(d, e) {
      if (e.altKey || e.defaultPrevented) return;
      const cell = e.target.closest?.('th, td');
      if (!cell) return;
      const r = +cell.dataset.r, c = +cell.dataset.c;
      const rows = T.rowsIn(d), ri = rows.indexOf(r);
      const width = T.width(d);
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      const go = (rr, cc, where) => { const t = T.cellAt(d, rr, cc); if (t) { e.preventDefault(); placeCaret(t, where); } return !!t; };
      const sel = getSelection();
      const atStart = () => sel.isCollapsed && caretOffset(cell) === 0;
      const atEnd = () => sel.isCollapsed && caretOffset(cell) === cell.textContent.length;
      const fmt = name => { e.preventDefault(); T.format(d, cell, name); };
      if (mod && (k === 'z' || k === 'y')) {
        // Undo and redo go through the note's history, so they work the same inside a table.
        e.preventDefault();
        const run = histRun(k === 'y' || e.shiftKey ? 'Mod-y' : 'Mod-z');
        run?.(d._view);
        if (d.isConnected) placeCaret(T.cellAt(d, r, c) || d.querySelector('th, td'), 'end'); else d._view.focus();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) { if (c > 0) go(r, c - 1, 'all'); else if (ri > 0) go(rows[ri - 1], width - 1, 'all'); return; }
        if (c < width - 1) go(r, c + 1, 'all');
        else if (ri < rows.length - 1) go(rows[ri + 1], 0, 'all');
        else T.addRow(d, r, 1, 0);
      } else if (e.key === 'Enter' && e.shiftKey && !mod) { e.preventDefault(); document.execCommand('insertLineBreak'); }
      else if (e.key === 'Enter' && !mod) {
        e.preventDefault();
        if (ri < rows.length - 1) go(rows[ri + 1], c, 'end'); else T.addRow(d, r, 1, c);
      } else if (e.key === 'Enter') { e.preventDefault(); T.leave(d, true); }
      else if (e.key === 'ArrowDown' && !e.shiftKey) { if (ri < rows.length - 1) go(rows[ri + 1], c, 'end'); else { e.preventDefault(); T.leave(d, true); } }
      else if (e.key === 'ArrowUp' && !e.shiftKey) { if (ri > 0) go(rows[ri - 1], c, 'end'); else { e.preventDefault(); T.leave(d, false); } }
      else if (e.key === 'ArrowRight' && !e.shiftKey && atEnd()) { if (c < width - 1) go(r, c + 1, 'start'); else if (ri < rows.length - 1) go(rows[ri + 1], 0, 'start'); else { e.preventDefault(); T.leave(d, true); } }
      else if (e.key === 'ArrowLeft' && !e.shiftKey && atStart()) { if (c > 0) go(r, c - 1, 'end'); else if (ri > 0) go(rows[ri - 1], width - 1, 'end'); else { e.preventDefault(); T.leave(d, false); } }
      else if (e.key === 'Escape') { e.preventDefault(); T.leave(d, true); }
      // The note's own formatting shortcuts work in cells too.
      else if (mod && k === 'b' && !e.shiftKey) fmt('bold');
      else if (mod && k === 'i' && !e.shiftKey) fmt('italic');
      else if (mod && k === 'e' && !e.shiftKey) fmt('code');
      else if (mod && k === 'x' && e.shiftKey) fmt('strike');
      else if (mod && k === 'u') e.preventDefault();
      else if (mod && k === 'k' && !sel.isCollapsed) { e.preventDefault(); e.stopPropagation(); d._view._tn?.cmd('link'); }
    },

    /** Bold, italic, code, strikethrough and links on the selected text of a cell. */
    format(d, cell, name, arg) {
      cell.focus();
      if (name === 'bold') document.execCommand('bold');
      else if (name === 'italic') document.execCommand('italic');
      else if (name === 'strike') document.execCommand('strikeThrough');
      else if (name === 'code') {
        const sel = getSelection(), code = sel.anchorNode?.parentElement?.closest('code');
        if (code && cell.contains(code)) code.replaceWith(...code.childNodes);
        else if (!sel.isCollapsed) { const r = sel.getRangeAt(0), c = document.createElement('code'); c.textContent = r.toString(); r.deleteContents(); r.insertNode(c); }
      } else if (name === 'link') { if (arg) document.execCommand('createLink', false, arg); }
      else if (name === 'wikilink') { if (arg) document.execCommand('insertText', false, `[[${arg}]]`); }
      T.commit(d, cell);
      if (name === 'wikilink') { const md = cellMd(cell); cell.innerHTML = cellHtml(md); placeCaret(cell, 'end'); }
    },

    /** Pasting tab-separated text (from a spreadsheet) fills cells, adding rows and columns. */
    paste(d, e) {
      const cell = e.target.closest?.('th, td');
      if (!cell) return;
      e.preventDefault(); e.stopPropagation();
      const text = e.clipboardData.getData('text/plain') || '';
      const html = e.clipboardData.getData('text/html') || '';
      const grid = /\t/.test(text) || (/<table/i.test(html) && /\n/.test(text.trim())) ? parseTSV(text) : null;
      if (!grid || (grid.length === 1 && grid[0].length === 1)) {
        document.execCommand('insertText', false, (grid ? grid[0][0] : text).replace(/\s*\r?\n\s*/g, ' '));
        return;
      }
      const r0 = +cell.dataset.r, c0 = +cell.dataset.c;
      T.reshape(d, (rows, width) => {
        const need = c0 + Math.max(...grid.map(g => g.length));
        if (need > width) for (const row of rows) { while (row.cells.length < need) row.cells.push(row.rule ? '---' : ''); row.touched = true; }
        let src = r0;
        grid.forEach((vals, k) => {
          if (k > 0) { src++; if (rows[src]?.rule) src++; }
          if (!rows[src]) rows.push({ line: rows[rows.length - 1].line, cells: Array(need > width ? need : width).fill(''), touched: true });
          vals.forEach((v, j) => { rows[src].cells[c0 + j] = plainMd(v); });
          rows[src].touched = true;
        });
      }, [r0, c0]);
    },

    /** A grip press: a click opens the menu; a drag moves the row or column. */
    gripDown(d, kind, e) {
      e.preventDefault();
      const h = d._hover; if (!h) return;
      const idx = kind === 'col' ? h.c : h.r;
      const grip = e.target.closest('.cm-grip');
      const x0 = e.clientX, y0 = e.clientY;
      let drag = null;
      const targets = () => {
        // Boundaries a row or column can be dropped on, as [index to insert before, screen position].
        if (kind === 'col') {
          const heads = [...d.querySelectorAll('th')], rs = heads.map(x => x.getBoundingClientRect());
          return [...rs.map((b, i) => [i, b.left]), [heads.length, rs[rs.length - 1].right]];
        }
        const trs = [...d.querySelectorAll('tr')].slice(1), rs = trs.map(x => x.getBoundingClientRect());
        const rowsIdx = trs.map(x => +x.firstChild.dataset.r);
        return [...rs.map((b, i) => [rowsIdx[i], b.top]), [rowsIdx[rowsIdx.length - 1] + 1, rs[rs.length - 1].bottom]];
      };
      const move = ev => {
        if (!drag) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4 || (kind === 'row' && idx === 0)) return;
          drag = { line: el('div', `cm-drop cm-drop-${kind}`), to: null };
          d._drag = true; d.classList.add('dragging');
          d.appendChild(drag.line);
          T.mark(d, kind, idx, 'cm-drag-src');
        }
        const ts = targets(), p = kind === 'col' ? ev.clientX : ev.clientY;
        let best = ts[0];
        for (const t of ts) if (Math.abs(t[1] - p) < Math.abs(best[1] - p)) best = t;
        drag.to = best[0];
        const box = d.getBoundingClientRect(), tb = d.querySelector('table').getBoundingClientRect();
        Object.assign(drag.line.style, kind === 'col'
          ? { left: `${best[1] - box.left - 1}px`, top: `${tb.top - box.top}px`, height: `${tb.height}px` }
          : { top: `${best[1] - box.top - 1}px`, left: `${tb.left - box.left}px`, width: `${tb.width}px` });
      };
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        if (!drag) { T.gripMenu(d, kind, idx, grip); return; }
        drag.line.remove(); d._drag = false; d.classList.remove('dragging');
        T.mark(d, kind, idx, null);
        const to = drag.to;
        if (to == null || to === idx || to === idx + 1) return;
        if (kind === 'col') T.moveCol(d, idx, to); else T.moveRow(d, idx, to);
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    },
    /** Highlights a whole row or column (or clears it with cls null). */
    mark(d, kind, i, cls) {
      d.querySelectorAll('.cm-drag-src, .cm-picked').forEach(x => x.classList.remove('cm-drag-src', 'cm-picked'));
      if (!cls) return;
      d.querySelectorAll(kind === 'col' ? `[data-c="${i}"]` : `[data-r="${i}"]`).forEach(x => x.classList.add(cls));
    },

    gripMenu(d, kind, i, grip) {
      const { rows, width, aligns } = parseTable(d._src);
      const body = rows.map((r, k) => k).filter(k => k > 0 && !rows[k].rule);
      let items;
      if (kind === 'col') {
        const a = aligns[i] || 'left';
        items = [
          ['Align left', () => T.align(d, i, 'left'), true, a === 'left'],
          ['Align center', () => T.align(d, i, 'center'), true, a === 'center'],
          ['Align right', () => T.align(d, i, 'right'), true, a === 'right'],
          null,
          ['Sort A to Z', () => T.sort(d, i, 1), body.length > 1],
          ['Sort Z to A', () => T.sort(d, i, -1), body.length > 1],
          null,
          ['Add column left', () => T.addCol(d, i, -1), true],
          ['Add column right', () => T.addCol(d, i, 1), true],
          ['Move left', () => T.moveCol(d, i, i - 1), i > 0],
          ['Move right', () => T.moveCol(d, i, i + 2), i < width - 1],
          null,
          ['Clear column', () => T.clear(d, 'col', i), true],
          ['Delete column', () => T.delCol(d, i), width > 1, false, true],
        ];
      } else {
        const bi = body.indexOf(i);
        items = [
          ['Add row above', () => T.addRow(d, i, -1, 0), i > 0],
          ['Add row below', () => T.addRow(d, i, 1, 0), true],
          ['Move up', () => T.moveRow(d, i, body[bi - 1]), bi > 0],
          ['Move down', () => T.moveRow(d, i, (body[bi + 1] ?? i) + 1), bi >= 0 && bi < body.length - 1],
          ['Duplicate row', () => T.dupRow(d, i), i > 0],
          null,
          ['Clear row', () => T.clear(d, 'row', i), true],
          ['Delete row', () => T.delRow(d, i), i > 0, false, true],
        ];
      }
      const b = grip.getBoundingClientRect();
      T.mark(d, kind, i, 'cm-picked');
      T.popup(d, items, kind === 'col' ? b.left : b.right + 4, kind === 'col' ? b.bottom + 4 : b.top, () => T.mark(d, kind, i, null));
    },
    cellMenu(d, e) {
      const cell = e.target.closest('th, td');
      if (!cell) return;
      e.preventDefault(); e.stopPropagation();
      const r = +cell.dataset.r, c = +cell.dataset.c, width = T.width(d);
      const a = parseTable(d._src).aligns[c] || 'left';
      const rec = d._view._tn?.opts.recordItem?.();
      T.popup(d, [
        ...(rec ? [[...rec, true], null] : []),
        ['Add row above', () => T.addRow(d, r, -1, c), r > 0],
        ['Add row below', () => T.addRow(d, r, 1, c), true],
        ['Add column left', () => T.addCol(d, c, -1, r), true],
        ['Add column right', () => T.addCol(d, c, 1, r), true],
        null,
        ['Align left', () => T.align(d, c, 'left'), true, a === 'left'],
        ['Align center', () => T.align(d, c, 'center'), true, a === 'center'],
        ['Align right', () => T.align(d, c, 'right'), true, a === 'right'],
        null,
        ['Delete row', () => T.delRow(d, r), r > 0, false, true],
        ['Delete column', () => T.delCol(d, c), width > 1, false, true],
        ['Delete table', () => T.deleteTable(d), true, false, true],
      ], e.clientX, e.clientY, null, cell);
    },
    /** A small menu like the app's others. Items are [label, run, enabled, checked, danger]. */
    popup(d, items, x, y, onClose, back) {
      document.querySelector('.cm-table-menu')?.remove();
      document.querySelectorAll('.format-bar').forEach(b => { b.hidden = true; });
      const m = el('div', 'menu floating cm-table-menu');
      m.setAttribute('role', 'menu');
      const checks = items.some(it => it && it[3]);
      let lastSep = true;
      for (const it of items) {
        if (!it) { if (!lastSep) m.appendChild(el('div', 'menu-sep')); lastSep = true; continue; }
        if (!it[2]) continue;
        const b = el('button', it[4] ? 'danger' : '');
        b.textContent = it[0];
        b.setAttribute('role', it[0].startsWith('Align') ? 'menuitemradio' : 'menuitem');
        if (it[0].startsWith('Align')) b.setAttribute('aria-checked', String(!!it[3]));
        b.onmousedown = ev => ev.preventDefault();
        b.onclick = () => { done(); it[1](); };
        m.appendChild(b); lastSep = false;
      }
      if (m.lastChild?.classList.contains('menu-sep')) m.lastChild.remove();
      if (!checks) m.classList.add('no-checks');
      document.body.appendChild(m);
      d._menu = m;
      const w = m.offsetWidth, h = m.offsetHeight;
      m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`;
      m.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y))}px`;
      const close = ev => { if (!m.contains(ev.target)) done(); };
      function done() {
        m.remove(); d._menu = null; document.removeEventListener('mousedown', close, true); onClose?.();
      }
      setTimeout(() => document.addEventListener('mousedown', close, true));
      const btns = () => [...m.querySelectorAll('button')];
      m.addEventListener('keydown', ev => {
        const i = btns().indexOf(document.activeElement);
        if (ev.key === 'Escape') { ev.preventDefault(); done(); placeCaret(back || T.cellAt(d, d._hover?.r ?? 0, d._hover?.c ?? 0), 'end'); }
        else if (ev.key === 'ArrowDown') { ev.preventDefault(); btns()[(i + 1) % btns().length]?.focus(); }
        else if (ev.key === 'ArrowUp') { ev.preventDefault(); btns()[(i - 1 + btns().length) % btns().length]?.focus(); }
      });
      btns()[0]?.focus();
    },
  };

  /** Puts the caret in a table's cell once it's drawn (the table starting at pos). */
  function focusTable(view, pos, r, c) {
    requestAnimationFrame(() => {
      const at = view.domAtPos(pos), node = at.node.nodeType === 1 ? at.node.childNodes[at.offset] || at.node : at.node.parentElement;
      const d = node?.closest?.('.cm-table') || [...view.contentDOM.querySelectorAll('.cm-table')].find(x => view.posAtDOM(x) === pos);
      if (d) placeCaret(T.cellAt(d, r, c), 'end');
    });
  }
  /** Inserts a table (empty, or from rows of text) on its own lines at the caret. */
  function insertTable(view, rows) {
    const md = tableMd(rows?.length ? rows : [['', '', ''], ['', '', ''], ['', '', '']]);
    const sel = view.state.selection.main, ln = view.state.doc.lineAt(sel.head);
    const blank = !ln.text.trim();
    const from = blank ? ln.from : ln.to, to = blank ? ln.to : ln.to;
    const before = blank ? (ln.number > 1 && view.state.doc.line(ln.number - 1).text.trim() ? '\n' : '') : '\n\n';
    const nextLn = ln.number < view.state.doc.lines ? view.state.doc.line(ln.number + 1) : null;
    const after = nextLn && nextLn.text.trim() ? '\n\n' : nextLn ? '\n' : '\n';
    const start = from + before.length;
    view.dispatch({ changes: { from, to, insert: before + md + after }, selection: { anchor: start + md.length + 1 }, userEvent: 'input.table', scrollIntoView: true });
    focusTable(view, start, rows?.length ? 0 : 0, 0);
    return true;
  }
  // ---- list, quote and heading keys that act like a rich text editor ----
  const leadOf = text => /^\s*/.exec(text)[0];
  /** The list line above that this one would nest under (same indent), and its parent (less indent). */
  function listNeighbors(doc, ln, indent) {
    let sibling = null, parent = null;
    for (let n = ln.number - 1; n >= 1; n--) {
      const t = doc.line(n).text;
      if (!t.trim()) continue;
      const p = prefixOf(t);
      if (!p || p.kind !== 'list') { if (/^\s/.test(t)) continue; break; } // a wrapped paragraph inside an item
      const item = { ...p, lead: leadOf(t) };
      if (!sibling && p.indent <= indent) sibling = item;
      if (p.indent < indent) { parent = item; break; }
    }
    return { sibling: sibling && sibling.indent === indent ? sibling : null, parent };
  }
  /** The last line that belongs to the list item on line n: what's nested in it moves with it. */
  function itemEnd(doc, n) {
    const depth = leadOf(doc.line(n).text).length;
    let last = n;
    for (let i = n + 1; i <= doc.lines; i++) {
      const t = doc.line(i).text;
      if (!t.trim()) continue;
      if (leadOf(t).length <= depth) break;
      last = i;
    }
    return last;
  }
  /** Changes that put a list's numbers back in order after items around lines a..b moved. `fresh` lines
   * start at 1 where they begin a list of their own. Lists numbered 1. 1. 1. stay that way. */
  function renumber(state, a, b, fresh = false, low = false) {
    const doc = state.doc, inList = n => { const t = doc.line(n).text; return !t.trim() || prefixOf(t)?.kind === 'list' || /^\s/.test(t); };
    b = Math.min(b, doc.lines);
    let first = a, last = b;
    while (first > 1 && inList(first - 1)) first--;
    while (last < doc.lines && inList(last + 1)) last++;
    const levels = [], groups = [];
    for (let n = first; n <= last; n++) {
      const ln = doc.line(n), p = prefixOf(ln.text);
      if (!p || p.kind !== 'list') continue;
      while (levels.length && levels[levels.length - 1].indent > p.indent) levels.pop();
      const m = /^(\d+)([.)])/.exec(p.marker), kind = m ? m[2] : 'bullet';
      let top = levels[levels.length - 1];
      if (!top || top.indent < p.indent || top.kind !== kind) {
        if (top?.indent === p.indent) levels.pop();
        levels.push(top = { indent: p.indent, kind, items: [] });
        groups.push(top);
      }
      if (m) top.items.push({ n, at: ln.from + p.indent, num: +m[1], len: m[1].length });
    }
    const changes = [];
    for (const { items } of groups) {
      if (!items.some(it => it.n >= a) || !items.length) continue;
      if (items.length > 2 && items[1].num === items[0].num && items[2].num === items[0].num) continue;
      let want = fresh && items[0].n >= a && items[0].n <= b ? 1 : low ? Math.min(...items.map(it => it.num)) : items[0].num;
      for (const it of items) {
        if (it.num !== want && it.n >= Math.min(a, items[0].n)) changes.push({ from: it.at, to: it.at + it.len, insert: String(want) });
        want++;
      }
    }
    return changes;
  }
  /** One edit made of a change and the renumbering that follows from it. */
  function dispatchList(view, spec, a, b, fresh, low) {
    const mid = view.state.update({ ...spec, filter: false });
    const more = renumber(mid.state, a, b, fresh, low);
    if (!more.length) { view.dispatch({ ...spec, scrollIntoView: true }); return true; }
    const set = mid.state.changes(more);
    view.dispatch({ changes: mid.changes.compose(set), selection: mid.newSelection.map(set, 1), userEvent: spec.userEvent, scrollIntoView: true });
    return true;
  }
  /** Moving lines up or down keeps a numbered list in order. */
  function moveLines(view, dir) {
    const { state } = view, { doc } = state, r = state.selection.main;
    if (prefixOf(doc.lineAt(r.from).text)?.kind !== 'list' || inCodeAt(state, r.from)) return false;
    let made = null;
    stock(dir < 0 ? 'Alt-ArrowUp' : 'Alt-ArrowDown').run({ state, dispatch: tr => { made = tr; } });
    if (!made) return true;
    const a = Math.max(1, doc.lineAt(r.from).number - 1), b = Math.min(doc.lines, doc.lineAt(r.to).number + 1);
    return dispatchList(view, { changes: made.changes, selection: made.newSelection, userEvent: 'move.line' }, a, b, false, true);
  }
  /** Tab nests the selected list items under the one above; Shift-Tab moves them back out. What's
   * nested in them comes along. Other lines indent as before. */
  function indentItem(view, dir) {
    const { state } = view, { doc } = state, r = state.selection.main;
    const a = doc.lineAt(r.from), p = prefixOf(a.text);
    if (!p || p.kind !== 'list' || inCodeAt(state, a.from)) return false;
    let end = doc.lineAt(r.to).number;
    if (!r.empty && end > a.number && doc.line(end).from === r.to) end--;
    const { sibling, parent } = listNeighbors(doc, a, p.indent);
    if (dir > 0 && !sibling) return true;
    if (dir < 0 && !p.indent) return true;
    const lead = leadOf(a.text);
    // Lists indented with tabs (Obsidian's default) stay that way.
    const next = dir < 0 ? (parent ? parent.lead : '') : sibling.lead + (tabbed(doc, a.number) ? '\t' : ' '.repeat(sibling.marker.replace(/ \[.\]$/, '').length + 1));
    let last = end;
    for (let n = a.number; n <= end; n++) if (prefixOf(doc.line(n).text)?.kind === 'list') last = Math.max(last, itemEnd(doc, n));
    const changes = [];
    for (let n = a.number; n <= last; n++) {
      const ln = doc.line(n);
      if (!ln.text.trim()) continue;
      const own = leadOf(ln.text), keep = own.startsWith(lead) ? own.slice(lead.length) : '';
      changes.push({ from: ln.from, to: ln.from + own.length, insert: next + keep });
    }
    const set = state.changes(changes);
    // The caret stays at the same letter.
    const move = pos => { const ln = doc.lineAt(pos), own = leadOf(ln.text).length; return pos < ln.from + own ? set.mapPos(ln.from + own, 1) : set.mapPos(pos, 1); };
    return dispatchList(view, { changes: set, selection: { anchor: move(r.anchor), head: move(r.head) }, userEvent: 'input.indent' }, a.number, last, dir > 0);
  }
  function tabbed(doc, n) {
    for (let i = Math.max(1, n - 200); i <= Math.min(doc.lines, n + 200); i++) if (/^\t+(?:[-*+]|\d+[.)])\s/.test(doc.line(i).text)) return true;
    return false;
  }
  /** Enter on an empty list item or quote line ends the list (or steps out one level), instead of adding blank lines. */
  function exitEmptyItem(view) {
    const { state } = view, r = state.selection.main;
    if (!r.empty || state.selection.ranges.length > 1) return false;
    const ln = state.doc.lineAt(r.head);
    const p = prefixOf(ln.text);
    if (!p || p.kind === 'heading' || ln.text.slice(p.end).trim() || inCodeAt(state, ln.from)) return false;
    if (p.kind === 'list' && p.indent > 0) return indentItem(view, -1);
    // A blank line goes between, or the next line's text would join the last item (or quote) in Markdown.
    const prev = ln.number > 1 ? state.doc.line(ln.number - 1).text : '';
    const insert = prev.trim() ? '\n' : '';
    view.dispatch({ changes: { from: ln.from, to: ln.to, insert }, selection: { anchor: ln.from + insert.length }, userEvent: 'delete' });
    return true;
  }
  /** Backspace just after a bullet, checkbox, number, quote mark or heading mark removes it (a nested item steps out first). */
  function removeMarker(view) {
    const { state } = view, r = state.selection.main;
    if (!r.empty || state.selection.ranges.length > 1) return false;
    const ln = state.doc.lineAt(r.head);
    const p = prefixOf(ln.text);
    // In rich text the marker is hidden, so the caret before it (Home) counts as after it too.
    const before = r.head === ln.from && p && p.kind !== 'heading' && !state.field(reveal, false);
    if (!p || (r.head !== ln.from + p.end && !before) || inCodeAt(state, ln.from)) return false;
    if (p.kind === 'list' && !ln.text.slice(p.end).trim() && ln.number > 1 && ln.number < state.doc.lines) {
      // An empty item between two others: one Backspace closes the gap.
      const near = [ln.number - 1, ln.number + 1].map(n => prefixOf(state.doc.line(n).text));
      if (!p.indent && near.every(q => q?.kind === 'list')) {
        const prev = state.doc.line(ln.number - 1);
        return dispatchList(view, { changes: { from: prev.to, to: ln.to }, selection: { anchor: prev.to }, userEvent: 'delete.line' }, ln.number - 1, ln.number - 1);
      }
    }
    if (p.kind === 'list' && p.indent > 0) return indentItem(view, -1);
    // Text right under a list item or quote would join it, so a blank line separates them.
    const prev = p.kind !== 'heading' && ln.number > 1 ? prefixOf(state.doc.line(ln.number - 1).text) : null;
    const insert = prev && prev.kind !== 'heading' ? '\n' : '';
    view.dispatch({ changes: { from: ln.from, to: ln.from + p.end, insert }, selection: { anchor: ln.from + insert.length }, userEvent: 'delete' });
    return true;
  }


  // ---- Enter, Backspace, Delete and the arrow keys around blocks ----

  /** The drawn block (a table, callout, math, HTML or embed) covering a line, or null. */
  function blockAt(state, ln) {
    let hit = null;
    state.field(preview).all.between(ln.from, ln.to, (from, to, d) => {
      if (!d.spec.block || !d.spec.widget) return undefined;
      hit = { from, to, kind: d.spec.widget instanceof TableWidget ? 'table' : d.spec.widget.block.kind };
      return false;
    });
    return hit;
  }
  /** Moves the caret into a drawn block, from above (dir 1) or below. */
  function enterBlock(view, block, dir) {
    if (block.kind !== 'table') { view.dispatch({ selection: { anchor: dir > 0 ? contentStart(view.state, view.state.doc.lineAt(block.from)) : block.to }, scrollIntoView: true }); return true; }
    const d = [...view.contentDOM.querySelectorAll('.cm-table')].find(x => view.posAtDOM(x) === block.from);
    if (!d) return false;
    const rows = T.rowsIn(d);
    placeCaret(T.cellAt(d, dir > 0 ? rows[0] : rows[rows.length - 1], dir > 0 ? 0 : T.width(d) - 1), dir > 0 ? 'start' : 'end');
    return true;
  }
  const onlyImage = text => /^\s*(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\))\s*$/.test(text) && !!(M.imageOf(text.trim()) || M.mediaTag(text.trim()));
  const rich = state => !state.field(reveal, false);

  /** A "---" divider, which would turn text right above it into a heading: the blank line stays. */
  const underlines = (state, n) => n <= state.doc.lines && /^ {0,3}-+\s*$/.test(state.doc.line(n).text) && isDivider(state, state.doc.line(n));

  /** Typing and deleting across the edge of a recording's block leave it a block: its last line stays
   * on its own as long as the recording is there, and goes when that does. */
  const Transaction = EditorState.create({}).update({}).constructor;
  const keepFrames = EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !/^(input|delete)/.test(tr.annotation(Transaction.userEvent) || '')) return tr;
    const was = tr.startState.doc;
    let near = false;
    tr.changes.iterChangedRanges((a, b) => { near ||= /!\[|<!-- \/recording/.test(was.sliceString(was.lineAt(a).from, was.lineAt(b).to)); });
    if (!near) return tr;
    const now = tr.newDoc, changes = [], size = M.REC_END.length;
    for (const f of M.frames(was.toString())) {
      const kept = now.lineAt(tr.changes.mapPos(f.from, 1)).text.includes(f.line);
      const end = tr.changes.mapPos(f.end, 1), ln = now.lineAt(end), there = now.sliceString(end, end + size) === M.REC_END;
      if (!there) { if (kept) changes.push({ from: end, insert: `\n${M.REC_END}${ln.to > end ? '\n' : ''}` }); continue; }
      if (!kept) { changes.push({ from: ln.from === end && end + size === ln.to ? Math.max(0, end - 1) : end, to: end + size }); continue; }
      if (ln.from < end) changes.push({ from: end, insert: '\n' });
      if (ln.to > end + size && ln.text.slice(end + size - ln.from).trim()) changes.push({ from: end + size, insert: '\n' });
    }
    return changes.length ? [tr, { changes, sequential: true }] : tr;
  });

  /** Backspace at the start of a line whose line above isn't plain text. */
  function joinBack(view) {
    const { state } = view, { doc } = state, ln = doc.lineAt(state.selection.main.head);
    if (ln.number === 1) return false;
    const prev = doc.line(ln.number - 1), blank = !ln.text.trim();
    const block = blockAt(state, prev);
    const f = fenceAt(state, ln.from);
    if (f?.closed && ln.number > f.first && ln.number < f.last) {
      // The first line of code: an empty block goes, any other stays whole.
      if (ln.number !== f.first + 1) return false;
      const code = doc.sliceString(ln.from, doc.line(f.last - 1).to);
      if (!code.trim()) view.dispatch({ changes: { from: f.from, to: f.to }, selection: { anchor: f.from }, userEvent: 'delete.block' });
      return true;
    }
    const drop = blank ? { changes: { from: prev.to, to: ln.to }, userEvent: 'delete.line' } : null;
    if (block && block.kind !== 'embed') { if (drop) view.dispatch(drop); return enterBlock(view, block, -1); }
    if (block || onlyImage(prev.text)) { view.dispatch({ ...drop, selection: { anchor: prev.to } }); return true; }
    if (rich(state) && blank && prev.text.trim() && underlines(state, ln.number + 1)) { view.dispatch({ selection: { anchor: prev.to } }); return true; }
    if (!rich(state) || !noText(state, prev)) return false;
    if (isDivider(state, prev)) view.dispatch({ changes: { from: prev.from, to: ln.from }, userEvent: 'delete.block' });
    else view.dispatch({ ...drop, selection: { anchor: doc.line(prev.number - 1).to }, scrollIntoView: true });
    return true;
  }
  /** Delete at the end of a line: the next line's text comes up without its bullet or #s. */
  function joinForward(view) {
    const { state } = view, { doc } = state, ln = doc.lineAt(state.selection.main.head);
    if (ln.number === doc.lines) return false;
    const next = doc.line(ln.number + 1), blank = !ln.text.trim();
    const f = fenceAt(state, ln.from);
    if (f?.closed && ln.number > f.first && ln.number < f.last) return ln.number === f.last - 1;
    const block = blockAt(state, next), drop = blank ? { changes: { from: ln.from, to: next.from }, userEvent: 'delete.line' } : null;
    if (block && block.kind !== 'embed') {
      if (drop) view.dispatch(drop);
      return enterBlock(view, blank ? { ...block, from: ln.from, to: block.to - (next.from - ln.from) } : block, 1);
    }
    if (rich(state) && noText(state, next)) {
      if (isDivider(state, next)) view.dispatch({ changes: { from: ln.to, to: next.to }, userEvent: 'delete.block' });
      else if (drop) view.dispatch(drop);
      else view.dispatch({ selection: { anchor: doc.line(next.number + 1).from } });
      return true;
    }
    if (rich(state) && !blank && !next.text.trim() && underlines(state, next.number + 1)) {
      view.dispatch({ changes: { from: ln.to, to: doc.line(next.number + 1).to }, userEvent: 'delete.block' });
      return true;
    }
    const start = contentStart(state, next);
    if (blank || start === next.from) return false;
    return dispatchList(view, { changes: { from: ln.to, to: start }, selection: { anchor: ln.to }, userEvent: 'delete.forward' }, ln.number, ln.number);
  }

  const stock = key => defaultKeymap.find(b => (b.key || b.mac) === key);
  /** Deletes a letter or word of what's shown: hidden symbols beside the caret don't count as text. */
  function deleteShown(view, key, dir) {
    const { state } = view, r = state.selection.main, base = stock(key).run;
    if (!r.empty) return false;
    const ln = state.doc.lineAt(r.head);
    const marks = rich(state) ? marksOf(spansIn(state, r.head, r.head)) : [];
    const at = skipMarks(marks, r.head, dir);
    // A link to a note goes as a whole: losing one letter would point it at another note.
    const note = rich(state) && spansIn(state, r.head, r.head).find(s => s.kind === 'wikilink' && (dir < 0 ? s.to : s.from) === r.head && s.openTo === s.from + 2);
    if (note) { view.dispatch({ changes: { from: note.from, to: note.to }, scrollIntoView: true, userEvent: dir < 0 ? 'delete.backward' : 'delete.forward' }); return true; }
    if (at === (dir < 0 ? ln.from : ln.to) && (dir < 0 ? joinBack(view) : joinForward(view))) return true;
    if (at === r.head) return false;
    let made = null;
    const from = state.update({ selection: { anchor: at }, filter: false }).state;
    base({ state: from, dispatch: tr => { made = tr; } });
    // wholeEdits has been over it already.
    if (made) view.dispatch({ changes: made.changes, selection: made.newSelection, effects: made.effects, filter: false, scrollIntoView: true, userEvent: dir < 0 ? 'delete.backward' : 'delete.forward' });
    return true;
  }

  /** The arrow keys by letter or word, in one step past hidden symbols. */
  function moveShown(view, dir, group, extend) {
    const { state } = view, r = state.selection.main;
    if (!r.empty && !extend) return false;
    const { doc } = state, ln = doc.lineAt(r.head);
    if (view.textDirectionAt(r.head) !== 0) return false; // right-to-left text keeps the usual keys
    const spans = rich(state) ? spansIn(state, r.head, r.head) : [];
    const start = rich(state) ? contentStart(state, ln) : ln.from;
    const put = head => { view.dispatch({ selection: extend ? { anchor: r.anchor, head } : { anchor: head }, scrollIntoView: true, userEvent: 'select' }); return true; };
    let at = skipMarks(marksOf(spans), r.head, dir);
    if (dir < 0 ? at <= start : at === ln.to) {
      const next = ln.number + dir;
      if (next < 1 || next > doc.lines) return dir < 0 && at < r.head ? put(at) : dir < 0 && r.head > ln.from;
      const line = doc.line(next), block = !extend && blockAt(state, line);
      if (block && block.kind !== 'embed') return enterBlock(view, block, dir);
      return dir < 0 ? put(line.to) : at !== r.head || line.from !== contentStart(state, line) ? put(rich(state) ? Math.max(line.from, noText(state, line) ? line.from : contentStart(state, line)) : line.from) : false;
    }
    if (!spans.length) return false;
    // Inline code has a visible edge, so the caret stops on both sides of it.
    if (!group && spans.some(s => s.kind === 'code' && (dir < 0 ? s.to === r.head : s.closeFrom === r.head))) return false;
    if (!group && at === r.head) return false;
    const to = (group ? view.moveByGroup(EditorSelection.cursor(at), dir > 0) : view.moveByChar(EditorSelection.cursor(at), dir > 0)).head;
    return put(dir < 0 ? Math.max(start, to) : to);
  }

  /** Up and down go into tables and callouts, and past the hidden lines around code. */
  function moveLine(view, dir, leave) {
    const { state } = view, { doc } = state, r = state.selection.main;
    if (!r.empty) return false;
    const ln = doc.lineAt(r.head), to = view.moveVertically(r, dir > 0).head;
    if (doc.lineAt(to).number === ln.number) {
      const a = view.coordsAtPos(r.head), b = view.coordsAtPos(to);
      if (a && b && Math.abs(a.top - b.top) > 4) return false; // another row of the same wrapped line
    }
    const n = ln.number + dir;
    if (n < 1) return !!leave?.();
    if (n > doc.lines) return false;
    const next = doc.line(n), block = blockAt(state, next);
    if (block && block.kind !== 'embed') return enterBlock(view, block, dir);
    if (dir > 0 && rich(state) && noText(state, next)) {
      let k = n;
      while (k <= doc.lines && noText(state, doc.line(k))) k++;
      if (k > doc.lines) { view.dispatch({ changes: { from: doc.length, insert: '\n' }, selection: { anchor: doc.length + 1 }, scrollIntoView: true, userEvent: 'input' }); return true; }
    }
    return false;
  }

  /** The line after a code block, made if there isn't an empty one. */
  function leaveCode(view, f, cut) {
    const { doc } = view.state, last = doc.line(f.last);
    const next = f.last < doc.lines ? doc.line(f.last + 1) : null;
    const make = !next || next.text.trim();
    const changes = view.state.changes([...(cut ? [cut] : []), ...(make ? [{ from: last.to, insert: '\n' }] : [])]);
    view.dispatch({ changes, selection: { anchor: changes.mapPos(last.to, -1) + 1 }, scrollIntoView: true, userEvent: 'input.block' });
    return true;
  }
  /** Enter where it does something other than add a line: after ```, out of code, on a divider,
   * and before the text of a heading or list item. */
  function enterBlocks(view) {
    const { state } = view, { doc } = state, r = state.selection.main;
    if (!r.empty) return false;
    const ln = doc.lineAt(r.head), f = fenceAt(state, ln.from);
    const fence = /^(\s*)(```+|~~~+)[^`]*$/.exec(ln.text);
    if (fence && f && f.first === ln.number && r.head === ln.to && (!f.closed || rich(state))) {
      const pair = f.closed && f.last === f.first + 1; // closed as it was typed
      view.dispatch({ changes: { from: ln.to, insert: '\n' + fence[1] + (pair ? '' : '\n' + fence[1] + fence[2]) }, selection: { anchor: ln.to + 1 + fence[1].length }, scrollIntoView: true, userEvent: 'input.block' });
      return true;
    }
    if (f?.closed && ln.number === f.last - 1 && ln.number > f.first + 2 && !ln.text.trim() && !doc.line(ln.number - 1).text.trim())
      return leaveCode(view, f, { from: doc.line(ln.number - 2).to, to: ln.to }); // two empty lines in a row end the code
    if (f) return false;
    if (/^-{3,}\s*$/.test(ln.text) && r.head === ln.to && ln.number > 1 && doc.line(ln.number - 1).text.trim() && !isDivider(state, ln)) {
      // Under a line of text "---" would make it a heading, so a blank line goes between.
      view.dispatch({ changes: [{ from: ln.from, insert: '\n' }, { from: ln.to, insert: '\n' }], selection: { anchor: ln.to + 2 }, scrollIntoView: true, userEvent: 'input.block' });
      return true;
    }
    const p = prefixOf(ln.text);
    if (!p && ln.text.trim() && contentStart(state, ln) > ln.from) {
      // On a list item's second line, Enter starts the next item, as it does on the first.
      let n = ln.number - 1;
      while (n > 1 && prefixOf(doc.line(n).text)?.kind !== 'list') n--;
      const item = prefixOf(doc.line(n).text);
      if (item?.kind !== 'list' || item.indent >= leadOf(ln.text).length) return false;
      const insert = '\n' + leadOf(doc.line(n).text) + item.marker.replace(/\[[xX]\]/, '[ ]') + ' ';
      return dispatchList(view, { changes: { from: r.head, insert }, selection: { anchor: r.head + insert.length }, userEvent: 'input' }, n, ln.number + 1);
    }
    if (!p || p.kind === 'quote' || r.head !== ln.from + p.end || !ln.text.slice(p.end).trim()) return false;
    if (p.kind === 'heading') { view.dispatch({ changes: { from: ln.from, insert: '\n' }, scrollIntoView: true, userEvent: 'input.block' }); return true; }
    const insert = ln.text.slice(0, p.end).replace(/\[[xX]\]/, '[ ]') + '\n';
    return dispatchList(view, { changes: { from: ln.from, insert }, selection: { anchor: r.head + insert.length }, userEvent: 'input.block' }, ln.number, ln.number + 1);
  }
  /** Enter over a selection: it's deleted first, which keeps the formats around it whole. */
  function clearFirst(view) {
    const r = view.state.selection.main;
    if (!r.empty && rich(view.state)) view.dispatch({ changes: { from: r.from, to: r.to }, userEvent: 'delete.selection' });
    return false;
  }
  /** Shift-Enter in a list item or quote starts a new line that's still part of it. */
  function softBreak(view) {
    const { state } = view, r = state.selection.main, ln = state.doc.lineAt(r.from), p = prefixOf(ln.text);
    if (inCodeAt(state, r.from)) return false;
    let lead = '';
    if (p?.kind === 'list') lead = leadOf(ln.text) + ' '.repeat(p.marker.replace(/ \[.\]$/, '').length + 1);
    else if (p?.kind === 'quote') lead = leadOf(ln.text) + '> ';
    else if (contentStart(state, ln) > ln.from) lead = leadOf(ln.text);
    if (!lead) return false;
    view.dispatch(state.update({ changes: { from: r.from, to: r.to, insert: '\n' + lead }, selection: { anchor: r.from + 1 + lead.length }, scrollIntoView: true, userEvent: 'input' }));
    return true;
  }

  /** Pastes lines into a list or quote as more of the same: list items join the list at its level,
   * and plain lines become items (or quoted lines). False when an ordinary paste will do. */
  function pasteLines(view, text) {
    const { state } = view, { doc } = state, r = state.selection.main, ln = doc.lineAt(r.from), p = prefixOf(ln.text);
    if (!p || p.kind === 'heading' || r.from < ln.from + p.end || r.to > ln.to || inCodeAt(state, ln.from)) return false;
    const lines = text.replace(/\n+$/, '').split('\n');
    const items = prefixOf(lines[0])?.kind === 'list';
    if (lines.length < 2 && !items) return false;
    if (p.kind === 'quote') {
      const insert = lines.map((l, i) => (i ? leadOf(ln.text) + '> ' : '') + l).join('\n');
      view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length }, scrollIntoView: true, userEvent: 'input.block' });
      return true;
    }
    const full = lines.filter(l => l.trim());
    if (items ? !full.every(l => /^\s/.test(l) || prefixOf(l)?.kind === 'list') : full.some(l => /^\s*(#{1,6} |```|~~~|>|\||\$\$)/.test(l) || prefixOf(l))) return false;
    const lead = leadOf(ln.text), cut = leadOf(lines[0]).length;
    let at = r.from, insert;
    if (items) {
      const empty = !(doc.sliceString(ln.from + p.end, r.from) + doc.sliceString(r.to, ln.to)).trim();
      insert = (empty ? '' : '\n') + full.map(l => lead + l.slice(Math.min(cut, leadOf(l).length))).join('\n');
      if (empty) at = ln.from;
    } else insert = full.map((l, i) => (i ? lead + p.marker.replace(/\[[xX]\]/, '[ ]') + ' ' : '') + l.trim()).join('\n');
    return dispatchList(view, { changes: { from: at, to: at === ln.from ? ln.to : r.to, insert }, selection: { anchor: at + insert.length }, userEvent: 'input.block' }, ln.number, ln.number + full.length);
  }

  /** A triple click selects a line's text, not its bullet or the start of the next line. */
  function lineClick(view, e) {
    if (e.button !== 0 || e.detail !== 3) return null;
    const lineOf = ev => { const { doc } = view.state, ln = doc.lineAt(Math.min(doc.length, view.posAtCoords({ x: ev.clientX, y: ev.clientY }, false))); return [contentStart(view.state, ln), ln.to]; };
    let first = lineOf(e);
    return {
      update(u) { if (u.docChanged) first = first.map(x => u.changes.mapPos(x)); },
      get(ev) { const [a, b] = lineOf(ev); return EditorSelection.single(a < first[0] ? first[1] : first[0], a < first[0] ? a : Math.max(first[1], b)); },
    };
  }

  /** Enter at the end of a line like "| Name | Role |" adds the delimiter row and a first row. */
  function startTable(view) {
    const sel = view.state.selection.main;
    if (!sel.empty) return false;
    const doc = view.state.doc, ln = doc.lineAt(sel.head);
    if (sel.head !== ln.to || !/^\s*\|.*\|/.test(ln.text)) return false;
    const cells = cellsOf(ln.text);
    if (cells.length < 2) return false;
    if (ln.number > 1 && /^\s*\|/.test(doc.line(ln.number - 1).text)) return false;
    if (ln.number < doc.lines && /^\s*\|/.test(doc.line(ln.number + 1).text)) return false;
    const insert = '\n' + rowLine(cells.map(() => '---'), ln.text) + '\n' + rowLine(cells.map(() => ''), ln.text);
    view.dispatch({ changes: { from: ln.to, insert }, selection: { anchor: ln.to + insert.length }, userEvent: 'input.table' });
    focusTable(view, ln.from, 2, 0);
    return true;
  }

  function caretOffset(el) {
    const sel = getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode)) return -1;
    const r = document.createRange();
    r.selectNodeContents(el);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    return r.toString().length;
  }
  function placeCaret(el, where) {
    if (!el) return;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    if (where === 'start') r.collapse(true);
    else if (where !== 'all') r.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(r);
  }

  // ---- the insert menu: "/" at the start of a line, or after a space ----
  // Typing after the slash filters it; Enter or a click swaps "/query" for the block.

  const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const INSERTS = [
    ['table', 'Table', 'grid rows columns spreadsheet', svg('M4 5h16v14H4zM4 10h16M4 15h16M10 5v14')],
    ['heading', 'Heading', 'title h2 header', '<span class="glyph">H</span>'],
    ['bullets', 'Bulleted list', 'list unordered ul', svg('M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01')],
    ['numbers', 'Numbered list', 'list ordered ol 1.', svg('M10 6h10M10 12h10M10 18h10M4 4.5h1.5V9M4 14.5h2.5L4 18h2.5')],
    ['checklist', 'Checklist', 'todo task checkbox', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>'],
    ['quote', 'Quote', 'blockquote', svg('M6 17h3l2-4V7H5v6h3zM14 17h3l2-4V7h-6v6h3z')],
    ['codeblock', 'Code block', 'fence pre snippet', svg('m8 8-4 4 4 4M16 8l4 4-4 4')],
    ['divider', 'Divider', 'rule line hr separator', svg('M4 12h16')],
    ['record', 'Record', 'recording voice audio microphone sound', svg('M12 3.5a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3')],
  ];
  const insertMatches = q => {
    q = q.toLowerCase();
    const hits = INSERTS.filter(it => (it[0] !== 'record' || window.TinyRecorder?.menuItem()?.[0] === 'Record here') && (`${it[1]} ${it[2]}`.toLowerCase().split(/\s+/).some(w => w.startsWith(q)) || it[1].toLowerCase().includes(q)));
    return hits.sort((a, b) => +!a[1].toLowerCase().startsWith(q) - +!b[1].toLowerCase().startsWith(q));
  };
  /** Whether "/" typed at pos should open the insert menu: line start or after a space, outside code. */
  function slashOpens(state, pos) {
    const before = pos > state.doc.lineAt(pos).from ? state.doc.sliceString(pos - 1, pos) : '';
    if (before && !/\s/.test(before)) return false;
    for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
      if (/^(FencedCode|CodeBlock|InlineCode|CodeText|HTMLBlock|Table)$/.test(n.name)) return false;
    }
    return true;
  }
  /** A fenced code block on its own lines, with the caret inside. */
  function insertCodeBlock(view) {
    const ln = view.state.doc.lineAt(view.state.selection.main.head);
    const blank = !ln.text.trim();
    const lead = blank ? '' : '\n\n';
    const insert = lead + '```\n\n```';
    view.dispatch({ changes: { from: blank ? ln.from : ln.to, to: ln.to, insert }, selection: { anchor: (blank ? ln.from : ln.to) + lead.length + 4 }, userEvent: 'input', scrollIntoView: true });
  }
  /** A divider line. A blank line goes before it, so the text above doesn't become a heading. */
  function insertDivider(view) {
    const doc = view.state.doc, ln = doc.lineAt(view.state.selection.main.head);
    const blank = !ln.text.trim();
    const prev = blank && ln.number > 1 ? doc.line(ln.number - 1).text.trim() : '';
    const insert = (blank ? (prev ? '\n' : '') : '\n\n') + '---\n\n';
    const from = blank ? ln.from : ln.to;
    view.dispatch({ changes: { from, to: ln.to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input', scrollIntoView: true });
  }

  /** An inline image embed, shown in place of its Markdown. */
  class ImageWidget extends WidgetType {
    constructor(md) { super(); this.md = md; }
    eq(o) { return o.md === this.md; }
    toDOM(view) {
      const d = document.createElement('span');
      d.className = 'cm-img embed-img';
      d.innerHTML = M.imgTag(M.imageOf(this.md));
      return watchSize(d, view);
    }
    ignoreEvent() { return false; }
  }

  /** A recording: its recorder bar while it runs, then its playbar. Or a clip. recorder.js draws them. */
  class RecordingWidget extends WidgetType {
    constructor(md) { super(); this.md = md; }
    eq(o) { return o.md === this.md; }
    toDOM(view) {
      const d = document.createElement('span');
      d.className = 'cm-rec embed-rec';
      d.innerHTML = M.mediaTag(this.md);
      return watchSize(d, view);
    }
    ignoreEvent() { return true; } // its buttons aren't clicks in the text
  }

  // ---- what to show for the current text and selection ----

  const OPAQUE = new Set(['callout', 'table', 'embed', 'math', 'html']);
  const hide = Decoration.replace({});
  const noSpell = Decoration.mark({ attributes: { spellcheck: 'false' } });
  const line = cls => Decoration.line({ class: cls });
  const mark = (cls, attrs) => Decoration.mark({ class: cls, attributes: attrs });

  /** Block ranges from the classic splitter, so both engines agree on what a block is. */
  function blocksOf(text, offset) {
    const parts = M.split(text);
    let pos = offset + parts.lead.length;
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
  // A mouse press freezes what's revealed until the click or drag ends, as Joplin and SilverBullet
  // do: revealing syntax under the pointer moves the text the drag is selecting.
  const setHeld = StateEffect.define();
  const held = StateField.define({
    create: () => null,
    update: (v, tr) => { for (const e of tr.effects) if (e.is(setHeld)) v = e.value; return v && tr.docChanged ? v.map(tr.changes) : v; },
  });
  // Lines to draw again (after a click ends or an input method finishes a word).
  const redraw = StateEffect.define();
  const setReveal = StateEffect.define();
  const reveal = StateField.define({
    create: () => false,
    update: (v, tr) => { for (const e of tr.effects) if (e.is(setReveal)) v = e.value; return v; },
  });

  function build(state, tree, start, end) {
    const doc = state.doc;
    const firstLine = doc.lineAt(start).number, lastLine = doc.lineAt(end).number;
    const blocks = [];
    const caretLines = [];
    if (state.field(focused, false)) for (const r of state.selection.ranges) {
      caretLines.push([doc.lineAt(r.from).from, doc.lineAt(r.to).to]);
    }
    // Lines whose syntax shows. Tables, callouts and code fences still open as source under the caret
    // in rich text, because there is no other way to edit them.
    const showSyntax = state.field(reveal, false);
    const hidden = [];
    const caretIn = (from, to) => caretLines.some(([a, b]) => a <= to && b >= from);
    const decos = [];
    const add = (from, to, d) => {
      if (from < start || from > end || to < from || (from === to && !d.point)) return;
      decos.push(d.range(from, to));
      if (d.spec.widget || d === hide) { if (to > from) hidden.push(Decoration.mark({}).range(from, to)); }
    };
    const covered = []; // ranges replaced by block widgets; nothing else is decorated inside them

    for (const b of blocksOf(doc.sliceString(start, end), start)) {
      // Retain boundaries even while the block is open for editing.
      if (OPAQUE.has(b.kind) || b.kind === 'fence' || b.kind === 'quote')
        blocks.push(Decoration.mark({}).range(b.from, b.to));
      // Tables always stay a grid you type into; only the Code style shows their Markdown.
      if (b.kind === 'table') {
        if (!isTableSrc(b.src)) continue; // pipes without a delimiter row are just text
        add(b.from, b.to, Decoration.replace({ widget: new TableWidget(b.src), block: true }));
        covered.push([b.from, b.to]);
        continue;
      }
      if (b.kind === 'recend') {
        if (showSyntax && caretIn(b.from, b.to)) continue;
        add(b.from, b.from, line('cm-rec-end'));
        add(b.from, b.to, hide);
        covered.push([b.from, b.to]);
        continue;
      }
      if (!OPAQUE.has(b.kind) || caretIn(b.from, b.to)) continue;
      add(b.from, b.to, Decoration.replace({ widget: new BlockWidget({ kind: b.kind, src: b.src }), block: true }));
      covered.push([b.from, b.to]);
    }
    const inCovered = pos => covered.some(([f, t]) => pos >= f && pos <= t);

    const codeRanges = [];
    tree.iterate({
      from: start, to: end,
      enter: node => {
        const { name, from, to } = node;
        // The document itself starts where a table at the very top does; only skip what's inside.
        if (name !== 'Document' && inCovered(from)) return false;
        const on = showSyntax && caretIn(from, to);
        // Code isn't prose: no spelling squiggles in it.
        if ((name === 'InlineCode' || name === 'FencedCode' || name === 'CodeBlock') && to > from) add(from, to, noSpell);
        switch (name) {
          case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
            add(doc.lineAt(from).from, doc.lineAt(from).from, line('cm-h cm-h' + name.slice(-1)));
            break;
          case 'HeaderMark': {
            // "-" or "=" typed under a line (a Setext heading) stays as typed.
            if (/^Setext/.test(node.node.parent?.name || '')) break;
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
              // Rich text shows a ``` line only while you're typing it, so clicking into code moves nothing.
              const shown = showSyntax ? caretIn(from, to) : caretIn(doc.line(l).from, doc.line(l).to);
              const cls = 'cm-codeblock' + (l === first ? ' cm-code-first' : '') + (l === last ? ' cm-code-last' : '') +
                (fence ? (shown ? ' cm-fence' : ' cm-fence cm-fence-quiet') : '');
              add(doc.line(l).from, doc.line(l).from, line(cls));
            }
            return false;
          }
          case 'Escape': if (!on) add(from, from + 1, hide); break; // "\*" is a plain *
          case 'InlineCode': codeRanges.push([from, to]); add(from, to, mark('cm-icode')); break;
          case 'CodeMark': if (!on) add(from, to, hide); else add(from, to, mark('cm-syntax')); break;
          case 'Emphasis': add(from, to, mark('cm-em')); break;
          case 'StrongEmphasis': add(from, to, mark('cm-strong')); break;
          case 'Strikethrough': add(from, to, mark('cm-strike')); break;
          case 'EmphasisMark': case 'StrikethroughMark': if (!on) add(from, to, hide); else add(from, to, mark('cm-syntax')); break;
          case 'Link': {
            const url = node.node.getChild('URL');
            const marks = node.node.getChildren('LinkMark');
            if (!url || marks.length < 2 || marks[0].to >= marks[1].from) break;
            const href = doc.sliceString(url.from, url.to);
            add(marks[0].to, marks[1].from, mark('cm-link', { 'data-href': href }));
            if (!on) { add(marks[0].from, marks[0].to, hide); add(marks[1].from, to, hide); }
            else { add(marks[0].from, marks[0].to, mark('cm-syntax')); add(marks[1].from, to, mark('cm-syntax')); }
            break;
          }
          case 'URL': if (node.node.parent?.name === 'Autolink' || node.node.parent?.name === 'Document' || node.node.parent?.name === 'Paragraph') add(from, to, mark('cm-link', { 'data-href': doc.sliceString(from, to) })); break;
          case 'HorizontalRule': if (!on) add(from, to, Decoration.replace({ widget: new RuleWidget() })); break;
          case 'ListItem': {
            const listMark = node.node.getChild('ListMark');
            if (!listMark) break;
            // A dash or number on its own isn't a list until a space follows it, so typing "-" shows a dash.
            if (listMark.to === doc.lineAt(listMark.to).to) break;
            const ordered = node.node.parent?.name === 'OrderedList';
            const task = node.node.getChild('Task');
            const taskMarker = task?.getChild('TaskMarker');
            const ln = doc.lineAt(from);
            // Nesting is drawn as real indents, so wrapped lines line up with the item's text; the
            // spaces in front of the bullet (and of an item's further lines) aren't shown.
            let depth = 0;
            for (let n = node.node.parent; n; n = n.parent) if (n.name === 'ListItem') depth++;
            const indented = cls => Decoration.line({ class: cls, attributes: { style: `--depth: ${depth}` } });
            const lead = /^((?:\s*>)*)(\s*)$/.exec(doc.sliceString(ln.from, listMark.from));
            const ws = lead ? listMark.from - lead[2].length + (lead[1] && lead[2] ? 1 : 0) : listMark.from;
            add(ln.from, ln.from, indented('cm-li'));
            if (ws < listMark.from) add(ws, listMark.from, hide);
            for (let kid = node.node.firstChild; kid; kid = kid.nextSibling) {
              if (kid.name !== 'Paragraph' && kid.name !== 'Task') continue;
              for (let l = doc.lineAt(kid.from).number; l <= doc.lineAt(kid.to).number; l++) {
                const more = doc.line(l), sp = /^\s*/.exec(more.text)[0].length;
                if (more.from <= from || /^\s*>/.test(more.text)) continue;
                add(more.from, more.from, indented('cm-li cm-li-more'));
                if (sp) add(more.from, more.from + sp, hide);
              }
            }
            if (taskMarker) {
              const checked = /x/i.test(doc.sliceString(taskMarker.from, taskMarker.to));
              if (checked) add(taskMarker.to, doc.lineAt(taskMarker.to).to, mark('cm-task-done'));
              if (!on) {
                const end = doc.sliceString(taskMarker.to, taskMarker.to + 1) === ' ' ? taskMarker.to + 1 : taskMarker.to;
                add(listMark.from, end, Decoration.replace({ widget: new CheckWidget(checked, taskMarker.from - listMark.from) }));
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
    const blank = n => { const ln = doc.line(n); return !ln.text.trim() && !inCode(ln.from) && !inCovered(ln.from); };
    for (let l = firstLine; l <= lastLine; l++) {
      const ln = doc.line(l);
      if (inCovered(ln.from)) continue;
      const on = showSyntax && caretIn(ln.from, ln.to);
      const s = ln.text;
      for (const m of s.matchAll(/(!?)\[\[([^\]|#\n]*)(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g)) {
        const from = ln.from + m.index, to = from + m[0].length;
        if (inCode(from) || m[1]) continue;
        const target = (m[2] + (m[3] || '')).trim();
        if (!target) continue;
        if (on) { add(from, to, mark('cm-wikilink', { 'data-target': target })); continue; }
        const labelFrom = m[4] ? to - 2 - m[4].length : from + 2;
        add(from, labelFrom, hide);
        add(labelFrom, to - 2, mark('cm-wikilink', { 'data-target': target }));
        add(to - 2, to, hide);
      }
      // Image embeds show as the image, unless you're editing that line's Markdown.
      for (const m of s.matchAll(/!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\)/g)) {
        const from = ln.from + m.index, to = from + m[0].length;
        if (on || inCode(from)) continue;
        const widget = M.imageOf(m[0]) ? new ImageWidget(m[0]) : M.mediaTag(m[0]) ? new RecordingWidget(m[0]) : null;
        if (widget) add(from, to, Decoration.replace({ widget }));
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
      // A blank line is a line: as tall as a line of text, so typing on one moves nothing below it. Only
      // the file's final newline stays out of sight, unless the caret is there.
      if (l === doc.lines && blank(l) && !caretIn(ln.from, ln.to)) add(ln.from, ln.from, line('cm-gap'));
    }

    return { all: decos, atoms: hidden, blocks };
  }

  function fullPreview(state) {
    const tree = syntaxTree(state);
    const { all, atoms, blocks } = build(state, tree, 0, state.doc.length);
    return { tree, all: Decoration.set(all, true), atoms: Decoration.set(atoms, true), blocks: Decoration.set(blocks) };
  }

  // Expand a changed line to include syntax that can begin or end on another line.
  // A list's items are independent. Expanding to the list itself can pull in the whole note.
  function bounds(doc, tree, blocks, from, to, pad) {
    let start = doc.line(Math.max(1, doc.lineAt(from).number - pad)).from;
    let end = doc.line(Math.min(doc.lines, doc.lineAt(to).number + pad)).to;
    for (const [pos, side] of [[start, 1], [end, -1]]) {
      blocks.between(pos, pos, (a, b) => { start = Math.min(start, a); end = Math.max(end, b); });
      for (let n = tree.resolve(pos, side); n; n = n.parent) {
        if (n.name === 'Document' || n.name === 'BulletList' || n.name === 'OrderedList') continue;
        start = Math.min(start, n.from);
        end = Math.max(end, n.to);
      }
    }
    return [doc.lineAt(start).from, doc.lineAt(end).to];
  }

  function updatePreview(value, tr) {
    const state = tr.state, tree = syntaxTree(state), changes = tr.changes;
    if (tr.reconfigured || tr.effects.some(e => e.is(setReveal))) return fullPreview(state);
    const shift = () => ({ tree, all: value.all.map(changes), atoms: value.atoms.map(changes), blocks: value.blocks.map(changes) });
    // While an input method is composing a word, only move what's drawn, as SilverBullet does:
    // redrawing under the composition can break it. The word's lines are drawn once it's done.
    if (tr.isUserEvent('input.type.compose')) return shift();
    // During a click or drag nothing is revealed or hidden yet.
    if (!tr.docChanged && state.field(held, false) && !tr.effects.some(e => e.is(redraw))) return value;
    const ranges = [];
    for (const e of tr.effects) if (e.is(redraw)) for (const [a, b] of e.value) ranges.push([Math.min(a, state.doc.length), Math.min(b, state.doc.length)]);
    const include = (from, to, pad = 0) => {
      const [a, b] = bounds(tr.startState.doc, value.tree, value.blocks, from, to, pad);
      ranges.push([changes.mapPos(a, -1), changes.mapPos(b, 1)]);
    };
    if (tr.docChanged) {
      // Fence and display-math delimiters can change the interpretation of every later block.
      let structural = false;
      const delimiters = (doc, a, b) => doc.sliceString(doc.lineAt(a).from, doc.lineAt(b).to)
        .match(/^(?:```+|~~~+|\$\$).*|\$\$\s*$/gm)?.join('\n');
      changes.iterChangedRanges((a, b, c, d) => {
        if (delimiters(tr.startState.doc, a, b) !== delimiters(state.doc, c, d)) structural = true;
        include(a, b, 1);
      });
      if (structural) return fullPreview(state);
    }
    if (tr.selection || tr.effects.some(e => e.is(setFocus))) {
      if (tr.startState.field(focused)) for (const r of tr.startState.selection.ranges) include(r.from, r.to);
      if (state.field(focused)) for (const r of state.selection.ranges) ranges.push([r.from, r.to]);
    }
    // CodeMirror parses ahead in the background. Decorate the newly available syntax
    // without forcing the rest of the document to parse on a keystroke.
    if (tree.length > changes.mapPos(value.tree.length, 1))
      ranges.push([changes.mapPos(value.tree.length, 1), tree.length]);
    if (!ranges.length) return value;
    const next = { tree, all: value.all.map(changes), atoms: value.atoms.map(changes), blocks: value.blocks.map(changes) };
    const spans = ranges.map(([a, b]) => bounds(state.doc, tree, next.blocks, a, b, 0)).sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < spans.length; i++) {
      let [start, end] = spans[i];
      while (i + 1 < spans.length && spans[i + 1][0] <= end + 1) end = Math.max(end, spans[++i][1]);
      const patch = build(state, tree, start, end);
      for (const key of ['all', 'atoms', 'blocks']) {
        next[key] = next[key].update({
          filterFrom: start, filterTo: end, filter: from => from < start || from > end,
          add: patch[key], sort: true,
        });
      }
    }
    return next;
  }

  // drawSelection measures where full-width selection rows start from the first line it finds,
  // and a list line is indented, so rows started 22px in. SilverBullet's fix: answer that one
  // lookup with an unpadded line outside the document.
  const selectionEdges = ViewPlugin.define(view => {
    const content = view.contentDOM, probe = document.createElement('div');
    probe.className = 'cm-line';
    probe.style.cssText = 'display:none;padding:0';
    view.dom.appendChild(probe);
    const own = content.querySelector;
    content.querySelector = function (sel) { return sel === '.cm-line' ? probe : own.call(this, sel); };
    return { destroy() { delete content.querySelector; probe.remove(); } };
  });

  // Enter in a list never adds a blank line, even where the items have blank lines between them.
  // CodeMirror's own Enter does, and Joplin and SilverBullet both change it the same way.
  const markdownEnter = markdownKeymap.find(b => b.key === 'Enter')?.run;
  function tightEnter(view) {
    if (!markdownEnter) return false;
    let made = null;
    if (!markdownEnter({ state: view.state, dispatch: tr => { made = tr; } }) || !made) return false;
    const specs = [];
    let changed = false;
    made.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      const text = inserted.toString(), tight = text.replace(/^\n[ \t>]*\n/, '\n');
      if (tight !== text) changed = true;
      specs.push({ from: fromA, to: toA, insert: tight, cut: text.length - tight.length, fromB });
    });
    if (!changed) { view.dispatch(made); return true; }
    const changes = view.state.changes(specs.map(({ from, to, insert }) => ({ from, to, insert })));
    const back = pos => pos - specs.filter(c => c.fromB < pos).reduce((n, c) => n + c.cut, 0);
    view.dispatch({ changes, selection: EditorSelection.create(made.selection.ranges.map(r => EditorSelection.range(back(r.anchor), back(r.head)))), scrollIntoView: true, userEvent: 'input' });
    return true;
  }

  const preview = StateField.define({
    create: fullPreview,
    update: updatePreview,
    provide: f => [EditorView.decorations.from(f, v => v.all), EditorView.atomicRanges.of(view => view.state.field(f).atoms)],
  });

  // ---- commands ----

  /** Bold and the like. In the Markdown style, with nothing selected, the symbols go in to type between. */
  function toggleWrap(view, kind) {
    const mark = { strong: '**', em: '*', strike: '~~', code: '`' }[kind], r = view.state.selection.main;
    if (rich(view.state) || !r.empty) return toggleFormat(view, kind);
    const { doc } = view.state, n = mark.length;
    if (doc.sliceString(r.from - n, r.from) === mark && doc.sliceString(r.from, r.from + n) === mark)
      view.dispatch({ changes: { from: r.from - n, to: r.from + n }, userEvent: 'input.format' });
    else view.dispatch({ changes: { from: r.from, insert: mark + mark }, selection: { anchor: r.from + n }, userEvent: 'input.format' });
    return true;
  }

  /** Toggles a line prefix (heading, quote, bullet, checklist) on every selected line. */
  function toggleLine(view, re, prefix) {
    const { state } = view;
    const lines = new Set();
    for (const r of state.selection.ranges) for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
    let all = [...lines].map(n => state.doc.line(n));
    if (all.some(l => l.text.trim())) all = all.filter(l => l.text.trim()); // blank lines between stay blank
    let count = 1;
    const on = all.every(l => re.test(l.text));
    const changes = all.map(l => {
      const m = l.text.match(/^(\s*)((?:[-*+]\s+\[[ xX]\]\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+)|(?:#{1,6}\s+)|(?:>\s?))?/);
      const indent = m[1].length, existing = (m[2] || '').length;
      return { from: l.from + indent, to: l.from + indent + existing, insert: on ? '' : prefix === '1. ' ? `${count++}. ` : prefix };
    });
    // The caret moves past a marker inserted where it stands, so typing goes after "- [ ] ", not before it.
    const set = state.changes(changes);
    view.dispatch({ changes: set, selection: state.selection.map(set, 1), userEvent: 'input.format' });
    return true;
  }

  function richCopy(e, view, cut) {
    const C = window.TinyClipboard;
    const ranges = view.state.selection.ranges.filter(r => !r.empty);
    if (!C || !e.clipboardData || !ranges.length) return false;
    const md = ranges.map(r => rich(view.state) ? wholeSlice(view.state, r.from, r.to) : view.state.sliceDoc(r.from, r.to)).join(view.state.lineBreak);
    let html = '';
    try { html = C.htmlNow(md); } catch { return false; }
    e.preventDefault();
    e.clipboardData.clearData();
    e.clipboardData.setData('text/plain', md);
    e.clipboardData.setData('text/html', html + '<!--TinyNotes-->');
    if (cut && !view.state.readOnly) view.dispatch({ changes: ranges, scrollIntoView: true, userEvent: 'delete.cut' });
    // Images from the notes folder go along once they're read (the app copies again with them).
    if (C.hasLocalImages(md)) view.dom.dispatchEvent(new CustomEvent('tiny-rich-copy', { bubbles: true, detail: md }));
    return true;
  }
  // ---- find in note: matches are marked, the current one stronger ----
  const setFind = StateEffect.define();
  const findMarks = StateField.define({
    create: () => Decoration.none,
    update(deco, tr) {
      deco = deco.map(tr.changes);
      for (const e of tr.effects) if (e.is(setFind)) deco = e.value;
      return deco;
    },
    provide: f => EditorView.decorations.from(f),
  });

  // ---- a recording's transcript: `**0:04** Sentence` lines, with the time in its own column ----
  const setTimed = StateEffect.define(), setSpoken = StateEffect.define();
  const TIME = /^\*\*(?:(\d+):)?(\d+):(\d\d)\*\* /;
  function timeLines(doc, on, at) {
    const lines = [];
    if (on) for (let n = 1; n <= doc.lines; n++) {
      const l = doc.line(n), m = l.text.match(TIME);
      if (m) lines.push({ from: l.from, end: l.from + m[0].length - 3, secs: (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3], shot: l.text.startsWith('![', m[0].length) });
    }
    // The last sentence that has started by now; none before playing.
    const now = at == null ? -1 : lines.findLastIndex(l => l.secs <= at && !l.shot);
    return { on, at, now, lines, deco: Decoration.set(lines.flatMap((l, i) => [
      Decoration.line({ class: i === now ? 'cm-tline cm-spoken' : 'cm-tline' }).range(l.from),
      Decoration.mark({ class: 'cm-tsec', attributes: { 'data-secs': String(l.secs) } }).range(l.from + 2, l.end),
    ])) };
  }
  const timed = StateField.define({
    create: () => timeLines(null, false, null),
    update(v, tr) {
      let { on, at } = v;
      for (const e of tr.effects) { if (e.is(setTimed)) on = e.value; if (e.is(setSpoken)) at = e.value; }
      return on === v.on && at === v.at && !(on && tr.docChanged) ? v : timeLines(tr.state.doc, on, at);
    },
    provide: f => EditorView.decorations.from(f, v => v.deco),
  });

  /** The changes that turn `a` into `b`: one per stretch of changed lines (a line diff, Myers'
   * algorithm), each trimmed to the characters that differ. Falls back to one change when the
   * texts are too different to be worth it. */
  function textChanges(a, b) {
    const A = a.split('\n'), B = b.split('\n');
    let pre = 0;
    while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
    let suf = 0;
    while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
    const a1 = A.slice(pre, A.length - suf), b1 = B.slice(pre, B.length - suf);
    const offs = lines => { const o = [0]; for (const l of lines) o.push(o[o.length - 1] + l.length + 1); return o; };
    const oa = offs(A), ob = offs(B);
    // Line hunks [aFrom, aTo, bFrom, bTo) in whole-text line numbers.
    let hunks = myers(a1, b1, 4000);
    hunks = hunks ? hunks.map(([x0, x1, y0, y1]) => [x0 + pre, x1 + pre, y0 + pre, y1 + pre]) : [[pre, A.length - suf, pre, B.length - suf]];
    const changes = [];
    for (const [x0, x1, y0, y1] of hunks) {
      // Character ranges, newline handling: a hunk covers whole lines.
      let from = oa[x0], to = Math.max(from, oa[x1] - 1), iFrom = ob[y0], iTo = Math.max(iFrom, ob[y1] - 1);
      if (x0 === x1) { to = from; iTo = ob[y1]; if (y1 === B.length) { from = Math.max(0, from - 1); to = from; iFrom = Math.max(0, iFrom - 1); iTo = ob[y1] - 1; } }
      else if (y0 === y1) { iTo = iFrom; to = oa[x1]; if (x1 === A.length) { from = Math.max(0, from - 1); iFrom = Math.max(0, iFrom - 1); iTo = iFrom; to = oa[x1] - 1; } }
      let ins = b.slice(iFrom, iTo), del = a.slice(from, to);
      // Trim to the characters that differ, without splitting a surrogate pair.
      let p = 0;
      while (p < ins.length && p < del.length && ins.charCodeAt(p) === del.charCodeAt(p)) p++;
      if (p > 0 && /[\uD800-\uDBFF]/.test(del[p - 1])) p--;
      let q = 0;
      while (q < ins.length - p && q < del.length - p && ins.charCodeAt(ins.length - 1 - q) === del.charCodeAt(del.length - 1 - q)) q++;
      if (q > 0 && /[\uDC00-\uDFFF]/.test(del[del.length - q])) q--;
      changes.push({ from: from + p, to: to - q, insert: ins.slice(p, ins.length - q) });
    }
    // Check: the changes must give exactly `b`; if not, one plain change does.
    let out = '', at = 0;
    for (const c of changes) { if (c.from < at) { out = null; break; } out += a.slice(at, c.from) + c.insert; at = c.to; }
    if (out === null || out + a.slice(at) !== b) {
      const max = Math.min(a.length, b.length);
      let p = 0; while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
      let q = 0; while (q < max - p && a.charCodeAt(a.length - 1 - q) === b.charCodeAt(b.length - 1 - q)) q++;
      return [{ from: p, to: a.length - q, insert: b.slice(p, b.length - q) }];
    }
    return changes;
  }

  /** Myers' diff of two line arrays: the changed stretches as [aFrom, aTo, bFrom, bTo), or null
   * when more than `maxD` lines differ. */
  function myers(a, b, maxD) {
    const n = a.length, m = b.length, max = Math.min(n + m, maxD), off = max + 1;
    const v = new Int32Array(2 * max + 3), trace = [];
    v[off + 1] = 0;
    let found = -1;
    for (let d = 0; d <= max && found < 0; d++) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { found = d; break; }
      }
    }
    if (found < 0) return null;
    // Walk back to find which lines were kept.
    const keep = [];
    let x = n, y = m;
    for (let d = found; d > 0; d--) {
      const pv = trace[d], k = x - y;
      const prevK = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]) ? k + 1 : k - 1;
      const px = pv[off + prevK], py = px - prevK;
      while (x > px && y > py) { keep.push([x - 1, y - 1]); x--; y--; }
      x = px; y = py;
    }
    while (x > 0 && y > 0) { keep.push([x - 1, y - 1]); x--; y--; }
    keep.reverse();
    const hunks = [];
    let ax = 0, by = 0;
    for (const [i, j] of [...keep, [n, m]]) {
      if (i > ax || j > by) hunks.push([ax, i, by, j]);
      ax = i + 1; by = j + 1;
    }
    return hunks;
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
        { key: 'Mod-b', run: v => toggleWrap(v, 'strong') },
        { key: 'Mod-i', run: v => toggleWrap(v, 'em') },
        { key: 'Mod-e', run: v => toggleWrap(v, 'code') },
        { key: 'Mod-Shift-x', run: v => toggleWrap(v, 'strike') },
        { key: 'Mod-u', run: () => true }, // Markdown has no underline
        { key: 'Mod-k', run: v => { if (v.state.selection.main.empty) return false; self.cmd('link'); return true; } },
        { key: 'ArrowDown', run: v => self.slashMove(1) || moveLine(v, 1) },
        { key: 'ArrowUp', run: v => self.slashMove(-1) || moveLine(v, -1, () => self.opts.onLeaveTop?.()) },
        { key: 'Tab', run: v => self.slashPick() || indentItem(v, 1) },
        { key: 'Shift-Tab', run: v => indentItem(v, -1) },
        { key: 'Backspace', run: v => removeMarker(v) || deleteShown(v, 'Backspace', -1), shift: v => removeMarker(v) || deleteShown(v, 'Backspace', -1) },
        { key: 'Delete', run: v => deleteShown(v, 'Delete', 1) },
        { key: 'Mod-Backspace', mac: 'Alt-Backspace', run: v => removeMarker(v) || deleteShown(v, 'Mod-Backspace', -1) },
        { key: 'Mod-Delete', mac: 'Alt-Delete', run: v => deleteShown(v, 'Mod-Delete', 1) },
        { key: 'ArrowLeft', run: v => moveShown(v, -1), shift: v => moveShown(v, -1, false, true) },
        { key: 'ArrowRight', run: v => moveShown(v, 1), shift: v => moveShown(v, 1, false, true) },
        { key: 'Mod-ArrowLeft', mac: 'Alt-ArrowLeft', run: v => moveShown(v, -1, true), shift: v => moveShown(v, -1, true, true) },
        { key: 'Mod-ArrowRight', mac: 'Alt-ArrowRight', run: v => moveShown(v, 1, true), shift: v => moveShown(v, 1, true, true) },
        { key: 'Alt-ArrowUp', run: v => moveLines(v, -1) },
        { key: 'Alt-ArrowDown', run: v => moveLines(v, 1) },
        { key: 'Shift-Enter', run: v => softBreak(v) },
        { key: 'Escape', run: () => { if (!self.slash) return false; self.closeSlash(); return true; } },
        { key: 'Enter', run: v => self.slashPick() || clearFirst(v) || startTable(v) || enterBlocks(v) || exitEmptyItem(v) || tightEnter(v) },
      ];
      // While the [[ list is open, arrows move in it and Enter or Tab picks.
      const open = () => this.suggest && !this.suggest.hidden;
      this.suggestKeys = [
        { key: 'ArrowDown', run: () => open() && (this.moveSuggest(1), true) },
        { key: 'ArrowUp', run: () => open() && (this.moveSuggest(-1), true) },
        { key: 'Enter', run: () => open() && (this.pickSuggest(), true) },
        { key: 'Tab', run: () => open() && (this.pickSuggest(), true) },
        { key: 'Escape', run: () => open() && (this.closeSuggest(true), true) },
      ];
      this.view = new EditorView({
        parent: root,
        state: this.makeState(''),
        dispatch: (tr, view) => {
          // A read-only note (not UTF-8 text) never changes, whatever asks.
          if (this.readOnly && tr.docChanged && !this.loading) return;
          if (tr.docChanged && this.find) {
            const f = this.find;
            const start = f.dirtyFrom ?? f.ranges[f.index]?.[0] ?? 0;
            f.dirtyFrom = tr.changes.mapPos(start, 1);
          }
          view.update([tr]);
          if (tr.docChanged) {
            this.lastEdit = tr;
            if (this.watching) this.watching.undo = this.watching.undo.map(tr.changes);
          }
          this.trackSlash(tr);
          this.trackRoom(tr);
          if (tr.docChanged && !this.loading) this.changed();
          if (tr.docChanged) this.opts.onText?.();
          if (tr.selection || tr.docChanged) { this.onSelection(); this.updateSuggest(tr.docChanged && !this.loading); }
        },
      });
      this.view.dom.addEventListener('mousedown', e => this.onMouseDown(e), true);
      // A link opens when the button comes up where it went down; a drag from it selects text.
      document.addEventListener('mouseup', e => {
        const press = this.linkPress;
        this.linkPress = null;
        if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return;
        setTimeout(() => { if (this.view.state.selection.main.empty) press.open(); });
      }, true);
      // Hold reveals while the mouse is down; draw them once the click or drag is done.
      this.view.dom.addEventListener('mousedown', e => {
        if (e.button !== 0 || !this.view.contentDOM.contains(e.target) || e.target.closest?.('.cm-table')) return;
        this.view.dispatch({ effects: setHeld.of(this.view.state.selection) });
      }, true);
      const release = () => {
        const start = this.view.state.field(held, false);
        if (!start) return;
        const spans = [...start.ranges, ...this.view.state.selection.ranges].map(r => [r.from, r.to]);
        this.view.dispatch({ effects: [setHeld.of(null), redraw.of(spans)] });
        this.onSelection();
      };
      document.addEventListener('mouseup', () => requestAnimationFrame(release));
      document.addEventListener('dragend', release);
      window.addEventListener('blur', release);
      // An input method finished a word: draw its lines now.
      this.view.contentDOM.addEventListener('compositionend', () => setTimeout(() => {
        const { doc, selection } = this.view.state;
        const spans = selection.ranges.map(r => [doc.lineAt(r.from).from, doc.lineAt(r.to).to]);
        this.view.dispatch({ effects: redraw.of(spans) });
      }));
      // WebKit (Safari, the Mac app) can keep drawing the caret where it was before a paste, though
      // the selection moved. SilverBullet's fix: nudge the selection and put it back.
      if (/Apple Computer/.test(navigator.vendor)) this.view.contentDOM.addEventListener('paste', () => setTimeout(() => {
        const v = this.view, sel = v.state.selection, head = sel.main.head, len = v.state.doc.length;
        const bump = head > 0 ? head - 1 : len > 0 ? head + 1 : head;
        if (bump === head) return;
        const Transaction = v.state.update({}).constructor;
        v.dispatch({ selection: EditorSelection.cursor(bump), annotations: Transaction.addToHistory.of(false) });
        v.dispatch({ selection: sel, annotations: Transaction.addToHistory.of(false) });
      }));
      this.view.contentDOM.addEventListener('blur', () => { this.flush(); this.closeSlash(); setTimeout(() => this.onSelection(), 0); });
      this.view.scrollDOM.addEventListener('scroll', () => this.slash && this.placeSlash());
      this.view.contentDOM.addEventListener('keydown', e => {
        // ⌘K with nothing selected stays the app's search shortcut.
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && this.view.state.selection.main.empty) return;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') e.stopPropagation();
      });
      this.view._tn = this;
      // Selecting text in a table cell shows the format toolbar too.
      document.addEventListener('selectionchange', () => {
        if ((T.activeCell() && this.view.dom.contains(T.activeCell())) || this.toolbar?.classList.contains('in-table')) this.onSelection();
      });
      this.toolbar = this.buildToolbar();
      this.suggest = this.buildSuggest();
      this.view.contentDOM.addEventListener('blur', () => setTimeout(() => { if (!this.view.hasFocus) this.closeSuggest(); }, 120));
      this.view.scrollDOM.addEventListener('scroll', () => this.closeSuggest());
    }

    makeState(doc) {
      return EditorState.create({
        doc,
        extensions: [
          history(),
          EditorView.editable.of(!this.readOnly),
          EditorView.lineWrapping,
          // The editor draws the selection itself, as Obsidian and Joplin do, so blank lines and
          // line ends inside it are highlighted too (the browser's own selection skips them).
          drawSelection(),
          selectionEdges,
          held,
          // Typing at the bottom of the window keeps the caret clear of the edge (Zettlr uses 50px).
          EditorView.cursorScrollMargin.of(48),
          markdown({ base: markdownLanguage, extensions: [Strikethrough, Table, TaskList], addKeymap: false }),
          Prec.highest(keymap.of(this.suggestKeys)),
          Prec.high(keymap.of(this.keys)),
          findMarks,
          keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          // "[] " at the start of a line becomes a checklist item, as the shortcuts guide says.
          EditorView.inputHandler.of((view, from, to, text) => {
            if (text !== ' ' || from !== to || this.opts.composing?.()) return false;
            const ln = view.state.doc.lineAt(from);
            const before = view.state.doc.sliceString(ln.from, from);
            const m = /^(\s*)((?:[-*+]|\d+[.)]) )?\[ ?\]$/.exec(before);
            if (!m || inCodeAt(view.state, ln.from + m[1].length)) return false;
            const insert = m[1] + (m[2] || '- ') + '[ ] ';
            if (view.state.sliceDoc(ln.from, from) + ' ' === insert) return false;
            view.dispatch({ changes: { from: ln.from, to: from, insert }, selection: { anchor: ln.from + insert.length }, userEvent: 'input' });
            return true;
          }),
          // The third ` of a code block closes it right away, so the text below never turns into
          // code; typing ``` inside a block steps out of it, as closing it by hand would.
          EditorView.inputHandler.of((view, from, to, text) => {
            if (text !== '`' || from !== to || this.opts.composing?.()) return false;
            const { state } = view, ln = state.doc.lineAt(from), m = /^(\s*)``$/.exec(ln.text);
            if (!m || from !== ln.to) return false;
            const f = fenceAt(state, ln.from);
            if (f?.closed && ln.number === f.last - 1 && ln.number > f.first) return leaveCode(view, f, { from: ln.from - 1, to: ln.to });
            if (f || inCodeAt(state, ln.from + m[1].length + 1)) return false;
            view.dispatch({ changes: { from, insert: '`\n' + m[1] + '```' }, selection: { anchor: from + 1 }, userEvent: 'input.block' });
            return true;
          }),
          // "/" opens the insert menu once it's typed.
          EditorView.inputHandler.of((view, from, to, text) => {
            if (text === '/' && from === to && !this.opts.composing?.() && slashOpens(view.state, from)) this._slashAt = from;
            return false;
          }),
          // Prefer the formatted fragment in Rich text only. Handle it before the
          // Markdown keymap's plain URL paste, without touching surrounding source.
          Prec.high(EditorView.domEventHandlers({
            paste: (e, view) => {
              if (this.revealSyntax || this.readOnly || this.opts.composing?.()) return false;
              // A copied link or address bar URL arrives as HTML too. Leave a lone URL to the
              // plain paste, which links selected text and keeps a bare URL bare.
              const raw = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n'), plain = raw.trim();
              const at = view.state.selection.main;
              // Code takes the text as it is.
              const span = spansIn(view.state, at.from, at.to).find(s => s.kind === 'code' && s.openTo <= at.from && s.closeFrom >= at.to);
              if (raw && (span || (inCodeAt(view.state, at.from) && inCodeAt(view.state, at.to)))) {
                e.preventDefault();
                view.dispatch(view.state.replaceSelection(span ? raw.replace(/\s*\n\s*/g, ' ') : raw), { scrollIntoView: true, userEvent: 'input.paste' });
                return true;
              }
              if (/^[a-z][\w+.-]*:\/\/\S+$/i.test(plain)) {
                const { state } = view;
                if (state.selection.ranges.every(r => r.empty || /\n/.test(state.sliceDoc(r.from, r.to)))) return false;
                // Selected text becomes the link's label, and the caret goes after the whole
                // link so the next Enter or letter doesn't land inside its hidden address.
                e.preventDefault();
                const url = plain.replace(/[()\s]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
                view.dispatch(state.changeByRange(r => {
                  const insert = r.empty ? plain : `[${state.sliceDoc(r.from, r.to)}](${url})`;
                  return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + insert.length) };
                }), { scrollIntoView: true, userEvent: 'input.paste' });
                return true;
              }
              const md = window.TinyClipboard?.fromHtml(e.clipboardData?.getData('text/html'));
              if (!md && /\t/.test(plain)) return false; // maybe cells, below
              if (pasteLines(view, md || raw)) { e.preventDefault(); return true; }
              if (!md) return false;
              e.preventDefault();
              const { state } = view;
              const changes = state.changeByRange(r => {
                // Block markers need their own lines even when pasted into a sentence.
                const block = /^(?:#{1,6}|[-*+]|\d+[.)]|>)\s/;
                const before = r.from > state.doc.lineAt(r.from).from && block.test(md) ? '\n\n' : '';
                const after = r.to < state.doc.lineAt(r.to).to && block.test(md.slice(md.lastIndexOf('\n') + 1)) ? '\n\n' : '';
                const insert = before + md + after;
                return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + insert.length) };
              });
              view.dispatch(changes, { scrollIntoView: true, userEvent: 'input.paste' });
              return true;
            },
          })),
          // Rows copied from a spreadsheet paste as a table.
          EditorView.domEventHandlers({
            // Copy puts formatted text (HTML) beside the Markdown, so the selection pastes into
            // OneNote, Word or mail with its formatting. An empty selection is left to the
            // editor, which copies the whole line.
            copy: (e, view) => richCopy(e, view, false),
            cut: (e, view) => richCopy(e, view, true),
            paste(e, view) {
              const text = e.clipboardData?.getData('text/plain') || '';
              if (!/\t/.test(text)) return false;
              const rows = parseTSV(text);
              if (rows.length < 2 || rows.some(r => r.length !== rows[0].length) || rows[0].length < 2) return false;
              if (rows.every(r => r[0] === '')) return false; // indented code, not cells
              e.preventDefault();
              insertTable(view, rows);
              return true;
            },
          }),
          EditorView.contentAttributes.of({ spellcheck: 'true', 'aria-label': 'Note text', 'aria-multiline': 'true' }),
          focused,
          reveal.init(() => this.revealSyntax),
          pending,
          wholeEdits(reveal),
          keepFrames,
          EditorView.mouseSelectionStyle.of(lineClick),
          EditorView.focusChangeEffect.of((_, on) => setFocus.of(on)),
          preview,
          timed,
        ],
      });
    }

    // ---- load and save ----

    load(body, title, opts = {}) {
      this.room = null;
      this.flushTimer();
      this.watching = null;
      this.readOnly = !!opts.readOnly;
      this.closeSlash();
      this.prefix = this.prefixFor(body, title);
      this.loading = true;
      this.view.setState(this.makeState(body.slice(this.prefix.length)));
      // A new state starts unfocused; keep showing the caret's syntax if the editor still has focus.
      if (this.view.hasFocus) this.view.dispatch({ effects: setFocus.of(true) });
      this.loading = false;
      this.dirty = false;
      this.closeSuggest();
      this.find = null;
      this.opts.onText?.();
    }

    /** Whether this note is a recording's transcript, so its times are drawn as such. */
    setTimed(on) { if (this.view.state.field(timed).on !== !!on) this.view.dispatch({ effects: setTimed.of(!!on) }); }

    /** The recording is at `secs` (null: not playing): marks the sentence being spoken. */
    spoken(secs) {
      const t = this.view.state.field(timed);
      if (!t.on) return;
      const now = secs == null ? -1 : t.lines.findLastIndex(l => l.secs <= secs);
      if (now !== t.now) this.view.dispatch({ effects: setSpoken.of(secs) });
    }

    /** What `restore` needs to bring this note back as it was left: caret and undo history. */
    snapshot() { return { state: this.view.state, prefix: this.prefix }; }

    /** Like `load`, but with the caret and undo history from `kept`. Anything changed in the file
     * since then is taken in as small edits. */
    restore(kept, body, title, opts = {}) {
      this.load('', title, opts);
      this.loading = true;
      try {
        this.prefix = kept.prefix;
        this.view.setState(kept.state);
        this.view.dispatch({
          selection: { anchor: kept.state.selection.main.head },
          effects: [setFocus.of(this.view.hasFocus), setHeld.of(null), setReveal.of(this.revealSyntax), setFind.of(Decoration.none)],
        });
      } finally { this.loading = false; }
      this.replaceText(body, title);
      this.opts.onText?.();
    }

    /** A leading `# Title` heading that repeats the note's title is kept out of view (the title
     * field shows it). */
    prefixFor(body, title) {
      const parts = M.split(body);
      const first = parts.blocks[0];
      if (title && first && first.kind === 'heading' && /^#\s/.test(first.src) &&
          first.src.replace(/^#\s+/, '').trim().toLowerCase() === title.trim().toLowerCase()) {
        return parts.lead + first.src + parts.seps[0];
      }
      return '';
    }

    /** Takes in text saved somewhere else (another window showing this note, an agent) as one
     * small change, so the caret, the selection, the scroll position and anything typed outside
     * the changed stretch stay put. Undo skips it: it undoes only what was typed here. Doesn't
     * save or mark the note unsaved. */
    replaceText(body, title) {
      const prefix = this.prefixFor(body, title);
      const next = body.slice(prefix.length);
      this.prefix = prefix;
      const cur = this.view.state.doc.toString();
      if (cur === next) return;
      const Transaction = this.view.state.update({}).constructor;
      this.loading = true;
      try {
        // One change per changed stretch, so edits at both ends of the note leave the caret
        // (and undo of what was typed here) between them alone.
        this.view.dispatch({ changes: textChanges(cur, next), annotations: Transaction.addToHistory.of(false) });
      } finally { this.loading = false; }
    }

    /** The whole text, as one edit that can be undone. Only what differs is touched. */
    rewrite(next) {
      const { state } = this.view, cur = state.doc.toString();
      if (cur !== next) this.view.dispatch({ changes: textChanges(cur, next), userEvent: 'move.block' });
    }

    /** The place in the text nearest a point in the window. */
    posAt(x, y) { return this.view.posAtCoords({ x, y }, false); }
    /** A recording in the middle of a note leaves an empty line under it to type on, with blank
     * lines around it. When nothing was typed there, those go again. */
    tidy() {
      const r = this.room;
      this.room = null;
      if (!r || this.view.state.sliceDoc(r.from - 2, r.from + 2) !== '\n\n\n\n') return;
      const Transaction = this.view.state.update({}).constructor;
      // The two that came with the recording, so undoing that leaves the text's own.
      this.view.dispatch({ changes: { from: r.from - 2, to: r.from }, annotations: Transaction.addToHistory.of(false) });
    }
    /** Keeps track of that line through an edit. Typing on it makes it the user's. */
    trackRoom(tr) {
      const r = this.room;
      if (!r) return;
      if (tr.docChanged) {
        if (!this.loading && tr.changes.touchesRange(r.from, r.from + 2)) { this.room = null; return; }
        r.from = tr.changes.mapPos(r.from, 1);
      }
      if (tr.selection && !this.loading && tr.state.selection.main.head !== r.from) queueMicrotask(() => { if (this.room === r) this.tidy(); });
    }
    caretAt(pos) {
      this.view.focus();
      this.view.dispatch({ selection: { anchor: Math.min(pos, this.view.state.doc.length) } });
    }

    /** For an Undo button: `back()` takes the last edit back, wherever typing has moved it to since.
     * False when another note's text is here by now. */
    undoable() {
      const last = this.lastEdit;
      this.watching = last && { undo: last.changes.invert(last.startState.doc) };
      const mine = this.watching;
      return { before: last?.startState.doc.toString(), back: () => {
        if (!mine || this.watching !== mine) return false;
        this.watching = null;
        this.view.dispatch({ changes: mine.undo, userEvent: 'undo.block' });
        return true;
      } };
    }

    /** Markdown mode shows syntax on the caret's lines; rich text never does. */
    setReveal(on) {
      this.revealSyntax = !!on;
      this.view.dispatch({ effects: setReveal.of(this.revealSyntax) });
    }

    markdown() { return this.prefix + this.view.state.doc.toString(); }

    changed() {
      this.dirty = true;
      this.scheduleSave();
      this.opts.onDirty?.();
    }

    scheduleSave() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), this.opts.delay ?? 700);
    }

    flushTimer() { clearTimeout(this.timer); this.timer = null; }

    flush() {
      this.flushTimer();
      if (!this.dirty || this.opts.composing?.()) return;
      this.dirty = false;
      this.opts.onChange?.(this.markdown());
    }

    /** A save of this text failed: it's unsaved again, so the next flush tries once more. */
    markDirty() { this.dirty = true; }

    /** The note was retitled while its text was being edited: a leading `# Title` heading that
     * the editor keeps out of view follows the new title, as the saved file's did. */
    retitlePrefix(title) {
      if (/^#\s/.test(this.prefix)) this.prefix = this.prefix.replace(/^#\s+[^\n]*/, `# ${title}`);
    }

    focus(atEnd) {
      this.view.focus();
      const { doc } = this.view.state, last = doc.line(doc.lines);
      if (atEnd && !this.readOnly && last.text && (blockAt(this.view.state, last) || (rich(this.view.state) && noText(this.view.state, last))))
        this.view.dispatch({ changes: { from: doc.length, insert: '\n' }, selection: { anchor: doc.length + 1 }, userEvent: 'input' }); // nowhere to type after it otherwise
      else if (atEnd) this.view.dispatch({ selection: { anchor: doc.length }, userEvent: 'select.pointer' });
    }

    /** Puts the caret at the start of the text. With `write`, a note that opens with a table or
     * other block gets an empty line above it to write on. */
    focusStart(write) {
      const v = this.view, first = v.state.doc.line(1), block = blockAt(v.state, first);
      v.focus();
      if (write && !this.readOnly && (block || onlyImage(first.text) || (rich(v.state) && noText(v.state, first))))
        v.dispatch({ changes: { from: 0, insert: '\n' }, selection: { anchor: 0 }, scrollIntoView: true, userEvent: 'input' });
      else if (block?.kind === 'table') enterBlock(v, block, 1);
      else v.dispatch({ selection: { anchor: 0 }, scrollIntoView: true, userEvent: 'select.pointer' });
    }

    setEditable(on) {
      this.view.contentDOM.contentEditable = on ? 'true' : 'false';
    }

    // ---- clicks: checkboxes, links, read-only blocks ----

    onMouseDown(e) {
      if (e.target.closest('.cm-table')) return; // table cells take their own clicks
      const check = e.target.closest('.check[data-offset]');
      if (check) {
        e.preventDefault(); e.stopPropagation();
        const pos = this.view.posAtDOM(check.closest('.cm-check-wrap')) + Number(check.dataset.offset);
        const cur = this.view.state.doc.sliceString(pos, pos + 3);
        this.view.dispatch({ changes: { from: pos, to: pos + 3, insert: /x/i.test(cur) ? '[ ]' : '[x]' }, userEvent: 'input.toggle' });
        this.flush();
        return;
      }
      const time = e.target.closest('.cm-tsec');
      if (time && e.button === 0) { e.preventDefault(); e.stopPropagation(); this.opts.onTime?.(+time.dataset.secs); return; }
      const wiki = e.target.closest('.cm-wikilink');
      const link = e.target.closest('.cm-link');
      this.linkPress = null;
      if ((wiki || link) && e.button === 0 && !e.shiftKey) {
        const target = wiki ? wiki.dataset.target || wiki.textContent : link.dataset.href;
        const open = () => wiki ? this.opts.onWikilink?.(target) : this.opts.onLink?.(target);
        if (e.metaKey || e.ctrlKey || (wiki || link).closest('.cm-opaque')) { e.preventDefault(); e.stopPropagation(); open(); return; }
        this.linkPress = { x: e.clientX, y: e.clientY, open };
        return;
      }
      const block = e.target.closest('.cm-opaque');
      if (block) {
        e.preventDefault();
        this.view.focus();
        this.view.dispatch({ selection: { anchor: this.view.posAtDOM(block) } });
      }
    }

    // ---- the insert menu ----

    trackSlash(tr) {
      const s = this.slash, state = this.view.state;
      if (s && tr.docChanged) s.from = tr.changes.mapPos(s.from, 1);
      if (this._slashAt != null) {
        const at = this._slashAt;
        this._slashAt = null;
        if (state.doc.sliceString(at, at + 1) === '/') { this.closeSlash(); this.slash = { from: at, index: 0, items: [] }; }
      }
      if (!this.slash) return;
      const { from } = this.slash, r = state.selection.main;
      const query = r.empty && r.head > from && state.doc.lineAt(r.head).from <= from ? state.doc.sliceString(from + 1, r.head) : null;
      if (query == null || state.doc.sliceString(from, from + 1) !== '/' || /\s/.test(query) || query.length > 20) return this.closeSlash();
      const items = insertMatches(query);
      if (!items.length) return this.closeSlash();
      const keep = this.slash.items[this.slash.index]?.[0];
      this.slash.items = items;
      this.slash.index = Math.max(0, items.findIndex(it => it[0] === keep));
      if (query !== this.slash.query) this.slash.index = 0;
      this.slash.query = query;
      this.drawSlash();
    }

    drawSlash() {
      const s = this.slash;
      if (!s.menu) {
        s.menu = document.createElement('div');
        s.menu.className = 'menu floating cm-insert-menu';
        s.menu.setAttribute('role', 'listbox');
        s.menu.setAttribute('aria-label', 'Insert');
        s.menu.addEventListener('mousedown', e => e.preventDefault());
        document.body.appendChild(s.menu);
      }
      s.menu.replaceChildren(...s.items.map((it, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.insert = it[0];
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(i === s.index));
        b.innerHTML = `${it[3]}<span></span>`;
        b.lastChild.textContent = it[1];
        b.addEventListener('mousemove', () => { if (s.index !== i) { s.index = i; this.drawSlash(); } });
        b.addEventListener('click', () => { s.index = i; this.slashPick(); });
        return b;
      }));
      this.placeSlash();
    }

    placeSlash() {
      requestAnimationFrame(() => {
        const s = this.slash;
        if (!s?.menu) return;
        const at = this.view.coordsAtPos(s.from);
        if (!at) return this.closeSlash();
        const w = s.menu.offsetWidth, h = s.menu.offsetHeight;
        s.menu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, at.left - 8))}px`;
        s.menu.style.top = `${at.bottom + 6 + h > innerHeight - 8 ? Math.max(8, at.top - h - 6) : at.bottom + 6}px`;
      });
    }

    slashMove(step) {
      const s = this.slash;
      if (!s) return false;
      s.index = (s.index + step + s.items.length) % s.items.length;
      this.drawSlash();
      s.menu.children[s.index]?.scrollIntoView({ block: 'nearest' });
      return true;
    }

    /** Replaces "/query" with the chosen block. */
    slashPick() {
      const s = this.slash;
      if (!s) return false;
      const name = s.items[s.index]?.[0], v = this.view;
      this.closeSlash();
      if (!name) return true;
      const head = v.state.selection.main.head;
      v.dispatch({ changes: { from: s.from, to: head }, selection: { anchor: s.from }, userEvent: 'delete' });
      if (name === 'record') { TinyRecorder.toggle(); return true; }
      if (name === 'codeblock') insertCodeBlock(v);
      else if (name === 'divider') insertDivider(v);
      else if (name === 'numbers') toggleLine(v, /^\s*\d+[.)]\s/, '1. ');
      else this.cmd(name);
      return true;
    }

    closeSlash() {
      this.slash?.menu?.remove();
      this.slash = null;
    }

    // ---- formatting (the same toolbar and commands as the classic engine) ----

    cmd(name, arg) {
      const v = this.view;
      const cell = T.activeCell();
      if (cell && v.dom.contains(cell)) {
        const d = cell.closest('.cm-table');
        if (name === 'link') { const url = arg ?? this.opts.askLink?.(); if (url) T.format(d, cell, 'link', url); return; }
        if (['bold', 'italic', 'strike', 'code', 'wikilink'].includes(name)) { T.format(d, cell, name, arg); return; }
        // Anything else (an image, a heading) goes on the line after the table.
        const { to } = T.range(d);
        v.focus(); v.dispatch({ selection: { anchor: Math.min(v.state.doc.length, to) } });
      }
      v.focus();
      switch (name) {
        case 'bold': toggleWrap(v, 'strong'); break;
        case 'italic': toggleWrap(v, 'em'); break;
        case 'strike': toggleWrap(v, 'strike'); break;
        case 'code': toggleWrap(v, 'code'); break;
        case 'link': {
          const r = v.state.selection.main;
          // Inside a link already: change its address, or take the link off.
          const now = spansIn(v.state, r.from, r.to).find(s => s.kind === 'link' && s.from <= r.from && s.to >= r.to);
          const url = arg ?? this.opts.askLink?.(now && v.state.sliceDoc(...now.url));
          if (url == null || (!url && !now)) break;
          if (now) {
            v.dispatch({ changes: url ? { from: now.url[0], to: now.url[1], insert: url } : [{ from: now.from, to: now.openTo }, { from: now.closeFrom, to: now.to }], userEvent: 'input.format' });
            break;
          }
          const text = wholeSlice(v.state, r.from, r.to).replace(/\s*\n\s*/g, ' ') || url;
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
        case 'recording': {
          // On a line of its own where the caret is, after a table or code block it's in, with a
          // blank line to go on typing on.
          // While a table's cell is being edited, the caret is the cell's, not the editor's.
          const table = document.activeElement?.closest?.('.cm-table');
          const { doc } = v.state, ln = doc.lineAt(table && v.dom.contains(table) ? v.posAtDOM(table) : v.state.selection.main.head);
          const inside = fenceAt(v.state, ln.from) || blockAt(v.state, ln);
          const frame = M.frames(doc.toString()).find(f => ln.from >= f.from && ln.from <= f.end); // not into another recording
          const last = doc.lineAt(frame ? frame.end : inside ? inside.to : ln.to), blank = !last.text.trim();
          const above = blank && last.number > 1 && doc.line(last.number - 1).text.trim();
          const below = last.number < doc.lines && doc.line(last.number + 1).text.trim();
          const insert = (blank ? (above ? '\n' : '') : '\n\n') + arg + '\n\n';
          const from = blank ? last.from : last.to;
          v.dispatch({ changes: { from, to: last.to, insert: insert + (below ? '\n' : '') }, selection: { anchor: from + insert.length }, userEvent: 'input', scrollIntoView: true });
          const at = from + insert.length, rest = v.state.sliceDoc(at);
          this.room = rest.startsWith('\n\n') && rest.trim() ? { from: at } : null;
          v.focus();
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
        case 'table': insertTable(v, arg); break;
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
        const key = { bold: 'B', italic: 'I', strike: 'X', code: 'E', link: 'K' }[b[0]];
        if (key && this.opts.shortcut) btn.title = this.opts.shortcut(b[1], key, b[0] === 'strike');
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

    // ---- [[ suggestions: notes to link while you type ----

    buildSuggest() {
      const box = document.createElement('div');
      box.className = 'link-suggest';
      box.setAttribute('role', 'listbox');
      box.setAttribute('aria-label', 'Notes to link');
      box.hidden = true;
      box.addEventListener('mousedown', e => e.preventDefault());
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-i]');
        if (b) { this.suggestIndex = +b.dataset.i; this.pickSuggest(); }
      });
      document.body.appendChild(box);
      return box;
    }

    /** The "[[query" the caret sits right after, or null. */
    linkQuery() {
      const r = this.view.state.selection.main;
      if (!r.empty) return null;
      const line = this.view.state.doc.lineAt(r.head);
      const before = line.text.slice(0, r.head - line.from);
      const m = /\[\[([^\[\]|#\n]{0,80})$/.exec(before);
      if (!m || /^!/.test(before.slice(m.index - 1, m.index))) return null;
      return { from: line.from + m.index, to: r.head, q: m[1] };
    }

    updateSuggest(typed) {
      if (!this.opts.linkItems) return;
      const lq = this.linkQuery();
      if (!lq || (this.suggest.hidden && !typed) || lq.from === this.dismissedAt) { this.closeSuggest(); return; }
      const q = lq.q.trim();
      const items = this.opts.linkItems(q).slice(0, 8);
      if (q && !items.some(it => it.title.toLowerCase() === q.toLowerCase())) items.push({ title: q, hint: 'New note', create: true });
      if (!items.length) { this.closeSuggest(); return; }
      this.suggestAt = lq;
      this.suggestItems = items;
      if (this.suggest.hidden || this.suggestQuery !== q) this.suggestIndex = 0;
      this.suggestQuery = q;
      this.drawSuggest();
      const c = this.view.coordsAtPos(lq.from);
      if (!c) return;
      this.suggest.hidden = false;
      const w = this.suggest.offsetWidth, h = this.suggest.offsetHeight;
      this.suggest.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, c.left))}px`;
      this.suggest.style.top = `${c.bottom + 6 + h > innerHeight - 8 ? c.top - h - 6 : c.bottom + 6}px`;
    }

    drawSuggest() {
      const esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
      const q = this.suggestQuery.toLowerCase();
      const mark = t => {
        const i = q ? t.toLowerCase().indexOf(q) : -1;
        return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<b>' + esc(t.slice(i, i + q.length)) + '</b>' + esc(t.slice(i + q.length));
      };
      this.suggest.innerHTML = this.suggestItems.map((it, i) =>
        `<div class="opt" role="option" data-i="${i}" aria-selected="${i === this.suggestIndex}"><span>${it.create ? `Link to “${esc(it.title)}”` : mark(it.title)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</div>`).join('');
      this.suggest.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }

    moveSuggest(d) {
      const n = this.suggestItems.length;
      this.suggestIndex = (this.suggestIndex + d + n) % n;
      this.drawSuggest();
    }

    pickSuggest() {
      const it = this.suggestItems?.[this.suggestIndex];
      const at = this.suggestAt;
      this.closeSuggest();
      if (!it || !at) return;
      const doc = this.view.state.doc;
      // Swallow a "]]" that's already right after the caret.
      const to = doc.sliceString(at.to, at.to + 2) === ']]' ? at.to + 2 : at.to;
      const insert = `[[${it.title}]]`;
      this.view.dispatch({ changes: { from: at.from, to, insert }, selection: { anchor: at.from + insert.length }, userEvent: 'input.complete' });
    }

    closeSuggest(dismiss) {
      if (dismiss && this.suggestAt) this.dismissedAt = this.suggestAt.from;
      if (this.suggest) this.suggest.hidden = true;
    }

    // ---- find and replace in this note ----

    /** Where q is in `text`, as [from, to] pairs. */
    static matches(text, q, matchCase) {
      const needle = matchCase ? q : q.toLowerCase();
      const ranges = [];
      if (!needle) return ranges;
      if (matchCase) {
        for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) ranges.push([i, i + needle.length]);
      } else {
        // Lowercasing can change a character's length ("İ" becomes two), so matches in the
        // lowercased text are mapped back to the characters they came from in the note.
        const { hay, from, to } = lowerWithMap(text);
        for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) ranges.push([from[i], to[i + needle.length - 1]]);
      }
      return ranges;
    }

    /** Marks every match of q and selects the current one. Returns { count, index }. */
    setFind(q, opts = {}) {
      const ranges = CMEditor.matches(this.view.state.doc.toString(), q, opts.matchCase);
      const same = this.find && this.find.q === q && this.find.matchCase === !!opts.matchCase;
      const head = opts.from ?? (same ? this.find.dirtyFrom : null) ?? this.view.state.selection.main.from;
      let index = same && this.find.dirtyFrom == null && opts.from == null ? this.find.index : ranges.findIndex(r => r[0] >= head);
      if (index < 0) index = 0;
      if (index >= ranges.length) index = ranges.length ? ranges.length - 1 : 0;
      // Once Replace has wrapped around to its own insertion, wait for explicit
      // navigation or another edit before replacing those same characters again.
      const wrapped = opts.insertedAt != null && ranges[index]?.[0] >= opts.insertedAt && ranges[index][0] < head;
      const paused = wrapped || (same && !opts.reveal && this.find.dirtyFrom == null && this.find.paused);
      this.find = { q, matchCase: !!opts.matchCase, ranges, index, paused };
      this.drawFind(opts.reveal);
      return { count: ranges.length, index };
    }

    drawFind(reveal) {
      const f = this.find;
      // Every match is counted and replaced; only those near the current one are highlighted.
      const lo = f ? Math.max(0, f.index - 2500) : 0;
      const shown = f ? f.ranges.slice(lo, lo + 5000) : [];
      const deco = shown.length ? Decoration.set(shown.map(([a, b], i) => Decoration.mark({ class: i + lo === f.index ? 'cm-find cm-find-current' : 'cm-find' }).range(a, b))) : Decoration.none;
      const effects = [setFind.of(deco)];
      const cur = f?.ranges[f.index];
      if (cur && reveal) effects.push(EditorView.scrollIntoView(cur[0], { y: 'center' }));
      this.view.dispatch({ effects, ...(cur && reveal ? { selection: { anchor: cur[0], head: cur[1] } } : {}) });
    }

    currentFind() {
      const f = this.find;
      if (f?.dirtyFrom != null) this.setFind(f.q, { matchCase: f.matchCase });
      return this.find;
    }

    stepFind(d) {
      const f = this.currentFind();
      if (!f || !f.ranges.length) return { count: 0, index: 0 };
      f.index = (f.index + d + f.ranges.length) % f.ranges.length;
      f.paused = false;
      this.drawFind(true);
      return { count: f.ranges.length, index: f.index };
    }

    replaceFind(text, all) {
      if (this.opts.composing?.()) return { count: this.find?.ranges.length || 0, index: this.find?.index || 0 };
      const f = this.currentFind();
      if (!f || !f.ranges.length) return { count: 0, index: 0 };
      if (!all && f.paused) return { count: f.ranges.length, index: f.index };
      const targets = all ? f.ranges : [f.ranges[f.index]];
      this.view.dispatch({ changes: targets.map(([from, to]) => ({ from, to, insert: text })), userEvent: 'input.replace' });
      const start = targets[0][0];
      return this.setFind(f.q, { matchCase: f.matchCase, from: start + text.length, insertedAt: all ? null : start, reveal: true });
    }

    clearFind() {
      this.find = null;
      this.view.dispatch({ effects: setFind.of(Decoration.none) });
    }

    /** Plain words and characters, without Markdown symbols. */
    counts() {
      const text = this.view.state.doc.toString()
        .replaceAll(M.REC_END, ' ')
        .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s*([-*+]\s+\[[ xX]\]|[-*+]|\d+[.)]|#{1,6}|>)\s+/gm, '')
        .replace(/[*_~`=|]+/g, '');
      const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;
      const chars = text.replace(/\s+/g, ' ').trim().length;
      return { words, chars };
    }

    onSelection() {
      const bar = this.toolbar;
      if (!bar) return;
      const cell = T.activeCell();
      bar.classList.toggle('in-table', !!cell);
      if (cell) {
        const sel = getSelection();
        if (sel.isCollapsed || !sel.rangeCount || document.querySelector('.cm-table-menu')) { if (!bar.contains(document.activeElement)) bar.hidden = true; return; }
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        bar.hidden = false;
        const w = bar.offsetWidth, h = bar.offsetHeight, mid = (rect.left + rect.right) / 2;
        bar.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, mid - w / 2))}px`;
        bar.style.top = `${rect.top - h - 8 < 8 ? rect.bottom + 8 : rect.top - h - 8}px`;
        return;
      }
      const r = this.view.state.selection.main;
      // It waits for the mouse to come up, so it isn't in the way of the text being selected.
      if (r.empty || !this.view.hasFocus || this.view.state.field(held, false)) {
        if (!bar.contains(document.activeElement)) bar.hidden = true;
        return;
      }
      requestAnimationFrame(() => {
        // Read the selection again: the text may have changed since (a quick delete).
        const r = this.view.state.selection.main;
        if (r.empty || this.view.state.field(held, false)) { if (!bar.contains(document.activeElement)) bar.hidden = true; return; }
        const a = this.view.coordsAtPos(r.from), b = this.view.coordsAtPos(r.to);
        if (!a || !b) return;
        bar.hidden = false;
        const on = activeIn(this.view.state, r.from, r.to);
        for (const [cmd, kind] of [['bold', 'strong'], ['italic', 'em'], ['strike', 'strike'], ['code', 'code'], ['link', 'link']])
          bar.querySelector(`[data-cmd="${cmd}"]`).setAttribute('aria-pressed', String(on.has(kind)));
        const w = bar.offsetWidth, h = bar.offsetHeight;
        const top0 = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
        const mid = a.top === b.top ? (a.left + b.right) / 2 : this.view.contentDOM.getBoundingClientRect().left + 120;
        // It stays over the note, not the list beside it, when it fits there.
        const pane = this.view.dom.getBoundingClientRect();
        const left = innerWidth - pane.left > w + 8 ? Math.max(8, pane.left - 8) : 8;
        bar.style.left = `${Math.max(left, Math.min(innerWidth - w - 8, mid - w / 2))}px`;
        bar.style.top = `${top0 - h - 8 < 8 ? bottom + 8 : top0 - h - 8}px`;
      });
    }
  }

  window.CMEditor = CMEditor;
})();
