// mobile-smoke.mjs — loads the v2 lab pages and the paintbench in headless
// chromium EMULATING A PHONE (coarse pointer, touch, 390×844), drives touch
// strokes through the new mobile-paint.js path, and checks that palms are
// rejected and nothing throws. Run from demos/paintbench-r3f:
//   node mobile-smoke.mjs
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
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 3,
});
let failures = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok — ' : '  FAIL — ') + msg); if (!cond) failures++; };

// dispatch real PointerEvents (pointerType touch) on a host element
const touchStroke = (sel) => `
  (() => {
    const host = document.querySelector(${JSON.stringify(sel)});
    const r = host.getBoundingClientRect();
    const ev = (type, id, x, y, w) => host.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', bubbles: true, buttons: 1,
      clientX: r.left + x * r.width, clientY: r.top + y * r.height,
      width: w || 10, height: w || 10, pressure: 0.5,
    }));
    ev('pointerdown', 1, 0.30, 0.30);
    for (let i = 1; i <= 8; i++) ev('pointermove', 1, 0.30 + i * 0.03, 0.30 + i * 0.03);
    ev('pointerup', 1, 0.54, 0.54);
  })()`;
const palmTap = (sel) => `
  (() => {
    const host = document.querySelector(${JSON.stringify(sel)});
    const r = host.getBoundingClientRect();
    host.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 9, pointerType: 'touch', bubbles: true, buttons: 1,
      clientX: r.left + 0.7 * r.width, clientY: r.top + 0.7 * r.height,
      width: 60, height: 44, pressure: 0.5,
    }));
    host.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: 9, pointerType: 'touch', bubbles: true,
      clientX: r.left + 0.7 * r.width, clientY: r.top + 0.7 * r.height,
      width: 60, height: 44,
    }));
  })()`;

async function checkLab(file, stageSel) {
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${base}/demos/${file}`, { waitUntil: 'load' });
  await page.waitForTimeout(900); // engine boot
  console.log(file + ':');
  ok(await page.evaluate(`matchMedia('(pointer: coarse)').matches`), 'emulation is coarse-pointer');
  await page.evaluate(touchStroke(stageSel));
  await page.waitForTimeout(150);
  const st = await page.evaluate(`(document.getElementById('status')||{}).textContent || ''`);
  ok(/stroke\(/.test(st), `touch stroke echoed: "${st.trim().slice(0, 60)}"`);
  const before = st;
  await page.evaluate(palmTap(stageSel));
  await page.waitForTimeout(150);
  const after = await page.evaluate(`(document.getElementById('status')||{}).textContent || ''`);
  ok(after === before, 'palm-width contact did not paint');
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs[0] : ''));
  await page.close();
}

await checkLab('playground-v2.html', '#stage');
// the phone-first pocket lab: 12-channel palette boots, swatch taps arm channels
{
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${base}/demos/mobile.html`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  console.log('mobile.html:');
  ok(await page.evaluate(`document.querySelectorAll('#swatches .sw').length`) === 13,
    '12 library cakes + water in the strip');
  await page.evaluate(`document.querySelectorAll('#swatches .sw')[3].click()`);
  const sw = await page.evaluate(`document.getElementById('status').textContent`);
  ok(/pigment: 3/.test(sw), `swatch tap echoed: "${sw.trim().slice(0, 50)}"`);
  await page.evaluate(touchStroke('#stage'));
  await page.waitForTimeout(150);
  const st = await page.evaluate(`document.getElementById('status').textContent`);
  ok(/stroke\(/.test(st) && /press/.test(st), `pressure stroke echoed: "${st.trim().slice(0, 55)}"`);
  const dep = await page.evaluate(`(() => {
    const s = window.__pocket.sample(0.42, 0.42);
    return { ch: window.__pocket.channels(), got: s.channels.some((v) => v > 0.001) };
  })()`);
  ok(dep.ch === 12 && dep.got, `paint landed in the 12-channel palette (channels() → ${dep.ch})`);
  const before = st;
  await page.evaluate(palmTap('#stage'));
  await page.waitForTimeout(150);
  ok(await page.evaluate(`document.getElementById('status').textContent`) === before,
    'palm-width contact did not paint');
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs[0] : ''));
  await page.close();
}
await checkLab('pigment-library.html', '#stage');
await checkLab('glaze.html', '#stageMixed');

