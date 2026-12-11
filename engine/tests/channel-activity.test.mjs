// channel-activity.test.mjs — the v2.6.1 channel-activity skip.
//
// The sim core keeps a list of channels that may carry mass and the hot
// generic-CH loops iterate only that list (washes-sim-core.js, CHANNEL
// ACTIVITY block). Skipping an all-zero plane is a no-op by IEEE float
// identity (+0.0 added, 0 re-written), so the painting and the pixels
// must be BIT-IDENTICAL with the skip on (default) and off (the
// forceAllChannels valve). Proves:
//   1. Core level: a sparse 12-channel scripted scenario (3 painted
//      channels + water/lift/liftoff stamps, runs, beading, gravity,
//      glaze, 200 simSteps with a mid-run dry-down) leaves every field
//      bit-identical with and without the skip.
//   2. Host level: a verb scenario (paint/stroke/splash/dry) saves
//      bit-identically, and its rendered pixels match byte-for-byte.
//   3. Bookkeeping: channels start inactive at CH > 3, a pigment stamp
//      marks its channel, rainbow weights mark theirs, CH === 3 pins
//      all three (legacy direct-write surfaces), and loadState re-scans.
//
// Run: node tests/channel-activity.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();

// Capture the engine's render target (the wet-darken test's pattern):
// wrap every 2d context so putImageData keeps the last-written buffer.
let lastPut = null;
{
  const realCreate = global.document.createElement.bind(global.document);
  global.document.createElement = (tag) => {
    const el = realCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      const realGet = el.getContext.bind(el);
      el.getContext = (kind, ...rest) => {
        const ctx = realGet(kind, ...rest);
        if (kind === '2d' && ctx && !ctx.__wrapped) {
          ctx.__wrapped = true;
          ctx.putImageData = (img) => { lastPut = img; };
        }
        return ctx;
      };
    }
    return el;
  };
}

const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);
const { createSimCore } = await import(url.pathToFileURL(path.join(SRC, 'washes-sim-core.js')).href);

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };

const lib = (() => {
  seedMathRandom(3);
  const wc = Washes.createHeadless({ width: 64, height: 48 });
  const l = wc.pigmentLibrary();
  wc.destroy();
  return l;
})();
// The scripted scenarios here are pinned to a 12-channel palette (the
// Curtis dozen). v2.7 grew the library past 12 (LBNL records), so slice —
// the scenario and its bit-exactness claims stay byte-identical.
const slugs = lib.map((p) => p.slug).slice(0, 12);

// ── the sparse scenario: 12 channels, 3 of them painted ──────────────
function runScenario(extraOpts) {
  seedMathRandom(7);
  const wc = Washes.createHeadless({
    width: 320, height: 240, seed: 11, pigments: slugs,
    layering: 'glaze', ...extraOpts,
  });
  wc.dry();
  wc.gravityDirection('down').gravityStrength(1.2).runs(true).beading(0.4);
  const gw = wc.grid.width, gh = wc.grid.height;
  // three channels, scattered dabs
  for (let n = 0; n < 9; n++) {
    const ch = [0, 4, 7][n % 3];
    wc.grid.paint(12 + (n % 3) * 28, 12 + ((n / 3) | 0) * 20, 7, ch, 0.8);
  }
  // water stroke over the middle (lifts + scrubs), a lift dab, a splash
  wc.stroke(0.5, 0.4, { pigment: 'water', strength: 0.8, nradius: 0.07 });
  wc.stroke(0.4, 0.5, { pigment: 'lift', strength: 0.6, nradius: 0.05 });
  wc.splash([{ x: 0.6, y: 0.5, radius: 0.08 }]);
  wc.dry(); // settle to glaze bands
  wc.grid.paint(40, 40, 7, 7, 0.7); // re-wet work over dried paint
  const state = wc.saveState();
  // v2.6.2 — coverage() iterates the active list; its counts must not move
  const cov = wc.coverage();
  // force a full render and copy the pixel buffer
  lastPut = null;
  wc.wetDarken(0.0001); wc.wetDarken(0);
  const px = lastPut ? new Uint8ClampedArray(lastPut.data) : null;
  wc.destroy();
  return { state, px, cov };
}

