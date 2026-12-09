// main.js — the peony bloom scene study. One flower, tinted lights, a colored
// world, and nothing else: raw material for the Washes demo this will become.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makePeony, makeLeaf } from './peony.js';
import { makeEnvironment, PALETTES } from './environment.js';
import { flowerGlbBuffer } from './flower-glb.js';

const BLOOM_SECONDS = 14;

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
controls.minDistance = 1.1;
controls.maxDistance = 12;
controls.maxPolarAngle = 1.48;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.55;

const env = makeEnvironment(scene);

// soft contact shadow — a cheap radial blob so the plant sits on the ground
const blob = new THREE.Mesh(
  new THREE.CircleGeometry(0.55, 32),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'varying vec2 vP; void main(){ float d = length(vP)/0.55; gl_FragColor = vec4(0.0,0.0,0.0, 0.32*(1.0-smoothstep(0.15,1.0,d))); }',
  }),
);
blob.rotation.x = -Math.PI / 2;
blob.position.y = 0.001;
scene.add(blob);

// --- the plant ---------------------------------------------------------------
const plant = new THREE.Group();
scene.add(plant);

// stem: a gently S-bent tube from the ground to the head
const stemCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(0.05, 0.4, -0.02),
  new THREE.Vector3(-0.04, 0.8, 0.03),
  new THREE.Vector3(0, 1.14, 0),
]);
const stem = new THREE.Mesh(
  new THREE.TubeGeometry(stemCurve, 24, 0.016, 7),
  new THREE.MeshStandardMaterial({ color: 0x3a7042, roughness: 0.7 }),
);
plant.add(stem);

for (const [h, ry, s, seed] of [[0.38, 0.6, 1.0, 7], [0.62, 2.9, 0.85, 8], [0.5, 4.4, 0.7, 9]]) {
  const leaf = makeLeaf(0.34 * s, 0.16 * s, seed);
  const pt = stemCurve.getPointAt(h / 1.14 * 0.98);
  leaf.position.copy(pt);
  leaf.rotation.set(1.05, ry, 0);
  plant.add(leaf);
}

// head: nods while budding, lifts as it blooms
const head = new THREE.Group();
head.position.copy(stemCurve.getPointAt(1));
plant.add(head);
const peony = makePeony({ seed: 19 });
head.add(peony.group);

// --- the OSS stand-in: Kenney's CC0 Nature Pack flower (via three.js) --------
const standIn = new THREE.Group();
standIn.visible = false;
scene.add(standIn);
new GLTFLoader().parse(flowerGlbBuffer(), '', (gltf) => {
  const m = gltf.scene;
  const box = new THREE.Box3().setFromObject(m);
  const size = box.getSize(new THREE.Vector3());
  const s = 1.15 / Math.max(size.y, 1e-6);
  m.scale.setScalar(s);
  box.setFromObject(m);
  m.position.y -= box.min.y;
  standIn.add(m);
}, (err) => console.warn('stand-in flower failed to parse', err));

// --- bloom clock -------------------------------------------------------------
const state = { t: 0, playing: true, speed: 1, model: 'peony' };

function applyBloom(time = 0) {
  peony.update(state.t, time);
  head.rotation.z = 0.30 - 0.24 * Math.min(1, state.t * 1.3); // nod → lift
  // the stand-in has no bloom rig: it grows out of the ground instead
  const g = 0.08 + 0.92 * state.t;
  standIn.scale.setScalar(g);
}

// --- HUD wiring --------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
function echo(call) { if (statusEl) statusEl.textContent = call; }

const bloomSlider = $('bloom');
const bloomReadout = $('bloomReadout');
function reflectBloom() {
  if (bloomSlider) bloomSlider.value = String(Math.round(state.t * 1000));
  if (bloomReadout) bloomReadout.textContent = state.t.toFixed(2);
}
function reflectPlay() {
  const b = $('play');
  if (b) { b.textContent = state.playing ? 'pause' : (state.t >= 1 ? 'replay' : 'play'); b.classList.toggle('on', state.playing); }
}

const api = {
  setBloom(t, { quiet } = {}) {
    state.t = Math.min(1, Math.max(0, +t || 0));
    applyBloom();
    reflectBloom();
    if (!quiet) echo(`peony.setBloom(${state.t.toFixed(2)})`);
    return state.t;
  },
  bloom: () => state.t,
  play() {
    if (state.t >= 1) state.t = 0; // replay from the bud
    state.playing = true; reflectPlay(); echo('peony.play()');
  },
  pause() { state.playing = false; reflectPlay(); echo('peony.pause()'); },
  playing: () => state.playing,
  setSpeed(x) { state.speed = +x || 1; echo(`peony.setSpeed(${state.speed})`); return state.speed; },
  setPalette(name) {
    if (!env.setPalette(name)) return false;
    document.querySelectorAll('[data-pal]').forEach((b) => b.classList.toggle('on', b.dataset.pal === name));
    echo(`env.setPalette('${name}')`);
    return true;
  },
  palette: env.palette,
  palettes: Object.keys(PALETTES),
  showModel(name) {
    state.model = name === 'kenney' ? 'kenney' : 'peony';
    plant.visible = state.model === 'peony';
    standIn.visible = !plant.visible;
    const b = $('model');
    if (b) b.textContent = state.model === 'peony' ? 'swap in the OSS flower' : 'back to the peony';
    echo(`scene.showModel('${state.model}')`);
    return state.model;
  },
  model: () => state.model,
  autoRotate(on) {
    controls.autoRotate = !!on;
    const b = $('spin'); if (b) b.classList.toggle('on', controls.autoRotate);
    echo(`view.autoRotate(${controls.autoRotate})`);
    return controls.autoRotate;
  },
  three: { scene, camera, renderer, controls, env, peony },
};
window.__peony = api;

bloomSlider?.addEventListener('input', () => { api.pause(); api.setBloom(+bloomSlider.value / 1000); });
$('play')?.addEventListener('click', () => (state.playing ? api.pause() : api.play()));
$('speed')?.addEventListener('change', (e) => api.setSpeed(e.target.value));
$('model')?.addEventListener('click', () => api.showModel(state.model === 'peony' ? 'kenney' : 'peony'));
$('spin')?.addEventListener('click', () => api.autoRotate(!controls.autoRotate));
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
    if (state.t >= 1) { state.playing = false; reflectPlay(); echo('peony.setBloom(1.00) — full bloom'); }
  }
  applyBloom(time);
  plant.rotation.z = Math.sin(time * 0.45) * 0.008; // breeze
  controls.update();
  renderer.render(scene, camera);
});

api.setPalette('dawn');
api.setBloom(0, { quiet: true });
reflectPlay();
echo('peony.play() — blooming…');
