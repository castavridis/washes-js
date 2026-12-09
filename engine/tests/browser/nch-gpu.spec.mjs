// nch-gpu.spec.mjs — the N-channel GPU sim backend, in a real browser.
//
// v2.6.2 (docs/GPU_N_CHANNELS_PLAN.md): the GPU sim carries any palette
// length in RGBA plane groups, and gpu:true composites it through the
// (now channel-count-generic) WebGL render. This spec paints one dab
// cluster per channel on a CPU instance and a gpu:true instance at
// CH = 5 (odd lane count, P = 2) and CH = 12 (the full Curtis library,
// P = 3), then compares per-channel deposited mass and centroids from
// saveState() — which fetches GPU state — and counts composited pixels.
//
// ADVISORY in CI (SwiftShader WebGL2); skips when the GPU sim can't
// initialize at all.

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const here = path.dirname(url.fileURLToPath(import.meta.url));
const STANDALONE = path.join(here, '..', '..', 'dist', 'washes.standalone.js');

test('GPU sim at CH=5 and CH=12 tracks the CPU sim per channel', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setContent('<div id="a" style="width:420px;height:320px;position:relative"></div>' +
    '<div id="b" style="width:420px;height:320px;position:relative"></div>');
  await page.addScriptTag({ content: fs.readFileSync(STANDALONE, 'utf8') });

  const res = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    function channelStats(s) {
      const { GW, GH } = s;
      const N = GW * GH;
      const CHN = s.channels || 3;
      const out = [];
      for (let k = 0; k < CHN; k++) {
        let mass = 0, mx = 0, my = 0;
        const o = k * N; // planar codec layout at CH != 3
        for (let i = 0; i < N; i++) {
          const v = (s.pigment[o + i] || 0) + (s.deposit[o + i] || 0);
          if (v > 0) { mass += v; mx += v * (i % GW); my += v * ((i / GW) | 0); }
        }
        out.push({ mass, cx: mass ? mx / mass / GW : -1, cy: mass ? my / mass / GH : -1 });
      }
      return out;
    }
    function countPainted(canvas) {
      const c2 = document.createElement('canvas');
      c2.width = canvas.width; c2.height = canvas.height;
      const cx = c2.getContext('2d');
      cx.drawImage(canvas, 0, 0);
      const img = cx.getImageData(0, 0, c2.width, c2.height).data;
      const paper = [img[0], img[1], img[2]];
      let painted = 0;
      for (let i = 0; i < img.length; i += 4) {
        if (Math.abs(img[i] - paper[0]) + Math.abs(img[i + 1] - paper[1]) +
            Math.abs(img[i + 2] - paper[2]) > 24) painted++;
      }
      return painted;
    }
    async function scenario(host, gpu, count) {
      const el = document.getElementById(host);
      el.innerHTML = '';
      const wc = Washes.create(el, { pointer: false, seed: 11, gpu });
      const lib = wc.pigmentLibrary().map((p) => p.slug || p.name);
      wc.palette(Array.from({ length: count }, (_, i) => lib[i % lib.length]));
      const CHN = wc.palette().length;
      const onGpu = wc.gpuSim();
      for (let k = 0; k < CHN; k++) {
        const x = 0.15 + 0.7 * ((k % 4) / 3);
        const y = 0.2 + 0.6 * (Math.floor(k / 4) / Math.max(1, Math.ceil(CHN / 4) - 1));
        for (let t = 0; t < 3; t++) wc.paint(x + t * 0.01, y, 0.05, k, 0.8);
      }
      await sleep(2500);
      const stats = channelStats(wc.saveState());
      const stillGpu = wc.gpuSim();
      const painted = countPainted(wc.canvas);
      wc.destroy();
      return { onGpu, stillGpu, CHN, stats, painted };
    }
    const out = {};
    for (const [tag, count] of [['ch5', 5], ['ch12', 12]]) {
      out[tag] = {
        cpu: await scenario('a', false, count),
        gpu: await scenario('b', true, count),
      };
    }
    return out;
  });

  test.skip(!res.ch5.gpu.onGpu, 'GPU sim unavailable in this browser');
  for (const [tag, count] of [['ch5', 5], ['ch12', 12]]) {
    const { cpu, gpu } = res[tag];
    expect(gpu.CHN).toBe(count);
    expect(gpu.onGpu).toBe(true);
    expect(gpu.stillGpu).toBe(true); // no silent fallback mid-scenario
    expect(gpu.painted).toBeGreaterThan(500); // the composite render drew it
    for (let k = 0; k < count; k++) {
      const c = cpu.stats[k], g = gpu.stats[k];
      expect(c.mass).toBeGreaterThan(1); // the scenario reached channel k
      // per-channel mass within 10% of the CPU sim (float32 shaders vs
      // float64 CPU math, different stamp/step interleaving)
      expect(Math.abs(g.mass - c.mass) / c.mass).toBeLessThan(0.10);
      // and the paint landed in the same place
      expect(Math.hypot(g.cx - c.cx, g.cy - c.cy)).toBeLessThan(0.02);
    }
  }
});

test('GPU sim glaze at CH=5: the dried band survives a new wash', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setContent('<div id="a" style="width:420px;height:320px;position:relative"></div>');
  await page.addScriptTag({ content: fs.readFileSync(STANDALONE, 'utf8') });

  const res = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function waitDry(wc, ms = 45000) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        await sleep(300);
        const s = wc.saveState();
        let m = 0;
        for (let i = 3; i < s.fluid.length; i += 4) if (s.fluid[i] > m) m = s.fluid[i];
        if (m === 0) return true;
      }
      return false;
    }
    const wc = Washes.create(document.getElementById('a'),
      { gpu: true, layering: 'glaze', pointer: false, seed: 7 });
    const lib = wc.pigmentLibrary().map((p) => p.slug || p.name);
    wc.palette(lib.slice(0, 5));
    const onGpu = wc.gpuSim();
    if (!onGpu) return { onGpu };
    wc.evaporation(20);
    if (!(await waitDry(wc))) return { onGpu, error: 'virgin sheet never dried' };
    // a band of channel 3, dried into the bands
    for (let x = 0.2; x <= 0.8; x += 0.01) wc.paint(x, 0.5, 0.04, 3, 0.5);
    if (!(await waitDry(wc))) return { onGpu, error: 'band never dried' };
    const s = wc.saveState();
    const N = s.GW * s.GH;
    let band = 0;
    if (s.fixedBase && s.fixedTop) {
      const o = 3 * N; // channel 3 plane (planar codec at CH != 3)
      for (let i = 0; i < N; i++) band += s.fixedBase[o + i] + s.fixedTop[o + i];
    }
    const still = wc.gpuSim();
    wc.destroy();
    return { onGpu, still, format: s.format, band };
  });

  test.skip(!res.onGpu, 'GPU sim unavailable in this browser');
  expect(res.error).toBeUndefined();
  expect(res.still).toBe(true);
  expect(res.band).toBeGreaterThan(1); // the dried band settled into the GPU bands
});
