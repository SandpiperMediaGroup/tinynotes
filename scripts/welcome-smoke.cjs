// First start (folder, look, AI apps), theme cards in Settings, and how themes paint the main window.
// Run with Playwright installed: node scripts/welcome-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'welcome-smoke');
fs.mkdirSync(out, { recursive: true });
const ui = name => pathToFileURL(path.join(__dirname, '..', 'ui', name)).href;
const sample = { topics: ['Home'], icons: {}, files: { 'Kitchen remodel.md': { ago: 1000, raw: '---\ntopics: [Home]\n---\nFinal numbers are in [[Remodel budget]].' }, 'Remodel budget.md': { ago: 5000, raw: 'Cabinets' } } };
const lum = rgb => { const c = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map(v => v / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    // A brand-new user: folder, then look, then AI apps.
    let context = await browser.newContext({ viewport: { width: 600, height: 720 }, deviceScaleFactor: 2 });
    let page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installMock, sample);
    await page.goto(ui('welcome.html') + '?noFolder=1');
    await page.waitForSelector('#step-hello:not([hidden])');
    assert.equal(await page.isHidden('#step-folder'), true, 'a new start opens on the welcome');
    assert.equal(await page.textContent('.maker-note figcaption'), 'A note from Evan');
    assert.match(await page.textContent('.maker-note'), /I read every message\./);
    await page.click('#send-feedback');
    assert.equal(await page.evaluate(() => testState.calls.some(c => c.cmd === 'open_about_link' && c.a.destination === 'feedback')), true, 'feedback opens in the browser');
    await page.screenshot({ path: path.join(out, '00-welcome.png') });
    await page.click('#hello-next');
    await page.waitForSelector('#folder-pick:not([hidden])');
    assert.equal(await page.isHidden('#step-count'), true, 'no step count on the folder step');
    await page.click('#folder-pick');
    await page.waitForSelector('#step-look:not([hidden])');
    assert.equal(await page.textContent('#step-count'), 'Step 2 of 3');
    assert.equal(await page.locator('#themes .theme-card').count(), 12);
    assert.equal(await page.locator('#themes .theme-card', { hasText: 'Riso' }).count(), 0);
    await page.click('#themes .theme-card:has-text("Harbor")');
    assert.equal(await page.evaluate(() => tinyThemes.current), 'harbor');
    await page.screenshot({ path: path.join(out, '01-look.png') });
    await page.click('#look-next');
    await page.waitForSelector('#step-ai:not([hidden]) .assistant-row');
    assert.equal(await page.locator('.assistant-apps .assistant-row').count(), 2, 'only apps found on this computer');
    assert.equal(await page.isChecked('.assistant-master input'), true, 'AI access starts on');
    assert.equal(await page.isChecked('.assistant-row:has-text("Codex") input'), true, 'Codex already on');
    await page.click('.assistant-row:has-text("Claude") .switch');
    await page.waitForSelector('#assistants-status:has-text("Claude can now use your notes")');
    assert.equal(await page.isChecked('.assistant-row:has-text("Claude") input'), true);
    await page.click('.assistant-row:has-text("Codex") .switch');
    await page.waitForSelector('#assistants-status:has-text("Codex no longer has TinyNotes")');
    await page.click('.assistant-master .switch');
    await page.waitForSelector('.assistant-apps.off');
    assert.equal(await page.isDisabled('.assistant-row:has-text("Claude") input'), true, 'app switches wait for the main switch');
    assert.equal(await page.evaluate(() => testState.assistants.on), false);
    await page.click('.assistant-master .switch');
    await page.waitForSelector('.assistant-apps:not(.off)');
    // While the app's settings change, the words beside the switch say so, and the switch waits.
    await page.evaluate(() => { testState.assistantDelay = 400; });
    await page.click('.assistant-row:has-text("Claude") .switch');
    await page.waitForSelector('.assistant-row:has-text("Claude") .assistant-state:text-is("Turning off…")');
    assert.equal(await page.isDisabled('.assistant-row:has-text("Claude") input'), true, 'the switch waits for the answer');
    await page.waitForSelector('.assistant-row:has-text("Claude") .assistant-state:text-is("Off")');
    assert.equal(await page.isChecked('.assistant-row:has-text("Claude") input'), false);
    // A change that didn't reach the file: the switch goes back to what the file says, with a reason.
    await page.evaluate(() => { testState.assistantDelay = 0; testState.assistantNoop = true; });
    await page.click('.assistant-row:has-text("Claude") .switch');
    await page.waitForSelector('#assistants-status:has-text("couldn\'t add itself to Claude")');
    assert.equal(await page.isChecked('.assistant-row:has-text("Claude") input'), false, 'the switch matches the file');
    assert.equal(await page.textContent('.assistant-row:has-text("Claude") .assistant-state'), 'Off');
    await page.evaluate(() => { testState.assistantNoop = false; });
    await page.click('#copy-setup');
    assert.match(await page.evaluate(() => window.testClipboard), /"tinynotes"/);
    await page.screenshot({ path: path.join(out, '02-ai.png') });
    await page.click('#ai-done');
    await page.waitForFunction(() => testState.calls.some(c => c.cmd === 'close_welcome'));
    assert.equal(await page.evaluate(() => localStorage.getItem('onboarded')), '1');
    await context.close();

    // Someone who set up before this: the main window marks them done, and the guide closes after the folder.
    context = await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 });
    page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installMock, sample);
    await page.goto(ui('index.html'));
    await page.waitForSelector('.row');
    assert.equal(await page.evaluate(() => localStorage.getItem('onboarded')), '1');

    // Every theme, light and dark: sidebar and page text stay readable; Snowfall adds its scene.
    for (const theme of await page.evaluate(() => tinyThemes.catalog.map(t => t.id))) {
      for (const mode of ['light', 'dark']) {
        await page.evaluate(([t, m]) => { tinyThemes.select(t); tinyThemes.setMode(m); }, [theme, mode]);
        await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fading')); // colors fade in first
        const c = await page.evaluate(() => {
          const cs = el => getComputedStyle(document.querySelector(el));
          const root = getComputedStyle(document.documentElement);
          return { side: root.getPropertyValue('--side').trim(), sideInk: cs('#sidebar').color, bg: cs('body').backgroundColor, ink: cs('body').color, list: cs('#list-pane').backgroundColor };
        });
        const hex = h => `rgb(${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)})`;
        assert.ok(ratio(c.sideInk, hex(c.side)) >= 4.5, `${theme} ${mode} sidebar text`);
        assert.ok(ratio(c.ink, c.bg) >= 4.5, `${theme} ${mode} page text`);
        assert.ok(ratio(c.ink, c.list) >= 4.5, `${theme} ${mode} list text`);
        if (['harbor', 'snowfall', 'newsprint'].includes(theme) && mode === 'light') await page.waitForTimeout(300), await page.screenshot({ path: path.join(out, `03-${theme}.png`) });
      }
    }
    await page.evaluate(() => { tinyThemes.select('snowfall'); tinyThemes.setMode('light'); });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.scene), 'snowfall');
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('#sidebar')).animationName), /snowfall/);
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.head-right')).backgroundImage), /svg/);
    await page.evaluate(() => tinyThemes.select('parchment'));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.scene), undefined);

    // Settings: theme cards and the AI apps list.
    await page.goto(ui('settings.html'));
    await page.click('.settings-nav [data-section="appearance"]');
    assert.equal(await page.locator('#themes .theme-card').count(), 12);
    assert.equal(await page.locator('.theme-card:has-text("Snowfall") .theme-kind').textContent(), 'Holiday');
    await page.screenshot({ path: path.join(out, '04-settings-themes.png') });
    await page.click('.settings-nav [data-section="agents"]');
    await page.waitForSelector('#assistants .assistant-row');
    await page.screenshot({ path: path.join(out, '05-settings-agents.png') });
    assert.deepEqual(errors, []);
    console.log('welcome smoke ok');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
