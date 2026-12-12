// Presenting Marp slide decks: the play button and menu items show only for decks, and the slide
// window renders, moves between slides, finds pictures beside the note and follows edits.
// Run with Playwright installed: node scripts/present-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'present-smoke');
fs.mkdirSync(out, { recursive: true });
const ui = f => pathToFileURL(path.join(__dirname, '..', 'ui', f)).href;

const DECK = `---
marp: true
theme: gaia
paginate: true
topics: [Talks]
---
<!-- _class: lead -->
# Quarterly plan

What we ship next

---

## Three goals

- Faster search
- Sticky stacks
- Slides from notes :rocket:

---

![bg right:40%](images/chart.png)

## Growth

Math too: $e^{i\\pi} + 1 = 0$
`;
const sample = { files: {
  'Talks/Quarterly plan.md': { ago: 60e3, raw: DECK },
  'Plain note.md': { ago: 120e3, raw: '---\ntopics: [Talks]\n---\nNot a deck.\n\n---\n\nStill not a deck.\n' },
}, topics: ['Talks'] };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });

    // ---- the main window ----
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock, sample);
    await page.goto(ui('index.html'));
    await page.waitForSelector('.row');
    const row = name => page.locator('.row', { hasText: name }).first();

    await row('Plain note').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Plain note');
    assert.ok(await page.locator('#present-note').isHidden(), 'no play button on an ordinary note');

    const mode = () => page.evaluate(() => document.querySelector('#note-menu [data-mode][aria-checked="true"]')?.dataset.mode);
    assert.equal(await mode(), 'rich', 'ordinary notes keep the usual style');
    await row('Quarterly plan').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Quarterly plan');
    assert.ok(await page.locator('#present-note').isVisible(), 'play button on a deck');
    // Decks open in Markdown style, with numbered dividers, settings as quiet text, and the title
    // heading still a heading.
    assert.equal(await mode(), 'markdown', 'decks open in Markdown style');
    assert.deepEqual(await page.locator('.cm-slide-break').evaluateAll(els => els.map(e => e.dataset.slide)), ['Slide 2', 'Slide 3']);
    assert.equal(await page.locator('#editor .opaque.comment').first().textContent(), '_class: lead');
    assert.equal(await page.locator('#editor .cm-h1', { hasText: 'Quarterly plan' }).count(), 1, 'the heading under a comment is not swallowed');
    assert.equal(await page.locator('#editor .opaque.raw').count(), 0);
    await page.waitForTimeout(400); // let the note fade in
    await page.screenshot({ path: path.join(out, '00-deck-editor.png') });
    // It sits just left of the star, and hovering it moves nothing.
    const play = await page.locator('#present-note').boundingBox();
    const star = await page.locator('#star-toggle').boundingBox();
    assert.ok(play.x < star.x && Math.abs(play.y - star.y) < 1, 'play button left of the star');
    await page.locator('#present-note').hover();
    assert.deepEqual(await page.locator('#star-toggle').boundingBox(), star, 'hover shifts nothing');
    await page.screenshot({ path: path.join(out, '00-header.png'), clip: { x: 900, y: 0, width: 300, height: 50 } });
    await page.click('#present-note');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'open_presentation'));
    // Picking a style on a deck sets it for decks only.
    await page.evaluate(() => document.querySelector('#note-menu [data-mode="rich"]').click());
    await page.waitForFunction(() => document.querySelector('#note-menu [data-mode="rich"]').getAttribute('aria-checked') === 'true');
    await row('Plain note').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Plain note');
    assert.equal(await mode(), 'rich');
    await page.evaluate(() => document.querySelector('#note-menu [data-mode="code"]').click());
    await row('Quarterly plan').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Quarterly plan');
    assert.equal(await mode(), 'rich', 'decks remember their own style');
    await page.evaluate(() => document.querySelector('#note-menu [data-mode="markdown"]').click());
    await row('Plain note').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Plain note');
    assert.equal(await mode(), 'code', 'and other notes theirs');
    await page.evaluate(() => document.querySelector('#note-menu [data-mode="rich"]').click());
    await row('Quarterly plan').click();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'Quarterly plan');
    assert.equal(await mode(), 'markdown');
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'open_presentation').map(c => c.a.path)), ['Talks/Quarterly plan.md']);

    // Right-click menu on rows.
    await row('Plain note').click({ button: 'right' });
    assert.ok(await page.locator('#row-menu [data-action="present"]').isHidden(), 'no Present slides for an ordinary note');
    await page.keyboard.press('Escape');
    await row('Quarterly plan').click({ button: 'right' });
    assert.ok(await page.locator('#row-menu [data-action="present"]').isVisible(), 'Present slides for a deck');
    await page.screenshot({ path: path.join(out, '01-row-menu.png') });
    await page.click('#row-menu [data-action="present"]');
    await page.waitForFunction(() => testState.calls.filter(c => c.cmd === 'open_presentation').length === 2);

    // All commands lists it for a deck.
    await page.evaluate(() => testState.menu('commands'));
    await page.waitForSelector('#commands:not([hidden])');
    await page.fill('#commands-input', 'present');
    assert.equal(await page.locator('#commands-list button').count(), 1);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => testState.calls.filter(c => c.cmd === 'open_presentation').length === 3);

    // Adding marp: true in the editor turns an ordinary note into a deck once it's saved.
    await page.evaluate(() => { testState.files['Plain note.md'].raw = '---\nmarp: true\n---\nNow a deck.\n'; testState.files['Plain note.md'].m = Date.now(); testState.fire('notes-changed', { paths: ['Plain note.md'] }); });
    await page.waitForTimeout(400); // changes are taken in together after a short pause
    await row('Plain note').click({ button: 'right' });
    assert.ok(await page.locator('#row-menu [data-action="present"]').isVisible(), 'a note that became a deck can be presented');
    await page.keyboard.press('Escape');

    // ---- the slide window ----
    const slides = await context.newPage();
    slides.on('pageerror', e => errors.push(String(e)));
    slides.on('console', m => { if (m.type() === 'error' && !/ERR_FILE_NOT_FOUND|net::/.test(m.text())) errors.push(m.text()); });
    await slides.addInitScript(installMock, sample);
    await slides.goto(ui('present.html') + '#' + encodeURIComponent('Talks/Quarterly plan.md'));
    await slides.waitForSelector('svg[data-marpit-svg].current');
    const count = () => slides.locator('#present-count').textContent();
    assert.equal(await slides.locator('svg[data-marpit-svg]').count(), 3);
    assert.equal(await count(), '1 / 3');
    assert.equal(await slides.title(), 'Quarterly plan — TinyNotes');
    // The slide fills the window's width or height, keeping 16:9.
    const box = await slides.locator('svg.current section').boundingBox();
    assert.ok(Math.abs(box.width / box.height - 16 / 9) < 0.02 && (Math.round(box.width) === 1200 || Math.round(box.height) === 760), `slide fits (${box.width}x${box.height})`);
    await slides.screenshot({ path: path.join(out, '02-title-slide.png') });
    await slides.keyboard.press('ArrowRight');
    assert.equal(await count(), '2 / 3');
    await slides.keyboard.press('Space');
    assert.equal(await count(), '3 / 3');
    await slides.keyboard.press('ArrowRight');
    assert.equal(await count(), '3 / 3', 'stops at the end');
    // The background picture beside the note is found through the app.
    await slides.waitForFunction(() => [...document.querySelectorAll('svg.current [style*="url("]')].some(el => el.getAttribute('style').includes('data:image')));
    assert.ok(await slides.locator('svg.current .katex').count() > 0, 'math renders');
    await slides.mouse.move(600, 400); await slides.mouse.move(610, 400);
    await slides.waitForTimeout(250);
    await slides.screenshot({ path: path.join(out, '03-background-and-controls.png') });
    await slides.click('#present-prev');
    assert.equal(await count(), '2 / 3');
    await slides.keyboard.press('Home');
    assert.equal(await count(), '1 / 3');
    await slides.mouse.click(300, 300);
    assert.equal(await count(), '2 / 3', 'a click moves on');

    // An edit elsewhere shows up on the same slide.
    await slides.evaluate(() => {
      const f = testState.files['Talks/Quarterly plan.md'];
      f.raw = f.raw.replace('## Three goals', '## Four goals').replace('- Sticky stacks', '- Sticky stacks\n- Fewer clicks');
      testState.fire('notes-changed', { paths: ['Talks/Quarterly plan.md'] });
    });
    await slides.waitForFunction(() => document.querySelector('svg.current')?.textContent.includes('Four goals'));
    assert.equal(await count(), '2 / 3');

    await slides.keyboard.press('Escape');
    assert.ok(await slides.evaluate(() => testState.calls.some(c => c.cmd === 'close_presentation')), 'Esc stops presenting');

    // A missing note says so instead of a blank screen.
    await slides.evaluate(() => testState.fire('present-note', 'Gone.md'));
    await slides.waitForSelector('#present-message:not([hidden])');

    assert.deepEqual(errors, []);
    console.log('present smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
