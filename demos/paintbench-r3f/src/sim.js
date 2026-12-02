// sim.js — the painting-bench simulation, no rendering.
// The brush reservoir, water glass, and paint cakes live here; the scene
// (BenchScene.jsx) only draws this state and feeds pointer zones back in.
// Everything that touches the washes engine goes through this module, so the
// engine-call surface stays identical to the original 2D bench.

export const T = {
  DIP_RATE: 1.4,            // water/sec at full submersion (scaled by depth)
  RINSE_RATE: 2.0,          // 1/sec exchange rate between bristles and glass water
  MURK_TO_GLASS: 0.9,       // fraction of shed pigment that becomes glass murk
  MURK_EQ: 0.6,             // bristles relax toward murk*this while soaking
  SWIRL_PIG_PER_UNIT: 0.16, // pigment gained per world unit travelled in a cake
  SWIRL_WATER_COST: 0.15,   // water spent per unit pigment actually lifted
  STROKE_WATER_PER_DIST: 0.35, // reservoir spent per normalized unit of paper travel
  STROKE_PAINT_PER_DIST: 0.3,
  FADE_THRESHOLD: 0.35,     // below: deposits fade out as the reservoir empties
  DEAD_THRESHOLD: 0.05,     // below: no stroke() at all
  WATERLOAD_MIN: 0.15,
  WATERLOAD_MAX: 1.2,       // the brush caps cell wetness at 1.0; >~0.6 adds little
  STRENGTH_BASE: 0.65,
  SHARE_MIN: 0.05,          // pigment share below this is not stroked or shown
};

