// smoke.mjs — loads the R3F paintbench in headless chromium, drives the
// painting loop and the physics through real pointer events, and screenshots.
// Gestures aim by PROJECTING world coordinates through the live camera
// (window.__bench.phys.project), so the test survives layout/camera changes.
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

// fx=off: software rendering crawls under the post-processing composer;
// the gesture suite runs without it, and a beauty shot with fx on comes last
await page.goto(`http://127.0.0.1:${port}/demos/paintbench.html?fx=off`);
await page.waitForFunction(() => window.__bench && window.__bench.phys && window.__bench.phys.project, null, { timeout: 15000 });
await page.waitForTimeout(1200); // let physics settle

const fails = [];

// the bench boots with the board tilted (36°) and gravity applied — verify,
// then flatten for the gesture suite's flat-sheet geometry
{
  await page.waitForFunction(() => typeof window.__bench.phys.easelDeg === 'function', null, { timeout: 20000 });
  const deg = await page.evaluate(() => window.__bench.phys.easelDeg());
  const grav = await page.locator('#gravReadout').textContent();
  console.log('boot easel:', deg.toFixed(1), '—', grav);
  if (!(deg > 25)) fails.push(`bench should boot tilted ~36°, got ${deg.toFixed(1)}`);
  if (!/gravityStrength\(0\.01/.test(grav)) fails.push(`boot tilt should drive gravity, readout: ${grav}`);
  await page.locator('#easel').fill('0');
  await page.waitForTimeout(1000);
}

// world → CSS pixels through the live camera
const pt = (x, y, z) => page.evaluate(([a, b, c]) => window.__bench.phys.project(a, b, c), [x, y, z]);

// drag through a list of world points
async function dragWorld(worldPts, stepDelay = 30) {
  const abs = [];
  for (const w of worldPts) abs.push(await pt(...w));
  await page.mouse.move(abs[0].x, abs[0].y);
  await page.mouse.down();
  for (const p of abs.slice(1)) {
    await page.mouse.move(p.x, p.y, { steps: 6 });
    await page.waitForTimeout(stepDelay);
  }
  await page.mouse.up();
}

// bench anchors (world units): glass front at dip height, yellow cake, paper line
const GLASS_FRONT = [-8, 1.0, 6.0];
const CAKE = [-0.6, 0.9, 5.2];

console.log('status:', await page.locator('#status').textContent());

// 1) dip the glass and hold
{
  const p = await pt(...GLASS_FRONT);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.waitForTimeout(1200);
  const rimGlow = await page.evaluate(() => +(window.__bench.phys.indRim ?? 0).toFixed(2));
  await page.mouse.up();
  console.log('after dip:', await page.locator('#status').textContent(), '· rim glow mid-dip:', rimGlow);
  if (!(rimGlow > 0.3)) fails.push(`the goblet rim should glow while dipping, got ${rimGlow}`);
}

// 2) swirl the middle cake
await dragWorld([
  [-1.1, 0.9, 5.0], [-0.4, 0.9, 4.7], [0, 0.9, 5.2], [-0.4, 0.9, 5.7],
  [-1.1, 0.9, 5.3], [-0.2, 0.9, 4.8],
]);
console.log('after swirl:', await page.locator('#status').textContent());
{
  const damp = await page.evaluate(() => +window.__bench.cakes[window.__bench.PIGS[1]].damp.toFixed(2));
  console.log('cake damp after swirl:', damp);
  if (!(damp > 0.1)) fails.push(`swirling should dampen the cake, got ${damp}`);
  // the cake is an INCH of pigment: working it must carve the depth field
  const dpt = await page.evaluate(() => {
    const info = window.__bench.cakeDepth(window.__bench.PIGS[1]);
    let min = Infinity;
    for (const v of info.grid) min = Math.min(min, v);
    return { min: +min.toFixed(3), rev: info.rev, full: window.__bench.T.CAKE_DEPTH };
  });
  console.log('cake depth after swirl (min of the inch, carve rev):', dpt);
  if (!(dpt.min < dpt.full)) fails.push(`swirling should carve the inch of pigment, min depth still ${dpt.min}`);
  if (!(dpt.rev > 0)) fails.push('the depth field revision should bump when carved');
}

// 3) paint a stroke across the paper
await dragWorld([
  [-1.8, 0.2, -2.0], [0, 0.2, -3.2], [2, 0.2, -2.4], [4, 0.2, -3.2], [5.6, 0.2, -2.2],
]);
console.log('after stroke:', await page.locator('#status').textContent());

// 4) rinse the dirty brush back in the glass — murk should rise
{
  const p = await pt(...GLASS_FRONT);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  console.log('after rinse:', await page.locator('#murkReadout').textContent());
}

await page.waitForTimeout(800);
await page.screenshot({ path: path.join(outDir, 'smoke-after.png') });

// 5) bristle splay: pressing the brush into the paper must squash the cone
{
  const p = await pt(2, 0.2, -2.6);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  // the squash builds per rendered frame, so poll — software rendering is slow
  const splayOk = await page.waitForFunction(() => window.__bench.brush.splay > 0.2, null, { timeout: 4000 })
    .then(() => true).catch(() => false);
  const splay = await page.evaluate(() => window.__bench.brush.splay);
  await page.mouse.up();
  console.log('splay while pressed on paper:', splay);
  if (!splayOk) fails.push(`splay while painting should exceed 0.2, got ${splay}`);
}

// 5.5) easel: tilting the board must drive the engine's gravity, and the
// tilted sheet must still take strokes (pressure now acts along its normal)
{
  await page.locator('#easel').fill('60');
  await page.waitForTimeout(1000); // the board eases to its angle
  const deg = await page.evaluate(() => window.__bench.phys.easelDeg());
  const grav = await page.locator('#gravReadout').textContent();
  console.log('easel at', deg.toFixed(1), '—', grav);
  if (!(deg > 50)) fails.push(`easel should tilt to ~60°, got ${deg.toFixed(1)}`);
  if (!/gravityStrength\(0\.02/.test(grav)) fails.push(`easel tilt should drive gravity, readout: ${grav}`);
  // press the middle of the tilted board
  const th = (60 * Math.PI) / 180, pivotZ = -2.6 + 9.45 / 2;
  const cy = 0.05 + Math.sin(th) * (9.45 / 2);
  const cz = pivotZ - Math.cos(th) * (9.45 / 2);
  const p = await pt(2, cy + 0.1, cz);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const tiltSplayOk = await page.waitForFunction(
    () => window.__bench.brush.zone === 'paper' && window.__bench.brush.splay > 0.1,
    null, { timeout: 4000 }).then(() => true).catch(() => false);
  const st = await page.evaluate(() => ({ zone: window.__bench.brush.zone, splay: +window.__bench.brush.splay.toFixed(2) }));
  await page.mouse.up();
  console.log('pressed tilted sheet:', st);
  if (!tiltSplayOk) fails.push(`pressing the tilted sheet should splay on zone paper, got ${JSON.stringify(st)}`);
  await page.locator('#easel').fill('0');
  await page.waitForTimeout(1000);
}

// 6) camera: right-drag orbits, wheel zooms (left button must NOT move it)
{
  const cam0 = await page.evaluate(() => window.__bench.phys.getCamera());
  const mid = await pt(0, 0.5, 0);
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(mid.x + 180, mid.y + 60, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(400);
  const cam1 = await page.evaluate(() => window.__bench.phys.getCamera());
  const moved = Math.hypot(...cam0.pos.map((v, i) => v - cam1.pos[i]));
  console.log('camera moved by orbit:', moved.toFixed(2));
  if (!(moved > 1)) fails.push(`right-drag should orbit the camera, moved ${moved}`);
  const dist1 = Math.hypot(...cam1.pos.map((v, i) => v - cam1.target[i]));
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(400);
  const cam2 = await page.evaluate(() => window.__bench.phys.getCamera());
  const dist2 = Math.hypot(...cam2.pos.map((v, i) => v - cam2.target[i]));
  console.log('distance before/after wheel zoom:', dist1.toFixed(2), dist2.toFixed(2));
  if (!(dist2 < dist1 - 0.5)) fails.push('wheel should zoom the camera in');
  // back to the painter preset so the knock geometry below is predictable
  await page.locator('#viewPainter').click();
  await page.waitForTimeout(900);
}

// 6.5) a slow graze should wobble the glass — not fling it, not topple it
{
  const g0 = await page.evaluate(() => {
    const t = window.__bench.phys.glassBody.current.translation();
    return [t.x, t.z];
  });
  // a genuinely slow, continuous push: many tiny hops, ~2.5 world units/sec
  const grazePts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    grazePts.push([-5.6 + (-9.6 - -5.6) * t, 0.05, 5.2 + (3.9 - 5.2) * t]);
  }
  await dragWorld(grazePts, 55);
  await page.waitForTimeout(1300);
  const st = await page.evaluate(() => {
    const p = window.__bench.phys;
    const t = p.glassBody.current.translation();
    return { sp: window.__bench.glass.spilled, up: +p.glassUpY.toFixed(3), x: +t.x.toFixed(2), z: +t.z.toFixed(2) };
  });
  const drift = Math.hypot(st.x - g0[0], st.z - g0[1]);
  console.log('after slow graze:', st, 'drift:', drift.toFixed(2));
  if (st.sp) fails.push('a slow graze should not topple the glass');
  if (!st.sp && st.up < 0.97) fails.push(`glass should settle upright after a slow graze, upY=${st.up}`);
  // the push itself travels ~4 units into the glass; "flung" means well beyond that
  if (drift > 5) fails.push(`a slow graze should not fling the glass (drifted ${drift.toFixed(2)})`);
}

// 7) knock the glass over: press at bench level beside it and sweep through
await dragWorld([
  [-3.5, 0.05, 5.6], [-5.5, 0.05, 5.0], [-8, 0.05, 4.3], [-10.5, 0.05, 3.8], [-12, 0.05, 3.4],
], 50);
await page.waitForTimeout(1500);
let spilled = await page.evaluate(() => window.__bench.glass.spilled);
if (!spilled) { // one more, more violent, pass
  await dragWorld([
    [-3, 0.05, 6.0], [-6, 0.05, 5.0], [-9, 0.05, 4.0], [-12, 0.05, 3.2],
  ], 25);
  await page.waitForTimeout(1500);
  spilled = await page.evaluate(() => window.__bench.glass.spilled);
}
console.log('glass spilled after sweep:', spilled);
console.log('status:', await page.locator('#status').textContent());
console.log('murk readout:', await page.locator('#murkReadout').textContent());
await page.screenshot({ path: path.join(outDir, 'smoke-knocked.png') });
if (!spilled) fails.push('sweeping through the glass should knock it over');
if (spilled) {
  const pitcherGlow = await page.evaluate(() => +(window.__bench.phys.indPitcher ?? 0).toFixed(2));
  console.log('pitcher glow while spilled:', pitcherGlow);
  if (!(pitcherGlow > 0.2)) fails.push(`the pitcher should glow while the goblet lies spilled, got ${pitcherGlow}`);
}

// 8) dipping a spilled glass must not refill the brush
const wtrBefore = await page.evaluate(() => window.__bench.brush.water);
{
  const p = await pt(...GLASS_FRONT);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up();
}
const wtrAfter = await page.evaluate(() => window.__bench.brush.water);
console.log('water before/after dipping the spilled glass:', wtrBefore, wtrAfter);
if (spilled && wtrAfter - wtrBefore > 0.02) fails.push('a spilled glass should not load water');

// 9) Fresh water (in the kit drawer) rights + refills the glass
console.log('bodies before fresh:', await page.evaluate(() => {
  const p = window.__bench.phys, out = {};
  const dump = (b) => { const t = b.translation(); return [+t.x.toFixed(2), +t.y.toFixed(2), +t.z.toFixed(2)]; };
  if (p.glassBody?.current) out.glass = dump(p.glassBody.current);
  for (const k in p.cakeBodies) if (p.cakeBodies[k].current) out[k] = dump(p.cakeBodies[k].current);
  return out;
}));
await page.locator('#kitToggle').click();
await page.locator('#fresh').click();
await page.locator('#kitToggle').click();
await page.waitForTimeout(600);
const freshState = await page.evaluate(() => ({
  spilled: window.__bench.glass.spilled,
  upY: window.__bench.phys ? window.__bench.phys.glassUpY : null,
}));
console.log('after Fresh water:', freshState);
if (freshState.spilled) fails.push('Fresh water should un-spill the glass');
if (freshState.upY != null && freshState.upY < 0.95) fails.push(`glass should stand upright after Fresh water, upY=${freshState.upY}`);

// 10) dipping works again after the refill
{
  const p = await pt(...GLASS_FRONT);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.waitForTimeout(900); await page.mouse.up();
}
const wtrRefilled = await page.evaluate(() => window.__bench.brush.water);
console.log('water after dipping the refilled glass:', wtrRefilled);
if (wtrAfter < 0.95 && !(wtrRefilled - wtrAfter > 0.02)) fails.push('dipping the refilled glass should load water again');
await page.screenshot({ path: path.join(outDir, 'smoke-refilled.png') });

// 11) tapping the porcelain pitcher pours fresh water
{
  const p = await pt(11, 2.2, -0.5);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(400);
  const st = await page.locator('#status').textContent();
  console.log('after pitcher tap:', st);
  // the tap echoes "pitcher pours"; the pour's own freshWater echo may have
  // already replaced it by the time we read, depending on frame pacing
  if (!/pitcher pours|fresh water/.test(st)) fails.push(`tapping the pitcher should pour fresh water, status: ${st}`);
}

// 12) the 3D cake drawer: slide out, select slot 3, fly a library cake in
{
  await page.locator('#cakesToggle').click();
  await page.waitForTimeout(1300); // slide + camera lean-in
  const pan = await page.evaluate(() => {
    const t = window.__bench.phys.cakeBodies[2].current.translation();
    return [t.x, t.y + 0.7, t.z];
  });
  let p = await pt(...pan);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(250);
  const cp = await page.evaluate(() => window.__bench.phys.cakeDrawer.cakeWorldPos('french-ultramarine'));
  p = await pt(...cp);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(1200); // the flight + the palette() landing
  const st = await page.evaluate(() => ({
    pigs: [...window.__bench.PIGS],
    channels: window.__bench.wc.channels(),
  }));
  console.log('after cake swap:', st);
  if (st.channels !== 3) fails.push(`the tray must stay three channels, got ${st.channels}`);
  if (st.pigs[2] !== 'french-ultramarine') fails.push(`slot 3 should hold french-ultramarine, got ${st.pigs[2]}`);
  if (st.pigs.length !== 3) fails.push(`three cakes max, got ${st.pigs.length}`);
  await page.locator('#cakesToggle').click();
  await page.waitForTimeout(1100); // slide shut + camera back
}

// 13) the brush rack: pick the small No. 2, engine size follows
{
  const p = await pt(1.0, 0.5, 7.15);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(300);
  const st = await page.evaluate(() => ({
    idx: window.__bench.activeBrushIndex(), size: window.__bench.wc.brushSize(),
  }));
  console.log('after picking No. 2:', st);
  if (st.idx !== 0 || Math.abs(st.size - 0.016) > 1e-6) {
    fails.push(`picking the No. 2 should set brushSize(0.016), got ${JSON.stringify(st)}`);
  }
}

// 14) the flat wash brush, the masking fluid, and the mask eraser
{
  let p = await pt(1.0 + 5 * 1.15, 0.5, 7.15); // the flat 1"
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(250);
  const flat = await page.evaluate(() => ({
    idx: window.__bench.activeBrushIndex(), size: window.__bench.wc.brushSize(),
  }));
  console.log('after picking the flat:', flat);
  if (flat.idx !== 5 || Math.abs(flat.size - 0.09) > 1e-6) {
    fails.push(`picking the flat should set brushSize(0.09), got ${JSON.stringify(flat)}`);
  }
  // masking fluid: lay resist across the sheet's middle
  p = await pt(-4.6, 0.6, 7.0);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(250);
  await dragWorld([[1, 0.2, -2.6], [2, 0.2, -2.6], [3, 0.2, -2.6]], 90);
  const masked = await page.evaluate(() => window.__bench.wc.sample(0.5, 0.49).mask);
  console.log('mask after the pen:', masked);
  if (!(masked > 0.1)) fails.push(`the masking pen should lay resist, mask=${masked}`);
  // the eraser rubs it off
  p = await pt(-5.9, 0.45, 7.05);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(250);
  await dragWorld([[0.6, 0.2, -2.6], [2, 0.2, -2.6], [3.4, 0.2, -2.6]], 90);
  const erased = await page.evaluate(() => window.__bench.wc.sample(0.5, 0.49).mask);
  console.log('mask after the eraser:', erased);
  if (!(erased < 0.1)) fails.push(`the eraser should clear the resist, mask=${erased}`);
  // and the hand takes the No. 8 back
  p = await pt(1.0 + 2 * 1.15, 0.5, 7.15);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down(); await page.mouse.up();
}

// 15) the mixing palette: shed two pigments into one well, the pool holds the
// mix, a rinsed brush picks the blend back up, and the rag wipes it all off
{
  // a swirl path inside a well, built around its live world position
  const wellPts = async (i) => {
    const c = await page.evaluate((j) => window.__bench.phys.wellWorldPos(j), i);
    const o = [[0, 0], [0.25, 0.1], [0, 0.25], [-0.25, 0], [0, -0.25], [0.25, -0.1], [0, 0.2]];
    return o.map(([dx, dz]) => [c[0] + dx, c[1] + 0.05, c[2] + dz]);
  };
  const dipGlass = async (ms) => {
    const p = await pt(...GLASS_FRONT);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up();
  };
  // load the slot-0 cake, lay it into well 1
  await dipGlass(900);
  await dragWorld([
    [-4.3, 0.9, 5.0], [-3.6, 0.9, 4.7], [-3.2, 0.9, 5.2], [-3.6, 0.9, 5.7],
    [-4.3, 0.9, 5.3], [-3.4, 0.9, 4.8],
  ]);
  await dragWorld(await wellPts(0));
  // rinse, load the slot-1 cake, and swirl the SAME well: the pool mixes
  await dipGlass(1200);
  await dragWorld([
    [-1.1, 0.9, 5.0], [-0.4, 0.9, 4.7], [0, 0.9, 5.2], [-0.4, 0.9, 5.7],
    [-1.1, 0.9, 5.3], [-0.2, 0.9, 4.8],
  ]);
  await dragWorld(await wellPts(0));
  const pool = await page.evaluate(() => {
    const b = window.__bench, w = b.wells[0];
    return { p0: +w.pigs[b.PIGS[0]].toFixed(3), p1: +w.pigs[b.PIGS[1]].toFixed(3), water: +w.water.toFixed(3) };
  });
  console.log('well 1 pool after two pigments:', pool);
  if (!(pool.p0 > 0.01)) fails.push(`the pool should hold the first pigment, got ${JSON.stringify(pool)}`);
  if (!(pool.p1 > 0.01)) fails.push(`the pool should hold the second pigment too, got ${JSON.stringify(pool)}`);
  if (!(pool.water > 0.02)) fails.push(`the pool should hold water, got ${JSON.stringify(pool)}`);
  // rinse the brush, then swirl the pool: the brush comes away with the MIX
  await dipGlass(1600);
  const before = await page.evaluate(() => {
    const b = window.__bench;
    return { p0: b.brush.pigs[b.PIGS[0]], p1: b.brush.pigs[b.PIGS[1]] };
  });
  await dragWorld(await wellPts(0));
  const picked = await page.evaluate(() => {
    const b = window.__bench;
    return { p0: +b.brush.pigs[b.PIGS[0]].toFixed(3), p1: +b.brush.pigs[b.PIGS[1]].toFixed(3) };
  });
  console.log('brush load before/after the pool pickup:', before, picked);
  if (!(picked.p0 > before.p0 + 0.005 && picked.p1 > before.p1 + 0.005)) {
    fails.push(`the brush should pick the two-pigment mix back up, before ${JSON.stringify(before)} after ${JSON.stringify(picked)}`);
  }
  // the linen rag wipes everything off the porcelain
  const rag = await page.evaluate(() => {
    const t = window.__bench.phys.propBodies.rag.body.current.translation();
    return [t.x, t.y + 0.2, t.z];
  });
  const rp = await pt(...rag);
  await page.mouse.move(rp.x, rp.y);
  await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(200);
  const wiped = await page.evaluate(() => {
    const b = window.__bench;
    let t = 0;
    for (const w of b.wells) { t += w.water; for (const k of b.PIGS) t += w.pigs[k]; }
    return +t.toFixed(3);
  });
  console.log('palette total after the rag:', wiped, '·', await page.locator('#paletteReadout').textContent());
  if (wiped > 0.001) fails.push(`the rag should wipe the palette clean, total ${wiped}`);
}

if (fails.length) { console.error('PHYSICS FAILS:'); fails.forEach((f) => console.error(' -', f)); }

// gauge sanity
const gauges = await page.evaluate(() => ({
  wtr: document.getElementById('gWtr').style.height,
  pnt: document.getElementById('gPnt').style.height,
  cup: document.getElementById('gCup').style.height,
  murk: document.getElementById('murkReadout').textContent,
}));
console.log('gauges:', gauges);

// beauty pass: reload with post-processing on, screenshot, no assertions.
// Wait for the physics subtree (glass body) — the bench lives in Suspense.
await page.goto(`http://127.0.0.1:${port}/demos/paintbench.html`);
await page.waitForFunction(
  () => window.__bench && window.__bench.phys && window.__bench.phys.glassBody
    && window.__bench.phys.glassBody.current,
  null, { timeout: 30000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(outDir, 'smoke-beauty.png') });
const measureFps = () => page.evaluate(() => new Promise((res) => {
  let n = 0;
  const t0 = performance.now();
  const tick = () => {
    n += 1;
    if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
    else res(+(n / ((performance.now() - t0) / 1000)).toFixed(1));
  };
  requestAnimationFrame(tick);
}));
const fpsFull = await measureFps();

// 16) lite mode: minimal environment, the sim at full speed — still paints
{
  await page.goto(`http://127.0.0.1:${port}/demos/paintbench.html?lite=1`);
  await page.waitForFunction(() => typeof window.__bench?.phys?.easelDeg === 'function', null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.locator('#easel').fill('0');
  await page.waitForTimeout(900);
  await dragWorld([
    [-1.8, 0.2, -2.0], [0, 0.2, -3.2], [2, 0.2, -2.4], [4, 0.2, -3.2],
  ]);
  const st = await page.locator('#status').textContent();
  console.log('lite stroke:', st.slice(0, 60));
  if (!/stroke\(/.test(st)) fails.push(`lite mode should still paint, status: ${st}`);
  const fpsLite = await measureFps();
  console.log(`render fps — full set: ${fpsFull} · lite: ${fpsLite}`);
  await page.screenshot({ path: path.join(outDir, 'smoke-lite.png') });
}

if (errors.length) { console.error('CONSOLE ERRORS:'); errors.forEach((e) => console.error(' -', e)); }
await browser.close();
server.close();
const bad = errors.length + fails.length;
console.log(bad ? 'SMOKE: errors present' : 'SMOKE: ok');
process.exit(bad ? 1 : 0);
