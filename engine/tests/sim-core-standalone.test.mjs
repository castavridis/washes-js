// sim-core-standalone.test.mjs — the extraction's proof of life.
//
// Imports createSimCore directly (no washes.js, no DOM, no canvas, no shim)
// and runs the physics on a tiny synthetic grid. This is what the module
// graduation buys: the simulation core as an independently usable,
// independently testable unit.
//
// Run: node tests/sim-core-standalone.test.mjs

import assert from 'node:assert/strict';
import { createSimCore } from '../src/washes-sim-core.js';

const GW = 32, GH = 24, N = GW * GH;
const F = () => new Float32Array(N);
const fields = {
  wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
  pressure: F(), paperH: F(), mask: F(),
  wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
  g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
};
const pigment = { K: [0.5, 1.0, 1.2], S: [0.6, 0.5, 0.4], density: 0.02, staining: 1.2, granulation: 0.2 };

const core = createSimCore({
  bindings: () => ({
    GW, GH, N, inv_s: 1, inv_s2: 1, s_scale: 1, ...fields,
    WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045,
    EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6, MASK_THRESHOLD: 0.5,
  }),
  live: () => ({
    evaporationRate: 0.9988, dryingPaused: false, edgeDarkeningEnabled: true,
    advectionMode: 'semilag',
    maskActive: false, maskRectMinX: 0, maskRectMinY: 0, maskRectMaxX: -1, maskRectMaxY: -1,
    edgeOpenLeft: false, edgeOpenRight: false, edgeOpenTop: false, edgeOpenBottom: false,
    gravityDir: 'down', gravityStrength: 0, gravityBiasX: 0, gravityBiasY: 0,
    edgeMode: 'closed', fadeEnabled: false, dVel: null,
    VEL_CLAMP: 1.5, PIGMENTS: [pigment, pigment, pigment],
  }),
  markCanvasActive: () => {},
});

const sum = (a) => a.reduce((s, x) => s + x, 0);

core.generatePaper();
assert.ok(sum(fields.paperH) > 0, 'paper texture generated');

// a wet pigment drop in the middle
const cx = 16, cy = 12, i0 = cy * GW + cx;
fields.wet[i0] = 1;
fields.g[0][i0] = 0.8;
core.expandActiveRect(cx, cy, 3);
const mass0 = sum(fields.g[0]) + sum(fields.d[0]);

core.simStep();
assert.ok(fields.wet[i0 + 1] > 0, 'wet diffuses to neighbors after one step');

for (let s = 0; s < 3000; s++) core.simStep();

const totalWet = sum(fields.wet);
assert.equal(totalWet, 0, 'the drop fully dries under evaporation');
// NOTE: strict closed-edge mass conservation is asserted by the harness's
// mass-balance pattern on the real grid. On a 32×24 toy grid the interior-
// only diffusion stencil bleeds real mass into the boundary ring, so here
// we assert sanity, not conservation: mass never increases, never vanishes,
// and what survives ends up deposited.
const mass1 = sum(fields.g[0]) + sum(fields.d[0]);
assert.ok(mass1 <= mass0 + 1e-9, `pigment mass never increases (${mass0} -> ${mass1})`);
assert.ok(mass1 > 0.25 * mass0, `pigment does not vanish (${mass0} -> ${mass1})`);
const dep = sum(fields.d[0]);
assert.ok(dep / mass1 > 0.95, 'surviving pigment settled into the deposit layer');
const rb = core.rectBounds();
assert.ok(rb.maxX < rb.minX, 'active rect empties after full dry-down (shrink)');

console.log(`sim-core-standalone: OK — physics ran with no host at all ` +
  `(mass ${mass0.toFixed(3)} -> ${mass1.toFixed(3)}, deposited ${sum(fields.d[0]).toFixed(3)}, rect empty)`);

