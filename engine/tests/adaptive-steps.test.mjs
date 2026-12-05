// adaptive-steps.test.mjs — the v2.6.1 steps-per-frame governor.
//
// adaptiveSteps(true) lets the render loop drop from two simSteps per
// rAF to one while frame intervals run over budget, and climb back when
// the frame's busy time shows headroom. Proves:
//   1. API: default off, create() option, chainable setter, stepsPerFrame().
//   2. Downshift: sustained >26ms frame intervals shift to 1 step and
//      emit 'simsteps' {steps: 1}.
//   3. Upshift: sustained cheap busy time shifts back to 2 and emits.
//   4. Turning the governor off restores 2 steps immediately.
//
// The loop is driven by hand: rAF is captured before create() and
// performance.now() is a settable clock, so frame intervals are exact.
//
// Run: node tests/adaptive-steps.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
installMockDOM();
seedMathRandom(1);

// Settable clock + captured rAF callback.
let t = 0;
globalThis.performance.now = () => t;
let loopCb = null;
globalThis.requestAnimationFrame = (cb) => { loopCb = cb; return 1; };
globalThis.cancelAnimationFrame = () => {};

const { Washes } = await import(url.pathToFileURL(path.join(here, '..', 'src', 'index.js')).href);

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };

// ── 1. API surface ────────────────────────────────────────────────────
{
  const a = Washes.createHeadless({ width: 160, height: 120, seed: 3 });
  assert.equal(a.adaptiveSteps(), false, 'default off');
  assert.equal(a.stepsPerFrame(), 2, 'two steps by default');
  assert.equal(a.adaptiveSteps(true), a, 'setter chains');
  assert.equal(a.adaptiveSteps(), true);
  a.destroy();
  const b = Washes.createHeadless({ width: 160, height: 120, seed: 3, adaptiveSteps: true });
  assert.equal(b.adaptiveSteps(), true, 'create({ adaptiveSteps: true })');
  assert.equal(b.stepsPerFrame(), 2, 'starts at two steps');
  b.destroy();
}
ok('API: default off, option, chainable setter, stepsPerFrame()');

// ── 2–4. the governor, loop driven by hand ───────────────────────────
{
  loopCb = null;
  const wc = Washes.createHeadless({ width: 160, height: 120, seed: 3, adaptiveSteps: true });
  assert.ok(typeof loopCb === 'function', 'render loop captured via rAF');
  const shifts = [];
  wc.on('simsteps', (d) => shifts.push(d.steps));

  // keep the sim busy so runSim stays true
  wc.paint(0.5, 0.5, 0.1, 0, 0.9);

  const frame = (dt) => { t += dt; const cb = loopCb; loopCb = null; cb(); };

  // Slow frames: 40ms intervals. Downshift needs 12 sustained bad frames
  // and a 1s cooldown since enable — 40 frames covers both.
  for (let i = 0; i < 40 && wc.stepsPerFrame() === 2; i++) frame(40);
  assert.equal(wc.stepsPerFrame(), 1, 'sustained 40ms frames downshift to 1 step');
  assert.deepEqual(shifts, [1], "emitted 'simsteps' {steps: 1}");
  ok('downshift: sustained over-budget frames halve the step count');

  // Headroom: the hand-driven loop's busy time is ~0ms (the clock only
  // advances between frames), so the busy EMA sinks under the upshift
  // threshold; 16ms intervals + 2s cooldown restore two steps.
  wc.paint(0.45, 0.5, 0.1, 1, 0.8); // keep it awake
  for (let i = 0; i < 160 && wc.stepsPerFrame() === 1; i++) frame(16);
  assert.equal(wc.stepsPerFrame(), 2, 'sustained headroom climbs back to 2 steps');
  assert.deepEqual(shifts, [1, 2], "emitted 'simsteps' {steps: 2}");
  ok('upshift: sustained cheap busy time restores the step count');

  // Force a downshift again, then turn the governor off.
  wc.paint(0.55, 0.5, 0.1, 2, 0.8);
  for (let i = 0; i < 60 && wc.stepsPerFrame() === 2; i++) frame(40);
  assert.equal(wc.stepsPerFrame(), 1, 'downshifted again');
  wc.adaptiveSteps(false);
  assert.equal(wc.stepsPerFrame(), 2, 'off restores 2 immediately');
  assert.equal(shifts[shifts.length - 1], 2, 'the restore emitted');
  wc.destroy();
  ok('adaptiveSteps(false) restores two steps immediately');
}

console.log(`\nadaptive-steps: all ${passed} checks passed`);
