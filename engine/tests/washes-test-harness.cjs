// washes-test-harness.cjs
//
// Headless Node.js test harness for the Washes watercolor lib, extracted
// from the diagnostic scripts that drove the v0.56-v0.72 bug-hunting arc.
//
// The lib targets browsers but its core simulation is pure JS arrays and
// math. This harness stubs the DOM/Canvas APIs (tests/dom-shim.cjs) so the
// lib can be loaded in Node, then injects per-test `_debug_*` helpers via
// string replacement before eval'ing the source.
//
// v2 (engine-review P0): the patterns now ASSERT, not just print.
//   - Math.random is seeded (mulberry32) so every run is reproducible;
//     paper noise, splash jitter, and granulation are deterministic.
//   - Each pattern checks its documented expectations with tolerance
//     bands; any failure makes the process exit non-zero (CI-able).
//   - New `equivalence` pattern: drives scripted scenarios and compares
//     per-field statistics against tests/equivalence-goldens.json.
//     `--golden=write` records goldens; `--golden=check` (default when
//     the file exists) fails on drift beyond ~1e-9 relative. Regenerate
//     goldens ONLY for a change that intentionally alters simulation
//     behavior, and say so in the commit message.
//
// USAGE:
//   node washes-test-harness.cjs /path/to/washes.js [pattern] [--seed=N] [--golden=write|check]
//
// PATTERNS:
//   anisotropy     — cardinal vs diagonal advection ratio (v0.69 √2 bug)
//   trace          — single-cell state over many frames  (v0.72 pinpoint)
//   hotspots       — scan grid for cells differing significantly from
//                    their neighbors (v0.71-0.72 verification)
//   cfl            — CFL stability bound for explicit advection
//   mass-balance   — closed/open/gravity edge mode verification (v0.84)
//   equivalence    — golden field-statistics regression over scripted
//                    scenarios (engine-review P0)
//   active-rect    — active-region tracking behavior (tighten/empty), plus
//                    the dry() redraw and rescale-with-fade contracts (v2.4)
//   glaze          — layering:'glaze' (v2.4): dried paint stays put when
//                    glazed over, glazes build up and stack past the
//                    1.0 cap (1.0 per band, 2.0 in all),
//                    the band order survives clear re-wets, and a single
//                    dried wash renders identically to mixed mode
//   runs           — runs:true (v2.4): with gravity, free water flows
//                    downhill and a loaded stroke drips; a flat sheet is
//                    untouched; the pass conserves water + pigment; masks
//                    block runs; an open edge drains them
//   all            — run all patterns

'use strict';

const fs = require('fs');
const path = require('path');
const { makeEl, installMockDOM, seedMathRandom, mulberry32 } = require('./dom-shim.cjs');

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (const a of args) {
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    flags[k] = v === undefined ? true : v;
  } else positional.push(a);
}
const libPath = positional[0];
const pattern = positional[1] || 'all';
const SEED = flags.seed ? (Number(flags.seed) >>> 0) : 0xDEADBEEF;
const GOLDEN_PATH = path.join(__dirname, 'equivalence-goldens.json');

// ---------------------------------------------------------------------------
// Assertion plumbing. Failures are loud, counted, and turn the exit code.
// ---------------------------------------------------------------------------

let CHECKS = 0;
let FAILURES = 0;

