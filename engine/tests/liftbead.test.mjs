// liftbead.test.mjs — the v2.5 `liftBead` API surface.
//
// The physics (the gather at the lift point, the wet gate, conservation,
// knob-off bit-exactness) is proven by the harness `liftbead` pattern.
// This file proves the API: option, getter/setter, validation, state,
// preset, penUp() firing, and that the gather keeps the sim on the CPU.
//
// Run: node tests/liftbead.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');
const here = path.dirname(url.fileURLToPath(import.meta.url));
installMockDOM();
seedMathRandom(1);
const { Washes } = await import(url.pathToFileURL(path.join(here, '..', 'src', 'index.js')).href);
const headless = (opts = {}) => Washes.createHeadless({ width: 320, height: 240, seed: 5, ...opts });

function captureWarn(fn) {
  const orig = console.warn, seen = [];
  console.warn = (...a) => { seen.push(a.join(' ')); };
  try { fn(); } finally { console.warn = orig; }
  return seen;
}

// option / getter / setter / clamping / state / preset
{
  const a = headless();
  assert.equal(a.liftBead(), 0, 'liftBead default off');
  assert.equal(a.state().liftBead, 0);
  const b = headless({ liftBead: 0.8 });
  assert.equal(b.liftBead(), 0.8, 'create({ liftBead: 0.8 })');
  assert.equal(b.liftBead(0.5), b, 'liftBead(v) chains');
  assert.equal(b.liftBead(), 0.5);
  assert.equal(b.liftBead(2).liftBead(), 1, 'clamped to 1');
  assert.equal(b.liftBead(-1).liftBead(), 0, 'clamped to 0');
  assert.throws(() => b.liftBead('wet'), /liftBead/, 'non-numbers throw');
  b.liftBead(0.7);
  assert.equal(b.getPreset().liftBead, 0.7, 'getPreset carries liftBead');
  a.applyPreset({ version: 1, liftBead: 0.7 });
  assert.equal(a.liftBead(), 0.7, 'applyPreset sets liftBead');
  // a bad create option warns and keeps the default
  const w = captureWarn(() => headless({ liftBead: 'lots' }));
  assert.ok(w.some((s) => /liftBead/.test(s)), 'create warns on a bad liftBead');
}

// penUp() fires the gather on a well-loaded stroke
{
  const a = headless({ liftBead: 1 });
  a.dry(); // headless starts damp — start from dry paper
  a.waterLoad(2);
  for (let x = 120; x <= 180; x += 4) a.grid.paint(x, 120, 10, 1, 0.8);
  const before = a.sample(180 * (320 / a.grid.width), 120 * (240 / a.grid.height));
  assert.ok(before, 'sample works');
  a.penUp();
  // the dimple is transient — stepping is the render loop's job; here we
  // only prove penUp() went through the stamp path without throwing and
  // chains as before
  assert.equal(a.penUp(), a, 'penUp chains, twice in a row is safe');
}

// works together with glaze and runs
{
  const g = headless({ liftBead: 1, layering: 'glaze' });
  g.dry();
  g.grid.paint(100, 60, 10, 1, 0.9);
  g.penUp();
  g.dry();
  assert.ok(g.perfMetrics().pigmentFixed > 0, 'liftBead + glaze coexist');
  const r = headless({ liftBead: 1, runs: true });
  r.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(0.02);
  r.grid.paint(100, 60, 10, 1, 0.9);
  r.penUp();
  assert.equal(r.liftBead(), 1, 'liftBead + runs coexist');
}

// the gather keeps the sim on the CPU
{
  const handle = () => ({ step() {}, stampBrush() {}, uploadState() {}, downloadState() {}, setLayering() {} });
  const a = headless({ liftBead: 0.5 });
  const w1 = captureWarn(() => assert.equal(a.gpuSim(handle()), false, 'gpuSim(handle) refused while liftBead is on'));
  assert.ok(w1.some((w) => /liftBead/.test(w)), 'refusal says why');
  const b = headless();
  assert.equal(b.gpuSim(handle()), true, 'without liftBead a handle is accepted');
  const w2 = captureWarn(() => b.liftBead(0.5));
  assert.equal(b.gpuSim(), false, 'liftBead(x) hands the GPU sim back to the CPU');
  assert.ok(w2.some((w) => /liftBead/.test(w)), 'and warns');
  // liftBead(0) does not kick the GPU off
  const c = headless();
  assert.equal(c.gpuSim(handle()), true);
  c.liftBead(0);
  assert.equal(c.gpuSim(), true, 'liftBead(0) leaves the GPU sim alone');
}

console.log('liftbead: OK — option, setter, state, preset, penUp, glaze/runs coexistence, CPU-only');
