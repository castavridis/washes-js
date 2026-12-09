// anim-main.js — the bloom as a hand-painted animation. The classic workflow:
// paint a fresh watercolor of the flower at each pose, photograph it, wash the
// sheet, paint the next — then flip the stack at 12fps. Every frame is a real
// Washes painting of the rig at that bloom instant (the bud paints as a bud:
// the projector samples the LIVE morph state, not just the open pose), with a
// little hand tremor per frame so the sequence boils like paint-on-glass.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SPECIES } from './peony.js';
import { buildPlant } from './plants.js';
import { makeEnvironment, PALETTES } from './environment.js';
import { RECIPES } from './recipes.js';

const qs = new URLSearchParams(location.search);
const DEFAULTS = {
  frames: Math.max(4, Math.min(96, +qs.get('frames') || 36)),
  fps: Math.max(2, Math.min(30, +qs.get('fps') || 12)),
};
const SETTLE_RAFS = 8; // sim frames the paint gets to bloom/settle before the shot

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
controls.autoRotate = false; // the rig steps with the frames — spinning fights it
controls.maxPolarAngle = 1.48;

const env = makeEnvironment(scene);
const plants = { peony: buildPlant(scene, 'peony'), ranunculus: buildPlant(scene, 'ranunculus') };
plants.ranunculus.plant.visible = false;

function painterCamFor(name) {
  const cam = new THREE.PerspectiveCamera(34, 0.8, 0.1, 50);
  const c = RECIPES[name].cam;
  cam.position.set(...c.pos);
  cam.lookAt(...c.look);
  cam.updateMatrixWorld(true);
  return cam;
}
const painterCams = { peony: painterCamFor('peony'), ranunculus: painterCamFor('ranunculus') };

// --- pose projection ---------------------------------------------------------
// World-space petal spines AT bloom t: hinge angles from the live transforms,
// morph shapes from basePos + delta·influence (the shader's morphing, redone
// on the CPU so a half-open petal projects half-open).
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _m = new THREE.Vector3(), _p = new THREE.Vector3();
function poseRig(name, t) {
  const P = plants[name];
  P.plant.rotation.z = 0;
  P.flower.update(t);
  P.head.rotation.z = P.nod[0] - P.nod[1] * Math.min(1, t * 1.3);
  scene.updateMatrixWorld(true);
  return P;
}
function framePetals(name, t, cam) {
  const P = poseRig(name, t);
  const sp = SPECIES[name];
  const segU = sp.segU ?? 10, segV = sp.segV ?? 14;
  const whorlOf = [];
  sp.whorls.forEach((w, wi) => { for (let i = 0; i < w.n; i++) whorlOf.push(wi); });

  const project = (v) => {
    _p.copy(v).project(cam);
    return { nx: (_p.x + 1) / 2, ny: 1 - (_p.y + 1) / 2 };
  };
  const world = (mesh, pos, dPos, infl, idx, out) => out.set(
    pos.getX(idx) + dPos.getX(idx) * infl,
    pos.getY(idx) + dPos.getY(idx) * infl,
    pos.getZ(idx) + dPos.getZ(idx) * infl,
  ).applyMatrix4(mesh.matrixWorld);

  const petals = P.flower.petals.map((p, pi) => {
    const geo = p.mesh.geometry;
    const pos = geo.getAttribute('position');
    const dPos = geo.morphAttributes.position[0];
    const infl = p.mesh.morphTargetInfluences[0];
    const rows = [];
    for (let j = 0; j <= segV; j += 2) {
      const base = j * (segU + 1);
      world(p.mesh, pos, dPos, infl, base, _a);
      world(p.mesh, pos, dPos, infl, base + segU, _b);
      world(p.mesh, pos, dPos, infl, base + segU / 2, _m);
      const pa = project(_a), pb = project(_b), pm = project(_m);
      const halfW = 0.5 * Math.hypot((pa.nx - pb.nx) * 0.8, pa.ny - pb.ny);
      rows.push({ nx: pm.nx, ny: pm.ny, halfW, v: j / segV });
    }
    return { rows, whorl: whorlOf[pi], k: infl };
  });

  // stem + leaves + the calyx point at the head's base
  const stem = [];
  for (let i = 0; i <= 10; i++) {
    stem.push(project(_a.copy(P.stemCurve.getPointAt(i / 10)).applyMatrix4(P.plant.matrixWorld)));
  }
  const leaves = [];
  P.plant.children.forEach((child) => {
    if (child.isMesh && child.geometry.getAttribute('color')) leaves.push(project(child.getWorldPosition(_b)));
  });
  const calyx = project(P.head.getWorldPosition(_b));
  return { petals, stem, leaves, calyx };
}

