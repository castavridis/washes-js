// glaze-gpu-parity.test.mjs — the GPU glaze shaders' math, proven on the CPU.
//
// There is no GPU in CI's engine job (the advisory Playwright job runs
// SwiftShader). This test is the texture-parity pattern for v2.4 glaze:
//   1. ANCHORS — the critical lines of glazeSettleFrag / glazeBrushFrag
//      must appear verbatim in src/washes-gpu-sim.js. Edit the shader math
//      and this fails until the JS transliteration below is updated too.
//   2. PARITY — the transliteration (one JS statement per GLSL statement,
//      vec3 as arrays) is compared against the REAL CPU core
//      (settleGlazeCell, transferPigmentGlaze's release, applyStamp's
//      water / lift / paper glaze blocks) on randomized cells.
// If both pass, the shaders compute what the CPU computes, modulo float32.
// Known, documented divergence: the GPU releases one step later (after
// evaporation, in the settle pass) — this test compares the operations,
// not their scheduling.
//
// Run: node tests/glaze-gpu-parity.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createSimCore } from '../src/washes-sim-core.js';

const here = path.dirname(url.fileURLToPath(import.meta.url));
const GPU_SRC = fs.readFileSync(path.join(here, '..', 'src', 'washes-gpu-sim.js'), 'utf8');

// v2.6.2 — the glaze shaders became plane-group template literals
// (makeGlazeSettleGroupFrag generates one per instance, with the
// cross-channel sums unrolled over the P groups; the arm decision moved
// to its own makeGlazeArmFrag pass; glazeBrushFrag is channel-local and
// vec4-lane). Extraction slices the source between the declarations.
function region(fromDecl, toDecl) {
  const a = GPU_SRC.indexOf(fromDecl);
  const b = GPU_SRC.indexOf(toDecl);
  assert.ok(a >= 0, `${fromDecl} present`);
  assert.ok(b > a, `${toDecl} present after ${fromDecl}`);
  return GPU_SRC.slice(a, b);
}

// ---------------------------------------------------------------- anchors
// Settle region includes the settle factory AND the arm factory (the arm
// decision is its own pass now).
const SETTLE = region('const makeGlazeSettleGroupFrag', 'const glazeBrushFrag');
const BRUSH = region('const glazeBrushFrag', 'const copyTextureFrag');
const SETTLE_ANCHORS = [
  'if (u_maskActive != 0 && texture(u_mask, uv).r > 0.1) return;',
  'if (wet == 0.0) {',
  // cross-channel sums — unrolled per plane group, zero lanes add +0.0
  'sNew = sNew + dv.r + dv.g + dv.b + dv.a',
  'sTop = sTop + tv.r + tv.g + tv.b + tv.a',
  'if (sNew >= u_minLayer && sNew >= u_shiftRatio * sTop) {',
  'base = min(base + top, vec4(u_fixedMax));',
  'top = min(d, vec4(u_fixedMax));',
  'top = min(top + d, vec4(u_fixedMax));',
  'arm = 1.0;',
  '} else if (wet >= 0.04) {',
  'if (arm > 0.5) {',
  'vec4 want = top * u_reactK;',
  'want = min(want, max(vec4(1.0) - d, vec4(0.0)));',
  // v2.5 — wet stain
  'vec4 hg = vec4(1.0) - texture(u_paper, uv).r * u_granulation;',
  'vec4 amt = min(d * u_stickK * hg, max(vec4(u_fixedMax) - top, vec4(0.0)));',
];
const BRUSH_ANCHORS = [
  'if (maskVal > 0.1) break;',
  'float liftGain = min(1.0, 0.18 * params.y / 0.55);',
  'float frac = f2 * min(strength, 1.0) * liftGain;',
  'float pk = min(u_pickup * frac, 1.0);',
  'g -= g * pk;',
  'vec4 fr = min(vec4(frac) * u_scrubK, vec4(1.0));',
  'vec4 amt = tot * fr * (tot / (tot + vec4(u_stain)));',
  'vec4 keep = amt * (1.0 - u_pickup);',
  'vec4 room = max(vec4(u_maxPigment) - g, vec4(0.0));',
  'amt = mix(amt, room / (1.0 - u_pickup), over);',
  'g += keep;',
  'vec4 fromTop = min(amt, top);',
  'base = max(base - (amt - fromTop), vec4(0.0));',
  'vec4 fr = min(vec4(0.22 * f2) * u_fixedLiftK, vec4(1.0));',
  'float keep = max(0.0, 1.0 - strength * f2);',
  // v2.5 — pigment/rainbow scrub (pickup 0)
  'float frac = f2 * min(strength, 1.0) * u_pigmentScrub * textureMul;',
  'amt = min(amt, max(vec4(u_maxPigment) - g, vec4(0.0)));',
  'g += amt;',
];
for (const a of SETTLE_ANCHORS) assert.ok(SETTLE.includes(a), `glaze settle anchor: ${a}`);
for (const a of BRUSH_ANCHORS) assert.ok(BRUSH.includes(a), `glazeBrushFrag anchor: ${a}`);
// The transliteration below models the first three lanes; the padded
// lanes carry density 0 / staining 1 / reactK, stickK, scrubK, liftK 0,
// so an exact zero stays zero through every anchored expression and the
// cross-channel sums gain only +0.0 terms.

