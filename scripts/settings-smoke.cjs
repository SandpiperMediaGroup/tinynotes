// Settings window: a sidebar of sections, the chosen section beside it.
// Run with Playwright installed: node scripts/settings-smoke.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

const out = path.join(__dirname, '..', 'artifacts', 'settings-smoke');
fs.mkdirSync(out, { recursive: true });
const url = pathToFileURL(path.join(__dirname, '..', 'ui', 'settings.html')).href;
const sample = { topics: [], icons: {}, files: { 'A.md': { ago: 1000, raw: 'Hello' } } };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 780, height: 600 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(installMock, sample);
    const visible = () => page.evaluate(() => [...document.querySelectorAll('.settings-page')].filter(p => !p.hidden).map(p => p.id));
    const current = () => page.getAttribute('.settings-nav [aria-current="page"]', 'data-section');

    // First open shows the first section, and only one section at a time.
    await page.goto(url);
    assert.deepEqual(await visible(), ['folder-page']);
    assert.equal(await current(), 'folder');

    // Clicking a section shows it.
    await page.click('.settings-nav [data-section="shortcuts"]');
    assert.deepEqual(await visible(), ['shortcuts-page']);
    assert.equal(await current(), 'shortcuts');
    assert.ok(await page.isVisible('text=Search every note'));

    // Arrow keys move between sections.
    assert.ok(await page.evaluate(() => ['Escape', 'ArrowDown'].every(key =>
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true })))));
    assert.equal(await current(), 'shortcuts');
    assert.equal(await page.locator('#win-controls button[title]').count(), 0);
    await page.keyboard.press('ArrowDown');
    assert.equal(await current(), 'agents');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await current(), 'appearance');

    // Reopening Settings returns to the last section.
    await page.reload();
    assert.equal(await current(), 'appearance');

    // Recording: the microphone, and the speech model's download.
    await page.addInitScript(() => { testState.speech = { available: true, installed: false, name: 'Parakeet v3', size: 660163211, downloading: false, progress: 0, error: '' }; });
    await page.reload();
    await page.click('.settings-nav [data-section="recording"]');
    await page.selectOption('#microphone', { label: 'Studio microphone' });
    assert.deepEqual(await page.evaluate(() => testState.calls.find(c => c.cmd === 'set_microphone').a), { id: 'a' });
    assert.equal(await page.textContent('#speech-status'), 'Parakeet v3, 660 MB');
    // The hotkey: off, chosen, refused, turned off.
    const hotkey = async want => { await page.waitForFunction(w => document.querySelector('#hotkey').textContent === w, want); };
    await hotkey('Off');
    await page.click('#hotkey-set');
    await hotkey('Press the keys');
    await page.keyboard.press('r');
    await hotkey('Add Ctrl or Alt');
    await page.keyboard.press('Control+Alt+r');
    await hotkey('Ctrl + Alt + R');
    assert.equal(await page.evaluate(() => testState.hotkey), 'Control+Alt+KeyR');
    await page.evaluate(() => { testState.hotkeyError = 'Those keys can’t be used. Another app may have them.'; });
    await page.click('#hotkey-set');
    await page.keyboard.press('F9');
    await page.getByText('Another app may have them.').waitFor();
    await hotkey('Ctrl + Alt + R');
    await page.evaluate(() => { testState.hotkeyError = null; });
    await page.click('#hotkey-set');
    await page.keyboard.press('Escape');
    await hotkey('Ctrl + Alt + R');
    assert.equal(await page.evaluate(() => testState.calls.some(c => c.cmd === 'close_settings')), false, 'Escape only ends the choosing');
    // The snipper's keys, on their own.
    await page.click('#snip-hotkey-set');
    await page.keyboard.press('Control+Alt+s');
    await page.waitForFunction(() => document.querySelector('#snip-hotkey').textContent === 'Ctrl + Alt + S');
    assert.deepEqual(await page.evaluate(() => [testState.hotkey, testState.snipKeys]), ['Control+Alt+KeyR', 'Control+Alt+KeyS']);
    await hotkey('Ctrl + Alt + R');
    await page.click('#hotkey-off');
    await hotkey('Off');
    assert.equal(await page.textContent('#snip-hotkey'), 'Ctrl + Alt + S');
    await page.click('#speech-locate');
    await page.getByText('Parakeet v3, from “parakeet-v3-int8”').waitFor();
    assert.equal(await page.textContent('#speech-action'), 'Stop using');
    assert.equal(await page.isVisible('#speech-locate'), false);
    await page.evaluate(() => testState.fire('speech', Object.assign(testState.speech, { installed: false, located: null })));
    await page.click('#speech-action');
    const speech = s => page.evaluate(s => testState.fire('speech', Object.assign(testState.speech, s)), s);
    await speech({ downloading: true, progress: .5 });
    assert.equal(await page.textContent('#speech-status'), 'Downloading, 50%');
    assert.equal(await page.textContent('#speech-action'), 'Cancel');
    await speech({ downloading: false, installed: true });
    assert.equal(await page.textContent('#speech-action'), 'Remove');
    await page.screenshot({ path: path.join(out, 'recording.png') });
    await speech({ available: false });
    assert.equal(await page.isVisible('#speech-action'), false);
    await page.click('.settings-nav [data-section="appearance"]');

    // The menus open Settings at a section; updates opens About.
    await page.goto('about:blank');
    await page.goto(url + '#updates');
    assert.equal(await current(), 'about');
    await page.goto('about:blank');
    await page.goto(url + '#agents');
    assert.equal(await current(), 'agents');
    assert.equal(await page.evaluate(() => document.querySelector('.settings-body').scrollTop), 0);
    await page.screenshot({ path: path.join(out, 'agents.png') });

    // General: tray icon and main window at startup, both on by default and saved on change.
    await page.click('.settings-nav [data-section="general"]');
    assert.equal(await page.isChecked('#show-tray'), true);
    assert.equal(await page.isChecked('#open-at-start'), true);
    await page.uncheck('#open-at-start');
    assert.equal(await page.evaluate(() => testState.openAtStart), false);
    await page.screenshot({ path: path.join(out, 'general.png') });

    // About: a newer version downloads, installs and restarts in place.
    await page.evaluate(() => { testState.update = { current_version: '0.1.0', latest_version: '0.2.0', update_available: true }; });
    await page.setViewportSize({ width: 780, height: 760 });
    await page.click('.settings-nav [data-section="about"]');
    await page.click('#check-updates');
    await page.waitForSelector('#settings-download:not([hidden])');
    assert.equal(await page.textContent('#update-status'), 'Version 0.2.0 is available.');
    assert.equal(await page.textContent('#settings-download'), 'Download and restart');
    // Our other apps: the other two, with Download for ones that aren't installed.
    assert.deepEqual(await page.$$eval('#other-apps b', b => b.map(x => x.textContent)), ['TinyTasks', 'TimeCal']);
    assert.deepEqual(await page.$$eval('#other-apps button', b => b.map(x => x.textContent)), ['Download ↗', 'Download ↗']);
    assert.match(await page.getAttribute('#other-apps .tinytasks img', 'src'), /other-apps\/tinytasks\/[a-z]+\.png$/);
    await page.screenshot({ path: path.join(out, 'about.png') });
    await page.click('#other-apps .timecal button');
    assert.equal(await page.evaluate(() => testState.openedApp), 'timecal');
    await page.click('#settings-download');
    await page.waitForFunction(() => document.getElementById('update-status').textContent === 'Downloading… 40%');
    assert.equal(await page.isDisabled('#settings-download'), true);
    // A failed install falls back to the download page.
    await page.reload();
    await page.evaluate(() => { testState.update = { current_version: '0.1.0', latest_version: '0.2.0', update_available: true }; testState.installError = 'The download didn’t finish. Please try again.'; });
    await page.click('.settings-nav [data-section="about"]');
    await page.click('#check-updates');
    await page.waitForSelector('#settings-download:not([hidden])');
    await page.click('#settings-download');
    await page.waitForFunction(() => document.getElementById('settings-download').textContent === 'View download ↗');
    assert.equal(await page.textContent('#update-status'), 'The download didn’t finish. Please try again.');
    assert.equal(await page.isDisabled('#settings-download'), false);
    // Installed apps open instead.
    await page.evaluate(() => { testState.tinytasksInstalled = true; window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => document.querySelector('#other-apps .tinytasks button').textContent === 'Open');

    // Narrow windows keep icons, and the buttons keep their names.
    await page.setViewportSize({ width: 480, height: 600 });
    assert.equal(await page.isVisible('.settings-nav .label'), false);
    assert.equal(await page.getAttribute('.settings-nav [data-section="about"]', 'aria-label'), 'About');
    await page.screenshot({ path: path.join(out, 'narrow.png') });

    assert.deepEqual(errors, []);
    console.log(`settings smoke: ok, screenshots in ${out}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
