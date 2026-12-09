// smoke-cube.mjs — boots the cube mirror and proves: the live loop repaints
// continuously, the sheet's VISIBLE pixels change over time (the lesson from
// the hidden-film bug), all eight pigment channels are mounted, pausing live
// freezes the repaint counter, and rotating the view moves the horizon's
// painted position. Run from demos/peony-bloom: node smoke-cube.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript' };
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

await page.goto(`http://127.0.0.1:${port}/demos/cube-washes.html`);
await page.waitForFunction(() => window.__cube && window.__cube.wc, null, { timeout: 20000 });

const fails = [];
const api = (expr) => page.evaluate((e) => (0, eval)(e), expr);

// the live loop runs and the sheet visibly changes
{
  await page.waitForFunction(() => window.__cube.repaints() >= 4, null, { timeout: 60000 });
  const clip = await page.locator('#paper').boundingBox();
  const shotA = await page.screenshot({ clip });
  await page.waitForFunction((n) => window.__cube.repaints() >= n + 2, await api('window.__cube.repaints()'), { timeout: 30000 });
  const shotB = await page.screenshot({ clip });
  console.log('repaints:', await api('window.__cube.repaints()'), '| rps:', (await api('window.__cube.rps()')).toFixed(2));
  if (shotA.equals(shotB)) fails.push('sheet pixels should change between repaints');
  else console.log('sheet pixels change between repaints — mirror is visible');
  await page.screenshot({ path: path.join(outDir, 'cube-live.png') });
}

// all eight channels mounted
{
  const names = await page.evaluate(() => window.__cube.wc.palette().map((p) => p.slug || p.name));
  console.log('palette:', names.join(', '));
  if (names.length !== 8) fails.push(`palette should hold 8 pigments, got ${names.length}`);
  if (!names.some((n) => /cerulean/.test(String(n)))) fails.push('sky channel (cerulean-blue) missing');
  if (!names.some((n) => /umber/.test(String(n)))) fails.push('ground channel (burnt-umber) missing');
}

// presets swap the whole look while the mirror runs
{
  const names = await api('Object.keys(window.__cube.presets)');
  console.log('presets:', names.join(', '));
  if (names.length !== 6) fails.push(`expected 6 presets, got ${names.length}`);
  for (const n of names) {
    const applied = await api(`window.__cube.setPreset('${n}')`);
    if (applied !== n) fails.push(`setPreset('${n}') should apply, got ${applied}`);
  }
  await api(`window.__cube.setPreset('poster')`);
  const fov = await api('window.__cube.three.camera.fov');
  if (fov !== 24) fails.push(`poster preset should go telephoto (fov 24), got ${fov}`);
  const n0 = await api('window.__cube.repaints()');
  await page.waitForFunction((m) => window.__cube.repaints() >= m + 2, n0, { timeout: 30000 });
  await page.screenshot({ path: path.join(outDir, 'cube-poster.png') });
  await api(`window.__cube.setPreset('ink')`);
  if (!(await api('window.__cube.crisp()'))) fails.push('ink preset should turn crisp drying on');
  const n1 = await api('window.__cube.repaints()');
  await page.waitForFunction((m) => window.__cube.repaints() >= m + 2, n1, { timeout: 30000 });
  await page.screenshot({ path: path.join(outDir, 'cube-ink.png') });
  const back = await api(`window.__cube.setPreset('studio')`);
  if (back !== 'studio') fails.push('should return to studio');
  if (await api('window.__cube.crisp()')) fails.push('studio should turn crisp back off');
  if ((await api('window.__cube.three.camera.fov')) !== 42) fails.push('studio should restore fov 42');
}

