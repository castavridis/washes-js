/* Dot wells FX → window.DotWellsFX.Scene
   The inverse of the case-study opening: the whole sheet is masked off and only the dots are left open, so ink can move inside the discs and
   nowhere else — each one a tiny well that pools, granulates and dries with its own rim. Two stacked Washes.js sheets (engine/dist, this repo; Curtis et al.
   1997 fluid + pigment + paper model, Kubelka–Munk compositing): the wash below, the dye above (multiplied over it); each sheet carries the same
   inverse mask in the simulation (a cell wider than the disc) and a crisp CSS mask of the discs on top, so the fluid fills right to a clean edge.
   Before — only the hundred wells are open (regular intervals of the fine lattice). A drop of pigment is poured along the sweep and fills them as
   the front passes; once it has settled the assessed ones take wet dye. After — the sheet is cleared, all fifteen hundred wells open, and each is
   filled with dye along the sweep, the hundred exactly where they were. Falls back to plain drawn dots when the sim can't load. */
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
const toHex = (() => { let ctx; return css => { // any CSS colour → opaque hex; null for transparent / unparsable
  if (!css) return null;
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#010203'; ctx.fillStyle = css; if (ctx.fillStyle === '#010203') return null;
  ctx.clearRect(0, 0, 1, 1); ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data; if (a < 12) return null;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}; })();
