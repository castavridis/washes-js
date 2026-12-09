// smoke.mjs — boots the peony bloom scene in headless chromium, drives the
// bloom through the public API, swaps palettes and the OSS stand-in model,
// and screenshots bud/half/full states. Run from demos/peony-bloom: node smoke.mjs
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
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`http://127.0.0.1:${port}/demos/peony-bloom.html`);
await page.waitForFunction(() => window.__peony && window.__peony.three, null, { timeout: 15000 });
await page.waitForTimeout(600);

const fails = [];
const api = (expr) => page.evaluate((e) => (0, eval)(e), expr);

// the bud is closed at boot and the clock advances on its own
{
  const playing = await api('window.__peony.playing()');
  if (!playing) fails.push('should be auto-blooming at boot');
  const t0 = await api('window.__peony.bloom()');
  await page.waitForTimeout(1500);
  const t1 = await api('window.__peony.bloom()');
  console.log('bloom clock:', t0.toFixed(3), '→', t1.toFixed(3));
  if (!(t1 > t0)) fails.push(`bloom should advance while playing (${t0} → ${t1})`);
}

// scrubbing poses petals: hinge angles must widen from bud to full bloom
const hingeAt = async (t) => {
  await api(`window.__peony.setBloom(${t})`);
  return page.evaluate(() => {
    const ps = window.__peony.three.flower.petals;
    return ps.reduce((s, p) => s + p.hinge.rotation.x, 0) / ps.length;
  });
};
{
  await api('window.__peony.pause()');
  const closed = await hingeAt(0);
  await page.screenshot({ path: path.join(outDir, 'peony-bud.png') });
  const half = await hingeAt(0.5);
  await page.screenshot({ path: path.join(outDir, 'peony-half.png') });
  const open = await hingeAt(1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'peony-full.png') });
  console.log('mean hinge angle:', closed.toFixed(3), '→', half.toFixed(3), '→', open.toFixed(3));
  if (!(half > closed && open > half)) fails.push(`petals should open monotonically (${closed} → ${half} → ${open})`);
  const echoed = await page.locator('#status').textContent();
  if (!/setBloom/.test(echoed)) fails.push(`status should echo the API call, got "${echoed}"`);
}

// the ranunculus: dense concentric whorls that open the same way
{
  const sp = await api(`window.__peony.showModel('ranunculus')`);
  if (sp !== 'ranunculus') fails.push(`showModel should accept ranunculus, got ${sp}`);
  const nPetals = await api('window.__peony.three.flower.petals.length');
  console.log('ranunculus petals:', nPetals);
  if (!(nPetals > 60)) fails.push(`ranunculus should be dense (>60 petals), got ${nPetals}`);
  const closed = await hingeAt(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'ranunculus-bud.png') });
  const open = await hingeAt(1);
  if (!(open > closed + 0.2)) fails.push(`ranunculus should open (${closed} → ${open})`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'ranunculus-full.png') });
}

// palettes retint the world
{
  for (const pal of ['noon', 'dusk', 'moon']) {
    const ok = await api(`window.__peony.setPalette('${pal}')`);
    if (!ok) fails.push(`setPalette('${pal}') refused`);
  }
  const current = await api('window.__peony.palette()');
  if (current !== 'moon') fails.push(`palette should be moon, got ${current}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'peony-moon.png') });
  await api(`window.__peony.setPalette('dawn')`);
}

// the CC0 stand-in parsed from its base64 embed and swaps in, and swapping
// back lands on the last species, not blindly on the peony
{
  const kids = await page.evaluate(() => {
    const api = window.__peony;
    api.showModel('kenney');
    return api.three.standIn.visible ? api.three.standIn.children.length : -1;
  });
  console.log('stand-in groups:', kids);
  if (kids < 1) fails.push('Kenney Flower.glb should be parsed and visible after showModel(kenney)');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'peony-standin.png') });
  const back = await api(`window.__peony.showModel(window.__peony.species())`);
  if (back !== 'ranunculus') fails.push(`species() should remember ranunculus through the kenney swap, got ${back}`);
  const again = await api(`window.__peony.showModel('peony')`);
  if (again !== 'peony') fails.push('showModel should swap back to the peony');
}

if (errors.length) fails.push(`console errors: ${errors.join(' | ')}`);
await browser.close();
server.close();

if (fails.length) {
  console.error('\nSMOKE FAILED:');
  for (const f of fails) console.error(' -', f);
  process.exit(1);
}
console.log('\nsmoke green — bud opens, palettes tint, stand-in swaps.');
