// The recording bar over other apps, and the screenshot picker, with a mocked backend. That they take
// no focus and stay out of pictures needs a real system. Run: node scripts/capture-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

(async () => {
  const out = path.resolve(__dirname, '../artifacts/capture-smoke');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const errors = [];
  async function open(file, viewport, before) {
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript(installMock, { files: {}, topics: [] });
    await ctx.addInitScript(before);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', file.split('?')[0])).href + (file.match(/\?.*/) || [''])[0]);
    return page;
  }
  const calls = (page, name) => page.evaluate(n => testState.calls.filter(c => c.cmd === n).map(c => c.a), name);
  try {
    // ---- the bar ----
    let page = await open('bar.html', { width: 394, height: 48 }, () => {
      testState.recording = { note: 'Plan.md', library: '/Users/you/Notes', file: 'attachments/R.mp3', state: 'recording', t: 27, level: .2, silent: false, error: '' };
    });
    const say = s => page.evaluate(s => { Object.assign(testState.recording, s); testState.fire('recording', { ...testState.recording }); }, s);
    await page.locator('.rec-time', { hasText: '0:27' }).waitFor();
    for (let i = 0; i < 72; i++) await say({ level: Math.abs(Math.sin(i / 5)) ** 2 * .6 });
    await page.screenshot({ path: path.join(out, 'bar.png') });
    const fits = () => page.evaluate(() => [...document.querySelectorAll('#bar > :not([hidden])')].every(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= 394 && r.top >= 0 && r.bottom <= 48; }));
    assert.ok(await fits());
    await page.getByRole('button', { name: 'Screenshot or clip' }).click();
    assert.equal((await calls(page, 'snip')).length, 1);
    await page.getByRole('button', { name: 'Pause' }).click();
    await say({ state: 'paused' });
    assert.ok(await fits());
    await page.getByRole('button', { name: 'Resume' }).click();
    await say({ state: 'recording' });
    // A clip runs: only that can be stopped, and there's no second one.
    await say({ clip: 0 });
    assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).isVisible(), false, 'only the clip can be stopped now');
    assert.equal(await page.getByRole('button', { name: 'Screenshot or clip' }).isVisible(), false);
    assert.ok(await fits());
    await page.screenshot({ path: path.join(out, 'bar-clip.png') });
    await page.getByRole('button', { name: 'Stop clip' }).click();
    assert.equal((await calls(page, 'stop_clip')).length, 1);
    await say({ clip: null });
    assert.ok(await page.getByRole('button', { name: 'Stop', exact: true }).isVisible());
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    assert.equal((await calls(page, 'control_recording')).length, 2, 'and the recording goes on, also after a double click');
    await page.waitForTimeout(750);
    // What can't be done is said in the bar, and goes again.
    await page.evaluate(() => { testState.shotError = 'Allow Screen Recording in System Settings, then reopen TinyNotes.'; });
    await page.getByRole('button', { name: 'Screenshot or clip' }).click();
    await page.getByText('Allow Screen Recording').waitFor();
    await page.screenshot({ path: path.join(out, 'bar-problem.png') });
    assert.ok(await page.evaluate(() => { const m = document.querySelector('.rec-message'); return m.scrollHeight <= 48; }), 'all of it can be read');
    await page.getByRole('button', { name: 'Stop' }).click();
    assert.deepEqual((await calls(page, 'control_recording')).map(c => c.action), ['pause', 'resume', 'stop']);
    await say({ state: 'saving' });
    await page.getByText('Saving').waitFor();
    await page.context().close();

    // ---- the picker: a screen of 1200 × 800 pixels at 150% ----
    const pick = () => open('pick.html', { width: 800, height: 533 }, () => {
      const c = document.createElement('canvas');
      c.width = 1200; c.height = 800;
      const g = c.getContext('2d');
      g.fillStyle = '#7aa6c2'; g.fillRect(0, 0, 1200, 800); g.fillStyle = '#d8a53a'; g.fillRect(300, 200, 500, 300);
      window.__TAURI__.core.convertFileSrc = () => c.toDataURL();
    });
    const drag = async (x1, y1, x2, y2) => { await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2); await page.mouse.move(x2, y2); await page.mouse.up(); };
    const ready = () => page.waitForFunction(() => testState.calls.some(c => c.cmd === 'pick_ready'));
    const taken = async () => (await calls(page, 'finish_screenshot'))[0];
    page = await pick();
    await ready();
    assert.ok(await page.isVisible('#shade'));
    await drag(200, 133, 500, 333);
    await page.locator('#pick-actions').waitFor();
    assert.equal(await page.textContent('#area-size'), '450 × 300');
    await page.screenshot({ path: path.join(out, 'pick.png') });
    await drag(500, 333, 540, 373); // its corner
    assert.equal(await page.textContent('#area-size'), '510 × 360');
    await drag(300, 200, 900, 200); // the area itself, as far as the edge
    await page.getByRole('button', { name: 'Start' }).click();
    const shot = await taken();
    assert.deepEqual([shot.area.x, shot.area.width, shot.area.height], [690, 510, 360]);
    assert.match(shot.name, /^Screenshot \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/);
    await page.context().close();

    page = await pick();
    await ready();
    await drag(10, 10, 790, 525); // no room under it for the buttons
    const at = await page.locator('#pick-actions').boundingBox();
    assert.ok(at.y >= 0 && at.y + at.height <= 533, JSON.stringify(at));
    await page.mouse.click(200, 531); // beside it: start over
    assert.equal(await page.isVisible('#area'), false);
    assert.equal(await taken(), undefined);
    await page.mouse.click(4, 4); // the whole screen, and only marked until Start
    await page.mouse.click(4, 4);
    assert.equal(await page.textContent('#area-size'), '1200 × 800');
    assert.equal(await taken(), undefined);
    await page.screenshot({ path: path.join(out, 'pick-whole.png') });
    await drag(100, 100, 300, 200); // a frame can still be drawn
    assert.equal(await page.textContent('#area-size'), '300 × 150');
    await page.mouse.click(700, 500);
    await page.mouse.click(700, 500);
    await page.getByRole('button', { name: 'Start' }).click();
    assert.equal((await taken()).area, null);
    await page.context().close();

    page = await pick();
    await ready();
    await page.keyboard.press('Escape');
    assert.equal((await calls(page, 'cancel_screenshot')).length, 1);
    await page.mouse.click(100, 100);
    assert.equal(await taken(), undefined, 'cancelled is cancelled');

    await page.context().close();

    // ---- a clip, chosen beside the frame ----
    const filmed = async () => (await calls(page, 'record_clip'))[0], on = () => page.locator('#pick-kind [aria-checked=true]').textContent();
    page = await pick();
    await ready();
    await drag(200, 133, 500, 333);
    assert.equal(await on(), 'Screenshot');
    const size = await page.locator('#pick-actions').boundingBox();
    await page.getByRole('radio', { name: 'Clip' }).click();
    assert.equal(await on(), 'Clip');
    assert.deepEqual(await page.locator('#pick-actions').boundingBox(), size, 'nothing moves');
    assert.equal(await filmed(), undefined, 'not before Start');
    await page.mouse.move(400, 60);
    await page.screenshot({ path: path.join(out, 'pick-clip.png') });
    await page.keyboard.press('ArrowLeft');
    assert.equal(await on(), 'Screenshot');
    await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: 'Start' }).click();
    const film = await filmed();
    assert.deepEqual([film.area.width, film.area.height], [450, 300]);
    assert.match(film.name, /^Clip \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/);
    assert.equal(await taken(), undefined);
    // The next one starts with what it was, and Enter is Start.
    await page.reload();
    await ready();
    await drag(200, 133, 500, 333);
    assert.equal(await on(), 'Clip');
    await page.keyboard.press('Enter');
    assert.ok(await filmed());
    await page.context().close();

    // ---- the clip's own bar ----
    page = await open('clip.html', { width: 172, height: 44 }, () => { testState.recording = { state: 'recording', t: 268, clip: 8.4 }; });
    await page.getByText('0:08').waitFor();
    await page.screenshot({ path: path.join(out, 'clip-bar.png') });
    await page.getByRole('button', { name: 'Stop clip' }).click();
    assert.equal((await calls(page, 'stop_clip')).length, 1);

    assert.deepEqual(errors, []);
    console.log(`capture smoke: ok, screenshots in ${out}`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