const cssVar = name => { let v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (/^#[0-9a-f]{8}$/i.test(v)) v = v.slice(0, 7); return toHex(v); }; // 8-digit hex tokens (the site's 25 % status tints) read as their opaque ink
const hexTo01 = hex => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
const backdrop = el => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const h = toHex(getComputedStyle(n).backgroundColor); if (h) return h; } return cssVar('--color-washes-paper') || '#fbf6ea'; };
// the paint box: the site's three official pigments (quinacridone rose is a constant in Header.tsx upstream, no CSS token) plus a sepia — confetti black let down with water
const PIGMENT = { sepia: '--color-confetti-black', cerulean: '--color-washes-cerulean-blue', hansa: '--color-washes-hansa-yellow', rose: '#a50e53' };
const FALLBACK = { sepia: '#391f00', cerulean: '#108ba0', hansa: '#e3af08', rose: '#a50e53' };
const inkOf = n => { const v = PIGMENT[n] || PIGMENT.sepia; return (v[0] === '#' ? v : cssVar(v)) || FALLBACK[n] || FALLBACK.sepia; };
// the marks: the site's danger / warning / success status colours — the dye sheet's three pigment slots, in this order
const MARKS = ['red', 'yellow', 'green'], SLOT = { red: 0, yellow: 1, green: 2 };
const MARK = { red: ['--color-grad-danger-start', '#e5562e'], yellow: ['--color-grad-warning-start', '#f9ac31'], green: ['--color-grad-success-start', '#b2d07f'] };
const markOf = n => cssVar(MARK[n][0]) || MARK[n][1];
// pigment identity → Kubelka–Munk K/S (as in the other wash templates): the family scattering of the nearest brand pigment, K solved so a stamp of
// thickness xref over this paper lands on the hex (a full wet stamp dries at ≈ 1.3, a dab on dry paper at ≈ 0.3). inkModel 'pigment' keeps the
// family scattering; 'dye' blends S toward the engine's instant-saturating 3.3; 'glaze' sits halfway
const KM_S = { rose: [0.05, 0.003, 0.03], hansa: [0.5, 0.88, 0.009], cerulean: [0.06, 0.26, 0.4] };
const kmR = (K, S, x, Rbg) => { const a = 1 + K / S, b = Math.sqrt(Math.max(0, a * a - 1)), e = Math.exp(Math.min(12, b * S * x)), d = (a + b) * e - (a - b) / e; if (d < 2e-9) return 0; const Rl = (e - 1 / e) / d, Tl = 2 * b / d; return Math.max(0, Math.min(1, Rl + Tl * Tl * Rbg / (1 - Rl * Rbg))); };
const DYE = { pigment: 0, glaze: 0.5, dye: 1 }, dyeOf = m => DYE[m] ?? 0;
const kmPigment = (color, paper, props, dye = 0, xref = 1.3) => {
  const t = hexTo01(color), p = hexTo01(paper), d2 = h => { const c = hexTo01(h); return (c.r - t.r) ** 2 + (c.g - t.g) ** 2 + (c.b - t.b) ** 2; };
  const S = KM_S[['rose', 'hansa', 'cerulean'].sort((a, b) => d2(inkOf(a)) - d2(inkOf(b)))[0]].map(s => Math.pow(s, 1 - dye) * Math.pow(3.3, dye)), K = [0, 0, 0];
  ['r', 'g', 'b'].forEach((c, i) => { const tgt = Math.min(Math.max(0.02, t[c]), p[c] - 0.004); let lo = 0, hi = 80; for (let n = 0; n < 40; n++) { const m = (lo + hi) / 2; if (kmR(m, S[i], xref, p[c]) > tgt) lo = m; else hi = m; } K[i] = hi; });
  return Object.assign({ color, K, S: S.slice() }, props);
};
const mulberry = seed => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const shuffle = (arr, rnd) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = arr[i]; arr[i] = arr[j]; arr[j] = t; } return arr; };
// a cols × rows lattice for n: the factor pair closest to the given aspect (100 → 10 × 10, 1500 → 50 × 30), else a ceil grid with a short last row
const gridFor = (n, aspect) => { let best = null; for (let r = 1; r * r <= n; r++) { if (n % r) continue; const c = n / r, score = Math.abs(Math.log((c / r) / aspect)); if (!best || score < best.score) best = { cols: c, rows: r, score }; } if (best && best.score < Math.log(2.2)) return best; const cols = Math.ceil(Math.sqrt(n * aspect)); return { cols, rows: Math.ceil(n / cols) }; };
// The field. The fine lattice holds every dot of the after state; the hundred of the before state are the coarse lattice snapped onto it, so each
// of them sits exactly on one fine dot at a regular interval (with 10 × 10 over 50 × 30: every fifth column and third row). A before dot that was
// marked keeps its colour in the after; the remaining counts are scattered over everything else, green taking whatever red and yellow leave.
const lattice = (P, W, H) => {
  const A = gridFor(P.after.total, W / H), s = Math.min(W / A.cols, H / A.rows), gw = A.cols * s, gh = A.rows * s, ox = (W - gw) / 2, oy = (H - gh) / 2;
  const B = gridFor(P.before.total, gw / gh), rnd = mulberry(P.seed * 7919 + 17), n = P.after.total, m = Math.min(W, H), dots = [];
  for (let i = 0; i < n; i++) { const cx = ox + (i % A.cols + 0.5) * s, cy = oy + (Math.floor(i / A.cols) + 0.5) * s; dots.push({ cx, cy, kind: null, big: false, bkind: null, j: rnd(), t0: null, painted: false }); }
  const taken = new Set(), bigs = [];
  for (let k = 0; k < P.before.total; k++) {
    const c = Math.min(A.cols - 1, Math.floor((k % B.cols + 0.5) / B.cols * A.cols)), r = Math.min(A.rows - 1, Math.floor((Math.floor(k / B.cols) + 0.5) / B.rows * A.rows));
    let idx = r * A.cols + c;
    if (idx >= n || taken.has(idx)) { idx = -1; for (let d = 1; d < A.cols + A.rows && idx < 0; d++) for (const [dc, dr] of [[d, 0], [-d, 0], [0, d], [0, -d]]) { const cc = c + dc, rr = r + dr; if (cc < 0 || rr < 0 || cc >= A.cols || rr >= A.rows) continue; const ii = rr * A.cols + cc; if (ii < n && !taken.has(ii)) { idx = ii; break; } } if (idx < 0) continue; }
    taken.add(idx); dots[idx].big = true; bigs.push(dots[idx]);
  }
  const order = shuffle(bigs.slice(), rnd); let k = 0; const used = { red: 0, yellow: 0, green: 0 };
  for (const [name, c] of [['red', P.before.red], ['yellow', P.before.yellow], ['green', P.before.green]]) for (let i = 0; i < c && k < order.length; i++) { order[k++].bkind = name; used[name]++; }
  for (const d of bigs) { if (!d.bkind) d.bkind = 'blank'; else d.kind = d.bkind; }
  const rest = shuffle(dots.filter(d => !d.kind), rnd); let red = Math.max(0, P.after.red - used.red), yellow = Math.max(0, P.after.yellow - used.yellow);
  if (red + yellow > rest.length) { red = Math.min(red, rest.length); yellow = rest.length - red; }
  rest.forEach((d, i) => { d.kind = i < red ? 'red' : i < red + yellow ? 'yellow' : 'green'; });
  return { dots, bigs, s, r: s * P.size, m }; // r: the well's radius — the same in both states
};
const EASE = p => 1 - Math.pow(1 - p, 3);
const DAB = 0.045; // brush radius for the spreading front, as a share of the stage's shorter side
const BUDGET = { low: 110000, medium: 200000, high: 320000 }; // simulated cells per sheet — the wells are small, so the cells must be too

