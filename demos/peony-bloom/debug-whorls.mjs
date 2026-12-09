// debug-whorls.mjs — color-codes the peony's whorls so intersecting petals
// can be traced to their whorl. Scratch diagnostic, not part of the smoke.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const server = http.createServer((req, res) => {
  fs.readFile(path.join(root, decodeURIComponent(req.url.split('?')[0])), (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': req.url.endsWith('.html') ? 'text/html' : 'text/javascript' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const outDir = process.env.SHOT_DIR || '.';

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
await page.goto(`http://127.0.0.1:${port}/demos/peony-bloom.html`);
await page.waitForFunction(() => window.__peony, null, { timeout: 15000 });

await page.evaluate(() => {
  const api = window.__peony;
  api.pause(); api.setBloom(1); api.autoRotate(false);
  // one flat color per whorl, no lighting ambiguity
  const THREE_COLORS = [0xff0000, 0xff9900, 0xffee00, 0x00cc44, 0x0088ff, 0xbb44ff];
  const petals = api.three.plants.peony.flower.petals;
  // whorl boundaries by petal counts 11,10,9,8,7,6
  const counts = [11, 10, 9, 8, 7, 6];
  let idx = 0;
  counts.forEach((n, wi) => {
    for (let i = 0; i < n; i++, idx++) {
      const m = petals[idx].mesh;
      m.material = m.material.clone();
      m.material.vertexColors = false;
      m.material.color.setHex(THREE_COLORS[wi]);
    }
  });
});
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, 'whorls-side.png') });
// top view
await page.evaluate(() => {
  const { camera, controls } = window.__peony.three;
  camera.position.set(0.01, 4.2, 0.4);
  controls.target.set(0, 1.05, 0);
  controls.update();
});
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, 'whorls-top.png') });
await browser.close();
server.close();
console.log('whorl diagnostics saved');
