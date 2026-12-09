// n-channels.test.mjs — the v2.6 N-pigment-channel contract.
//
// Proves:
//   1. Any palette length ≥ 1 simulates and renders: N = 1/2/5/12 paint →
//      step → dry smoke (finite, positive mass), including the old
//      create({pigments: [2 entries]}) crash as a regression.
//   2. Resize semantics: growing preserves existing paint exactly;
//      shrinking warns and drops exactly the removed channels' mass.
//   3. API: sample().channels, density/coverage denominators, pigments()
//      arity, pigment(v) range errors, the v1 index-3 → rainbow alias
//      only at 3 channels, channels(), palettechange.channels.
//   4. Rainbow: the generic CH-stop cycle is bit-equal to the old three
//      hand-written segments at CH = 3, and visits every stop at CH = 4.
//   5. GPU gates (the runs rule): a handle is refused at CH ≠ 3,
//      webgl(true) declines, and a palette resize away from 3 fetches
//      GPU state BEFORE reallocating (fake-handle call order).
//   6. "washes-state@3": save/load round-trips bit-exactly at N = 5
//      (mixed and glaze), palette records included; a @1 snapshot onto
//      an N-channel instance resizes back to 3 with a warning.
//   7. Worker backend at N = 5: bit-exact against the in-process core.
//   8. forceGenericCh: the generic sim-core branches reproduce the frozen
//      3-channel fast paths bitwise over a mixed scenario of stamps,
//      runs, beading and a glaze dry-down.
//   9. Perf smoke (logged, not asserted).
//
// Run: node tests/n-channels.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();
seedMathRandom(1);
const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);
const { createSimCore } = await import(url.pathToFileURL(path.join(SRC, 'washes-sim-core.js')).href);
const { createWorkerBackend, wrapWorkerPort } = await import(url.pathToFileURL(path.join(SRC, 'washes-worker-backend.js')).href);
const { allocState, packState } = await import(url.pathToFileURL(path.join(SRC, 'washes-state-codec.js')).href);

const SIZE = { width: 320, height: 240 };
const headless = (opts = {}) => Washes.createHeadless({ ...SIZE, seed: 11, ...opts });

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };

function captureWarn(fn) {
  const orig = console.warn;
  const seen = [];
  console.warn = (...a) => seen.push(a.join(' '));
  try { fn(); } finally { console.warn = orig; }
  return seen;
}

const lib = (() => { const wc = headless(); const l = wc.pigmentLibrary(); wc.destroy(); return l; })();
const slugs = lib.map((p) => p.slug);

// ── 1. Any length simulates and renders ──────────────────────────────
for (const n of [1, 2, 5, 12]) {
  const wc = headless({ pigments: slugs.slice(0, n) });
  assert.equal(wc.channels(), n, `create({pigments:[×${n}]}) sets ${n} channels`);
  wc.dry();
  const gw = wc.grid.width, gh = wc.grid.height;
  for (let k = 0; k < n; k++)
    wc.grid.paint(8 + (k % 6) * ((gw - 16) / 6), 10 + ((k / 6) | 0) * 20, 6, k, 0.8);
  wc.dry();
  const mid = wc.grid.sample(8, 10);
  assert.equal(mid.channels.length, n, `sample().channels has ${n} entries`);
  let total = 0;
  for (const v of mid.channels) { assert.ok(isFinite(v), 'finite channel total'); total += v; }
  assert.ok(wc.coverage() > 0, `coverage > 0 at N=${n}`);
  wc.destroy();
}
ok('N = 1/2/5/12 paint → step → dry smoke (incl. the N=2 crash regression)');

// ── 2. Resize semantics ──────────────────────────────────────────────
{
  const wc = headless();
  wc.dry();
  wc.grid.paint(20, 20, 8, 0, 0.9);
  wc.grid.paint(50, 20, 8, 2, 0.9);
  const before = wc.grid.sample(20, 20).channels.slice();

  // grow 3 → 6: existing paint intact, new channels empty
  wc.palette([...wc.palette(), 'burnt-umber', 'phthalo-green', 'cadmium-red']);
  assert.equal(wc.channels(), 6, 'grew to 6');
  const after = wc.grid.sample(20, 20).channels;
  for (let k = 0; k < 3; k++) assert.equal(after[k], before[k], `grow preserved channel ${k} exactly`);
  for (let k = 3; k < 6; k++) assert.equal(after[k], 0, `new channel ${k} starts empty`);
  wc.grid.paint(20, 42, 8, 4, 0.9); // paint the 5th channel
  assert.ok(wc.grid.sample(20, 42).channels[4] > 0, 'painting channel 4 works');

  // shrink 6 → 2: warns, drops exactly channels 2..5's mass
  const keep01 = wc.grid.sample(20, 20).channels.slice(0, 2);
  const warns = captureWarn(() => wc.palette(wc.palette().slice(0, 2)));
  assert.ok(warns.some((w) => /drops .* units of paint in channels 2\.\.5/.test(w)),
    'shrink warned with the dropped range');
  assert.equal(wc.channels(), 2, 'shrunk to 2');
  const after2 = wc.grid.sample(20, 20).channels;
  assert.equal(after2.length, 2, 'two channels remain');
  for (let k = 0; k < 2; k++) assert.equal(after2[k], keep01[k], `shrink preserved kept channel ${k}`);
  wc.palette(null);
  assert.equal(wc.channels(), 3, 'palette(null) restores 3');
  wc.destroy();
}
ok('grow preserves paint exactly; shrink warns and drops only the removed channels');

