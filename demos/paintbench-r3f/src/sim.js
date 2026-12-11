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
  CAKE_DEPTH: 1.0,          // a fresh slab holds a full INCH of pigment (1.0 = 1")
  CAKE_ERODE: 0.12,         // inches carved at the swirl's centre per unit of grinding
  CAKE_SUPPLY_FADE: 0.2,    // pickups only thin over the last fifth-inch above the pan
  WELL_COUNT: 4,            // mixing wells on the porcelain palette
  WELL_WATER_CAP: 1.0,      // a well pool holds about one brushful
  WELL_SHED: 0.5,           // per world unit swirled: brush load shed into the pool
  WELL_PICK: 0.55,          // per world unit swirled: pool pigment climbing back up
  WELL_WATER_XFER: 1.2,     // per world unit: water seeking its level, brush <-> pool
  WELL_EVAP: 0.012,         // pool water lost per second — a pool dries in a minute or so
};

// the depth field: how much of the inch is left under each spot of a slab
export const CAKE_GRID = 13; // 13x13 samples — matches the well mesh's 12x12 segments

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
    qualityHint: 'auto-mobile', // coarse-pointer devices start at SCALE 2.5
  });
  function setupSheet() {
    wc.paperColor('#fdf3ee').brushSize(BRUSHES[activeBrush].size).evaporation(10);
    wc.wetDarken(0.55); // v2.6 — wet paper reads darker until it dries
    wc.dry(); // the sheet starts damp; glazes need a dry base
  }
  // ---- the brush kit: five sizes on the desk, one in the hand -------------
  const BRUSHES = [
    { name: 'No. 2 — detail', size: 0.016, shape: 'round' },
    { name: 'No. 6 — round', size: 0.025, shape: 'round' },
    { name: 'No. 8 — round', size: 0.035, shape: 'round' }, // the original brush
    { name: 'No. 12 — full', size: 0.05, shape: 'round' },
    { name: 'Hake — wash', size: 0.072, shape: 'round' },
    { name: 'Flat 1" — broad wash', size: 0.09, shape: 'flat' },
  ];
  let activeBrush = 2;
  // the hand can also hold the masking kit instead of a brush
  let tool = 'brush'; // 'brush' | 'mask' | 'erase'
  function setTool(t) {
    if (t !== 'brush' && t !== 'mask' && t !== 'erase') return;
    if (tool === t) return;
    tool = t;
    status(t === 'mask'
      ? '// masking fluid in hand — strokes lay mask(nx, ny, w, h) resist'
      : t === 'erase'
        ? '// mask eraser in hand — strokes rub the resist off: unmask(…)'
        : 'brushSize(' + BRUSHES[activeBrush].size + ') — back to the brush');
  }
  function activeTool() { return tool; }
  setupSheet();
  let BRUSH_R = wc.brushSize();
  function pickBrush(i) {
    if (!(i >= 0 && i < BRUSHES.length)) return false;
    if (i === activeBrush && tool === 'brush') return false;
    activeBrush = i;
    tool = 'brush'; // taking a brush puts the masking kit down
    wc.brushSize(BRUSHES[i].size);
    BRUSH_R = wc.brushSize();
    status('brushSize(' + BRUSHES[i].size + ") — " + BRUSHES[i].name + ' in hand');
    return true;
  }
  // the stock trio's full records, saved at boot: a stock NAME in a later
  // palette(list) does not resolve, its record spec always does
  const STOCK_SPECS = (() => { try { return wc.palette(); } catch (e) { return null; } })();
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

  // everything the 3D cake drawer can offer: the stock trio + the 12-pigment
  // Curtis library, with display labels and pre-warmed swatch colors
  const DRAWER_CAKES = (() => {
    const out = [
      { slug: 'rose', label: 'Rose (stock)' },
      { slug: 'yellow', label: 'Yellow (stock)' },
      { slug: 'blue', label: 'Blue (stock)' },
    ];
    try {
      for (const r of wc.pigmentLibrary()) out.push({ slug: r.slug, label: r.name });
    } catch (e) { /* pre-2.5 engine: the drawer holds just the stock trio */ }
    return out;
  })();
  for (const d of DRAWER_CAKES) refreshColor(d.slug);

  // ---- the cakes are MINI WASHES over an INCH of pigment -------------------
  // Each tray slot runs its own tiny engine instance in 'mixed' layering (no
  // glaze fix), pre-filled with a saturated slab of its pigment. A wet brush
  // genuinely LIFTS pigment off the surface — swirl marks stay visible, damp
  // darkens via the mini's own wetDarken, and stains are real paint strokes
  // in the foreign pigment's channel. The mini is only the SURFACE, though:
  // beneath it sits the cake's depth field (freshCake().depth), a full inch
  // of pigment that re-feeds the surface as the brush lifts it, until a spot
  // is worked clean through and the pan shows.
  const cakeHosts = [];
  const cakeWash = [null, null, null];
  function initCakeWash(slot) {
    if (cakeWash[slot]) {
      try { cakeWash[slot].destroy(); } catch (e) { /* older engines */ }
      cakeWash[slot] = null;
    }
    let host = cakeHosts[slot];
    if (!host) {
      host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-12000px;top:0;width:128px;height:128px;';
      document.body.appendChild(host);
      cakeHosts[slot] = host;
    }
    try {
      const mini = window.Washes.create(host, { gpu: false, pointer: false, canvasScale: 1, seed: 20 + slot });
      mini.palette(wc.palette()); // the tray's three channels, stains included
      mini.paperColor('#d8d2c6'); // the pan's binder shows where pigment lifts
      try { mini.wetDarken(wc.wetDarken()); } catch (e) { /* older engines */ }
      mini.evaporation(14);
      // a saturated slab of the slot's own pigment
      mini.paintLoad(1).waterLoad(0.35);
      for (let gy = 0; gy < 4; gy++) {
        for (let gx = 0; gx < 4; gx++) {
          mini.stroke(0.125 + gx * 0.25, 0.125 + gy * 0.25,
            { pigment: slot, strength: 1, nradius: 0.3 });
        }
      }
      mini.penUp();
      mini.dry();
      cakeWash[slot] = mini;
    } catch (e) {
      cakeWash[slot] = null; // the slab falls back to its flat color
    }
  }
  for (let s = 0; s < 3; s++) initCakeWash(s);
  function cakeWashCanvas(slot) {
    return cakeWash[slot] ? cakeWash[slot].canvas : null;
  }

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
  // each cake: wear (worked-down dullness), damp (water left by the brush —
  // darkens the slab exactly the way wetDarken darkens the sheet, drying
  // away over a few seconds), stain (FOREIGN pigment a dirty brush rubbed
  // onto the surface; it tints pickups until washed off) and depth — the cake
  // is an INCH of pigment, not a painted film: a 13x13 field of how much of
  // that inch remains under each spot. The brush carves it, the scene digs
  // the slab mesh with it, and pickups only die where the pan shows through.
  const freshCake = () => ({
    wear: 0, damp: 0, stain: {},
    depth: new Float32Array(CAKE_GRID * CAKE_GRID).fill(T.CAKE_DEPTH),
    rev: 0,      // bumped on every carve so the scene re-digs the well mesh
    removed: 0,  // total volume carved out, in cell·inches — drives wear
    hitPan: false,
  });
  // inches of pigment left under (u, v) — bilinear over the depth field
  function depthAt(cake, u, v) {
    const d = cake && cake.depth;
    if (!d) return T.CAKE_DEPTH;
    const g = CAKE_GRID - 1;
    const x = clamp(u, 0, 1) * g, y = clamp(v, 0, 1) * g;
    const x0 = Math.min(g - 1, x | 0), y0 = Math.min(g - 1, y | 0);
    const fx = x - x0, fy = y - y0, r0 = y0 * CAKE_GRID + x0;
    const a = d[r0] * (1 - fx) + d[r0 + 1] * fx;
    const b = d[r0 + CAKE_GRID] * (1 - fx) + d[r0 + CAKE_GRID + 1] * fx;
    return a * (1 - fy) + b * fy;
  }
  // carve `vol` inches off the field at (u, v), cone falloff over `rad` (uv units)
  function erodeCake(cake, u, v, vol, rad) {
    const d = cake && cake.depth;
    if (!d || vol <= 0) return false;
    const g = CAKE_GRID - 1;
    const r = Math.max(1, Math.ceil(rad * g));
    const cx = Math.round(clamp(u, 0, 1) * g), cy = Math.round(clamp(v, 0, 1) * g);
    let carved = 0;
    for (let gy = Math.max(0, cy - r); gy <= Math.min(g, cy + r); gy++) {
      for (let gx = Math.max(0, cx - r); gx <= Math.min(g, cx + r); gx++) {
        const fall = 1 - Math.hypot(gx - cx, gy - cy) / (r + 0.5);
        if (fall <= 0) continue;
        const i = gy * CAKE_GRID + gx;
        const take = Math.min(d[i], vol * fall);
        d[i] -= take; carved += take;
      }
    }
    if (carved > 0) {
      cake.removed += carved;
      // a slab is ~CAKE_GRID² cell·inches of pigment; wear is the fraction gone
      cake.wear = Math.min(1, cake.removed / (CAKE_GRID * CAKE_GRID * T.CAKE_DEPTH));
      cake.rev++;
    }
    // the moment any worked spot reaches the pan, say so once
    if (!cake.hitPan && d[cy * CAKE_GRID + cx] <= 0.01) {
      cake.hitPan = true;
      return true;
    }
    return false;
  }
  const cakes = Object.fromEntries(PIGS.map((k) => [k, freshCake()]));
  // the porcelain mixing palette: a row of wells, each holding a POOL — so
  // much water and so much of each pigment. The brush and a pool exchange both
  // ways (mixing IS the exchange reaching equilibrium); pools dry out slowly,
  // leaving a glaze of pigment a wet brush can re-wet, exactly like the lid
  // of a real paintbox.
  const wells = Array.from({ length: T.WELL_COUNT }, () => ({ pigs: zeroByPig(), water: 0 }));
  const dip = { active: false, maxDepth: 0, gained: 0 };
  const wisps = [];   // {dx, dz, y01, r, a, vy, color} — glass-local; y01: 1 surface → 0 bottom
  const ripples = []; // {dx, dz, r, a} — on the water surface

  let fadeEchoed = false, deadEchoed = false;
  let swirlEchoAt = 0, rippleAt = 0, murkReadAt = 0;

  function totalPigs() { let t = 0; for (const k of PIGS) t += brush.pigs[k]; return t; }
  function mixColor(pigs, fallbackPale) {
    let tot = 0;
    for (const k of PIGS) tot += pigs[k] || 0;
    if (tot <= 0.001) return fallbackPale || [203, 191, 174];
    const out = [0, 0, 0];
    for (const k of PIGS) {
      const c = hexRgb(COLORS[k]), w = (pigs[k] || 0) / tot;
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

  // The glass water's colour, KM-true like the brush tip: the suspension is
  // rendered as a THIN pigment film over a watery blue-grey, thickness
  // growing with how much pigment the glass holds. Falls back to the old
  // additive average if the palette records carry no K/S.
  let murkCache = { key: '', rgb: null };
  function murkColor() {
    let tot = 0;
    for (const k of PIGS) tot += glass.murk[k];
    if (tot < 0.004) return { c: [150, 180, 200], tot, alpha: 0.14 };
    let c;
    try {
      const recs = wc.palette();
      const K = [0, 0, 0], S = [0, 0, 0];
      const t = Math.min(2.2, 0.1 + tot * 1.4);
      let key = t.toFixed(2);
      for (let idx = 0; idx < PIGS.length; idx++) {
        const w = glass.murk[PIGS[idx]] / tot;
        key += '|' + w.toFixed(2);
        const rec = recs[idx];
        for (let ch = 0; ch < 3; ch++) { K[ch] += rec.K[ch] * w; S[ch] += rec.S[ch] * w; }
      }
      if (key !== murkCache.key) {
        murkCache = { key, rgb: hexRgb(wc.pigmentColor({ K, S }, { thickness: t, background: '#b9cdd8' })) };
      }
      c = murkCache.rgb;
    } catch (e) {
      c = mixColor(glass.murk, [150, 180, 200]);
    }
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

  let toolEchoAt = 0;
  let maskRect = null; // the engine canvas's CSS box, for pixel radii
  function dabAt(nx, ny, announce) {
    // the masking kit paints resist, not pigment — no water needed.
    // The dab is a CIRCLE: mask radii are display PIXELS, so the rounded
    // rect must be sized in px per axis with radius = half the px size.
    if (tool === 'mask' || tool === 'erase') {
      if (!maskRect) maskRect = wc.canvas.getBoundingClientRect();
      const r = (tool === 'mask' ? 0.016 : 0.024) * (1 + 0.5 * brush.splay); // the No. 2's gauge
      const rPx = r * Math.min(maskRect.width, maskRect.height);
      const nw = (2 * rPx) / maskRect.width;
      const nh = (2 * rPx) / maskRect.height;
      if (tool === 'mask') wc.mask(nx - nw / 2, ny - nh / 2, nw, nh, rPx);
      else wc.unmask(nx - nw / 2, ny - nh / 2, nw, nh, rPx);
      const now = performance.now();
      if (announce || now - toolEchoAt > 600) {
        toolEchoAt = now;
        status((tool === 'mask' ? 'mask(' : 'unmask(') + (nx - nw / 2).toFixed(2) + ', '
          + (ny - nh / 2).toFixed(2) + ', ' + nw.toFixed(2) + ', ' + nh.toFixed(2) + ', ' + rPx.toFixed(0) + 'px)');
      }
      return;
    }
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
    if (tool !== 'brush') return; // masking fluid spends nothing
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
  let stainEchoAt = 0;
  function swirlCake(pig, dist, u, v) {
    if (tool !== 'brush') return; // the masking pen has no business in the pans
    const cake = cakes[pig];
    const slot = PIGS.indexOf(pig);
    const mini = cakeWash[slot];
    const cu = u === undefined ? 0.5 : clamp(u, 0.05, 0.95);
    const cv = v === undefined ? 0.5 : clamp(v, 0.05, 0.95);
    const footprint = 0.15 * (1 + 0.6 * brush.splay);
    // the inch below the brush: how much pigment is left here, and how freely
    // it still comes up (full supply until the last fifth-inch above the pan)
    const depthLeft = depthAt(cake, cu, cv);
    const supply = clamp(depthLeft / T.CAKE_SUPPLY_FADE, 0, 1);
    // the brush wets the slab regardless of pickup — damp shows, then dries
    cake.damp = Math.min(1, cake.damp + dist * 0.5 * Math.sqrt(brush.water));
    // the wet bristles work the mini wash: a water stroke in 'mixed' layering
    // re-suspends and LIFTS the dried slab — the swirl marks are real
    if (mini && brush.water > 0.05) {
      mini.paintLoad(0).waterLoad(0.35 + 0.6 * brush.water);
      mini.stroke(cu, cv, {
        pigment: 'water',
        strength: 0.45 * Math.sqrt(brush.water),
        nradius: footprint,
      });
      // …and the inch beneath answers: lifting the film exposes fresh pigment
      // from below, so the slab stays saturated however hard it is worked.
      // Only as the supply thins near the pan does the re-stamp fade and the
      // binder genuinely start to show through.
      if (supply > 0.03) {
        mini.paintLoad(0.5 * supply).waterLoad(0.15);
        mini.stroke(cu, cv, {
          pigment: slot,
          strength: 0.35 * supply,
          nradius: footprint * 0.9,
        });
      }
    }
    // a loaded brush DIRTIES the pan: foreign pigment rubs onto the surface
    // and sits there as a stain, like a real paintbox
    for (const p of PIGS) {
      if (p === pig) continue;
      const carry = brush.pigs[p];
      if (carry > 0.02) {
        const move = Math.min(carry, dist * 0.5 * carry);
        brush.pigs[p] = carry - move;
        cake.stain[p] = Math.min(0.6, (cake.stain[p] || 0) + move * 0.85);
        if (mini) {
          // the stain is literal paint on the slab, in the foreign channel
          mini.paintLoad(Math.min(1, move * 10)).waterLoad(0.25);
          mini.stroke(cu, cv, {
            pigment: PIGS.indexOf(p),
            strength: Math.min(1, move * 10),
            nradius: 0.17,
          });
        }
        const now = performance.now();
        if (now - stainEchoAt > 900) {
          stainEchoAt = now;
          status("// the dirty brush stained '" + pig + "' — wash it off: swirl a clean wet brush, rinse, repeat");
        }
      }
    }
    // the stain comes off only under a CLEAN wet brush (a loaded one just
    // grinds the dirt in): washing = rinse the brush in the goblet, swirl,
    // rinse again, repeat — like a real paintbox
    const cleanliness = clamp(1 - totalPigs() * 2.5, 0, 1);
    let stainTot = 0;
    for (const p in cake.stain) {
      const take = Math.min(cake.stain[p], dist * 0.7 * Math.sqrt(brush.water) * cleanliness);
      if (take > 0) {
        cake.stain[p] -= take;
        brush.pigs[p] = Math.min(1, (brush.pigs[p] || 0) + take);
      }
      if (cake.stain[p] < 1e-3) delete cake.stain[p];
      else stainTot += cake.stain[p];
    }
    // base pigment gain, throttled while the surface is dirty and starved
    // where the inch has been worked through to the pan
    const clean = 1 / (1 + stainTot * 6);
    const grind = dist * T.SWIRL_PIG_PER_UNIT * Math.sqrt(brush.water) * clean * supply;
    // grinding carves the inch down whether or not the bristles can hold more
    if (grind > 0 && erodeCake(cake, cu, cv, grind * T.CAKE_ERODE, footprint)) {
      status("// scrrk — the brush hits the pan: the inch of '" + pig + "' is worked through here");
    }
    const gain = Math.min(1 - brush.pigs[pig], grind);
    if (gain > 0) {
      brush.pigs[pig] += gain;
      brush.water = Math.max(0, brush.water - gain * T.SWIRL_WATER_COST);
      const now = performance.now();
      if (now - swirlEchoAt > 250) {
        swirlEchoAt = now;
        status('paintLoad(' + Math.min(1, totalPigs()).toFixed(2) + ") — loading '" + pig
          + "' · " + depthLeft.toFixed(2) + '" of pigment under the brush');
      }
    }
  }

  // the depth field itself, for the scene's well mesh (null on a missing cake)
  function cakeDepth(pig) {
    const c = cakes[pig];
    if (!c || !c.depth) return null;
    return { grid: c.depth, n: CAKE_GRID, rev: c.rev };
  }
  // inches of pigment left under (u, v) of a cake — for readouts and tests
  function cakeDepthAt(pig, u, v) {
    return cakes[pig] ? depthAt(cakes[pig], u, v) : T.CAKE_DEPTH;
  }

  // what a cake's surface stain looks like, for the scene's slab tint
  function cakeStainInfo(pig) {
    const st = (cakes[pig] && cakes[pig].stain) || {};
    let tot = 0;
    for (const p in st) tot += st[p];
    if (tot < 0.01) return { tot: 0, rgb: null };
    return { tot, rgb: mixColor(st) };
  }
  // the sheet's own damp-darkening factor, so cakes darken the same way
  function dampFactor() {
    try { return wc.wetDarken() * 0.3; } catch (e) { return 0.165; }
  }

  // ---- the mixing palette ---------------------------------------------------
  let wellEchoAt = 0;
  function wellTotal(idx) {
    let t = 0;
    for (const k of PIGS) t += wells[idx].pigs[k];
    return t;
  }
  // Swirl the brush in a well: water seeks its level between bristles and
  // pool, the brush sheds its load into the pool, and the pool climbs back
  // into the bristles — a few circles and brush and pool hold the same mix.
  function swirlWell(idx, dist) {
    if (tool !== 'brush') return; // the masking kit stays off the porcelain
    const w = wells[idx];
    if (!w) return;
    const d = Math.min(dist, 0.6); // one pointer event's worth of swirl
    // water: the wetter side gives to the drier (the ferrule holds more than
    // one pool, so the brush pays out less than the pool receives)
    const xf = Math.min(1, d * T.WELL_WATER_XFER);
    const dw = (brush.water - w.water) * 0.5 * xf;
    if (dw > 0) {
      const give = Math.min(dw, brush.water, T.WELL_WATER_CAP - w.water);
      brush.water -= give * 0.5;
      w.water += give;
    } else if (dw < 0) {
      const take = Math.min(-dw, w.water);
      brush.water = Math.min(1, brush.water + take * 0.8);
      w.water -= take * 0.5; // the pool clings to the porcelain
    }
    // pigment needs moisture to move: the pool's own water, or the brush
    // re-wetting a dried glaze (paintbox-lid style)
    const moist = clamp(w.water * 3, 0, 1);
    const rewet = clamp(brush.water * 1.5, 0, 1);
    // the brush sheds into the pool…
    const shed = Math.min(0.9, d * T.WELL_SHED) * Math.min(1, 0.25 + brush.water);
    for (const k of PIGS) {
      const m = brush.pigs[k] * shed;
      if (m > 0) { brush.pigs[k] -= m; w.pigs[k] = Math.min(1.5, w.pigs[k] + m); }
    }
    // …and the pool climbs back into the bristles
    const pick = Math.min(0.8, d * T.WELL_PICK) * Math.max(moist, 0.5 * rewet);
    for (const k of PIGS) {
      const m = Math.min(w.pigs[k] * pick, Math.max(0, 1 - brush.pigs[k]));
      if (m > 0) { w.pigs[k] -= m; brush.pigs[k] += m; }
    }
    const now = performance.now();
    if (now - wellEchoAt > 350) {
      wellEchoAt = now;
      const tot = wellTotal(idx);
      if (tot < 0.01 && w.water < 0.02) {
        status('// well ' + (idx + 1) + ' — clean porcelain');
      } else {
        const parts = PIGS.filter((k) => tot > 0 && w.pigs[k] / Math.max(tot, 1e-6) > 0.1)
          .map((k) => k + ' ' + w.pigs[k].toFixed(2));
        status('// well ' + (idx + 1) + ' — ' + (parts.join(' · ') || 'a trace')
          + ' · water ' + w.water.toFixed(2) + ' — the pool and the brush trade until they match');
      }
    }
    updatePaletteReadout();
  }
  // what a well's pool looks like: the same Kubelka-Munk rendering as the
  // brush tip, over white porcelain. Thickness follows the pigment AMOUNT
  // alone — more water deepens the pool without changing pigment-per-area,
  // so dilution doesn't pale the look (Beer-Lambert through a deeper pool).
  const wellCache = Array.from({ length: T.WELL_COUNT }, () => ({ key: '', rgb: null }));
  function wellInfo(idx) {
    const w = wells[idx];
    const tot = wellTotal(idx);
    if (tot < 0.01) return { rgb: null, tot, water: w.water };
    let rgb;
    try {
      const recs = wc.palette();
      const K = [0, 0, 0], S = [0, 0, 0];
      const t = Math.min(4, 0.3 + tot * 3.5);
      let key = t.toFixed(2);
      for (let i = 0; i < PIGS.length; i++) {
        const wk = wells[idx].pigs[PIGS[i]] / tot;
        key += '|' + wk.toFixed(2);
        const rec = recs[i];
        for (let c = 0; c < 3; c++) { K[c] += rec.K[c] * wk; S[c] += rec.S[c] * wk; }
      }
      const cache = wellCache[idx];
      if (key !== cache.key) {
        cache.key = key;
        cache.rgb = hexRgb(wc.pigmentColor({ K, S }, { thickness: t, background: '#f6f3ea' }));
      }
      rgb = cache.rgb;
    } catch (e) {
      rgb = mixColor(w.pigs); // palette records without K/S: the old average
    }
    return { rgb, tot, water: w.water };
  }
  // the linen rag wipes every pool off the porcelain (page state, no engine call)
  function wipeWells() {
    for (const w of wells) {
      for (const k of PIGS) w.pigs[k] = 0;
      w.water = 0;
    }
    updatePaletteReadout();
    status('// the rag wipes the palette — ' + T.WELL_COUNT + ' clean wells');
  }
  // the panel's live tally of what each well holds
  let paletteEl = null;
  function updatePaletteReadout() {
    if (!paletteEl) paletteEl = document.getElementById('paletteReadout');
    if (!paletteEl) return;
    const lines = [];
    for (let i = 0; i < wells.length; i++) {
      const tot = wellTotal(i);
      if (tot < 0.01 && wells[i].water < 0.02) continue;
      const names = PIGS.filter((k) => tot > 0 && wells[i].pigs[k] / Math.max(tot, 1e-6) > 0.1);
      lines.push('w' + (i + 1) + ' ' + (names.join('+') || 'water')
        + ' Σ' + tot.toFixed(2) + (wells[i].water > 0.03 ? '' : ' (dry)'));
    }
    paletteEl.textContent = lines.length ? 'palette — ' + lines.join(' · ') : 'palette — clean porcelain';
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
    // palette pools evaporate slowly — the pigment stays as a dry glaze
    for (const w of wells) {
      if (w.water > 0) w.water = Math.max(0, w.water - dt * T.WELL_EVAP);
    }
    if (nowMs - murkReadAt > 250) {
      murkReadAt = nowMs;
      updateMurkReadout();
      updatePaletteReadout();
    }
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
      // library slug does not resolve; the record spec always does) — and a
      // RETURNING stock pigment likewise goes in as its saved boot record
      const specs = wc.palette();
      const stockIdx = ['rose', 'yellow', 'blue'].indexOf(slug);
      specs[slot] = (stockIdx >= 0 && STOCK_SPECS) ? STOCK_SPECS[stockIdx] : slug;
      wc.palette(specs);
    } catch (e) {
      status('// palette([' + next.join(', ') + ']) refused: ' + e.message);
      return false;
    }
    PIGS[slot] = slug; // in place — every importer sees the live roster
    refreshColor(slug);
    // the brush, the glass, and the palette pools keep their channel contents
    // under the new name…
    brush.pigs[slug] = brush.pigs[oldSlug] || 0;
    glass.murk[slug] = glass.murk[oldSlug] || 0;
    delete brush.pigs[oldSlug];
    delete glass.murk[oldSlug];
    for (const w of wells) {
      w.pigs[slug] = w.pigs[oldSlug] || 0;
      delete w.pigs[oldSlug];
    }
    // …but the cake itself is a fresh, dry, unstained slab: a new mini wash
    // for the swapped slot, and the other minis re-read the palette so their
    // stain channels recolor with it
    cakes[slug] = freshCake();
    delete cakes[oldSlug];
    initCakeWash(slot);
    for (let s = 0; s < 3; s++) {
      if (s !== slot && cakeWash[s]) {
        try { cakeWash[s].palette(wc.palette()); } catch (e) { /* keep old colors */ }
      }
    }
    updateMurkReadout();
    status("palette(['" + next.join("', '") + "']) — '" + slug + "' takes slot "
      + (slot + 1) + '; existing strokes repaint in the new pigment');
    return true;
  }

  return {
    wc, T, PIGS, COLORS, BRUSH_R,
    brush, glass, cakes, dip, wisps, ripples, wells,
    status, setupSheet,
    totalPigs, mixColor, murkColor, fadeFactor, dominantPig,
    dabAt, depleteOnPaper, swirlCake, dipTick, endDip, spillGlass, freshWater,
    updateMurkReadout, age, swapCake, refreshColor,
    BRUSHES, pickBrush, brushScale, activeBrushIndex, tipColor,
    DRAWER_CAKES, cakeStainInfo, dampFactor, setTool, activeTool, cakeWashCanvas,
    cakeDepth, cakeDepthAt,
    swirlWell, wellInfo, wipeWells,
  };
}
