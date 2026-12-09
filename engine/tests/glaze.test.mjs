// glaze.test.mjs — the v2.4 `layering: 'glaze'` API surface.
//
// The physics (retention under a new wash, build-up, no-clip settling,
// band order, single-layer render identity) is proven by the harness
// `glaze` pattern, which can step the sim. This file proves the API:
//   1. options + getters/setters (defaults, clamping, chaining, refusal)
//   2. layering() folds the painting both ways (incl. the clip warning)
//   3. sample().fixed, state(), perfMetrics(), presets (reactivation only)
//   4. pigment liftability: normalized, clamped, and safe at staining 0
//   5. GPU sim handles: glaze needs setLayering (feature-detected; older
//      handles are refused), mode switches reach the handle, and
//      saveState() fetches GPU state (bands included)
//   6. saveState()/loadState(): mixed stays "washes-state@1" exactly; glaze
//      writes "@2" (+ layering, fixedBase, fixedTop) and round-trips
//      bit-exactly; a load restores the snapshot's mode
//
// Run: node tests/glaze.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { makeEl, installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();
seedMathRandom(1);
const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);

const SIZE = { width: 320, height: 240 };
const headless = (opts = {}) => Washes.createHeadless({ ...SIZE, seed: 11, ...opts });

// Capture console.warn for the duration of fn().
function captureWarn(fn) {
  const orig = console.warn;
  const seen = [];
  console.warn = (...a) => { seen.push(a.join(' ')); };
  try { fn(); } finally { console.warn = orig; }
  return seen;
}

// Sum a channel family of sample() over the whole grid.
function gridSum(wc, field) {
  const { gridWidth: GW, gridHeight: GH } = wc.state();
  let s = 0;
  for (let y = 0; y < GH; y++)
    for (let x = 0; x < GW; x++) {
      const c = wc.grid.sample(x, y)[field];
      s += c.r + c.g + c.b;
    }
  return s;
}

// ---------- 1. options, getters, setters ----------
{
  const m = headless();
  assert.equal(m.layering(), 'mixed', 'default layering is mixed');
  assert.equal(m.reactivation(), 0.05, 'default reactivation 0.05');
  assert.equal(m.state().layering, 'mixed');

  const g = headless({ layering: 'glaze', reactivation: 0.2 });
  assert.equal(g.layering(), 'glaze', 'create({ layering: "glaze" })');
  assert.equal(g.reactivation(), 0.2, 'create({ reactivation })');
  assert.equal(g.state().layering, 'glaze');
  assert.equal(g.state().reactivation, 0.2);

  assert.equal(g.reactivation(3), g, 'reactivation(x) chains');
  assert.equal(g.reactivation(), 1, 'reactivation clamps to 1');
  g.reactivation(-1);
  assert.equal(g.reactivation(), 0, 'reactivation clamps to 0');
  assert.throws(() => g.reactivation('lots'), /reactivation/);

  // v2.5 — pigment permanence knobs follow the reactivation pattern.
  assert.equal(m.scrub(), 0.3, 'default scrub 0.3');
  assert.equal(m.wetStain(), 0.25, 'default wetStain 0.25');
  const p = headless({ layering: 'glaze', scrub: 0.8, wetStain: 0.1 });
  assert.equal(p.scrub(), 0.8, 'create({ scrub })');
  assert.equal(p.wetStain(), 0.1, 'create({ wetStain })');
  assert.equal(p.state().scrub, 0.8);
  assert.equal(p.state().wetStain, 0.1);
  assert.equal(p.scrub(3), p, 'scrub(x) chains');
  assert.equal(p.scrub(), 1, 'scrub clamps to 1');
  p.scrub(-1);
  assert.equal(p.scrub(), 0, 'scrub clamps to 0');
  assert.throws(() => p.scrub('lots'), /scrub/);
  assert.equal(p.wetStain(3), p, 'wetStain(x) chains');
  assert.equal(p.wetStain(), 1, 'wetStain clamps to 1');
  p.wetStain(-1);
  assert.equal(p.wetStain(), 0, 'wetStain clamps to 0');
  assert.throws(() => p.wetStain('lots'), /wetStain/);
  p.destroy();

  assert.equal(m.layering('glaze'), m, 'layering(mode) chains');
  assert.equal(m.layering(), 'glaze');
  assert.throws(() => m.layering('wet-on-dry'), /layering/);

  const warns = captureWarn(() => {
    const bad = headless({ layering: 'oil' });
    assert.equal(bad.layering(), 'mixed', 'an unknown create layering falls back to mixed');
  });
  assert.ok(warns.some((w) => /layering/.test(w)), 'unknown create layering warns');
}

