// cube-main.js — the watercolor mirror, reduced to its essence. A lit cube
// with six distinctly-pigmented faces floats over a sharp horizon that splits
// the frame; the sheet repaints CONTINUOUSLY from whatever the orbit camera
// sees — no frame stack, no capture, the painting is the display. Each cycle:
// wash the sheet, stroke sky / ground / horizon / shadow / visible faces,
// give the sim a breath, go again. Eight simultaneous pigment channels.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// sim frames between repaints live in P.settle — presets own the speed brake

// channel order = palette order; the painted world is these eight pigments
const CH = { RED: 0, ROSE: 1, YELLOW: 2, GREEN: 3, BLUE: 4, ORANGE: 5, SKY: 6, GROUND: 7 };
const PIGMENTS = [
  'cadmium-red', 'quinacridone-rose', 'hansa-yellow', 'phthalo-green',
  'french-ultramarine', 'brilliant-orange', 'cerulean-blue', 'burnt-umber',
];
// 3D face colors approximate each pigment's masstone, so scene and sheet agree
const FACE_CH = [CH.RED, CH.ROSE, CH.YELLOW, CH.GREEN, CH.BLUE, CH.ORANGE]; // +x -x +y -y +z -z
const FACE_HEX = [0xd23c2a, 0xc43a6e, 0xe3c32d, 0x1f8a60, 0x33539e, 0xe08030];

// --- scene: cube, light, sharp horizon ---------------------------------------
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xc3d9e8); // flat sky: the horizon stays a LINE

// eye height = cube height = controls target height → the horizon bisects the frame
const EYE = 1.0;
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 3000);
camera.position.set(2.7, EYE, 2.7);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, EYE, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 1.8;
controls.maxDistance = 9;
controls.maxPolarAngle = 1.62; // a little below level keeps the ground readable

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(4000, 4000),
  new THREE.MeshLambertMaterial({ color: 0x6e4f38 }),
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

const shadow = new THREE.Mesh(
  new THREE.CircleGeometry(0.72, 40),
  new THREE.MeshBasicMaterial({ color: 0x2a1c12, transparent: true, opacity: 0.35 }),
);
shadow.rotation.x = -Math.PI / 2;
shadow.position.y = 0.02;
scene.add(shadow);

const cube = new THREE.Mesh(
  new THREE.BoxGeometry(1.1, 1.1, 1.1),
  FACE_HEX.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0 })),
);
cube.position.set(0, EYE, 0);
scene.add(cube);

const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
sun.position.set(3, 5, 2);
scene.add(sun, new THREE.AmbientLight(0xdfe9f0, 0.9));
const lightDir = sun.position.clone().normalize();

// --- the sheet ---------------------------------------------------------------
const paperHost = document.getElementById('paper');
const wc = window.Washes.create(paperHost, {
  seed: 7, pointer: false, gpu: false, canvasScale: 1,
  pigments: PIGMENTS,
  qualityHint: 'auto-mobile',
});
wc.dry();
wc.wetDarken(0.42);
wc.evaporation(8);

