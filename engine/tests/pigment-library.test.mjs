// pigment-library.test.mjs — the v2.5 named pigment library.
//
// Proves:
//   1. Library integrity: exactly the 12 Curtis et al. (1997) Figure 5
//      records, verbatim; unique lowercase-hyphen slugs; sane ranges.
//      The three stock-palette anchors (rose/hansa/cerulean K,S) must
//      match the stock set, and library cerulean must carry the PAPER's
//      ω=1.0 / γ=0.31 (the stock default deviates on purpose).
//   2. Copy discipline: pigmentLibrary() hands out deep copies — mutating
//      a returned record never changes a later read or the active palette.
//   3. Name resolution in palette(): slugs, display names (case-
//      insensitive), mixed string/object lists, loud unknown-slug errors,
//      the exactly-3 rule, and palette(null) restoring stock.
//   4. Events: a slug-loaded palette fires palettechange {custom: true}.
//   5. pigmentColor(): '#rrggbb' shape; the documented stock-rose anchor
//      (#A50E53 at thickness 1.0 over white); thickness 0 = background;
//      spec-object input; background override; invalid input throws.
//
// Run: node tests/pigment-library.test.mjs

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { installMockDOM, seedMathRandom } = require('./dom-shim.cjs');

const here = path.dirname(url.fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');

installMockDOM();
seedMathRandom(1);
const { Washes } = await import(url.pathToFileURL(path.join(SRC, 'index.js')).href);

const SIZE = { width: 320, height: 240 };
const headless = (opts = {}) => Washes.createHeadless({ ...SIZE, seed: 11, ...opts });

let passed = 0;
const ok = (msg) => { passed++; console.log('  ok — ' + msg); };

// ── 1. Library integrity ─────────────────────────────────────────────
{
  const wc = headless();
  const lib = wc.pigmentLibrary();

  // Figure 5 of Curtis et al. 1997, transcribed verbatim (K r,g,b | S r,g,b | ρ, ω, γ).
  const FIGURE5 = [
    ['quinacridone-rose',  'Quinacridone Rose',  [0.22, 1.47, 0.57], [0.05, 0.003, 0.03],  0.02, 5.5, 0.81],
    ['indian-red',         'Indian Red',         [0.46, 1.07, 1.50], [1.28, 0.38, 0.21],   0.05, 7.0, 0.40],
    ['cadmium-yellow',     'Cadmium Yellow',     [0.10, 0.36, 3.45], [0.97, 0.65, 0.007],  0.05, 3.4, 0.81],
    ['hookers-green',      'Hookers Green',      [1.62, 0.61, 1.64], [0.01, 0.012, 0.003], 0.09, 1.0, 0.41],
    ['cerulean-blue',      'Cerulean Blue',      [1.52, 0.32, 0.25], [0.06, 0.26, 0.40],   0.01, 1.0, 0.31],
    ['burnt-umber',        'Burnt Umber',        [0.74, 1.54, 2.10], [0.09, 0.09, 0.004],  0.09, 9.3, 0.90],
    ['cadmium-red',        'Cadmium Red',        [0.14, 1.08, 1.68], [0.77, 0.015, 0.018], 0.02, 1.0, 0.63],
    ['brilliant-orange',   'Brilliant Orange',   [0.13, 0.81, 3.45], [0.005, 0.009, 0.007],0.01, 1.0, 0.14],
    ['hansa-yellow',       'Hansa Yellow',       [0.06, 0.21, 1.78], [0.5, 0.88, 0.009],   0.06, 1.0, 0.08],
    ['phthalo-green',      'Phthalo Green',      [1.55, 0.47, 0.63], [0.01, 0.05, 0.035],  0.02, 1.0, 0.12],
    ['french-ultramarine', 'French Ultramarine', [0.86, 0.86, 0.06], [0.005, 0.005, 0.09], 0.01, 3.1, 0.91],
    ['interference-lilac', 'Interference Lilac', [0.08, 0.11, 0.07], [1.25, 0.42, 1.43],   0.06, 1.0, 0.08],
  ];

  // v2.7 — five LBNL-derived records follow the Curtis dozen (K/S
  // band-averaged from the LBNL Pigment Database's measured spectra,
  // × masstone film thickness; ρ/ω/γ assigned, not measured).
  const LBNL = [
    ['carbon-black',           'Carbon Black',           [2.99, 3.50, 4.16],    [0.002, 0.002, 0.006], 0.05, 1.3, 0.45],
    ['ivory-black',            'Ivory Black',            [2.20, 2.51, 2.89],    [0.002, 0.002, 0.003], 0.07, 1.5, 0.55],
    ['titanium-white',         'Titanium White',         [0.010, 0.009, 0.008], [11.5, 15.2, 20.8],    0.12, 1.0, 0.30],
    ['cerulean-blue-chromium', 'Cerulean Blue Chromium', [1.76, 1.80, 0.28],    [0.39, 0.46, 0.92],    0.05, 1.0, 0.65],
    ['interference-orange',    'Interference Orange',    [0.016, 0.024, 0.040], [1.58, 0.84, 0.70],    0.06, 1.0, 0.08],
  ];
  const ALL = FIGURE5.concat(LBNL);

  assert.equal(lib.length, ALL.length, `exactly ${ALL.length} library pigments (12 Curtis + ${LBNL.length} LBNL)`);
  const slugs = lib.map((p) => p.slug);
  assert.equal(new Set(slugs).size, ALL.length, 'slugs are unique');
  for (const s of slugs) assert.match(s, /^[a-z]+(-[a-z]+)*$/, `slug '${s}' is lowercase-hyphen`);

  for (let i = 0; i < ALL.length; i++) {
    const [slug, name, K, S, rho, omega, gamma] = ALL[i];
    const p = lib[i];
    assert.equal(p.slug, slug, `row ${i} slug`);
    assert.equal(p.name, name, `row ${i} name`);
    assert.deepEqual(p.K, K, `${slug} K matches Figure 5`);
    assert.deepEqual(p.S, S, `${slug} S matches Figure 5`);
    assert.equal(p.density, rho, `${slug} density (ρ)`);
    assert.equal(p.staining, omega, `${slug} staining (ω)`);
    assert.equal(p.granulation, gamma, `${slug} granulation (γ)`);
    for (let c = 0; c < 3; c++) {
      assert.ok(Number.isFinite(p.K[c]) && p.K[c] >= 0, `${slug} K[${c}] finite ≥ 0`);
      assert.ok(Number.isFinite(p.S[c]) && p.S[c] > 0, `${slug} S[${c}] finite > 0`);
    }
    assert.ok(p.granulation >= 0 && p.granulation <= 1, `${slug} γ in [0,1]`);
    assert.ok(p.density > 0 && p.staining >= 1, `${slug} ρ > 0, ω ≥ 1`);
  }
  ok('all 12 Figure 5 records verbatim + 5 LBNL records, slugs unique and well-formed');

  // The three stock pigments must agree with the library on K/S (the
  // stock set IS Figure 5 for these — only cerulean's ω/γ deviates).
  const stock = wc.palette();
  const bySlug = Object.fromEntries(lib.map((p) => [p.slug, p]));
  assert.deepEqual(stock[0].K, bySlug['quinacridone-rose'].K, 'stock rose K = library');
  assert.deepEqual(stock[1].K, bySlug['hansa-yellow'].K, 'stock yellow K = library');
  assert.deepEqual(stock[2].K, bySlug['cerulean-blue'].K, 'stock blue K = library');
  assert.equal(bySlug['cerulean-blue'].staining, 1.0, 'library cerulean keeps paper ω=1.0');
  assert.equal(bySlug['cerulean-blue'].granulation, 0.31, 'library cerulean keeps paper γ=0.31');
  assert.notEqual(stock[2].staining, 1.0, 'stock cerulean deviates (by design)');
  ok('stock-palette anchors agree; cerulean ω/γ divergence is the documented one');
  wc.destroy();
}

// ── 2. Copy discipline ───────────────────────────────────────────────
{
  const wc = headless();
  const first = wc.pigmentLibrary();
  first[0].K[0] = 999;
  first[0].staining = -1;
  first[0].slug = 'vandalized';
  const second = wc.pigmentLibrary();
  assert.equal(second[0].K[0], 0.22, 'mutating a returned K does not leak into the library');
  assert.equal(second[0].staining, 5.5, 'mutating a returned field does not leak');
  assert.equal(second[0].slug, 'quinacridone-rose', 'slug intact');

  wc.palette(['quinacridone-rose', 'hansa-yellow', 'cerulean-blue']);
  const pal = wc.palette();
  pal[0].K[0] = 999;
  assert.equal(wc.palette()[0].K[0], 0.22, 'palette() getter also hands out copies');
  wc.destroy();
}
ok('deep-copy discipline: library and palette reads are isolated');

// ── 3. Name resolution in palette() ──────────────────────────────────
{
  const wc = headless();

  wc.palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow']);
  let pal = wc.palette();
  assert.equal(pal[0].slug, 'french-ultramarine', 'slot 0 slug round-trips');
  assert.equal(pal[1].name, 'Burnt Umber', 'slot 1 display name');
  assert.deepEqual(pal[0].K, [0.86, 0.86, 0.06], 'slot 0 carries library K');
  assert.equal(pal[1].staining, 9.3, 'slot 1 carries library ω');
  ok('palette([slug, slug, slug]) loads library records');

  wc.palette(['French Ultramarine', 'BURNT UMBER', 'Hansa Yellow']);
  assert.equal(wc.palette()[0].slug, 'french-ultramarine', 'display names resolve, case-insensitively');
  ok('display-name and case-insensitive resolution');

  wc.palette(['burnt-umber', { color: '#336699' }, 'hansa-yellow']);
  pal = wc.palette();
  assert.equal(pal[0].slug, 'burnt-umber', 'mixed list: string entry');
  assert.equal(pal[1].slug, null, 'mixed list: spec entry has null slug');
  assert.equal(pal[1].color, '#336699', 'mixed list: spec entry kept its color');
  ok('strings and spec objects mix freely');

  assert.throws(
    () => wc.palette(['burnt-sienna', 'burnt-umber', 'hansa-yellow']),
    /unknown pigment 'burnt-sienna'[\s\S]*french-ultramarine/,
    'unknown slug throws and lists the roster',
  );
  // v2.6 — the exactly-3 rule is gone: the list's length sets the channel
  // count. A 2-entry palette resizes to 2 channels; palette(null) restores
  // the stock 3. (tests/n-channels.test.mjs covers the full contract.)
  wc.palette(['burnt-umber', 'hansa-yellow']);
  assert.equal(wc.channels(), 2, 'a 2-entry palette resizes to 2 channels');
  assert.equal(wc.palette().length, 2, 'palette() reads back 2 records');
  wc.palette(null);
  assert.equal(wc.channels(), 3, 'palette(null) restores the stock 3');
  assert.throws(() => wc.palette([]), /non-empty/, 'an empty list still throws');
  ok('unknown-slug and empty-list errors are loud; length sets the channel count');

  wc.palette(null);
  pal = wc.palette();
  assert.equal(pal[0].slug, null, 'stock records carry slug: null');
  assert.equal(pal[0].name, 'Quinacridone Rose', 'palette(null) restored stock');
  ok('palette(null) restores the stock set');
  wc.destroy();
}

// ── 4. Events ────────────────────────────────────────────────────────
{
  const wc = headless();
  const got = [];
  wc.on('palettechange', (d) => got.push(d));
  wc.palette(['phthalo-green', 'cadmium-red', 'interference-lilac']);
  assert.equal(got.length, 1, 'palettechange fired for a slug palette');
  assert.equal(got[0].custom, true, 'detail says custom');
  wc.palette(null);
  assert.equal(got[1].custom, false, 'restore says stock');
  ok('slug palettes fire palettechange like spec palettes');
  wc.destroy();
}

// ── 5. pigmentColor() ────────────────────────────────────────────────
{
  const wc = headless();

  const hex = wc.pigmentColor('quinacridone-rose', { background: '#ffffff' });
  assert.match(hex, /^#[0-9a-f]{6}$/, 'returns #rrggbb');
  // v0.80 anchor: stock rose KM-rendered at x=1.0 over white is #A50E53
  // (the constant _colorToPigment documents). Same K/S, same math.
  const want = [0xa5, 0x0e, 0x53];
  for (let c = 0; c < 3; c++) {
    const v = parseInt(hex.slice(1 + c * 2, 3 + c * 2), 16);
    assert.ok(Math.abs(v - want[c]) <= 2, `rose over white ch${c}: ${v} ≈ ${want[c]}`);
  }
  ok('library rose over white matches the documented #A50E53 anchor');

  const bg = wc.pigmentColor('burnt-umber', { thickness: 0, background: '#336699' });
  assert.equal(bg, '#336699', 'thickness 0 returns the background');
  ok('thickness 0 = bare background');

  const spec = wc.pigmentColor({ K: [0.22, 1.47, 0.57], S: [0.05, 0.003, 0.03] }, { background: '#ffffff' });
  assert.equal(spec, hex, 'explicit-K/S spec renders identically to the slug');
  const fromColor = wc.pigmentColor({ color: '#336699' });
  assert.match(fromColor, /^#[0-9a-f]{6}$/, '{color} specs work (K/S derived)');
  ok('spec-object inputs');

  const thin = wc.pigmentColor('french-ultramarine', { thickness: 0.3, background: '#ffffff' });
  const thick = wc.pigmentColor('french-ultramarine', { thickness: 2.5, background: '#ffffff' });
  assert.notEqual(thin, thick, 'thickness changes the rendered color');
  ok('thickness ramps the wash');

  assert.throws(() => wc.pigmentColor('no-such-pigment'), /unknown pigment/, 'unknown slug throws');
  assert.throws(
    () => wc.pigmentColor('burnt-umber', { background: 'not-a-color' }),
    /invalid background/,
    'bad background throws',
  );
  ok('pigmentColor error paths are loud');
  wc.destroy();
}

console.log(`\npigment-library: all ${passed} checks passed`);
