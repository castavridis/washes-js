// main.jsx — boots the bench: creates the washes engine in a hidden host,
// mounts the react-three-fiber scene into #stage, and wires the plain-DOM
// side panel (drying, gravity, glass, sheet) exactly like the 2D bench did.
import { createRoot } from 'react-dom/client';
import { createSim } from './sim.js';
import { BenchScene } from './BenchScene.jsx';

function $(id) { return document.getElementById(id); }

const statusEl = $('status');
function status(m) { statusEl.textContent = m; }

const sim = createSim($('engineHost'), status);
const wc = sim.wc;
window.__bench = sim; // smoke-test / console hook

// ?fx=off skips post-processing (bloom/vignette) — for weak GPUs and the
// headless smoke test, where software rendering makes the composer crawl
const FX = new URLSearchParams(location.search).get('fx') !== 'off';
createRoot($('stage')).render(<BenchScene sim={sim} fx={FX} />);

// ---- HUD: kit drawer + camera presets --------------------------------------
const drawer = $('drawer');
$('kitToggle').addEventListener('click', function () {
  drawer.classList.toggle('open');
  $('kitToggle').classList.toggle('on', drawer.classList.contains('open'));
});

// ---- the cake drawer: three tray slots, twelve library cakes --------------
const cakeDrawer = $('cakeDrawer');
$('cakesToggle').addEventListener('click', function () {
  cakeDrawer.classList.toggle('open');
  $('cakesToggle').classList.toggle('on', cakeDrawer.classList.contains('open'));
});
let traySlot = 0; // which of the three slots the next library pick fills
function cakeSwatch(hex, label) {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.innerHTML = '<i></i><span></span>';
  b.querySelector('i').style.background = hex;
  b.querySelector('span').textContent = label;
  return b;
}
function renderCakeDrawer() {
  const tray = $('traySlots'), lib = $('cakeLibrary');
  tray.innerHTML = ''; lib.innerHTML = '';
  sim.PIGS.forEach(function (slug, i) {
    const b = cakeSwatch(sim.COLORS[slug], 'slot ' + (i + 1) + ' · ' + slug);
    if (i === traySlot) b.classList.add('on');
    b.addEventListener('click', function () { traySlot = i; renderCakeDrawer(); });
    tray.appendChild(b);
  });
  let records = [];
  try { records = wc.pigmentLibrary(); } catch (e) { /* pre-2.5 engine */ }
  records.forEach(function (rec) {
    const inTray = sim.PIGS.includes(rec.slug);
    const b = cakeSwatch(wc.pigmentColor(rec.slug, { thickness: 1.6 }), rec.name);
    if (inTray) b.classList.add('intray');
    else b.addEventListener('click', function () {
      if (sim.swapCake(traySlot, rec.slug)) renderCakeDrawer();
    });
    lib.appendChild(b);
  });
}
renderCakeDrawer();
function wireView(id, name, blurb) {
  const el = $(id);
  el.addEventListener('click', function () {
    document.querySelectorAll('#viewbar .view').forEach(function (b) { b.classList.remove('on'); });
    el.classList.add('on');
    if (sim.phys && sim.phys.setView) sim.phys.setView(name);
    status('// camera → ' + blurb + ' (right-drag orbits, wheel zooms)');
  });
}
wireView('viewPainter', 'painter', 'painter view');
wireView('viewTop', 'top', 'overhead — straight down on the sheet');
wireView('viewLow', 'low', 'low angle past the glass');

