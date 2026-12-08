// UI smoke test with a mocked backend and a small sample vault.
// Run with Playwright installed: node scripts/ui-smoke.cjs
// PLAYWRIGHT_MODULE / PLAYWRIGHT_CHROMIUM_EXECUTABLE can point to an existing installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const out = path.join(__dirname, '..', 'artifacts', 'ui-smoke');
fs.mkdirSync(out, { recursive: true });

function installMock() {
  const now = Date.now();
  const day = 86400000;
  const files = {
    'Projects/Website refresh/Launch day notes.md': { m: now - 2 * 3600e3, raw: '---\nstatus: final\nowner: "[[Jo Park]]"\ntopics: [Projects/Website refresh, Launches]\nagent: claude-code\nstarred: true\n---\nEverything we decided for launch day. The [[Redirect map]] is final. #launch\n\n## Order of events\n\n- [x] Freeze content edits\n- [ ] Merge the release branch\n\n| Who | What |\n|---|---|\n| Jo | Redirects |\n\n> [!warning] Rollback\n> Sam reverts the deploy.\n' },
    'Projects/Website refresh/Redirect map.md': { m: now - 2 * day, raw: '---\ntopics: [Projects/Website refresh]\n---\n# Redirect map\n\nOld blog paths move under /journal.\n\n* `/blog/*` goes to `/journal/*`\n* `/features` goes to `/tour`\n' },
    'Daily/2026-12-07.md': { m: now - 30 * 60e3, raw: 'Walked through [[Launch day notes]] with Jo.\n' },
    'Reading/Books.md': { m: now - 40 * day, raw: '---\ntopics: [Reading]\n---\nA reading list. Nothing about launches.\n' },
  };
  const listeners = {};
  const saved = { topics: ['Ideas'], organize: null };
  if (sessionStorage.getItem('noTopics')) { for (const f of Object.values(files)) f.raw = f.raw.replace(/topics: \[[^\]]*\]\n/, ''); saved.topics = []; }
  const split = raw => {
    const m = raw.match(/^---\n([\s\S]*?)\n---\n/);
    return { fm: m ? m[1] : '', body: m ? raw.slice(m[0].length) : raw };
  };
  const props = raw => split(raw).fm.split('\n').filter(l => /^\w+:/.test(l)).map(l => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '')]; });
  const prop = (raw, k) => props(raw).find(p => p[0] === k)?.[1];
  const topicsOf = raw => (prop(raw, 'topics') || '').split(',').map(s => s.trim()).filter(Boolean);
  const stem = p => p.split('/').pop().replace(/\.md$/, '');
  const summary = p => {
    const f = files[p];
    const body = split(f.raw).body;
    const t = topicsOf(f.raw);
    const folder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const topics = saved.organize === 'folders' && folder && !t.some(x => x.toLowerCase() === folder.toLowerCase()) ? [...t, folder] : t;
    return { path: p, title: prop(f.raw, 'title') || stem(p), preview: body.split('\n').find(l => l.trim() && !l.startsWith('#'))?.replace(/\[\[|\]\]/g, '') || '',
      topics, ownTopics: t, tags: [], starred: prop(f.raw, 'starred') === 'true', agent: prop(f.raw, 'agent') || '', modified: f.m };
  };
  const all = () => Object.keys(files).map(summary).sort((a, b) => b.modified - a.modified);
  const topicList = () => {
    const names = new Map();
    const add = n => { const parts = n.split('/'); for (let i = 1; i <= parts.length; i++) { const x = parts.slice(0, i).join('/'); if (!names.has(x.toLowerCase())) names.set(x.toLowerCase(), x); } };
    saved.topics.forEach(add);
    all().forEach(n => n.topics.forEach(add));
    return [...names.values()].sort().map(name => ({ name, label: name.split('/').pop(), parent: name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : null, color: '#9a6510',
      count: all().filter(n => n.topics.some(t => t.toLowerCase() === name.toLowerCase() || t.toLowerCase().startsWith(name.toLowerCase() + '/'))).length }));
  };
  const setProp = (p, k, v) => {
    let { fm, body } = split(files[p].raw);
    const lines = fm ? fm.split('\n').filter(l => !l.startsWith(k + ':')) : [];
    if (v != null) lines.push(`${k}: ${v}`);
    files[p].raw = (lines.length ? `---\n${lines.join('\n')}\n---\n` : '') + body;
    files[p].m = Date.now();
  };
  window.testState = { files, saved, calls: [], emit: () => listeners['notes-changed']?.() };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.testClipboard = t; } } });
  window.__TAURI__ = {
    event: { listen: async (e, cb) => { listeners[e] = cb; } },
    core: { invoke: async (cmd, a = {}) => {
      testState.calls.push({ cmd, a });
      switch (cmd) {
        case 'library_state': return { chosen: true, missing: false, root: '/Users/evan/Notes', short: 'evan › Notes', noteCount: Object.keys(files).length, organize: saved.organize, isVault: true };
        case 'list_notes': return all();
        case 'list_topics': return topicList();
        case 'agent_prompt': return 'Organize my notes in /Users/evan/Notes for TinyNotes. … Don\'t move or rename files.';
        case 'set_organize': saved.organize = a.mode; return { chosen: true, missing: false, root: '/Users/evan/Notes', short: 'evan › Notes', noteCount: 4, organize: a.mode, isVault: true };
        case 'search': {
          const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
          return all().filter(n => words.every(w => (n.title + '\n' + files[n.path].raw).toLowerCase().includes(w))).map(n => {
            const body = split(files[n.path].raw).body, i = body.toLowerCase().indexOf(words[0]);
            return { path: n.path, title: n.title, topics: n.topics, score: 0, snippet: i < 0 ? { pre: n.preview, hit: '', post: '' } : { pre: body.slice(Math.max(0, i - 30), i), hit: body.slice(i, i + words[0].length), post: body.slice(i + words[0].length, i + 80) } };
          });
        }
        case 'read_note': {
          if (!files[a.path]) throw new Error('That note is gone.');
          const s = summary(a.path);
          const backlinks = all().filter(n => n.path !== a.path && files[n.path].raw.includes(`[[${s.title}]]`)).map(n => ({ path: n.path, title: n.title, topics: n.topics }));
          return { ...s, raw: files[a.path].raw, props: props(files[a.path].raw), backlinks };
        }
        case 'resolve_link': { const hit = Object.keys(files).find(p => stem(p).toLowerCase() === a.target.toLowerCase()); if (!hit) throw new Error('missing'); return hit; }
        case 'create_note': { let p = 'Untitled.md', i = 2; while (files[p]) p = `Untitled ${i++}.md`; files[p] = { m: Date.now(), raw: a.topics.length ? `---\ntopics: [${a.topics.join(', ')}]\n---\n` : '' }; return { ...summary(p), raw: files[p].raw, props: props(files[p].raw), backlinks: [] }; }
        case 'save_note': files[a.path].raw = a.raw; files[a.path].m = Date.now(); return { path: a.path, modified: files[a.path].m, notice: null };
        case 'set_title': { const np = a.path.replace(/[^/]*\.md$/, a.title + '.md'); files[np] = files[a.path]; if (np !== a.path) delete files[a.path]; files[np].m = Date.now(); return { path: np, modified: files[np].m }; }
        case 'set_note_topics': setProp(a.path, 'topics', a.topics.length ? `[${a.topics.join(', ')}]` : null); return { path: a.path, modified: files[a.path].m };
        case 'set_starred': setProp(a.path, 'starred', a.starred ? 'true' : null); return { path: a.path, modified: files[a.path].m };
        case 'trash_note': delete files[a.path]; return null;
        case 'create_topic': saved.topics.push(a.name); return topicList();
        case 'rename_topic': case 'remove_topic': return topicList();
        default: return null;
      }
    } },
  };
}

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
    assert.equal(await page.textContent('#heading'), 'Recent');
    assert.equal(await page.textContent('#count'), '4');
    // The newest note opens first.
    await page.waitForFunction(() => document.querySelector('#title').textContent === '2026-12-07');
    await page.screenshot({ path: path.join(out, '01-main.png') });

    // Topics: subtopic hidden until expanded; chevron replaces the icon on hover.
    const projects = page.locator('.topic-row[data-topic="Projects"]');
    assert.equal(await page.locator('.topic-row[data-topic="Projects/Website refresh"]').count(), 0);
    await projects.hover();
    assert.equal(await projects.locator('.chevron').isVisible(), true, 'chevron on hover');
    assert.equal(await projects.locator('.topic-icon').isVisible(), false, 'icon hidden on hover');
    await projects.locator('.chevron').click();
    await page.locator('.topic-row[data-topic="Projects/Website refresh"]').click();
    assert.equal(await page.textContent('#heading'), 'Website refresh');
    assert.equal(await page.locator('.row').count(), 2);
    await page.locator('.topic-row[data-topic="Projects"]').click();
    assert.equal(await page.locator('.row').count(), 2, 'topic shows its subtopics’ notes');

    // Search with ⌘K.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('launch day');
    await page.waitForFunction(() => document.querySelectorAll('#list .row').length === 2 && document.querySelector('#list mark'));
    assert.match(await page.textContent('#result-label'), /2 notes/);
    await page.screenshot({ path: path.join(out, '02-search.png') });
    await page.keyboard.press('Escape');

    // Open the rich note: formatted blocks, no Markdown symbols, read-only table and callout.
    await page.locator('.topic-row[data-topic="Launches"]').click();
    await page.locator('.row', { hasText: 'Launch day notes' }).click();
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Launch day notes');
    assert.equal(await page.locator('#editor h2').textContent(), 'Order of events');
    assert.equal(await page.locator('#editor li.task[data-checked="true"]').count(), 1);
    assert.equal(await page.locator('#editor .opaque table').count(), 1);
    assert.equal(await page.locator('#editor .callout-title').textContent(), 'Rollback');
    assert.ok(!(await page.locator('#editor').textContent()).includes('##'), 'no visible Markdown');
    assert.equal(await page.locator('#props').isHidden(), true, 'properties hidden by default');
    assert.equal(await page.locator('#backlinks button').count(), 1, 'linked mention from the daily note');
    await page.screenshot({ path: path.join(out, '03-note.png') });

    // Edit one paragraph: everything else is byte-for-byte unchanged.
    const before = await page.evaluate(() => testState.files['Projects/Website refresh/Launch day notes.md'].raw);
    await page.locator('#editor p').first().click({ position: { x: 3, y: 8 } });
    await page.keyboard.press('End');
    await page.keyboard.type(' Ship it.');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'save_note'), null, { timeout: 4000 });
    const after = await page.evaluate(() => testState.files['Projects/Website refresh/Launch day notes.md'].raw);
    assert.equal(after, before.replace('#launch\n', '#launch Ship it.\n'));

    // Floating toolbar on selection.
    await page.locator('#editor h2').dblclick();
    await page.waitForSelector('.format-bar:not([hidden])');
    assert.equal(await page.locator('.format-bar button').count(), 10);
    await page.screenshot({ path: path.join(out, '04-toolbar.png') });

    // Properties via ⋯.
    await page.click('#note-actions');
    await page.click('#props-toggle');
    assert.equal(await page.locator('#props').isVisible(), true);
    assert.match(await page.textContent('#props'), /status\s*final/);

    // Raw Markdown view.
    await page.click('#raw-toggle');
    assert.equal(await page.inputValue('#raw'), after);
    await page.click('#raw-toggle');
    assert.equal(await page.locator('#editor').isVisible(), true);

    // Grouping popover.
    await page.click('#group');
    await page.click('#group-field');
    await page.locator('#layout-options button', { hasText: 'Topic' }).click();
    await page.keyboard.press('Escape');
    await page.locator('.nav-row[data-view="recent"]').click();
    const heads = await page.locator('.group-head span:first-child').allTextContents();
    assert.deepEqual(heads, ['Launches', 'Projects/Website refresh', 'Reading', 'No topic']);

    // New note in a topic, Markdown shortcuts, title rename.
    await page.locator('.topic-row[data-topic="Ideas"]').click();
    await page.click('#new-note');
    await page.waitForFunction(() => document.activeElement.id === 'title');
    await page.keyboard.type('Groceries');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# Weekly');
    await page.keyboard.press('Enter');
    await page.keyboard.type('[] Milk');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bread');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Plain **bold** text');
    await page.locator('#title').click();
    await page.waitForFunction(() => testState.files['Groceries.md'] && testState.files['Groceries.md'].raw.includes('Plain'), null, { timeout: 5000 });
    const groceries = await page.evaluate(() => testState.files['Groceries.md'].raw);
    assert.equal(groceries, '---\ntopics: [Ideas]\n---\n# Weekly\n\n- [ ] Milk\n- [ ] Bread\n\nPlain **bold** text\n');
    await page.screenshot({ path: path.join(out, '05-new-note.png') });

    // Topic chips: remove and add.
    await page.locator('#add-chip').click();
    await page.keyboard.type('Read');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => testState.files['Groceries.md'].raw.includes('topics: [Ideas, Reading]'));

    // Onboarding for a vault with no topics.
    await page.evaluate(() => sessionStorage.setItem('noTopics', '1'));
    await page.reload();
    await page.waitForSelector('#onboard:not([hidden])');
    assert.equal(await page.isChecked('input[value="agent"]'), true, 'agent prompt recommended');
    await page.click('#copy-prompt');
    assert.match(await page.evaluate(() => window.testClipboard), /Don't move or rename files/);
    await page.screenshot({ path: path.join(out, '06-onboarding.png') });
    await page.check('input[value="folders"]');
    await page.click('#organize-done');
    await page.waitForSelector('#onboard', { state: 'hidden' });
    await page.waitForSelector('.topic-row[data-topic="Daily"]');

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

    assert.deepEqual(errors, []);
    console.log('ui smoke: ok, screenshots in', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