function check(cond, msg) {
  CHECKS++;
  if (!cond) {
    FAILURES++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
  return cond;
}

function checkRange(val, lo, hi, msg) {
  return check(
    Number.isFinite(val) && val >= lo && val <= hi,
    `${msg} — got ${val}, expected [${lo} .. ${hi}]`
  );
}

// ---------------------------------------------------------------------------
// Load the lib with debug helpers injected. The trick: inject `_debug_*`
// methods into the public API object via string replacement on the source,
// then eval. This avoids modifying the lib file on disk and gives each test
// scoped access to internal state (g, d, u, v, wet, pressure, etc.).
// ---------------------------------------------------------------------------

function loadLibWithHelpers(libPath, extraMethods) {
  let src = fs.readFileSync(libPath, 'utf8');
  // Inject debug helpers right before the `state()` method on the API object.
  src = src.replace('  state() {', extraMethods + '\n  state() {');
  // v0.86 — the packaged lib has ESM `export` statements at the bottom for
  // bundler consumers. `new Function()` rejects those as syntax errors, so
  // strip them before compile. The IIFE assignment to `globalThis.Washes`
  // is what we actually need.
  src = src.replace(/^export .+$/gm, '');
  new Function(src)();
  return global.window.Washes;
}

// Shared injection snippets used by several patterns.
const INJECT_SIMSTEP = `
    _debug_simStep(n) { for (let i = 0; i < n; i++) simStep(); },`;
const INJECT_GRID = `
    _debug_grid() { return { GW, GH, N }; },`;
const INJECT_RECT = `
    _debug_rect() {
      const rb = rectBounds();
      return { minX: rb.minX, maxX: rb.maxX, minY: rb.minY, maxY: rb.maxY,
               empty: rb.maxX < rb.minX || rb.maxY < rb.minY };
    },`;

// ===========================================================================
// PATTERN 1 — Anisotropy detection
// ===========================================================================
// This is the test that found the v0.69 cross-artifact root cause. After 13
// versions of patching the pigment advection code, comparing pigment density
// at distance d in cardinal vs diagonal directions revealed a ratio of √2 —
// the tell of an L1-vs-L2 norm confusion (per-axis velocity clamp).
// Assertion: default (semilag) advection stays isotropic at every velocity.
// ---------------------------------------------------------------------------

function runAnisotropy(libPath) {
  const Washes = loadLibWithHelpers(libPath, `
    _debug_run(n) {
      for (let i = 0; i < n; i++) { movePigment(); transferPigment(); }
    },
    _debug_anisotropy(d) {
      const cx = Math.floor(GW / 2), cy = Math.floor(GH / 2);
      const dd = Math.round(d / Math.SQRT2);
      function get(x, y) {
        return g[0][y * GW + x] + g[1][y * GW + x] + g[2][y * GW + x];
      }
      const card = (get(cx + d, cy) + get(cx - d, cy) + get(cx, cy - d) + get(cx, cy + d)) / 4;
      const diag = (get(cx + dd, cy - dd) + get(cx - dd, cy - dd) + get(cx + dd, cy + dd) + get(cx - dd, cy + dd)) / 4;
      return { card, diag, ratio: diag > 0 ? card / diag : Infinity };
    },
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) g[0][i] = amt;
      setActiveRectFull();
    },`);

  const scenarios = [
    { vel: 40, label: 'velocity=40 (default deluge)' },
    { vel: 10, label: 'velocity=10 (CFL safe)' },
    { vel: 5,  label: 'velocity=5  (well below CFL)' },
  ];

  console.log('\n=== Anisotropy (cardinal/diagonal ratio at d=100) ===');
  console.log('  ratio = 1.0 is isotropic; ~1.4 = √2 = per-axis L1 norm bug');
  for (const sc of scenarios) {
    const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
    wc._debug_paintGrid(0.5);
    wc.splash([{ x: 324, y: 270, velocity: sc.vel }], 'deluge');
    wc._debug_run(5);
    const a = wc._debug_anisotropy(100);
    console.log(`  ${sc.label.padEnd(32)} card=${a.card.toFixed(3)}  diag=${a.diag.toFixed(3)}  ratio=${a.ratio.toFixed(3)}`);
    check(a.card > 0, `anisotropy ${sc.label}: cardinal pigment present`);
    checkRange(a.ratio, 0.8, 1.2, `anisotropy ${sc.label}: isotropy ratio`);
  }
}

// ===========================================================================
// PATTERN 2 — Per-cell trace over time
// ===========================================================================
// The test that cracked the v0.72 pinpoint: a pressure dip could reverse
// neighbors' velocity to point INWARD, turning a skipped cell into a pigment
// sink — visible only across multiple frames. Assertions: the west neighbor's
// u stays non-positive and the east neighbor's u stays non-negative (outward
// flow away from the epicenter), and no field goes NaN.
// ---------------------------------------------------------------------------

function runTrace(libPath) {
  const Washes = loadLibWithHelpers(libPath, `${INJECT_SIMSTEP}
    _debug_cell(x, y) {
      const i = y * GW + x;
      return {
        g: g[0][i] + g[1][i] + g[2][i],
        d: d[0][i] + d[1][i] + d[2][i],
        u: u[i], v: v[i],
        wet: wet[i], pressure: pressure[i],
      };
    },
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) d[0][i] = amt;
      setActiveRectFull();
    },`);

  const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  wc._debug_paintGrid(0.5);
  // Epicenter at (324.4, 270.7) — a fractional position that triggered the
  // pinpoint in v0.70-v0.71.
  wc.splash([{ x: 324.4, y: 270.7, velocity: 40 }], 'deluge');

  const cells = [[324, 271], [325, 271], [323, 271], [324, 270]];
  const EPS = 1e-6;

  function snapshot(label) {
    console.log('\n  ' + label);
    for (const [x, y] of cells) {
      const c = wc._debug_cell(x, y);
      console.log(
        `    (${x},${y}):  g=${c.g.toFixed(3)} d=${c.d.toFixed(3)} ` +
        `u=${c.u.toFixed(3).padStart(7)} v=${c.v.toFixed(3).padStart(7)} ` +
        `wet=${c.wet.toFixed(3)} pres=${c.pressure.toFixed(2)}`
      );
      for (const k of ['g', 'd', 'u', 'v', 'wet', 'pressure']) {
        check(Number.isFinite(c[k]), `trace ${label} (${x},${y}): ${k} is finite`);
      }
    }
    const west = wc._debug_cell(323, 271);
    const east = wc._debug_cell(325, 271);
    check(west.u <= EPS, `trace ${label}: west cell u stays outward (≤0), got ${west.u}`);
    check(east.u >= -EPS, `trace ${label}: east cell u stays outward (≥0), got ${east.u}`);
  }

  console.log('\n=== Per-cell trace (splash at (324.4, 270.7)) ===');
  console.log('  Sign reversal on the flank cells = pinpoint bug (pre-v0.72).');
  snapshot('Immediately after splash:');
  wc._debug_simStep(1);  snapshot('After 1 simStep:');
  wc._debug_simStep(9);  snapshot('After 10 simSteps:');
  wc._debug_simStep(20); snapshot('After 30 simSteps:');
}

// ===========================================================================
// PATTERN 3 — Hotspot scan
// ===========================================================================
// Sweep the grid for cells with substantially more pigment than their
// 4-cardinal neighbors. Post-v0.72 expectation: only canvas-corner
// accumulation from mass-conserving advection at boundaries — nothing near
// the splash epicenter. Assertions encode exactly that.
// ---------------------------------------------------------------------------

function runHotspots(libPath) {
  const Washes = loadLibWithHelpers(libPath, `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_findHotspots(threshold) {
      const hotspots = [];
      for (let y = 2; y < GH - 2; y++) {
        for (let x = 2; x < GW - 2; x++) {
          const i = y * GW + x;
          const self = g[0][i] + g[1][i] + g[2][i] + d[0][i] + d[1][i] + d[2][i];
          if (self < 0.005) continue;
          const e = i + 1, w = i - 1, n = i - GW, s = i + GW;
          const avgN = (
            (g[0][e]+g[1][e]+g[2][e]+d[0][e]+d[1][e]+d[2][e]) +
            (g[0][w]+g[1][w]+g[2][w]+d[0][w]+d[1][w]+d[2][w]) +
            (g[0][n]+g[1][n]+g[2][n]+d[0][n]+d[1][n]+d[2][n]) +
            (g[0][s]+g[1][s]+g[2][s]+d[0][s]+d[1][s]+d[2][s])
          ) * 0.25;
          if (self > avgN * threshold && self - avgN > 0.005) {
            hotspots.push({ x, y, self: self.toFixed(4), avg: avgN.toFixed(4) });
          }
        }
      }
      return hotspots;
    },
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) d[0][i] = amt;
      setActiveRectFull();
    },`);

  const cases = [
    [324.0, 270.0], [324.1, 270.0], [324.0, 270.1], [324.1, 270.1],
    [324.3, 270.7], [324.4, 270.7], [324.5, 270.5], [324.6, 270.3],
    [324.7, 270.7], [324.8, 270.8], [324.9, 270.9],
    [324.49, 270.51], [324.5, 270.49], [324.45, 270.55],
  ];

  console.log('\n=== Hotspot scan over fractional epicenters ===');
  console.log('  Expected (post-v0.72): only canvas corners, no near-epicenter hotspots.');
  for (const [ex, ey] of cases) {
    const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
    wc._debug_paintGrid(0.5);
    wc.splash([{ x: ex, y: ey, velocity: 40 }], 'deluge');
    wc._debug_simStep(30);
    const { GW, GH } = wc._debug_grid();
    const hs = wc._debug_findHotspots(1.5);
    const summary = hs.length === 0
      ? 'CLEAN'
      : `${hs.length} hotspot(s): ${hs.slice(0, 8).map((h) => `(${h.x},${h.y})`).join(', ')}${hs.length > 8 ? ', …' : ''}`;
    console.log(`  ec=(${ex}, ${ey})  →  ${summary}`);
    const nearEpicenter = hs.filter((h) => Math.abs(h.x - ex) < 30 && Math.abs(h.y - ey) < 30);
    check(nearEpicenter.length === 0,
      `hotspots ec=(${ex},${ey}): no near-epicenter pinpoints (found ${nearEpicenter.length})`);
    check(hs.length <= 6, `hotspots ec=(${ex},${ey}): at most corner accumulation (found ${hs.length})`);
    for (const h of hs) {
      const nearCorner =
        (h.x <= 6 || h.x >= GW - 7) && (h.y <= 6 || h.y >= GH - 7);
      check(nearCorner, `hotspots ec=(${ex},${ey}): (${h.x},${h.y}) is at a canvas corner`);
    }
  }
}

// ===========================================================================
// PATTERN 4 — CFL bound check
// ===========================================================================
// First-order donor-cell advection is conditionally stable: (|u|+|v|)·Δt ≤ 1
// per cell. Assertions: the bound grows monotonically with splash velocity,
// and the default-deluge case genuinely exceeds 1 at the semilag inner
// timestep — the documented reason the default advection is semi-Lagrangian.
// ---------------------------------------------------------------------------

function runCFL(libPath) {
  const Washes = loadLibWithHelpers(libPath, `
    _debug_maxCFL(adt) {
      let max = 0;
      for (let i = 0; i < N; i++) {
        const c = (Math.abs(u[i]) + Math.abs(v[i])) * adt;
        if (c > max) max = c;
      }
      return max;
    },
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) g[0][i] = amt;
      setActiveRectFull();
    },`);

  const scenarios = [
    { vel: 5,  adt: 1, label: 'velocity=5  adt=1' },
    { vel: 10, adt: 1, label: 'velocity=10 adt=1' },
    { vel: 40, adt: 1, label: 'velocity=40 adt=1 (default deluge)' },
    { vel: 40, adt: 0.2941, label: 'velocity=40 adt≈0.294 (semilag inner)' },
  ];

  console.log('\n=== CFL bound (|u|+|v|)·adt per cell ===');
  console.log('  Donor-cell stable when max ≤ 1. Semi-Lagrangian has no bound.');
  const results = [];
  for (const sc of scenarios) {
    const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
    wc._debug_paintGrid(0.5);
    wc.splash([{ x: 324, y: 270, velocity: sc.vel }], 'deluge');
    const maxCFL = wc._debug_maxCFL(sc.adt);
    results.push(maxCFL);
    const verdict = maxCFL > 1 ? 'UNSTABLE (donor-cell)' : 'stable';
    console.log(`  ${sc.label.padEnd(40)} max=${maxCFL.toFixed(2)}  ${verdict}`);
    check(Number.isFinite(maxCFL), `cfl ${sc.label}: bound is finite`);
  }
  check(results[0] <= results[1] && results[1] <= results[2],
    `cfl: bound grows with velocity (${results.slice(0, 3).map((r) => r.toFixed(2)).join(' ≤ ')})`);
  check(results[3] > 1,
    `cfl: default deluge exceeds donor-cell stability at semilag adt (got ${results[3].toFixed(2)}) — the reason semilag is the default`);
}

// ===========================================================================
// PATTERN 5 — Mass balance (verifies boundary-mode invariants, v0.84+)
// ===========================================================================
// Closed conserves mass (modulo evaporation), open drains based on outflow
// flux, gravity drains directionally, radial drains from all 4 edges.
// Assertion bands are derived from the documented expectations; the closed-
// mode Pull-invariance is checked exactly (seeded runs are deterministic).
// ---------------------------------------------------------------------------

function runMassBalance(libPath) {
  const Washes = loadLibWithHelpers(libPath, `${INJECT_SIMSTEP}
    _debug_totalMass() {
      let m = 0;
      for (let i = 0; i < N; i++) {
        m += g[0][i] + g[1][i] + g[2][i] + d[0][i] + d[1][i] + d[2][i];
      }
      return m;
    },
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) d[0][i] = amt;
      setActiveRectFull();
    },`);

  const scenarios = [
    { mode: 'closed',  dir: 'down',   str: 0.00, band: [3, 8],   expect: 'evaporation only (~5%)' },
    { mode: 'open',    dir: 'down',   str: 0.00, band: [4.5, 11], expect: 'drainage from splash velocity (~7%)' },
    { mode: 'gravity', dir: 'down',   str: 0.05, band: [1.5, 6],  expect: 'mild downward drainage (~3-4%)' },
    { mode: 'gravity', dir: 'down',   str: 0.10, band: [1, 5],    expect: 'stronger downward drainage (~2-3%)' },
    { mode: 'gravity', dir: 'radial', str: 0.05, band: [6, 14],   expect: 'radial drainage from 4 edges (~9-10%)' },
    { mode: 'gravity', dir: 'radial', str: 0.10, band: [6, 14],   expect: 'aggressive radial drainage (~9-12%)' },
  ];

  console.log('\n=== Mass balance over 100 simSteps (centered splash) ===');
  const losses = {};
  for (const sc of scenarios) {
    const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
    wc.edgeMode(sc.mode);
    wc.gravityDirection(sc.dir);
    wc.gravityStrength(sc.str);
    wc._debug_paintGrid(0.5);
    wc.splash([{ x: 324, y: 270, velocity: 40 }], 'deluge');
    const m0 = wc._debug_totalMass();
    wc._debug_simStep(100);
    const m100 = wc._debug_totalMass();
    const lossPct = (m0 - m100) / m0 * 100;
    const key = `${sc.mode}/${sc.dir}/${sc.str}`;
    losses[key] = lossPct;
    const label = `${sc.mode.padEnd(8)} dir=${sc.dir.padEnd(7)} str=${sc.str.toFixed(2)}`;
    console.log(`  ${label}  →  ${lossPct.toFixed(1).padStart(5)}% loss   (expect: ${sc.expect})`);
    checkRange(lossPct, sc.band[0], sc.band[1], `mass-balance ${label}: loss %`);
  }
  check(losses['open/down/0'] > losses['closed/down/0'],
    'mass-balance: open drains more than closed');
  check(losses['gravity/radial/0.05'] > losses['gravity/down/0.05'],
    'mass-balance: radial drains more than directional at equal Pull');

  console.log('\n  Closed-mode regression: Pull should have no effect in closed mode');
  const closedLosses = [];
  for (const str of [0.0, 0.10, 0.50]) {
    const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
    wc.edgeMode('closed');
    wc.gravityStrength(str);  // ignored in closed mode
    wc._debug_paintGrid(0.5);
    wc.splash([{ x: 324, y: 270, velocity: 40 }], 'deluge');
    const m0 = wc._debug_totalMass();
    wc._debug_simStep(100);
    const m100 = wc._debug_totalMass();
    const lossPct = (m0 - m100) / m0 * 100;
    closedLosses.push(lossPct);
    console.log(`    closed, Pull=${str.toFixed(2)}: ${lossPct.toFixed(1)}% loss`);
  }
  const spread = Math.max(...closedLosses) - Math.min(...closedLosses);
  check(spread <= 0.15,
    `mass-balance: closed-mode loss invariant under Pull (spread ${spread.toFixed(3)}pp)`);
}

// ===========================================================================
// PATTERN 6 — Equivalence goldens (engine-review P0)
// ===========================================================================
// Drives scripted scenarios and records per-field statistics (sum, min, max,
// nonzero count, centroid) at checkpoints. A perf refactor that claims to be
// behavior-preserving must reproduce these to ~1e-9 relative. Scenarios are
// chosen to exercise the paths the P0 work touches: full-rect processing,
// rect growth across the grid, masked cells, open-edge drainage, and the
// fade-enabled evaporation branch.
// ---------------------------------------------------------------------------

const FIELD_KEYS = ['wet', 'u', 'v', 'pressure', 'g0', 'g1', 'g2', 'd0', 'd1', 'd2'];
const STAT_KEYS = ['sum', 'min', 'max', 'nz', 'cx', 'cy'];

function buildEquivalenceScenarios(Washes) {
  // Each scenario: fresh instance, seeded RNG, returns a list of checkpoints.
  function makeInstance() {
    return Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  }
  return [
    {
      name: 'center-splash-dry',
      run(cp) {
        const wc = makeInstance();
        wc._debug_paintGrid(0.3);
        wc.splash([{ x: 324, y: 270, velocity: 25 }], 'deluge');
        wc._debug_simStep(60);  cp('after-60', wc);
        wc._debug_simStep(240); cp('after-300', wc);
      },
    },
    {
      name: 'two-corner-strokes',
      run(cp) {
        const wc = makeInstance();
        const { GW, GH } = wc._debug_grid();
        for (let s = 0; s < 8; s++) {
          // NOTE: pigment is typed optional but the deposit path indexes
          // g[pigmentIdx] unguarded — omit it and paintAt throws. (P2 item.)
          wc.paintAt(40 + s * 3, 40 + s * 2, 10, s % 3, 0.6);
          wc.paintAt(GW - 40 - s * 3, GH - 40 - s * 2, 10, (s + 1) % 3, 0.6);
        }
        wc._debug_simStep(80); cp('after-80', wc);
      },
    },
    {
      name: 'masked-splash',
      run(cp) {
        const wc = makeInstance();
        const { GW, GH } = wc._debug_grid();
        const mx0 = (GW / 2 - 40) | 0, mx1 = (GW / 2 + 40) | 0;
        const my0 = (GH / 2 - 30) | 0, my1 = (GH / 2 + 30) | 0;
        wc._debug_maskBlock(mx0, my0, mx1, my1);
        wc.splash([{ x: GW / 2 - 60, y: GH / 2, velocity: 25 }], 'deluge');
        wc._debug_simStep(60); cp('after-60', wc);
      },
    },
    {
      name: 'open-edge-drain',
      run(cp) {
        const wc = makeInstance();
        wc.edgeMode('open');
        wc._debug_paintGrid(0.3);
        wc.splash([{ x: 324, y: 270, velocity: 40 }], 'deluge');
        wc._debug_simStep(100); cp('after-100', wc);
      },
    },
    {
      name: 'fade-enabled-steps',
      run(cp) {
        const wc = makeInstance();
        wc.fadePainting(1500);
        wc.splash([{ x: 200, y: 200, velocity: 20 }], 'deluge');
        wc._debug_simStep(80); cp('after-80', wc);
      },
    },
    {
      // Every paintAt tool branch: pigment base, then water (wet+lift),
      // lift, paper, mask resist, and the rainbow (deterministic under the
      // shim's fake clock). Coverage for the stamp-extraction work.
      name: 'tool-brushes',
      run(cp) {
        const wc = makeInstance();
        for (let s = 0; s < 6; s++) wc.paintAt(300 + s * 4, 260, 12, s % 3, 0.8);
        wc._debug_simStep(20);
        wc.paintAt(310, 262, 10, 'mask', 0.9);
        wc.paintAt(292, 258, 9, 'water', 0.7);
        wc.paintAt(318, 265, 8, 'lift', 0.8);
        wc.paintAt(300, 250, 8, 'paper', 0.9);
        wc.paintAt(340, 270, 10, 'rainbow', 0.8);
        wc.paintAt(348, 274, 10, 'rainbow', 0.8);
        wc._debug_simStep(40); cp('after-40', wc);
      },
    },
  ];
}

const EQUIV_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}${INJECT_RECT}
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) d[0][i] = amt;
      setActiveRectFull();
    },
    _debug_maskBlock(x0, y0, x1, y1) {
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) mask[y * GW + x] = 1;
      maskActive = true;
      maskRectMinX = x0; maskRectMaxX = x1;
      maskRectMinY = y0; maskRectMaxY = y1;
    },
    _debug_fieldStats() {
      function stats(a) {
        let sum = 0, min = Infinity, max = -Infinity, nz = 0, cx = 0, cy = 0;
        for (let i = 0; i < N; i++) {
          const val = a[i];
          sum += val;
          if (val < min) min = val;
          if (val > max) max = val;
          if (val !== 0) { nz++; cx += (i % GW) * val; cy += ((i / GW) | 0) * val; }
        }
        return { sum, min, max, nz, cx, cy };
      }
      return {
        wet: stats(wet), u: stats(u), v: stats(v), pressure: stats(pressure),
        g0: stats(g[0]), g1: stats(g[1]), g2: stats(g[2]),
        d0: stats(d[0]), d1: stats(d[1]), d2: stats(d[2]),
      };
    },`;

function runEquivalence(libPath) {
  const mode = flags.golden || (fs.existsSync(GOLDEN_PATH) ? 'check' : 'none');
  if (mode === 'none') {
    console.error('\n=== Equivalence ===');
    console.error('  No goldens found. Run with --golden=write on a known-good engine first.');
    FAILURES++;
    return;
  }

  const Washes = loadLibWithHelpers(libPath, EQUIV_INJECT);
  const scenarios = buildEquivalenceScenarios(Washes);
  const results = {};

  scenarios.forEach((sc, idx) => {
    // Reseed per scenario so scenario order never matters.
    Math.random = mulberry32(SEED + idx * 7919);
    const checkpoints = {};
    sc.run((label, wc) => { checkpoints[label] = wc._debug_fieldStats(); });
    results[sc.name] = checkpoints;
  });

  if (mode === 'write') {
    fs.writeFileSync(GOLDEN_PATH, JSON.stringify({ seed: SEED, results }, null, 1));
    console.log(`\n=== Equivalence ===\n  goldens written to ${path.basename(GOLDEN_PATH)} (seed ${SEED})`);
    return;
  }

  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
  console.log('\n=== Equivalence vs goldens ===');
  if (!check(golden.seed === SEED,
    `equivalence: golden seed ${golden.seed} matches run seed ${SEED} (pass --seed=${golden.seed})`)) return;

  const REL_TOL = 1e-9;
  for (const sc of scenarios) {
    const gold = golden.results[sc.name];
    if (!check(!!gold, `equivalence ${sc.name}: scenario present in goldens`)) continue;
    let worst = 0, worstAt = '';
    for (const cpName of Object.keys(gold)) {
      const got = results[sc.name][cpName];
      if (!check(!!got, `equivalence ${sc.name}/${cpName}: checkpoint produced`)) continue;
      const goldCp = gold[cpName];
      for (const f of FIELD_KEYS) {
        for (const s of STAT_KEYS) {
          const a = got[f][s], b = goldCp[f][s];
          const dev = Math.abs(a - b) / Math.max(1e-9, Math.abs(b));
          if (dev > worst) { worst = dev; worstAt = `${cpName}.${f}.${s} (got ${a}, golden ${b})`; }
        }
      }
    }
    const ok = worst <= REL_TOL;
    console.log(`  ${sc.name.padEnd(22)} max rel dev ${worst.toExponential(2)}  ${ok ? 'EXACT' : 'DRIFT at ' + worstAt}`);
    check(ok, `equivalence ${sc.name}: fields match goldens (worst ${worst.toExponential(2)} at ${worstAt})`);
  }
}

// ===========================================================================
// PATTERN — Backend seam faithfulness (engine-review, MIGRATION Phase 0)
// ===========================================================================
// The frame loop steps the sim through _simBackend (the CPU adapter over
// simStep/paintAt/_packGpuState). This pattern proves the seam is a faithful
// pass-through, the same way the gpu-migration scaffold proved its adapter:
// twin seeded instances driven via the backend vs directly must produce
// field-identical state; a stamp routed through stampBrush must equal the
// same paintAt call; and download → upload → download must round-trip
// bit-exactly. Also carries the paintAt default-pigment regression check.
// ---------------------------------------------------------------------------

const BACKEND_INJECT = `${EQUIV_INJECT}
    _debug_backendStep(n) {
      const p = _buildGpuSimParams();
      for (let i = 0; i < n; i++) _simBackend.step(p);
    },
    _debug_backendStamp(cx, cy, r, pig, str) {
      _simBackend.stampBrush([{ cx, cy, radius: r, strength: str,
        brushType: 0, pigmentIdx: pig, wetAmount: 0, pressureAmount: 0 }]);
    },
    _debug_backendRoundtrip() {
      const mk = () => ({
        fluid: new Float32Array(N * 4), pigment: new Float32Array(N * 4),
        deposit: new Float32Array(N * 4), paper: new Float32Array(N * 4),
      });
      const a = mk();
      _simBackend.downloadState(a);
      _simBackend.uploadState(a);
      const b = mk();
      _simBackend.downloadState(b);
      let dmax = 0;
      for (const k of ['fluid', 'pigment', 'deposit', 'paper'])
        for (let i = 0; i < a[k].length; i++) {
          const dd = Math.abs(a[k][i] - b[k][i]);
          if (dd > dmax) dmax = dd;
        }
      return dmax;
    },`;

function runBackend(libPath) {
  const Washes = loadLibWithHelpers(libPath, BACKEND_INJECT);
  console.log('\n=== Backend seam faithfulness ===');

  // 1) stepping through the seam == stepping directly
  Math.random = mulberry32(SEED + 11);
  const direct = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  direct.splash([{ x: 324, y: 270, velocity: 25 }], 'deluge');
  direct._debug_simStep(50);
  Math.random = mulberry32(SEED + 11);
  const seamed = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  seamed.splash([{ x: 324, y: 270, velocity: 25 }], 'deluge');
  seamed._debug_backendStep(50);
  const a = JSON.stringify(direct._debug_fieldStats());
  const b = JSON.stringify(seamed._debug_fieldStats());
  check(a === b, 'backend: 50 steps through the seam are field-identical to direct simStep');
  console.log(`  step pass-through: ${a === b ? 'IDENTICAL' : 'DIVERGED'}`);

  // 2) a stamp through stampBrush == the same paintAt call
  Math.random = mulberry32(SEED + 13);
  const viaPaint = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  viaPaint.paintAt(200, 180, 10, 1, 0.8);
  viaPaint._debug_simStep(10);
  Math.random = mulberry32(SEED + 13);
  const viaStamp = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  viaStamp._debug_backendStamp(200, 180, 10, 1, 0.8);
  viaStamp._debug_backendStep(10);
  const c = JSON.stringify(viaPaint._debug_fieldStats());
  const dd = JSON.stringify(viaStamp._debug_fieldStats());
  check(c === dd, 'backend: stampBrush(brushType 0) equals the same paintAt');
  console.log(`  stamp pass-through: ${c === dd ? 'IDENTICAL' : 'DIVERGED'}`);

  // 3) state round-trips bit-exactly
  const rt = viaPaint._debug_backendRoundtrip();
  check(rt === 0, `backend: download→upload→download round-trips exactly (max dev ${rt})`);
  console.log(`  state round-trip: max dev ${rt}`);

  // 4) paintAt default-pigment regression (was: threw on g[undefined])
  Math.random = mulberry32(SEED + 17);
  const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  let threw = false;
  try { wc.paintAt(150, 150, 8); } catch (_) { threw = true; }
  check(!threw, 'paintAt: omitted pigment no longer throws');
  check(wc.coverage(0.001) > 0, 'paintAt: omitted pigment deposits the current brush ink');
  let badName = false;
  try { wc.paintAt(150, 150, 8, 'no-such-ink'); } catch (_) { badName = true; }
  check(badName, 'paintAt: unknown pigment name still fails loud');
}

// ===========================================================================
// PATTERN — Render goldens (engine-review P1)
// ===========================================================================
// The equivalence pattern freezes the SIM fields; this one freezes the
// RENDERED BYTES. The DOM shim's createImageData returns a real
// Uint8ClampedArray, so the full Kubelka-Munk composite runs headless and
// its output can be hashed. Guards the render path (kmReflect, paper
// texture, granulation, transparency) against unintended visual change.
// Same golden discipline as equivalence: --golden=write records
// tests/render-goldens.json; regenerate ONLY for an intended visual change,
// with the measured byte-level impact stated in the commit message.
// ---------------------------------------------------------------------------

const RENDER_GOLDEN_PATH = path.join(__dirname, 'render-goldens.json');

const RENDER_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_paintGrid(amt) {
      for (let i = 0; i < N; i++) d[0][i] = amt;
      setActiveRectFull();
    },
    _debug_renderHash() {
      render();
      const px = imgData.data;
      let h = 0x811c9dc5;
      for (let i = 0; i < px.length; i++) h = Math.imul(h ^ px[i], 16777619) >>> 0;
      let nonZero = 0;
      for (let i = 0; i < px.length; i += 4)
        if (px[i] !== 0 || px[i + 1] !== 0 || px[i + 2] !== 0 || px[i + 3] !== 0) nonZero++;
      return { hash: h >>> 0, bytes: px.length, nonZero };
    },`;

