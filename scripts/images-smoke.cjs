// Image embeds in the editor, and pasting an image. Run: node scripts/images-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const raw = '---\ntopics: [Trips]\n---\nRome trip.\n\n![[map.png]]\n\nThe hotel: ![Hotel front](attachments/Hotel%20front.jpg) and a missing ![[missing.png]].\n\nFrom the web: ![Chart](https://images.example.com/chart.png)\n\nEnd.\n';
(async () => {
  const out = path.resolve(__dirname, '../artifacts/images-smoke');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    for (const engine of ['codemirror']) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
      await ctx.addInitScript(installMock, { files: { 'Trips/Rome.md': { ago: 60e3, raw } }, topics: ['Trips'] });
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => errors.push(`${engine}: ${e.message}`));
      await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + `?engine=${engine}`);
      await page.locator('.row').first().click();
      await page.waitForFunction(() => document.querySelectorAll('#editor img.note-img[src]').length === 2);
      assert.equal(await page.locator('#editor .note-img-missing').count(), 1, `${engine}: missing image shows its name`);
      assert.equal(await page.locator('#editor img[alt="Hotel front"]').count(), 1);
      await page.screenshot({ path: path.join(out, `${engine}-images.png`) });

      // A web image isn't fetched until asked: opening the note contacts no one.
      const web = [];
      await page.route('https://images.example.com/**', r => { web.push(r.request().url()); r.fulfill({ status: 404 }); });
      assert.equal(await page.locator('#editor .note-img-remote').count(), 1, `${engine}: web image waits`);
      assert.equal(await page.locator('#editor img[src^="https:"]').count(), 0);
      assert.match(await page.locator('#editor .note-img-remote').textContent(), /images\.example\.com/);
      await page.waitForTimeout(200);
      assert.deepEqual(web, []);
      await page.locator('#editor .note-img-remote').click();
      await page.waitForFunction(() => document.querySelectorAll('#editor img[src^="https:"]').length === 1);

      // A click below the images lands on the line clicked, though they got their size after the text.
      await page.locator('#editor').getByText('End.').click();
      assert.equal(await page.evaluate(() => { const s = editor.view.state; return s.doc.lineAt(s.selection.main.head).text; }), 'End.');

      // Paste an image: it is saved beside the note and linked where the caret is.
      await page.locator('#editor').getByText('End.').click();
      await page.keyboard.press('End');
      await page.evaluate(() => {
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
        document.querySelector('#editor [contenteditable="true"], #editor .cm-content, #editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await page.waitForFunction(() => (testState.images || []).length === 1);
      await page.waitForFunction(() => /End\.\n\n!\[\]\(attachments\/Pasted%20image%20/.test(testState.files['Trips/Rome.md'].raw), null, { timeout: 5000 });
      const saved = await page.evaluate(() => testState.files['Trips/Rome.md'].raw);
      assert.ok(saved.startsWith(raw.replace('End.\n', '')), `${engine}: rest of the note unchanged`);
      await ctx.close();
    }
    assert.deepEqual(errors, []);
    console.log('images smoke: ok, screenshots in', out);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
