// cube-gravity-main.js — the gravity cube. Six live Washes sheets ARE the
// faces of a 3D cube; each starts loaded with its own wet pigment. World
// gravity is projected into every face's own UV frame each frame
// (gravityVector(g·u, g·v)), so tipping the cube makes the paint run — and
// when a run reaches a face's downhill edge, edgeMode('gravity') drains it
// there while the demo samples the escaping strip and paints the flux onto
// the adjacent face at the matched spot, water included. Pigment literally
// pours around corners. All six sims share one 6-channel palette (v2.6
// N-channels), so a face can carry every neighbour's color at once.
import * as THREE from 'three';

const CUBE_S = 0.8;                 // cube edge length, world units
const SIM_PX = 216;                 // each face sheet is SIM_PX × SIM_PX
const PIGMENTS = [
  'cadmium-red', 'quinacridone-rose', 'hansa-yellow',
  'phthalo-green', 'french-ultramarine', 'brilliant-orange',
];
const FACE_NAME = ['red', 'rose', 'yellow', 'green', 'blue', 'orange'];

// --- face frames -------------------------------------------------------------
// Each face carries an orthonormal UV frame in CUBE-LOCAL space:
//   U = canvas-right, V = canvas-DOWN (the engine's y+ convention), N = out.
// V = U×N makes the displayed texture agree with the frame (plane basis
// below is x=U, y=−V, z=N, a right-handed triad). Side faces pick U so that
// V = local −y: at identity rotation their canvas-down IS world-down.
const NORMALS = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];
const FACES = NORMALS.map((n) => {
  const N = new THREE.Vector3(...n);
  const U = Math.abs(N.y) > 0.5
    ? new THREE.Vector3(1, 0, 0)                                  // top/bottom
    : new THREE.Vector3().crossVectors(N, new THREE.Vector3(0, -1, 0)); // sides
  const V = new THREE.Vector3().crossVectors(U, N); // canvas-down, cube space
  return { N, U, V };
});

// cube-local position of a face's canvas point (u right, v down, both 0..1)
function faceP(f, u, v, out) {
  return out.copy(f.N).multiplyScalar(CUBE_S / 2)
    .addScaledVector(f.U, (u - 0.5) * CUBE_S)
    .addScaledVector(f.V, (v - 0.5) * CUBE_S);
}

// --- edges + adjacency -------------------------------------------------------
// Edge param t runs 0→1; outward normal is in UV space. pt(t) → (u, v).
const EDGES = [
  { name: 'top', n: [0, -1], pt: (t) => [t, 0] },
  { name: 'right', n: [1, 0], pt: (t) => [1, t] },
  { name: 'bottom', n: [0, 1], pt: (t) => [t, 1] },
  { name: 'left', n: [-1, 0], pt: (t) => [0, t] },
];
// For every (face, edge), find the (face, edge) that shares the same two
// cube-space corners — and whether the shared edge runs the other way.
// Geometry decides; no hand-written table to get wrong.
const ADJ = (() => {
  const _a = new THREE.Vector3(), _b = new THREE.Vector3();
  const ends = [];
  for (let fi = 0; fi < 6; fi++) {
    ends.push(EDGES.map((e) => {
      const [u0, v0] = e.pt(0), [u1, v1] = e.pt(1);
      return [faceP(FACES[fi], u0, v0, new THREE.Vector3()).toArray(),
        faceP(FACES[fi], u1, v1, new THREE.Vector3()).toArray()];
    }));
  }
  const same = (p, q) => _a.set(...p).sub(_b.set(...q)).lengthSq() < 1e-8;
  const adj = [];
  for (let fi = 0; fi < 6; fi++) {
    adj.push(EDGES.map((_, ei) => {
      const [A, B] = ends[fi][ei];
      for (let gi = 0; gi < 6; gi++) {
        if (gi === fi) continue;
        for (let hi = 0; hi < 4; hi++) {
          const [C, D] = ends[gi][hi];
          if (same(A, C) && same(B, D)) return { face: gi, edge: hi, flip: false };
          if (same(A, D) && same(B, C)) return { face: gi, edge: hi, flip: true };
        }
      }
      throw new Error(`face ${fi} edge ${ei}: no neighbour found`);
    }));
  }
  return adj;
})();