class Scene {
  constructor({ stage, params, onPhase }) { this.stage = stage; this.params = params; this.onPhase = onPhase || (() => {}); this.seq = 0; this.reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  start() {
    this.onClick = () => this.restart(); this.stage.addEventListener('click', this.onClick);
    this.onMove = e => { const r = this.stage.getBoundingClientRect(); if (r.width && r.height) this.pointer = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }; this.stage.addEventListener('pointermove', this.onMove); // for sweep 'pointer': the front starts where the pointer last was
    this.relayout = debounce(() => this.layout(), 150); this.ro = new ResizeObserver(() => this.relayout()); this.ro.observe(this.stage);
    this.layout();
  }
  colors() {
    const P = this.params, paper = backdrop(this.stage), ink = inkOf(P.drop);
    return { paper,
      wash: [ink, ink, ink].map(c => kmPigment(c, paper, { granulation: P.grain, density: 0.08, staining: 4 }, dyeOf(P.inkModel))),
      dye: MARKS.map(n => kmPigment(markOf(n), paper, { granulation: 0.35, density: 0.3, staining: 5 }, 1, 0.8)), // wet dye pooled in a well dries thicker than a dab on dry paper
      marks: { red: markOf('red'), yellow: markOf('yellow'), green: markOf('green'), blank: ink, outline: 'rgba(57,31,0,0.16)' } };
  }
  layout(force) {
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    if (!W || !H || this.dead) return;
    if (!force && this.size && W === this.size.W && H === this.size.H) return;
    this.size = { W, H }; this.build();
  }
  async build() {
    const seq = ++this.seq; this.teardown();
    const P = this.params, { W, H } = this.size;
    this.marks = this.colors().marks; this.L = lattice(P, W, H); this.phase = 'idle';
    let Wsh = null; try { Wsh = await loadWashes(); } catch (e) { console.warn('[dot-wells] ' + (e && e.message)); }
    if (seq !== this.seq || this.dead) return;
    if (Wsh) {
      const col = this.colors(), scale = this.scale = Math.max(1.25, Math.sqrt(W * H / (BUDGET[P.quality] || BUDGET.high)));
      const sheet = (z, blend) => { const host = document.createElement('div'); host.style.cssText = 'position:absolute;inset:0;z-index:' + z + (blend ? ';mix-blend-mode:multiply' : ''); this.stage.appendChild(host); return host; };
      const make = (host, pigments) => { const wc = Wsh.create(host, { transparent: true, pointer: false, cursorPreview: false, mobile: false, seed: P.seed, size: { width: W, height: H }, scale, gouacheMode: 'auto', paperColor: hexTo01(col.paper), pigments }); wc.maskTint(false); wc.edgeDarkening(true); wc.edgeFade(0); wc.gravityStrength(0); wc.edgeMode('closed'); return wc; };
      try {
        this.washHost = sheet(1, false); this.wash = make(this.washHost, col.wash); this.washEvap = this.wash.evaporation();
        this.dyeHost = sheet(2, true); this.dye = make(this.dyeHost, col.dye); this.dyeEvap = this.dye.evaporation();
      } catch (e) { console.warn('[dot-wells] ' + (e && e.message)); this.dropSims(); }
    }
    if (!this.wash) { // no simulation: plain drawn dots
      const dpr = Math.min(2, window.devicePixelRatio || 1), cv = this.canvas = document.createElement('canvas'); cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:3;pointer-events:none'; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); this.stage.appendChild(cv);
      this.ctx = cv.getContext('2d'); this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.restart();
  }
  open(list) { // leave only these wells open: the sim's own resist (maskPath, inverted) freezes every cell outside the discs, so the shapes come from the paper itself — no canvas mask. Resist off: the whole sheet is open
    const { W, H } = this.size, r = this.L.r; this.openList = list;
    if (!this.wash) return;
    for (const wc of [this.wash, this.dye]) wc.removeMask();
    if (this.params.resist === false) return;
    const n = v => v.toFixed(4), rx = n(r / W), ry = n(r / H);
    const d = list.map(p => 'M' + n((p.cx - r) / W) + ' ' + n(p.cy / H) + 'A' + rx + ' ' + ry + ' 0 1 0 ' + n((p.cx + r) / W) + ' ' + n(p.cy / H) + 'A' + rx + ' ' + ry + ' 0 1 0 ' + n((p.cx - r) / W) + ' ' + n(p.cy / H) + 'Z').join('');
    for (const wc of [this.wash, this.dye]) wc.maskPath(d, { invert: true });
  }
  restart() { // from the top: a clean sheet with the hundred wells open, the drop poured after a beat
    if (this.dead || !this.L) return;
    clearTimeout(this.startT); clearTimeout(this.loopT); cancelAnimationFrame(this.raf); this.raf = null;
    for (const d of this.L.dots) { d.t0 = null; d.painted = false; }
    this.phase = 'idle'; this.onPhase('before');
    if (this.wash) for (const wc of [this.wash, this.dye]) { wc.fadePainting(false); wc.clearPaint(); }
    this.open(this.L.bigs);
    if (this.ctx) this.draw(performance.now());
    this.startT = setTimeout(() => this.beginDrop(), 400);
  }
  geo() { // the sweep's geometry, shared by the wash and the dye: an origin (centre or pointer) and the distance that covers the whole sheet
    const { W, H } = this.size, mode = this.params.sweep, o = mode === 'pointer' ? (this.pointer || { x: 0.5, y: 0.5 }) : { x: 0.5, y: 0.5 }, ox = o.x * W, oy = o.y * H;
    const far = Math.max(Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(ox, H - oy), Math.hypot(W - ox, H - oy)) || 1;
    const radial = !['down', 'up', 'right', 'left', 'scatter'].includes(mode), horizontal = mode === 'right' || mode === 'left';
    return this.sw = { mode, ox, oy, far, radial, len: radial ? far / this.L.m : mode === 'scatter' ? 1 : (horizontal ? W : H) / this.L.m }; // len: the front's travel in shorter-side units
  }
  order() { // each dot's place in the sweep, 0..1: how far the front must have travelled before it comes in
    const { W, H } = this.size, g = this.geo(), m = g.mode;
    for (const d of this.L.dots) d.k = m === 'down' ? d.cy / H : m === 'up' ? 1 - d.cy / H : m === 'right' ? d.cx / W : m === 'left' ? 1 - d.cx / W : m === 'scatter' ? d.j : Math.hypot(d.cx - g.ox, d.cy - g.oy) / g.far;
  }
  brush() { const wc = this.wash; wc.run('always'); wc.evaporation(this.washEvap); wc.penUp(); wc.pigment(0); wc.paintLoad(this.params.strength); wc.waterLoad(1.7); wc.pressure(0.85); }
  wetDye() { const wc = this.dye; wc.run('always'); wc.evaporation(this.dyeEvap * 0.8); wc.penUp(); wc.paintLoad(2.2); wc.waterLoad(1.4); wc.pressure(1); } // wet dye: the well holds it, so it may pool, granulate and dry with a rim
  well(d) { const { W, H } = this.size, r = this.L.r / this.L.m, s = SLOT[d.kind], x = d.cx / W, y = d.cy / H; this.dye.rewet(x, y, r * 1.3); this.dye.paint(x, y, r * 1.1, s, 1); this.dye.paint(x + (Math.random() - 0.5) * r * 0.6 * this.L.m / W, y + (Math.random() - 0.5) * r * 0.6 * this.L.m / H, r * 0.6, s, 0.8); d.painted = true; } // a loaded drop into the well, and a second, off-centre, so no two pool alike
  beginDrop() { // the drop: poured where the sweep starts; frame() carries the front on from there
    const wc = this.wash, now = performance.now();
    this.phase = 'drop'; this.pt0 = now; this.lastT = 0; this.wobble = [Math.random() * 6.28, Math.random() * 6.28]; this.order();
    if (wc) { this.brush(); this.pour(); }
    this.run();
  }
  pour() { // where the drop lands: a pool and a loaded dab at the origin — or, for a front from an edge, along that edge
    const wc = this.wash, { W, H } = this.size, m = this.L.m, g = this.sw;
    if (g.radial) { const x = g.ox / W, y = g.oy / H; wc.rewet(x, y, 0.14); wc.paint(x, y, 0.1, 0, 0.5); for (let i = 0; i < 4; i++) wc.paint(x + (Math.random() - 0.5) * 0.03 * m / W, y + (Math.random() - 0.5) * 0.03 * m / H, 0.05, 0, 0.6); }
    else if (g.mode !== 'scatter') { this.strip(0, 1.6); this.strip(0.004, 1); }
  }
  feed() { const g = this.sw, { W, H } = this.size; if (g.radial) this.wash.paint(g.ox / W + (Math.random() - 0.5) * 0.04, g.oy / H + (Math.random() - 0.5) * 0.04, 0.05, 0, 0.1); } // the drop keeps feeding its source while it travels, so the wells nearest it fill darkest
  stepT() { return DAB * 0.55 / Math.max(DAB, this.sw.len); } // one strip's advance, as a share of the front's whole travel
  strip(t, boost = 1) { // the dabs along the front at t (0 = where the drop lands, 1 = the far side); the load thins steeply along the way, down to a faint tint
    const wc = this.wash, { W, H } = this.size, m = this.L.m, g = this.sw, [p1, p2] = this.wobble, k = (0.05 + 0.9 * Math.pow(1 - t, 1.5)) * boost;
    const dab = (x, y, kk) => { if (x < -0.06 || x > 1.06 || y < -0.06 || y > 1.06) return; wc.rewet(x, y, DAB * 1.2); wc.paint(x, y, DAB * (0.8 + 0.5 * Math.random()), 0, kk * (0.7 + 0.6 * Math.random())); };
    if (g.mode === 'scatter') { const total = 1.3 * W * H / (Math.PI * DAB * DAB * m * m), per = Math.max(1, Math.ceil(total * this.stepT())); for (let i = 0; i < per; i++) { const x = Math.random(), y = Math.random(); wc.rewet(x, y, DAB * 2); dab(x, y, 0.2 + 0.6 * Math.random()); } return; } // blots let go all over the sheet, in no order
    if (g.radial) { const r = t * g.len, n = Math.max(8, Math.ceil(2 * Math.PI * r / (DAB * 0.7))), ph = Math.random() * 6.28;
      for (let i = 0; i < n; i++) { const a = ph + i / n * 6.2832, rr = r * (1 + 0.07 * Math.sin(3 * a + p1) + 0.04 * Math.sin(7 * a + p2)) + (Math.random() - 0.5) * DAB * 0.6; dab(g.ox / W + Math.cos(a) * rr * m / W, g.oy / H + Math.sin(a) * rr * m / H, k); } return; }
    const horizontal = g.mode === 'right' || g.mode === 'left', across = horizontal ? H : W, n = Math.ceil(across / m / (DAB * 0.7)), ph = Math.random(); // a line across the sheet, wobbling along its length
    for (let i = 0; i < n; i++) { const u = (i + ph) / n, w = 0.05 * Math.sin(u * 19 + p1) + 0.03 * Math.sin(u * 41 + p2) + (Math.random() - 0.5) * DAB * 0.6, tt = (g.mode === 'down' || g.mode === 'right') ? t + w * m / (horizontal ? W : H) : 1 - t - w * m / (horizontal ? W : H); horizontal ? dab(tt, u, k) : dab(u, tt, k); }
  }
  run() { if (!this.raf) this.raf = requestAnimationFrame(t => this.frame(t)); }
  frame(now) {
    this.raf = null; if (this.dead) return;
    const P = this.params, L = this.L, ph = this.phase, wash = this.wash, k = this.reduced ? 0 : 1; let busy = true;
    const front = (t0, T) => { const u = Math.min(1, Math.max(0, (now - t0) / Math.max(1, T * k))); return { u, e: 1 - Math.pow(1 - u, 2.4) }; }; // fast at first, slowing as it thins; e: the sweep's share of the sheet
    if (ph === 'drop') {
      const { u, e } = front(this.pt0, P.spread * 1000);
      if (wash) { const step = this.stepT(); while (this.lastT + step <= e) { this.lastT += step; this.strip(this.lastT); if (this.lastT < 0.6) this.feed(); } }
      else for (const d of L.bigs) if (d.t0 == null && d.k <= e) d.t0 = now + d.j * 120;
      if (u >= 1) { if (wash) { wash.run('until-dry'); this.wetDye(); } this.phase = 'marks'; this.pt0 = now + 600 * k; this.order(); for (const d of L.bigs) if (d.t0 == null) d.t0 = now; }
    } else if (ph === 'marks') { // the wash has settled: the assessed wells take dye, along the sweep
      const { u, e } = front(this.pt0, 900);
      if (wash && now >= this.pt0) for (const d of L.bigs) if (!d.painted && d.bkind !== 'blank' && d.k <= e) this.well(d);
      if (u >= 1) { if (wash) this.dye.run('until-dry'); this.phase = 'hold'; this.holdUntil = now + P.hold * 1000 * k; }
    } else if (ph === 'hold') {
      if (now >= this.holdUntil) { this.phase = 'clear'; this.clearAt = now + 650 * k; if (wash) for (const wc of [wash, this.dye]) { wc.run('always'); wc.fadePainting(260); } } // the sheet is wiped: the painting fades off, then the paper is cleared and every well opened
    } else if (ph === 'clear') {
      if (now >= this.clearAt) {
        if (wash) { for (const wc of [wash, this.dye]) { wc.fadePainting(false); wc.clearPaint(); wc.run('until-dry'); } }
        for (const d of L.dots) { d.t0 = null; d.painted = false; }
        this.open(L.dots); if (wash) this.wetDye();
        this.phase = 'fill'; this.pt0 = now + 150 * k; this.order(); this.onPhase('after');
      }
    } else if (ph === 'fill') { // every well filled with dye along the sweep
      const { u, e } = front(this.pt0, Math.max(2200, P.spread * 500));
      if (now >= this.pt0) for (const d of L.dots) { if (d.k > e) continue; if (wash) { if (!d.painted) this.well(d); } else if (d.t0 == null) d.t0 = now + d.j * 160; }
      if (u >= 1) { if (wash) this.dye.run('until-dry'); this.phase = 'done'; if (P.play === 'loop') this.loopT = setTimeout(() => this.restart(), P.period * 1000); }
    } else busy = false;
    if (this.ctx) busy = this.draw(now) || busy;
    if (busy) this.run();
  }
  draw(now) { // fallback without the sim: the hundred (ink for the blanks, their colours for the marks) until the sheet is cleared, then the whole field. Returns true while anything is still growing in
    const ctx = this.ctx, L = this.L, C = this.marks, { W, H } = this.size, k = this.reduced ? 0 : 1, after = this.phase === 'fill' || this.phase === 'done'; if (!ctx || !L) return false;
    ctx.clearRect(0, 0, W, H); let busy = false;
    if (this.phase !== 'clear') for (const d of L.dots) {
      if (d.t0 == null || (!after && !d.big)) continue;
      const p = now < d.t0 ? -1 : k ? Math.min(1, (now - d.t0) / 420) : 1; if (p < 0) { busy = true; continue; } if (p < 1) busy = true;
      const kind = after ? d.kind : d.bkind;
      ctx.globalAlpha = p * (kind === 'blank' ? 0.45 : 1); ctx.beginPath(); ctx.arc(d.cx, d.cy, L.r * (0.55 + 0.45 * EASE(p)), 0, 6.2832); ctx.fillStyle = C[kind]; ctx.fill();
    }
    ctx.globalAlpha = 1; return busy;
  }
  setParams(p) {
    const prev = this.params; this.params = p;
    const key = o => JSON.stringify([o.before, o.after, o.seed, o.quality, o.size]);
    if (key(p) !== key(prev)) { this.layout(true); return; }
    if (p.drop !== prev.drop || p.inkModel !== prev.inkModel || p.grain !== prev.grain) this.recolor();
    if (p.resist !== prev.resist && this.openList) this.open(this.openList);
    if (p.play !== prev.play || p.period !== prev.period) { clearTimeout(this.loopT); if (p.play === 'loop' && this.phase === 'done') this.loopT = setTimeout(() => this.restart(), p.period * 1000); }
  }
  recolor() { const c = this.colors(); this.marks = c.marks; if (this.wash) { this.wash.paperColor(c.paper); this.wash.palette(c.wash); this.dye.paperColor(c.paper); this.dye.palette(c.dye); } if (this.ctx && !this.raf) this.draw(performance.now()); }
  dropSims() { for (const wc of [this.wash, this.dye]) { try { if (wc) wc.destroy(); } catch (e) {} } this.wash = this.dye = null; for (const h of [this.washHost, this.dyeHost]) if (h) h.remove(); this.washHost = this.dyeHost = null; }
  teardown() {
    clearTimeout(this.startT); clearTimeout(this.loopT); cancelAnimationFrame(this.raf); this.raf = null; this.phase = 'idle';
    this.dropSims(); if (this.canvas) this.canvas.remove(); this.canvas = null; this.ctx = null;
  }
  destroy() { this.dead = true; this.seq++; this.stage.removeEventListener('click', this.onClick); this.stage.removeEventListener('pointermove', this.onMove); if (this.relayout) this.relayout.cancel(); if (this.ro) this.ro.disconnect(); this.teardown(); }
}
window.DotWellsFX = { Scene };
})();
