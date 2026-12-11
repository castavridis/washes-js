/* Blueprint FX · effect #2 "wash" → window.BlueprintFX.Wash
   A watercolor bloom from the diamond, simulated by Washes.js (Curtis et al. 1997 fluid + pigment + paper model,
   Kubelka–Munk compositing; engine/dist/washes.standalone.js, this repo). Falls back to a CSS blot when the sim can't load. */
(() => {
const BASE = (document.currentScript && document.currentScript.src) ? document.currentScript.src.replace(/[^/]*$/, '') : './';
const WASHES_SRC = BASE + '../../../engine/dist/washes.standalone.js';
const LABEL = { washes: 'Washes.js watercolor sim', 'css-blot': 'CSS blot, no simulation' };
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
const measure = (grid, anchor) => { const g = grid.getBoundingClientRect(), a = anchor.getBoundingClientRect(); return { cx: a.left + a.width / 2 - g.left, cy: a.top + a.height / 2 - g.top }; };
const toHex = (() => { let ctx; return css => {
  if (!css) return null;
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#010203'; ctx.fillStyle = css; if (ctx.fillStyle === '#010203') return null;
  ctx.clearRect(0, 0, 1, 1); ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}; })();
const cssVar = name => { let v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (/^#[0-9a-f]{8}$/i.test(v)) v = v.slice(0, 7); return toHex(v); }; // 8-digit hex tokens (the site's 25 % status tints) read as their opaque ink
// the paint box: the site's three official pigments — the Header's paint swatches: quinacridone rose (#a50e53, a constant in Header.tsx upstream, no CSS token), hansa yellow and cerulean blue (the washes tokens)
const PIGMENT = { rose: '#a50e53', hansa: '--color-washes-hansa-yellow', cerulean: '--color-washes-cerulean-blue' };
const inkOf = n => { const v = PIGMENT[n] || PIGMENT.rose; return (v[0] === '#' ? v : cssVar(v)) || '#a50e53'; };
const paperOf = () => cssVar('--color-white') || '#ffffff'; // the lanes are white cards on the paper
const hexTo01 = hex => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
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
const withAlpha = (hex, a) => { const c = hexTo01(hex); return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; };
const detect = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'css-blot' : 'washes';
const hostSize = P => Math.ceil(2 * (P.radius + 40));
const OTHER_INKS = ['hansa', 'cerulean', 'rose'];
const DIM = 0.28; // matches the phase-focus dimming of the cards
const isDimmed = el => !!(el && el.closest && el.closest('[data-fx-dim="true"]'));
const inkName = host => (host.params.pigment === 'by-flag' ? (host.flag || 'rose') : host.params.pigment);
const uniq = (n, i, a) => a.indexOf(n) === i;
// Targets: the diamond, or the flagged cards (chip data-fx-flag → the blueprint's flag colour)
const FLAG_OF = { rose: 'rose', yellow: 'hansa', blue: 'cerulean' }, MODE_FLAG = { pain: 'rose', moment: 'hansa', opportunity: 'cerulean' };
const findTargets = (grid, anchor, mode) => {
  const g = grid.getBoundingClientRect(), out = [];
  const push = (el, hitEl, flag, kind) => { const r = el.getBoundingClientRect(); out.push({ el, hitEl, flag, kind, cx: r.left + r.width / 2 - g.left, cy: r.top + r.height / 2 - g.top }); };
  if (!mode || mode === 'diamond' || mode === 'all') push(anchor, anchor.closest('div') || anchor, 'rose', 'diamond');
  if (mode && mode !== 'diamond') grid.querySelectorAll('[data-fx-flag]').forEach(chip => { const flag = FLAG_OF[chip.getAttribute('data-fx-flag')] || 'rose'; if (mode !== 'flags' && mode !== 'all' && flag !== MODE_FLAG[mode]) return; push(chip, chip.parentElement, flag, 'flag'); }); // centred on the flag chip; the whole card is the hover/click target
  out.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  return out;
};
const unitHost = (ctrl, t) => ({ layer: ctrl.layer, grid: ctrl.grid, geo: { cx: t.cx, cy: t.cy }, flag: t.flag, kind: t.kind, el: t.el, card: t.hitEl, get params() { return ctrl.paramsFor(t.kind); } });
// gravity heading for a unit: flag chips are one line tall, so their ink always runs ALONG the chip (0° right / 180° left),
// never down out of it; the diamond keeps the full angle. mouseAngle = live pointer heading, else the configured angle (flags: right)
const gravityFor = (host, mouseAngle) => { const P = host.params, m = P.gravityMode; if (m === 'radial') return 'radial'; const a = m === 'mouse' ? (mouseAngle ?? (host.kind === 'flag' ? 0 : P.gravityAngle)) : P.gravityAngle; return host.kind === 'flag' ? (Math.cos(a * Math.PI / 180) < 0 ? 180 : 0) : a; };
const recreateKey = P => JSON.stringify([P.renderer, P.quality, P.target, P.radius, P.diamond && P.diamond.own, P.diamond && P.diamond.radius]);
const easeOut = p => 1 - Math.pow(1 - p, 2.2);
// clip-path that confines a host canvas to its target element (flag chip) or card, in host pixels
const clipFor = (host, size) => {
  const P = host.params, pill = P.clip === 'flag' && host.kind === 'flag'; // 'flag' on the diamond means its card — the glyph is too small to hold a wash
  const target = pill ? host.el : (P.clip === 'flag' || P.clip === 'card') ? host.card : null;
  if (!target) return 'circle(50%)';
  const g = host.grid.getBoundingClientRect(), r = target.getBoundingClientRect(), b = pill ? 3 : 1;
  const left = (r.left - g.left) - (host.geo.cx - size / 2) - b, top = (r.top - g.top) - (host.geo.cy - size / 2) - b;
  const m = v => Math.max(0, v).toFixed(1) + 'px';
  return 'inset(' + m(top) + ' ' + m(size - left - r.width - 2 * b) + ' ' + m(size - top - r.height - 2 * b) + ' ' + m(left) + ' round ' + (pill ? 999 : 6) + 'px)';
};

class WashesBloom {
  constructor(host) { this.host = host; }
  async mount() {
    const W = await loadWashes();
    const { layer, params } = this.host, size = this.size = hostSize(params);
    const el = document.createElement('div'); el.setAttribute('data-fx-layer', '1');
    el.style.cssText = 'position:absolute;pointer-events:none;overflow:hidden;clip-path:circle(50%);transition:opacity .35s';
    el.style.width = el.style.height = size + 'px';
    layer.appendChild(el); this.el = el; this.layout();
    const c = this.colors();
    const wc = this.wc = W.create(el, {
      transparent: true, pointer: false, cursorPreview: false, mobile: false, seed: 7,
      size: { width: size, height: size }, scale: params.quality === 'high' ? 1.25 : params.quality === 'low' ? 2.5 : 1.75,
      gouacheMode: 'auto', paperColor: hexTo01(c.paper), pigments: c.pigments
    });
    this.baseEvap = wc.evaporation();
    this.apply(); wc.run('always');
    this.unsubDry = wc.on('dry', () => this.afterDry()); // fade only once the wash has dried
  }
  afterDry() { const P = this.host.params; if (P.fade > 0 && this.wc) this.wc.fadePainting(P.fade * 1000); }
  colors() {
    const P = this.host.params, name = inkName(this.host), ink = inkOf(name), paper = paperOf();
    const others = OTHER_INKS.filter(n => n !== name).slice(0, 2).map(n => inkOf(n) || ink);
    return { ink, paper, pigments: [ink, ...others].map(color => kmPigment(color, paper, { granulation: P.granulation }, dyeOf(P.inkModel))) };
  }
  apply() { // live parameters
    const wc = this.wc, P = this.host.params;
    wc.evaporation(this.baseEvap * P.dry);
    wc.edgeDarkening(!!P.edgeDarkening);
    wc.gravityDirection(gravityFor(this.host, this.mouseAngle)); wc.gravityStrength(P.gravity); wc.edgeMode(P.gravity > 0 ? 'closed-gravity' : 'closed'); // closed: no pigment drains off the host
    wc.edgeFade(6);
    this.el.style.opacity = P.opacity * (this.dimmed ? DIM : 1); this.el.style.mixBlendMode = P.blend === 'normal' ? '' : P.blend;
    this.el.style.clipPath = clipFor(this.host, this.size);
  }
  setDim(d) { if (d !== this.dimmed) { this.dimmed = d; this.apply(); } }
  inkN() { const P = this.host.params, nR = P.radius / this.size; return Math.max(0.015, Math.min(nR * 0.8, (P.ink || 24) / this.size)); }
  wet() { const P = this.host.params; this.wc.fadePainting(false); clearTimeout(this.holdT); this.holdT = setTimeout(() => this.afterDry(), Math.max(2000, P.period * 600)); }
  beginSwipe(path) { // highlighter: a continuous stroke laid across the target over the swipe duration
    const wc = this.wc, ink = this.inkN();
    this.wet(); wc.penUp(); wc.pigment(0); wc.paintLoad(1.6); wc.waterLoad(0.9); wc.pressure(1);
    wc.rewet((path.x0 + path.x1) / 2, (path.y0 + path.y1) / 2, Math.min(Math.hypot(path.x1 - path.x0, path.y1 - path.y0) / 2 + ink, this.host.params.radius / this.size * 0.8));
    this.strokeOpts = { pigment: 0, strength: 1, nradius: ink * 0.7, spacing: ink * 0.25 };
    wc.stroke(path.x0, path.y0, this.strokeOpts);
  }
  strokeTo(nx, ny) { this.wc.stroke(nx, ny, this.strokeOpts); }
  endSwipe(nx, ny) { const P = this.host.params; this.wc.penUp(); if (P.force > 0) this.wc.splash([{ x: nx, y: ny, radius: this.inkN() * 2, velocity: P.force }], P.style); }
  recolor() { const c = this.colors(); this.wc.paperColor(c.paper); this.wc.palette(c.pigments); }
  setAngle(deg) { if (this.mouseAngle != null && Math.abs(deg - this.mouseAngle) < 1) return; this.mouseAngle = deg; if (this.host.params.gravityMode === 'mouse') this.wc.gravityDirection(gravityFor(this.host, deg)); }
  bloom(at) { // wet-on-wet: soak the bloom area, drop a dense disc of pigment, then (optionally) a gentle push
    // radius = the surface the wash may spread over (host size); ink = the blot actually dispensed
    const wc = this.wc, P = this.host.params, nR = P.radius / this.size, ink = Math.max(0.015, Math.min(nR * 0.8, (P.ink || 24) / this.size));
    const ox = at ? at.nx : 0.5, oy = at ? at.ny : 0.5; // drop origin (host-normalised); default = centre
    wc.fadePainting(false); clearTimeout(this.holdT); this.holdT = setTimeout(() => this.afterDry(), Math.max(2000, P.period * 600));
    wc.rewet(ox, oy, Math.min(nR * 0.8, ink * 3)); // soak a little beyond the blot, never out to the canvas edge
    wc.pigment(0); wc.paintLoad(1.6); wc.waterLoad(0.9); wc.pressure(1);
    if (P.dots === 'one') wc.paint(ox, oy, ink, 0, 1); // a single loaded drop
    else if (P.dots === 'matrix') {
      wc.paint(ox, oy, ink * 0.4, 0, 1);
      for (let ring = 1; ring <= 3; ring++) { const n = ring * 6, rr = ink * 0.3 * ring; for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + ring; wc.paint(ox + Math.cos(a) * rr, oy + Math.sin(a) * rr, ink * 0.3, 0, 1); } }
    } else {
      wc.paint(ox, oy, ink * 0.6, 0, 1);
      for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + 1; wc.paint(ox + Math.cos(a) * ink * 0.5, oy + Math.sin(a) * ink * 0.5, ink * 0.45, 0, 1); }
    }
    if (P.force > 0) wc.splash([{ x: ox, y: oy, radius: Math.min(nR, ink * 3), velocity: P.force }], P.style);
  }
  clear() { this.wc.clearPaint(); }
  layout() { const { geo } = this.host, h = this.size / 2; this.el.style.left = (geo.cx - h) + 'px'; this.el.style.top = (geo.cy - h) + 'px'; this.el.style.clipPath = clipFor(this.host, this.size); }
  info() { try { return this.wc.diagnose().renderer === 'gpu' ? 'WebGL2 render' : 'CPU render'; } catch (e) { return ''; } }
  unmount() { clearTimeout(this.holdT); try { if (this.unsubDry) this.unsubDry(); } catch (e) {} try { if (this.wc) this.wc.destroy(); } catch (e) {} if (this.el) this.el.remove(); }
}

class CssBlot {
  constructor(host) { this.host = host; }
  mount() {
    const size = this.size = hostSize(this.host.params);
    const el = document.createElement('div'); el.setAttribute('data-fx-layer', '1');
    el.style.cssText = 'position:absolute;pointer-events:none;transition:opacity .35s'; el.style.width = el.style.height = size + 'px';
    this.host.layer.appendChild(el); this.el = el; this.layout(); this.apply();
  }
  apply() { const P = this.host.params; this.el.style.opacity = P.opacity * (this.dimmed ? DIM : 1); this.el.style.mixBlendMode = P.blend === 'normal' ? '' : P.blend; this.el.style.clipPath = clipFor(this.host, this.size); }
  setDim(d) { if (d !== this.dimmed) { this.dimmed = d; this.apply(); } }
  recolor() {}
  beginSwipe(path, dur) { // a pill of ink growing from the start side to the end side
    const P = this.host.params, ink = inkOf(inkName(this.host)), s = this.size, th = Math.min(P.radius, P.ink || 24) * 1.6;
    const x0 = path.x0 * s, x1 = path.x1 * s, y = path.y0 * s, len = Math.abs(x1 - x0) + th;
    const bar = document.createElement('div');
    bar.style.cssText = `position:absolute;left:${Math.min(x0, x1) - th / 2}px;top:${y - th / 2}px;width:${len}px;height:${th}px;border-radius:${th}px;background:${ink};filter:blur(${Math.max(1, th * .08)}px);transform-origin:${x1 > x0 ? 'left' : 'right'} center`;
    this.el.appendChild(bar);
    const hold = P.fade > 0 ? P.fade * 2000 : 5000 / P.dry;
    const anim = bar.animate([{ transform: 'scaleX(0.02)', opacity: .95 }, { transform: 'scaleX(1)', opacity: .9, offset: Math.min(.6, dur / (dur + hold)) }, { transform: 'scaleX(1)', opacity: 0 }], { duration: dur + hold, easing: 'ease-out', fill: 'forwards' });
    anim.onfinish = () => bar.remove();
  }
  strokeTo() {} endSwipe() {}
  setAngle(deg) { this.mouseAngle = deg; }
  bloom(at) {
    const P = this.host.params, ink = inkOf(inkName(this.host)), d = Math.min(P.radius, P.ink || 24) * 2.4, ox = at ? at.nx : 0.5, oy = at ? at.ny : 0.5;
    const r = () => 40 + Math.random() * 20, a = r(), b = r(), c = r(), e = r();
    const blot = document.createElement('div');
    blot.style.cssText = `position:absolute;left:${ox * 100}%;top:${oy * 100}%;width:${d}px;height:${d}px;margin:${-d / 2}px 0 0 ${-d / 2}px;border-radius:${a}% ${100 - a}% ${c}% ${100 - c}% / ${b}% ${e}% ${100 - e}% ${100 - b}%;background:radial-gradient(circle at 50% 50%,${ink} 0%,${withAlpha(ink, .8)} 45%,${withAlpha(ink, 0)} 75%);box-shadow:inset 0 0 ${P.radius * 0.3}px ${ink};filter:blur(${Math.max(1, P.radius * 0.04)}px)`;
    this.el.appendChild(blot);
    const grow = 900 / P.dry, hold = P.fade > 0 ? P.fade * 2000 : 4000 / P.dry;
    const gdir = gravityFor(this.host, this.mouseAngle), drift = gdir === 'radial' ? 0 : P.gravity * 600, ang = (gdir === 'radial' ? 0 : gdir) * Math.PI / 180, tx = Math.cos(ang) * drift, ty = Math.sin(ang) * drift;
    const anim = blot.animate([
      { transform: 'translate(0,0) scale(.15) rotate(0deg)', opacity: 0 },
      { transform: `translate(${tx * .3}px,${ty * .3}px) scale(.75) rotate(4deg)`, opacity: .95, offset: Math.min(.5, grow / (grow + hold) * .6) },
      { transform: `translate(${tx * .6}px,${ty * .6}px) scale(1) rotate(9deg)`, opacity: .85, offset: Math.min(.7, grow / (grow + hold)) },
      { transform: `translate(${tx}px,${ty}px) scale(1.04) rotate(12deg)`, opacity: 0 }
    ], { duration: grow + hold, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' });
    anim.onfinish = () => blot.remove();
  }
  clear() { this.el.replaceChildren(); }
  layout() { const { geo } = this.host, h = this.size / 2; this.el.style.left = (geo.cx - h) + 'px'; this.el.style.top = (geo.cy - h) + 'px'; this.el.style.clipPath = clipFor(this.host, this.size); }
  info() { return ''; }
  unmount() { if (this.el) this.el.remove(); }
}

class Wash {
  constructor(o) {
    this.grid = o.grid; this.anchor = o.anchor; this.layer = o.layer; this.params = o.params; this.onStatus = o.onStatus || (() => {});
    this.units = []; this.queue = []; this.swipes = []; this.mountSeq = 0; this.status = ''; this.nextBloom = null; this.hoverU = null;
    this.refreshSoon = debounce(() => this.refresh(), 120);
    this.recreateSoon = debounce(() => this.useRenderer(this.params.renderer), 250);
    this.onResize = debounce(() => this.refresh(), 250);
  }
  start() {
    this.onOver = e => { if (this.params.trigger !== 'hover') return; const u = this.hit(e.target); if (u && u !== this.hoverU) { this.hoverU = u; this.fire(u); } else if (!u) this.hoverU = null; };
    this.onLeave = () => { this.hoverU = null; };
    this.onClick = e => { if (this.params.trigger !== 'click') return; const u = this.hit(e.target); if (u) this.fire(u); };
    this.grid.addEventListener('mouseover', this.onOver); this.grid.addEventListener('mouseleave', this.onLeave); this.grid.addEventListener('click', this.onClick);
    window.addEventListener('resize', this.onResize);
    this.onMove = e => { this.mouse = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointermove', this.onMove, { passive: true });
    this.tick = ts => { this.frame(ts); this.raf = requestAnimationFrame(this.tick); };
    this.raf = requestAnimationFrame(this.tick);
    this.useRenderer(this.params.renderer);
    setTimeout(() => { if (!this.dead) this.refresh(); }, 1500);
  }
  hit(el) { if (!el || !el.nodeType) return null; return this.units.find(u => u.hitEl === el || u.hitEl.contains(el)) || null; }
  paramsFor(kind) { const P = this.params, d = P.diamond; return kind === 'diamond' && d && d.own ? Object.assign({}, P, d) : P; }
  dropPoint(u) { // mouse gravity: start on the far side of the element (along cursor → centre) so the ink runs across it toward the cursor
    const P = this.paramsFor(u.kind);
    if (!u.renderer.size) return null;
    if (u.kind === 'flag') { if (P.gravityMode === 'radial') return null; const p = this.swipePath(u); return { nx: p.x0, ny: p.y0 }; } // chips: land at the far end so the ink runs along the pill, never out of it
    if (P.gravityMode !== 'mouse' || !this.mouse) return null;
    const r = u.el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let dx = cx - this.mouse.x, dy = cy - this.mouse.y; const len = Math.hypot(dx, dy); if (len < 1) return null; dx /= len; dy /= len;
    const inset = Math.min(P.ink || 24, r.width / 2, r.height / 2) * 0.5;
    const tx = Math.abs(dx) > 1e-6 ? (r.width / 2 - inset) / Math.abs(dx) : Infinity, ty = Math.abs(dy) > 1e-6 ? (r.height / 2 - inset) / Math.abs(dy) : Infinity;
    const t = Math.max(0, Math.min(tx, ty)), s = u.renderer.size;
    return { nx: 0.5 + dx * t / s, ny: 0.5 + dy * t / s };
  }
  teardown() { this.units.forEach(u => u.renderer.unmount()); this.units = []; this.queue = []; this.swipes = []; this.nextBloom = null; }
  travelDir(u) { // which way the ink should run across the target: toward the cursor, along gravity, else left → right
    const P = this.paramsFor(u.kind);
    if (P.gravityMode === 'mouse' && this.mouse) { const r = u.el.getBoundingClientRect(); return this.mouse.x < r.left + r.width / 2 ? -1 : 1; }
    if (P.gravityMode === 'directional') return Math.cos(P.gravityAngle * Math.PI / 180) < 0 ? -1 : 1;
    return 1;
  }
  swipePath(u) { // horizontal centre-line of the target, from the far side to the near side
    const r = u.el.getBoundingClientRect(), s = u.renderer.size || 1, d = this.travelDir(u);
    const half = Math.max(2, r.width / 2 - Math.min(this.paramsFor(u.kind).ink || 24, r.width / 2) * 0.3) / s;
    return { x0: 0.5 - d * half, y0: 0.5, x1: 0.5 + d * half, y1: 0.5 };
  }
  fire(u) {
    const P = this.paramsFor(u.kind);
    if (P.swipe === 'stroke' && u.renderer.beginSwipe) { const path = this.swipePath(u); this.swipes = this.swipes.filter(s => s.u !== u); u.renderer.beginSwipe(path, P.swipeMs); this.swipes.push({ u, path, start: performance.now(), dur: P.swipeMs }); }
    else u.renderer.bloom(this.dropPoint(u));
  }
  async useRenderer(pref) {
    const seq = ++this.mountSeq, first = pref === 'auto' ? detect() : pref;
    this.teardown();
    this.setStatus('Renderer: ' + LABEL[first] + '…');
    const targets = findTargets(this.grid, this.anchor, this.params.target), units = [];
    let name = first;
    for (const t of targets) {
      const host = unitHost(this, t); let R = null;
      for (const n of [name, 'css-blot'].filter(uniq)) { // once the sim fails, the remaining units stay on blots
        const cand = n === 'washes' ? new WashesBloom(host) : new CssBlot(host);
        try { await cand.mount(); } catch (e) { console.warn('[wash] ' + n + ' unavailable: ' + (e && e.message)); cand.unmount(); continue; }
        R = cand; name = n; break;
      }
      if (seq !== this.mountSeq || this.dead) { if (R) R.unmount(); units.forEach(u => u.renderer.unmount()); return; }
      if (R) { R.setDim(isDimmed(t.el)); units.push({ el: t.el, hitEl: t.hitEl, flag: t.flag, kind: t.kind, host, renderer: R }); }
    }
    this.units = units;
    const info = units.length ? units[0].renderer.info() : '';
    this.setStatus('Renderer: ' + LABEL[name] + (units.length !== 1 ? ' × ' + units.length : '') + (info ? ' · ' + info : '') + (name !== first ? ' (' + LABEL[first] + ' unavailable)' : '') + (pref === 'auto' ? ' · auto' : ''));
    if (this.params.trigger === 'loop') this.round(performance.now());
  }
  setStatus(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }
  round(ts) { this.units.forEach(u => { if (!(this.paramsFor(u.kind).fade > 0)) u.renderer.clear(); }); this.queue = this.units.map((u, i) => ({ at: ts + i * 150, u })); }
  frame(ts) {
    if (this.mouse && this.units.length) { // mouse gravity points from each blot toward the pointer (0° = right, 90° = down)
      const g = this.grid.getBoundingClientRect();
      for (const u of this.units) { const P = this.paramsFor(u.kind); if (P.gravityMode !== 'mouse' || !u.renderer.setAngle) continue; const dx = this.mouse.x - (g.left + u.host.geo.cx), dy = this.mouse.y - (g.top + u.host.geo.cy); u.renderer.setAngle((P.swipe === 'stroke' || u.kind === 'flag') ? (dx < 0 ? 180 : 0) : Math.atan2(dy, dx) * 180 / Math.PI); } // highlighter mode and flag chips lock gravity horizontal
    }
    while (this.queue.length && this.queue[0].at <= ts) this.fire(this.queue.shift().u);
    if (this.swipes.length) this.swipes = this.swipes.filter(s => { // advance the highlighter strokes
      const p = Math.min(1, (ts - s.start) / Math.max(1, s.dur)), e = easeOut(p), nx = s.path.x0 + (s.path.x1 - s.path.x0) * e, ny = s.path.y0 + (s.path.y1 - s.path.y0) * e;
      if (p < 1) { s.u.renderer.strokeTo(nx, ny); return true; }
      s.u.renderer.strokeTo(nx, ny); s.u.renderer.endSwipe(nx, ny); return false;
    });
    if (this.params.trigger !== 'loop' || !this.units.length) return;
    if (this.nextBloom == null) { this.nextBloom = ts + this.params.period * 1000; return; }
    if (ts >= this.nextBloom) { this.round(ts); this.nextBloom = ts + this.params.period * 1000; }
  }
  setParams(p) {
    const prev = this.params; this.params = p;
    if (recreateKey(p) !== recreateKey(prev)) { this.recreateSoon(); return; }
    if (!this.units.length) return;
    for (const u of this.units) { u.renderer.recolor(); u.renderer.apply(); }
    if (p.trigger !== prev.trigger || p.period !== prev.period) { this.queue = []; this.nextBloom = null; if (p.trigger === 'loop' && p.trigger !== prev.trigger) this.round(performance.now()); }
  }
  refresh() {
    if (this.dead || !this.units.length) return;
    const targets = findTargets(this.grid, this.anchor, this.params.target);
    this.units.forEach((u, i) => { const t = targets.find(x => x.el === u.el) || targets[i]; if (t) u.host.geo = { cx: t.cx, cy: t.cy }; u.renderer.layout(); u.renderer.recolor(); u.renderer.setDim(isDimmed(u.el)); });
  }
  destroy() {
    this.dead = true; this.mountSeq++; cancelAnimationFrame(this.raf);
    this.refreshSoon.cancel(); this.recreateSoon.cancel(); this.onResize.cancel(); window.removeEventListener('resize', this.onResize); window.removeEventListener('pointermove', this.onMove);
    this.grid.removeEventListener('mouseover', this.onOver); this.grid.removeEventListener('mouseleave', this.onLeave); this.grid.removeEventListener('click', this.onClick);
    this.teardown();
  }
}
window.BlueprintFX = Object.assign(window.BlueprintFX || {}, { Wash });
})();