{
  const a = runScenario({});
  const b = runScenario({ forceAllChannels: true });
  assert.equal(a.state.channels, 12, 'scenario saves at 12 channels');
  for (const key of ['fluid', 'pigment', 'deposit', 'mask', 'fixedBase', 'fixedTop', 'arm']) {
    const pa = a.state[key], pb = b.state[key];
    assert.ok(pa && pb && pa.length === pb.length, `${key} present in both`);
    for (let i = 0; i < pa.length; i++) {
      if (pa[i] !== pb[i])
        assert.fail(`${key}[${i}]: skip ${pa[i]} vs forceAllChannels ${pb[i]}`);
    }
  }
  ok('sparse 12-channel scenario: every sim field bit-identical with the skip on and off');
  assert.equal(a.cov, b.cov, 'coverage() identical with the skip on and off');
  ok('coverage() counts bit-stable over the active-channel list');

  assert.ok(a.px && b.px && a.px.length === b.px.length, 'both renders captured');
  for (let i = 0; i < a.px.length; i++) {
    if (a.px[i] !== b.px[i]) assert.fail(`pixel byte ${i}: ${a.px[i]} vs ${b.px[i]}`);
  }
  ok('rendered pixels byte-identical with the skip on and off');
}

// ── core level: scripted stepping, skip vs forceAllChannels ──────────
{
  const GW = 72, GH = 54, N = GW * GH;
  const F = () => new Float32Array(N);
  const planes = (n) => Array.from({ length: n }, F);
  const mkCore = (ch, forceAll) => {
    const fields = {
      wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
      pressure: F(), paperH: F(), mask: F(),
      wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
      g: planes(ch), d: planes(ch), g_tmp: planes(ch),
      fb: planes(ch), ft: planes(ch), fArm: new Uint8Array(N),
    };
    const pig = (dn, st, gr) => ({ K: [0.5, 0.5, 0.5], S: [0.1, 0.1, 0.1], density: dn, staining: st, granulation: gr });
    const basis = [pig(0.02, 5.5, 0.81), pig(0.06, 1, 0.08), pig(0.01, 1, 0.31)];
    const live = {
      evaporationRate: 0.995, dryingPaused: false, edgeDarkeningEnabled: true,
      advectionMode: 'semilag', maskActive: false, maskRectMinX: 0, maskRectMinY: 0,
      maskRectMaxX: -1, maskRectMaxY: -1, edgeOpenLeft: false, edgeOpenRight: false,
      edgeOpenTop: false, edgeOpenBottom: true, gravityDir: 'down', gravityStrength: 0.5,
      gravityBiasX: 0, gravityBiasY: 0.3, edgeMode: 'gravity', fadeEnabled: false, dVel: null,
      VEL_CLAMP: 1.5, PIGMENTS: Array.from({ length: ch }, (_, k) => basis[k % 3]),
      layering: 'glaze', reactivation: 0.05, scrub: 0.3, wetStain: 0.25,
      runs: true, beading: 0.5, beadingLead: 1.6,
    };
    const core = createSimCore({
      bindings: () => ({ GW, GH, N, WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045,
        EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6, MASK_THRESHOLD: 0.5, inv_s: 1, inv_s2: 1, s_scale: 1,
        ...fields, forceAllChannels: forceAll }),
      live: () => live, markCanvasActive: () => {},
    });
    return { core, fields };
  };
  const script = (core) => {
    seedMathRandom(13);
    core.generatePaper();
    for (const [ch, cx, cy] of [[0, 18, 14], [4, 36, 14], [7, 54, 14], [0, 18, 34], [4, 36, 34], [7, 54, 34]]) {
      core.expandActiveRect(cx, cy, 9);
      core.applyStamp({ kind: 'pigment', channel: ch, cx, cy, radius: 7, strength: 0.8, wetGain: 0.55, presGain: 0.18, depositMult: 1 });
    }
    core.expandActiveRect(30, 24, 9);
    core.applyStamp({ kind: 'water', cx: 30, cy: 24, radius: 7, strength: 0.6, wetGain: 0.5, presGain: 0.1, liftFrac: 0.25 });
    core.applyStamp({ kind: 'lift', cx: 44, cy: 24, radius: 6, strength: 0.5 });
    core.applyStamp({ kind: 'liftoff', cx: 36, cy: 24, radius: 8, strength: 0.8 });
    for (let i = 0; i < 120; i++) core.simStep();
    // mid-run settle (settleGlazeCell over the sheet), then rework
    core.syncLive();
    for (let i = 0; i < N; i++) core.settleGlazeCell(i);
    core.applyStamp({ kind: 'pigment', channel: 7, cx: 30, cy: 24, radius: 7, strength: 0.7, wetGain: 0.55, presGain: 0.18, depositMult: 1 });
    for (let i = 0; i < 80; i++) core.simStep();
  };
  const a = mkCore(12, false), b = mkCore(12, true);
  script(a.core); script(b.core);
  assert.equal(a.core.channelActivity().count, 3, 'skip run tracked 3 active channels');
  assert.equal(b.core.channelActivity().count, 12, 'forceAllChannels pinned 12');
  for (const key of ['wet', 'u', 'v', 'pressure']) {
    for (let i = 0; i < N; i++)
      assert.equal(a.fields[key][i], b.fields[key][i], `${key}[${i}]`);
  }
  for (const key of ['g', 'd', 'fb', 'ft']) {
    for (let k = 0; k < 12; k++)
      for (let i = 0; i < N; i++)
        assert.equal(a.fields[key][k][i], b.fields[key][k][i], `${key}[${k}][${i}]`);
  }
  ok('200 scripted simSteps (runs, beading, gravity, glaze, mid-run settle): all fields bit-identical');
}

