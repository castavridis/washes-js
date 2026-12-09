# N-channel GPU plan — lifting the CH === 3 gate

Status: **implemented** (v2.6.2, `washes-gpu-sim` v0.100.0) — see the
2.6.0 CHANGELOG block "The GPU sim goes N-channel". The shipped design
follows this plan: RGBA plane groups (P = ceil(CH/4)), the mask and the
glaze re-wet arm evicted to their own planes, per-group passes held
bit-identical to the fused CH = 3 pipeline through the restructuring,
a codegen'd render shader, and `gpu: true` compositing sim textures on
the render context. Deviations from the letter of the plan are noted in
the CHANGELOG entry (notably: the GPU brush was also re-dosed to match
the CPU core, and stamp flushing now chunks past 32 per frame).
In-browser parity at CH = 5 and CH = 12 is covered by
`tests/browser/nch-gpu.spec.mjs`. The original plan text follows,
unchanged.

## Why the gate exists

Every GPU-side structure hard-packs three pigment channels into one RGBA
texel:

| Texture | Packing today |
| --- | --- |
| `fluid` | (u, v, pressure, wet) — channel-independent |
| `pigment` | (g0, g1, g2, –) |
| `deposit` | (d0, d1, d2, **mask**) |
| `paper` | (paperH, –, –, –) |
| glaze `fixedBase`/`fixedTop` | (f0, f1, f2, arm in `.a` of top) |

The shaders mirror the packing (`vec3 g_val = pig.rgb`), the per-pigment
constants arrive as `vec3` uniforms (`u_density`, `u_staining`,
`u_granulation`), and the fused transfer+evaporate pass writes its three
outputs through MRT. None of that has a channel count; all of it has
"three".

## Target layout

Let `P = ceil(CH / 4)` — the number of RGBA **plane groups**.

- `pigment[P]`, `deposit[P]` texture arrays (RGBA32F as today; see
  precision note). Channel k lives in plane `k >> 2`, component `k & 3`.
- **mask moves out of `deposit.a`** into its own R8/R32F texture — the
  slot stops existing once deposit is a full plane group. This is the one
  layout change that also touches the CH = 3 path, so it lands first and
  alone (same-output refactor, goldens must stay byte-exact).
- glaze: `fixedBase[P]`, `fixedTop[P]`, plus a small `arm` texture
  (today it hides in `fixedTop.a` — same eviction as mask).
- `fluid`/`paper` unchanged (channel-independent).
- Per-pigment constants: `uniform vec4 u_density[P]`, `u_staining[P]`,
  `u_granulation[P]`; K/S for the render as `uniform vec3 u_K[CH]`,
  `u_S[CH]` (CH ≤ 12 sits far under the guaranteed 1024 vec4 uniform
  budget; no LUT texture needed until someone wants CH ≫ 16).

## Pass structure

Channel-independent passes (`diffuseWet`, `updateVelocity`) are untouched.
The pigment passes loop over plane groups:

- **advect/diffuse**: run the existing shader once per plane group —
  same fluid input, different pigment plane bound. P draw calls instead
  of 1; no MRT pressure at all. The divergence/back-trace math is
  recomputed per group (cheap ALU) — alternatively stash (sx, sy,
  areaRatio) in a scratch RG BA texture in a prepass if profiling says so.
- **transfer + evaporate (fused, MRT)**: today writes pigment + deposit +
  fluid (3 attachments). Generalized it writes `2P + 1`. With the
  guaranteed WebGL2 minimum `MAX_DRAW_BUFFERS = 4`, that caps P at 1 —
  not acceptable. Split instead: per plane group, one pass writing that
  group's pigment′ + deposit′ (2 attachments, always legal), then one
  final fluid pass that recomputes the wet/dry decision (it needs the
  dry-fold trigger only: `wet < 0.025`, which is fluid-local — no
  cross-group dependency). The dry fold's `min(nd, maxPigment)` is
  per-channel and lives in the group passes.
