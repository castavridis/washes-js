// beading.test.mjs — the v2.5 `beading` API surface.
//
// The physics (contact-line pinning, the tighten pass, contraction,
// concentration, conservation, masks) is proven by the harness `beading`
// pattern. This file proves the API: option, getter/setter, validation,
// state, preset, and that beading keeps the sim on the CPU.
//
// Run: node tests/beading.test.mjs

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
  assert.equal(a.beading(), 0, 'beading default off');
  assert.equal(a.state().beading, 0);
  const b = headless({ beading: 0.8 });
  assert.equal(b.beading(), 0.8, 'create({ beading: 0.8 })');
  assert.equal(b.beading(0.5), b, 'beading(v) chains');
  assert.equal(b.beading(), 0.5);
  assert.equal(b.beading(2).beading(), 1, 'clamped to 1');
  assert.equal(b.beading(-1).beading(), 0, 'clamped to 0');
  assert.throws(() => b.beading('dome'), /beading/, 'non-numbers throw');
  b.beading(0.7);
  assert.equal(b.getPreset().beading, 0.7, 'getPreset carries beading');
  a.applyPreset({ version: 1, beading: 0.7 });
  assert.equal(a.beading(), 0.7, 'applyPreset sets beading');
  const w = captureWarn(() => headless({ beading: 'lots' }));
  assert.ok(w.some((s) => /beading/.test(s)), 'create warns on a bad beading');
}

// beadingLead — the pigment lead as its own knob
{
  const a = headless();
  assert.equal(a.beadingLead(), 1.6, 'beadingLead default 1.6');
  assert.equal(a.state().beadingLead, 1.6);
  const b = headless({ beadingLead: 2.2 });
  assert.equal(b.beadingLead(), 2.2, 'create({ beadingLead: 2.2 })');
  assert.equal(b.beadingLead(1), b, 'beadingLead(v) chains');
  assert.equal(b.beadingLead(), 1);
  assert.equal(b.beadingLead(9).beadingLead(), 5, 'clamped to 5');
  assert.equal(b.beadingLead(-1).beadingLead(), 0, 'clamped to 0');
  assert.throws(() => b.beadingLead('fast'), /beadingLead/, 'non-numbers throw');
  b.beadingLead(0.8);
  assert.equal(b.getPreset().beadingLead, 0.8, 'getPreset carries beadingLead');
  a.applyPreset({ version: 1, beadingLead: 0.8 });
  assert.equal(a.beadingLead(), 0.8, 'applyPreset sets beadingLead');
  const w = captureWarn(() => headless({ beadingLead: 'lots' }));
  assert.ok(w.some((s) => /beadingLead/.test(s)), 'create warns on a bad beadingLead');
  // it never touches the GPU on its own
  const handle = () => ({ step() {}, stampBrush() {}, uploadState() {}, downloadState() {}, setLayering() {} });
  const c = headless();
  assert.equal(c.gpuSim(handle()), true);
  c.beadingLead(2.5);
  assert.equal(c.gpuSim(), true, 'beadingLead leaves the GPU sim alone (beading itself gates)');
}

// painting with beading on steps without throwing (glaze and runs too)
{
  const a = headless({ beading: 1 });
  a.dry(); // headless starts damp — start from dry paper
  a.waterLoad(2);
  a.grid.paint(100, 60, 12, 1, 0.8);
  assert.equal(a.beading(), 1, 'beading survives painting');
  const g = headless({ beading: 1, layering: 'glaze' });
  g.dry();
  g.grid.paint(100, 60, 10, 1, 0.9);
  g.dry();
  assert.ok(g.perfMetrics().pigmentFixed > 0, 'beading + glaze coexist');
  const r = headless({ beading: 1, runs: true });
  r.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(0.02);
  r.grid.paint(100, 60, 10, 1, 0.9);
  assert.equal(r.beading(), 1, 'beading + runs coexist');
}

// beading keeps the sim on the CPU
{
  const handle = () => ({ step() {}, stampBrush() {}, uploadState() {}, downloadState() {}, setLayering() {} });
  const a = headless({ beading: 0.5 });
  const w1 = captureWarn(() => assert.equal(a.gpuSim(handle()), false, 'gpuSim(handle) refused while beading is on'));
  assert.ok(w1.some((w) => /beading/.test(w)), 'refusal says why');
  const b = headless();
  assert.equal(b.gpuSim(handle()), true, 'without beading a handle is accepted');
  const w2 = captureWarn(() => b.beading(0.5));
  assert.equal(b.gpuSim(), false, 'beading(x) hands the GPU sim back to the CPU');
  assert.ok(w2.some((w) => /beading/.test(w)), 'and warns');
  const c = headless();
  assert.equal(c.gpuSim(handle()), true);
  c.beading(0);
  assert.equal(c.gpuSim(), true, 'beading(0) leaves the GPU sim alone');
}

console.log('beading: OK — option, setter, state, preset, glaze/runs coexistence, CPU-only');
