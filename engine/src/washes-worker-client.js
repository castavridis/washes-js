// washes-worker-client.js — the WHOLE engine, hosted in a worker.
//
// v2.6.1 (ENGINE_REVIEW P1#8, part two). Where washes-sim-worker.js hosts
// only the extracted sim core behind the SimBackend protocol, this file
// hosts a complete engine instance — sim, verbs, KM render and all — so a
// page can take every millisecond of watercolor work off its main thread.
// The display canvas is an OffscreenCanvas the page transferred over
// (transferControlToOffscreen()); the engine renders into it directly, so
// NO pixel data ever crosses the thread boundary — the compositor picks
// the frames up from the worker's rendering.
//
// The host-side counterpart (washes-worker-host.js) creates the worker,
// transfers the canvas, and wraps this file's message protocol in a small
// async proxy. Protocol (all messages tagged by `t`):
//   init    {width, height, dpr?, canvas?, options?} → ready {channels,…}
//   call    {id, method, args} → ret {id, value | self | error}
//   resize  {id, width, height, dpr?} → ret {id, value:{gridWidth,gridHeight}}
//           (v2.6.2 — the host element lives page-side; this forwards its
//           new size onto the headless stub and remeasure()s, preserving)
//   export  {id, opts?}        → ret {id, value: Blob} (v2.6.2 — PNG via
//           OffscreenCanvas.convertToBlob; browser workers only)
//   sub     {name}             → event {name, detail} (per emission)
//   destroy                    → destroyed (and the worker closes)
//
// Runs identically under a browser `new Worker(url, {type:'module'})` and
// Node's worker_threads (the node path backs canvases with the same mock
// surface the engine's own headless shim uses — there are no pixels to
// show in node, but the full engine, loop included, runs for tests).
//
// Not available over the proxy, stated honestly: the wetness heatmap
// overlay and cursor preview (DOM overlays; there is no DOM here), and
// engine-native pointer handling (the host forwards pointer input as
// stroke()/penUp() calls instead). exportImage crosses as the dedicated
// 'export' message (v2.6.2): the engine's own verb needs toDataURL, which
// an OffscreenCanvas lacks, so the client answers with convertToBlob.

// ---- port adapter: browser worker global vs node worker_threads ----
async function getPort() {
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function'
      && typeof window === 'undefined') {
    return {
      post: (m, t) => self.postMessage(m, t || []),
      on: (fn) => { self.onmessage = (e) => fn(e.data); },
      close: () => self.close(),
    };
  }
  const { parentPort } = await import('node:worker_threads');
  if (!parentPort) throw new Error('washes-worker-client: no worker context (run inside a Worker)');
  return {
    post: (m, t) => parentPort.postMessage(m, t || []),
    on: (fn) => parentPort.on('message', fn),
    close: () => parentPort.close(),
  };
}

// ---- worker environment ----
// The engine's own _ensureHeadlessEnvironment() would install mock
// canvases whose contexts draw nothing. In a browser worker we want REAL
// surfaces (OffscreenCanvas) for every canvas the engine creates — the
// render path draws its grid-resolution frame on an internal canvas and
// scales it onto the display one — so install a document that hands out
// OffscreenCanvas-backed elements BEFORE the engine module loads.
function makeStubEl(tag) {
  return {
    tagName: (tag || 'div').toUpperCase(),
    attributes: {}, children: [], childNodes: [], style: {}, dataset: {},
    parentNode: null, parentElement: null,
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    setAttribute(n, v) { this.attributes[n] = String(v); },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attributes, n) ? this.attributes[n] : null; },
    appendChild(c) { this.children.push(c); c.parentNode = this; c.parentElement = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    replaceChildren() { this.children = []; },
    addEventListener() {}, removeEventListener() {},
    dispatchEvent() { return true; },
    setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect() {
      const w = parseFloat(this.style.width) || 1080;
      const h = parseFloat(this.style.height) || 900;
      return { left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 };
    },
    querySelector() { return null; }, querySelectorAll() { return []; },
  };
}

