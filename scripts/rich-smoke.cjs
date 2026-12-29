// Smoke test for typing as rich text: every case starts from a note with the caret marked,
// presses real keys, and compares the Markdown and the caret afterwards.
// Run with Playwright installed: node scripts/rich-smoke.cjs [seed]
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

// ¦ marks the caret, or both ends of a selection. A key that starts with ' is typed as text.
const TABLE = '| a | b |\n|---|---|\n| 1 | 2 |';
const CASES = [
  ['Bold, code and links: deleting and typing at their edges'],
  ['a **bold**¦ x', ['Backspace'], 'a **bol¦** x'],
  ['a **b**¦ x', ['Backspace', 'Backspace', "'Z"], 'aZ¦ x'],
  ['a ¦**bold** x', ['Delete'], 'a ¦**old** x'],
  ['a **bold**¦ x', ["'er"], 'a **bolder¦** x'], // clicking at the end of bold text keeps writing in bold
  ['a **bold**¦ x', ['ArrowLeft', "'Z"], 'a **bolZ¦d** x'],
  ['a **bold**¦ x', ['ArrowLeft', 'ArrowRight', "'Z"], 'a **boldZ¦** x'],
  ['a **bold**¦', ['Control+Backspace'], 'a ¦'],
  ['a **¦bold¦** b', ["'z"], 'a **z¦** b'],
  ['see `code`¦ ok', ['Backspace'], 'see `cod¦` ok'],
  ['see [site](https://x.com)¦ ok', ['Backspace'], 'see [sit¦](https://x.com) ok'],
  ['see [[Other note]]¦ ok', ['Backspace'], 'see ¦ ok'],
  ['[site](https://x.com)¦', ["' more"], '[site](https://x.com) more¦'],
  ['a [¦site¦](https://x.com) b', ['Backspace', "'z"], 'a z¦ b'],
  ['a **bo¦ld** x', ['Enter'], 'a **bo**\n¦**ld** x'],
  ['***a**b c¦ **d***', ['Delete'], '_**a**b c¦**d**_'],
  ['12\\*¦', ['Backspace'], '12¦'],

  ['Formatting with the keyboard'],
  ['a ¦', ['Control+b', "'bold", 'Control+b', "' plain"], 'a **bold** plain¦'],
  ['a ¦', ['Control+b'], 'a ¦'],
  ['a ¦', ['Control+b', 'Control+b', "'x"], 'a x¦'],
  ['one **tw¦o th¦ree** four', ['Control+b'], 'one **tw**¦o th¦**ree** four'],
  ['one ¦two ¦three', ['Control+b'], 'one **¦two** ¦three'],
  ['¦one **two** three¦', ['Control+b'], '**¦one two three¦**'],
  ['one ¦two¦ three', ['Control+i', 'Control+b', 'Control+i'], 'one **¦two¦** three'],
  ['¦one\n\ntwo¦\n', ['Control+b'], '**¦one**\n\n**two¦**\n'],
  ['¦- one\n- two¦\n', ['Control+b'], '¦- **one**\n- **two¦**\n'],
  ['a ¦bold¦ b', ['Control+b', 'Control+z'], 'a ¦bold¦ b'],

  ['Lists'],
  ['- Head¦', ['Home', "'x"], '- x¦Head'],
  ['- Head¦', ['Shift+Home', 'Backspace'], '- ¦'],
  ['- one¦\n- two', ['Delete'], '- one¦two'],
  ['1. a¦\n2. b\n3. c', ['Enter', "'x"], '1. a\n2. x¦\n3. b\n4. c'],
  ['1. a\n2. ¦\n3. c', ['Backspace'], '1. a¦\n2. c'],
  ['- a\n- b¦\n  - c\n- d', ['Tab'], '- a\n  - b¦\n    - c\n- d'],
  ['1. a\n2. ¦b\n3. c¦', ['Tab'], '1. a\n   1. ¦b\n   2. c¦'],
  ['1. a\n2. b\n3. c¦\n4. d', ['Alt+ArrowUp'], '1. a\n2. c¦\n3. b\n4. d'],
  ['- a\n\t- b\n- c¦', ['Tab'], '- a\n\t- b\n\t- c¦'],
  ['- [ ] a\n  more¦', ['Enter', "'x"], '- [ ] a\n  more\n- [ ] x¦'],
  ['- ¦', ["'[] hi", 'Enter', "'x"], '- [ ] hi\n- [ ] x¦'],
  ['¦', ["'- hi", 'Enter', "'x", 'Enter', 'Enter', "'out"], '- hi\n- x\n\nout¦'],

  ['Headings, code, dividers and tables'],
  ['one¦\n## two', ['Delete'], 'one¦two'],
  ['## Head¦', ['Home', "'x"], '## x¦Head'],
  ['¦\n\nafter **b**\n', ["'```", 'Enter', "'code"], '```\ncode¦\n```\n\nafter **b**\n'],
  ['```\nab¦\n```', ['ArrowDown', "'x"], '```\nab\n```\nx¦'],
  ['```\nab\n```\n¦b', ['Backspace'], '```\nab¦\n```\nb'],
  ['a\n\n```\n¦\n```\nb', ['Backspace'], 'a\n\n¦\nb'],
  ['a\n¦', ["'---", 'Enter', "'x"], 'a\n\n---\nx¦'],
  ['a\n\n---\n¦x', ['Backspace'], 'a\n\n¦x'],
  [`${TABLE}\n¦x`, ['Backspace'], `${TABLE}\n¦x`],
  [`x¦\n${TABLE}\n`, ['Delete'], `x¦\n${TABLE}\n`],
];

