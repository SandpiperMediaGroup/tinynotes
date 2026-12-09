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

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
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
    await page.screenshot({ path: path.join(out, '01-preview.png') });
    // The text stays in the note's column, and clicking a blank line doesn't push text down.
    const widths = await page.evaluate(() => [document.querySelector('#editor').clientWidth, document.querySelector('#editor .cm-content').getBoundingClientRect().width]);
    assert.ok(widths[1] <= widths[0] + 1, `content fits the column: ${widths}`);
    const yOf = () => page.evaluate(() => [...document.querySelectorAll('.cm-line')].find(l => l.textContent === 'Order of events').getBoundingClientRect().top);
    const y0 = await yOf();
    const gapBox = await page.locator('#editor .cm-line.cm-gap').first().boundingBox();
    await page.mouse.click(gapBox.x + 20, gapBox.y + gapBox.height / 2);
    await page.waitForTimeout(200);
    assert.equal(await yOf(), y0, 'blank line keeps its height with the caret on it');
    await page.keyboard.press('Escape');

    // Typing changes only what you typed; the rest of the file stays byte-for-byte.
    const before = await raw(page);
    await lineOf(page, 'Everything we decided').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Ship it.');
    await saved(page, /Ship it\./);
    assert.equal(await raw(page), before.replace('#launch\n', '#launch Ship it.\n'));
    // Rich text (the default): no symbols even on the caret's line.
    assert.ok(!(await lineOf(page, 'Everything we decided').textContent()).includes('[['));
    await page.screenshot({ path: path.join(out, '02-rich.png') });
    // Markdown style: the caret's line shows its syntax.
    await page.click('#note-actions');
    await page.click('#note-menu [data-mode="markdown"]');
    await lineOf(page, 'Everything we decided').click();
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
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Tag the release');
    await saved(page, /- \[x\] Merge the release branch\n- \[ \] Tag the release\n/);

    // Toolbar formats the selection.
    await lineOf(page, 'Tag the release').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Control+ArrowLeft');
    await page.waitForSelector('.format-bar:not([hidden])');
    await page.click('.format-bar [data-cmd="bold"]');
    await saved(page, /Tag the \*\*release\*\*/);
    await page.screenshot({ path: path.join(out, '05-toolbar.png') });

    // Rich text: Markdown shortcuts turn into formatting as you type, and the symbols vanish.
    await lineOf(page, 'Everything we decided').click({ position: { x: 4, y: 8 } });
    await page.keyboard.press('End');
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
    assert.ok(!(await page.locator('#editor .cm-content').textContent()).includes('| Who |'), 'no Markdown shown');
    await page.keyboard.press('End');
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
    // Down from the last row leaves the table for the text below.
    await page.locator('#editor .cm-table td', { hasText: 'Rollback' }).click();
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('cm-content')), 'caret back in the text');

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
    // Clicking the margin beside a line puts the caret on that line.
    const box = await lineOf(page, 'Old blog paths').boundingBox();
    await page.mouse.click(box.x - 20, box.y + box.height / 2);
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.waitForFunction(() => testState.files['Projects/Website refresh/Redirect map.md'].raw.includes('/journal.!'), null, { timeout: 4000 });
    await page.click('#new-note');
    await page.waitForFunction(() => document.activeElement?.id === 'title');
    await page.locator('#note-pane').click({ position: { x: 600, y: 500 } });
    assert.ok(await page.evaluate(() => document.activeElement?.closest('.cm-content') != null), 'empty note: editor focused');

    assert.deepEqual(errors, []);
    console.log('cm smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