// ---- easel: the board's tilt drives the engine's gravity ------------------
const easelEl = $('easel'), easelRead = $('easelReadout');
function applyEasel() {
  const deg = Number(easelEl.value);
  if (sim.phys && sim.phys.setEasel) sim.phys.setEasel(deg);
  if (deg < 3) {
    wc.gravityStrength(0).edgeMode('closed');
    easelRead.textContent = 'flat';
    gravRead.textContent = 'gravityStrength(0) — flat on the table';
    status("easel flat — gravityStrength(0).edgeMode('closed')");
  } else {
    const s = 0.03 * Math.sin(deg * Math.PI / 180);
    wc.edgeMode('closed-gravity').gravityDirection('down').gravityStrength(s);
    gravEl.value = String(s);
    easelRead.textContent = deg + '°';
    gravRead.textContent = "easel " + deg + "° → gravityDirection('down').gravityStrength(" + s.toFixed(3) + ')';
    status("easel " + deg + "° — edgeMode('closed-gravity').gravityDirection('down').gravityStrength(" + s.toFixed(3) + ') — wet paint runs down the tilt');
  }
}
easelEl.addEventListener('input', applyEasel);
// the bench boots with the board already tilted (36° by default): apply the
// slider's value — gravity included — as soon as the scene has registered
(function bootEasel() {
  if (sim.phys && sim.phys.setEasel && sim.phys.easelDeg) applyEasel();
  else requestAnimationFrame(bootEasel);
})();

// ---- panel ----------------------------------------------------------------
$('dryNow').addEventListener('click', function () { wc.dry(); status('dry()'); });
$('fresh').addEventListener('click', function () {
  sim.freshWater();
  if (sim.phys) sim.phys.rightGlass(); // a refilled glass is an upright glass
});
$('clear').addEventListener('click', function () {
  wc.clearPaint(); wc.dry();
  status('clearPaint() → dry()');
});
$('reset').addEventListener('click', function () {
  wc.reset(); sim.setupSheet(); applyGravity(false);
  sim.freshWater();
  if (sim.phys) sim.phys.resetBench(); // stand the glass and pans back where they started
  status('reset() → dry()');
});

// ---- gravity + runs -------------------------------------------------------
let gravDir = 'flat', runsOn = false;
const gravEl = $('grav'), gravRead = $('gravReadout');
const DIR_PILLS = { flat: $('gravFlat'), down: $('gravDown'), radial: $('gravRadial') };

function applyGravity(echo) {
  const s = Number(gravEl.value);
  if (gravDir === 'flat') {
    wc.gravityStrength(0).edgeMode('closed');
    gravRead.textContent = 'gravityStrength(0) — flat on the table';
    if (echo) status("gravityStrength(0).edgeMode('closed') — the sheet lies flat");
  } else {
    wc.edgeMode('closed-gravity').gravityDirection(gravDir).gravityStrength(s);
    gravRead.textContent = "gravityDirection('" + gravDir + "').gravityStrength(" + s.toFixed(3) + ')';
    if (echo) status("edgeMode('closed-gravity').gravityDirection('" + gravDir + "').gravityStrength(" + s.toFixed(3) + ')');
  }
}
Object.keys(DIR_PILLS).forEach(function (d) {
  DIR_PILLS[d].addEventListener('click', function () {
    gravDir = d;
    for (const k in DIR_PILLS) DIR_PILLS[k].classList.toggle('on', k === d);
    applyGravity(true);
  });
});
gravEl.addEventListener('input', function () { applyGravity(true); });
$('runsToggle').addEventListener('click', function () {
  runsOn = !runsOn;
  wc.runs(runsOn);
  $('runsToggle').textContent = 'runs(' + runsOn + ')';
  status('runs(' + runsOn + ')' + (runsOn
    ? ' — free water streams downhill, loaded strokes drip'
    : ' — water stays where the brush put it'));
});

// ---- HTML gauge bars (wtr / pnt / cup), refreshed a few times a second ----
const gWtr = $('gWtr'), gPnt = $('gPnt'), gCup = $('gCup');
setInterval(function () {
  const mk = sim.murkColor();
  const pc = sim.tipColor(); // KM-true, same as the brush tip
  gWtr.style.height = (sim.brush.water * 100).toFixed(1) + '%';
  gPnt.style.height = (Math.min(1, sim.totalPigs()) * 100).toFixed(1) + '%';
  gPnt.style.background = 'rgb(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ')';
  gCup.style.height = (Math.min(1, mk.tot) * 100).toFixed(1) + '%';
  gCup.style.background = 'rgba(' + mk.c[0] + ',' + mk.c[1] + ',' + mk.c[2] + ','
    + Math.max(0.35, mk.alpha).toFixed(2) + ')';
}, 250);

status("create({ layering: 'glaze' }) · dry() — dip the glass, swirl a cake, paint. Mind the glass: the bench is rigid-body physics now, and it tips.");
