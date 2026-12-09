/* Blueprint FX · effect #1 "ripple" → window.BlueprintFX.Ripple
   Renderers, in fallback order: webgl (GLSL over an html2canvas snapshot — real distortion of the artefact),
   svg-filter (feDisplacementMap on the live DOM), css-rings (expanding rings, no distortion). */
(() => {
const H2C_SRC = 'https://unpkg.com/html2canvas@1.4.1/dist/html2canvas.min.js';
const LABEL = { webgl: 'WebGL shader', 'svg-filter': 'SVG filter (feDisplacementMap)', 'css-rings': 'CSS rings, no distortion' };
let h2c = null;
const loadH2C = () => {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (!h2c) h2c = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = H2C_SRC; s.async = true;
    s.onload = () => window.html2canvas ? res(window.html2canvas) : rej(new Error('html2canvas not defined'));
    s.onerror = () => { h2c = null; rej(new Error('html2canvas failed to load')); };
    document.head.appendChild(s);
  });
  return h2c;
};
const debounce = (fn, ms) => { let id; const d = (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(id); return d; };
const margin = P => P.radius + 2.5 * P.lambda;
const measure = (grid, anchor) => { const g = grid.getBoundingClientRect(), a = anchor.getBoundingClientRect(); return { cx: a.left + a.width / 2 - g.left, cy: a.top + a.height / 2 - g.top }; };
// JS twin of the GLSL field: displacement (css px) at offset (x,y) from the centre, progress t ∈ [0,1)
const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
// Dry radius: no displacement inside it, and no sample is ever taken from inside it (the glyph never smears into the ring).
const disp = (x, y, t, P) => {
  const r = Math.hypot(x, y); if (r < 1e-3) return [0, 0];
  const d = r - t * P.radius, s = P.lambda, dry = P.dry || 0;
  const env = Math.exp(-(d * d) / (2 * s * s)) * (1 - t) * Math.min(1, r / 6) * smooth(dry, dry + 6, r);
  const a = Math.sin(d / P.lambda * 2 * Math.PI) * env * P.strength;
  let dx = x / r * a, dy = y / r * a;
  if (dry > 0 && r >= dry) { const sx = x + dx, sy = y + dy, sr = Math.hypot(sx, sy); if (sr < dry) { const k = sr > 1e-3 ? dry / sr : dry / r; dx = (sr > 1e-3 ? sx : x) * k - x; dy = (sr > 1e-3 ? sy : y) * k - y; } }
  return [dx, dy];
};
// Effect 4 "floating": the glyph bobs on the wave instead of being distorted — transform for progress t, 0..1 float amount
const floatTransform = (t, amount) => {
  if (t == null || !amount) return '';
  const bob = Math.sin(t * Math.PI * 4) * Math.exp(-3.5 * t) * amount;
  return 'translateY(' + (-10 * bob).toFixed(2) + 'px) scale(' + (1 + 0.18 * bob).toFixed(3) + ')';
};
const detect = () => {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return 'css-rings';
  try { const c = document.createElement('canvas'); if (c.getContext('webgl') || c.getContext('experimental-webgl')) return 'webgl'; } catch (e) {}
  if (window.CSS && CSS.supports && CSS.supports('filter', 'url(#x)')) return 'svg-filter';
  return 'css-rings';
};

// html2canvas 1.4 cannot parse CSS Color 4 functions (the site's compiled tokens include oklch ramps). Resolve every custom
// property that uses one to sRGB via a 2D canvas and re-declare it (same selector) inside the snapshot clone.
const modernColor = /\b(oklch|oklab|lch|lab|color|color-mix)\(/;
let colorOverrides = null;
const toHex = (() => { let ctx; return css => {
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#010203'; ctx.fillStyle = css; if (ctx.fillStyle === '#010203') return null;
  ctx.clearRect(0, 0, 1, 1); ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a < 255 ? `rgba(${r},${g},${b},${(a / 255).toFixed(3)})` : '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}; })();
const cssColorOverrides = () => {
  if (colorOverrides !== null) return colorOverrides;
  const out = [];
  const walk = list => { for (const rule of Array.from(list || [])) {
    if (rule.styleSheet) { try { walk(rule.styleSheet.cssRules); } catch (e) {} continue; }
    if (rule.cssRules && !rule.style) { walk(rule.cssRules); continue; }
    if (!rule.style || !rule.selectorText) continue;
    const decl = [];
    for (let i = 0; i < rule.style.length; i++) {
      const n = rule.style[i]; if (!n.startsWith('--')) continue;
      const v = rule.style.getPropertyValue(n).trim(); if (!modernColor.test(v)) continue;
      const hex = toHex(v); if (hex) decl.push(n + ':' + hex);
    }
    if (decl.length) out.push(rule.selectorText + '{' + decl.join(';') + '}');
  } };
  for (const sheet of Array.from(document.styleSheets)) { try { walk(sheet.cssRules); } catch (e) {} }
  return (colorOverrides = out.join('\n'));
};

const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FS = `precision highp float;
uniform sampler2D u_tex;uniform vec2 u_texSize;uniform float u_ss;
uniform vec2 u_origin,u_center,u_size;uniform float u_dpr,u_t,u_radius,u_lambda,u_strength,u_highlight,u_dry;
void main(){
  vec2 frag=gl_FragCoord.xy/u_dpr;
  vec2 g=u_origin+vec2(frag.x,u_size.y-frag.y);
  vec2 p=g-u_center;float r=length(p);
  float d=r-u_t*u_radius;float s=u_lambda;
  float env=exp(-(d*d)/(2.0*s*s))*(1.0-u_t)*min(1.0,r/6.0)*smoothstep(u_dry,u_dry+6.0,r);
  float wave=sin(d/u_lambda*6.2831853);
  vec2 dir=r>0.001?p/r:vec2(0.0);
  vec2 dsp=dir*wave*env*u_strength;
  vec2 sp=p+dsp;float sr=length(sp);
  if(u_dry>0.0&&r>=u_dry&&sr<u_dry){sp=sr>0.001?sp/sr*u_dry:dir*u_dry;}
  vec2 tp=(u_center+sp)*u_ss;
  vec4 c=texture2D(u_tex,vec2(tp.x/u_texSize.x,1.0-tp.y/u_texSize.y));
  float shine=wave*env*u_highlight*0.6;
  float a=smoothstep(0.02,0.25,env);
  gl_FragColor=vec4((c.rgb+shine)*a,a);
}`;

class WebGLRipple {
  constructor(host) { this.host = host; this.ready = false; }
  async mount() {
    const c = document.createElement('canvas'); c.setAttribute('data-fx-layer', '1');
    c.style.cssText = 'position:absolute;pointer-events:none;display:none';
    this.host.layer.appendChild(c); this.canvas = c;
    const gl = c.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false }) || c.getContext('experimental-webgl');
    if (!gl) throw new Error('WebGL context unavailable');
    this.gl = gl;
    const prog = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]].forEach(([type, src]) => {
      const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    });
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {}; 'u_tex u_texSize u_ss u_origin u_center u_size u_dpr u_t u_radius u_lambda u_strength u_highlight u_dry'.split(' ').forEach(n => { this.u[n] = gl.getUniformLocation(prog, n); });
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    await loadH2C();
    this.layout();
    await this.refresh();
  }
  async refresh() {
    const grid = this.host.grid;
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const g = grid.getBoundingClientRect();
    const scale = Math.max(0.5, Math.min(window.devicePixelRatio || 1, 2, this.maxTex / g.width, this.maxTex / g.height));
    const bg = toHex(getComputedStyle(grid.parentElement).backgroundColor) || '#000000';
    const overrides = cssColorOverrides();
    const snap = await window.html2canvas(grid, {
      scale, backgroundColor: bg, logging: false,
      ignoreElements: el => !!(el.hasAttribute && el.hasAttribute('data-fx-layer')),
      onclone: doc => { if (overrides) { const st = doc.createElement('style'); st.textContent = overrides; doc.head.appendChild(st); } }
    });
    if (this.gone) return;
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, snap);
    this.texW = snap.width; this.texH = snap.height; this.ss = snap.width / g.width; this.ready = true;
  }
  layout() {
    const { geo, params } = this.host, m = margin(params), size = Math.ceil(2 * m), dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.origin = [geo.cx - m, geo.cy - m]; this.size = size;
    const c = this.canvas; c.style.left = this.origin[0] + 'px'; c.style.top = this.origin[1] + 'px'; c.style.width = c.style.height = size + 'px';
    c.width = c.height = Math.round(size * dpr); this.dpr = c.width / size;
    this.gl.viewport(0, 0, c.width, c.height);
  }
  rebuild() {}
  render(t) {
    const c = this.canvas;
    if (t == null || !this.ready) { if (c.style.display !== 'none') c.style.display = 'none'; return; }
    if (c.style.display !== 'block') c.style.display = 'block';
    const gl = this.gl, u = this.u, P = this.host.params, geo = this.host.geo;
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1i(u.u_tex, 0); gl.uniform2f(u.u_texSize, this.texW, this.texH); gl.uniform1f(u.u_ss, this.ss);
    gl.uniform2f(u.u_origin, this.origin[0], this.origin[1]); gl.uniform2f(u.u_center, geo.cx, geo.cy); gl.uniform2f(u.u_size, this.size, this.size);
    gl.uniform1f(u.u_dpr, this.dpr); gl.uniform1f(u.u_t, t); gl.uniform1f(u.u_radius, P.radius); gl.uniform1f(u.u_lambda, P.lambda);
    gl.uniform1f(u.u_strength, P.strength); gl.uniform1f(u.u_highlight, P.highlight); gl.uniform1f(u.u_dry, P.dry || 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  unmount() { this.gone = true; if (this.canvas) this.canvas.remove(); try { const x = this.gl && this.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } catch (e) {} }
}

class SvgRipple {
  constructor(host) { this.host = host; this.id = 'bp-ripple-' + Math.random().toString(36).slice(2, 8); this.frames = []; this.lastFrame = -1; this.active = false; }
  mount() {
    if (!(window.CSS && CSS.supports && CSS.supports('filter', 'url(#x)'))) throw new Error('CSS filter: url() unsupported');
    const NS = 'http://www.w3.org/2000/svg', el = n => document.createElementNS(NS, n), set = (e, o) => { for (const k in o) e.setAttribute(k, o[k]); return e; };
    const svg = set(el('svg'), { width: 0, height: 0, 'aria-hidden': 'true' }); svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    const f = set(el('filter'), { id: this.id, filterUnits: 'objectBoundingBox', primitiveUnits: 'userSpaceOnUse', x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' });
    const flood = set(el('feFlood'), { 'flood-color': '#808080', 'flood-opacity': 1, result: 'gray' });
    this.img = set(el('feImage'), { result: 'map', preserveAspectRatio: 'none' });
    const comp = set(el('feComposite'), { in: 'map', in2: 'gray', operator: 'over', result: 'fullmap' });
    this.dm = set(el('feDisplacementMap'), { in: 'SourceGraphic', in2: 'fullmap', xChannelSelector: 'R', yChannelSelector: 'G', scale: 0 });
    f.append(flood, this.img, comp, this.dm); svg.appendChild(f); this.host.layer.appendChild(svg); this.svg = svg;
    this.rebuild(); this.layout();
  }
  rebuild() { // 36 displacement-map frames at half resolution: R = x-shift, G = y-shift, 128 = rest
    const P = this.host.params, m = margin(P), F = 36, res = Math.max(32, Math.ceil(m)), px = 2 * m / res;
    const S = this.encScale = P.strength + (P.dry || 0); // encoding scale: the dry-radius clamp can push a sample further than strength
    const cv = document.createElement('canvas'); cv.width = cv.height = res; const ctx = cv.getContext('2d'); const out = [];
    for (let i = 0; i < F; i++) {
      const t = i / F, data = ctx.createImageData(res, res), d = data.data;
      for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
        const o = (y * res + x) * 4; let dx = 0, dy = 0;
        if (S > 0) { const v = disp((x + 0.5) * px - m, (y + 0.5) * px - m, t, P); dx = Math.max(-1, Math.min(1, v[0] / S)); dy = Math.max(-1, Math.min(1, v[1] / S)); }
        d[o] = 128 + dx * 127; d[o + 1] = 128 + dy * 127; d[o + 2] = 128; d[o + 3] = 255;
      }
      ctx.putImageData(data, 0, 0); out.push(cv.toDataURL('image/png'));
    }
    this.frames = out; this.lastFrame = -1;
  }
  layout() {
    const { geo, params } = this.host, m = margin(params);
    this.img.setAttribute('x', geo.cx - m); this.img.setAttribute('y', geo.cy - m); this.img.setAttribute('width', 2 * m); this.img.setAttribute('height', 2 * m);
  }
  refresh() {}
  render(t) {
    const grid = this.host.grid;
    if (t == null) { if (this.active) { grid.style.filter = ''; this.active = false; } return; }
    const fi = Math.min(this.frames.length - 1, Math.floor(t * this.frames.length));
    if (fi !== this.lastFrame) { const h = this.frames[fi]; this.img.setAttribute('href', h); this.img.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', h); this.lastFrame = fi; }
    this.dm.setAttribute('scale', String(this.encScale || 0));
    if (!this.active) { grid.style.filter = 'url(#' + this.id + ')'; this.active = true; }
  }
  unmount() { this.host.grid.style.filter = ''; if (this.svg) this.svg.remove(); }
}

class RingsRipple {
  constructor(host) { this.host = host; this.rings = []; }
  mount() {
    for (let i = 0; i < 3; i++) {
      const r = document.createElement('div');
      r.style.cssText = 'position:absolute;border-radius:50%;border:2px solid #a50e53;box-shadow:0 0 14px #a50e53,inset 0 0 14px #a50e53;pointer-events:none;display:none;box-sizing:border-box';
      this.host.layer.appendChild(r); this.rings.push(r);
    }
  }
  layout() {} rebuild() {} refresh() {}
  render(t) {
    const { geo, params } = this.host, n = this.rings.length, stagger = 0.22;
    this.rings.forEach((r, i) => {
      if (t == null) { r.style.display = 'none'; return; }
      const tk = (t - i * stagger) / (1 - (n - 1) * stagger);
      if (tk < 0 || tk > 1) { r.style.display = 'none'; return; }
      const rad = Math.max(2, params.radius * tk);
      r.style.display = 'block'; r.style.left = (geo.cx - rad) + 'px'; r.style.top = (geo.cy - rad) + 'px'; r.style.width = r.style.height = 2 * rad + 'px'; r.style.opacity = String((1 - tk) * 0.9);
    });
  }
  unmount() { this.rings.forEach(r => r.remove()); }
}

class Ripple {
  constructor(o) {
    this.grid = o.grid; this.anchor = o.anchor; this.layer = o.layer; this.params = o.params; this.onStatus = o.onStatus || (() => {});
    this.geo = measure(this.grid, this.anchor); this.pulseStart = null; this.renderer = null; this.mountSeq = 0; this.status = '';
    this.refreshSoon = debounce(() => this.refresh(), 120);
    this.rebuildSoon = debounce(() => this.renderer && this.renderer.rebuild(), 150);
    this.onResize = debounce(() => this.refresh(), 250);
  }
  start() {
    const card = this.anchor.closest('div') || this.anchor; this.card = card;
    this.onEnter = () => { if (this.params.trigger === 'hover') this.pulse(); };
    this.onClick = () => { if (this.params.trigger === 'click') this.pulse(); };
    card.addEventListener('mouseenter', this.onEnter); card.addEventListener('click', this.onClick);
    window.addEventListener('resize', this.onResize);
    this.tick = ts => { this.frame(ts); this.raf = requestAnimationFrame(this.tick); };
    this.raf = requestAnimationFrame(this.tick);
    this.useRenderer(this.params.renderer);
    setTimeout(() => { if (!this.dead) this.refresh(); }, 1500); // late layout shifts (fonts, stylesheet)
  }
  async useRenderer(pref) {
    const seq = ++this.mountSeq, first = pref === 'auto' ? detect() : pref;
    const order = [first, 'svg-filter', 'css-rings'].filter((n, i, a) => a.indexOf(n) === i);
    if (this.renderer) { this.renderer.unmount(); this.renderer = null; }
    this.setStatus('Renderer: ' + LABEL[first] + '…');
    for (const name of order) {
      const R = name === 'webgl' ? new WebGLRipple(this) : name === 'svg-filter' ? new SvgRipple(this) : new RingsRipple(this);
      try { await R.mount(); } catch (e) { console.warn('[ripple] ' + name + ' unavailable: ' + (e && e.message)); R.unmount(); continue; }
      if (seq !== this.mountSeq || this.dead) { R.unmount(); return; }
      this.geo = measure(this.grid, this.anchor); R.layout(); // re-measure: the snapshot may have taken a while
      this.renderer = R;
      this.setStatus('Renderer: ' + LABEL[name] + (name !== first ? ' (' + LABEL[first] + ' unavailable)' : '') + (pref === 'auto' ? ' · auto' : ''));
      return;
    }
  }
  setStatus(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }
  pulse() { this.pulseStart = performance.now(); }
  frame(ts) {
    if (!this.renderer) return;
    let t = null; const P = this.params, dur = P.duration * 1000;
    if (this.pulseStart != null) {
      const el = ts - this.pulseStart;
      if (el < dur) t = Math.max(0, el / dur);
      else if (P.trigger === 'loop') { if (el >= dur + P.pause * 1000) this.pulseStart = ts; }
      else this.pulseStart = null;
    } else if (P.trigger === 'loop') this.pulseStart = ts;
    this.renderer.render(t);
    const ft = floatTransform(t, P.float); if (ft !== this.lastFloat) { this.anchor.style.transform = ft; this.lastFloat = ft; }
  }
  setParams(p) {
    const prev = this.params; this.params = p;
    if (p.renderer !== prev.renderer) { this.useRenderer(p.renderer); return; }
    if (p.trigger !== prev.trigger) this.pulseStart = p.trigger === 'loop' ? performance.now() : null;
    if (this.renderer && (p.radius !== prev.radius || p.lambda !== prev.lambda || p.strength !== prev.strength || p.dry !== prev.dry)) { this.renderer.layout(); this.rebuildSoon(); }
  }
  refresh() {
    if (this.dead) return;
    this.geo = measure(this.grid, this.anchor);
    if (!this.renderer) return;
    this.renderer.layout();
    Promise.resolve(this.renderer.refresh()).catch(e => console.warn('[ripple] refresh failed: ' + (e && e.message)));
  }
  destroy() {
    this.dead = true; this.mountSeq++; cancelAnimationFrame(this.raf);
    this.refreshSoon.cancel(); this.rebuildSoon.cancel(); this.onResize.cancel(); window.removeEventListener('resize', this.onResize);
    if (this.card) { this.card.removeEventListener('mouseenter', this.onEnter); this.card.removeEventListener('click', this.onClick); }
    if (this.renderer) { this.renderer.unmount(); this.renderer = null; }
    this.grid.style.filter = ''; this.anchor.style.transform = '';
  }
}
window.BlueprintFX = Object.assign(window.BlueprintFX || {}, { Ripple, detect });
})();
