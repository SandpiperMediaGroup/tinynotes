// The "Star on GitHub" card: when the main window asks for it, what each button does, and that it
// stays out of sticky notes and never takes the focus.
// The native side decides when it's due (cargo test starcard); here that answer is mocked.
// Run with Playwright installed: node scripts/star-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'star-smoke');
fs.mkdirSync(out, { recursive: true });
const url = q => pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + q;

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  // Opens the window with a fake clock, so the card's waits pass at once.
  const open = async ({ query = '', due = true, linkFails = false, width = 1120, height = 700, setup } = {}) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    page.on('pageerror', e => errors.push(String(e)));
    await page.clock.install();
    await page.addInitScript(installMock);
    await page.addInitScript(({ due, linkFails }) => {
      window.starCalls = [];
      const core = window.__TAURI__.core, original = core.invoke;
      core.invoke = async (cmd, args) => {
        if (cmd === 'star_card_due') { starCalls.push('due'); return due; }
        if (cmd === 'star_card_close') { starCalls.push('close'); return null; }
        if (cmd === 'open_about_link') { starCalls.push('open:' + args.destination); if (linkFails) throw 'No browser'; return null; }
        return original(cmd, args);
      };
    }, { due, linkFails });
    if (setup) await page.addInitScript(setup);
    await page.goto(url(query));
    await page.waitForFunction(() => window.starCard);
    return page;
  };
  const calls = page => page.evaluate(() => starCalls);
  const wait = (page, seconds) => page.clock.runFor(seconds * 1000);
  try {
    let page = await open();
    const card = page.locator('#star-card');
    await wait(page, 15);
    assert.equal(await card.count(), 0, 'not the moment the app opens');
    const focused = await page.evaluate(() => { document.activeElement?.blur(); return document.activeElement.tagName; });
    await wait(page, 10);
    await card.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.tagName), focused, 'it never takes the focus');
    assert.match(await card.innerText(), /Enjoying TinyNotes\?[\s\S]*Star on GitHub[\s\S]*Later/);
    await wait(page, 1);
    const box = await card.boundingBox();
    assert.ok(box.x + box.width === 1102 && box.y + box.height <= 682, 'in the bottom-right corner');
    const status = await page.locator('#note-status').boundingBox();
    if (status) assert.ok(box.y + box.height <= status.y, 'the word count stays readable');
    await page.waitForTimeout(300); // the fade runs in real time
    await page.screenshot({ path: path.join(out, '01-card.png') });
    await page.locator('.star-later').click();
    await wait(page, 1);
    assert.equal(await card.count(), 0);
    assert.deepEqual(await calls(page), ['due'], 'Later says nothing: the native side already saved the showing');
    await page.close();

    page = await open();
    await wait(page, 25);
    await page.locator('.star-close').click();
    await wait(page, 1);
    assert.equal(await page.locator('#star-card').count(), 0);
    assert.deepEqual(await calls(page), ['due', 'close']);
    await page.close();

    page = await open();
    await wait(page, 25);
    await page.locator('.star-go').click();
    await wait(page, 1);
    assert.equal(await page.locator('#star-card').count(), 0);
    assert.deepEqual(await calls(page), ['due', 'open:source', 'close']);
    await page.close();

    // The browser didn't open: say so and keep the card, so it can be tried again.
    page = await open({ linkFails: true });
    await wait(page, 25);
    await page.locator('.star-go').click();
    await wait(page, 1);
    assert.match(await page.locator('#notice').innerText(), /Couldn't open the link/);
    assert.equal(await page.locator('#star-card').count(), 1);
    assert.deepEqual(await calls(page), ['due', 'open:source']);
    await page.close();

    // Not due: ask again only an hour later.
    page = await open({ due: false });
    await wait(page, 50 * 60);
    assert.deepEqual(await calls(page), ['due']);
    await wait(page, 12 * 60);
    assert.deepEqual(await calls(page), ['due', 'due']);
    assert.equal(await page.locator('#star-card').count(), 0);
    await page.close();

    // A window behind other apps doesn't use up a showing.
    page = await open({ setup: () => { document.hasFocus = () => false; } });
    await wait(page, 5 * 60);
    assert.deepEqual(await calls(page), []);
    await page.close();

    page = await open({ query: '?note=' + encodeURIComponent('Reading/Books.md') + '', width: 340, height: 360 });
    await wait(page, 5 * 60);
    assert.deepEqual(await calls(page), [], 'never in a sticky note');
    await page.close();

    page = await open({ width: 300, height: 320 });
    await wait(page, 25);
    const small = await page.locator('#star-card').boundingBox();
    assert.ok(small.x >= 0 && small.y >= 0 && small.x + small.width <= 300, 'fits a small window');
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.star-actions button')].every(b => b.scrollWidth <= b.clientWidth)), 'the buttons are not cut off');
    await page.waitForTimeout(300); // the fade runs in real time
    await page.screenshot({ path: path.join(out, '02-small.png') });
    await page.close();

    assert.deepEqual(errors, []);
    console.log('PASS: star card timing, buttons, failed link, sticky notes, small window.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
