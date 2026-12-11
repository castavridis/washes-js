// templates.spec.mjs — real-browser smoke for demos/templates/*: the four
// design-system template pages (wash-button, login-form, dot-wells,
// service-blueprint) boot through the dc-runtime with LOCAL vendor copies of
// React/Babel (window.__resources redirect — no CDN), read their tokens from
// demos/templates/tokens.css, and mount live Washes sims off
// engine/dist/washes.standalone.js. Serves the repo root over loopback.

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
    let file = path.join(ROOT, p);
    // serve a directory's index.html at the bare URL, slash or not, WITHOUT
    // redirecting — mimics clean-URL servers (npx serve) so the pages' own
    // slash-hop is what's under test
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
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

// Each page: [path, a selector the rendered template must produce]
const PAGES = [
  ['wash-button', '[data-wash-button="live"]'],
  ['login-form', '[data-login-input]'],
  ['dot-wells', '[data-stage]'],
  ['service-blueprint', 'h1'],
];

async function boot(page, name) {
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(`${origin}/demos/templates/${name}/index.html`);
  // dc-runtime booted and rendered the template (x-dc content mounted by React)
  await page.waitForFunction(() => !!window.__dcRegistry && !!window.React, null, { timeout: 20_000 });
  return { errors, requests };
}

for (const [name, sel] of PAGES) {
  test(`${name}: boots offline, tokens land, a sim canvas mounts`, async ({ page }) => {
    const { errors, requests } = await boot(page, name);
    await expect(page.locator(sel).first()).toBeAttached({ timeout: 20_000 });

    // tokens.css arrived — the fx scripts poll this before starting
    await page.waitForFunction(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue('--color-confetti-black').trim() !== '', null, { timeout: 10_000 });

    // a live Washes sim mounted a canvas (every template paints something)
    await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0, null, { timeout: 30_000 });

    // nothing was fetched from a CDN — the vendor redirect held
    const cdn = requests.filter((u) => /unpkg\.com|jsdelivr|cdnjs/.test(u));
    expect(cdn, `CDN requests: ${cdn.join(', ')}`).toHaveLength(0);

    expect(errors, `page errors: ${errors.join(' | ')}`).toHaveLength(0);
  });
}

// Invalid-submit ink: the login form draws a wash mark around each invalid
// field. This regressed silently once — the standalone page goes through the
// browser's HTML parser, which lowercases camelCase attributes; the runtime's
// EVENT_MAP rescues on* handlers but noValidate had to be spelled
// sc-camel-no-validate or native validation swallows the submit event.
test('login-form: invalid submit draws ink around the fields', async ({ page }) => {
  await boot(page, 'login-form');
  await page.waitForFunction(() => document.querySelectorAll('[data-login-input]').length === 2, null, { timeout: 20_000 });
  await page.click('[data-wash-button]'); // submit with both fields empty
  await expect(page.locator('[role="alert"]')).toHaveCount(2);
  await page.waitForFunction(() => {
    const marks = [...document.querySelectorAll('[data-wash-mark] canvas')];
    if (marks.length !== 2) return false;
    return marks.every((c) => {
      if (!c.width) return false;
      const x = document.createElement('canvas');
      x.width = c.width; x.height = c.height;
      const ctx = x.getContext('2d');
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, x.width, x.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
      return n > 500; // a real stroke, not a stray dab
    });
  }, null, { timeout: 30_000 });
});

// Clean-URL servers (npx serve) deliver the page at .../wash-button with no
// trailing slash, where every relative URL would resolve a folder too high —
// the post-merge "no styling" bug. Each page's head now hops to the slash
// form before anything loads; the final document must boot fully styled.
test('clean URL: a slashless directory URL hops to the slash form and boots', async ({ page }) => {
  await page.goto(`${origin}/demos/templates/wash-button`);
  await page.waitForFunction(() => !!window.__dcRegistry && !!window.React, null, { timeout: 20_000 });
  expect(new URL(page.url()).pathname).toBe('/demos/templates/wash-button/');
  await page.waitForFunction(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-confetti-black').trim() !== ''
    && document.querySelectorAll('canvas').length > 0, null, { timeout: 30_000 });
});

// file:// is a first-class citizen for the demos (the hero taught us that):
// the dc-runtime is all classic scripts, so a template must boot from disk too.
test('wash-button: boots over file://', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url.pathToFileURL(path.join(ROOT, 'demos', 'templates', 'wash-button', 'index.html')).href);
  await page.waitForFunction(() => !!window.__dcRegistry && !!window.React, null, { timeout: 20_000 });
  await expect(page.locator('[data-wash-button="live"]').first()).toBeAttached({ timeout: 20_000 });
  await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0, null, { timeout: 30_000 });
  expect(errors, `page errors: ${errors.join(' | ')}`).toHaveLength(0);
});

// The wash button's ghost cursor paints on its own: pigment should appear on
// the live button's wash layer without any interaction.
test('wash-button: the ghost actually paints', async ({ page }) => {
  await boot(page, 'wash-button');
  await page.waitForFunction(() => {
    const layer = document.querySelector('[data-wash-button="live"] [data-wash-layer]');
    const c = layer && layer.querySelector('canvas');
    if (!c || !c.width) return false;
    const x = document.createElement('canvas');
    x.width = c.width; x.height = c.height;
    const ctx = x.getContext('2d');
    ctx.drawImage(c, 0, 0);
    const d = ctx.getImageData(0, 0, x.width, x.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
    return n > 50; // any visible pigment at all
  }, null, { timeout: 45_000 });
});
