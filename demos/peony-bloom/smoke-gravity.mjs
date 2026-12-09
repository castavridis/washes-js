// smoke-gravity.mjs — boots the gravity cube and proves: six sheets mount with
// the shared 6-channel palette, the geometric adjacency table is symmetric,
// the per-face gravity projection is physically right at a known orientation
// (top face feels ~no in-plane pull, side faces feel ~full pull, straight
// down the canvas), pigment measurably crosses edges while the cube tumbles,
// and the rendered cube's pixels change over time. Run from demos/peony-bloom:
// node smoke-gravity.mjs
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
const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(`http://127.0.0.1:${port}/demos/cube-gravity.html`);
await page.waitForFunction(() => window.__gcube && window.__gcube.frame() > 5, null, { timeout: 20000 });

const fails = [];

// six sheets, one shared 6-pigment palette
{
  const pal = await page.evaluate(() => window.__gcube.sims.map((w) => w.palette().length));
  console.log('palette sizes:', pal.join(', '));
  if (pal.length !== 6 || pal.some((n) => n !== 6)) fails.push(`expected six 6-channel sheets, got [${pal}]`);
}

// adjacency: every edge has a neighbour, and the mapping is symmetric
{
  const bad = await page.evaluate(() => {
    const adj = window.__gcube.adj;
    const bad = [];
    for (let f = 0; f < 6; f++) {
      for (let e = 0; e < 4; e++) {
        const nb = adj[f][e];
        const back = adj[nb.face][nb.edge];
        if (back.face !== f || back.edge !== e) bad.push(`${f}:${e}→${nb.face}:${nb.edge}→${back.face}:${back.edge}`);
        if (back.flip !== nb.flip) bad.push(`${f}:${e} flip asymmetric`);
      }
    }
    return bad;
  });
  if (bad.length) fails.push(`adjacency not symmetric: ${bad.join(' | ')}`);
  else console.log('adjacency table symmetric across all 24 edges');
}

// physics at identity orientation: the top face (+y, index 2) feels ~zero
// in-plane gravity; the +x face (index 0) feels ~full pull, straight down
// its canvas (gu≈0, gv≈1) — and its sim got a matching gravityStrength
{
  await page.evaluate(() => { window.__gcube.setTumble(false); window.__gcube.setOrientation(0, 0, 0, 1); });
  await page.waitForFunction((n) => window.__gcube.frame() > n + 3, await page.evaluate(() => window.__gcube.frame()), { timeout: 10000 });
  const top = await page.evaluate(() => window.__gcube.faceG(2));
  const side = await page.evaluate(() => window.__gcube.faceG(0));
  const gs = await page.evaluate(() => window.__gcube.sims[0].gravityStrength());
  console.log(`identity: top in-plane ${top.mag.toFixed(3)}, +x in-plane ${side.mag.toFixed(3)} (gu ${side.gu.toFixed(2)}, gv ${side.gv.toFixed(2)}), sim gravityStrength ${gs.toFixed(3)}`);
  if (top.mag > 0.01) fails.push(`top face should feel ~0 in-plane gravity, got ${top.mag}`);
  if (Math.abs(side.mag - 1) > 0.01) fails.push(`+x face should feel ~1 in-plane gravity, got ${side.mag}`);
  if (Math.abs(side.gv - 1) > 0.01) fails.push(`+x face pull should be straight down the canvas (gv≈1), got ${side.gv}`);
  if (gs < 0.01) fails.push(`sim gravityStrength should be > 0 under full pull, got ${gs}`);
}

// ink throw: whipping the cube flips faces into radial mode
{
  await page.evaluate(() => window.__gcube.setSpin(8, 0));
  await page.waitForFunction((n) => window.__gcube.frame() > n + 3, await page.evaluate(() => window.__gcube.frame()), { timeout: 10000 });
  const g = await page.evaluate(() => window.__gcube.faceG(0));
  const dir = await page.evaluate(() => window.__gcube.sims[0].gravityDirection());
  console.log(`whipped at ω≈8: face 0 mode=${g.mode} cent=${g.cent.toFixed(2)}, sim gravityDirection=${JSON.stringify(dir)}`);
  if (g.mode !== 'radial') fails.push(`hard spin should flip faces to radial throw, got mode=${g.mode}`);
  if (dir !== 'radial') fails.push(`sim gravityDirection should be 'radial' while whipped, got ${JSON.stringify(dir)}`);
  await page.evaluate(() => window.__gcube.setOrientation(0, 0, 0, 1)); // also zeroes spin
  await page.waitForFunction((n) => window.__gcube.frame() > n + 3, await page.evaluate(() => window.__gcube.frame()), { timeout: 10000 });
  const g2 = await page.evaluate(() => window.__gcube.faceG(0));
  if (g2.mode !== 'vector') fails.push(`spin zeroed — faces should return to vector gravity, got ${g2.mode}`);
  else console.log('spin stopped — faces back on plain tilted gravity');
}

// pigment crosses edges while the cube tumbles
{
  await page.evaluate(() => window.__gcube.setTumble(true));
  const before = await page.evaluate(() => window.__gcube.crossed());
  await page.waitForFunction((b) => window.__gcube.crossed() > b + 0.5, before, { timeout: 60000 });
  const after = await page.evaluate(() => window.__gcube.crossed());
  console.log(`edge crossings: ${before.toFixed(2)} → ${after.toFixed(2)} pigment handed around corners`);
}

// the rendered cube visibly changes (textures update + paint moves)
{
  const shotA = await page.screenshot();
  await page.waitForTimeout(2500);
  const shotB = await page.screenshot();
  if (shotA.equals(shotB)) fails.push('rendered cube pixels should change over time');
  else console.log('rendered cube pixels change over time — the faces are alive');
  await page.screenshot({ path: path.join(outDir, 'cube-gravity.png') });
}

if (errors.length) fails.push(`console errors: ${errors.join(' || ')}`);

await browser.close();
server.close();
if (fails.length) {
  console.error('\nSMOKE FAILS:');
  for (const f of fails) console.error(' -', f);
  process.exit(1);
}
console.log('\nsmoke-gravity: all green');