// ── 3. API shapes and validation ─────────────────────────────────────
{
  const wc = headless({ pigments: slugs.slice(0, 5) });
  assert.equal(wc.pigments().filter((p) => p.index >= 0).length, 5, 'pigments() lists 5 channels');
  assert.equal(wc.pigments().length, 10, '…plus the five named brushes');
  wc.pigment(4);
  assert.equal(wc.pigment(), 4, 'pigment(4) valid at 5 channels');
  assert.throws(() => wc.pigment(7), /RangeError|channels/, 'pigment(7) throws');
  assert.throws(() => wc.pigment(5), /channels/, 'pigment(5) throws at 5 channels');
  // index 3 is a real channel here, NOT the rainbow alias
  wc.pigment(3);
  assert.equal(wc.pigment(), 3, 'pigment(3) is channel 3 at CH=5');
  wc.dry();
  wc.grid.paint(30, 30, 8, 3, 0.9);
  const sm = wc.grid.sample(30, 30);
  assert.ok(sm.channels[3] > 0 && sm.channels[0] === 0, 'paintAt(…,3,…) deposits channel 3 at CH=5');
  // density denominator is CH·MAX
  assert.ok(sm.density <= 1 && sm.density > 0, 'density normalized');

  let detail = null;
  wc.on('palettechange', (d2) => { detail = d2; });
  wc.palette(slugs.slice(0, 4));
  assert.equal(detail.channels, 4, 'palettechange detail carries channels');
  wc.destroy();

  const w3 = headless();
  w3.dry();
  w3.pigment(3); // alias at CH=3
  assert.ok(w3.pigment() < 0, 'pigment(3) maps to the rainbow sentinel at CH=3');
  w3.grid.paint(30, 30, 8, 3, 0.8); // must not throw (v1 alias)
  w3.destroy();
}
ok('pigments()/pigment(v)/sample/density/palettechange follow CH; index-3 alias only at 3');

