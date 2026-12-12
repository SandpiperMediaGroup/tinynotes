// Copying notes as rich text (for OneNote, Word, mail) and the sticky note strip tools.
// Run with Playwright installed: node scripts/copy-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'copy-smoke');
fs.mkdirSync(out, { recursive: true });
const NOTE = 'Projects/Website refresh/Launch day notes.md';
const MAP = 'Projects/Website refresh/Redirect map.md';
const url = q => pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + q;

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.goto(url(''));
    await page.locator(`.row[data-path="${NOTE}"]`).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');

    // Copy note from the ⋯ menu: formatted HTML plus the Markdown.
    await page.locator('#note-actions').click();
    await page.locator('#copy-note').click();
    await page.waitForFunction(() => window.testState.rich);
    let { html, text } = await page.evaluate(() => testState.rich);
    assert.match(html, /^<h1>Launch day notes<\/h1>/);
    assert.match(html, /<h2>Order of events<\/h2>/);
    assert.match(html, /<li><s>☑ Freeze content edits<\/s><\/li>/);
    assert.match(html, /<li>☐ Merge the release branch<\/li>/);
    assert.match(html, /<table border="1"[^>]*>/);
    assert.match(html, /<th style="[^"]*font-weight:bold">Who<\/th>/);
    assert.match(html, /<blockquote style="[^"]*"><b>Rollback<\/b><br>Sam reverts the deploy\.<\/blockquote>/);
    assert.match(html, /The Redirect map is final\. #launch/, 'wikilinks and tags become plain text');
    for (const bad of ['class=', 'data-', 'contenteditable', '[[', '**', '- [']) assert.ok(!html.includes(bad), `no ${bad} in copied HTML`);
    assert.ok(text.startsWith('# Launch day notes\n\nEverything we decided'), 'the plain text is the Markdown, under the title');
    assert.ok(!/^---/.test(text) && !text.includes('agent: claude-code'), 'front matter stays out');
    assert.match(await page.locator('#notice').textContent(), /OneNote/);

    // A note whose first line repeats its title gets the title once.
    await page.evaluate(() => { testState.rich = null; });
    await page.locator(`.row[data-path="${MAP}"]`).click({ button: 'right' });
    await page.locator('#row-menu [data-action="copy-note"]').click();
    await page.waitForFunction(() => window.testState.rich);
    ({ html, text } = await page.evaluate(() => testState.rich));
    assert.equal((html.match(/Redirect map/g) || []).length, 1);
    assert.match(html, /<code style="font-family:[^"]+">\/blog\/\*<\/code>/);

    // Copying a selection in the editor: HTML and Markdown together.
    await page.locator(`.row[data-path="${NOTE}"]`).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    const sel = await page.evaluate(() => {
      const v = tinyEditor.view, doc = v.state.doc.toString();
      const from = doc.indexOf('## Order'), to = doc.indexOf('| Who');
      v.dispatch({ selection: { anchor: from, head: to } });
      const dt = new DataTransfer();
      v.contentDOM.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
    });
    assert.match(sel.html, /^<h2>Order of events<\/h2><ul><li><s>☑ Freeze content edits<\/s><\/li>/);
    assert.ok(sel.text.startsWith('## Order of events\n\n- [x] Freeze'));
    // Copy All Sticky Notes: every open sticky note, each under its title.
    await page.evaluate(([a, b]) => { testState.rich = null; testState.stickies = [a, b]; testState.menu('stickies-copy'); }, [NOTE, MAP]);
    await page.waitForFunction(() => window.testState.rich);
    ({ html, text } = await page.evaluate(() => testState.rich));
    assert.ok(html.indexOf('<h1>Launch day notes</h1>') === 0 && html.includes('<h1>Redirect map</h1>'));
    assert.match(text, /^# Launch day notes[\s\S]*\n# Redirect map\n/);
    assert.match(await page.locator('#notice').textContent(), /2 sticky notes copied/);

    // How the copied note looks when pasted somewhere that keeps formatting.
    const paste = await context.newPage();
    await paste.setContent(`<body style="font:11pt Calibri,Segoe UI,sans-serif;padding:24px;max-width:640px">${html}</body>`);
    await paste.screenshot({ path: path.join(out, '01-pasted.png'), fullPage: true });
    await paste.close();

    // Cut removes the text as well.
    const cut = await page.evaluate(() => {
      const v = tinyEditor.view, doc = v.state.doc.toString(), from = doc.indexOf('Sam reverts');
      v.dispatch({ selection: { anchor: from, head: from + 'Sam reverts'.length } });
      const dt = new DataTransfer();
      v.contentDOM.dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true }));
      return { text: dt.getData('text/plain'), doc: v.state.doc.toString() };
    });
    assert.equal(cut.text, 'Sam reverts');
    assert.ok(!cut.doc.includes('Sam reverts'));
    await page.keyboard.press('Control+z').catch(() => {});


    // A sticky note: copy and collapse in its strip; double-clicking the strip collapses too.
    const sticky = await context.newPage();
    await sticky.setViewportSize({ width: 340, height: 360 });
    sticky.on('pageerror', e => errors.push(String(e)));
    await sticky.addInitScript(installMock);
    await sticky.goto(url('?note=' + encodeURIComponent(NOTE)));
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    await sticky.hover('#note-handle');
    await sticky.screenshot({ path: path.join(out, '02-sticky.png') });
    assert.equal(await sticky.locator('#note-handle #copy-sticky').count(), 0, 'copy is in the ⋯, not on the strip');
    await sticky.locator('#sticky-color').click();
    await sticky.locator('#copy-sticky').click();
    await sticky.waitForFunction(() => window.testState.rich && document.querySelector('#copy-sticky').classList.contains('done'));
    await sticky.waitForFunction(() => document.querySelector('#sticky-menu').hidden);
    assert.match(await sticky.evaluate(() => testState.rich.html), /^<h1>Launch day notes<\/h1>/);
    await sticky.locator('#note-handle').dblclick({ position: { x: 60, y: 10 } });
    assert.ok(await sticky.evaluate(() => document.body.classList.contains('collapsed')));
    const call = await sticky.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').pop().a);
    assert.deepEqual(call, { collapsed: true, height: 28, openHeight: 360 });
    assert.equal(await sticky.locator('#handle-title').textContent(), 'Launch day notes');
    assert.ok(!(await sticky.locator('#note-pane').isVisible()));
    await sticky.setViewportSize({ width: 340, height: 28 });
    await sticky.screenshot({ path: path.join(out, '03-collapsed.png') });
    await sticky.setViewportSize({ width: 340, height: 360 });
    await sticky.locator('#note-handle').dblclick({ position: { x: 60, y: 10 } });
    assert.ok(!(await sticky.evaluate(() => document.body.classList.contains('collapsed'))));
    assert.deepEqual(await sticky.evaluate(() => testState.calls.filter(c => c.cmd === 'collapse_note').pop().a), { collapsed: false, height: 360, min: 180 });

    assert.deepEqual(errors, []);
    console.log('copy smoke passed');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