// paintbench: boots in auto-lite on a coarse device, tilt pill present
{
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${base}/demos/paintbench.html`, { waitUntil: 'load' });
  await page.waitForFunction(`!!(window.__bench && document.querySelector('#stage canvas'))`, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  console.log('paintbench.html:');
  // auto-lite leaves the rococo set out: the lite rig has no fog
  ok(await page.evaluate(`!!document.getElementById('tiltToggle')`), 'gyro tilt pill present');
  ok(await page.evaluate(`!!window.__bench.wc`), 'bench booted');
  // ball-joint mode: a sideways+forward lean must land in the engine as a
  // matching gravityDirection vector (sim +x = board right, +y = downhill)
  await page.evaluate(`document.getElementById('ballToggle').click()`);
  await page.waitForTimeout(800); // the board lifts onto the pedestal
  await page.evaluate(`window.__bench.phys.setEaselLean(0.5, 0.15)`); // right + a little forward
  await page.waitForTimeout(1400); // lean eases in; the 150ms applier writes gravity
  const bg = await page.evaluate(`(() => {
    const wc = window.__bench.wc;
    const d = wc.gravityDirection();
    return { d, s: wc.gravityStrength(), mode: window.__bench.phys.ballMode() };
  })()`);
  ok(bg.mode === true && bg.d && typeof bg.d === 'object' && bg.d.x > 0.7 && bg.d.y > 0
    && bg.s > 0.005, `ball lean → gravityDirection vector: ${JSON.stringify(bg)}`);
  // a real frame grab: drag the south frame edge sideways and the lean turns
  const lean0 = await page.evaluate(`window.__bench.phys.easelLean()`);
  const dragInfo = await page.evaluate(`(() => {
    const phys = window.__bench.phys;
    const fp = phys.framePoint('S'); // the front grab slat's true world center
    const p0 = phys.project(fp.x, fp.y, fp.z);
    const el = document.querySelector('#stage canvas');
    const ev = (type, x, y) => el.dispatchEvent(new PointerEvent(type, {
      pointerId: 5, pointerType: 'touch', bubbles: true, buttons: 1,
      clientX: x, clientY: y, width: 10, height: 10, pressure: 0.5,
    }));
    ev('pointerdown', p0.x, p0.y);
    const zone = phys.hoverZone();
    for (let i = 1; i <= 10; i++) ev('pointermove', p0.x - i * 14, p0.y - i * 3);
    ev('pointerup', p0.x - 140, p0.y - 30);
    return { zone };
  })()`);
  await page.waitForTimeout(400);
  const lean1 = await page.evaluate(`window.__bench.phys.easelLean()`);
  ok(dragInfo.zone === 'frame'
    && (Math.abs(lean1.x - lean0.x) > 0.02 || Math.abs(lean1.z - lean0.z) > 0.02),
    `frame drag (zone '${dragInfo.zone}') turned the board: ${JSON.stringify(lean0)} → ${JSON.stringify(lean1)}`);
  await page.evaluate(`document.getElementById('ballToggle').click()`); // back to the table easel
  // OrbitControls cannot capture/release a SYNTHETIC pointer — an artifact of
  // dispatching PointerEvents from the test, not an app bug
  const real = errs.filter((e) => !/PointerCapture.*No active pointer/.test(e));
  ok(real.length === 0, 'no page errors' + (real.length ? ': ' + real[0] : ''));
  await page.close();
}

await browser.close();
server.close();
console.log(failures === 0 ? 'MOBILE SMOKE: ok' : `MOBILE SMOKE: ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
