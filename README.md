# Washes

An interactive watercolor simulation for the browser — a three-layer fluid,
pigment, and paper model with Kubelka–Munk optical compositing, built on
Curtis et al.'s 1997 SIGGRAPH paper *Computer-Generated Watercolor*.

**Live site:** <https://castavridis.github.io/washes-js/> — the landing page
links to everything below. The flagship demo is the
[playground](demos/playground.html) (demo v1.0.22 — loads the live engine build).

## Layout

| Path | What it is |
|---|---|
| `index.html` | Landing page (GitHub Pages entry) — a live, paintable engine hero plus navigation |
| `demos/` | `playground.html` (the full instrument, with built-in docs + changelog) · `snake.html` ("Serpentine") · `mask-reveal.html` ("Develop") · `washes-lab.html` (the sim as live texture on a 3D sheet, react-three-fiber) · `washes-physics.html` (rigid bodies painting wet paper, matter.js) · `glaze.html` ("Glazing" — mixed vs `layering: 'glaze'`, side by side) · `glaze-gravity.html` (the same pair hung upright with `runs: true` — strokes drip) · `glaze-outward.html` (pulled outward from the centre — rings drip in every direction; all three share `glaze-demo.js`) · `pigment-library.html` (the 12 measured Curtis pigments, a lab) · `paintbench.html` (skeuomorphic bench — rapier solid bodies, Ball mode) · `mobile.html` (phone painting: palm/pressure/gyro) · `peony-bloom.html` / `peony-washes.html` / `peony-anim.html` (a 3D bloom, painted — scene study, per-petal watercolor, 12 fps painted film) · `cube-washes.html` (the cube mirror — a live watercolor of what you're looking at) |
| `engine/` | The `washes` npm-shaped package, v2.6.2 — `src/` (core, GPU sim, worker host/client, timeline sidecar, typings, shaders), `tests/`, `dist/washes.standalone.js` for classic script tags |
| `presets/` | Saved brush/palette modules (`rainbow-spray`, `reveal-blue`) |
| `showcase/` | Finished pieces: `pages/` (GRAIN, Surfacing, VANTAGE) · `studio/` (six brand studies) · `personality/` (ten temperament studies) · `labs/` (physics + experiments) |
| `reference/papers/` | Seven interactive explainers of the papers the engine is built on |
| `docs/` | Roadmap (annotated with shipped status), backdrop-compositing scope, bundle-QA record (`FIXES.md`), CPU→GPU migration scaffold |
| `archive/` | Dated snapshots: original bundles + conversation transcripts (`26-5-21`), the source ZIPs (`26-7-12`), the 3D-demos ZIP (`26-7-13`), and `versions/` — runnable snapshots of watercolor v0.1 → v1.0 and washes v0.61 → v0.98 |

## Two changelogs, by design

- **`engine/CHANGELOG.md`** tracks the engine package (0.98.0 → 2.6.2).
- **The playground's in-app changelog** (docs panel) tracks the demo itself
  (v0.1 → v1.0.25). Since v1.0.18 the playground — and every demo and
  showcase page — loads the live engine build
  (`engine/dist/washes.standalone.js`), so engine releases reach the pages
  without re-embedding; demo releases now cover the pages' own behavior.

## Using the engine

```js
// ESM / bundlers
import { Washes } from './engine/src/index.js';
const wc = Washes.create(host, { pigments: [{ color: '#2f6fb0' }] });
wc.paint(0.5, 0.5, 0.06, 'blue', 0.8);   // v2: normalized coords
```

```html
<!-- classic script tag -->
<script src="engine/dist/washes.standalone.js"></script>
<script> const wc = Washes.create(host); </script>
```

Optional entry points: `washes/gpu-sim` (WebGL2 backend, opt-in via
`create(el, { gpu: true })`) and `washes/timeline` (declarative stroke
choreography). See [`engine/README.md`](engine/README.md).

## Tests

```bash
cd engine
npm test                     # regression harness (headless CPU path)
npm run test:texture-parity  # CPU/GPU texture-deposit parity (12 checks)
node scripts/build-standalone.cjs   # regenerate dist/washes.standalone.js
```

## License

MIT — see [`engine/LICENSE`](engine/LICENSE). Cite via
[`engine/CITATION.cff`](engine/CITATION.cff).
