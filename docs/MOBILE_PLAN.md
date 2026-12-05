# Washes — mobile updates plan (off v2.6)

*Written 2026-12-04, from an audit of every v2.6 surface on `v2.6` @ `fa56085`.
Goal: the v2 demos — paintbench, the lab pages, the hero — work well on phones
and tablets: touch paints correctly, palms don't, the UI fits, and the frame
budget survives.*

**STATUS — implemented on this branch, same day.** P1 and P2 landed as
planned (deviation: the status console shrinks on phones but has no
tap-to-expand — it is deliberately `pointer-events: none` so the cake drawer
behind it stays reachable). Two additions beyond the plan:

- **Pressure sensitivity on touch** everywhere a stroke lands:
  `WashesMobile.pressureFromEvent` in the new shared `demos/mobile-paint.js` —
  pen pressure as reported, real iOS force when the value isn't the spec's
  0.5 unknown-sentinel, Android's flattening-fingertip contact width as the
  stand-in, and the familiar 0.7 for a mouse. `pressMod` maps press to
  {strength, radius} multipliers that are ≈1.0 at 0.7, so desktop behavior
  is untouched.
- **Gyroscope gravity**: `WashesMobile.tiltGravity` turns deviceorientation
  (beta/gamma, screen-rotation compensated) into a page-space gravity vector
  for `gravityDirection({x, y})`. Wired as a `🧭 gyro` pill in
  playground-v2 (strength = slider × tilt magnitude, honoring its "armed
  when tilted" readout) and a `🧭 Tilt` pill on the paintbench (device tilt
  drives the 3D easel angle AND the wash direction; the easel slider hands
  over while the gyro holds the board). iOS permission is requested inside
  the tap, as required.

Verified: 18 unit tests (`demos/tests/mobile-paint.test.mjs` — pressure
mapping, palm/first-touch-wins, tilt math incl. landscape remap), a phone-
emulating browser smoke (`demos/paintbench-r3f/mobile-smoke.mjs` — coarse
pointer, touch strokes echo with pressure, palm contacts don't paint, bench
boots in auto-lite), and the existing desktop `smoke.mjs` still green.
Remaining from P3: the on-device manual matrix (iOS Safari force + gyro
signs, iPad + Pencil palm rest, low-end Android fps).

---

## 1. Audit — what mobile support already exists

### Engine (good shape; everything needed is already shipped)

| Capability | Where | Status |
|---|---|---|
| `qualityHint: 'auto-mobile'` — starts at SCALE 2.5 on `pointer: coarse` devices | `engine/src/washes.js` ~2338 | ✅ shipped (v0.89), **unused by every v2 page** |
| Palm rejection — contact-size filter, pen-active touch rejection, first-touch-wins | `engine/src/washes.js` ~13958–14170, `wc.mobile()` / `wc.mobileDetected()` | ✅ shipped (v0.28), but lives **only in the engine's internal pointer layer** |
| `canvasScale` auto-downscale for small hosts | `engine/src/washes.js` ~2390 | ✅ automatic |
| SCALE quality knob (1–6), `?scale=` override | `engine/src/washes.js` ~2302 | ✅ |

### Surfaces

| Surface | Touch input | Layout | Perf | Verdict |
|---|---|---|---|---|
| `index.html` hero | `touch-action: pan-y !important` on the hero canvas (line ~98) — vertical swipes scroll, horizontal strokes paint | responsive clamp() type | hero only | ✅ already done |
| Legacy `playground.html` (v0.x) | full mobile story: `body.wc-mobile`, palm-rejection toggle, `dvh` panels, mobile docs nav | ✅ | ✅ | reference implementation, not a target |
| v2 lab pages — `playground-v2.html`, `pigment-library.html`, `washes-lab.html` (+scene), `glaze.html` | pointer events + `touch-action:none` + `pointercancel` ✅ — but all pass `pointer: false`, so **engine palm rejection is bypassed** and their own handlers have none | single `@media (max-width:900px)` column stack; `100vh`-ish, no `dvh`; 24px color-dot targets, 96px sliders | no `qualityHint`; full SCALE on phones | ⚠️ main gap, cheap to fix |
| `paintbench.html` + `demos/paintbench-r3f/` | pointer events, pointer capture, `pointercancel` ✅; two-finger orbit/pinch (`THREE.TOUCH.DOLLY_ROTATE`, one-finger reserved for painting) ✅ | one `@media (max-width:760px)` (hides hint/subline, narrows drawer); top HUD (brand + easel slider + 5 pills) overflows a phone | `dpr [1,2]`, bloom+vignette, shadows, IBL, rapier — `?lite=1` / `?fx=off` exist but are **manual only** | ⚠️ the big one |

### Specific paintbench findings

- **Hover-driven affordances are invisible on touch.** Pitcher ring, glass dip
  glow, drawer-knob pulse, brush-rack/kit highlights all key off
  `hover.visible` (`BenchScene.jsx:306, 600, 943, 1072, 1146`) — a touch user
  gets no invitation until they're already pressing.