function buildRenderScenarios(Washes) {
  return [
    {
      // rect starts full at create — this is a whole-sheet paper render
      name: 'virgin-paper',
      run() { return Washes.compat1(Washes.create(makeEl('div')), { warn: false }); },
    },
    {
      name: 'splash-30-steps',
      run() {
        const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
        wc.splash([{ x: 324, y: 270, velocity: 25 }], 'deluge');
        wc._debug_simStep(30);
        return wc;
      },
    },
    {
      name: 'custom-palette-paint',
      run() {
        const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
        wc.palette([{ color: '#635bff' }, { color: '#0a2540', granulation: 0.4 }, { color: '#00d4ff' }]);
        for (let s = 0; s < 5; s++) wc.paintAt(300 + s * 6, 250 + s * 4, 12, s % 3, 0.8);
        wc._debug_simStep(40);
        return wc;
      },
    },
    {
      name: 'transparent-mode',
      run() {
        const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
        wc.transparent(true);
        wc.paintAt(320, 260, 14, 0, 0.9);
        wc._debug_simStep(25);
        return wc;
      },
    },
    {
      // v2.5 — a palette loaded from the named pigment library by slug.
      // APPEND-ONLY position: per-scenario seeds derive from the index,
      // so inserting above this line would shift every later scenario.
      name: 'library-palette-paint',
      run() {
        const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
        wc.palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow']);
        for (let s = 0; s < 5; s++) wc.paintAt(300 + s * 6, 250 + s * 4, 12, s % 3, 0.8);
        wc._debug_simStep(40);
        return wc;
      },
    },
  ];
}

function runRender(libPath) {
  const mode = flags.golden || (fs.existsSync(RENDER_GOLDEN_PATH) ? 'check' : 'none');
  if (mode === 'none') {
    console.error('\n=== Render goldens ===');
    console.error('  No goldens found. Run with --golden=write on a known-good engine first.');
    FAILURES++;
    return;
  }
  const Washes = loadLibWithHelpers(libPath, RENDER_INJECT);
  const results = {};
  buildRenderScenarios(Washes).forEach((sc, idx) => {
    Math.random = mulberry32(SEED + 104729 * (idx + 1));
    results[sc.name] = sc.run()._debug_renderHash();
  });

  if (mode === 'write') {
    fs.writeFileSync(RENDER_GOLDEN_PATH, JSON.stringify({ seed: SEED, results }, null, 1));
    console.log(`\n=== Render goldens ===\n  goldens written to ${path.basename(RENDER_GOLDEN_PATH)} (seed ${SEED})`);
    return;
  }

  const golden = JSON.parse(fs.readFileSync(RENDER_GOLDEN_PATH, 'utf8'));
  console.log('\n=== Render vs goldens (byte hashes) ===');
  if (!check(golden.seed === SEED,
    `render: golden seed ${golden.seed} matches run seed ${SEED}`)) return;
  for (const [name, got] of Object.entries(results)) {
    const g = golden.results[name];
    if (!check(!!g, `render ${name}: scenario present in goldens`)) continue;
    const ok = got.hash === g.hash && got.bytes === g.bytes && got.nonZero === g.nonZero;
    console.log(`  ${name.padEnd(22)} hash ${got.hash === g.hash ? 'MATCH' : `MISMATCH (got ${got.hash}, golden ${g.hash})`}  nonZero ${got.nonZero}`);
    check(ok, `render ${name}: composited bytes match goldens`);
  }
}

