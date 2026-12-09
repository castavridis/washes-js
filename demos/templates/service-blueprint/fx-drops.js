/* Blueprint FX · effect #3 "drops" → window.BlueprintFX.Drops
   Paint drops land on the blueprint's interest areas (flagged cards: pain → quinacridone rose, moment of truth →
   hansa yellow, opportunity → cerulean blue — the stock Washes.js pigments, which are also the site's three official colours) and bleed; a glow post-process makes
   the pigment luminous. Glow modes: WebGL bloom shader, blurred canvas overlays, CSS drop-shadow. Falls back to
   CSS blots when the sim can't load. Optional GPU sim (engine/src/washes-gpu-sim.js) keeps the full-board sim cheap. */
(() => {
const BASE = (document.currentScript && document.currentScript.src) ? document.currentScript.src.replace(/[^/]*$/, '') : './';
const WASHES_SRC = BASE + '../../../engine/dist/washes.standalone.js', GPU_SIM_SRC = BASE + '../../../engine/src/washes-gpu-sim.js';
const LABEL = { washes: 'Washes.js drops', 'css-blot': 'CSS blots, no simulation' };
const GLOW_LABEL = { shader: 'WebGL bloom', overlay: 'blurred overlays', 'css-shadow': 'CSS drop-shadow', none: 'no glow' };
const PIG_TOKEN = { rose: '#a50e53', yellow: '--color-washes-hansa-yellow', blue: '--color-washes-cerulean-blue' }; // the CSS-blot fallback's inks: the site's three official pigments (the Header's paint swatches — rose is a constant upstream, no CSS token)
const inkOf = k => { const v = PIG_TOKEN[k] || PIG_TOKEN.rose; return (v[0] === '#' ? v : cssVar(v)) || '#a50e53'; };
let lib = null, gpuLib = null;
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
const loadGpuSim = () => gpuLib || (gpuLib = import(GPU_SIM_SRC).then(m => (m && m.initGpuSim) || (window.WashesGpuSim && window.WashesGpuSim.initGpuSim) || Promise.reject(new Error('initGpuSim missing'))).catch(e => { gpuLib = null; throw e; }));
const debounce = (fn, ms) => { let id; const d = (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(id); return d; };
const toHex = (() => { let ctx; return css => {
  if (!css) return null;
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#010203'; ctx.fillStyle = css; if (ctx.fillStyle === '#010203') return null;
  ctx.clearRect(0, 0, 1, 1); ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}; })();
const cssVar = name => { let v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); if (/^#[0-9a-f]{8}$/i.test(v)) v = v.slice(0, 7); return toHex(v); }; // 8-digit hex tokens (the site's 25 % status tints) read as their opaque ink
const hexTo01 = hex => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
const withAlpha = (hex, a) => { const c = hexTo01(hex); return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; };
const hasWebGL = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('experimental-webgl')); } catch (e) { return false; } };
const reduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const uniq = (n, i, a) => a.indexOf(n) === i;
const blend = v => (v === 'normal' ? '' : v);

// Interest areas: flagged cards (data-fx-flag = pigment name on the chip) or the diamond itself
const findTargets = (grid, anchor, mode) => {
  const g = grid.getBoundingClientRect(), out = [];
  const push = (el, pigment) => { const r = el.getBoundingClientRect(); out.push({ el, pigment, cx: r.left + r.width / 2 - g.left, cy: r.top + r.height / 2 - g.top }); };
  if (mode === 'diamond') push(anchor, 'rose');
  else grid.querySelectorAll('[data-fx-flag]').forEach(chip => { const pig = chip.getAttribute('data-fx-flag'); if (mode === 'pain' && pig !== 'rose') return; push(chip.parentElement, pig); });
  out.sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  return out;
};

// ── glow post-processes (owner = WashesDrops) ──────────────────────────────────────────────
class ShaderGlow {
  constructor(o) { this.o = o; }
  mount() {
    const c = this.canvas = document.createElement('canvas'); c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
    this.o.el.appendChild(c);
    const gl = this.gl = c.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false }) || c.getContext('experimental-webgl');
    if (!gl) throw new Error('WebGL unavailable');
    const VS = 'attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}';
    const FS = `precision mediump float;varying vec2 v;uniform sampler2D u_tex;uniform vec2 u_texel;uniform float u_radius,u_strength,u_sat;uniform vec2 u_offs[24];
void main(){vec4 acc=texture2D(u_tex,v)*1.2;float ws=1.2;
for(int i=0;i<24;i++){float w=i<8?1.0:0.6;acc+=texture2D(u_tex,v+u_offs[i]*u_radius*u_texel)*w;ws+=w;}
acc/=ws;float a=clamp(acc.a*u_strength*1.5,0.,1.);vec3 c=acc.a>0.001?acc.rgb/acc.a:vec3(0.);
float l=dot(c,vec3(.299,.587,.114));c=clamp(mix(vec3(l),c,u_sat)*1.2+0.04,0.,1.);gl_FragColor=vec4(c*a,a);}`;
    const prog = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]].forEach(([t, s]) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh)); gl.attachShader(prog, sh); });
    gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {}; ['u_tex', 'u_texel', 'u_radius', 'u_strength', 'u_sat', 'u_offs'].forEach(n => { this.u[n] = gl.getUniformLocation(prog, n); });
    const offs = []; for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; offs.push(Math.cos(a) * .5, Math.sin(a) * .5); } for (let i = 0; i < 16; i++) { const a = (i + .5) / 16 * Math.PI * 2; offs.push(Math.cos(a), Math.sin(a)); }
    gl.uniform2fv(this.u.u_offs, new Float32Array(offs)); gl.uniform1i(this.u.u_tex, 0);
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.mid = document.createElement('canvas'); this.mctx = this.mid.getContext('2d');
    this.resize(); this.apply();
  }
  resize() { const w = Math.max(1, Math.ceil(this.o.w / 2)), h = Math.max(1, Math.ceil(this.o.h / 2)); this.mid.width = this.canvas.width = w; this.mid.height = this.canvas.height = h; this.gl.viewport(0, 0, w, h); }
  apply() { const P = this.o.host.params; this.canvas.style.mixBlendMode = blend(P.glowBlend); this.canvas.style.display = P.glowStrength > 0 ? '' : 'none'; }
  update() {
    const P = this.o.host.params, src = this.o.wc.canvas; if (P.glowStrength <= 0 || !src || !src.width) return;
    this.mctx.clearRect(0, 0, this.mid.width, this.mid.height); this.mctx.drawImage(src, 0, 0, this.mid.width, this.mid.height);
    const gl = this.gl, u = this.u; gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.mid);
    gl.uniform2f(u.u_texel, 1 / this.mid.width, 1 / this.mid.height); gl.uniform1f(u.u_radius, P.glowRadius / 2); gl.uniform1f(u.u_strength, P.glowStrength); gl.uniform1f(u.u_sat, 1.6);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  destroy() { if (this.canvas) this.canvas.remove(); try { const x = this.gl && this.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } catch (e) {} }
}
class OverlayGlow {
  constructor(o) { this.o = o; }
  mount() {
    if (!(window.CSS && CSS.supports && CSS.supports('filter', 'blur(1px)'))) throw new Error('CSS filter unsupported');
    this.layers = [0, 1].map(() => { const c = document.createElement('canvas'); c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none'; this.o.el.appendChild(c); return { c, ctx: c.getContext('2d') }; });
    this.resize(); this.apply();
  }
  resize() { const w = Math.max(1, Math.ceil(this.o.w / 2)), h = Math.max(1, Math.ceil(this.o.h / 2)); this.layers.forEach(l => { l.c.width = w; l.c.height = h; }); }
  apply() { const P = this.o.host.params; this.layers.forEach((l, i) => { l.c.style.filter = `blur(${P.glowRadius * (i ? 1 : .45)}px) saturate(1.7) brightness(1.25)`; l.c.style.opacity = Math.min(1, P.glowStrength * (i ? .8 : .9)); l.c.style.mixBlendMode = blend(P.glowBlend); l.c.style.display = P.glowStrength > 0 ? '' : 'none'; }); }
  update() { const src = this.o.wc.canvas; if (this.o.host.params.glowStrength <= 0 || !src || !src.width) return; this.layers.forEach(l => { l.ctx.clearRect(0, 0, l.c.width, l.c.height); l.ctx.drawImage(src, 0, 0, l.c.width, l.c.height); }); }
  destroy() { if (this.layers) this.layers.forEach(l => l.c.remove()); }
}
class ShadowGlow {
  constructor(o) { this.o = o; }
  mount() { this.apply(); }
  resize() {} update() {}
  apply() { const P = this.o.host.params, c = this.o.wc.canvas, s = P.glowStrength; c.style.filter = s > 0 ? `drop-shadow(0 0 ${P.glowRadius / 2}px rgba(255,255,255,${Math.min(1, .6 * s)})) drop-shadow(0 0 ${P.glowRadius}px rgba(255,255,255,${Math.min(1, .35 * s)}))` : ''; }
  destroy() { if (this.o.wc && this.o.wc.canvas) this.o.wc.canvas.style.filter = ''; }
}

// ── renderers ──────────────────────────────────────────────────────────────────────────────
class WashesDrops {
  constructor(host) { this.host = host; this.unsub = []; this.simInfo = 'CPU sim'; this.glow = null; this.glowMode = 'none'; }
  async mount() {
    const W = await loadWashes();
    const { layer, grid, params } = this.host, g = grid.getBoundingClientRect();
    this.w = Math.round(g.width); this.h = Math.round(g.height);
    const el = this.el = document.createElement('div'); el.setAttribute('data-fx-layer', '1');
    el.style.cssText = `position:absolute;left:0;top:0;width:${this.w}px;height:${this.h}px;pointer-events:none;overflow:hidden`;
    layer.appendChild(el);
    const wc = this.wc = W.create(el, { transparent: true, pointer: false, cursorPreview: false, mobile: false, seed: 11, canvasScale: 1, size: { width: this.w, height: this.h }, gouacheMode: 'auto', paperColor: hexTo01(cssVar('--color-white') || '#ffffff') });
    this.baseEvap = wc.evaporation();
    this.applyQuality();
    if (params.gpuSim) await this.tryGpuSim();
    this.apply(); wc.run('always');
    this.unsub.push(wc.on('dry', () => this.afterDry())); // fade only once the drops have dried
    this.setGlow();
    this.unsub.push(wc.onFrame(() => { if (this.glow) this.glow.update(); }));
  }
  applyQuality() { const q = this.host.params.quality, wc = this.wc; if (q === 'auto') { wc.quality('low'); wc.autoPerf(true); } else { wc.autoPerf(false); wc.quality(q); } }
  async tryGpuSim() {
    try {
      if (!this.wc.gpuSimContext()) throw new Error('WebGL2 unavailable');
      const init = await loadGpuSim();
      const attach = () => { const c = this.wc.gpuSimContext(); if (!c) throw new Error('lost WebGL2'); if (this.gpu) { try { this.gpu.destroy(); } catch (e) {} } this.gpu = init(c.gl, c.GW, c.GH); this.wc.gpuSim(this.gpu); this.wc.webgl(true); };
      this.wc.autoPerf(false); // the GPU handle is bound to a fixed grid
      if (this.host.params.quality === 'auto') this.wc.quality('medium');
      attach();
      this.unsub.push(this.wc.on('rescale', () => { try { attach(); } catch (e) { console.warn('[drops] GPU sim re-init failed: ' + (e && e.message)); } }));
      this.simInfo = 'GPU sim';
    } catch (e) {
      console.warn('[drops] GPU sim unavailable, CPU sim: ' + (e && e.message));
      try { if (this.gpu) this.gpu.destroy(); } catch (x) {} this.gpu = null;
      try { this.wc.gpuSim(null); } catch (x) {}
      this.simInfo = 'CPU sim'; this.applyQuality();
    }
  }
  apply() { const wc = this.wc, P = this.host.params; wc.evaporation(this.baseEvap * P.dry); wc.edgeDarkening(true); wc.edgeFade(0); wc.edgeMode('closed'); if (this.glow) this.glow.apply(); }
  afterDry() { const P = this.host.params; if (P.fade > 0 && this.wc) this.wc.fadePainting(P.fade * 1000); }
  wetEpisode() { const P = this.host.params; this.wc.fadePainting(false); clearTimeout(this.holdT); this.holdT = setTimeout(() => this.afterDry(), Math.max(2500, P.period * 600)); }
  beginRound() { this.wetEpisode(); }
  setGlow() {
    if (this.glow) { this.glow.destroy(); this.glow = null; }
    const P = this.host.params; let mode = P.glow;
    if (mode === 'auto') mode = hasWebGL() ? 'shader' : 'overlay';
    for (const m of [mode, 'overlay', 'css-shadow', 'none'].filter(uniq)) {
      try {
        const G = m === 'shader' ? new ShaderGlow(this) : m === 'overlay' ? new OverlayGlow(this) : m === 'css-shadow' ? new ShadowGlow(this) : null;
        if (G) G.mount();
        this.glow = G; this.glowMode = m; return;
      } catch (e) { console.warn('[drops] glow ' + m + ' unavailable: ' + (e && e.message)); }
    }
  }
  drop(t) { // wet-on-wet drop: soak, then a dense cluster of dabs, then an optional gentle spritz
    const wc = this.wc, P = this.host.params, nx = t.cx / this.w, ny = t.cy / this.h, nr = P.size / Math.min(this.w, this.h);
    this.wetEpisode();
    wc.rewet(nx, ny, nr * 1.5);
    wc.pigment(t.pigment); wc.paintLoad(1.6); wc.waterLoad(0.8); wc.pressure(1);
    wc.paint(nx, ny, nr * 0.7, t.pigment, 1);
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + t.cx, rr = nr * 0.45; wc.paint(nx + Math.cos(a) * rr, ny + Math.sin(a) * rr, nr * 0.4, t.pigment, 1); }
    if (P.spread > 0) wc.splash([{ x: nx, y: ny, radius: nr * 1.6, velocity: P.spread }], 'fineSpritz');
  }
  clear() { this.wc.clearPaint(); }
  recolor() { this.wc.paperColor(cssVar('--color-white') || '#ffffff'); }
  layout() {
    const g = this.host.grid.getBoundingClientRect(), w = Math.round(g.width), h = Math.round(g.height);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h; this.el.style.width = w + 'px'; this.el.style.height = h + 'px';
    try { this.wc.remeasure(); } catch (e) {}
    if (this.glow) this.glow.resize();
  }
  info() { let r = ''; try { r = this.wc.diagnose().renderer === 'gpu' ? 'WebGL2 render' : 'CPU render'; } catch (e) {} return [this.simInfo, r, 'glow: ' + GLOW_LABEL[this.glowMode]].filter(Boolean).join(' · '); }
  unmount() {
    clearTimeout(this.holdT);
    this.unsub.forEach(u => { try { u(); } catch (e) {} });
    if (this.glow) { this.glow.destroy(); this.glow = null; }
    try { if (this.gpu) this.gpu.destroy(); } catch (e) {}
    try { if (this.wc) this.wc.destroy(); } catch (e) {}
    if (this.el) this.el.remove();
  }
}
class BlotDrops {
  constructor(host) { this.host = host; }
  mount() {
    const g = this.host.grid.getBoundingClientRect();
    const el = this.el = document.createElement('div'); el.setAttribute('data-fx-layer', '1');
    el.style.cssText = `position:absolute;left:0;top:0;width:${g.width}px;height:${g.height}px;pointer-events:none`;
    this.host.layer.appendChild(el);
  }
  apply() {} recolor() {} beginRound() {} clear() { this.el.replaceChildren(); }
  layout() { const g = this.host.grid.getBoundingClientRect(); this.el.style.width = g.width + 'px'; this.el.style.height = g.height + 'px'; }
  drop(t) {
    const P = this.host.params, ink = inkOf(t.pigment), d = P.size * 2.4;
    const r = () => 40 + Math.random() * 20, a = r(), b = r(), c = r(), e = r();
    const blot = document.createElement('div');
    blot.style.cssText = `position:absolute;left:${t.cx - d / 2}px;top:${t.cy - d / 2}px;width:${d}px;height:${d}px;border-radius:${a}% ${100 - a}% ${c}% ${100 - c}% / ${b}% ${e}% ${100 - e}% ${100 - b}%;background:radial-gradient(circle at 50% 50%,${ink} 0%,${withAlpha(ink, .8)} 45%,${withAlpha(ink, 0)} 75%);filter:blur(${Math.max(1, P.size * .06)}px)${P.glowStrength > 0 ? ` drop-shadow(0 0 ${P.glowRadius}px ${withAlpha(ink, Math.min(1, .8 * P.glowStrength))})` : ''};mix-blend-mode:${P.glowBlend === 'normal' ? 'normal' : P.glowBlend}`;
    this.el.appendChild(blot);
    const grow = 800 / P.dry, hold = P.fade > 0 ? P.fade * 2000 : 5000 / P.dry;
    const anim = blot.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(.8)', opacity: .95, offset: Math.min(.4, grow / (grow + hold) * .6) }, { transform: 'scale(1)', opacity: .85, offset: Math.min(.7, grow / (grow + hold)) }, { transform: 'scale(1.03)', opacity: 0 }], { duration: grow + hold, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' });
    anim.onfinish = () => blot.remove();
  }
  info() { return ''; }
  unmount() { if (this.el) this.el.remove(); }
}

