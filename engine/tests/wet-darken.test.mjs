// wet-darken.test.mjs — the v2.6 `wetDarken` render knob.
//
// Wet cells render darker (like real soaked paper) and the effect fades as
// they dry. Render-only: default 0 is bit-exact (the harness goldens pin
// that); this file proves the API (option, getter/setter, validation,
// state, preset) and the visible behavior: a wet cell renders darker with
// the knob on than off, and dry() restores the undarkened colour.
//
// Run: node tests/wet-darken.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');
const here = path.dirname(url.fileURLToPath(import.meta.url));
installMockDOM();
seedMathRandom(1);

// Capture the engine's render target: wrap every mock canvas ctx so
// putImageData keeps a reference to the ImageData (the engine reuses one
// buffer, so reads must copy immediately after each synchronous render).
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
  assert.equal(a.wetDarken(), 0, 'wetDarken default off');
  assert.equal(a.state().wetDarken, 0, 'state() reports wetDarken');
  const b = headless({ wetDarken: 0.8 });
  assert.equal(b.wetDarken(), 0.8, 'create({ wetDarken: 0.8 })');
  assert.equal(b.wetDarken(0.5), b, 'wetDarken(v) chains');
  assert.equal(b.wetDarken(), 0.5);
  assert.equal(b.wetDarken(2).wetDarken(), 1, 'clamped to 1');
  assert.equal(b.wetDarken(-1).wetDarken(), 0, 'clamped to 0');
  assert.throws(() => b.wetDarken('wet'), /wetDarken/, 'non-number throws');
  const warns = captureWarn(() => headless({ wetDarken: 'x' }));
  assert.ok(warns.some((w) => w.includes('wetDarken')), 'bad option warns');
  b.applyPreset({ version: 1, wetDarken: 0.7 });
  assert.equal(b.wetDarken(), 0.7, 'applyPreset sets wetDarken');
}

// the look: a wet cell renders darker with the knob on, and dry() undoes it
{
  const wc = headless();
  wc.dry();
  // soak a patch mid-sheet (water only — bare damp paper must darken too)
  wc.waterLoad(1);
  for (let k = 0; k < 4; k++) wc.stroke(0.5, 0.5, { pigment: 'water', strength: 0.9, nradius: 0.08 });

  const s = wc.sample(0.5, 0.5);
  assert.ok(s.wetness > 0.05, `patch is wet (wetness ${s.wetness})`);

  // locate the patch's pixel (imgData is GW×GH)
  const readCenter = () => {
    assert.ok(lastPut, 'render captured');
    const W = lastPut.width, H = lastPut.height;
    const j = ((H >> 1) * W + (W >> 1)) * 4;
    return [lastPut.data[j], lastPut.data[j + 1], lastPut.data[j + 2]];
  };

  wc.wetDarken(0); // force a render at off (no-op guard skips equal values)
  wc.wetDarken(0.0001);
  wc.wetDarken(0);
  const off = readCenter();
  wc.wetDarken(1);
  const on = readCenter();
  assert.ok(
    on[0] < off[0] && on[1] < off[1] && on[2] < off[2],
    `wet cell renders darker with the knob on (off ${off}, on ${on})`,
  );
  const drop = (off[0] + off[1] + off[2]) - (on[0] + on[1] + on[2]);
  assert.ok(drop > 20, `the darkening is visible, not a rounding artifact (dropped ${drop})`);

  // drying removes the darkening: with no wet left, knob on ≡ knob off
  // (compare dry-vs-dry — the damp SHEEN also leaves with the water, so the
  // pre-dry reading is not the right baseline)
  wc.dry();
  wc.wetDarken(0);
  const dryOff = readCenter();
  wc.wetDarken(1);
  const dryOn = readCenter();
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(dryOn[c] - dryOff[c]) <= 1,
      `after dry() the knob has nothing to darken (channel ${c}: ${dryOn[c]} vs ${dryOff[c]})`);
  }
}

console.log('wet-darken: OK — option, setter, state, preset, darkens while wet, fades on dry()');
