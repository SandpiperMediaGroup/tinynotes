// Sidebar/list toggling, column resizing and narrow layouts. Run: node scripts/panes-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

(async () => {
  const out = path.resolve(__dirname, '../artifacts/panes-smoke');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    // Panes glide when they show or hide (ui/motion.js); measure without it. motion-smoke checks the glide.
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
    await ctx.addInitScript(installMock);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);
    await page.waitForSelector('.row');
    const visible = sel => page.locator(sel).isVisible();
    const headingWidth = () => page.locator('#heading').evaluate(el => el.getBoundingClientRect().width);

    // Fixed views are named as in the app; hovering one keeps its count.
    assert.equal(await page.textContent('#heading'), 'All Notes');
    await page.locator('#primary-nav .nav-row').first().hover();
    assert.equal(await page.locator('#primary-nav .nav-row .n').first().isVisible(), true, 'count stays on hover');
    // Right-clicking a note offers Finder and file actions.
    await page.locator('.row').first().click({ button: 'right' });
    assert.equal(await page.locator('#row-menu [data-action="reveal"]').textContent(), 'Show in Finder');
    await page.click('#row-menu [data-action="copy-path"]');
    await page.waitForFunction(() => (window.testClipboard || '').startsWith('/Users/you/Notes/'));

    // Three columns -> no sidebar -> just the note -> back.
    assert.equal(await visible('#sidebar'), true);
    await page.click('#panes-toggle');
    assert.equal(await visible('#sidebar'), false);
    assert.equal(await visible('#list-pane'), true);
    await page.click('#panes-toggle');
    assert.equal(await visible('#list-pane'), false);
    await page.screenshot({ path: path.join(out, '01-note-only.png') });
    await page.keyboard.press('Meta+Backslash');
    assert.equal(await visible('#sidebar'), true);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('panes'))), 3);

    // Dragging the sidebar edge resizes it and remembers the width.
    const edge = await page.locator('#sidebar').boundingBox();
    await page.mouse.move(edge.x + edge.width, 300);
    await page.mouse.down(); await page.mouse.move(edge.x + 300, 300, { steps: 5 }); await page.mouse.up();
    assert.equal(Math.round((await page.locator('#sidebar').boundingBox()).width), 300);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('sidebarWidth'))), 300);
    const listEdge = await page.locator('#list-pane').boundingBox();
    await page.mouse.move(listEdge.x + listEdge.width, 300);
    await page.mouse.down(); await page.mouse.move(listEdge.x + 280, 300, { steps: 5 }); await page.mouse.up();
    assert.equal(Math.round((await page.locator('#list-pane').boundingBox()).width), 280);
    await page.dblclick('#sidebar-resizer', { force: true }).catch(() => {});
    await page.evaluate(() => { localStorage.removeItem('sidebarWidth'); localStorage.removeItem('listWidth'); });
    await page.reload(); await page.waitForSelector('.row');
    await page.screenshot({ path: path.join(out, '02-three.png') });

    // Medium: the sidebar steps aside; the header button opens it over the list.
    await page.setViewportSize({ width: 760, height: 600 });
    await page.waitForSelector('#sidebar', { state: 'hidden' });
    assert.ok(await headingWidth() > 30, 'view title keeps room');
    await page.click('#panes-toggle');
    await page.waitForSelector('body.sidebar-drawer #sidebar [data-topic="Projects"]');
    await page.screenshot({ path: path.join(out, '03-medium-drawer.png') });
    await page.click('#sidebar [data-topic="Projects"]');
    assert.equal(await page.locator('#heading').textContent(), 'Projects');
    await page.waitForSelector('#sidebar', { state: 'hidden' });
    // ⌘1 goes back to All Notes from anywhere.
    const primary = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta' : 'Control';
    await page.keyboard.press(`${primary}+1`);
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'All Notes', null, { timeout: 3000 });
    await page.click('#panes-toggle');
    await page.waitForSelector('body.sidebar-drawer');
    await page.mouse.click(700, 300);
    await page.waitForSelector('#sidebar', { state: 'hidden' });

    // A narrow list moves the time under the title, as in TinyTasks.
    await page.setViewportSize({ width: 1000, height: 600 });
    await page.evaluate(() => { localStorage.setItem('listWidth', JSON.stringify(260)); });
    await page.reload(); await page.waitForSelector('.row');
    if (await page.evaluate(() => document.querySelector('#list-pane').getBoundingClientRect().width) <= 300) {
      assert.equal(await page.locator('.row-time').first().isVisible(), false);
      assert.equal(await page.locator('.row .time-sub').first().isVisible(), true);
    }
    await page.evaluate(() => localStorage.removeItem('listWidth'));
    await page.reload(); await page.waitForSelector('.row');

    // Narrow: the list or the note, one at a time.
    await page.setViewportSize({ width: 480, height: 600 });
    await page.waitForFunction(() => document.body.classList.contains('compact'));
    await page.click('#panes-toggle');
    await page.locator('.row').first().click();
    await page.waitForSelector('#list-pane', { state: 'hidden' });
    assert.equal(await visible('#note-pane'), true);
    await page.screenshot({ path: path.join(out, '04-narrow-note.png') });
    await page.click('#panes-toggle');
    assert.equal(await visible('#list-pane'), true);
    assert.equal(await visible('#note-pane'), false);
    assert.ok(await headingWidth() > 30, 'view title keeps room when narrow');
    await page.screenshot({ path: path.join(out, '05-narrow-list.png') });

    // The scrollbar floats over the list: it takes no room and shows only while scrolling.
    await page.setViewportSize({ width: 480, height: 260 });
    const thumb = page.locator('.overlay-scrollbar.y.visible');
    assert.equal(await page.$eval('#list', el => el.offsetWidth - el.clientWidth), 0, 'native scrollbar takes no room');
    assert.equal(await thumb.count(), 0, 'scrollbar hidden when idle');
    await page.$eval('#list', el => { el.scrollTop += 40; });
    await thumb.waitFor();
    await thumb.waitFor({ state: 'detached', timeout: 3000 });
    assert.deepEqual(errors, []);
    console.log('panes smoke: ok, screenshots in', out);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
