// Settings window: a sidebar of sections, the chosen section beside it.
// Run with Playwright installed: node scripts/settings-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'settings-smoke');
fs.mkdirSync(out, { recursive: true });
const url = pathToFileURL(path.join(__dirname, '..', 'ui', 'settings.html')).href;
const sample = { topics: [], icons: {}, files: { 'A.md': { ago: 1000, raw: 'Hello' } } };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 780, height: 600 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installMock, sample);
    const visible = () => page.evaluate(() => [...document.querySelectorAll('.settings-page')].filter(p => !p.hidden).map(p => p.id));
    const current = () => page.getAttribute('.settings-nav [aria-current="page"]', 'data-section');

    // First open shows the first section, and only one section at a time.
    await page.goto(url);
    assert.deepEqual(await visible(), ['folder-page']);
    assert.equal(await current(), 'folder');

    // Clicking a section shows it.
    await page.click('.settings-nav [data-section="shortcuts"]');
    assert.deepEqual(await visible(), ['shortcuts-page']);
    assert.equal(await current(), 'shortcuts');
    assert.ok(await page.isVisible('text=Search every note'));

    // Arrow keys move between sections.
    await page.keyboard.press('ArrowDown');
    assert.equal(await current(), 'agents');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await current(), 'appearance');

    // Reopening Settings returns to the last section.
    await page.reload();
    assert.equal(await current(), 'appearance');

    // The menus open Settings at a section; updates opens About.
    await page.goto('about:blank');
    await page.goto(url + '#updates');
    assert.equal(await current(), 'about');
    await page.goto('about:blank');
    await page.goto(url + '#agents');
    assert.equal(await current(), 'agents');
    assert.equal(await page.evaluate(() => document.querySelector('.settings-body').scrollTop), 0);
    await page.screenshot({ path: path.join(out, 'agents.png') });

    // General: the startup settings, off and on by default, each saved on change.
    await page.click('.settings-nav [data-section="general"]');
    assert.equal(await page.isChecked('#start-hidden'), false);
    assert.equal(await page.isChecked('#start-stickies'), true);
    await page.check('#start-hidden');
    await page.uncheck('#start-stickies');
    assert.deepEqual(await page.evaluate(() => testState.startup), { hidden: true, stickies: false });
    await page.screenshot({ path: path.join(out, 'general.png') });

    // Narrow windows keep icons, and the buttons keep their names.
    await page.setViewportSize({ width: 480, height: 600 });
    assert.equal(await page.isVisible('.settings-nav .label'), false);
    assert.equal(await page.getAttribute('.settings-nav [data-section="about"]', 'aria-label'), 'About');
    await page.screenshot({ path: path.join(out, 'narrow.png') });

    assert.deepEqual(errors, []);
    console.log(`settings smoke: ok, screenshots in ${out}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