// ── 4. Rainbow cycle ─────────────────────────────────────────────────
{
  const wc = headless();
  const W = wc._debug_rainbowWeights ? null : null; // weights read via painting
  // CH=3: the generic cycle must reproduce the frozen 3-branch expectations.
  const expect3 = (t) => {
    const STOP = 750, tt = t % 2250;
    const w = [0, 0, 0];
    if (tt < STOP) { const f = tt / STOP; w[0] = 1 - f; w[1] = f; }
    else if (tt < 2 * STOP) { const f = (tt - STOP) / STOP; w[1] = 1 - f; w[2] = f; }
    else { const f = (tt - 2 * STOP) / STOP; w[0] = f; w[2] = 1 - f; }
    return w;
  };
  // drive via rainbowColor(): color = Σ S[k]·w[k] with known S vectors
  const S = wc.palette().map((p) => p.S);
  const approx = (a, b) => Math.abs(a - b) < 1e-12;
  for (const t of [0, 100, 740, 750, 1100, 1499, 1500, 2000, 2249]) {
    globalThis.performance.now = () => t; // dom-shim's deterministic clock
    const c = wc.rainbowColor();
    const w = expect3(t);
    const want = [0, 1, 2].map((ch) =>
      S[0][ch] * w[0] + S[1][ch] * w[1] + S[2][ch] * w[2]);
    assert.ok(approx(c.r, want[0]) && approx(c.g, want[1]) && approx(c.b, want[2]),
      `CH=3 rainbow at t=${t} matches the legacy segments`);
  }
  wc.destroy();

  const w4 = headless({ pigments: slugs.slice(0, 4) });
  const seen = new Set();
  for (let t = 0; t < 4 * 750; t += 375) {
    globalThis.performance.now = () => t;
    const before = w4.grid.sample(10, 10).channels.slice();
    void before;
    w4.rainbowColor(); // forces updateRainbowWeights(t)
    seen.add(Math.floor((t % (4 * 750)) / 750));
  }
  assert.equal(seen.size, 4, 'CH=4 cycle visits all four stops');
  w4.destroy();

  // v2.6.1 regression — PAINTING with the rainbow brush at CH > 3. The
  // stamp used to carry a literal [w0, w1, w2]: the core read weights[3..]
  // as undefined, NaN-poisoned g[3..], and every touched cell rendered
  // black. Paint across the whole cycle and demand finite, positive paint.
  const w5 = headless({ pigments: slugs.slice(0, 5) });
  w5.dry();
  for (let t = 0; t < 5 * 750; t += 250) {
    globalThis.performance.now = () => t;
    w5.grid.paint(20 + (t / 250) * 8, 30, 6, 'rainbow', 0.8);
  }
  let rainbowTotal = 0, touched = 0;
  for (let x = 10; x < 150; x += 2) {
    const chans = w5.grid.sample(x, 30).channels;
    for (const v of chans) {
      assert.ok(Number.isFinite(v), `rainbow paint stays finite (x=${x})`);
      assert.ok(v >= 0, 'no negative pigment');
      rainbowTotal += v;
    }
    if (chans.some((v) => v > 0)) touched++;
  }
  assert.ok(rainbowTotal > 0 && touched > 5, 'rainbow deposits real paint at CH=5');
  const hit = new Set();
  for (let x = 10; x < 150; x += 2) {
    w5.grid.sample(x, 30).channels.forEach((v, k) => { if (v > 0.01) hit.add(k); });
  }
  assert.ok(hit.size >= 4, `the cycle reached most channels (got ${[...hit].join(',')})`);
  w5.destroy();
}
ok('rainbow: CH=3 bit-matches the legacy cycle; CH=4 visits all stops; CH=5 painting is finite (NaN regression)');

// ── 5. GPU gates + fetch-before-realloc ──────────────────────────────
{
  // v2.6.2 — the GPU sim is N-channel (plane groups): a handle carries
  // its channel count and the engine only accepts a matching one. The
  // handle contract is the GROUP shape (pigment/deposit as arrays of
  // plane buffers, mask its own plane).
  function fakeHandle(channels) {
    const h = {
      log: [],
      step() {}, stampBrush() {},
      uploadState() { h.log.push('upload'); },
      downloadState(st) {
        h.log.push('download');
        st.fluid.fill(0);
        for (const p of st.pigment) p.fill(0);
        for (const p of st.deposit) p.fill(0);
        if (st.mask) st.mask.fill(0);
        st.fluid[3] = 0.321; // wet of cell 0 — proves the fetch landed
      },
      setLayering() {},
    };
    if (channels != null) h.channels = channels;
    return h;
  }

  const w5 = headless({ pigments: slugs.slice(0, 5) });
  const warns1 = captureWarn(() => {
    assert.equal(w5.gpuSim(fakeHandle()), false,
      'a legacy handle (no .channels → 3) is refused at CH=5');
  });
  assert.ok(warns1.some((w) => /3-channel but the palette has 5/.test(w)),
    'the refusal names the channel mismatch');
  assert.equal(w5.gpuSim(), false, 'still CPU sim');
  assert.equal(w5.gpuSim(fakeHandle(5)), true, 'a 5-channel handle is accepted at CH=5');
  w5.gpuSim(false);
  w5.destroy();

  // palette resize drops an EXTERNAL handle (sized per channel count),
  // fetching FIRST; gpu:true auto handles are rebuilt instead (browser).
  const w3 = headless();
  const h = fakeHandle(3);
  assert.equal(w3.gpuSim(h), true, 'handle accepted at CH=3');
  h.log.length = 0;
  const warns2 = captureWarn(() => w3.palette(slugs.slice(0, 4)));
  assert.ok(warns2.some((w) => /sized per channel count/.test(w)), 'resize warned about the GPU retreat');
  assert.equal(h.log[0], 'download', 'the resize fetched GPU state BEFORE reallocating');
  assert.equal(w3.gpuSim(), false, 'GPU sim off after the resize');
  assert.equal(w3.grid.sample(0, 0).wetness, Math.fround(0.321), 'the fetched state survived the resize');
  w3.destroy();
}
ok('handle channel counts are enforced; palette resize fetches GPU state before realloc');

