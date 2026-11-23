// paintbench.js — a slightly skeuomorphic painting bench for the washes engine.
// A side-view water glass (dip depth sets how fast water loads; the brush's
// reservoir is finite), three paint cakes to swirl pigment from, and a sheet
// of glaze-mode paper. The brush reservoir lives in this page; it is pushed
// into the engine through waterLoad()/paintLoad()/brushMode() before strokes.
(function () {
  'use strict';

  // ---- tunables -----------------------------------------------------------
  var T = {
    DIP_RATE: 1.4,            // water/sec at full submersion (scaled by depth)
    RINSE_RATE: 2.0,          // 1/sec exchange rate between bristles and glass water
    MURK_TO_GLASS: 0.9,       // fraction of shed pigment that becomes glass murk
    MURK_EQ: 0.6,             // bristles relax toward murk*this while soaking
    SWIRL_PIG_PER_PX: 0.006,  // pigment gained per CSS px travelled in a cake
    SWIRL_WATER_COST: 0.15,   // water spent per unit pigment actually lifted
    STROKE_WATER_PER_DIST: 0.35, // reservoir spent per normalized unit of paper travel
    STROKE_PAINT_PER_DIST: 0.3,
    FADE_THRESHOLD: 0.35,     // below: deposits fade out as the reservoir empties
    DEAD_THRESHOLD: 0.05,     // below: no stroke() at all
    WATERLOAD_MIN: 0.15,
    WATERLOAD_MAX: 1.2,       // the brush caps cell wetness at 1.0; >~0.6 adds little
    STRENGTH_BASE: 0.65,
    SHARE_MIN: 0.05           // pigment share below this is not stroked or shown
  };

  var PIGS = ['rose', 'yellow', 'blue'];
  var FALLBACK = { rose: '#d6407e', yellow: '#f0c428', blue: '#4a86c6' };

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function hexRgb(h) {
    var m = /^#?([0-9a-f]{6})$/i.exec(h);
    if (!m) return [200, 200, 200];
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  var paperEl = $('paper'), benchEl = $('bench'), overlayEl = $('brushLayer'), tableEl = $('table');
  var statusEl = $('status');
  function status(m) { statusEl.textContent = m; }

  // ---- engine -------------------------------------------------------------
  var wc = window.Washes.create(paperEl, {
    gpu: false, pointer: false, layering: 'glaze', canvasScale: 1, seed: 7
  });
  function setupSheet() {
    wc.paperColor('#fdf3ee').brushSize(0.035).evaporation(10);
    wc.dry(); // the sheet starts damp; glazes need a dry base
  }
  setupSheet();
  var BRUSH_R = wc.brushSize();

  var COLORS = { rose: FALLBACK.rose, yellow: FALLBACK.yellow, blue: FALLBACK.blue };
  try {
    var recs = wc.palette();
    for (var ri = 0; ri < recs.length; ri++) {
      var rec = recs[ri];
      if (rec && typeof rec.color === 'string' && FALLBACK[rec.name]) COLORS[rec.name] = rec.color;
    }
  } catch (e) { /* stock records may be K/S-only; fallbacks stand */ }

  // ---- state --------------------------------------------------------------
  var brush = {
    water: 0.5,
    pigs: { rose: 0, yellow: 0, blue: 0 },
    x: 0, y: 0,            // table-local CSS px (for the cursor overlay)
    cx: 0, cy: 0,          // client coords (for zone classification)
    press: 0.7,
    down: false, zone: 'air', visible: false
  };
  var glass = { murk: { rose: 0, yellow: 0, blue: 0 } };
  var cakes = { rose: { wear: 0 }, yellow: { wear: 0 }, blue: { wear: 0 } };

  var dip = { active: false, maxDepth: 0, gained: 0 };
  var fadeEchoed = false, deadEchoed = false;
  var prevPaper = null;      // last normalized paper point in the current stretch
  var prevBench = null;      // last bench-local point while swirling
  var swirlEchoAt = 0, rippleAt = 0, murkReadAt = 0;
  var ripples = [], wisps = [];

  function totalPigs() { return brush.pigs.rose + brush.pigs.yellow + brush.pigs.blue; }
  function mixColor(pigs, fallbackPale) {
    var tot = pigs.rose + pigs.yellow + pigs.blue;
    if (tot <= 0.001) return fallbackPale || [203, 191, 174];
    var out = [0, 0, 0];
    for (var i = 0; i < PIGS.length; i++) {
      var c = hexRgb(COLORS[PIGS[i]]), w = pigs[PIGS[i]] / tot;
      out[0] += c[0] * w; out[1] += c[1] * w; out[2] += c[2] * w;
    }
    var dark = 1 - 0.2 * clamp(tot, 0, 1); // heavier loads read a touch deeper
    return [out[0] * dark | 0, out[1] * dark | 0, out[2] * dark | 0];
  }
  function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

  // ---- bench layout -------------------------------------------------------
  var B = {};               // boxes, bench-local CSS px
  var benchCtx, overlayCtx;

  function sizeCanvas(cv) {
    var r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr));
    cv.height = Math.max(1, Math.round(r.height * dpr));
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function layoutBench() {
    benchCtx = sizeCanvas(benchEl);
    overlayCtx = sizeCanvas(overlayEl);
    var W = benchEl.getBoundingClientRect().width, H = 150;
    var s = clamp(W / 640, 0.55, 1);
    var x = 18 * s;
    B.glass = { x: x, y: 12, w: 72 * s, h: H - 24 };
    B.glass.waterY = B.glass.y + B.glass.h * 0.35;
    x += B.glass.w + 30 * s;
    B.cakes = {};
    for (var i = 0; i < PIGS.length; i++) {
      B.cakes[PIGS[i]] = { x: x, y: (H - 52) / 2, w: 64 * s, h: 52 };
      x += 64 * s + 14 * s;
    }
    x += 14 * s;
    B.tap = { x: x, y: (H - 58) / 2, w: 46 * s, h: 58 };
    B.gauge = { x: W - 68 * s, y: 14, w: 58 * s, h: H - 28 };
    // align the caption row with the bench objects
    $('capGlass').style.width = (B.glass.x + B.glass.w + 8) + 'px';
    $('capCakes').style.width = (B.cakes.blue.x + B.cakes.blue.w - B.cakes.rose.x + 8) + 'px';
    $('capTap').style.width = (B.tap.w + 20) + 'px';
    $('capGauge').style.flex = '1';
    $('capGauge').style.textAlign = 'right';
  }

  function inBox(b, x, y) { return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; }

  // Classify a client-coordinate point into a bench/paper zone.
  function classify(cx, cy) {
    var pr = paperEl.getBoundingClientRect();
    if (cx >= pr.left && cx <= pr.right && cy >= pr.top && cy <= pr.bottom) {
      return { zone: 'paper', nx: (cx - pr.left) / pr.width, ny: (cy - pr.top) / pr.height };
    }
    var br = benchEl.getBoundingClientRect();
    var x = cx - br.left, y = cy - br.top;
    if (x >= 0 && x <= br.width && y >= 0 && y <= br.height) {
      if (inBox(B.glass, x, y)) return { zone: 'glass', x: x, y: y };
      for (var i = 0; i < PIGS.length; i++) {
        if (inBox(B.cakes[PIGS[i]], x, y)) return { zone: 'cake', pig: PIGS[i], x: x, y: y };
      }
      if (inBox(B.tap, x, y)) return { zone: 'tap', x: x, y: y };
      if (inBox(B.gauge, x, y)) return { zone: 'gauge', x: x, y: y };
      return { zone: 'bench', x: x, y: y };
    }
    return { zone: 'air' };
  }

  // ---- brush -> engine ----------------------------------------------------
  function activePigs() {
    var tot = totalPigs(), out = [];
    if (tot <= 0) return out;
    for (var i = 0; i < PIGS.length; i++) {
      if (brush.pigs[PIGS[i]] / tot > T.SHARE_MIN) out.push(PIGS[i]);
    }
    return out;
  }

  // 1 while the reservoir is comfortable, sinking to 0 at DEAD_THRESHOLD —
  // a parched brush fades out instead of switching texture.
  function fadeFactor() {
    return clamp((brush.water - T.DEAD_THRESHOLD) / (T.FADE_THRESHOLD - T.DEAD_THRESHOLD), 0, 1);
  }

  function pushBrushToEngine(slots) {
    // Each coincident stroke stamps its own water, so split the load across
    // the active pigment slots to keep mixed loads from flooding the sheet.
    var load = lerp(T.WATERLOAD_MIN, T.WATERLOAD_MAX, brush.water) / Math.max(1, slots);
    wc.waterLoad(load);
    wc.paintLoad(Math.min(1, totalPigs()));
    if (brush.water < T.FADE_THRESHOLD) {
      if (!fadeEchoed) {
        status('// reservoir low — strokes fading (waterLoad ' + load.toFixed(2) + ')');
        fadeEchoed = true;
      }
    } else {
      fadeEchoed = false;
    }
  }

  function dominantPig() {
    var best = null, bv = 0;
    for (var i = 0; i < PIGS.length; i++) {
      if (brush.pigs[PIGS[i]] > bv) { bv = brush.pigs[PIGS[i]]; best = PIGS[i]; }
    }
    return best;
  }

  function dabAt(nx, ny, announce) {
    if (brush.water < T.DEAD_THRESHOLD) {
      if (!deadEchoed) { status('// brush is dry — dip the glass'); deadEchoed = true; }
      return;
    }
    deadEchoed = false;
    var tot = totalPigs();
    var slots = activePigs();
    var fade = fadeFactor();
    var nr = BRUSH_R * (0.6 + 0.4 * brush.water); // a parched brush paints narrower
    if (tot < 0.04) {
      // clean wet brush: a water stroke scrubs and lifts instead of depositing
      pushBrushToEngine(1);
      wc.stroke(nx, ny, { pigment: 'water', strength: T.STRENGTH_BASE * brush.press * fade, nradius: nr });
      if (announce) status('stroke(' + nx.toFixed(2) + ', ' + ny.toFixed(2) + ', { pigment: \'water\' }) — a clean wet brush lifts paint');
    } else {
      pushBrushToEngine(slots.length);
      for (var i = 0; i < slots.length; i++) {
        var k = slots[i];
        wc.stroke(nx, ny, {
          pigment: k,
          strength: T.STRENGTH_BASE * brush.press * fade * (brush.pigs[k] / tot),
          nradius: nr
        });
      }
      if (announce) status('stroke(' + nx.toFixed(2) + ', ' + ny.toFixed(2) + ', { pigment: \'' + dominantPig() + '\' })');
    }
  }

  function depleteOnPaper(dist) {
    brush.water = Math.max(0, brush.water - dist * T.STROKE_WATER_PER_DIST * brush.press);
    var tot = totalPigs();
    if (tot > 0) {
      var loss = dist * T.STROKE_PAINT_PER_DIST * brush.press;
      for (var i = 0; i < PIGS.length; i++) {
        var k = PIGS[i];
        brush.pigs[k] = Math.max(0, brush.pigs[k] - loss * (brush.pigs[k] / tot));
      }
    }
  }

  // ---- zone transitions ---------------------------------------------------
  function leaveZone(zone) {
    if (zone === 'paper') { wc.penUp(); prevPaper = null; }
    if (zone === 'cake') prevBench = null;
    if (zone === 'glass' && dip.active) {
      dip.active = false;
      if (dip.gained > 0.01) {
        status('waterLoad(' + lerp(T.WATERLOAD_MIN, T.WATERLOAD_MAX, brush.water).toFixed(2)
          + ').paintLoad(' + Math.min(1, totalPigs()).toFixed(2)
          + ') — dipped ' + dip.maxDepth.toFixed(2) + ' deep');
      }
      dip.maxDepth = 0; dip.gained = 0;
    }
  }

  function freshWater() {
    glass.murk.rose = 0; glass.murk.yellow = 0; glass.murk.blue = 0;
    wisps.length = 0;
    updateMurkReadout();
    status('// fresh water — glass rinsed (page state, no engine call)');
  }

  // the panel's live tally of how much pigment the glass water holds
  function updateMurkReadout() {
    var m = glass.murk, tot = m.rose + m.yellow + m.blue;
    $('murkReadout').textContent = tot < 0.005
      ? 'glass — clean water'
      : 'glass pigment — rose ' + m.rose.toFixed(2) + ' · yellow ' + m.yellow.toFixed(2)
        + ' · blue ' + m.blue.toFixed(2) + ' · Σ ' + tot.toFixed(2);
  }

  // ---- pointer flow -------------------------------------------------------
  function updatePointer(e) {
    var tr = tableEl.getBoundingClientRect();
    brush.cx = e.clientX; brush.cy = e.clientY;
    brush.x = e.clientX - tr.left; brush.y = e.clientY - tr.top;
    brush.press = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 0.7;
    brush.visible = true;
  }

  tableEl.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    tableEl.setPointerCapture(e.pointerId);
    updatePointer(e);
    var c = classify(brush.cx, brush.cy);
    brush.down = true;
    brush.zone = c.zone;
    if (c.zone === 'paper') {
      wc.penUp();
      prevPaper = { nx: c.nx, ny: c.ny };
      dabAt(c.nx, c.ny, true);
    } else if (c.zone === 'cake') {
      prevBench = { x: c.x, y: c.y };
    } else if (c.zone === 'tap') {
      freshWater();
    }
  });

  tableEl.addEventListener('pointermove', function (e) {
    updatePointer(e);
    if (!brush.down) { brush.zone = classify(brush.cx, brush.cy).zone; return; }
    var c = classify(brush.cx, brush.cy);
    if (c.zone !== brush.zone) {
      leaveZone(brush.zone);
      brush.zone = c.zone;
      if (c.zone === 'paper') { prevPaper = { nx: c.nx, ny: c.ny }; dabAt(c.nx, c.ny, true); return; }
      if (c.zone === 'cake') { prevBench = { x: c.x, y: c.y }; return; }
    }
    if (c.zone === 'paper' && prevPaper) {
      var dist = Math.hypot(c.nx - prevPaper.nx, c.ny - prevPaper.ny);
      depleteOnPaper(dist);
      dabAt(c.nx, c.ny, false);
      prevPaper = { nx: c.nx, ny: c.ny };
    } else if (c.zone === 'cake' && prevBench) {
      var d = Math.hypot(c.x - prevBench.x, c.y - prevBench.y);
      var gain = d * T.SWIRL_PIG_PER_PX * Math.sqrt(brush.water); // a dry brush lifts little
      // only pigment the bristles can still hold costs water or wears the cake
      gain = Math.min(1 - brush.pigs[c.pig], gain);
      if (gain > 0) {
        brush.pigs[c.pig] += gain;
        brush.water = Math.max(0, brush.water - gain * T.SWIRL_WATER_COST);
        cakes[c.pig].wear = Math.min(1, cakes[c.pig].wear + gain * 0.02);
        var now = performance.now();
        if (now - swirlEchoAt > 250) {
          swirlEchoAt = now;
          status('paintLoad(' + Math.min(1, totalPigs()).toFixed(2) + ') — loading \'' + c.pig + '\'');
        }
      }
      prevBench = { x: c.x, y: c.y };
    }
  });

  function endPointer(e) {
    if (!brush.down) return;
    brush.down = false;
    leaveZone(brush.zone);
    brush.zone = classify(brush.cx, brush.cy).zone;
    wc.penUp();
  }
  tableEl.addEventListener('pointerup', endPointer);
  tableEl.addEventListener('pointercancel', endPointer);
  tableEl.addEventListener('pointerleave', function () { if (!brush.down) brush.visible = false; });

  // ---- panel --------------------------------------------------------------
  $('dryNow').addEventListener('click', function () { wc.dry(); status('dry()'); });
  $('fresh').addEventListener('click', function () { freshWater(); });
  $('clear').addEventListener('click', function () {
    wc.clearPaint(); wc.dry();
    status('clearPaint() → dry()');
  });
  $('reset').addEventListener('click', function () {
    wc.reset(); setupSheet(); applyGravity(false);
    status('reset() → dry()');
  });

  // ---- gravity + runs -----------------------------------------------------
  var gravDir = 'flat', runsOn = false;
  var gravEl = $('grav'), gravRead = $('gravReadout');
  var DIR_PILLS = { flat: $('gravFlat'), down: $('gravDown'), radial: $('gravRadial') };

  function applyGravity(echo) {
    var s = Number(gravEl.value);
    if (gravDir === 'flat') {
      wc.gravityStrength(0).edgeMode('closed');
      gravRead.textContent = 'gravityStrength(0) — flat on the table';
      if (echo) status('gravityStrength(0).edgeMode(\'closed\') — the sheet lies flat');
    } else {
      wc.edgeMode('closed-gravity').gravityDirection(gravDir).gravityStrength(s);
      gravRead.textContent = 'gravityDirection(\'' + gravDir + '\').gravityStrength(' + s.toFixed(3) + ')';
      if (echo) status('edgeMode(\'closed-gravity\').gravityDirection(\'' + gravDir + '\').gravityStrength(' + s.toFixed(3) + ')');
    }
  }
  Object.keys(DIR_PILLS).forEach(function (d) {
    DIR_PILLS[d].addEventListener('click', function () {
      gravDir = d;
      for (var k in DIR_PILLS) DIR_PILLS[k].classList.toggle('on', k === d);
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

  // ---- the rAF tick: glass physics + all bench drawing --------------------
  var lastT = performance.now();

  function tick(nowMs) {
    var dt = Math.min(0.05, (nowMs - lastT) / 1000);
    lastT = nowMs;

    // dip + rinse accrue while the pointer holds still, so they live here
    if (brush.down && brush.zone === 'glass') {
      var c = classify(brush.cx, brush.cy);
      if (c.zone === 'glass') {
        var depth = clamp((c.y - B.glass.waterY) / (B.glass.y + B.glass.h - 8 - B.glass.waterY), 0, 1);
        if (depth > 0) {
          dip.active = true;
          dip.maxDepth = Math.max(dip.maxDepth, depth);
          var dw = Math.min(1 - brush.water, depth * T.DIP_RATE * dt);
          brush.water += dw;
          dip.gained += dw;
          // bristles relax toward the water's dirtiness: a loaded brush sheds
          // pigment into the glass, and a brush left soaking in a murky glass
          // slowly discolors toward murk * MURK_EQ (the glass is big, so its
          // murk doesn't drop when the brush takes some up)
          var relaxF = (1 - Math.exp(-T.RINSE_RATE * dt)) * (0.3 + 0.7 * depth);
          for (var j = 0; j < PIGS.length; j++) {
            var p = PIGS[j];
            var delta = (brush.pigs[p] - glass.murk[p] * T.MURK_EQ) * relaxF;
            if (delta > 0) {
              brush.pigs[p] -= delta;
              glass.murk[p] = Math.min(1, glass.murk[p] + delta * T.MURK_TO_GLASS);
              if (delta > 0.0004 && wisps.length < 24) {
                wisps.push({
                  x: c.x + (Math.random() - 0.5) * 8, y: c.y + 4,
                  r: 3 + Math.random() * 4, a: 0.5, vy: 14 + Math.random() * 10,
                  color: hexRgb(COLORS[p])
                });
              }
            } else if (delta < 0) {
              brush.pigs[p] = Math.min(1, brush.pigs[p] - delta);
            }
          }
          if (nowMs - rippleAt > 180) {
            rippleAt = nowMs;
            ripples.push({ x: clamp(c.x, B.glass.x + 10, B.glass.x + B.glass.w - 10), r: 3, a: 0.4 });
          }
        }
      }
    }

    for (var w = wisps.length - 1; w >= 0; w--) {
      var ws = wisps[w];
      ws.y += ws.vy * dt; ws.r += 6 * dt; ws.a -= 0.5 * dt;
      if (ws.a <= 0 || ws.y > B.glass.y + B.glass.h - 6) wisps.splice(w, 1);
    }
    for (var r = ripples.length - 1; r >= 0; r--) {
      ripples[r].r += 26 * dt; ripples[r].a -= 0.8 * dt;
      if (ripples[r].a <= 0) ripples.splice(r, 1);
    }

    if (nowMs - murkReadAt > 250) { murkReadAt = nowMs; updateMurkReadout(); }
    drawBench();
    drawOverlay();
    requestAnimationFrame(tick);
  }

  // ---- painterly drawing --------------------------------------------------
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function murkColor() {
    var tot = glass.murk.rose + glass.murk.yellow + glass.murk.blue;
    var c = mixColor(glass.murk, [150, 180, 200]);
    return { c: c, tot: tot, alpha: clamp(0.14 + tot * 0.75, 0.14, 0.88) };
  }

  function drawBench() {
    var W = benchEl.getBoundingClientRect().width, H = 150;
    var ctx = benchCtx;
    ctx.clearRect(0, 0, W, H);

    // tabletop: dark wood with a faint grain
    roundRect(ctx, 0, 0, W, H, 12);
    var wood = ctx.createLinearGradient(0, 0, 0, H);
    wood.addColorStop(0, '#221a12');
    wood.addColorStop(1, '#17110b');
    ctx.fillStyle = wood;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,235,200,0.03)';
    ctx.lineWidth = 1;
    for (var g = 0; g < 7; g++) {
      ctx.beginPath();
      ctx.moveTo(0, 12 + g * 21 + Math.sin(g * 1.7) * 4);
      ctx.bezierCurveTo(W * 0.3, 10 + g * 21, W * 0.6, 16 + g * 21, W, 12 + g * 21 + Math.cos(g) * 5);
      ctx.stroke();
    }
    ctx.restore();

    drawGlass(ctx);
    for (var i = 0; i < PIGS.length; i++) drawCake(ctx, PIGS[i]);
    drawTap(ctx);
    drawGauge(ctx);
  }

  function drawGlass(ctx) {
    var b = B.glass, taper = b.w * 0.08;
    // water body (behind the glass walls)
    var mk = murkColor();
    var topW = b.w, botW = b.w - 2 * taper;
    function xAt(y, side) { // side -1 left, +1 right
      var t = (y - b.y) / b.h;
      var half = lerp(topW, botW, t) / 2;
      return b.x + b.w / 2 + side * half;
    }
    ctx.beginPath();
    ctx.moveTo(xAt(b.waterY, -1), b.waterY);
    ctx.lineTo(xAt(b.waterY, 1), b.waterY);
    ctx.lineTo(xAt(b.y + b.h - 4, 1), b.y + b.h - 4);
    ctx.lineTo(xAt(b.y + b.h - 4, -1), b.y + b.h - 4);
    ctx.closePath();
    var wat = ctx.createLinearGradient(0, b.waterY, 0, b.y + b.h);
    wat.addColorStop(0, rgba(mk.c, mk.alpha * 0.75));
    wat.addColorStop(1, rgba(mk.c, mk.alpha));
    ctx.fillStyle = wat;
    ctx.fill();

    // rinse wisps sinking through the water
    ctx.save();
    ctx.clip();
    for (var w = 0; w < wisps.length; w++) {
      var ws = wisps[w];
      var rad = ctx.createRadialGradient(ws.x, ws.y, 0, ws.x, ws.y, ws.r);
      rad.addColorStop(0, rgba(ws.color, ws.a));
      rad.addColorStop(1, rgba(ws.color, 0));
      ctx.fillStyle = rad;
      ctx.beginPath();
      ctx.arc(ws.x, ws.y, ws.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // waterline ellipse + ripples
    ctx.strokeStyle = 'rgba(220,235,245,0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(b.x + b.w / 2, b.waterY, (xAt(b.waterY, 1) - xAt(b.waterY, -1)) / 2, 3, 0, 0, Math.PI * 2);
    ctx.stroke();
    for (var r = 0; r < ripples.length; r++) {
      var rp = ripples[r];
      ctx.strokeStyle = 'rgba(220,235,245,' + rp.a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(rp.x, b.waterY, rp.r, rp.r * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // glass walls
    ctx.strokeStyle = 'rgba(225,235,240,0.5)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(xAt(b.y, -1), b.y + 3);
    ctx.lineTo(xAt(b.y + b.h - 4, -1), b.y + b.h - 6);
    ctx.quadraticCurveTo(b.x + b.w / 2, b.y + b.h + 2, xAt(b.y + b.h - 4, 1), b.y + b.h - 6);
    ctx.lineTo(xAt(b.y, 1), b.y + 3);
    ctx.stroke();
    // rim
    ctx.beginPath();
    ctx.ellipse(b.x + b.w / 2, b.y + 3, b.w / 2, 3.4, 0, 0, Math.PI * 2);
    ctx.stroke();
    // two tall highlights
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(xAt(b.y, -1) + 5, b.y + 10);
    ctx.lineTo(xAt(b.y, -1) + 9, b.y + 10);
    ctx.lineTo(xAt(b.y + b.h - 4, -1) + 8, b.y + b.h - 12);
    ctx.lineTo(xAt(b.y + b.h - 4, -1) + 5, b.y + b.h - 12);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(xAt(b.y, 1) - 12, b.y + 14);
    ctx.lineTo(xAt(b.y, 1) - 10, b.y + 14);
    ctx.lineTo(xAt(b.y + b.h - 4, 1) - 11, b.y + b.h - 16);
    ctx.lineTo(xAt(b.y + b.h - 4, 1) - 13, b.y + b.h - 16);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function drawCake(ctx, name) {
    var b = B.cakes[name], c = hexRgb(COLORS[name]);
    var swirling = brush.down && brush.zone === 'cake';
    // pan
    roundRect(ctx, b.x, b.y, b.w, b.h, 7);
    ctx.fillStyle = '#2a2e35';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();
    // pigment block with a worn center well
    var wear = cakes[name].wear;
    var cx = b.x + b.w / 2, cy = b.y + b.h / 2 + 2;
    roundRect(ctx, b.x + 4, b.y + 4, b.w - 8, b.h - 8, 5);
    var rad = ctx.createRadialGradient(cx, cy, 2, cx, cy, b.w / 2);
    rad.addColorStop(0, rgba([c[0] * 0.55 | 0, c[1] * 0.55 | 0, c[2] * 0.55 | 0], 1));
    rad.addColorStop(clamp(0.25 + wear * 0.45, 0.25, 0.7), rgba([c[0] * (1 - 0.35 * wear) | 0, c[1] * (1 - 0.35 * wear) | 0, c[2] * (1 - 0.35 * wear) | 0], 1));
    rad.addColorStop(1, rgba(c, 1));
    ctx.fillStyle = rad;
    ctx.fill();
    // use-streaks
    ctx.strokeStyle = 'rgba(0,0,0,' + (0.10 + wear * 0.18).toFixed(3) + ')';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, b.w * 0.18, 0.4, 2.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 2, cy - 1, b.w * 0.26, 2.9, 4.4);
    ctx.stroke();
    // wet sheen while the brush works this cake
    var here = classify(brush.cx, brush.cy);
    if (swirling && here.zone === 'cake' && here.pig === name) {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, b.w * 0.22, 3.5, 5.3);
      ctx.stroke();
    }
  }

  function drawTap(ctx) {
    var b = B.tap;
    var hover = brush.zone === 'tap';
    ctx.save();
    ctx.strokeStyle = hover ? '#c98a5e' : 'rgba(231,227,218,0.55)';
    ctx.fillStyle = 'rgba(231,227,218,0.08)';
    ctx.lineWidth = 1.6;
    // a small pitcher: body, spout, handle
    var x = b.x, y = b.y, w = b.w, h = b.h;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.22, y + h * 0.3);
    ctx.lineTo(x + w * 0.14, y + h * 0.88);
    ctx.quadraticCurveTo(x + w * 0.5, y + h, x + w * 0.78, y + h * 0.88);
    ctx.lineTo(x + w * 0.7, y + h * 0.3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // spout
    ctx.beginPath();
    ctx.moveTo(x + w * 0.22, y + h * 0.3);
    ctx.lineTo(x + w * 0.06, y + h * 0.16);
    ctx.lineTo(x + w * 0.34, y + h * 0.26);
    ctx.stroke();
    // rim + handle
    ctx.beginPath();
    ctx.moveTo(x + w * 0.34, y + h * 0.26);
    ctx.lineTo(x + w * 0.7, y + h * 0.3);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + w * 0.7, y + h * 0.36);
    ctx.bezierCurveTo(x + w * 1.02, y + h * 0.38, x + w * 1.0, y + h * 0.72, x + w * 0.73, y + h * 0.74);
    ctx.stroke();
    ctx.restore();
  }

  function drawGauge(ctx) {
    var b = B.gauge;
    var barW = Math.max(6, Math.min(10, b.w * 0.17)), gap = Math.max(3, barW * 0.6);
    var x0 = b.x + (b.w - (3 * barW + 2 * gap)) / 2;
    var mk = murkColor();
    var bars = [
      { v: brush.water, fill: 'rgba(110,170,220,0.85)', tag: 'wtr' },
      { v: Math.min(1, totalPigs()), fill: rgba(mixColor(brush.pigs), 0.9), tag: 'pnt' },
      { v: Math.min(1, mk.tot), fill: rgba(mk.c, Math.max(0.35, mk.alpha)), tag: 'cup' }
    ];
    ctx.font = '9px ui-monospace,Menlo,Consolas,monospace';
    ctx.textAlign = 'center';
    for (var i = 0; i < bars.length; i++) {
      var x = x0 + i * (barW + gap);
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      roundRect(ctx, x, b.y, barW, b.h, 4); ctx.fill();
      var h = b.h * bars[i].v;
      if (h > 1) {
        roundRect(ctx, x, b.y + b.h - h, barW, h, 4);
        ctx.fillStyle = bars[i].fill;
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(139,143,152,0.9)';
      ctx.fillText(bars[i].tag, x + barW / 2, b.y + b.h + 11);
    }
  }

  function drawOverlay() {
    var r = overlayEl.getBoundingClientRect();
    overlayCtx.clearRect(0, 0, r.width, r.height);
    if (!brush.visible) return;
    drawBrush(overlayCtx, brush.x, brush.y);
  }

  function drawBrush(ctx, x, y) {
    var water = brush.water;
    var tipC = mixColor(brush.pigs);
    var loadT = clamp(totalPigs() * 1.6, 0, 1);
    var bristle = [
      lerp(203, tipC[0], loadT) | 0,
      lerp(191, tipC[1], loadT) | 0,
      lerp(174, tipC[2], loadT) | 0
    ];
    var L = 24 * (0.6 + 0.4 * water);   // the tip shortens as it dries
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(0.42);                    // handle leans up-right
    // one smooth teardrop; it shortens and pales as the reservoir fades
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-6.5, -L * 0.55, -5.5, -L);
    ctx.lineTo(5.5, -L);
    ctx.quadraticCurveTo(6.5, -L * 0.55, 0, 0);
    ctx.closePath();
    ctx.fillStyle = rgba(bristle, lerp(0.55, 1, water));
    ctx.fill();
    if (water > 0.7) {
      // glossy droplet at the tip
      ctx.beginPath();
      ctx.arc(1.5, -4, 2.1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fill();
    }
    // ferrule
    ctx.beginPath();
    ctx.rect(-5.5, -L - 11, 11, 11);
    var fer = ctx.createLinearGradient(-5.5, 0, 5.5, 0);
    fer.addColorStop(0, '#9aa0a8');
    fer.addColorStop(0.45, '#e4e8ee');
    fer.addColorStop(1, '#7b828b');
    ctx.fillStyle = fer;
    ctx.fill();
    // handle
    ctx.beginPath();
    ctx.moveTo(-4.4, -L - 11);
    ctx.lineTo(-2.2, -L - 78);
    ctx.quadraticCurveTo(0, -L - 84, 2.2, -L - 78);
    ctx.lineTo(4.4, -L - 11);
    ctx.closePath();
    var hg = ctx.createLinearGradient(-4, 0, 4, 0);
    hg.addColorStop(0, '#5d3a22');
    hg.addColorStop(0.4, '#8a5a36');
    hg.addColorStop(1, '#4a2d1a');
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.restore();
  }

  // ---- boot ---------------------------------------------------------------
  layoutBench();
  window.addEventListener('resize', layoutBench);
  requestAnimationFrame(function (t) { lastT = t; requestAnimationFrame(tick); });
  status('create({ layering: \'glaze\' }) · dry() — dip the glass, swirl a cake, paint');
})();
