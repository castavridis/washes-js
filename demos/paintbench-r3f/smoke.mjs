// smoke.mjs — loads the R3F paintbench in headless chromium, drives a
// dip → swirl → stroke sequence through real pointer events, and screenshots.
// Run from demos/paintbench-r3f: node smoke.mjs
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
const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`http://127.0.0.1:${port}/demos/paintbench.html`);
await page.waitForTimeout(2500);

const stage = await page.locator('#stage canvas').boundingBox();
if (!stage) { console.error('FAIL: no R3F canvas'); process.exit(1); }
console.log('stage canvas:', stage);
console.log('status:', await page.locator('#status').textContent());

// Helper: drag through a list of points inside the stage (fractions of the box)
async function drag(pts, stepDelay = 30) {
  const abs = pts.map(([fx, fy]) => [stage.x + stage.width * fx, stage.y + stage.height * fy]);
  await page.mouse.move(abs[0][0], abs[0][1]);
  await page.mouse.down();
  for (const [x, y] of abs.slice(1)) {
    await page.mouse.move(x, y, { steps: 6 });
    await page.waitForTimeout(stepDelay);
  }
  await page.mouse.up();
}

// Report what the sim thinks is under a few probe points by reading status after acts.
// 1) dip the glass (left-front) and hold
const dipPt = await page.evaluate(() => window.__benchProbe || null);
await page.mouse.move(stage.x + stage.width * 0.18, stage.y + stage.height * 0.72);
await page.mouse.down();
await page.waitForTimeout(1200);
await page.mouse.up();
console.log('after dip:', await page.locator('#status').textContent());

// 2) swirl the middle cake
await drag([[0.47, 0.78], [0.5, 0.74], [0.53, 0.78], [0.5, 0.81], [0.47, 0.78], [0.53, 0.74]]);
console.log('after swirl:', await page.locator('#status').textContent());

// 3) paint a stroke across the paper
await drag([[0.35, 0.35], [0.45, 0.3], [0.55, 0.33], [0.65, 0.3], [0.72, 0.35]]);
console.log('after stroke:', await page.locator('#status').textContent());

// 4) rinse the dirty brush back in the glass — murk should rise
await page.mouse.move(stage.x + stage.width * 0.18, stage.y + stage.height * 0.72);
await page.mouse.down();
await page.waitForTimeout(900);
await page.mouse.up();
console.log('after rinse:', await page.locator('#murkReadout').textContent());

await page.waitForTimeout(800);
await page.screenshot({ path: path.join(outDir, 'smoke-after.png') });

// ---- physics checks -------------------------------------------------------
const fails = [];

// 5) bristle splay: pressing the brush into the paper must squash the cone
await page.mouse.move(stage.x + stage.width * 0.5, stage.y + stage.height * 0.33);
await page.mouse.down();
await page.waitForTimeout(400);
const splay = await page.evaluate(() => window.__bench.brush.splay);
await page.mouse.up();
console.log('splay while pressed on paper:', splay);
if (!(splay > 0.2)) fails.push(`splay while painting should exceed 0.2, got ${splay}`);

// 6) knock the glass over: press at bench level beside it and sweep through
await drag([[0.34, 0.86], [0.26, 0.82], [0.18, 0.76], [0.10, 0.70], [0.04, 0.66]], 50);
await page.waitForTimeout(1500);
let spilled = await page.evaluate(() => window.__bench.glass.spilled);
if (!spilled) { // one more, more violent, pass
  await drag([[0.38, 0.88], [0.24, 0.80], [0.12, 0.72], [0.02, 0.64]], 25);
  await page.waitForTimeout(1500);
  spilled = await page.evaluate(() => window.__bench.glass.spilled);
}
console.log('glass spilled after sweep:', spilled);
console.log('status:', await page.locator('#status').textContent());
console.log('murk readout:', await page.locator('#murkReadout').textContent());
await page.screenshot({ path: path.join(outDir, 'smoke-knocked.png') });
if (!spilled) fails.push('sweeping through the glass should knock it over');

// 7) dipping a spilled glass must not refill the brush
const wtrBefore = await page.evaluate(() => window.__bench.brush.water);
await page.mouse.move(stage.x + stage.width * 0.18, stage.y + stage.height * 0.72);
await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up();
const wtrAfter = await page.evaluate(() => window.__bench.brush.water);
console.log('water before/after dipping the spilled glass:', wtrBefore, wtrAfter);
if (spilled && wtrAfter - wtrBefore > 0.02) fails.push('a spilled glass should not load water');

// 8) Fresh water rights + refills the glass
console.log('bodies before fresh:', await page.evaluate(() => {
  const p = window.__bench.phys, out = {};
  const dump = (b) => { const t = b.translation(); return [+t.x.toFixed(2), +t.y.toFixed(2), +t.z.toFixed(2)]; };
  if (p.glassBody?.current) out.glass = dump(p.glassBody.current);
  for (const k in p.cakeBodies) if (p.cakeBodies[k].current) out[k] = dump(p.cakeBodies[k].current);
  return out;
}));
await page.locator('#fresh').click();
await page.waitForTimeout(50);
console.log('right after fresh:', await page.evaluate(() => {
  const p = window.__bench.phys, b = p.glassBody?.current;
  const t = b ? b.translation() : {};
  return { spilled: window.__bench.glass.spilled, upY: p.glassUpY, x: +t.x?.toFixed(2), y: +t.y?.toFixed(2), z: +t.z?.toFixed(2) };
}));
await page.waitForTimeout(550);
const freshState = await page.evaluate(() => ({
  spilled: window.__bench.glass.spilled,
  upY: window.__bench.phys ? window.__bench.phys.glassUpY : null,
}));
console.log('after Fresh water:', freshState);
if (freshState.spilled) fails.push('Fresh water should un-spill the glass');
if (freshState.upY != null && freshState.upY < 0.95) fails.push(`glass should stand upright after Fresh water, upY=${freshState.upY}`);

// 9) dipping works again after the refill
await page.mouse.move(stage.x + stage.width * 0.18, stage.y + stage.height * 0.72);
await page.mouse.down(); await page.waitForTimeout(900); await page.mouse.up();
const wtrRefilled = await page.evaluate(() => window.__bench.brush.water);
console.log('water after dipping the refilled glass:', wtrRefilled);
if (wtrAfter < 0.95 && !(wtrRefilled - wtrAfter > 0.02)) fails.push('dipping the refilled glass should load water again');
await page.screenshot({ path: path.join(outDir, 'smoke-refilled.png') });

if (fails.length) { console.error('PHYSICS FAILS:'); fails.forEach((f) => console.error(' -', f)); }

// gauge sanity
const gauges = await page.evaluate(() => ({
  wtr: document.getElementById('gWtr').style.height,
  pnt: document.getElementById('gPnt').style.height,
  cup: document.getElementById('gCup').style.height,
  murk: document.getElementById('murkReadout').textContent,
}));
console.log('gauges:', gauges);

if (errors.length) { console.error('CONSOLE ERRORS:'); errors.forEach((e) => console.error(' -', e)); }
await browser.close();
server.close();
const bad = errors.length + fails.length;
console.log(bad ? 'SMOKE: errors present' : 'SMOKE: ok');
process.exit(bad ? 1 : 0);
