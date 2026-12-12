// Every open view of a note stays current and no edit is ever lost between windows: a sticky
// note and the main window showing the same note take each other's saves right away, in both
// directions, even with the caret in them, without moving the caret, without losing unsaved
// typing, and without undo taking back the other window's change. Edits to different lines are
// both kept; edits to the same lines show a bar to pick a version, and nothing is written over
// either version meanwhile.
//
// Both pages share one backend for saving (this script stands in for the app: it holds the
// files, merges like library.rs, and tells every window which note changed). Events can be held
// back to make both windows save before either hears of the other.
// Run with Playwright installed: node scripts/sync-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const daily = 'Daily/2026-12-07.md';
const sample = {
  files: {
    [daily]: { ago: 30 * 60e3, raw: 'Walked through the launch with Jo.\n\nFirst point.\n\nSecond point.\n\nThird point.\n\nFourth point.\n\nLast line.\n' },
    'Reading/Books.md': { ago: 40 * 86400e3, raw: '---\ntopics: [Reading]\n---\nA reading list.\n' },
  },
};

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  const pages = [];
  const index = pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href;

  // ---- the shared backend ----
  const backend = { files: null, held: null, conflicts: [] };
  const emit = async payload => {
    if (backend.held) { backend.held.push(payload); return; }
    for (const pg of pages) await pg.evaluate(p => testState.fire('notes-changed', p), payload).catch(() => {});
  };
  const release = async () => { const q = backend.held || []; backend.held = null; for (const p of q) await emit(p); };
  // Every page's own copy of the files follows the backend, so reads and lists agree.
  const push = async (p, f, from) => {
    for (const pg of pages) await pg.evaluate(([p, f, from]) => { if (from) delete testState.files[from]; if (f) testState.files[p] = f; else delete testState.files[p]; }, [p, f, from]).catch(() => {});
  };
  const call = async (pg, cmd, a) => {
    if (cmd === 'save_note') {
      const r = await pg.evaluate(([files, a]) => {
        const r = window.__mockSave(files, a, raw => { let h = 0; for (const c of raw) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return `${h}-${raw.length}`; });
        return { r, file: files[a.path] };
      }, [backend.files, a]);
      if (r.r.conflict) backend.conflicts.push(r.r.conflict.theirs);
      else if (r.file.raw !== backend.files[a.path]?.raw) {
        backend.files[a.path] = r.file;
        await push(a.path, r.file);
        await emit({ paths: [a.path] });
      }
      return r.r;
    }
    if (cmd === 'set_title') {
      const f = backend.files[a.path];
      const cur = a.path.split('/').pop().replace(/\.md$/, '');
      if (a.expectedTitle && cur !== a.expectedTitle && cur !== a.title) return { __error: `This note was retitled “${cur}” somewhere else.` };
      const np = a.path.replace(/[^/]*\.md$/, a.title + '.md');
      delete backend.files[a.path];
      backend.files[np] = { ...f, m: Date.now() };
      await push(np, backend.files[np], a.path);
      await emit({ paths: [a.path, np], renamed: [a.path, np] });
      return { path: np, modified: backend.files[np].m };
    }
  };

  const open = async (query, size) => {
    const page = await browser.newPage({ viewport: size });
    page.on('pageerror', e => errors.push(String(e)));
    await page.exposeFunction('__backend', (cmd, a) => call(page, cmd, a));
    await page.addInitScript(installMock, sample);
    await page.addInitScript(() => {
      const local = window.__TAURI__.core.invoke;
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      window.__TAURI__.core.invoke = async (cmd, a = {}) => {
        if (cmd === 'save_note' || cmd === 'set_title') {
          testState.calls.push({ cmd, a });
          const r = await window.__backend(cmd, a);
          if (r?.__error) throw r.__error;
          return r;
        }
        const r = await local(cmd, a);
        // testState.readDelays: the next reads' replies come back this late (ms), to land out of order.
        if (cmd === 'read_note' && testState.readDelays?.length) await sleep(testState.readDelays.shift());
        return r;
      };
    });
    await page.goto(index + query);
    pages.push(page);
    return page;
  };

  try {
    const main = await open('', { width: 1200, height: 760 });
    await main.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    backend.files = await main.evaluate(() => JSON.parse(JSON.stringify(testState.files)));
    const sticky = await open('?note=' + encodeURIComponent(daily), { width: 340, height: 360 });
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');

    const text = pg => pg.evaluate(() => window.tinyEditor.markdown());
    const caret = pg => pg.evaluate(() => { const s = window.tinyEditor.view.state.selection.main; return [s.anchor, s.head]; });
    const putCaret = (pg, at) => pg.evaluate(at => { window.tinyEditor.view.focus(); window.tinyEditor.view.dispatch({ selection: { anchor: at } }); }, at);
    const lineEnd = (pg, words) => pg.evaluate(w => { const d = window.tinyEditor.view.state.doc.toString(); return d.indexOf(w) + w.length; }, words);
    // Types at the end of the words given, without saving yet.
    const typeAfter = async (pg, words, t) => {
      await putCaret(pg, await lineEnd(pg, words));
      await pg.keyboard.type(t);
    };
    const flush = pg => pg.evaluate(() => window.tinyEditor.flush());
    const file = () => backend.files[daily]?.raw;
    const settle = async () => { await main.waitForTimeout(350); };
    const same = async () => { await settle(); assert.equal(await text(main), await text(sticky), 'both windows show the same text'); };

    // 1. Typing in the main window shows up in the sticky note, though the sticky note's editor
    // has the caret in it, and the caret stays where it was.
    await sticky.locator('.cm-content').click();
    await putCaret(sticky, 6);
    await typeAfter(main, 'Last line.', ' From main.');
    await flush(main);
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('From main.'), null, { timeout: 3000 });
    assert.deepEqual(await caret(sticky), [6, 6], 'the sticky note’s caret stays put');
    assert.equal(await sticky.evaluate(() => window.tinyEditor.dirty), false, 'taking in a save isn’t an unsaved edit');

    // 2. And the other way, with the main window's caret in its editor.
    await putCaret(main, 4);
    await typeAfter(sticky, 'Fourth point.', ' From sticky.');
    await flush(sticky);
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('From sticky.'), null, { timeout: 3000 });
    assert.deepEqual(await caret(main), [4, 4], 'the main window’s caret stays put');
    assert.ok(file().includes('Fourth point. From sticky.') && file().includes('Last line. From main.'));

    // 3. Undo in a window takes back only what was typed there.
    await typeAfter(sticky, 'Third point.', ' Mine.');
    await flush(sticky);
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('Mine.'));
    await main.locator('.cm-content').click();
    await main.keyboard.press('ControlOrMeta+z');
    const afterUndo = await text(main);
    assert.ok(afterUndo.includes('Mine.') && afterUndo.includes('From sticky.'), 'undo in the main window doesn’t take back the sticky note’s typing');
    await flush(main);
    await same();

    // 4. Changes at both ends of the note around the caret: the caret stays between them, and
    // undo still takes back only this window's typing.
    await typeAfter(sticky, 'Second point.', ' Local.');
    await flush(sticky);
    await settle();
    const localAt = await lineEnd(sticky, 'Local.');
    await putCaret(sticky, localAt);
    await main.evaluate(() => {
      const v = window.tinyEditor.view, d = v.state.doc.toString();
      v.dispatch({ changes: [{ from: 0, insert: 'Top. ' }, { from: d.length, insert: '\nBottom.\n' }] });
      window.tinyEditor.flush();
    });
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('Bottom.'), null, { timeout: 3000 });
    assert.deepEqual(await caret(sticky), [localAt + 5, localAt + 5], 'the caret moves only by what was added above it');
    await sticky.keyboard.press('ControlOrMeta+z');
    const undone = await text(sticky);
    assert.ok(!undone.includes('Local.') && undone.includes('Top. ') && undone.includes('Bottom.'), 'undo takes back only the local typing');
    await flush(sticky);
    await same();

    // 5. Unsaved typing in one window is kept when the other saves a change to another line;
    // both end up in the file.
    await sticky.evaluate(() => { window.tinyEditor.opts.delay = 60000; });
    await typeAfter(sticky, 'First point.', ' Typing.');
    assert.equal(await sticky.evaluate(() => window.tinyEditor.dirty), true);
    await typeAfter(main, 'Fourth point.', ' Saved there.');
    await flush(main);
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('Saved there.'), null, { timeout: 3000 });
    assert.ok((await text(sticky)).includes('First point. Typing.'), 'the unsaved typing is still there');
    await flush(sticky);
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('Typing.'), null, { timeout: 3000 });
    assert.ok(file().includes('First point. Typing.') && file().includes('Saved there.'), 'the file has both edits');
    await same();

    // 6. Both windows save before either hears of the other (events held back): edits to
    // different lines are merged by the save itself, and both windows end up with both.
    backend.held = [];
    await typeAfter(main, 'Walked through the launch with Jo.', ' A.');
    await flush(main);
    await typeAfter(sticky, 'Third point.', ' B.');
    await flush(sticky);
    await sticky.waitForFunction(() => window.tinyEditor.markdown().includes('with Jo. A.'), null, { timeout: 3000 });
    await release();
    await main.waitForFunction(() => window.tinyEditor.markdown().includes('Third point. B.'), null, { timeout: 3000 });
    assert.ok(file().includes('with Jo. A.') && file().includes('Third point. B.'));
    await same();
    assert.equal(backend.conflicts.length, 0, 'no clash so far');

    // 7. Both changing the same line: the window saving second gets the clash bar, the file keeps
    // the other version, nothing saves on its own (not on blur, flush or quit), and Keep mine
    // writes this window's version on purpose.
    await sticky.evaluate(() => window.tinyEditor.view.dispatch({ changes: { from: 0, to: 4, insert: 'Up top.' } }));
    await main.evaluate(() => { window.tinyEditor.view.dispatch({ changes: { from: 0, to: 4, insert: 'Header.' } }); window.tinyEditor.flush(); });
    await settle();
    assert.ok((await text(sticky)).startsWith('Up top.'), 'the sticky note keeps its own unsaved words');
    await flush(sticky);
    await sticky.waitForSelector('#conflict:not([hidden])');
    assert.ok(file().startsWith('Header.'), 'the other version stays in the file');
    assert.equal(backend.conflicts.length, 1, 'and both versions are kept');
    await typeAfter(sticky, 'Last line.', ' More.');
    await flush(sticky);
    await sticky.evaluate(() => window.dispatchEvent(new Event('blur')));
    await sticky.evaluate(() => testState.fire('flush-request', 9));
    await sticky.waitForFunction(() => testState.flushed?.some(f => f.id === 9));
    assert.deepEqual(await sticky.evaluate(() => testState.flushed.find(f => f.id === 9)), { id: 9, ok: false }, 'quitting or closing is told it isn’t saved');
    assert.ok(file().startsWith('Header.') && !file().includes('More.'), 'nothing is saved over it meanwhile');
    await sticky.click('#conflict-compare');
    assert.match(await sticky.textContent('#compare-text'), /Header\./);
    assert.ok(await sticky.locator('#compare-text .theirs').count() >= 1, 'the lines that differ are marked');
    await sticky.click('#conflict-mine');
    await sticky.waitForSelector('#conflict', { state: 'hidden' });
    assert.ok(file().startsWith('Up top.') && file().includes('More.'), 'Keep mine saves this window’s version');
    await main.waitForFunction(() => window.tinyEditor.markdown().startsWith('Up top.'), null, { timeout: 3000 });
    await same();

    // 8. Keep theirs: this window takes the other version and nothing of its own is saved.
    await sticky.evaluate(() => window.tinyEditor.view.dispatch({ changes: { from: 0, to: 2, insert: 'XX' } }));
    await main.evaluate(() => { window.tinyEditor.view.dispatch({ changes: { from: 0, to: 2, insert: 'YY' } }); window.tinyEditor.flush(); });
    await settle();
    await flush(sticky);
    await sticky.waitForSelector('#conflict:not([hidden])');
    await sticky.click('#conflict-theirs');
    await sticky.waitForSelector('#conflict', { state: 'hidden' });
    assert.ok((await text(sticky)).startsWith('YY'));
    assert.ok(file().startsWith('YY'));
    await sticky.evaluate(() => { window.tinyEditor.opts.delay = 700; });
    await same();

    // 9. Replies that come back out of order: an older read never wins over a newer one.
    await sticky.evaluate(() => { testState.readDelays = [600]; });
    await typeAfter(main, 'Last line.', ' One.');
    await flush(main);
    await main.waitForTimeout(250);
    await typeAfter(main, 'One.', ' Two.');
    await flush(main);
    await sticky.waitForTimeout(900);
    assert.ok((await text(sticky)).includes('One. Two.'), 'the newest text stays');
    await same();

    // 10. Retitling in the main window retitles the sticky note too, even with the sticky note's
    // title box focused but untouched, and leaving that box doesn't rename it back.
    await sticky.locator('#title').click();
    await main.locator('#title').click();
    await main.keyboard.press('ControlOrMeta+a');
    await main.keyboard.type('Thursday');
    await main.keyboard.press('Enter');
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === 'Thursday', null, { timeout: 3000 });
    assert.equal(await sticky.textContent('#handle-title'), 'Thursday');
    await sticky.locator('.cm-content').click();
    await settle();
    const renamed = 'Daily/Thursday.md';
    assert.ok(backend.files[renamed] && !backend.files[daily], 'still called Thursday');
    assert.equal((await sticky.evaluate(() => testState.calls.filter(c => c.cmd === 'set_title'))).length, 0, 'the sticky note didn’t retitle it back');

    // 11. Markdown style: front matter typed at the top isn't doubled by this window's own save.
    await main.evaluate(() => document.querySelector('[data-mode="markdown"]').click());
    await main.waitForTimeout(200);
    await main.evaluate(() => { const v = window.tinyEditor.view; v.dispatch({ changes: { from: 0, insert: '---\nmood: sunny\n---\n' } }); window.tinyEditor.flush(); });
    await settle();
    assert.equal((backend.files[renamed].raw.match(/mood: sunny/g) || []).length, 1);
    assert.ok(((await text(main)).match(/mood: sunny/g) || []).length <= 1, 'the front matter isn’t doubled');
    await main.evaluate(() => document.querySelector('[data-mode="rich"]').click());
    await settle();

    // 12. Code style keeps the selection in the text box, and typing there survives the file
    // going missing for a moment (a sync client swapping it).
    await sticky.evaluate(() => document.querySelector('[data-mode="code"]').click());
    await sticky.waitForFunction(() => !document.querySelector('#raw').hidden && document.querySelector('#raw').value.length > 0);
    await sticky.evaluate(() => { const b = document.querySelector('#raw'); b.focus(); b.setSelectionRange(2, 5); });
    await typeAfter(main, 'Fourth point.', ' Coded.');
    await flush(main);
    await sticky.waitForFunction(() => document.querySelector('#raw').value.includes('Coded.'), null, { timeout: 3000 });
    assert.deepEqual(await sticky.evaluate(() => { const b = document.querySelector('#raw'); return [b.selectionStart, b.selectionEnd]; }), [2, 5]);
    await sticky.evaluate(() => { const b = document.querySelector('#raw'); b.setSelectionRange(b.value.length, b.value.length); });
    await sticky.keyboard.type('Typed in code style.');
    const gone = backend.files[renamed];
    delete backend.files[renamed];
    await push(renamed, null);
    await emit({ paths: [renamed] });
    await settle();
    assert.ok(await sticky.evaluate(() => !document.querySelector('#note').hidden && document.querySelector('#raw').value.includes('Typed in code style.')), 'the typing is kept');
    backend.files[renamed] = gone;
    await push(renamed, gone);
    await sticky.evaluate(() => document.querySelector('#raw').blur());
    await settle();
    assert.ok(backend.files[renamed].raw.includes('Typed in code style.'));

    assert.deepEqual(errors, []);
    console.log('sync smoke: ok');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
