# Changelog

All notable changes to **washes** are documented here. Dates are ISO 8601.

## [Unreleased]

**The LBNL pair — the library's first true black and body-color
white.** `pigmentLibrary()` grows from 12 records to 14: two pigments
derived from the LBNL Pigment Database (Levinson, Berdahl & Akbari,
*Solar Energy Materials & Solar Cells* 89(4), 2005; coolcolors.lbl.gov).
K and S are the database's measured Kubelka-Munk spectra, band-averaged
per RGB channel and scaled by each masstone's film thickness so they
land in the same per-layer units as the Curtis records (cross-check:
digitized the same way, LBNL's cobalt chromite blue lands within ~15%
of Curtis's cerulean on the shared channels). ρ/ω/γ are not in the
LBNL data and are assigned from documented watercolor behavior.

### Added
- **`ivory-black`** (PBk 9 bone black, LBNL B02) — a soft, warm,
  granulating black; near-zero scattering, K rising toward blue, so
  thin washes tint warm gray.
- **`titanium-white`** (PW 6 rutile, LBNL W03) — the library's first true
  body-color white: K ≈ 0, S an order of magnitude past every Curtis
  pigment (blue-heavy, Mie-real). On dark paper it is the light source.

The Curtis dozen (rows a–l) is untouched — slugs, order, values — so
existing palettes, goldens and saved states are unaffected. The
pigment-library lab (`demos/pigment-library.html`) shows the full 14 and
gains a "the LBNL pair" preset.

**`stirLine()` — velocity along a segment.** Velocity injection was
per-region only (`stir()` one dab at a time); a stroke or a marbling comb
meant interpolating dabs by hand in host code. `stirLine()` does the
interpolation in the engine.

### Added
- **`stirLine(nx0, ny0, nx1, ny1, vx, vy, nradius?)`** — inject velocity
  `(vx, vy)` at points interpolated along the segment `(nx0,ny0)`→`(nx1,ny1)`,
  spaced about one radius apart so the line is continuous. Normalized
  coords; `nradius` a fraction of the smaller side (default 0.03); `vx`/`vy`
  pass through unchanged. Chains like any v2 setter. The building block for
  marbling rakes, combs, and scripted flow fields (a one-tine rake is a
  stylus; a row of them is a comb).
- **`grid.stirLine(gx0, gy0, gx1, gy1, vx, vy, gridRadius?)`** — the
  cell-space twin, for pieces that think in grid units.
- `tests/api-v2-additive.test.mjs` covers both: existence, chaining, the
  velocity actually landing along the segment, and no `stirLineNorm` leak.

### Notes
- Strong sweeps (high `|vx,vy|`) still want `advectionMode('semilag')` to
  avoid the cardinal-cross artifact, exactly as with `stir()`.

### Demos & pages
- **The Pearl** (`demos/pearl.html`) grew from one hand-tuned portrait
  into a studio: a reference shelf of models (Vermeer scan, Van Gogh,
  LeWitt, a photograph, or one of yours), a generic painter that plans
  passages by k-means and solves every two-pigment recipe from the
  image — the solver dilutes each candidate toward paper to the
  target's luma and the winning dilution rides along as the brush
  load — five techniques (watercolour, oil, trichrome, a four-plate
  CMYK process print, and a rubber-stamp press built on
  `paintImage()`), tempo controls (the simulation always runs at full
  rate; a faster sitting only shortens the painter's pauses), a
  fine-tipped pen for the drawing pass that rides edge ridges instead
  of breaking on them, and "the vermeer card" — the original
  hand-tuned reading kept as a toggle. First demo to paint with the
  LBNL pair: ivory-black keys the process print and anchors solved
  darks; titanium-white cuts the oil dead colour and paints the oil
  lights as bodycolour.
- **The rubber stamp** (`demos/stamp.html`): a pad sim and a sheet
  sim with a die between them — the rubber really carries sampled
  pigment from pad to paper, prints ghost with every press, and blots
  back onto the felt.
- **The cookie tin** (`demos/cookies.html`): four seeded holiday
  recipes on one 8-channel sheet; the star stencil is `maskPath()`
  jam, a bite is `lift()`.
- **The mixing palette** (`demos/mixing-palette.html`, plus the
  paintbench's porcelain palette): wells, a rag, an eyedropper that
  lifts blends back onto the brush, pre-mixed deposit, tilt-the-desk
  gravity.
- **The gravity cube** (`demos/cube-gravity.html`): six live sheets
  are the faces of a cube; tip it and each face feels gravity in its
  own frame, paint pouring over the edges onto the neighbour.
- **The distillery** (`demos/distillery.html`): watercolor
  chromatography.
- **The landing page**: the hero now presses a ground of ghost
  flower stamps (the rubber-stamp demo's six-petal die) beneath every
  bloom generation; the gravity cube is seated in the Paintings wall
  with its own engine-baked plate.

## [2.6.2] — 2026-12-08

**The GPU sim goes N-channel — any palette length runs on the GPU**
(docs/GPU_N_CHANNELS_PLAN.md). `initGpuSim(gl, GW, GH, CH?)` builds a
handle for the palette's channel count: channels live in P = ceil(CH/4)
RGBA *plane groups* (channel k at plane k >> 2, component k & 3), the
mask moves out of deposit.a into its own texture and the glaze re-wet
arm out of fixedTop.a the same way, and the fused MRT passes split into
per-group passes that replay the identical per-cell math (the CH = 3
pipeline was held bit-identical through the restructuring against a
captured fixture before the channel count was allowed to vary). Settle's
cross-channel sums bind every plane group; left-to-right lane order
keeps the zero padding at exactly +0.0. The WebGL render shader is now
generated per channel count (`uPigK[CH]`/`uPigS[CH]`, one sampler pair
per plane group) and rebuilds itself when `palette()` changes CH, so
`webgl(true)` works at any palette length. `gpu: true` now creates its
handle **on the render context** and composites the sim textures
straight into the render pass — fixing the 1.0.1 "flat fill" incident
(the old own-context handle could never feed the renderer) — and the
handle survives `palette()` and quality/scale rescales by being rebuilt
at the new geometry (externally attached handles fall back to the CPU
sim with a warning; `gpuSim(handle)` refuses a handle whose `channels`
or grid don't match). The GPU brush pass now doses exactly like the CPU
core (deposit `strength·f2` into suspension only, proportional water
lift with the 0.001 floor, strength-free 0.22·f2 lift blot, additive
wet with the 1.0 cap) and a frame's stamp queue flushes in 32-stamp
chunks instead of silently dropping the 33rd. The handle's state
contract is now the group shape (`pigment`/`deposit`/bands as arrays of
plane buffers, mask and arm their own planes); 3-channel handles still
accept the legacy interleaved shape. Covered by
`tests/browser/nch-gpu.spec.mjs` — CH = 5 and CH = 12 paint one dab
cluster per channel on CPU and `gpu: true` instances and match
per-channel mass within 10% (measured ≤ 1.2%) and centroids within
0.02, plus a CH = 5 GPU glaze retention scenario — and the updated
`tests/glaze-gpu-parity.test.mjs` anchors / `tests/gpu-sync.test.cjs`
whole-core guard.

### Demos & pages

The 2.6 arc also grew the repo's demo pages (engine-adjacent, outside the
npm package):

- **Paintbench physics** (`demos/paintbench.html`): the bench becomes a
  rapier scene — a knockable water glass whose real spill wets the sheet,
  bristle squash→splay feedback, cakes that hold an inch of pigment and
  hollow out with use, and ⚪ Ball mode — the easel on a ball joint, the
  board as its own bubble level.
- **Mobile painting** (`demos/mobile.html`, `demos/mobile-paint.js`):
  palm rejection, pointer pressure, gyro tilt, and an auto-lite preset
  ladder for phones.
- **The peony suite**: `demos/peony-bloom.html` (a procedural peony and
  ranunculus unfurl in a lit 3D world), `demos/peony-washes.html` (the 3D
  rig drives per-petal watercolor strokes — Washes as the renderer), and
  `demos/peony-anim.html` (a 12 fps painted animation, one fresh painting
  per frame, with paint-from-my-view and record-a-performance).
- **The cube mirror** (`demos/cube-washes.html`): a live continuous
  watercolor of a 6-color lit cube over a sharp horizon — 8 channels,
  ~5 paintings/sec, six style presets (drippy included), wet-physics
  toggles.
- The landing page's demo cards link the four new pages, and the
  playground's in-page changelog advances to v1.0.25.

## [2.6.1] — 2026-12-08

**Worker mode — the whole engine off the main thread.** `washes/worker-host`
exports `createWorkerWashes(targetEl, options)`: it mounts a canvas exactly
like `create()`, transfers it to a module worker
(`transferControlToOffscreen()`), and runs a COMPLETE engine instance there
— sim, verbs, KM render, paper generation. No pixel data ever crosses the
thread boundary (the compositor picks frames up from the worker's
rendering), so a 12-channel painting can take its ~50ms frames without the
page dropping one: scrolling and typing stay at full rate however hard the
sheet works. The returned proxy is async, stated honestly: `call('verb',
…)` resolves the return value (chainable verbs resolve the proxy, so
`await wc.call('dry')` works; synchronous chaining can't), `grid('paint',
…)` reaches the cell-space surface, bare `wc.paint(…)` posts
fire-and-forget in order, `wc.channels$()` awaits, `on(name, cb)` crosses
engine events back. Pointer input forwards as `stroke()`/`penUp()` (off
with `pointer: false`); `exportImage` and the DOM overlays (wetness
heatmap, cursor preview) don't exist worker-side. Engine hook:
`create({ displayCanvas })` renders into a provided (Offscreen)Canvas
instead of making one. The worker half is `washes/worker-client`, which
runs identically under node worker_threads — covered headlessly by
`tests/worker-host.test.mjs` (`npm run test:worker-host`: boot, RPC
contract, the worker's own loop advancing the sim, events, pointer
forwarding, teardown) and in a real browser by
`tests/browser/worker-mode.spec.mjs` (module worker + OffscreenCanvas:
painted pixels reach the screen, a real pointer drag strokes through the
proxy). The sim-only `washes/worker-backend` (SimBackend protocol) remains
for batch pipelines. Also fixed here: the sim worker's `upload` now
re-scans channel activity, matching the host's loadState policy.

**`adaptiveSteps(x)` — drop to one simStep per frame under load.** The
loop classically runs two simSteps per rAF; on a machine (or a channel
count) that can't carry that, the page janks. With the governor on
(`adaptiveSteps(true)`, or the `create()` option), sustained over-budget
frame intervals (>~26ms) halve the step count and sustained cheap busy
time (<~11ms) restores it — water moves at half speed for a moment instead
of the frame stuttering. Unlike `autoPerf` nothing is reallocated or
rescaled (no rebuild hitch, the painting is untouched), so the two
governors compose; CPU sim backend only. `stepsPerFrame()` reads the
current count; `on('simsteps')` reports shifts. Default off. Covered by
`tests/adaptive-steps.test.mjs` (`npm run test:adaptive`), which drives
the render loop by hand on a settable clock.

**Perf: channel-activity skip — unpainted channels cost nothing.** A
12-channel palette used to pay 12-channel prices in every per-cell pass
even when the painting only ever touched three pigments: each of the ~45
generic channel loops (advection, transfer, evaporation, settle, runs,
beading, stamps, drains) swept every plane, zeros included, and the
N-channel KM render mixed all CH entries per pixel. The sim core now keeps
an active-channel list — a channel joins it when a stamp or a state load
can deposit into it, and `refreshBindings`/`loadState` re-scan the planes —
and the hot loops iterate only that list. Skipping an all-zero plane is a
no-op by IEEE float identity (sums gain exactly +0.0, writes re-write 0),
so the output is BIT-IDENTICAL, not merely close; at CH === 3 every channel
stays pinned active (the classic surface has legacy direct-plane writers
and nothing to gain). The N-channel render also hoists the pigments' K/S
into flat arrays per render (`PIGMENTS[k].K[c]` chased two objects per term
in the hottest call) and skips channels absent from the cell's film. At the
landing hero's scale (550×310 grid, 12-channel palette, 3 painted), a
simStep drops ~43 → ~24 ms and a full render ~33 → ~10 ms — within ~25% of
the 3-channel engine. Core API: `markChannelActive(k)`,
`recomputeChannelActivity()`, `channelActivity()`; test valve
`forceAllChannels` (bindings / `create()` option) pins every channel active
the way `forceGenericCh` pins the generic branches. Covered by
`tests/channel-activity.test.mjs` (`npm run test:activity`): a sparse
12-channel scenario — 200 scripted simSteps with runs, beading, gravity,
glaze and a mid-run settle, plus a host-level verb scenario — proves every
field and every rendered pixel bit-identical with the skip on and off.

**Perf: the fade pass joins the skip, and fade-off / clearPaint() shed
dead channels.** Two gaps in the activity story. First, `fadeStep` — the
critically-damped spring over `d[]` plus the exponential over the glaze
bands, the heaviest recurring full-grid pass in any dissolve loop — still
walked all CH channels per cell; it now iterates the active list like
every other generic loop (an inactive channel's planes are zero with the
spring at rest, so the skip is bit-identical), and `coverage()` does the
same (each skipped term adds exactly +0.0 in the same order, so the counts
can't move). Second, the activity flags only ever GREW during a run: a
regenerating host that paints, dissolves and repaints — the landing hero's
grow→dissolve→regrow cycle, which swaps premix palettes by local hour —
converged on every-channel-active over a long session even though the
spring snaps fully-faded cells back to exact zeros. `fadePainting(off)`
and `clearPaint()` are now shed points: each re-censuses the planes
(`recomputeChannelActivity`), so channels whose paint has fully faded or
been cleared leave the list and stop costing sim + render, until a new
stamp re-marks them. The hero already calls `fadePainting(0)` at the end
of every dissolve, so it gets the shed for free: a long session now pays
for the pigments still on the sheet, not the union of everything ever
painted. Extends `tests/channel-activity.test.mjs`: an rAF-driven fade
scenario (spring + glaze branches) proves bit-identity with the skip on
and off, and an injected-probe scenario proves the shed (paint two
channels → fade to zero → `fadePainting(0)` lists none; a fresh stamp
re-marks; `clearPaint()` sheds everything).

**Perf: the fade tick renders only what faded, and `fadeStats()` makes
dissolve polling free.** The idle-sheet fade tick used to invalidate the
whole canvas and force a full render every ~6 frames (`setActiveRectFull()`
+ `render(true)`), even when the pass changed a corner — or nothing.
`fadeStep` is now one cell-major pass (same per-cell math in the same cell
visit order, so every value is bit-identical) that records the bounding box
of the cells it actually wrote; the loop marks just that box render-dirty
(the `_markRenderDirty` machinery from `dry()`) and skips the render
entirely when nothing faded. A sheet that has fully dissolved now costs the
tick nothing at all — and a mid-fade wet stroke no longer leaves stale
faded pixels outside the active rect, since the box rides the normal frame
render too. While it's at it, the pass counts the cells whose post-fade
deposit (+ glaze band) mass still exceeds `coverage()`'s default threshold:
`fadeStats()` returns `{ coverage, changed }` — the same number a
`coverage()` call right after the tick would compute, for free — or `null`
until the first pass of a fade session (suspended pigment isn't counted;
fade never reads it). Dissolve loops that polled `coverage()`'s full-grid
scan every few frames (the landing hero) now poll the byproduct. New
`tests/fade-stats.test.mjs` (`npm run test:fadestats`): stats equal
`coverage()` exactly on a settled scene, `changed` falls once the spring
snaps everything to zero, at-rest ticks push no frames, fresh paint
re-arms.

**Worker mode: `resize()` and `exportImage()` cross the boundary, and
`remeasure({ size })` sizes the unmeasurable.** The worker can't observe
the page's DOM, so host-size changes never reached it, and `exportImage`
needed `toDataURL`, which an OffscreenCanvas lacks. `wc.resize(width,
height)` now forwards the host's new CSS size (art-preserving remeasure;
resolves the new grid dims) and `wc.exportImage(opts)` resolves a Blob
rendered worker-side via `convertToBlob` (node workers reject cleanly
naming the need). Underneath, `remeasure({ size: { width, height } })` is
new engine surface: `createHeadless` pins `options.size` at create — the
instance window prefers the pin over the host rect, so no plain remeasure
could ever resize a headless instance — and the option updates the pin
before the preserving rebuild. `tests/worker-host.test.mjs` covers both
RPCs.

**The landing hero runs its engine in the worker.** `index.html` now boots
`createWorkerWashes` first — sim, KM render and paper generation leave the
main thread, frames reach the screen through the transferred
OffscreenCanvas — and falls back to the classic main-thread `createAsync`
where module workers or `transferControlToOffscreen` are missing (the host
carries `data-engine-mode="worker" | "main"`). The port removes every
synchronous read from the hot paths: the painter runs on the page's own
rAF clock instead of `onFrame`, the opening flourish is a page-side
arc-length stroke driver instead of the in-thread timeline sidecar, the
slug → channel map and brush radius are page-tracked, the dissolve phase
polls `fadeStats()` (null = keep dissolving) instead of scanning
`coverage()`, saves use the export RPC, and the ResizeObserver forwards
through `wc.resize()`. New `tests/browser/landing-hero.spec.mjs` proves it
in a real browser: worker boot + painted pixels, the main-thread fallback,
a drag + worker-rendered PNG download, and a quality switch that keeps the
painting. The boot ladder has a third rung: under `file://` (a
double-clicked index.html) BOTH dynamic `import()`s are CORS-blocked —
the worker host AND the ESM fallback — which killed the hero outright,
so that path now injects the classic standalone `<script>` (exempt from
CORS) and boots main-thread off its global; covered by a `file://` spec.

**Fixed: a quality/scale rescale blanked an N-channel painting until the
next stamp.** The rescale rebuild re-censuses channel activity inside
`refreshBindings` while the freshly reallocated planes are still all
zeros, then resamples the saved painting back in by direct plane writes
that no choke point sees. At CH > 3 that left every channel inactive, so
the render right after a `quality()`/`scale()` switch drew blank paper
and the painting only reappeared channel by channel as new stamps
re-marked them (on the landing hero: switch quality → canvas clears →
draw anywhere → the old painting pops back at the new resolution). The
rebuild now re-censuses after the restore. Present since the 2.6.1
activity skip; reproduced on the unfixed engine and covered by a new
rescale-survival check in `tests/channel-activity.test.mjs`.

**Fixed: `line()` left the shared pen down at its endpoint.** The verb
pen-upped only at its start, so after a `line()` the stroke chain sat at
(x1, y1) — and the next `strokeTo` from ANY driver interpolated a
spurious connecting stroke from there to its own position. On the
landing hero: drawing while the opening flourish's timeline was mid-
stroke stitched lines between the visitor's brush and the signature.
`line()` (grid and v2 surfaces) now lifts the pen when it returns — an
atomic down-stroke-up, as documented. As old as the verb itself; covered
by a pen-atomicity check in `tests/api-v2-additive.test.mjs`. No golden
or in-repo caller chained a stroke off a `line()`.

## [2.6.0] — 2026-12-05

**Fixed: destroy() no longer leaks the whole instance.** Every `create()`
started a ResizeObserver on the host element (the host-size safety watch),
but it lived in a local const that escaped nowhere — `destroy()` had no
handle and never disconnected it. Because the observer keeps observing the
host (which outlives the instance) and its callback closure retains the
whole createInstance scope — every N-sized Float32Array grid, the WebGL2
context, the GPU sim handle — nothing the instance owned became collectable
after `destroy()`. Each create/destroy cycle (SPA nav, hot-reload,
remounting hero) leaked a full instance. The observer is now held at
instance scope and disconnected in `destroy()`, which also frees GPU
resources it previously omitted: `gpuSimHandle.destroy()` and
`WEBGL_lose_context` on the render-path context (browsers cap live WebGL
contexts at ~16, so leaking one per cycle eventually throws on creation).
Re-applies the unmerged 2.3.1 fix to the 2.6 engine. Covered by
`tests/destroy-leak.test.mjs` (`npm run test:destroy-leak`), which installs
a tracking ResizeObserver and asserts every `observe()` is matched by a
`disconnect()` across repeated create/destroy cycles; it fails against the
pre-fix engine.

**Fixed: mask stamps render immediately.** `mask()`/`unmask()` (all entry
points through `maskRectDisplay`/`unmaskRectDisplay`) set mask cells but
never marked them render-dirty or woke the render loop, so the amber tint
only appeared on the next unrelated repaint. Both now mark the touched
region dirty and wake the canvas; rendered values are unchanged (goldens
bit-exact).

**`runFront(x)` — rounded run fronts.** With `runs` on, the advancing front
of a drip read as a growing wedge: a head streams `RUN_BEAD_SPEED` (95%) of
its free water into ONE cell a pass — nearly twice what the channel behind
feeds it (`RUN_STREAM`, 50%) — so the tip is permanently starved, the
driest, narrowest point of the run, a one-cell apex widening behind. A real
running bead is the opposite: the contact line advances slower than the
body feeds it, and water mounds into a bulb at the front. `runFront(x)`
(0..1, default 0 = byte-exact v2.4 runs, pinned by the equivalence
goldens) shapes the DRY-PAPER contact line three ways, each scaled
continuously by x: the head's tip speed slows toward `RUN_FRONT_TIP`, the
head pins until it holds `RUN_FRONT_GATE` of free water (the stream fills
a bulb behind the waiting contact line before it advances), and its push
lands as a cap — the picked receiver plus its two flanking octants at
`RUN_FRONT_SIDE` each — so the front is a rounded 3-cell arc, not a point.
Wet-into-wet flow (channels, beads inside a channel) is untouched. Mass-
conserving, mask-respecting, inert without `runs`; the cap split follows
every receiver rule of the main push (room, masks, no off-sheet flank
drain). Measured in the harness `runs` pattern: the standing column below
a fed blob widens from 1.2 to 5.1 cells at `runFront(1)`. Also a
`create()` option and a preset/state field. Covered by
`tests/runfront.test.mjs` (`npm run test:runfront`) and the harness
pattern's four new checks.

**`wetDarken(x)` — wet paper renders darker until it dries.** A render-only
knob (0..1, default 0 = off, bit-exact with previous output): wet cells
darken in proportion to their wetness — the way real paper darkens where it
is soaked — and the effect fades as the water evaporates, vanishing on
`dry()`. Applies to bare damp paper and painted cells alike, before the
mask tint, on the CPU render (both the 3-channel fast path and the generic
N-channel branch) and the WebGL render (new `uWetDarken` uniform) in the
same math. Also a `create()` option and a preset/state field; the setter
re-renders immediately. Covered by `tests/wet-darken.test.mjs`
(`npm run test:wetdarken`); the harness goldens pin the knob-off path.

**N simultaneous pigment channels: `palette()` length sets the count.**
The sim was hard-wired to exactly 3 pigment channels — a literal `3`
(usually hand-unrolled `g0/g1/g2`) through the core, codec, worker,
render, brushes and types. Now `palette(list)` accepts any length ≥ 1:
the list IS the channel roster, so `palette(pigmentLibrary().map(p =>
p.slug))` paints with all 12 Curtis pigments mixing in one wash.

Why trust it. The defaults are bit-exact by construction: the five
per-cell-per-frame hot bodies (transfer, glaze transfer, semi-Lagrangian
advect, pigment diffusion, evaporate) and the render loop keep their
original unrolled 3-channel code verbatim behind `CH === 3`, with generic
`k < CH` loops beside them — and a test-only `forceGenericCh` binding
proves the generic branches reproduce the frozen paths **bitwise** over
stamps, runs, beading and a glaze dry-down. Every equivalence and render
golden is unchanged. The GPU sim and WebGL render are still 3-channel:
at any other count they decline with a warning and the CPU paths carry
the sim (the `runs: true` rule), now without the stale-texture composite
bug (`useGpuSimComposite` checked only the handle) and the per-frame
`_buildGpuSimParams` crash-at-fewer/truncate-at-more latent bugs.

Costs, stated plainly: per-cell sim work is linear in the channel count,
and state memory is ≈ 12 B/cell/channel (+ 8 in glaze mode, + 4 with
fade) — a 12-pigment glaze+fade sheet at the default grid ≈ 155 MB vs
≈ 39 MB at 3.

### Fixed (post-merge)

- **Rainbow brush at > 3 channels painted black**: the CPU rainbow stamp
  still carried a literal `[w0, w1, w2]`, so the core read `weights[3..]`
  as `undefined` and NaN-poisoned the extra channels (NaN renders black).
  The stamp now carries a length-CH copy, and the pigment-panel rainbow
  swatch sweeps every channel hand-off (it also no longer crashes at
  fewer than 3). Regression-tested by painting the full rainbow cycle at
  CH=5 and demanding finite paint in every channel.

### Added

- `palette(list)` with any length ≥ 1 — grow appends empty channels
  (paint intact); shrink drops the removed channels' paint with a warning
  naming the mass; both leave the GPU paths fetch-first. `palette(null)`
  restores the stock 3. `palettechange` detail gains `channels`.
- `channels()` — the live channel count (member 129, api-surface enforced).
- `create({ pigments })` takes any length ≥ 1, resolved before the state
  arrays are sized — **fixes the crash** on fewer than 3 entries.
- `pigment(v)` validates channel indices (RangeError naming the count) —
  **fixes** `pigment(3)` crashing the CPU path / painting rainbow on GPU.
  The v1 index-3 → rainbow alias now applies only at 3 channels.
- `sample()` gains `channels: number[]` (all channels; `r/g/b` keep
  naming slots 0–2); `density`/`coverage` normalize by the live count.
- `pigments()` lists every channel + the named brushes; the rainbow brush
  cycles all channels (bitwise-identical cycle at 3); preset animations
  and washes follow the channel count.
- **`"washes-state@3"`**: N-channel snapshots carry the channel count,
  planar pigment/deposit planes, mask and re-wet-arm planes, and the
  resolved palette records. `loadState` accepts `@1/@2/@3`, resizing the
  instance as needed; 3-channel paintings keep writing `@1/@2`
  byte-identically.
- Worker backend and state codec speak the N-channel planar layout
  (worker bit-exact against the in-process core at N=5, glaze included).
- `demos/pigment-library.html`: dynamic palette slots, a "load all 12"
  pill, per-channel brush pills.
- Tests: `tests/n-channels.test.mjs` (10 sections: smoke N=1..12, resize
  semantics, API shapes, rainbow, gates + fetch-before-realloc, @3
  round-trips, worker parity, the forceGenericCh bitwise proof, perf
  smoke), wired into `prepublishOnly` and CI; CI also gains the
  previously-missing liftbead/beading/pigment-library steps.
- Types: `PigmentIndex` widens to `number`, `WashesStateSnapshotN`,
  `SampleResult.channels`, `channels()`; `pigments()` return type fixed.

Named follow-up: **gpu-sim N-channel blocks** — tile channels into
⌈CH/3⌉ RGB texture blocks so block 0 stays byte-identical at 3; glaze's
cross-channel sums via a reduce pre-pass; per-pass texture binding.
*Delivered in 2.6.2 — as ⌈CH/4⌉ RGBA plane groups rather than RGB
blocks, with the CH = 3 pipeline held bit-identical through the
restructuring.*

## [2.5.0] — 2026-12-05

**A named pigment library: all 12 measured formulae of Curtis et al. (1997) Figure 5.**
The sim has always painted with the paper's Quinacridone Rose, Hansa Yellow
and Cerulean Blue; the other nine pigments of the paper's palette — Indian
Red, Cadmium Yellow, Hookers Green, Burnt Umber, Cadmium Red, Brilliant
Orange, Phthalo Green, French Ultramarine, Interference Lilac — now ship
with it, each with its measured K/S per channel plus density ρ, staining ω
and granulation γ, loadable three at a time by name:
`palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow'])`.

Why. `palette()` could already take arbitrary `{color}` or `{K,S}` specs,
but a hex color inverts to a guessed K/S with fixed scattering — it can
match a hue, not a pigment. The paper's Figure 5 values are measured from
real paints: Burnt Umber's ω=9.3/γ=0.90 granulates *and* stains, Interference
Lilac scatters more than it absorbs in every channel (a mica paint that
shimmers on dark paper and vanishes on white). None of that falls out of a
hex code. The library's `cerulean-blue` carries the paper-authentic ω=1.0/
γ=0.31; the stock default's cerulean keeps its documented deviation (ω=5.0/
γ=0.75), so **defaults are bit-exact — no golden moved except the appended
`library-palette-paint` render scenario.** Mixbox's sibling dataset is
CC BY-NC and is not included; Figure 5 is the same Kubelka–Munk lineage,
MIT-compatible.

### Added

- `pigmentLibrary()` — the 12 `{ slug, name, K, S, density, staining, granulation }`
  records, deep-copied on every read.
- `palette()` now accepts bare strings — library slugs or display names,
  case-insensitive, mixed freely with spec objects. Resolved records carry
  their `slug` (else `null`); unknown names throw with the full slug roster.
- `pigmentColor(pigmentOrSlug, { thickness?, background? })` — KM-renders
  any pigment to a flat `'#rrggbb'` (default: saturated dried layer over the
  current paper). The swatch primitive for host UIs; reproduces the
  documented `#A50E53` stock-rose anchor exactly.
- `LibraryPigment` type; `PigmentRecord.slug`.
- `demos/pigment-library.html` — the library as an interactive lab: KM-real
  swatch cards with ρ/ω/γ meters, pick-3 palette slots, preset triads, a
  paint stage, and a dark-paper toggle for the Interference Lilac trick.
- Tests: `tests/pigment-library.test.mjs` (Figure 5 verbatim, copy
  discipline, name resolution, events, `pigmentColor` anchors) wired into
  `prepublishOnly`; the appended `library-palette-paint` render golden.
**Lift-off bead gather (`liftBead`).**
When a well-loaded brush lifts off real paper, the brush–paper meniscus
snaps and surface tension contracts the freed water bead inward —
suspended pigment rides the contraction and gathers at the centre of
the lift point. The engine modeled nothing at brush lift
(`pointerup`/`penUp()` only cleared flags), and its one rim mechanic,
edge darkening, pushes pigment the opposite way (out to the coffee-ring
edge). Opt-in: the default `liftBead(0)` is bit-exact with 2.4 (the
equivalence and render goldens are unchanged).

### Added
- **`create({ liftBead: x })`** and **`liftBead(x?)`** (getter /
  chainable setter, 0–1, default 0). At stroke end — pointer
  up/cancel/leave, or `penUp()` on the API path — the lift point becomes
  a **gravity well over the whole connected wet field**: a one-shot
  `'liftoff'` stamp flood-fills the puddle from the final dab and gives
  every wet cell a velocity impulse along the exact direction to the
  lift point (continuous u/v — isotropic, no grid spokes), plus a
  negative-pressure dimple (the sign-inverse of edge darkening's rim
  term, decaying on the existing `×0.94`/step pressure decay) and a
  mass-conserving wet mound under the final dab, pigment riding at half
  concentration. The stamp gates itself on the falloff-weighted mean
  wetness under the final dab, so a dry-brush or mostly-absorbed
  stroke's lift is a byte-exact no-op. (Two revisions user-tested in
  real painting: a first cut pulled only within 1.4× the final dab —
  invisible across a stroke — and its quantized one-cell-toward-centre
  water moves collected pigment in geometric spokes; the well plus the
  two-receiver `_run8` split replaced both.)
- Carried in `state()`, presets (`getPreset`/`applyPreset`), the v2
  chain, and the typed surface (`washes.d.ts`).
- **`create({ beading: x })`** and **`beading(x?)`** (getter / chainable
  setter, 0–1, default 0): droplet beading — hard-sized-paper behavior.
  Two halves, both in `diffuseWet`'s world: the flux of a diffusion pair
  that straddles the damp-film threshold (the droplet's contact line) is
  pinned down to 2%, and once per step every contact-line cell hands
  `BEAD_TIGHTEN` of its water above the retreat trail to its wettest
  8-neighbour, pigment riding at 0.85 of concentration (a retreating
  contact line sweeps its pigment along; at the runs' 0.5 lag the
  retreat painted tide rings and the dried mark came out LARGER than
  with beading off). A loaded droplet gathers itself into a tight dome
  and dries compact and concentrated; strokes painted while beading is
  on tighten at their edges too. The retreat moves along the wet
  gradient, split between the two bracketing 8-neighbours (`_run8`) — a
  wettest-neighbour receiver quantized it to eight directions and the
  pigment collected in geometric spokes (user-reported; their pile-ups
  also inflated the single-cell peak metric). Measured (harness
  `beading` pattern, 360×360, evaporation 4): wet footprint after 100
  steps 507 cells vs 599 with beading off (−15%); dried pigment within
  10 cells of the centre +53% (32.3 vs 21.1); one tighten pass
  conserves to ~1e-6; masks block the pull. On a many-edged wet field
  the retreating fronts meet along the field's medial axis, and the
  pigment still riding them settled there in hard lines that dried in
  place (user-reported). Two coupled fixes: pigment **leads** the
  retreat (it transfers at `BEAD_PIG_LEAD` 1.6× the intended water
  fraction, decoupled from the water's room cap, so it drains into a
  saturated body the water can't enter), and suspended pigment
  **diffuses within the wet body** (`BEAD_PIG_DIFF`·beading per step,
  pairwise above the film line, conserving — the gather can't leave the
  pinned pool but equalizes inside it). The meeting line now dries as a
  soft mound: band cross-section peak/mean 1.86 vs 2.59 with beading
  off (the lead alone only reached 2.25 — gathered pigment SITS in the
  nearly-saturated pool and deposits continuously, so the line painted
  itself before the final fold; 'diffused then dried' needs the pool
  diffusion). The lead is its own knob, **`create({ beadingLead: x })`**
  / **`beadingLead(x?)`** (0–5, default 1.6): 1 rides with the water,
  below 1 it lags and the meeting lines harden (band peak/mean back up
  at lead 0.5), above 1 it empties the fronts faster, a per-step
  ceiling (0.95 of a cell's pigment) keeping high leads from
  overdrawing. No effect while `beading` is 0, so it never gates the
  GPU by itself. Design note: a
  first cut only pinned diffusion — bit-identical to off in practice,
  both because a brush falloff leaves no steep wet-to-dry pair for a
  standing-water gate to fire on, and because at these rates evaporation,
  not capillary spread, rules a droplet's life; the active tighten pass
  is what makes the bead. CPU-only (the GPU wet-diffusion shader has no
  pin), the same three guards as runs.

Measured headless (the harness `liftbead` pattern, 360×360 sheet,
`waterLoad(2)`, strength 0.8, 240 steps after the lift):

- **Pigment within r/2 of the lift point: +905%** vs the same stroke
  with `liftBead(0)` (27.23 vs 2.71).
- **A left-to-right stroke's centre of mass shifts 4.7 cells toward
  the lift point** (natural drying; x 103.71 vs 98.98, lift at x 134) —
  the whole stroke drifts, not just its end.
- **The lift-off stamp conserves:** Δwater −2.8e-7, Δpigment 3.1e-9 on
  closed edges (the velocity impulse moves no mass by itself).
- **The wet gate holds:** a `waterLoad(0.3)` blob (falloff-weighted
  mean wet 0.21 under the stamp) lifts with no field change (hash
  equal); edge darkening re-forms the rim as the dimple decays.

CPU sim only, same rule as runs: `liftBead(x > 0)` hands a GPU sim back
to the CPU with a warning, `gpuSim(handle)` is refused while it is on,
and `gpu: true` is ignored at create.

Also in this release: **`scrub(x)`**, **`wetStain(x)`** and the
strength-scaled water-brush lift (glaze pigment permanence — see the
2.4 glaze notes; they shipped on this branch after 2.4.0 was cut).

## [2.4.0] — 2026-11-18

**Glaze layering (`layering: 'glaze'`) and runs (`runs: true`).**
Painting over dried paint now behaves like glazing, and on a tilted sheet
a loaded stroke can drip. Both are opt-in: the defaults stay `'mixed'`
and no runs, bit-exact, so every existing page, test and saved state is
unchanged.

Why. Mixed mode keeps one deposit buffer per pigment, so paint that dried
an hour ago is indistinguishable from paint that settled a moment ago.
Measured headless (the harness `glaze` pattern, natural drying):

- **Dried paint re-dissolved.** Pick-up depends only on staining, and
  Hansa Yellow's is 1.0. Under a new Rose wash, a dried yellow band kept
  only 18–26% of its yellow; the rest flowed out and dried into a rim.
- **Each pigment clipped at 1.0 when a cell dried**, counting all the
  paint beneath it, so no number of glazes could take a cell past 1.0. A
  saturated wash (d + g = 1.7) lost 38.8% at the fold.
- **Colour was mixed, not layered.** Render ran one KM mixture of
  everything, so blue over dried yellow looked like blue and yellow mixed
  wet.

### Added
- **`create({ layering: 'glaze' })`** and **`layering(mode?)`**
  (getter / chainable setter). In glaze mode:
  - When a cell dries, its pigment moves into **two dried bands**: *top*
    (the last glaze to dry) and *base* (every older glaze). Each band
    holds up to 1.0 per pigment, the same ceiling mixed mode puts on a
    drying wash, so two glazes stack to 2.0 where mixed mode stops at
    1.0. Band interiors (0.1–0.5 per glaze) never reach the cap; rims do.
    Every wash dries with a rim several times its middle, and with a 4.0
    cap three glazes on one line stacked their rims into hard ochre
    edges (measured below). A wash heavy enough relative to the top
    band shifts the bands; a thin one, or a clear-water re-wet, merges
    into the top, so the layer order survives.
  - **Re-wetting releases `reactivation` × liftability of the top band
    once**, as fresh paint; the rest stays put for the whole wet period.
    The result doesn't depend on how long the new wash stays wet (a
    per-step rate would re-dissolve 70–100% of a dried layer within one
    glaze at default drying).
  - **Render composites the bands as KM layers**: paper → base → top →
    the fresh wash. Blue over yellow now differs from yellow over blue,
    and neither matches the wet mix. A cell with one layer renders
    byte-identically to mixed mode.
  - **Scrubbing lifts dried paint, pass by pass, down to a faint
    trace.** Each water-brush stamp loosens dried paint at 1.2 × the
    fresh rate × a scrub liftability (0.7 + 0.3 × liftability, so a
    staining pigment lifts more slowly, not never). The brush carries
    70% of what it loosens away, and picks up some of the paint already
    suspended under it. So repeated passes take paint off the sheet
    instead of churning it into a rim. The last thin film clings to the
    fibres: the rate scales by t / (t + 0.015) for a dried total t.
    `rewet()`, `flood()`, `lift()` and the splash lift loosen dried paint
    at half the fresh rate × liftability, without a pickup. The lift
    brush blots it; the paper brush erases it.
  - Switching modes folds the painting. → 'glaze' turns already-dry
    deposit into the top band, and wet cells keep theirs as fresh paint.
    → 'mixed' merges the bands back under the 1.0 cap, with a console
    warning stating the amount clipped.
- **`reactivation(x?)`** and **`create({ reactivation })`**: 0..1,
  default 0.05.
- **Runs: `create({ runs: true })` and `runs(v?)`.** Until now water
  itself never moved: it only diffused and evaporated, and gravity moved
  pigment through water that was already there. So on a dry tilted sheet
  a wet stroke could only slide its paint to its own lower edge. With
  runs on and gravity on (`edgeMode('gravity' | 'closed-gravity')`,
  `gravityStrength > 0`):
  - **Free water flows downhill.** That is water above the thin film the
    paper keeps (0.12 per cell, varied by the paper texture). Transport
    is donor-cell and mass-conserving, capped at 1.0 per receiving cell.
  - **A stroke's downhill edge is pinned against dry paper.** It holds
    until the paper below holds 85% of the edge's water. Lower, the damp
    fringe that spreads ahead of a full edge unpins it, and the edge
    creeps down a row every few steps. Higher, cells inside a stroke
    whose lower neighbour is slightly drier count as edges, and their
    water shears sideways into hard-edged slanted blocks.
  - **Pools settle into smooth ramps.** Ordinary flow stops once the
    cell below holds more than this cell + 0.15. Without that, water
    filled the bottom of a stroke cell by cell into saturated slugs with
    hard tops, and their tide lines showed in the pigment as squiggles
    and angular shapes while the paint was wet.
  - **Runs depend on the volume of water pushed against the edge.**
    Every cell carries a *load*: its own free water plus all the free
    water uphill of it that presses on it. Along the edge (the line across
    the gravity direction), standing water drifts sideways toward the
    point where the most load has gathered within about 8 reference-scale
    cells. That point breaks into a drip only once its stretch of edge
    holds a bead's volume (`RUN_BEAD_VOL`). A lightly loaded stroke's edge
    beads but holds. A loaded one breaks in several places, and keeps
    feeding those drips (a release lowers every window that holds the
    peak alike, so the peak stays put) until its stretch drops below a
    bead's volume. Drips form where the water gathered, at irregular
    spacing; they run in pulses and leave pigment trails.
  - **Runs flow to eight neighbours, not four.** Water splits between
    the two of the eight neighbours either side of the gravity direction,
    weighted so the mean step points exactly along it. With only the
    four edge neighbours, a front at 30° advanced in coarse
    two-across-one-down stairs and a ring's rim faceted into an octagon.
    Flow with one wet and one dry downhill neighbour takes the wet one.
  - **Drips stream instead of pulsing.** Inside a drip's channel, water
    passes on half its free water each pass, with no fullness limit. A
    cell counts as in a channel when it is narrow (counting only cells
    holding more than half its water) and so is the cell uphill. Before,
    each bead moved nearly all its water one cell a pass, or moved fast
    into drier cells and slowly into wetter ones, which bunched the water
    into beads a few rows apart. Their pigment read as light lines across
    the run until it spread: down one channel the pigment went 0.61,
    0.37, 0.60, 0.31, 0.50, 0.25 row by row, and now falls smoothly
    (0.44, 0.37, 0.30, 0.25, 0.21, 0.19). The drip's tip still runs at
    95% a pass.
  - **Drip heads run straight at any angle.** A head (a wet patch at
    most about 2.5 reference-scale cells wide along the edge) keeps
    running while it has a little water to spare, and moves whole into
    the one of its two downhill cells nearer the straight line along
    gravity through a point six cells back up its own trail. That draws
    a digital line step by step, correcting any drift, with no stored
    state. A per-cell random pick made drips wander into frayed threads.
  - **Any gravity direction**: compass, angle, vector, `'radial'`
    (outward from the centre) and `'radial-in'`. Radial recomputes the
    direction per cell, as `updateVelocity` does.
  - **Suspended pigment rides along at half the water's concentration**
    (pigment lags running water), never past 1.0 in the receiver.
  - **Speed scales with tilt.** The pass runs 1 + gravityStrength / 0.006
    times per step (up to 5), so a steep sheet runs fast.
  - **Edges and masks:** closed edges pool, open edges in the flow
    direction drain the runs off the sheet, and masks are waterproof.
  - **No new state:** the model is derived from the wet field every pass,
    so save/load stays exact. Runs are a setting: `state().runs` and the
    preset field `runs`.
- **`PigmentSpec.liftability`** (0..1, optional): how readily *dried*
  paint re-dissolves. It defaults to `min(1, 1/staining)`. Setting it
  decouples "flows while wet" from "stays put once dry", which was the
  trade-off of the staining-only workaround.
- **`"washes-state@2"`**: `saveState()` of a glaze painting adds
  `layering: 'glaze'` and two band planes, `fixedBase` and `fixedTop`
  (the top plane's alpha is the re-wet flag). Mixed paintings keep
  writing `"washes-state@1"` byte-for-byte. `loadState()` accepts both
  and restores the snapshot's mode **without folding**.
- `sample().fixed`, `state().layering` / `.reactivation`,
  `perfMetrics().pigmentFixed` (included in `pigmentTotal`), and the
  preset field `reactivation`. `layering` is deliberately not a preset
  field: the mode belongs to the painting, so applying a preset after
  `loadState()` can never fold a glaze painting's bands.
- **GPU sim port.** New `glazeSettleFrag` (runs after transfer/evaporate,
  MRT deposit + both bands) and `glazeBrushFrag` (after the brush when
  water/lift/paper stamps are present, MRT pigment + both bands).
  `handle.setLayering(mode)` creates the band textures and programs
  lazily, so mixed mode never compiles them. `getFixedBaseTexture()` /
  `getFixedTopTexture()`. GPU module 0.98.0 → **0.99.0**. The lib
  feature-detects: a glaze painting refuses a handle without
  `setLayering` (or whose glaze programs fail to build) and stays on the
  CPU sim.
- **WebGL render path** composites the bands too: `uGlaze`, a `kmLayer()`
  helper, and CPU bands uploaded per frame when the CPU sim runs.
- **The worker backend carries glaze.** The codec gains the optional
  band planes, and the worker allocates bands lazily when a step's live
  update asks for 'glaze' or an upload carries them.
- **Runs, measured** (harness `runs` pattern, 216×216 grid, gravity
  0.02, natural drying):
  - 22 rows under a loaded yellow stroke, runs off leave 0 paint; runs on
    leave 0.079 mean yellow, crossing as 6 separate drips that cover 26%
    of the row.
  - By water load, 22 rows under the stroke: waterLoad 0.3 → 0.000
    (0 drips), 0.45 → 0.005 (2), 2 → 0.079 (6). The brush caps each cell
    at 1.0, so above about 0.6 extra load mostly widens the saturated
    body behind the edge.
  - A ring under outward gravity drips at 12 angles from 25° to 335°,
    placed by where the water gathered, none on an axis or diagonal. Inward gravity runs toward the
    centre.
  - One pass conserves water (Δ −7e-6) and pigment (Δ 4e-7), compass or
    radial. A flat sheet with runs on is byte-identical to runs off. Near
    a closed bottom edge 40.8% of the water is left after 150 steps,
    versus 31.7% with the edge open.
- **`demos/glaze.html`**: two sheets, mixed and glaze, with one mirrored
  stroke, in the lab format (every control labelled with its call). An
  Auto demo paints three yellow glazes and then a blue stroke across,
  with live middle/rim read-outs from `sample()`.
  **`demos/glaze-gravity.html`** is the same pair hung upright with runs
  on: `edgeMode('closed-gravity')`, `gravityDirection('down')`, a
  `gravityStrength` slider and a `runs(v)` toggle. Strokes bead and drip;
  on the mixed sheet the drips carry off the re-dissolved glazes, while
  on the glaze sheet the dried glazes stay put.
  **`demos/glaze-outward.html`** pulls outward from the centre
  (`gravityDirection('radial')`, gravityStrength 0.02): the Auto demo
  paints three yellow rings and a blue stroke across, and the read-outs
  become inner half / outer edge / ran outward. All three pages share
  `demos/glaze-demo.js` (`data-direction` picks the pull). Under each sheet, a
  live **dryness heat map**: the wet field from `sample().wetness` (every
  other grid cell, eight times a second), one sequential blue from dry
  paper (which fades into the panel) to saturated, with a legend marking
  the 0.12 film the paper holds, a damp-area / water / wettest read-out,
  and the wetness under the pointer on hover.

Measured (harness `glaze` pattern, 192×144 grid, natural drying):

| | mixed | glaze |
|---|---|---|
| dried yellow band kept under a Rose glaze — 1× / 7.5× / 20× evaporation | 17.8% / 19.0% / 25.9% | 95.9% / 96.0% / 96.3% |
| four yellow glazes, band middle per cell | 0.109 → 0.179 → 0.225 → 0.254 (×2.34) | 0.109 → 0.215 → 0.322 → 0.428 (×3.95) |
| a d + g = 1.7 wash settles to, per cell; then a second one | 1.0; 1.0 | 1.0; 2.0 |
| loss when a wash under the cap settles | ~3e-8 | ~3e-8 (float32 rounding) |
| one water-brush pass over dried yellow | — | loosens 10.2% |
| kept after that scrub + re-dry | 50.6% | 89.0% |
| left under the brush after 1 / 10 / 20 water passes, yellow | — | 89% / 27% / 12% |
| the same, Quinacridone Rose (staining 5.5) | — | 92% / 39% / 19% |

The demo page's Auto run, after three glazes: middle 0.252 → 0.363 →
0.421 with the rim growing 0.029 → 0.185 in mixed mode, versus
0.252 → 0.497 → 0.742 with the rim at 0.092 in glaze mode.

The band cap, measured on the demo's three yellow glazes (216×216 grid,
evaporation 12), at the darkest row of the rim against the middle:
mixed 1.0 / 0.057, glaze 2.0 / 0.149. With a 4.0 cap the glaze rim
reached 3.38. The release rule plays no part: with no release at all the
rim was 3.41, and with a per-step release of 0.0005 it was 3.38.

### Fixed
- **`dry()` never redrew.** `dryPaper()` emptied the active rect and
  then called `render()`, which returns early on an empty rect, so stale
  "damp paper" pixels lingered until something forced a full redraw.
  `dryRegion()` only redrew the active rect. Both now mark a render-dirty
  box (`_markRenderDirty`), which `render()` draws with the active rect;
  regional dries stay local.
- **Fade plus rescale produced NaN.** `rebuildScale` reallocated every
  field except the fade spring's velocities, so after refining the grid,
  pigmented cells past the old N read undefined velocity. The velocities
  now follow the grid.
- **`saveState()` on the GPU sim** packed stale CPU arrays; it now
  fetches GPU state first.
- **`lift()`, `flood()`, `blot()` and `stir()`** pushed CPU state to the
  GPU without fetching it first, wiping GPU-sim paint. They now fetch
  first.
- The worker backend's `downloadState()` with no target resolved
  `undefined`; it now resolves the filled state.
- CI: `opaque-canvas.test.mjs` (2.3.0) was never wired in, and the tsc
  step failed under tsc's ES5 default on the existing async examples. It
  now runs with `--target es2020`.

### Notes
- **GPU glaze is unvalidated in a real browser** (none in the dev
  container). What is in place:
  - `tests/glaze-gpu-parity.test.mjs` (in CI) proves the GLSL math —
    transliterated, with shader anchor lines so an edit to the shader
    math fails until the transliteration is updated — equals the CPU
    core on 400 settles, 60 releases and 6,912 brush cells.
  - Every shader parses with a GLSL ES 3.0 parser.
  - `tests/browser/glaze-gpu.spec.mjs` is the first run that compiles
    and executes the glaze shaders (advisory, SwiftShader).
- The GPU sim inherits the pre-existing status of its render path: with
  `{ gpu: true }`, `_tryAutoGpu` creates its own GL context, separate
  from `initWebGL`'s, so the composite path's texture binding has never
  been validated (CHANGELOG 1.0.1).
- The GPU releases one step later than the CPU (in the settle pass,
  after evaporation, rather than before the exchange). Its scrub of the
  bands follows the CPU's fractional semantics, while the GPU brush's
  existing absolute g/d lift is unchanged.
- In glaze mode, fade decays the bands with the legacy exponential
  (`fadeFactor`) rather than the spring.
- A glaze thinner than the shift ratio (about 8% of the top band at the
  default reactivation) merges into the top band, so its colour can
  shift slightly when it dries from layered to mixed.
- **Runs cost about 3.8 ms per sim step** on the 216×216 grid with a
  loaded band running, and about 5.2 ms under radial gravity (2.1 ms for
  the first, fixed-column version of this release), on top of about
  1.2 ms for the rest of the step; nothing when runs are off. Most of it is the per-cell scan, which runs once per
  substep (4 at gravityStrength 0.02).
- **An edge at an angle to gravity drains along itself.** A horizontal
  band under gravity 30° off vertical runs its water to the low end and
  drips there, rather than along its length. The paint piling at that end
  meets the pre-existing advection clip noted below and loses pigment.
- **Runs are CPU-only for now.** `runs(true)` hands an active GPU sim
  back to the CPU, and `gpuSim(handle)` / `gpu: true` are refused while
  runs are on. The worker backend runs them, bit-exact against the
  in-process core.
- **Runs treat the outermost ring of cells as the sheet's edge**: closed
  edges pool one cell in. Found en route, pre-existing: wet diffusion
  reads that ring but never updates it, so any water parked there acts
  as a bottomless reservoir feeding the interior. A run pooled against
  the bottom edge kept the sheet wet forever before this guard (now a
  harness check). The same ring is behind the known boundary-pressure
  leak (CHANGELOG 1.13.0 → Known).
- **With runs on, damp paper runs too.** A fresh sheet starts at 0.62
  water, so painting into a wet, tilted sheet drips (realistic), and the
  untouched fresh sheet drains toward its lower edge. Pages that want dry
  paper should `dry()` first, as the gravity demo does. How far drips run
  depends on how fast the sheet dries (`evaporation()`): drips carry a
  slow-drying stroke's suspended paint further, and a weakly staining
  pigment can drain much of a very wet stroke into its drips.
- **Without runs, gravity on dry paper still pools.** Paint slides to the
  stroke's lower edge, and there, pre-existing behaviour in both modes,
  suspended pigment piling into the edge cells is clipped at 1.0 by the
  advection copy-back, so paint is lost. At gravityStrength 0.025, three
  yellow glazes end with 610 units of pigment on the sheet vs 2,608 for
  the same strokes laid flat (mixed), and 1,337 vs 3,421 (glaze). Not
  changed here: it alters mixed-mode output, so it needs its own
  golden-regenerating fix and browser QA.
- **Wet edges still step by a cell on slants, with or without runs.**
  A wet edge packs its pigment into the last cell or two of the wet area,
  so on a slanted or curved edge the boundary steps one cell at a time
  until the pigment spreads. That is the engine's own edge (runs off
  shows the same) and is not changed here. Softening it would change
  mixed-mode output and its goldens.
- **Rims are unchanged; the band cap trims them.** How strongly a wash
  pulls its paint to its edge is shared with mixed mode and untouched
  here. Measured uncapped (4.0) on the three demo glazes: the rim was 23×
  the middle at evaporation 12 (3.38 against 0.149), still 16× with
  `edgeDarkening(false)` (2.87 against 0.18), and softer and wider at
  evaporation 3 (9×, 1.98 against 0.21). The cap discards a rim's excess
  the way mixed mode's fold does.
- At realistic glaze thickness (about 0.1–0.2 per cell), order shows as
  a subtle shift; with body it is strong (synthetic cells: blue over
  yellow rgb(84,172,74), yellow over blue rgb(101,175,57), wet mix
  rgb(90,173,63)).

## [2.3.0] — 2026-07-14

**Opaque canvas mode.** The display context has always been created with
default (alpha-enabled) attributes, so the compositor alpha-blends the
whole canvas layer against the page every frame — even when every pixel
is opaque paper. Hosts that never use transparency can now say so and
get a genuinely opaque layer.

### Added
- **`{ opaque: true }` create option** — the display 2d context is
  created with `{ alpha: false }`. The engine supplies its own backdrop:
  the sheet is filled with `paperColor` at create (no black flash while
  boot or deferred paper generation runs) and on every render, so
  sub-255 alpha from the pixel loop (edge fade, mask tint) blends
  against paper instead of black. `paperColor()` changes are picked up
  on the next fill.
- `tests/opaque-canvas.test.mjs` — proves the `{ alpha: false }` context
  request, the transparency guards below, and the option conflict rule.

### Changed
- While opaque, the transparent-canvas features are refused with a
  console warning — nothing can show through an `{ alpha: false }`
  layer: `transparent(true)` is a warned no-op, and `background(...)`
  (which silently enables transparent mode) is refused; clearing with
  `background(null)` still works. Passing `{ transparent: true }`
  together with `{ opaque: true }` resolves to opaque, with the same
  warning.

## [2.2.0] — 2026-07-13

**The loader: `createAsync()` + the `'ready'` event.** "It takes a moment
before it can be used" was measured and grounded: `create()` is
synchronous, and paper generation is ~80% of its cost (17 sin-based hash
calls per cell — ~12.7M at 1080p, ~1s of main-thread block). No host-side
spinner can even *paint* during that block, so the fix has to live in the
engine.

### Added
- **`Washes.createAsync(target, opts)` → `Promise<instance>`** — yields a
  frame (so a veil can paint), creates the instance with paper generation
  **time-sliced ~12ms per frame** (`deferPaper` internally), and resolves
  after the first rendered frame. The page never freezes; scrolling stays
  live through boot.
- **Built-in loading veil** — a paper-toned cover (matches
  `opts.paperColor` when given) with three soft drifting wash blobs,
  faded out on ready. `{ loader: false }` opts out for hosts with their
  own cover (the landing hero keeps its CSS fallback and passes this).
  Honors `prefers-reduced-motion` (static veil, no pulse).
- **`'ready'` event** on both create paths — fires once, on the first
  frame after the boot render (paper exists, canvas has pixels, input
  live). Subscribe via `on()`/`once()` or the lowercase DOM mirror.
  On sync `create()` it fires on the first RAF tick after return, so
  same-task subscription always catches it.
- `tests/create-async.test.mjs` — proves the chunked paper is
  **bit-identical** to the sync path (`saveState().paper` byte-compare),
  that `createAsync` resolves to a painting instance with the veil torn
  down, and that `'ready'` fires on both paths. In CI.

### Changed
- `generatePaper(yFrom?, yTo?)` is row-ranged (sim-core). Rows are
  independent, so any partition is bit-identical — all 249 goldens
  unchanged, by construction and by run.
- Until the deferred paper completes, the frame loop runs nothing else
  (no sim step, no render, no pending pointer deposits) — the canvas
  stays blank under the veil rather than painting on half-generated
  paper. `createHeadless` remains fully synchronous.

### Notes
- The perf governor's mid-session rebuilds still regenerate paper
  synchronously (full/half/quarter shifts) — a same-size memo is a
  natural follow-up if those hitches ever bother in practice.

## [2.1.1] — 2026-07-13

**Types-only patch — no runtime change of any kind** (the only edit to
`washes.js` is the version constant; all goldens bit-exact by
construction).

### Fixed
- **`PaintImageOptions` was d.ts fiction** — the declaration listed
  `threshold` / `invert` / `scale` / `translateX` / `translateY` /
  `onComplete`, none of which the runtime has ever read, and omitted
  five options it does: `strength`, `alphaThreshold`, `density`,
  `maxStamps`, plus the long-documented px `brushSize` semantics. The
  interface now matches the implementation exactly. (Found while
  auditing the playground's teaching docs against the runtime for demo
  v1.0.22 — the last known survivor of the d.ts-fiction hunt that ran
  1.23 → 2.0; the full-surface rewrite checked signatures but this
  options bag slipped through.)
- `paintImage` itself: declared `Promise<void>`, actually resolves to
  the number of stamps painted; declared `string | HTMLImageElement`
  sources, actually also accepts `File`/`Blob` (object-URL path since
  v0.49). Both now declared.
- `tests/types-smoke.ts` grows a paintImage block with
  `@ts-expect-error` guards on two of the fictional fields, so this
  can't silently regress.

## [2.1.0] — 2026-07-13

**API 2.0 tranche 3: the pages go native.** All 27 live pages migrated
off `compat1()` to the v2 surface — the wrapper served exactly its
designed purpose (nothing broke through the flip) and is now unused in
the repository, though it ships until 3.0 for external embedders.

### Added
- **`wc.grid` grows the verb family**: `stir`, `rewet`, `dry`, `sample`
  join `paint` — v1's grid-space implementations, exactly. The showcase's
  cell-thinking pieces (the ten `personality/` studies especially)
  position AND size everything in grid units; the namespace exists so
  cells keep a first-class home, and their migration proved the demand.

### Fixed
- **The ten `showcase/personality/` pages were broken in production
  since 2.0.0** — they alias `window.Washes` to a local `N`, so the
  tranche-1 `Washes.create(` sweep never found them and they reached the
  flip unpinned (`wc.paintAt is not a function`). Now migrated natively.
  Lesson recorded: sweep by *member call* (`.paintAt(`), not by factory
  spelling.
- The gallery's stencil/scratch mask pieces used canvas-relative
  coordinates where `maskRect` wanted client coordinates — wrong
  whenever the page scrolled. Their normalized `mask()`/`unmask()`
  rewrites are origin-free, fixing the bug as a side effect.
- `shopify-handmade`'s celebration splash named a preset that never
  existed (`'spray'`), so it threw silently inside its `safe()` wrapper
  and did nothing — since v0.x. It now fires a real `fineSpritz`.
  `dolphin` had the same dead call with a live stir-ring fallback; there
  the dead branch is simply removed (behavior unchanged).

### Migration notes (pages)
- Radii tuned as `gridWidth × k` convert to v2 fractions with the
  aspect-ratio helper `nr(k) = k·GW/min(GW,GH)` — rescale-invariant.
- px-diameter UI (playground Size slider, two-layer slider, saved brush
  presets) keeps its px semantics through a `brushPx()`/`setBrushPx()`
  bridge pair over `displayRect()`.
- The playground's scale slider now PRESERVES the painting (v2
  `scale()` default) — dragging resolution no longer erases the canvas.
- Playground → demo v1.0.21. The playground's *docs* sections still
  show v1-era snippets (historical changelog entries stay that way by
  design; the teaching sections await their own editorial pass).

## [2.0.0] — 2026-07-13

**The API 2.0 rename batch** (tranche 2 of the plan; design:
`docs/API_2_0_DESIGN.md`). One way per concept: normalized 0..1 is THE
coordinate space, setters chain universally, get/set pairs unified,
preserve-by-default, one run policy, all-lowercase events. **Every field
of every painting is bit-identical to 1.25** — the golden suites (249
checks) run the entire v1 surface through `compat1()` against the same
implementations and stay bit-exact; nothing in the physics moved.

**Architecture:** the internal implementation object keeps every v1 code
path; `create()` returns a programmatically built v2 view over it, and
`Washes.compat1()` rebuilds the complete v1 surface (143 members, frozen
in `tests/v1-surface.snapshot.json`) from the SAME implementations via a
hidden symbol — old units and old return conventions are exact, never
re-converted. compat1 warns once per v1-only name with its migration
hint (`{ warn: false }` silences) and lives until 3.0.

### Migration table

Coordinates (normalized 0..1; radii as fraction of the smaller side):

| v1 | v2 |
| --- | --- |
| `paintNorm(nx, ny, nr, …)` | `paint(nx, ny, nr, …)` |
| `paintAt(gx, gy, r, …)` | `grid.paint(gx, gy, r, …)` |
| `strokeToNorm(nx, ny, o)` / `strokeTo(gx, gy, o)` | `stroke(nx, ny, o)` |
| `line(gx0, gy0, gx1, gy1, o)` | `line(nx0, ny0, nx1, ny1, o)` — now normalized |
| `stirNorm` / `stir(grid)` / `addVelocity(Norm)` | `stir(nx, ny, vx, vy, nr)` |
| `rewetNorm` / `rewet(gx, gy, r)` | `rewet(nx, ny, nr)` (no-arg full soak unchanged) |
| `dryNorm` / `dry(gx, gy, r)` | `dry(nx, ny, nr)` (no-arg full dry unchanged) |
| `liftNorm` / `lift(gx, gy, r, f)` | `lift(nx, ny, nr, f)` |
| `blotNorm` / `blot(gx, gy, r, s)` | `blot(nx, ny, nr, s)` |
| `sampleNorm` / `sample(gx, gy)` | `sample(nx, ny)` |
| `splashNorm` / `splash(grid coords)` | `splash(normalized coords)` |
| `maskNorm` / `unmaskNorm` | `mask` / `unmask` |
| `maskRect` / `unmaskRect` (display px) | `mask` / `unmask` (normalized) |
| `toGrid(x, y)` → `{x, y}` | `grid.fromDisplay(x, y)` → `{gx, gy}` |
| `toClient(gx, gy)` | `grid.toDisplay(gx, gy)` |
| `brushSize(px diameter)` | `brushSize(fraction of smaller side)` |

Run state, conventions, events:

| v1 | v2 |
| --- | --- |
| `keepSimulating(true)` | `run('always')` |
| `runUntilDry(true)` | `run('until-dry')` |
| `pauseDrying(v)` | `drying(!v)` |
| `setAnimation(n, o)` / `getAnimation()` | `animation(n, o)` / `animation()` |
| `setVisualization(n, o)` / `getVisualization()` | `visualization(n, o)` / `visualization()` |
| `setBackground(n)` / `isBackgroundRunning()` | `backgroundAnimation(n)` / `backgroundAnimationRunning()` (couldn't unify into `background(v?)` — that's the CSS backdrop) |
| `exportPNG(o)` | `exportImage(o)` (same overloads — it always encoded JPEG too) |
| `brushModes()` (instance) | the static `Washes.brushModes` |
| `brushMode('dry')` | `brushMode('crayon')` (the v0.98 alias completes its deprecation; v2 throws) |
| ~40 value-returning setters | all setters return `this`; zero-arg getters unchanged |
| `scale(n)` wiped, `{preserve}` opted out | `scale(n)` preserves, `{wipe: true}` opts in |
| `remeasure()` wiped | `remeasure()` preserves, `{wipe: true}` opts in (the *automatic* host-resize rebuild keeps wiping for now — browser QA on resample quality is queued with 2.1) |
| DOM `rescaled` event | DOM `rescale` (mirror of `on('rescale')`) |
| DOM `paletteChange` event | DOM `palettechange` |

DOM CustomEvents cannot be shimmed by compat1 — the two renamed
listeners migrate by hand; the other five mirrors were already
lowercase and are unchanged.

### Added
- `Washes.version` — the d.ts had declared it since v1.4; it was
  `undefined` at runtime the whole time (the api-surface test reflects
  the instance, so statics could lie). Now real.
- The tiers table is **complete and typed** — all 118 v2 members,
  exactly once each, enforced by the api-surface test. `destroy` and
  `exportImage` moved out of *debug*.
- `WashesV1Compat` type + `compat1(instance, { warn })` signature.
- The timeline sidecar drives v2, compat, and pre-2.0 instances alike
  (feature-detects `stroke`/`strokeToNorm`) and its `nradius` default
  aligns with the engine's (0.03, was 0.02).

### Removed
- **The v0.97 ink layer** (`inkPaintLoad`, `inkWaterLoad`, `clearInk`)
  — it never functioned: its backing arrays were never declared, so
  `clearInk()` threw ReferenceError, the getters threw until first set,
  and the setters wrote accidental globals nothing read. compat1 keeps
  the members (faithfully non-functional); v2 drops them. No
  replacement.

### Fixed
- `AnimationOptions`/`VisualizationOptions` declared `speed`/
  `amplitude`/`opacity` options the runtime never read, and omitted
  `replace` — the only option it does. (The d.ts-fiction hunt that
  started in 1.23 closes out with the full-surface rewrite: every one
  of the 118 v2 declarations was checked against the runtime this
  release.)

## [1.25.0] — 2026-07-13

**API 2.0 tranche 1 of the rename batch — the additive beachhead.** The
v2 control surface arrives alongside v1, the compat scaffolding goes up,
and every page in the repository pins itself to the v1 surface, so the
2.0 flip (tranche 2) cannot break GitHub Pages at any merge point.

### Added
- **`run(policy)`** — one run-state control (`'auto' | 'until-dry' |
  'always'`), replacing the `keepSimulating`/`runUntilDry` pair it will
  retire into the compat shim in 2.0. Writes the same internal flags as
  the v1 controls, so the two surfaces cannot disagree; zero-arg reads
  the current policy back.
- **`drying(v)`** — `pauseDrying` renamed to say what it does:
  `drying(false)` pauses, `drying(true)` resumes, zero-arg reads. Chains.
- **`wc.grid` grows into the cell-space home** (API 2.0 §1): `paint`
  (exactly `paintAt`, proven bit-exact), `toNorm`, `fromNorm`, `size()`
  join the existing live `width`/`height` getters.
- **`splashNorm`** — the normalized splash form the API always lacked:
  epicenter x/y as 0..1 fractions, per-point radius as a fraction of the
  smaller side. Internally splash epicenters gained a pre-resolved
  `radiusGrid` (null everywhere else — the px path is untouched and the
  goldens prove it). Becomes plain `splash()` in 2.0.
- **`exportImage`** — the honest name (it encodes JPEG too); identical
  overloads to `exportPNG`, which becomes the compat spelling in 2.0.
- **`Washes.compat1(instance)`** — the 2.0 migration keystone,
  scaffolded: today a documented passthrough (the instance IS the v1
  surface); in 2.0 it wraps a v2 instance in the complete v1 surface and
  lives until 3.0. `tests/v1-surface.snapshot.json` freezes the v1
  contract (143 members + typeof, regenerate via `npm run snapshot:v1`
  only when 1.x intentionally adds API); `tests/compat-surface.test.mjs`
  is the reflection test that holds compat1 to it forever.
- `tests/api-v2-additive.test.mjs` — run() cross-consistency with the v1
  pair, drying() inversion, grid.paint ≡ paintAt and splashNorm ≡ splash
  bit-exact equivalences, exportImage ≡ exportPNG. Both new tests in CI.

### Changed
- **Every live page now creates its instance through
  `Washes.compat1(...)`** — the hero, all three demos, and the fourteen
  showcase pieces (18 call sites; docs snippets untouched). A no-op
  today; the point is that tranche 2's renames land under pages already
  holding the v1 adapter. Playground → demo v1.0.19 (in-app changelog
  entry).

### Fixed
- `SplashEpicenter`/`SplashOptions` in the d.ts were the next two
  signature-level fictions (the 1.23 theme continues): epicenters were
  documented as display-pixel coords (they are grid cells) missing their
  radius/pressure overrides, and SplashOptions declared six members the
  runtime never reads (`radius`, `pressure`, `liftRate`, `jitter`,
  `rays`, `pigment`) while omitting five of the six it does
  (`strengthMult`, `skipLift`, `jitterAmount`, `rayCount`,
  `rayOffsetFraction`). The per-point `lift` override is carried but
  never consumed, so it stays undeclared.

## [1.24.0] — 2026-07-13

P2 slice 3, API 2.0 sequencing item 3 (additive half): one event system.
The maintainer ruled on the five design-doc taste questions — normalized-
as-default with `wc.grid`, all-lowercase event names, `exportPNG` →
`exportImage`, compat shim until 3.0, `run('auto' | 'until-dry' |
'always')` — which unblocked this slice (casing) and scopes the 2.0
rename batch.

### Added
- **Every event now comes through `on()`.** The six events that
  previously fired only as DOM CustomEvents — `palettechange`,
  `gouachechange`, `cursorpreviewchange`, `presetapplied`,
  `driedinstantly`, and rebuilds from `scale()` — are emitted through
  the unified listener under all-lowercase names (the 2.0 casing
  decision), with the same detail payloads. The DOM CustomEvents keep
  firing byte-for-byte as before, v1 spellings included (`rescaled`,
  `paletteChange`, the 1.12.1 `pigmentchange` dual-fire); they become
  *declared mirrors* in the 2.0 batch.
- **`once(name)`** — Promise form of `on()`: resolves with the next
  event's detail, then unsubscribes. Never rejects (lifecycle events
  aren't errors).
- **`WashesEventMap`** — the full typed name → detail map in the
  d.ts; `on()` and `once()` are generic over it, so listener callbacks
  are typed end-to-end. `WashesEventName` is now `keyof WashesEventMap`.
- `tests/events.test.mjs` — unification, detail payloads, DOM-mirror
  parity, once() one-shot semantics, and both fixes below. In CI.

### Fixed
- **`on('rescale')` fires on every grid rebuild** — `scale()` calls and
  governor shifts included — as its documentation always claimed. It
  previously fired only from host-size remeasures, while the DOM
  `rescaled` event covered all rebuilds; the two now fire 1:1 with the
  same `{scale, gridWidth, gridHeight}` detail (the `on()` detail gains
  `scale`, additive).
- **The governor's off-switch emitted `perflevel` with `level: "high"`**
  — a pre-v1.8 level name that has been impossible everywhere else since
  the full/half/quarter rename. It now emits `"full"`. Likewise the
  declared `PerfLevel` type still read `'high' | 'medium' | 'low'`
  (v1.5's names) — three releases stale against the runtime; now
  `'full' | 'half' | 'quarter'`.
- The `_evCbs` listener registry moved to the top of the instance
  closure: `rebuildScale` now emits, and a mid-closure `const` registry
  would sit in its temporal dead zone for any future init-time rebuild
  path.

## [1.23.0] — 2026-07-13

P2 continues down the API 2.0 sequencing: determinism reaches the host.
Roadmap feature 5 (seeded reproducibility) closes here.

### Added
- **`create({ seed })`.** The instance gets a seeded PRNG (mulberry32)
  used everywhere the host draws randomness — splash epicenters and
  per-cell jitter, auto-paint strategies, all the weather/figure
  animations, paper regeneration timing (~130 call sites). The sim core
  was already fully deterministic, so two instances created with the
  same seed and size replay a script **bit-exactly** across all four
  state planes — whole pieces are now reproducible, and golden-image
  tests of full compositions become possible downstream. The seed is
  folded to a uint32 (`seed >>> 0`); non-number / non-finite seeds
  throw. Unseeded instances keep reading the *live* `Math.random`
  global on every draw (late-bound, exactly the pre-1.23 behavior —
  the test harness's per-pattern seeding depends on it), so the
  default path is unchanged and every golden suite stays bit-exact.
- `tests/seed.test.mjs` — same-seed bit-exactness, different-seed
  divergence, uint32 folding, loud bad-seed edges, and the late-bound
  unseeded contract. Runs in bare Node; wired into CI.

### Fixed
- **The declarations stopped lying** — running CI's `tsc --strict` types
  step locally for the first time surfaced eight mismatches between
  `washes.d.ts` and the runtime (the api-surface test compares member
  *names*, not signatures, so these had survived it):
  - `SplashStyle` listed `'deluge' | 'splash' | 'spray'`; the runtime
    presets are `'default' | 'bigSplash' | 'fineSpritz' | 'deluge'`.
    The preset-only and `{coords, preset}` object calling forms of
    `splash()` (both documented at the implementation since v0.x) are
    now declared as overloads.
  - `traceSVG` was declared `Promise<void>`; it returns the total point
    count synchronously. Its options type described five members the
    runtime never reads (`speed`, `scale`, `translateX/Y`,
    `onComplete`) and omitted eleven it does (`instant`, `animate`,
    `durationMs`, `easing`, `perStrokePauseMs`, `fillShapes`,
    `fillInstant`, `colorMap`, `approximateColor`, `bounds`,
    `strength`).
  - `CreateOptions` was missing `qualityHint` (v0.89, accepted at
    runtime all along); `QualityHint` is now an exported type.
  - `exportPNG`'s `asBlob: true` overload was declared *after* the
    general form, so TypeScript never selected it — `Promise<Blob>`
    callers wouldn't type-check.
  - `tests/types-smoke.ts` itself had two bugs masked by never being
    run: a `PauseState` (sic) import and an awaited default-form
    `exportPNG`.

## [1.22.0] — 2026-07-13

P2 opens: the API 2.0 design proposal is on paper, and its first item —
painting serialization — ships now because it became nearly free.

### Added
- **`saveState()` / `loadState(snapshot)`.** The painting itself —
  fluid, pigment, deposit, paper as interleaved Float32Arrays (the same
  SimStateArrays codec the GPU and worker seams use) — round-trips
  **bit-exactly**, verified per plane. Settings stay a separate concern
  (`getPreset`/`applyPreset`); pair the two for a full document.
  Loading rebuilds mask bookkeeping, wakes the sim, and resyncs the GPU
  path when active. Loud edges: a non-snapshot argument, and grid-dims
  mismatch (resample-on-load is future work; silently distorting a
  painting is worse than asking).
- **`docs/API_2_0_DESIGN.md`** — the proposal for the 2.0 batch:
  normalized-canonical coordinates with a `wc.grid` namespace, one
  run-state policy + `pause()`, a typed all-lowercase event map,
  chain-everywhere setters, preserve-by-default destructive ops,
  `create({ seed })`, the compat-shim migration story, and the
  sequencing. Ends with the decisions that need the maintainer's taste.

### Fixed
- The test DOM shim no longer clobbers the global `URL` constructor
  (it replaced it with a stub object; it now augments the real one) —
  found when the new save-load test tried `new URL(...)` under the shim.

## [1.21.0] — 2026-07-13

P1 slice 8: texture brushes cross the worker boundary — every brush mode
now paints off-thread.

### Added
- **Brush-field upload protocol.** `uploadBrushField(mode, field)` on the
  worker backend sends a texture-brush noise field once per mode (and
  again after a resolution change); texture stamps then reference
  `texture.mode` on the wire instead of carrying a grid-sized array per
  dab — the same shape as the GPU handle's `setBrushTexture`. The worker
  substitutes its cached array before handing the stamp to the core.
  Fail-loud edges: a stamp whose mode has no uploaded field, and a stamp
  that tries to carry the array inline.
- Parity proof extended: the worker test's stamp leg now includes a
  crayon-style textured stamp (deterministic noise field, anisotropy,
  bristle skip, paper blend) — still **bit-exact** across all four state
  planes.

### Notes
- The `pigment-data` part's graduation was scoped and DEFERRED: the part
  is mislabeled — it holds the Curtis data *plus* a large block of
  mutable host state (pause/gravity/heatmap/brush state) and stateful
  pigment functions. A data-only module needs that boundary re-cut
  first; it stays a verbatim fragment until then.

## [1.20.0] — 2026-07-13

P1 slice 7 (migration Phase 1): the brush deposit lives in the core —
the worker paints.

### Changed
- **`applyStamp` — the six paintAt deposit branches, extracted verbatim
  into the sim core.** Stamps are FULLY RESOLVED by the caller (pigment
  identity → channel or rainbow weights, load sliders → gains, brush
  mode → a texture descriptor carrying the noise field), so the deposit
  is pure field math and runs identically in-process or in a worker.
  `paintAt` keeps everything UI-flavored — resolution, the GPU-forward
  branch, the rainbow clock, stroke-motion tracking — and delegates.
  Mask stamps report threshold-crossing cells via the new
  `env.commitMaskStamp` hook so mask-rect bookkeeping stays host-owned.
- **The worker backend accepts stamps.** `stampBrush(resolvedStamps)`
  posts to the worker, which applies them with the identical core math
  (pigment / rainbow / water / lift / paper / mask). The one remaining
  gap is texture-mode stamps — their noise field is a grid-sized host
  array needing a brush-field upload protocol (follow-up) — and they
  fail loud with that guidance, as do raw unresolved stamps.

### Testing
- Golden coverage landed BEFORE the surgery: a deterministic
  `performance.now` in the DOM shim (verified benign — all prior goldens
  bit-exact under it) plus the `tool-brushes` equivalence scenario
  exercising every branch (rainbow included, now deterministic). After
  the extraction: every golden still bit-exact (249 checks).
- The worker parity test now paints mid-run: 240 steps with
  pigment/rainbow/water/mask stamps applied locally via `applyStamp` and
  remotely via `stampBrush` are **bit-exact** across all four state
  planes — including the symmetric mask-commit hooks on both sides.

## [1.19.0] — 2026-07-12

P1 slice 6: the worker backend — the simulation runs off-thread.

### Added
- **`washes/worker-backend` + `washes/sim-worker`.** A SimBackend
  implementation over a worker-hosted `createSimCore`:
  `washes-sim-worker.js` is the worker entry (owns its own fields + core,
  speaks an init/live/step/upload/download/destroy protocol with
  SimStateArrays crossing as transferables, and runs identically under a
  browser module Worker and Node's worker_threads via a port adapter);
  `createWorkerBackend(wrapWorkerPort(worker), opts)` is the host side.
  Parity is the strongest claim available: because the extracted core is
  fully deterministic (zero `Math.random` on any path — paper generation
  is hash-noise), `tests/worker-backend.test.mjs` asserts 120 steps on a
  real worker thread are **bit-exact** against the in-process core.
- **`washes/state-codec`** — the SimStateArrays pack/unpack as a shared
  module (matches the host codec byte-for-byte), plus the transfer-list
  helper.

### Contract notes (stated in the module header too)
- `step()` on the worker backend is fire-and-forget
  (`capabilities.async = true`); `stepN()`/`flush()` are the awaitable
  forms. The in-process CPU adapter remains the synchronous backend.
- `stampBrush()` throws with guidance: brush deposit math still lives in
  the host (`paintAt`), so routing stamps is the migration plan's
  Phase 1. Interactive painting stays on the CPU backend; batch users
  paint into a state array and `uploadState()`.
- Wiring the browser frame loop to this backend (render-latency model,
  stamp routing, rebuild protocol) is the remaining #8 work.

## [1.18.0] — 2026-07-12

P1 slice 5: the first SEMANTIC extraction — the simulation core is a real
ES module.

### Changed
- **`sim-core` graduated from closure fragment to `washes/sim-core`.**
  `src/washes-sim-core.js` exports `createSimCore(env)`: the pass
  functions, active-region tracking, and `simStep`, behind an explicit
  ownership contract — the host keeps owning all state (field arrays,
  dims, tunables; it reallocates and reassigns them exactly as before),
  while the core snapshots bindings (`refreshBindings()` after rebuilds)
  and re-reads the runtime-mutable set at every exported call. Eleven
  host-mutated declarations were relocated to the host; rect state moved
  into the core (read via `rectBounds()`); everything else is untouched
  closure text. The module is inlined into `washes.js` by the assembler's
  new `esm-inline` transform, so the single-file build stays
  self-contained — and is also importable directly, with typings
  (`washes-sim-core.d.ts`).
- **Proof of both properties:** the full battery is green with every
  golden bit-exact through the inlined form (the graduation changed no
  behavior), and the new `tests/sim-core-standalone.test.mjs` imports the
  module with NO host, DOM, or canvas and runs the physics on a synthetic
  32×24 grid — wet diffuses, dries, deposits settle, the rect empties.
  The standalone import also caught two closure leaks the inlined form
  masks (`s_scale`, `_edgeMode`), now part of the env contract.

## [1.17.0] — 2026-07-12

P1 slice 4: the extraction begins for real — 2,142 lines of `washes.js`
now live as source-of-truth part files.

### Changed
- **Three sections of `washes.js` are assembled from `src/parts/`.**
  `pigment-data.part.js` (the Curtis Fig. 5 pigment sets + tool
  sentinels), `sim-core.part.js` (the physics: rect tracking, paper,
  blurs, edge darkening, velocity, advection, drainage, transfer,
  evaporation, `simStep`), and `sim-backend.part.js` (the seam) are
  spliced verbatim between `PART` sentinels by `scripts/assemble.cjs`
  (`npm run assemble`; CI enforces `--check`). `washes.js` remains one
  self-contained, directly loadable file — the parts are where you edit.
  Because the splice is verbatim closure text, the carve-out itself is
  provably behavior-free: the only `washes.js` diff is the sentinel
  comments, and every golden stayed bit-exact. Parts graduate to real
  ES modules as their seams land (sim core is next, behind SimBackend);
  see `src/parts/README.md` for the rules.

## [1.16.0] — 2026-07-12

P1 slice 3: the backend seam from the migration plan is now production
code, and `paintAt`'s optional parameters are actually optional.

### Added
- **The sim backend seam (MIGRATION.md Phase 0, realized).** The frame
  loop steps the sim through `_simBackend` — a CPU adapter implementing
  the scaffold's `SimBackend` contract (`step` / `stampBrush` /
  `uploadState` / `downloadState` / `getTextures` / `destroy`) as thin
  pass-throughs over existing code, with a new `_unpackSimState` inverse
  of the state codec (rebuilds mask flags/rect and re-arms the rect
  tracker). A worker or GPU backend can now slot in behind the same
  interface. Faithfulness is proven the way the scaffold proved its
  adapter: the harness `backend` pattern shows seam-driven stepping is
  field-identical to direct `simStep` driving, a stamp through
  `stampBrush` equals the same `paintAt` call, and state round-trips
  bit-exactly; the equivalence and render goldens are untouched.

### Fixed
- **`paintAt` optionals no longer bite.** `pigment` resolves exactly as
  `paintNorm` and the pointer path do (undefined → current brush ink,
  names → indices, unknown names fail loud) — it previously threw on
  `g[undefined]`. And `strength` now defaults to 0.5 (paintNorm's
  default) — an omitted strength previously poisoned the deposit with
  silent NaNs, caught by the new regression check while fixing the
  pigment half. Closes the 1.13.0 Known item.

### Packaging
- `dist/washes.standalone.js` ships in the npm tarball (CDN script-tag
  consumers via unpkg/jsdelivr get the classic build), and
  `prepublishOnly` gates publishing behind sync-check, a fresh
  standalone build, and the full test battery. CI verifies
  `npm pack --dry-run`.

## [1.15.0] — 2026-07-12

P1 slice 2: the GPU dual-copy is now generated, not hand-maintained, and
"headless" finally means bare Node.

### Changed
- **The embedded GPU sim is generated from `washes-gpu-sim.js`.** The
  standalone entry is the source of truth; the block inside `washes.js`
  sits between `GPU-SIM SYNC` sentinels and is rebuilt by
  `npm run sync:gpu` (`scripts/sync-gpu.cjs`). The transform is
  byte-stable — its first run reproduced the previously hand-maintained
  copy exactly. CI enforces both `sync-gpu --check` and the shader-diff
  guard, so a one-sided edit fails two ways. (Full module-level
  single-sourcing still arrives with the extraction; this removes the
  hand-sync hazard today.)

### Added
- **`createHeadless()` runs in bare Node.** It previously dereferenced
  `document`, so "headless" meant "headless if the caller stubs ~100
  lines of DOM first" (exactly what the test harness does). When no
  `document` exists it now installs a minimal internal environment on
  globalThis — the same surface the harness proved sufficient to run
  the entire engine. Browsers and jsdom-style embedders never reach it.
  `tests/headless-bare.test.mjs` exercises create/paint/coverage/
  sample/state/diagnose/destroy with deliberately no shim; in CI.

## [1.14.0] — 2026-07-12

The first P1 slice: render-path work under a new byte-level safety net,
plus a drift guard for the intentionally duplicated GPU sim.

### Performance
- **`kmReflect` computes sinh/cosh from one exponential.** With
  `e = exp(bSx)`, `2·denom = (a+b)·e − (a−b)/e` and the ½ factors cancel
  in `Rlayer` — one `exp` instead of `sinh + cosh` in the render path's
  hottest call (3× per pigmented cell per frame). Honest numbers: ~1.2×
  on the isolated call (V8's sinh/cosh are decent; the sqrt and divides
  dominate the rest). Accuracy: 10M-sample domain sweep max
  |ΔR| = 1.9e-14 with zero 8-bit quantization flips; render goldens
  byte-identical. (The audited 2D-LUT idea stays on the shelf — at ~1.2×
  for five lines versus a lookup table with palette-rebuild plumbing,
  this is the better trade today.)

### Testing
- **Render byte-hash goldens.** The equivalence pattern freezes sim
  fields; the new `render` pattern freezes the composited RGBA bytes
  (FNV-1a) across four scenarios — virgin paper, splash + steps, custom
  palette (color-derived K/S), transparent mode. In `all` and CI.
  Regenerate only for an intended visual change, with the measured
  byte-level impact stated in the commit.
- **GPU dual-copy drift guard.** The WebGL2 sim intentionally exists
  twice (embedded in `washes.js` + the `washes/gpu-sim` entry; see
  1.0.1). `tests/gpu-sync.test.cjs` now fails CI unless all 11 shader
  sources are byte-identical between the copies. This is the interim
  guard until the extraction work single-sources them (ENGINE_REVIEW
  P1#6); failures are fixed by porting the edit to both copies, never by
  allowlisting.

### Notes
- `fadeStep`'s per-tick inner closure (flagged in the review) was
  examined and deliberately left: hoisting it would trade one 10 Hz
  function allocation for per-cell context-slot reads in the hot loop —
  the cure costs more than the disease.

## [1.13.0] — 2026-07-12

The engine-review P0 release: performance work verified behavior-preserving
by a new golden-equivalence suite (all four changes reproduce the previous
engine's fields **bit-exactly** on seeded scenarios), plus mechanical
enforcement that the type declarations match the runtime.

### Performance
- **Active-region shrink is finally wired.** `shrinkActiveRect` was fully
  written and documented ("runs every ACTIVE_SHRINK_INTERVAL frames in the
  main loop") but had no call site — and `create()` starts the rect
  full-grid for the first composite, so in practice **every session ran
  every rect-bounded pass over the whole grid forever**. It now runs from
  `simStep` every ~30 frames: the rect tightens to live content and empties
  after a full dry-down (re-arming simStep's early-return). Headless
  benchmark (648×540 grid, six local stamps + 2000 steps, best of 3):
  **44.7 s → 3.2 s (≈14×)**. Real-canvas gains scale with how much of the
  sheet is idle.
  - The shrink criterion was refined while wiring: cells with `wet > 1e-6`
    are kept (every pass gates its work on wetness; the original
    g/pressure-only test froze still-wet clear-water halos mid-flight), and
    pressure is only consulted on **interior** cells (splash modes write
    pressure to the outermost ring, which no pass ever evolves — one deluge
    would have pinned the rect at full-grid forever; see Known below).
- **`evaporate` skips settled cells.** The dry-settle branch rewrote ~10
  values per cell per step (×2/frame) for cells that settled long ago —
  wet 0, no suspended pigment, velocity zeroed at settle, fade spring at
  rest. Every such write is a provable no-op; both the fast and masked
  paths now skip them.
- **`movePigment` buffer copies are rect-restricted.** Nine full-grid
  array passes per sim step (pre-copies, clamped copyback, diffusion
  snapshot — ~54 MB/frame of traffic at 746k cells) now cover the active
  rect padded by one cell, which is exactly where the advection passes
  read and write.
- **Edge darkening is rect-restricted.** Was a full-grid binarize plus two
  full-grid separable box blurs per call (~10 full-grid passes/frame);
  now a padded-window binarize and a new `boxBlurRect` produce identical
  values everywhere they are read.

### Fixed
- **`washes.d.ts` matches the runtime again — mechanically.** Nine
  GPU/WebGL isolation toggles were undeclared, `webgl` was declared twice,
  and the header still said "authored against v0.98". All fixed, and the
  new `tests/api-surface.test.mjs` reflects over a live instance and fails
  CI on any future drift in either direction (runtime 136 = declared 136,
  empty allowlist).

### Testing
- **The harness asserts.** It was a diagnostic instrument (printed
  measured vs expected for a human); every pattern now checks its
  documented expectations and exits non-zero on failure. `Math.random` is
  seeded (mulberry32) so runs are bit-reproducible.
- **Equivalence goldens.** Five scripted scenarios (full-rect splash +
  dry-down, two-corner strokes, masked splash, open-edge drain,
  fade-enabled steps) checkpoint per-field statistics against
  `tests/equivalence-goldens.json` at 1e-9 relative tolerance. This suite
  caught a real semantic issue in the first shrink criterion before it
  shipped.
- **`active-rect` pattern** documents the tracking lifecycle (full on the
  virgin damp sheet → empty when dried → local rect for local paint →
  empty again).
- **CI workflow** (GitHub Actions): harness, texture parity, API surface,
  standalone build, and `tsc --strict` on Node 20; plus an advisory
  Playwright job for real-browser WebGL smoke.

### Known (pre-existing, documented while here)
- **Boundary-ring pressure never decays.** Splash modes write pressure to
  the full grid, but every pressure-evolving pass iterates the interior
  only, so the outermost ring keeps its splash pressure forever (probe:
  exactly the 2372-cell perimeter pinned at ~15 after one deluge). It is
  dead state — nothing reads it once neighbors dry — and the shrink
  criterion sidesteps it; an actual cleanup is queued for the API 2.0
  batch.
- **`paintAt` throws when `pigment` is omitted** despite the parameter
  being typed optional (the deposit path indexes `g[pigmentIdx]`
  unguarded). Queued for the same batch.

## [1.12.1] — 2026-06-10

### Fixed
- **`palette()` now refreshes lib-built pigment swatches.** Swapping the
  palette updated the pigments correctly but emitted only `paletteChange`,
  which the standard swatch-refresh wiring doesn't listen for, so the picker
  kept showing the old colors. `palette()` now also dispatches `pigmentchange`
  (the event hosts already use to rebuild swatches), so the visible swatches
  track the active pigments. `buildPigmentSwatches()` already reads the live
  pigment set, so a host that rebuilds on either event shows the new inks.

## [1.12.0] — 2026-06-10

### Added
- **Transparent canvas.** `create({ transparent: true })` is now honored (the
  option was previously ignored), and `transparent(true|false)` re-renders
  immediately. In transparent mode, paper-thin and unpainted areas fall to
  alpha 0 so the canvas composites over whatever is behind it (photography,
  DOM, a CSS gradient via `background()`); painted pigment stays fully opaque
  and is still composited via Kubelka–Munk against the configured paper color,
  so hue is unchanged — only the empty paper becomes see-through.

### Fixed
- **Opaque paper was accidentally see-through.** Output alpha was purely
  pigment-thickness driven in every mode, so unpainted paper rendered at
  alpha 0 even when transparency was off — an opaque-background page could see
  through the "paper" to the page behind the canvas. Opaque mode now renders
  paper as a solid sheet (alpha 255); only transparent mode lets it fade.

### Notes
- Pigment tints what is behind it: KM composites against the configured
  `paperColor`, so over a busy backdrop a thin wash reads as that paper hue at
  low opacity, not as the backdrop. Set `paperColor` to suit the composite.
## [1.11.0] — 2026-06-10

### Added
- **Arbitrary masks.** The per-cell mask field is now writable from any shape,
  not just rectangles:
  - `maskPath(d, opts)` — freeze cells inside an SVG path string. Coordinates
    are a 0..1 viewBox mapped to the grid by default (resolution-independent);
    `opts.viewBox=[w,h]` for custom units, `opts.grid=true` for raw grid cells,
    `opts.invert` to flip. Even-odd fill.
  - `maskImage(src, opts)` — freeze cells where an already-loaded image is
    opaque (alpha ≥ `opts.threshold`, default 0.5). `src` is any drawImage-able
    source; URL/File loading stays the host's job so the engine remains
    synchronous and dependency-free.
  - `maskInvert()` — flip every cell's masked state.

  All route through the same field, GPU sync, and forced recomposite that
  `maskNorm`/`removeMask` already used, so masked cells freeze in every CPU and
  GPU pass exactly as rectangular masks do.

### Notes
- The mask is boolean per cell, so shape edges are grid-resolution (no
  sub-cell anti-aliasing). Raise quality / grid resolution for crisper edges.
- `maskPath` needs `Path2D` (all modern browsers; absent in bare Node — the
  engine warns and no-ops rather than throwing).
## [1.10.0] — 2026-06-10

### Added
- **Custom pigment palettes — `palette()`.** Redefine the three working
  pigments without touching the simulation. Each entry is a color
  (`{ color:'#635bff', granulation?, staining?, density? }`, with Kubelka–Munk
  K/S derived from the color) or explicit `{ K:[3], S:[3] }`. `palette(null)`
  restores the stock set; `palette()` returns the resolved records; also
  settable via `create({ pigments:[...] })`. Indices 0/1/2 and the names
  rose/yellow/blue now map to your inks, so all existing paint calls and the
  three-channel mixing model work unchanged — a limited palette, exactly as a
  painter works. Forces a full recomposite (not a per-frame call); emits
  `paletteChange`.

### Notes
- The color→K/S inversion targets the layer's full-thickness reflectance
  (R∞ = 1 + K/S − √((K/S)²+2K/S)) and sets scattering so a dried saturated
  stamp lands within a small ΔE of the requested hex over white paper. Over a
  **tinted** paper the result shifts warmer/cooler — pigments are an identity,
  not an exact screen color. Pair with `paperColor()` accordingly.
- True >3-pigment palettes remain out of scope: the simulation has exactly
  three channels end to end. `palette()` redefines those three; it doesn't
  multiply them.
- The pre-existing `pigments()` (lists available indices/names) is unchanged
  and now reflects custom names.

## [1.9.2] — 2026-06-10

### Fixed
- **`paintText` with pigment names painted nothing.** The shared pigment
  resolver's doc comment promised name resolution for paintText, but the
  implementation passed the raw string into the stamp path, which threw on
  the first stamp — so `paintText('FIELDS', { pigment: 'blue' })` silently
  painted zero stamps. Names now resolve exactly as in `paintNorm`.
- **`paintText` type declarations matched neither inputs nor output.**
  Declared `Promise<void>` (actual: synchronous stamp count — now typed
  `number`); `strength` and `sampleStep` were accepted but undeclared (now
  declared); `fontFamily`/`brushSize`/`onComplete` were declared but ignored
  (removed). x/y documented as text CENTER in grid cells, fontSize as grid
  cells.

## [1.9.1] — 2026-06-10

### Changed
- **Idle recovery dwell 2.5s → 1s** (and matching 1s shift cooldown).
  Quarter → full now restores in roughly 2–3 seconds of rest instead of ~7.
  1s is the floor we recommend: below ~0.8s the governor starts shifting
  during natural between-stroke pauses, which reads as resolution flicker.

## [1.9.0] — 2026-06-10

### Fixed
- **Governor never recovered while idle.** The performance governor measured
  frames only while the simulation was running, so once the canvas dried (or
  was dried manually) and the sim idled, no measurements accumulated and the
  resolution stayed parked at its reduced level indefinitely. The governor
  now climbs back toward `full` while idle, one level per ~2.5s dwell —
  idle is the cheapest time to restore resolution (the resample competes
  with nothing) — and the next stroke simply re-downshifts, art-preserved,
  if the restored level genuinely can't be sustained.

## [1.8.0] — 2026-06-10

### Fixed
- **Governor stuck at its lowest level.** Upshift was interval-driven with a
  13ms threshold — but on a vsync display, healthy rAF intervals are pinned
  to the refresh period (~16.7ms at 60Hz), so the threshold could never be
  met and the governor sat at its lowest level forever regardless of
  headroom. Upshift is now driven by **busy time** (actual work per frame,
  loop start → governor tick): sustained <~9ms of work steps up. Downshift
  remains interval-driven (missed vsync is the correct over-budget signal).

### Changed (breaking for 1.5–1.7 `perflevel` consumers)
- **Perf levels renamed `full` / `half` / `quarter`** (approximate cell count
  vs base resolution) — previously `high`/`medium`/`low`, which collided with
  the quality **preset** names. The vocabulary is now disjoint by design:
  *presets* (`quality()`: auto/high/medium/low/minimum) are feature bundles;
  *perf levels* (`perfLevel()`, `state().perfLevel`, the `perflevel` event)
  are resolution fractions. Affects the event detail, both getters, and
  `diagnose()`.

## [1.7.0] — 2026-06-10

### Fixed
- **Stroke teleport on rescale.** A grid rebuild mid-stroke zeroed the
  brush's last stroke point, so the next pointer move interpolated a stroke
  from the top-left origin to the pointer — visible as a diagonal line when
  the perf governor shifted while drawing. The last stroke point (pointer
  brush and `strokeTo` pen alike) is now rescaled into the new grid, so a
  stroke continues smoothly across any rescale.
- **`toGrid()` type declaration.** Returned `{x, y}` at runtime but was
  declared `{gx, gy}`; the declaration now matches reality.

### Changed
- **Quality presets keep the canvas.** Switching between
  `auto`/`high`/`medium`/`low`/`minimum` now resamples the painting into the
  new grid instead of wiping it — switching quality mid-piece no longer costs
  the piece. The Resolution slider (bare `scale(v)`) keeps its historical
  wipe; `scale(v, { preserve: true })` is the new opt-in for hosts that want
  preservation there too.

## [1.6.0] — 2026-06-10

### Added
- **`quality('auto')`.** The autoPerf governor is now a first-class quality
  preset. Selecting it hands the resolution knob to the governor (shifts
  between high/medium/low under load, preserving the painting); selecting any
  manual preset takes control back — the governor is disabled and the base
  scale restored art-preservingly before the preset's own (art-wiping) scale
  change applies, exactly as manual presets always have. The `quality()`
  getter reports `'auto'` whenever the governor is enabled, however it was
  turned on, so UIs stay truthful. Invalid-preset warning updated to mention
  `'auto'`.

## [1.5.0] — 2026-06-10

### Added
- **Auto performance throttler.** `autoPerf(true)` lets the engine shift grid
  resolution between three levels — high / medium (1.4× coarser) / low
  (1.9× coarser) — based on measured frame cost while the sim is active,
  **preserving the painting across every shift**. Hysteresis plus cooldowns
  prevent flapping: sustained frames over ~26ms step down (3s cooldown
  between shifts); a much longer run under ~13ms steps back up (5s cooldown).
  Frames are only measured while the simulation is actually running, so idle
  canvases never trigger upshifts they can't sustain. `autoPerf(false)`
  restores the original resolution (also preserving). New `perfLevel()`
  getter, `'perflevel'` event, and `autoPerf`/`perfLevel` in `state()` and
  `diagnose()`.
- **Art-preserving rescale (internal).** `rebuildScale` can now resample
  every persistent field — wetness, velocity, suspended and deposited
  pigment (bilinear), and the mask (nearest-neighbor) — into the new grid
  instead of wiping. This is what makes the governor's shifts invisible
  apart from resolution itself. Explicit resolution changes (the Resolution
  slider, `remeasure()`) keep their existing wipe behavior unchanged.

### Notes
- Densities, not totals, are preserved across resampling — the painting
  looks the same at the new resolution; fine detail below the coarser grid's
  Nyquist limit is genuinely lost on downshift and does not return on
  upshift (it was rendered, not stored).
- Paper texture regenerates at each new resolution, so granulation patterns
  shift subtly across levels; deposited pigment is unaffected.

## [1.4.0] — 2026-06-09

The ergonomics release: everything on this list came out of building real
hosts against 1.2/1.3 (a tooling playground, embedded product panels, and
generative pieces) and writing down what hurt.

### Fixed
- **Idle accounting.** The wet/suspended totals the auto-idle gate reads were
  declared but never updated, so the sim idled on a fixed timer after any
  paint regardless of wetness — washes froze mid-dry. The totals are now
  maintained on idle-check frames (O(N) every 30 frames), so auto-idle
  respects actual wetness. `runUntilDry` remains the strict
  every-cell-bone-dry option.

### Added
- **Host size safety.** A host that measures ~0 at `create()` (display:none,
  in-flow aspect-ratio box before layout) no longer yields a permanently
  mis-sized canvas: the engine warns once, then rebuilds automatically when
  the host gains real size (ResizeObserver, rAF-poll fallback). Live resizes
  are deliberately not auto-rebuilt (a rebuild wipes the painting) — call
  `remeasure()` for that. New `size: {width, height}` create option overrides
  measurement entirely.
- **Lifecycle events.** `on('idle'|'active'|'dry'|'rescale', cb)` →
  unsubscribe. `'dry'` fires once per wet episode when the canvas settles with
  essentially no wetness left — the long-requested "onDryDone".
- **Sim state in `state()`.** `isIdle`, `totalWetness`, `totalSuspended`
  alongside the existing configuration snapshot.
- **`diagnose()`.** One call answering "why is my canvas blank": renderer
  (gpu/cpu), grid + display + host sizes, degenerate-host flag, idle state,
  total wetness.
- **Watercolor verbs.** `lift`/`liftNorm` (move dried deposit back into
  suspension — the hidden prerequisite for any rinse), `flood` (soak the
  sheet), `blot`/`blotNorm` (dab water + floating pigment away),
  `pour(dx,dy,strength)` / `endPour()` (tip the basin: gravity + open edges,
  then restore).
- **`Washes.createHeadless({width,height})`.** Fixed-size, CPU, pointerless,
  detached-host instance for tests/CI.
- **`Washes.tiers`.** The 100+ method surface grouped: `core` (compose with
  these), `tuning` (sensible defaults), `debug` (diagnose, don't compose).

### Notes
- `paperColor()` already accepted CSS/hex strings since 1.1; now documented
  as the norm. The subtractive three-pigment model (rose/yellow/blue mixing
  on a light ground) is documented in the type declarations.
- GPU first-frame health checks with automatic CPU fallback were scoped out
  of this release: pixel-readback heuristics could not be verified headless.
  `diagnose()` plus the degenerate-host rebuild cover the observed blank-canvas
  cases; auto-fallback remains future work.

## [1.3.0] — 2026-06-09

### Added
- **`runUntilDry(v?)`** — keep the simulation stepping until the wash is
  *completely* dry, then idle automatically. Unlike `keepSimulating` (which
  runs every frame forever until toggled off), `runUntilDry` stops on its own
  once no cell is wet, so it doesn't burn CPU after drying. Targets the common
  complaint that a localized stroke freezes mid-dry: the auto-idle heuristic
  shuts the sim off once the *canvas-average* wetness dips below the settle
  threshold, which a small wet region barely moves — so it idles while still
  visibly wet. `runUntilDry` measures the wet field directly and keeps going
  through the full drying tail.

### Notes
- `runUntilDry` reads the wet field directly rather than the internal
  `lastTotalWet` idle accumulator, which is **not maintained** in this build
  (declared and read by the idle check but never updated) — the reason the
  default auto-idle fires a fixed grace period after any paint regardless of
  how wet the canvas still is. Fixing that accumulator (so the *default* idle
  respects real wetness) is left as separate work to avoid changing default
  behavior in a minor release. The scan runs only on idle-check frames and
  breaks on the first wet cell, so the cost is negligible and opt-in.

## [1.2.0] — 2026-06-09

A second ergonomics pass, driven by building ten generative pieces on top of
1.1 and noting the authoring layer that had to be hand-written every time.
**Backward-compatible** except for one deliberate fail-loud change (see
`brushMode`). Verified headless on the CPU path (32-check functional + correctness
suite, a 150-frame generative drive, full-file parse, and `tsc --strict`);
GPU/visual behavior remains browser-QA.

### Added (ergonomics)
- **Normalized motion/wetness twins.** `addVelocityNorm` / `stirNorm` /
  `rewetNorm` / `dryNorm` mirror `paintNorm` and `maskNorm` — positions are
  fractions in 0..1, `nradius` a fraction of the smaller side (default 0.03), so
  the whole spatial surface can be addressed without multiplying by the grid
  size. No-arg `rewetNorm` / `dryNorm` keep the whole-canvas behavior.
- **Continuous strokes.** `strokeTo(gx, gy, opts)` remembers the previous point
  and lays a line of overlapping dabs to the new one; `strokeToNorm`, a one-call
  `line(x0, y0, x1, y1, opts)`, and `penUp()` round it out. Replaces the
  point-to-point interpolation loop that nearly every piece reimplemented.
  `opts`: `{ pigment, strength, radius, spacing }` (`nradius` for the Norm form).
- **`clearPaint()`.** Clears pigment, wetness and motion but **keeps**
  configuration *and the freeze mask* — the regenerating-loop counterpart to
  `reset()` (which also wipes the mask). Removes the re-lay-the-grid /
  re-apply-every-setting boilerplate after each generation. `reset()` and
  `clearPaint()` both lift the stroke pen.
- **Managed frame loop.** `onFrame((dtMs, elapsedMs, instance) => …)` registers a
  callback invoked after each simulated/rendered frame and returns an
  unsubscribe function. Callbacks are wrapped so a throw can't kill the render
  loop. Replaces the hand-rolled `requestAnimationFrame` + `t0` bookkeeping.

### Added (capability)
- **Field sampling.** `sample(gx, gy)` (and `sampleNorm`) returns the cell's
  `{ wetness, mask, velocity, suspended, deposited, pigment, density }`, and
  `coverage(threshold?)` returns the fraction of inked cells. Generative pieces
  can now read their own field — grow toward wet, stop when full — instead of
  running fully open-loop.

### Changed
- **`brushMode` fails loud.** An unknown mode name now **throws** (with the valid
  list) instead of silently warning and keeping the old mode — a typo was
  previously an invisible no-op. The valid set is discoverable via
  `wc.brushModes()` and the static `Washes.brushModes`. *(Behavioral change for
  callers that passed invalid names and relied on the silent no-op.)*

### Fixed (ergonomics)
- **`create()` no longer depends on the host being positioned.** The canvas is
  `position:absolute; inset:0`, so a statically positioned host let every
  instance's canvas escape to the nearest positioned ancestor and overlap.
  `create()` now promotes a `static` host to `position:relative` (and clips
  `overflow`), honoring any explicit non-static value. Removes a real
  multi-instance foot-gun.

## [1.1.0] — 2026-06-08

API ergonomics pass + two new capability areas. **Fully backward-compatible:**
every prior call signature still works; all additions are new methods or new
argument forms. Verified headless on the CPU path (25-check behavior suite +
full-file parse + `tsc --strict`); GPU/visual behavior remains browser-QA.

### Fixed (ergonomics)
- **`paperColor` no longer fails silently.** It now accepts a CSS/hex string
  (`'#fdf3ee'`, `'#fff'`, `'rgb(...)'`) in addition to `(r, g, b)` floats, and
  **throws** on an unparseable string or non-finite numbers instead of storing
  `NaN` (which rendered the whole canvas black — the original foot-gun).
- **Rainbow brush no longer throws.** Painting the rainbow by index `3` (the GPU
  sentinel) hit an undefined array on the CPU path; `3` is now mapped to the CPU
  rainbow sentinel and its weights are initialised on first use.
- **Gravity "just works".** A positive `gravityStrength()` in the default
  `closed` edge mode was a silent no-op (bias only applied in
  `gravity`/`closed-gravity`). Setting a strength now auto-promotes
  `closed → closed-gravity` (and reverts at 0), so tilt takes effect without
  having to discover `edgeMode()`.
- **Setters chain.** `paintLoad`, `waterLoad`, `gravityStrength`,
  `gravityDirection`, and `fadePainting` now return the instance when called
  with an argument (and still return the value when called as a getter), so
  `wc.paintLoad(0.3).waterLoad(1).fadePainting(true)` works.

### Added (ergonomics)
- **Normalized coordinates.** `paintNorm(nx, ny, nradius?, pigment?, strength?)`
  and `maskNorm` / `unmaskNorm` take fractions in 0..1 over the canvas, so
  callers never juggle grid-vs-display-vs-viewport spaces. `maskNorm` maps to the
  correct client coordinates internally.
- **Coordinate introspection.** `displayRect()` returns the live CSS rectangle of
  the canvas (`x, y, width, height, dpr`) — the exact space `maskRect` measures
  against — and `toClient(gx, gy)` is the inverse of `toGrid`. No more reaching
  into the DOM to compute mask geometry.
- **Arbitrary-direction gravity.** `gravityVector(x, y)` sets a free
  (normalized) gravity vector; `gravityDirection` additionally accepts an **angle
  in degrees** (0 = right, 90 = down) or an `{x, y}` vector, not just the
  8-compass names.
- **`fadePainting(ms)`** — a positive number enables fade and sets its half-life
  in one call; `0`/`false` disables; `true` toggles.

### Added (features)
- **Velocity injection — `addVelocity(gx, gy, vx, vy, gridRadius?)`** (alias
  `stir`). Pushes velocity into the fluid within a radius (squared falloff) and
  wets the region enough that the velocity actually transports pigment. Motion or
  gesture input can now stir a wash directly instead of faking it with water
  deposits + gravity.
- **Local wet/dry — `rewet(gx, gy, gridRadius?)` and `dry(gx, gy, gridRadius?)`.**
  Regional versions of the previously global-only calls: `rewet` raises wetness
  and lifts deposited pigment back into suspension inside the circle; `dry`
  settles suspended → deposited and zeroes the fluid there. Both respect the
  freeze mask. No-arg calls keep the original whole-canvas behavior.

### Verification status
- **Verified (headless, CPU):** all new/changed methods exist and behave —
  hex/`rgb()` parsing, throw-on-bad-input, chaining, `fadePainting(ms)`, rainbow
  by name and index, `paintNorm`, gravity angle→vector and named-dir clearing,
  `addVelocity`/`stir`, regional + global `dry`/`rewet`, `displayRect`/`toClient`
  math, `maskNorm`/`unmaskNorm`. Engine parses; `tsc --strict` on declarations
  passes.
- **Pending browser/GPU QA:** the *visual* result of velocity injection and
  regional wet/dry, and parity of these ops on the WebGL2 path, need a real
  context. The new sim writes target the CPU fields (the default path) and call
  the existing GPU resync hooks; GPU-side visual parity is unverified here.

## [1.0.1] — 2026-06-07

### Fixed
- **Texture brushes crashed on the CPU path.** v1.0 kept the six call sites to
  `_smoothNoise2D` inside `_ensureTextureNoise` but dropped the function
  definition, so selecting any texture brush mode (crayon / dryBrush / salt /
  splatter) and painting threw `ReferenceError: _smoothNoise2D is not defined`.
  Restored the helper (the v0.98 hash-based value-noise definition). Texture
  brushes work again on the CPU, and the GPU path now has fields to upload.

### Added
- **GPU texture brushes match the CPU look.** The WebGL2 backend previously
  synthesized brush-mode noise procedurally (hash / fbm / Worley) — a look-alike,
  not a match. It now samples the *same* precomputed noise fields the CPU uses,
  uploaded via the new `GpuSimHandle.setBrushTexture(field, w, h)`, and applies
  the CPU's exact deposit-multiplier math (direct `baseThresh ± bandHalf`
  smoothstep, paper-height blend, motion anisotropy, per-index-hash bristle
  skip). The procedural-era per-stamp deposit cap is removed.
- Package now ships an optional GPU entry point: `import … from "washes/gpu-sim"`
  alongside the main `import … from "washes"`.
- **GPU sim folded into the core library (opt-in).** `washes-gpu-sim` is now
  embedded inside `washes.js` as an internal factory, so the library is a single
  self-contained file. GPU activation is **opt-in** via `Washes.create(el, { gpu:
  true })`. Auto-on was implemented first but reverted: in-browser it rendered
  incorrectly (a flat fill), and because GPU init throws no error the failure is
  silent (not catchable), so enabling it by default would break every WebGL2
  browser. The CPU path is the verified default until the GPU render is validated
  in a browser. Shader-compile failures still fall back to CPU automatically. The
  standalone `washes/gpu-sim` entry point is retained for direct use.
- `tests/texture-parity.test.mjs` — proves the deposit math matches the CPU lib.

### Verification status
- **Verified (headless):** the CPU deposit formula and the JS reference that the
  shader transliterates match the real lib **to < 1e-4 per cell** across all four
  modes (`npm run test:texture-parity`). Core fluid-sim regression harness and
  `tsc --strict` on all declarations pass.
- **Pending browser validation:** the GLSL compile/run and the GL wiring
  (`setBrushTexture`, sampler binds) cannot be exercised without a WebGL2 context.
  The shader is a line-for-line transliteration of the verified JS reference; run
  `texture-parity` against the GPU handle in a browser to confirm runtime parity.

### Known parity item (not addressed here)
- GPU pigment deposit uses linear `falloff`; the CPU uses `falloff²`. This affects
  overall stroke softness for *every* pigment stamp (wet included), not the
  texture speckle (which is governed by the now-matched deposit multiplier).
  Aligning it is a one-token change that also shifts the plain-wet path, so it is
  left for a dedicated visual check.

## [1.0.0]
- WebGL2 GPU backend (`washes/gpu-sim`): full fluid pipeline (velocity update,
  semi-Lagrangian advection, transfer/evaporate, wet diffusion, edge pipeline)
  with MRT ping-pong; entry-point split from the core library.

## [0.98.0]
- Texture brushes (crayon / dryBrush / salt / splatter) with per-mode dryness,
  paper rejection, anisotropy, and bristle-skip controls; wetness heatmap.
