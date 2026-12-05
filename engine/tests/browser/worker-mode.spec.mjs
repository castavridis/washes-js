// worker-mode.spec.mjs — real-browser proof of the v2.6.1 whole-engine
// worker mode (washes-worker-host.js / washes-worker-client.js): the parts
// node cannot reach — a module worker loading the engine, the transferred
// OffscreenCanvas, and pixels actually reaching the screen from a worker's
// render. Serves src/ over a loopback HTTP server (module workers need
// real URLs; about:blank has no base to resolve ./washes-worker-client.js
// against).

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import url from 'node:url';

test.use({ launchOptions: { args: ['--no-sandbox'] } });

const here = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..'); // engine/

const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.map': 'application/json' };

const PAGE = `<!DOCTYPE html><html><body style="margin:0">
<div id="host" style="width:640px;height:480px;position:relative"></div>
</body></html>`;

let server, origin;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE);
      return;
    }
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((r) => server.close(r)));

test('the whole engine runs in a worker and paints the transferred canvas', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(origin + '/');

  // Boot worker mode and dry the sheet so the screenshot baseline is calm.
  const info = await page.evaluate(async () => {
    const { createWorkerWashes } = await import('/src/washes-worker-host.js');
    const wc = createWorkerWashes(document.getElementById('host'), {
      seed: 11,
      pigments: ['quinacridone-rose', 'hansa-yellow', 'cerulean-blue',
        'burnt-umber', 'phthalo-green'],
    });
    window._wc = wc;
    const r = await wc.ready;
    await wc.call('dry');
    await wc.call('evaporation', 6);
    return r;
  });
  expect(info.channels).toBe(5);
  expect(info.grid.width).toBeGreaterThan(0);

  await page.waitForTimeout(400); // let the worker render dry paper
  const before = await page.locator('#host').screenshot();

  // Paint through the proxy; the WORKER simulates and renders.
  const sample = await page.evaluate(async () => {
    const wc = window._wc;
    wc.paint(0.5, 0.5, 0.1, 2, 0.9);
    wc.paint(0.3, 0.4, 0.07, 0, 0.8);
    await new Promise((r) => setTimeout(r, 900));
    const g = await wc.call('channels');
    const dims = await wc.grid('size');
    const s = await wc.grid('sample',
      (dims.gridWidth / 2) | 0, (dims.gridHeight / 2) | 0);
    return { channels: g, s };
  });
  expect(sample.channels).toBe(5);
  expect(sample.s.channels[2]).toBeGreaterThan(0); // cerulean landed mid-sheet

  // Pixels reached the SCREEN from the worker's render: the element's
  // screenshot changed where the dabs landed.
  const after = await page.locator('#host').screenshot();
  expect(after.equals(before)).toBe(false);

  // Pointer forwarding: a real pointer drag strokes through the proxy.
  const host = page.locator('#host');
  const box = await host.boundingBox();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.65, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const stroked = await page.evaluate(async () => {
    const wc = window._wc;
    const dims = await wc.grid('size');
    const s = await wc.grid('sample',
      (dims.gridWidth * 0.75) | 0, (dims.gridHeight * 0.62) | 0);
    return s.channels.reduce((a, b) => a + b, 0);
  });
  expect(stroked).toBeGreaterThan(0);

  // Teardown is clean and the page saw no errors throughout.
  await page.evaluate(() => window._wc.destroy());
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});
