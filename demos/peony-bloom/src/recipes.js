// recipes.js — how each species is painted in Washes: its four library
// pigments (= the sheet's channels), per-whorl mix weights, dosage knobs, and
// the fixed painter camera the flower is projected through. Shared by the
// bloom-painting page and the frame-by-frame animation page.
//
// base = stroke strength; rimFade = how hard a petal pales toward its rim;
// whorlDim = how much lighter INNER whorls paint (every petal's heel lands
// near the flower's center, so without it ninety heels stack into mud);
// rimThr = paint petal BODIES faintly and save pigment for the rim arcs
// (the watercolorist's ranunculus is rings, not a filled cup).
export const RECIPES = {
  peony: {
    pigments: ['quinacridone-rose', 'cadmium-red', 'hansa-yellow', 'hookers-green'],
    // side-on: the peony spreads, so its profile reads as petals
    cam: { pos: [0.42, 1.5, 3.1], look: [0, 0.95, 0] },
    green: 3, base: 0.42, rimFade: 0.65, whorlDim: 0.4,
    whorl: (wi, n) => {
      const d = n < 2 ? 0 : wi / (n - 1); // 0 outer → 1 inner
      return [0.5 + 0.35 * d, 0.06 + 0.22 * d, 0.1 - 0.04 * d, 0];
    },
  },
  ranunculus: {
    pigments: ['brilliant-orange', 'cadmium-red', 'cadmium-yellow', 'hookers-green'],
    // steep look-down: side-on this closed bowl projects every petal into one
    // lens and paints a solid cup; from above the concentric swirl shows
    cam: { pos: [0.1, 3.3, 0.75], look: [0, 1.05, 0] },
    green: 3, base: 0.34, rimFade: 0.5, whorlDim: 0.6, rimThr: 0.45,
    whorl: (wi, n) => {
      const d = n < 2 ? 0 : wi / (n - 1);
      return [0.52 + 0.32 * d, 0.05 + 0.3 * d, 0.3 - 0.12 * d, 0];
    },
  },
};
