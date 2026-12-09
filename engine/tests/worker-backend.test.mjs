// worker-backend.test.mjs — the worker backend's parity oracle.
//
// Runs the SAME simulation twice: once on an in-process createSimCore, once
// inside a real node:worker_threads worker via the worker backend — and
// asserts the resulting state is BIT-EXACT. This is only possible because
// the extracted core is fully deterministic (zero Math.random on any path,
// paper generation included — it's hash-noise).
//
// Run: node tests/worker-backend.test.mjs

import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createSimCore } from '../src/washes-sim-core.js';
import { allocState, packState } from '../src/washes-state-codec.js';
import { createWorkerBackend, wrapWorkerPort } from '../src/washes-worker-backend.js';

const GW = 96, GH = 72, N = GW * GH;
const STEPS = 120;

const BINDINGS = {
  inv_s: 1, inv_s2: 1, s_scale: 1,
  WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045,
  EDGE_KERNEL: 3, EDGE_KERNEL_LARGE: 10, MASK_THRESHOLD: 0.5,
};
const pigment = { K: [0.5, 1.0, 1.2], S: [0.6, 0.5, 0.4], density: 0.02, staining: 1.2, granulation: 0.2 };
const LIVE = {
  evaporationRate: 0.9988, dryingPaused: false, edgeDarkeningEnabled: true,
  advectionMode: 'semilag',
  maskActive: false, maskRectMinX: 0, maskRectMinY: 0, maskRectMaxX: -1, maskRectMaxY: -1,
  edgeOpenLeft: false, edgeOpenRight: false, edgeOpenTop: false, edgeOpenBottom: false,
  gravityDir: 'down', gravityStrength: 0.03, gravityBiasX: 0, gravityBiasY: 0.02,
  edgeMode: 'closed-gravity', fadeEnabled: false, dVel: null,
  VEL_CLAMP: 1.5, PIGMENTS: [pigment, pigment, pigment],
};
// the worker must start from a PRISTINE live snapshot: the local run's mask
// stamp mutates LIVE via the commit hook, and the worker's own mask stamp
// performs the same mutation on its own copy
const LIVE_INITIAL = structuredClone(LIVE);

// ---- local reference run ----
const F = () => new Float32Array(N);
const fields = {
  wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
  pressure: F(), paperH: F(), mask: F(),
  wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
  g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
};
const local = createSimCore({
  bindings: () => ({ GW, GH, N, ...BINDINGS, ...fields }),
  live: () => LIVE,
  markCanvasActive: () => {},
  commitMaskStamp: (rMinX, rMaxX, rMinY, rMaxY) => {
    LIVE.maskActive = true;
    if (rMinX < LIVE.maskRectMinX) LIVE.maskRectMinX = rMinX;
    if (rMaxX > LIVE.maskRectMaxX) LIVE.maskRectMaxX = rMaxX;
    if (rMinY < LIVE.maskRectMinY) LIVE.maskRectMinY = rMinY;
    if (rMaxY > LIVE.maskRectMaxY) LIVE.maskRectMaxY = rMaxY;
  },
});
local.generatePaper();
// a wet, moving pigment blob — exercises diffusion, advection, gravity,
// edge darkening, transfer, evaporation
for (let dy = -3; dy <= 3; dy++) {
  for (let dx = -3; dx <= 3; dx++) {
    const i = (36 + dy) * GW + (48 + dx);
    fields.wet[i] = 0.9;
    fields.g[0][i] = 0.5;
    fields.g[2][i] = 0.2;
    fields.u[i] = 0.4;
    fields.pressure[i] = 2.0;
  }
}
// snapshot the shared starting state BEFORE stepping
const start = packState(fields, allocState(N));