// ===========================================================================
// PATTERN 7 — Active-rect behavior
// ===========================================================================
// Documents/verifies the active-region tracking contract: the rect grows to
// cover paint, and (once shrink is wired into simStep) tightens as content
// settles and empties after a full dry-down. Before the shrink wiring lands,
// run this pattern to see the rect never tightening — it is included in
// `all` only from the commit that wires shrink.
// ---------------------------------------------------------------------------

// v2.4 — render-buffer probes for the dry() redraw contract.
const REDRAW_INJECT = `
    _debug_imgBytes() { return imgData.data.slice(); },
    _debug_fullRenderBytes() { render(true); return imgData.data.slice(); },
    _debug_setWetBox(x0, y0, x1, y1, val) {
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) wet[y * GW + x] = val;
    },
    _debug_fadeStep() { fadeStep(); },
    _debug_depositNaNs() {
      let n = 0;
      for (let k = 0; k < 3; k++) for (let i = 0; i < N; i++) if (d[k][i] !== d[k][i]) n++;
      return n;
    },`;

// Count bytes that differ between two RGBA buffers inside a cell box.
function diffBytesInBox(a, b, GW, x0, y0, x1, y1) {
  let n = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const j = (y * GW + x) * 4;
      for (let c = 0; c < 4; c++) if (a[j + c] !== b[j + c]) n++;
    }
  return n;
}

function runActiveRect(libPath) {
  const Washes = loadLibWithHelpers(libPath, EQUIV_INJECT + REDRAW_INJECT);
  console.log('\n=== Active-rect behavior ===');

  const wc = Washes.compat1(Washes.create(makeEl('div')), { warn: false });
  const { GW, GH } = wc._debug_grid();

  // Reality of init (documented by probe, 2026-07-12): create() sets the
  // rect FULL so the first frames composite the whole sheet, and the
  // virgin paper starts uniformly damp (~0.6 wet) — so the rect must stay
  // full while that surface dries (wet cells are simulated cells), then
  // empty once evaporate snaps the last cells to exactly 0.
  const r0 = wc._debug_rect();
  check(!r0.empty && r0.minX === 0 && r0.maxX === GW - 1,
    'active-rect: starts full (initial whole-sheet composite)');

  wc._debug_simStep(2600);
  const r1 = wc._debug_rect();
  console.log(`  virgin sheet after 2600 steps: ${r1.empty ? 'EMPTY' : `[${r1.minX}..${r1.maxX}]×[${r1.minY}..${r1.maxY}]`}`);
  check(r1.empty, 'active-rect: empties once the virgin surface has fully dried');

  // Localized paint on the dry sheet: the rect covers the stamps + margin,
  // not the whole grid. (A deluge splash would legitimately pressurize the
  // whole grid — use plain stamps for the locality claim.)
  for (let s = 0; s < 6; s++) wc.paintAt(150 + s * 2, 150 + s, 8, s % 3, 0.7);
  wc._debug_simStep(120); // includes at least one shrink scan
  const r2 = wc._debug_rect();
  console.log(`  after local stamps + 120 steps: [${r2.minX}..${r2.maxX}]×[${r2.minY}..${r2.maxY}] of ${GW}×${GH}`);
  check(!r2.empty, 'active-rect: covers local paint');
  check(r2.maxX - r2.minX < GW * 0.7 && r2.maxY - r2.minY < GH * 0.7,
    'active-rect: local paint keeps a local rect (tightened by shrink)');

  // And it releases again after the paint dries down.
  wc._debug_simStep(3000);
  const r3 = wc._debug_rect();
  console.log(`  after dry-down: ${r3.empty ? 'EMPTY' : `[${r3.minX}..${r3.maxX}]×[${r3.minY}..${r3.maxY}]`}`);
  check(r3.empty, 'active-rect: empties again after the painting dries');

  // v2.4 — dry() must actually redraw what it changed. Bake a damp sheen
  // into the render buffer on a box the (empty) active rect doesn't cover,
  // then dry: the dried cells must match a fresh full render. Before the
  // fix, dryPaper's render() returned early on the empty rect and
  // dryRegion only redrew the active rect, leaving stale "damp paper".
  const bx0 = 40, by0 = 40, bx1 = 90, by1 = 90;
  wc._debug_setWetBox(bx0, by0, bx1, by1, 0.8);
  wc._debug_fullRenderBytes(); // sheen now baked into imgData
  wc.dry(65, 65, 20); // regional dry (grid units), inside the box
  const afterRegion = wc._debug_imgBytes();
  const truthRegion = wc._debug_fullRenderBytes();
  const staleRegion = diffBytesInBox(afterRegion, truthRegion, GW, 46, 46, 84, 84);
  console.log(`  dry(region): stale bytes in the dried disc = ${staleRegion}`);
  check(staleRegion === 0, 'dry(x, y, r): the dried disc is redrawn');

  wc._debug_setWetBox(bx0, by0, bx1, by1, 0.8);
  wc._debug_fullRenderBytes();
  wc.dry(); // whole sheet
  const afterSheet = wc._debug_imgBytes();
  const truthSheet = wc._debug_fullRenderBytes();
  const staleSheet = diffBytesInBox(afterSheet, truthSheet, GW, 0, 0, GW - 1, GH - 1);
  console.log(`  dry(): stale bytes on the sheet = ${staleSheet}`);
  check(staleSheet === 0, 'dry(): the whole sheet is redrawn');

  // v2.4 — the fade spring's velocity arrays follow a rescale. They used
  // to keep the old N, so a finer grid read undefined velocities → NaN.
  wc.fadePainting(true);
  // bottom-right, so after refining the grid its cells land past the old N
  wc.paintAt(GW - 40, GH - 40, 10, 0, 0.8);
  wc.dry();
  const s0 = wc.scale();
  wc.scale(Math.max(1, s0 - 1), { preserve: true }); // finer grid → larger N
  wc._debug_fadeStep();
  const nans = wc._debug_depositNaNs();
  console.log(`  fade after rescale ${s0}→${wc.scale()}: NaN deposit cells = ${nans}`);
  check(nans === 0, 'rescale with fade on: no NaN pigment');
}

// ===========================================================================
// PATTERN 8 — Glaze layering (v2.4)
// ===========================================================================
// layering:'glaze' moves pigment into two dried bands when a cell dries,
// releases only reactivation × liftability of the top band ONCE when the
// cell is re-wetted, and caps each band at 1.0 per pigment (so two
// glazes stack to 2.0 where mixed mode stops at 1.0). These
// checks drive real natural drying (simStep until the sheet is dry) on a
// small grid and report the mixed-mode baseline alongside every claim.
// Property checks, not goldens — the mixed-mode goldens above are what
// prove mixed stays bit-exact.
// ---------------------------------------------------------------------------

