// UI smoke test with a mocked backend and a small sample vault.
// Run with Playwright installed: node scripts/ui-smoke.cjs
// PLAYWRIGHT_MODULE / PLAYWRIGHT_CHROMIUM_EXECUTABLE can point to an existing installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'ui-smoke');
fs.mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(installMock);
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);

    // Organize choice is offered for a vault that has topics? No: this one has topics, so no card.
    await page.waitForSelector('.row');
    assert.equal(await page.locator('#onboard').isHidden(), true, 'no onboarding when topics exist');
    assert.equal(await page.locator('header').count(), 1, 'one header bar');
    assert.equal(await page.textContent('#heading'), 'All Notes');
    assert.equal(await page.locator('#count').count(), 0, 'no count in the title');
    // The newest note opens first.
    await page.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    await page.screenshot({ path: path.join(out, '01-main.png') });

    // The open note has no bar: Star and ⋯ sit top right, and "Edited" sits under the title.
    assert.equal(await page.locator('#edited').count(), 0, 'no Edited label under the title');
    assert.equal(await page.locator('.head-right').evaluate(el => getComputedStyle(el).borderBottomWidth), '0px');
    // The menu bar drives the window, and its check marks follow it.
    await page.evaluate(() => testState.menu('view:starred'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'Starred');
    await page.evaluate(() => testState.menu('view:recent'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'All Notes');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'sync_menu' && c.a.view === 'recent'));
    await page.evaluate(() => testState.menu('size-up'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ts').trim()), '1.12');
    await page.evaluate(() => testState.menu('size-reset'));
    await page.evaluate(() => testState.menu('reveal-folder'));
    assert.ok(await page.evaluate(() => testState.calls.some(c => c.cmd === 'reveal_library')));
    await page.evaluate(() => testState.menu('about'));
    assert.ok(await page.evaluate(() => testState.calls.some(c => c.cmd === 'open_settings' && c.a.section === 'about')));

    // Topics: subtopic hidden until expanded; chevron replaces the icon on hover.
    const projects = page.locator('.topic-row[data-topic="Projects"]');
    const labelWidth = el => el.evaluate(n => n.getBoundingClientRect().width);
    const topicWidth = await labelWidth(projects.locator('.label'));
    await projects.hover();
    assert.equal(await labelWidth(projects.locator('.label')), topicWidth, 'topic actions reserve space on hover');
    await projects.focus();
    await page.mouse.move(5, 700);
    assert.equal(await labelWidth(projects.locator('.label')), topicWidth, 'topic actions reserve space on focus');
    await projects.blur();
    assert.equal(await page.locator('.topic-row[data-topic="Projects/Website refresh"]').count(), 0);
    const chevBox = () => projects.locator('.chevron svg').evaluate(e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height, getComputedStyle(e).transitionProperty]; });
    const restingChev = await chevBox();
    assert.equal(await projects.locator('.chevron').evaluate(e => getComputedStyle(e).opacity), '0');
    await projects.hover();
    assert.equal(await projects.locator('.chevron').evaluate(e => getComputedStyle(e).opacity), '1', 'chevron on hover');
    assert.deepEqual(await chevBox(), restingChev, 'the chevron doesn\u2019t move or turn on hover');
    assert.equal(await projects.locator('.chevron').isVisible(), true, 'chevron on hover');
    assert.equal(await projects.locator('.topic-icon').isVisible(), false, 'icon hidden on hover');
    await projects.locator('.chevron').click();
    await page.locator('.topic-row[data-topic="Projects/Website refresh"]').click();
    assert.equal(await page.textContent('#heading'), 'Website refresh');
    assert.equal(await page.locator('.row').count(), 2);
    await page.locator('.topic-row[data-topic="Projects"]').click();
    assert.equal(await page.locator('.row').count(), 2, 'topic shows its subtopics’ notes');
    // Clicking the open topic again folds its subtopics; it stays the open view.
    const sub = page.locator('.topic-row[data-topic="Projects/Website refresh"]');
    assert.equal(await sub.count(), 1);
    await page.locator('.topic-row[data-topic="Projects"] .label').click();
    assert.equal(await sub.count(), 0, 'second click folds the subtopics');
    assert.equal(await page.textContent('#heading'), 'Projects');
    await page.locator('.topic-row[data-topic="Projects"] .label').click();
    assert.equal(await sub.count(), 1, 'third click shows them again');
    // Clicking a folded topic from another view opens it and shows its subtopics.
    await page.locator('.topic-row[data-topic="Projects"] .label').click();
    await page.locator('.topic-row[data-topic="Reading"]').click();
    await page.locator('.topic-row[data-topic="Projects"] .label').click();
    assert.equal(await page.textContent('#heading'), 'Projects');
    assert.equal(await sub.count(), 1, 'opening a topic shows its subtopics');

    // Search with ⌘K.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('launch day');
    await page.waitForFunction(() => document.querySelectorAll('#list .row').length === 2 && document.querySelector('#list mark'));
    assert.match(await page.textContent('#result-label'), /2 notes/);
    await page.screenshot({ path: path.join(out, '02-search.png') });
    await page.keyboard.press('Escape');

    // Topic icons: TinyTasks' symbols, picked from the icon in the sidebar; shown in rows too.
    const pathOf = name => `path[d="${name}"]`;
    await page.locator('.topic-row[data-topic="Launches"] .topic-icon').click();
    await page.waitForSelector('#topic-icon-menu:not([hidden])');
    assert.equal(await page.locator('#topic-icon-options button').count(), 81);
    assert.equal(await page.locator('#topic-icon-options [aria-pressed="true"]').getAttribute('data-icon'), 'hash');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(out, '02b-topic-icons.png') });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#topic-icon-menu[hidden]', { state: 'attached' });
    assert.deepEqual(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'set_topic_icon').at(-1).a), { name: 'Launches', icon: 'folder' });
    assert.equal(await page.locator('.topic-row[data-topic="Launches"] .topic-symbol path').getAttribute('d'), await page.evaluate(() => LIST_ICON_PATHS.folder.match(/d="([^"]+)"/)[1]));
    await page.evaluate(() => testState.menu('view:recent'));
    const meta = page.locator('.row', { hasText: 'Launch day notes' }).locator('.row-topic');
    // Rows show a topic's own name, with the full path on hover, and skip a parent its subtopic implies.
    assert.deepEqual(await meta.allTextContents(), ['Website refresh', 'Launches']);
    assert.equal(await meta.first().getAttribute('title'), 'Projects › Website refresh');
    assert.deepEqual(await page.evaluate(() => rowTopics(['Library', 'Library/VTM & Admin Tooling', 'library/Payments', 'Lib', 'Ideas'])),
      ['Library/VTM & Admin Tooling', 'library/Payments', 'Lib', 'Ideas']);
    assert.equal(await meta.locator('.topic-symbol').count(), 2);
    assert.equal(await page.locator('.topic-dot').count(), 0, 'no letter avatars');
    await page.screenshot({ path: path.join(out, '02c-row-topics.png') });
    // Agents show their logo, as in TinyTasks, and the star lines up with the time.
    assert.equal(await page.locator('.row', { hasText: 'Launch day notes' }).locator('.agent-badge').getAttribute('title'), 'Claude Code');
    const starBox = await page.locator('.row-star').first().boundingBox();
    const timeMid = await page.locator('.row-star').first().evaluate(s => { const t = s.parentElement.querySelector('.row-time'); const pr = document.createElement('span'); pr.style.cssText = 'display:inline-block;width:0;height:0'; t.append(pr); const base = pr.getBoundingClientRect().top; pr.remove(); return base - parseFloat(getComputedStyle(t).fontSize) * 0.29; });
    assert.ok(Math.abs(starBox.y + starBox.height / 2 - timeMid) < 1.5, `star centered on the time (${starBox.y + starBox.height / 2} vs ${timeMid})`);
    // Hovering a row swaps its time for ⋯, which opens the note's menu.
    const hovered = page.locator('.row[data-path="Projects/Website refresh/Launch day notes.md"]');
    const titleWidth = await labelWidth(hovered.locator('.row-title'));
    await hovered.hover();
    assert.equal(await labelWidth(hovered.locator('.row-title')), titleWidth, 'time and actions share a slot');
    assert.equal(await hovered.locator('.row-time').isVisible(), false);
    const [star, more] = [await hovered.locator('.row-star').boundingBox(), await hovered.locator('.row-more').boundingBox()];
    assert.ok(more.x - (star.x + star.width) < 12, 'star stays beside the ⋯');
    const rowH = (await hovered.boundingBox()).height;
    await page.mouse.move(5, 700);
    assert.equal((await hovered.boundingBox()).height, rowH, 'hover does not change row height');
    await hovered.locator('.row-time').evaluate(t => t.hidden = true);
    const withoutTime = await labelWidth(hovered.locator('.row-title'));
    await hovered.hover();
    assert.equal(await labelWidth(hovered.locator('.row-title')), withoutTime, 'no shift with time hidden');
    await hovered.locator('.row-time').evaluate(t => t.hidden = false);
    await hovered.hover();
    await hovered.locator('.row-more').click();
    await page.waitForSelector('#row-menu:not([hidden])');
    assert.equal(await hovered.locator('.row-more').getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: path.join(out, '02d-row-more.png') });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#row-menu', { state: 'hidden' });

    // Open the rich note: formatted blocks, no Markdown symbols, read-only table and callout.
    await page.locator('.topic-row[data-topic="Launches"]').click();
    await page.locator('.row', { hasText: 'Launch day notes' }).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    await page.waitForSelector('#editor .cm-line.cm-h2');
    assert.equal(await page.locator('#editor .cm-line.cm-h2').textContent(), 'Order of events');
    assert.equal(await page.locator('#editor .check[aria-checked="true"]').count(), 1);
    assert.equal(await page.locator('#editor .cm-opaque table').count(), 1);
    assert.equal(await page.locator('#editor .cm-opaque .callout-title').textContent(), 'Rollback');
    assert.ok(!(await page.locator('#editor .cm-content').textContent()).includes('##'), 'no visible Markdown');
    assert.equal(await page.locator('#props').isHidden(), true, 'properties hidden by default');
    assert.equal(await page.locator('#backlinks button').count(), 1, 'linked mention from the daily note');
    await page.screenshot({ path: path.join(out, '03-note.png') });

    // Edit one paragraph: everything else is byte-for-byte unchanged.
    const before = await page.evaluate(() => testState.files['Projects/Website refresh/Launch day notes.md'].raw);
    await page.locator('.cm-line', { hasText: 'Everything we decided' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Ship it.');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'save_note'), null, { timeout: 4000 });
    const after = await page.evaluate(() => testState.files['Projects/Website refresh/Launch day notes.md'].raw);
    assert.equal(after, before.replace('#launch\n', '#launch Ship it.\n'));

    // Floating toolbar on selection.
    await page.locator('#editor .cm-line.cm-h2').dblclick();
    await page.waitForSelector('.format-bar:not([hidden])');
    assert.equal(await page.locator('.format-bar button').count(), 10);
    await page.screenshot({ path: path.join(out, '04-toolbar.png') });

    // Properties via ⋯.
    await page.click('#note-actions');
    await page.click('#props-toggle');
    assert.equal(await page.locator('#props').isVisible(), true);
    assert.match(await page.textContent('#props'), /status\s*final/);

    // Raw Markdown view.
    // Editing style menu: rich text, Markdown and code.
    await page.click('#note-actions');
    assert.equal(await page.locator('#note-menu [data-mode="markdown"]').isVisible(), true);
    await page.click('#note-menu [data-mode="code"]');
    assert.equal(await page.inputValue('#raw'), after);
    await page.click('#note-actions');
    await page.click('#note-menu [data-mode="rich"]');
    assert.equal(await page.locator('#editor').isVisible(), true);

    // Grouping popover.
    await page.click('#group');
    await page.click('#group-field');
    await page.locator('#layout-options button', { hasText: 'Topic' }).click();
    await page.keyboard.press('Escape');
    await page.locator('.nav-row[data-view="recent"]').click();
    // Each note sits in one group (its first topic), and No topic stays last either way.
    const heads = () => page.locator('.group-head .group-label').allTextContents();
    assert.deepEqual(await heads(), ['Projects › Website refresh', 'Reading', 'No topic']);
    assert.equal(await page.locator('.row').count(), 4, 'no note shows twice');
    // A row leaves out the topic its group already names, but keeps its other topics.
    assert.deepEqual(await page.locator('.row', { hasText: 'Launch day notes' }).locator('.row-topic').allTextContents(), ['Launches']);
    assert.equal(await page.locator('.row', { has: page.locator('.row-title', { hasText: 'Redirect map' }) }).locator('.row-topic').count(), 0);
    await page.click('#group'); await page.click('#group-direction'); await page.keyboard.press('Escape');
    assert.deepEqual(await heads(), ['Reading', 'Projects › Website refresh', 'No topic']);
    await page.click('#group'); await page.click('#group-direction'); await page.keyboard.press('Escape');
    // Groups fold, and stay folded.
    await page.locator('.group-head', { hasText: 'Reading' }).click();
    assert.equal(await page.locator('.row').count(), 3);
    assert.equal(await page.locator('.group-head', { hasText: 'Reading' }).getAttribute('aria-expanded'), 'false');
    await page.locator('.group-head', { hasText: 'Reading' }).click();
    assert.equal(await page.locator('.row').count(), 4);
    // Inside a topic, grouping by topic groups by its subtopics, not one flat list.
    await page.locator('.topic-row[data-topic="Projects"]').click();
    assert.deepEqual(await heads(), ['Website refresh']);
    assert.equal(await page.locator('.row').count(), 2);
    // A topic with no subtopics groups its notes by their other topics, and the row leaves out
    // both the topic you're in and the group's topic.
    await page.locator('.topic-row[data-topic="Launches"]').click();
    assert.deepEqual(await heads(), ['Website refresh']);
    assert.equal(await page.locator('.row .row-topic').count(), 0);
    await page.locator('.nav-row[data-view="recent"]').click();

    // Display properties hide parts of each row.
    await page.click('#display');
    await page.click('#display-menu [data-property="preview"]');
    assert.equal(await page.locator('.row-preview').count(), 0);
    await page.click('#display-menu [data-property="preview"]');
    await page.screenshot({ path: path.join(out, '04b-display.png') });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.row-preview').count(), 4);

    // New note in a topic, Markdown shortcuts, title rename.
    // The sidebar's Create new row makes it; hover must not move anything or change the text's weight.
    await page.locator('.topic-row[data-topic="Ideas"]').click();
    const createNewLook = () => page.evaluate(() => { const b = document.getElementById('create-new'), r = b.getBoundingClientRect(), n = document.querySelector('#primary-nav .nav-row').getBoundingClientRect();
      return [r.x, r.y, r.width, r.height, n.y, getComputedStyle(b).fontWeight, b.textContent.trim(), getComputedStyle(b).cursor]; });
    const createNewBefore = await createNewLook();
    assert.equal(createNewBefore[6], 'New note');
    assert.equal(createNewBefore[7], 'pointer');
    await page.hover('#create-new');
    assert.deepEqual(await createNewLook(), createNewBefore);
    // Pointing at it fades the + into the app's own mark.
    await page.waitForFunction(() => ['.plus', '.mark'].map(c => getComputedStyle(document.querySelector('#create-new ' + c)).opacity).join() === '0,1');
    // A press shrinks it a touch, like the apps' other buttons.
    await page.mouse.down();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('create-new')).scale === '0.97');
    await page.mouse.up();

    await page.waitForFunction(() => document.activeElement.id === 'title');
    await page.keyboard.type('Groceries');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# Weekly');
    await page.keyboard.press('Enter');
    await page.keyboard.type('[] Milk');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bread');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // Enter on an empty item ends the list
    await page.keyboard.type('Plain **bold** text');
    await page.locator('#title').click();
    await page.waitForFunction(() => testState.files['Groceries.md'] && testState.files['Groceries.md'].raw.includes('Plain'), null, { timeout: 5000 });
    const groceries = await page.evaluate(() => testState.files['Groceries.md'].raw);
    assert.equal(groceries, '---\ntopics: [Ideas]\n---\n# Weekly\n- [ ] Milk\n- [ ] Bread\n\nPlain **bold** text');
    await page.screenshot({ path: path.join(out, '05-new-note.png') });

    // Topic chips: remove and add.
    await page.locator('#add-chip').click();
    await page.keyboard.type('Read');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => testState.files['Groceries.md'].raw.includes('topics: [Ideas, Reading]'));
    // Hovering a chip shows its x without moving or restyling anything, and the x removes the topic.
    const chipBoxes = () => page.$$eval('#chips > *', els => els.map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    const chipLook = () => page.$eval('.chip', c => { const s = getComputedStyle(c.querySelector('.open')); return [s.color, s.fontWeight]; });
    const restBoxes = await chipBoxes(), restLook = await chipLook();
    await page.locator('.chip').first().hover();
    await page.waitForTimeout(250);
    assert.deepEqual(await chipBoxes(), restBoxes, 'hovering a topic chip moves nothing');
    assert.deepEqual(await chipLook(), restLook, 'hovering a topic chip keeps its text style');
    assert.equal(await page.locator('.chip .x').first().evaluate(x => getComputedStyle(x).opacity), '1');
    await page.screenshot({ path: path.join(out, '05b-chip-hover.png'), clip: await page.locator('#chips').boundingBox().then(b => ({ x: b.x - 8, y: b.y - 8, width: b.width + 16, height: b.height + 16 })) });
    await page.locator('.chip .x').first().click();
    await page.waitForFunction(() => testState.files['Groceries.md'].raw.includes('topics: [Reading]'));

    // Double-clicking empty list space starts a note, and empty sidebar space a topic.
    const notesBefore = Object.keys(await page.evaluate(() => testState.files)).length;
    const box = await page.locator('#list-pane').boundingBox();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height - 20);
    await page.waitForFunction(n => Object.keys(testState.files).length > n, notesBefore);
    await page.waitForFunction(() => document.activeElement.id === 'title' && document.getElementById('title').textContent === '');
    assert.equal(await page.locator('#backlinks').isHidden(), true, 'no linked mentions on a new note');
    await page.screenshot({ path: path.join(out, '05a-new-note.png') });
    const side = await page.locator('#sidebar').boundingBox();
    await page.mouse.dblclick(side.x + side.width / 2, side.y + side.height - 20);
    await page.waitForSelector('#sidebar input');
    await page.keyboard.press('Escape');

    // Before a folder is chosen, only the "Open your notes" card shows.
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?noFolder=1');
    await page.waitForSelector('#onboard:not([hidden]) #open-welcome');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'open_welcome'));
    for (const sel of ['#title-label', '#new-note', '#search-toggle', '#sidebar']) {
      assert.equal(await page.locator(sel).evaluate(el => getComputedStyle(el).visibility), 'hidden', `${sel} hidden before a folder`);
    }
    await page.keyboard.press('Meta+n');
    assert.equal(await page.locator('#note').isHidden(), true, 'no new note before a folder');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, '05b-no-folder.png') });
    // Picking a folder in the welcome window brings up the notes here.
    await page.evaluate(() => { testState.picked = true; testState.fire('library-switched'); });
    await page.waitForSelector('#onboard', { state: 'hidden' });
    await page.waitForSelector('.row');
    assert.equal(await page.evaluate(() => document.body.classList.contains('no-folder')), false);

    // A vault with no topics opens the guide in its own window; the main window stays as it is.
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?noTopics=1');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'open_welcome'));
    assert.equal(await page.locator('#onboard').isHidden(), true);
    // The guide window.
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'welcome.html')).href + '?noTopics=1');
    await page.waitForSelector('#organize:not([hidden])');
    assert.equal(await page.isChecked('input[value="agent"]'), true, 'agent prompt recommended');
    await page.click('#copy-prompt');
    assert.match(await page.evaluate(() => window.testClipboard), /Don't move or rename files/);
    await page.screenshot({ path: path.join(out, '06-onboarding.png') });
    await page.check('input[value="folders"]');
    await page.click('#organize-done');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'close_welcome'));
    assert.ok(await page.evaluate(() => testState.calls.some(c => c.cmd === 'set_organize' && c.a.mode === 'folders')));
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'welcome.html')).href + '?noFolder=1');
    await page.waitForSelector('#folder-pick:not([hidden])');
    await page.screenshot({ path: path.join(out, '06b-welcome-folder.png') });
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href);
    await page.waitForSelector('.topic-row');

    // Notices are a small toast at the bottom: nothing in the window moves.
    await page.evaluate(() => testState.menu('view:recent'));
    await page.locator('.row').first().click();

    // Wide width is one switch for every note, from the ⋯ menu or View > Wide Width.
    await page.setViewportSize({ width: 1700, height: 760 });
    const regular = (await page.locator('#note').boundingBox()).width;
    assert.ok(regular <= 760, 'notes keep the reading width by default');
    await page.click('#note-actions');
    await page.click('#wide-toggle');
    const wide = (await page.locator('#note').boundingBox()).width;
    assert.ok(wide > 900, 'wide width fills the pane');
    await page.screenshot({ path: path.join(out, '06d-wide.png') });
    await page.locator('.row').nth(1).click();
    assert.equal((await page.locator('#note').boundingBox()).width, wide, 'every note opens wide');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'sync_menu' && c.a.wide === true));
    await page.click('#note-actions');
    assert.equal(await page.getAttribute('#wide-toggle', 'aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await page.evaluate(() => testState.menu('toggle-wide'));
    assert.equal((await page.locator('#note').boundingBox()).width, regular, 'off again: regular width');
    await page.setViewportSize({ width: 1200, height: 760 });
    await page.locator('.row').first().click();
    const listTop = (await page.locator('#list-pane').boundingBox()).y;
    await page.click('#note-actions');
    await page.click('#trash-note');
    await page.waitForSelector('#notice.show');
    const toast = await page.locator('#notice').boundingBox();
    assert.equal((await page.locator('#list-pane').boundingBox()).y, listTop, 'toast pushes nothing down');
    assert.ok(toast.y > 600 && toast.width < 460, 'toast sits at the bottom and is small');
    await page.screenshot({ path: path.join(out, '06c-toast.png') });
    await page.click('#notice');
    await page.waitForSelector('#notice:not(.show)');

    // Dark theme renders.
    await page.evaluate(() => tinyThemes.setMode('dark'));
    await page.screenshot({ path: path.join(out, '07-dark.png') });

    // Sticky note window.
    const sticky = await context.newPage();
    await sticky.addInitScript(installMock);
    await sticky.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?note=' + encodeURIComponent('Projects/Website refresh/Launch day notes.md'));
    await sticky.setViewportSize({ width: 340, height: 360 });
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    assert.equal(await sticky.locator('header').isHidden(), true);
    assert.equal(await sticky.locator('#note-handle').isVisible(), true);
    await sticky.screenshot({ path: path.join(out, '08-sticky.png') });

    // The + beside the X (at the other end of the strip) makes a new sticky note in the same
    // topics; so does Cmd/Ctrl+N. A new sticky note opens blank with the caret in the title.
    assert.equal(await sticky.locator('#new-sticky').isVisible(), true);
    await sticky.click('#new-sticky');
    await sticky.waitForFunction(() => testState.calls.some(c => c.cmd === 'new_sticky'));
    const made = await sticky.evaluate(() => testState.calls.find(c => c.cmd === 'new_sticky').a);
    assert.ok(Array.isArray(made.topics) && made.topics.length > 0, 'new sticky keeps the topics');
    await sticky.click('#title');
    await sticky.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+n');
    await sticky.waitForFunction(() => testState.calls.filter(c => c.cmd === 'new_sticky').length === 2);
    // Stickies: only shows while a note is open as a sticky note, and lists those notes.
    assert.equal(await page.locator('.nav-row[data-view="stickies"]').count(), 0, 'hidden with no sticky notes open');
    const [stuckPath, stuckTitle] = await page.evaluate(() => { const r = document.querySelector('.row'); return [r.dataset.path, r.querySelector('.row-title').textContent]; });
    await page.evaluate(p => { testState.openStickies = [p]; testState.fire('stickies-changed'); }, stuckPath);
    await page.waitForSelector('.nav-row[data-view="stickies"]');
    assert.deepEqual(await page.locator('#primary-nav .label').allTextContents().then(l => l.slice(0, 2)), ['All Notes', 'Stickies']);
    assert.equal(await page.locator('.nav-row[data-view="stickies"] .n').textContent(), '1');
    await page.locator('.nav-row[data-view="stickies"]').click();
    assert.deepEqual(await page.locator('.row .row-title').allTextContents(), [stuckTitle]);
    await page.screenshot({ path: path.join(out, '09-open-as-stickies.png') });
    // Right-click Stickies to hide every sticky note; an eye shows they're hidden and brings them back.
    assert.equal(await page.locator('.stickies-eye').count(), 0);
    await page.locator('.nav-row[data-view="stickies"]').click({ button: 'right' });
    assert.equal(await page.locator('#stickies-menu button').textContent(), 'Hide sticky notes');
    await page.locator('#stickies-menu button').click();
    await page.waitForSelector('.nav-row[data-view="stickies"] .stickies-eye');
    assert.equal(await page.evaluate(() => testState.stickiesHidden), true);
    await page.screenshot({ path: path.join(out, '09b-stickies-hidden.png') });
    await page.locator('.nav-row[data-view="stickies"]').click({ button: 'right' });
    assert.equal(await page.locator('#stickies-menu button').textContent(), 'Show sticky notes');
    await page.keyboard.press('Escape');
    await page.locator('.stickies-eye').click();
    await page.waitForFunction(() => !document.querySelector('.stickies-eye'));
    assert.equal(await page.evaluate(() => testState.stickiesHidden), false);
    await page.evaluate(() => { testState.openStickies = []; testState.fire('stickies-changed'); });
    await page.waitForFunction(() => !document.querySelector('.row'));
    await page.locator('.nav-row[data-view="recent"]').click();
    assert.equal(await page.locator('.nav-row[data-view="stickies"]').count(), 0, 'gone once the last sticky note closes');

    const fresh = await context.newPage();
    await fresh.addInitScript(installMock);
    await fresh.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + '?note=' + encodeURIComponent('Projects/Website refresh/Launch day notes.md') + '&fresh=1');
    await fresh.waitForFunction(() => document.activeElement?.id === 'title' && document.querySelector('#title').textContent === '');
    assert.equal(new URL(fresh.url()).searchParams.has('fresh'), false, 'reloading a new sticky shows it as it is');
    await fresh.close();

    assert.deepEqual(errors, []);
    console.log('ui smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
