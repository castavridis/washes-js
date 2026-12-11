// generate.mjs — bakes the landing page's plate vignettes as PNGs.
//
// Every plate on the landing page is a real wash: the engine paints each
// recipe below on its own small sheet, the water works for a few seconds,
// the sheet dries, and the canvas is exported 2x. The page ships the baked
// PNGs (assets/plates/*.png); this script is the provenance and the way to
// repaint them:
//
//   node assets/plates/generate.mjs
//
// Needs engine/node_modules (npm install in engine/ brings playwright-core
// via @playwright/test, the same dependency the browser specs use).
//
// Paper texture is random per boot, so every bake is a new painting of the
// same motif — rerun until you like the sheet, like a real print run.
//
// The bloom triptych is tuned after tmp/peony-bloom-12fps.webm: a small
// saturated flower on a long kinked stem, petals as discrete loaded
// strokes. It bakes on a finer grid (bake.scale) with fast evaporation so
// the strokes keep their edges — the 12fps demo dries each frame almost
// immediately, and that crispness is the look.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const { chromium } = await import(
  url
    .pathToFileURL(
      path.join(ROOT, "engine", "node_modules", "playwright-core", "index.mjs"),
    )
    .href
).catch(() => {
  throw new Error(
    "playwright-core not found — run `npm install` in engine/ first",
  );
});