- **brush stamp**: stamps carry a channel index; the stamp pass binds the
  one plane group containing it (component selected by uniform mask
  `vec4(k&3 == c)`). Rainbow stamps run once per group with a per-group
  weight vec4.
- **glaze settle/lift**: same group-looping treatment; the cross-channel
  sums the settle needs (`sNew`, `sTop`) become a two-step reduction —
  per-group `dot(v, 1.0)` partials accumulated in a 1-texel-high scratch,
  or simply recomputed per group pass with additive blending into an R32F
  totals texture. Decide by profiling; correctness first.

### Shader codegen

Keep the shaders as the template strings they are, with the group count
baked at program build: programs are compiled **per P** and cached
(`programs[P]`), exactly how the CH = 3 programs are built once today.
No `#ifdef` forest — P only changes loop bounds and attachment counts,
and P ∈ {1, 2, 3} covers CH ≤ 12.

### Channel-activity skip, GPU edition

The 2.6.1 CPU skip translates directly: the host already knows per-channel
activity (`channelActivity()`). A plane group whose four channels are all
inactive is skipped per pass — don't bind, don't draw. At the hero's
5–7-channel hours that's P = 2 with both groups live, so the win is
smaller than on the CPU; it matters at CH = 12 sparse (P = 3, often 1–2
groups live).

## Render

The WebGL KM render currently reads one pigment + one deposit texture and
mixes three channels inline. Generalized: bind `2P (+2P glaze)` textures,
accumulate K/S weighted sums over CH in a loop (uniform arrays above),
then the existing `kmReflect` per RGB. Texture unit budget: worst case
(P = 3, glaze on) is 6 + 6 + fluid + paper + mask ≈ 15 of the guaranteed
32 combined units — fine. The `wetDarken` and mask-tint tails are
channel-independent and move over unchanged.

## Precision

RGBA32F render targets need `EXT_color_buffer_float` (same requirement as
today — no change). The CPU is float32 per plane already, so parity
tolerances stay where the 3-channel parity harness put them.

## Validation — in order, nothing blind

1. **Mask/arm eviction refactor at CH = 3** (CPU + GPU layouts): render
   goldens byte-exact, glaze-gpu-parity green. Ships alone.
2. **Per-pass parity harness at CH = 5 and 12**: extend
   `tests/glaze-gpu-parity.test.mjs`'s pattern — drive CPU and GPU one
   pass at a time from identical uploaded states, compare fields within
   the existing tolerances. The `forceAllChannels` valve pins the CPU
   loops for apples-to-apples.
3. **Browser CI**: the dev container now runs real Chromium under
   Playwright (`tests/browser/`, chromium-1228 cached; worker-mode.spec
   proves the harness pattern). GPU specs run with SwiftShader in CI —
   the parity spec joins `glaze-gpu.spec.mjs`.
4. **The runs rule flips last**: `palette()` away from 3 channels stops
   refusing the GPU handle only when the full pass matrix is green at
   CH = 5 and CH = 12, mixed and glaze.

## Effort and risk

Roughly: layout eviction 1 session; group-looped advect + transfer 1–2;
stamps + rainbow 1; glaze settle reduction 1–2 (the risky one — settle is
branch-heavy and the reduction changes its shape); render + parity harness
1–2. The known risks: the settle reduction's cross-channel sums (get the
additive-blend totals bit-honest or accept documented tolerance), MRT
count portability (solved by the 2-attachment split above), and program ×
P cache interactions with context-loss recovery (`context-recovery.js`
re-seeds must rebuild every cached P variant).

## What NOT to do

- No `texture2DArray` rewrite: plane-group textures reuse every existing
  shader body nearly verbatim; array textures rewrite all samplers for no
  measured win at P ≤ 3.
- No SharedArrayBuffer bridge: it needs cross-origin isolation headers
  the gh-pages host doesn't send, and worker mode (2.6.1) already took
  the main-thread pain away without it.
- No speculative CH > 16 generality: uniform arrays and P ≤ 3 codegen
  cover the shipped library. Grow when a palette does.
