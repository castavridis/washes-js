// worker-host.test.mjs — the v2.6.1 whole-engine worker mode.
//
// washes-worker-host.js runs a complete engine instance in a worker and
// proxies the API over messages; washes-worker-client.js is the worker
// side. Browsers hand the display over as an OffscreenCanvas; node has
// none, so here the init canvas is stripped and the engine renders to its
// mock surface — which still exercises everything that can break off the
// main thread: boot, the RPC contract, the running loop (setTimeout rAF
// pump), verbs mutating real sim state, events crossing back, teardown.
// Proves:
//   1. Guard rails: no Worker / no transferControlToOffscreen → clear
//      errors naming the fallback.
//   2. ready resolves with the worker instance's channels + grid dims.
//   3. RPC: call() resolves values and chainable self; grid() reaches the
//      cell-space surface; the $-sugar awaits; errors reject.
//   4. The loop runs in the worker: painted pigment is live (wetness
//      decays / sim advances without any host-side stepping).
//   5. Events cross: 'active' fires on a paint.
//   6. Pointer forwarding posts stroke()/penUp().
//   7. destroy() tears down both sides.
//
// Run: node tests/worker-host.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();
seedMathRandom(1);

const { createWorkerWashes } = await import(url.pathToFileURL(path.join(SRC, 'washes-worker-host.js')).href);

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 1. guard rails ────────────────────────────────────────────────────
{
  assert.throws(() => createWorkerWashes(document.createElement('div')),
    /Worker|transferControlToOffscreen/, 'refuses without Worker');
  ok('refuses clearly without Worker / transferControlToOffscreen');
}

// ── browser-Worker adapter over node worker_threads ──────────────────
// Strips the canvas from init (mock elements are not cloneable); the
// client then runs displayCanvas-less against its own mock surface.
const posted = [];
class BrowserishWorker {
  constructor(workerUrl) {
    this.w = new NodeWorker(workerUrl, { execArgv: [] });
    this.w.on('message', (d) => { if (this.onmessage) this.onmessage({ data: d }); });
  }
  postMessage(m) {
    posted.push(m);
    if (m && m.t === 'init') m = { ...m, canvas: null };
    this.w.postMessage(m);
  }
  terminate() { return this.w.terminate(); }
}
globalThis.Worker = BrowserishWorker;

// the mock canvas needs the one method the host checks for
const realCreate = global.document.createElement.bind(global.document);
global.document.createElement = (tag) => {
  const el = realCreate(tag);
  if (String(tag).toLowerCase() === 'canvas')
    el.transferControlToOffscreen = () => ({ width: 1, height: 1 });
  return el;
};

// ── 2–6. the full round trip ─────────────────────────────────────────
{
  const host = document.createElement('div');
  const wc = createWorkerWashes(host, {
    size: { width: 320, height: 240 },
    seed: 11,
    pigments: ['quinacridone-rose', 'hansa-yellow', 'cerulean-blue', 'burnt-umber', 'phthalo-green'],
  });
  const info = await wc.ready;
  assert.equal(info.channels, 5, 'worker instance carries the 5-pigment palette');
  assert.ok(info.grid.width > 0 && info.grid.height > 0, 'grid dims came back');
  ok(`ready: channels=${info.channels}, grid ${info.grid.width}×${info.grid.height}`);

  // RPC values, chainable self, $-sugar, grid surface, rejection
  assert.equal(await wc.call('channels'), 5, 'call() resolves a value');
  // the sheet starts damp — dry it and wait for the loop to settle, so
  // the 'active' transition below is a real idle → active edge
  const idleP = new Promise((res) => wc.on('idle', res));
  const chained = await wc.call('dry');
  assert.equal(chained, wc, 'chainable verb resolves the proxy');
  assert.equal(await wc.channels$(), 5, '$-sugar awaits the value');
  await assert.rejects(wc.call('noSuchVerb'), /no method/, 'unknown method rejects');
  ok('RPC: values, chainable self, $-sugar, clean rejection');

  // 4+5. the loop runs WORKER-side and events cross: the drying sheet
  // reaches 'idle' with no host stepping; a paint flips it 'active';
  // the wetness it deposited then decays.
  await idleP;
  ok("the worker's own loop settled the sheet ('idle' crossed)");
  const activeP = new Promise((res) => wc.on('active', res));
  wc.paint(0.5, 0.5, 0.08, 2, 0.9); // fire-and-forget sugar
  const cx = (info.grid.width / 2) | 0, cy = (info.grid.height / 2) | 0;
  const mid = await wc.grid('sample', cx, cy);
  assert.ok(mid.channels[2] > 0, 'grid sample sees the painted channel');
  await activeP;
  ok("events cross: 'active' fired on paint");
  const wetBefore = (await wc.grid('sample', cx, cy)).wetness;
  await sleep(700);
  const wetAfter = (await wc.grid('sample', cx, cy)).wetness;
  assert.ok(wetAfter < wetBefore,
    `the worker's own loop advances the sim (wetness ${wetBefore} → ${wetAfter})`);
  ok('the engine loop runs in the worker (sim advances with zero host work)');

  // 6. pointer forwarding
  const canvas = wc.canvas;
  const callsBefore = posted.filter((m) => m.t === 'call' && m.method === 'stroke').length;
  canvas.dispatchEvent({ type: 'pointerdown', clientX: 10, clientY: 10, pressure: 0.5, pointerId: 1 });
  canvas.dispatchEvent({ type: 'pointermove', clientX: 14, clientY: 12, pressure: 0.5, pointerId: 1 });
  canvas.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  const strokes = posted.filter((m) => m.t === 'call' && m.method === 'stroke').length - callsBefore;
  const penUps = posted.filter((m) => m.t === 'call' && m.method === 'penUp').length;
  assert.ok(strokes >= 2, 'pointer down+move forwarded as stroke()');
  assert.ok(penUps >= 1, 'pointer up forwarded as penUp()');
  ok('pointer input forwards as stroke()/penUp()');

  // 6b. v2.6.2 — resize RPC: the host forwards its element's new size;
  // the worker remeasures art-preservingly and reports the new grid.
  const gridBefore = await wc.call('state');
  const dims = await wc.resize(900, 500);
  assert.ok(dims.gridWidth > 0 && dims.gridHeight > 0, 'resize reports the new grid');
  assert.ok(
    dims.gridWidth !== gridBefore.gridWidth || dims.gridHeight !== gridBefore.gridHeight,
    `resize changed the grid (${gridBefore.gridWidth}×${gridBefore.gridHeight} → ${dims.gridWidth}×${dims.gridHeight})`,
  );
  const midAfter = await wc.grid('sample',
    (dims.gridWidth / 2) | 0, (dims.gridHeight / 2) | 0);
  assert.ok(midAfter.channels[2] > 0, 'the painting survived the resize (preserving remeasure)');
  ok('resize RPC: grid follows the host size, painting preserved');

  // 6c. v2.6.2 — export RPC: node's mock canvases have no convertToBlob,
  // so the honest degraded path is a clean rejection naming the need.
  await assert.rejects(wc.exportImage(), /convertToBlob/,
    'export without OffscreenCanvas rejects cleanly');
  ok('export RPC: degrades to a clean rejection outside browser workers');

  // 7. teardown
  wc.destroy();
  await assert.rejects(wc.call('channels'), /destroyed/, 'calls after destroy reject');
  await sleep(350); // let the backstop terminate() run so node can exit
  ok('destroy() tears down and later calls reject');
}

console.log(`\nworker-host: all ${passed} checks passed`);
process.exit(0);
