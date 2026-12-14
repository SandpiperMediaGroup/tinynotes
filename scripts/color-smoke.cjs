// Sticky note colors: the row of colors in a sticky note's ⋯, and under Style in the note menu and
// the list's right-click menu. The color is the note's `color` property; the main window looks the same.
// Run with Playwright installed: node scripts/color-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'color-smoke');
fs.mkdirSync(out, { recursive: true });
const NOTE = 'Projects/Website refresh/Launch day notes.md';
const MAP = 'Projects/Website refresh/Redirect map.md';
const BOOKS = 'Reading/Books.md';
const url = q => pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + q;
const raw = (page, p) => page.evaluate(p => testState.files[p].raw, p);

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    // A sticky note: ⋯ opens the colors; picking one colors the note and writes `color`.
    const page = await browser.newPage({ viewport: { width: 340, height: 360 }, deviceScaleFactor: 2 });
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.goto(url('?note=' + encodeURIComponent(NOTE)));
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    const themeBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.locator('#sticky-color').click();
    const swatches = page.locator('#sticky-menu .swatch');
    assert.equal(await swatches.count(), 7);
    assert.equal(await page.locator('#sticky-menu .swatch[aria-checked="true"]').getAttribute('aria-label'), 'Theme color');
    const menuBox = await page.locator('#sticky-menu').boundingBox();
    assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= 340, 'the colors fit on the note');
    await page.mouse.move(menuBox.x + 4 * 32 + 16, menuBox.y + 16);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, '01-sticky-menu.png') });
    await page.locator('#sticky-menu .swatch[data-color="purple"]').click();
    await page.waitForFunction(() => document.body.dataset.color === 'purple');
    assert.ok(/\ncolor: purple\n/.test(await raw(page, NOTE)), 'written as a color property');
    assert.ok((await raw(page, NOTE)).includes('Everything we decided for launch day.'), 'the text is kept');
    assert.ok(await page.locator('#sticky-menu').isHidden(), 'picking closes the menu');
    const purple = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(purple, themeBg);
    await page.screenshot({ path: path.join(out, '02-sticky-purple.png') });
    // Dark appearance uses the dark tone.
    await page.evaluate(() => { document.documentElement.dataset.scheme = 'dark'; });
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), purple);
    await page.evaluate(() => { document.documentElement.dataset.scheme = 'light'; });
    // The color changed somewhere else (the main window, an agent): the sticky follows.
    await page.evaluate(p => { testState.files[p].raw = testState.files[p].raw.replace('color: purple', 'color: blue'); testState.files[p].m = Date.now(); onLibraryChanged().then(applyStickyColor); }, NOTE); // what the notes-changed event runs
    await page.waitForFunction(() => document.body.dataset.color === 'blue');
    // Theme color takes the property off again.
    await page.locator('#sticky-color').click();
    assert.equal(await page.locator('#sticky-menu .swatch[aria-checked="true"]').getAttribute('data-color'), 'blue');
    await page.locator('#sticky-menu .swatch[data-color=""]').click();
    await page.waitForFunction(() => !document.body.dataset.color);
    assert.ok(!/color:/.test(await raw(page, NOTE)));
    await page.close();

    // A stack keeps each note's own color: its strip, and the front note's strip and chips.
    const stack = await browser.newPage({ viewport: { width: 340, height: 420 }, deviceScaleFactor: 2 });
    stack.on('pageerror', e => errors.push(String(e)));
    await stack.addInitScript(installMock);
    await stack.addInitScript(([f, b]) => { const t = setInterval(() => { if (window.testState) { testState.stack = { front: f, behind: b }; clearInterval(t); } }, 0); }, [NOTE, [BOOKS, MAP]]);
    await stack.addInitScript(([n, m]) => { const t = setInterval(() => { if (window.testState) { for (const [p, c] of [[n, 'purple'], [m, 'pink']]) testState.files[p].raw = testState.files[p].raw.replace(/^---\n/, `---\ncolor: ${c}\n`); clearInterval(t); } }, 0); }, [NOTE, MAP]);
    await stack.goto(url('?note=' + encodeURIComponent(NOTE)));
    await stack.waitForFunction(() => document.querySelectorAll('.stack-tab').length === 2 && document.body.dataset.color === 'purple');
    const look = await stack.evaluate(() => {
      const bg = el => getComputedStyle(el).backgroundColor;
      return { tabs: [...document.querySelectorAll('.stack-tab')].map(bg), handle: getComputedStyle(document.querySelector('#note-handle')).backgroundImage + bg(document.querySelector('#note-handle')), body: bg(document.body) };
    });
    assert.notEqual(look.tabs[0], look.tabs[1], 'Books (theme color) and Redirect map (pink) differ');
    assert.ok(look.handle.includes(look.body), "the front strip is the front note's color");
    await stack.screenshot({ path: path.join(out, '05-multicolor-stack.png') });
    await stack.close();

    // Main window: the color bar sits under Style in the note menu; the note itself looks the same.
    const main = await browser.newPage({ viewport: { width: 1120, height: 720 }, deviceScaleFactor: 2 });
    main.on('pageerror', e => errors.push(String(e)));
    await main.addInitScript(installMock);
    await main.goto(url(''));
    await main.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    await main.locator(`.row[data-path="${NOTE}"] .row-title`).click();
    await main.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    const before = await main.evaluate(() => getComputedStyle(document.querySelector('#note-pane') || document.body).backgroundColor);
    await main.locator('#note-actions').click();
    // The same color bar as on a sticky note, right under Style.
    assert.equal(await main.locator('#note-menu .menu-row[role="radiogroup"] + .color-row .swatch').count(), 7);
    await main.locator('#note-menu .swatch[data-color="green"]').hover();
    await main.waitForTimeout(250);
    await main.screenshot({ path: path.join(out, '03-note-menu.png') });
    await main.locator('#note-menu .swatch[data-color="green"]').click();
    await main.waitForFunction(p => testState.files[p].raw.includes('color: green'), NOTE);
    assert.ok(await main.locator('#note-menu').isHidden());
    assert.equal(await main.evaluate(() => document.body.dataset.color), undefined, 'the main window is not tinted');
    assert.equal(await main.evaluate(() => getComputedStyle(document.querySelector('#note-pane') || document.body).backgroundColor), before);
    await main.locator('#note-actions').click();
    assert.equal(await main.locator('#note-menu .swatch[aria-checked="true"]').getAttribute('data-color'), 'green');
    await main.keyboard.press('Escape');

    // The list's right-click menu stays short: no colors there.
    await main.locator(`.row[data-path="${MAP}"] .row-title`).click({ button: 'right' });
    assert.equal(await main.locator('#row-menu .swatch').count(), 0);

    assert.deepEqual(errors, []);
    console.log('color smoke passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
