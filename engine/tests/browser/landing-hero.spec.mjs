// landing-hero.spec.mjs — real-browser proof of the v2.6.2 landing hero:
// it boots in WORKER mode (createWorkerWashes — the engine lives in a
// module worker, painting through the transferred OffscreenCanvas), the
// organism actually paints, and a quality() switch preserves the painting
// (the 2.6.1 rescale re-census). Serves the REPO root over loopback so
// index.html loads its ES modules exactly as on the live site.

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import url from 'node:url';

test.use({ launchOptions: { args: ['--no-sandbox'] } });

const here = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..', '..'); // repo root

const MIME = {
  '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.html': 'text/html', '.css': 'text/css', '.map': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png',
};

let server, origin;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const file = path.join(ROOT, p);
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

// Painted (non-paper) pixels inside the hero. The display canvas has had
// its control transferred to the worker, but a placeholder canvas is still
// a valid drawImage SOURCE (it carries the worker's latest frame).
const countPainted = () => {
  const host = document.getElementById('wash-hero');
  const src = host.querySelector('canvas');
  if (!src || !src.width) return -1;
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#faf5ec';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    // distance from the paper tone #faf5ec, beyond texture noise
    if (
      Math.abs(d[i] - 250) + Math.abs(d[i + 1] - 245) + Math.abs(d[i + 2] - 236) >
      45
    )
      n++;
  }
  return n;
};

test('hero boots in worker mode and the organism paints', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(origin + '/');

  // worker mode won: the boot marks the host with its engine home
  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toBe('worker');

  // the flourish + organism actually reach the screen through the
  // transferred OffscreenCanvas
  await expect
    .poll(() => page.evaluate(countPainted), { timeout: 30_000, intervals: [1000] })
    .toBeGreaterThan(1500);

  expect(errors, `page errors: ${errors.join('; ')}`).toEqual([]);
});

test('hero falls back to the main-thread engine where transfer is missing', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    delete HTMLCanvasElement.prototype.transferControlToOffscreen;
  });
  await page.goto(origin + '/');
  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toBe('main');
  await expect
    .poll(() => page.evaluate(countPainted), { timeout: 30_000, intervals: [1000] })
    .toBeGreaterThan(1500);
  expect(errors, `page errors: ${errors.join('; ')}`).toEqual([]);
});

test('drag paints and save downloads the worker-rendered PNG', async ({ page }) => {
  await page.goto(origin + '/');
  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toBe('worker');

  // drag the premix brush across the sheet
  const box = await page.locator('#wash-hero').boundingBox();
  const x0 = box.x + box.width * 0.25, y0 = box.y + box.height * 0.6;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++)
    await page.mouse.move(x0 + box.width * 0.05 * i, y0 - box.height * 0.02 * i);
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(countPainted), { timeout: 15_000, intervals: [500] })
    .toBeGreaterThan(500);

  // save — the export RPC renders the PNG worker-side via convertToBlob
  const downloadP = page.waitForEvent('download', { timeout: 15_000 });
  await page.click('#hc-save');
  const dl = await downloadP;
  expect(dl.suggestedFilename()).toMatch(/^washes-.*\.png$/);
  const file = await dl.path();
  expect(fs.statSync(file).size).toBeGreaterThan(5_000);
});

test('coarse-pointer boot starts at the low preset (smaller grid)', async ({ browser }) => {
  // phone-shaped context: hasTouch makes (pointer: coarse) match
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
  });
  const page = await ctx.newPage();
  await page.goto(origin + '/');
  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toMatch(/worker|main/);
  // the strip reflects the mobile boot
  await expect(page.locator('.hc-q[data-q="low"]')).toHaveAttribute('aria-pressed', 'true');
  // and the display raster is capped: canvas backing ≤ 1.5× its CSS size
  const ratio = await page.evaluate(() => {
    const c = document.querySelector('#wash-hero canvas');
    return c.width / c.getBoundingClientRect().width;
  });
  expect(ratio).toBeLessThanOrEqual(1.6);
  await ctx.close();
});

test('quality switch keeps the painting (worker-side rescale re-census)', async ({ page }) => {
  await page.goto(origin + '/');
  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toBe('worker');
  await expect
    .poll(() => page.evaluate(countPainted), { timeout: 30_000, intervals: [1000] })
    .toBeGreaterThan(1500);

  const before = await page.evaluate(countPainted);
  await page.click('.hc-q[data-q="low"]');
  // the hint echoes the awaited state() round-trip with the new grid
  await expect(page.locator('#hero-hint')).toContainText(/quality\('low'\) — grid \d+×\d+/, {
    timeout: 15_000,
  });
  const after = await page.evaluate(countPainted);
  expect(after, `painting survived the rescale (${before} → ${after})`).toBeGreaterThan(
    before * 0.25,
  );
});

test('file:// boot survives on the classic bundle (CORS kills both imports)', async ({ page }) => {
  // v2.6.2 regression ("the hero doesn't run"): a double-clicked
  // index.html serves from file://, where BOTH dynamic import()s — the
  // worker host and the ESM fallback — are CORS-blocked. The third boot
  // rung injects the classic standalone <script>, exempt from CORS.
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url.pathToFileURL(path.join(ROOT, 'index.html')).href);

  await expect
    .poll(() => page.evaluate(() => document.getElementById('wash-hero')?.dataset.engineMode), {
      timeout: 30_000,
    })
    .toBe('main');
  await expect
    .poll(() => page.evaluate(countPainted), { timeout: 30_000 })
    .toBeGreaterThan(400);
  expect(errors, errors.join('\n')).toHaveLength(0);
});
