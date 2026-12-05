// mobile-paint.test.mjs — unit tests for demos/mobile-paint.js (the shared
// mobile paint-pointer support: pressure mapping, palm rejection,
// first-touch-wins, gyro tilt math). Plain node, no deps:
//   node demos/tests/mobile-paint.test.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const WM = require('../mobile-paint.js');

let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log('  ok — ' + name); }

// ---- pressureFromEvent -----------------------------------------------------
t('pen pressure passes through', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'pen', pressure: 0.33 }), 0.33);
});
t('pen with no reading falls back', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'pen', pressure: 0 }), WM.FALLBACK_PRESS);
});
t('mouse gets the fallback (spec pins mouse at 0.5 while down)', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'mouse', pressure: 0.5 }), WM.FALLBACK_PRESS);
});
t('touch with real force (iOS) uses it', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'touch', pressure: 0.82 }), 0.82);
});
t('touch at the 0.5 unknown-sentinel with no contact size falls back', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'touch', pressure: 0.5, width: 6 }), WM.FALLBACK_PRESS);
});
t('touch contact width stands in for force (Android)', () => {
  const soft = WM.pressureFromEvent({ pointerType: 'touch', pressure: 0.5, width: 12 });
  const hard = WM.pressureFromEvent({ pointerType: 'touch', pressure: 0.5, width: 30 });
  assert.ok(soft > 0 && soft < hard && hard <= 1, `soft ${soft} < hard ${hard}`);
});
t('pressure clamps to 1', () => {
  assert.equal(WM.pressureFromEvent({ pointerType: 'pen', pressure: 1.5 }), 1);
});

// ---- isPalm ----------------------------------------------------------------
t('palm-width touch contacts are palms', () => {
  assert.equal(WM.isPalm({ pointerType: 'touch', width: 48, height: 20 }), true);
  assert.equal(WM.isPalm({ pointerType: 'touch', width: 12, height: 12 }), false);
});
t('a wide pen or mouse is never a palm', () => {
  assert.equal(WM.isPalm({ pointerType: 'pen', width: 60 }), false);
  assert.equal(WM.isPalm({ pointerType: 'mouse', width: 60 }), false);
});

// ---- pressMod --------------------------------------------------------------
t('pressMod is neutral (≈1.0) at the desktop fallback press', () => {
  const m = WM.pressMod(WM.FALLBACK_PRESS);
  assert.ok(Math.abs(m.strength - 1) < 0.02, 'strength ' + m.strength);
  assert.ok(Math.abs(m.radius - 1) < 0.02, 'radius ' + m.radius);
});
t('pressMod swings monotonically with press', () => {
  const lo = WM.pressMod(0.1), hi = WM.pressMod(1);
  assert.ok(lo.strength < hi.strength && lo.radius < hi.radius);
});

// ---- paintPointer: first-touch-wins + palm filter --------------------------
function fakeHost() {
  const ls = {};
  return {
    addEventListener(k, f) { ls[k] = f; },
    removeEventListener(k) { delete ls[k]; },
    setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
    fire(k, e) { ls[k] && ls[k](e); },
  };
}
t('one painting pointer at a time; palms never paint; cancel ends cleanly', () => {
  const host = fakeHost();
  const log = [];
  WM.paintPointer(host, {
    down(p, e) { log.push('down:' + e.pointerId); },
    move(p, e) { log.push('move:' + e.pointerId); },
    up() { log.push('up'); },
  });
  const touch = (id, over) => ({ pointerId: id, pointerType: 'touch', width: 10, height: 10, clientX: 50, clientY: 50, ...over });
  host.fire('pointerdown', touch(7, { width: 50 }));            // palm — ignored
  host.fire('pointerdown', touch(1));                           // paints
  host.fire('pointerdown', touch(2));                           // second finger — ignored
  host.fire('pointermove', touch(2));                           // not the painting finger
  host.fire('pointermove', touch(1));                           // paints
  host.fire('pointerup', touch(2));                             // not ours — stroke survives
  host.fire('pointermove', touch(1));                           // still painting
  host.fire('pointercancel', touch(1));                         // ends
  host.fire('pointermove', touch(1));                           // stroke over — ignored
  assert.deepEqual(log, ['down:1', 'move:1', 'move:1', 'up']);
});
t('normalized coordinates and press ride along', () => {
  const host = fakeHost();
  let got = null;
  WM.paintPointer(host, { down(p) { got = p; }, move() {}, up() {} });
  host.fire('pointerdown', { pointerId: 1, pointerType: 'pen', pressure: 0.4, clientX: 25, clientY: 75 });
  assert.equal(got.nx, 0.25); assert.equal(got.ny, 0.75); assert.equal(got.press, 0.4);
});
t('accept() gates the stroke before it starts', () => {
  const host = fakeHost();
  let downs = 0;
  WM.paintPointer(host, { accept: () => false, down() { downs++; }, move() {}, up() {} });
  host.fire('pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 1, clientY: 1 });
  assert.equal(downs, 0);
});

// ---- tiltGravity: the beta/gamma → page-vector math ------------------------
async function withFakeWindow(orientationAngle, fn) {
  const listeners = {};
  globalThis.window = {
    DeviceOrientationEvent: function () {},
    addEventListener(k, f) { listeners[k] = f; },
    removeEventListener(k) { delete listeners[k]; },
  };
  globalThis.screen = { orientation: { angle: orientationAngle } };
  try { return await fn((e) => listeners.deviceorientation(e)); }
  finally { delete globalThis.window; delete globalThis.screen; }
}
await t('flat device → zero tilt; vertical (beta 90) → straight down the screen', async () => {
  await withFakeWindow(0, async (fire) => {
    const got = [];
    const tg = WM.tiltGravity((g) => got.push(g));
    assert.equal(await tg.start(), true);
    fire({ beta: 0, gamma: 0 });
    fire({ beta: 90, gamma: 0 });
    tg.stop();
    assert.ok(got[0].mag < 1e-9, 'flat mag ' + got[0].mag);
    assert.ok(Math.abs(got[1].y - 1) < 1e-9 && Math.abs(got[1].x) < 1e-9, 'vertical ' + JSON.stringify(got[1]));
  });
});
await t('right edge dipped 30° pulls +x with mag sin(30°)', async () => {
  await withFakeWindow(0, async (fire) => {
    let g = null;
    const tg = WM.tiltGravity((v) => { g = v; });
    await tg.start();
    fire({ beta: 0, gamma: 30 });
    tg.stop();
    assert.ok(Math.abs(g.x - 0.5) < 1e-9 && Math.abs(g.y) < 1e-9 && Math.abs(g.mag - 0.5) < 1e-9, JSON.stringify(g));
  });
});
await t('landscape (screen rotated 90°) remaps the device vector to page coords', async () => {
  await withFakeWindow(90, async (fire) => {
    let g = null;
    const tg = WM.tiltGravity((v) => { g = v; });
    await tg.start();
    fire({ beta: 90, gamma: 0 }); // device-frame "down the device screen"
    tg.stop();
    // rotated screen: the same physical pull lands on the page's x axis
    assert.ok(Math.abs(g.mag - 1) < 1e-9 && Math.abs(Math.abs(g.x) - 1) < 1e-9, JSON.stringify(g));
  });
});
await t('tiltGravity.start resolves false with no DeviceOrientationEvent', async () => {
  const tg = WM.tiltGravity(() => {});
  assert.equal(await tg.start(), false);
});

console.log(passed + ' tests passed');