const GLAZE_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_chan(k, x0, y0, x1, y1) {
      let s = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * GW + x;
        s += g[k][i] + d[k][i];
        if (fBase) s += fBase[k][i] + fTop[k][i];
      }
      return s;
    },
    _debug_bands(k, x0, y0, x1, y1) {
      let base = 0, top = 0, fresh = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * GW + x;
        fresh += g[k][i] + d[k][i];
        if (fBase) { base += fBase[k][i]; top += fTop[k][i]; }
      }
      return { base, top, fresh };
    },
    _debug_totalPigment() {
      let s = 0;
      for (let k = 0; k < 3; k++) for (let i = 0; i < N; i++) {
        s += g[k][i] + d[k][i];
        if (fBase) s += fBase[k][i] + fTop[k][i];
      }
      return s;
    },
    _debug_wetMax() {
      let m = 0;
      for (let i = 0; i < N; i++) if (wet[i] > m) m = wet[i];
      return m;
    },
    _debug_setWetBox(x0, y0, x1, y1, val) {
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) wet[y * GW + x] = val;
      markCanvasActive();
      expandActiveRect((x0 + x1) / 2, (y0 + y1) / 2, Math.max(x1 - x0, y1 - y0));
    },
    _debug_stillField(w) {
      for (let i = 0; i < N; i++) { wet[i] = w; u[i] = 0; v[i] = 0; pressure[i] = 0; }
    },
    _debug_evaporate() { evaporate(); },
    _debug_loadBox(k, x0, y0, x1, y1, gv, dv) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * GW + x;
        g[k][i] = gv; d[k][i] = dv; wet[i] = 0.5;
      }
      setActiveRectFull();
    },
    _debug_renderHash() {
      render(true);
      const px = imgData.data;
      let h = 0x811c9dc5;
      for (let i = 0; i < px.length; i++) h = Math.imul(h ^ px[i], 16777619) >>> 0;
      return h >>> 0;
    },
    _debug_renderPixel(x, y) {
      render(true);
      const j = (y * GW + x) * 4;
      return [imgData.data[j], imgData.data[j + 1], imgData.data[j + 2]];
    },
    _debug_setBands(x, y, base, top) {
      const i = y * GW + x;
      for (let k = 0; k < 3; k++) {
        g[k][i] = 0; d[k][i] = 0;
        fBase[k][i] = base[k]; fTop[k][i] = top[k];
      }
      wet[i] = 0;
    },`;

function runGlaze(libPath) {
  const Washes = loadLibWithHelpers(libPath, GLAZE_INJECT);
  console.log('\n=== Glaze layering ===');
  const ROSE = 0, YELLOW = 1, BLUE = 2, WATER = -1;

  function make(layering, evap) {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), { size: { width: 320, height: 240 }, pointer: false, layering }),
      { warn: false });
    wc.evaporation(evap);
    return wc;
  }
  function dryNaturally(wc, cap = 30000) {
    let n = 0;
    while (n < cap) { wc._debug_simStep(50); n += 50; if (wc._debug_wetMax() === 0) return n; }
    return n;
  }
  const probe = make('mixed', 7.5);
  const { GW, GH } = probe._debug_grid();
  const CY = GH >> 1;
  const R = Math.max(4, Math.round(GH * 0.06));
  const BOX = [Math.round(GW * 0.3), CY - 2, Math.round(GW * 0.7), CY + 2]; // band interior
  const BOXN = (BOX[2] - BOX[0] + 1) * (BOX[3] - BOX[1] + 1);
  function band(wc, pig, r, strength, x0 = Math.round(GW * 0.12), x1 = Math.round(GW * 0.88)) {
    for (let x = x0; x <= x1; x += 2) wc.paintAt(x, CY, r, pig, strength);
  }
  // A sheet whose virgin dampness has dried, with one dried yellow band.
  function driedYellowBand(layering, evap) {
    const wc = make(layering, evap);
    dryNaturally(wc);
    band(wc, YELLOW, R, 0.5);
    dryNaturally(wc);
    return wc;
  }

  // --- retain: glaze a wide Rose wash (pigment brush — no scrub) over the
  // dried yellow band; the yellow must stay put at every drying speed.
  for (const evap of [1, 7.5, 20]) {
    const res = {};
    for (const mode of ['mixed', 'glaze']) {
      const wc = driedYellowBand(mode, evap);
      const m0 = wc._debug_chan(YELLOW, ...BOX);
      band(wc, ROSE, R * 2.5, 0.35, 2, GW - 3);
      dryNaturally(wc);
      res[mode] = wc._debug_chan(YELLOW, ...BOX) / m0;
    }
    console.log(`  retain @${evap}× evaporation: mixed ${(100 * res.mixed).toFixed(1)}%  glaze ${(100 * res.glaze).toFixed(1)}%`);
    check(res.glaze >= 0.9, `glaze retain @${evap}×: a dried staining-1.0 layer keeps ≥90% under a new wash`);
    check(res.glaze > res.mixed, `glaze retain @${evap}×: keeps more than mixed mode`);
  }

  // --- buildup: four yellow glazes, each dried naturally.
  const build = {};
  for (const mode of ['mixed', 'glaze']) {
    const wc = make(mode, 7.5);
    dryNaturally(wc);
    const ms = [];
    for (let k = 0; k < 4; k++) {
      band(wc, YELLOW, R, 0.5);
      dryNaturally(wc);
      ms.push(wc._debug_chan(YELLOW, ...BOX) / BOXN);
    }
    build[mode] = ms;
    console.log(`  buildup (${mode}): ${ms.map((m) => m.toFixed(3)).join(' → ')}  m4/m1 = ${(ms[3] / ms[0]).toFixed(2)}`);
  }
  const gb = build.glaze;
  check(gb[1] > gb[0] && gb[2] > gb[1] && gb[3] > gb[2], 'glaze buildup: every glaze darkens the band');
  check(gb[3] / gb[0] >= 2.5, 'glaze buildup: four glazes reach ≥2.5× the first (no plateau)');
  check(gb[3] / gb[0] > build.mixed[3] / build.mixed[0], 'glaze buildup: beats mixed mode');

  // --- scrub: a water-brush pass still lifts dried paint (less than mixed).
  {
    const res = {};
    for (const mode of ['mixed', 'glaze']) {
      const wc = driedYellowBand(mode, 7.5);
      const m0 = wc._debug_chan(YELLOW, ...BOX);
      const b0 = wc._debug_bands(YELLOW, ...BOX);
      band(wc, WATER, R + 2, 0.8);
      const b1 = wc._debug_bands(YELLOW, ...BOX);
      dryNaturally(wc);
      res[mode] = {
        suspended: mode === 'glaze' ? 1 - (b1.base + b1.top) / (b0.base + b0.top) : NaN,
        retained: wc._debug_chan(YELLOW, ...BOX) / m0,
      };
    }
    console.log(`  scrub: one water pass loosens ${(100 * res.glaze.suspended).toFixed(1)}% of the dried band; retained after re-dry — mixed ${(100 * res.mixed.retained).toFixed(1)}%  glaze ${(100 * res.glaze.retained).toFixed(1)}%`);
    check(res.glaze.suspended > 0.02, 'glaze scrub: the water brush still lifts dried paint');
    check(res.glaze.retained > res.mixed.retained, 'glaze scrub: dried paint resists more than mixed');
  }

  // --- repeated scrubbing: pass after pass of the water brush lifts dried
  // paint down to a faint trace. The brush carries most of what it loosens
  // away (instead of churning it into a rim), staining pigments lift more
  // slowly, and the last thin film clings.
  {
    const res = {};
    for (const pig of [YELLOW, ROSE]) {
      const wc = make('glaze', 7.5);
      dryNaturally(wc);
      band(wc, pig, R, 0.5);
      dryNaturally(wc);
      const CORE = [Math.round(GW * 0.35), CY - 1, Math.round(GW * 0.65), CY + 1];
      const m0 = wc._debug_chan(pig, ...CORE);
      const left = [];
      for (let p = 1; p <= 20; p++) {
        const xs = [];
        for (let x = Math.round(GW * 0.3); x <= Math.round(GW * 0.7); x += 2) xs.push(x);
        if (p % 2 === 0) xs.reverse();
        for (const x of xs) wc.paintAt(x, CY, R + 2, WATER, 0.8);
        wc._debug_simStep(10);
        if (p === 1 || p === 10 || p === 20) left.push(wc._debug_chan(pig, ...CORE) / m0);
      }
      dryNaturally(wc);
      left.push(wc._debug_chan(pig, ...CORE) / m0);
      res[pig] = left;
    }
    const f = (a) => a.map((v) => (100 * v).toFixed(0) + '%').join(' → ');
    console.log(`  scrub passes 1 / 10 / 20 / re-dried, paint left under the brush: yellow ${f(res[YELLOW])} · rose ${f(res[ROSE])}`);
    check(res[YELLOW][3] < 0.2, 'glaze scrub: 20 water passes lift dried yellow to a faint trace');
    check(res[ROSE][3] < 0.3, 'glaze scrub: a staining pigment lifts too, more slowly');
    check(res[YELLOW][0] > 0.8, 'glaze scrub: one pass lifts only a little');
    check(res[YELLOW][3] > 0.02 && res[ROSE][3] > res[YELLOW][3], 'glaze scrub: a trace stays, more of the staining pigment');
  }

  // --- cap: settling (evaporate on a still field, and dry()) conserves
  // pigment below the 1.0-per-band cap; a saturated wash (d + g = 1.7)
  // settles to 1.0, as mixed mode's fold does; a second one shifts the
  // first into the base band, so two glazes stack to 2.0 where mixed mode
  // stays at 1.0. Settle is per cell, so the band-interior box sum is exact.
  {
    const res = {};
    for (const mode of ['mixed', 'glaze']) {
      for (const how of ['evaporate', 'dry']) {
        const wc = make(mode, 7.5);
        dryNaturally(wc);
        band(wc, YELLOW, R, 0.5);
        wc._debug_simStep(40);
        const settle = () => {
          if (how === 'evaporate') { wc._debug_stillField(0.02); wc._debug_evaporate(); } else wc.dry();
        };
        const perCell = () => wc._debug_chan(YELLOW, ...BOX) / BOXN;
        wc._debug_loadBox(YELLOW, ...BOX, 0.4, 0.5); // 0.9: under the cap
        const before = wc._debug_chan(YELLOW, ...BOX);
        settle();
        res[`${mode}/${how}/loss`] = (before - wc._debug_chan(YELLOW, ...BOX)) / before;
        if (mode === 'glaze') {
          for (let y = BOX[1]; y <= BOX[3]; y++) for (let x = BOX[0]; x <= BOX[2]; x++) wc._debug_setBands(x, y, [0, 0, 0], [0, 0, 0]);
        }
        wc._debug_loadBox(YELLOW, ...BOX, 0.8, 0.9); // 1.7: over the cap
        settle();
        res[`${mode}/${how}/one`] = perCell();
        wc._debug_loadBox(YELLOW, ...BOX, 0.8, 0.9); // and a second glaze
        settle();
        res[`${mode}/${how}/two`] = perCell();
      }
    }
    const f = (k) => res[k].toFixed(3);
    const pct = (k) => (100 * res[k]).toExponential(1) + '%';
    console.log(`  settle under the cap, loss: mixed evaporate ${pct('mixed/evaporate/loss')} dry ${pct('mixed/dry/loss')}  ·  glaze evaporate ${pct('glaze/evaporate/loss')} dry ${pct('glaze/dry/loss')}`);
    console.log(`  a 1.7 wash settles to: mixed ${f('mixed/dry/one')}  glaze ${f('glaze/dry/one')}  ·  a second one: mixed ${f('mixed/dry/two')}  glaze ${f('glaze/dry/two')}`);
    for (const how of ['evaporate', 'dry']) {
      check(Math.abs(res[`glaze/${how}/loss`]) < 1e-5, `glaze cap (${how}): settling under 1.0 conserves pigment`);
      check(Math.abs(res[`glaze/${how}/one`] - 1) < 1e-5, `glaze cap (${how}): a 1.7 wash settles to 1.0 per pigment`);
      check(Math.abs(res[`glaze/${how}/two`] - 2) < 1e-5, `glaze cap (${how}): a second saturated glaze stacks to 2.0`);
      check(Math.abs(res[`mixed/${how}/two`] - 1) < 1e-5, `cap baseline (${how}): mixed mode stays at 1.0`);
    }
  }

  // --- order: a heavy blue glaze over dried yellow becomes the TOP band;
  // a clear re-wet (no scrub) keeps it on top; a thin glaze merges.
  {
    const wc = driedYellowBand('glaze', 7.5);
    band(wc, YELLOW, R, 0.5);
    dryNaturally(wc); // yellow ×2 — a thick base
    band(wc, BLUE, R, 0.6);
    dryNaturally(wc);
    const y1 = wc._debug_bands(YELLOW, ...BOX), b1 = wc._debug_bands(BLUE, ...BOX);
    console.log(`  order: after blue over yellow — yellow base/top ${y1.base.toFixed(2)}/${y1.top.toFixed(2)}, blue base/top ${b1.base.toFixed(2)}/${b1.top.toFixed(2)}`);
    check(b1.top > 0.95 * (b1.base + b1.top), 'glaze order: the last glaze to dry is the top band');
    check(y1.base > 0.9 * (y1.base + y1.top), 'glaze order: older glazes sit in the base band');

    wc._debug_setWetBox(BOX[0] - 6, BOX[1] - 6, BOX[2] + 6, BOX[3] + 6, 0.6);
    dryNaturally(wc); // clear-water re-wet: releases, then merges back
    const y2 = wc._debug_bands(YELLOW, ...BOX), b2 = wc._debug_bands(BLUE, ...BOX);
    console.log(`  order: after a clear re-wet — yellow base ${y2.base.toFixed(2)}, blue top ${b2.top.toFixed(2)} (${(100 * b2.top / b1.top).toFixed(1)}% of before)`);
    check(y2.base >= y1.base * 0.999, 'glaze order: a clear re-wet never pulls the base above the top');
    check(b2.top > 0.95 * b1.top, 'glaze order: a clear re-wet keeps the top band on top');

    band(wc, YELLOW, R, 0.01); // a whisper of yellow — under the shift ratio
    dryNaturally(wc);
    const b3 = wc._debug_bands(BLUE, ...BOX);
    console.log(`  order: after a thin yellow glaze — blue top ${b3.top.toFixed(2)} base ${b3.base.toFixed(2)}`);
    check(b3.top > 0.95 * b2.top, 'glaze order: a glaze thinner than the shift ratio merges into the top band');
  }

  // --- identity: one light wash, dried, renders byte-identically in both
  // modes (single-layer cells run mixed mode's exact arithmetic).
  // v2.5 — only with the wet stain off: with wetStain > 0, pigment stuck
  // mid-wash leaves the g↔d exchange, so the drying dynamics (and the
  // dried distribution) intentionally diverge from mixed mode.
  {
    const hashes = {};
    for (const mode of ['mixed', 'glaze']) {
      const wc = make(mode, 7.5);
      wc.wetStain(0);
      band(wc, BLUE, R, 0.3);
      wc._debug_simStep(120);
      wc.dry();
      hashes[mode] = wc._debug_renderHash();
    }
    console.log(`  identity: render hash mixed ${hashes.mixed.toString(16)} · glaze ${hashes.glaze.toString(16)}`);
    check(hashes.mixed === hashes.glaze, 'glaze identity: a single dried wash renders identically to mixed mode (wetStain 0)');

    // …and the default wet stain really does change the drying dynamics.
    const wc = make('glaze', 7.5);
    band(wc, BLUE, R, 0.3);
    wc._debug_simStep(120);
    wc.dry();
    const stained = wc._debug_renderHash();
    check(stained !== hashes.glaze, 'glaze wet stain: the default wetStain alters a drying wash (v2.5)');
  }

  // --- layered render: identical band CONTENTS in swapped ORDER render
  // differently (KM layering is order-dependent with scattering pigment);
  // neither equals the wet mix of the same pigment.
  {
    const wc = make('glaze', 7.5);
    dryNaturally(wc);
    const Y = [0, 0.35, 0], Bl = [0, 0, 0.35], Z = [0, 0, 0];
    const ax = 20, bx = 40, mx = 60, y = 20;
    wc._debug_setBands(ax, y, Y, Bl);                    // blue over yellow
    wc._debug_setBands(bx, y, Bl, Y);                    // yellow over blue
    wc._debug_setBands(mx, y, [0, 0.35, 0.35], Z);       // one mixed layer
    const pa = wc._debug_renderPixel(ax, y);
    const pb = wc._debug_renderPixel(bx, y);
    const pm = wc._debug_renderPixel(mx, y);
    const dist = (p, q) => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);
    console.log(`  layers: blue/yellow rgb(${pa}) · yellow/blue rgb(${pb}) · mixed rgb(${pm})`);
    check(dist(pa, pb) >= 6, 'glaze render: band order changes the colour');
    check(dist(pa, pm) >= 6 && dist(pb, pm) >= 6, 'glaze render: layered differs from the wet mix');

    // and naturally: dried blue glazed over dried yellow vs the reverse.
    // Order only shows with body — thin KM films are nearly multiplicative
    // — so each glaze is three passes with a loaded brush (paintLoad 4).
    const px = {};
    for (const order of ['yb', 'by']) {
      const w = make('glaze', 7.5);
      w.paintLoad(4);
      dryNaturally(w);
      for (let p = 0; p < 3; p++) band(w, order === 'yb' ? YELLOW : BLUE, R, 1.0);
      dryNaturally(w);
      for (let p = 0; p < 3; p++) band(w, order === 'yb' ? BLUE : YELLOW, R, 1.0);
      dryNaturally(w);
      px[order] = w._debug_renderPixel(GW >> 1, CY);
    }
    // Painted glazes dry to ~0.1–0.2 per cell here, where order shows as a
    // subtle (few-level) shift; the synthetic cells above prove the full
    // effect at body. (The two paintings' per-cell sums agree within a
    // few percent; the synthetic cells above isolate order exactly.)
    console.log(`  painted: blue over yellow rgb(${px.yb}) · yellow over blue rgb(${px.by})`);
    check(dist(px.yb, px.by) >= 4, 'glaze render: painted glaze order shows after drying');
  }
}

// ===========================================================================
// PATTERN 9 — Runs (v2.4)
// ===========================================================================
// runs:true lets free water flow downhill while gravity is on: a loaded
// stroke on a tilted sheet beads along its lower edge and drips where the
// water it pushed against that edge gathers. Mixed and
// glaze goldens prove runs:false is untouched; these checks prove the
// runs themselves on a small grid with natural drying.
// ---------------------------------------------------------------------------

const RUNS_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_runs_wetMax() { let m = 0; for (let i = 0; i < N; i++) if (wet[i] > m) m = wet[i]; return m; },
    _debug_runs_sums() {
      let w = 0, p = 0;
      for (let i = 0; i < N; i++) { w += wet[i]; p += g[0][i] + g[1][i] + g[2][i]; }
      return { w, p };
    },
    _debug_runs_pass() { _simCore.runWater(); return _simCore.runsMoved(); },
    _debug_runs_paint(k, y) {
      // a row of pigment (g + d) along y, mean over the band's width
      let s = 0, n = 0;
      for (let x = Math.round(GW * 0.15); x <= Math.round(GW * 0.85); x++) { s += g[k][y * GW + x] + d[k][y * GW + x]; n++; }
      return s / n;
    },
    _debug_runs_drips(k, y, th) {
      // separate clusters of painted cells along row y (drips crossing it)
      let n = 0, inRun = false;
      for (let x = Math.round(GW * 0.12); x <= Math.round(GW * 0.88); x++) {
        const on = g[k][y * GW + x] + d[k][y * GW + x] > th;
        if (on && !inRun) n++;
        inRun = on;
      }
      return n;
    },
    _debug_runs_ring(k, r, th, inward) {
      // pigment past a circle of radius r around the centre (outside it, or
      // inside for inward gravity), and the angles (degrees) of the
      // separate drips crossing it
      const cx = (GW - 1) / 2, cy = (GH - 1) / 2;
      let paint = 0;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const rr = Math.hypot(x - cx, y - cy);
        if (inward ? rr <= r : rr >= r) paint += g[k][y * GW + x] + d[k][y * GW + x];
      }
      const M = 1440, on = [];
      for (let t = 0; t < M; t++) {
        const a = (2 * Math.PI * t) / M;
        const x = Math.round(cx + r * Math.cos(a)), y = Math.round(cy + r * Math.sin(a));
        on.push(g[k][y * GW + x] + d[k][y * GW + x] > th);
      }
      const drips = [];
      let t0 = on.indexOf(false);
      if (t0 < 0) return { paint, drips };
      for (let t = 1; t <= M; t++) {
        const j = (t0 + t) % M;
        if (on[j] && !on[(j - 1 + M) % M]) {
          let e = j; while (on[(e + 1) % M]) e = (e + 1) % M;
          const mid = j + (((e - j + M) % M) / 2);
          drips.push(((mid % M) * 360) / M);
        }
      }
      return { paint, drips };
    },
    _debug_runs_cover(k, y, th) {
      // the share of row y (across the band's width) that is painted
      let on = 0, n = 0;
      for (let x = Math.round(GW * 0.12); x <= Math.round(GW * 0.88); x++) {
        if (g[k][y * GW + x] + d[k][y * GW + x] > th) on++;
        n++;
      }
      return on / n;
    },
    _debug_runs_zig(k, y0) {
      // row-to-row zigzag of pigment (g + d) along y, over wet cells below
      // row y0, relative to the pigment there: bead trains in a drip's
      // channel alternate full / empty rows and score high
      let num = 0, den = 0;
      for (let y = Math.max(2, y0); y < GH - 2; y++) for (let x = 2; x < GW - 2; x++) {
        const i = y * GW + x;
        if (wet[i] <= 0.04) continue;
        const p = (j) => g[k][j] + d[k][j];
        num += Math.abs(p(i - GW) - 2 * p(i) + p(i + GW)); den += p(i);
      }
      return den > 0 ? num / den : 0;
    },
    _debug_runs_maskRow(y0, y1) {
      for (let y = y0; y <= y1; y++) for (let x = 0; x < GW; x++) mask[y * GW + x] = 1;
      maskActive = true;
      maskRectMinX = 0; maskRectMaxX = GW - 1; maskRectMinY = y0; maskRectMaxY = y1;
    },
    _debug_runs_hash() {
      let h = 0x811c9dc5;
      const mix = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0; };
      mix(wet); mix(u); mix(v); mix(g[0]); mix(g[1]); mix(g[2]); mix(d[0]); mix(d[1]); mix(d[2]);
      return h >>> 0;
    },
    _debug_runs_column(yTop) {
      // the shape of a run below yTop: the lowest row holding STANDING
      // water (> 0.12), the mean standing width per row from yTop to that
      // head, and the damp tongue (rows with only 0.04..0.12 film) below
      let head = -1;
      for (let y = GH - 2; y >= yTop; y--) {
        let any = false;
        for (let x = 1; x < GW - 1; x++) if (wet[y * GW + x] > 0.12) { any = true; break; }
        if (any) { head = y; break; }
      }
      if (head < 0) return { head, meanWidth: 0, tongue: 0 };
      let sum = 0, n = 0;
      for (let y = yTop; y <= head; y++) {
        let c = 0;
        for (let x = 1; x < GW - 1; x++) if (wet[y * GW + x] > 0.12) c++;
        sum += c; n++;
      }
      let tongue = 0;
      for (let y = head + 1; y < GH - 1; y++) {
        let any = false;
        for (let x = 1; x < GW - 1; x++) if (wet[y * GW + x] > 0.04) { any = true; break; }
        if (!any) break;
        tongue++;
      }
      return { head, meanWidth: n > 0 ? sum / n : 0, tongue };
    },`;

