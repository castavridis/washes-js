/* Wash button → window.WashButtonFX · stavridis.codes port: inks are the site's three official pigments (PIGMENT below)
   A button whose face is watercolour paper. At rest a ghost cursor wanders the face, laying a faint stroke that dries and
   fades before the next pass; a real pointer takes the brush on hover with a fuller load and flicks spatter toward the
   rims; pressing pours a deluge of clear water that re-suspends the pigment and shoves it outward. Simulation: Washes.js (engine/dist, this repo).
   modes: 'live' (interactive; ghost between hovers) · 'rest' (ghost paints one pass, then dries) · 'hover' / 'active' (static spec swatches). */
(() => {
const BASE = (document.currentScript && document.currentScript.src) ? document.currentScript.src.replace(/[^/]*$/, '') : './';
const WASHES_SRC = BASE + '../../../engine/dist/washes.standalone.js';
let lib = null;
const loadWashes = () => {
  if (window.Washes && window.Washes.create) return Promise.resolve(window.Washes);
  if (!lib) lib = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = WASHES_SRC; s.async = true;
    s.onload = () => (window.Washes && window.Washes.create) ? res(window.Washes) : rej(new Error('Washes global missing'));
    s.onerror = () => { lib = null; rej(new Error('washes.standalone.js failed to load')); };
    document.head.appendChild(s);
  });
  return lib;
};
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
const backdrop = el => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c && c.a > 0.05) return hex(c); } return cssVar('--color-washes-paper') || '#fbf6ea'; }; // the paper under the button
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
const PASS_MS = 3500; // how long one ghost pass paints before it lifts off and lets the wash dry

