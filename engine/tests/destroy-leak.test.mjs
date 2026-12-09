// destroy-leak.test.mjs — destroy() must disconnect the host ResizeObserver.
//
// Every create() starts a ResizeObserver on the host element (the host-size
// safety watch). If destroy() does not disconnect it, the observer keeps
// observing the host for the page's whole life and its callback closure
// retains the entire instance scope — every grid Float32Array, the WebGL
// context, the GPU sim handle — so each create()/destroy() cycle (SPA nav,
// hot-reload, remounting hero) leaks a full instance. This was the 2.3.1
// fix, re-made on the 2.6 engine; this test pins it.
//
// The DOM shim has no ResizeObserver (the lib then takes its rAF fallback),
// so this test installs a tracking one BEFORE loading the lib and counts:
// after N create/destroy cycles, every constructed observer must have been
// disconnected and nothing may still be observing.
//
// Run: node tests/destroy-leak.test.mjs

import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { makeEl, installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();
seedMathRandom(1);

const live = new Set();
let constructed = 0;
let observes = 0;
let disconnects = 0;

global.ResizeObserver = class TrackingResizeObserver {
  constructor(cb) {
    this._cb = cb;
    constructed++;
  }
  observe() {
    observes++;
    live.add(this);
  }
  disconnect() {
    disconnects++;
    live.delete(this);
  }
};

const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);

const CYCLES = 5;
for (let i = 0; i < CYCLES; i++) {
  const wc = Washes.create(makeEl('div'));
  wc.destroy();
}

let failed = false;
function check(cond, msg) {
  if (!cond) {
    failed = true;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}

check(constructed === CYCLES,
  `expected ${CYCLES} observers constructed (one per create), got ${constructed}`);
check(observes === CYCLES,
  `expected ${CYCLES} observe() calls, got ${observes}`);
check(disconnects === observes,
  `every observe() must be matched by a disconnect(): ${observes} observed, ${disconnects} disconnected`);
check(live.size === 0,
  `${live.size} observer(s) still observing after destroy() — instance leak`);

// destroy() must also be idempotent about the observer (second call no-ops).
const wc2 = Washes.create(makeEl('div'));
wc2.destroy();
const before = disconnects;
wc2.destroy();
check(disconnects === before,
  `second destroy() must not double-disconnect (got ${disconnects}, expected ${before})`);
check(live.size === 0, `observer re-live after double destroy()`);

if (failed) {
  console.error('destroy-leak: FAIL');
  process.exit(1);
}
console.log(
  `destroy-leak: OK — ${CYCLES} create/destroy cycles: ` +
  `${observes} observe() matched by ${disconnects} disconnect(), live observers 0`);
