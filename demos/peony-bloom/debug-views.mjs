// debug-views.mjs — screenshots the ranunculus at full bloom from the side
// and from above, matching the reference-photo angles. Scratch diagnostic.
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
const species = process.env.SPECIES || 'ranunculus';

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
await page.goto(`http://127.0.0.1:${port}/demos/peony-bloom.html`);
await page.waitForFunction(() => window.__peony, null, { timeout: 15000 });
await page.evaluate((sp) => {
  const api = window.__peony;
  api.pause(); api.setBloom(1); api.autoRotate(false); api.showModel(sp);
}, species);
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, `${species}-view-side.png`) });
await page.evaluate(() => {
  const { camera, controls } = window.__peony.three;
  camera.position.set(0.01, 3.6, 0.3);
  controls.target.set(0, 1.1, 0);
  controls.update();
});
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, `${species}-view-top.png`) });
await browser.close();
server.close();
console.log('views saved for', species);
