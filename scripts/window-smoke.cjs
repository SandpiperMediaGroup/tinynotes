// Smoke test for moving around the main window: clicks right after typing, keyboard focus, menus,
// scrolling and times. Run with Playwright installed: node scripts/window-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const long = 'A line of text to scroll past.\n\n'.repeat(80);
const files = { 'Links.md': { ago: 5 * 60e3, raw: 'First.\n' }, 'Long.md': { ago: 6 * 60e3, raw: long }, 'Long too.md': { ago: 7 * 60e3, raw: long } };
for (let i = 1; i < 30; i++) files[`Note ${i}.md`] = { ago: (i + 10) * 60e3, raw: `---\ntopics: [${i % 2 ? 'Work' : 'Home'}]\n---\nText ${i}\n` };
const topics = Array.from({ length: 28 }, (_, i) => `Topic ${String(i).padStart(2, '0')}`);

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  const open = async clock => {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 760 } })).newPage();
    page.on('pageerror', e => errors.push(String(e.stack)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    if (clock) await page.clock.install({ time: new Date(2026, 5, 10, 12, 0) });
    await page.addInitScript(installMock, { files, topics });
    // As in the app: every save is announced to the windows, which then read the list again.
    await page.addInitScript(() => { window.__saved = p => setTimeout(() => testState.fire('notes-changed', { paths: [p] }), 5); });
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?engine=codemirror');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Links');
    return page;
  };
  try {
    let page = await open(true);
    const times = () => page.locator('.row-time').allTextContents().then(t => t.slice(0, 2));
    assert.deepEqual(await times(), ['5m', '6m']);
    await page.clock.runFor(10 * 60e3);
    assert.deepEqual(await times(), ['15m', '16m'], 'times move on while the window stays open');
    await page.clock.runFor(13 * 3600e3);
    assert.equal(await page.locator('.group-label').first().textContent(), 'Yesterday', 'groups move on at midnight');
    await page.close();

    page = await open();
    const row = name => page.locator(`.row[data-path="${name}.md"]`).first();
    const title = () => page.locator('#title').textContent();
    const at = name => page.waitForFunction(n => document.querySelector('#title').textContent === n, name, { timeout: 3000 });
    const announce = async () => { await page.evaluate(() => testState.fire('notes-changed', { paths: ['Note 20.md'] })); await page.waitForTimeout(400); };
    /** A real click: the button stays down for a moment. */
    const press = async (target, ms) => {
      await target.scrollIntoViewIfNeeded();
      const b = await target.boundingBox();
      await page.mouse.move(b.x + 60, b.y + b.height / 2);
      await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up();
    };

    await row('Long').click();
    await at('Long');

    // Another note opens at its top.
    await page.evaluate(() => { document.querySelector('#note-pane').scrollTop = 700; });
    await row('Long too').click();
    await at('Long too');
    assert.equal(await page.evaluate(() => document.querySelector('#note-pane').scrollTop), 0);

    // Clicking away right after typing: the save redraws the list, and the click still counts.
    for (const [where, ms] of [['#title', 90], ['#title', 250], ['.cm-line', 90], ['.cm-line', 250]]) {
      await row('Note 1').click();
      await page.waitForFunction(() => /^Note 1$|^Note 1x/.test(document.querySelector('#title').textContent));
      await page.locator(where).first().click();
      await page.keyboard.type('x');
      await press(row('Note 5'), ms);
      await at('Note 5').catch(() => assert.fail(`a ${ms} ms click after typing in ${where} opens the note`));
      await page.waitForTimeout(300);
      await page.evaluate(async () => { for (const p of Object.keys(testState.files)) if (/Note 1.*x|x.*Note 1$/.test(p)) { testState.files['Note 1.md'] = testState.files[p]; delete testState.files[p]; } await refresh(); });
    }

    // Lists keep the keyboard focus when notes change, and arrow keys carry on from there.
    await row('Note 7').click();
    await row('Note 7').focus();
    await announce();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.path), 'Note 7.md');

    // A topic name being typed isn't cut short by a change elsewhere.
    await page.evaluate(() => inlineTopicInput({ rename: 'Home' }));
    await page.keyboard.press('End');
    await page.keyboard.type(' an');
    await announce();
    await page.keyboard.type('d garden');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'rename_topic').map(c => c.a.newName)), ['Home and garden']);
    await page.waitForFunction(() => !document.querySelector('.rename-input'));

    // Menus: another button closes an open one, and arrow keys don't move the list behind one.
    await page.click('#note-actions');
    await page.click('#star-toggle');
    assert.equal(await page.locator('#note-menu').isVisible(), false);
    const before = await title();
    await row(before).click({ button: 'right' });
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    assert.equal(await title(), before);
    await page.keyboard.press('Escape');

    // A right-click whose release never reaches the page (WebKit) doesn't hold the lists still.
    await page.evaluate(() => { const r = document.querySelector('.row'); for (const [t, b] of [['pointerdown', 2], ['pointerdown', 0], ['contextmenu', 0]]) r.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, button: b })); });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => pressed === null);

    // The picked topic stays in view.
    await page.click('#add-chip');
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
    assert.ok(await page.evaluate(() => {
      const a = document.querySelector('#picker-list [aria-selected="true"]').getBoundingClientRect(), b = document.querySelector('#picker').getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom;
    }));
    await page.keyboard.press('Escape');

    // After a command the caret is back in the note.
    await page.locator('.cm-line').first().click();
    await page.evaluate(() => runMenu('commands'));
    await page.keyboard.type('order by title');
    await page.keyboard.press('Enter');
    assert.ok(await page.evaluate(() => document.querySelector('#editor').contains(document.activeElement)));

    // An empty topic says so at the top of the list.
    await page.locator('.topic-row[data-topic="Topic 00"]').click();
    assert.ok((await page.locator('#empty').boundingBox()).y < 200);

    assert.deepEqual(errors, []);
    console.log('window smoke: ok');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e.message); process.exit(1); });