// drippy turns the wet physics on; the toggles layer and persist across presets
{
  await api(`window.__cube.setPreset('drippy')`);
  if (!(await api('window.__cube.wc.runs()'))) fails.push('drippy should turn runs on');
  if (!((await api('window.__cube.wc.gravityStrength()')) > 0)) fails.push('drippy should tilt the sheet');
  const n0 = await api('window.__cube.repaints()');
  await page.waitForFunction((m) => window.__cube.repaints() >= m + 1, n0, { timeout: 60000 });
  await page.screenshot({ path: path.join(outDir, 'cube-drippy.png') });
  await api(`window.__cube.setPreset('studio')`);
  if (!(await api('window.__cube.wc.runs()'))) fails.push('physics should persist across preset switches');
  await api(`window.__cube.setPhys('runs', false)`);
  await api(`window.__cube.setPhys('gravity', false)`);
  if (await api('window.__cube.wc.runs()')) fails.push('setPhys(runs,false) should turn runs off');
  if ((await api('window.__cube.wc.gravityStrength()')) !== 0) fails.push('setPhys(gravity,false) should flatten the sheet');
  await api(`window.__cube.setPhys('beads', true)`);
  if (!((await api('window.__cube.wc.beading()')) > 0)) fails.push('beads toggle should set beading');
  await api(`window.__cube.setPhys('beads', false)`);
  await api(`window.__cube.setPhys('lift', true)`);
  if (!((await api('window.__cube.wc.liftBead()')) > 0)) fails.push('lift toggle should set liftBead');
  await api(`window.__cube.setPhys('lift', false)`);
}

// pausing live freezes the repaint counter; resuming moves it again
{
  await api('window.__cube.setSpin(false)');
  await api('window.__cube.setLive(false)');
  await page.waitForTimeout(300); // let an in-flight cycle finish
  const n0 = await api('window.__cube.repaints()');
  await page.waitForTimeout(900);
  const n1 = await api('window.__cube.repaints()');
  console.log('paused repaints:', n0, '→', n1);
  if (n1 > n0 + 1) fails.push(`live=false should stop repainting (${n0} → ${n1})`);
  await api('window.__cube.setLive(true)');
  await page.waitForFunction((n) => window.__cube.repaints() > n + 1, n1, { timeout: 30000 });
}

// rotating the VIEW changes the painting: probe pigment mass above and below
// the sheet's middle — tilting the camera down pushes the horizon up, so the
// sky band thins and ground mass climbs past where it was
{
  const probe = `(() => { let hi = 0, lo = 0;
    const sum = (s) => {
      const ch = s.channels || [s.suspended, s.deposited].flatMap((o) => o ? Object.values(o) : []);
      return Array.isArray(ch) ? ch.reduce((a, b) => a + (+b || 0), 0) : 0;
    };
    for (let x = 0.1; x <= 0.9; x += 0.1) {
      hi += sum(window.__cube.wc.sample(x, 0.18));
      lo += sum(window.__cube.wc.sample(x, 0.82));
    } return [hi, lo]; })()`;
  await api('window.__cube.setLive(false)');
  await page.waitForTimeout(400); // let any in-flight cycle finish
  await api('window.__cube.paintOnce()');
  await page.waitForTimeout(500);
  const before = await api(probe);
  await page.evaluate(() => {
    const t = window.__cube.three;
    t.camera.position.set(1.6, 3.4, 1.6); // look down from above eye height
    t.controls.update();
  });
  await page.waitForTimeout(100); // damping settles
  await api('window.__cube.paintOnce()');
  await page.waitForTimeout(500);
  const after = await api(probe);
  await api('window.__cube.setLive(true)');
  console.log('top/bottom pigment mass before:', before.map((v) => v.toFixed(2)).join('/'), 'after look-down:', after.map((v) => v.toFixed(2)).join('/'));
  if (before[0].toFixed(3) === after[0].toFixed(3) && before[1].toFixed(3) === after[1].toFixed(3)) {
    fails.push('rotating the view should change the painted distribution');
  }
  await page.screenshot({ path: path.join(outDir, 'cube-lookdown.png') });
}

if (errors.length) fails.push(`console errors: ${errors.join(' | ').slice(0, 500)}`);
await browser.close();
server.close();

if (fails.length) {
  console.error('\nCUBE SMOKE FAILED:');
  for (const f of fails) console.error(' -', f);
  process.exit(1);
}
console.log('\ncube smoke green — the mirror repaints, shows, pauses, follows the view.');