const seed = Number(process.argv[2]) || 1;
const SESSIONS = 60, STEPS = 14;
const NOTES = [
  'a **bold** word and *it al* `code x` ~~gone it~~ end',
  '- one **two three** four\n- [site name](https://x.com) and *x*\n  - nest **b *i* c** z',
  '## Head **bo ld** x\n\n> quote *it* `c`\n\ntail',
  '**all bold line here**\n***both of them***\nlast ==high light== line',
];
const KEYS = ["'x", "' ", "'y z", 'Backspace', 'Backspace', 'Delete', 'Control+Backspace', 'Control+Delete', 'Enter', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Control+Shift+ArrowLeft', 'Control+Shift+ArrowRight',
  'Control+b', 'Control+b', 'Control+i', 'Control+e', 'Control+ArrowLeft', 'Control+ArrowRight'];

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
    page.on('pageerror', e => errors.push(String(e.stack)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock, { files: { 'T.md': { ago: 1000, raw: 'x\n' }, 'Other note.md': { ago: 90000, raw: 'x\n' } } });
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?engine=codemirror');
    await page.locator('.row[data-path="T.md"]').click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'T');

    const load = (text, anchor, head = anchor) => page.evaluate(([t, a, h]) => {
      tinyEditor.load(t, 'T');
      tinyEditor.view.focus();
      tinyEditor.view.dispatch({ selection: { anchor: a, head: h }, userEvent: 'select.pointer' });
    }, [text, anchor, head]);
    const press = key => key[0] === "'" ? page.keyboard.type(key.slice(1)) : page.keyboard.press(key);
    const state = () => page.evaluate(() => {
      const { doc, selection: { main } } = tinyEditor.view.state;
      const text = doc.toString();
      return main.empty ? `${text.slice(0, main.from)}¦${text.slice(main.from)}`
        : `${text.slice(0, main.from)}¦${text.slice(main.from, main.to)}¦${text.slice(main.to)}`;
    });
    const shown = () => page.evaluate(() => [...document.querySelectorAll('#editor .cm-line')].map(l => l.innerText).join('\n'));

    let group = '', ran = 0;
    const failed = [];
    for (const [start, keys, want] of CASES) {
      if (!keys) { group = start; continue; }
      const parts = start.split('¦');
      await load(parts.join(''), parts[0].length, parts.length > 2 ? parts[0].length + parts[1].length : undefined);
      for (const key of keys) await press(key);
      const got = await state();
      ran++;
      if (got !== want) failed.push(`${group}\n  ${JSON.stringify(start)} + ${keys.join(' ')}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
    }
    assert.equal(failed.length, 0, `${failed.length} of ${ran} cases failed:\n${failed.join('\n')}`);

    // The format toolbar stays away while the mouse is still selecting.
    await load('some words to select here', 0);
    const box = await page.locator('#editor .cm-line').first().boundingBox();
    await page.mouse.move(box.x + 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 10, { steps: 5 });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.format-bar').isVisible(), false, 'no toolbar during a drag');
    await page.mouse.up();
    await page.locator('.format-bar').waitFor({ state: 'visible' });

    // Random typing never leaves a stray Markdown symbol on screen, and undo gets back to the start.
    // The seed makes a failure repeatable.
    for (let s = seed; s < seed + SESSIONS; s++) {
      let x = s * 7919 + 13;
      const pick = n => { x = (x * 1103515245 + 12345) & 0x7fffffff; return (x >> 8) % n; };
      const note = NOTES[pick(NOTES.length)];
      await load(note, pick(note.length + 1));
      const keys = [];
      for (let i = 0; i < STEPS; i++) {
        const key = KEYS[pick(KEYS.length)];
        const before = await state();
        await press(key);
        keys.push(key);
        const after = await state();
        if (/ {4}/.test(after)) break; // four spaces at the start of a line are Markdown code
        const text = await shown();
        assert.ok(!/[*~`=]|\]\(|\[\[|\]\]/.test(text), `seed ${s}, ${key} shows a symbol\n  ${JSON.stringify(before)}\n  ${JSON.stringify(after)}\n  ${JSON.stringify(text)}`);
      }
      for (let i = 0; i < STEPS * 2; i++) await press('Control+z');
      assert.equal(await page.evaluate(() => tinyEditor.view.state.doc.toString()), note, `seed ${s} undoes: ${keys.join(' ')}`);
    }
    assert.deepEqual(errors, []);
    console.log(`Rich text smoke test passed (${ran} cases, ${SESSIONS} random sessions)`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e.message); process.exit(1); });