- **Touch pressure is a constant.** `sim.brush.press` is `e.pressure` only for
  `pointerType === 'pen'`, else `0.7` (`BenchScene.jsx:1598`). iOS Safari
  reports force on plain touches too (`e.pressure > 0`); worth using when present.
- **No palm/multi-touch guard on the paint pointer.** `onDown` captures any
  primary-button pointer; a second finger landing mid-stroke becomes a second
  `pointerdown` on the canvas (OrbitControls takes two-finger, but the
  transition finger-1-painting → finger-2-lands is unguarded).
- Engine host is fixed 640×480 off-screen (`paintbench.html` `#engineHost`) —
  already mobile-safe.

---

## 2. The plan

### P1 — Lab pages: correct touch input + fitting layout *(small, high value — do first)*

One shared pass over `playground-v2.html`, `pigment-library.html`,
`washes-lab.html`/`.scene.js`, `glaze.html`/`glaze-demo.js`:

1. **Pass `qualityHint: 'auto-mobile'`** at `Washes.create(...)`. One line per
   page; the engine does the rest (SCALE 2.5 on coarse pointers, explicit
   `?scale=` still wins).
2. **First-touch-wins + palm width filter** in each page's own pointer
   handlers (they bypass the engine's). Recipe, ~8 lines per page:
   - on `pointerdown`: if a paint pointer is active, ignore; if
     `e.pointerType === 'touch'` and `e.width > 40`, ignore (palm);
     else record `e.pointerId` and `setPointerCapture`.
   - on `pointermove`/`up`/`cancel`: ignore events whose `pointerId` isn't the
     recorded one.
   Optionally lift this into `demos/dc-support.js` as a tiny
   `paintPointer(host, {down, move, up})` helper so the pages share one
   implementation.
3. **Touch targets.** Under `@media (pointer: coarse)`: color dots/pigment
   chips ≥ 44px, slider thumbs enlarged, button padding up. (Lab-page format
   stays identical on desktop.)
4. **Viewport height.** Replace full-height `vh` with `100dvh` so the
   collapsing mobile address bar doesn't clip the panel (the v0.x playground
   already does this — `playground.html:921`).
5. **Column stack order** at ≤900px: canvas first at ~55–60dvh, controls
   scroll below. Keep `overscroll-behavior: none` on the stage only, so the
   control column still scrolls.

### P2 — Paintbench: auto-lite + touch affordances *(the big one)*

1. **Auto-detect coarse pointer → lite defaults.**
   `matchMedia('(pointer: coarse)')` at boot: default `lite=1`-equivalent
   (no set/shadows/IBL/toys) and `fx=off` unless the URL explicitly overrides
   (`?lite=0` / `?fx=on` force full). Cap `dpr` at 1.5 (currently `[1,2]`,
   `BenchScene.jsx:1768`). Keep rapier for the core bodies (glass, tray) but
   drop the decorative toys with the set.
2. **Touch affordance pass.** On coarse-pointer devices, show the interaction
   rings/pulses persistently at low intensity (the hover-gated `emissiveIntensity`
   sites listed above), instead of hover-gated. One `isCoarse` flag threaded
   into the existing hover checks — the glow logic already exists.
3. **Compact HUD** at ≤~700px: easel slider moves into the kit drawer; view
   pills collapse to icons; brand chip shrinks to the title; status console
   one line tall, tap to expand. (The 760px media query already hides hint +
   subline — extend it.)
4. **Touch pressure.** Use `e.pressure` for `pointerType === 'touch'` when
   it reports a real value (iOS force), keep 0.7 fallback.
5. **Paint-pointer guard.** Track the active painting `pointerId` in
   `onDown`/`onMove`/`onUp` (same recipe as P1.2) so a second finger landing
   mid-stroke is ignored rather than becoming a second paint contact, and the
   two-finger orbit transition is clean: on second touch, end the stroke
   (`penUp`) and hand the gesture to OrbitControls.

### P3 — Verification

- **Headless/CI**: no new goldens needed — nothing here changes sim output.
  A small Playwright run with `hasTouch: true` + iPhone/iPad viewports:
  synthesize touch strokes on each lab page (assert paint deposited via the
  existing harness-style state checks), assert palm-width contacts deposit
  nothing, assert layout (no horizontal overflow, canvas ≥ 50% of dvh).
- **Manual matrix**: iOS Safari (force pressure, dvh, `visualViewport`),
  Android Chrome (pointer events, low-end perf at SCALE 2.5), iPad + Pencil
  (pen pressure + palm rest — the engine's pen-active rejection recipe).
- **Perf budget**: paintbench lite on a mid-range phone ≥ 30 fps; lab pages
  at SCALE 2.5 ≥ 45 fps. The engine's perf overlay reads ms/frame.

### Sequencing

P1 is a focused afternoon and makes every lab page genuinely usable on a
phone. P2.1 (auto-lite) is small and makes paintbench *survivable* on a
phone; P2.2–2.5 are the polish that makes it *good*. P3 lands with each.

### Non-goals (for this branch)

- No gesture vocabulary beyond what exists (no long-press menus, no haptics).
- No PWA/offline work.
- No engine sim changes — everything engine-side already shipped in v0.28/v0.89;
  this branch only *wires it up* from the v2 pages.