function makeMockCanvas() {
  const el = makeStubEl('canvas');
  el.width = 1; el.height = 1;
  el.toDataURL = () => 'data:image/png;base64,';
  el.getContext = (t) => {
    if (t !== '2d') return null;
    return {
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData() {}, drawImage() {}, clearRect() {}, fillRect() {}, fillText() {},
      measureText() { return { width: 50 }; },
      save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
      imageSmoothingEnabled: true, imageSmoothingQuality: 'high',
      fillStyle: '', strokeStyle: '', font: '', textBaseline: '', textAlign: '',
      globalAlpha: 1, globalCompositeOperation: 'source-over',
    };
  };
  return el;
}

/** Dress a real OffscreenCanvas in the element surface the engine touches. */
function adoptOffscreen(oc) {
  oc.style = {};
  oc.dataset = {};
  oc.classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } };
  oc.addEventListener = () => {};
  oc.removeEventListener = () => {};
  oc.setAttribute = () => {};
  oc.getAttribute = () => null;
  oc.setPointerCapture = () => {};
  oc.releasePointerCapture = () => {};
  oc.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: oc.width, bottom: oc.height, width: oc.width, height: oc.height, x: 0, y: 0 });
  return oc;
}

function installWorkerEnvironment() {
  if (typeof document !== 'undefined') return;
  const g = globalThis;
  const hasOffscreen = typeof OffscreenCanvas !== 'undefined';
  const makeCanvas = () =>
    hasOffscreen ? adoptOffscreen(new OffscreenCanvas(1, 1)) : makeMockCanvas();
  const body = makeStubEl('body');
  g.document = {
    body,
    createElement: (t) => (String(t).toLowerCase() === 'canvas' ? makeCanvas() : makeStubEl(t)),
    createElementNS: (ns, t) => makeStubEl(t),
    getElementById: () => null,
    querySelectorAll: () => [],
    documentElement: { style: { setProperty() {} }, dataset: {} },
  };
  // Browser dedicated workers have real requestAnimationFrame; node (and
  // older browsers) get a setTimeout pump so the engine's loop still runs.
  if (typeof g.requestAnimationFrame === 'undefined') {
    g.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
    g.cancelAnimationFrame = (id) => clearTimeout(id);
  }
  g.window = g.window || {
    innerWidth: 1080, innerHeight: 900,
    devicePixelRatio: (g._washesDpr || 1),
    addEventListener() {},
    location: { search: '' },
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  if (typeof g.navigator === 'undefined') {
    try {
      Object.defineProperty(g, 'navigator', {
        value: { maxTouchPoints: 0 }, configurable: true, writable: true,
      });
    } catch (_) { /* older engines */ }
  }
  if (typeof g.CustomEvent === 'undefined') {
    g.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
  }
  if (typeof g.Image === 'undefined') g.Image = function () {};
}

const port = await getPort();

let wc = null;

port.on(async (msg) => {
  switch (msg.t) {
    case 'init': {
      try {
        if (msg.dpr) globalThis._washesDpr = msg.dpr;
        installWorkerEnvironment();
        const { Washes } = await import('./index.js');
        const options = { ...(msg.options || {}) };
        if (msg.canvas) options.displayCanvas = adoptOffscreen(msg.canvas);
        wc = Washes.createHeadless({
          width: msg.width, height: msg.height, ...options,
        });
        port.post({
          t: 'ready',
          channels: wc.channels(),
          grid: { width: wc.grid.width, height: wc.grid.height },
        });
      } catch (e) {
        port.post({ t: 'initerror', error: String((e && e.message) || e) });
      }
      break;
    }
    case 'call': {
      if (!wc) { port.post({ t: 'ret', id: msg.id, error: 'not initialized' }); break; }
      try {
        const fn = wc[msg.method];
        if (typeof fn !== 'function')
          throw new Error(`washes worker: no method "${msg.method}" on the instance`);
        const v = fn.apply(wc, msg.args || []);
        if (v === wc) port.post({ t: 'ret', id: msg.id, self: true });
        else {
          // Only serializable returns cross; a non-cloneable value (rare —
          // DOM nodes, functions) degrades to undefined with a flag.
          try { port.post({ t: 'ret', id: msg.id, value: v }); }
          catch (_) { port.post({ t: 'ret', id: msg.id, nonserializable: true }); }
        }
      } catch (e) {
        port.post({ t: 'ret', id: msg.id, error: String((e && e.message) || e) });
      }
      break;
    }
    case 'gridcall': {
      // grid.* verbs (cell-space surface) — same contract as 'call'.
      if (!wc) { port.post({ t: 'ret', id: msg.id, error: 'not initialized' }); break; }
      try {
        const fn = wc.grid[msg.method];
        if (typeof fn !== 'function')
          throw new Error(`washes worker: no method "grid.${msg.method}"`);
        const v = fn.apply(wc.grid, msg.args || []);
        if (v === wc || v === wc.grid) port.post({ t: 'ret', id: msg.id, self: true });
        else port.post({ t: 'ret', id: msg.id, value: v });
      } catch (e) {
        port.post({ t: 'ret', id: msg.id, error: String((e && e.message) || e) });
      }
      break;
    }
    case 'resize': {
      // v2.6.2 — the page-side host element is unreachable from here, so
      // the host forwards its new CSS size and we remeasure to it
      // (art-preserving rebuild; the engine resizes the transferred
      // display canvas itself).
      if (!wc) { port.post({ t: 'ret', id: msg.id, error: 'not initialized' }); break; }
      try {
        if (msg.dpr) {
          globalThis._washesDpr = msg.dpr;
          if (globalThis.window) globalThis.window.devicePixelRatio = msg.dpr;
        }
        // createHeadless pins its size at create; remeasure({size}) is the
        // v2.6.2 override for exactly this (hosts the engine can't measure).
        wc.remeasure({ size: { width: msg.width, height: msg.height } });
        port.post({
          t: 'ret', id: msg.id,
          value: { gridWidth: wc.grid.width, gridHeight: wc.grid.height },
        });
      } catch (e) {
        port.post({ t: 'ret', id: msg.id, error: String((e && e.message) || e) });
      }
      break;
    }
    case 'export': {
      // v2.6.2 — exportImage across the thread boundary. The display
      // canvas is an OffscreenCanvas: no toDataURL, but convertToBlob
      // exists in browser workers and a Blob is structured-cloneable.
      if (!wc) { port.post({ t: 'ret', id: msg.id, error: 'not initialized' }); break; }
      try {
        const c = wc.canvas;
        if (!c || typeof c.convertToBlob !== 'function')
          throw new Error('washes worker: export needs OffscreenCanvas.convertToBlob (browser worker only)');
        const blob = await c.convertToBlob({
          type: (msg.opts && msg.opts.type) || 'image/png',
          quality: msg.opts && msg.opts.quality,
        });
        port.post({ t: 'ret', id: msg.id, value: blob });
      } catch (e) {
        port.post({ t: 'ret', id: msg.id, error: String((e && e.message) || e) });
      }
      break;
    }
    case 'sub': {
      if (!wc) break;
      wc.on(msg.name, (detail) => {
        try { port.post({ t: 'event', name: msg.name, detail }); }
        catch (_) { port.post({ t: 'event', name: msg.name, detail: null }); }
      });
      break;
    }
    case 'destroy': {
      try { if (wc) wc.destroy(); } catch (_) { /* tearing down anyway */ }
      wc = null;
      port.post({ t: 'destroyed' });
      port.close();
      break;
    }
    default:
      port.post({ t: 'error', error: 'unknown message: ' + (msg && msg.t) });
  }
});

port.post({ t: 'booted' });
