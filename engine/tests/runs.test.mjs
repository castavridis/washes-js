// runs.test.mjs — the v2.4 `runs` API surface.
//
// The physics (drips under gravity, flat sheets untouched, mass-conserving
// pass, masks, open edges) is proven by the harness `runs` pattern. This
// file proves the API: option, getter/setter, state, preset, and that runs
// keep the sim on the CPU (they have no GPU port yet).
//
// Run: node tests/runs.test.mjs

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

// option / getter / setter / state / preset
{
  const a = headless();
  assert.equal(a.runs(), false, 'runs default off');
  assert.equal(a.state().runs, false);
  const b = headless({ runs: true });
  assert.equal(b.runs(), true, 'create({ runs: true })');
  assert.equal(b.runs(false), b, 'runs(v) chains');
  assert.equal(b.runs(), false);
  b.runs(true);
  assert.equal(b.getPreset().runs, true, 'getPreset carries runs');
  a.applyPreset({ version: 1, runs: true });
  assert.equal(a.runs(), true, 'applyPreset sets runs');
  // works together with glaze
  const g = headless({ runs: true, layering: 'glaze' });
  g.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(0.02);
  g.grid.paint(100, 60, 10, 1, 0.9);
  g.dry();
  assert.ok(g.perfMetrics().pigmentFixed > 0, 'runs + glaze coexist');
}

// runs keep the sim on the CPU
{
  const handle = () => ({ step() {}, stampBrush() {}, uploadState() {}, downloadState() {}, setLayering() {} });
  const a = headless({ runs: true });
  const w1 = captureWarn(() => assert.equal(a.gpuSim(handle()), false, 'gpuSim(handle) refused while runs are on'));
  assert.ok(w1.some((w) => /runs/.test(w)), 'refusal says why');
  const b = headless();
  assert.equal(b.gpuSim(handle()), true, 'without runs a handle is accepted');
  const w2 = captureWarn(() => b.runs(true));
  assert.equal(b.gpuSim(), false, 'runs(true) hands the GPU sim back to the CPU');
  assert.ok(w2.some((w) => /runs/.test(w)), 'and warns');
}

console.log('runs: OK — option, setter, state, preset, glaze coexistence, CPU-only');