// ---------------------------------------------------------------- transliteration
const f32 = Math.fround;
const v3 = (a) => a.map(f32);
const vmin = (a, b) => a.map((x, k) => f32(Math.min(x, Array.isArray(b) ? b[k] : b)));
const vmax = (a, b) => a.map((x, k) => f32(Math.max(x, Array.isArray(b) ? b[k] : b)));
const vadd = (a, b) => a.map((x, k) => f32(x + b[k]));
const vsub = (a, b) => a.map((x, k) => f32(x - b[k]));
const vmul = (a, b) => a.map((x, k) => f32(x * (Array.isArray(b) ? b[k] : b)));

// glazeSettleFrag main(), for one unmasked cell. `d` is the deposit AFTER
// transfer_evaporate's dry fold (d + g, unclipped in glaze mode).
function gpuSettle(cell, U) {
  let d = v3(cell.d), base = v3(cell.base), top = v3(cell.top), arm = cell.arm;
  const wet = cell.wet;
  if (wet === 0) {
    const sNew = f32(f32(d[0] + d[1]) + d[2]);
    if (sNew > 0) {
      const sTop = f32(f32(top[0] + top[1]) + top[2]);
      if (sNew >= U.minLayer && sNew >= f32(U.shiftRatio * sTop)) {
        base = vmin(vadd(base, top), U.fixedMax);
        top = vmin(d, U.fixedMax);
      } else {
        top = vmin(vadd(top, d), U.fixedMax);
      }
      d = [0, 0, 0];
    }
    arm = 1;
  } else if (wet >= 0.04) {
    if (arm > 0.5) {
      let want = vmul(top, U.reactK);
      want = vmin(want, vmax(vsub([1, 1, 1], d), 0));
      top = vsub(top, want);
      d = vadd(d, want);
      arm = 0;
    }
    // v2.5 — wet stain: d -> top, one-way, scaled by the tooth factor
    const hg = vsub([1, 1, 1], vmul(U.granulation || [0, 0, 0], cell.paperH || 0));
    const amt = vmin(vmul(vmul(d, U.stickK || [0, 0, 0]), hg),
      vmax(vsub([U.fixedMax, U.fixedMax, U.fixedMax], top), 0));
    top = vadd(top, amt);
    d = vsub(d, amt);
  }
  return { d, base, top, arm };
}