// v1.20 — the run now PAINTS midway on both sides: resolved stamps of every
// worker-routable kind (pigment, rainbow-with-carried-weights, water, mask),
// applied through core.applyStamp locally and via backend.stampBrush remotely.
// v1.21 — a deterministic noise field for the texture-stamp leg (mulberry32,
// same generator the harness seeds with)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const crayonField = new Float32Array(N);
{
  const rnd = mulberry32(0xC0FFEE);
  for (let i = 0; i < N; i++) crayonField[i] = rnd();
}
const CRAYON_TEXTURE = {
  baseThresh: 0.45, bandHalf: 0.10, anisoK: 1.2, paperWeight: 0.55,
  bristleK: 0.15, motionX: 0.8, motionY: 0.6,
};

const STAMPS = [
  { kind: 'pigment', cx: 30, cy: 20, radius: 6, strength: 0.8, channel: 1,
    depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: null },
  // textured crayon stamp: local carries the field ref; the worker gets the
  // field via uploadBrushField and references it by mode
  { kind: 'pigment', cx: 52, cy: 28, radius: 8, strength: 0.9, channel: 0,
    depositMult: 1, wetGain: 0.45 * 0.7, presGain: 0.18 * 0.7,
    texture: { ...CRAYON_TEXTURE, field: crayonField } },
  { kind: 'rainbow', cx: 60, cy: 50, radius: 7, strength: 0.7,
    weights: [0.5, 0.3, 0.2], depositMult: 1, wetGain: 0.45, presGain: 0.18 },
  { kind: 'water', cx: 48, cy: 36, radius: 8, strength: 0.6,
    wetGain: 0.55, presGain: 0.18, liftGain: 0.18 },
  { kind: 'mask', cx: 75, cy: 30, radius: 5, strength: 0.9 },
];

// mirror the upload policy on the local side so both runs begin identically
local.setActiveRectFull();
for (let s = 0; s < STEPS; s++) local.simStep();
for (const s of STAMPS) { local.expandActiveRect(s.cx, s.cy, s.radius); local.applyStamp(s); }
for (let s = 0; s < STEPS; s++) local.simStep();
const localEnd = packState(fields, allocState(N));

// ---- worker run ----
const worker = new Worker(new URL('../src/washes-sim-worker.js', import.meta.url));
const backend = createWorkerBackend(wrapWorkerPort(worker), {
  GW, GH, bindings: BINDINGS, live: LIVE_INITIAL,
});
await backend.ready;
await backend.uploadState(start);
await backend.uploadBrushField('crayon', crayonField);
await backend.stepN(STEPS);
// wire form: texture stamps reference the uploaded mode, no field array
backend.stampBrush(STAMPS.map((s) => s.texture
  ? { ...s, texture: { ...s.texture, field: null, mode: 'crayon' } }
  : s));
await backend.stepN(STEPS);
const workerEnd = allocState(N);
await backend.downloadState(workerEnd);

// ---- bit-exact comparison ----
let worstPlane = null;
for (const plane of ['fluid', 'pigment', 'deposit', 'paper']) {
  const A = Buffer.from(localEnd[plane].buffer);
  const B = Buffer.from(workerEnd[plane].buffer);
  if (Buffer.compare(A, B) !== 0) {
    let i = 0;
    while (i < localEnd[plane].length && localEnd[plane][i] === workerEnd[plane][i]) i++;
    worstPlane = `${plane}[${i}]: local ${localEnd[plane][i]} vs worker ${workerEnd[plane][i]}`;
    break;
  }
}
assert.equal(worstPlane, null, `worker state diverged at ${worstPlane}`);

// the run did real physics (didn't compare two empty grids)
const sum = (a) => a.reduce((s, x) => s + x, 0);
assert.ok(sum(workerEnd.deposit) > 0.5, 'pigment deposited during the run');
assert.ok(sum(workerEnd.fluid) !== 0, 'fluid state evolved');

// contract edges — raw (unresolved) stamps and texture stamps fail loud
assert.throws(() => backend.stampBrush([{ cx: 1, cy: 1, radius: 2, brushType: 0 }]),
  /RESOLVED/, 'raw scaffold stamps fail loud with guidance');