// ── bookkeeping at the core level ────────────────────────────────────
{
  const GW = 40, GH = 30, N = GW * GH;
  const F = () => new Float32Array(N);
  const planes = (n) => Array.from({ length: n }, F);
  const mk = (ch) => {
    const fields = {
      wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
      pressure: F(), paperH: F(), mask: F(),
      wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
      g: planes(ch), d: planes(ch), g_tmp: planes(ch),
      fb: planes(ch), ft: planes(ch), fArm: new Uint8Array(N),
    };
    const pig = () => ({ K: [0.5, 0.5, 0.5], S: [0.1, 0.1, 0.1], density: 0.02, staining: 5, granulation: 0.5 });
    const live = {
      evaporationRate: 0.988, dryingPaused: false, edgeDarkeningEnabled: false,
      advectionMode: 'semilag', maskActive: false, maskRectMinX: 0, maskRectMinY: 0,
      maskRectMaxX: -1, maskRectMaxY: -1, edgeOpenLeft: false, edgeOpenRight: false,
      edgeOpenTop: false, edgeOpenBottom: false, gravityDir: 'down', gravityStrength: 0,
      gravityBiasX: 0, gravityBiasY: 0, edgeMode: 'closed', fadeEnabled: false, dVel: null,
      VEL_CLAMP: 1.5, PIGMENTS: Array.from({ length: ch }, pig), layering: 'glaze',
      reactivation: 0.05, scrub: 0.3, wetStain: 0.25, runs: false, beading: 0, beadingLead: 1.6,
    };
    const core = createSimCore({
      bindings: () => ({ GW, GH, N, WET_DIFFUSION: 0.1, PIGMENT_DIFFUSION: 0.045,
        EDGE_KERNEL: 2, EDGE_KERNEL_LARGE: 6, MASK_THRESHOLD: 0.5, inv_s: 1, inv_s2: 1, s_scale: 1, ...fields }),
      live: () => live, markCanvasActive: () => {},
    });
    return { core, fields };
  };

  const { core } = mk(12);
  assert.equal(core.channelActivity().count, 0, 'CH=12 starts with no active channels');
  core.expandActiveRect(20, 15, 6);
  core.applyStamp({ kind: 'pigment', channel: 5, cx: 20, cy: 15, radius: 5, strength: 0.8, wetGain: 0.5, presGain: 0.1, depositMult: 1 });
  let act = core.channelActivity();
  assert.equal(act.count, 1, 'one channel active after a pigment stamp');
  assert.equal(act.idx[0], 5, 'the stamped channel');
  const w = new Array(12).fill(0); w[2] = 0.5; w[9] = 0.5;
  core.applyStamp({ kind: 'rainbow', weights: w, cx: 22, cy: 16, radius: 5, strength: 0.6, wetGain: 0.5, presGain: 0.1, depositMult: 1 });
  act = core.channelActivity();
  assert.equal(act.count, 3, 'rainbow marked its nonzero weights');
  assert.deepEqual(Array.from(act.idx.slice(0, 3)), [2, 5, 9], 'ascending channel order');
  core.recomputeChannelActivity();
  act = core.channelActivity();
  assert.deepEqual(Array.from(act.idx.slice(0, act.count)), [2, 5, 9], 'recompute keeps channels that hold mass');
  ok('core bookkeeping: stamps mark, rainbow marks nonzero weights, recompute re-scans');

  const three = mk(3);
  assert.equal(three.core.channelActivity().count, 3, 'CH=3 pins all channels active (legacy direct-write surfaces)');
  ok('CH=3 pins all channels');
}