// glazeBrushFrag main(), for one unmasked cell and one stamp.
function gpuBrush(cell, st, U) {
  let g = v3(cell.g), base = v3(cell.base), top = v3(cell.top);
  const dx = cell.x - st.cx, dy = cell.y - st.cy;
  const d2 = dx * dx + dy * dy;
  if (d2 >= st.radius * st.radius) return { g, base, top };
  const falloff = f32(1 - Math.sqrt(d2) / st.radius);
  const f2 = f32(falloff * falloff);
  if (st.brushType === 0) {
    // v2.5 — pigment/rainbow scrub, pickup 0 (textureMul = 1: no mode)
    const frac = f32(f32(f2 * Math.min(st.strength, 1)) * U.pigmentScrub);
    if (frac <= 0) return { g, base, top };
    const fr = vmin(vmul([frac, frac, frac], U.scrubK), 1);
    const tot = vadd(top, base);
    let amt = vmul(vmul(tot, fr), tot.map((t) => f32(t / f32(t + U.stain))));
    amt = vmin(amt, vmax(vsub([1, 1, 1], g), 0));
    const fromTop = vmin(amt, top);
    top = vsub(top, fromTop);
    base = vmax(vsub(base, vsub(amt, fromTop)), 0);
    g = vadd(g, amt);
  } else if (st.brushType === 1) {
    const liftGain = f32(Math.min(1, (0.18 * st.wetAmount) / 0.55));
    const frac = f32(f32(f2 * Math.min(st.strength, 1)) * liftGain);
    const pk = f32(Math.min(f32(U.pickup * frac), 1));
    g = vsub(g, vmul(g, pk));
    const fr = vmin(vmul([frac, frac, frac], U.scrubK), 1);
    const tot = vadd(top, base);
    let amt = vmul(vmul(tot, fr), tot.map((t) => f32(t / f32(t + U.stain))));
    let keep = vmul(amt, f32(1 - U.pickup));
    const room = vmax(vsub([1, 1, 1], g), 0);
    for (let k = 0; k < 3; k++) {
      if (keep[k] > room[k]) { keep[k] = room[k]; amt[k] = f32(room[k] / f32(1 - U.pickup)); }
    }
    const fromTop = vmin(amt, top);
    top = vsub(top, fromTop);
    base = vmax(vsub(base, vsub(amt, fromTop)), 0);
    g = vadd(g, keep);
  } else if (st.brushType === 2) {
    const fr = vmin(vmul([f32(0.22 * f2), f32(0.22 * f2), f32(0.22 * f2)], U.fixedLiftK), 1);
    const amt = vmul(vadd(top, base), fr);
    const fromTop = vmin(amt, top);
    top = vsub(top, fromTop);
    base = vmax(vsub(base, vsub(amt, fromTop)), 0);
  } else if (st.brushType === 4) {
    const keep = f32(Math.max(0, 1 - st.strength * f2));
    top = vmul(top, keep);
    base = vmul(base, keep);
  }
  return { g, base, top };
}

