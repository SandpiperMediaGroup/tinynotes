// Sticky note stacks: title strips for the notes behind, bringing one forward, unstacking,
// copying the stack, and dragging by the strip. Native window moves and drops aren't covered.
// Run with Playwright installed: node scripts/stack-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'stack-smoke');
fs.mkdirSync(out, { recursive: true });
const NOTE = 'Projects/Website refresh/Launch day notes.md';
const MAP = 'Projects/Website refresh/Redirect map.md';
const BOOKS = 'Reading/Books.md';

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 340, height: 420 }, deviceScaleFactor: 2 });
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.addInitScript(([f, b]) => { window.__stack = { front: f, behind: b }; }, [NOTE, [BOOKS, MAP]]);
    await page.addInitScript(() => { const t = setInterval(() => { if (window.testState) { testState.stack = window.__stack; clearInterval(t); } }, 0); });
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?note=' + encodeURIComponent(NOTE));
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    await page.waitForFunction(() => document.querySelectorAll('.stack-tab').length === 2);

    // Notes behind show as title strips, furthest first, above the front note.
    assert.deepEqual(await page.locator('.stack-tab').allTextContents(), ['Books', 'Redirect map']);
    assert.equal(await page.locator('#handle-title').textContent(), 'Launch day notes');
    assert.ok(await page.locator('#handle-title').isVisible(), 'the front note shows its title in its strip');
    assert.equal(await page.locator('#note-handle[title], .stack-tab[title], #note-handle button[title]:not(#new-sticky)').count(), 0);
    const fit = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').pop()?.a);
    assert.deepEqual(fit, { collapsed: false, height: 420, min: 240 }, 'a restored stack keeps its size and gets a taller minimum');
    const [tabBox, handleBox] = [await page.locator('.stack-tab').last().boundingBox(), await page.locator('#note-handle').boundingBox()];
    assert.ok(tabBox.y + tabBox.height <= handleBox.y + 9, 'strips sit above the note');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.stack-tab')).borderTopLeftRadius), '0px', 'strips are square');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#note-handle')).borderTopLeftRadius), '0px', 'the front strip is square');
    await page.mouse.move(170, 400);
    await page.screenshot({ path: path.join(out, '01-stack.png') });

    // Resting on a title fades in that note's text; leaving fades it out.
    await page.locator('.stack-tab', { hasText: 'Redirect map' }).hover();
    await page.waitForFunction(() => document.querySelector('#stack-preview').classList.contains('show'));
    assert.equal(await page.locator('#stack-preview h2').textContent(), 'Redirect map');
    assert.match(await page.locator('#stack-preview .preview-body').innerHTML(), /<code[^>]*>\/blog\/\*<\/code>/);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, '03-preview.png') });
    await page.mouse.move(170, 300);
    await page.waitForFunction(() => document.querySelector('#stack-preview').hidden);

    // Double-click the bottom-right corner: the default size, plus room for the strips.
    await page.locator('#size-reset').dblclick();
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').pop().a), { collapsed: false, height: 420, min: 240, width: 340 });
    // Any corner does it, the top ones too (not rolling the note up).
    await page.evaluate(() => { testState.calls.length = 0; });
    await page.mouse.dblclick(3, 3);
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').map(c => c.a)), [{ collapsed: false, height: 420, min: 240, width: 340 }], 'the top-left corner resets the size');
    await page.mouse.dblclick(3, 417);
    assert.equal(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').length), 2, 'the bottom-left corner too');
    // On Windows the app passes on a double-click on the corner's resize border, for this note only.
    await page.evaluate(() => { testState.calls.length = 0; testState.fire('size-reset', 'some-other-note'); testState.fire('size-reset', myLabel); });
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').map(c => c.a)), [{ collapsed: false, height: 420, min: 240, width: 340 }]);

    // Click a strip: that note comes forward, the old front goes nearest behind.
    await page.locator('.stack-tab', { hasText: 'Books' }).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Books');
    assert.ok(await page.evaluate(() => document.querySelector('#note').classList.contains('stack-swap')), 'switching animates');
    assert.deepEqual(await page.locator('.stack-tab').allTextContents(), ['Redirect map', 'Launch day notes']);
    assert.equal(await page.locator('#handle-title').textContent(), 'Books', 'the front strip follows the new front note');

    // Rolled up: the strips stay, the window is the strip plus one per note behind.
    await page.locator('#note-handle').dblclick({ position: { x: 120, y: 10 } });
    const rolled = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').pop().a);
    assert.equal(rolled.collapsed, true);
    assert.equal(rolled.height, 28 + 60);
    assert.ok(await page.locator('.stack-tab').first().isVisible());
    await page.setViewportSize({ width: 340, height: 88 });
    await page.screenshot({ path: path.join(out, '02-rolled.png') });
    await page.setViewportSize({ width: 340, height: 480 });
    await page.locator('#note-handle').dblclick({ position: { x: 120, y: 10 } });

    // Right-click: Copy stack copies every note, top to bottom.
    await page.locator('#note-handle').click({ button: 'right', position: { x: 120, y: 10 } });
    assert.ok(await page.locator('#stack-menu').isVisible());
    const onTop = await page.evaluate(() => { const r = document.querySelector('#stack-menu button').getBoundingClientRect(); return document.elementFromPoint(r.left + 10, r.top + r.height / 2)?.closest('#stack-menu') != null; });
    assert.ok(onTop, 'the stack menu opens above the strip');
    await page.locator('#stack-menu [data-action="copy-stack"]').click();
    await page.waitForFunction(() => window.testState.rich);
    const html = await page.evaluate(() => testState.rich.html);
    assert.ok(html.indexOf('<h1>Redirect map</h1>') < html.indexOf('<h1>Launch day notes</h1>') && html.indexOf('<h1>Launch day notes</h1>') < html.indexOf('<h1>Books</h1>'));

    // Dragging any strip moves the whole stack and doesn't bring that note forward.
    await page.evaluate(() => { testState.calls.length = 0; });
    const strip = await page.locator('.stack-tab', { hasText: 'Redirect map' }).boundingBox();
    await page.mouse.move(strip.x + 60, strip.y + 10);
    await page.mouse.down();
    await page.mouse.move(strip.x + 120, strip.y + 60, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'drag_end'));
    assert.equal(await page.evaluate(() => testState.calls.find(c => c.cmd.startsWith('drag_')).cmd), 'drag_start');
    assert.equal(await page.locator('#title').textContent(), 'Books', 'dragging a strip leaves the front note in front');
    assert.ok(!(await page.evaluate(() => testState.calls.some(c => c.cmd === 'stack_front'))));

    // Right-click a strip, Unstack: only that note leaves the stack.
    await page.locator('.stack-tab', { hasText: 'Redirect map' }).click({ button: 'right' });
    await page.locator('#stack-menu [data-action="unstack"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.stack-tab').length === 1);
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'unstack').map(c => c.a.path)), [MAP]);
    assert.deepEqual(await page.locator('.stack-tab').allTextContents(), ['Launch day notes']);

    // Unstack all: each note behind leaves the stack and the window shrinks back.
    await page.locator('#note-handle').click({ button: 'right', position: { x: 120, y: 10 } });
    await page.locator('#stack-menu [data-action="unstack-all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.stack-tab').length === 0);
    const calls = await page.evaluate(() => testState.calls.filter(c => c.cmd === 'unstack').map(c => c.a.path));
    assert.deepEqual(calls, [MAP, NOTE], 'Unstack, then Unstack all');
    assert.ok(await page.locator('#stack-tabs').isHidden());

    // Dragging the strip moves the window through the app (so a drop can stack).
    await page.mouse.move(120, 10);
    await page.mouse.down();
    await page.mouse.move(160, 40, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'drag_end'));
    const drag = await page.evaluate(() => testState.calls.filter(c => c.cmd.startsWith('drag_')).map(c => c.cmd));
    assert.equal(drag[0], 'drag_start');
    assert.ok(drag.includes('drag_to'));

    // Another note dragged over this one: an outline.
    await page.evaluate(() => testState.fire('stack-hover', ''));
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('stack-target'))));

    // A sticky note with no topics leaves no empty row under its title.
    const plain = await browser.newPage({ viewport: { width: 340, height: 360 } });
    plain.on('pageerror', e => errors.push(String(e)));
    await plain.addInitScript(installMock, { files: { 'Inbox.md': { ago: 0, raw: 'Call Jo about the launch.\n' } } });
    await plain.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?note=' + encodeURIComponent('Inbox.md'));
    await plain.waitForFunction(() => document.querySelector('#title').textContent === 'Inbox');
    assert.equal(await plain.locator('.note-meta').isVisible(), false, 'no topic row without topics');
    assert.equal(await page.locator('.note-meta').isVisible(), true, 'the topic row shows when there are topics');

    assert.deepEqual(errors, []);
    console.log('stack smoke passed');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
