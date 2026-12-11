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

    // [[ opens a list of notes; Enter links the highlighted one.
    await page.locator('.cm-line', { hasText: 'Everything we decided' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' See [[Redi');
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

    assert.deepEqual(errors, []);
    console.log(`touches smoke: ok, screenshots in ${out}`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
