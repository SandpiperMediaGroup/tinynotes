// Smoke test for going from note to note: links, new notes, trash, find, menus by keyboard, coming
// back to a note, and renamed files. Run with Playwright installed: node scripts/flow-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const lines = n => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the note${i % 9 ? '' : ', a longer one that wraps because it says rather more than the others do, twice over, and then some more'}.`).join('\n\n') + '\n';
const files = {
  'Links.md': { ago: 5 * 60e3, raw: 'Go to [[Plan]] or [[Not yet]].\n\nThe [web](https://example.com) and [a file](Plan.md).\n' },
  'Long.md': { ago: 6 * 60e3, raw: lines(120) },
  'Plan.md': { ago: 7 * 60e3, raw: 'The plan.\n' },
  'Topics.md': { ago: 8 * 60e3, raw: '---\ntopics: [Work/Alpha, Home, Reading list, Garden plans, Travel ideas]\n---\nMany topics.\n' },
  'Star.md': { ago: 9 * 60e3, raw: '---\nstarred: true\n---\nStarred.\n' },
  'Old.md': { ago: 86400e3 * 3, raw: 'Old.\n' },
};

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  const ui = pathToFileURL(path.join(__dirname, '..', 'ui')).href;
  const open = async (query = '', viewport = { width: 1200, height: 760 }) => {
    const page = await (await browser.newContext({ viewport })).newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(String(e.stack)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock, { files, topics: ['Work', 'Work/Alpha', 'Home'] });
    await page.goto(`${ui}/index.html${query}`);
    await page.waitForFunction(() => document.querySelector('#title').textContent);
    return page;
  };
  try {
    const page = await open();
    const at = name => page.waitForFunction(n => document.querySelector('#title').textContent === n, name, { timeout: 3000 });
    const row = name => page.locator(`.row[data-path="${name}.md"]`).first();
    const go = async name => { await row(name).click(); await at(name); };
    const has = p => page.evaluate(p => !!testState.files[p], p);
    const notice = () => page.locator('#notice.show');
    const calls = cmd => page.evaluate(c => testState.calls.filter(x => x.cmd === c).map(x => x.a), cmd);

    // 1. A link opens even when the caret is on its line. A drag from it selects text.
    const wiki = t => page.locator('.cm-wikilink', { hasText: t });
    await page.locator('.cm-line').first().click({ position: { x: 5, y: 8 } });
    await wiki('Plan').click();
    await at('Plan');
    await go('Links');
    const box = await wiki('Plan').boundingBox();
    await page.mouse.move(box.x + 4, box.y + 8); await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 8, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#title').textContent(), 'Links');
    assert.ok(await page.evaluate(() => !tinyEditor.view.state.selection.main.empty));
    await page.locator('.cm-link', { hasText: 'web' }).click();
    await page.waitForTimeout(50);
    assert.equal((await calls('open_link')).at(-1).url, 'https://example.com');
    await page.locator('.cm-link', { hasText: 'a file' }).click();
    await at('Plan');

    // 3. A link to a note that doesn't exist offers to create it.
    await go('Links');
    await wiki('Not yet').click();
    await notice().getByRole('button', { name: 'Create note' }).click();
    await at('Not yet');
    assert.ok(await has('Not yet.md'));

    // 2, 6. A new note shows a faint "Untitled", with the caret in it, and goes if it's left empty.
    const faint = () => page.evaluate(() => getComputedStyle(document.querySelector('#title'), '::before').content);
    await page.click('#create-new');
    await page.waitForFunction(() => document.activeElement.id === 'title');
    assert.equal(await page.locator('#title').textContent(), '');
    assert.equal(await faint(), '"Untitled"');
    assert.ok(await page.evaluate(() => document.querySelector('#title').getBoundingClientRect().height > 20));
    await page.keyboard.type('Ab');
    assert.equal(await faint(), 'none');
    await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
    assert.equal(await faint(), '"Untitled"', 'it comes back when the title is emptied');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.equal(await faint(), '"Untitled"', 'it stays while writing below');
    await page.click('#create-new');
    await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(() => Object.keys(testState.files).filter(p => /Untitled/.test(p))), ['Untitled.md'], 'an empty new note is used again');
    await go('Plan');
    await page.waitForFunction(() => !testState.files['Untitled.md']);
    await page.waitForFunction(() => !document.querySelector('.row[data-path="Untitled.md"]'));
    assert.equal(await notice().getByText(/moved or deleted/).count(), 0);
    // With anything in it, it stays.
    await page.click('#create-new');
    await page.waitForFunction(() => document.activeElement.id === 'title');
    await page.keyboard.press('Enter'); await page.keyboard.type('Milk');
    await go('Plan');
    assert.equal(await page.evaluate(() => testState.files['Untitled.md'].raw), 'Milk');
    await page.evaluate(() => { delete testState.files['Untitled.md']; return refresh(); });

    // 7. A new note shows in the list from Starred, and when its group is folded.
    await page.click('[data-view="starred"]');
    await page.click('#create-new');
    await page.waitForSelector('.row[data-path="Untitled.md"][aria-selected="true"]');
    await go('Plan');
    await page.locator('.group-head').first().click();
    await page.waitForFunction(() => !document.querySelector('.row[data-path="Plan.md"]'));
    await page.click('#create-new');
    await page.waitForSelector('.row[data-path="Untitled.md"][aria-selected="true"]');
    await go('Plan');

    // 4. Trash opens the next note, and Undo brings the note back.
    await go('Long');
    await page.click('#note-actions'); await page.click('#trash-note');
    await at('Plan');
    assert.equal(await has('Long.md'), false);
    await notice().getByRole('button', { name: 'Undo' }).click();
    await at('Long');
    assert.ok(await has('Long.md'));
    // Trashing another note leaves the open one alone.
    await row('Old').click({ button: 'right' });
    await page.click('#row-menu [data-action="trash"]');
    await page.waitForFunction(() => !testState.files['Old.md']);
    assert.equal(await page.locator('#title').textContent(), 'Long');
    await notice().getByRole('button', { name: 'Undo' }).click();
    await page.waitForFunction(() => !!testState.files['Old.md']);
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#title').textContent(), 'Long');

    // 9. Coming back to a note: same place, same caret, and undo still works.
    await page.evaluate(() => { document.querySelector('#note-pane').scrollTop = 2600; });
    await page.waitForTimeout(150);
    const text = await page.evaluate(() => [...document.querySelectorAll('.cm-line')].find(l => /^Line \d+ of the note\.$/.test(l.textContent) && l.getBoundingClientRect().top > 300).textContent);
    const b = await page.getByText(text, { exact: true }).boundingBox();
    await page.mouse.click(b.x + 30, b.y + b.height / 2);
    await page.keyboard.press('End'); await page.keyboard.type(' Added');
    await page.waitForTimeout(100);
    const where = () => page.locator('.cm-line', { hasText: `${text} Added` }).boundingBox().then(b => Math.round(b.y));
    const y = await where();
    await go('Plan');
    assert.equal(await page.evaluate(() => document.querySelector('#note-pane').scrollTop), 0);
    await go('Long');
    await page.waitForTimeout(150);
    assert.ok(Math.abs(await where() - y) <= 2, `same place: ${await where()} vs ${y}`);
    await page.evaluate(() => { testState.files['Long.md'].raw = 'New first line.\n\n' + testState.files['Long.md'].raw; });
    await go('Plan'); await go('Long');
    // 8. Enter on the note in the list goes on writing there.
    await row('Long').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#editor').contains(document.activeElement));
    await page.keyboard.type('!');
    assert.ok((await page.evaluate(() => tinyEditor.markdown())).includes(`${text} Added!`));
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
    const undone = await page.evaluate(() => tinyEditor.markdown());
    assert.ok(undone.startsWith('New first line.') && !undone.includes('Added'), 'undo goes on from before, and keeps what changed elsewhere');

    // 5, 13. Ctrl+F finds in the note, in Code style too, which has one scrollbar.
    const mod = await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+f`);
    await page.waitForFunction(() => document.activeElement.id === 'find-input');
    await page.keyboard.type('line 11 ');
    await page.waitForFunction(() => document.querySelector('#find-count').textContent === '1 of 1');
    await page.keyboard.press('Escape');
    await page.evaluate(() => runMenu('mode:code'));
    await page.waitForSelector('#raw:focus');
    assert.ok(await page.evaluate(() => { const r = document.querySelector('#raw'); return r.scrollHeight <= r.clientHeight && r.clientHeight > 2000; }), 'the text box is as tall as its text');
    await page.keyboard.press(`${mod}+f`);
    await page.keyboard.type('line 110');
    await page.waitForFunction(() => document.querySelector('#find-count').textContent === '1 of 1');
    const mark = page.locator('#raw-marks .cm-find-current');
    assert.equal(await mark.textContent(), 'Line 110');
    const mb = await mark.boundingBox();
    assert.ok(mb.y > 60 && mb.y < 740, 'the match is scrolled to');
    await page.fill('#replace-input', 'Row 110');
    await page.click('#replace-one');
    assert.ok((await page.inputValue('#raw')).includes('Row 110 of'));
    await page.fill('#find-input', 'of the note'); await page.fill('#replace-input', 'here');
    await page.click('#replace-all');
    assert.ok(!(await page.inputValue('#raw')).includes('of the note'));
    await page.locator('#raw').focus(); await page.keyboard.press('Control+z');
    assert.ok((await page.inputValue('#raw')).includes('of the note'), 'one undo takes Replace all back');
    await page.keyboard.press(`${mod}+f`); await page.keyboard.press('Escape');
    await page.waitForSelector('#raw:focus');
    await page.evaluate(() => runMenu('mode:rich'));
    await page.waitForSelector('#raw', { state: 'hidden' });

    // 8. Arrow keys in menus, and Escape goes back to where the menu came from.
    const focus = () => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.mode || document.activeElement.dataset.action || document.activeElement.dataset.path);
    await page.click('#note-actions');
    assert.equal(await focus(), 'sticky-open');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focus(), 'copy-note');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    assert.equal(await focus(), 'trash-note', 'around to the last');
    await page.keyboard.press('Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
    assert.equal(await focus(), 'rich', 'the styles are one stop');
    await page.keyboard.press('ArrowRight');
    assert.equal(await focus(), 'markdown');
    await page.keyboard.press('Escape');
    assert.equal(await focus(), 'note-actions');
    await row('Plan').click({ button: 'right' });
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => /starred: true/.test(testState.files['Plan.md'].raw));
    await page.waitForTimeout(100);
    assert.equal(await focus(), 'Plan.md', 'back on the row');

    // 11. The open note's file is renamed outside: it stays open under its new name.
    await go('Plan');
    await page.locator('.cm-line').first().click();
    await page.evaluate(() => {
      testState.files['The plan.md'] = testState.files['Plan.md']; delete testState.files['Plan.md'];
      testState.fire('notes-changed', { paths: ['Plan.md', 'The plan.md'], renamed: ['Plan.md', 'The plan.md'] });
    });
    await at('The plan');
    assert.ok(await page.evaluate(() => document.querySelector('#editor').contains(document.activeElement)));

    // 14. Many topics on a row, and a new subtopic under its parent.
    assert.deepEqual(await row('Topics').locator('.row-topic').allTextContents(), ['Alpha', 'Home']);
    assert.equal(await row('Topics').locator('.more-topics').textContent(), '+3');
    await page.evaluate(() => inlineTopicInput({ parent: 'Work' }));
    const input = await page.locator('#topic-nav .rename-input').boundingBox(), parent = await page.locator('.topic-row[data-topic="Work"]').boundingBox(), child = await page.locator('.topic-row[data-topic="Work/Alpha"]').boundingBox();
    assert.ok(input.y >= parent.y + parent.height - 1 && input.y < child.y && input.x > parent.x + 10);
    await page.keyboard.type('Beta'); await page.keyboard.press('Enter');
    await page.waitForSelector('.topic-row[data-topic="Work/Beta"]');
    assert.equal(await page.locator('.rename-input').count(), 0);

    // Sticky notes: the toolbar fits, Ctrl+F works, and a missing note can be created.
    const sticky = await open('?note=Links.md', { width: 340, height: 360 });
    await sticky.locator('.cm-line', { hasText: 'Go to' }).dblclick({ position: { x: 5, y: 8 } });
    await sticky.waitForSelector('.format-bar:not([hidden])');
    const bar = await sticky.locator('.format-bar').boundingBox();
    assert.ok(bar.x >= 8 && bar.x + bar.width <= 332);
    await sticky.keyboard.press(`${mod}+f`);
    await sticky.waitForFunction(() => document.activeElement.id === 'find-input');
    const fb = await sticky.locator('#find-bar').boundingBox();
    assert.ok(fb.x >= 0 && fb.x + fb.width <= 340);
    await sticky.keyboard.press('Escape');
    await sticky.locator('.cm-wikilink', { hasText: 'Not yet' }).click();
    await sticky.locator('#notice.show button').click();
    await sticky.waitForFunction(() => testState.calls.some(c => c.cmd === 'open_sticky' && c.a.path === 'Not yet.md'));
    // A new sticky note closed with nothing in it goes away.
    const fresh = await open('?note=Links.md', { width: 340, height: 360 });
    await fresh.evaluate(async () => { const d = await __TAURI__.core.invoke('create_note', { title: 'Untitled', topics: [] }); showNote(d, { fresh: true }); await closeSticky(); });
    assert.ok(await fresh.evaluate(() => !testState.files['Untitled.md'] && testState.calls.some(c => c.cmd === 'close_note')));

    // 10. The welcome's button is in sight at the window's own size, and the question about
    // organizing comes up once for a folder.
    const welcome = await (await browser.newContext({ viewport: { width: 600, height: 720 } })).newPage();
    await welcome.addInitScript(installMock);
    await welcome.goto(`${ui}/welcome.html?noFolder`);
    await welcome.waitForSelector('#step-hello:not([hidden])');
    assert.ok(await welcome.evaluate(() => { const m = document.querySelector('.welcome-body'); return m.scrollHeight <= m.clientHeight && document.querySelector('#hello-next').getBoundingClientRect().bottom < innerHeight; }));
    const start = await (await browser.newContext()).newPage();
    await start.addInitScript(installMock);
    const asked = async () => { await start.goto(`${ui}/index.html?noTopics`); await start.waitForTimeout(300); return start.evaluate(() => testState.calls.filter(c => c.cmd === 'open_welcome').length); };
    assert.equal(await asked(), 1);
    assert.equal(await asked(), 0);

    assert.deepEqual(errors, []);
    console.log('flow smoke: ok');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e.stack); process.exit(1); });