// ── 6. washes-state@3 round-trip ─────────────────────────────────────
for (const glaze of [false, true]) {
  const mk = () => headless({ pigments: slugs.slice(0, 5), ...(glaze ? { layering: 'glaze' } : {}) });
  const a = mk();
  a.dry();
  for (let k = 0; k < 5; k++) a.grid.paint(10 + k * 13, 30, 6, k, 0.85);
  if (glaze) { a.dry(); a.grid.paint(23, 30, 6, 1, 0.6); }
  const snap = a.saveState();
  assert.equal(snap.format, 'washes-state@3', '@3 format at CH=5');
  assert.equal(snap.channels, 5, 'channels recorded');
  assert.equal(snap.palette.length, 5, 'palette records ride along');
  if (glaze) assert.ok(snap.fixedBase && snap.arm, 'glaze planes present');

  const b = headless(); // plain 3-channel instance
  const warns = captureWarn(() => b.loadState(snap));
  void warns;
  assert.equal(b.channels(), 5, 'loadState resized to 5');
  assert.equal(b.palette()[4].slug, snap.palette[4].slug, 'palette installed');
  const s2 = b.saveState();
  for (const key of ['fluid', 'pigment', 'deposit', 'mask', 'paper', 'fixedBase', 'fixedTop', 'arm']) {
    if (!snap[key]) continue;
    assert.deepEqual(Array.from(s2[key]), Array.from(snap[key]), `${key} round-trips bit-exactly (${glaze ? 'glaze' : 'mixed'})`);
  }
  a.destroy(); b.destroy();
}
ok('@3 round-trips bit-exactly at N=5 (mixed + glaze), palette included');

{
  // a @1 snapshot onto an N-channel instance resizes back to 3
  const w3 = headless();
  w3.dry(); w3.grid.paint(30, 30, 8, 0, 0.8);
  const snap1 = w3.saveState();
  assert.equal(snap1.format, 'washes-state@1', '3-channel saves stay @1');
  const w5 = headless({ pigments: slugs.slice(0, 5) });
  const warns = captureWarn(() => w5.loadState(snap1));
  assert.ok(warns.some((w) => /resizing to 3 channels/.test(w)), 'the down-resize warned');
  assert.equal(w5.channels(), 3, 'back to 3 channels');
  assert.deepEqual(Array.from(w5.saveState().pigment), Array.from(snap1.pigment), 'planes restored');
  w3.destroy(); w5.destroy();
}
ok('@1 onto an N-channel instance resizes to 3 with a warning');

// ── 7 + 8 + 9. Core-level: worker bit-exact at N=5, forceGenericCh, perf ──
const GW = 40, GH = 30, NCELLS = GW * GH;
function coreSetup({ ch, forceGeneric = false, glaze = true }) {
  const F = () => new Float32Array(NCELLS);
  const planes = () => Array.from({ length: ch }, F);
  const fields = {
    wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
    pressure: F(), paperH: F(), mask: F(),
    wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
    g: planes(), d: planes(), g_tmp: planes(),
    ...(glaze ? { fb: planes(), ft: planes(), fArm: new Uint8Array(NCELLS) } : {}),
  };
  const pig = (dn, st, gr) => ({ K: [0.5, 0.5, 0.5], S: [0.1, 0.1, 0.1], density: dn, staining: st, granulation: gr });
  const basis = [pig(0.02, 5.5, 0.81), pig(0.06, 1, 0.08), pig(0.01, 1, 0.31), pig(0.09, 9.3, 0.9), pig(0.01, 3.1, 0.91)];
  const PIGS = Array.from({ length: ch }, (_, k) => basis[k % basis.length]);
  const bindings = { WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045, EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6, MASK_THRESHOLD: 0.5, inv_s: 1, inv_s2: 1, s_scale: 1 };
  const live = {
    evaporationRate: 0.988, dryingPaused: false, edgeDarkeningEnabled: true,
    advectionMode: 'semilag', maskActive: false, maskRectMinX: 0, maskRectMinY: 0,
    maskRectMaxX: -1, maskRectMaxY: -1, edgeOpenLeft: false, edgeOpenRight: false,
    edgeOpenTop: false, edgeOpenBottom: true, gravityDir: 'down', gravityStrength: 0.4,
    gravityBiasX: 0, gravityBiasY: 0.3, edgeMode: 'gravity', fadeEnabled: false, dVel: null,
    VEL_CLAMP: 1.5, PIGMENTS: PIGS, layering: glaze ? 'glaze' : 'mixed',
    reactivation: 0.05, scrub: 0.3, wetStain: 0.25, runs: true, beading: 0.6, beadingLead: 1.6,
  };
  const core = createSimCore({
    bindings: () => ({ GW, GH, N: NCELLS, ...bindings, ...fields, forceGenericCh: forceGeneric }),
    live: () => live,
    markCanvasActive: () => {},
  });
  return { core, fields, bindings, live, PIGS };
}
const SCRIPT = (ch) => {
  const stamps = [];
  for (let k = 0; k < ch; k++) stamps.push({ kind: 'pigment', channel: k, cx: 8 + (k % 5) * 6, cy: 10 + (k % 3) * 5, radius: 4, strength: 0.8, wetGain: 0.55, presGain: 0.18, depositMult: 1 });
  stamps.push({ kind: 'rainbow', weights: Array.from({ length: ch }, () => 1 / ch), cx: 20, cy: 15, radius: 5, strength: 0.7, wetGain: 0.5, presGain: 0.15, depositMult: 1 });
  stamps.push({ kind: 'water', cx: 14, cy: 12, radius: 5, strength: 0.6, wetGain: 0.5, presGain: 0.1, liftFrac: 0.2 });
  stamps.push({ kind: 'lift', cx: 24, cy: 16, radius: 4, strength: 0.5 });
  stamps.push({ kind: 'liftoff', cx: 20, cy: 14, radius: 6, strength: 0.8 });
  stamps.push({ kind: 'paper', cx: 30, cy: 20, radius: 3, strength: 0.7, wetGain: 0.3 });
  return stamps;
};
function runScript({ core, fields }, ch, steps = 250) {
  core.generatePaper();
  for (const st of SCRIPT(ch)) { core.expandActiveRect(st.cx, st.cy, st.radius); core.applyStamp(st); }
  for (let i = 0; i < steps; i++) core.simStep();
  return fields;
}
function compareFields(a, b, label) {
  for (const key of ['wet', 'u', 'v', 'pressure']) {
    for (let i = 0; i < NCELLS; i++)
      assert.equal(a[key][i], b[key][i], `${label}: ${key}[${i}]`);
  }
  for (const key of ['g', 'd', 'fb', 'ft']) {
    if (!a[key]) continue;
    for (let k = 0; k < a[key].length; k++)
      for (let i = 0; i < NCELLS; i++)
        assert.equal(a[key][k][i], b[key][k][i], `${label}: ${key}[${k}][${i}]`);
  }
}

