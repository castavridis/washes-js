# Runs row-pulsing — investigation note

*2026-11-22, against engine 2.4 + the v2.5 pigment-permanence work
(commit 659c07a). Status: **diagnosed, two fixes prototyped and measured,
both REVERTED after a perceptual regression.** This note exists so the next
attempt starts from the measurements instead of re-walking them. The probe
tooling lives at `engine/tests/probes/run-pulse-probe.mjs`.*

## Symptom

With `runs` + gravity (the glaze-gravity / glaze-outward demos), a fed
stripe shows **variegated lines across the flow direction** while water
streams through it — many parallel light/dark pigment bands — which
"snap into fuzzy focus" (go soft) once the flow stops and ordinary
diffusion wins. First reported against a blue stripe under radial gravity;
reproduces with any sustained-fed stroke under compass gravity.

## Diagnosis (measured)

Metric: the harness's `_debug_runs_zig` — mean second difference of a
field along y over wet cells, relative to its mean (0 = smooth). Scores,
20 steps into the harness's standard drip scenario (360×360, waterLoad 2,
gravity 0.02, evaporation 8):

| field | zigzag |
|---|---|
| wet (water) | **0.892–0.966** |
| suspended g | 0.470 |
| deposit d | 0.418 |
| g + d (harness metric) | 0.449 (checked < 0.6; was 0.82 pre-2.4.1) |

So the **water itself travels as a bead train**: solitary beads
(wet 0.6–0.75) every ~5 rows with a thin hold-film trail (0.12–0.27)
between — see the per-row dump in the probe. The pigment simply prints
each bead's dwell time as a line. Everything decays to zero zigzag once
flow stops, matching the "snaps soft" observation.

**The pulse generator** is the pinned-edge peak release in
`_runWaterPass` (src/washes-sim-core.js, the `best === c` branch of the
gather logic): a drip's *head* already distinguishes wet from dry ground
(`RUN_BEAD_SPEED` 0.95 onto dry paper, `RUN_STREAM` 0.5 over wet), but a
gathered *peak* always released `(w − hold) · RUN_BEAD_SPEED` — blast,
starve, refill from the lateral gather (`RUN_LATERAL` 0.5/pass), blast
again. A relaxation oscillator feeding every established channel a train
of discrete beads. Secondary mechanism: `RUN_CARRY = 0.5` makes pigment
lag the water, so dwell-time variation becomes deposit variation.

Ruled out: edge darkening (banding identical with it off) and the v2.5
wet stain (banding identical at `wetStain 0`; the stain only *freezes* a
share of the transient — final fixed-band contrast 0.114 vs 0.069 in the
stripe scenario).

## Experiments

1. **`RUN_MIX = 0.5` stir** — each `_runMove` donor→receiver transfer
   also relaxes the pair's suspended-pigment difference by
   `RUN_MIX × amt/w` (symmetric, mass-conserving, order-preserving).
   Channels: 0.449 → 0.394 (weak — trail cells at the hold film never
   move again, so nothing revisits them). Broad stripe body: the only
   thing that helped (in-wash dg contrast 0.268 → 0.227, frozen residue
   0.114 → 0.103); ablation confirmed the stripe gain was all stir.
2. **`RUN_CARRY_STREAM = 1.0`** (head/bead/stream moves carry pigment at
   the water's own rate, no lag) — **worse** (g zig 0.47 → 0.48): the
   suspended pigment then rides *in* the beads, and the beads are the
   banded thing. Abandoned.
3. **Streamed peak release** — give the peak the head's wet-or-dry rule:
   `free = (w − hold) · (wd <= RUN_FILM ? RUN_BEAD_SPEED : RUN_STREAM)`.
   Water zigzag collapsed 0.89 → 0.20; pigment 0.449 → 0.288; all 302
   harness checks passed (drip counts/straightness/coverage/mass intact,
   zigzag threshold tightened to 0.45); stain-trail verification intact.

## Why it was reverted

With fixes 1 + 3 shipped to the demos, the user judged the result
**worse: "slower and more pronounced."** Plausible mechanism, consistent
with the numbers: feeding channels at half rate makes drips visibly
slower and lengthens every cell's wet residence; lines that previously
flashed past now *linger*, and the longer dwell lets the v2.5 wet stain
fix more of the banded pattern permanently. The step-count-indexed
metrics (zigzag at step N) cannot see a time-integrated, render-side
effect like that. Lesson: **any further attempt needs a time-integrated
or rendered-frame metric** (e.g., banding contrast summed over the run's
visible lifetime, or golden-frame diffs at fixed wall-clock points), plus
an eyeball pass in `demos/glaze-gravity.html` before claiming a win.

## Untried directions

- Release cadence tied to *inflow*: let the peak release what its stretch
  gains per pass (steady-state throughput preserved — drips keep their
  speed) instead of a fixed fraction of its standing water. Attacks the
  oscillation without halving flow.
- Stir-only (experiment 1) as a cheap partial: roughly neutral in
  channels, ~15% better in stripe bodies, no speed change. Was never
  evaluated by eye on its own.
- Damp the wet-stain stick on cells with active run throughput (water
  moved this pass), so the transient never fixes — trades away some
  stain-trail strength; the trail mostly forms at the hold film where
  throughput is already zero, so the cost may be small.
- Render-side: the lines live in `g + d` of *wet* cells; a slight
  wetness-weighted smoothing at render time would soften the transient
  without touching the sim. Cheapest, least physical.

## Pointers

- Mechanism code: `engine/src/washes-sim-core.js` — RUNS comment block
  (~line 135), `_runMove` (~2218), `_runWaterPass` gather/release
  (~2440–2490), the head's wet-or-dry rule (~2438).
- Harness metric + check: `engine/tests/washes-test-harness.cjs`
  `_debug_runs_zig` (~1340) and the "drips stream smoothly" check.
- Probe: `node engine/tests/probes/run-pulse-probe.mjs` (run from
  `engine/`) — zigzag split by field, per-row drip dump, time evolution.
