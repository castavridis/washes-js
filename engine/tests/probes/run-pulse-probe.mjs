// Row-pulsing probe: where does the variegation live (g vs d vs wet),
// what is its spatial period, how does it evolve?
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { makeEl, installMockDOM, seedMathRandom } = require('/workspace/engine/tests/dom-shim.cjs');
installMockDOM();
seedMathRandom(9);

let src = fs.readFileSync('/workspace/engine/src/washes.js', 'utf8');
const INJECT = `
    _debug_simStep(n) { for (let i = 0; i < n; i++) simStep(); },
    _debug_grid() { return { GW, GH, N }; },
    _debug_zig(k, y0) {
      let num = 0, den = 0;
      for (let y = Math.max(2, y0); y < GH - 2; y++) for (let x = 2; x < GW - 2; x++) {
        const i = y * GW + x;
        if (wet[i] <= 0.04) continue;
        const p = (j) => g[k][j] + d[k][j];
        num += Math.abs(p(i - GW) - 2 * p(i) + p(i + GW)); den += p(i);
      }
      return den > 0 ? num / den : 0;
    },
    _debug_zigSplit(k, y0) {
      // same second-difference metric, but g / d / wet separately
      let ng = 0, dg = 0, nd = 0, dd = 0, nw = 0, dw = 0;
      for (let y = Math.max(2, y0); y < GH - 2; y++) for (let x = 2; x < GW - 2; x++) {
        const i = y * GW + x;
        if (wet[i] <= 0.04) continue;
        ng += Math.abs(g[k][i - GW] - 2 * g[k][i] + g[k][i + GW]); dg += g[k][i];
        nd += Math.abs(d[k][i - GW] - 2 * d[k][i] + d[k][i + GW]); dd += d[k][i];
        nw += Math.abs(wet[i - GW] - 2 * wet[i] + wet[i + GW]); dw += wet[i];
      }
      return { g: dg > 0 ? ng / dg : 0, d: dd > 0 ? nd / dd : 0, w: dw > 0 ? nw / dw : 0 };
    },
    _debug_col(k, x0, x1, y0, y1) {
      // per-row sums of g, d, wet over a column band
      const out = [];
      for (let y = y0; y <= y1; y++) {
        let gs = 0, ds = 0, ws = 0;
        for (let x = x0; x <= x1; x++) {
          const i = y * GW + x;
          gs += g[k][i]; ds += d[k][i]; ws += wet[i];
        }
        out.push([gs, ds, ws]);
      }
      return out;
    },
    _debug_dripCols(yProbe) {
      // x positions of wet drip columns at row yProbe
      const cols = [];
      for (let x = 2; x < GW - 2; x++) if (wet[yProbe * GW + x] > 0.04) cols.push(x);
      return cols;
    },`;
src = src.replace('  state() {', INJECT + '\n  state() {');
src = src.replace(/^export .+$/gm, '');
new Function(src)();
const Washes = global.window.Washes;

const YELLOW = 1;
const wc = Washes.compat1(
  Washes.create(makeEl('div'), { size: { width: 360, height: 360 }, pointer: false, canvasScale: 1,
    runs: true, layering: 'glaze' }), { warn: false });
wc.evaporation(8); wc.waterLoad(2);
wc.edgeMode('closed-gravity'); wc.gravityDirection('down'); wc.gravityStrength(0.02);
wc.dry();
const { GW, GH } = wc._debug_grid();
for (let x = 20; x < GW - 20; x += 2) wc.paintAt(x, GH / 2, 10, YELLOW, 0.7);
wc._debug_simStep(20);

const y0 = Math.round(GH / 2 + 12);
console.log(`zig(all) at step 20: ${wc._debug_zig(YELLOW, y0).toFixed(3)}`);
const s = wc._debug_zigSplit(YELLOW, y0);
console.log(`split — g: ${s.g.toFixed(3)}  d: ${s.d.toFixed(3)}  wet: ${s.w.toFixed(3)}`);

// pick the strongest drip and dump its rows
const cols = wc._debug_dripCols(y0 + 6);
console.log(`drip columns at y=${y0 + 6}: ${cols.join(',')}`);
if (cols.length) {
  const cx = cols[Math.floor(cols.length / 2)];
  const rows = wc._debug_col(YELLOW, cx - 1, cx + 1, y0, Math.min(GH - 3, y0 + 22));
  console.log(`drip at x≈${cx}, rows y=${y0}.. (g | d | wet):`);
  console.log(rows.map((r, i) => `  y+${i}: ${r[0].toFixed(3)} | ${r[1].toFixed(3)} | ${r[2].toFixed(2)}`).join('\n'));
}

// evolution of the metric as the run continues
for (const n of [20, 40, 80, 160]) {
  wc._debug_simStep(n);
  const sp = wc._debug_zigSplit(YELLOW, y0);
  console.log(`after +${n}: zig g ${sp.g.toFixed(3)} d ${sp.d.toFixed(3)} wet ${sp.w.toFixed(3)} (all ${wc._debug_zig(YELLOW, y0).toFixed(3)})`);
}
