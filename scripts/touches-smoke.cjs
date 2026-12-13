// Smoke test for the touches borrowed from Obsidian: the [[ list, find and replace in a note,
// the word count, all commands, and creating a note from search. Mocked backend.
// Run with Playwright installed: node scripts/touches-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'touches-smoke');
fs.mkdirSync(out, { recursive: true });
const NOTE = 'Projects/Website refresh/Launch day notes.md';
const raw = page => page.evaluate(p => testState.files[p].raw, NOTE);
const saved = (page, re) => page.waitForFunction(([p, src]) => new RegExp(src).test(testState.files[p].raw), [NOTE, re.source], { timeout: 4000 });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);
    await page.locator(`.row[data-path="${NOTE}"]`).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');

    // Words and characters show in the corner and follow typing.
    await page.waitForSelector('#note-status:not([hidden])');
    const words0 = await page.locator('#note-status').textContent();
    assert.match(words0, /\d+ words?/);
    assert.match(words0, /\d+ characters?/);
    await page.evaluate(() => {
      const counts = tinyEditor.counts.bind(tinyEditor);
      testState.counts = 0;
      tinyEditor.counts = () => { testState.counts++; return counts(); };
    });

    // [[ opens a list of notes; Enter links the highlighted one.
    await page.locator('.cm-line', { hasText: 'Everything we decided' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' See [[Redi');
    assert.equal(await page.evaluate(() => testState.counts), 0, 'word count waits for a pause');
    await page.waitForSelector('.link-suggest:not([hidden])');
    assert.match(await page.locator('.link-suggest .opt').first().textContent(), /Redirect map/);
    await page.screenshot({ path: path.join(out, '01-link-list.png') });
    await page.keyboard.press('Enter');
    await saved(page, /See \[\[Redirect map\]\]/);
    assert.ok(await page.locator('.link-suggest').isHidden());
    assert.notEqual(await page.locator('#note-status').textContent(), words0, 'count follows typing');
    // Escape closes the list and leaves the text alone.
    await page.keyboard.type(' [[zz');
    await page.waitForSelector('.link-suggest:not([hidden])');
    assert.match(await page.locator('.link-suggest .opt').last().textContent(), /Link to “zz”/);
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('.link-suggest').isHidden());
    await page.keyboard.type('z');
    assert.ok(await page.locator('.link-suggest').isHidden(), 'stays closed after Escape');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
    await saved(page, /See \[\[Redirect map\]\]\n/);

    // Find in note, from the ⋯ menu: counts matches, steps, replaces.
    await page.locator('#note-actions').click();
    await page.locator('#find-note').click();
    await page.waitForSelector('#find-bar:not([hidden])');
    await page.locator('#find-input').fill('launch');
    const count = await page.locator('#find-count').textContent();
    assert.match(count, /^1 of \d+$/);
    const total = +count.split(' of ')[1];
    assert.ok(total >= 1);
    assert.ok(await page.locator('#editor .cm-find').count() >= 1);
    await page.screenshot({ path: path.join(out, '02-find.png') });
    await page.locator('#find-input').fill('Redirect map');
    await page.locator('#replace-input').fill('Redirect list');
    await page.locator('#replace-all').click();
    await saved(page, /See \[\[Redirect list\]\]/);
    assert.ok(!(await raw(page)).includes('Redirect map'));
    assert.equal(await page.locator('#find-count').textContent(), 'No matches');
    await page.locator('#find-close').click();
    assert.ok(await page.locator('#find-bar').isHidden());
    assert.equal(await page.locator('#editor .cm-find').count(), 0);

    // All commands, from the menu: filter and run.
    await page.evaluate(() => testState.menu('commands'));
    await page.waitForSelector('#commands:not([hidden])');
    await page.locator('#commands-input').fill('starred');
    assert.equal(await page.locator('#commands-list button').count(), 1);
    await page.screenshot({ path: path.join(out, '03-commands.png') });
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('#commands').isHidden());
    await page.waitForFunction(() => document.querySelector('.nav-item[aria-current="page"], [aria-current="page"]')?.textContent.includes('Starred'));

    // Search offers to create a note with that title.
    await page.evaluate(() => testState.menu('view:recent'));
    await page.evaluate(() => testState.menu('find'));
    await page.locator('#search').fill('Garden plan');
    await page.waitForSelector('.create-row');
    assert.match(await page.locator('.create-row').textContent(), /Create “Garden plan”/);
    await page.screenshot({ path: path.join(out, '04-create.png') });
    await page.locator('.create-row').click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Garden plan');
    assert.ok(await page.evaluate(() => !!testState.files['Garden plan.md']));
    assert.ok(await page.locator('#search-box').isHidden());

    // Composition confirmation is for the input method only, even on a webview that
    // only signals 229. A handled shortcut must not also run at document level.
    const candidateKeys = async selector => {
      assert.ok(await page.locator(selector).evaluate(el => {
        const keys = [{ key: 'Enter', isComposing: true }, { key: 'Escape', keyCode: 229 },
          { key: 'ArrowDown', isComposing: true }, { key: 'n', isComposing: true, ctrlKey: true },
          { key: 'k', ctrlKey: true, altKey: true, modifierAltGraph: true }];
        const pass = keys.every(opts => el.dispatchEvent(new KeyboardEvent('keydown', { ...opts, bubbles: true, cancelable: true })));
        el.addEventListener('keydown', e => e.preventDefault(), { once: true });
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
        return pass && document.activeElement === el;
      }), selector + ' keeps candidate keys');
    };
    await page.locator('#title').focus();
    await candidateKeys('#title');
    await page.evaluate(() => {
      const t = document.getElementById('title');
      getSelection().setBaseAndExtent(t.firstChild, 1, t.firstChild, 5);
      testState.menu('commands');
    });
    await candidateKeys('#commands-input');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => [document.activeElement.id, getSelection().toString()]), ['title', 'arde']);
    for (const mod of ['Control', 'Meta']) for (const key of ['b', 'i', 'u']) await page.keyboard.press(mod + '+' + key);
    assert.equal(await page.locator('#title *').count(), 0);
    assert.ok(await page.locator('#title').evaluate(t => {
      const dt = new DataTransfer(); dt.setData('text/html', '<b>rich</b>'); dt.setData('text/plain', 'plain');
      const blocked = !t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return blocked && t.textContent === 'Gplainn plan' && !t.children.length;
    }));
    await page.keyboard.press('Enter');
    await page.keyboard.type('Some text');
    await page.evaluate(() => {
      tinyEditor.view.dispatch({ selection: { anchor: 1, head: 4 } });
      tinyEditor.cmd('link');
    });
    await candidateKeys('#picker-input');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => [tinyEditor.view.hasFocus, getSelection().toString()]), [true, 'ome']);
    await page.evaluate(() => testState.menu('find-note'));
    await candidateKeys('#find-input');
    await page.locator('#replace-input').focus();
    await candidateKeys('#replace-input');
    await page.keyboard.press('Escape');
    await page.click('#add-topic');
    await candidateKeys('#new-topic-name');
    await page.keyboard.press('Escape');
    await page.locator('.topic-row[data-topic="Reading"]').click({ button: 'right' });
    await page.click('#topic-menu [data-action="rename"]');
    await candidateKeys('.rename-input');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      tinyEditor.view.focus();
      tinyEditor.view.dispatch({ selection: { anchor: 4 } });
      testState.menu('find');
    });
    await page.fill('#search', 'Books');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Books');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => tinyEditor.view.hasFocus && tinyEditor.view.state.selection.main.head === 4);
    assert.equal(await page.textContent('#title'), 'Gplainn plan');
    await page.evaluate(() => testState.menu('mode:code'));
    await page.waitForSelector('#raw:not([hidden])');
    await page.setViewportSize({ width: 480, height: 720 });
    await page.locator('#raw').evaluate(t => { t.focus(); t.setSelectionRange(2, 5, 'backward'); });
    await page.keyboard.press('Control+k');
    await candidateKeys('#search');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.locator('#raw').evaluate(t => [t === document.activeElement, t.selectionStart, t.selectionEnd, t.selectionDirection]),
      [true, 2, 5, 'backward']);
    // Enter before the debounce, followed by slow search and read replies in compact Code.
    await page.keyboard.press('Control+k');
    await page.evaluate(() => { testState.searchDelay = 140; testState.readDelay = 180; });
    await page.fill('#search', 'Books');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('#search:focus').count(), 'search retains focus during lookup');
    await page.waitForSelector('#raw:focus');
    assert.equal(await page.textContent('#title'), 'Books');
    await page.keyboard.type('New ');
    assert.match(await page.inputValue('#raw'), /New /);
    await page.keyboard.press('Control+k');
    await page.fill('#search', 'Redirect map');
    await page.keyboard.press('Enter');
    await page.fill('#search', 'No such note');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.create-row');
    assert.ok(await page.locator('#search:focus').count(), 'no match never focuses the previous note');
    await page.locator('.create-row').click();
    await page.waitForSelector('#raw:focus');
    assert.equal(await page.textContent('#title'), 'No such note');
    await page.locator('#title').focus();
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('#raw:focus').isVisible());

    assert.deepEqual(errors, []);
    console.log(`touches smoke: ok, screenshots in ${out}`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