// ---------- 2. layering() folds the painting ----------
{
  // mixed → glaze: dried deposit becomes the top band, exactly.
  const wc = headless();
  wc.grid.paint(80, 60, 14, 1, 0.9);
  wc.grid.paint(110, 70, 10, 2, 0.9);
  wc.dry();
  const deposited = gridSum(wc, 'deposited');
  assert.ok(deposited > 0, 'mixed: dry() leaves deposit');
  wc.layering('glaze');
  assert.equal(gridSum(wc, 'deposited'), 0, 'mixed→glaze: dried deposit leaves d[]');
  assert.equal(gridSum(wc, 'fixed'), deposited, 'mixed→glaze: …and becomes the dried bands, exactly');

  // glaze → mixed: bands merge back; under the 1.0 cap nothing is lost.
  const fixed = gridSum(wc, 'fixed');
  const quiet = captureWarn(() => wc.layering('mixed'));
  assert.equal(quiet.length, 0, 'glaze→mixed: no warning when nothing clips');
  assert.equal(gridSum(wc, 'fixed'), 0, 'glaze→mixed: bands emptied');
  const back = gridSum(wc, 'deposited');
  assert.ok(Math.abs(back - fixed) <= 1e-9 * fixed + 1e-6, 'glaze→mixed: mass preserved below the cap');
}
{
  // glaze → mixed over the cap: warns with the amount clipped.
  const wc = headless({ layering: 'glaze' });
  for (let round = 0; round < 3; round++) {
    for (let k = 0; k < 12; k++) wc.grid.paint(100, 80, 12, 1, 1.0);
    wc.dry();
  }
  const peak = wc.grid.sample(100, 80).fixed.g;
  assert.ok(peak > 1, `glaze builds past mixed mode's 1.0 cap (peak ${peak.toFixed(2)})`);
  const warns = captureWarn(() => wc.layering('mixed'));
  assert.ok(warns.some((w) => /clip|cap|discarded/.test(w)), 'glaze→mixed over the cap warns');
  assert.equal(wc.grid.sample(100, 80).deposited.g, 1, 'glaze→mixed: capped at 1.0');
}

// ---------- 2b. clearPaint() clears the dried bands too ----------
{
  const wc = headless({ layering: 'glaze' });
  wc.grid.paint(90, 70, 14, 1, 0.9);
  wc.dry();
  wc.grid.paint(100, 75, 12, 2, 0.9);
  wc.dry();
  assert.ok(wc.perfMetrics().pigmentFixed > 0, 'two dried glazes in the bands');
  wc.clearPaint();
  assert.equal(wc.perfMetrics().pigmentFixed, 0, 'clearPaint() empties the dried bands');
  assert.equal(wc.coverage(0.0001), 0, 'clearPaint(): nothing left to redraw');
  assert.equal(wc.saveState().fixedTop.some((v, i) => i % 4 !== 3 && v !== 0), false,
    'clearPaint(): the saved painting has no dried layers');
}

// ---------- 3. read-outs + presets ----------
{
  const wc = headless({ layering: 'glaze' });
  wc.grid.paint(60, 60, 10, 0, 0.8);
  wc.dry();
  const s = wc.grid.sample(60, 60);
  assert.ok(s.fixed.r > 0, 'sample().fixed reports the dried bands');
  assert.equal(s.deposited.r, 0, 'a dried glaze cell holds no fresh deposit');
  assert.equal(s.pigment.r, s.suspended.r + s.deposited.r + s.fixed.r, 'pigment = suspended + deposited + fixed');

  const mixed = headless();
  mixed.grid.paint(60, 60, 10, 0, 0.8);
  mixed.dry();
  const sm = mixed.grid.sample(60, 60);
  assert.deepEqual(sm.fixed, { r: 0, g: 0, b: 0 }, 'mixed: fixed is zero');
  assert.equal(sm.pigment.r, sm.suspended.r + sm.deposited.r, 'mixed: pigment unchanged');

  const pm = wc.perfMetrics();
  assert.ok(pm.pigmentFixed > 0, 'perfMetrics().pigmentFixed');
  assert.equal(mixed.perfMetrics().pigmentFixed, 0);

  const preset = wc.getPreset();
  assert.equal(preset.reactivation, 0.05, 'getPreset carries reactivation');
  assert.ok(!('layering' in preset), 'getPreset does NOT carry layering (it belongs to the painting)');
  const other = headless({ layering: 'glaze' });
  assert.equal(preset.scrub, 0.3, 'getPreset carries scrub');
  assert.equal(preset.wetStain, 0.25, 'getPreset carries wetStain');
  other.applyPreset({ version: 1, reactivation: 0.3, layering: 'mixed',
    scrub: 0.9, wetStain: 0.4 });
  assert.equal(other.reactivation(), 0.3, 'applyPreset sets reactivation');
  assert.equal(other.scrub(), 0.9, 'applyPreset sets scrub');
  assert.equal(other.wetStain(), 0.4, 'applyPreset sets wetStain');
  assert.equal(other.layering(), 'glaze', 'applyPreset never switches (and folds) layering');
}

