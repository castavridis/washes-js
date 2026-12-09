// smoke-anim.mjs — boots the 12fps animation page with a small stack
// (?frames=8), waits for generation, and proves: the stack fills, frames
// DIFFER (the bud frame is not the bloom frame), playback advances at the
// set rate, fps changes take, and a species swap repaints the stack.
// Run from demos/peony-bloom: node smoke-anim.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const outDir = process.env.SHOT_DIR || '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`http://127.0.0.1:${port}/demos/peony-anim.html?frames=8`);
await page.waitForFunction(() => window.__peony && window.__peony.wc, null, { timeout: 20000 });

const fails = [];
const api = (expr) => page.evaluate((e) => (0, eval)(e), expr);

// generation fills the stack and starts the loop
{
  await page.waitForFunction(() => window.__peony.frames() === 8 && !window.__peony.generating(), null, { timeout: 90000 });
  const playing = await api('window.__peony.playing()');
  console.log('stack: 8 frames, playing:', playing);
  if (!playing) fails.push('playback should start after generation');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, 'anim-playing.png') });
}

// the frames are real paintings of DIFFERENT poses
{
  const s0 = await api('window.__peony.frameSum(0)');
  const sMid = await api('window.__peony.frameSum(4)');
  const sEnd = await api('window.__peony.frameSum(7)');
  console.log('frame sums:', s0, sMid, sEnd);
  if (s0 < 0 || sMid < 0 || sEnd < 0) fails.push('frameSum should read captured frames');
  if (s0 === sEnd) fails.push('bud frame and bloom frame should differ');
  if (new Set([s0, sMid, sEnd]).size < 3) fails.push(`three sampled frames should be pairwise distinct (${s0}, ${sMid}, ${sEnd})`);
}

// the loop is VISIBLY playing: the film canvas sits above the live sheet and
// the paper region's rendered pixels change between two moments
{
  const vis = await page.evaluate(() => {
    const f = document.getElementById('film');
    const cs = getComputedStyle(f);
    return { connected: f.isConnected, opacity: cs.opacity, z: cs.zIndex };
  });
  console.log('film canvas:', JSON.stringify(vis));
  if (!vis.connected) fails.push('film canvas should stay in the DOM after engine mount');
  if (vis.opacity !== '1') fails.push(`film should be visible while playing, opacity=${vis.opacity}`);
  if (vis.z === 'auto') fails.push('film needs an explicit z-index or the engine canvas covers it');
  const clip = await page.locator('#paper').boundingBox();
  const shotA = await page.screenshot({ clip });
  await page.waitForTimeout(700);
  const shotB = await page.screenshot({ clip });
  if (shotA.equals(shotB)) fails.push('paper region pixels should change while the loop plays');
  else console.log('paper pixels change while playing — loop is visible');
}

// playback advances roughly at the set fps, and fps changes take
{
  const f0 = await api('window.__peony.frame()');
  await page.waitForTimeout(1000); // 12fps over 8 frames: expect wraps + movement
  const f1 = await api('window.__peony.frame()');
  console.log('frame over 1s @12fps:', f0, '→', f1);
  if (f0 === f1) fails.push('playback should advance frames');
  const fps = await api('window.__peony.setFps(6)');
  if (fps !== 6) fails.push(`setFps(6) should take, got ${fps}`);
  await api('window.__peony.pause()');
  const fPaused = await api('window.__peony.frame()');
  await page.waitForTimeout(400);
  if ((await api('window.__peony.frame()')) !== fPaused) fails.push('pause should freeze the frame');
}

// species swap repaints the stack with the other palette
{
  await api(`window.__peony.showModel('ranunculus')`);
  await page.waitForFunction(() => window.__peony.frames() === 8 && !window.__peony.generating(), null, { timeout: 90000 });
  const sp = await api('window.__peony.species()');
  const names = await page.evaluate(() => window.__peony.wc.palette().map((p) => p.slug || p.name));
  console.log('after swap:', sp, '|', names.join(', '));
  if (sp !== 'ranunculus') fails.push('species should be ranunculus after swap');
  if (!names.some((n) => /orange/i.test(String(n)))) fails.push(`sheet palette should hold brilliant-orange, got ${names}`);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(outDir, 'anim-ranunculus.png') });
}

// paint from YOUR view: move the orbit camera, repaint, stack reflects it
{
  const sBotanical = await api('window.__peony.frameSum(7)');
  await api(`window.__peony.setSource('view')`);
  await page.evaluate(() => {
    const t = window.__peony.three;
    t.camera.position.set(2.3, 2.5, 1.1);
    t.controls.update();
  });
  await api('window.__peony.generate({frames:4})');
  const n = await api('window.__peony.frames()');
  const sView = await api('window.__peony.frameSum(3)');
  console.log('view-mode stack:', n, 'frames | full-bloom sum botanical vs view:', sBotanical, 'vs', sView);
  if (n !== 4) fails.push(`view-mode generate should yield 4 frames, got ${n}`);
  if (sView < 0 || sView === sBotanical) fails.push('view-mode full-bloom frame should differ from botanical one');
}

// record a performance (orbit + bloom scrub), stop paints it, loop rolls in-page
{
  await api('window.__peony.record()');
  for (let i = 0; i <= 5; i++) {
    await page.evaluate((i) => {
      const t = window.__peony.three;
      t.camera.position.set(2.3 - i * 0.35, 2.5 - i * 0.2, 1.1 + i * 0.3);
      t.controls.update();
      window.__peony.setBloom(i / 5);
    }, i);
    await page.waitForTimeout(120);
  }
  const painted = await api('window.__peony.stopRecord()');
  console.log('recorded performance painted:', painted, 'frames | playing:', await api('window.__peony.playing()'));
  if (painted < 4) fails.push(`recorded stack too small: ${painted}`);
  if (!(await api('window.__peony.playing()'))) fails.push('recorded stack should loop after painting');
  const r0 = await api('window.__peony.frameSum(0)');
  const rEnd = await api(`window.__peony.frameSum(${painted - 1})`);
  if (r0 === rEnd) fails.push('performance start and end frames should differ (camera + bloom moved)');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'anim-recorded.png') });
}

if (errors.length) fails.push(`console errors: ${errors.join(' | ').slice(0, 500)}`);
await browser.close();
server.close();

if (fails.length) {
  console.error('\nANIM SMOKE FAILED:');
  for (const f of fails) console.error(' -', f);
  process.exit(1);
}
console.log('\nanim smoke green — the stack paints, differs, rolls, swaps.');