// --- the sheet + one frame's painting ---------------------------------------
const state = {
  species: 'peony', frames: [], fps: DEFAULTS.fps, nFrames: DEFAULTS.frames,
  idx: 0, playing: false, generating: false,
  source: 'botanical',          // 'botanical' = fixed per-species cam, 'view' = your orbit view
  rigT: 1,                      // bloom pose the slider holds the rig at
  recording: false, recKeys: null, recTimer: 0,
};
const paperHost = document.getElementById('paper');
const film = document.getElementById('film');
const wc = window.Washes.create(paperHost, {
  seed: 23, pointer: false, gpu: false, canvasScale: 1,
  pigments: RECIPES.peony.pigments,
  qualityHint: 'auto-mobile',
});
wc.dry();
wc.wetDarken(0.4);
wc.evaporation(9); // frames should be mostly set by shot time

const jig = () => (Math.random() - 0.5) * 0.004;      // hand tremor → the boil
const jstr = () => 0.9 + Math.random() * 0.2;

function paintFrame(name, t, cam) {
  const r = RECIPES[name];
  const sp = SPECIES[name];
  const f = framePetals(name, t, cam);
  wc.clearPaint();

  // groundwork: stem, leaves, and a calyx that fades as the bloom takes over
  wc.penUp();
  for (const pt of f.stem) wc.stroke(pt.nx + jig(), pt.ny + jig(), { pigment: r.green, strength: 0.5 * jstr(), nradius: 0.008 });
  wc.penUp();
  for (const lp of f.leaves) wc.paint(lp.nx + jig(), lp.ny + jig(), 0.026, r.green, 0.4 * jstr());
  const calyxS = Math.max(0, 1 - t * 2.2);
  if (calyxS > 0.05) wc.paint(f.calyx.nx + jig(), f.calyx.ny + jig(), 0.02, r.green, 0.5 * calyxS);

  for (const petal of f.petals) {
    // closed petals hide inside the bud: inner petals fade in as they open
    const vis = petal.whorl === 0 ? 1 : Math.min(1, Math.max(0, (petal.k - 0.04) / 0.4));
    if (vis < 0.04) continue;
    const nW = sp.whorls.length;
    const d = nW < 2 ? 0 : petal.whorl / (nW - 1);
    const dim = (1 - r.whorlDim * d) * vis;
    const weights = r.whorl(petal.whorl, nW);
    for (let c = 0; c < weights.length; c++) {
      if (weights[c] < 0.03) continue;
      wc.penUp();
      for (const row of petal.rows) {
        let fade = 1 - r.rimFade * row.v;
        if (r.rimThr !== undefined) fade = row.v < r.rimThr ? fade * 0.22 : fade;
        const nr = Math.min(0.034, Math.max(0.005, row.halfW * 0.85));
        wc.stroke(row.nx + jig(), row.ny + jig(), {
          pigment: c, strength: r.base * dim * weights[c] * fade * jstr(), nradius: nr,
        });
      }
    }
    wc.penUp();
  }
}

// --- generation + playback ---------------------------------------------------
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const echo = (m) => { if (statusEl) statusEl.textContent = m; };
const raf = () => new Promise((r) => requestAnimationFrame(r));
const rafs = async (n) => { for (let i = 0; i < n; i++) await raf(); };

function showFilm(on) {
  film.style.opacity = on ? '1' : '0';
  film.style.pointerEvents = 'none';
}

function drawFrame(i) {
  const fr = state.frames[i];
  if (!fr) return;
  if (film.width !== fr.bmp.width || film.height !== fr.bmp.height) {
    film.width = fr.bmp.width; film.height = fr.bmp.height;
  }
  const ctx = film.getContext('2d');
  ctx.drawImage(fr.bmp, 0, 0);
  const ro = $('frameReadout');
  if (ro) ro.textContent = `${i + 1}/${state.frames.length}`;
  poseRig(state.species, fr.t); // the 3D rig steps with the film
}