// --- the six sheets ----------------------------------------------------------
const bank = document.getElementById('simbank');
const sims = [];
for (let fi = 0; fi < 6; fi++) {
  const host = document.createElement('div');
  host.style.cssText = `position:relative; width:${SIM_PX}px; height:${SIM_PX}px;`;
  bank.appendChild(host);
  const wc = window.Washes.create(host, {
    seed: 40 + fi,
    pointer: false,
    gpu: false,
    canvasScale: 1,
    size: { width: SIM_PX, height: SIM_PX },
    pigments: PIGMENTS,
    qualityHint: 'auto-mobile',
  });
  wc.wetDarken(0.5);
  wc.evaporation(2.5);
  wc.waterLoad(1.35); // juicier strokes — more mobile ink to throw around
  // closed-gravity: walls reflect (the ENGINE loses nothing off-sheet) while
  // the gravity bias still pushes. The demo itself is the only drain — the
  // edge hand-over below lifts paint off the downhill strip and lays the
  // same paint on the neighbouring face, so the cube's pigment is roughly
  // conserved instead of bleaching off the open edges in a minute.
  wc.edgeMode('closed-gravity');
  wc.gravityVector(0, 1);
  wc.gravityStrength(0);
  wc.runs(true);
  wc.runFront(0.6);
  wc.perf(true); // pigmentTotal feeds the replenisher's feedback loop
  sims.push(wc);
}

function inkFace(fi) {
  const wc = sims[fi];
  wc.clearPaint();
  // a generous loaded wash over most of the face, heavier in the middle —
  // plenty of mobile pigment for gravity to push around
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      wc.penUp();
      wc.stroke(0.22 + c * 0.28, 0.22 + r * 0.28,
        { pigment: fi, strength: 0.8, nradius: 0.2 });
    }
  }
  wc.penUp();
  wc.stroke(0.5, 0.5, { pigment: fi, strength: 0.98, nradius: 0.26 });
  wc.penUp();
}
function reink() { for (let fi = 0; fi < 6; fi++) inkFace(fi); }
reink();

// --- the wellspring ----------------------------------------------------------
// Under sustained gravity the engine's closed walls still cost pigment: paint
// packs into the downhill wall cells and the per-cell cap eats the excess, so
// a tumbling cube slowly bleaches. Instead of fighting the sim, each face
// remembers how much pigment it was born with (perfMetrics().pigmentTotal)
// and wells fresh home pigment up from inside the cube whenever it runs
// low — dabbed on the face's UPHILL side, so new paint immediately runs.
const inkTarget = new Array(6).fill(0);
function replenishFace(fi) {
  const wc = sims[fi];
  const total = wc.perfMetrics().pigmentTotal;
  if (inkTarget[fi] <= 0) { if (total > 0) inkTarget[fi] = total; return; }
  const deficit = (inkTarget[fi] - total) / inkTarget[fi];
  if (deficit < 0.06) return;
  const { gu, gv, mag } = faceG[fi] || { gu: 0, gv: 0, mag: 0 };
  const ux = mag > 0.05 ? -gu / mag : 0, uy = mag > 0.05 ? -gv / mag : 0; // uphill
  const dabs = Math.min(4, 1 + Math.floor(deficit * 5));
  for (let i = 0; i < dabs; i++) {
    const nx = Math.min(0.9, Math.max(0.1, 0.5 + ux * 0.28 + (Math.random() - 0.5) * 0.5));
    const ny = Math.min(0.9, Math.max(0.1, 0.5 + uy * 0.28 + (Math.random() - 0.5) * 0.5));
    wc.penUp();
    wc.stroke(nx, ny, { pigment: fi, strength: Math.min(0.7, 0.25 + deficit * 0.8), nradius: 0.11 });
    wc.stroke(nx, ny, { pigment: 'water', strength: 0.5, nradius: 0.14 });
  }
  wc.penUp();
}

// --- scene -------------------------------------------------------------------
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14161b);

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
camera.position.set(0, 0.5, 4.3);
camera.lookAt(0, 0, 0);

const cube = new THREE.Group();
scene.add(cube);

