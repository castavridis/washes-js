// main.jsx — boots the bench: creates the washes engine in a hidden host,
// mounts the react-three-fiber scene into #stage, and wires the plain-DOM
// side panel (drying, gravity, glass, sheet) exactly like the 2D bench did.
import { createRoot } from 'react-dom/client';
import { createSim } from './sim.js';
import { BenchScene } from './BenchScene.jsx';
import WashesMobile from '../../mobile-paint.js';

function $(id) { return document.getElementById(id); }

const statusEl = $('status');
function status(m) { statusEl.textContent = m; }

const sim = createSim($('engineHost'), status);
const wc = sim.wc;
window.__bench = sim; // smoke-test / console hook

// ?fx=off skips post-processing (bloom/vignette); ?lite=1 strips the whole
// environment (set, shadows, IBL, fx, toys) so the frame budget goes to the
// watercolor simulation — the bench's painting loop at full speed.
// Coarse-pointer devices (phones, tablets) default to lite so the frame
// budget survives; ?lite=0 forces the full salon back on.
const params = new URLSearchParams(location.search);
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const LITE = params.get('lite') != null ? params.get('lite') !== '0' : COARSE;
const FX = !LITE && params.get('fx') !== 'off';
createRoot($('stage')).render(<BenchScene sim={sim} fx={FX} lite={LITE} />);

// ---- HUD: kit drawer + camera presets --------------------------------------
const drawer = $('drawer');
$('kitToggle').addEventListener('click', function () {
  drawer.classList.toggle('open');
  $('kitToggle').classList.toggle('on', drawer.classList.contains('open'));
});

// ---- the cake drawer is 3D furniture now: the pill slides it out ----------
$('cakesToggle').addEventListener('click', function () {
  if (sim.phys && sim.phys.cakeDrawer) {
    sim.phys.cakeDrawer.toggle();
    $('cakesToggle').classList.toggle('on', sim.phys.cakeDrawer.isOpen());
  }
});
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

// ---- gyroscope easel: the phone's physical tilt drives the board ----------
// Tilt the device and the easel follows — angle from the tilt magnitude
// (asin(mag), capped at the slider's 75°), direction from the tilt vector.
// The easel slider hands over while the gyro holds the board.
let tilt = null, tiltEchoAt = 0;
$('tiltToggle').addEventListener('click', function () {
  if (tilt) {
    tilt.stop(); tilt = null;
    $('tiltToggle').classList.remove('on');
    easelEl.disabled = false;
    applyEasel(); // the slider takes the board back
    return;
  }
  const t = WashesMobile.tiltGravity(function (g) {
    const deg = Math.min(75, Math.round(Math.asin(Math.min(1, g.mag)) * 180 / Math.PI));
    if (sim.phys && sim.phys.setEasel) sim.phys.setEasel(deg);
    easelEl.value = String(deg);
    easelRead.textContent = deg + '°🧭';
    if (deg < 3) {
      wc.gravityStrength(0).edgeMode('closed');
    } else {
      const s = 0.03 * g.mag; // same law as the slider: 0.03 × sin(tilt)
      wc.edgeMode('closed-gravity')
        .gravityDirection({ x: g.x / g.mag, y: g.y / g.mag })
        .gravityStrength(s);
      const now = performance.now();
      if (now - tiltEchoAt > 500) {
        tiltEchoAt = now;
        gravRead.textContent = 'gyro ' + deg + "° → gravityDirection({x:" + (g.x / g.mag).toFixed(2) +
          ', y:' + (g.y / g.mag).toFixed(2) + '}).gravityStrength(' + s.toFixed(3) + ')';
      }
    }
  });
  if (!t.supported()) { status('// no gyroscope here — DeviceOrientationEvent unavailable'); return; }
  t.start().then(function (ok) {
    if (!ok) { status('// gyroscope permission declined'); return; }
    if (ballOn) $('ballToggle').click(); // one hand on the board at a time
    tilt = t;
    $('tiltToggle').classList.add('on');
    easelEl.disabled = true;
    status('gyro easel on — tilt the device and the board (and the washes) follow');
  });
});

// ---- ball joint: the board lifts onto a ball head — grab the frame that
// appears around the sheet and tip it any direction in 3D. The sheet's own
// downhill becomes the gravity (the spirit level on the frame shows it).
let ballOn = false, ballTimer = null, ballEchoAt = 0;
$('ballToggle').addEventListener('click', function () {
  ballOn = !ballOn;
  if (ballOn && tilt) { tilt.stop(); tilt = null; $('tiltToggle').classList.remove('on'); }
  if (sim.phys && sim.phys.setBallMode) sim.phys.setBallMode(ballOn);
  $('ballToggle').classList.toggle('on', ballOn);
  easelEl.disabled = ballOn;
  if (ballOn) {
    ballTimer = setInterval(applyBoard, 150);
    status('ball joint — grab the frame around the sheet and tip the board; its downhill IS the gravity');
  } else {
    clearInterval(ballTimer); ballTimer = null;
    applyEasel(); // the slider takes the board back
    status('back on the table easel — the slider drives the tilt');
  }
});
function applyBoard() {
  const t = sim.phys && sim.phys.boardTilt && sim.phys.boardTilt();
  if (!t) return;
  const deg = Math.round(Math.asin(Math.min(1, t.mag)) * 180 / Math.PI);
  easelEl.value = String(deg);
  easelRead.textContent = deg + '°⚪';
  if (t.mag < 0.03) {
    wc.gravityStrength(0).edgeMode('closed');
    gravRead.textContent = 'ball joint: level — gravityStrength(0)';
  } else {
    const s = 0.03 * t.mag; // same law as the slider: 0.03 × sin(tilt)
    wc.edgeMode('closed-gravity')
      .gravityDirection({ x: t.x, y: t.y })
      .gravityStrength(s);
    const now = performance.now();
    if (now - ballEchoAt > 500) {
      ballEchoAt = now;
      gravRead.textContent = 'ball ' + deg + "° → gravityDirection({x:" + t.x.toFixed(2) +
        ', y:' + t.y.toFixed(2) + '}).gravityStrength(' + s.toFixed(3) + ')';
    }
  }
}

// ---- panel ----------------------------------------------------------------
$('dryNow').addEventListener('click', function () { wc.dry(); status('dry()'); });
$('fresh').addEventListener('click', function () {
  sim.freshWater();
  if (sim.phys) sim.phys.rightGlass(); // a refilled glass is an upright glass
});
$('wipePalette').addEventListener('click', function () { sim.wipeWells(); });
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

status("create({ layering: 'glaze' }) · dry() — dip the glass, swirl a cake, mix a pool on the porcelain palette, paint. Mind the glass: the bench is rigid-body physics now, and it tips.");
