// washes-main.js — the bloom paints itself. The 3D scene is the rig and the
// Washes engine is the renderer: every petal's open pose is snapshotted once,
// projected through a fixed painter camera onto a watercolor sheet, and as the
// bloom clock passes each petal's half-open moment the petal is STROKED onto
// the paper — heel-heavy pigment thinning to the rim, outer whorls first, wet
// paint blooming into wet paint. Each species paints with four library
// pigments as simultaneous channels (the 2.6 N-channel surface).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SPECIES } from './peony.js';
import { buildPlant } from './plants.js';
import { makeEnvironment, PALETTES } from './environment.js';

const BLOOM_SECONDS = 14;

// --- per-species paint recipes ----------------------------------------------
// Four library pigments become the sheet's channels; each whorl mixes them as
// weights, deepening toward the flower's heart. Index order = channel order.
const RECIPES = {
  // base = stroke strength; rimFade = how hard a petal pales toward its rim;
  // whorlDim = how much lighter INNER whorls paint. Every petal's heel lands
  // near the flower's center, so without whorlDim ninety heels stack into mud.
  peony: {
    pigments: ['quinacridone-rose', 'cadmium-red', 'hansa-yellow', 'hookers-green'],
    // side-on: the peony spreads, so its profile reads as petals
    cam: { pos: [0.42, 1.5, 3.1], look: [0, 0.95, 0] },
    green: 3, base: 0.42, rimFade: 0.65, whorlDim: 0.4,
    whorl: (wi, n) => {
      const d = n < 2 ? 0 : wi / (n - 1); // 0 outer → 1 inner
      return [0.5 + 0.35 * d, 0.06 + 0.22 * d, 0.1 - 0.04 * d, 0];
    },
  },
  ranunculus: {
    pigments: ['brilliant-orange', 'cadmium-red', 'cadmium-yellow', 'hookers-green'],
    // steep look-down: side-on this closed bowl projects every petal into one
    // lens and paints a solid cup; from above the concentric swirl shows.
    // rimThr paints petal BODIES faintly and saves the pigment for the rim
    // arcs — the watercolorist's ranunculus is rings, not a filled cup.
    cam: { pos: [0.1, 3.3, 0.75], look: [0, 1.05, 0] },
    green: 3, base: 0.34, rimFade: 0.5, whorlDim: 0.6, rimThr: 0.45,
    whorl: (wi, n) => {
      const d = n < 2 ? 0 : wi / (n - 1);
      return [0.52 + 0.32 * d, 0.05 + 0.3 * d, 0.3 - 0.12 * d, 0];
    },
  },
};

// --- the 3D rig (left pane) --------------------------------------------------
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
camera.position.set(0.5, 1.55, 3.3);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.05, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.5;
controls.maxPolarAngle = 1.48;

const env = makeEnvironment(scene);
const plants = { peony: buildPlant(scene, 'peony'), ranunculus: buildPlant(scene, 'ranunculus') };
plants.ranunculus.plant.visible = false;

// --- painter cameras + paint plans -------------------------------------------
// The painting uses its own FIXED camera per species (orbiting the 3D view
// must not smear the painting), portrait like a botanical plate.
function painterCamFor(name) {
  const cam = new THREE.PerspectiveCamera(34, 0.8, 0.1, 50);
  const c = RECIPES[name].cam;
  cam.position.set(...c.pos);
  cam.lookAt(...c.look);
  cam.updateMatrixWorld(true);
  return cam;
}