// --- presets -----------------------------------------------------------------
// Everything the brush does flows through P; a preset rewrites P plus the
// engine knobs (wetness, evaporation, crisp) and the scene framing, so the
// whole look swaps while the mirror keeps running.
const PRESETS = {
  studio: { label: 'studio', jig: 0.003, envMul: 1, horizonS: 0.52, horizonR: 0.0045,
    fillNr: 0.17, fillS: 0.5, outlineS: 0.45, outlineR: 0.0045, lamBase: 0.3, lamSpan: 0.7,
    wetDarken: 0.42, evaporation: 8, crisp: false, fov: 42, cubeScale: 1, settle: 3 },
  ink: { label: 'ink & wash', jig: 0.002, envMul: 0.8, horizonS: 0.7, horizonR: 0.008,
    fillNr: 0.2, fillS: 0.3, outlineS: 0.72, outlineR: 0.003, lamBase: 0.2, lamSpan: 0.8,
    wetDarken: 0.34, evaporation: 10, crisp: true, fov: 42, cubeScale: 1, settle: 3 },
  wet: { label: 'loose & wet', jig: 0.005, envMul: 1.25, horizonS: 0.45, horizonR: 0.006,
    fillNr: 0.25, fillS: 0.52, outlineS: 0, outlineR: 0.004, lamBase: 0.35, lamSpan: 0.65,
    wetDarken: 0.7, evaporation: 4, crisp: false, fov: 42, cubeScale: 1, settle: 3 },
  dry: { label: 'dry brush', jig: 0.002, envMul: 0.9, horizonS: 0.55, horizonR: 0.0045,
    fillNr: 0.11, fillS: 0.55, outlineS: 0.3, outlineR: 0.004, lamBase: 0.28, lamSpan: 0.72,
    wetDarken: 0.3, evaporation: 11, crisp: false, fov: 42, cubeScale: 1, settle: 3 },
  poster: { label: 'poster', jig: 0.0015, envMul: 0.9, horizonS: 0.65, horizonR: 0.007,
    fillNr: 0.26, fillS: 0.6, outlineS: 0, outlineR: 0.004, lamBase: 0.12, lamSpan: 0.88,
    wetDarken: 0.38, evaporation: 9, crisp: false, fov: 24, cubeScale: 1.25, dist: 5.4, settle: 3 },
  // loaded strokes on a tilted wet sheet, and each painting gets a long
  // settle before it's shown — slow mirror, but every frame visibly RUNS
  drippy: { label: 'drippy', jig: 0.003, envMul: 1, horizonS: 0.5, horizonR: 0.005,
    fillNr: 0.22, fillS: 0.68, outlineS: 0.2, outlineR: 0.004, lamBase: 0.3, lamSpan: 0.7,
    wetDarken: 0.62, evaporation: 4.5, crisp: false, fov: 42, cubeScale: 1, settle: 26,
    phys: { gravity: true, runs: true } },
};
const P = { ...PRESETS.studio };

// --- painting one view -------------------------------------------------------
const _p = new THREE.Vector3(), _a = new THREE.Vector3(), _n = new THREE.Vector3();
const jig = () => (Math.random() - 0.5) * P.jig;
const jstr = () => 0.88 + Math.random() * 0.24;

// local face corners (quad order) + outward normal, for BoxGeometry face i
const H = 0.55;
const FACES = [
  { n: [1, 0, 0], c: [[H, -H, -H], [H, H, -H], [H, H, H], [H, -H, H]] },
  { n: [-1, 0, 0], c: [[-H, -H, H], [-H, H, H], [-H, H, -H], [-H, -H, -H]] },
  { n: [0, 1, 0], c: [[-H, H, -H], [-H, H, H], [H, H, H], [H, H, -H]] },
  { n: [0, -1, 0], c: [[-H, -H, H], [-H, -H, -H], [H, -H, -H], [H, -H, H]] },
  { n: [0, 0, 1], c: [[-H, -H, H], [H, -H, H], [H, H, H], [-H, H, H]] },
  { n: [0, 0, -1], c: [[H, -H, -H], [-H, -H, -H], [-H, H, -H], [H, H, -H]] },
];

function snapCam() {
  const cam = new THREE.PerspectiveCamera(camera.fov, 1, 0.1, 3000); // square sheet
  cam.position.copy(camera.position);
  cam.quaternion.copy(camera.quaternion);
  cam.updateMatrixWorld(true);
  return cam;
}