// The paint tray: exactly three cakes, always — the engine palette stays at
// three channels (palette([a,b,c]) swaps a slot, never grows). The array is
// mutated in place by swapCake so every importer sees the live roster.
export const PIGS = ['rose', 'yellow', 'blue'];
const FALLBACK = { rose: '#d6407e', yellow: '#f0c428', blue: '#4a86c6' };

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function lerp(a, b, t) { return a + (b - a) * t; }
export function hexRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h);
  if (!m) return [200, 200, 200];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function createSim(hostEl, statusFn) {
  const status = statusFn || function () {};

  // ---- engine -------------------------------------------------------------
  const wc = window.Washes.create(hostEl, {
    gpu: false, pointer: false, layering: 'glaze', canvasScale: 1, seed: 7,
  });
  function setupSheet() {
    wc.paperColor('#fdf3ee').brushSize(BRUSHES[activeBrush].size).evaporation(10);
    wc.wetDarken(0.55); // v2.6 — wet paper reads darker until it dries
    wc.dry(); // the sheet starts damp; glazes need a dry base
  }
  // ---- the brush kit: five sizes on the desk, one in the hand -------------
  const BRUSHES = [
    { name: 'No. 2 — detail', size: 0.016 },
    { name: 'No. 6 — round', size: 0.025 },
    { name: 'No. 8 — round', size: 0.035 }, // the bench's original brush
    { name: 'No. 12 — full', size: 0.05 },
    { name: 'Hake — wash', size: 0.072 },
  ];
  let activeBrush = 2;
  setupSheet();
  let BRUSH_R = wc.brushSize();
  function pickBrush(i) {
    if (!(i >= 0 && i < BRUSHES.length) || i === activeBrush) return false;
    activeBrush = i;
    wc.brushSize(BRUSHES[i].size);
    BRUSH_R = wc.brushSize();
    status('brushSize(' + BRUSHES[i].size + ") — " + BRUSHES[i].name + ' in hand');
    return true;
  }
  // visual girth relative to the original No. 8
  function brushScale() { return Math.sqrt(BRUSHES[activeBrush].size / 0.035); }
  function activeBrushIndex() { return activeBrush; }

  const COLORS = { rose: FALLBACK.rose, yellow: FALLBACK.yellow, blue: FALLBACK.blue };
  function refreshColor(slug) {
    try {
      const c = wc.pigmentColor(slug, { thickness: 1.6 });
      if (typeof c === 'string') { COLORS[slug] = c; return; }
    } catch (e) { /* fall through */ }
    if (!COLORS[slug]) COLORS[slug] = FALLBACK[slug] || '#b9b2a6';
  }
  for (const k of PIGS) refreshColor(k);

  // ---- state --------------------------------------------------------------
  const zeroByPig = () => Object.fromEntries(PIGS.map((k) => [k, 0]));
  const brush = {
    water: 0.5,
    pigs: zeroByPig(),
    press: 0.7,
    splay: 0, // 0..1 — how hard the paper is squashing the bristles (set by the scene)
    down: false, zone: 'air', visible: false,
  };
  const glass = { murk: zeroByPig(), spilled: false };
  // each cake: wear (worked-down dullness) and damp (water left by the brush;
  // it darkens and glosses the slab, then dries away over a few seconds)
  const cakes = Object.fromEntries(PIGS.map((k) => [k, { wear: 0, damp: 0 }]));
  const dip = { active: false, maxDepth: 0, gained: 0 };
  const wisps = [];   // {dx, dz, y01, r, a, vy, color} — glass-local; y01: 1 surface → 0 bottom
  const ripples = []; // {dx, dz, r, a} — on the water surface

  let fadeEchoed = false, deadEchoed = false;
  let swirlEchoAt = 0, rippleAt = 0, murkReadAt = 0;

  function totalPigs() { let t = 0; for (const k of PIGS) t += brush.pigs[k]; return t; }
  function mixColor(pigs, fallbackPale) {
    let tot = 0;
    for (const k of PIGS) tot += pigs[k];
    if (tot <= 0.001) return fallbackPale || [203, 191, 174];
    const out = [0, 0, 0];
    for (const k of PIGS) {
      const c = hexRgb(COLORS[k]), w = pigs[k] / tot;
      out[0] += c[0] * w; out[1] += c[1] * w; out[2] += c[2] * w;
    }
    const dark = 1 - 0.2 * clamp(tot, 0, 1); // heavier loads read a touch deeper
    return [out[0] * dark | 0, out[1] * dark | 0, out[2] * dark | 0];
  }
  // The tip color the canvas will actually produce: a weighted Kubelka-Munk
  // mix of the loaded pigments rendered by the engine itself (pigmentColor
  // accepts a K/S spec), at a thickness matching the load — subtractive and
  // faithful, where the old hex average was additive and too pastel.
  let tipCache = { key: '', rgb: [203, 191, 174] };
  function tipColor() {
    const tot = totalPigs();
    if (tot <= 0.001) return [203, 191, 174];
    try {
      const recs = wc.palette();
      const K = [0, 0, 0], S = [0, 0, 0];
      const t = Math.min(4, 0.3 + tot * 2.2);
      let key = t.toFixed(2);
      for (let idx = 0; idx < PIGS.length; idx++) {
        const w = brush.pigs[PIGS[idx]] / tot;
        key += '|' + w.toFixed(2);
        const rec = recs[idx];
        for (let c = 0; c < 3; c++) { K[c] += rec.K[c] * w; S[c] += rec.S[c] * w; }
      }
      if (key !== tipCache.key) {
        const hex = wc.pigmentColor({ K, S }, { thickness: t, background: '#fdf3ee' });
        tipCache = { key, rgb: hexRgb(hex) };
      }
      return tipCache.rgb;
    } catch (e) {
      return mixColor(brush.pigs); // palette records without K/S: old average
    }
  }

  function murkColor() {
    let tot = 0;
    for (const k of PIGS) tot += glass.murk[k];
    const c = mixColor(glass.murk, [150, 180, 200]);
    return { c, tot, alpha: clamp(0.14 + tot * 0.75, 0.14, 0.88) };
  }

  // ---- brush -> engine ----------------------------------------------------
  function activePigs() {
    const tot = totalPigs(), out = [];
    if (tot <= 0) return out;
    for (const k of PIGS) { if (brush.pigs[k] / tot > T.SHARE_MIN) out.push(k); }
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
    const load = lerp(T.WATERLOAD_MIN, T.WATERLOAD_MAX, brush.water) / Math.max(1, slots);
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
    let best = null, bv = 0;
    for (const k of PIGS) { if (brush.pigs[k] > bv) { bv = brush.pigs[k]; best = k; } }
    return best;
  }

  function dabAt(nx, ny, announce) {
    if (brush.water < T.DEAD_THRESHOLD) {
      if (!deadEchoed) { status('// brush is dry — dip the glass'); deadEchoed = true; }
      return;
    }
    deadEchoed = false;
    const tot = totalPigs();
    const slots = activePigs();
    const fade = fadeFactor();
    // a parched brush paints narrower; squashed bristles splay the stroke wider
    const nr = BRUSH_R * (0.6 + 0.4 * brush.water) * (1 + 0.5 * brush.splay);
    const push = 0.85 + 0.45 * brush.splay; // leaning in presses more paint out
    if (tot < 0.04) {
      // clean wet brush: a water stroke scrubs and lifts instead of depositing
      pushBrushToEngine(1);
      wc.stroke(nx, ny, { pigment: 'water', strength: T.STRENGTH_BASE * brush.press * push * fade, nradius: nr });
      if (announce) status('stroke(' + nx.toFixed(2) + ', ' + ny.toFixed(2) + ", { pigment: 'water' }) — a clean wet brush lifts paint");
    } else {
      pushBrushToEngine(slots.length);
      for (const k of slots) {
        wc.stroke(nx, ny, {
          // by CHANNEL INDEX: library slugs are not stroke names, slots are
          pigment: PIGS.indexOf(k),
          strength: T.STRENGTH_BASE * brush.press * push * fade * (brush.pigs[k] / tot),
          nradius: nr,
        });
      }
      if (announce) status('stroke(' + nx.toFixed(2) + ', ' + ny.toFixed(2) + ", { pigment: '" + dominantPig() + "' })");
    }
  }

  function depleteOnPaper(dist) {
    brush.water = Math.max(0, brush.water - dist * T.STROKE_WATER_PER_DIST * brush.press);
    const tot = totalPigs();
    if (tot > 0) {
      const loss = dist * T.STROKE_PAINT_PER_DIST * brush.press;
      for (const k of PIGS) {
        brush.pigs[k] = Math.max(0, brush.pigs[k] - loss * (brush.pigs[k] / tot));
      }
    }
  }

  // ---- cakes --------------------------------------------------------------
  function swirlCake(pig, dist) {
    // the brush wets the slab regardless of pickup — damp shows, then dries
    cakes[pig].damp = Math.min(1, cakes[pig].damp + dist * 0.5 * Math.sqrt(brush.water));
    let gain = dist * T.SWIRL_PIG_PER_UNIT * Math.sqrt(brush.water); // a dry brush lifts little
    // only pigment the bristles can still hold costs water or wears the cake
    gain = Math.min(1 - brush.pigs[pig], gain);
    if (gain > 0) {
      brush.pigs[pig] += gain;
      brush.water = Math.max(0, brush.water - gain * T.SWIRL_WATER_COST);
      cakes[pig].wear = Math.min(1, cakes[pig].wear + gain * 0.02);
      const now = performance.now();
      if (now - swirlEchoAt > 250) {
        swirlEchoAt = now;
        status('paintLoad(' + Math.min(1, totalPigs()).toFixed(2) + ") — loading '" + pig + "'");
      }
    }
  }

  // ---- glass --------------------------------------------------------------
  // depth ∈ (0,1]: how far below the waterline the tip sits. dx ∈ [-1,1]: where
  // across the glass, for wisp/ripple placement. Called every frame while dipping.
  function dipTick(depth, dx, dt, nowMs) {
    if (glass.spilled) return; // nothing left to dip into
    dip.active = true;
    dip.maxDepth = Math.max(dip.maxDepth, depth);
    const dw = Math.min(1 - brush.water, depth * T.DIP_RATE * dt);
    brush.water += dw;
    dip.gained += dw;
    // bristles relax toward the water's dirtiness: a loaded brush sheds
    // pigment into the glass, and a brush left soaking in a murky glass
    // slowly discolors toward murk * MURK_EQ (the glass is big, so its
    // murk doesn't drop when the brush takes some up)
    const relaxF = (1 - Math.exp(-T.RINSE_RATE * dt)) * (0.3 + 0.7 * depth);
    for (const p of PIGS) {
      const delta = (brush.pigs[p] - glass.murk[p] * T.MURK_EQ) * relaxF;
      if (delta > 0) {
        brush.pigs[p] -= delta;
        glass.murk[p] = Math.min(1, glass.murk[p] + delta * T.MURK_TO_GLASS);
        if (delta > 0.0004 && wisps.length < 16) {
          wisps.push({
            dx: clamp(dx, -0.8, 0.8) + (Math.random() - 0.5) * 0.3,
            dz: (Math.random() - 0.5) * 0.5,
            y01: 1 - depth * 0.3,
            r: 0.1 + Math.random() * 0.12, a: 0.5, vy: 0.35 + Math.random() * 0.25,
            color: hexRgb(COLORS[p]),
          });
        }
      } else if (delta < 0) {
        brush.pigs[p] = Math.min(1, brush.pigs[p] - delta);
      }
    }
    if (nowMs - rippleAt > 180) {
      rippleAt = nowMs;
      ripples.push({ dx: clamp(dx, -0.7, 0.7), dz: 0, r: 0.08, a: 0.4 });
    }
  }

  function endDip() {
    if (!dip.active) return;
    dip.active = false;
    if (dip.gained > 0.01) {
      status('waterLoad(' + lerp(T.WATERLOAD_MIN, T.WATERLOAD_MAX, brush.water).toFixed(2)
        + ').paintLoad(' + Math.min(1, totalPigs()).toFixed(2)
        + ') — dipped ' + dip.maxDepth.toFixed(2) + ' deep');
    }
    dip.maxDepth = 0; dip.gained = 0;
  }

  // the glass has been knocked past tipping — its water is on the table now.
  // The scene calls this (and draws the puddle); the sim just empties the glass.
  function spillGlass() {
    glass.spilled = true;
    for (const k of PIGS) glass.murk[k] = 0;
    wisps.length = 0; ripples.length = 0;
    endDip();
    updateMurkReadout();
    status('// CRASH — the glass went over. Tap it to stand it up; Fresh water refills it.');
  }

  function freshWater() {
    for (const k of PIGS) glass.murk[k] = 0;
    glass.spilled = false;
    wisps.length = 0;
    updateMurkReadout();
    status('// fresh water — glass refilled (page state, no engine call)');
  }

  // the panel's live tally of how much pigment the glass water holds
  let murkEl = null;
  function updateMurkReadout() {
    if (!murkEl) murkEl = document.getElementById('murkReadout');
    if (!murkEl) return;
    const m = glass.murk;
    let tot = 0;
    for (const k of PIGS) tot += m[k];
    murkEl.textContent = glass.spilled
      ? 'glass — knocked over, empty'
      : tot < 0.005
        ? 'glass — clean water'
        : 'glass pigment — ' + PIGS.map((k) => k + ' ' + m[k].toFixed(2)).join(' · ')
          + ' · Σ ' + tot.toFixed(2);
  }

  // ---- per-frame particle aging (wisps sink, ripples spread) --------------
  function age(dt, nowMs) {
    for (let w = wisps.length - 1; w >= 0; w--) {
      const ws = wisps[w];
      ws.y01 -= ws.vy * 0.3 * dt; ws.r += 0.12 * dt; ws.a -= 0.5 * dt;
      if (ws.a <= 0 || ws.y01 <= 0.08) wisps.splice(w, 1);
    }
    for (let r = ripples.length - 1; r >= 0; r--) {
      ripples[r].r += 0.9 * dt; ripples[r].a -= 0.8 * dt;
      if (ripples[r].a <= 0) ripples.splice(r, 1);
    }
    // damp cakes dry in a few seconds (slower than the brush works them)
    for (const k of PIGS) {
      const c = cakes[k];
      if (c.damp > 0) c.damp = Math.max(0, c.damp - dt * 0.14);
    }
    if (nowMs - murkReadAt > 250) { murkReadAt = nowMs; updateMurkReadout(); }
  }

  // ---- the cake tray ------------------------------------------------------
  // Swap one of the three tray slots for a library pigment. The tray is hard-
  // capped at three cakes because the engine palette stays three channels:
  // palette([a, b, c]) — the slot's CHANNEL keeps its deposits, so existing
  // strokes repaint in the new pigment (channels are slots, not history).
  function swapCake(slot, slug) {
    if (slot < 0 || slot >= PIGS.length) return false;
    if (PIGS.includes(slug)) {
      status('// ' + slug + ' is already in the tray — three cakes, no doubles');
      return false;
    }
    const oldSlug = PIGS[slot];
    const next = PIGS.slice();
    next[slot] = slug;
    try {
      // keep untouched slots as their full records (a stock name next to a
      // library slug does not resolve; the record spec always does)
      const specs = wc.palette();
      specs[slot] = slug;
      wc.palette(specs);
    } catch (e) {
      status('// palette([' + next.join(', ') + ']) refused: ' + e.message);
      return false;
    }
    PIGS[slot] = slug; // in place — every importer sees the live roster
    refreshColor(slug);
    // the brush and the glass keep their channel contents under the new name…
    brush.pigs[slug] = brush.pigs[oldSlug] || 0;
    glass.murk[slug] = glass.murk[oldSlug] || 0;
    delete brush.pigs[oldSlug];
    delete glass.murk[oldSlug];
    // …but the cake itself is a fresh, dry slab
    cakes[slug] = { wear: 0, damp: 0 };
    delete cakes[oldSlug];
    updateMurkReadout();
    status("palette(['" + next.join("', '") + "']) — '" + slug + "' takes slot "
      + (slot + 1) + '; existing strokes repaint in the new pigment');
    return true;
  }

  return {
    wc, T, PIGS, COLORS, BRUSH_R,
    brush, glass, cakes, dip, wisps, ripples,
    status, setupSheet,
    totalPigs, mixColor, murkColor, fadeFactor, dominantPig,
    dabAt, depleteOnPaper, swirlCake, dipTick, endDip, spillGlass, freshWater,
    updateMurkReadout, age, swapCake, refreshColor,
    BRUSHES, pickBrush, brushScale, activeBrushIndex, tipColor,
  };
}