// ---------- v2.4 glaze layering, core-only ----------
// Bare bindings (no fb/ft/fArm) stay mixed even if live() asks for glaze —
// the run above already proved that path; here the flag is simply ignored.
{
  const liveBase = core.glazeActive();
  assert.equal(liveBase, false, 'bare bindings: glaze inactive');
}
{
  const gf = {
    wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
    pressure: F(), paperH: F(), mask: F(),
    wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
    g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
    fb: [F(), F(), F()], ft: [F(), F(), F()], fArm: new Uint8Array(N),
  };
  const live = {
    evaporationRate: 0.99, dryingPaused: false, edgeDarkeningEnabled: true,
    advectionMode: 'semilag',
    maskActive: false, maskRectMinX: 0, maskRectMinY: 0, maskRectMaxX: -1, maskRectMaxY: -1,
    edgeOpenLeft: false, edgeOpenRight: false, edgeOpenTop: false, edgeOpenBottom: false,
    gravityDir: 'down', gravityStrength: 0, gravityBiasX: 0, gravityBiasY: 0,
    edgeMode: 'closed', fadeEnabled: false, dVel: null,
    VEL_CLAMP: 1.5, PIGMENTS: [pigment, pigment, pigment],
    layering: 'glaze', reactivation: 0.05,
  };
  const gcore = createSimCore({
    bindings: () => ({
      GW, GH, N, inv_s: 1, inv_s2: 1, s_scale: 1, ...gf,
      WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045,
      EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6, MASK_THRESHOLD: 0.5,
    }),
    live: () => live,
    markCanvasActive: () => {},
  });
  gcore.generatePaper();
  const all = (k) => sum(gf.g[k]) + sum(gf.d[k]) + sum(gf.fb[k]) + sum(gf.ft[k]);

  // A wash: wet + suspended pigment over a patch; let it dry naturally.
  for (let y = 8; y <= 15; y++) for (let x = 10; x <= 21; x++) {
    const i = y * GW + x;
    gf.wet[i] = 0.8; gf.g[0][i] = 0.6;
  }
  gcore.expandActiveRect(16, 12, 8);
  for (let s = 0; s < 2000; s++) gcore.simStep();
  assert.equal(sum(gf.wet), 0, 'glaze: the wash dries');
  assert.ok(gcore.glazeActive(), 'glaze: active with the band bindings');
  assert.equal(sum(gf.d[0]) + sum(gf.g[0]), 0, 'glaze: a dried sheet holds no fresh pigment');
  const fixed1 = sum(gf.ft[0]) + sum(gf.fb[0]);
  assert.ok(fixed1 > 0, 'glaze: the wash settled into the dried bands');

  // Settle is mass-conserving: wet a patch to just under the dry threshold
  // with fresh pigment and evaporate once on a still field.
  const i1 = 12 * GW + 16;
  gf.d[0][i1] = 0.9; gf.g[0][i1] = 0.8; gf.wet[i1] = 0.02;
  const before = all(0);
  // the 1.7 wash shifts the old top into the base; both bands cap at 1.0
  // (as mixed mode's fold does), so the clipped amount is exactly known
  const clipped = 0.7 + Math.max(0, gf.fb[0][i1] + gf.ft[0][i1] - 1);
  gcore.evaporate();
  assert.ok(Math.abs(all(0) - (before - clipped)) < 1e-5, 'glaze: settling caps each band at 1.0 per pigment');
  assert.equal(gf.ft[0][i1], gcore.FIXED_MAX, 'glaze: the settled band holds FIXED_MAX');
  assert.equal(gcore.FIXED_MAX, 1, 'glaze: FIXED_MAX is 1.0');
  assert.equal(gf.fArm[i1], 1, 'glaze: settling arms the re-wet release');

  // Re-wet release: once, r = reactivation · min(1, 1/staining) of the top band.
  const top0 = gf.ft[0][i1];
  gf.wet[i1] = 0.6;
  gcore.expandActiveRect(16, 12, 2);
  gcore.transferPigment();
  const r = 0.05 * Math.min(1, 1 / pigment.staining);
  assert.ok(Math.abs(gf.ft[0][i1] - top0 * (1 - r)) < 1e-6, 'glaze: re-wet releases r·top once');
  assert.equal(gf.fArm[i1], 0, 'glaze: release disarms');
  const top1 = gf.ft[0][i1];
  gcore.transferPigment();
  assert.equal(gf.ft[0][i1], top1, 'glaze: no second release while still wet');
  // (the two assertions above also prove a live snapshot WITHOUT
  // scrub/wetStain keeps v2.4 behavior bit-identical: stick off)

  // v2.5 — wet stain: one wet transfer step moves exactly d·W·hg into the
  // top band, where W = wetStain·STICK_RATE·(floor + (1−floor)·(1−L)).
  // Start the exchange at equilibrium (up == down) so the stick is the
  // only thing that changes d.
  const i2 = 12 * GW + 18;
  const L2 = Math.min(1, 1 / pigment.staining);
  const h2 = gf.paperH[i2];
  const hg2 = 1 - h2 * pigment.granulation;
  const hu2 = 1 + (h2 - 1) * pigment.granulation;
  live.wetStain = 0.4;
  const W = 0.4 * gcore.STICK_RATE *
    (gcore.STICK_FLOOR + (1 - gcore.STICK_FLOOR) * (1 - L2));
  const d0v = 0.5;
  gf.wet[i2] = 0.5; gf.fArm[i2] = 0;
  gf.d[0][i2] = d0v;
  gf.g[0][i2] = (d0v * hu2) / (pigment.staining * hg2); // exchange equilibrium
  const ftB = gf.ft[0][i2];
  gcore.transferPigment();
  const expectStick = d0v * W * hg2;
  assert.ok(expectStick > 0, 'stick: a wet cell with deposit sticks');
  assert.ok(Math.abs(gf.ft[0][i2] - (ftB + expectStick)) < 1e-6, 'stick: ft += d·W·hg');
  assert.ok(Math.abs(gf.d[0][i2] - (d0v - expectStick)) < 1e-6, 'stick: d -= the same (mass-conserving)');
  const ft1b = gf.ft[0][i2], d1b = gf.d[0][i2];
  gcore.transferPigment();
  assert.ok(gf.ft[0][i2] > ft1b && gf.d[0][i2] < d1b, 'stick: compounds while the cell stays wet');
  gf.ft[0][i2] = gcore.FIXED_MAX;
  gcore.transferPigment();
  assert.equal(gf.ft[0][i2], gcore.FIXED_MAX, 'stick: a full top band takes no more (the rest stays in d)');
  live.wetStain = 0;

  // v2.5 — scrub-to-lift: a pigment stamp works the dried bands back into
  // the wash with pickup 0 (everything loosened joins g; mass on the
  // sheet is conserved). The exact per-cell math is covered by
  // glaze-gpu-parity; this is the behavioral contract.
  live.scrub = 0.6;
  const cx3 = 16, cy3 = 12, i3 = cy3 * GW + cx3;
  const mkStamp = () => ({ kind: 'pigment', cx: cx3, cy: cy3, radius: 2, strength: 0.7,
    channel: 0, depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: null });
  gf.ft[0][i3] = 0.8; gf.fb[0][i3] = 0.2; gf.g[0][i3] = 0; gf.d[0][i3] = 0;
  const bandsB = gf.ft[0][i3] + gf.fb[0][i3];
  gcore.applyStamp(mkStamp());
  const loosened = bandsB - (gf.ft[0][i3] + gf.fb[0][i3]);
  assert.ok(loosened > 0, 'scrub: a pigment stamp loosens the dried bands');
  assert.ok(Math.abs(gf.g[0][i3] - (0.7 + loosened)) < 1e-6,
    'scrub pickup 0: deposit + ALL loosened pigment joins the wash');
  // A saturated wash has no room to suspend into (the g cap binds), so a
  // second pass on the full wash leaves the bands alone…
  const bands1 = gf.ft[0][i3] + gf.fb[0][i3];
  gcore.applyStamp(mkStamp());
  assert.equal(gf.ft[0][i3] + gf.fb[0][i3], bands1,
    'scrub: a saturated wash cannot take up more');
  // …but once the wash thins (pigment moved/settled), passes keep lifting.
  gf.g[0][i3] = 0;
  gcore.applyStamp(mkStamp());
  assert.ok(gf.ft[0][i3] + gf.fb[0][i3] < bands1, 'scrub: repeated passes keep lifting');
  live.scrub = 0;
  const bands2 = gf.ft[0][i3] + gf.fb[0][i3];
  gcore.applyStamp(mkStamp());
  assert.equal(gf.ft[0][i3] + gf.fb[0][i3], bands2, 'scrub 0: bands inert (the v2.4 behavior)');

  console.log(`sim-core-standalone: glaze OK — settled ${fixed1.toFixed(3)} into the bands, ` +
    `release r=${r.toFixed(4)} once, bands capped at 1.0, ` +
    `stick W=${W.toExponential(2)}/step, scrub loosened ${loosened.toFixed(4)}/stamp`);
}
