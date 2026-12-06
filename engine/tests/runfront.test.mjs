// runfront.test.mjs — the v2.6 `runFront` API surface.
//
// The physics (the contact-line gate, the slowed tip, the cap split, shape,
// conservation, masks, gating on runs) is proven by the harness `runs`
// pattern; runFront 0 ≡ v2.4 is proven byte-exact by the equivalence
// goldens. This file proves the API: option, getter/setter, validation,
// clamping, state, preset, coexistence, and that the knob — unlike runs —
// never touches the GPU sim by itself (runs gates; runFront only shapes).
//
// Run: node tests/runfront.test.mjs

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
  assert.equal(a.runFront(), 0, 'runFront default off');
  assert.equal(a.state().runFront, 0);
  const b = headless({ runFront: 0.8 });
  assert.equal(b.runFront(), 0.8, 'create({ runFront: 0.8 })');
  assert.equal(b.runFront(0.5), b, 'runFront(v) chains');
  assert.equal(b.runFront(), 0.5);
  assert.equal(b.runFront(2).runFront(), 1, 'clamped to 1');
  assert.equal(b.runFront(-1).runFront(), 0, 'clamped to 0');
  assert.throws(() => b.runFront('round'), /runFront/, 'non-numbers throw');
  b.runFront(0.7);
  assert.equal(b.getPreset().runFront, 0.7, 'getPreset carries runFront');
  a.applyPreset({ version: 1, runFront: 0.7 });
  assert.equal(a.runFront(), 0.7, 'applyPreset sets runFront');
  const w = captureWarn(() => headless({ runFront: 'blob' }));
  assert.ok(w.some((s) => /runFront/.test(s)), 'create warns on a bad runFront');
}

// painting with runFront on steps without throwing (runs, glaze, beading)
{
  const a = headless({ runs: true, runFront: 1 });
  a.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(0.02);
  a.dry(); // headless starts damp — start from dry paper
  a.waterLoad(2);
  a.grid.paint(100, 60, 12, 1, 0.8);
  assert.equal(a.runFront(), 1, 'runFront survives painting');
  const g = headless({ runs: true, runFront: 0.6, layering: 'glaze', beading: 0.5 });
  g.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(0.02);
  g.grid.paint(100, 60, 10, 1, 0.9);
  g.dry();
  assert.ok(g.perfMetrics().pigmentFixed > 0, 'runFront + glaze + beading coexist');
}

// runFront never touches the GPU sim by itself — runs is the gate
{
  const handle = () => ({ step() {}, stampBrush() {}, uploadState() {}, downloadState() {}, setLayering() {} });
  const a = headless();
  assert.equal(a.gpuSim(handle()), true, 'a handle is accepted');
  a.runFront(1);
  assert.equal(a.gpuSim(), true, 'runFront(x) leaves the GPU sim alone (inert without runs, which gates)');
  const w = captureWarn(() => a.runs(true));
  assert.equal(a.gpuSim(), false, 'runs(true) is what hands the sim back to the CPU');
  assert.ok(w.some((s) => /runs/.test(s)), 'and warns');
}

console.log('runfront: OK — option, setter, clamping, state, preset, coexistence, GPU-neutral');