// ---------------------------------------------------------------- the real CPU core
const GW = 24, GH = 24, N = GW * GH;
const F = () => new Float32Array(N);
const fields = {
  wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
  pressure: F(), paperH: F(), mask: F(),
  wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
  g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
  fb: [F(), F(), F()], ft: [F(), F(), F()], fArm: new Uint8Array(N),
};
// density 0 → transfer's g↔d exchange is a no-op, isolating the release
const PIG = [
  { K: [0.2, 0.9, 0.8], S: [0.3, 0.2, 0.2], density: 0, staining: 1.0, granulation: 0.1 },
  { K: [0.6, 0.3, 1.4], S: [0.2, 0.3, 0.5], density: 0, staining: 5.5, granulation: 0.8 },
  { K: [1.1, 0.5, 0.2], S: [0.4, 0.3, 0.2], density: 0, staining: 2.0, granulation: 0.3, liftability: 0.7 },
];
const live = {
  evaporationRate: 1, dryingPaused: true, edgeDarkeningEnabled: false, advectionMode: 'semilag',
  maskActive: false, maskRectMinX: 0, maskRectMinY: 0, maskRectMaxX: -1, maskRectMaxY: -1,
  edgeOpenLeft: false, edgeOpenRight: false, edgeOpenTop: false, edgeOpenBottom: false,
  gravityDir: 'down', gravityStrength: 0, gravityBiasX: 0, gravityBiasY: 0,
  edgeMode: 'closed', fadeEnabled: false, dVel: null, VEL_CLAMP: 1.5, PIGMENTS: PIG,
  layering: 'glaze', reactivation: 0.3, scrub: 0.6, wetStain: 0,
};
const core = createSimCore({
  bindings: () => ({ GW, GH, N, inv_s: 1, inv_s2: 1, s_scale: 1, ...fields,
    WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045, EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6,
    MASK_THRESHOLD: 0.5 }),
  live: () => live,
  markCanvasActive: () => {},
});
core.syncLive();
assert.ok(core.glazeActive(), 'core in glaze mode');
const P = core.glazeParams();
const U = {
  reactK: P.release, shiftRatio: P.shiftRatio,
  minLayer: core.GLAZE_MIN_LAYER, fixedMax: core.FIXED_MAX,
  fixedLiftK: P.liftability.map((L) => core.FIXED_LIFT * L),
  scrubK: P.liftability.map((L) => core.GLAZE_SCRUB * (core.SCRUB_FLOOR + (1 - core.SCRUB_FLOOR) * L)),
  pickup: core.GLAZE_PICKUP,
  stain: core.GLAZE_STAIN,
  pigmentScrub: P.pigmentScrubGain,
  granulation: PIG.map((p) => p.granulation),
};
assert.ok(U.pigmentScrub > 0 && Math.abs(U.pigmentScrub - core.PIGMENT_SCRUB * 0.6) < 1e-9,
  'pigmentScrubGain = PIGMENT_SCRUB x knob');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(0x61A2E);
const r3 = (s) => [rnd() * s, rnd() * s, rnd() * s];
const TOL = 2e-6;
function close(a, b, what) {
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(a[k] - b[k]) <= TOL * Math.max(1, Math.abs(b[k])),
      `${what}[${k}]: gpu ${a[k]} vs cpu ${b[k]}`);
}
const at = (arr3, i) => [arr3[0][i], arr3[1][i], arr3[2][i]];
function put(arr3, i, v) { arr3[0][i] = v[0]; arr3[1][i] = v[1]; arr3[2][i] = v[2]; }

let nSettle = 0, nShift = 0, nMerge = 0;
// ---- settle: CPU settleGlazeCell(d, g) vs GPU settle(d' = d + g) ----
for (let t = 0; t < 400; t++) {
  const i = 1 + (t % (N - 2));
  const d = r3(rnd() < 0.2 ? 0.01 : 1), g = r3(rnd() < 0.5 ? 0 : 1);
  // bands stay within [0, FIXED_MAX]: every writer keeps them there (settle
  // caps, the mixed fold hands over d <= 1.0, resampling interpolates)
  const top = r3(rnd() < 0.3 ? 0 : rnd() < 0.5 ? U.fixedMax : 0.5), base = r3(rnd() * U.fixedMax);
  put(fields.d, i, d); put(fields.g, i, g); put(fields.ft, i, top); put(fields.fb, i, base);
  fields.fArm[i] = 0;
  const dFold = [0, 1, 2].map((k) => Math.fround(fields.d[k][i] + fields.g[k][i]));
  const gpu = gpuSettle({ d: dFold, base: at(fields.fb, i), top: at(fields.ft, i), arm: 0, wet: 0 }, U);
  const sNew = dFold[0] + dFold[1] + dFold[2];
  const sTop = top.reduce((a, b) => a + Math.fround(b), 0);
  if (sNew >= U.minLayer && sNew >= U.shiftRatio * sTop) nShift++; else nMerge++;
  core.settleGlazeCell(i);
  close(gpu.top, at(fields.ft, i), 'settle top');
  close(gpu.base, at(fields.fb, i), 'settle base');
  close(gpu.d, at(fields.d, i), 'settle d');
  assert.equal(gpu.arm, fields.fArm[i], 'settle arms');
  nSettle++;
}
assert.ok(nShift > 20 && nMerge > 20, `settle exercised both branches (shift ${nShift}, merge ${nMerge})`);

