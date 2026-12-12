// Render the current UI with fictional notes for the README; never reads a user's notes.
// Uses the same PLAYWRIGHT_MODULE / PLAYWRIGHT_CHROMIUM_EXECUTABLE overrides as ui-smoke.cjs.
// Writes docs/screenshots/*.png.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'docs', 'screenshots');
fs.mkdirSync(out, { recursive: true });
const ui = file => pathToFileURL(path.join(__dirname, '..', 'ui', file)).href;
const min = 60e3, hour = 3600e3, day = 86400e3;

const sample = {
  topics: ['Ideas'],
  icons: { home: 'home', 'home/kitchen': 'utensils', 'home/garden': 'leaf', budget: 'wallet', ideas: 'bulb', reading: 'book', travel: 'plane', work: 'briefcase' },
  files: {
    'Kitchen remodel.md': { ago: 25 * min, raw: '---\ntopics: [Home/Kitchen, Budget]\nstarred: true\n---\nNotes from the walkthrough with the contractor. Final numbers are in [[Remodel budget]]. #decided\n\n## What we chose\n\n- [x] Keep the window where it is\n- [x] Move the sink to the island\n- [ ] Pick a tile for the backsplash\n- [ ] Order the range hood\n\n## Still open\n\nThe pantry door swings into the walkway. Options:\n\n1. Pocket door\n2. Barn door on a rail\n3. Leave it open shelving\n\n> Measure twice: the island needs **42 inches** of clearance on every side.\n' },
    'Remodel budget.md': { ago: 3 * hour, raw: '---\ntopics: [Home/Kitchen, Budget]\n---\nCabinets come in under the estimate. Counters are the swing item.\n\n- Cabinets: $9,800\n- Counters: $4,200 to $6,500\n- Labor: $7,000\n' },
    'Tile ideas.md': { ago: 2 * day, raw: '---\ntopics: [Home/Kitchen, Ideas]\nagent: claude\n---\nFive backsplash tiles that fit a warm white kitchen, with prices and links. Zellige is the favorite.\n' },
    'Garden plan.md': { ago: 5 * day, raw: '---\ntopics: [Home/Garden]\n---\nTomatoes along the south fence, herbs by the back door.\n' },
    'Book club picks.md': { ago: 8 * day, raw: '---\ntopics: [Reading]\n---\nNext month: a short novel, under 300 pages. Vote closes Friday.\n' },
    'Trip to Lisbon.md': { ago: 12 * day, raw: '---\ntopics: [Travel]\nagent: codex\n---\nA three-day plan: Alfama on foot, a day in Sintra, and the tram 28 early before the crowds.\n' },
    'Weekly review.md': { ago: 40 * min, raw: '---\ntopics: [Work]\n---\nWins, misses and next week. Linked from [[Kitchen remodel]] for the contractor call.\n' },
    'Podcast notes.md': { ago: 20 * day, raw: '---\ntopics: [Reading, Ideas]\n---\nThree ideas worth stealing from this week’s episodes.\n' },
  },
};

async function mainWindow(context, theme, mode) {
  const page = await context.newPage();
  // README screenshots show the Mac window (traffic lights drawn by macOS, so none here).
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.addInitScript(installMock, sample);
  await page.goto(ui('index.html'));
  await page.waitForSelector('.row');
  await page.evaluate(([t, m]) => { tinyThemes.select(t); tinyThemes.setMode(m); }, [theme, mode]);
  const home = page.locator('.topic-row[data-topic="Home"]');
  if (!(await page.locator('.topic-row[data-topic="Home/Kitchen"]').count())) {
    await home.hover();
    await home.locator('.chevron').click();
  }
  await page.locator('.topic-row[data-topic="Home/Kitchen"]').click();
  await page.locator('.row', { hasText: 'Kitchen remodel' }).click();
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'Kitchen remodel');
  await page.mouse.move(1, 700);
  return page;
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const context = await browser.newContext({ viewport: { width: 1120, height: 700 }, deviceScaleFactor: 2, timezoneId: 'America/Los_Angeles', locale: 'en-US' });

    let page = await mainWindow(context, 'parchment', 'light');
    await page.screenshot({ path: path.join(out, 'notes-light.png') });

    // Floating format toolbar over a selection.
    await page.locator('#editor .cm-line.cm-h2').first().dblclick();
    await page.waitForSelector('.format-bar:not([hidden])');
    await page.screenshot({ path: path.join(out, 'editing.png') });

    // Note actions menu.
    await page.evaluate(() => getSelection().removeAllRanges());
    await page.mouse.click(1100, 680);
    await page.waitForSelector('.format-bar', { state: 'hidden' });
    await page.click('#note-actions');
    await page.screenshot({ path: path.join(out, 'note-menu.png') });
    await page.keyboard.press('Escape');

    // Grouping and ordering.
    await page.click('#group');
    await page.screenshot({ path: path.join(out, 'grouping.png') });
    await page.keyboard.press('Escape');

    // Search.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('kitchen');
    await page.waitForFunction(() => /notes?/.test(document.querySelector('#result-label')?.textContent || ''));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, 'search.png') });
    await page.close();

    page = await mainWindow(context, 'midnight', 'dark');
    await page.screenshot({ path: path.join(out, 'notes-dark.png') });
    await page.close();

    // Settings window.
    const settings = await context.newPage();
    await settings.setViewportSize({ width: 780, height: 600 });
    await settings.addInitScript(installMock, sample);
    await settings.goto(ui('settings.html') + '#appearance');
    await settings.evaluate(() => { tinyThemes.select('parchment'); tinyThemes.setMode('light'); });
    await settings.waitForFunction(() => document.querySelector('#installed-version').textContent.startsWith('Version'));
    await settings.mouse.move(770, 590);
    await settings.screenshot({ path: path.join(out, 'settings.png'), fullPage: true });
    await settings.close();

    // Sticky note.
    const sticky = await context.newPage();
    await sticky.setViewportSize({ width: 340, height: 380 });
    await sticky.addInitScript(installMock, sample);
    await sticky.goto(ui('index.html') + '?note=' + encodeURIComponent('Kitchen remodel.md'));
    await sticky.evaluate(() => { tinyThemes.select('solarized'); tinyThemes.setMode('light'); });
    await sticky.waitForTimeout(400); // let color transitions finish
    await sticky.waitForFunction(() => document.querySelector('#title').textContent === 'Kitchen remodel');
    await sticky.screenshot({ path: path.join(out, 'sticky-note.png') });
    await sticky.close();

    console.log('docs screenshots written to', out);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