function paintScene() {
  const cam = snapCam();
  const proj = (v) => { _p.copy(v).project(cam); return { nx: (_p.x + 1) / 2, ny: 1 - (_p.y + 1) / 2 }; };
  wc.clearPaint();

  // horizon: a far point at eye height dead ahead; with no camera roll the
  // line through it is horizontal on the sheet
  const fwd = new THREE.Vector3();
  cam.getWorldDirection(fwd);
  fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); else fwd.normalize();
  _a.copy(cam.position).addScaledVector(fwd, 800);
  _a.y = cam.position.y;
  const hy = Math.min(0.96, Math.max(0.04, proj(_a).ny));

  // sky: two broad pale cerulean washes; ground: three, deepening downward.
  // wide overlapping radii read as washes, not rows of beads
  for (let r = 0; r < 2; r++) {
    const ny = hy - 0.11 - r * 0.17;
    if (ny < 0.05) continue;
    wc.penUp();
    for (let x = 0.05; x <= 0.96; x += 0.16) {
      wc.stroke(x + jig(), ny + jig(), { pigment: CH.SKY, strength: (0.15 - r * 0.04) * P.envMul * jstr(), nradius: 0.08 });
    }
  }
  for (let r = 0; r < 3; r++) {
    const ny = hy + 0.11 + r * 0.17;
    if (ny > 0.97) continue;
    wc.penUp();
    for (let x = 0.05; x <= 0.96; x += 0.16) {
      wc.stroke(x + jig(), ny + jig(), { pigment: CH.GROUND, strength: (0.16 + r * 0.045) * P.envMul * jstr(), nradius: 0.075 });
    }
  }
  // the sharp line itself: one thin loaded pull straight across
  wc.penUp();
  for (let x = 0.03; x <= 0.975; x += 0.065) {
    wc.stroke(x, hy + jig() * 0.4, { pigment: CH.GROUND, strength: P.horizonS * jstr(), nradius: P.horizonR });
  }
  wc.penUp();

  // cast shadow under the cube
  const cs = cube.scale.x;
  const sh = proj(_a.set(0, 0.02, 0));
  for (let i = -1; i <= 1; i++) {
    wc.paint(sh.nx + i * 0.028 * cs + jig(), sh.ny + jig(), 0.034 * cs, CH.GROUND, 0.2 * jstr());
  }

  // the cube: visible faces as grids of lit dabs in their own pigment
  cube.updateMatrixWorld(true);
  for (let fi = 0; fi < 6; fi++) {
    const F = FACES[fi];
    _n.set(...F.n).applyQuaternion(cube.quaternion);
    const center = _a.set(...F.c[0]).add(_p.set(...F.c[2])).multiplyScalar(0.5).applyMatrix4(cube.matrixWorld);
    if (_n.dot(_p.copy(cam.position).sub(center)) < 0.05) continue;       // back face
    const lam = P.lamBase + P.lamSpan * Math.max(0, _n.dot(lightDir));    // painted lighting
    const w = FACES[fi].c.map((c) => proj(new THREE.Vector3(...c).applyMatrix4(cube.matrixWorld)));
    const diag = Math.hypot(w[0].nx - w[2].nx, w[0].ny - w[2].ny);
    const at = (u, v) => ({
      nx: (1 - u) * ((1 - v) * w[0].nx + v * w[1].nx) + u * ((1 - v) * w[3].nx + v * w[2].nx),
      ny: (1 - u) * ((1 - v) * w[0].ny + v * w[1].ny) + u * ((1 - v) * w[3].ny + v * w[2].ny),
    });
    // fill: pen pulls across the face, one per row — they blend into a solid
    // lit plane instead of a grid of dots
    const rows = 4, steps = 5;
    const nr = Math.min(0.065, Math.max(0.016, diag * P.fillNr));
    for (let b = 0; b < rows; b++) {
      const v = (b + 0.5) / rows;
      wc.penUp();
      for (let a = 0; a <= steps; a++) {
        const p = at(a / steps, v);
        wc.stroke(p.nx + jig(), p.ny + jig(), { pigment: FACE_CH[fi], strength: P.fillS * lam * jstr(), nradius: nr });
      }
    }
    // a crisp loaded outline keeps the cube geometric against the soft washes
    if (P.outlineS > 0.01) {
      wc.penUp();
      for (let e = 0; e <= 4 * 4; e++) {
        const edge = Math.min(3, Math.floor(e / 4));
        const u = (e % 4) / 4;
        const p0 = w[edge], p1 = w[(edge + 1) % 4];
        wc.stroke(p0.nx + (p1.nx - p0.nx) * u, p0.ny + (p1.ny - p0.ny) * u,
          { pigment: FACE_CH[fi], strength: P.outlineS * lam, nradius: P.outlineR });
      }
    }
  }
}

// --- live loop ---------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const echo = (m) => { const s = $('status'); if (s) s.textContent = m; };
const raf = () => new Promise((r) => requestAnimationFrame(r));
const rafs = async (n) => { for (let i = 0; i < n; i++) await raf(); };

const state = {
  live: true, spin: true, crisp: false, repaints: 0, stamps: [], preset: 'studio',
  phys: { gravity: false, runs: false, beads: false, lift: false },
};