// ---- release: CPU transferPigmentGlaze's re-wet release vs GPU settle pass ----
let nRelease = 0;
core.setActiveRectFull();
for (let t = 0; t < 60; t++) {
  fields.fArm.fill(0); fields.wet.fill(0);
  const i = 1 + ((t * 7) % (N - 2));
  const top = r3(rnd() < 0.5 ? U.fixedMax : 0.4), d = r3(rnd() < 0.5 ? 0 : 0.95);
  put(fields.ft, i, top); put(fields.d, i, d); put(fields.g, i, [0, 0, 0]);
  fields.fArm[i] = 1; fields.wet[i] = 0.4 + 0.5 * rnd();
  const gpu = gpuSettle({ d: at(fields.d, i), base: at(fields.fb, i), top: at(fields.ft, i),
    arm: 1, wet: Math.fround(fields.wet[i]) }, U);
  core.transferPigment(); // density 0: only the release moves pigment
  close(gpu.top, at(fields.ft, i), 'release top');
  close(gpu.d, at(fields.d, i), 'release d');
  assert.equal(fields.fArm[i], 0, 'release disarms');
  nRelease++;
}

// ---- stick (v2.5): CPU transferPigmentGlaze's wet stain vs GPU settle pass ----
// density 0 isolates release + stick; alternate armed cells so the stick
// is exercised both alone and right after a release, including the
// FIXED_MAX cap (top at the cap) and the paper-tooth factor.
let nStick = 0;
live.wetStain = 0.3;
core.syncLive();
U.stickK = core.glazeParams().stick;
assert.ok(U.stickK[1] > U.stickK[0], 'staining pigment sticks faster than liftable');
for (let t = 0; t < 60; t++) {
  fields.fArm.fill(0); fields.wet.fill(0);
  const i = 1 + ((t * 11) % (N - 2));
  const top = r3(rnd() < 0.3 ? U.fixedMax : 0.4), d = r3(rnd() < 0.3 ? 0.02 : 0.9);
  const armd = t % 2;
  const ph = rnd();
  put(fields.ft, i, top); put(fields.d, i, d); put(fields.g, i, [0, 0, 0]);
  fields.fArm[i] = armd; fields.wet[i] = 0.4 + 0.5 * rnd();
  fields.paperH[i] = ph;
  const gpu = gpuSettle({ d: at(fields.d, i), base: at(fields.fb, i), top: at(fields.ft, i),
    arm: armd, wet: Math.fround(fields.wet[i]), paperH: Math.fround(ph) }, U);
  core.transferPigment(); // density 0: release (if armed) + stick only
  close(gpu.top, at(fields.ft, i), 'stick top');
  close(gpu.d, at(fields.d, i), 'stick d');
  nStick++;
}
live.wetStain = 0;
core.syncLive();
U.stickK = [0, 0, 0];
fields.paperH.fill(0);