const textures = [];
for (let fi = 0; fi < 6; fi++) {
  const F = FACES[fi];
  const tex = new THREE.CanvasTexture(sims[fi].canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  textures.push(tex);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(CUBE_S, CUBE_S),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0 }),
  );
  // plane basis: x = U (canvas right), y = −V (canvas up), z = N (out)
  const m = new THREE.Matrix4().makeBasis(F.U, F.V.clone().negate(), F.N);
  mesh.quaternion.setFromRotationMatrix(m);
  mesh.position.copy(F.N).multiplyScalar(CUBE_S / 2);
  mesh.userData.face = fi;
  cube.add(mesh);
}

const key = new THREE.DirectionalLight(0xfff4e2, 1.9);
key.position.set(2.5, 4, 3);
scene.add(key, new THREE.AmbientLight(0xe8edf4, 1.25));

// a faint down-arrow of light: gravity's direction, always world-down
const gpost = new THREE.ArrowHelper(
  new THREE.Vector3(0, -1, 0), new THREE.Vector3(1.25, 0.9, 0), 0.55, 0x5fa8d3, 0.14, 0.07);
scene.add(gpost);

// --- drag to tip -------------------------------------------------------------
// The CAMERA is fixed and gravity is world-down; dragging rotates the CUBE
// about screen axes, so a drag is literally a tip. Momentum keeps it tumbling.
const state = {
  tumble: true, replenish: true, runs: true,
  gBase: 0.16, bleed: 0.7, throwK: 0.7,
  crossed: 0, crossedStamps: [], lastFlow: null, frame: 0,
};
let dragging = false, px = 0, py = 0, vx = 0, vy = 0.3, moved = 0;
const _q = new THREE.Quaternion(), _ax = new THREE.Vector3();
function spinCube(dxRad, dyRad) {
  _q.setFromAxisAngle(_ax.set(0, 1, 0), dxRad);
  cube.quaternion.premultiply(_q);
  _q.setFromAxisAngle(_ax.set(1, 0, 0), dyRad);
  cube.quaternion.premultiply(_q);
}
stage.addEventListener('pointerdown', (e) => {
  dragging = true; moved = 0; px = e.clientX; py = e.clientY;
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - px, dy = e.clientY - py;
  px = e.clientX; py = e.clientY;
  moved += Math.abs(dx) + Math.abs(dy);
  spinCube(dx * 0.006, dy * 0.006);
  vx = dx * 0.25; vy = dy * 0.25;
});
stage.addEventListener('pointerup', () => { dragging = false; });

// double-tap a face: pour a fresh dollop of its home pigment right there
const ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
stage.addEventListener('dblclick', (e) => {
  const r = stage.getBoundingClientRect();
  _ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
  ray.setFromCamera(_ndc, camera);
  const hit = ray.intersectObjects(cube.children)[0];
  if (!hit || !hit.uv) return;
  const fi = hit.object.userData.face;
  const nx = hit.uv.x, ny = 1 - hit.uv.y; // plane v is up; canvas y is down
  sims[fi].penUp();
  sims[fi].stroke(nx, ny, { pigment: fi, strength: 0.95, nradius: 0.13 });
  sims[fi].stroke(nx, ny, { pigment: 'water', strength: 0.8, nradius: 0.16 });
  sims[fi].penUp();
  echo(`dollop of ${FACE_NAME[fi]} at (${nx.toFixed(2)}, ${ny.toFixed(2)})`);
});

// --- gravity + edge bleed ----------------------------------------------------
const _gLocal = new THREE.Vector3(), _qi = new THREE.Quaternion();
const faceG = []; // per-face in-plane pull (uv) + mode, refreshed every frame

