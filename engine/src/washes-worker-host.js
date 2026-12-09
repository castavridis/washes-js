// washes-worker-host.js — run the whole engine in a Web Worker.
//
// v2.6.1 (ENGINE_REVIEW P1#8, part two; the sim-only half lives in
// washes-worker-backend.js). createWorkerWashes(targetEl, options) mounts
// a canvas in targetEl exactly like create(), transfers it to a module
// worker running washes-worker-client.js, and returns a thin ASYNC proxy
// over the instance living there. Every millisecond of watercolor work —
// sim steps, the KM render, paper generation — leaves the main thread;
// frames reach the screen through the transferred OffscreenCanvas with no
// pixel copies. Heavy palettes (the 12-channel CPU path) stop competing
// with the page for frame time: scrolling and typing stay at full rate
// however hard the sheet is working.
//
// The proxy, stated honestly:
//   - wc.call('verb', …args) → Promise of the return value. Chainable
//     verbs resolve with the proxy itself, so `await wc.call('dry')`
//     works, but SYNCHRONOUS chaining (`wc.paint(…).dry()`) does not —
//     the instance is in another thread.
//   - wc.grid('paint', gx, gy, …) → Promise (the grid.* surface).
//   - Sugar: any instance method is also a direct property —
//     `wc.paint(0.5, 0.5, 0.05, 2, 0.8)` posts fire-and-forget order-
//     preserved; append `$` to await the value: `await wc.channels$()`.
//   - wc.on(name, cb) subscribes to engine events ('ready', 'idle',
//     'dry', 'perflevel', 'simsteps', …); returns an unsubscribe.
//   - wc.ready resolves after the worker's instance exists (with
//     {channels, grid}); wc.canvas is the mounted element; wc.destroy()
//     tears both sides down.
//   - wc.resize(width, height) forwards a host-size change (the worker
//     can't observe the page DOM); wc.exportImage(opts) resolves a Blob
//     rendered worker-side via convertToBlob (both v2.6.2).
//   - Not available: the wetness heatmap / cursor overlays (no DOM in
//     the worker) and engine-native pointer handling — with
//     options.pointer !== false this file forwards pointer input as
//     stroke()/penUp() calls, the same surface the public API offers.
//
// Requirements: module workers + transferControlToOffscreen (every
// evergreen browser). Throws early where they're missing so a caller can
// fall back to Washes.create().

