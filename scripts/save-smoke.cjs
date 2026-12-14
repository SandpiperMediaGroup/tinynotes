// Saving safely, with a mocked backend: failed saves keep the text and keep the note open,
// windows answer "save everything now" requests (quit, close, stack, switch folders), a reply
// that arrives while typing doesn't wipe the typing, find and replace with Unicode, line
// endings kept in Code style, Markdown links to notes, and sticky notes skipping other notes' saves.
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

    // A reply to the first title must leave the second draft and the body focus alone.
    await page.evaluate(() => { testState.titleDelay = 350; });
    await page.locator('#title').fill('XY');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'set_title' && c.a.title === 'XY'));
    await page.keyboard.press('End');
    await page.keyboard.type('Z');
    await page.locator('.cm-content').focus();
    await page.waitForFunction(() => !!testState.files['Projects/Website refresh/XYZ.md']);
    assert.equal(await page.textContent('#title'), 'XYZ');
    assert.ok(await page.evaluate(() => tinyEditor.view.hasFocus), 'rename does not reclaim focus');
    await page.evaluate(async () => {
      testState.titleDelay = 0;
      const t = document.getElementById('title');
      t.focus();
      window.titleNode = t.firstChild;
      getSelection().setBaseAndExtent(titleNode, 1, titleNode, 2);
      await rereadCurrent();
    });
    assert.deepEqual(await page.evaluate(() => [titleNode === document.getElementById('title').firstChild, getSelection().toString()]), [true, 'Y']);

    // The old editor is still writable between the first flush and the destination read.
    await page.evaluate(() => { testState.readDelay = 300; });
    await page.locator('.row[data-path="Reading/Books.md"]').first().click();
    await page.waitForFunction(() => testState.calls.at(-1)?.cmd === 'read_note');
    await typeAtEnd(' During switch.');
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Books');
    assert.match(await file('Projects/Website refresh/XYZ.md'), /During switch\./);
    await page.evaluate(() => { testState.readDelay = 0; });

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

    // An edit and Replace in the very same event turn, before the highlight debounce.
    assert.deepEqual(await page.evaluate(() => {
      const e = tinyEditor, v = e.view;
      const reset = text => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: 0 } });
      reset('cat dog'); e.setFind('dog');
      v.dispatch({ changes: { from: 0, insert: 'X' } });
      e.replaceFind('W', false);
      const before = v.state.doc.toString();
      reset('foo'); e.setFind('foo');
      e.replaceFind('food', false); e.replaceFind('food', false);
      const single = v.state.doc.toString();
      reset('foo foo'); e.setFind('foo');
      e.replaceFind('food', false); e.replaceFind('food', false);
      e.clearFind();
      return [before, single, v.state.doc.toString()];
    }), ['Xcat W', 'food', 'food food']);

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

    // Line endings: opening a Windows (CRLF) or mixed note in Code style and leaving it changes
    // nothing, and an edit keeps every untouched line's ending.
    assert.equal(await page.evaluate(() => keepNewlines('a\r\nb\nc\r\n', 'a\nb\nc\n')), 'a\r\nb\nc\r\n');
    assert.equal(await page.evaluate(() => keepNewlines('a\r\nb\nc\r\n', 'a\nbX\nc\n')), 'a\r\nbX\nc\r\n');
    assert.equal(await page.evaluate(() => keepNewlines('a\r\nb\r\n', 'a\nb\nnew\n')), 'a\r\nb\r\nnew\r\n');
    assert.equal(await page.evaluate(() => keepNewlines('a\nb\n', 'a\nb\nc\n')), 'a\nb\nc\n');
    await page.evaluate(() => { testState.files['Windows.md'] = { m: Date.now(), raw: 'One\r\nTwo\nThree\r\n' }; testState.fire('library-switched'); });
    await page.evaluate(() => testState.menu('mode:code'));
    await page.locator('.row[data-path="Windows.md"]').first().click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Windows');
    await page.waitForSelector('#raw:not([hidden])');
    const savesBefore = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'save_note').length);
    await page.locator('#raw').click();
    await page.locator('#title').click();
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'save_note').length), savesBefore, 'leaving a CRLF note untouched saves nothing');
    await page.locator('#raw').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Four');
    await page.evaluate(() => testState.fire('flush-request', 11));
    await page.waitForFunction(() => testState.flushed?.some(f => f.id === 11));
    assert.equal(await file('Windows.md'), 'One\r\nTwo\nThree\r\nFour');
    await page.evaluate(() => testState.menu('mode:rich'));
    await page.waitForSelector('#raw', { state: 'hidden' });

    // A Markdown link to a note opens it, found from the linking note's folder.
    await page.evaluate(() => window.tinyEditor.opts.onLink('Books.md'));
    const linkCall = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'resolve_link').pop().a);
    assert.deepEqual([linkCall.target, linkCall.markdown, linkCall.from], ['Books.md', true, 'Windows.md']);
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Books');
    assert.equal(await page.evaluate(() => testState.calls.some(c => c.cmd === 'open_link')), false);

    // Candidate text must survive a reread without being sent to disk. A quit request
    // waits for confirmation even when the normal save delay has already expired.
    const composing = async (selector, edit, id) => {
      const field = page.locator(selector);
      await field.focus();
      const writes = () => page.evaluate(() => testState.calls.filter(c => ['save_note', 'set_title'].includes(c.cmd)).length);
      const before = await writes();
      await field.dispatchEvent('compositionstart');
      await edit(field);
      await page.evaluate(id => { testState.fire('flush-request', id); }, id);
      await page.waitForTimeout(800);
      assert.equal(await writes(), before, selector + ' held provisional text');
      assert.ok(await page.evaluate(id => !testState.flushed.some(f => f.id === id), id));
      await field.dispatchEvent('compositionend');
      await page.waitForFunction(id => testState.flushed.some(f => f.id === id && f.ok), id);
      assert.ok(await writes() > before);
    };
    await composing('#title', t => t.fill('書籍'), 20);
    await composing('.cm-content', () => page.evaluate(() => tinyEditor.view.dispatch({ changes: { from: 0, insert: '本文' } })), 21);
    await page.evaluate(() => testState.menu('mode:code'));
    await page.waitForSelector('#raw:not([hidden])');
    await composing('#raw', t => t.fill('本文と追記'), 22);
    assert.equal(await file('Reading/書籍.md'), '本文と追記');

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
    // Another note's save doesn't make the sticky note read anything; its own note's does.
    await sticky.waitForTimeout(300);
    const reads = () => sticky.evaluate(() => testState.calls.filter(c => c.cmd === 'list_notes' || c.cmd === 'read_note').length);
    const r0 = await reads();
    await sticky.evaluate(() => testState.fire('notes-changed', { paths: ['Reading/Books.md'] }));
    await sticky.waitForTimeout(400);
    assert.equal(await reads(), r0, 'a sticky note skips changes to other notes');
    await sticky.evaluate(p => testState.fire('notes-changed', { paths: [p] }), daily);
    await sticky.waitForFunction(n => testState.calls.filter(c => c.cmd === 'list_notes' || c.cmd === 'read_note').length > n, r0);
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