class WashButton {
  constructor(o) { this.button = o.button; this.layer = o.layer; this.ghost = o.ghost || null; this.mode = o.mode || 'live'; this.params = o.params; this.seq = 0; this.relayoutSoon = debounce(() => this.recreate(), 200); }
  start() {
    if (this.mode === 'live') this.bind();
    if (window.ResizeObserver) { this.ro = new ResizeObserver(() => { if (this.wc && this.sizeChanged()) this.relayoutSoon(); }); this.ro.observe(this.button); } // label edits, reflow
    return this.recreate();
  }
  bleedPx() { // the hidden margin the sheet runs on past the clip. matchGrain: widen it until the frame clears Washes' 120×80-cell floor at `cell` px per cell, so the sim isn't upscaled and the grain is the same size as the page's
    const P = this.params; if (!P.matchGrain || !P.cell) return P.bleed; const r = this.button.getBoundingClientRect(), S = P.cell;
    return Math.ceil(Math.max(P.bleed, (80 * S * 1.05 - r.height) / 2 - P.spill, (120 * S * 1.05 - r.width) / 2 - P.spill));
  }
  frame() { const r = this.button.getBoundingClientRect(), s = this.params.spill + this.bleedPx(); return { w: Math.round(r.width + 2 * s), h: Math.round(r.height + 2 * s) }; }
  sizeChanged() { const f = this.frame(); return f.w !== this.w || f.h !== this.h; }
  async recreate() {
    const seq = ++this.seq; this.teardownSim();
    const P = this.params, L = this.layer, s = P.spill, m = this.bleedPx();
    L.style.inset = (-s) + 'px'; L.style.borderRadius = s > 0 ? 'calc(var(--wash-radius, 4px) + ' + s + 'px)' : 'inherit'; // --wash-radius on the layer overrides the brand radius (a field, say) // spill: how far ink may visibly run past the button's edge; the span itself is the clip
    const { w, h } = this.frame(); if (w < 4 || h < 4) return; this.w = w; this.h = h;
    let W; try { W = await loadWashes(); } catch (e) { console.warn('[wash-button] ' + (e && e.message)); return; }
    if (seq !== this.seq || this.dead) return;
    const host = this.host = document.createElement('div'); host.style.cssText = 'position:absolute;inset:' + (-m) + 'px'; L.appendChild(host); // bleed: the sheet runs on past the clip, so pigment banks up out of sight
    const wc = this.wc = W.create(host, this.simOpts(this.mode === 'rest' ? 7 : 3));
    this.baseEvap = wc.evaporation(); this.baseClamp = wc.velocityClamp();
    this.apply();
    wc.run(this.mode === 'live' ? 'always' : 'until-dry'); // swatches idle once dry; painting wakes them
    this.unsubDry = wc.on('dry', () => this.afterDry());
    if (this.mode === 'live' && !P.ghostRests) this.afterDry(); // a never-pausing ghost needs the fade running from the start, so its trail dissolves as fast as it lays it
    this.makeDot();
    if (this.mode === 'hover') this.wanderNow(1); else if (this.mode === 'active') { this.wanderNow(1); this.press(0.5, 0.35); } // active = hovered, then pressed
    else if (P.ghost !== false) this.ghostStart(this.mode === 'live' ? 700 : 250); // ghost: false — no wandering cursor, the pointer alone paints
    if (P.onReady) P.onReady(this); // the sim is live: a host may lay its own marks now
  }
  colors() { const pick = inkOf, ink = pick(this.params.pigment), ghostInk = pick(this.params.ghostPigment), g = this.params.grain ?? 0.5; const paper = backdrop(this.button), P = this.params, gm = P.ghostInkModel && P.ghostInkModel !== 'same' ? P.ghostInkModel : P.inkModel; // palette slot 1 is the ghost's brush: it may let out a different ink model, and the two mix (Kubelka–Munk) wherever both land
    return { ink, ghostInk, paper, pigments: (P.inks || [ink, ghostInk, ink]).map((color, i) => kmPigment(color, paper, { granulation: g }, dyeOf(i === 1 ? gm : P.inkModel))) }; } // palette slot 0 = the user's brush, 1 = the ghost's — or `inks`, three explicit colours (with mixInks the ghost lays 0 + 1 together, matching a sheet painted the same way); grain: how much the pigment settles into the paper's tooth
  blend() { const b = this.params.blend; if (b !== 'auto') return b; return luma(backdrop(this.button)) < 0.35 ? 'screen' : 'multiply'; } // pigment darkens light paper, lights up dark paper
  simOpts(seed) {
    // Washes floors its grid at 120×80 cells and would stretch a short host to fit — simulate a uniformly upscaled
    // virtual canvas instead (same aspect, ≥ the floor) and let the display canvas scale down: sharper, undistorted
    const { w, h } = this, c = this.colors(), S = this.params.cell ?? 1.25, k = Math.max(1, 80 * S / (h * 1.05), 120 * S / (w * 1.05)); // cell: px per sim cell — match the sheet the button sits on so both carry the same paper grain
    return { transparent: true, pointer: false, cursorPreview: false, mobile: false, seed, size: { width: Math.ceil(w * k), height: Math.ceil(h * k) }, scale: S, gouacheMode: 'auto', paperColor: hexTo01(c.paper), pigments: c.pigments };
  }
  apply() {
    const wc = this.wc, P = this.params, b = this.blend();
    this.layer.style.mixBlendMode = b === 'normal' ? '' : b;
    if (!wc) return;
    wc.evaporation(this.baseEvap * 0.8 * P.drying); wc.edgeDarkening(true); // drying: how fast the sheet dries — slower keeps pigment mobile longer
    wc.velocityClamp(this.baseClamp * P.flow); // flow: how fast pigment may travel (gravity pull and the deluge scale with it)
    // edges: 'open' — pigment leaves off every side (with gravity > 0 the pull is outward toward all rims; the engine only applies a tilt bias
    // to closed or downhill edges) · 'downhill' — only the edge facing the tilt drains · 'closed' — nothing leaves, pigment banks along the rim
    const E = P.edges || 'open', g = P.gravity > 0; wc.gravityStrength(P.gravity);
    wc.gravityDirection(E === 'open' && g ? 'radial' : P.tilt);
    wc.edgeMode(E === 'open' ? (g ? 'gravity' : 'open') : E === 'downhill' ? (g ? 'gravity' : 'closed') : (g ? 'closed-gravity' : 'closed'));
    wc.edgeFade(P.spill > 0 ? Math.min(12, P.spill) : 0);
  }
  nr(px) { return px / Math.min(this.w, this.h); } // px → Washes' normalised radius (fraction of the shorter side)
  cells() { const g = this.wc.grid; return Math.min(g.width, g.height); }
  norm(e) { const r = (this.host || this.layer).getBoundingClientRect(); return { nx: (e.clientX - r.left) / r.width, ny: (e.clientY - r.top) / r.height }; }
  vis() { const P = this.params, b = this.bleedPx() + P.brush * 0.6, x = b / this.w, y = b / this.h; return { x0: x, x1: 1 - x, y0: y, y1: 1 - y }; } // the part of the sheet that shows, in sheet coordinates
  rnd(a, b) { return a + Math.random() * (b - a); }
  wet() { if (!this.wc) return; this.wc.fadePainting(false); clearTimeout(this.holdT); this.holdT = setTimeout(() => this.afterDry(), Math.max(1200, this.params.fade * 300)); }
  afterDry() { const P = this.params; if (this.wc && this.mode === 'live' && P.fade > 0) this.wc.fadePainting(P.fade * 1000); } // fade only once the wash has dried
  draw(nx, ny, first, load = 1, hold = true, pig = 0, who = 0, k = 1) { // a light, uneven stroke wandering under a cursor — every dab varies in size, load and wetness; `load` scales the pigment (ghost < pointer); `hold` = pause the fade while wet; `pig` = palette slot; `who` = which cursor's pen (0 pointer, 1 ghost); `k` = dab scale (continuous flow dabs are small)
    const wc = this.wc; if (!wc) return; const P = this.params, bh = this.h - 2 * (P.spill + this.bleedPx()), r0 = this.nr(who === 1 && P.ghostDiameter ? P.ghostDiameter * bh / 2 : P.brush); this.pen = this.pen || [null, null]; this.sat = this.sat || [{ x: -9, y: -9 }, { x: -9, y: -9 }]; // ghostDiameter: the ghost's brush as a multiple of the button's height
    if (hold) this.wet(); if (first) { wc.penUp(); this.pen[who] = null; this.sat[who] = { x: nx, y: ny }; }
    const J = P.jitter, mix = (a, b) => a + (b - a) * J; // jitter 1 = every dab varies; 0 = an even, smooth stroke
    const water = who === 0 && P.pointerWater; if (water) pig = 'water'; // pointerWater: the pointer's brush is a loaded water brush — it lifts the dried pigment under it, blots most of it away and floods the spot, leaving near-white paper with a bloom rim
    const r = r0 * mix(1, this.rnd(0.5, 1.25)) * (water ? 1.3 : 1), jx = nx + (Math.random() - 0.5) * P.brush * 0.9 * J / this.w, jy = ny + (Math.random() - 0.5) * P.brush * 0.9 * J / this.h, gf = who === 1 ? (P.ghostFlow ?? 1) : 1, strength = (water ? mix(0.9, this.rnd(0.7, 1)) : mix(0.35, this.rnd(0.15, 0.5))) * k * gf, gap = mix(0.25, this.rnd(0.3, 0.6)) / gf; // ghostFlow: how much pigment the ghost's brush gives up per distance — denser, stronger dabs
    wc.pigment(pig); wc.paintLoad(0.5 * P.pigmentLoad * load); wc.waterLoad((water ? 2.4 : 1) * mix(0.9, this.rnd(0.7, 1.1)) * (who === 1 ? (P.ghostWetness ?? P.wetness) : P.wetness)); wc.pressure(water ? 1 : mix(0.55, this.rnd(0.35, 0.7)));
    if (water) { const L = (P.lift ?? 0.45) * k; wc.lift(jx, jy, r * 1.5, L); wc.blot(jx, jy, r * 1.1, L * 0.66); } else if (Math.random() < mix(1, 0.6)) wc.rewet(jx, jy, r * mix(1.8, this.rnd(1.3, 2.6)));
    const ink = (x, y, rr, s) => { if (water || !P.mixInks) wc.paint(x, y, rr, pig, s); else { wc.paint(x, y, rr, 0, s * 0.55); wc.paint(x, y, rr * 0.95, 1, s * 0.45); } }; // mixInks: every pigment dab lays slots 0 + 1 together, so the stroke carries the same mixture as the sheet
    // brush shape: the engine's stamp is round, so other footprints are composed from several dabs oriented to the direction of travel
    const lastP = this.pen[who]; let ux = 1, uy = 0; if (lastP) { const dx = (jx - lastP.x) * this.w, dy = (jy - lastP.y) * this.h, d = Math.hypot(dx, dy); if (d > 0.5) { ux = dx / d; uy = dy / d; } }
    const shape = who === 1 ? (P.ghostShape || 'round') : (P.brushShape || 'round'), m = Math.min(this.w, this.h);
    const put = (x, y, rr, s) => { for (const [ox, oy, rk, sk] of this.footprint(shape, rr * m, ux, uy)) ink(x + ox / this.w, y + oy / this.h, rr * rk, s * sk); };
    if (P.connectCursors) wc.stroke(jx, jy, { pigment: pig, strength, nradius: r, spacing: r0 * this.cells() * gap }); // one shared pen: whichever cursor dabs next gets joined to the last dab, so the two draw lines between each other
    else { // discrete cursors: each interpolates only from its own last dab
      const last = this.pen[who];
      if (!last) put(jx, jy, r, strength);
      else { const d = Math.hypot((jx - last.x) * this.w, (jy - last.y) * this.h), n = Math.max(1, Math.ceil(d / Math.max(1, P.brush * gap))); for (let i = 1; i <= n; i++) { const t = i / n; put(last.x + (jx - last.x) * t, last.y + (jy - last.y) * t, r, strength); } }
      this.pen[who] = { x: jx, y: jy };
    }
    this.spatter(nx, ny, pig, who);
  }
  bursting(who) { return who === 0 && this.burstUntil > performance.now(); } // the pointer's brush is briefly overloaded after a press
  footprint(shape, R, ux, uy) { // dabs making up one touch of the brush: [offset x px, offset y px, radius factor, strength factor]; (ux, uy) = direction of travel, R = the brush radius in px
    const px = -uy, py = ux; // across the stroke
    if (shape === 'flat') return [-1, -0.5, 0, 0.5, 1].map(t => [px * t * R, py * t * R, 0.38, 0.7]); // chisel: a wide, thin edge across the travel
    if (shape === 'fan') return [-0.9, -0.45, 0, 0.45, 0.9].map(a => { const c = Math.cos(a), s = Math.sin(a), fx = ux * c - uy * s, fy = ux * s + uy * c; return [fx * 0.8 * R, fy * 0.8 * R, 0.3, 0.55]; }); // splayed bristles ahead of the stroke
    if (shape === 'mop') { const n = 4 + Math.floor(Math.random() * 3), out = []; for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, d = Math.random() * 0.8 * R; out.push([Math.cos(a) * d, Math.sin(a) * d, this.rnd(0.3, 0.7), this.rnd(0.4, 0.9)]); } return out; } // a ragged cluster
    if (shape === 'star') { const out = [[0, 0, 0.45, 0.9]], a0 = Math.atan2(uy, ux); for (let i = 0; i < 5; i++) { const a = a0 + (i / 5) * Math.PI * 2; for (const [d, rk, sk] of [[0.45, 0.3, 0.8], [0.8, 0.22, 0.65], [1.1, 0.14, 0.5]]) out.push([Math.cos(a) * d * R, Math.sin(a) * d * R, rk, sk]); } return out; } // five rays tapering outward, one pointing the way the brush moves
    if (shape === 'ring') { const out = []; for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; out.push([Math.cos(a) * 0.75 * R, Math.sin(a) * 0.75 * R, 0.3, 0.7]); } return out; } // a hollow ring — the centre stays dry
    if (shape === 'cross') { const out = [[0, 0, 0.35, 0.9]]; for (const [cx, cy] of [[ux, uy], [-ux, -uy], [-uy, ux], [uy, -ux]]) for (const d of [0.5, 1]) out.push([cx * d * R, cy * d * R, 0.26, 0.7 - 0.2 * d]); return out; } // four arms, aligned to the travel
    return [[0, 0, 1, 1]]; // round
  }
  spatter(nx, ny, pig, who = 0) { // stipple: droplets flicked off the brush as it travels — faint dabs landing near each visible rim in turn, so they turn up on every side of the face, not only under the cursor. stippleWater: the droplets are clear water (they bloom into whatever pigment is there and lift it, leaving pale rings) instead of pigment
    const wc = this.wc, P = this.params, hot = this.bursting(who), ghost = who === 1, S = hot ? P.clickStipple : ghost ? (P.ghostStipple ?? P.stipple) : P.stipple, size = hot ? P.clickStippleSize : ghost ? (P.ghostStippleSize ?? P.stippleSize) : P.stippleSize; if (S <= 0) return; // density: how often (per distance travelled) and how many; the ghost has its own (ghostStipple / ghostStippleSize)
    this.sat = this.sat || [{ x: -9, y: -9 }, { x: -9, y: -9 }]; const sat = this.sat[who]; if (Math.hypot((nx - sat.x) * this.w, (ny - sat.y) * this.h) < P.brush * 1.2 / S) return;
    this.sat[who] = { x: nx, y: ny };
    const water = ghost ? P.ghostStippleWater !== false : P.stippleWater; // the pointer's droplets follow stippleWater; the ghost's are water unless ghostStippleWater is false
    const v = this.vis(), W = v.x1 - v.x0, H = v.y1 - v.y0, n = (Math.random() < 0.65 ? 1 : 2) + (S > 1 && Math.random() < S - 1 ? 1 : 0), k = Math.min(1, S);
    for (let i = 0; i < n; i++) {
      const side = this.side = ((this.side ?? 0) + 1) % 5, u = this.rnd(0.05, 0.95), ins = this.rnd(0.05, 0.3) * H, insX = ins * this.h / this.w; // top, right, bottom, left, then anywhere
      const x = side === 0 || side === 2 ? v.x0 + u * W : side === 1 ? v.x1 - insX : side === 3 ? v.x0 + insX : v.x0 + this.rnd(0.1, 0.9) * W;
      const y = side === 0 ? v.y0 + ins : side === 2 ? v.y1 - ins : side === 4 ? v.y0 + this.rnd(0.15, 0.85) * H : v.y0 + u * H;
      const r = this.nr(P.brush) * size * this.rnd(0.5, 1.5);
      if (water) { const big = ghost ? 1.6 : 1; wc.pigment('water'); wc.waterLoad((1.6 * P.wetness + 0.4) * big); wc.pressure(ghost ? 1 : 0.8); if (ghost) wc.lift(x, y, r * 1.6, 0.5); wc.paint(x, y, r * 1.2 * big, 'water', (ghost ? 1 : this.rnd(0.5, 1)) * k); wc.pigment(pig); } // the ghost's drops are heavy: bigger, fully pressed, and they lift the pigment under them so it blooms out
      else if (ghost && P.mixInks) { wc.paintLoad(0.5 * P.pigmentLoad); wc.rewet(x, y, r * this.rnd(1.5, 3)); const s = this.rnd(0.15, 0.45) * k; wc.paint(x, y, r, 0, s * 0.55); wc.paint(x, y, r * 0.95, 1, s * 0.45); } // the same two-ink mixture as the ghost's stroke
      else { wc.rewet(x, y, r * this.rnd(1.5, 3)); wc.paint(x, y, r, pig, this.rnd(0.15, 0.45) * k); }
    }
  }
  burst(nx, ny, pig = 0) { // press: no water — the pointer's brush is briefly overloaded (clickStipple / clickStippleSize for clickMs) and flicks a volley at once
    const wc = this.wc; if (!wc) return; const P = this.params; this.burstUntil = performance.now() + P.clickMs; this.wet();
    wc.pigment(pig); wc.paintLoad(0.5 * P.pigmentLoad); wc.waterLoad(P.wetness); wc.pressure(0.7);
    for (let i = 0; i < 3; i++) { this.sat = this.sat || [{ x: -9, y: -9 }, { x: -9, y: -9 }]; this.sat[0] = { x: -9, y: -9 }; this.spatter(nx, ny, pig, 0); } // three volleys; the distance gate is forced open
  }
  press(nx, ny) { const c = this.params.click; if (c === 'deluge') this.pour(nx, ny); else if (c === 'stipple') this.burst(nx, ny); }
  pour(nx, ny) { // press (click = deluge): clear water only — a deluge let go from just under the pointer; it re-suspends whatever pigment lies there and shoves it outward, adding none
    const wc = this.wc; if (!wc) return; const P = this.params, R = this.nr(Math.max(P.brush * 2.2, 18)), k = this.h / this.w;
    const sy = Math.min(0.92, ny + (P.brush * 0.6 + 6) / this.h); // the source sits below the pointer tip
    this.wet(); wc.penUp();
    wc.waterLoad(1.6 * P.wetness); wc.pressure(1);
    wc.paint(nx, sy, R * 1.2, 'water', 1); // the pool: wetness + pressure, lifts deposited pigment back into suspension
    for (let i = 0; i < 10; i++) { const a = Math.random() * Math.PI * 2, d = R * this.rnd(0.3, 1.6); wc.paint(nx + d * Math.cos(a) * k, sy + d * Math.sin(a), R * this.rnd(0.25, 0.6), 'water', this.rnd(0.5, 1)); } // ragged rim
    wc.rewet(nx, sy, R * 2); // a local pool, not a flood of the whole face
    // skipLift keeps the preset's global "flood the sheet + re-suspend everything" pass off (that suspended pigment is what ran
    // down and piled along the bottom rim); jitter + rays smear the advection grid's cardinal-axis bias (the vertical-bar / cross artifact)
    if (P.force > 0) {
      const hit = (mult, ang) => wc.splash([{ x: nx, y: sy, radius: R * 3.5, velocity: P.force * 1.6, pressure: P.force }], 'default', { skipLift: true, jitterAmount: 1, rayCount: 12, rayOffsetFraction: 0.08, strengthMult: mult, angleOffset: ang });
      hit(1, 0); let n = 0; const surge = () => { if (this.wc !== wc || n++ >= 4) return; hit(0.45, n * 0.6); requestAnimationFrame(surge); }; requestAnimationFrame(surge); // the first blow, then four more frames of rotated push so the rush keeps going
      wc.velocityClamp(this.baseClamp * P.flow * 2.5); clearTimeout(this.surgeT); this.surgeT = setTimeout(() => { if (this.wc === wc) wc.velocityClamp(this.baseClamp * P.flow); }, 800); // let the water move far faster than the sheet normally allows, briefly
    }
  }
  // --- the wandering cursor: a point steered toward successive random targets inside the visible face, with a sideways wobble.
  // ghostReach: how far each new target must be from the cursor (fraction of the face's shorter side) — long legs vs. short darting ones; ghostWobble: sideways sway amplitude (0 = straight legs);
  // ghostInset: how far in from the rims the ghost keeps (fraction of the face's height); ghostTurn: how quickly it bends toward a new target (1/s)
  roam() { const P = this.params, v = this.vis(), ins = (P.ghostInset ?? 0) * (this.h - 2 * (P.spill + this.bleedPx())), ix = ins / this.w, iy = ins / this.h; return { x0: Math.min(v.x0 + ix, 0.49), x1: Math.max(v.x1 - ix, 0.51), y0: Math.min(v.y0 + iy, 0.49), y1: Math.max(v.y1 - iy, 0.51) }; } // where the ghost may go
  newTarget(g) { const v = this.roam(), far = Math.min(this.w, this.h) * (this.params.ghostReach ?? 0.6); let tx, ty, tries = 0; do { tx = this.rnd(v.x0, v.x1); ty = this.rnd(v.y0, v.y1); } while (++tries < 12 && Math.hypot((tx - g.x) * this.w, (ty - g.y) * this.h) < far); g.tx = tx; g.ty = ty; g.wob = this.rnd(0.6, 1.6); g.ph = Math.random() * Math.PI * 2; }
  step(g, dt, speed) { // one integration step; speed in px/s
    const P = this.params; if (g.tx == null || Math.hypot((g.tx - g.x) * this.w, (g.ty - g.y) * this.h) < P.brush * 0.8) this.newTarget(g);
    const dx = (g.tx - g.x) * this.w, dy = (g.ty - g.y) * this.h, d = Math.hypot(dx, dy) || 1, k = 1 - Math.exp(-dt * (P.ghostTurn ?? 4));
    g.t = (g.t || 0) + dt; const wob = Math.sin(g.t * g.wob * 4 + g.ph) * (P.ghostWobble ?? 0.45), ux = dx / d, uy = dy / d;
    g.vx += ((ux - uy * wob) * speed - g.vx) * k; g.vy += ((uy + ux * wob) * speed - g.vy) * k;
    const v = this.roam(); g.x = Math.min(v.x1, Math.max(v.x0, g.x + g.vx * dt / this.w)); g.y = Math.min(v.y1, Math.max(v.y0, g.y + g.vy * dt / this.h));
  }
  wanderNow(load) { const g = { x: this.rnd(0.25, 0.75), y: this.rnd(0.3, 0.7), vx: 0, vy: 0 }; for (let i = 0; i < 110; i++) { this.step(g, 1 / 30, this.params.ghostSpeed * 1.4); this.draw(g.x, g.y, i === 0, load); } this.wc.penUp(); } // a whole pass at once, for the static swatches
  makeDot() { this.dot = null; } // the ghost paints unseen: no cursor ring, just the stroke appearing
  ghostStart(delay) { this.ghostStop(); this.g = { x: this.rnd(0.25, 0.75), y: this.rnd(0.3, 0.7), vx: 0, vy: 0, phase: 'wait', until: performance.now() + delay, passes: 0 }; this.gLast = performance.now(); const tick = t => { if (this.dead || !this.g) return; this.ghostTick(t); this.gRaf = requestAnimationFrame(tick); }; this.gRaf = requestAnimationFrame(tick); }
  rests() { return this.params.ghostRests || this.mode === 'rest'; } // pass / dry / fade cycle; otherwise the ghost never lifts off (its trail fades continuously instead)
  ghostTick(t) {
    const g = this.g, P = this.params, dt = Math.min(0.05, (t - this.gLast) / 1000); this.gLast = t;
    if (g.phase === 'wait') { if (t < g.until) return; if (this.mode === 'rest' && g.passes > 0) { this.ghostStop(); return; } g.phase = 'paint'; g.until = t + PASS_MS; g.first = true; g.tx = null; if (this.dot) this.dot.style.opacity = '.85'; return; }
    this.step(g, dt, P.ghostSpeed);
    if (this.dot) { const o = P.spill + this.bleedPx(); this.dot.style.transform = 'translate(' + (g.x * this.w - o).toFixed(1) + 'px,' + (g.y * this.h - o).toFixed(1) + 'px)'; } // sheet → button coordinates
    const rests = this.rests(); this.draw(g.x, g.y, g.first, P.ghostLoad, rests, 1, 1); g.first = false;
    if (rests && t > g.until) { g.phase = 'wait'; g.passes++; g.until = t + 2500 + P.fade * 1000 + Math.random() * 2000; if (this.wc) this.wc.penUp(); if (this.pen) this.pen[1] = null; if (this.dot) this.dot.style.opacity = '0'; } // lift off; let it dry and fade before the next pass
  }
  ghostPause() { const g = this.g; if (!g || !this.rests()) return; if (g.phase === 'paint' && this.wc) this.wc.penUp(); if (this.pen) this.pen[1] = null; g.phase = 'wait'; g.until = Infinity; if (this.dot) this.dot.style.opacity = '0'; }
  ghostResume(delay) { if (this.g && this.rests()) this.g.until = performance.now() + delay; }
  ghostStop() { cancelAnimationFrame(this.gRaf); this.g = null; if (this.dot) this.dot.style.opacity = '0'; }
  bind() {
    const b = this.button;
    this.onEnter = e => { this.ghostPause(); const p = this.hover = this.norm(e); this.movedAt = performance.now(); this.draw(p.nx, p.ny, true); };
    this.onMove = e => { const p = this.hover = this.norm(e); this.movedAt = performance.now(); this.draw(p.nx, p.ny, false); };
    this.onLeave = () => { this.hover = null; if (this.wc) this.wc.penUp(); if (this.pen) this.pen[0] = null; this.ghostResume(1800); };
    // continuousFlow: a brush held still keeps feeding the paper — small dabs (≈ a third of a moving one) every 90 ms at the resting point, so water keeps pooling and bleeding outward
    if (this.params.continuousFlow) this.flowT = setInterval(() => { const h = this.hover; if (h && this.wc && performance.now() - this.movedAt > 120) this.draw(h.nx, h.ny, false, 1, true, 0, 0, 0.3); }, 90);
    this.onDown = e => { const p = this.norm(e); this.press(p.nx, p.ny); };
    this.onKey = e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { if (this.params.click === 'deluge' && this.wc && this.wc.coverage(0.02) < 0.02) this.wanderNow(1); this.press(0.5, 0.35); } }; // keyboard skips hover: give the water something to push
    b.addEventListener('pointerenter', this.onEnter); b.addEventListener('pointermove', this.onMove); b.addEventListener('pointerleave', this.onLeave); b.addEventListener('pointerdown', this.onDown); b.addEventListener('keydown', this.onKey);
  }
  setParams(p) { const prev = this.params; this.params = p; if (p.spill !== prev.spill || p.bleed !== prev.bleed || p.cell !== prev.cell || p.matchGrain !== prev.matchGrain) { this.relayoutSoon(); return; } if (p.pigment !== prev.pigment || p.ghostPigment !== prev.ghostPigment || p.grain !== prev.grain || p.inkModel !== prev.inkModel || p.ghostInkModel !== prev.ghostInkModel || String(p.inks) !== String(prev.inks)) this.recolor(); this.apply(); if (p.ghostRests !== prev.ghostRests && this.g) { if (!p.ghostRests) { this.g.phase = 'paint'; this.g.first = true; this.afterDry(); } else this.wet(); } }
  recolor() { const c = this.colors(); if (this.wc) { this.wc.paperColor(c.paper); this.wc.palette(c.pigments); } }
  refresh() { this.recolor(); this.apply(); } // theme change: paper colour moved under the pigment
  teardownSim() { this.ghostStop(); clearTimeout(this.holdT); clearTimeout(this.surgeT); try { if (this.unsubDry) this.unsubDry(); } catch (e) {} this.unsubDry = null; try { if (this.wc) this.wc.destroy(); } catch (e) {} this.wc = null; this.host = null; this.dot = null; if (this.layer) this.layer.replaceChildren(); if (this.ghost) this.ghost.replaceChildren(); }
  destroy() {
    this.dead = true; this.seq++; this.relayoutSoon.cancel(); if (this.ro) this.ro.disconnect(); clearInterval(this.flowT);
    const b = this.button; if (this.onEnter) { b.removeEventListener('pointerenter', this.onEnter); b.removeEventListener('pointermove', this.onMove); b.removeEventListener('pointerleave', this.onLeave); b.removeEventListener('pointerdown', this.onDown); b.removeEventListener('keydown', this.onKey); }
    this.teardownSim();
  }
}
window.WashButtonFX = { WashButton, loadWashes };
})();