// ── loadState re-scans activity ──────────────────────────────────────
{
  seedMathRandom(7);
  const src2 = Washes.createHeadless({ width: 160, height: 120, seed: 4, pigments: slugs });
  src2.dry();
  src2.grid.paint(30, 30, 8, 6, 0.9);
  src2.dry();
  const snap = src2.saveState();
  src2.destroy();

  seedMathRandom(7);
  const dst = Washes.createHeadless({ width: 160, height: 120, seed: 4, pigments: slugs });
  dst.dry();
  dst.loadState(snap);
  // The lift stamp's channel loop iterates only ACTIVE channels. If
  // loadState had not re-scanned activity, the loaded channel-6 mass
  // would be invisible to it and survive the lift unchanged.
  const before = dst.grid.sample(30, 30).channels[6];
  assert.ok(before > 0, 'loaded mass present in channel 6');
  const nm = dst.grid.toNorm(30, 30);
  dst.stroke(nm.nx, nm.ny, { pigment: 'lift', strength: 0.9, nradius: 0.12 });
  const after = dst.grid.sample(30, 30).channels[6];
  assert.ok(after < before, `lift reduced loaded channel-6 mass (${before} -> ${after}): activity re-scanned`);
  dst.destroy();
  ok('loadState re-scans activity from the snapshot planes');
}

// ── v2.6.2: the fade pass iterates the active list ───────────────────
// fadeStep (the spring on d[] plus the exponential on the glaze bands)
// now walks _chIdx like every other generic-CH loop. Inactive planes are
// zero with the spring at rest, so the skip must be bit-invisible: drive
// real rAF frames with fade enabled, skip on vs forceAllChannels, and
// compare every saved plane and every rendered byte.
{
  const realNow = global.performance.now.bind(global.performance);
  const realRaf = global.requestAnimationFrame;
  let t = 1e6;
  let loopCb = null;
  global.performance.now = () => t;
  global.requestAnimationFrame = (cb) => { loopCb = cb; return 1; };

  const runFade = (extraOpts) => {
    seedMathRandom(21);
    const wc = Washes.createHeadless({
      width: 160, height: 120, seed: 9, pigments: slugs,
      layering: 'glaze', ...extraOpts,
    });
    const frame = () => { t += 16; const cb = loopCb; loopCb = null; if (cb) cb(); };
    wc.dry();
    for (const [ch, x, y] of [[1, 40, 30], [6, 80, 60], [10, 120, 90]])
      wc.grid.paint(x, y, 8, ch, 0.9);
    wc.dry(); // settle to the glaze bands — the exponential branch
    wc.grid.paint(60, 45, 8, 6, 0.8); // fresh d[] mass — the spring branch
    const covBefore = wc.coverage(0.01);
    wc.fadePainting(1200);
    for (let i = 0; i < 240; i++) frame();
    wc.fadePainting(0);
    const state = wc.saveState();
    const cov = wc.coverage();
    // guard: the driven frames really ticked the fade (not a no-op pass)
    assert.ok(wc.coverage(0.01) < covBefore,
      `fade decayed coverage (${covBefore} -> ${wc.coverage(0.01)})`);
    lastPut = null;
    wc.wetDarken(0.0001); wc.wetDarken(0);
    const px = lastPut ? new Uint8ClampedArray(lastPut.data) : null;
    wc.destroy();
    return { state, px, cov };
  };

  const a = runFade({});
  const b = runFade({ forceAllChannels: true });
  for (const key of ['fluid', 'pigment', 'deposit', 'fixedBase', 'fixedTop']) {
    const pa = a.state[key], pb = b.state[key];
    assert.ok(pa && pb && pa.length === pb.length, `${key} present in both`);
    for (let i = 0; i < pa.length; i++) {
      if (pa[i] !== pb[i])
        assert.fail(`${key}[${i}]: skip ${pa[i]} vs forceAllChannels ${pb[i]}`);
    }
  }
  assert.equal(a.cov, b.cov, 'post-fade coverage identical');
  assert.ok(a.px && b.px && a.px.length === b.px.length, 'both renders captured');
  for (let i = 0; i < a.px.length; i++) {
    if (a.px[i] !== b.px[i]) assert.fail(`pixel byte ${i}: ${a.px[i]} vs ${b.px[i]}`);
  }
  ok('fade pass (spring + glaze bands) bit-identical with the skip on and off');

  global.performance.now = realNow;
  global.requestAnimationFrame = realRaf;
}