// ---- the recipes (channel = index into pigments) ----------------------
// paint(wc, D, L, ar): D(x,y,nr,ch,s) dab · L(x0,y0,x1,y1,ch,nr,s) line ·
// ar = height/width for pieces that need round geometry on a wide sheet.
// This block runs INSIDE the page (no outer references).
const RECIPES_SRC = String.raw`
const S = {
  rose: "quinacridone-rose",
  ind: "indian-red",
  cy: "cadmium-yellow",
  hook: "hookers-green",
  cer: "cerulean-blue",
  umb: "burnt-umber",
  cr: "cadmium-red",
  or: "brilliant-orange",
  hansa: "hansa-yellow",
  phth: "phthalo-green",
  ultra: "french-ultramarine",
  lilac: "interference-lilac",
  blk: "ivory-black",
  wht: "titanium-white",
};
const bloomKit = (D, L, ar) => {
  const stem = (bx, topY, sway) => {
    const k1 = topY + (1 - topY) * 0.38,
      k2 = topY + (1 - topY) * 0.66;
    L(bx, topY, bx + sway * ar, k1, 2, 0.007, 0.85);
    L(bx + sway * ar, k1, bx - sway * 0.6 * ar, k2, 2, 0.007, 0.8);
    L(bx - sway * 0.6 * ar, k2, bx + sway * 0.3 * ar, 1.02, 2, 0.007, 0.8);
    D(bx + sway * ar, k1, 0.012, 2, 0.8); // nodes
    D(bx - sway * 0.6 * ar, k2, 0.012, 2, 0.75);
  };
  const petal = (bx, by, a, len, ch, s, k = 1) => {
    const x1 = bx + Math.cos(a) * len * ar,
      y1 = by + Math.sin(a) * len;
    L(bx + Math.cos(a) * 0.02 * ar, by + Math.sin(a) * 0.02, x1, y1, ch, 0.016 * k, s);
    D(x1, y1, 0.022 * k, ch, s * 0.9); // the bulbous tip
  };
  return { stem, petal, up: -Math.PI / 2 };
};
const RECIPES = {
  playground: {
    pigments: ["cer", "rose", "hansa", "ultra", "cr", "hook", "umb"],
    paint(wc, D, L) {
      D(0.34, 0.42, 0.15, 0, 0.7);
      D(0.5, 0.56, 0.14, 1, 0.6);
      D(0.46, 0.33, 0.11, 2, 0.65);
      L(0.12, 0.78, 0.5, 0.68, 3, 0.028, 0.6);
      L(0.5, 0.68, 0.88, 0.63, 3, 0.022, 0.5);
      D(0.8, 0.25, 0.03, 4, 0.75);
      D(0.87, 0.31, 0.026, 5, 0.75);
      D(0.84, 0.17, 0.022, 6, 0.7);
    },
  },
  "pigment-library": {
    // the N-channel flex: all twelve at once (interference-lilac dries
    // near-invisible on white paper — authentic; see the demo's
    // dark-paper trick)
    pigments: ["rose","ind","cy","hook","cer","umb","cr","or","hansa","phth","ultra","lilac"],
    paint(wc, D) {
      for (let i = 0; i < 12; i++)
        D(0.2 + (i % 4) * 0.2, 0.27 + Math.floor(i / 4) * 0.23, 0.055, i, 0.85);
    },
  },
  "cube-gravity": {
    // a cube caught mid-tip: the faces get a moment to set, THEN the
    // easel tips — a breath of gravity pulls true runs off the low
    // edge and rights itself before everything streaks
    pigments: ["hansa", "ultra", "cer", "umb"],
    paint(wc, D, L) {
      D(0.5, 0.26, 0.082, 0, 0.9); // lit top
      D(0.43, 0.44, 0.075, 1, 0.9); // the two shaded faces
      D(0.57, 0.43, 0.075, 2, 0.88);
      L(0.46, 0.52, 0.43, 0.66, 1, 0.012, 0.75); // the pour off the low edge
      L(0.52, 0.53, 0.5, 0.72, 2, 0.01, 0.65);
      D(0.43, 0.7, 0.02, 1, 0.6); // where it lands
      setTimeout(() => wc.gravityStrength(1.1), 7600);
      setTimeout(() => wc.gravityStrength(0), 8800);
    },
  },
  "cube-mirror": {
    pigments: ["hansa", "cr", "ultra", "cer", "umb"],
    paint(wc, D, L) {
      L(0.08, 0.66, 0.92, 0.66, 4, 0.005, 0.45); // the horizon
      D(0.5, 0.25, 0.085, 0, 0.9); // lit top
      D(0.46, 0.42, 0.078, 1, 0.85); // shaded faces
      D(0.54, 0.42, 0.078, 2, 0.85);
      D(0.5, 0.8, 0.09, 3, 0.35); // the reflection
    },
  },
  glazing: {
    pigments: ["hansa", "cer"],
    opts: { layering: "glaze" },
    paint(wc, D, L) {
      for (const y of [0.36, 0.46, 0.56]) L(0.18, y, 0.55, y, 0, 0.08, 0.75);
      wc.dry(); // glazes build on dried paint — KM makes the green
      for (const y of [0.36, 0.46, 0.56]) L(0.42, y, 0.82, y, 1, 0.08, 0.6);
    },
  },
  serpentine: {
    pigments: ["phth", "cer"],
    paint(wc, D, L) {
      // a catmull-rom spline through the waypoints — on the fine bake
      // grid straight segments read as a zigzag, a snake needs curves
      const way = [
        [0.06, 0.74],[0.2, 0.5],[0.34, 0.72],[0.5, 0.48],[0.64, 0.62],[0.78, 0.38],[0.9, 0.3],
      ];
      const pts = [];
      for (let i = 0; i < way.length - 1; i++) {
        const p0 = way[Math.max(0, i - 1)], p1 = way[i],
          p2 = way[i + 1], p3 = way[Math.min(way.length - 1, i + 2)];
        for (let t = 0; t < 1; t += 0.25) {
          const t2 = t * t, t3 = t2 * t;
          pts.push([0, 1].map((c) =>
            0.5 * (2 * p1[c] + (p2[c] - p0[c]) * t +
              (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 +
              (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t3)));
        }
      }
      pts.push(way[way.length - 1]);
      for (let i = 1; i < pts.length; i++) {
        const u = i / (pts.length - 1); // tail → head
        L(pts[i-1][0], pts[i-1][1], pts[i][0], pts[i][1], 0, 0.008 + 0.02 * u, 0.25 + 0.4 * u);
        if (i % 2)
          L(pts[i-1][0], pts[i-1][1], pts[i][0], pts[i][1], 1, 0.006 + 0.028 * u, 0.15);
      }
      D(0.9, 0.3, 0.03, 0, 0.7); // the head
    },
  },
  develop: {
    pigments: ["umb", "cer", "ind"],
    paint(wc, D, L) {
      L(0.25, 0.42, 0.75, 0.42, 0, 0.1, 0.16); // the latent image
      L(0.25, 0.62, 0.75, 0.62, 0, 0.1, 0.14);
      L(0.14, 0.62, 0.86, 0.38, 1, 0.05, 0.55); // the revealing stroke
      L(0.3, 0.58, 0.8, 0.42, 2, 0.014, 0.3);
    },
  },
  "washes-lab": {
    pigments: ["ultra", "or", "umb"],
    paint(wc, D, L) {
      L(0.5, 0.18, 0.55, 0.84, 2, 0.004, 0.5); // the fold
      D(0.33, 0.48, 0.11, 0, 0.85);
      D(0.68, 0.56, 0.1, 1, 0.85);
    },
  },
  "washes-physics": {
    pigments: ["cr"],
    bake: { wait: 16000 }, // the fine grid steps slower; the run needs wall time
    verbs: (wc) =>
      wc
        .edgeMode("closed-gravity")
        .gravityDirection("down")
        .gravityStrength(2)
        .evaporation(3), // dry fast: the run freezes with body
    paint(wc, D) {
      // gravity thins everything it carries, so the body is stacked
      // deposits, not one dab
      for (let i = 0; i < 4; i++) D(0.5, 0.3, 0.085, 0, 0.95);
      D(0.5, 0.35, 0.05, 0, 0.9);
      D(0.39, 0.22, 0.018, 0, 0.7); // ejecta
      D(0.63, 0.24, 0.022, 0, 0.65);
      D(0.57, 0.15, 0.014, 0, 0.6);
    },
  },
  paintbench: {
    pigments: ["umb", "ultra", "cr", "hansa", "cer"],
    paint(wc, D, L) {
      L(0.2, 0.8, 0.47, 0.4, 0, 0.018, 0.75); // the handle
      L(0.47, 0.4, 0.55, 0.28, 1, 0.028, 0.8); // the loaded tip
      D(0.25, 0.3, 0.05, 2, 0.8); // the cakes
      D(0.37, 0.25, 0.05, 3, 0.85);
      L(0.73, 0.56, 0.85, 0.56, 4, 0.045, 0.35); // water in the glass
      L(0.73, 0.66, 0.85, 0.66, 4, 0.045, 0.3);
    },
  },
  "wash-button": {
    pigments: ["cer", "rose"],
    verbs: (wc) =>
      // freeze the pill itself: the pour floods around it, banks along
      // its rim, and the button knocks out as clean paper
      wc.maskPath(
        "M118 62 H202 A28 28 0 0 1 202 118 H118 A28 28 0 0 1 118 62 Z",
        { viewBox: [320, 180] },
      ),
    paint(wc, D) {
      D(0.24, 0.5, 0.14, 0, 0.65);
      D(0.76, 0.5, 0.14, 0, 0.65);
      D(0.5, 0.2, 0.13, 0, 0.6);
      D(0.5, 0.8, 0.13, 0, 0.6);
      D(0.33, 0.26, 0.1, 0, 0.55);
      D(0.67, 0.26, 0.1, 1, 0.45);
      D(0.33, 0.74, 0.1, 0, 0.55);
      D(0.67, 0.74, 0.1, 0, 0.55);
    },
  },
  "login-form": {
    pigments: ["cer", "rose"],
    // freeze the card itself: the pour banks along its edges
    verbs: (wc) => wc.mask(0.34, 0.26, 0.32, 0.48),
    paint(wc, D) {
      // a ring of pours hugging the card, so the surround merges
      D(0.3, 0.5, 0.16, 0, 0.65);
      D(0.7, 0.5, 0.16, 0, 0.65);
      D(0.5, 0.18, 0.14, 0, 0.6);
      D(0.5, 0.82, 0.14, 0, 0.6);
      D(0.32, 0.24, 0.1, 0, 0.55);
      D(0.68, 0.24, 0.1, 0, 0.55);
      D(0.32, 0.76, 0.1, 0, 0.55);
      D(0.68, 0.76, 0.1, 1, 0.45);
    },
  },
  distillery: {
    // the chromatography story on one sheet: mud above, the warm and
    // cool fractions below it, twelve pure pigments along the foot
    pigments: ["cy", "hansa", "or", "cr", "ind", "umb",
      "rose", "lilac", "ultra", "cer", "phth", "hook"],
    paint(wc, D, L, ar) {
      for (let i = 0; i < 26; i++) {
        const x = 0.14 + Math.random() * 0.72, y = 0.1 + Math.random() * 0.1;
        for (let k = 0; k < 12; k++)
          if (Math.random() < 0.6) D(x, y, 0.028, k, 0.1);
      }
      for (let k = 0; k < 6; k++) {
        D(0.28 + (Math.random() - 0.5) * 0.1, 0.46 + (Math.random() - 0.5) * 0.1, 0.05, k, 0.5);
        D(0.72 + (Math.random() - 0.5) * 0.1, 0.46 + (Math.random() - 0.5) * 0.1, 0.05, k + 6, 0.5);
      }
      for (let k = 0; k < 12; k++)
        D((k + 0.5) / 12, 0.82, 0.032, k, 0.9);
    },
  },
  pearl: {
    // a pearl in a dark field; the glint is a mask knockout — reserved
    // paper, never painted, like the demo's reserved lights
    pigments: ["umb", "ultra", "phth", "cer", "rose"],
    verbs: (wc) => {
      const cx = 300, cy = 92, r = 7;
      wc.maskPath(
        "M" + (cx + r) + " " + cy +
        " A" + r + " " + r + " 0 1 0 " + (cx - r) + " " + cy +
        " A" + r + " " + r + " 0 1 0 " + (cx + r) + " " + cy + " Z",
        { viewBox: [480, 270] },
      );
    },
    paint(wc, D, L, ar) {
      // the dark field: overlapping washes on a jittered grid, thinning
      // to a halo around the pearl
      for (let gy = 0; gy <= 6; gy++)
        for (let gx = 0; gx <= 10; gx++) {
          const x = gx / 10 + (Math.random() - 0.5) * 0.06;
          const y = gy / 6 + (Math.random() - 0.5) * 0.1;
          const d = Math.hypot((x - 0.625) / 1.8, y - 0.34);
          const near = Math.max(0, 1 - d / 0.26);
          const f = 1 - near * 0.92; // the field parts around the pearl
          if (f < 0.12) continue;
          D(x, y, 0.1, 0, 0.5 * f);
          D(x, y, 0.085, 1, 0.42 * f);
          if ((gx + gy) % 3 === 0) D(x, y, 0.07, 2, 0.22 * f);
        }
      // the pearl: a cool sphere, mostly reflected light
      D(0.625, 0.35, 0.06, 3, 0.5);
      D(0.628, 0.37, 0.05, 1, 0.45);
      D(0.618, 0.3, 0.035, 4, 0.25);
      D(0.628, 0.44, 0.04, 3, 0.3); // reflected light from below
      D(0.645, 0.39, 0.03, 0, 0.4); // the shadowed turn
      D(0.625, 0.35, 0.02, 1, 0.5); // a dense heart behind the glint
    },
  },
  "dot-wells": {
    pigments: ["ultra", "rose"],
    verbs: (wc) => {
      // the sheet is masked everywhere except the dots
      let d = "";
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 5; c++) {
          const cx = 80 + c * 40, cy = 55 + r * 35;
          d += "M" + (cx + 11) + " " + cy +
            " A11 11 0 1 0 " + (cx - 11) + " " + cy +
            " A11 11 0 1 0 " + (cx + 11) + " " + cy + " Z ";
        }
      wc.maskPath(d, { viewBox: [320, 180], invert: true });
    },
    paint(wc, D) {
      D(0.42, 0.45, 0.2, 0, 0.95); // one pour fills many wells
      D(0.65, 0.68, 0.12, 1, 0.85);
    },
  },
  "service-blueprint": {
    pigments: ["cer", "cr", "umb"],
    paint(wc, D, L) {
      for (const y of [0.28, 0.44, 0.6, 0.76])
        L(0.08, y, 0.92, y, 2, 0.0045, 0.35); // the lanes
      L(0.47, 0.18, 0.47, 0.86, 0, 0.065, 0.5); // the focused column
      D(0.3, 0.37, 0.024, 1, 0.8); // pain-point flags
      D(0.68, 0.53, 0.024, 1, 0.8);
    },
  },
  "cookie-tin": {
    // four cookies off the demo's tray: chip, crinkle, jam star, sugar tree
    pigments: ["hansa", "umb", "rose", "phth", "blk", "wht", "cr"],
    bake: { wait: 9000 },
    paint(wc, D, L, ar) {
      const disc = (cx, cy, R, body) => {
        body(cx, cy, R);
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2 + cx * 9; // wobbled edge
          body(cx + Math.cos(a) * R * 0.62 * ar, cy + Math.sin(a) * R * 0.62, R * 0.45);
        }
      };
      // chocolate chip
      disc(0.22, 0.34, 0.16, (x, y, r) => { D(x, y, r, 0, 0.6); D(x, y, r * 0.9, 1, 0.26); });
      for (const [a, d] of [[0.3, 0.5], [2.2, 0.6], [3.9, 0.35], [5.1, 0.55]])
        D(0.22 + Math.cos(a) * 0.16 * d * ar, 0.34 + Math.sin(a) * 0.16 * d, 0.022, 4, 0.8);
      // crinkle: dark dough, white coat, cracked back open
      disc(0.62, 0.3, 0.15, (x, y, r) => { D(x, y, r, 1, 0.5); D(x, y, r * 0.9, 4, 0.3); });
      disc(0.62, 0.3, 0.12, (x, y, r) => D(x, y, r, 5, 1.2));
      L(0.57, 0.24, 0.65, 0.33, 1, 0.012, 0.9);
      L(0.65, 0.33, 0.6, 0.4, 4, 0.008, 0.7);
      L(0.6, 0.19, 0.64, 0.27, 4, 0.008, 0.6);
      // jam star
      disc(0.42, 0.72, 0.16, (x, y, r) => {
        D(x, y, r, 0, 0.35); D(x, y, r, 5, 0.3); D(x, y, r * 0.95, 1, 0.12);
      });
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
        D(0.42 + Math.cos(a) * 0.07 * ar, 0.72 + Math.sin(a) * 0.07, 0.03, 2, 1.1);
      }
      D(0.42, 0.72, 0.045, 2, 1.2);
      D(0.42, 0.72, 0.03, 6, 0.6);
      // the iced tree slice
      disc(0.84, 0.64, 0.16, (x, y, r) => { D(x, y, r, 5, 0.5); D(x, y, r, 0, 0.16); });
      let sign = 1, lx = 0.84, ly = 0.55;
      for (let r2 = 1; r2 <= 4; r2++) {
        const t = r2 / 4, x2 = 0.84 + sign * 0.075 * t * ar, y2 = 0.55 + 0.2 * t;
        L(lx, ly, x2, y2, 3, 0.012, 0.85);
        lx = x2; ly = y2; sign = -sign;
      }
      L(0.84, 0.75, 0.84, 0.79, 1, 0.012, 0.7);
    },
  },
  stamp: {
    // the rubber-stamp demo distilled: a three-stripe pad with the
    // flower bitten out of it (the die drank here), the print it paid
    // for, and the spent ghost of the second strike
    pigments: ["rose", "hansa", "ultra"],
    bake: { wait: 6000 },
    paint(wc, D, L, ar) {
      for (const [y, ch] of [[0.3, 0], [0.5, 1], [0.7, 2]])
        L(0.07, y, 0.4, y, ch, 0.085, 0.9); // the pad
      wc.dry(); // set the felt, or the stripes flow back into the bite
      const bite = (x, y, nr) => {
        wc.lift(x, y, nr, 0.6);
        wc.blot(x, y, nr, 0.8);
        wc.blot(x, y, nr, 0.7);
      };
      const cx = 0.235, R = 0.165;
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 3;
        bite(cx + Math.cos(a) * R * ar, 0.5 + Math.sin(a) * R, 0.05);
      }
      bite(cx, 0.5, 0.046);
      // the print wears the stripes the die drank
      const flower = (px, R2, nr, s) => {
        for (let k = 0; k < 6; k++) {
          const a = -Math.PI / 2 + (k * Math.PI) / 3;
          const x = px + Math.cos(a) * R2 * ar, y = 0.5 + Math.sin(a) * R2;
          const ch = y < 0.42 ? 0 : y > 0.58 ? 2 : 1;
          D(x, y, nr, ch, s);
        }
        D(px, 0.5, nr * 0.85, 1, s * 0.9);
      };
      flower(0.62, 0.165, 0.05, 0.85);
      flower(0.86, 0.12, 0.036, 0.3); // the ghost
    },
  },
  // ---- the bloom suite: three separate clickable plates ----
  // Shared vocabulary, after tmp/peony-bloom-12fps.webm: a small saturated
  // flower on a long thin kinked stem with node bumps, petals as discrete
  // loaded strokes with bulbous tips, paper showing between them. They
  // bake with fast evaporation and a short wet phase because the 12fps
  // demo dries each frame almost immediately — that crispness is the look.
  "bloom-i": {
    pigments: ["rose", "cr", "hook", "cy"],
    bake: { wait: 3500 },
    verbs: (wc) => wc.evaporation(2.2),
    paint(wc, D, L, ar) {
      const { stem, petal, up } = bloomKit(D, L, ar);
      // the bud: a tight crimson cup on a long stem
      stem(0.5, 0.38, 0.06);
      petal(0.5, 0.38, up, 0.12, 1, 0.95, 1.1);
      petal(0.5, 0.38, up - 0.28, 0.1, 1, 0.9, 1.1);
      petal(0.5, 0.38, up + 0.28, 0.1, 0, 0.9, 1.1);
      D(0.5, 0.38, 0.024, 1, 0.95); // the loaded heel
      D(0.5, 0.42, 0.018, 2, 0.8); // the sepal cradles it
    },
  },
  "bloom-ii": {
    pigments: ["rose", "cr", "hook", "cy"],
    bake: { wait: 3500 },
    verbs: (wc) => wc.evaporation(2.2),
    paint(wc, D, L, ar) {
      const { stem, petal, up } = bloomKit(D, L, ar);
      // half open: the cup fans wide, light finds the tips
      stem(0.5, 0.36, -0.05);
      for (const [a, len, ch, s] of [
        [up, 0.2, 0, 0.9],
        [up - 0.55, 0.18, 1, 0.9],
        [up + 0.55, 0.18, 1, 0.9],
        [up - 1.1, 0.15, 0, 0.8],
        [up + 1.1, 0.15, 0, 0.8],
        [up - 0.25, 0.17, 1, 0.7],
      ])
        petal(0.5, 0.36, a, len, ch, s, 1.3);
      D(0.5, 0.375, 0.026, 3, 0.9); // the heart shows
      D(0.5, 0.37, 0.02, 1, 0.9);
    },
  },
  "bloom-iii": {
    pigments: ["rose", "cr", "hook", "cy"],
    bake: { wait: 3500 },
    verbs: (wc) => wc.evaporation(2.2),
    paint(wc, D, L, ar) {
      const { stem, petal, up } = bloomKit(D, L, ar);
      // full bloom: a pompon of rings, dark at the heart
      stem(0.5, 0.5, 0.07);
      const fx = 0.5, fy = 0.38;
      for (let ring = 0; ring < 3; ring++) {
        const n = 8 + ring * 4,
          R0 = 0.05 + ring * 0.07,
          len = 0.075 + ring * 0.02;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + ring * 0.45;
          petal(
            fx + Math.cos(a) * R0 * ar,
            fy + Math.sin(a) * R0,
            a,
            len,
            ring === 0 || i % 3 === 0 ? 1 : 0,
            0.92 - ring * 0.12,
            1.2,
          );
        }
      }
      D(fx, fy, 0.036, 1, 1.0); // the dark heart
      D(fx, fy, 0.02, 3, 0.85);
    },
  },
};
window.__R = { S, RECIPES };
`;

