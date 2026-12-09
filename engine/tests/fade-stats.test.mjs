// fade-stats.test.mjs — v2.6.2 fade bookkeeping: fadeStats() and the
// localized fade-tick render.
//
// fadeStep records, while it already touches every cell, (a) the bounding
// box of cells it wrote — the loop marks that box render-dirty instead of
// forcing a full-canvas render per tick, and skips the render entirely
// when nothing faded — and (b) a free deposits-coverage count at
// coverage()'s default threshold, exposed as fadeStats() so dissolve
// loops stop paying coverage()'s full-grid scan. Proves:
//   1. fadeStats() is null until a pass runs; after a pass on a settled
//      scene (no suspended pigment) its coverage equals coverage() exactly.
//   2. changed goes true while mass fades and false once the spring has
//      snapped everything to zero.
//   3. Once changed is false, fade ticks stop pushing frames (no
//      putImageData), where every tick used to force a full render.
//
// Run: node tests/fade-stats.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();

// Count putImageData pushes (the wet-darken/channel-activity pattern).
let putCount = 0;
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
          ctx.putImageData = () => { putCount++; };
        }
        return ctx;
      };
    }
    return el;
  };
}
// Driveable rAF loop.
let loopCb = null;
global.requestAnimationFrame = (cb) => { loopCb = cb; return 1; };
const frame = () => { const cb = loopCb; loopCb = null; if (cb) cb(); };

const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };

seedMathRandom(17);
const wc = Washes.createHeadless({ width: 240, height: 180, seed: 7 });
wc.dry();
wc.grid.paint(60, 60, 10, 0, 0.9);
wc.grid.paint(150, 110, 10, 2, 0.9);
wc.dry(); // settle: all mass in d[], none suspended

assert.equal(wc.fadeStats(), null, 'null before fade has ever ticked');
const covBefore = wc.coverage();
assert.ok(covBefore > 0, 'painted cells above the default threshold');

wc.fadePainting(600);
assert.equal(wc.fadeStats(), null, 'enable alone does not fabricate a reading');
for (let i = 0; i < 7; i++) frame(); // one fade tick (interval 6)
let st = wc.fadeStats();
assert.ok(st && st.changed, 'first pass faded something');
assert.equal(st.coverage, wc.coverage(),
  'fadeStats coverage equals coverage() exactly on a settled scene');
assert.ok(st.coverage <= covBefore, 'coverage does not grow under fade');
ok('fadeStats(): free reading matches coverage() bit-for-bit (no suspended mass)');

// Fade to nothing: the spring snaps below FADE_SKIP_BELOW to exact 0.
for (let i = 0; i < 4000 && (st = wc.fadeStats()).changed; i++) frame();
assert.equal(st.changed, false, 'changed falls once everything snapped to zero');
assert.equal(st.coverage, 0, 'coverage reads 0 on the empty sheet');
assert.equal(wc.coverage(), 0, 'coverage() agrees');
ok('changed: true while mass fades, false at rest');

// With nothing left to fade, ticks must stop pushing frames entirely
// (each tick used to force a full-canvas render).
putCount = 0;
for (let i = 0; i < 60; i++) frame(); // ~10 fade ticks on an empty sheet
assert.equal(putCount, 0, 'no renders pushed while fade has nothing to do');
ok('render skip: at-rest fade ticks cost no render');

// ...and fresh paint wakes the pipeline back up.
wc.grid.paint(120, 90, 10, 1, 0.8);
wc.dry();
putCount = 0;
for (let i = 0; i < 7; i++) frame();
st = wc.fadeStats();
assert.ok(st.changed, 'new paint fades again');
assert.ok(putCount > 0, 'fade ticks render again once there is work');
ok('fresh paint re-arms the fade render');

wc.destroy();
console.log(`\nfade-stats: all ${passed} checks passed`);