// ---- brush: applyStamp water / lift / paper on the bands vs glazeBrushFrag ----
let nBrush = 0;
const cases = [
  { name: 'water', mk: (cx, cy, r, s) => ({ kind: 'water', cx, cy, radius: r, strength: s,
      wetGain: 0.55 * 1.7, presGain: 0.18 * 1.7, liftGain: Math.min(1, 0.18 * 1.7) }),
    gpu: (cx, cy, r, s) => ({ brushType: 1, cx, cy, radius: r, strength: s, wetAmount: 0.55 * 1.7 }) },
  { name: 'lift', mk: (cx, cy, r, s) => ({ kind: 'lift', cx, cy, radius: r, strength: s }),
    gpu: (cx, cy, r, s) => ({ brushType: 2, cx, cy, radius: r, strength: s, wetAmount: 0 }) },
  { name: 'paper', mk: (cx, cy, r, s) => ({ kind: 'paper', cx, cy, radius: r, strength: s, wetGain: 0.35 }),
    gpu: (cx, cy, r, s) => ({ brushType: 4, cx, cy, radius: r, strength: s, wetAmount: 0.35 }) },
  // v2.5 — pigment/rainbow scrub. g and strength kept low so the g-room
  // clamp never binds: the CPU scrubs after its own deposit within the
  // stamp, the GPU scrub pass runs after the whole brush pass, so the two
  // only agree away from MAX_PIGMENT (the accepted divergence class).
  // top/base compared only — deposit formulas differ by design (as water
  // skips d).
  { name: 'pigment', gMax: 0.1, sMax: 0.4,
    mk: (cx, cy, r, s) => ({ kind: 'pigment', cx, cy, radius: r, strength: s,
      channel: 0, depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: null }),
    gpu: (cx, cy, r, s) => ({ brushType: 0, cx, cy, radius: r, strength: s, wetAmount: 0.45 }) },
  { name: 'rainbow', gMax: 0.1, sMax: 0.4,
    mk: (cx, cy, r, s) => ({ kind: 'rainbow', cx, cy, radius: r, strength: s,
      weights: [0.3, 0.5, 0.2], depositMult: 1, wetGain: 0.45, presGain: 0.18 }),
    gpu: (cx, cy, r, s) => ({ brushType: 0, cx, cy, radius: r, strength: s, wetAmount: 0.45 }) },
];
for (const c of cases) {
  for (let t = 0; t < 4; t++) {
    // fresh random bands everywhere; d = 0 so the CPU's fresh-deposit lift
    // (which the GPU brush does differently, by design) doesn't interfere
    for (let i = 0; i < N; i++) {
      put(fields.ft, i, r3(U.fixedMax)); put(fields.fb, i, r3(U.fixedMax));
      put(fields.g, i, r3(c.gMax != null ? c.gMax : rnd() < 0.5 ? 0.2 : 0.95));
      put(fields.d, i, [0, 0, 0]);
      fields.wet[i] = 0.5; fields.mask[i] = 0;
    }
    const cx = 6 + rnd() * 12, cy = 6 + rnd() * 12, r = 3 + rnd() * 5,
      s = c.sMax != null ? 0.1 + (c.sMax - 0.1) * rnd() : 0.3 + 0.7 * rnd();
    const before = [];
    for (let i = 0; i < N; i++)
      before.push({ g: at(fields.g, i), base: at(fields.fb, i), top: at(fields.ft, i),
        x: i % GW, y: (i / GW) | 0 });
    core.applyStamp(c.mk(cx, cy, r, s));
    const st = c.gpu(cx, cy, r, s);
    for (let i = 0; i < N; i++) {
      const gpu = gpuBrush(before[i], st, U);
      close(gpu.top, at(fields.ft, i), `${c.name} top`);
      close(gpu.base, at(fields.fb, i), `${c.name} base`);
      if (c.name === 'water') close(gpu.g, at(fields.g, i), `${c.name} g`);
      nBrush++;
    }
  }
}

console.log(`glaze-gpu-parity: OK — ${SETTLE_ANCHORS.length + BRUSH_ANCHORS.length} shader anchors; ` +
  `GLSL transliteration ≡ CPU core on ${nSettle} settles (${nShift} shift / ${nMerge} merge), ` +
  `${nRelease} re-wet releases, ${nStick} wet-stain sticks, ` +
  `${nBrush} brush cells (water/lift/paper/pigment/rainbow)`);