// a camera frozen at the orbit view's pose, with the sheet's portrait frame
function snapshotViewCam() {
  const cam = new THREE.PerspectiveCamera(camera.fov, 0.8, 0.1, 50);
  cam.position.copy(camera.position);
  cam.quaternion.copy(camera.quaternion);
  cam.updateMatrixWorld(true);
  return cam;
}

// paint a list of {t, cam} jobs into the stack, then roll it
async function paintStack(jobs, label) {
  if (state.generating) return false;
  state.generating = true;
  state.playing = false;
  for (const fr of state.frames) fr.bmp.close?.();
  state.frames = [];
  showFilm(false);
  reflectPlay();
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    paintFrame(state.species, job.t, job.cam);
    await rafs(SETTLE_RAFS); // let the paint bloom and the engine render
    wc.dry();
    await rafs(2);           // dried state reaches the canvas
    state.frames.push({ bmp: await createImageBitmap(wc.canvas), t: job.t });
    echo(`painting frame ${i + 1}/${jobs.length} — ${label}`);
  }
  state.generating = false;
  state.idx = 0;
  echo(`${jobs.length} paintings in the stack — rolling at ${state.fps}fps`);
  api.play();
  return true;
}

async function generate({ frames = state.nFrames } = {}) {
  state.nFrames = frames;
  const cam = state.source === 'view' ? snapshotViewCam() : painterCams[state.species];
  const label = state.source === 'view' ? 'from your view' : 'botanical cam';
  const jobs = [];
  for (let i = 0; i < frames; i++) jobs.push({ t: frames === 1 ? 1 : i / (frames - 1), cam });
  return paintStack(jobs, label);
}

let lastTick = 0;
function playbackTick(now) {
  if (state.playing && state.frames.length) {
    if (now - lastTick >= 1000 / state.fps) {
      lastTick = now;
      state.idx = (state.idx + 1) % state.frames.length;
      drawFrame(state.idx);
    }
  }
}

function reflectPlay() {
  const b = $('play');
  if (b) { b.textContent = state.playing ? 'pause' : 'play'; b.classList.toggle('on', state.playing); }
}
function reflectRecord() {
  const b = $('record');
  if (!b) return;
  b.textContent = state.recording ? `stop ● ${state.recKeys.length}` : 'record';
  b.classList.toggle('on', state.recording);
}

