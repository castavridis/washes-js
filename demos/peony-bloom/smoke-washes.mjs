// smoke-washes.mjs — boots the bloom-painting page in headless chromium and
// proves the 3D rig actually drives the Washes engine: petals get painted as
// the clock passes them, pigment lands on the sheet (sample()), species swap
// re-palettes + repaints, and a backward scrub starts a fresh sheet.
// Run from demos/peony-bloom: node smoke-washes.mjs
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

await page.goto(`http://127.0.0.1:${port}/demos/peony-washes.html`);
await page.waitForFunction(() => window.__peony && window.__peony.wc, null, { timeout: 20000 });
await page.waitForTimeout(600);

const fails = [];
const api = (expr) => page.evaluate((e) => (0, eval)(e), expr);

// how much pigment sits on the sheet — sum deposited+suspended over a coarse probe grid
const sheetMass = () => page.evaluate(() => {
  const wc = window.__peony.wc;
  let sum = 0;
  for (let y = 0.1; y < 1; y += 0.08) {
    for (let x = 0.1; x < 1; x += 0.08) {
      const s = wc.sample(x, y);
      const ch = s.channels || [s.suspended, s.deposited].flatMap((o) => o ? Object.values(o) : []);
      if (Array.isArray(ch)) sum += ch.reduce((a, b) => a + (+b || 0), 0);
      else if (s.suspended && s.deposited) {
        sum += Object.values(s.suspended).reduce((a, b) => a + b, 0);
        sum += Object.values(s.deposited).reduce((a, b) => a + b, 0);
      }
    }
  }
  return sum;
});

// the bloom clock drives the brush: paint count + sheet mass grow with t
{
  await api('window.__peony.pause()');
  await api('window.__peony.setBloom(0.35)');
  await page.waitForTimeout(400);
  const c35 = await api('window.__peony.paintedCount()');
  const m35 = await sheetMass();
  await api('window.__peony.setBloom(0.9)');
  await page.waitForTimeout(400);
  const c90 = await api('window.__peony.paintedCount()');
  const m90 = await sheetMass();
  console.log('petals painted:', c35, '→', c90, '| sheet mass:', m35.toFixed(3), '→', m90.toFixed(3));
  if (!(c35 > 5)) fails.push(`petals should be painted by t=0.35, got ${c35}`);
  if (!(c90 > c35 + 15)) fails.push(`more petals by t=0.9 (${c35} → ${c90})`);
  if (!(m35 > 0)) fails.push('pigment should be on the sheet at t=0.35');
  if (!(m90 > m35 * 1.3)) fails.push(`sheet mass should grow with bloom (${m35} → ${m90})`);
  await page.screenshot({ path: path.join(outDir, 'washes-peony-090.png') });
}

// scrubbing back starts a fresh sheet repainted only to t
{
  const cBefore = await api('window.__peony.paintedCount()');
  await api('window.__peony.setBloom(0.3)');
  await page.waitForTimeout(300);
  const cAfter = await api('window.__peony.paintedCount()');
  console.log('backward scrub repaint:', cBefore, '→', cAfter);
  if (!(cAfter < cBefore)) fails.push(`backward scrub should repaint fewer petals (${cBefore} → ${cAfter})`);
}

// species swap re-palettes the sheet and repaints
{
  const sp = await api(`window.__peony.showModel('ranunculus')`);
  if (sp !== 'ranunculus') fails.push('showModel(ranunculus) refused');
  await page.waitForTimeout(400);
  const names = await page.evaluate(() => window.__peony.wc.palette().map((p) => p.slug || p.name));
  console.log('sheet palette now:', names.join(', '));
  if (!names.some((n) => /orange/i.test(String(n)))) fails.push(`ranunculus palette should hold brilliant-orange, got ${names}`);
  await api('window.__peony.setBloom(1)');
  await page.waitForTimeout(600);
  const m = await sheetMass();
  if (!(m > 0)) fails.push('ranunculus full bloom should leave pigment on the sheet');
  await page.screenshot({ path: path.join(outDir, 'washes-ranunculus-full.png') });
}

// the sheet dries on demand
{
  await api('window.__peony.drySheet()');
  await page.waitForTimeout(300);
  // drip toggle: tilts the sheet + runs on, and off again
{
  await page.evaluate(() => window.__peony.setDrip(true));
  const on = await page.evaluate(() => [window.__peony.wc.runs(), window.__peony.wc.gravityStrength()]);
  console.log('drip on:', JSON.stringify(on));
  if (!on[0] || !(on[1] > 0)) fails.push('setDrip(true) should enable runs + gravity');
  await page.evaluate(() => window.__peony.setDrip(false));
  const off = await page.evaluate(() => [window.__peony.wc.runs(), window.__peony.wc.gravityStrength()]);
  if (off[0] || off[1] !== 0) fails.push('setDrip(false) should flatten the sheet');
}

const wet = await page.evaluate(() => window.__peony.wc.sample(0.5, 0.4).wetness);
  console.log('wetness after dry():', wet);
  if (!(wet < 0.05)) fails.push(`dry() should zero wetness, got ${wet}`);
  await page.screenshot({ path: path.join(outDir, 'washes-dried.png') });
}

if (errors.length) fails.push(`console errors: ${errors.join(' | ').slice(0, 500)}`);
await browser.close();
server.close();

if (fails.length) {
  console.error('\nWASHES SMOKE FAILED:');
  for (const f of fails) console.error(' -', f);
  process.exit(1);
}
console.log('\nwashes smoke green — the bloom paints, scrubs, re-palettes, dries.');