// ---------- 4. pigment liftability ----------
{
  const wc = headless({ layering: 'glaze' });
  wc.palette([
    { color: '#e8457a', liftability: 2 },
    { color: '#f5c518', liftability: -1 },
    { color: '#2f7fd1' },
  ]);
  const p = wc.palette();
  assert.equal(p[0].liftability, 1, 'liftability clamps to 1');
  assert.equal(p[1].liftability, 0, 'liftability clamps to 0');
  assert.equal(p[2].liftability, null, 'omitted liftability stays null (derived from staining)');
  assert.throws(() => wc.palette([{ color: '#f00', liftability: 'x' }, { color: '#0f0' }, { color: '#00f' }]), /liftability/);

  // staining 0 (allowed by the spec) must not blow up the derived 1/staining.
  const z = headless({ layering: 'glaze' });
  z.palette([
    { color: '#e8457a', staining: 0 },
    { color: '#f5c518', staining: 0.01 },
    { color: '#2f7fd1', staining: 0 },
  ]);
  for (let k = 0; k < 3; k++) z.grid.paint(70 + 20 * k, 70, 12, k, 1.0);
  z.dry();
  z.rewet();
  z.splash({ preset: 'deluge' });
  z.lift(0.4, 0.4, 0.2, 1);
  const { gridWidth: GW, gridHeight: GH } = z.state();
  let bad = 0;
  for (let y = 0; y < GH; y++)
    for (let x = 0; x < GW; x++) {
      const f = z.grid.sample(x, y).fixed;
      for (const v of [f.r, f.g, f.b]) if (!(v >= 0) || !isFinite(v)) bad++;
    }
  assert.equal(bad, 0, 'staining 0: dried bands stay finite and non-negative under rewet/splash/lift');
}

// ---------- 5. GPU sim handles: feature-detected, kept in sync ----------
{
  // A fake GPU-sim handle that records what the engine asks of it.
  function fakeHandle({ glazeCapable = true, throws = false } = {}) {
    const h = {
      calls: [], uploads: [],
      step() {}, stampBrush() {},
      uploadState(st) { h.uploads.push(Object.keys(st).sort().join(',')); },
      // v2.6.2 — the handle contract is the GROUP shape: pigment/deposit/
      // fixedBase/fixedTop are arrays of plane buffers, mask/arm their own
      // N-length planes.
      downloadState(st) {
        st.fluid.fill(0);
        for (const p of st.pigment) p.fill(0);
        for (const p of st.deposit) p.fill(0);
        if (st.mask) st.mask.fill(0);
        st.fluid[3] = 0.123; // wet of cell 0 — proves saveState fetched
        if (st.fixedTop) {
          for (const p of st.fixedTop) p.fill(0);
          st.fixedTop[0][1] = 0.456; // channel 1, cell 0
          if (st.arm) { st.arm.fill(0); st.arm[0] = 1; }
        }
        if (st.fixedBase) for (const p of st.fixedBase) p.fill(0);
      },
    };
    if (glazeCapable) h.setLayering = (m) => { if (throws) throw new Error('no MRT'); h.calls.push(m); };
    return h;
  }

  const wc = headless({ layering: 'glaze' });
  const warns = captureWarn(() => {
    assert.equal(wc.gpuSim(fakeHandle({ glazeCapable: false })), false,
      'a handle without setLayering is refused for a glaze painting');
    assert.equal(wc.gpuSim(fakeHandle({ throws: true })), false,
      'a handle whose glaze setup throws is refused');
  });
  assert.equal(warns.length, 2, 'both refusals warn');
  assert.equal(wc.gpuSim(), false, 'still on the CPU sim');

  const h = fakeHandle();
  assert.equal(wc.gpuSim(h), true, 'a glaze-capable handle is accepted');
  assert.deepEqual(h.calls, ['glaze'], 'the handle is put into glaze mode before use');

  const snap = wc.saveState();
  assert.equal(snap.fluid[3], Math.fround(0.123), 'saveState() fetches GPU-sim state first');
  assert.equal(snap.fixedTop[1], Math.fround(0.456), '…dried bands included');

  wc.layering('mixed');
  assert.deepEqual(h.calls, ['glaze', 'mixed'], "layering('mixed') tells the handle");
  assert.ok(!h.uploads.at(-1).includes('fixedBase') && !h.uploads.at(-1).includes('fixedTop'),
    'mixed push carries no band planes');
  wc.layering('glaze');
  assert.deepEqual(h.calls, ['glaze', 'mixed', 'glaze'], "layering('glaze') tells the handle");
  assert.ok(h.uploads.at(-1).includes('fixedBase') && h.uploads.at(-1).includes('fixedTop'),
    'glaze push carries the band planes');

  // a mixed instance accepts an old handle as before
  const m = headless();
  assert.equal(m.gpuSim(fakeHandle({ glazeCapable: false })), true, 'mixed: any handle, as before');
}

