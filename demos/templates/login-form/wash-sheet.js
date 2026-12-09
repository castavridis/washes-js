/* Wash sheet → window.WashSheetFX
   The paper behind a form. On load a wash is poured around the card: the card is masked off like a resist, a radial pull drives
   the pigment outward so it banks along the card's rim and the sheet's edges, drops of clear water lift pale blooms out of it,
   and edge darkening + granulation dry it into a grainy, uneven ring. Simulation: Washes.js (engine/dist, this repo), loaded through wash-button.js. */
(() => {
const debounce = (fn, ms) => { let id; const d = (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(id); return d; };
const rgba = (() => { let ctx; return css => {
  if (!css) return null;
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#010203'; ctx.fillStyle = css; if (ctx.fillStyle === '#010203' && css !== '#010203') return null;
  ctx.clearRect(0, 0, 1, 1); ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data; return { r, g, b, a: a / 255 };
}; })();
const hex = c => '#' + [c.r, c.g, c.b].map(v => v.toString(16).padStart(2, '0')).join('');
const cssVar = name => { let v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (/^#[0-9a-f]{8}$/i.test(v)) v = v.slice(0, 7); const c = rgba(v); return c && c.a > 0 ? hex(c) : null; }; // 8-digit hex tokens (the site's 25 % status tints) read as their opaque ink
// the paint box: the site's three official pigments — the Header's paint swatches: quinacridone rose (#a50e53, a constant in Header.tsx upstream, no CSS token), hansa yellow and cerulean blue (the washes tokens)
const PIGMENT = { rose: '#a50e53', hansa: '--color-washes-hansa-yellow', cerulean: '--color-washes-cerulean-blue' };
const inkOf = n => { const v = PIGMENT[n] || PIGMENT.cerulean; return (v[0] === '#' ? v : cssVar(v)) || '#108ba0'; };
const backdrop = el => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c && c.a > 0.05) return hex(c); } return cssVar('--color-washes-paper') || '#fbf6ea'; };
const hexTo01 = h => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });
const luma = h => { const c = hexTo01(h), f = v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
// pigment identity → Kubelka–Munk K/S. The engine's own hex→K/S guess scatters hard (S ≈ 3), so a wash saturates at a hair's thickness: thin rose renders hot
// magenta, hansa acid lemon, cerulean electric cyan. Give each ink the scattering of its Curtis et al. pigment family instead and solve K per channel so one full
// dried stamp (x ≈ 1.3) over the paper it sits on lands exactly on the brand hex — thin passes dry as pale tints of the hue, dense banks deeper, as a real wash does
const KM_S = { rose: [0.05, 0.003, 0.03], hansa: [0.5, 0.88, 0.009], cerulean: [0.06, 0.26, 0.4] };
const kmR = (K, S, x, Rbg) => { const a = 1 + K / S, b = Math.sqrt(Math.max(0, a * a - 1)), e = Math.exp(Math.min(12, b * S * x)), d = (a + b) * e - (a - b) / e; if (d < 2e-9) return 0; const Rl = (e - 1 / e) / d, Tl = 2 * b / d; return Math.max(0, Math.min(1, Rl + Tl * Tl * Rbg / (1 - Rl * Rbg))); };
// inkModel: 'pigment' — the family scattering above (thin passes dry pale, the hue builds with the load) · 'dye' — the engine's instant model (S ≈ 3.3: full hue from the
// first touch, no tonal build) · 'glaze' — halfway between, on a geometric blend of the two scatterings. K is re-solved for whichever S is in force
const DYE = { pigment: 0, glaze: 0.5, dye: 1 }, dyeOf = m => DYE[m] ?? 0;
const kmPigment = (color, paper, props, dye = 0) => { // → an engine pigment record; S from the nearest brand family (blended toward 3.3 by `dye`), K solved by bisection against the paper
  const t = hexTo01(color), p = hexTo01(paper), d2 = h => { const c = hexTo01(h); return (c.r - t.r) ** 2 + (c.g - t.g) ** 2 + (c.b - t.b) ** 2; };
  const S = KM_S[['rose', 'hansa', 'cerulean'].sort((a, b) => d2(inkOf(a)) - d2(inkOf(b)))[0]].map(s => Math.pow(s, 1 - dye) * Math.pow(3.3, dye)), K = [0, 0, 0];
  ['r', 'g', 'b'].forEach((c, i) => { const tgt = Math.min(Math.max(0.02, t[c]), p[c] - 0.004); let lo = 0, hi = 80; for (let n = 0; n < 40; n++) { const m = (lo + hi) / 2; if (kmR(m, S[i], 1.3, p[c]) > tgt) lo = m; else hi = m; } K[i] = hi; });
  return Object.assign({ color, K, S: S.slice() }, props);
};
const mulberry = seed => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
// three inks per family: the brush alternates the first two, the third is a deeper tone kept for the heaviest build-up. A single pigment gets a slightly
// lighter twin; the mixed families lay two of the site's pigments together (verdigris = cerulean + hansa, sunset = rose + hansa, violet = rose + cerulean)
const rgbOf = h => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
const lerp = (a, b, k) => hex({ r: Math.round(a.r + (b.r - a.r) * k), g: Math.round(a.g + (b.g - a.g) * k), b: Math.round(a.b + (b.b - a.b) * k) });
const FAMILIES = { cerulean: ['cerulean'], hansa: ['hansa'], rose: ['rose'], verdigris: ['cerulean', 'hansa'], sunset: ['rose', 'hansa'], violet: ['rose', 'cerulean'] };
const familyInks = name => { const f = FAMILIES[name] || FAMILIES.cerulean, a = inkOf(f[0]), b = f[1] ? inkOf(f[1]) : lerp(rgbOf(a), rgbOf(cssVar('--color-washes-paper') || '#fbf6ea'), 0.18); return [a, b, lerp(rgbOf(a), rgbOf(cssVar('--color-confetti-black') || '#391f00'), 0.45)]; };

class WashSheet {
  constructor(o) { this.host = o.host; this.card = o.card; this.params = o.params; this.seq = 0; this.relayoutSoon = debounce(() => this.recreate(), 250); }
  start() {
    if (window.ResizeObserver) { this.ro = new ResizeObserver(() => { if (this.wc && this.moved()) this.relayoutSoon(); }); this.ro.observe(this.host); this.ro.observe(this.card); }
    this.bind();
    return this.recreate();
  }
  // --- the pointer over the paper (not the card): a damp fingertip. Moving re-wets a small patch under it and lifts a little of the dried pigment back into
  // suspension; the sheet's pull is tilted toward the pointer while it moves, so the loosened pigment drifts after it. Lifting off lets the pull return and the patch dry
  bind() {
    const page = this.host.parentElement || this.host;
    this.onMove = e => { if (e.pointerType === 'touch' || !this.wc || !(this.params.touch > 0)) return; const r = this.host.getBoundingClientRect(), nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height; if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return; this.touch(nx, ny, e.clientX, e.clientY); };
    this.onLeave = () => this.release();
    page.addEventListener('pointermove', this.onMove); page.addEventListener('pointerleave', this.onLeave); this.bound = page;
  }
  touch(nx, ny, cx, cy) {
    const wc = this.wc, P = this.params, c = this.c, T = P.touch, now = performance.now();
    const over = nx > c.x0 && nx < c.x1 && ny > c.y0 && ny < c.y1; if (over) { this.release(); return; } // the card is dry land
    const px = this.px, py = this.py; this.px = cx; this.py = cy; if (px == null) return;
    const d = Math.hypot(cx - px, cy - py), speed = Math.min(1, d / 24); if (d < 2) return;
    if (now - (this.touchAt || 0) > 40) { // a dab every ~40 ms while moving
      this.touchAt = now; wc.run('until-dry');
      const nr = 0.022 * T * (0.7 + 0.6 * speed);
      wc.lift(nx, ny, nr, 0.12 * T); // loosen a little dried pigment
      wc.pigment('water'); wc.waterLoad(0.7); wc.pressure(0.25); wc.paint(nx, ny, nr, 'water', 0.28 * T * speed); // and wet the patch so it can move
    }
    // tilt the pull toward the pointer while it moves; eased so the sheet leans rather than snaps
    const { m } = this.geo(), gx = (nx - 0.5) * this.w / m, gy = (ny - 0.5) * this.h / m, g = Math.hypot(gx, gy) || 1;
    this.lean = { x: gx / g, y: gy / g, k: Math.min(1, (this.lean ? this.lean.k : 0) + 0.15) }; this.leanAt = now;
    wc.gravityVector(this.lean.x, this.lean.y); wc.gravityStrength(P.pull * (1 - 0.5 * this.lean.k) + 0.05 * T * this.lean.k);
    clearTimeout(this.releaseT); this.releaseT = setTimeout(() => this.release(), 700);
  }
  release() { this.px = this.py = null; this.lean = null; clearTimeout(this.releaseT); if (this.wc) { this.wc.gravityDirection('radial'); this.wc.gravityStrength(this.params.pull); } } // back to the outward pull
  frame() { const r = this.host.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }
  cellSize(w, h) { const f = this.frame(); return Math.min(6, Math.max(1.8, Math.sqrt((w ?? f.w) * (h ?? f.h) / 400000))); } // px per cell: fine enough for grain, coarser on big screens so the grid stays ≈ 400k cells
  cardRect() { // the card in sheet coordinates (0..1 per axis) + its corner radius in px
    const h = this.host.getBoundingClientRect(), c = this.card.getBoundingClientRect();
    return { x0: (c.left - h.left) / h.width, y0: (c.top - h.top) / h.height, x1: (c.right - h.left) / h.width, y1: (c.bottom - h.top) / h.height, r: parseFloat(getComputedStyle(this.card).borderTopLeftRadius) || 0 };
  }
  moved() { const f = this.frame(), c = this.cardRect(), o = this.c; return f.w !== this.w || f.h !== this.h || !o || Math.abs(c.x0 - o.x0) + Math.abs(c.y0 - o.y0) + Math.abs(c.x1 - o.x1) + Math.abs(c.y1 - o.y1) > 0.015; } // a reflow that moves the card re-pours the sheet (the mask has to follow); sub-pixel font-swap jitter does not
  colors() {
    const P = this.params, inks = familyInks(P.pigment), paper = backdrop(this.host);
    return { paper, pigments: inks.map(color => kmPigment(color, paper, { granulation: P.grain, density: 0.02, staining: 5 }, dyeOf(P.inkModel))) }; // a light, staining pigment: it stays in suspension while the sheet is wet, so the flow carries it to the drying fronts, and it settles into the paper's tooth (grain) as it dries
  }
  blend() { return luma(backdrop(this.host)) < 0.35 ? 'screen' : 'multiply'; } // pigment darkens light paper, lights up dark paper
  async recreate() {
    const seq = ++this.seq; this.teardown();
    const { w, h } = this.frame(); if (w < 60 || h < 60) return; this.w = w; this.h = h; this.c = this.cardRect();
    const FX = window.WashButtonFX; if (!FX) return;
    let W; try { W = await FX.loadWashes(); } catch (e) { console.warn('[wash-sheet] ' + (e && e.message)); return; }
    if (seq !== this.seq || this.dead) return;
    const P = this.params, c = this.colors(), scale = this.cellSize(w, h);
    const sheet = this.sheet = document.createElement('div'); sheet.style.cssText = 'position:absolute;inset:0'; this.host.appendChild(sheet);
    let wc; try { wc = await W.createAsync(sheet, { transparent: true, pointer: false, cursorPreview: false, mobile: false, loader: false, seed: P.seed, scale, gouacheMode: 'auto', paperColor: hexTo01(c.paper), pigments: c.pigments, continuousFlow: false }); }
    catch (e) { console.warn('[wash-sheet] ' + (e && e.message)); return; }
    if (seq !== this.seq || this.dead) { try { wc.destroy(); } catch (e) {} return; }
    this.wc = wc; this.scale = scale; this.baseClamp = wc.velocityClamp();
    this.apply(); this.maskCard();
    wc.run('until-dry'); // once the wash has set the sim idles; every pour or push wakes it
    this.compose();
  }
  apply() {
    const wc = this.wc, P = this.params; this.host.style.mixBlendMode = this.blend();
    if (!wc) return;
    wc.maskTint(false); wc.edgeDarkening(true); wc.edgeFade(0);
    wc.evaporation(3); // the sheet stays workable for a few seconds (half-life ≈ 3.2 s), then sets
    wc.gravityDirection('radial'); wc.gravityStrength(P.pull); wc.edgeMode('closed-gravity'); // pull: outward from the centre; nothing drains off the sheet, so pigment banks along the rims
    wc.velocityClamp(this.baseClamp);
  }
  maskCard() { // the card is a resist: fluid can't enter it, so pigment banks against its edge. Inset 1.5 cells so the card's own paper hides the cell-stepped boundary
    const wc = this.wc, c = this.c, i = 1.5 * this.scale, ix = i / this.w, iy = i / this.h;
    wc.mask(c.x0 + ix, c.y0 + iy, c.x1 - c.x0 - 2 * ix, c.y1 - c.y0 - 2 * iy, Math.max(0, c.r - i));
  }
  geo() { // sheet geometry helpers, in sheet coordinates (0..1 per axis); distances in units of the sheet's shorter side
    const { w, h } = this, c = this.c, m = Math.min(w, h), ccx = (c.x0 + c.x1) / 2, ccy = (c.y0 + c.y1) / 2;
    const dist = (x, y) => Math.hypot(Math.max(c.x0 - x, 0, x - c.x1) * w, Math.max(c.y0 - y, 0, y - c.y1) * h) / m; // from the card's edge
    const ang = (x, y) => Math.atan2((y - ccy) * h, (x - ccx) * w);
    const inside = p => p.x > 0.005 && p.x < 0.995 && p.y > 0.005 && p.y < 0.995;
    const outward = (a, d) => { let x = ccx, y = ccy; for (let t = 0.02; t < 1.8; t += 0.005) { x = ccx + Math.cos(a) * t * m / w; y = ccy + Math.sin(a) * t * m / h; if (dist(x, y) >= d) break; } return { x, y }; }; // the point at distance d from the card's edge along angle a from its centre
    return { m, ccx, ccy, dist, ang, inside, outward };
  }
  compose() { // wet-on-wet: the sheet is wetted around the card, a film of pigment is brushed across it in broad strokes, concentrated drops bloom into it, then a pool of water round the card pushes it all outward to dry at the fronts. ~4 s, choreographed (all at once under prefers-reduced-motion); deterministic per seed
    const wc = this.wc, P = this.params, { w, h } = this, { m, dist, ang, inside, outward } = this.geo(), rnd = mulberry(P.seed * 7919 + 17), R = (a, b) => a + rnd() * (b - a), cells = Math.min(wc.grid.width, wc.grid.height);
    const quiet = [R(0, Math.PI * 2)]; quiet.push(quiet[0] + Math.PI * R(0.55, 1)); // two sectors the brush mostly skips, so clear paper opens up like it does in a real wash
    const near = (a, b, tol) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < tol;
    const band = (d0, d1, skip = 0.85) => { for (let i = 0; i < 60; i++) { const x = rnd(), y = rnd(), d = dist(x, y); if (d < d0 || d > d1) continue; if (quiet.some(q => near(ang(x, y), q, 0.45)) && rnd() < skip) continue; return { x, y }; } return null; };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches, steps = [], at = (t, fn) => steps.push({ t: reduced ? 0 : t, fn });
    const water = (p, nr, st) => { wc.pigment('water'); wc.waterLoad(1.6); wc.pressure(0.4); wc.paint(p.x, p.y, nr, 'water', st); };
    // every mark lays both working inks on the same spot so each cell carries the mixture (Kubelka-Munk mixes them into the family's hue); deep = share of the third, darker ink
    const dab = (p, nr, st, load, wet, deep) => { wc.paintLoad(load); wc.waterLoad(wet); wc.pressure(0.65); wc.paint(p.x, p.y, nr, 0, st * 0.55); wc.paint(p.x + (rnd() - 0.5) * nr * 0.3 * m / w, p.y + (rnd() - 0.5) * nr * 0.3 * m / h, nr * 0.95, 1, st * 0.45); if (deep > 0) wc.paint(p.x, p.y, nr * 0.6, 2, st * deep); };
    const stroke = (pts, nr, st, load, wet) => { wc.paintLoad(load); wc.waterLoad(wet); wc.pressure(0.6); const sp = nr * cells * 0.4; for (const [pig, k] of [[0, 0.55], [1, 0.45]]) { wc.penUp(); for (const p of pts) wc.stroke(p.x, p.y, { pigment: pig, strength: st * k, nradius: nr, spacing: sp }); } wc.penUp(); };
    const curve = (p, len) => { const a = R(0, Math.PI * 2), bend = R(-0.8, 0.8), pts = []; for (let i = 0; i <= 5; i++) { const t = i / 5, b = a + bend * t; pts.push({ x: p.x + Math.cos(b) * t * len * m / w, y: p.y + Math.sin(b) * t * len * m / h }); } return pts.filter(inside); }; // a short, slightly bent brush path from p
    // 1 · wetting: clear water brushed around the card in one broad, ragged region. Its outline is where the pigment will stop and bank
    const nw = Math.round(30 * Math.sqrt(P.wash));
    for (let i = 0; i < nw; i++) { const p = band(0, 0.62, 0.7); if (!p) continue; const nr = R(0.1, 0.2); at((i / nw) * 500, () => water(p, nr, R(0.6, 1))); }
    // 2 · the film: broad, wet strokes of thin pigment across the wet region — they run together into one continuous wash
    const ns = Math.round(22 * P.wash);
    for (let i = 0; i < ns; i++) { const p = band(0.02, 0.55); if (!p) continue; const pts = curve(p, R(0.15, 0.35)); if (pts.length < 2) continue; const nr = R(0.08, 0.15), st = R(0.1, 0.22); at(300 + (i / ns) * 1200, () => stroke(pts, nr, st, 1, 1.1)); }
    // 3 · drops: concentrated pigment let into the wet in a few places — it blooms, spreads through the water and is carried to the wet edge, where it dries dark
    const nd = Math.round(6 * P.wash);
    for (let i = 0; i < nd; i++) { const p = band(0.08, 0.45); if (!p) continue; const nr = R(0.04, 0.08), st = R(0.8, 1); at(700 + (i / nd) * 900, () => dab(p, nr, st, 1.8, 0.9, 0.5)); }
    // 4 · the halo: a pool of clear water let go all round the card's edge. It spreads outward as a front, pushing the floating pigment ahead of it — the paper next to the card lifts pale, the pigment banks where the front stops
    at(2000, () => this.halo(1));
    // 5 · lifting: drops of clear water into the settling wash bloom outward and leave pale centres; a blot afterwards takes the floating pigment with it
    const nb = Math.round(4 * P.blooms);
    for (let i = 0; i < nb; i++) {
      const p = band(0.12, 0.5); if (!p) continue; const nr = R(0.1, 0.17), t0 = 3000 + i * 240;
      at(t0, () => { wc.lift(p.x, p.y, nr * 1.1, 0.9); wc.pigment('water'); wc.waterLoad(2); wc.pressure(1); wc.paint(p.x, p.y, nr * 0.9, 'water', 1); wc.rewet(p.x, p.y, nr * 1.2); });
      at(t0 + 600, () => wc.blot(p.x, p.y, nr * 0.8, 0.9));
    }
    // 6 · the rim: as the halo spreads, broken runs of loaded, fairly wet marks are laid right against the card — uneven segments with gaps, never an outline. The resist stops them there, so they bank and dry into a dark edge along parts of the card
    if (P.rim > 0) for (const a0 of [quiet[0] + Math.PI / 2 + R(-0.4, 0.4), quiet[0] - Math.PI / 2 + R(-0.4, 0.4)]) {
      const span = R(0.8, 1.5) * Math.min(1, P.rim), segs = 2 + Math.round(rnd() * 2); let a = a0 - span / 2;
      for (let s = 0; s < segs; s++) {
        const len = (span / segs) * R(0.35, 0.8), pts = [], k = 3 + Math.round(rnd() * 3); for (let i = 0; i < k; i++) { const p = outward(a + (i / (k - 1)) * len, R(0.008, 0.04)); if (inside(p)) pts.push(p); } a += span / segs;
        if (pts.length > 1) at(2600 + rnd() * 1200, () => stroke(pts, R(0.02, 0.055), R(0.35, 0.85) * Math.min(1, P.rim), 1.6, 0.7));
      }
    }
    this.runSteps(steps);
  }
  halo(k) { // clear water pooled along the card's edge: it spreads outward and shoves the floating pigment ahead of it
    const wc = this.wc; if (!wc) return; const { inside, outward } = this.geo(), n = 20;
    wc.run('until-dry'); wc.pigment('water'); wc.waterLoad(2 * k); wc.pressure(1);
    for (let i = 0; i < n; i++) { const p = outward((i / n) * Math.PI * 2 + Math.random() * 0.25, 0.02 + Math.random() * 0.05); if (inside(p)) wc.paint(p.x, p.y, 0.07 + Math.random() * 0.05, 'water', 0.9 * k); }
  }
  push(k) { // an outward shove from the card's centre; the sheet may briefly flow a little faster than it normally allows
    const wc = this.wc; if (!wc) return; const c = this.c;
    wc.run('until-dry');
    const hit = (mult, a) => wc.splash([{ x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2, radius: 0.6, velocity: 0.6 * k, pressure: 0.3 * k }], 'default', { skipLift: true, jitterAmount: 1, rayCount: 10, rayOffsetFraction: 0.08, strengthMult: mult, angleOffset: a });
    hit(1, 0); let n = 0; const surge = () => { if (this.wc !== wc || n++ >= 3) return; hit(0.4, n * 0.7); requestAnimationFrame(surge); }; requestAnimationFrame(surge);
    wc.velocityClamp(this.baseClamp * 1.5); clearTimeout(this.surgeT); this.surgeT = setTimeout(() => { if (this.wc === wc) wc.velocityClamp(this.baseClamp); }, 800);
  }
  ripple() { this.halo(0.8); this.push(0.6); } // a submit: the wash around the card recedes a little
  runSteps(steps) {
    steps.sort((a, b) => a.t - b.t); const wc = this.wc, t0 = performance.now(); let i = 0;
    const tick = now => { if (this.wc !== wc || this.dead) return; const t = now - t0; while (i < steps.length && steps[i].t <= t) steps[i++].fn(); if (i < steps.length) this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }
  setParams(p) { const o = this.params; this.params = p; if (p.seed !== o.seed || p.wash !== o.wash || p.pull !== o.pull || p.blooms !== o.blooms || p.rim !== o.rim) { this.relayoutSoon(); return; } if (p.pigment !== o.pigment || p.grain !== o.grain || p.inkModel !== o.inkModel) this.recolor(); this.release(); this.apply(); }
  recolor() { const c = this.colors(); if (this.wc) { this.wc.paperColor(c.paper); this.wc.palette(c.pigments); } }
  refresh() { this.recolor(); this.apply(); } // theme change: the paper moved under the pigment
  replay() { this.recreate(); }
  teardown() { cancelAnimationFrame(this.raf); clearTimeout(this.surgeT); clearTimeout(this.releaseT); this.px = this.py = null; this.lean = null; try { if (this.wc) this.wc.destroy(); } catch (e) {} this.wc = null; if (this.sheet) { this.sheet.remove(); this.sheet = null; } }
  destroy() { this.dead = true; this.seq++; this.relayoutSoon.cancel(); if (this.ro) this.ro.disconnect(); if (this.bound) { this.bound.removeEventListener('pointermove', this.onMove); this.bound.removeEventListener('pointerleave', this.onLeave); this.bound = null; } this.teardown(); }
}
// --- Wash mark: a rose pen line circling a field that failed validation. The sheet under it IS a wash button (same brush, same canvas
// settings, same paper tooth) with the ghost switched off and no click: your pointer over the field is the same water brush + spritz you
// have on the button, so the line blooms and breaks where you work it. The loop is drawn clockwise from the top-left, pressed at the corners.
class WashMark {
  constructor(o) { this.host = o.host; this.target = o.target; this.wrap = o.host.parentElement || o.target.parentElement; }
  show(params) {
    this.params = params || this.params; this.shown = true; clearTimeout(this.hideT); this.host.style.opacity = '1';
    const FX = window.WashButtonFX; if (!FX || !this.params) return;
    if (this.fx) { this.fx.destroy(); this.fx = null; }
    const ink = inkOf('rose');
    const p = Object.assign({}, this.params.brush, { inks: [ink, ink, ink], ghost: false, click: 'none', fade: 0, spill: 10, bleed: 12, onReady: fx => this.draw(fx) }); // fade 0: the line stays until the field is fixed
    this.fx = new FX.WashButton({ button: this.wrap, layer: this.host, mode: 'live', params: p }); this.fx.start();
  }
  draw(fx) {
    const wc = fx.wc, M = this.params.mark, t = this.target.getBoundingClientRect(), r = fx.host.getBoundingClientRect(), w = r.width, h = r.height, o = M.offset; // the line runs `offset` px outside the field's border
    const x0 = (t.left - r.left - o) / w, x1 = (t.right - r.left + o) / w, y0 = (t.top - r.top - o) / h, y1 = (t.bottom - r.top + o) / h;
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], nr0 = M.width / Math.min(w, h), cells = Math.min(wc.grid.width, wc.grid.height), pts = [];
    for (let s = 0; s < 4; s++) { const [ax, ay] = corners[s], [bx, by] = corners[(s + 1) % 4], n = Math.max(4, Math.round(Math.hypot((bx - ax) * w, (by - ay) * h) / 4)); for (let i = 0; i <= n; i++) { const u = i / n; pts.push({ x: ax + (bx - ax) * u + (Math.random() - 0.5) * 2.4 / w, y: ay + (by - ay) * u + (Math.random() - 0.5) * 2.4 / h, k: Math.pow(Math.abs(Math.cos(Math.PI * u)), 0.7), first: i === 0 }); } } // k: 1 at the corners, 0 mid-side
    wc.paintLoad(0.7 * M.ink); wc.waterLoad(0.55); wc.pressure(0.55); wc.pigment(0);
    const t0 = performance.now(), dur = 450; let i = 0;
    const tick = now => {
      if (fx.wc !== wc || !this.shown) return; const end = Math.min(pts.length, Math.floor(((now - t0) / dur) * pts.length) + 1);
      for (; i < end; i++) { const p = pts[i]; if (p.first) wc.penUp(); if (p.k < 0.12 && Math.random() < 0.7) { wc.penUp(); continue; } wc.stroke(p.x, p.y, { pigment: 0, strength: (0.12 + 0.38 * p.k) * M.ink, nradius: nr0 * (0.6 + 0.6 * p.k), spacing: nr0 * cells * 0.35 }); }
      if (i < pts.length) this.raf = requestAnimationFrame(tick); else { wc.penUp(); fx.pen = null; }
    };
    this.raf = requestAnimationFrame(tick);
  }
  hide() { this.shown = false; cancelAnimationFrame(this.raf); this.host.style.opacity = '0'; clearTimeout(this.hideT); this.hideT = setTimeout(() => { if (!this.shown) this.teardown(); }, 450); } // the host fades, then the sheet is cleared
  teardown() { cancelAnimationFrame(this.raf); if (this.fx) { this.fx.destroy(); this.fx = null; } this.host.replaceChildren(); }
  destroy() { this.shown = false; clearTimeout(this.hideT); this.teardown(); }
}
window.WashSheetFX = { WashSheet, WashMark };
})();