// INK THROW — the cube's spin flings ink outward. A spinning face's true
// inertial field points away from the rotation axis and grows across the
// face, which is exactly the shape of the engine's 'radial' gravity
// (outward from canvas center, per cell). So each face runs in one of two
// modes: tilting dominates → gravityVector(g·u, g·v); whipping dominates
// (centrifugal ∝ ω² beats the in-plane g) → gravityDirection('radial') and
// the ink splays out toward every edge at once.
function applyGravity(omega) {
  _qi.copy(cube.quaternion).invert();
  _gLocal.set(0, -1, 0).applyQuaternion(_qi); // world gravity in cube space
  const cent = state.throwK * omega * omega * 0.08;
  for (let fi = 0; fi < 6; fi++) {
    const F = FACES[fi];
    const gu = _gLocal.dot(F.U), gv = _gLocal.dot(F.V);
    const mag = Math.hypot(gu, gv);
    const wc = sims[fi];
    if (cent > Math.max(0.25, mag)) {
      faceG[fi] = { gu, gv, mag, cent, mode: 'radial' };
      wc.gravityDirection('radial');
      // capped: sustained hard radial packs pigment into all four walls at
      // once, and past ~0.25 strength the engine itself calls it "shaken"
      wc.gravityStrength(state.gBase * Math.min(1.5, cent));
    } else {
      faceG[fi] = { gu, gv, mag, cent, mode: 'vector' };
      if (mag > 1e-3) wc.gravityVector(gu, gv);
      wc.gravityStrength(state.gBase * mag);
    }
  }
}

// Sample the strip just inside every downhill edge and hand what's escaping
// to the neighbouring face at the shared spot: a 'lift' dab takes it off the
// source strip (the engine's wet-blot brush — multiplicative, so it removes
// in proportion to what's there) and a matched grid.paint lays it down just
// inside the neighbour's shared edge, with the water that carried it.
const K_SAMPLES = 18, INSET = 2.5, HANDOVER = 1.1;
function edgePos(edge, t, GW, GH) {
  const [u, v] = EDGES[edge].pt(t);
  // pull the on-edge point INSET cells inward along the edge normal
  const [nu, nv] = EDGES[edge].n;
  return {
    gx: Math.min(GW - 1.5, Math.max(1.5, u * (GW - 1) - nu * INSET)),
    gy: Math.min(GH - 1.5, Math.max(1.5, v * (GH - 1) - nv * INSET)),
  };
}
function transferEdges() {
  let strongest = null;
  for (let fi = 0; fi < 6; fi++) {
    const { gu, gv, mag, cent, mode } = faceG[fi];
    const radial = mode === 'radial';
    if (!radial && mag < 0.15) continue;
    const wc = sims[fi];
    const { gridWidth: GW, gridHeight: GH } = wc.grid.size();
    for (let ei = 0; ei < 4; ei++) {
      // whipped ink presses on every edge at once; tilted ink only downhill
      const flow = radial
        ? 0.55 * Math.min(1, cent)
        : gu * EDGES[ei].n[0] + gv * EDGES[ei].n[1];
      if (flow < 0.2) continue;
      const nb = ADJ[fi][ei];
      const ng = sims[nb.face];
      const { gridWidth: GW2, gridHeight: GH2 } = ng.grid.size();
      const rad = Math.max(2, GW2 * 0.018);
      let movedMass = 0;
      for (let s = 0; s < K_SAMPLES; s++) {
        const t = (s + 0.5) / K_SAMPLES;
        const { gx, gy } = edgePos(ei, t, GW, GH);
        const smp = wc.grid.sample(gx, gy);
        if (smp.wetness < 0.08) continue;
        const tt = nb.flip ? 1 - t : t;
        const { gx: gx2, gy: gy2 } = edgePos(nb.edge, tt, GW2, GH2);
        let wet = 0;
        for (let k = 0; k < 6; k++) {
          const m = smp.channels[k];
          if (m < 0.02) continue;
          const amt = Math.min(0.8, m * flow * state.bleed * HANDOVER);
          if (amt < 0.012) continue;
          ng.grid.paint(gx2, gy2, rad, k, amt);
          movedMass += amt;
          wet = 1;
        }
        if (wet) {
          // take the handed-over paint off the source strip; the lift brush
          // removes ~22%·falloff² of suspended + deposited per dab
          wc.grid.paint(gx, gy, rad * 1.2, 'lift', 1);
          ng.grid.paint(gx2, gy2, rad * 1.4, 'water',
            Math.min(0.7, smp.wetness * flow * state.bleed * 0.5));
        }
      }
      if (movedMass > 0) {
        state.crossed += movedMass;
        if (!strongest || movedMass > strongest.mass) {
          strongest = { from: fi, to: nb.face, mass: movedMass };
        }
      }
    }
  }
  if (strongest) state.lastFlow = strongest;
}

// --- hud ---------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const echo = (m) => { const s = $('status'); if (s) s.textContent = m; };
function reflect(id, on) { $(id)?.classList.toggle('on', on); }