function runRuns(libPath) {
  const Washes = loadLibWithHelpers(libPath, RUNS_INJECT);
  console.log('\n=== Runs ===');
  const YELLOW = 1;
  function make(runs, gravity, evap = 8, runFront = 0) {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1, runs, runFront }),
      { warn: false });
    wc.evaporation(evap);
    wc.waterLoad(2);
    if (gravity > 0) { wc.edgeMode('closed-gravity'); wc.gravityDirection('down'); wc.gravityStrength(gravity); }
    wc.dry(); // the virgin sheet starts damp — start from dry paper
    return wc;
  }
  function stroke(wc) {
    const { GW, GH } = wc._debug_grid();
    for (let x = 20; x < GW - 20; x += 2) wc.paintAt(x, GH / 2, 10, YELLOW, 0.7);
  }
  function dryNaturally(wc, cap = 4000) {
    let n = 0;
    while (n < cap) { wc._debug_simStep(25); n += 25; if (wc._debug_runs_wetMax() === 0) return n; }
    return n;
  }

  // --- flat sheet: runs on is byte-identical to runs off (no gravity → no runs)
  {
    const a = make(false, 0), b = make(true, 0);
    stroke(a); stroke(b);
    a._debug_simStep(300); b._debug_simStep(300);
    check(a._debug_runs_hash() === b._debug_runs_hash(), 'runs: a flat sheet is untouched (runs on ≡ off without gravity)');
  }

  // --- one pass conserves water and pigment (closed edges)
  {
    const wc = make(true, 0.02);
    stroke(wc);
    wc._debug_simStep(40);
    const s0 = wc._debug_runs_sums();
    const moved = wc._debug_runs_pass();
    const s1 = wc._debug_runs_sums();
    console.log(`  one pass moved ${moved.toFixed(2)} water; Δwater ${(s1.w - s0.w).toExponential(1)}, Δpigment ${(s1.p - s0.p).toExponential(1)}`);
    check(moved > 1, 'runs: water actually moves under gravity');
    check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-4, 'runs: a pass conserves water');
    check(Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-4, 'runs: a pass conserves pigment');
  }

  // --- drips: paint ends up well below the stroke, as separate drips
  const below = {};
  for (const runs of [false, true]) {
    const wc = make(runs, 0.02);
    const { GH } = wc._debug_grid();
    stroke(wc);
    dryNaturally(wc);
    const yProbe = Math.round(GH / 2 + 10 + 22); // ~22 rows under the stroke's lower edge
    below[runs] = { paint: wc._debug_runs_paint(YELLOW, yProbe), drips: wc._debug_runs_drips(YELLOW, yProbe, 0.05),
      cover: wc._debug_runs_cover(YELLOW, yProbe, 0.05) };
  }
  console.log(`  22 rows under the stroke: runs off paint ${below[false].paint.toFixed(3)} (${below[false].drips} drips) · runs on ${below[true].paint.toFixed(3)} (${below[true].drips} drips covering ${(100 * below[true].cover).toFixed(0)}% of the row)`);
  check(below[false].paint === 0, 'runs off: gravity only pools paint at the stroke (nothing below)');
  check(below[true].paint > 0.02, 'runs on: paint runs well below the stroke');
  check(below[true].drips >= 4 && below[true].cover < 0.4, 'runs on: it runs as separate drips, not a sheet');

  // --- drips stream: mid-run, pigment down a drip has no row-to-row
  // alternation (beads bunched a few rows apart read as light lines
  // across the run until the paint spread — they scored 0.82 here)
  {
    const wc = make(true, 0.02);
    const { GH } = wc._debug_grid();
    stroke(wc);
    wc._debug_simStep(20);
    const zig = wc._debug_runs_zig(YELLOW, Math.round(GH / 2 + 12));
    console.log(`  mid-run zigzag down the drips: ${zig.toFixed(3)}`);
    check(zig < 0.6, 'runs: drips stream smoothly while running (no bead-train lines)');
  }

  // --- masks are waterproof: a masked strip stops the drips
  {
    const wc = make(true, 0.02);
    const { GH } = wc._debug_grid();
    const y0 = Math.round(GH / 2 + 14);
    wc._debug_runs_maskRow(y0, y0 + 3);
    stroke(wc);
    dryNaturally(wc);
    const past = wc._debug_runs_paint(YELLOW, y0 + 8);
    console.log(`  under a masked strip: paint ${past.toFixed(4)}`);
    check(past === 0, 'runs: a mask stops the runs');
  }

  // --- an open bottom edge drains runs off the sheet (closed pools them)
  {
    const res = {};
    for (const mode of ['closed-gravity', 'gravity']) {
      const wc = make(true, 0.03, 2);
      wc.edgeMode(mode); wc.gravityDirection('down');
      const { GW, GH } = wc._debug_grid();
      for (let x = 20; x < GW - 20; x += 2) wc.paintAt(x, GH - 24, 10, YELLOW, 0.7); // near the bottom
      const s0 = wc._debug_runs_sums().w;
      wc._debug_simStep(150);
      res[mode] = wc._debug_runs_sums().w / s0;
    }
    console.log(`  water left after 150 steps near the bottom edge: closed ${(100 * res['closed-gravity']).toFixed(1)}% · open ${(100 * res.gravity).toFixed(1)}%`);
    check(res.gravity < res['closed-gravity'], 'runs: an open edge drains the runs off the sheet');
  }

  // --- volume: how far a stroke runs depends on the water it pushed
  // against its edge — a lightly loaded stroke beads but holds; a loaded
  // one drips (the brush caps each cell at 1.0, so waterLoad above ~0.6
  // mostly widens the saturated body behind the edge)
  {
    const res = {};
    for (const wl of [0.3, 0.45, 2]) {
      const wc = make(true, 0.02);
      wc.waterLoad(wl);
      const { GH } = wc._debug_grid();
      stroke(wc);
      dryNaturally(wc);
      const yProbe = Math.round(GH / 2 + 10 + 22);
      res[wl] = { paint: wc._debug_runs_paint(YELLOW, yProbe), drips: wc._debug_runs_drips(YELLOW, yProbe, 0.05) };
    }
    console.log(`  22 rows under the stroke by waterLoad: 0.3 → ${res[0.3].paint.toFixed(3)} (${res[0.3].drips} drips) · 0.45 → ${res[0.45].paint.toFixed(3)} (${res[0.45].drips}) · 2 → ${res[2].paint.toFixed(3)} (${res[2].drips})`);
    check(res[0.3].paint < 0.2 * res[2].paint, 'runs: a lightly loaded stroke holds (little runs past its edge)');
    check(res[0.3].paint < res[0.45].paint && res[0.45].paint < res[2].paint, 'runs: more water pushed against the edge runs further');
  }

  // --- radial gravity: a ring under outward gravity drips outward, at
  // angles set by where the water gathers — not locked to the grid's axes
  // and diagonals; inward gravity runs toward the centre
  {
    const res = {};
    for (const dir of ['radial', 'radial-in']) {
      const wc = make(true, 0.02);
      wc.gravityDirection(dir);
      const { GW, GH } = wc._debug_grid();
      const cx = (GW - 1) / 2, cy = (GH - 1) / 2, R0 = (dir === 'radial' ? 0.22 : 0.35) * GW;
      const n = Math.round(Math.PI * R0);
      for (let k = 0; k < n; k++) {
        const a = (2 * Math.PI * k) / n;
        wc.paintAt(cx + R0 * Math.cos(a), cy + R0 * Math.sin(a), 10, YELLOW, 0.7);
      }
      if (dir === 'radial') {
        wc._debug_simStep(40);
        const s0 = wc._debug_runs_sums();
        wc._debug_runs_pass();
        const s1 = wc._debug_runs_sums();
        res.dw = s1.w - s0.w; res.dp = s1.p - s0.p; res.w0 = s0.w; res.p0 = s0.p;
      }
      dryNaturally(wc);
      res[dir] = wc._debug_runs_ring(YELLOW, dir === 'radial' ? R0 + 22 : R0 - 22, 0.05, dir === 'radial-in');
    }
    const out = res.radial.drips;
    const offGrid = out.filter((a) => { const m = a % 45; return m > 8 && m < 37; });
    console.log(`  outward ring: ${out.length} drips past r+22 at ${out.map((a) => a.toFixed(0) + '°').join(' ')} (${offGrid.length} off the axes/diagonals); paint ${res.radial.paint.toFixed(1)} · inward: paint inside r−22 ${res['radial-in'].paint.toFixed(1)}`);
    check(Math.abs(res.dw) < 1e-6 * res.w0 + 1e-4 && Math.abs(res.dp) < 1e-6 * res.p0 + 1e-4, 'runs: a radial pass conserves water and pigment');
    check(out.length >= 5, 'runs: outward gravity drips out of a ring');
    check(offGrid.length >= 2, 'runs: radial drips are not locked to the grid axes and diagonals');
    check(res['radial-in'].paint > 1, 'runs: inward gravity runs toward the centre');
  }

  // --- a run that pools against a closed edge still dries. (Regression:
  // water delivered into the outermost ring fed the interior through wet
  // diffusion forever — the sheet never dried.)
  {
    const wc = make(true, 0.015);
    const { GW, GH } = wc._debug_grid();
    for (let y = Math.round(GH * 0.18); y <= Math.round(GH * 0.82); y += 2) wc.paintAt(GW / 2, y, 10.8, 2, 0.7);
    const steps = dryNaturally(wc, 3000);
    console.log(`  vertical stroke running into the bottom edge: dry after ${steps} steps`);
    check(wc._debug_runs_wetMax() === 0, 'runs: a run pooled at a closed edge still dries');
  }

  // --- rounded fronts (runFront, v2.6): the knob gates on runs, the pass
  // stays conserving with the gate + cap split on, and the run carries a
  // wider standing column (a fed bead, not the starved one-cell wedge).
  // runFront 0 ≡ v2.4 is proven byte-exact by the equivalence goldens.
  {
    const feed = (wc) => {
      const { GW, GH } = wc._debug_grid();
      const sx = Math.round(GW / 2), sy = Math.round(GH * 0.18);
      for (let f = 0; f < 14; f++) { wc.paintAt(sx, sy, 8, YELLOW, 0.9); wc._debug_simStep(10); }
      wc._debug_simStep(30);
      return { sx, sy };
    };
    // gates on runs: runFront set but runs off ≡ the plain gravity baseline
    {
      const a = make(false, 0.02), b = make(false, 0.02, 8, 1);
      feed(a); feed(b);
      check(a._debug_runs_hash() === b._debug_runs_hash(), 'runFront: without runs the knob is inert');
    }
    // conservation with the contact-line gate + cap split on (measured
    // mid-feed, while the run is in motion — once it settles the gated
    // heads pin and a pass legitimately moves little)
    {
      const wc = make(true, 0.02, 8, 1);
      const { GW, GH } = wc._debug_grid();
      for (let f = 0; f < 6; f++) { wc.paintAt(Math.round(GW / 2), Math.round(GH * 0.18), 8, YELLOW, 0.9); wc._debug_simStep(10); }
      const s0 = wc._debug_runs_sums();
      const moved = wc._debug_runs_pass();
      const s1 = wc._debug_runs_sums();
      check(moved > 0.5, 'runFront: water still moves');
      check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-4, 'runFront: a pass conserves water');
      check(Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-4, 'runFront: a pass conserves pigment');
    }
    // shape: the standing column below the blob is wider with runFront on
    {
      const sh = {};
      for (const rf of [0, 1]) {
        const wc = make(true, 0.02, 8, rf);
        const { sy } = feed(wc);
        sh[rf] = wc._debug_runs_column(sy + 14);
      }
      console.log(`  run below a fed blob: runFront 0 standing width ${sh[0].meanWidth.toFixed(1)} (head row ${sh[0].head}) · runFront 1 width ${sh[1].meanWidth.toFixed(1)} (head row ${sh[1].head})`);
      check(sh[0].head > 0 && sh[1].head > 0, 'runFront: both scenarios ran downhill');
      check(sh[1].meanWidth > sh[0].meanWidth + 1, 'runFront: the run carries a wider standing column (a bead, not a starved thread)');
    }
    // masks stay waterproof with the cap split
    {
      const wc = make(true, 0.02, 8, 1);
      const { GH } = wc._debug_grid();
      const y0 = Math.round(GH * 0.18) + 16;
      wc._debug_runs_maskRow(y0, y0 + 3);
      feed(wc);
      dryNaturally(wc);
      const past = wc._debug_runs_paint(YELLOW, y0 + 8);
      console.log(`  runFront under a masked strip: paint ${past.toFixed(4)}`);
      check(past === 0, 'runFront: a mask still stops the runs');
    }
  }
}