export function createWorkerWashes(targetEl, options = {}) {
  if (typeof Worker === 'undefined')
    throw new Error('washes worker host: no Worker in this environment — use Washes.create()');
  const canvas = document.createElement('canvas');
  if (typeof canvas.transferControlToOffscreen !== 'function')
    throw new Error('washes worker host: no transferControlToOffscreen — use Washes.create()');

  // Mount exactly like create() does (washes.js canvas setup), so worker
  // mode is a drop-in: absolute fill, host promoted to a containing block.
  canvas.style.cssText =
    'display:block;position:absolute;inset:0;width:100%;height:100%;' +
    'touch-action:none;cursor:none;';
  targetEl.appendChild(canvas);
  try {
    const cs = window.getComputedStyle(targetEl);
    if (!cs.position || cs.position === 'static') targetEl.style.position = 'relative';
    if (!cs.overflow || cs.overflow === 'visible') targetEl.style.overflow = 'hidden';
  } catch (_) { /* no layout engine — harmless */ }

  const rect = targetEl.getBoundingClientRect();
  const width = (options.size && +options.size.width > 0) ? +options.size.width : rect.width || 640;
  const height = (options.size && +options.size.height > 0) ? +options.size.height : rect.height || 360;

  const off = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL('./washes-worker-client.js', import.meta.url), { type: 'module' });

  // displayCanvas/pointer/size are host-side concerns; everything else
  // (pigments, layering, seed, adaptiveSteps, …) rides through untouched.
  const { pointer, size, ...workerOptions } = options;
  worker.postMessage({
    t: 'init',
    width, height,
    dpr: (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1,
    canvas: off,
    options: workerOptions,
  }, [off]);

  let nextId = 1;
  const pending = new Map();         // id → {resolve, reject}
  const listeners = Object.create(null); // event name → cb[]
  const subscribed = new Set();
  let destroyed = false;

  let readyResolve, readyReject;
  const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
  ready.catch(() => {}); // surfaced per-call too; don't demand a .catch

  worker.onmessage = (e) => {
    const msg = e.data;
    switch (msg.t) {
      case 'ready': readyResolve({ channels: msg.channels, grid: msg.grid }); break;
      case 'initerror': readyReject(new Error(msg.error)); break;
      case 'ret': {
        const p = pending.get(msg.id);
        if (!p) break;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else if (msg.self) p.resolve(api);
        else p.resolve(msg.value);
        break;
      }
      case 'event': {
        const l = listeners[msg.name];
        if (l) for (const cb of l.slice()) {
          try { cb(msg.detail || {}); } catch (err) { console.error('washes worker on(\'' + msg.name + '\') listener threw', err); }
        }
        break;
      }
      case 'error': console.warn('washes worker:', msg.error); break;
      default: break; // 'booted', 'destroyed'
    }
  };

  function post(kind, method, args) {
    if (destroyed) return Promise.reject(new Error('washes worker host: destroyed'));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ t: kind, id, method, args });
    });
  }
  // v2.6.2 — messages with their own fields (resize, export).
  function postRaw(msg) {
    if (destroyed) return Promise.reject(new Error('washes worker host: destroyed'));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id });
    });
  }

  // ---- pointer forwarding (default on, like create()) ----
  // Engine-native pointer handling lives with the instance; across the
  // thread boundary the public stroke()/penUp() surface carries input
  // instead. Normalized coords, pressure passed through where present.
  let detachPointer = null;
  if (pointer !== false) {
    const toNorm = (ev) => {
      const r = canvas.getBoundingClientRect();
      return {
        nx: r.width > 0 ? (ev.clientX - r.left) / r.width : 0,
        ny: r.height > 0 ? (ev.clientY - r.top) / r.height : 0,
      };
    };
    let down = false;
    const onDown = (ev) => {
      down = true;
      try { canvas.setPointerCapture(ev.pointerId); } catch (_) { /* capture is best-effort */ }
      const { nx, ny } = toNorm(ev);
      post('call', 'stroke', [nx, ny, ev.pressure > 0 ? { pressure: ev.pressure } : {}]).catch(() => {});
    };
    const onMove = (ev) => {
      if (!down) return;
      const { nx, ny } = toNorm(ev);
      post('call', 'stroke', [nx, ny, ev.pressure > 0 ? { pressure: ev.pressure } : {}]).catch(() => {});
    };
    const onUp = () => {
      if (!down) return;
      down = false;
      post('call', 'penUp', []).catch(() => {});
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    detachPointer = () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
    };
  }

  const base = {
    ready,
    canvas,
    worker,
    /** Invoke an instance method; resolves with its return value (or this proxy for chainable verbs). */
    call: (method, ...args) => post('call', method, args),
    /** Invoke a grid.* method (cell-space surface). */
    grid: (method, ...args) => post('gridcall', method, args),
    /**
     * v2.6.2 — resize the worker instance to the host's new CSS size
     * (art-preserving remeasure; the engine resizes the transferred
     * canvas itself). The engine can't observe the page's DOM, so hosts
     * forward size changes here. Resolves {gridWidth, gridHeight}.
     */
    resize: (width, height) =>
      postRaw({
        t: 'resize', width, height,
        dpr: (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1,
      }),
    /**
     * v2.6.2 — export the painting as a Blob (PNG by default), rendered
     * worker-side via OffscreenCanvas.convertToBlob. Shadows the engine
     * verb, which needs toDataURL and cannot run on an OffscreenCanvas.
     */
    exportImage: (opts) => postRaw({ t: 'export', opts }),
    on(name, cb) {
      (listeners[name] = listeners[name] || []).push(cb);
      if (!subscribed.has(name) && !destroyed) {
        subscribed.add(name);
        worker.postMessage({ t: 'sub', name });
      }
      return () => {
        const l = listeners[name];
        if (l) {
          const i = l.indexOf(cb);
          if (i >= 0) l.splice(i, 1);
        }
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (detachPointer) detachPointer();
      try { worker.postMessage({ t: 'destroy' }); } catch (_) { /* already gone */ }
      // The worker closes itself on 'destroy'; terminate as a backstop.
      setTimeout(() => { try { worker.terminate(); } catch (_) { /* done */ } }, 250);
      for (const p of pending.values()) p.reject(new Error('washes worker host: destroyed'));
      pending.clear();
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
  };

  // Sugar: any other property is an instance method. Bare name posts
  // fire-and-forget (order preserved by the message queue) and returns
  // the proxy; a trailing `$` awaits the value.
  const api = new Proxy(base, {
    get(target, prop) {
      if (prop in target || typeof prop !== 'string') return target[prop];
      if (prop === 'then') return undefined; // the proxy is not a thenable
      if (prop.endsWith('$')) {
        const method = prop.slice(0, -1);
        return (...args) => post('call', method, args);
      }
      return (...args) => {
        post('call', prop, args).catch((e) => console.warn('washes worker:', prop + '():', e.message));
        return api;
      };
    },
  });
  return api;
}