// ── v2.6.2: fade-off and clear() shed fully-faded channels ───────────
// The activity flags only grow during a run; fadePainting(off) and
// clearPaintBuffers are the shed points — a re-census after the spring
// has snapped planes back to exact zeros. A regenerating host (the
// landing-page hero calls fadePainting(0) at the end of every dissolve)
// must converge to the pigments actually on the sheet, not the union of
// everything ever painted.
{
  // The harness's loadLibWithHelpers pattern, inlined (requiring the
  // harness runs its CLI): inject _debug_* methods into the api object
  // via string replacement, then eval the self-contained lib.
  const fs = require('node:fs');
  const loadLibWithHelpers = (libPath, extraMethods) => {
    let src = fs.readFileSync(libPath, 'utf8');
    src = src.replace('  state() {', extraMethods + '\n  state() {');
    src = src.replace(/^export .+$/gm, '');
    new Function(src)();
    return global.window.Washes;
  };
  const W2 = loadLibWithHelpers(path.join(SRC, 'washes.js'), `
    _debug_act() {
      const a = _simCore.channelActivity();
      return { count: a.count, idx: Array.from(a.idx.slice(0, a.count)) };
    },
    _debug_fadeSteps(n) { for (let i = 0; i < n; i++) fadeStep(); },`);
  seedMathRandom(31);
  const wc = W2.createHeadless({ width: 160, height: 120, seed: 5, pigments: slugs });
  wc.dry();
  wc.grid.paint(40, 30, 8, 2, 0.9);
  wc.grid.paint(90, 60, 8, 8, 0.9);
  wc.dry(); // settle suspended mass into d[]
  assert.deepEqual(wc._debug_act(), { count: 2, idx: [2, 8] }, 'two painted channels active');

  // Fade to nothing: the spring snaps every cell below FADE_SKIP_BELOW
  // to exactly 0, so after enough ticks both planes are all-zero again.
  wc.fadePainting(800);
  wc._debug_fadeSteps(600);
  assert.deepEqual(wc._debug_act(), { count: 2, idx: [2, 8] }, 'flags only grow while fade runs');
  wc.fadePainting(0);
  assert.deepEqual(wc._debug_act(), { count: 0, idx: [] }, 'fade-off re-census shed the faded channels');
  ok('fadePainting(off) sheds channels whose paint fully faded');

  // New paint re-marks through the normal choke point...
  wc.grid.paint(60, 45, 8, 5, 0.7);
  assert.deepEqual(wc._debug_act(), { count: 1, idx: [5] }, 'a fresh stamp re-marks its channel');
  // ...and clearPaint() sheds everything (the planes are zeroed outright).
  wc.clearPaint();
  assert.deepEqual(wc._debug_act(), { count: 0, idx: [] }, 'clearPaint() re-census shed every channel');
  ok('clearPaint() sheds every channel; a fresh stamp re-marks');
  wc.destroy();
}

// ── v2.6.2: a rescale keeps the restored painting active ─────────────
// The rescale rebuild re-censuses activity via refreshBindings while the
// freshly reallocated planes are still empty, then resamples the saved
// painting back in by direct writes. Without the post-restore re-census,
// every channel stayed inactive at CH > 3 — the first render after a
// quality switch drew blank paper, and the painting only reappeared as
// new stamps re-marked channels.
{
  seedMathRandom(41);
  const wc = Washes.createHeadless({
    width: 320, height: 240, seed: 11, pigments: slugs.slice(0, 7),
  });
  wc.dry();
  for (let i = 0; i < 6; i++) wc.grid.paint(60 + i * 35, 120, 12, i % 3, 0.9);
  wc.dry();
  const painted = () => {
    lastPut = null;
    wc.wetDarken(0.0001); wc.wetDarken(0); // force a full render
    if (!lastPut) return -1;
    const px = lastPut.data, paper = [px[0], px[1], px[2]];
    let n = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (Math.abs(px[i] - paper[0]) + Math.abs(px[i + 1] - paper[1]) +
          Math.abs(px[i + 2] - paper[2]) > 18) n++;
    }
    return n;
  };
  const before = painted();
  assert.ok(before > 0, `painting visible before the rescale (${before} px)`);
  wc.quality('low');
  const after = painted();
  assert.ok(after > before * 0.25,
    `painting visible immediately after quality('low'), no re-marking stamp needed (${before} -> ${after} px)`);
  wc.destroy();
  ok('rescale re-census: the painting survives a quality switch at CH > 3');
}

console.log(`\nchannel-activity: all ${passed} checks passed`);