// the wet-physics toggles layer over any preset and persist across preset
// switches; runs need gravity, so turning runs on pulls gravity with it
wc.gravityDirection('down');
function setPhys(key, on) {
  if (!(key in state.phys)) return false;
  on = !!on;
  state.phys[key] = on;
  if (key === 'gravity') wc.gravityStrength(on ? 0.2 : 0);
  if (key === 'runs') {
    wc.runs(on);
    wc.runFront(on ? 0.7 : 0);
    if (on && !state.phys.gravity) setPhys('gravity', true);
  }
  if (key === 'beads') { wc.beading(on ? 0.6 : 0); wc.beadingLead(2.2); }
  if (key === 'lift') wc.liftBead(on ? 0.5 : 0);
  document.querySelectorAll('[data-phys]').forEach((x) => x.classList.toggle('on', state.phys[x.dataset.phys]));
  return on;
}

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return state.preset;
  Object.assign(P, p);
  state.preset = name;
  wc.wetDarken(p.wetDarken);
  wc.evaporation(p.evaporation);
  state.crisp = p.crisp;
  camera.fov = p.fov;
  camera.updateProjectionMatrix();
  if (p.dist) {
    // telephoto needs room: dolly out along the current view direction
    _a.copy(camera.position).sub(controls.target).setLength(p.dist);
    camera.position.copy(controls.target).add(_a);
  }
  cube.scale.setScalar(p.cubeScale);
  shadow.scale.setScalar(p.cubeScale);
  if (p.phys) for (const [k, v] of Object.entries(p.phys)) setPhys(k, v);
  document.querySelectorAll('[data-preset]').forEach((x) => x.classList.toggle('on', x.dataset.preset === name));
  document.getElementById('crisp')?.classList.toggle('on', state.crisp);
  return name;
}

// the viewer watches this, not the working sheet: each completed painting is
// blitted here, so the clearPaint wipe that starts the next one never shows
const mirror = $('mirror');
function showPainting() {
  if (!mirror) return;
  if (mirror.width !== wc.canvas.width || mirror.height !== wc.canvas.height) {
    mirror.width = wc.canvas.width;
    mirror.height = wc.canvas.height;
  }
  mirror.getContext('2d').drawImage(wc.canvas, 0, 0);
}

async function liveLoop() {
  for (;;) {
    if (state.live && !document.hidden) {
      paintScene();
      await rafs(P.settle);
      if (state.crisp) { wc.dry(); await raf(); }
      showPainting();
      state.repaints++;
      const now = performance.now();
      state.stamps.push(now);
      while (state.stamps.length && now - state.stamps[0] > 3000) state.stamps.shift();
      const rps = state.stamps.length / 3;
      echo(`live mirror — ${rps.toFixed(1)} paintings/sec (${state.repaints} total)`);
    } else {
      await rafs(8);
    }
  }
}

function reflect(id, on) { $(id)?.classList.toggle('on', on); }
const api = {
  wc,
  repaints: () => state.repaints,
  rps: () => state.stamps.length / 3,
  setLive(on) { state.live = !!on; reflect('live', state.live); if (!state.live) echo('mirror paused — the last painting stays wet'); return state.live; },
  live: () => state.live,
  setSpin(on) { state.spin = !!on; reflect('spin', state.spin); return state.spin; },
  spin: () => state.spin,
  setCrisp(on) { state.crisp = !!on; reflect('crisp', state.crisp); echo(state.crisp ? 'drying every painting — crisper, slower' : 'staying wet — faster, softer'); return state.crisp; },
  crisp: () => state.crisp,
  paintOnce() { paintScene(); return state.repaints; },
  presets: PRESETS,
  setPhys(key, on) { return setPhys(key, on); },
  phys: () => ({ ...state.phys }),
  setPreset(name) {
    const applied = applyPreset(name);
    if (applied === name) echo(`preset: ${PRESETS[name].label}`);
    return applied;
  },
  preset: () => state.preset,
  three: { scene, camera, renderer, controls, cube },
};
window.__cube = api;

$('live')?.addEventListener('click', () => api.setLive(!state.live));
$('spin')?.addEventListener('click', () => api.setSpin(!state.spin));
$('crisp')?.addEventListener('click', () => api.setCrisp(!state.crisp));
document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => api.setPreset(b.dataset.preset)));
document.querySelectorAll('[data-phys]').forEach((b) => b.addEventListener('click', () => setPhys(b.dataset.phys, !state.phys[b.dataset.phys])));

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

let prev = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - prev) / 1000);
  prev = now;
  if (state.spin) {
    cube.rotation.y += dt * 0.45;
    cube.rotation.x += dt * 0.11;
  }
  controls.update();
  renderer.render(scene, camera);
});

echo('live mirror warming up…');
liveLoop();
