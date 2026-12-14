// Windows and Linux title bar: the header is the title bar, with a menu button and window buttons.
// Run with Playwright installed: node scripts/titlebar-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'titlebar-smoke');
fs.mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }));
    await page.addInitScript(installMock);
    await page.addInitScript(() => {
      const calls = window.winCalls = [];
      let max = false;
      window.__TAURI__.window = { getCurrentWindow: () => ({
        minimize: async () => calls.push('minimize'),
        toggleMaximize: async () => { calls.push('toggleMaximize'); max = !max; },
        close: async () => calls.push('close'),
        isMaximized: async () => max,
        onResized: async () => () => {},
      }) };
    });
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);
    await page.waitForSelector('.row');
    assert.ok(await page.evaluate(() => document.body.classList.contains('own-titlebar')), 'own title bar on Windows');
    assert.ok(await page.locator('#app-menu').isVisible());
    // The app icon shows until hovered, then the menu lines.
    await page.mouse.move(600, 300);
    assert.ok(await page.locator('#app-menu img').isVisible() && !(await page.locator('#app-menu svg').isVisible()));
    await page.locator('#app-menu').hover();
    assert.ok(!(await page.locator('#app-menu img').isVisible()) && await page.locator('#app-menu svg').isVisible());
    await page.screenshot({ path: path.join(out, '00-menu-hover.png'), clip: { x: 0, y: 0, width: 300, height: 44 } });
    assert.ok(await page.locator('#win-controls').isVisible());
    const tooltips = p => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('button[title], [role="button"][title]')]
      .map(b => [b.id || b.dataset.cmd, b.title])));
    const expectedTips = (mod, shift) => ({
      'new-sticky': `New note (${mod}N)`, 'new-note': `New note (${mod}N)`,
      'search-toggle': `Search notes (${mod}K)`, 'panes-toggle': `Hide sidebar (${mod}\\)`,
      'size-down': `Smaller (${mod}−)`, 'size-up': `Bigger (${mod}=)`, 'add-topic': `New topic (${mod}${shift}N)`,
      bold: `Bold (${mod}B)`, italic: `Italic (${mod}I)`, code: `Inline code (${mod}E)`,
      strike: `Strikethrough (${mod}${shift}X)`, link: `Link (${mod}K)`,
    });
    assert.deepEqual(await tooltips(page), expectedTips('Ctrl+', 'Shift+'));
    const mac = await context.newPage();
    await mac.addInitScript(installMock);
    await mac.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
    await mac.goto(page.url());
    await mac.waitForSelector('.row');
    assert.deepEqual(await tooltips(mac), expectedTips('⌘', '⇧'));
    await mac.close();
    // The header sits at the very top and is 44px, the same as on a Mac.
    const head = await page.locator('header').boundingBox();
    assert.equal(head.y, 0); assert.equal(head.height, 44);
    // Window buttons at the right edge.
    const close = await page.locator('#win-close').boundingBox();
    assert.equal(Math.round(close.x + close.width), 1200);
    await page.click('#win-min'); await page.click('#win-max'); await page.click('#win-close');
    assert.deepEqual(await page.evaluate(() => winCalls), ['minimize', 'toggleMaximize', 'close']);
    // The menu button opens the menu under the button.
    await page.click('#app-menu');
    const menus = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'show_app_menu').map(c => c.a));
    assert.equal(menus.length, 1);
    assert.ok(menus[0].y >= 30 && menus[0].x < 40, 'menu opens under the button');
    // Shortcuts the menu shows still work without a menu bar.
    await page.keyboard.press('Control+Shift+S');
    await page.waitForFunction(() => document.body.classList.contains('no-sidebar'));
    await page.waitForTimeout(300); // a repeat within 250ms counts as the same key
    await page.keyboard.press('Control+Shift+S');
    await page.waitForFunction(() => !document.body.classList.contains('no-sidebar'));
    // No scrollbar runs up beside the window buttons: every scrolling pane starts under the title bar.
    const panes = await page.evaluate(() => [...document.querySelectorAll('body *')]
      .filter(el => { const cs = getComputedStyle(el); return /(auto|scroll)/.test(cs.overflowY) && el.offsetParent; })
      .map(el => ({ id: el.id || el.className, top: el.getBoundingClientRect().top })));
    assert.ok(panes.length >= 2, 'found scrolling panes');
    for (const p of panes) assert.ok(p.top >= 44, `${p.id} scrolls under the title bar (top ${p.top})`);
    await page.screenshot({ path: path.join(out, '01-windows.png'), clip: { x: 0, y: 0, width: 1200, height: 200 } });
    // A narrow window keeps the buttons at the right.
    await page.setViewportSize({ width: 520, height: 700 });
    await page.waitForFunction(() => document.body.classList.contains('compact'));
    const narrow = await page.locator('#win-close').boundingBox();
    assert.equal(Math.round(narrow.x + narrow.width), 520);
    await page.screenshot({ path: path.join(out, '02-narrow.png') });
    assert.deepEqual(errors, []);
    console.log('titlebar smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
