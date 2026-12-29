// Motion (ui/motion.js): rows glide and fade in, views fade, panes glide, themes fade, Settings
// sections rise in, and none of it happens with reduced motion. Run: node scripts/motion-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');
const ui = name => pathToFileURL(path.join(__dirname, '..', 'ui', name)).href;

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, reducedMotion: 'no-preference' });
    await context.addInitScript(installMock);
    await context.addInitScript(() => {
      const animate = Element.prototype.animate;
      window.__anims = [];
      Element.prototype.animate = function (frames, options) {
        window.__anims.push({ id: this.id, path: this.dataset?.path, frames: JSON.stringify(frames) });
        return animate.call(this, frames, options);
      };
    });
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    const anims = () => page.evaluate(() => window.__anims.splice(0));
    const settle = () => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity));
    await page.goto(ui('index.html'));
    await page.waitForSelector('.row'); await settle(); await anims();

    // Reversing the order: every note glides to its new place.
    await page.evaluate(() => setLayout({ orderDesc: !state.layout.orderDesc })); await settle();
    let seen = await anims();
    assert.ok(seen.filter(a => a.path && a.frames.includes('translateY')).length >= 2, 'notes glide when the order changes');

    // A new note fades in; the notes below it glide down.
    await page.click('#new-note');
    await page.waitForFunction(() => document.querySelector('#list .row[data-path^="Untitled"]')); await settle();
    seen = await anims();
    assert.ok(seen.some(a => a.path?.startsWith('Untitled') && a.frames.includes('opacity')), `a new note fades in: ${JSON.stringify(seen)}`);

    // A closed group shows how many notes it holds; an open one doesn't.
    {
      const head = page.locator('#list .group-head').first(), count = head.locator('.group-count');
      assert.equal(await count.isVisible(), false, 'an open group hides its count');
      await head.click(); await settle();
      assert.equal(await page.locator('#list .group-head').first().locator('.group-count').isVisible(), true, 'a closed group shows its count');
      await page.locator('#list .group-head').first().click(); await settle(); await anims();
    }
    // Another view fades in as a whole.
    await page.locator('#primary-nav .nav-row[data-view="starred"]').click(); await settle();
    seen = await anims();
    assert.ok(seen.some(a => a.id === 'list' && a.frames.includes('opacity')), 'a new view fades in');
    assert.ok(!seen.some(a => a.path && a.frames.includes('translateY')), 'rows of a new view do not glide in from the old one');

    // Hiding and showing the sidebar: the panes glide over and the sidebar slides in.
    await page.click('#panes-toggle'); await settle();
    seen = await anims();
    assert.ok(seen.some(a => a.id === 'list-pane' && a.frames.includes('translateX')), 'the notes list glides as the sidebar hides');
    assert.ok(seen.some(a => a.id === 'sidebar' && a.frames.includes('translateX')), 'the sidebar slides out');
    assert.equal(await page.evaluate(() => document.querySelector('#sidebar').getClientRects().length), 0, 'the sidebar is gone once it has slid out');
    await page.click('#panes-toggle'); await page.click('#panes-toggle'); await settle();
    seen = await anims();
    assert.ok(seen.some(a => a.id === 'sidebar' && a.frames.includes('translateX')), 'the sidebar slides in');
    // From just the note, the sidebar and list open as one sheet: partway through, the sidebar's edge
    // meets the list, and the title bar's sidebar color and list stretch end where they do below.
    {
      await page.click('#panes-toggle'); await page.click('#panes-toggle'); await settle();
      await page.click('#panes-toggle');
      const edges = await page.evaluate(() => {
        for (const a of document.getAnimations()) { a.pause(); a.currentTime = 100; }
        const r = s => document.querySelector(s).getBoundingClientRect();
        const ghost = [...document.querySelectorAll('header div')].find(d => d.style.zIndex === '-1');
        const out = { side: r('#sidebar').right, list: r('#list-pane').left, listRight: r('#list-pane').right, head: r('header .head-left').right, band: ghost?.getBoundingClientRect().right };
        for (const a of document.getAnimations()) a.finish();
        return out;
      });
      assert.ok(edges.list > 5, `caught mid-slide: ${JSON.stringify(edges)}`);
      assert.ok(Math.abs(edges.side - edges.list) < 1.5, `the sidebar's edge stays on the list's edge: ${JSON.stringify(edges)}`);
      assert.ok(Math.abs(edges.band - edges.side) < 1.5, `the title bar's sidebar color moves with the sidebar: ${JSON.stringify(edges)}`);
      assert.ok(Math.abs(edges.head - edges.listRight) < 1.5, `the title bar's list stretch ends where the list does: ${JSON.stringify(edges)}`);
      await settle(); await anims();
    }

    // Pressing a button: it shrinks a touch while the mouse is down.
    {
      const button = page.locator('#group'), box = await button.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.waitForTimeout(120);
      assert.equal(await button.evaluate(el => getComputedStyle(el).scale), '0.92', 'a pressed button shrinks');
      await page.mouse.up(); await page.keyboard.press('Escape'); await page.waitForTimeout(150);
      assert.equal(await button.evaluate(el => getComputedStyle(el).scale), 'none', 'and comes back when let go');
    }
    // Reduced motion: none of it.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#primary-nav .nav-row[data-view="recent"]').click();
    await page.evaluate(() => setLayout({ orderDesc: !state.layout.orderDesc }));
    assert.deepEqual(await anims(), [], 'no motion when the computer asks for reduced motion');

    // Scrolling a note until its title is out of sight fades the title into the header as one line.
    {
      const long = page.locator('#list .row').first();
      await long.click(); await page.waitForFunction(() => !document.querySelector('#note').hidden);
      await page.evaluate(() => { const pad = document.createElement('div'); pad.id = 'test-pad'; pad.style.height = '3000px'; document.querySelector('#note').append(pad); });
      const up = () => page.evaluate(() => document.body.classList.contains('note-title-up'));
      assert.equal(await up(), false, 'the header has no title while the note title shows');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 10; });
      await page.waitForTimeout(50);
      assert.equal(await up(), false, 'a title still partly in sight stays out of the header');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 600; });
      await page.waitForFunction(() => document.body.classList.contains('note-title-up'));
      const head = page.locator('#scroll-title');
      assert.equal(await head.textContent(), (await page.locator('#title').textContent()).trim() || 'Untitled', 'the header shows the note title');
      assert.equal(await head.evaluate(el => getComputedStyle(el).whiteSpace + ' ' + getComputedStyle(el).textOverflow), 'nowrap ellipsis', 'on one line, cut short with an ellipsis');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#scroll-title')).opacity === '1');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 0; });
      await page.waitForFunction(() => !document.body.classList.contains('note-title-up'));
      // With both columns hidden, the header's bar runs under the floating tools too: no island beside its line.
      const panesBefore = await page.evaluate(() => state.panes);
      while (await page.evaluate(() => !document.body.matches('.no-sidebar.no-list'))) await page.click('#panes-toggle');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 10; });
      await page.waitForFunction(() => document.body.classList.contains('note-scrolled'));
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.head-left')).boxShadow), 'none', 'no island behind the floating tools while the note scrolls');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.note-tools')).boxShadow), 'none', 'no island behind Star and ⋯ either');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 600; });
      await page.waitForFunction(() => document.body.classList.contains('note-title-up'));
      await page.waitForFunction(() => getComputedStyle(document.querySelector('header'), '::before').opacity === '1');
      const bar = await page.evaluate(() => {
        const h = document.querySelector('header'), b = getComputedStyle(h, '::before'), left = getComputedStyle(document.querySelector('.head-left'));
        return { line: b.borderBottomWidth, island: left.boxShadow, right: getComputedStyle(document.querySelector('.head-right'), '::before').display };
      });
      assert.deepEqual(bar, { line: '1px', island: 'none', right: 'none' }, 'one bar with one line runs under the floating tools');
      await page.locator('#note-pane').evaluate(el => { el.scrollTop = 0; });
      await page.waitForFunction(() => !document.body.classList.contains('note-title-up'));
      while (await page.evaluate(p => state.panes !== p, panesBefore)) await page.click('#panes-toggle');
      await settle();
      await page.evaluate(() => document.querySelector('#test-pad').remove());
    }

    // Settings: a new section rises in, and a new theme fades its colors in.
    const settings = await context.newPage(); settings.on('pageerror', e => errors.push(e.message));
    await settings.goto(ui('settings.html'));
    await settings.locator('.settings-nav [data-section="general"]').click();
    await settings.evaluate(() => window.__anims.splice(0));
    await settings.locator('.settings-nav [data-section="appearance"]').click();
    assert.ok((await settings.evaluate(() => window.__anims.splice(0))).some(a => a.id === 'appearance-page'), 'a Settings section rises in');
    await settings.locator('.theme-card:has(input[value="harbor"])').click();
    assert.equal(await settings.evaluate(() => document.documentElement.classList.contains('theme-fading')), true, 'a new theme fades in');
    assert.equal(await settings.evaluate(() => document.documentElement.dataset.theme), 'harbor', 'the theme changes right away');
    await settings.waitForFunction(() => !document.documentElement.classList.contains('theme-fading'));
    assert.deepEqual(errors, []);
    console.log('PASS: motion: notes glide when reordered, new notes fade in, views fade, panes glide, the sidebar slides, a scrolled note’s title fades into the header, Settings sections rise, themes fade, reduced motion turns it off.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
