// Saving safely, with a mocked backend: failed saves keep the text and keep the note open,
// windows answer "save everything now" requests (quit, close, stack, switch folders), a reply
// that arrives while typing doesn't wipe the typing, and find and replace with Unicode.
// Run with Playwright installed: node scripts/save-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installMock);
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);
    await page.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    const daily = 'Daily/2026-12-07.md';
    const file = p => page.evaluate(p => testState.files[p]?.raw, p);
    const typeAtEnd = async text => {
      await page.locator('.cm-content').click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(text);
    };

    // Saves say which folder the note came from and which version they replace.
    await typeAtEnd(' One.');
    await page.evaluate(() => window.tinyEditor.flush());
    await page.waitForFunction(p => testState.files[p].raw.includes('One.'), daily);
    const call = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'save_note').pop().a);
    assert.equal(call.library, '/Users/you/Notes');
    assert.ok(call.expectedRevision, 'the save names the version it replaces');

    // A save that fails keeps the text, says so, and keeps the note open.
    await page.evaluate(() => { testState.failSaves = true; });
    await typeAtEnd(' Two.');
    await page.evaluate(() => window.tinyEditor.flush());
    await page.waitForFunction(() => /Couldn’t save/.test(document.querySelector('#notice').textContent));
    assert.ok(!(await file(daily)).includes('Two.'));
    assert.equal(await page.evaluate(() => window.tinyEditor.dirty), true, 'the failed text is unsaved again');
    await page.locator('.row[data-path="Projects/Website refresh/Redirect map.md"]').first().click();
    await page.waitForTimeout(300);
    assert.equal(await page.textContent('#title'), '2026-12-07', 'the note stays open while its edits are unsaved');
    assert.ok((await page.evaluate(() => window.tinyEditor.markdown())).includes('Two.'));
    // "Save everything" reports the failure, so quitting or closing can stop.
    await page.evaluate(() => testState.fire('flush-request', 7));
    await page.waitForFunction(() => testState.flushed?.some(f => f.id === 7));
    assert.deepEqual(await page.evaluate(() => testState.flushed.find(f => f.id === 7)), { id: 7, ok: false });
    // Once the folder is writable again, leaving the note saves it first.
    await page.evaluate(() => { testState.failSaves = false; });
    await page.locator('.row[data-path="Projects/Website refresh/Redirect map.md"]').first().click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Redirect map');
    assert.ok((await file(daily)).includes('One. Two.'));

    // Typing right before a quit is saved before the window answers, without waiting for the
    // pause in typing, in rich text and in Code style.
    await typeAtEnd(' Quick.');
    await page.evaluate(() => testState.fire('flush-request', 8));
    await page.waitForFunction(() => testState.flushed?.some(f => f.id === 8));
    assert.deepEqual(await page.evaluate(() => testState.flushed.find(f => f.id === 8)), { id: 8, ok: true });
    assert.ok((await file('Projects/Website refresh/Redirect map.md')).includes('Quick.'));
    await page.evaluate(() => testState.menu('mode:code'));
    await page.waitForSelector('#raw:not([hidden])');
    await page.locator('#raw').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Raw edit.');
    await page.evaluate(() => testState.fire('flush-request', 9));
    await page.waitForFunction(() => testState.flushed?.some(f => f.id === 9));
    assert.ok((await file('Projects/Website refresh/Redirect map.md')).includes('Raw edit.'));
    // A title being typed is saved too.
    await page.locator('#title').click();
    await page.keyboard.press('End');
    await page.keyboard.type('s');
    await page.evaluate(() => testState.fire('flush-request', 10));
    await page.waitForFunction(() => testState.flushed?.some(f => f.id === 10));
    assert.ok(await page.evaluate(() => !!testState.files['Projects/Website refresh/Redirect maps.md']), 'the title was saved');
    await page.evaluate(() => testState.menu('mode:rich'));
    await page.waitForSelector('#raw', { state: 'hidden' });

    // Typing while a rename finishes stays, and is saved to the renamed note.
    await page.evaluate(() => { testState.titleDelay = 400; });
    await page.locator('#title').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' v2');
    await page.keyboard.press('Enter');
    await page.keyboard.type(' Typed during the rename.');
    await page.waitForTimeout(900);
    await page.evaluate(() => { testState.titleDelay = 0; });
    assert.ok((await page.evaluate(() => window.tinyEditor.markdown())).includes('Typed during the rename.'), 'typing survives the rename');
    await page.evaluate(() => window.tinyEditor.flush());
    const renamed = 'Projects/Website refresh/Redirect maps v2.md';
    await page.waitForFunction(p => testState.files[p]?.raw.includes('Typed during the rename.'), renamed);
    assert.equal(await page.evaluate(() => !!testState.files['Projects/Website refresh/Redirect maps.md']), false, 'the old path wasn’t written again');

    // A slow read doesn't replace a note picked after it.
    await page.locator('.row[data-path="Reading/Books.md"]').first().click();
    await page.locator('.row[data-path="Daily/2026-12-07.md"]').first().click();
    await page.waitForTimeout(300);
    assert.equal(await page.textContent('#title'), '2026-12-07');

    // Find and replace with characters that change length when lowercased.
    await page.evaluate(() => { const e = window.tinyEditor; e.view.dispatch({ changes: { from: 0, to: e.view.state.doc.length, insert: 'İab İab' } }); });
    const found = await page.evaluate(() => window.tinyEditor.setFind('a'));
    assert.equal(found.count, 2);
    await page.evaluate(() => window.tinyEditor.replaceFind('X', true));
    assert.equal(await page.evaluate(() => window.tinyEditor.view.state.doc.toString()), 'İXb İXb');
    // Replace All changes every match, past what's highlighted.
    await page.evaluate(() => { const e = window.tinyEditor; e.view.dispatch({ changes: { from: 0, to: e.view.state.doc.length, insert: 'a '.repeat(6000) } }); });
    assert.equal((await page.evaluate(() => window.tinyEditor.setFind('a'))).count, 6000);
    await page.evaluate(() => window.tinyEditor.replaceFind('b', true));
    assert.equal(await page.evaluate(() => window.tinyEditor.view.state.doc.toString()), 'b '.repeat(6000));
    await page.evaluate(() => window.tinyEditor.clearFind());

    // A note that isn't UTF-8 text opens read-only and never saves.
    await page.evaluate(() => { testState.files['Legacy.md'] = { m: Date.now(), raw: 'Caf�\n', readOnly: true }; testState.fire('library-switched'); });
    await page.locator('.row[data-path="Legacy.md"]').first().click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Legacy');
    assert.equal(await page.locator('.cm-content').getAttribute('contenteditable'), 'false');
    const saves = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'save_note').length);
    await page.evaluate(() => window.tinyEditor.view.dispatch({ changes: { from: 0, insert: 'x' } }));
    await page.evaluate(() => window.tinyEditor.flush());
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'save_note').length), saves);

    // Sticky notes show save problems (and only problems).
    const sticky = await browser.newPage({ viewport: { width: 340, height: 360 } });
    await sticky.addInitScript(installMock);
    await sticky.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?note=' + encodeURIComponent(daily));
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    await sticky.evaluate(() => { testState.failSaves = true; });
    await sticky.locator('.cm-content').click();
    await sticky.keyboard.type('x');
    await sticky.evaluate(() => window.tinyEditor.flush());
    await sticky.waitForFunction(() => document.querySelector('#notice').classList.contains('error'));
    assert.notEqual(await sticky.locator('#notice').evaluate(e => getComputedStyle(e).display), 'none');
    // Its X doesn't close it while the text is unsaved.
    await sticky.locator('#close-note').click({ force: true });
    await sticky.waitForTimeout(200);
    assert.equal(await sticky.evaluate(() => testState.calls.some(c => c.cmd === 'close_note')), false);
    await sticky.evaluate(() => { testState.failSaves = false; });
    await sticky.locator('#close-note').click({ force: true });
    await sticky.waitForFunction(() => testState.calls.some(c => c.cmd === 'close_note'));

    assert.deepEqual(errors, []);
    console.log('save smoke: ok');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
