// glaze-gpu.spec.mjs — v2.4 glaze layering on the GPU sim, in a real browser.
//
// ADVISORY (the CI browser job is continue-on-error; SwiftShader WebGL2).
// The CPU-side proof is tests/glaze-gpu-parity.test.mjs (shader math ≡ CPU
// core); this spec is the first time the glaze shaders actually COMPILE
// and RUN. It paints the harness's retention scenario — a yellow band,
// dried, then a wide Rose glaze, dried — on a gpu:true instance and a CPU
// instance, reading state back with saveState() (which fetches GPU state
// since 2.4), and asserts the GPU keeps the dried band like the CPU does.
// Skips (doesn't fail) when the browser can't host the GPU sim at all.

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const here = path.dirname(url.fileURLToPath(import.meta.url));
const STANDALONE = path.join(here, '..', '..', 'dist', 'washes.standalone.js');

test('GPU sim glaze: the dried band survives a new wash (vs CPU)', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setContent('<div id="a" style="width:480px;height:360px;position:relative"></div>' +
    '<div id="b" style="width:480px;height:360px;position:relative"></div>');
  await page.addScriptTag({ content: fs.readFileSync(STANDALONE, 'utf8') });

  const res = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // v2.6.2 — 90s: the CPU-side scenario can take over 40s of wall
    // clock to dry under SwiftShader CI ("rose glaze never dried").
    async function waitDry(wc, ms = 90000) {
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
    function yellowInBox(s) {
      const GW = s.GW, GH = s.GH, cy = GH >> 1;
      const x0 = Math.round(GW * 0.3), x1 = Math.round(GW * 0.7);
      let sum = 0;
      for (let y = cy - 2; y <= cy + 2; y++)
        for (let x = x0; x <= x1; x++) {
          const j = (y * GW + x) * 4 + 1; // channel 1 = Hansa Yellow
          sum += s.pigment[j] + s.deposit[j];
          if (s.fixedBase) sum += s.fixedBase[j] + s.fixedTop[j];
        }
      return sum;
    }
    async function scenario(host, gpu) {
      // v2.6.2 — destroy on every exit: a finished instance's rAF loop
      // kept eating the frame budget while the NEXT scenario ran, and the
      // slower CPU run then missed its dry window under SwiftShader CI.
      const wc = window.Washes.create(document.getElementById(host),
        { gpu, layering: 'glaze', pointer: false, seed: 7 });
      const done = (r) => { try { wc.destroy(); } catch (_) {} return r; };
      const onGpu = wc.gpuSim();
      wc.evaporation(20);
      // v2.6.2 — the auto idle gate parks the sim once AVERAGE wetness is
      // negligible, which can strand a few rim cells above 0 forever (the
      // "rose glaze never dried" CI failure). until-dry keeps stepping
      // until the sheet is bone dry — exactly what waitDry polls for.
      wc.run('until-dry');
      if (!(await waitDry(wc))) return done({ onGpu, error: 'virgin sheet never dried' });
      for (let x = 0.12; x <= 0.88; x += 0.01) wc.paint(x, 0.5, 0.04, 1, 0.5);
      if (!(await waitDry(wc))) return done({ onGpu, error: 'yellow band never dried' });
      const s0 = wc.saveState();
      const m0 = yellowInBox(s0);
      for (let x = 0.02; x <= 0.98; x += 0.01) wc.paint(x, 0.5, 0.1, 0, 0.35);
      if (!(await waitDry(wc))) return done({ onGpu, error: 'rose glaze never dried' });
      const s1 = wc.saveState();
      let base = 0, top = 0;
      for (let i = 0; i < s1.fixedBase.length; i += 4) {
        base += s1.fixedBase[i] + s1.fixedBase[i + 1] + s1.fixedBase[i + 2];
        top += s1.fixedTop[i] + s1.fixedTop[i + 1] + s1.fixedTop[i + 2];
      }
      return done({ onGpu, format: s1.format, m0, m1: yellowInBox(s1), base, top });
    }
    return { gpu: await scenario('a', true), cpu: await scenario('b', false) };
  });

  test.skip(!res.gpu.onGpu, 'GPU sim unavailable in this browser');
  expect(res.gpu.error).toBeUndefined();
  expect(res.cpu.error).toBeUndefined();
  expect(res.gpu.format).toBe('washes-state@2');
  // the dried bands hold paint on the GPU, as on the CPU
  expect(res.gpu.base).toBeGreaterThan(0);
  expect(res.gpu.top).toBeGreaterThan(0);
  // retention under the new wash (CPU measures ~96% in the harness)
  expect(res.cpu.m1 / res.cpu.m0).toBeGreaterThan(0.9);
  expect(res.gpu.m1 / res.gpu.m0).toBeGreaterThan(0.85);
  // and the GPU lands near the CPU (the GPU brush and float32 differ)
  expect(Math.abs(res.gpu.m1 - res.cpu.m1) / res.cpu.m1).toBeLessThan(0.25);
});