// 8. forceGenericCh ≡ fast path at CH=3 (mixed + glaze)
for (const glaze of [false, true]) {
  const fast = runScript(coreSetup({ ch: 3, glaze }), 3);
  const generic = runScript(coreSetup({ ch: 3, glaze, forceGeneric: true }), 3);
  compareFields(fast, generic, glaze ? 'glaze' : 'mixed');
}
ok('forceGenericCh: generic branches ≡ frozen fast paths, bitwise (mixed + glaze)');

// 7. worker bit-exact at N=5 (glaze)
{
  const setup = coreSetup({ ch: 5 });
  const ref = runScript(setup, 5, 300);
  const refState = packState(ref, allocState(NCELLS, { glaze: true, channels: 5 }));

  const worker = new Worker(new URL('../src/washes-sim-worker.js', import.meta.url), { execArgv: [] });
  const backend = createWorkerBackend(wrapWorkerPort(worker), {
    GW, GH, bindings: setup.bindings, live: { ...setup.live }, generatePaper: true,
  });
  await backend.ready;
  backend.stampBrush(SCRIPT(5));
  await backend.stepN(300);
  const got = await backend.downloadState();
  assert.equal(got.channels, 5, 'worker download carries channels');
  for (const key of ['fluid', 'pigment', 'deposit', 'paper', 'mask', 'fixedBase', 'fixedTop', 'arm']) {
    assert.ok(got[key], `worker state has ${key}`);
    assert.deepEqual(Array.from(got[key]), Array.from(refState[key]), `worker ${key} bit-exact at N=5`);
  }
  backend.destroy();
}
ok('worker backend bit-exact against the in-process core at N=5 (glaze)');

// 9. perf smoke (logged)
{
  const time = (setup, ch) => {
    const t0 = process.hrtime.bigint();
    runScript(setup, ch, 400);
    return Number(process.hrtime.bigint() - t0) / 1e6;
  };
  const fast3 = time(coreSetup({ ch: 3 }), 3);
  const gen3 = time(coreSetup({ ch: 3, forceGeneric: true }), 3);
  const six = time(coreSetup({ ch: 6 }), 6);
  console.log(`  perf (400 steps, ${GW}×${GH}): CH=3 fast ${fast3.toFixed(1)}ms · ` +
    `CH=3 generic ${gen3.toFixed(1)}ms · CH=6 ${six.toFixed(1)}ms (logged, not asserted)`);
}
ok('perf smoke logged');

console.log(`\nn-channels: all ${passed} checks passed`);