// ---------- 6. saveState / loadState ----------
{
  const PLANES1 = ['fluid', 'pigment', 'deposit', 'paper'];
  const PLANES2 = [...PLANES1, 'fixedBase', 'fixedTop'];
  const same = (a, b, planes) => planes.every((k) =>
    Buffer.compare(Buffer.from(a[k].buffer), Buffer.from(b[k].buffer)) === 0);

  // mixed: exactly the @1 shape, unchanged
  const m = headless();
  m.grid.paint(70, 60, 10, 0, 0.8);
  m.dry();
  const s1 = m.saveState();
  assert.equal(s1.format, 'washes-state@1', 'mixed saves @1');
  assert.deepEqual(Object.keys(s1).sort(), ['GW', 'GH', 'deposit', 'fluid', 'format', 'paper', 'pigment'].sort(),
    'mixed @1 carries exactly the 1.22 keys');

  // glaze: @2, bit-exact round trip into another glaze instance
  const g = headless({ layering: 'glaze' });
  g.grid.paint(70, 60, 10, 1, 0.8);
  g.dry();
  g.grid.paint(80, 64, 10, 2, 0.8); // a fresh wash over the dried band
  const s2 = g.saveState();
  assert.equal(s2.format, 'washes-state@2', 'glaze saves @2');
  assert.equal(s2.layering, 'glaze');
  const n4 = s2.GW * s2.GH * 4;
  assert.ok(s2.fixedBase instanceof Float32Array && s2.fixedBase.length === n4, 'fixedBase plane');
  assert.ok(s2.fixedTop instanceof Float32Array && s2.fixedTop.length === n4, 'fixedTop plane');
  assert.ok(s2.fixedTop.some((v, i) => i % 4 !== 3 && v > 0), 'the dried band is in the snapshot');

  const g2 = headless({ layering: 'glaze' });
  g2.loadState(s2);
  assert.ok(same(s2, g2.saveState(), PLANES2), '@2 round-trips bit-exactly (glaze → glaze)');

  // a @2 snapshot switches a mixed instance to glaze — no fold, exact
  const m2 = headless();
  m2.loadState(s2);
  assert.equal(m2.layering(), 'glaze', 'loading @2 restores the glaze mode');
  assert.ok(same(s2, m2.saveState(), PLANES2), '@2 round-trips bit-exactly (into a mixed instance)');

  // a @1 snapshot switches a glaze instance to mixed — exact, bands cleared
  const g3 = headless({ layering: 'glaze' });
  g3.grid.paint(40, 40, 8, 0, 0.9);
  g3.dry();
  g3.loadState(s1);
  assert.equal(g3.layering(), 'mixed', 'loading @1 restores mixed mode');
  const back1 = g3.saveState();
  assert.equal(back1.format, 'washes-state@1');
  assert.ok(same(s1, back1, PLANES1), '@1 round-trips bit-exactly (into a glaze instance)');
  assert.equal(g3.perfMetrics().pigmentFixed, 0, 'no dried bands left behind');

  // malformed @2 and unknown formats fail loud (the @1 literal stays in the message)
  assert.throws(() => g2.loadState({ ...s2, fixedTop: undefined }), /fixedBase and fixedTop/);
  assert.throws(() => g2.loadState({ ...s2, format: 'washes-state@9' }), /washes-state@1/);
}

console.log('glaze: OK — options, folds, read-outs, presets, liftability, GPU handles, @1/@2 state');