// ---- the bake harness --------------------------------------------------
const MIME = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/gen.html") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    return;
  }
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[path.extname(f)] || "application/octet-stream",
  });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({
  viewport: { width: 1100, height: 700 },
  deviceScaleFactor: 1,
});
page.on("pageerror", (e) => console.log("PAGEERROR", String(e)));
await page.goto(origin + "/gen.html");
await page.addScriptTag({ content: RECIPES_SRC });
await page.addScriptTag({
  content: `
window.genPlate = async (name) => {
  const { Washes } = await import('/engine/src/index.js');
  const { S, RECIPES } = window.__R;
  const r = RECIPES[name];
  const bake = r.bake || {};
  const w = bake.width || 480, h = bake.height || 270;
  const host = document.createElement('div');
  host.style.cssText = 'width:' + w + 'px;height:' + h + 'px;position:fixed;left:0;top:0;';
  document.body.appendChild(host);
  const wc = await Washes.createAsync(host, {
    pointer: false, opaque: true, loader: false,
    pigments: r.pigments.map((k) => S[k]),
    scale: bake.scale || 1,
    canvasScale: 2, // bake at 2x for retina
    ...(r.opts || {}),
  });
  wc.paperColor('#fffcf4'); // = --plate
  wc.maskTint(false);
  wc.edgeDarkening(true);
  wc.run('until-dry');
  if (r.verbs) r.verbs(wc);
  const D = (x, y, nr, ch, s) => wc.paint(x, y, nr, ch, s);
  const L = (x0, y0, x1, y1, ch, nr, s) =>
    wc.line(x0, y0, x1, y1, { pigment: ch, nradius: nr, strength: s });
  r.paint(wc, D, L, host.clientHeight / Math.max(1, host.clientWidth));
  await new Promise((res) => setTimeout(res, bake.wait || 12000)); // the water works
  wc.dry();
  await new Promise((res) => setTimeout(res, 700)); // one settled render
  const url = host.querySelector('canvas').toDataURL('image/png');
  try { wc.destroy && wc.destroy(); } catch (_) {}
  host.remove();
  return url;
};`,
});

const only = process.argv.slice(2); // optionally bake a subset by name
const names = (
  await page.evaluate(() => Object.keys(window.__R.RECIPES))
).filter((n) => !only.length || only.includes(n));
console.log("baking:", names.join(", "));
for (const name of names) {
  const dataUrl = await page.evaluate((n) => window.genPlate(n), name);
  const buf = Buffer.from(dataUrl.split(",")[1], "base64");
  fs.writeFileSync(path.join(HERE, name + ".png"), buf);
  console.log(" ", name, Math.round(buf.length / 1024) + "KB");
}
await browser.close();
server.close();
console.log("done →", HERE);
