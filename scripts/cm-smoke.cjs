// Smoke test for the CodeMirror editor engine with the mocked backend.
// Run with Playwright installed: node scripts/cm-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'cm-smoke');
fs.mkdirSync(out, { recursive: true });
const NOTE = 'Projects/Website refresh/Launch day notes.md';
const raw = page => page.evaluate(p => testState.files[p].raw, NOTE);
const saved = (page, re) => page.waitForFunction(([p, src]) => new RegExp(src).test(testState.files[p].raw), [NOTE, re.source], { timeout: 4000 });
const lineOf = (page, text) => page.locator('.cm-line', { hasText: text }).first();
// End goes to the next wrap point first, so a long line that wraps (other fonts, narrower windows) needs a few presses.
const lineEnd = async page => { for (let i = 0; i < 4; i++) await page.keyboard.press('End'); };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e.stack)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?engine=codemirror');
    assert.equal(await page.evaluate(() => document.body.dataset.engine), 'codemirror');
    await page.locator(`.row[data-path="${NOTE}"]`).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');

    // Unfocused, no Markdown symbols show; blocks render as rich text.
    const text = await page.locator('#editor .cm-content').textContent();
    for (const s of ['[[', '##', '- [', '**', '| Who']) assert.ok(!text.includes(s), `hidden: ${s}`);
    assert.equal(await page.locator('#editor .cm-wikilink').textContent(), 'Redirect map');
    assert.equal(await page.locator('#editor .check[aria-checked="true"]').count(), 1);
    assert.equal(await page.locator('#editor .cm-opaque table').count(), 1);
    assert.equal(await page.locator('#editor .cm-opaque .callout-title').textContent(), 'Rollback');
    assert.equal(await page.locator('.cm-table button[title]').count(), 0);
    assert.equal(await page.locator('.cm-table button[aria-label]').count(), 4);
    await page.screenshot({ path: path.join(out, '01-preview.png') });
    // The text stays in the note's column, and clicking a blank line doesn't push text down.
    const widths = await page.evaluate(() => [document.querySelector('#editor').clientWidth, document.querySelector('#editor .cm-content').getBoundingClientRect().width]);
    assert.ok(widths[1] <= widths[0] + 1, `content fits the column: ${widths}`);
    const yOf = () => page.evaluate(() => [...document.querySelectorAll('.cm-line')].find(l => l.textContent === 'Order of events').getBoundingClientRect().top);
    const y0 = await yOf();
    const blankBox = await page.locator('#editor .cm-line').filter({ hasText: /^$/ }).first().boundingBox();
    const paraH = await page.evaluate(() => [...document.querySelectorAll('#editor .cm-line')].find(l => l.textContent.startsWith('Everything')).getBoundingClientRect().height);
    assert.ok(Math.abs(blankBox.height - paraH) < 1, `a blank line is as tall as a line of text: ${blankBox.height} vs ${paraH}`);
    await page.mouse.click(blankBox.x + 20, blankBox.y + blankBox.height / 2);
    await page.waitForTimeout(200);
    assert.equal(await yOf(), y0, 'clicking a blank line moves nothing');
    await page.keyboard.press('Escape');

    // Typing changes only what you typed; the rest of the file stays byte-for-byte.
    const before = await raw(page);
    await lineOf(page, 'Everything we decided').click({ position: { x: 4, y: 8 } });
    await lineEnd(page);
    await page.keyboard.type(' Ship it.');
    await saved(page, /Ship it\./);
    assert.equal(await raw(page), before.replace('#launch\n', '#launch Ship it.\n'));
    // A new empty line is as tall as it will be once typed on, so the text below doesn't move.
    // Enter once, or twice to start a new paragraph.
    for (const [after, presses] of [1, 2].map(n => ['Ship it.', n])) {
      const yBelow = () => page.evaluate(() => document.querySelector('#editor .cm-content').getBoundingClientRect().bottom
        + ([...document.querySelectorAll('.cm-line')].find(l => l.textContent === 'Order of events')?.getBoundingClientRect().top || 0));
      await lineOf(page, after).click();
      await lineEnd(page);
      for (let i = 0; i < presses; i++) await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      const y1 = await yBelow();
      await page.keyboard.type('x');
      await page.waitForTimeout(100);
      assert.equal(await yBelow(), y1, `typing on a new line after "${after}" (${presses} Enter) moves nothing below`);
      for (let i = 0; i <= presses; i++) await page.keyboard.press('Backspace');
    }
    await saved(page, /#launch Ship it\.\n\n## Order/);
    assert.equal(await raw(page), before.replace('#launch\n', '#launch Ship it.\n'));
    // Rich text (the default): no symbols even on the caret's line.
    assert.ok(!(await lineOf(page, 'Everything we decided').textContent()).includes('[['));
    await page.screenshot({ path: path.join(out, '02-rich.png') });
    // Markdown style: the caret's line shows its syntax.
    await page.click('#note-actions');
    await page.click('#note-menu [data-mode="markdown"]');
    await lineOf(page, 'Everything we decided').click({ position: { x: 4, y: 8 } });
    assert.ok((await lineOf(page, 'Everything we decided').textContent()).includes('[[Redirect map]]'));
    await page.screenshot({ path: path.join(out, '03-markdown.png') });
    // Code style: the whole file, front matter included.
    await page.click('#note-actions');
    await page.click('#note-menu [data-mode="code"]');
    assert.equal(await page.inputValue('#raw'), await raw(page));
    await page.screenshot({ path: path.join(out, '04-code.png') });
    await page.click('#note-actions');
    await page.click('#note-menu [data-mode="rich"]');
    await page.waitForSelector('#editor .cm-content');

    // Checkboxes toggle the file's [ ] / [x].
    await lineOf(page, 'Order of events').click();
    await page.locator('#editor .check[aria-checked="false"]').click();
    await saved(page, /- \[x\] Merge the release branch/);

    // Enter continues a checklist.
    await lineOf(page, 'Merge the release branch').click();
    await lineEnd(page);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Tag the release');
    await saved(page, /- \[x\] Merge the release branch\n- \[ \] Tag the release\n/);

    // Toolbar formats the selection.
    await lineOf(page, 'Tag the release').click();
    await lineEnd(page);
    await page.keyboard.press('Shift+Control+ArrowLeft');
    await page.waitForSelector('.format-bar:not([hidden])');
    await page.click('.format-bar [data-cmd="bold"]');
    await saved(page, /Tag the \*\*release\*\*/);
    await page.screenshot({ path: path.join(out, '05-toolbar.png') });

    // Rich text: Markdown shortcuts turn into formatting as you type, and the symbols vanish.
    await lineOf(page, 'Everything we decided').click({ position: { x: 4, y: 8 } });
    await lineEnd(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('## Next steps');
    await page.waitForFunction(() => [...document.querySelectorAll('#editor .cm-line.cm-h2')].some(l => l.textContent === 'Next steps'));
    await saved(page, /\n\n## Next steps\n/);
    await page.click('#note-actions');
    await page.screenshot({ path: path.join(out, '06-style-menu.png') });
    await page.keyboard.press('Escape');

    // Tables edit in place: clicking a cell keeps the grid, typing changes only that row's text.
    const tableBefore = await raw(page);
    await page.locator('#editor .cm-table td', { hasText: 'Redirects' }).click();
    assert.deepEqual(await page.evaluate(() => {
      const c = document.activeElement, before = tinyEditor.markdown(), old = c.textContent;
      c.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      c.textContent = '候補';
      c.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
      const keys = ['Enter', 'Tab', 'ArrowDown', 'Escape', 'b'].every(key =>
        c.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key === 'b', bubbles: true, cancelable: true })));
      const unchanged = tinyEditor.markdown() === before && document.activeElement === c;
      c.textContent = '確定';
      c.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      const committed = tinyEditor.markdown().includes('確定');
      c.textContent = old;
      c.dispatchEvent(new InputEvent('input', { bubbles: true }));
      return [keys, unchanged, committed];
    }), [true, true, true]);
    assert.ok(!(await page.locator('#editor .cm-content').textContent()).includes('| Who |'), 'no Markdown shown');
    await lineEnd(page);
    await page.keyboard.type(' and DNS');
    await saved(page, /\| Jo \| Redirects and DNS \|/);
    assert.equal(await raw(page), tableBefore.replace('| Jo | Redirects |', '| Jo | Redirects and DNS |'), 'only the edited row changes');
    // Tab moves on; Tab in the last cell adds a row.
    await page.keyboard.press('Tab');
    await page.keyboard.type('Sam');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Rollback');
    await saved(page, /\| Jo \| Redirects and DNS \|\n\| Sam \| Rollback \|/);
    assert.equal(await page.locator('#editor .cm-table tr').count(), 3);
    // Bold in a cell is written as Markdown.
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Meta+b');
    await saved(page, /\| Sam \| \*\*Rollback\*\* \|/);
    // Right-click adds a column; delete it again.
    await page.locator('#editor .cm-table th', { hasText: 'What' }).click({ button: 'right' });
    await page.locator('.cm-table-menu button', { hasText: 'Add column right' }).click();
    await saved(page, /\| Who \| What \|  \|\n\|---\|---\|---\|/);
    await page.keyboard.type('When');
    await saved(page, /\| Who \| What \| When \|/);
    await page.screenshot({ path: path.join(out, '06b-table.png') });
    await page.locator('#editor .cm-table th', { hasText: 'When' }).click({ button: 'right' });
    await page.locator('.cm-table-menu button', { hasText: 'Delete column' }).click();
    await saved(page, /\| Who \| What \|\n\|---\|---\|\n/);
    // Column grip: align center writes :---: in the delimiter row only.
    await page.locator('#editor .cm-table th', { hasText: 'What' }).hover();
    await page.locator('#editor .cm-grip-col').click();
    await page.locator('.cm-table-menu button', { hasText: 'Align center' }).click();
    await saved(page, /\| Who \| What \|\n\|---\|:---:\|\n/);
    assert.equal(await page.locator('#editor .cm-table td[align="center"]').count(), 2);
    // Sort a column, Z to A: rows move whole, each keeping its own line.
    await page.locator('#editor .cm-table th', { hasText: 'Who' }).hover();
    await page.locator('#editor .cm-grip-col').click();
    await page.locator('.cm-table-menu button', { hasText: 'Sort Z to A' }).click();
    await saved(page, /\|:---:\|\n\| Sam \| \*\*Rollback\*\* \|\n\| Jo \| Redirects and DNS \|/);
    // Drag a row by its grip to put it back on top.
    await page.locator('#editor .cm-table td', { hasText: 'Jo' }).hover();
    const grip = await page.locator('#editor .cm-grip-row').boundingBox();
    const samRow = await page.locator('#editor .cm-table tr').nth(1).boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 6, samRow.y + 10, { steps: 6 });
    await page.mouse.move(grip.x + 6, samRow.y + 2, { steps: 2 });
    assert.equal(await page.locator('#editor .cm-drop-row').count(), 1, 'drop line shows');
    await page.mouse.up();
    await saved(page, /\|:---:\|\n\| Jo \| Redirects and DNS \|\n\| Sam \| \*\*Rollback\*\* \|/);
    // Undo inside a cell undoes the note's last change (the move).
    await page.locator('#editor .cm-table td', { hasText: 'Jo' }).click();
    await page.keyboard.press('Meta+z');
    await saved(page, /\|:---:\|\n\| Sam \| \*\*Rollback\*\* \|\n\| Jo \| Redirects and DNS \|/);
    await page.keyboard.press('Meta+Shift+z');
    await saved(page, /\|:---:\|\n\| Jo \| Redirects and DNS \|\n\| Sam \| \*\*Rollback\*\* \|/);
    // Shift+Enter is a line break inside a cell, stored as <br>.
    await page.locator('#editor .cm-table td', { hasText: 'Redirects' }).click();
    await lineEnd(page);
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('then cache');
    await saved(page, /\| Jo \| Redirects and DNS<br>then cache \|/);
    // Pasting spreadsheet cells fills the grid from the cell you're in, adding the rows it needs.
    await page.locator('#editor .cm-table td', { hasText: 'Sam' }).click();
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'Ana\tComms\nLi\tStatus page\n');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await saved(page, /\| Ana \| Comms \|\n\| Li \| Status page \|/);
    assert.equal(await page.locator('#editor .cm-table tr').count(), 4);
    await page.screenshot({ path: path.join(out, '06c-table-grips.png') });
    // The format toolbar works on text selected in a cell.
    await page.locator('#editor .cm-table td', { hasText: 'Comms' }).click();
    await lineEnd(page); await page.keyboard.press('Shift+Home');
    await page.waitForSelector('.format-bar.in-table:not([hidden])');
    await page.locator('.format-bar [data-cmd="italic"]').click();
    await saved(page, /\| Ana \| \*Comms\* \|/);
    await page.locator('#editor .cm-table td', { hasText: 'Status page' }).hover();
    await page.locator('#editor .cm-grip-row').click();
    assert.ok(await page.locator('.format-bar').isHidden(), 'toolbar hides when a menu opens');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, '06d-row-menu.png') });
    await page.locator('.cm-table-menu button', { hasText: 'Delete row' }).click();
    await page.locator('#editor .cm-table td', { hasText: 'Ana' }).click({ button: 'right' });
    await page.locator('.cm-table-menu button', { hasText: 'Delete row' }).click();
    await saved(page, /\|:---:\|\n\| Jo \| Redirects and DNS<br>then cache \|\n\n/);
    // Down from the last row leaves the table for the text below.
    await page.locator('#editor .cm-table td', { hasText: 'Redirects' }).click();
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('cm-content')), 'caret back in the text');
    // Typing a header row and Enter starts a table; the caret lands in its first cell.
    await lineEnd(page);
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('| Step | Owner |');
    await page.keyboard.press('Enter');
    await saved(page, /\| Step \| Owner \|\n\| --- \| --- \|\n\|  \|  \|/);
    await page.waitForFunction(() => document.activeElement?.matches('.cm-table td'));
    await page.keyboard.type('Freeze');
    await saved(page, /\| Freeze \|  \|/);
    // Delete table removes it and its Markdown.
    await page.locator('#editor .cm-table td', { hasText: 'Freeze' }).click({ button: 'right' });
    await page.locator('.cm-table-menu button', { hasText: 'Delete table' }).click();
    await page.waitForFunction(() => !(document.querySelector('#editor').textContent.includes('StepOwner')));
    // Insert Table from the menu, and spreadsheet rows pasted into text become a table.
    await page.evaluate(() => testState.menu('insert-table'));
    await saved(page, /\n\|  \|  \|  \|\n\| --- \| --- \| --- \|\n\|  \|  \|  \|\n\|  \|  \|  \|\n/);
    await page.waitForFunction(() => document.activeElement?.matches('.cm-table th'));
    await page.keyboard.type('Name');
    await saved(page, /\| Name \|  \|  \|\n\| --- \| --- \| --- \|/);
    await page.locator('#editor .cm-table th', { hasText: 'Name' }).click({ button: 'right' });
    await page.locator('.cm-table-menu button', { hasText: 'Delete table' }).click();
    await page.waitForFunction(() => !document.querySelector('#editor .cm-table th[data-c="2"]'));
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'City\tVisits\nLisbon\t12\n');
      document.querySelector('#editor .cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await saved(page, /\| City \| Visits \|\n\| --- \| --- \|\n\| Lisbon \| 12 \|/);

    // A wikilink opens its note when the caret is elsewhere.
    await lineOf(page, 'Merge the release branch').click();
    await page.locator('#editor .cm-wikilink').click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Redirect map');

    // A leading "# Title" stays hidden and saved.
    await page.waitForSelector('#editor .cm-content');
    assert.ok(!(await page.locator('#editor .cm-content').textContent()).includes('Redirect map'), 'title heading hidden');

    // Clicking empty space below the text puts the caret at the end, even in an empty note.
    await page.locator('#note-pane').click({ position: { x: 600, y: 700 } });
    assert.ok(await page.evaluate(() => document.activeElement?.closest('.cm-content') != null), 'editor focused after clicking below');
    await page.keyboard.type('Tail');
    await page.waitForFunction(() => testState.files['Projects/Website refresh/Redirect map.md'].raw.trimEnd().endsWith('Tail'), null, { timeout: 4000 });
    // Clicking the margin beside a line, left of its handle, puts the caret on that line.
    const box = await lineOf(page, 'Old blog paths').boundingBox();
    await page.mouse.click(box.x - 32, box.y + box.height / 2);
    await lineEnd(page);
    await page.keyboard.type('!');
    await page.waitForFunction(() => testState.files['Projects/Website refresh/Redirect map.md'].raw.includes('/journal.!'), null, { timeout: 4000 });
    await page.click('#new-note');
    await page.waitForFunction(() => document.activeElement?.id === 'title');
    await page.locator('#note-pane').click({ position: { x: 600, y: 500 } });
    assert.ok(await page.evaluate(() => document.activeElement?.closest('.cm-content') != null), 'empty note: editor focused');

    // "/" on an empty line opens the insert menu; typing filters it and Enter inserts the block.
    const menu = page.locator('.cm-insert-menu');
    await page.keyboard.type('/');
    await menu.waitFor();
    assert.equal(await menu.locator('button').count(), 9);
    assert.equal(await menu.locator('button[aria-selected="true"]').textContent(), 'Table');
    await page.keyboard.type('che');
    assert.deepEqual(await menu.locator('button').allTextContents(), ['Checklist']);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok((await page.locator('#editor .cm-content').textContent()).includes('/che'), 'Escape keeps the typed text');
    await page.keyboard.press('Shift+Home'); await page.keyboard.press('Backspace');
    // A slash inside a word (a path or a date) types normally.
    await page.keyboard.type('and/or');
    assert.equal(await menu.count(), 0);
    await page.keyboard.press('Shift+Home'); await page.keyboard.press('Backspace');
    await page.keyboard.type('/tab');
    await menu.waitFor();
    await page.screenshot({ path: path.join(out, '06d-insert-menu.png') });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.matches('.cm-table th'));
    assert.equal(await page.locator('#editor .cm-table th').count(), 3);
    assert.equal(await page.locator('#editor .cm-table tr').count(), 3);
    assert.ok(!(await page.locator('#editor .cm-content').textContent()).includes('/tab'), 'the slash and query are gone');
    await page.keyboard.type('Name');
    await page.keyboard.press('Tab'); await page.keyboard.type('Role');
    await page.screenshot({ path: path.join(out, '06e-new-table.png') });
    // Clicking an item works too, and the other blocks insert their Markdown.
    await page.locator('#editor .cm-table td').last().click();
    await page.keyboard.press('ArrowDown');
    await lineEnd(page);
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    await menu.locator('button', { hasText: 'Divider' }).click();
    await page.waitForSelector('#editor .cm-hr');
    await page.keyboard.type('/num');
    await page.keyboard.press('Enter');
    await page.keyboard.type('First');
    await page.waitForFunction(() => [...document.querySelectorAll('#editor .cm-line')].some(l => /First/.test(l.textContent)));
    // Typing after an inserted list or checklist goes after its marker, not before it.
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('/che');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Nice');
    await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.keyboard.type('/bul');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Point');
    await page.waitForFunction(() => Object.values(testState.files).some(f => /^- \[ \] Nice$/m.test(f.raw) && /^- Point$/m.test(f.raw) && /^1\. First$/m.test(f.raw)), null, { timeout: 4000 });
    // A click below a table lands on the line under the pointer, not the one above it.
    for (const t of ['Nice', 'Point']) {
      const box = await lineOf(page, t).boundingBox();
      await page.mouse.click(box.x + box.width - 4, box.y + box.height * 0.3);
      await page.keyboard.type('!');
    }
    await page.waitForFunction(() => Object.values(testState.files).some(f => /^- \[ \] Nice!$/m.test(f.raw) && /^- Point!$/m.test(f.raw)), null, { timeout: 4000 });

    // Lists, quotes and headings type like a rich text editor (each case in its own new note).
    const typed = async (keys, want, label) => {
      await page.click('#new-note');
      await page.waitForFunction(() => document.activeElement?.id === 'title');
      await page.keyboard.type(label);
      await page.keyboard.press('Enter');
      for (const k of keys) { if (k.startsWith('!')) await page.keyboard.press(k.slice(1)); else await page.keyboard.type(k); }
      await page.keyboard.press('End');
      await page.keyboard.type('.');
      await page.waitForFunction(([l, w]) => testState.files[l + '.md']?.raw.endsWith(w + '.'), [label, want], { timeout: 4000 })
        .catch(async () => assert.fail(`${label}: ${JSON.stringify(await page.evaluate(l => testState.files[l + '.md']?.raw, label))}`));
    };
    await typed(['- a', '!Enter', '!Enter', 'b'], '- a\n\nb', 'Enter ends a list');
    await typed(['> a', '!Enter', '!Enter', 'b'], '> a\n\nb', 'Enter ends a quote');
    await typed(['- [ ] a', '!Enter', '!Backspace', '-'], '- [ ] a\n\n-', 'Backspace removes a checkbox');
    await typed(['- a', '!Enter', 'b', '!Home', '!Backspace'], '- a\n\nb', 'Backspace before a bullet');
    await typed(['## a', '!Home', '!End', '!Home', '!ArrowRight', '!ArrowLeft', '!Backspace'], 'a', 'Backspace removes a heading');
    await typed(['1. a', '!Enter', '!Tab', 'b', '!Enter', '!Enter', 'c'], '1. a\n   1. b\n2. c', 'Tab nests a numbered item');
    await typed(['- a', '!Enter', '!Tab', 'b', '!Shift+Tab'], '- a\n- b', 'Shift-Tab moves an item out');
    // A dash on its own is just a dash until a space follows, and a dash under a line stays visible.
    await typed(['Nice', '!Enter', '-'], 'Nice\n-', 'Dash under a line');
    assert.equal(await page.locator('.cm-line', { hasText: /^-\.$/ }).count(), 1, 'the dash shows');

    // Incomplete syntax stays visible and editable both on open and on deleting a label.
    assert.deepEqual(await page.evaluate(() => {
      const e = tinyEditor, v = e.view, results = [];
      for (const reveal of [false, true]) {
        e.setReveal(reveal);
        e.load('[[]] [](https://example.com)', '');
        results.push(v.contentDOM.textContent);
        e.load('[[a]] [b](https://example.com)', '');
        for (const from of [7, 2]) v.dispatch({ changes: { from, to: from + 1 } });
        v.dispatch({ changes: { from: v.state.doc.length, insert: '!' } });
        results.push(v.contentDOM.textContent);
      }
      return results;
    }), Array(2).fill(['[[]] [](https://example.com)', '[[]] [](https://example.com)!']).flat());

    // Measure splitter input, not wall clock. A local edit or selection must not rescan 5,000 rows.
    assert.ok(await page.evaluate(() => {
      const e = tinyEditor, split = TinyMarkdown.split;
      e.setReveal(false);
      let state = e.makeState('- [ ] **hello** [[test]]\n'.repeat(5000)), largest = 0;
      TinyMarkdown.split = text => { largest = Math.max(largest, text.length); return split(text); };
      try {
        state = state.update({ changes: { from: 12, insert: 'x' }, selection: { anchor: 13 } }).state;
        state.update({ selection: { anchor: 42 } }).state;
        return largest > 0 && largest < 500;
      } finally { TinyMarkdown.split = split; }
    }), 'local preview work');
    // The syntax past the initial foreground parse arrives without another keystroke.
    await page.evaluate(() => tinyEditor.load('line\n\n'.repeat(900) + '**later**', ''));
    await page.waitForFunction(() => {
      const s = tinyEditor.view.state;
      if (CM.syntaxTree(s).length < s.doc.length) return false;
      return s.facet(CM.EditorView.decorations).some(set => {
        let bold = false;
        set.between(s.doc.length - 9, s.doc.length, (a, b, d) => { if (d.spec.class === 'cm-strong') bold = true; });
        return bold;
      });
    });

    // A formatted web fragment and Word list, with metadata and unsafe URLs discarded.
    const paste = (html, reveal = false) => page.evaluate(({ html, reveal }) => {
      const e = tinyEditor, v = e.view;
      e.setReveal(reveal); e.load('before X after', '');
      v.dispatch({ selection: { anchor: 7, head: 8 } });
      const dt = new DataTransfer();
      dt.setData('text/plain', 'literal'); dt.setData('text/html', html);
      v.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return e.markdown();
    }, { html, reveal });
    const fragment = '<h2>Plan</h2><p><strong>Bold</strong> and <i>italic</i> <a href="https://example.org">link</a></p>' +
      '<ul><li>one</li><li>two</li></ul><ol start="3"><li>three</li></ol>';
    assert.equal(await paste(fragment), 'before \n\n## Plan\n\n**Bold** and *italic* [link](https://example.org)\n\n- one\n- two\n\n3. three\n\n after');
    assert.equal(await paste(fragment, true), 'before literal after');
    assert.equal(await paste('<style>noise</style><p class="MsoListParagraph">·&nbsp;<span style="font-weight:700">item</span></p>' +
      '<p style="mso-list:l0 level1 lfo1">·&nbsp;<a data-md="bad" href="javascript:void(0)">label</a></p>'), 'before \n\n- **item**\n- label\n\n after');
    // A copied URL (which carries HTML too) over selected text links it, and the caret ends up
    // after the hidden address, so the next keys don't land inside it.
    assert.equal(await page.evaluate(() => {
      const e = tinyEditor, v = e.view;
      e.setReveal(false); e.load('read the docs', '');
      v.dispatch({ selection: { anchor: 9, head: 13 } });
      const dt = new DataTransfer();
      dt.setData('text/plain', 'https://example.org/a b'.replace(' ', '')); dt.setData('text/html', '<a href="https://example.org/ab">https://example.org/ab</a>');
      v.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      v.dispatch(v.state.replaceSelection('!'));
      return e.markdown();
    }), 'read the [docs](https://example.org/ab)!');
    // Enter in a list with blank lines between items adds no blank line (as in Joplin and SilverBullet).
    assert.equal(await page.evaluate(() => {
      const e = tinyEditor, v = e.view;
      e.setReveal(false); e.load('- one\n\n- two', '');
      v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } });
      return true;
    }), true);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => tinyEditor.markdown()), '- one\n\n- two\n- ');
    // Selection rows line up with the text even when the note starts with an indented list line.
    await page.evaluate(() => { tinyEditor.load('- first item\n- second\n\nParagraph text', ''); tinyEditor.view.focus(); });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate(() => {
      const left = document.querySelector('.cm-content').getBoundingClientRect().left;
      const rows = [...document.querySelectorAll('.cm-selectionBackground')].map(r => r.getBoundingClientRect().left);
      return rows.length > 1 && rows.every(x => Math.abs(x - left) < 1);
    }), 'selection rows start at the text column');
    // Code gets no spelling squiggles.
    await page.evaluate(() => tinyEditor.load('Some `inlne` code\n\n```\nfnuction()\n```', ''));
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.cm-content [spellcheck="false"]')].some(e => /inlne/.test(e.textContent))));
    // In the Markdown style, pressing the mouse reveals nothing until the click is done, so the text
    // being dragged over doesn't move.
    const hereX = () => page.evaluate(() => {
      const ln = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.includes(' here'));
      const walker = document.createTreeWalker(ln, NodeFilter.SHOW_TEXT); let n;
      while ((n = walker.nextNode())) if (n.textContent.includes('here')) { const r = document.createRange(); r.setStart(n, n.textContent.indexOf('here')); return r.getBoundingClientRect().left; }
    });
    await page.evaluate(() => { tinyEditor.setReveal(true); tinyEditor.load('First line\n\nSome **bold** and a [link](https://example.com/long/address) here', ''); tinyEditor.view.focus(); tinyEditor.view.dispatch({ selection: { anchor: 0 } }); });
    const line3 = await page.locator('.cm-line', { hasText: 'Some' }).boundingBox();
    const x0 = await hereX();
    await page.mouse.move(line3.x + 20, line3.y + line3.height / 2); await page.mouse.down();
    assert.equal(await hereX(), x0, 'nothing moves while the mouse is down');
    await page.mouse.move(x0 + 10, line3.y + line3.height / 2, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(100);
    const x2 = await hereX();
    assert.ok(x2 > x0, `syntax shows once the click is done (${x0} -> ${x2})`);
    assert.match(await page.evaluate(() => { const r = tinyEditor.view.state.selection.main; return tinyEditor.view.state.sliceDoc(r.from, r.to); }), /^me \*\*bold\*\* and a \[link\]\(.*\) h$/);
    await page.evaluate(() => tinyEditor.setReveal(false));
    assert.deepEqual(errors, []);
    console.log('cm smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