assert.throws(() => backend.stampBrush([{ kind: 'pigment', cx: 1, cy: 1, radius: 2, strength: 1, channel: 0, depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: { field: null, mode: 'salt' } }]),
  /no uploaded brush field/, 'texture stamps require their mode uploaded first');
assert.throws(() => backend.stampBrush([{ kind: 'pigment', cx: 1, cy: 1, radius: 2, strength: 1, channel: 0, depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: { field: crayonField, mode: 'crayon' } }]),
  /must not carry the field/, 'texture stamps must not ship the array per dab');
backend.destroy();
await new Promise((res) => worker.on('exit', res));

console.log(`worker-backend: OK — ${STEPS} steps on a ${GW}×${GH} grid are BIT-EXACT ` +
  `between the in-process core and the worker-hosted core ` +
  `(deposited ${sum(workerEnd.deposit).toFixed(3)})`);

// ---- v2.4 glaze layering: same parity, with the dried bands ----
// A wash dries (settles into the bands), is re-wetted by a water stamp and
// glazed by a pigment stamp (re-wet release + scrub + band shift), then
// dries again. The worker starts MIXED and is switched to glaze through a
// step's live update — the only live channel the backend has — so this
// also proves the worker allocates its bands lazily.
{
  const LIVE_G = { ...structuredClone(LIVE_INITIAL), evaporationRate: 0.97,
    gravityStrength: 0, gravityBiasY: 0, edgeMode: 'closed',
    layering: 'glaze', reactivation: 0.05 };
  const gf = {
    wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
    pressure: F(), paperH: F(), mask: F(),
    wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
    g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
    fb: [F(), F(), F()], ft: [F(), F(), F()], fArm: new Uint8Array(N),
  };
  const gl = createSimCore({
    bindings: () => ({ GW, GH, N, ...BINDINGS, ...gf }),
    live: () => LIVE_G,
    markCanvasActive: () => {},
  });
  gl.generatePaper();
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -10; dx <= 10; dx++) {
      const i = (36 + dy) * GW + (48 + dx);
      gf.wet[i] = 0.8;
      gf.g[1][i] = 0.5;
    }
  }
  const gStart = packState(gf, allocState(N, { glaze: true }));
  const GSTAMPS = [
    { kind: 'water', cx: 44, cy: 36, radius: 9, strength: 0.7,
      wetGain: 0.55, presGain: 0.18, liftGain: 0.18 },
    { kind: 'pigment', cx: 52, cy: 36, radius: 9, strength: 0.9, channel: 2,
      depositMult: 1, wetGain: 0.45, presGain: 0.18, texture: null },
  ];
  gl.setActiveRectFull();
  for (let s = 0; s < 400; s++) gl.simStep();
  for (const st of GSTAMPS) { gl.expandActiveRect(st.cx, st.cy, st.radius); gl.applyStamp(st); }
  for (let s = 0; s < 400; s++) gl.simStep();
  const gLocalEnd = packState(gf, allocState(N, { glaze: true }));

  const w2 = new Worker(new URL('../src/washes-sim-worker.js', import.meta.url));
  const b2 = createWorkerBackend(wrapWorkerPort(w2), {
    GW, GH, bindings: BINDINGS, live: { ...structuredClone(LIVE_INITIAL), evaporationRate: 0.97,
      gravityStrength: 0, gravityBiasY: 0, edgeMode: 'closed' },
  });
  await b2.ready;
  await b2.stepN(0, undefined, { layering: 'glaze', reactivation: 0.05 }); // mixed → glaze
  await b2.uploadState(gStart);
  await b2.stepN(400);
  b2.stampBrush(GSTAMPS);
  await b2.stepN(400);
  const gWorkerEnd = allocState(N, { glaze: true });
  await b2.downloadState(gWorkerEnd);
  b2.destroy();
  await new Promise((res) => w2.on('exit', res));

  let diverged = null;
  for (const plane of ['fluid', 'pigment', 'deposit', 'paper', 'fixedBase', 'fixedTop']) {
    if (Buffer.compare(Buffer.from(gLocalEnd[plane].buffer), Buffer.from(gWorkerEnd[plane].buffer)) !== 0) {
      let i = 0;
      while (gLocalEnd[plane][i] === gWorkerEnd[plane][i]) i++;
      diverged = `${plane}[${i}]: local ${gLocalEnd[plane][i]} vs worker ${gWorkerEnd[plane][i]}`;
      break;
    }
  }
  assert.equal(diverged, null, `glaze worker state diverged at ${diverged}`);
  const base = sum(gWorkerEnd.fixedBase), top = sum(gWorkerEnd.fixedTop);
  assert.ok(base > 1 && top > 1, `both dried bands populated (base ${base.toFixed(2)}, top ${top.toFixed(2)})`);
  console.log(`worker-backend: glaze OK — dried bands BIT-EXACT through the worker ` +
    `(base ${base.toFixed(2)}, top+flags ${top.toFixed(2)})`);
}

