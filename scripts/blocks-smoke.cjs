// The handle beside every block: moving, duplicating and removing, first as text, then with the mouse.
// Run: node scripts/blocks-smoke.cjs [seed]
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const REC = '![Recording A](Recordings/Recording%20A.mp3)', LINK = '[[Recording A transcript|Transcript with timecodes]]';
const transcript = '---\ntopics: [Recordings]\ntranscript: true\n---\nFrom [[Home]]\n\n![Recording A](Recording%20A.mp3)\n\n**0:00** Okay, first.  \n**0:02** Then the crane.\n\n**0:03** ![](../attachments/Shot.png)\n\n**0:04** 2. is a number.\n\n**0:06** Edited later.\n';
const home = `Kitchen.\n\n${REC}\n\n${LINK}\n\nOkay, first. Then the crane.\n\n![](attachments/Shot.png)\n\n2\\. is a number.\n\nEdited since.\n\n- one\n- two\n  - under two\n- three\n\nThe end.\n`;
const files = {
  'Home.md': { ago: 90e3, raw: home },
  'Long.md': { ago: 95e3, raw: Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join('\n\n') + '\n' },
  'Recordings/Recording A transcript.md': { ago: 99e3, raw: transcript },
};
// [what, text, block, to (or 'x' to remove, '+' to duplicate), result]
const cases = [
  ['a paragraph down', 'A\n\nB\n\nC\n', 0, 2, 'B\n\nA\n\nC\n'],
  ['to the end', 'A\n\nB\n\nC\n', 0, 3, 'B\n\nC\n\nA\n'],
  ['to the start, no newline at the end', 'A\n\nB', 1, 0, 'B\n\nA'],
  ['lines without blank lines', 'A\nB\nC\n', 2, 0, 'C\nA\nB\n'],
  ['out of a tight pair', 'A\nB\n\nC\n', 2, 0, 'C\n\nA\nB\n'],
  ['wide gaps stay', 'A\n\n\n\nB\n\nC\n', 2, 0, 'C\n\nA\n\n\n\nB\n'],
  ['a text between items stays a text', '- a\n- b\n\nT\n', 2, 1, '- a\n\nT\n\n- b\n'],
  ['an item with what is under it', '- a\n  - a1\n  - a2\n- b\n', 0, 4, '- b\n- a\n  - a1\n  - a2\n'],
  ['an item into a nested list', '- a\n  - a1\n- b\n', 2, 1, '- a\n  - b\n  - a1\n'],
  ['a nested item out', '- a\n  - a1\n    more\n- b\n\nT\n', 1, 4, '- a\n- b\n\nT\n\n- a1\n  more\n'],
  ['tabs', '- a\n\t- a1\n\t\t- a2\n- b\n', 1, 4, '- a\n- b\n- a1\n\t- a2\n'],
  ['numbers follow', '1. a\n2. b\n3. c\n', 2, 0, '1. c\n2. a\n3. b\n'],
  ['the first number goes', '1. a\n2. b\n3. c\n\nT\n', 0, 4, '1. b\n2. c\n\nT\n\n1. a\n'],
  ['into another list', '1. a\n2. b\n\nT\n\n5. x\n6. y\n', 0, 4, '1. b\n\nT\n\n5. x\n6. a\n7. y\n'],
  ['all ones', '1. a\n1. b\n1. c\n', 2, 0, '1. c\n1. a\n1. b\n'],
  ['a checklist', '- [ ] a\n- [x] b\n', 1, 0, '- [x] b\n- [ ] a\n'],
  ['a table keeps its blank lines', 'A\nB\n\n| x |\n|---|\n| 1 |\n', 2, 1, 'A\n\n| x |\n|---|\n| 1 |\n\nB\n'],
  ['a quote', '> q\n> r\n\nA\nB\n', 0, 2, 'A\n\n> q\n> r\n\nB\n'],
  ['code', '```js\n\na\n```\n\nA\n', 0, 2, 'A\n\n```js\n\na\n```\n'],
  ['a rule never makes a heading', 'A\n\n---\n\nB\nC\n', 1, 3, 'A\n\nB\n\n---\n\nC\n'],
  ['an underlined heading', 'Head\n===\n\nA\n', 0, 2, 'A\n\nHead\n===\n'],
  ['a recording and its link', `A\n\n${REC}\n\n${LINK}\n\nB\n`, 1, 3, `A\n\nB\n\n${REC}\n\n${LINK}\n`],
  ['remove', 'A\n\nB\n\nC\n', 1, 'x', 'A\n\nC\n'],
  ['remove the last', 'A\n\nB\n', 1, 'x', 'A\n'],
  ['remove the only one', 'A\n', 0, 'x', '\n'],
  ['remove keeps paragraphs apart', 'A\nX\n\nB\n', 1, 'x', 'A\n\nB\n'],
  ['remove a number', '1. a\n2. b\n3. c\n', 1, 'x', '1. a\n2. c\n'],
  ['duplicate', 'A\n\nB\n', 0, '+', 'A\n\nA\n\nB\n'],
  ['duplicate the last', 'A\n\nB\n', 1, '+', 'A\n\nB\n\nB\n'],
  ['duplicate an item', '1. a\n   - x\n2. b\n', 0, '+', '1. a\n   - x\n2. a\n   - x\n3. b\n'],
];
(async () => {
  const out = path.resolve(__dirname, '../artifacts/blocks-smoke');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  async function open(note, query = '', size = { width: 1100, height: 760 }) {
    const ctx = await browser.newContext({ viewport: size });
    await ctx.addInitScript(installMock, { files, topics: [] });
    await ctx.addInitScript(() => { testState.audio = { 'Recording A.mp3': { path: 'data:audio/wav;base64,', file: 'Recordings/Recording A.mp3', secs: 9, peaks: [1], recorded: true, hasTranscript: true } }; });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + query);
    if (note) await page.locator('.row', { hasText: note }).first().click();
    await page.locator('#editor .cm-line').first().waitFor();
    return page;
  }
  try {
    // ---- as text ----
    let page = await open('Home');
    const got = await page.evaluate(cs => cs.map(([, t, i, to]) => to === 'x' ? TinyBlocks.remove(t, i) : to === '+' ? TinyBlocks.duplicate(t, i) : TinyBlocks.move(t, i, to)), cases);
    cases.forEach((c, i) => assert.equal(got[i], c[4], c[0]));
    // Any move of any note keeps every line, and every block what it was.
    const seed = +process.argv[2] || Date.now() % 1e6;
    const bad = await page.evaluate(seed => {
      const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
      const some = ['Text %', 'Text %', '# Head %', '- item %', '  - under %', '\t- tab %', '1. one %', '2. two %', '- [ ] task %', '> quote %', '| a% | b |\n|---|---|\n| 1 | 2 |', '```\ncode %\n\n- x\n```', '---', '![[pic %.png]]', '![R %](Recordings/R%25.mp3)', '> [!note] call %\n> in'];
      const shape = t => TinyBlocks.parse(t).list.map(b => `${b.kind}:${b.text.split('\n').map(l => l.trim().replace(/^\d+(?=[.)])/, '1')).join('|')}`).sort().join('\n');
      for (let n = 0; n < 4000; n++) {
        const t = Array.from({ length: 2 + rnd(7) }, (_, k) => some[rnd(some.length)].replaceAll('%', k)).reduce((a, b) => a + ['\n\n', '\n\n', '\n\n\n'][rnd(3)] + b) + ['', '\n'][rnd(2)];
        const d = TinyBlocks.parse(t);
        if (d.lead + d.list.map((b, i) => b.text + d.seps[i]).join('') !== t) return { why: 'parse', t };
        const i = rnd(d.list.length), at = TinyBlocks.places(d, i), to = at[rnd(at.length)], r = TinyBlocks.move(t, i, to);
        if (shape(r) !== shape(t)) return { why: 'move', t, i, to, r };
        if (/\n$/.test(t) !== /\n$/.test(r)) return { why: 'end', t, i, to, r };
      }
      return null;
    }, seed);
    assert.equal(bad, null, `seed ${seed}: ${JSON.stringify(bad, null, 1)}`);

    // ---- with the mouse ----
    const handle = page.locator('#block-handle'), menu = page.locator('#block-menu');
    const raw = (p = 'Home.md') => page.evaluate(async p => { await flushAll(); return testState.files[p]?.raw; }, p);
    const line = t => page.locator('#editor .cm-line', { hasText: t }).first();
    // A playbar takes its size a moment after it's drawn, so what's under it may still move.
    const point = async el => {
      for (let n = 0, was = ''; n < 40; n++) {
        const b = await el.boundingBox(), now = JSON.stringify(b);
        await page.mouse.move(b.x + 60 + n % 2, b.y + b.height / 2);
        if (now === was && await handle.isVisible()) return;
        was = now;
        await page.waitForTimeout(50);
      }
      throw new Error('no handle');
    };
    const drag = async (el, to, below = true) => {
      await point(el);
      const h = await handle.boundingBox(), t = await to.boundingBox();
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
      await page.mouse.down();
      await page.mouse.move(h.x + 30, h.y + 30, { steps: 3 });
      await page.mouse.move(t.x + 20, below ? t.y + t.height + 2 : t.y - 2, { steps: 4 });
    };
    const before = await page.locator('#editor').boundingBox();
    await point(page.locator('.rec-play'));
    assert.deepEqual(await page.locator('#editor').boundingBox(), before, 'nothing shifts');
    await page.screenshot({ path: `${out}/handle.png` });
    await drag(page.locator('.rec-play'), line('The end.'));
    assert.equal(await page.locator('.block-line').isVisible(), true);
    await page.screenshot({ path: `${out}/dragging.png` });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await page.locator('.block-ghost, .block-line, .block-shade').count(), 0);
    assert.equal(await raw(), home, 'Escape leaves it');
    await drag(page.locator('.rec-play'), line('The end.'));
    await page.mouse.up();
    const moved = home.replace(`${REC}\n\n${LINK}\n\n`, '').replace('The end.\n', `The end.\n\n${REC}\n\n${LINK}\n`);
    assert.equal(await raw(), moved);
    await page.locator('.rec-play').waitFor();
    await page.locator('#editor .cm-content').focus();
    await page.keyboard.press('Control+z');
    assert.equal(await raw(), home, 'one undo');
    await drag(line('three'), line('one'), false);
    await page.mouse.up();
    assert.equal(await raw(), home.replace('- one', '- three\n- one').replace('under two\n- three', 'under two'));
    await page.locator('#editor .cm-content').focus();
    await page.keyboard.press('Control+z');

    // The menu.
    await point(line('Kitchen.'));
    await handle.click();
    await menu.getByRole('menuitem', { name: 'Duplicate' }).waitFor();
    assert.equal(await menu.locator('button:visible').count(), 2);
    await handle.click();
    await menu.waitFor({ state: 'hidden' });
    await point(line('Kitchen.'));
    await handle.click();
    await menu.getByRole('menuitem', { name: 'Remove' }).click();
    assert.equal(await raw(), home.replace('Kitchen.\n\n', ''));
    await page.locator('#editor .cm-content').focus();
    await page.keyboard.press('Control+z');
    assert.equal(await raw(), home);
    // Typing hides the handle.
    await point(line('Kitchen.'));
    await page.keyboard.press('Shift');
    assert.equal(await handle.isVisible(), false);

    // ---- removing a recording ----
    const pick = async name => { await point(page.locator('.rec-play')); await handle.click(); await menu.getByRole('menuitem', { name, exact: true }).click(); };
    const there = () => page.evaluate(() => [!!testState.audio['Recording A.mp3'], !!testState.files['Recordings/Recording A transcript.md']]);
    const until = (f, a) => page.waitForFunction(f, a);
    const gone = () => until(() => !testState.audio['Recording A.mp3']);
    await point(page.locator('.rec-play'));
    await handle.click();
    await menu.waitFor();
    await page.screenshot({ path: `${out}/menu.png` });
    await page.keyboard.press('Escape');
    await pick('Remove recording');
    await gone();
    assert.equal(await raw(), home.replace(`${REC}\n\n${LINK}\n\n`, ''));
    assert.deepEqual(await there(), [false, false]);
    // Typed since: Undo puts only the recording back.
    await line('The end.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Really.');
    await page.locator('#notice button', { hasText: 'Undo' }).click();
    await page.locator('.rec-play').waitFor();
    assert.equal(await raw(), home.replace('The end.', 'The end. Really.'));
    assert.deepEqual(await there(), [true, true]);
    await pick('Remove recording and its text');
    await gone();
    const rest = `Kitchen.\n\n![](attachments/Shot.png)\n\nEdited since.\n\n- one`;
    assert.ok((await raw()).startsWith(rest), await raw());
    // The keyboard's undo brings the files back too.
    await page.locator('#editor .cm-content').focus();
    await page.keyboard.press('Control+z');
    await page.locator('.rec-play').waitFor();
    assert.deepEqual(await there(), [true, true]);
    assert.equal(await raw(), home.replace('The end.', 'The end. Really.'));
    // Then the button has nothing left to do.
    await page.locator('#notice button', { hasText: 'Undo' }).click();
    assert.equal(await raw(), home.replace('The end.', 'The end. Really.'));
    // From another note.
    await pick('Remove recording');
    await gone();
    await page.locator('.row', { hasText: 'Long' }).first().click();
    await line('Line 1').waitFor();
    await page.locator('#notice button', { hasText: 'Undo' }).click();
    await page.locator('.rec-play').waitFor();
    assert.equal(await raw(), home.replace('The end.', 'The end. Really.'));

    // ---- a long note scrolls along ----
    await page.locator('.row', { hasText: 'Long' }).first().click();
    await point(line('Line 1'));
    const h = await handle.boundingBox();
    await page.mouse.move(h.x + 8, h.y + 12);
    await page.mouse.down();
    await page.mouse.move(h.x + 30, 700, { steps: 4 });
    await page.mouse.move(h.x + 30, 752, { steps: 2 });
    await until(() => { const p = document.querySelector('#note-pane'); return p.scrollTop + p.clientHeight >= p.scrollHeight - 2; });
    await page.mouse.up();
    assert.ok(/Line 80\n\nLine 1\n$/.test(await raw('Long.md')), (await raw('Long.md')).slice(-60));

    // ---- a sticky note ----
    page = await open('', '?note=Home.md', { width: 340, height: 420 });
    const b = await page.locator('.rec-play').boundingBox();
    await page.mouse.move(b.x + 60, b.y + 20);
    await page.locator('#block-handle').waitFor();
    const k = await page.locator('#block-handle').boundingBox();
    assert.ok(k.x >= 0 && k.x + k.width <= b.x + 1, JSON.stringify([k, b]));
    await page.screenshot({ path: `${out}/sticky.png` });
    assert.deepEqual(errors, []);
    console.log(`blocks smoke: ok, screenshots in ${out}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