// ===========================================================================
// PATTERN 11 — Lift-off bead gather (liftBead)
// ===========================================================================
// liftBead(x) fires a 'liftoff' stamp when the brush leaves the paper:
// a negative-pressure dimple (the inverse of edge darkening) plus a
// mass-conserving inward wet pull, gated in the core on sampled mean
// wetness under the final dab. The goldens prove liftBead 0 is
// untouched; these checks prove the gather itself.
// ---------------------------------------------------------------------------

const LIFTBEAD_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_lb_sums() {
      let w = 0, p = 0;
      for (let i = 0; i < N; i++) { w += wet[i]; p += g[0][i] + g[1][i] + g[2][i] + d[0][i] + d[1][i] + d[2][i]; }
      return { w, p };
    },
    _debug_lb_within(k, cx, cy, r) {
      // pigment (g + d) within radius r of a point
      let s = 0;
      const r2 = r * r;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        const i = y * GW + x;
        s += g[k][i] + d[k][i];
      }
      return s;
    },
    _debug_lb_meanWet(cx, cy, r) {
      let s = 0, n = 0;
      const r2 = r * r;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        s += wet[y * GW + x]; n++;
      }
      return n ? s / n : 0;
    },
    _debug_lb_com(k) {
      // centre of mass of pigment (g + d)
      let sx = 0, sy = 0, m = 0;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const i = y * GW + x;
        const p = g[k][i] + d[k][i];
        sx += x * p; sy += y * p; m += p;
      }
      return m > 0 ? { x: sx / m, y: sy / m, m } : { x: 0, y: 0, m: 0 };
    },
    _debug_lb_hash() {
      let h = 0x811c9dc5;
      const mix = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0; };
      mix(wet); mix(u); mix(v); mix(g[0]); mix(g[1]); mix(g[2]); mix(d[0]); mix(d[1]); mix(d[2]);
      return h >>> 0;
    },`;

function runLiftBead(libPath) {
  const Washes = loadLibWithHelpers(libPath, LIFTBEAD_INJECT);
  console.log('\n=== Lift-off bead gather ===');
  const YELLOW = 1;
  function make(opts) {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), Object.assign(
        { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1 }, opts)),
      { warn: false });
    wc.waterLoad(2);
    wc.dry(); // the virgin sheet starts damp — start from dry paper
    return wc;
  }
  function blob(wc, cx, cy) {
    // a well-loaded puddle: overlapping dabs around (cx, cy)
    for (const [ox, oy] of [[0, 0], [-4, 0], [4, 0], [0, -4], [0, 4], [-3, -3], [3, 3], [-3, 3], [3, -3]]) {
      wc.paintAt(cx + ox, cy + oy, 10, YELLOW, 0.8);
    }
  }

  // --- knob off: penUp() touches nothing (byte-identical to never lifting)
  {
    const a = make({}), b = make({});
    const { GW, GH } = a._debug_grid();
    blob(a, GW / 2, GH / 2); blob(b, GW / 2, GH / 2);
    a.penUp();
    a._debug_simStep(300); b._debug_simStep(300);
    check(a._debug_lb_hash() === b._debug_lb_hash(), 'liftBead off: penUp() is untouched (≡ never lifting the pen)');
  }

  // --- the trigger stamp conserves water and pigment (closed edges)
  {
    const wc = make({ liftBead: 1 });
    const { GW, GH } = wc._debug_grid();
    blob(wc, GW / 2, GH / 2);
    const s0 = wc._debug_lb_sums();
    wc.penUp();
    const s1 = wc._debug_lb_sums();
    console.log(`  the lift-off stamp: Δwater ${(s1.w - s0.w).toExponential(1)}, Δpigment ${(s1.p - s0.p).toExponential(1)}`);
    check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-6, 'liftBead: the lift-off stamp conserves water');
    check(Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-6, 'liftBead: the lift-off stamp conserves pigment');
  }

  // --- the gather: pigment bunches toward the lift point
  {
    const res = {};
    for (const lb of [0, 1]) {
      const wc = make({ liftBead: lb });
      const { GW, GH } = wc._debug_grid();
      blob(wc, GW / 2, GH / 2);
      wc.penUp();
      wc._debug_simStep(240);
      res[lb] = wc._debug_lb_within(YELLOW, GW / 2, GH / 2, 7); // inner r/2 of the 14-cell stamp
    }
    const gain = res[1] / res[0];
    console.log(`  pigment within r/2 of the lift point after 240 steps: off ${res[0].toFixed(2)} · on ${res[1].toFixed(2)} (${((gain - 1) * 100).toFixed(0)}% more)`);
    check(res[1] > res[0] * 1.05, 'liftBead: pigment gathers at the lift point (>5% over knob off)');
  }

  // --- direction: a stroke's paint drifts toward where the brush LEFT
  {
    const res = {};
    let liftX = 0;
    for (const lb of [0, 1]) {
      const wc = make({ liftBead: lb });
      const { GW, GH } = wc._debug_grid();
      // a left-to-right stroke lifting at x1 — dab like applyPendingPaint does
      const y = GH / 2, x0 = Math.round(GW * 0.32), x1 = Math.round(GW * 0.6);
      liftX = x1;
      for (let x = x0; x <= x1; x += 4) wc.paintAt(x, y, 10, YELLOW, 0.8);
      wc.penUp();
      wc._debug_simStep(240);
      res[lb] = wc._debug_lb_com(YELLOW).x;
    }
    console.log(`  stroke centre of mass after 240 steps: off x ${res[0].toFixed(2)} · on x ${res[1].toFixed(2)} (lift point at x ${liftX})`);
    check(res[1] > res[0] + 0.1, 'liftBead: the stroke\'s paint drifts toward the lift point');
  }

  // --- the wet gate: a dry-ish stroke's lift is a no-op
  {
    const wc = make({ liftBead: 1 });
    wc.waterLoad(0.3); // a textured/dry-brush deposit — mean wet under the dab stays low
    const { GW, GH } = wc._debug_grid();
    blob(wc, GW / 2, GH / 2);
    const mw = wc._debug_lb_meanWet(GW / 2, GH / 2, 14);
    const h0 = wc._debug_lb_hash();
    wc.penUp();
    const h1 = wc._debug_lb_hash();
    console.log(`  dry-ish blob (mean wet ${mw.toFixed(2)} under the stamp): lift-off ${h0 === h1 ? 'no-ops' : 'CHANGED FIELDS'}`);
    check(h0 === h1, 'liftBead: below the wet gate the lift-off is a no-op');
  }

  // --- coexistence: glaze mode and runs don't throw, and still conserve
  {
    const wc = make({ liftBead: 1, layering: 'glaze' });
    const { GW, GH } = wc._debug_grid();
    blob(wc, GW / 2, GH / 2);
    const s0 = wc._debug_lb_sums();
    wc.penUp();
    const s1 = wc._debug_lb_sums();
    wc._debug_simStep(60);
    check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-6 && Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-6,
      'liftBead: glaze mode lift-off conserves');
  }
  {
    const wc = make({ liftBead: 1, runs: true });
    wc.edgeMode('closed-gravity'); wc.gravityDirection('down'); wc.gravityStrength(0.02);
    const { GW, GH } = wc._debug_grid();
    blob(wc, GW / 2, GH / 2);
    wc.penUp();
    wc._debug_simStep(120);
    check(true, 'liftBead: runs + gravity lift-off steps without throwing');
  }
}

// ===========================================================================
// PATTERN 12 — Droplet beading (beading)
// ===========================================================================
// beading(x) pins standing water's contact line during capillary spread
// and pulls the line inward once per step (sim-core BEADING block): a
// loaded droplet gathers into a tight dome and dries compact and
// concentrated. The goldens prove beading 0 is untouched; these checks
// prove the bead itself.
// ---------------------------------------------------------------------------

const BEADING_INJECT = `${INJECT_SIMSTEP}${INJECT_GRID}
    _debug_bd_pass() { _simCore.beadWater(); },
    _debug_bd_sums() {
      let w = 0, p = 0;
      for (let i = 0; i < N; i++) { w += wet[i]; p += g[0][i] + g[1][i] + g[2][i] + d[0][i] + d[1][i] + d[2][i]; }
      return { w, p };
    },
    _debug_bd_wetArea(th) { let a = 0; for (let i = 0; i < N; i++) if (wet[i] > th) a++; return a; },
    _debug_bd_wmax() { let m = 0; for (let i = 0; i < N; i++) if (wet[i] > m) m = wet[i]; return m; },
    _debug_bd_driedWithin(cx, cy, r) {
      let s = 0; const r2 = r * r;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        const i = y * GW + x;
        s += d[0][i] + d[1][i] + d[2][i];
      }
      return s;
    },
    _debug_bd_maskRow(y0, y1) {
      for (let y = y0; y <= y1; y++) for (let x = 0; x < GW; x++) mask[y * GW + x] = 1;
      maskActive = true;
      maskRectMinX = 0; maskRectMaxX = GW - 1; maskRectMinY = y0; maskRectMaxY = y1;
    },
    _debug_bd_rowWet(y) { let s = 0; for (let x = 0; x < GW; x++) s += wet[y * GW + x]; return s; },
    _debug_bd_xsec(cx, cy, half) {
      // dried pigment profile across a band (mean over 17 columns)
      const p = [];
      for (let y = cy - half; y <= cy + half; y++) {
        let s = 0;
        for (let x = cx - 8; x <= cx + 8; x++) s += d[0][y * GW + x] + d[1][y * GW + x] + d[2][y * GW + x];
        p.push(s / 17);
      }
      return p;
    },
    _debug_bd_hash() {
      let h = 0x811c9dc5;
      const mix = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0; };
      mix(wet); mix(u); mix(v); mix(g[0]); mix(g[1]); mix(g[2]); mix(d[0]); mix(d[1]); mix(d[2]);
      return h >>> 0;
    },`;

function runBeading(libPath) {
  const Washes = loadLibWithHelpers(libPath, BEADING_INJECT);
  console.log('\n=== Droplet beading ===');
  const YELLOW = 1, ROSE = 0;
  function make(beading, extra) {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), Object.assign(
        { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1, beading }, extra)),
      { warn: false });
    wc.evaporation(4);
    wc.waterLoad(2);
    wc.paintLoad(0.6);
    wc.dry(); // the virgin sheet starts damp — start from dry paper
    return wc;
  }
  function droplet(wc) {
    const { GW, GH } = wc._debug_grid();
    for (const [ox, oy, rr, kk] of [[0, 0, 14, 1], [0, 0, 10, 0.8], [-4, -4, 7, 0.5], [4, 4, 7, 0.5]]) {
      wc.paintAt(GW / 2 + ox, GH / 2 + oy, rr, YELLOW, 0.6 * kk);
      wc.paintAt(GW / 2 + ox, GH / 2 + oy, rr, ROSE, 0.3 * kk);
    }
  }
  function dryNaturally(wc, cap = 12000) {
    let n = 0;
    while (n < cap) { wc._debug_simStep(25); n += 25; if (wc._debug_bd_wmax() === 0) return n; }
    return n;
  }

  // --- beading(0) is byte-identical to never setting it
  {
    const a = make(0), b = make(undefined);
    droplet(a); droplet(b);
    a._debug_simStep(300); b._debug_simStep(300);
    check(a._debug_bd_hash() === b._debug_bd_hash(), 'beading: 0 is untouched (≡ never set)');
  }

  // --- one beadWater pass conserves water and pigment
  {
    const wc = make(1);
    droplet(wc);
    const s0 = wc._debug_bd_sums();
    wc._debug_bd_pass();
    const s1 = wc._debug_bd_sums();
    console.log(`  one tighten pass: Δwater ${(s1.w - s0.w).toExponential(1)}, Δpigment ${(s1.p - s0.p).toExponential(1)}`);
    check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-6, 'beading: a tighten pass conserves water');
    check(Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-6, 'beading: a tighten pass conserves pigment');
  }

  // --- the droplet contracts instead of spreading, and dries gathered at
  // its centre. The centre MASS, not the single-cell peak: an earlier
  // wettest-neighbour retreat quantized flow into eight spokes whose
  // pile-ups scored a high peak — the artifact the user reported, not the
  // bead.
  {
    const res = {};
    for (const bd of [0, 1]) {
      const wc = make(bd);
      const { GW, GH } = wc._debug_grid();
      droplet(wc);
      wc._debug_simStep(100);
      const area100 = wc._debug_bd_wetArea(0.04);
      dryNaturally(wc);
      res[bd] = { area100, central: wc._debug_bd_driedWithin(GW / 2, GH / 2, 10) };
    }
    console.log(`  wet footprint after 100 steps: beading ${res[1].area100} vs off ${res[0].area100} cells; dried pigment within 10 of centre ${res[1].central.toFixed(2)} vs ${res[0].central.toFixed(2)}`);
    check(res[1].area100 < res[0].area100 * 0.9, 'beading: the droplet contracts (footprint >10% smaller by step 100)');
    check(res[1].central > res[0].central * 1.25, 'beading: the dried mark gathers at the centre (>25% more within 10 cells)');
  }

  // --- the internal line: on a band, two contact lines retreat onto the
  // midline. Pigment LEADS the water and diffuses within the pool, so
  // the fronts' meeting line dries as a soft mound, not a crisp stripe
  // (user-reported: 'dried in place instead of diffused then dried').
  {
    const res = {};
    for (const [key, bd, extra] of [['off', 0, null], ['on', 1, null], ['lag', 1, { beadingLead: 0.5 }]]) {
      const wc = make(bd, extra);
      const { GW, GH } = wc._debug_grid();
      for (let x = Math.round(GW * 0.28); x <= Math.round(GW * 0.72); x += 4) {
        wc.paintAt(x, GH / 2, 11, YELLOW, 0.7);
        wc.paintAt(x, GH / 2, 11, ROSE, 0.35);
      }
      dryNaturally(wc);
      const xs = wc._debug_bd_xsec(Math.round(GW / 2), Math.round(GH / 2), 14);
      const peak = Math.max(...xs);
      const interior = xs.filter((v) => v > 0.03);
      const mean = interior.reduce((a, b) => a + b, 0) / interior.length;
      res[key] = peak / mean;
    }
    console.log(`  band cross-section peak/mean: beading ${res.on.toFixed(2)} vs off ${res.off.toFixed(2)} vs lagging lead(0.5) ${res.lag.toFixed(2)}`);
    check(res.on < res.off * 0.85, 'beading: the meeting line of two fronts dries diffuse (peak/mean >15% under off)');
    check(res.lag > res.on, 'beading: a lagging beadingLead hardens the meeting line (the knob works)');
  }

  // --- masks are waterproof: the bead can't pull water across a mask
  {
    const wc = make(1);
    const { GH } = wc._debug_grid();
    const y0 = Math.round(GH / 2 - 20);
    wc._debug_bd_maskRow(y0 - 2, y0);
    droplet(wc);
    const above0 = wc._debug_bd_rowWet(y0 - 4);
    wc._debug_simStep(120);
    const above1 = wc._debug_bd_rowWet(y0 - 4);
    check(above1 <= above0 + 1e-6, 'beading: a mask blocks the contact line (no water pulled across)');
  }

  // --- coexistence: glaze mode and runs step without throwing, conserving
  {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1, beading: 1, layering: 'glaze' }),
      { warn: false });
    wc.evaporation(4); wc.waterLoad(2); wc.dry();
    droplet(wc);
    const s0 = wc._debug_bd_sums();
    wc._debug_bd_pass();
    const s1 = wc._debug_bd_sums();
    wc._debug_simStep(60);
    check(Math.abs(s1.w - s0.w) < 1e-6 * s0.w + 1e-6 && Math.abs(s1.p - s0.p) < 1e-6 * s0.p + 1e-6,
      'beading: glaze mode tighten conserves');
  }
  {
    const wc = Washes.compat1(
      Washes.create(makeEl('div'), { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1, beading: 1, runs: true }),
      { warn: false });
    wc.evaporation(4); wc.waterLoad(2); wc.dry();
    wc.edgeMode('closed-gravity'); wc.gravityDirection('down'); wc.gravityStrength(0.02);
    droplet(wc);
    wc._debug_simStep(120);
    check(true, 'beading: runs + gravity step without throwing');
  }
}

// ---------------------------------------------------------------------------
// CLI dispatcher
// ---------------------------------------------------------------------------

if (!libPath) {
  console.error('usage: node washes-test-harness.cjs <path-to-washes.js> [pattern] [--seed=N] [--golden=write|check]');
  console.error('patterns: anisotropy | trace | hotspots | cfl | mass-balance | equivalence | render | backend | active-rect | glaze | runs | liftbead | beading | all');
  process.exit(1);
}
if (!fs.existsSync(libPath)) {
  console.error('lib not found:', libPath);
  process.exit(1);
}

const patterns = {
  anisotropy: runAnisotropy,
  trace: runTrace,
  hotspots: runHotspots,
  cfl: runCFL,
  'mass-balance': runMassBalance,
  equivalence: runEquivalence,
  render: runRender,
  backend: runBackend,
  'active-rect': runActiveRect,
  glaze: runGlaze,
  runs: runRuns,
  liftbead: runLiftBead,
  beading: runBeading,
};

const ALL = ['anisotropy', 'trace', 'hotspots', 'cfl', 'mass-balance', 'equivalence', 'render', 'backend', 'active-rect', 'glaze', 'runs', 'liftbead', 'beading'];

function runPattern(name) {
  installMockDOM();
  const restore = seedMathRandom(SEED);
  try {
    patterns[name](libPath);
  } finally {
    restore();
  }
}

if (pattern === 'all') {
  for (const name of ALL) runPattern(name);
} else if (patterns[pattern]) {
  runPattern(pattern);
} else {
  console.error('unknown pattern:', pattern);
  console.error('available:', Object.keys(patterns).join(', '));
  process.exit(1);
}

console.log(`\n${'='.repeat(60)}`);
if (FAILURES > 0) {
  console.error(`RESULT: ${FAILURES} failure(s) in ${CHECKS} checks`);
  process.exitCode = 1;
} else {
  console.log(`RESULT: all ${CHECKS} checks passed`);
}