// ---- v2.4 runs: free water flows downhill — same core, same bits ----
{
  const LIVE_R = { ...structuredClone(LIVE_INITIAL), evaporationRate: 0.995,
    edgeMode: 'closed-gravity', gravityDir: 'down', gravityStrength: 0.02,
    gravityBiasX: 0, gravityBiasY: 0.03, runs: true };
  const rf = {
    wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
    pressure: F(), paperH: F(), mask: F(),
    wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
    g: [F(), F(), F()], d: [F(), F(), F()], g_tmp: [F(), F(), F()],
  };
  const rl = createSimCore({
    bindings: () => ({ GW, GH, N, ...BINDINGS, ...rf }),
    live: () => LIVE_R,
    markCanvasActive: () => {},
  });
  rl.generatePaper();
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -30; dx <= 30; dx++) {
      const i = (24 + dy) * GW + (48 + dx);
      rf.wet[i] = 1.0; rf.g[0][i] = 0.6;
    }
  const rStart = packState(rf, allocState(N));
  rl.setActiveRectFull();
  for (let s = 0; s < 200; s++) rl.simStep();
  const rLocalEnd = packState(rf, allocState(N));
  assert.ok(rl.runsMoved() >= 0, 'runs pass ran locally');

  const w3 = new Worker(new URL('../src/washes-sim-worker.js', import.meta.url));
  const b3 = createWorkerBackend(wrapWorkerPort(w3), {
    GW, GH, bindings: BINDINGS, live: { ...structuredClone(LIVE_INITIAL), evaporationRate: 0.995,
      edgeMode: 'closed-gravity', gravityDir: 'down', gravityStrength: 0.02,
      gravityBiasX: 0, gravityBiasY: 0.03 },
  });
  await b3.ready;
  await b3.stepN(0, undefined, { runs: true });
  await b3.uploadState(rStart);
  await b3.stepN(200);
  const rWorkerEnd = allocState(N);
  await b3.downloadState(rWorkerEnd);
  b3.destroy();
  await new Promise((res) => w3.on('exit', res));
  for (const plane of ['fluid', 'pigment', 'deposit', 'paper'])
    assert.equal(Buffer.compare(Buffer.from(rLocalEnd[plane].buffer), Buffer.from(rWorkerEnd[plane].buffer)), 0,
      `runs: ${plane} BIT-EXACT through the worker`);
  // and the water really ran: wet below the stroke
  let below = 0;
  for (let y = 30; y < GH; y++) for (let x = 0; x < GW; x++) below += rLocalEnd.fluid[(y * GW + x) * 4 + 3] + rLocalEnd.deposit[(y * GW + x) * 4];
  assert.ok(below > 0.5, `runs carried water/paint below the stroke (${below.toFixed(2)})`);
  console.log(`worker-backend: runs OK — 200 steps of dripping BIT-EXACT through the worker (below ${below.toFixed(2)})`);
}
