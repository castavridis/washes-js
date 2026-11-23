// glaze-demo.js — shared script for demos/glaze.html,
// demos/glaze-gravity.html and demos/glaze-outward.html: two sheets,
// 'mixed' vs layering: 'glaze',
// one mirrored stroke. A classic script (not a module) so the pages also
// open straight from disk.
//
// Page config, read from <body data-*>:
//   data-gravity="0.015" — pull on both sheets (edgeMode('closed-gravity')
//                          · gravityDirection(dir) · gravityStrength(x));
//                          absent/0 = flat table.
//   data-direction="radial" — gravityDirection for that pull (default
//                          'down'). 'radial' pulls outward from the centre:
//                          the Auto demo then paints rings instead of bands.
//   data-runs="1"        — create({ runs: true }): free water flows downhill,
//                          so loaded strokes drip (needs gravity).
//   data-waterload="2"   — waterLoad(x) for both sheets (default 1.2).
// Optional controls: #grav (gravityStrength slider) + #gravReadout,
// #runsToggle (runs(v) pill).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const statusEl = $('status');
  const status = (m) => { statusEl.textContent = m; };
  const PAPER = '#fdf3ee';
  const GRAVITY = Number(document.body.dataset.gravity || 0);
  let RUNS = document.body.dataset.runs === '1';
  const WATER = Number(document.body.dataset.waterload || 1.2);
  const DIRECTION = document.body.dataset.direction || 'down';
  const RADIAL = GRAVITY > 0 && (DIRECTION === 'radial' || DIRECTION === 'radial-in');

  // Two sheets, identical but for layering. Same seed → identical paper.
  // canvasScale: 1 — brush radii mean exactly the fraction of the side the
  // controls say, at any sheet size (the engine otherwise shrinks brushes
  // on sheets narrower than its 1080 px reference).
  const make = (host, layering) => window.Washes.create($(host), {
    layering, seed: 7, pointer: false, gpu: false, canvasScale: 1, runs: RUNS,
  });
  const mixed = make('stageMixed', 'mixed');
  const glaze = make('stageGlaze', 'glaze');
  const both = [mixed, glaze];
  const reads = new Map([[mixed, $('readMixed')], [glaze, $('readGlaze')]]);
  const history = new Map([[mixed, []], [glaze, []]]); // [{ mid, edge }] per glaze

  function setGravity(wc, s) {
    if (s > 0) wc.edgeMode('closed-gravity').gravityDirection(DIRECTION).gravityStrength(s);
    else wc.gravityStrength(0).edgeMode('closed');
  }
  function setup(wc) {
    wc.paperColor(PAPER).paintLoad(1.0).waterLoad(WATER).brushSize(0.03);
    wc.evaporation(Number($('evap').value));
    setGravity(wc, GRAVITY);
    // a fresh sheet starts damp; with runs on, damp paper runs too — so
    // start these sheets dry
    if (RUNS) wc.dry();
  }
  both.forEach(setup);

  let pig = 'yellow', drag = false, busy = false;

  // ---- mirrored pointer strokes: one gesture paints both sheets ----
  function locate(e, host) {
    const r = host.getBoundingClientRect();
    return { nx: (e.clientX - r.left) / r.width, ny: (e.clientY - r.top) / r.height };
  }
  function dab(p) {
    for (const wc of both) wc.stroke(p.nx, p.ny, { pigment: pig, strength: 0.6, nradius: wc.brushSize() });
  }
  for (const id of ['stageMixed', 'stageGlaze']) {
    const host = $(id);
    host.addEventListener('pointerdown', (e) => {
      if (busy) return;
      drag = true;
      if (host.setPointerCapture) try { host.setPointerCapture(e.pointerId); } catch (_) {}
      for (const wc of both) wc.penUp();
      const p = locate(e, host);
      dab(p);
      status(`stroke(${p.nx.toFixed(2)}, ${p.ny.toFixed(2)}, { pigment: '${pig}' }) → both sheets`);
    });
    host.addEventListener('pointermove', (e) => { if (drag) dab(locate(e, host)); });
    const end = () => { if (drag) for (const wc of both) wc.penUp(); drag = false; };
    host.addEventListener('pointerup', end);
    host.addEventListener('pointerleave', end);
    host.addEventListener('pointercancel', end);
  }

  // ---- read-outs: where the band's yellow sits after each glaze ----
  // sample(nx, ny).pigment.g = Hansa Yellow (channel 1): suspended +
  // deposited + (glaze) the dried layers.
  // Flat table: MIDDLE vs RIM — re-dissolved paint piles up at the rim as
  // each new wash carries it outward.
  // Gravity: UPPER HALF vs LOWER EDGE. The engine moves pigment only
  // through wet paper (water itself doesn't flow), so on a dry sheet a
  // wet stroke can't run down past itself: its paint slides to the
  // stroke's lower edge and pools there — and in mixed mode, so does the
  // dried paint each new glaze re-dissolves.
  const BAND_R = 0.05;
  function yellowAt(wc, ny) {
    let s = 0;
    for (const nx of [0.4, 0.45, 0.5, 0.55, 0.6]) s += wc.sample(nx, ny).pigment.g;
    return s / 5;
  }
  // the paint that RAN: mean yellow across the band's width, in the rows
  // under its lower edge (drips are sparse columns, so this stays small)
  function yellowBelow(wc) {
    let s = 0, n = 0;
    for (const k of [2.2, 3.2, 4.2, 5.2])
      for (let nx = 0.12; nx <= 0.881; nx += 0.01) { s += wc.sample(nx, 0.5 + BAND_R * k).pigment.g; n++; }
    return s / n;
  }
  // Radial: the same three numbers around a ring of radius RING_R —
  // its inner half, its outer edge, and the paint that ran outward.
  const RING_R = 0.22;
  function yellowOnCircle(wc, r) {
    let s = 0;
    for (let k = 0; k < 72; k++) {
      const a = (2 * Math.PI * k) / 72;
      s += wc.sample(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)).pigment.g;
    }
    return s / 72;
  }
  function measure(wc) {
    if (RADIAL) {
      const inner = (yellowOnCircle(wc, RING_R - BAND_R * 0.6) + yellowOnCircle(wc, RING_R - BAND_R * 0.2)) / 2;
      const outer = (yellowOnCircle(wc, RING_R + BAND_R * 0.6) + yellowOnCircle(wc, RING_R + BAND_R * 0.9)) / 2;
      let ran = 0;
      for (const k of [2.2, 3.2, 4.2, 5.2]) ran += yellowOnCircle(wc, RING_R + BAND_R * k) / 4;
      return { mid: inner, edge: outer, ran };
    }
    if (GRAVITY > 0) {
      const upper = (yellowAt(wc, 0.5 - BAND_R * 0.6) + yellowAt(wc, 0.5 - BAND_R * 0.2)) / 2;
      const lower = (yellowAt(wc, 0.5 + BAND_R * 0.6) + yellowAt(wc, 0.5 + BAND_R * 0.9)) / 2;
      return { mid: upper, edge: lower, ran: yellowBelow(wc) };
    }
    const mid = yellowAt(wc, 0.5);
    return { mid, edge: (yellowAt(wc, 0.5 - BAND_R * 0.95) + yellowAt(wc, 0.5 + BAND_R * 0.95)) / 2 };
  }
  const MID_LABEL = RADIAL ? 'inner half' : GRAVITY > 0 ? 'upper half' : 'middle    ';
  const EDGE_LABEL = RADIAL ? 'outer edge' : GRAVITY > 0 ? 'lower edge' : 'rim       ';
  const RAN_LABEL = RADIAL ? 'ran out   ' : 'ran below ';
  function showReadouts() {
    for (const wc of both) {
      const h = history.get(wc);
      reads.get(wc).textContent = h.length
        ? MID_LABEL + ' ' + h.map((v) => v.mid.toFixed(3)).join(' → ') +
          '\n' + EDGE_LABEL + ' ' + h.map((v) => v.edge.toFixed(3)).join(' → ') +
          (GRAVITY > 0 ? '\n' + RAN_LABEL + ' ' + h.map((v) => v.ran.toFixed(3)).join(' → ') : '')
        : '';
    }
  }

  // ---- side panel ----
  function selectPig(name) {
    pig = name;
    document.querySelectorAll('[data-pig]').forEach((x) => x.classList.toggle('on', x.dataset.pig === name));
  }
  document.querySelectorAll('[data-pig]').forEach((b) => b.addEventListener('click', () => {
    selectPig(b.dataset.pig);
    status(`pigment: '${pig}'`);
  }));

  $('react').addEventListener('input', (e) => {
    const x = Number(e.target.value);
    glaze.reactivation(x);
    $('reactReadout').textContent = `reactivation(${x.toFixed(2)})`;
    status(`glaze.reactivation(${x.toFixed(2)}) — reads back ${glaze.reactivation().toFixed(2)}`);
  });
  // v2.5 — pigment permanence: slider values start from the live getters.
  if ($('scrub')) {
    $('scrub').value = String(glaze.scrub());
    $('scrubReadout').textContent = `scrub(${glaze.scrub().toFixed(2)})`;
    $('scrub').addEventListener('input', (e) => {
      const x = Number(e.target.value);
      glaze.scrub(x);
      $('scrubReadout').textContent = `scrub(${x.toFixed(2)})`;
      status(`glaze.scrub(${x.toFixed(2)}) — reads back ${glaze.scrub().toFixed(2)}`);
    });
  }
  if ($('stain')) {
    $('stain').value = String(glaze.wetStain());
    $('stainReadout').textContent = `wetStain(${glaze.wetStain().toFixed(2)})`;
    $('stain').addEventListener('input', (e) => {
      const x = Number(e.target.value);
      glaze.wetStain(x);
      $('stainReadout').textContent = `wetStain(${x.toFixed(2)})`;
      status(`glaze.wetStain(${x.toFixed(2)}) — reads back ${glaze.wetStain().toFixed(2)}`);
    });
  }
  $('evap').addEventListener('input', (e) => {
    const m = Number(e.target.value);
    for (const wc of both) wc.evaporation(m);
    $('evapReadout').textContent = `evaporation(${m})`;
    status(`evaporation(${m}) → both sheets`);
  });
  if ($('grav')) {
    $('grav').value = String(GRAVITY);
    $('grav').addEventListener('input', (e) => {
      const s = Number(e.target.value);
      for (const wc of both) setGravity(wc, s);
      $('gravReadout').textContent = `gravityStrength(${s.toFixed(3)})`;
      status(s > 0
        ? `edgeMode('closed-gravity').gravityDirection('${DIRECTION}').gravityStrength(${s.toFixed(3)}) → both sheets`
        : 'gravityStrength(0) → both sheets lie flat');
    });
    $('gravReadout').textContent = `gravityStrength(${GRAVITY.toFixed(3)})`;
  }
  if ($('runsToggle')) {
    const show = () => {
      $('runsToggle').textContent = `runs(${RUNS})`;
      $('runsToggle').classList.toggle('on', RUNS);
    };
    show();
    $('runsToggle').addEventListener('click', () => {
      RUNS = !RUNS;
      for (const wc of both) wc.runs(RUNS);
      show();
      status(`runs(${RUNS}) → both sheets — ` + (RUNS
        ? 'free water now flows downhill: loaded strokes drip'
        : 'water stays put again: wet paint only pools at a stroke\'s ' + (RADIAL ? 'outer' : 'lower') + ' edge'));
    });
  }
  $('dryNow').addEventListener('click', () => {
    for (const wc of both) wc.dry();
    showReadouts();
    status('dry() → both sheets: everything wet settles now (on the glaze sheet, into the dried layers)');
  });
  $('clear').addEventListener('click', () => {
    for (const wc of both) { wc.clearPaint(); if (RUNS) wc.dry(); }
    for (const h of history.values()) h.length = 0;
    showReadouts();
    status('clearPaint() → both sheets');
  });

  let snapshot = null;
  $('snap').addEventListener('click', () => {
    snapshot = glaze.saveState();
    const planes = ['fluid', 'pigment', 'deposit', 'paper', 'fixedBase', 'fixedTop'].filter((k) => snapshot[k]);
    status(`glaze.saveState() → format "${snapshot.format}", planes: ${planes.join(', ')}`);
  });
  $('restore').addEventListener('click', () => {
    if (!snapshot) { status('no snapshot yet — click Snapshot first'); return; }
    glaze.loadState(snapshot);
    showReadouts();
    status(`glaze.loadState(snapshot) — layering() reads back '${glaze.layering()}'`);
  });

  // ---- the auto demo: three yellow glazes, each dried naturally, then blue ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function dryNaturally() {
    // run('until-dry') keeps both sheets stepping until they settle; 'dry'
    // fires once the wetness is essentially gone, then dry() settles the
    // last damp cells so the next glaze lands on fully dried paint.
    await Promise.all(both.map((wc) => { wc.run('until-dry'); return wc.once('dry'); }));
    for (const wc of both) wc.dry();
    await sleep(120);
  }
  function band(wc, pigment, y) {
    wc.penUp();
    if (RADIAL) {
      // a ring: one continuous stroke around the centre
      for (let k = 0; k <= 96; k++) {
        const a = (2 * Math.PI * k) / 96;
        wc.stroke(0.5 + RING_R * Math.cos(a), 0.5 + RING_R * Math.sin(a), { pigment, strength: 0.7, nradius: BAND_R });
      }
    } else {
      wc.line(0.12, y, 0.88, y, { pigment, strength: 0.7, nradius: BAND_R });
    }
    wc.penUp();
  }
  $('auto').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('auto').disabled = true;
    try {
      for (const wc of both) wc.clearPaint();
      for (const h of history.values()) h.length = 0;
      showReadouts();
      // clearPaint() leaves the fresh sheet damp; with runs on that would
      // run, so dry it at once — otherwise let it dry naturally
      if (RUNS) for (const wc of both) wc.dry();
      else await dryNaturally();
      for (let k = 1; k <= 3; k++) {
        for (const wc of both) band(wc, 'yellow', 0.5);
        status(`glaze ${k}/3: ` + (RADIAL
          ? `a ring of stroke(nx, ny, { pigment: 'yellow' }) at r = ${RING_R}`
          : "line(0.12, 0.5, 0.88, 0.5, { pigment: 'yellow' })") + ' → drying naturally…');
        await dryNaturally();
        for (const wc of both) history.get(wc).push(measure(wc));
        showReadouts();
      }
      for (const wc of both) {
        wc.penUp();
        wc.line(0.5, 0.18, 0.5, 0.82, { pigment: 'blue', strength: 0.7, nradius: BAND_R });
        wc.penUp();
      }
      status(`line(0.5, 0.18, 0.5, 0.82, { pigment: 'blue' }) across the ${RADIAL ? 'rings' : 'bands'} → drying…`);
      await dryNaturally();
      showReadouts();
      const [m, g] = both.map((wc) => history.get(wc).at(-1));
      const [mid, edge] = RADIAL ? ['inner half', 'outer edge'] : GRAVITY > 0 ? ['upper half', 'lower edge'] : ['middle', 'rim'];
      status(`done — after three glazes: ${mid} ${m.mid.toFixed(3)} / ${edge} ${m.edge.toFixed(3)} yellow on 'mixed', ` +
        `${g.mid.toFixed(3)} / ${g.edge.toFixed(3)} on 'glaze'. Where the blue crosses, the glaze sheet layers it over the dried yellow.`);
    } finally {
      busy = false;
      $('auto').disabled = false;
    }
  });

  // ---- dryness heat maps: the wet field under each sheet ----
  // One sequential hue (blue): bone-dry paper recedes into the panel, and
  // the more water a cell holds the lighter it reads. Sampled every other
  // grid cell with sample(nx, ny).wetness, eight times a second.
  const HEAT_RAMP = ['#0d366b', '#104281', '#184f95', '#1c5cab', '#256abf', '#2a78d6',
    '#3987e5', '#5598e7', '#6da7ec', '#86b6ef', '#9ec5f4', '#b7d3f6', '#cde2fb'];
  const HEAT_SURFACE = '#16191e';
  const FILM = 0.12; // what the paper holds: runs move only the water above it
  const hex = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const HEAT_LUT = new Uint8ClampedArray(256 * 3);
  {
    const surf = hex(HEAT_SURFACE), ramp = HEAT_RAMP.map(hex);
    for (let v = 0; v < 256; v++) {
      const w = v / 255;
      let c;
      if (w < 0.004) c = surf; // dry
      else {
        const t = w * (ramp.length - 1), k = Math.min(ramp.length - 2, Math.floor(t)), f = t - k;
        c = ramp[k].map((x, j) => x + (ramp[k + 1][j] - x) * f);
      }
      HEAT_LUT[v * 3] = c[0]; HEAT_LUT[v * 3 + 1] = c[1]; HEAT_LUT[v * 3 + 2] = c[2];
    }
  }
  const heatCss = document.createElement('style');
  heatCss.textContent = `
    .heat{ margin-top:10px; }
    .heat .heatlab{ font:12px/1.4 ui-monospace,Menlo,Consolas,monospace; color:var(--dim); margin:0 0 6px; }
    .heat .heatbox{ position:relative; }
    .heat canvas{ display:block; width:100%; aspect-ratio:1/1; background:${HEAT_SURFACE};
      border:1px solid var(--line); border-radius:14px; }
    .heat .heattip{ position:absolute; pointer-events:none; padding:4px 7px; border-radius:7px;
      background:#0e1013e6; border:1px solid var(--line); color:var(--ink);
      font:11px/1.4 ui-monospace,Menlo,Consolas,monospace; white-space:nowrap; transform:translate(10px,-50%); }
    .heat .heatkey{ position:relative; height:10px; margin:8px 0 2px; border-radius:5px;
      background:linear-gradient(90deg, ${HEAT_SURFACE} 0%, ${HEAT_RAMP[0]} 0.4%, ${HEAT_RAMP.join(', ')}); }
    .heat .heatkey i{ position:absolute; top:-3px; bottom:-3px; width:1px; background:var(--ink); opacity:.55; }
    .heat .heatticks{ position:relative; height:16px; font:10px/1.4 ui-monospace,Menlo,Consolas,monospace; color:var(--dim); }
    .heat .heatticks span{ position:absolute; transform:translateX(-50%); white-space:nowrap; }
    .heat .heatticks span:first-child{ transform:none; }
    .heat .heatticks span:last-child{ transform:translateX(-100%); }
    .heat .heatstat{ font:12px/1.5 ui-monospace,Menlo,Consolas,monospace; color:var(--dim); }`;
  document.head.appendChild(heatCss);
  const heats = [];
  function makeHeat(wc, afterId) {
    const after = $(afterId);
    const wrap = document.createElement('div');
    wrap.className = 'heat';
    wrap.innerHTML =
      '<div class="heatlab">dryness — <code class="api">sample(nx, ny).wetness</code></div>' +
      '<div class="heatbox"><canvas role="img" aria-label="Wetness heat map of this sheet"></canvas><div class="heattip" hidden></div></div>' +
      `<div class="heatkey"><i style="left:${FILM * 100}%"></i></div>` +
      `<div class="heatticks"><span style="left:0">0 dry</span><span style="left:${FILM * 100}%">${FILM} film</span>` +
      '<span style="left:50%">0.5</span><span style="left:100%">1 saturated</span></div>' +
      '<div class="heatstat"></div>';
    after.insertAdjacentElement('afterend', wrap);
    const canvas = wrap.querySelector('canvas'), tip = wrap.querySelector('.heattip');
    const h = { wc, canvas, tip, stat: wrap.querySelector('.heatstat'), ctx: canvas.getContext && canvas.getContext('2d'), img: null };
    // hover: the wetness under the pointer
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
      if (!(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1)) { tip.hidden = true; return; }
      const w = wc.sample(nx, ny).wetness;
      tip.textContent = w < 0.004 ? 'dry' : `wetness ${w.toFixed(2)}` + (w <= FILM ? ' · film' : '');
      tip.style.left = `${e.clientX - r.left}px`;
      tip.style.top = `${e.clientY - r.top}px`;
      tip.hidden = false;
    });
    canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
    heats.push(h);
  }
  function drawHeat(h) {
    const { gridWidth: GW, gridHeight: GH } = h.wc.grid.size();
    const cols = Math.max(1, GW >> 1), rows = Math.max(1, GH >> 1);
    if (h.canvas.width !== cols || h.canvas.height !== rows) {
      h.canvas.width = cols; h.canvas.height = rows;
      h.img = h.ctx && h.ctx.createImageData ? h.ctx.createImageData(cols, rows) : null;
    }
    let damp = 0, water = 0, wettest = 0;
    const px = h.img && h.img.data;
    for (let j = 0; j < rows; j++) {
      const gy = Math.min(GH - 1, j * 2 + 1);
      for (let i = 0; i < cols; i++) {
        const w = h.wc.grid.sample(Math.min(GW - 1, i * 2 + 1), gy).wetness;
        if (w > 0.04) damp++;
        water += w;
        if (w > wettest) wettest = w;
        if (px) {
          const v = Math.max(0, Math.min(255, Math.round(w * 255))) * 3, o = (j * cols + i) * 4;
          px[o] = HEAT_LUT[v]; px[o + 1] = HEAT_LUT[v + 1]; px[o + 2] = HEAT_LUT[v + 2]; px[o + 3] = 255;
        }
      }
    }
    if (h.img) h.ctx.putImageData(h.img, 0, 0);
    h.stat.textContent = `damp ${(100 * damp / (cols * rows)).toFixed(1)}% of the sheet · ` +
      `water ≈ ${(water * 4).toFixed(0)} cells' worth · wettest ${wettest.toFixed(2)}`;
  }
  makeHeat(mixed, 'readMixed');
  makeHeat(glaze, 'readGlaze');
  setInterval(() => { if (!document.hidden) heats.forEach(drawHeat); }, 125);
  heats.forEach(drawHeat);

  selectPig('yellow');
  showReadouts();
  status(`ready — engine ${window.Washes.version} · two sheets, one stroke` +
    (GRAVITY > 0 ? ` · gravity ${RADIAL ? 'outward' : DIRECTION} ${GRAVITY}` : ''));
})();