// ── controller ─────────────────────────────────────────────────────────────────────────────
class Drops {
  constructor(o) {
    this.grid = o.grid; this.anchor = o.anchor; this.layer = o.layer; this.params = o.params; this.onStatus = o.onStatus || (() => {});
    this.renderer = null; this.mountSeq = 0; this.status = ''; this.targets = []; this.queue = []; this.nextRound = null; this.hoverT = null;
    this.refreshSoon = debounce(() => this.refresh(), 120);
    this.recreateSoon = debounce(() => this.useRenderer(this.params.renderer), 250);
    this.onResize = debounce(() => this.refresh(), 250);
  }
  start() {
    this.onOver = e => { if (this.params.trigger !== 'hover' || !this.renderer) return; const t = this.hit(e.target); if (t && t !== this.hoverT) { this.hoverT = t; this.renderer.drop(t); } else if (!t) this.hoverT = null; };
    this.onLeave = () => { this.hoverT = null; };
    this.onClick = e => { if (this.params.trigger !== 'click' || !this.renderer) return; const t = this.hit(e.target); if (t) this.renderer.drop(t); };
    this.grid.addEventListener('mouseover', this.onOver); this.grid.addEventListener('mouseleave', this.onLeave); this.grid.addEventListener('click', this.onClick);
    window.addEventListener('resize', this.onResize);
    this.tick = ts => { this.frame(ts); this.raf = requestAnimationFrame(this.tick); };
    this.raf = requestAnimationFrame(this.tick);
    this.useRenderer(this.params.renderer);
    setTimeout(() => { if (!this.dead) this.refresh(); }, 1500);
  }
  hit(el) { if (!el || !el.nodeType) return null; return this.targets.find(t => t.el === el || t.el.contains(el)) || null; }
  measureTargets() { this.targets = findTargets(this.grid, this.anchor, this.params.targets); }
  async useRenderer(pref) {
    const seq = ++this.mountSeq, first = pref === 'auto' ? (reduced() ? 'css-blot' : 'washes') : pref;
    if (this.renderer) { this.renderer.unmount(); this.renderer = null; }
    this.queue = []; this.nextRound = null;
    this.setStatus('Renderer: ' + LABEL[first] + '…');
    for (const name of [first, 'css-blot'].filter(uniq)) {
      const R = name === 'washes' ? new WashesDrops(this) : new BlotDrops(this);
      try { await R.mount(); } catch (e) { console.warn('[drops] ' + name + ' unavailable: ' + (e && e.message)); R.unmount(); continue; }
      if (seq !== this.mountSeq || this.dead) { R.unmount(); return; }
      this.measureTargets(); this.renderer = R; this.rendererName = name; this.requested = first; this.pref = pref;
      this.updateStatus(); return;
    }
  }
  updateStatus() {
    if (!this.renderer) return;
    const info = this.renderer.info();
    this.setStatus('Renderer: ' + LABEL[this.rendererName] + (info ? ' · ' + info : '') + (this.rendererName !== this.requested ? ' (' + LABEL[this.requested] + ' unavailable)' : '') + (this.pref === 'auto' ? ' · auto' : ''));
  }
  setStatus(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }
  round(ts) {
    if (!this.renderer) return;
    if (!(this.params.fade > 0)) this.renderer.clear();
    if (this.renderer.beginRound) this.renderer.beginRound();
    this.queue = this.targets.map((t, i) => ({ at: ts + i * this.params.stagger, t }));
  }
  frame(ts) {
    if (!this.renderer) return;
    while (this.queue.length && this.queue[0].at <= ts) this.renderer.drop(this.queue.shift().t);
    if (this.params.trigger !== 'loop') return;
    if (this.nextRound == null || ts >= this.nextRound) { this.round(ts); this.nextRound = ts + this.params.period * 1000; }
  }
  setParams(p) {
    const prev = this.params; this.params = p;
    if (p.renderer !== prev.renderer || p.quality !== prev.quality || p.gpuSim !== prev.gpuSim) { this.recreateSoon(); return; }
    if (!this.renderer) return;
    if (p.targets !== prev.targets) { this.measureTargets(); this.queue = []; this.nextRound = null; }
    if (p.glow !== prev.glow && this.renderer.setGlow) { this.renderer.setGlow(); this.updateStatus(); }
    this.renderer.apply();
    if (p.trigger !== prev.trigger || p.period !== prev.period) { this.queue = []; this.nextRound = null; }
  }
  refresh() {
    if (this.dead) return;
    if (this.renderer) { this.renderer.layout(); this.renderer.recolor(); }
    this.measureTargets();
  }
  destroy() {
    this.dead = true; this.mountSeq++; cancelAnimationFrame(this.raf);
    this.refreshSoon.cancel(); this.recreateSoon.cancel(); this.onResize.cancel(); window.removeEventListener('resize', this.onResize);
    this.grid.removeEventListener('mouseover', this.onOver); this.grid.removeEventListener('mouseleave', this.onLeave); this.grid.removeEventListener('click', this.onClick);
    if (this.renderer) { this.renderer.unmount(); this.renderer = null; }
  }
}
window.BlueprintFX = Object.assign(window.BlueprintFX || {}, { Drops });
})();