// Snapshot each petal fully open: world-space spine points + half-widths +
// the whorl recipe, plus the stem/leaf strokes. Done once per species.
function buildPaintPlan(name) {
  const P = plants[name];
  const sp = SPECIES[name];
  const painterCam = painterCamFor(name);
  const segU = sp.segU ?? 10, segV = sp.segV ?? 14;
  P.plant.rotation.z = 0;
  P.flower.update(1);
  P.head.rotation.z = P.nod[0] - P.nod[1];
  scene.updateMatrixWorld(true);

  const whorlOf = [];
  sp.whorls.forEach((w, wi) => { for (let i = 0; i < w.n; i++) whorlOf.push(wi); });

  const v3 = new THREE.Vector3();
  const project = (vec) => {
    v3.copy(vec).project(painterCam);
    return { nx: (v3.x + 1) / 2, ny: 1 - (v3.y + 1) / 2 };
  };
  const world = (mesh, pos, dPos, idx, out) => {
    out.set(
      pos.getX(idx) + dPos.getX(idx),
      pos.getY(idx) + dPos.getY(idx),
      pos.getZ(idx) + dPos.getZ(idx),
    ).applyMatrix4(mesh.matrixWorld);
    return out;
  };

  const a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3();
  const petals = P.flower.petals.map((p, pi) => {
    const geo = p.mesh.geometry;
    const pos = geo.getAttribute('position');
    const dPos = geo.morphAttributes.position[0];
    const rows = [];
    for (let j = 0; j <= segV; j += 2) {
      const base = j * (segU + 1);
      world(p.mesh, pos, dPos, base, a);
      world(p.mesh, pos, dPos, base + segU, b);
      world(p.mesh, pos, dPos, base + segU / 2, m);
      const pa = project(a), pb = project(b), pm = project(m);
      // half-width as a fraction of the sheet's smaller side (sheet is portrait)
      const halfW = 0.5 * Math.hypot((pa.nx - pb.nx) * 0.8, pa.ny - pb.ny);
      rows.push({ nx: pm.nx, ny: pm.ny, halfW, v: j / segV });
    }
    return { rows, whorl: whorlOf[pi], tPaint: Math.min(0.995, p.delay + p.dur * 0.5), id: pi };
  });
  petals.sort((x, y) => x.tPaint - y.tPaint);

  // stem + leaves: green strokes painted as the sepals peel (early)
  const stem = [];
  for (let i = 0; i <= 10; i++) {
    const pt = P.stemCurve.getPointAt(i / 10).applyMatrix4(P.plant.matrixWorld);
    stem.push(project(pt));
  }
  const cfgLeaves = [];
  P.plant.children.forEach((child) => {
    if (child.isMesh && child.geometry.getAttribute('color') && child !== P.plant.children[0]) {
      const lp = project(child.getWorldPosition(new THREE.Vector3()));
      cfgLeaves.push(lp);
    }
  });

  P.flower.update(0);
  P.head.rotation.z = P.nod[0];
  return { petals, stem, leaves: cfgLeaves };
}

const plans = { peony: buildPaintPlan('peony'), ranunculus: buildPaintPlan('ranunculus') };

// --- the sheet ---------------------------------------------------------------
const state = { t: 0, playing: true, speed: 1, species: 'peony' };
const paperHost = document.getElementById('paper');
const wc = window.Washes.create(paperHost, {
  seed: 23, pointer: false, gpu: false, canvasScale: 1,
  pigments: RECIPES.peony.pigments,
  qualityHint: 'auto-mobile',
});
wc.dry();            // sheets start damp — a damp boot would halo the first strokes
wc.wetDarken(0.45);  // wet areas read wet while the painting is in progress

const painted = { count: 0, upTo: -1 }; // upTo = index into plan.petals already painted
let groundworkDone = false;

function paintGroundwork(plan) {
  const r = RECIPES[state.species];
  wc.penUp();
  for (const pt of plan.stem) {
    wc.stroke(pt.nx, pt.ny, { pigment: r.green, strength: 0.5, nradius: 0.008 });
  }
  wc.penUp();
  for (const lp of plan.leaves) {
    wc.paint(lp.nx, lp.ny, 0.028, r.green, 0.42);
    wc.paint(lp.nx + 0.012, lp.ny + 0.01, 0.02, r.green, 0.3);
  }
  groundworkDone = true;
}

function paintPetal(plan, k) {
  const petal = plan.petals[k];
  const r = RECIPES[state.species];
  const nWhorls = SPECIES[state.species].whorls.length;
  const weights = r.whorl(petal.whorl, nWhorls);
  const d = nWhorls < 2 ? 0 : petal.whorl / (nWhorls - 1);
  const dim = 1 - r.whorlDim * d; // inner whorls paint lighter
  for (let c = 0; c < weights.length; c++) {
    if (weights[c] < 0.03) continue;
    wc.penUp();
    for (const row of petal.rows) {
      let fade = 1 - r.rimFade * row.v;               // heel-heavy, pale rim
      // rim mode: faint body wash, full pigment only near the petal's rim
      if (r.rimThr !== undefined) fade = row.v < r.rimThr ? fade * 0.22 : fade;
      const nr = Math.min(0.034, Math.max(0.006, row.halfW * 0.85));
      wc.stroke(row.nx, row.ny, { pigment: c, strength: r.base * dim * weights[c] * fade, nradius: nr });
    }
  }
  wc.penUp();
  painted.count++;
}

// advance painting to bloom time t (forward only; jumps back repaint fresh)
function syncPainting(t, instant = false) {
  const plan = plans[state.species];
  if (!groundworkDone && t > 0.02) paintGroundwork(plan);
  let budget = instant ? Infinity : 3; // petals per frame while playing
  while (painted.upTo + 1 < plan.petals.length &&
         plan.petals[painted.upTo + 1].tPaint <= t && budget > 0) {
    painted.upTo++;
    paintPetal(plan, painted.upTo);
    budget--;
  }
}

