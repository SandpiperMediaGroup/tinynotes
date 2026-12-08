// Ink-based vertical alignment (run scripts/alignment-check.py afterwards): screenshot each element at 4x and report each part's ink center
// relative to the element's content box center (in CSS px).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const out = require('node:path').join(__dirname, '..', 'artifacts', 'alignment');
fs.mkdirSync(out, { recursive: true });
const root = require('node:path').join(__dirname, '..');
const { installMock } = require(root + '/scripts/ui-mock.cjs');
const sample = { topics: ['Ideas'], files: {
  'Kitchen remodel.md': { ago: 25*60e3, raw: '---\ntopics: [Home/Kitchen, Budget]\nstarred: true\nagent: claude\n---\nNotes from the walkthrough. See [[Remodel budget]]. #decided\n\n## What we chose\n\n- [x] Keep the window\n- [ ] Pick a tile\n' },
  'Remodel budget.md': { ago: 3*3600e3, raw: '---\ntopics: [Home/Kitchen, Work]\n---\nCabinets.\n' },
  'Travel.md': { ago: 9*3600e3, raw: '---\ntopics: [Travel, Reading]\n---\nTrip.\n' },
}};
const theme = process.argv[2] || 'midnight', mode = process.argv[3] || 'dark';
(async () => {
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 1120, height: 700 }, deviceScaleFactor: 4 })).newPage();
  await page.addInitScript(installMock, sample);
  await page.goto(pathToFileURL(root + '/ui/index.html').href);
  await page.waitForSelector('.row');
  await page.evaluate(([t, m]) => { tinyThemes.select(t); tinyThemes.setMode(m); }, [theme, mode]);
  await page.locator('.row', { hasText: 'Kitchen remodel' }).click();
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'Kitchen remodel');
  await page.mouse.move(1, 690);
  await page.waitForTimeout(400);
  // parts: [label, containerSelector, [partSelectors]] ; '#text' = first text node
  const jobs = await page.evaluate(() => {
    const pick = (sel, n = 3) => [...document.querySelectorAll(sel)].filter(e => e.offsetParent).slice(0, n);
    const box = el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
    const text = el => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() ? 1 : 2 }); const n = w.nextNode(); if (!n) return null; const r = document.createRange(); r.selectNodeContents(n); return box(r); };
    const jobs = [];
    const add = (label, el, parts) => { const c = box(el); const cs = getComputedStyle(el); c.y += parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth); c.h -= parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth); jobs.push({ label, c, parts: parts.filter(p => p[1]) }); };
    pick('#primary-nav .nav-row').forEach((r, i) => add('nav' + i, r, [['icon', box(r.querySelector('.nav-icon'))], ['label', text(r.querySelector('.label'))], ['n', text(r.querySelector('.n'))]]));
    pick('.topic-row').forEach((r, i) => add('topic' + i, r, [['badge', box(r.querySelector('.topic-icon'))], ['label', text(r.querySelector('.label'))], ['n', text(r.querySelector('.n'))]]));
    pick('.topic-dot').forEach((d, i) => add('dot' + i, d, [['letter', text(d)]]));
    pick('.chip').forEach((c, i) => add('chip' + i, c, [['text', text(c)]]));
    pick('.add-chip', 1).forEach(c => add('addchip', c, [['text', text(c)]]));
    pick('.row-top').forEach((r, i) => add('rowtop' + i, r, [['title', text(r.querySelector('.row-title'))], ['star', r.querySelector('.row-star') && box(r.querySelector('.row-star'))], ['time', text(r.querySelector('.row-time'))]]));
    pick('.row-meta').forEach((r, i) => add('rowmeta' + i, r, [['where', text(r.querySelector('.where'))], ['agent', r.querySelector('.agent-badge') && box(r.querySelector('.agent-badge'))]]));
    pick('.group-head').forEach((r, i) => add('group' + i, r, [['label', text(r)], ['n', text(r.querySelector('.n'))]]));
    pick('.editor li.task').forEach((li, i) => { const t = text(li); add('task' + i, li, [['check', box(li.querySelector('.check'))], ['text', t]]); });
    const v = document.querySelector('.view-btn'); add('viewbtn', v, [['heading', text(document.querySelector('#heading'))], ['count', text(document.querySelector('#count'))], ['chev', box(v.querySelector('.chev'))]]);
    pick('.sidebar-heading', 1).forEach(h => add('sbhead', h, [['label', text(h)], ['plus', box(h.querySelector('.icon svg'))]]));
    const hr = document.querySelector('.head-right'); add('headright', hr, [['crumb', text(document.querySelector('#crumb'))], ...[...hr.querySelectorAll('.icon svg')].map((s, i) => ['icon' + i, box(s)])]);
    return jobs;
  });
  const full = await page.screenshot();
  fs.writeFileSync(out + '/full.png', full);
  fs.writeFileSync(out + '/jobs.json', JSON.stringify(jobs));
  await b.close();
})();
