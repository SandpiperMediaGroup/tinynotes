// Voice notes: the microphone button, the recorder bar and the playbar, with a mocked recorder.
// The recorder itself is tested by `cargo test`. Run: node scripts/recording-smoke.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { installMock } = require('./ui-mock.cjs');

/** Four seconds of a tone, as a data: URL the page can play. */
function tone() {
  const rate = 8000, n = rate * 4, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.sin(i / 3) * 3000, 44 + i * 2);
  return 'data:audio/wav;base64,' + b.toString('base64');
}
const old = 'Kitchen.\n\n![Recording A](attachments/Recording%20A.mp3)\n\nAfter it.\n\n![[Lost.mp3]]\n';
const files = {
  'Work/Plan.md': { ago: 60e3, raw: '---\ntopics: [Work]\n---\nFirst line.\nSecond line.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nLast line.\n' },
  'Home.md': { ago: 90e3, raw: old },
  'Recordings/Recording A transcript.md': { ago: 95e3, raw: '---\ntopics: [Recordings]\ntranscript: true\n---\nFrom [[Home]]\n\n![Recording A](../attachments/Recording%20A.mp3)\n\n**0:00** Okay, second pass on the harbor level.  \n**0:02** The crane reads better now, but the rope still blends into the water when the camera is low.\n\n**0:02** ![](../attachments/Shot.png)\n\n**0:03** 3.5 meters is right.\n' },
};
(async () => {
  const out = path.resolve(__dirname, '../artifacts/recording-smoke');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--autoplay-policy=no-user-gesture-required'] });
  const errors = [];
  const audio = { path: tone(), secs: 4, peaks: Array.from({ length: 160 }, (_, i) => Math.abs(Math.sin(i / 7))) };
  async function open(query = '', before = null) {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
    await ctx.addInitScript(installMock, { files, topics: ['Work'] });
    await ctx.addInitScript(a => { testState.audio = { 'Recording A.mp3': a }; }, audio);
    if (before) await ctx.addInitScript(before);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href + query);
    return page;
  }
  const row = (page, t) => page.locator('.row', { hasText: t }).first();
  const raw = (page, p) => page.evaluate(p => testState.files[p].raw, p);
  const say = (page, s) => page.evaluate(s => { Object.assign(testState.recording, s); testState.fire('recording', { ...testState.recording }); }, s);
  const until = (page, f, a) => page.waitForFunction(f, a);
  try {
    // ---- record ----
    let page = await open();
    await row(page, 'Plan').click();
    await page.locator('#editor').getByText('Second line.').click();
    await page.locator('#mic').click();
    const bar = page.locator('.rec-live');
    await bar.waitFor();
    // The line is on its own after the caret's line; every other byte stays.
    await until(page, () => /Recordings\/Recording/.test(testState.files['Work/Plan.md'].raw));
    const text = await raw(page, 'Work/Plan.md');
    const link = text.match(/!\[Recording \d{4}-\d\d-\d\d \d\d\.\d\d\]\((?:\.\.\/)?Recordings\/Recording%20\d{4}-\d\d-\d\d%20\d\d\.\d\d\.m4a\)\n<!-- \/recording -->/)?.[0];
    assert.ok(link, text);
    assert.equal(text.replace(`\n\n${link}\n\n`, ''), files['Work/Plan.md'].raw);
    assert.ok(text.includes(`Second line.\n\n${link}\n\n`));
    // Typing goes on below it, right away.
    await page.keyboard.type('Typed meanwhile');
    await until(page, l => testState.files['Work/Plan.md'].raw.includes(`${l}\n\nTyped meanwhile\n`), link);

    for (let i = 0; i < 80; i++) await say(page, { t: 180 + i / 10, level: Math.abs(Math.sin(i / 5)) * .5 });
    assert.equal(await bar.locator('.rec-time').textContent(), '3:07');
    await page.screenshot({ path: path.join(out, 'recording.png') });
    const height = await bar.evaluate(e => e.offsetHeight);
    await bar.getByRole('button', { name: 'Pause' }).click();
    assert.deepEqual(await page.evaluate(() => testState.controls), ['pause']);
    await say(page, { state: 'paused', level: 0 });
    assert.equal(await bar.locator('.rec-time').textContent(), 'Paused at 3:07');
    await page.screenshot({ path: path.join(out, 'paused.png') });
    await bar.getByRole('button', { name: 'Resume' }).click();
    await say(page, { state: 'recording', error: 'Microphone disconnected. Waiting for it to come back.' });
    assert.ok(await bar.getByText('Microphone disconnected').isVisible());
    await page.screenshot({ path: path.join(out, 'disconnected.png') });
    await say(page, { error: '', silent: true });
    assert.ok(await bar.getByText('Is the microphone muted?').isVisible());
    assert.equal(await bar.evaluate(e => e.offsetHeight), height, 'the bar never changes height');
    await say(page, { silent: false, t: 3725 });
    assert.equal(await bar.locator('.rec-time').textContent(), '1:02:05');

    // Another note: the header shows the time and leads back. Coming back draws the bar again.
    await row(page, 'Home').click();
    await until(page, () => document.querySelector('#mic').classList.contains('away'));
    assert.equal(await page.locator('#mic-time').textContent(), '1:02:05');
    assert.equal(await page.locator('.rec-live').count(), 0);
    await page.screenshot({ path: path.join(out, 'away.png') });
    await page.locator('#mic').click();
    await bar.waitFor();
    assert.equal(await page.locator('#mic-time').isVisible(), false);
    assert.equal(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'start_recording').length), 1);

    // Stop: saving, then a playbar in the same place.
    await bar.getByRole('button', { name: 'Stop' }).click();
    assert.equal(await page.evaluate(() => testState.controls.at(-1)), 'stop');
    await say(page, { state: 'saving' });
    assert.equal(await bar.getByRole('button').count(), 0);
    await page.evaluate(a => { testState.audio[testState.recording.file.split('/').pop()] = a; }, audio);
    await say(page, { state: 'done', t: 3725 });
    await page.locator('.rec-play').waitFor();
    assert.equal(await page.locator('.rec-play').evaluate(e => e.offsetHeight), height);
    assert.equal(await page.locator('#mic').evaluate(m => m.className), 'icon');
    assert.ok((await raw(page, 'Work/Plan.md')).includes(link), 'the note is as it was');

    // In a table: the line goes after it, not into it.
    await page.locator('#editor .cm-table').getByText('1', { exact: true }).click();
    await page.evaluate(() => { testState.recording = null; });
    await page.locator('#mic').click();
    await bar.waitFor();
    await until(page, () => (testState.files['Work/Plan.md'].raw.match(/!\[Recording/g) || []).length === 2);
    assert.match(await raw(page, 'Work/Plan.md'), /\| 1 \| 2 \|\n\n!\[Recording [^\n]*\n<!-- \/recording -->\n\n+Last line\./);
    await say(page, { state: 'failed', error: 'Nothing was recorded.' });
    assert.ok(await page.locator('#notice').getByText('Nothing was recorded.').isVisible());

    // Refused: the note isn't touched.
    const before = await raw(page, 'Work/Plan.md');
    await page.evaluate(() => { testState.micError = 'TinyNotes can’t use the microphone.'; });
    await page.locator('#mic').click();
    await page.locator('#notice').getByText('can’t use the microphone').waitFor();
    await page.waitForTimeout(700);
    assert.equal(await raw(page, 'Work/Plan.md'), before);

    {
      // ---- "Record here" in the right-click menu ----
      const page = await open();
      await row(page, 'Plan').click();
      const offers = () => page.evaluate(() => testState.calls.filter(c => c.cmd === 'offer_recording').map(c => c.a.offer));
      const plan = files['Work/Plan.md'].raw;
      // The app is told before the menu opens, and only for the note's text.
      await page.locator('#title').hover();
      assert.deepEqual(await offers(), []);
      await page.locator('#editor').getByText('First line.').hover();
      assert.deepEqual(await offers(), ['record']);
      await page.locator('#title').hover();
      assert.deepEqual(await offers(), ['record', '']);
      // It records where the click was, not where the caret is.
      await page.locator('#editor').getByText('Last line.').click();
      await page.locator('#editor').getByText('Second line.').click({ button: 'right' });
      assert.equal((await offers()).at(-1), 'record');
      await page.evaluate(() => testState.fire('menu', 'record-here'));
      await until(page, () => /Second line\.\n\n!\[Recording [^\n]*\n<!-- \/recording -->\n\n\n\n\n?\| A/.test(testState.files['Work/Plan.md'].raw));
      assert.equal((await offers()).at(-1), 'stop');
      // Nothing was typed under it, so moving on leaves no extra blank lines.
      await page.locator('#editor').getByText('Last line.').click();
      await until(page, () => /Second line\.\n\n!\[Recording [^\n]*\n<!-- \/recording -->\n\n\| A/.test(testState.files['Work/Plan.md'].raw));
      assert.equal((await raw(page, 'Work/Plan.md')).replace(/!\[Recording [^\n]*\n<!-- \/recording -->\n\n/, ''), plan);
      await page.locator('#editor').getByText('First line.').click({ button: 'right' });
      await page.evaluate(() => testState.fire('menu', 'record-here'));
      assert.deepEqual(await page.evaluate(() => testState.controls), ['stop']);
      // A table has a menu of the app's own, with the same item.
      const cell = page.locator('#editor .cm-table').getByText('1', { exact: true }), item = page.locator('.cm-table-menu button').first();
      await cell.click({ button: 'right' });
      assert.equal(await item.textContent(), 'Stop recording');
      await page.keyboard.press('Escape');
      await say(page, { state: 'done' });
      await page.evaluate(() => { testState.recording = null; });
      await cell.click({ button: 'right' });
      assert.equal(await item.textContent(), 'Record here');
      await item.click();
      await until(page, () => /\| 1 \| 2 \|\n\n!\[Recording /.test(testState.files['Work/Plan.md'].raw));
      // Opening another note tidies too.
      await row(page, 'Home').click();
      await until(page, () => /\| 1 \| 2 \|\n\n!\[Recording [^\n]*\n<!-- \/recording -->\n\nLast line/.test(testState.files['Work/Plan.md'].raw));
      await page.context().close();
    }

    // ---- play ----
    await row(page, 'Home').click();
    const play = page.locator('.rec-play');
    await play.waitFor();
    assert.match(await page.locator('.rec-missing').textContent(), /Lost\.mp3/);
    assert.equal(await play.locator('.rec-time').textContent(), '0:00 / 0:04');
    await play.getByRole('button', { name: 'Play' }).click();
    await until(page, () => /^0:0[1-3]/.test(document.querySelector('.rec-play .rec-time').textContent));
    await page.screenshot({ path: path.join(out, 'playing.png') });
    await play.getByRole('button', { name: 'Pause' }).click();
    const wave = await play.locator('.rec-wave').boundingBox();
    await page.mouse.click(wave.x + wave.width * .8, wave.y + 10);
    await until(page, () => document.querySelector('.rec-play .rec-time').textContent.startsWith('0:03'));
    await play.locator('.rec-speed').click();
    assert.equal(await play.locator('.rec-speed').textContent(), '1.25×');
    // Playing stops with the note it's in, and using the bar changes nothing in it.
    await page.mouse.click(wave.x + 2, wave.y + 10);
    await play.getByRole('button', { name: 'Play' }).click();
    await row(page, 'Plan').click();
    await page.waitForTimeout(300);
    await row(page, 'Home').click();
    await play.getByRole('button', { name: 'Play' }).waitFor();
    assert.equal(await raw(page, 'Home.md'), old);
    // Below the bar a click lands on the line clicked.
    await page.locator('#editor').getByText('After it.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Yes');
    await until(page, () => testState.files['Home.md'].raw.includes('After it. Yes\n'));
    // All commands offers it too.
    await page.evaluate(() => testState.menu('commands'));
    await page.locator('#commands-input').fill('record');
    assert.equal(await page.locator('#commands-list button').textContent(), 'Record in this note');
    await page.context().close();

    // ---- a clip ----
    {
      const page = await open('', () => {
        testState.files['Clip.md'] = { ago: 1e3, raw: 'Kitchen.\n\n![Recording A](attachments/Recording%20A.mp3)\n\n![](attachments/Clip%20A.mp4)\n\n![](attachments/Gone.mp4)\n\nAfter it.\n' };
      });
      // Chromium here plays no H.264, so the clip is a WebM made in the page.
      await page.evaluate(async () => {
        const c = document.createElement('canvas'), g = c.getContext('2d');
        c.width = 320; c.height = 180;
        const rec = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' }), parts = [];
        rec.ondataavailable = e => parts.push(e.data);
        const over = new Promise(r => { rec.onstop = r; });
        rec.start();
        for (let i = 0; i < 24; i++) { g.fillStyle = '#7aa6c2'; g.fillRect(0, 0, 320, 180); g.fillStyle = '#a4483a'; g.fillRect(i * 8, 60, 60, 60); await new Promise(r => setTimeout(r, 50)); }
        rec.stop(); await over;
        testState.clips = { 'Clip A.mp4': { path: URL.createObjectURL(new Blob(parts, { type: 'video/webm' })), narration: { path: testState.audio['Recording A.mp3'].path, t: 1.5 } } };
      });
      await row(page, 'Clip').click();
      const clip = page.locator('.note-clip');
      await clip.locator('video').waitFor();
      await page.getByText('Gone.mp4 isn’t in your notes folder.').waitFor();
      await page.waitForFunction(() => document.querySelector('.note-clip video').readyState >= 1);
      await page.screenshot({ path: path.join(out, 'clip.png') });
      // It plays with what was said meanwhile: the playbar goes along from there.
      await clip.getByRole('button', { name: 'Play clip' }).click();
      await page.waitForFunction(() => { const v = document.querySelector('.note-clip video'); return !v.paused && v.currentTime > .2; });
      assert.match(await page.locator('.rec-play .rec-time').textContent(), /^0:0[12] /);
      assert.equal(await page.locator('.rec-toggle').getAttribute('aria-label'), 'Pause');
      // Both stop together.
      await clip.locator('video').click();
      await page.waitForFunction(() => document.querySelector('.rec-toggle').getAttribute('aria-label') === 'Play' && document.querySelector('.note-clip video').paused);
      await clip.getByRole('button', { name: 'Play clip' }).click();
      await page.waitForFunction(() => document.querySelector('.note-clip video').ended);
      await page.waitForFunction(() => document.querySelector('.rec-toggle').getAttribute('aria-label') === 'Play');
      assert.equal(await raw(page, 'Clip.md'), 'Kitchen.\n\n![Recording A](attachments/Recording%20A.mp3)\n\n![](attachments/Clip%20A.mp4)\n\n![](attachments/Gone.mp4)\n\nAfter it.\n');
      await page.context().close();
    }

    // ---- after the window reloads, and after a restart ----
    page = await open('', () => { testState.recording = { note: 'Home.md', library: '/Users/you/Notes', file: 'attachments/Recording A.mp3', state: 'recording', t: 61, level: 0, silent: false, error: '' }; });
    await row(page, 'Home').click();
    await page.locator('.rec-live').waitFor();
    assert.equal(await page.locator('.rec-live .rec-time').textContent(), '1:01', 'still running: shown again');
    await say(page, { state: 'done', rescued: true, t: 252 });
    await page.locator('#notice').getByText('cut short. What was recorded, 4:12, is saved in this note.').waitFor();
    await page.locator('.rec-play').waitFor();
    await page.context().close();

    // ---- the hotkey, and a screenshot ----
    page = await open();
    await row(page, 'Home').click();
    await page.locator('.rec-play').waitFor();
    await page.evaluate(() => testState.fire('record-hotkey'));
    await page.locator('.rec-live').waitFor();
    await page.evaluate(() => testState.fire('record-hotkey')); // stopping isn't the window's to do
    assert.equal(await page.evaluate(() => testState.calls.filter(c => c.cmd === 'start_recording').length), 1);
    await page.evaluate(() => { testState.shotError = 'No screen.'; });
    await page.locator('.rec-live').getByRole('button', { name: 'Screenshot or clip' }).click();
    await page.locator('#notice').getByText('No screen.').waitFor();
    await page.context().close();

    // ---- transcripts ----
    page = await open('', () => {
      Object.assign(testState.audio['Recording A.mp3'], { recorded: true, hasTranscript: false, file: 'attachments/Recording A.mp3', transcript: null });
      testState.speech = { available: true, installed: false, name: 'Parakeet v3', size: 660163211, downloading: false, progress: 0, error: '' };
    });
    const more = page.locator('.rec-more');
    const speech = s => page.evaluate(s => { Object.assign(testState.speech, s); testState.fire('speech', { ...testState.speech }); }, s);
    const job = (state, progress = 0, error = '') => page.evaluate(t => testState.fire('transcript', { library: '/Users/you/Notes', note: 'Home.md', file: 'attachments/Recording A.mp3', ...t }), { state, progress, error });
    const calls = name => page.evaluate(n => testState.calls.filter(c => c.cmd === n).length, name);
    assert.equal(await page.locator('.row', { hasText: 'transcript' }).count(), 0, 'transcripts stay out of All Notes');
    assert.equal(await page.locator('.nav-row[data-view="recent"] .n').textContent(), '2');
    await row(page, 'Home').click();
    await more.getByText('Get a transcript.').waitFor();
    await page.waitForTimeout(300); // faded in
    await page.screenshot({ path: path.join(out, 'transcript-offer.png') });
    await more.getByRole('button', { name: 'Download speech model, 660 MB' }).click();
    assert.deepEqual([await calls('transcribe'), await calls('download_model')], [1, 1]);
    await job('waiting');
    await speech({ downloading: true, progress: .342 });
    await more.getByText('Downloading speech model, 34%').waitFor();
    await page.waitForTimeout(300); // faded in
    await page.screenshot({ path: path.join(out, 'transcript-download.png') });
    await speech({ downloading: false, error: 'The download was cut off. Try again to go on from there.' });
    await more.getByRole('button', { name: 'Try again' }).click();
    assert.equal(await calls('download_model'), 2);
    await speech({ downloading: true, error: '' });
    await more.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await calls('cancel_download'), 1);
    await speech({ downloading: false, installed: true });
    await job('working', .5);
    await more.getByText('Transcribing, 50%').waitFor();
    await job('failed', 0, 'No words were heard in this recording.');
    await more.getByText('No words were heard').waitFor();
    await job('done', 1);
    await until(page, () => !document.querySelector('.rec-more'));
    assert.equal(await raw(page, 'Home.md'), old, 'none of it is in the note');
    // Below the row a click still lands on the line clicked.
    await page.evaluate(() => { testState.audio['Recording A.mp3'].hasTranscript = false; });
    await row(page, 'Plan').click();
    await row(page, 'Home').click();
    await more.getByRole('button', { name: 'Transcribe' }).waitFor();
    await page.locator('#editor').getByText('After it.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Yes');
    await until(page, () => testState.files['Home.md'].raw.includes('After it. Yes\n'));
    // A copy of the model that's already on the computer.
    await speech({ installed: false });
    await page.evaluate(() => { testState.locateError = 'That folder doesn’t have Parakeet v3.'; });
    const asked = await calls('transcribe');
    await more.getByRole('button', { name: 'Locate…' }).click();
    await page.locator('#notice').getByText('That folder doesn’t have').waitFor();
    assert.equal(await calls('transcribe'), asked);
    await page.evaluate(() => { testState.locateError = null; });
    await more.getByRole('button', { name: 'Locate…' }).click();
    await until(page, n => testState.calls.filter(c => c.cmd === 'transcribe').length === n + 1, asked);
    // Closing it is for this recording only; another one offers it again.
    await speech({ installed: false });
    await more.getByRole('button', { name: 'Close' }).click();
    await row(page, 'Plan').click();
    await row(page, 'Home').click();
    await page.locator('.rec-play').waitFor();
    assert.equal(await more.count(), 0);
    await page.evaluate(() => { testState.audio['Recording A.mp3'].file = 'Recordings/Another.mp3'; });
    await row(page, 'Plan').click();
    await row(page, 'Home').click();
    await more.getByText('Get a transcript.').waitFor();

    // The transcript's own note: search finds it, a time plays from there, the sentence is marked.
    await page.evaluate(() => { testState.audio['Recording A.mp3'].hasTranscript = true; });
    await page.locator('#editor').getByText('After it.').click();
    await page.evaluate(() => selectNote('Recordings/Recording A transcript.md'));
    await page.locator('.cm-tsec').first().waitFor();
    assert.deepEqual(await page.locator('.cm-tsec').allTextContents(), ['0:00', '0:02', '0:02', '0:03']);
    const image = await page.locator('.cm-tline .cm-img').boundingBox();
    assert.ok(image.width > 100 && image.width <= 300, 'a screenshot beside its time');
    assert.equal(await page.locator('.cm-spoken').count(), 0);
    await page.locator('.cm-tsec').nth(1).click();
    await until(page, () => /^The crane/.test(document.querySelector('.cm-spoken')?.textContent.replace(/^[\d: ]+/, '') || ''));
    await page.waitForTimeout(300); // faded in
    await page.screenshot({ path: path.join(out, 'transcript.png') });
    await until(page, () => /3\.5 meters/.test(document.querySelector('.cm-spoken')?.textContent || ''));
    assert.equal(await raw(page, 'Recordings/Recording A transcript.md'), files['Recordings/Recording A transcript.md'].raw);
    await page.context().close();

    // A sticky note shows the playbar, and has no microphone.
    page = await open('?note=Home.md');
    await page.locator('.rec-play').waitFor();
    assert.equal(await page.locator('#mic').isVisible(), false);
    await page.setViewportSize({ width: 260, height: 400 });
    await page.screenshot({ path: path.join(out, 'sticky.png') });
    assert.ok(await page.locator('.rec-play').evaluate(e => e.scrollWidth <= e.clientWidth), 'fits a small sticky note');
    assert.deepEqual(errors, []);
    console.log('recording smoke: ok, screenshots in', out);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
