// Every open view of a note stays current: a sticky note and the main window showing the same
// note take each other's saves right away, in both directions, even with the caret in them,
// without moving the caret, without losing unsaved typing, and without undo taking back the
// other window's change. Both pages share one mocked folder; each save is passed on to every
// window as the app does (`notes-changed` with the note's path).
// Run with Playwright installed: node scripts/sync-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  const pages = [];
  const index = pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href;
  // The app tells every window, the one that saved included, which note changed.
  // `from`: the note was retitled, and its file renamed from there.
  const saved = async (p, raw, from) => {
    for (const pg of pages) {
      await pg.evaluate(([p, raw, from]) => {
        if (from && from !== p) delete testState.files[from];
        if (testState.files[p]?.raw !== raw) testState.files[p] = { m: Date.now(), raw };
        testState.fire('notes-changed', from ? { paths: [from, p], renamed: [from, p] } : { paths: [p] });
      }, [p, raw, from]).catch(() => {});
    }
  };
  const open = async (query, size) => {
    const page = await browser.newPage({ viewport: size });
    page.on('pageerror', e => errors.push(String(e)));
    await page.exposeFunction('__saved', saved);
    await page.addInitScript(installMock);
    await page.goto(index + query);
    pages.push(page);
    return page;
  };
  try {
    const daily = 'Daily/2026-12-07.md';
    const main = await open('', { width: 1200, height: 760 });
    await main.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    const sticky = await open('?note=' + encodeURIComponent(daily), { width: 340, height: 360 });
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    const text = pg => pg.evaluate(() => window.tinyEditor.markdown());
    const caret = pg => pg.evaluate(() => { const s = window.tinyEditor.view.state.selection.main; return [s.anchor, s.head]; });
    const putCaret = (pg, at) => pg.evaluate(at => { window.tinyEditor.view.focus(); window.tinyEditor.view.dispatch({ selection: { anchor: at } }); }, at);
    const typeAtEnd = async (pg, t) => {
      await pg.locator('.cm-content').click();
      await pg.keyboard.press('ControlOrMeta+End');
      await pg.keyboard.type(t);
    };
    const file = () => main.evaluate(p => testState.files[p].raw, daily);

    // 1. Typing in the main window shows up in the sticky note, though the sticky note's editor
    // has the caret in it, and the caret stays where it was.
    await sticky.locator('.cm-content').click();
    await putCaret(sticky, 6);
    await typeAtEnd(main, ' From main.');
    await main.evaluate(() => window.tinyEditor.flush());
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('From main.'), null, { timeout: 3000 });
    assert.deepEqual(await caret(sticky), [6, 6], 'the sticky note’s caret stays put');
    assert.equal(await sticky.evaluate(() => window.tinyEditor.dirty), false, 'taking in a save isn’t an unsaved edit');

    // 2. And the other way: typing in the sticky note shows up in the main window, with its caret
    // in its editor.
    await putCaret(main, 4);
    await typeAtEnd(sticky, ' From sticky.');
    await sticky.evaluate(() => window.tinyEditor.flush());
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('From sticky.'), null, { timeout: 3000 });
    assert.deepEqual(await caret(main), [4, 4], 'the main window’s caret stays put');
    assert.ok((await file()).endsWith('From main. From sticky.\n') || (await file()).includes('From main. From sticky.'));

    // 3. Undo in a window takes back only what was typed there.
    await sticky.locator('.cm-content').click();
    await sticky.keyboard.press('ControlOrMeta+End');
    await sticky.keyboard.type(' Mine.');
    await sticky.evaluate(() => window.tinyEditor.flush());
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('Mine.'));
    await main.locator('.cm-content').click();
    await main.keyboard.press('ControlOrMeta+z');
    const afterUndo = await text(main);
    assert.ok(afterUndo.includes('Mine.') && afterUndo.includes('From sticky.'), 'undo in the main window doesn’t take back the sticky note’s typing');

    // 4. Unsaved typing in one window is kept when the other window saves a change elsewhere in
    // the note, and both end up in the file, with no conflict copy.
    await main.evaluate(() => window.tinyEditor.flush());
    await main.waitForTimeout(400);
    assert.equal(await text(main), await text(sticky), 'both windows show the same text');
    await sticky.evaluate(() => { window.tinyEditor.opts.delay = 60000; });
    await putCaret(sticky, 0);
    await sticky.keyboard.type('Top. ');
    assert.equal(await sticky.evaluate(() => window.tinyEditor.dirty), true);
    await main.evaluate(() => {
      const v = window.tinyEditor.view;
      v.dispatch({ changes: { from: v.state.doc.length, insert: '\nBottom line.\n' } });
      window.tinyEditor.flush();
    });
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('Bottom line.'), null, { timeout: 3000 });
    assert.ok((await text(sticky)).startsWith('Top. '), 'the unsaved typing is still there');
    assert.deepEqual(await caret(sticky), [5, 5], 'and the caret is still after it');
    await sticky.evaluate(() => window.tinyEditor.flush());
    await main.waitForFunction(() => window.tinyEditor.markdown().startsWith('Top. '), null, { timeout: 3000 });
    const both = await file();
    assert.ok(both.includes('Top. ') && both.includes('Bottom line.'), 'the file has both edits');
    assert.equal(await main.evaluate(() => (testState.conflicts || []).length), 0, 'no conflict copy');

    // 5. Both windows changing the same words: this window's version is saved and the other one
    // is kept as a conflict copy, never silently dropped.
    await sticky.evaluate(() => { window.tinyEditor.opts.delay = 60000; });
    await sticky.evaluate(() => window.tinyEditor.view.dispatch({ changes: { from: 0, to: 4, insert: 'Up top.' } }));
    await main.evaluate(() => { window.tinyEditor.view.dispatch({ changes: { from: 0, to: 4, insert: 'Header.' } }); window.tinyEditor.flush(); });
    await sticky.waitForTimeout(500);
    assert.ok((await text(sticky)).startsWith('Up top.'), 'the sticky note keeps its own unsaved words');
    await sticky.evaluate(() => window.tinyEditor.flush());
    await main.waitForFunction(() => window.tinyEditor.markdown().startsWith('Up top.'), null, { timeout: 3000 });
    const conflicts = await sticky.evaluate(() => testState.conflicts || []);
    assert.ok(conflicts.some(c => c.includes('Header.')), 'the other version is kept as a conflict copy');

    // 6. Retitling in the main window retitles the sticky note too.
    await main.locator('#title').click();
    await main.keyboard.press('ControlOrMeta+a');
    await main.keyboard.type('Thursday');
    await main.keyboard.press('Enter');
    await sticky.waitForFunction(() => document.querySelector('#handle-title').textContent === 'Thursday', null, { timeout: 3000 });
    assert.equal(await sticky.textContent('#title'), 'Thursday');
    const renamed = 'Daily/Thursday.md';
    await main.waitForTimeout(300);

    // 7. Code style keeps the selection in the text box too.
    await sticky.evaluate(() => document.querySelector('[data-mode="code"]').click());
    await sticky.waitForFunction(() => !document.querySelector('#raw').hidden);
    await sticky.evaluate(() => { const b = document.querySelector('#raw'); b.focus(); b.setSelectionRange(2, 5); });
    await typeAtEnd(main, ' Coded.');
    await main.evaluate(() => window.tinyEditor.flush());
    await sticky.waitForFunction(() => document.querySelector('#raw').value.includes('Coded.'), null, { timeout: 3000 });
    assert.deepEqual(await sticky.evaluate(() => { const b = document.querySelector('#raw'); return [b.selectionStart, b.selectionEnd]; }), [2, 5]);
    assert.ok((await main.evaluate(p => testState.files[p].raw, renamed)).includes('Coded.'));

    assert.deepEqual(errors, []);
    console.log('sync smoke: ok');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
