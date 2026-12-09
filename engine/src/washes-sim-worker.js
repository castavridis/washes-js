// washes-sim-worker.js — the simulation core, hosted in a worker.
//
// ENGINE_REVIEW P1#8: this is the worker-side half of the worker backend.
// It owns its own field arrays and a createSimCore instance, and speaks a
// small message protocol (init / live / step / upload / download / destroy)
// with SimStateArrays crossing as transferables. Runs identically under a
// browser `new Worker(url, { type: "module" })` and Node's worker_threads —
// the port adapter below abstracts the two.
//
// The host-side counterpart (washes-worker-backend.js) wraps this protocol
// in the SimBackend contract.

import { createSimCore } from './washes-sim-core.js';
import { allocState, packState, unpackState, stateTransferList } from './washes-state-codec.js';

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
  if (!parentPort) throw new Error('washes-sim-worker: no worker context (run inside a Worker)');
  return {
    post: (m, t) => parentPort.postMessage(m, t || []),
    on: (fn) => parentPort.on('message', fn),
    close: () => parentPort.close(),
  };
}

const port = await getPort();

let core = null;
let fields = null;
let dims = null;
let bindConsts = null;
// The live object is mutated in place by 'live'/'step' messages; the core
// re-reads it at every exported call, so updates apply with step granularity
// — the same visibility the in-process CPU backend has.
let live = null;
// v1.21 — per-mode texture brush noise fields (crayon/dryBrush/salt/
// splatter), uploaded via 'brushField' messages.
const brushFields = Object.create(null);

// v2.6 — CH pigment channels (default 3; from init.channels or the
// initial live.PIGMENTS length).
function makeFields(N, CH) {
  const F = () => new Float32Array(N);
  const planes = () => Array.from({ length: CH }, F);
  return {
    wet: F(), wet_tmp: F(), u: F(), v: F(), u_new: F(), v_new: F(),
    pressure: F(), paperH: F(), mask: F(),
    wetBlur: F(), wetBlurTmp: F(), wetBinary: F(), wetBlurLarge: F(),
    g: planes(), d: planes(), g_tmp: planes(),
  };
}

// v2.4 — glaze layering: the dried bands are allocated the first time the
// live state asks for 'glaze' or an uploaded state carries them. Live
// updates arrive with 'step' (and 'live'/'init'), so check at each. The
// core treats absent bands as mixed mode.
function ensureGlazeFields(force) {
  if (!fields || fields.fb) return;
  if (!force && !(live && live.layering === 'glaze')) return;
  const N = dims.N;
  const CH = fields.g.length;
  const F = () => new Float32Array(N);
  fields.fb = Array.from({ length: CH }, F);
  fields.ft = Array.from({ length: CH }, F);
  fields.fArm = new Uint8Array(N);
  if (core) core.refreshBindings();
}

port.on((msg) => {
  switch (msg.t) {
    case 'init': {
      dims = { GW: msg.GW, GH: msg.GH, N: msg.GW * msg.GH };
      bindConsts = msg.bindings;
      live = msg.live;
      const ch = msg.channels !== undefined
        ? msg.channels
        : live && live.PIGMENTS ? live.PIGMENTS.length : 3;
      fields = makeFields(dims.N, ch);
      core = createSimCore({
        bindings: () => ({ ...dims, ...bindConsts, ...fields }),
        live: () => live,
        markCanvasActive: () => {},
        // mask stamps report threshold-crossing cells; the worker owns its
        // live mask state, so expand it here (same logic as the host glue)
        commitMaskStamp: (rMinX, rMaxX, rMinY, rMaxY) => {
          live.maskActive = true;
          if (rMinX < live.maskRectMinX) live.maskRectMinX = rMinX;
          if (rMaxX > live.maskRectMaxX) live.maskRectMaxX = rMaxX;
          if (rMinY < live.maskRectMinY) live.maskRectMinY = rMinY;
          if (rMaxY > live.maskRectMaxY) live.maskRectMaxY = rMaxY;
        },
      });
      ensureGlazeFields();
      if (msg.generatePaper) core.generatePaper();
      port.post({ t: 'ready' });
      break;
    }
    case 'live': {
      Object.assign(live, msg.live);
      if (live.PIGMENTS && fields && live.PIGMENTS.length !== fields.g.length) {
        port.post({ t: 'error', error: 'live PIGMENTS length ' + live.PIGMENTS.length +
          ' does not match the worker\u2019s ' + fields.g.length +
          ' channels \u2014 recreate the worker to change the channel count' });
        break;
      }
      ensureGlazeFields();
      break;
    }
    case 'step': {
      if (msg.live) { Object.assign(live, msg.live); ensureGlazeFields(); }
      const n = msg.n == null ? 1 : msg.n;
      for (let i = 0; i < n; i++) core.simStep(msg.params);
      if (msg.id != null) port.post({ t: 'stepped', id: msg.id, n });
      break;
    }
    case 'brushField': {
      // v1.21 — texture brush noise fields, uploaded once per mode (and
      // re-uploaded on resolution change). Stamps reference them by mode
      // name so a grid-sized array doesn't ride along with every dab —
      // the same shape as the GPU handle's setBrushTexture.
      brushFields[msg.mode] = msg.field;
      if (msg.id != null) port.post({ t: 'brushFieldSet', id: msg.id, mode: msg.mode });
      break;
    }
    case 'stamp': {
      // v1.20 — resolved stamps (see washes-sim-core.js applyStamp). The
      // caller owns rect growth, so mirror the host's paintAt preamble.
      // v1.21 — texture stamps carry texture.mode; substitute the cached
      // noise field before handing the stamp to the core.
      for (const s of msg.stamps) {
        if (s.texture) {
          const field = brushFields[s.texture.mode];
          if (!field) {
            port.post({ t: 'error', error: `texture stamp for mode "${s.texture.mode}" before its brushField upload` });
            continue;
          }
          s.texture.field = field;
        }
        core.expandActiveRect(s.cx, s.cy, s.radius);
        core.applyStamp(s);
      }
      if (msg.id != null) port.post({ t: 'stamped', id: msg.id });
      break;
    }
    case 'upload': {
      ensureGlazeFields(!!(msg.state && msg.state.fixedBase));
      unpackState(msg.state, fields);
      // restored content is unknown to the rect tracker — start full and
      // let the next shrink scan tighten (same policy as the CPU adapter)
      core.setActiveRectFull();
      // v2.6.1 — and unknown to the channel-activity list: re-scan
      // (same policy as the host's _unpackSimState)
      core.recomputeChannelActivity();
      if (msg.id != null) port.post({ t: 'uploaded', id: msg.id });
      break;
    }
    case 'download': {
      const s = packState(fields, allocState(dims.N, { glaze: !!fields.fb, channels: fields.g.length }));
      port.post({ t: 'state', id: msg.id, state: s }, stateTransferList(s));
      break;
    }
    case 'destroy': {
      core = fields = null;
      port.post({ t: 'destroyed' });
      port.close();
      break;
    }
    default:
      port.post({ t: 'error', error: 'unknown message: ' + (msg && msg.t) });
  }
});

port.post({ t: 'booted' });