const api = {
  wc,
  generate,
  generating: () => state.generating,
  frames: () => state.frames.length,
  frame: () => state.idx,
  fps: () => state.fps,
  setFps(x) {
    state.fps = Math.max(2, Math.min(30, +x || 12));
    const s = $('fps'); if (s) s.value = String(state.fps);
    echo(`playback at ${state.fps}fps`);
    return state.fps;
  },
  play() {
    if (!state.frames.length || state.generating) return false;
    state.playing = true; showFilm(true); drawFrame(state.idx); reflectPlay();
    return true;
  },
  pause() { state.playing = false; reflectPlay(); echo(`paused on frame ${state.idx + 1}`); },
  playing: () => state.playing,
  setFrame(i) {
    if (!state.frames.length) return -1;
    state.idx = ((i | 0) % state.frames.length + state.frames.length) % state.frames.length;
    showFilm(true); drawFrame(state.idx);
    return state.idx;
  },
  showModel(name) {
    if (!(name in plants) || state.generating) return state.species;
    state.species = name;
    for (const [n, p] of Object.entries(plants)) p.plant.visible = n === name;
    document.querySelectorAll('[data-species]').forEach((x) => x.classList.toggle('on', x.dataset.species === name));
    wc.palette(RECIPES[name].pigments);
    echo(`wc.palette(${name} pigments) — repainting the stack`);
    generate({});
    return name;
  },
  species: () => state.species,
  setSource(src) {
    if (src !== 'botanical' && src !== 'view') return state.source;
    state.source = src;
    document.querySelectorAll('[data-src]').forEach((x) => x.classList.toggle('on', x.dataset.src === src));
    echo(src === 'view' ? 'painting from YOUR view — compose the shot, then repaint stack' : 'painting from the fixed botanical cam');
    return src;
  },
  source: () => state.source,
  setBloom(t) {
    if (state.generating) return state.rigT;
    state.rigT = Math.max(0, Math.min(1, +t || 0));
    if (state.playing) api.pause();
    poseRig(state.species, state.rigT);
    const sl = $('bloom'); if (sl) sl.value = String(state.rigT);
    return state.rigT;
  },
  bloom: () => state.rigT,
  // record your live performance — orbit + bloom scrub — as a 12fps pose
  // track, then paint every recorded pose into the stack
  record() {
    if (state.generating || state.recording) return false;
    if (state.playing) api.pause();
    state.recording = true;
    state.recKeys = [];
    reflectRecord();
    echo('recording — orbit the scene, scrub the bloom; hit stop to paint it');
    state.recTimer = setInterval(() => {
      state.recKeys.push({ pos: camera.position.clone(), quat: camera.quaternion.clone(), t: state.rigT });
      reflectRecord();
      if (state.recKeys.length >= 48) api.stopRecord(); // 4s at 12fps
    }, 1000 / 12);
    return true;
  },
  async stopRecord() {
    if (!state.recording) return 0;
    clearInterval(state.recTimer);
    state.recording = false;
    reflectRecord();
    const keys = state.recKeys || [];
    state.recKeys = null;
    if (keys.length < 2) { echo('recording too short — nothing to paint'); return 0; }
    const jobs = keys.map((k) => {
      const cam = new THREE.PerspectiveCamera(camera.fov, 0.8, 0.1, 50);
      cam.position.copy(k.pos);
      cam.quaternion.copy(k.quat);
      cam.updateMatrixWorld(true);
      return { t: k.t, cam };
    });
    await paintStack(jobs, 'your performance');
    return state.frames.length;
  },
  recording: () => state.recording,
  saveWebm() {
    if (!state.frames.length || state.generating) return false;
    try {
      api.play();
      const stream = film.captureStream(state.fps);
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
        a.download = `${state.species}-bloom-${state.fps}fps.webm`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      };
      rec.start();
      const loopMs = (state.frames.length / state.fps) * 1000;
      setTimeout(() => rec.stop(), loopMs + 80);
      echo(`recording one loop (${(loopMs / 1000).toFixed(1)}s) → .webm`);
      return true;
    } catch (err) {
      echo(`webm capture unavailable: ${err.message}`);
      return false;
    }
  },
  // smoke hook: a cheap content hash of a captured frame
  frameSum(i) {
    const fr = state.frames[i];
    if (!fr) return -1;
    const c = document.createElement('canvas');
    c.width = fr.bmp.width; c.height = fr.bmp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(fr.bmp, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let k = 0; k < px.length; k += 997) sum += px[k];
    return sum;
  },
  three: { scene, camera, renderer, controls, env, plants, painterCams },
};
window.__peony = api;

$('play')?.addEventListener('click', () => (state.playing ? api.pause() : api.play()));
$('generate')?.addEventListener('click', () => generate({ frames: +($('frames')?.value) || state.nFrames }));
$('fps')?.addEventListener('change', (e) => api.setFps(e.target.value));
$('frames')?.addEventListener('change', (e) => { state.nFrames = +e.target.value || 36; });
$('savewebm')?.addEventListener('click', () => api.saveWebm());
$('record')?.addEventListener('click', () => (state.recording ? api.stopRecord() : api.record()));
$('bloom')?.addEventListener('input', (e) => api.setBloom(e.target.value));
document.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => api.setSource(b.dataset.src)));
document.querySelectorAll('[data-species]').forEach((b) => b.addEventListener('click', () => api.showModel(b.dataset.species)));
document.querySelectorAll('[data-pal]').forEach((b) => b.addEventListener('click', () => {
  env.setPalette(b.dataset.pal);
  document.querySelectorAll('[data-pal]').forEach((x) => x.classList.toggle('on', x === b));
}));

// --- resize + loop -----------------------------------------------------------
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

renderer.setAnimationLoop(() => {
  playbackTick(performance.now());
  controls.update();
  renderer.render(scene, camera);
});

// reflect boot values in the selects, adding an option when ?frames=/?fps=
// overrides fall outside the stock list
function reflectSelect(id, value, suffix) {
  const sel = $(id);
  if (!sel) return;
  if (![...sel.options].some((o) => o.value === String(value))) {
    const o = document.createElement('option');
    o.value = String(value);
    o.textContent = `${value}${suffix}`;
    sel.appendChild(o);
  }
  sel.value = String(value);
}
reflectSelect('fps', state.fps, ' fps');
reflectSelect('frames', state.nFrames, ' frames');
echo(`painting ${state.nFrames} frames at ${state.fps}fps…`);
generate({});