function setTumble(on) { state.tumble = !!on; reflect('tumble', state.tumble); return state.tumble; }
function setReplenish(on) { state.replenish = !!on; reflect('replenish', state.replenish); return state.replenish; }
function setRuns(on) {
  state.runs = !!on;
  for (const wc of sims) { wc.runs(state.runs); wc.runFront(state.runs ? 0.6 : 0); }
  reflect('runs', state.runs);
  return state.runs;
}
$('tumble')?.addEventListener('click', () => setTumble(!state.tumble));
$('replenish')?.addEventListener('click', () => setReplenish(!state.replenish));
$('runs')?.addEventListener('click', () => setRuns(!state.runs));
$('reink')?.addEventListener('click', () => { reink(); echo('six fresh loads of pigment'); });
$('dryall')?.addEventListener('click', () => { sims.forEach((w) => w.dry()); echo('all six faces force-dried — tip to see nothing move, then mist'); });
$('mist')?.addEventListener('click', () => { sims.forEach((w) => w.rewet()); echo('misted — every face wet again, old paint back on the move'); });
$('gslider')?.addEventListener('input', (e) => {
  state.gBase = Number(e.target.value);
  $('gval').textContent = state.gBase.toFixed(2);
});
$('bslider')?.addEventListener('input', (e) => {
  state.bleed = Number(e.target.value);
  $('bval').textContent = state.bleed.toFixed(2);
});
$('tslider')?.addEventListener('input', (e) => {
  state.throwK = Number(e.target.value);
  $('tval').textContent = state.throwK.toFixed(2);
});

// --- loop --------------------------------------------------------------------
let prev = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - prev) / 1000);
  prev = now;
  state.frame++;

  if (!dragging) {
    if (state.tumble) { vx += (0.55 - vx) * 0.002; } // drift back to a slow tumble
    spinCube(vx * dt, vy * dt);
    vx *= (1 - 0.9 * dt); vy *= (1 - 0.9 * dt); // flicks linger — the throw lives here
    if (state.tumble) vx = Math.max(vx, 0.25);
  }

  applyGravity(Math.hypot(vx, vy));
  if (state.frame % 2 === 0) transferEdges();
  // one face per 12 frames → each face topped up ~every 1.2s at 60fps
  if (state.replenish && state.frame % 12 === 0) replenishFace((state.frame / 12) % 6);
  if (state.frame === 120) for (let fi = 0; fi < 6; fi++) replenishFace(fi); // record birth mass

  for (const t of textures) t.needsUpdate = true;
  renderer.render(scene, camera);

  if (state.frame % 30 === 0) {
    const f = state.lastFlow;
    const flowTxt = f ? ` | ${FACE_NAME[f.from]} pouring onto ${FACE_NAME[f.to]}` : '';
    if (faceG.some((g) => g.mode === 'radial')) {
      echo(`whipped — ink thrown outward, ω ${Math.hypot(vx, vy).toFixed(1)}` +
        `${flowTxt} | ${state.crossed.toFixed(1)} pigment crossed edges`);
    } else {
      const tips = faceG.map((g, i) => ({ i, m: g.mag })).sort((a, b) => b.m - a.m);
      echo(`steepest: ${FACE_NAME[tips[0].i]} (${tips[0].m.toFixed(2)} g in-plane)` +
        `${flowTxt} | ${state.crossed.toFixed(1)} pigment crossed edges`);
    }
  }
});

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// --- api for the page + smoke test -------------------------------------------
window.__gcube = {
  sims,
  faceG: (i) => ({ ...faceG[i] }),
  crossed: () => state.crossed,
  frame: () => state.frame,
  reink,
  setTumble, setReplenish, setRuns,
  setGravity(v) { state.gBase = v; return v; },
  setBleed(v) { state.bleed = v; return v; },
  setThrow(v) { state.throwK = v; return v; },
  setSpin(x, y) { vx = x; vy = y; return Math.hypot(vx, vy); },
  setOrientation(x, y, z, w) { cube.quaternion.set(x, y, z, w).normalize(); vx = vy = 0; return cube.quaternion.toArray(); },
  adj: ADJ,
  three: { scene, camera, renderer, cube },
};

echo('tip the cube — the wet pigment follows gravity, over the edges and onto the next face');