function repaintFromScratch(t) {
  wc.clearPaint();
  wc.dry();
  painted.count = 0; painted.upTo = -1; groundworkDone = false;
  syncPainting(t, true);
}

// --- bloom clock + HUD -------------------------------------------------------
function applyBloom(time = 0) {
  for (const n of Object.keys(plants)) {
    const p = plants[n];
    p.flower.update(state.t, time);
    p.head.rotation.z = p.nod[0] - p.nod[1] * Math.min(1, state.t * 1.3);
  }
}

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const echo = (call) => { if (statusEl) statusEl.textContent = call; };
const bloomSlider = $('bloom');
function reflectBloom() {
  if (bloomSlider) bloomSlider.value = String(Math.round(state.t * 1000));
  const r = $('bloomReadout'); if (r) r.textContent = state.t.toFixed(2);
}
function reflectPlay() {
  const b = $('play');
  if (b) { b.textContent = state.playing ? 'pause' : (state.t >= 1 ? 'replay' : 'play'); b.classList.toggle('on', state.playing); }
}

const api = {
  wc,
  setBloom(t, { quiet } = {}) {
    const prev = state.t;
    state.t = Math.min(1, Math.max(0, +t || 0));
    applyBloom();
    if (state.t < prev - 1e-6) repaintFromScratch(state.t); else syncPainting(state.t, true);
    reflectBloom();
    if (!quiet) echo(`peony.setBloom(${state.t.toFixed(2)})`);
    return state.t;
  },
  bloom: () => state.t,
  play() {
    if (state.t >= 1) { state.t = 0; repaintFromScratch(0); }
    state.playing = true; reflectPlay(); echo('peony.play()');
  },
  pause() { state.playing = false; reflectPlay(); echo('peony.pause()'); },
  playing: () => state.playing,
  setSpeed(x) { state.speed = +x || 1; echo(`peony.setSpeed(${state.speed})`); return state.speed; },
  setPalette(name) {
    if (!env.setPalette(name)) return false;
    document.querySelectorAll('[data-pal]').forEach((x) => x.classList.toggle('on', x.dataset.pal === name));
    echo(`env.setPalette('${name}')`);
    return true;
  },
  palette: env.palette,
  showModel(name) {
    if (!(name in plants)) return state.species;
    state.species = name;
    for (const [n, p] of Object.entries(plants)) p.plant.visible = n === name;
    document.querySelectorAll('[data-species]').forEach((x) => x.classList.toggle('on', x.dataset.species === name));
    wc.palette(RECIPES[name].pigments);
    repaintFromScratch(state.t);
    echo(`wc.palette(${JSON.stringify(RECIPES[name].pigments)})`);
    return name;
  },
  species: () => state.species,
  drySheet() { wc.dry(); echo('wc.dry()'); },
  repaint() { repaintFromScratch(state.t); echo('wc.clearPaint() — repainted'); },
  paintedCount: () => painted.count,
  three: { scene, camera, renderer, controls, env, plants, plans },
};
window.__peony = api;

bloomSlider?.addEventListener('input', () => { api.pause(); api.setBloom(+bloomSlider.value / 1000); });
$('play')?.addEventListener('click', () => (state.playing ? api.pause() : api.play()));
$('speed')?.addEventListener('change', (e) => api.setSpeed(e.target.value));
$('drysheet')?.addEventListener('click', () => api.drySheet());
$('repaint')?.addEventListener('click', () => api.repaint());
document.querySelectorAll('[data-species]').forEach((b) => b.addEventListener('click', () => api.showModel(b.dataset.species)));
document.querySelectorAll('[data-pal]').forEach((b) => b.addEventListener('click', () => api.setPalette(b.dataset.pal)));

// --- resize + loop -----------------------------------------------------------
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const time = clock.elapsedTime;
  if (state.playing && state.t < 1) {
    state.t = Math.min(1, state.t + (dt * state.speed) / BLOOM_SECONDS);
    reflectBloom();
    if (state.t >= 1) { state.playing = false; reflectPlay(); echo('full bloom — the sheet dries on its own'); }
  }
  syncPainting(state.t);
  applyBloom(time);
  controls.update();
  renderer.render(scene, camera);
});

api.setPalette('dawn');
api.setBloom(0, { quiet: true });
reflectPlay();
echo(`wc = Washes.create(paper, { pigments: 4 slugs }) — the bloom paints itself`);
