// washes-sim-core.js — the simulation core, as a real module.
//
// GRADUATED from src/parts/sim-core.part.js (ENGINE_REVIEW P1#6): the pass
// functions, active-region tracking, and simStep now live behind
// createSimCore(env). Ownership is deliberately split:
//
//   - washes.js keeps OWNING all state: field arrays, grid dims, tunables.
//     It reallocates and reassigns them freely (rebuildScale, palette, API
//     setters) exactly as before.
//   - this module snapshots those bindings via env.bindings() —
//     refreshBindings() re-reads them and MUST be called after any rebuild —
//     and re-reads the runtime-mutable set via env.live() at every exported
//     call, so API changes (evaporation, masks, gravity, palette, edge
//     modes) are visible with at most one-call granularity, matching the
//     closure semantics it replaced.
//
// Inlined into washes.js by scripts/assemble.cjs (esm transform) so the
// single-file build stays self-contained; also importable directly:
//   import { createSimCore } from "washes/sim-core";
export function createSimCore(env) {
  // ---- rebuild-refreshed bindings (owned by the host) ----
  let GW, GH, N, inv_s, inv_s2, s_scale,
    wet, wet_tmp, u, v, u_new, v_new, pressure, paperH, mask,
    g, d, g_tmp, wetBlur, wetBlurTmp, wetBinary, wetBlurLarge,
    WET_DIFFUSION, PIGMENT_DIFFUSION, EDGE_KERNEL, EDGE_KERNEL_LARGE,
    MASK_THRESHOLD,
    // v2.4 — glaze layering buffers (null/undefined = mixed mode):
    //   fb[k] — base band: every older dried glaze, merged
    //   ft[k] — top band: the most recent glaze to dry
    //   fArm  — Uint8 per cell; 1 = dried since its last re-wetting, so
    //           the next wet transfer step releases a reactivation share
    fb, ft, fArm;
  function refreshBindings() {
    const b = env.bindings();
    GW = b.GW; GH = b.GH; N = b.N; inv_s = b.inv_s; inv_s2 = b.inv_s2;
    s_scale = b.s_scale;
    wet = b.wet; wet_tmp = b.wet_tmp; u = b.u; v = b.v;
    u_new = b.u_new; v_new = b.v_new; pressure = b.pressure;
    paperH = b.paperH; mask = b.mask; g = b.g; d = b.d; g_tmp = b.g_tmp;
    wetBlur = b.wetBlur; wetBlurTmp = b.wetBlurTmp;
    wetBinary = b.wetBinary; wetBlurLarge = b.wetBlurLarge;
    WET_DIFFUSION = b.WET_DIFFUSION; PIGMENT_DIFFUSION = b.PIGMENT_DIFFUSION;
    EDGE_KERNEL = b.EDGE_KERNEL; EDGE_KERNEL_LARGE = b.EDGE_KERNEL_LARGE;
    MASK_THRESHOLD = b.MASK_THRESHOLD;
    fb = b.fb || null; ft = b.ft || null; fArm = b.fArm || null;
    // v2.6 — CH is the pigment CHANNEL count (N stays the CELL count).
    // Derived from the bound plane array: the host sizes g/d/g_tmp (and
    // the glaze bands + dVel) together, so g.length is the single truth.
    CH = g.length;
    if (d.length !== CH || g_tmp.length !== CH ||
        (fb && fb.length !== CH) || (ft && ft.length !== CH))
      throw new Error("sim-core: pigment plane arrays disagree on channel count");
    // Test-only: force the generic k<CH code paths even at CH === 3, so
    // the generic branches' bit-exactness is provable mechanically.
    _forceGeneric = !!b.forceGenericCh;
    // v2.6.1 — channel-activity list (see the CHANNEL ACTIVITY block).
    // Every rebind reallocates or re-scans: bind, rescale, palette
    // resize and state load all come through here.
    _forceAllCh = !!b.forceAllChannels;
    if (!_chFlags || _chFlags.length !== CH) {
      _chFlags = new Uint8Array(CH);
      _chIdx = new Int32Array(CH);
    }
    recomputeChannelActivity();
  }
  // ---- per-call live state (runtime-mutable via the host API) ----
  let evaporationRate, dryingPaused, edgeDarkeningEnabled, _advectionMode,
    maskActive, maskRectMinX, maskRectMinY, maskRectMaxX, maskRectMaxY,
    _edgeOpenLeft, _edgeOpenRight, _edgeOpenTop, _edgeOpenBottom,
    _gravityDir, _gravityStrength, _gravityBiasX, _gravityBiasY,
    _edgeMode, fadeEnabled, dVel, VEL_CLAMP, PIGMENTS,
    // v2.4 — glaze: active flag + per-pigment constants derived from the
    // live palette and reactivation (recomputed on every refresh; cheap).
    // v2.6 — the per-pigment constants are length-CH arrays (allocated in
    // _refreshGlazeParams); hot loops hoist [0..2] to locals on the
    // CH === 3 fast paths.
    _glaze = false, _reactivation = 0.05,
    _gL = null,                        // liftability L_k ∈ [0,1]
    _gR = null,                        // re-wet release fraction r_k
    _gS = null,                        // water-brush scrub factor s_k
    _pigScrubGain = 0,                 // v2.5 — pigment-brush scrub gain
    _wetStain = 0,                     // v2.5 — wet stain knob (0..1)
    _gW = null,                        // v2.5 — wet stick rate W_k /step
    _gShiftRatio = 0.08;
  // v2.6 — channel count + test-only generic-path override (see
  // refreshBindings). CH defaults to 3 until the first refresh.
  let CH = 3, _forceGeneric = false;
  // v2.6.1 — CHANNEL ACTIVITY. A pigment plane that has never carried
  // mass is all zeros, and every per-channel pass over a zero plane is a
  // proven no-op (sums gain +0.0, writes re-write 0 — both exact in
  // IEEE float, so skipping is bit-identical). The hot generic-CH loops
  // therefore iterate only the channels in _chIdx[0.._chCount), via the
  // single-header idiom
  //   for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
  // which swaps in for `for (let k = 0; k < CH; k++)` without touching
  // the body. Flags are conservative: set when a stamp can deposit into
  // a channel (pigment / nonzero rainbow weight), never cleared during a
  // run, and recomputed from the planes on every refreshBindings (bind,
  // rescale, palette resize, state load all rebind). The host mirrors
  // new-mass writes of its own (loadState at CH ≠ 3) through
  // markChannelActive / recomputeChannelActivity.
  // forceAllChannels (bindings, test/benchmark valve) pins every channel
  // active so the skip's bit-exactness is provable mechanically, the
  // same way forceGenericCh proves the generic branches.
  let _chFlags = null, _chIdx = null, _chCount = 3, _forceAllCh = false;
  function _rebuildChIdx() {
    let n = 0;
    for (let k = 0; k < CH; k++) if (_chFlags[k]) _chIdx[n++] = k;
    _chCount = n;
  }
  function markChannelActive(k) {
    if (k >= 0 && k < CH && !_chFlags[k]) {
      _chFlags[k] = 1;
      _rebuildChIdx();
    }
  }
  function _planeHasMass(plane) {
    for (let i = 0; i < plane.length; i++) if (plane[i] !== 0) return true;
    return false;
  }
  function recomputeChannelActivity() {
    // At CH === 3 every channel stays pinned active: the classic
    // 3-channel surface predates activity tracking and has legacy
    // direct-plane writers (the test harness's _debug_* injects, the
    // GPU state sync) that never pass a choke point — and with the
    // unrolled fast paths carrying the hot loops there is nothing to
    // win by skipping at 3 channels anyway. At CH > 3 every deposit
    // provably enters through applyStamp or a state load.
    if (_forceAllCh || CH === 3) {
      _chFlags.fill(1);
      _rebuildChIdx();
      return;
    }
    for (let k = 0; k < CH; k++) {
      _chFlags[k] =
        _planeHasMass(g[k]) || _planeHasMass(d[k]) ||
        (fb !== null && _planeHasMass(fb[k])) ||
        (ft !== null && _planeHasMass(ft[k]))
          ? 1 : 0;
    }
    // dVel (the fade spring, live-bound) can outlive its pigment by a
    // few frames; a nonzero spring keeps evaporate's settled-skip
    // honest only if its channel stays listed.
    if (dVel) {
      for (let k = 0; k < CH; k++)
        if (!_chFlags[k] && _planeHasMass(dVel[k])) _chFlags[k] = 1;
    }
    _rebuildChIdx();
  }
  function _refreshLive() {
    const s = env.live();
    evaporationRate = s.evaporationRate; dryingPaused = s.dryingPaused;
    edgeDarkeningEnabled = s.edgeDarkeningEnabled;
    _advectionMode = s.advectionMode;
    maskActive = s.maskActive;
    maskRectMinX = s.maskRectMinX; maskRectMinY = s.maskRectMinY;
    maskRectMaxX = s.maskRectMaxX; maskRectMaxY = s.maskRectMaxY;
    _edgeOpenLeft = s.edgeOpenLeft; _edgeOpenRight = s.edgeOpenRight;
    _edgeOpenTop = s.edgeOpenTop; _edgeOpenBottom = s.edgeOpenBottom;
    _gravityDir = s.gravityDir; _gravityStrength = s.gravityStrength;
    _gravityBiasX = s.gravityBiasX; _gravityBiasY = s.gravityBiasY;
    _edgeMode = s.edgeMode;
    fadeEnabled = s.fadeEnabled; dVel = s.dVel;
    VEL_CLAMP = s.VEL_CLAMP; PIGMENTS = s.PIGMENTS;
    _glaze = s.layering === "glaze" && !!fb && !!ft && !!fArm;
    _runs = !!s.runs;
    _runFront = +s.runFront || 0;
    _beading = +s.beading || 0;
    _beadLead = s.beadingLead === undefined ? 1.6 : +s.beadingLead || 0;
    if (_glaze) _refreshGlazeParams(s.reactivation, s.scrub, s.wetStain);
  }

  // ============================================================
  // GLAZE LAYERING (v2.4) — opt-in `layering: 'glaze'`
  // ============================================================
  // Mixed mode keeps ONE deposit buffer per pigment, so pigment that dried
  // an hour ago is indistinguishable from pigment that settled a moment
  // ago: a new wash re-dissolves it (Hansa Yellow, staining 1.0, lifts up
  // to ~37%), the evaporation fold clips it at 1.0, and render mixes it.
  // Glaze mode moves pigment out of d[] into two dried bands when a cell
  // dries (settle), releases a small reactivation share once when the
  // cell is re-wetted, and renders the bands as KM layers.
  //
  //   FIXED_MAX        — per-pigment cap of each dried band: 1.0, the same
  //                      ceiling mixed mode's fold applies to a drying
  //                      wash, so the two bands stack to 2.0. Every wash
  //                      dries with a rim several times its middle (about
  //                      1.1 against 0.05 for a yellow band at
  //                      evaporation 12); mixed mode's clip hides that, and
  //                      with a 4.0 cap three glazes on one line stacked
  //                      their rims to 3.3 — hard ochre edges. Band
  //                      interiors (0.1–0.5 per glaze) never reach it.
  //   GLAZE_MIN_LAYER  — a settling wash below this total merges into the
  //                      top band instead of starting a new one (0.004 is
  //                      render's bare-paper threshold).
  //   GLAZE_SHIFT_MIN  — floor of the shift ratio: a settling wash must
  //                      carry ≥ ratio × the top band to become the new top.
  //                      The live ratio is max(this, 1.5·r/(1−r)) so a
  //                      clear-water re-wet (which only re-deposits r·top)
  //                      can never shift the order.
  //   FIXED_LIFT       — the re-wetting verbs (rewet, flood, lift, the
  //                      splash lift) loosen dried paint at this fraction
  //                      of the fresh rate (× liftability).
  //   GLAZE_SCRUB      — the WATER BRUSH loosens dried paint at this
  //                      fraction of the fresh rate × stamp strength
  //                      (v2.5: pressure matters, see the water branch) × the scrub
  //                      liftability SCRUB_FLOOR + (1 − SCRUB_FLOOR)·L, so a
  //                      staining pigment lifts more slowly, not never (the
  //                      default Rose and Cerulean have L ≈ 0.2, set by how
  //                      they behave while wet).
  //   GLAZE_PICKUP     — share of what a water stamp loosens that leaves
  //                      with the brush (the rest suspends); the stamp also
  //                      picks up GLAZE_PICKUP × its lift fraction of the
  //                      pigment already suspended. So repeated passes
  //                      carry paint away instead of churning it into a rim.
  //   GLAZE_STAIN      — the last thin film clings to the fibres: the scrub
  //                      rate scales by t/(t + GLAZE_STAIN) for a dried
  //                      total t, so scrubbing slows to a faint ghost.
  //   PIGMENT_SCRUB    — v2.5: the PIGMENT (and rainbow) brush works dried
  //                      paint back INTO the wash at this fraction of the
  //                      fresh rate × effective strength × the scrub()
  //                      knob, through the same _gS_k liftability and
  //                      GLAZE_STAIN ghost curve as the water brush — but
  //                      with pickup 0: everything loosened suspends and
  //                      muddies the wash, nothing leaves with the brush.
  //                      0.18 equals the water brush's base liftGain, so
  //                      scrub(1) at full strength loosens at exactly the
  //                      water brush's rate.
  //   STICK_RATE,      — v2.5: wet staining. While a cell is wet, deposit
  //   STICK_FLOOR        lodges ONE-WAY into the top dried band at
  //                      wetStain·STICK_RATE·(STICK_FLOOR +
  //                      (1−STICK_FLOOR)·(1−L_k))·(1 − paperH·γ_k) per
  //                      step — staining pigments fix fast, liftable ones
  //                      slowly but never never (the floor, same idea as
  //                      SCRUB_FLOOR). So running water (runs) leaves a
  //                      stain trail instead of sweeping the paper clean,
  //                      recoverable only by the band verbs. A long-wet
  //                      staining wash mostly fixes before drying, which
  //                      can turn settle's shift into a merge — coherent:
  //                      it has become part of the layer below it.
  const FIXED_MAX = 1.0;
  const GLAZE_MIN_LAYER = 0.004;
  const GLAZE_SHIFT_MIN = 0.08;
  const FIXED_LIFT = 0.5;
  const GLAZE_SCRUB = 1.2;
  const SCRUB_FLOOR = 0.7;
  const GLAZE_PICKUP = 0.7;
  const GLAZE_STAIN = 0.015;
  const PIGMENT_SCRUB = 0.18;
  const STICK_RATE = 0.008;
  const STICK_FLOOR = 0.15;

  // ============================================================
  // RUNS (v2.4) — opt-in `runs: true`: water flows downhill
  // ============================================================
  // Everywhere else in the core, water only diffuses (capillary spread)
  // and evaporates; velocity moves pigment through water that is already
  // there. So on a tilted DRY sheet a wet stroke can't run past its own
  // footprint — its paint just slides to the stroke's lower edge. With
  // runs on (and gravity on), FREE water — whatever a cell holds above the
  // thin film the paper keeps — flows downhill, and a stroke's edge breaks
  // into DRIPS that run down the sheet leaving pigment trails.
  //
  //   Free water   above RUN_HOLD (± RUN_PAPER_K with the paper texture)
  //                flows to the downhill neighbour(s), donor-cell: a
  //                fraction RUN_SPEED_BASE + gravityStrength·RUN_SPEED_GAIN
  //                (≤ RUN_SPEED_MAX) per pass, never past RUN_WET_MAX in
  //                the receiver. Damp paper runs too (painting into a wet,
  //                tilted sheet runs); RUN_HOLD is the trail a drip leaves.
  //   The front    a cell whose downhill neighbour(s) hold less water
  //                (< max(RUN_BODY, RUN_PIN·w)) is a wet edge facing dry
  //                paper, and surface tension pins it there. RUN_PIN
  //                trades two artefacts: lower, and the damp fringe that
  //                capillary spread pushes ahead of a full edge unpins it
  //                (the edge creeps down a row every few steps); higher,
  //                and cells INSIDE a stroke whose downhill neighbour is a
  //                little drier count as fronts, so their water drifts
  //                sideways and shears into hard-edged slanted blocks.
  //   Head         ordinary flow stops once the cell below holds more
  //                than this cell + RUN_HEAD, so a pool settles into a
  //                smooth ramp instead of saturated slugs with hard tops
  //                (whose tide lines showed in the pigment while wet).
  //   Load         every cell's free water plus the load of its uphill
  //                neighbour(s): what presses on a cell at the edge is the
  //                whole contiguous column of free water behind it.
  //                Computed once per runWater() call, upstream-first.
  //   Gathering    along a pinned edge (the line across the gravity
  //                direction, stepped exactly at any angle), standing
  //                water (> RUN_BODY) drifts sideways (RUN_LATERAL per
  //                pass) toward the point within ±RUN_GATHER reference-
  //                scale cells where the most load has gathered (load
  //                summed over ±RUN_GATHER around each point) — so beads
  //                collect where the stroke pushed the most water. Drift
  //                only enters cells holding standing water, never the
  //                damp fringe (which would walk the edge forward). A thin
  //                edge just holds.
  //   Breaking     that peak breaks into a drip only once its stretch
  //                holds RUN_BEAD_VOL of load (reference-scale cell² units)
  //                and the bead itself RUN_BEAD of free water: a lightly
  //                loaded stroke's edge beads but holds; a loaded one
  //                breaks in several places (peaks are ≥ RUN_GATHER apart)
  //                and keeps feeding those drips — a release lowers every
  //                window that holds the peak alike, so the peak stays put
  //                — until its stretch drops below a bead's volume. The
  //                released bead falls with RUN_BEAD_SPEED of its free water.
  //   Drip heads   a front cell whose wet line along the edge is at most
  //                RUN_TIP_W reference-scale cells wide is a drip's head
  //                (or a lone bead): it keeps running while it has
  //                RUN_BEAD_TIP to spare — the tip (dry paper below) at
  //                RUN_BEAD_SPEED of its free water.
  //   Channels     inside a drip's channel (narrow counting only cells with
  //                more than half this cell's water, with a narrow cell
  //                uphill too) water streams on at RUN_STREAM a pass with
  //                no head limit. Moving nearly all of it one cell a pass,
  //                or fast into drier cells and slowly into wetter ones,
  //                bunched it into beads a few rows apart; their pigment
  //                read as light lines across the run until it spread.
  //                Half a pass cancels a row-to-row alternation outright.
  //   Receivers    flow goes to the two of the EIGHT neighbours either
  //                side of the gravity direction, weighted so the mean step
  //                points exactly along it (four neighbours made a front at
  //                30° advance in coarse stairs, and rings facet into
  //                octagons). Flow that has a wet and a dry downhill
  //                neighbour takes the wet one: running water follows wet
  //                paper.
  //   One path     a drip's head and a released bead move whole into ONE
  //                of the two: the one nearer the straight line along
  //                gravity through a point RUN_LOOKBACK cells back up its
  //                own wet trail — a digital line drawn step by step, no
  //                stored state — so drips run straight at any angle
  //                instead of wandering into frayed threads.
  //   Direction    compass and vector gravity use one direction; radial
  //                ('radial' outward, 'radial-in' inward) recomputes it per
  //                cell from the sheet's centre, like updateVelocity does.
  //   Pigment      suspended pigment rides with the water at RUN_CARRY of
  //                its concentration (pigment lags running water), never
  //                past MAX_PIGMENT in the receiver (the rest waits).
  //   Speed        1 + gravityStrength / RUN_SUBSTEP_PER passes per step,
  //                up to RUN_SUBSTEPS_MAX: drips run in seconds while
  //                washes dry in minutes, and an explicit pass moves water
  //                at most one cell.
  //   Round fronts v2.6 — opt-in runFront(x), 0..1. At 0 (default, the
  //                exact v2.4 behavior) a head streams RUN_BEAD_SPEED of
  //                its free water into ONE cell a pass — faster than the
  //                channel feeds it (RUN_STREAM), so the tip is always
  //                starved: the driest, narrowest point of the run, a
  //                growing wedge. A real running bead is the opposite:
  //                the contact line advances SLOWER than the body feeds
  //                it, so water mounds into a bulb at the front. With x
  //                on, a head or released bead advancing onto DRY paper
  //                (a) slows toward RUN_FRONT_TIP (lerped by x), letting
  //                the mound build, and (b) blunts: its push splits into
  //                a cap — the picked receiver plus its two flanking
  //                octant neighbours, RUN_FRONT_SIDE·x each — so the
  //                front lands as a rounded 3-cell arc, not a point.
  //                Wet-into-wet flow (channels, beads inside a channel)
  //                is untouched: only the dry-paper contact line rounds.
  // Stateless — derived from the wet field every pass, so save/load stays
  // exact. Mass-conserving (water and pigment) except where an OPEN edge in
  // the flow direction lets a run drain off the sheet. Masks are
  // waterproof.
  const RUN_HOLD = 0.12;
  const RUN_PAPER_K = 0.08;
  const RUN_SPEED_BASE = 0.5;
  const RUN_SPEED_GAIN = 20;
  const RUN_SPEED_MAX = 0.85;
  const RUN_WET_MAX = 1.0;
  const RUN_BODY = 0.3;
  const RUN_PIN = 0.85;
  const RUN_HEAD = 0.15;
  const RUN_LOOKBACK = 6;
  const RUN_STREAM = 0.5;
  const RUN_LATERAL = 0.5;
  const RUN_GATHER = 8;
  const RUN_BEAD_VOL = 30;
  const RUN_TIP_W = 2.5;
  const RUN_BEAD = 0.2;
  const RUN_BEAD_TIP = 0.02;
  const RUN_BEAD_SPEED = 0.95;
  const RUN_CARRY = 0.5;
  const RUN_SUBSTEP_PER = 0.006;
  const RUN_SUBSTEPS_MAX = 5;
  const RUN_FRONT_TIP = 0.3; // dry-tip speed at runFront(1) (from RUN_BEAD_SPEED at 0)
  const RUN_FRONT_SIDE = 0.2; // share of a rounded front's push to each flank
  const RUN_FRONT_GATE = 0.25; // free water a head needs to advance onto dry paper at runFront(1)
  let _runs = false;
  let _runFront = 0; // runFront(x) — see the 'Round fronts' note above
  let _runMoved = 0; // water moved by the last runWater() call (diagnostic)
  const RUN_FILM = RUN_HOLD - RUN_PAPER_K; // below this a cell is dry paper

  // ============================================================
  // LIFT-OFF BEAD GATHER (v2.5) — opt-in liftBead(x), x > 0
  // ============================================================
  // When a well-loaded brush lifts off real paper, the brush–paper
  // meniscus necks and snaps, and surface tension contracts the freed
  // water bead inward — suspended pigment rides the contraction and
  // gathers at the centre of the lift point. The sim's only rim
  // mechanic, edge darkening, pushes the OTHER way (it lowers pressure
  // at the wet rim every step, so flow runs outward and pigment piles
  // at the edge — the coffee ring). This stamp is its one-shot inverse:
  //
  //   Gate         the stamp samples mean wet over its own unmasked
  //                footprint, weighted by the stamp falloff — the bead
  //                is the water directly under where the brush left, so
  //                the centre counts most and the dry paper inside the
  //                circle past a stroke's END doesn't veto the gather.
  //                Below LIFTB_WET_MIN it is a no-op (a dry-brush or
  //                mostly-absorbed stroke has no bead to contract),
  //                ramping linearly to full effect at LIFTB_WET_FULL.
  //                Gating on the PAPER, not the brush
  //                settings, means a textured stroke that deposited
  //                little water correctly never beads — and a worker
  //                host that mistimes the stamp degrades to a no-op.
  //   Dimple       pressure[i] -= LIFTB_PRES·k·falloff²: a negative
  //                pressure dimple, the sign-inverse of edge darkening's
  //                rim term. updateVelocity turns the gradient into
  //                inward flow and movePigment drags g with it. The
  //                existing decay (pressure *= 0.94/step, half-life
  //                ~11 steps ≈ half a second) makes the snap naturally
  //                transient — no timers, no new per-cell state, and
  //                VEL_CLAMP bounds whatever gradient the dimple makes.
  //                One-shot depth is calibrated against the rim: EDGE_ETA
  //                is small (0.045) but applies every step, so the
  //                dimple gathers first and the rim re-forms as it
  //                decays.
  //   The well     (v2 of this feature — the first cut only pulled
  //                within 1.4× the final dab, and its quantized one-
  //                cell-toward-centre water moves collected pigment in
  //                geometric spokes; both user-reported.) The lift is a
  //                GRAVITY WELL over the whole puddle: flood-fill the
  //                connected wet field (wet > 0.04, 8-connected,
  //                wetBinary as the visited map — free outside simStep)
  //                from the lift point, and give every region cell an
  //                inward velocity impulse of LIFTB_VEL·k along the
  //                EXACT unit vector toward the centre — u/v are
  //                continuous, so the pull is isotropic, and the semi-
  //                Lagrangian advection carries pigment smoothly down
  //                the well. The impulse tapers in over the stamp's
  //                half-radius (no kick at the very centre) and rides
  //                the existing drag/viscosity decay; u/v are saved
  //                state, so save/load stays exact.
  //   Wet mound    the visible bead also MOUNDS: footprint cells beyond
  //                r/2 shift a share of their water toward the centre
  //                (ramped from nothing at r/2 to LIFTB_PULL at the
  //                rim), split between the two 8-neighbours bracketing
  //                the exact centre direction (_run8 — one quantized
  //                receiver made spokes), pigment riding at LIFTB_CARRY,
  //                receivers capped at RUN_WET_MAX / MAX_PIGMENT by
  //                shrinking the move, so both fields conserve exactly.
  //                Deltas accumulate in wet_tmp/g_tmp first and apply
  //                after (no order-dependent double moves; the buffers
  //                are free scratch outside simStep, same as runWater's
  //                snapshot).
  // Stateless and self-contained: the host decides WHEN (stroke end)
  // and how strong (the liftBead knob as stamp strength); masks are
  // waterproof; save/load stays exact.
  const LIFTB_WET_MIN = 0.45;
  const LIFTB_WET_FULL = 0.85;
  const LIFTB_PRES = 0.9;
  const LIFTB_PULL = 0.22;
  const LIFTB_CARRY = 0.5;
  const LIFTB_VEL = 0.6;

  // ============================================================
  // DROPLET BEADING (v2.5) — opt-in beading(x), x > 0
  // ============================================================
  // On hard-sized paper a loaded droplet doesn't seep flat — surface
  // tension holds it as a standing bead with a crisp edge, and it dries
  // into a compact, concentrated mark instead of a pale wash. The sim's
  // capillary spread (diffuseWet) knows nothing of tension: every wet
  // cell bleeds into its drier neighbours alike, so a dropped bead
  // doubles its footprint in a few hundred steps.
  //
  //   Contact line with beading on, the flux of each diffusion PAIR is
  //                scaled down where the pair STRADDLES the damp-film
  //                threshold: one side part of the wet body (above
  //                BEAD_FRINGE), the other damp-to-dry paper (below it).
  //                That straddle IS the droplet's contact line, and it
  //                exists at any stamp — a first cut gated on standing
  //                water (>0.3) against near-dry paper never fired,
  //                because a brush falloff leaves a smooth gradient with
  //                no such steep pair anywhere (measured: beading 1 was
  //                bit-identical to 0). The pin ramps with how wet the
  //                body side is ((hi − FRINGE)/BEAD_RAMP, capped) and
  //                how dry the far side is ((FRINGE − lo)/FRINGE), and
  //                the factor is a symmetric function of the two cells'
  //                water, so both sides of a pair see the same reduced
  //                flux and the pass stays mass-conserving.
  //   Interior     two body cells are both above BEAD_FRINGE, so the
  //                bead keeps equalizing internally and reads as one
  //                body of water, not a frozen stamp.
  //   The fringe   the damp halo below BEAD_FRINGE spreads and
  //                evaporates as before (both sides under the line →
  //                factor 1), dying quickly — which is what crisps the
  //                dried edge.
  //   Release      as the bead evaporates toward BEAD_FRINGE the ramp
  //                lets go and the last film spreads normally: a nearly-
  //                dry droplet loses its grip, and runs/gravity can
  //                still tear a standing bead downhill (runWater has its
  //                own pinning rules; the two coexist).
  //   BEAD_PIN     how much of the pair flux the pin removes at
  //                beading(1): 0.98 leaves 2% seep, enough that the
  //                contact line reads organic, not stencilled.
  //   Tightening   the pin alone is nearly invisible (measured: wet
  //                footprint 533 vs 537 cells at step 150 — evaporation,
  //                not spread, rules a droplet's life at these rates).
  //                What makes a real droplet a BEAD is active surface
  //                tension: the contact line pulls IN. beadWater() runs
  //                once per step: every contact-line cell (above
  //                BEAD_FRINGE with a drier-than-fringe 4-neighbour)
  //                hands BEAD_TIGHTEN·beading of its water above
  //                BEAD_TRAIL to its wettest 8-neighbour (donor-cell,
  //                from a snapshot, receiver capped at RUN_WET_MAX so a
  //                saturated dome just holds). BEAD_TRAIL (= RUN_FILM)
  //                is the damp trace the retreat leaves.
  //   Pigment LEADS the retreat: a contact-line cell's suspended
  //                pigment transfers at beadingLead(x) × the INTENDED
  //                water fraction (per step, capped at BEAD_PIG_MAX,
  //                and decoupled from the water's room cap, so pigment
  //                keeps draining into a saturated body the water can't
  //                enter). The lead is its own knob (default 1.6): 1
  //                rides with the water, below 1 it lags and the
  //                meeting lines harden, above 1 it empties the fronts
  //                faster. At a plain carry ≤ 1 the pigment still riding
  //                the fronts was dumped wherever two retreating edges
  //                MET — on a many-edged wet field it settled in hard
  //                lines along the field's medial axis (user-reported;
  //                the meeting ridge is a flat peak, so nothing moves
  //                and it dries in place). Leading the water empties the
  //                soon-to-collide cells first. (History: carry 0.5,
  //                the runs' lag, was worse still — the retreat painted
  //                tide rings and the dried mark came out LARGER than
  //                with beading off.)
  //   …and diffuses in the pool: the lead alone still drew a crisp
  //                medial line (measured: band cross-section peak/mean
  //                2.25 vs 2.59 unleded) — gathered pigment SITS in the
  //                nearly-saturated body and the engine deposits
  //                continuously wherever pigment sits, so the line
  //                paints itself long before the final fold. So beading
  //                also diffuses suspended pigment WITHIN the wet body
  //                (both cells above BEAD_FRINGE, pairwise-symmetric →
  //                conserving, BEAD_PIG_DIFF·beading per step): the
  //                gather can't leave the pinned pool, but it equalizes
  //                inside it, so the fronts' meeting line relaxes into a
  //                soft mound while wet and dries diffuse ('diffused
  //                then dried'). The droplet visibly
  //                gathers itself into a tight dome and dries compact
  //                and concentrated; a wash painted while beading is on
  //                tightens at its edges too — hard-sized paper does
  //                that to strokes as well.
  // Scaled by the beading knob continuously (0 = off, the exact v2.4
  // expression — the pinned branch is taken only when the knob is > 0 so
  // the goldens stay bit-identical). Stateless, derived from the wet
  // field every pass; masks unchanged (frozen cells already skip).
  // CPU-only: the GPU wet-diffusion shader doesn't know the pin, so the
  // host keeps the sim on the CPU while beading is on (runs' rule).
  const BEAD_RAMP = 0.2;
  const BEAD_FRINGE = 0.12;
  const BEAD_PIN = 0.98;
  const BEAD_TIGHTEN = 0.35;
  const BEAD_TRAIL = 0.04;
  const BEAD_CARRY = 0.85;
  // Per-step ceiling on the led pigment fraction: just under a total
  // drain, so a contact-line cell can never overdraw its pigment in one
  // pass. At the default lead 1.6 the fraction stays below ~0.53, so
  // the ceiling only shapes high leads (the knob runs to 5).
  const BEAD_PIG_MAX = 0.95;
  const BEAD_PIG_DIFF = 0.1;
  let _beading = 0;
  let _beadLead = 1.6; // beadingLead(x) — see the Pigment LEADS note above

  // Liftability L_k: explicit spec.liftability, else 1/staining — the
  // fresh-paint rule, decoupled so a pigment can flow freely while wet
  // yet stay put once dry. Clamped to [0,1] so no scrub can take more
  // than a band holds.
  function _liftabilityOf(p) {
    let L = p.liftability;
    if (L === null || L === undefined) {
      const sta = p.staining;
      L = 1 / (sta > 1e-6 ? sta : 1e-6);
    }
    if (!(L > 0)) return 0;
    return L > 1 ? 1 : L;
  }
  function _refreshGlazeParams(reactivation, scrub, wetStain) {
    let r = +reactivation;
    if (!(r >= 0)) r = 0;
    else if (r > 1) r = 1;
    _reactivation = r;
    // v2.5 — both new knobs clamp like reactivation; a missing value is 0
    // (inert), so live snapshots from older embedders stay bit-identical.
    let ps = +scrub;
    if (!(ps >= 0)) ps = 0;
    else if (ps > 1) ps = 1;
    _pigScrubGain = PIGMENT_SCRUB * ps;
    let ws = +wetStain;
    if (!(ws >= 0)) ws = 0;
    else if (ws > 1) ws = 1;
    _wetStain = ws;
    if (!_gL || _gL.length !== CH) {
      _gL = new Float64Array(CH); _gR = new Float64Array(CH);
      _gS = new Float64Array(CH); _gW = new Float64Array(CH);
    }
    const wBase = ws * STICK_RATE;
    let rMax = 0;
    for (let k = 0; k < CH; k++) {
      const L = _liftabilityOf(PIGMENTS[k]);
      _gL[k] = L;
      const rk = r * L;
      _gR[k] = rk;
      _gS[k] = GLAZE_SCRUB * (SCRUB_FLOOR + (1 - SCRUB_FLOOR) * L);
      _gW[k] = wBase * (STICK_FLOOR + (1 - STICK_FLOOR) * (1 - L));
      if (rk > rMax) rMax = rk;
    }
    const derived = rMax >= 0.999 ? Infinity : (1.5 * rMax) / (1 - rMax);
    _gShiftRatio = derived > GLAZE_SHIFT_MIN ? derived : GLAZE_SHIFT_MIN;
  }

  // Bounding box of cells settled since the host last asked — a settle
  // can change a cell's layered colour in the same step the shrink scan
  // empties the active rect, so render() unions this in (glaze only).
  let _setMinX = 0, _setMaxX = -1, _setMinY = 0, _setMaxY = -1;
  const _settledOut = { minX: 0, maxX: -1, minY: 0, maxY: -1 };
  function takeSettledRect() {
    _settledOut.minX = _setMinX; _settledOut.maxX = _setMaxX;
    _settledOut.minY = _setMinY; _settledOut.maxY = _setMaxY;
    _setMinX = 0; _setMaxX = -1; _setMinY = 0; _setMaxY = -1;
    return _settledOut;
  }

  // Settle one cell (it just dried): the wash's pigment d+g becomes a
  // dried band, capped at FIXED_MAX per band. A wash heavy enough relative
  // to the current top band SHIFTS the bands (top joins base, wash is the
  // new top); a thin one (or a clear-water re-wet, which only re-deposits
  // the released share) MERGES into the top. Arms the re-wet trigger.
  // Mass-conserving below FIXED_MAX. Callers: evaporate (glaze), and the
  // host's dry verbs after syncLive().
  function settleGlazeCell(i) {
    // Generic over CH. Cross-channel sums accumulate in index order and
    // per-channel terms are formed as n_k = d+g before any outer add, so
    // at CH === 3 every float op matches the old unrolled body bitwise.
    let sNew = 0;
    for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) sNew += d[k][i] + g[k][i];
    if (sNew > 0) {
      let sTop = 0;
      for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) sTop += ft[k][i];
      if (sNew >= GLAZE_MIN_LAYER && sNew >= _gShiftRatio * sTop) {
        if (sTop > 0) {
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            const b = fb[k][i] + ft[k][i];
            fb[k][i] = b > FIXED_MAX ? FIXED_MAX : b;
          }
        }
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
          const n = d[k][i] + g[k][i];
          ft[k][i] = n > FIXED_MAX ? FIXED_MAX : n;
        }
      } else {
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
          const n = d[k][i] + g[k][i];
          const t = ft[k][i] + n;
          ft[k][i] = t > FIXED_MAX ? FIXED_MAX : t;
        }
      }
      const x = i % GW,
        y = (i / GW) | 0;
      if (_setMaxX < _setMinX) {
        _setMinX = _setMaxX = x;
        _setMinY = _setMaxY = y;
      } else {
        if (x < _setMinX) _setMinX = x;
        if (x > _setMaxX) _setMaxX = x;
        if (y < _setMinY) _setMinY = y;
        if (y > _setMaxY) _setMaxY = y;
      }
    }
    for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) { d[k][i] = 0; g[k][i] = 0; }
    fArm[i] = 1;
  }

  // Scrub dried paint into suspension: frac·FIXED_LIFT·L_k of each band's
  // pigment (top band first) moves to g, limited by g's MAX_PIGMENT room —
  // whatever doesn't fit stays dried (nothing is lost). Used by the water
  // brush stamp and the host's rewet/flood/lift/splash verbs.
  function liftFixedCell(i, frac) {
    if (!(frac > 0)) return;
    for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
      let fr = frac * FIXED_LIFT * _gL[k];
      if (!(fr > 0)) continue;
      if (fr > 1) fr = 1;
      const top = ft[k], base = fb[k], gk = g[k];
      const t = top[i], b = base[i];
      let amt = (t + b) * fr;
      if (!(amt > 0)) continue;
      const room = MAX_PIGMENT - gk[i];
      if (amt > room) amt = room > 0 ? room : 0;
      if (amt <= 0) continue;
      if (amt <= t) {
        top[i] = t - amt;
      } else {
        top[i] = 0;
        const nb = b - (amt - t);
        base[i] = nb > 0 ? nb : 0;
      }
      gk[i] += amt;
    }
  }

  // The water brush over glaze paint (one stamp, lift fraction frac): the
  // brush first picks up pickup·frac of the pigment already suspended,
  // then loosens frac·s_k·t/(t + GLAZE_STAIN) of the dried bands (top
  // first); pickup of that leaves with the brush and the rest suspends,
  // within g's room (what can't fit stays dried). pickup defaults to
  // GLAZE_PICKUP (the water brush carries paint away); the pigment brush
  // passes 0 — everything loosened joins the wash and muddies it.
  function scrubFixedCell(i, frac, pickup) {
    if (!(frac > 0)) return;
    const p = pickup === undefined ? GLAZE_PICKUP : pickup;
    let pk = p * frac;
    if (pk > 1) pk = 1;
    for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
      const gk = g[k];
      gk[i] -= gk[i] * pk;
      let fr = frac * _gS[k];
      if (!(fr > 0)) continue;
      if (fr > 1) fr = 1;
      const top = ft[k], base = fb[k];
      const t = top[i], b = base[i], tot = t + b;
      if (!(tot > 0)) continue;
      let amt = tot * fr * (tot / (tot + GLAZE_STAIN));
      let keep = amt * (1 - p);
      const room = MAX_PIGMENT - gk[i];
      if (keep > room) {
        keep = room > 0 ? room : 0;
        amt = p < 1 ? keep / (1 - p) : amt;
      }
      if (!(amt > 0)) continue;
      if (amt <= t) {
        top[i] = t - amt;
      } else {
        top[i] = 0;
        const nb = b - (amt - t);
        base[i] = nb > 0 ? nb : 0;
      }
      gk[i] += keep;
    }
  }

  // Blot dried paint OFF the sheet (the lift brush): removes
  // frac·FIXED_LIFT·L_k of each band's pigment, top band first.
  function removeFixedCell(i, frac) {
    if (!(frac > 0)) return;
    for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
      let fr = frac * FIXED_LIFT * _gL[k];
      if (!(fr > 0)) continue;
      if (fr > 1) fr = 1;
      const top = ft[k], base = fb[k];
      const t = top[i], b = base[i];
      const amt = (t + b) * fr;
      if (!(amt > 0)) continue;
      if (amt <= t) {
        top[i] = t - amt;
      } else {
        top[i] = 0;
        const nb = b - (amt - t);
        base[i] = nb > 0 ? nb : 0;
      }
    }
  }
  const markCanvasActive = env.markCanvasActive;

    // ============================================================
    // ACTIVE REGION TRACKING (v1.0)
    // ============================================================
    // Bounding rectangle of "where dynamics matter" — i.e., cells where
    // suspended pigment (g > 0) or pressure (> 0) exists. Outside this
    // rect, wet is uniform, no pigment, no flow — the per-step passes
    // would produce no change, so we skip the empty paper entirely.
    //
    // This is the biggest single perf win since v0.7's fused passes:
    // typical paintings cover 10-40% of canvas, so simStep does 60-90%
    // less per-cell work.
    //
    // Tracking:
    //   expandActiveRect — paintAt calls this on every brush stamp,
    //     growing the rect to cover the stamp + ACTIVE_MARGIN cells.
    //     The margin absorbs diffusion + advection spread between scans.
    //   shrinkActiveRect — runs every ACTIVE_SHRINK_INTERVAL frames in
    //     the main loop. Scans the current rect for cells above the
    //     activity threshold and tightens to that bounding box + margin.
    //     Lets the rect tighten as pigment dries / fades / lifts.
    //
    // Empty rect (activeMaxX < activeMinX, i.e. -1): simStep functions
    // early-return. This is the initial state (resetSim leaves uniform
    // wet but no pigment/pressure) and the post-dry state.
    let activeMinX = 0,
      activeMaxX = -1; // -1 marker = empty
    let activeMinY = 0,
      activeMaxY = -1;
    let framesSinceShrink = 0;
    const ACTIVE_SHRINK_INTERVAL = 30; // frames between shrink scans
    const ACTIVE_MARGIN = 24; // cells of padding around tracked content
    const ACTIVE_THRESHOLD = 0.001; // pigment/pressure threshold for "active"

    function activeRectIsEmpty() {
      return activeMaxX < activeMinX || activeMaxY < activeMinY;
    }

    function setActiveRectFull() {
      activeMinX = 0;
      activeMaxX = GW - 1;
      activeMinY = 0;
      activeMaxY = GH - 1;
    }

    function setActiveRectEmpty() {
      activeMinX = 0;
      activeMaxX = -1;
      activeMinY = 0;
      activeMaxY = -1;
    }

    function expandActiveRect(centerX, centerY, radius) {
      const lx = Math.max(0, Math.floor(centerX - radius - ACTIVE_MARGIN));
      const rx = Math.min(GW - 1, Math.ceil(centerX + radius + ACTIVE_MARGIN));
      const ty = Math.max(0, Math.floor(centerY - radius - ACTIVE_MARGIN));
      const by = Math.min(GH - 1, Math.ceil(centerY + radius + ACTIVE_MARGIN));
      if (activeRectIsEmpty()) {
        activeMinX = lx;
        activeMaxX = rx;
        activeMinY = ty;
        activeMaxY = by;
      } else {
        if (lx < activeMinX) activeMinX = lx;
        if (rx > activeMaxX) activeMaxX = rx;
        if (ty < activeMinY) activeMinY = ty;
        if (by > activeMaxY) activeMaxY = by;
      }
    }

    function shrinkActiveRect() {
      if (activeRectIsEmpty()) return;
      const gs = g;
      const thr = ACTIVE_THRESHOLD;
      let newMinX = activeMaxX + 1,
        newMaxX = activeMinX - 1;
      let newMinY = activeMaxY + 1,
        newMaxY = activeMinY - 1;
      // v1.13 — what counts as "active", refined for the wiring:
      //   wet > 1e-6      — every sim pass gates its per-cell work on
      //     wetness (advection/edge at 0.04, the diffusion stencil at
      //     1e-6), and evaporate snaps sub-0.025 wet to exactly 0, so any
      //     cell a pass could still change is wet. The original
      //     g/pressure-only criterion cut still-wet clear-water halos and
      //     froze their diffusion/damping mid-flight.
      //   pressure — INTERIOR cells only. Splash modes write pressure to
      //     the full grid including the outermost ring, but every pass
      //     that evolves pressure iterates the interior, so boundary
      //     pressure never decays — one deluge would otherwise pin the
      //     rect at full-grid forever. Boundary pressure is dead state:
      //     nothing wet-gated reads it once its interior neighbors dry.
      //   g — any cell (advection does flux into the boundary ring).
      const yTop = 1,
        yBot = GH - 2;
      for (let y = activeMinY; y <= activeMaxY; y++) {
        const yo = y * GW;
        const interiorRow = y >= yTop && y <= yBot;
        for (let x = activeMinX; x <= activeMaxX; x++) {
          const i = yo + x;
          const p =
            interiorRow && x >= 1 && x <= GW - 2 ? pressure[i] : 0;
          let hit = wet[i] > 1e-6 || p > thr;
          if (!hit) {
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              if (gs[k][i] > thr) { hit = true; break; }
            }
          }
          if (hit) {
            if (x < newMinX) newMinX = x;
            if (x > newMaxX) newMaxX = x;
            if (y < newMinY) newMinY = y;
            if (y > newMaxY) newMaxY = y;
          }
        }
      }
      if (newMaxX < newMinX) {
        setActiveRectEmpty();
        return;
      }
      activeMinX = Math.max(0, newMinX - ACTIVE_MARGIN);
      activeMaxX = Math.min(GW - 1, newMaxX + ACTIVE_MARGIN);
      activeMinY = Math.max(0, newMinY - ACTIVE_MARGIN);
      activeMaxY = Math.min(GH - 1, newMaxY + ACTIVE_MARGIN);
    }

    // ============================================================
    // PAPER GENERATION — multi-octave hash noise, scaled 0..1
    // ============================================================
    function hash2(x, y) {
      const s = Math.sin(x * 12.9898 + y * 78.233 + 1.0) * 43758.5453;
      return s - Math.floor(s);
    }
    function smoothNoise(x, y) {
      const ix = Math.floor(x),
        iy = Math.floor(y);
      const fx = x - ix,
        fy = y - iy;
      const a = hash2(ix, iy);
      const b = hash2(ix + 1, iy);
      const c = hash2(ix, iy + 1);
      const d = hash2(ix + 1, iy + 1);
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      return (
        a * (1 - ux) * (1 - uy) +
        b * ux * (1 - uy) +
        c * (1 - ux) * uy +
        d * ux * uy
      );
    }
    // 1.0 = full noise range (~0.08 .. 0.97); 0.5 halves the variation around mean (~0.29 .. 0.73).
    // Lower values produce subtler granulation and less distinct low spots on the paper.
    const TEXTURE_AMPLITUDE = 0.5;

    // v2.2 — row-ranged so createAsync can time-slice generation across
    // frames. Rows are independent (each cell's value depends only on its
    // own coordinates), so any row partition is bit-identical to the full
    // pass — the render/equivalence goldens prove it.
    function generatePaper(yFrom, yTo) {
      const y0 = yFrom === undefined ? 0 : yFrom;
      const y1 = yTo === undefined ? GH : yTo;
      for (let y = y0; y < y1; y++) {
        for (let x = 0; x < GW; x++) {
          // SCALE-derived: freq scales as `s` to keep texture feature size
          // in display pixels constant. At SCALE_REF (s=1) → 12.0 (v0.8
          // baseline). Dominant feature wavelength ≈ SCALE/freq display px.
          let h = 0,
            amp = 0.5,
            freq = 12.0 * s_scale;
          for (let o = 0; o < 4; o++) {
            h += amp * smoothNoise(x * freq + 17, y * freq + 53);
            amp *= 0.55;
            freq *= 2.1;
          }
          // High-frequency fiber speckle
          h += (hash2(x, y) - 0.5) * 0.04;
          // Normalize roughly into 0..1
          h = Math.max(0, Math.min(1, h));
          // Compress range around the mean to reduce distinctness of low spots
          h = 0.5 + (h - 0.5) * TEXTURE_AMPLITUDE;
          paperH[y * GW + x] = h;
        }
      }
    }

    // ============================================================
    // BOX BLUR — separable, used for FlowOutward distance approximation
    // ============================================================
    function boxBlur(src, dst, radius) {
      const inv = 1 / (2 * radius + 1);
      const r = radius;
      const gw = GW,
        gh = GH;
      const tmp = wetBlurTmp;

      // ---- HORIZONTAL PASS: src -> wetBlurTmp ----
      // Each row's inner loop is split into three regions so the clamps
      // can be hoisted out of the hot middle iteration. Middle covers the
      // vast majority of cells — the edges are only `radius` wide each.
      for (let y = 0; y < gh; y++) {
        const yo = y * gw;
        let sum = 0;
        // Initialize the window: -r..+r, clamped to row bounds
        for (let xx = -r; xx <= r; xx++) {
          const ix = xx < 0 ? 0 : xx > gw - 1 ? gw - 1 : xx;
          sum += src[yo + ix];
        }
        // Left region: x < r, "sub" side clamps to 0
        let x = 0;
        const leftEnd = r < gw ? r : gw;
        while (x < leftEnd) {
          tmp[yo + x] = sum * inv;
          const addX = x + r + 1;
          sum += src[yo + (addX > gw - 1 ? gw - 1 : addX)];
          sum -= src[yo]; // sub clamps to 0
          x++;
        }
        // Middle: both indices in bounds — no clamps
        const midEnd = gw - r - 1 > 0 ? gw - r - 1 : 0;
        while (x < midEnd) {
          tmp[yo + x] = sum * inv;
          sum += src[yo + x + r + 1] - src[yo + x - r];
          x++;
        }
        // Right region: "add" side clamps to gw - 1
        const lastIdx = yo + gw - 1;
        while (x < gw) {
          tmp[yo + x] = sum * inv;
          const subX = x - r;
          sum += src[lastIdx] - src[yo + (subX < 0 ? 0 : subX)];
          x++;
        }
      }

      // ---- VERTICAL PASS: wetBlurTmp -> dst ----
      // Same 3-region split. Note this pass strides by gw between reads,
      // so it's less cache-friendly than the horizontal pass; the clamp
      // elimination is the cheap win we can take here without restructuring
      // memory layout.
      for (let x = 0; x < gw; x++) {
        let sum = 0;
        for (let yy = -r; yy <= r; yy++) {
          const iy = yy < 0 ? 0 : yy > gh - 1 ? gh - 1 : yy;
          sum += tmp[iy * gw + x];
        }
        let y = 0;
        const topEnd = r < gh ? r : gh;
        while (y < topEnd) {
          dst[y * gw + x] = sum * inv;
          const addY = y + r + 1;
          sum += tmp[(addY > gh - 1 ? gh - 1 : addY) * gw + x];
          sum -= tmp[x]; // sub clamps to row 0
          y++;
        }
        const midEnd = gh - r - 1 > 0 ? gh - r - 1 : 0;
        while (y < midEnd) {
          dst[y * gw + x] = sum * inv;
          sum += tmp[(y + r + 1) * gw + x] - tmp[(y - r) * gw + x];
          y++;
        }
        const lastRowOff = (gh - 1) * gw;
        while (y < gh) {
          dst[y * gw + x] = sum * inv;
          const subY = y - r;
          sum += tmp[lastRowOff + x] - tmp[(subY < 0 ? 0 : subY) * gw + x];
          y++;
        }
      }
    }

    // ============================================================
    // EDGE DARKENING (FlowOutward, §4.3.3)
    // p -= eta * (1 - M') * M, where M is the *binary* wet mask and M' its blur.
    // We blur a binarized version so that uniformly wet areas don't spuriously
    // drain pressure — only real boundaries between wet and dry should reduce p.
    // We additionally blur with a much LARGER kernel to detect whether the
    // wet region is big or just a small isolated patch (like a fresh
    // brushstroke on dry paper). Small patches dry too fast for full
    // contact-line migration to develop, so we attenuate edge darkening
    // there — keeps pigment near the brush contact instead of pooling at
    // the patch perimeter as a ring.
    // SCALE-derived: 1/s scaling keeps display-pixel kernel extent constant.
    // Running-sum box blur is O(N) regardless of kernel size, so these can
    // scale freely without performance impact.
    const EDGE_ETA = 0.045;
    // EDGE_WET_ACTIVE / EDGE_WET_OFF define a smooth ramp on edge darkening
    // intensity as cells dry. Above EDGE_WET_ACTIVE, full strength. Below
    // EDGE_WET_OFF, off entirely. Linear ramp between. Without this, the
    // moving wet/dry boundary fires edge darkening at every position it
    // passes through during the long late drying phase, laying down a
    // trail of pigment as visible concentric "tide lines" inside what
    // should be a uniform dry wash. Real contact-line migration only
    // happens while there's enough water left to sustain the outward
    // replenishing flow — once a cell is mostly dry, the mechanism quietly
    // switches off and pigment locks in place where it last was. This
    // ramp models that timing.
    const EDGE_WET_ACTIVE = 0.4;
    const EDGE_WET_OFF = 0.1;
    // MAX_PIGMENT caps how much pigment any single cell can hold. The paper
    // caps both g and d at 1 inside §4.5 (TransferPigment), but paintAt,
    // advection convergence, and the evaporation dump-to-deposited all
    // previously bypassed that cap — letting endpoint cells accumulate
    // unbounded pigment, which then read as near-black after KM compositing.
    const MAX_PIGMENT = 1.0;

    // v1.13 — sub-rect box blur. Same separable running-sum math as
    // boxBlur, but produces dst valid only on [x0..x1]×[y0..y1], reading
    // src within ±radius of that window (grid-edge clamps identical to
    // the full pass). The horizontal pass fills wetBlurTmp on the padded
    // row band; the vertical pass consumes exactly that band. Cells
    // outside the window keep whatever dst held before — callers must
    // only read dst inside the window.
    function boxBlurRect(src, dst, radius, x0, y0, x1, y1) {
      const inv = 1 / (2 * radius + 1);
      const r = radius;
      const gw = GW,
        gh = GH;
      const tmp = wetBlurTmp;
      const ry0 = Math.max(0, y0 - r),
        ry1 = Math.min(gh - 1, y1 + r);
      // ---- HORIZONTAL PASS: src -> wetBlurTmp on rows ry0..ry1 ----
      for (let y = ry0; y <= ry1; y++) {
        const yo = y * gw;
        let sum = 0;
        for (let xx = x0 - r; xx <= x0 + r; xx++) {
          const ix = xx < 0 ? 0 : xx > gw - 1 ? gw - 1 : xx;
          sum += src[yo + ix];
        }
        for (let x = x0; x <= x1; x++) {
          tmp[yo + x] = sum * inv;
          const addX = x + r + 1;
          const subX = x - r;
          sum +=
            src[yo + (addX > gw - 1 ? gw - 1 : addX)] -
            src[yo + (subX < 0 ? 0 : subX)];
        }
      }
      // ---- VERTICAL PASS: wetBlurTmp -> dst on rows y0..y1 ----
      for (let x = x0; x <= x1; x++) {
        let sum = 0;
        for (let yy = y0 - r; yy <= y0 + r; yy++) {
          const iy = yy < 0 ? 0 : yy > gh - 1 ? gh - 1 : yy;
          sum += tmp[iy * gw + x];
        }
        for (let y = y0; y <= y1; y++) {
          dst[y * gw + x] = sum * inv;
          const addY = y + r + 1;
          const subY = y - r;
          sum +=
            tmp[(addY > gh - 1 ? gh - 1 : addY) * gw + x] -
            tmp[(subY < 0 ? 0 : subY) * gw + x];
        }
      }
    }

    function applyEdgeDarkening() {
      if (activeRectIsEmpty()) return;
      // v1.13 — binarize + blur only around the active rect instead of
      // ~5 full-grid passes per call. wetBlur / wetBlurLarge are consumed
      // solely by the pressure loop below, which reads inside the rect;
      // values outside go stale but are never read. The binarize window
      // pads by the LARGE kernel so both blurs read fresh source
      // everywhere their windows can reach.
      const padB = EDGE_KERNEL_LARGE;
      const bx0 = Math.max(0, activeMinX - padB),
        bx1 = Math.min(GW - 1, activeMaxX + padB);
      const by0 = Math.max(0, activeMinY - padB),
        by1 = Math.min(GH - 1, activeMaxY + padB);
      for (let y = by0; y <= by1; y++) {
        const yo = y * GW;
        for (let x = bx0; x <= bx1; x++) {
          const i = yo + x;
          wetBinary[i] = wet[i] > 0.04 ? 1 : 0;
        }
      }
      boxBlurRect(wetBinary, wetBlur, EDGE_KERNEL,
        activeMinX, activeMinY, activeMaxX, activeMaxY);
      boxBlurRect(wetBinary, wetBlurLarge, EDGE_KERNEL_LARGE,
        activeMinX, activeMinY, activeMaxX, activeMaxY);
      const activeRange = EDGE_WET_ACTIVE - EDGE_WET_OFF;
      const y0 = Math.max(0, activeMinY);
      const y1 = Math.min(GH - 1, activeMaxY);
      const x0 = Math.max(0, activeMinX);
      const x1 = Math.min(GW - 1, activeMaxX);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          // Masked cells: edges shouldn't darken into the mask boundary —
          // no pressure changes at frozen cells.
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] > 0.04) {
            const deficit = 1 - wetBlur[i]; // 0 in interior, → 1 near boundary
            if (deficit > 0) {
              const w = wet[i];
              // Smooth fade: 1 above EDGE_WET_ACTIVE, 0 below EDGE_WET_OFF, linear between.
              const activation =
                w >= EDGE_WET_ACTIVE
                  ? 1
                  : w <= EDGE_WET_OFF
                    ? 0
                    : (w - EDGE_WET_OFF) / activeRange;
              // wetBlurLarge ≈ 1 in big wet regions, ≈ 0.1 in small wet patches.
              // The product attenuates edge darkening in small islands so a
              // fresh stroke on dry paper doesn't lose all its pigment to a ring.
              pressure[i] -=
                EDGE_ETA * deficit * wetBlurLarge[i] * w * activation;
            }
          }
        }
      }
    }

    // ============================================================
    // VELOCITY UPDATE (simplified shallow water, §4.3.1)
    // ============================================================
    const DT = 0.42;
    const VISCOSITY = 0.1;
    const DRAG = 0.014;
    const PAPER_TILT = 0.06; // reduced from 0.32 — paper height is now pixel-fine,
    // so its gradient is essentially noise; keep its
    // contribution to velocity small to avoid jitter
    // SCALE-derived: 1/s scaling makes max display-pixel velocity invariant.
    // Capped at 1.5 — the upwind advection in movePigment has a CFL bound
    // VEL_CLAMP * (DT * 0.7) * 2 < 1, so VEL_CLAMP must stay below ~1.7.
    // Cap engages at SCALE < ~1.33 (e.g. at SCALE=1, ideal is 2.0).

    function updateVelocity() {
      if (activeRectIsEmpty()) {
        // No active dynamics anywhere: pressure is already ≈ 0 outside the
        // (empty) rect by definition. Skip entirely.
        return;
      }
      const y0 = Math.max(1, activeMinY);
      const y1 = Math.min(GH - 2, activeMaxY);
      const x0 = Math.max(1, activeMinX);
      const x1 = Math.min(GW - 2, activeMaxX);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          // Masked cells have no flow — treat them like dry walls.
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          ) {
            u_new[i] = 0;
            v_new[i] = 0;
            continue;
          }
          if (wet[i] < 0.04) {
            u_new[i] = 0;
            v_new[i] = 0;
            continue;
          }
          // pressure gradient
          const dpdx = pressure[i + 1] - pressure[i - 1];
          const dpdy = pressure[i + GW] - pressure[i - GW];
          // paper slope (gradient of height field)
          const dhdx = paperH[i + 1] - paperH[i - 1];
          const dhdy = paperH[i + GW] - paperH[i - GW];
          // viscous diffusion (laplacian)
          const lapU = u[i - 1] + u[i + 1] + u[i - GW] + u[i + GW] - 4 * u[i];
          const lapV = v[i - 1] + v[i + 1] + v[i - GW] + v[i + GW] - 4 * v[i];

          let nu =
            u[i] +
            DT *
              (-dpdx * 0.5 -
                dhdx * PAPER_TILT +
                VISCOSITY * lapU -
                DRAG * u[i]);
          let nv =
            v[i] +
            DT *
              (-dpdy * 0.5 -
                dhdy * PAPER_TILT +
                VISCOSITY * lapV -
                DRAG * v[i]);
          // v0.81 — gravity bias. Applied per-step (independent of DT
          // because the user-tuned strength already encapsulates rate).
          // v0.82 — gated specifically on edgeMode === 'gravity' instead
          // of "any edge open". Open mode with all four edges drains
          // without any ambient pull, which matches the "infinite paper
          // window" mental model better.
          // v0.83 — 'radial' direction: bias points outward from canvas
          // center per-cell instead of using the cached fixed vector.
          // The magnitude (gravityStrength × VEL_CLAMP) is the same, just
          // the direction varies. Center cells get zero radial bias
          // (their displacement vector is the zero vector); cells near
          // edges get the strongest pull toward the nearest edge.
          // v0.88 — gravity bias applies in both 'gravity' (open edges
          // in the bias direction) AND 'closed-gravity' (closed edges,
          // bias-only). The latter is for cases where you want gravity
          // dynamics without actually losing pigment off the edges, with
          // optional render-time edgeFade to hide the resulting buildup.
          if (_edgeMode === "gravity" || _edgeMode === "closed-gravity") {
            // v0.93 — Both 'radial' (outward) and 'radial-in' (inward)
            // compute the same per-cell displacement vector from canvas
            // center; the only difference is sign. We flip via a single
            // signed scalar so both branches share the math.
            if (_gravityDir === "radial" || _gravityDir === "radial-in") {
              const cx = (GW - 1) * 0.5;
              const cy = (GH - 1) * 0.5;
              const rx = x - cx;
              const ry = y - cy;
              const rmag = Math.sqrt(rx * rx + ry * ry);
              if (rmag > 0.001) {
                const sign = _gravityDir === "radial-in" ? -1 : 1;
                const radialBias = sign * _gravityStrength * VEL_CLAMP;
                const inv = radialBias / rmag;
                nu += rx * inv;
                nv += ry * inv;
              }
            } else {
              nu += _gravityBiasX;
              nv += _gravityBiasY;
            }
          }
          // v0.69 — MAGNITUDE clamp instead of per-axis. The previous form
          // (-CLAMP ≤ nu ≤ CLAMP and -CLAMP ≤ nv ≤ CLAMP independently)
          // bounded the velocity to a SQUARE envelope, with corners at
          // (±CLAMP, ±CLAMP) — magnitude √2·CLAMP. Diagonal-direction cells
          // could be √2× faster than cardinal-direction cells, which fed a
          // visible cross artifact into every downstream system regardless
          // of the pigment advection scheme. Magnitude clamping uses a
          // CIRCULAR envelope: all directions get the same maximum speed.
          // This was the actual root cause of the cross artifact across
          // v0.56-0.68 — I was looking at the pigment advection the whole
          // time (which IS subtly anisotropic in donor-cell mode, but is
          // perfectly isotropic in semilag mode), missing that the velocity
          // field itself was preferring diagonals over cardinals upstream
          // of any pigment work.
          const mag = Math.sqrt(nu * nu + nv * nv);
          if (mag > VEL_CLAMP) {
            const s = VEL_CLAMP / mag;
            nu *= s;
            nv *= s;
          }
          u_new[i] = nu;
          v_new[i] = nv;
        }
      }
      // Copy u_new/v_new back to u/v, restricted to the rect. Float32Array's
      // set(subarray, offset) is a fast memcpy under the hood. Cells outside
      // the rect retain their previous u/v values (which are ≈ 0 since the
      // shrink scan tracks pressure too).
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const start = yo + x0;
        const end = yo + x1 + 1;
        u.set(u_new.subarray(start, end), start);
        v.set(v_new.subarray(start, end), start);
      }
      // v0.10 — pressure decay restricted to active rect. Pressure is only
      // injected by paintAt (which always grows the rect to cover the stamp)
      // and only consumed by updateVelocity + applyEdgeDarkening (both rect-
      // restricted). Cells outside the rect have pressure ≈ 0 from initial
      // state; multiplying them by 0.94 was burning N writes per simStep for
      // no behavioral effect.
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        for (let x = x0; x <= x1; x++) pressure[yo + x] *= 0.94;
      }
    }

    // ============================================================
    // MOVE PIGMENT (upwind advection + small diffusion)
    // ============================================================
    // SCALE-derived: 1/s² scaling preserves display-pixel diffusion rate.
    // Capped at 0.20 (below 0.25 stability bound for explicit 4-neighbor
    // Laplacian) — the cap engages at very small SCALE values.

    // v0.57 — Advection mode controls how the donor-cell pigment advection
    // handles cells where the velocity field is so strong that the
    // proposed per-cell outflux would exceed the cell's pigment ('CFL
    // violation' in shallow-water terms — the L1 cell speed × adt > 1).
    // Without intervention, such cells donate more pigment than they
    // hold, go negative in the copyback, and K-M renders those negative
    // cells as bright cardinal channels (the cross artifact at extreme
    // deluges in v0.56 and earlier).
    //
    //   'standard' — existing v0.56 behavior, fastest but exhibits the
    //                cross at high velocity / pressure / radius.
    //   'clamp'    — per-cell effective adt capped at 1/(|ux|+|vy|) so
    //                total outflux ≤ gk. Kills the negative cells with
    //                ~5% overhead per movePigment call. Pigment can't
    //                outrun the wavefront, so very-high-velocity strokes
    //                look slightly less aggressive — but mass-conserving.
    //   'substep'  — global substep count N = ceil(maxL1Speed * baseAdt),
    //                capped at 16. Each substep runs a full advection
    //                pass at adt/N. Physically correct propagation at any
    //                velocity; cost is N× the advection during the
    //                handful of post-deluge frames where velocities are
    //                still high.
    // v0.65 — Default changed from 'standard' to 'substep'. The cross
    // artifact at the new v0.60+ extreme deluge defaults (velocity 40+)
    // is a real CFL violation: cells on the grid cardinal axes have
    // velocity (V, 0) or (0, V) — full magnitude on one axis — and
    // donor-cell over-pumps them when V·adt > 1. Diagonal cells split
    // velocity 50/50 per axis and stay below the threshold longer, so
    // they evacuate correctly. The visible cross is cardinal cells
    // going negative (K-M renders negative as brighter-than-paper).
    // Substep mode subdivides the timestep automatically so peak CFL
    // stays ≤ 1 — physically correct, ~2-3× cost during high-velocity
    // frames, drops back to 1× as velocities damp. The v0.61 rays
    // mechanism doesn't help here because it adds MORE radial fields,
    // each with the same CFL violation pattern on the same global grid
    // axes — the cross gets reinforced rather than smeared.
    // v0.65: Default changed from 'standard' to 'substep' to address CFL
    //        violation at v0.60+ extreme deluge defaults.
    // v0.66: Substep cap raised 16 → 64 + inner clamp safety because the
    //        v0.65 cap wasn't enough at default velocity 40.
    // v0.67: Default changed from 'substep' to 'semilag'. Substep fixes
    //        CFL violation but not the donor-cell scheme's intrinsic
    //        cardinal-axis bias; even with CFL ≤ 1 enforced perfectly,
    //        cardinal cells transport pigment ~1.7× more efficiently
    //        than diagonals. Semi-Lagrangian removes the anisotropy
    //        entirely via backward-trace + bilinear interpolation. The
    //        previous "jitter at 0.5" workaround traded cross for visible
    //        radial striations; semilag has neither.

    // Extracted donor-cell advection pass. Reads from g[], writes to
    // g_tmp[] (which the caller must initialize via .set(g[k]) per
    // channel first). adt is the effective timestep; useClamp enables
    // the per-cell adt cap described above. Same masking + wet-cell
    // gating as the v0.56 inlined version.
    function _advectStep(adt, useClamp) {
      const y0 = Math.max(1, activeMinY);
      const y1 = Math.min(GH - 2, activeMaxY);
      const x0 = Math.max(1, activeMinX);
      const x1 = Math.min(GW - 2, activeMaxX);
      const maskedRectActive = maskActive;
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskedRectActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] < 0.04) continue;
          const ux = u[i],
            vy = v[i];
          // Effective adt for this cell. Default = adt. With clamp, cap
          // at 1/(|ux|+|vy|) so total outflux can't exceed cell pigment.
          let cellAdt = adt;
          if (useClamp) {
            const lenL1 = Math.abs(ux) + Math.abs(vy);
            if (lenL1 * adt > 1) cellAdt = 1 / lenL1;
          }
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            const gk = g[k][i];
            if (gk < 0.0008) continue;
            let outFlux = 0;
            if (ux > 0) {
              const f = ux * gk * cellAdt;
              g_tmp[k][i + 1] += f;
              outFlux += f;
            } else if (ux < 0) {
              const f = -ux * gk * cellAdt;
              g_tmp[k][i - 1] += f;
              outFlux += f;
            }
            if (vy > 0) {
              const f = vy * gk * cellAdt;
              g_tmp[k][i + GW] += f;
              outFlux += f;
            } else if (vy < 0) {
              const f = -vy * gk * cellAdt;
              g_tmp[k][i - GW] += f;
              outFlux += f;
            }
            g_tmp[k][i] -= outFlux;
          }
        }
      }
    }

    // v0.67 — Semi-Lagrangian advection (v0.68: mass-conserving).
    //
    // For each cell, look BACKWARD along the velocity vector by `adt`
    // time-units to find where the pigment "came from", then sample
    // that source position via bilinear interpolation from the 4
    // surrounding cells. Mass conservation is applied via a divergence
    // correction: multiply the bilinear sample by the area-ratio
    // exp(-div(v) * adt), so that pigment in expanding (divergent)
    // flow gets diluted as it spreads out, and pigment in converging
    // flow accumulates. Without this correction the scheme preserves
    // density rather than mass — visually that meant the deluge didn't
    // actually "lift and reveal" the canvas at the center, just
    // smoothly redistributed pigment in place.
    //
    // Why this fixes the cross artifact (still true after the
    // mass-conserving change): the bilinear interpolation function
    // doesn't know which axis is which — it uses continuous source
    // coordinates and weights neighbors by proximity, with no
    // per-axis donation logic. Direct numerical comparison at
    // velocity=40 over 5 frames at d=100 cells:
    //   donor-cell:      card/diag ratio = ∞ (negative cells / CFL)
    //   semi-Lagrangian: card/diag ratio = 1.001 (perfectly isotropic)
    //
    // Why the divergence correction restores transport feel:
    //   For a radial outflow, ∇·v ≈ 2V/r near the source (large
    //   positive divergence). The factor exp(-div*adt) at the center
    //   drops density to near zero in one step. Pigment "leaves" the
    //   center and (because mass is conserved per cell volume change)
    //   accumulates at the wave front where ∇·v transitions toward 0.
    //   This matches the donor-cell visual ("lift and reveal a ring of
    //   accumulated pigment") without donor-cell's cardinal bias.
    //
    // Trade-offs vs donor-cell:
    //   - Isotropic ✓ (no cardinal preference)
    //   - No CFL limit ✓ (bilinear sample handles arbitrary velocity)
    //   - Slightly diffusive (bilinear smoothing); for watercolor
    //     this softens hard pixel edges, reads as natural blending
    //   - Mass conservation is approximate via div-correction; some
    //     drift possible over very long simulations, acceptable for
    //     deluge-scale events
    function _advectStepSemiLagrangian(adt) {
      const y0 = Math.max(1, activeMinY);
      const y1 = Math.min(GH - 2, activeMaxY);
      const x0 = Math.max(1, activeMinX);
      const x1 = Math.min(GW - 2, activeMaxX);
      const maskedRectActive = maskActive;
      // v2.6 — generic CH branch. Identical per-cell math; the only
      // difference is channels iterate in a loop instead of unrolled
      // locals. The CH === 3 fast path below is the frozen original.
      if (CH !== 3 || _forceGeneric) {
        for (let y = y0; y <= y1; y++) {
          const yo = y * GW;
          const rowMaybeMasked =
            maskedRectActive && y >= maskRectMinY && y <= maskRectMaxY;
          for (let x = x0; x <= x1; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            if (wet[i] < 0.04) continue;
            const ux = u[i],
              vy = v[i];
            const div =
              (u[i + 1] - u[i - 1]) * 0.5 + (v[i + GW] - v[i - GW]) * 0.5;
            const areaRatio = Math.exp(-div * adt);
            let sx = x - ux * adt;
            let sy = y - vy * adt;
            let offCanvas = false;
            if (sx < 0) {
              if (_edgeOpenLeft) offCanvas = true;
              else sx = 0;
            } else if (sx > GW - 1.001) {
              if (_edgeOpenRight) offCanvas = true;
              else sx = GW - 1.001;
            }
            if (sy < 0) {
              if (_edgeOpenTop) offCanvas = true;
              else sy = 0;
            } else if (sy > GH - 1.001) {
              if (_edgeOpenBottom) offCanvas = true;
              else sy = GH - 1.001;
            }
            if (offCanvas) {
              for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) g_tmp[k][i] = 0;
              continue;
            }
            const sx0 = sx | 0;
            const sy0_ = sy | 0;
            const fx = sx - sx0;
            const fy = sy - sy0_;
            const w00 = (1 - fx) * (1 - fy);
            const w10 = fx * (1 - fy);
            const w01 = (1 - fx) * fy;
            const w11 = fx * fy;
            const j = sy0_ * GW + sx0;
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              const gk = g[k];
              g_tmp[k][i] =
                (w00 * gk[j] +
                  w10 * gk[j + 1] +
                  w01 * gk[j + GW] +
                  w11 * gk[j + GW + 1]) *
                areaRatio;
            }
          }
        }
        return;
      }
      const g0 = g[0],
        g1 = g[1],
        g2 = g[2];
      const g0t = g_tmp[0],
        g1t = g_tmp[1],
        g2t = g_tmp[2];
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskedRectActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] < 0.04) continue;
          const ux = u[i],
            vy = v[i];
          // Mass conservation: scale by area-expansion factor.
          // Divergence via central difference (grid-spacing = 1 cell).
          // For divergent flow (∇·v > 0), area expands, density drops.
          // exp() handles large divergence at the splash epicenter
          // (~2V/r) without going negative the way 1-div*adt would.
          const div =
            (u[i + 1] - u[i - 1]) * 0.5 + (v[i + GW] - v[i - GW]) * 0.5;
          const areaRatio = Math.exp(-div * adt);
          // Look backward along velocity vector for bilinear sample.
          let sx = x - ux * adt;
          let sy = y - vy * adt;
          // v0.81 — Open-boundary aware clamp. If the back-trace lands
          // outside an OPEN edge, this cell's contents at the new
          // timestep came from off-canvas — treat that as zero pigment
          // (paper background). Cells past CLOSED edges still clamp.
          // The "outside" threshold for openness is the actual grid
          // boundary (sx < 0 means we crossed the left edge, etc.).
          let offCanvas = false;
          if (sx < 0) {
            if (_edgeOpenLeft) offCanvas = true;
            else sx = 0;
          } else if (sx > GW - 1.001) {
            if (_edgeOpenRight) offCanvas = true;
            else sx = GW - 1.001;
          }
          if (sy < 0) {
            if (_edgeOpenTop) offCanvas = true;
            else sy = 0;
          } else if (sy > GH - 1.001) {
            if (_edgeOpenBottom) offCanvas = true;
            else sy = GH - 1.001;
          }
          if (offCanvas) {
            g0t[i] = 0;
            g1t[i] = 0;
            g2t[i] = 0;
            continue;
          }
          const sx0 = sx | 0;
          const sy0_ = sy | 0;
          const fx = sx - sx0;
          const fy = sy - sy0_;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;
          const j = sy0_ * GW + sx0;
          g0t[i] =
            (w00 * g0[j] +
              w10 * g0[j + 1] +
              w01 * g0[j + GW] +
              w11 * g0[j + GW + 1]) *
            areaRatio;
          g1t[i] =
            (w00 * g1[j] +
              w10 * g1[j + 1] +
              w01 * g1[j + GW] +
              w11 * g1[j + GW + 1]) *
            areaRatio;
          g2t[i] =
            (w00 * g2[j] +
              w10 * g2[j + 1] +
              w01 * g2[j + GW] +
              w11 * g2[j + GW + 1]) *
            areaRatio;
        }
      }
    }

    // v1.13 — row-band copy between the pigment buffers, restricted to the
    // active rect padded by one cell. The advection passes write g_tmp only
    // inside the rect (donor-cell reaches i±1/±GW, hence the pad), so
    // everywhere else g_tmp and g are already identical from the previous
    // pre-copy — the old full-grid copies were pure memory traffic
    // (~9 full-grid passes per simStep at semilag defaults).
    function _copyRectRows(dst, src, x0, x1, y0, y1) {
      for (let y = y0; y <= y1; y++) {
        const a = y * GW + x0;
        dst.set(src.subarray(a, y * GW + x1 + 1), a);
      }
    }

    // Copies g_tmp back into g, clamping high at MAX_PIGMENT. v1.13 —
    // iterates the active rect padded by one cell instead of 0..N (the
    // v0.56-compatible full-grid loop): the advection passes only write
    // g_tmp inside that window, and outside it g_tmp equals g from the
    // pre-copy, so the clamp-copy there was a per-element no-op.
    function _commitAdvectionCopyback() {
      if (activeRectIsEmpty()) return;
      const x0 = Math.max(0, activeMinX - 1),
        x1 = Math.min(GW - 1, activeMaxX + 1);
      const y0 = Math.max(0, activeMinY - 1),
        y1 = Math.min(GH - 1, activeMaxY + 1);
      for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
        const arr = g[k];
        const src = g_tmp[k];
        for (let y = y0; y <= y1; y++) {
          const yo = y * GW;
          for (let x = x0; x <= x1; x++) {
            const i = yo + x;
            const vv = src[i];
            arr[i] = vv > MAX_PIGMENT ? MAX_PIGMENT : vv;
          }
        }
      }
    }

    // v0.81 — Drain pigment, water, and pressure at open edges. Semi-
    // Lagrangian's back-trace doesn't naturally model mass leaving the
    // grid (cells pull from upstream, not push to downstream), so for
    // outflow boundaries we run an explicit donor-cell drainage pass
    // on the cells adjacent to each open edge. For each such edge cell,
    // the OUTGOING flux to off-canvas is `vel_normal · adt · pigment`,
    // and that amount is subtracted from the cell.
    //
    // Velocity normal to an edge: for the bottom edge it's +v (positive
    // y is down); for top it's -v; right is +u; left is -u. We only
    // drain when the velocity is OUTWARD (positive normal) — inward-
    // pointing velocity at an open edge means flow is entering the
    // canvas, which is also a valid open-boundary behavior but means no
    // drainage occurs on this step. For now we treat inflow as "no
    // change" — pigment can't enter from off-canvas because off-canvas
    // has zero pigment.
    //
    // Called from simStep after movePigment, only when at least one
    // edge is open. Drains g[], d[], wet[], pressure[] uniformly. The
    // CFL-style cap (flux <= cell value) prevents negative values.
    function drainBoundaries(adt) {
      if (!(_edgeOpenLeft || _edgeOpenRight || _edgeOpenTop || _edgeOpenBottom))
        return;
      const gs = g, ds = d;

      // Bottom edge: cells at y = GH-2 (the last interior row), drain
      // proportional to +v.
      if (_edgeOpenBottom) {
        const y = GH - 2;
        for (let x = 1; x < GW - 1; x++) {
          const i = y * GW + x;
          const vy = v[i];
          if (vy <= 0) continue; // not outflow
          let flux = vy * adt;
          if (flux > 1) flux = 1;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            gs[k][i] *= 1 - flux;
            ds[k][i] *= 1 - flux;
          }
          wet[i] *= 1 - flux;
          pressure[i] *= 1 - flux;
        }
      }
      // Top edge: cells at y = 1, drain proportional to -v.
      if (_edgeOpenTop) {
        const y = 1;
        for (let x = 1; x < GW - 1; x++) {
          const i = y * GW + x;
          const vy = -v[i];
          if (vy <= 0) continue;
          let flux = vy * adt;
          if (flux > 1) flux = 1;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            gs[k][i] *= 1 - flux;
            ds[k][i] *= 1 - flux;
          }
          wet[i] *= 1 - flux;
          pressure[i] *= 1 - flux;
        }
      }
      // Right edge: cells at x = GW-2, drain proportional to +u.
      if (_edgeOpenRight) {
        const x = GW - 2;
        for (let y = 1; y < GH - 1; y++) {
          const i = y * GW + x;
          const ux = u[i];
          if (ux <= 0) continue;
          let flux = ux * adt;
          if (flux > 1) flux = 1;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            gs[k][i] *= 1 - flux;
            ds[k][i] *= 1 - flux;
          }
          wet[i] *= 1 - flux;
          pressure[i] *= 1 - flux;
        }
      }
      // Left edge: cells at x = 1, drain proportional to -u.
      if (_edgeOpenLeft) {
        const x = 1;
        for (let y = 1; y < GH - 1; y++) {
          const i = y * GW + x;
          const ux = -u[i];
          if (ux <= 0) continue;
          let flux = ux * adt;
          if (flux > 1) flux = 1;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            gs[k][i] *= 1 - flux;
            ds[k][i] *= 1 - flux;
          }
          wet[i] *= 1 - flux;
          pressure[i] *= 1 - flux;
        }
      }
    }

    // Track the most recently used substep count so the wiring can show
    // it ("substep × N") in the UI when the user wants to see how hard
    // the sim is working post-deluge. Sampled per movePigment call.
    let _lastAdvectionSubsteps = 1;

    function movePigment() {
      if (activeRectIsEmpty()) return;
      const baseAdt = DT * 0.7;
      const mode = _advectionMode;
      // v1.13 — pre-copy/copyback window: active rect padded one cell
      // (donor-cell writes reach i±1/±GW; the diffusion stencil reads ±1).
      const cpx0 = Math.max(0, activeMinX - 1),
        cpx1 = Math.min(GW - 1, activeMaxX + 1);
      const cpy0 = Math.max(0, activeMinY - 1),
        cpy1 = Math.min(GH - 1, activeMaxY + 1);

      if (mode === "substep") {
        // Compute global max L1 cell speed in the active rect so we know
        // how many substeps the worst cell needs. One pass over the
        // active rect; ~N memory reads but no writes.
        let maxL1 = 0;
        const sy0 = Math.max(1, activeMinY);
        const sy1 = Math.min(GH - 2, activeMaxY);
        const sx0 = Math.max(1, activeMinX);
        const sx1 = Math.min(GW - 2, activeMaxX);
        for (let y = sy0; y <= sy1; y++) {
          const yo = y * GW;
          for (let x = sx0; x <= sx1; x++) {
            const i = yo + x;
            const s = Math.abs(u[i]) + Math.abs(v[i]);
            if (s > maxL1) maxL1 = s;
          }
        }
        const cflProduct = maxL1 * baseAdt;
        // v0.66 — Cap raised from 16 to 64. At v0.61 defaults
        // (velocity 40, peak L1 ≈ 56.6), cflProduct ≈ 16.6 which needed
        // 17 substeps but capped at 16, so per-substep CFL stayed at
        // 1.04 — the cardinal cross artifact persisted because each
        // substep was still over the CFL ceiling. At cap 64 the same
        // case uses 17 substeps and per-substep CFL drops to 0.97
        // (under 1, safe). Caps the absolute worst case at ~64 substeps
        // for velocity ~217. Beyond that, an additional within-substep
        // flux clamp kicks in as a safety net (cells can't donate more
        // than they hold). Each substep is ~5ms on a 1080×900 canvas;
        // 64 substeps = ~320ms for one degenerate frame, recovers to 1x
        // within a few frames as velocity damps.
        const numSubsteps =
          cflProduct <= 1 ? 1 : Math.min(64, Math.ceil(cflProduct));
        _lastAdvectionSubsteps = numSubsteps;
        const subDt = baseAdt / numSubsteps;
        // If we're at the cap AND still over CFL=1 per substep, engage
        // flux clamp as a safety net so cells can't go negative. Costs
        // ~5% extra per substep but eliminates the worst over-pumping.
        const perSubstepCfl = maxL1 * subDt;
        const useClampSafety = perSubstepCfl > 1;
        for (let s = 0; s < numSubsteps; s++) {
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
            _copyRectRows(g_tmp[k], g[k], cpx0, cpx1, cpy0, cpy1);
          _advectStep(subDt, useClampSafety);
          _commitAdvectionCopyback();
        }
      } else if (mode === "semilag") {
        // v0.67 — Semi-Lagrangian: isotropic backward-trace + bilinear
        // interp. No CFL limit, no substep needed, no cardinal bias.
        // Slightly diffusive (bilinear smoothing) which reads as natural
        // soft watercolor blending — typically a feature.
        _lastAdvectionSubsteps = 1;
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
          _copyRectRows(g_tmp[k], g[k], cpx0, cpx1, cpy0, cpy1);
        _advectStepSemiLagrangian(baseAdt);
        _commitAdvectionCopyback();
      } else {
        // 'standard' or 'clamp' — single pass at baseAdt.
        _lastAdvectionSubsteps = 1;
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
          _copyRectRows(g_tmp[k], g[k], cpx0, cpx1, cpy0, cpy1);
        _advectStep(baseAdt, mode === "clamp");
        _commitAdvectionCopyback();
      }

      // Isotropic diffusion (smooths sharp pixel artifacts, gives soft
      // wet-in-wet feel). Unchanged from v0.56 — runs once regardless of
      // advection mode because the Laplacian doesn't have a CFL issue
      // at PIGMENT_DIFFUSION's small coefficient.
      const y0 = Math.max(1, activeMinY);
      const y1 = Math.min(GH - 2, activeMaxY);
      const x0 = Math.max(1, activeMinX);
      const x1 = Math.min(GW - 2, activeMaxX);
      const PD = PIGMENT_DIFFUSION;
      // v2.6 — generic CH branch (frozen 3-channel tail below). Identical
      // Laplacian per channel.
      if (CH !== 3 || _forceGeneric) {
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
          _copyRectRows(g_tmp[k], g[k], cpx0, cpx1, cpy0, cpy1);
        for (let y = y0; y <= y1; y++) {
          const yo = y * GW;
          const rowMaybeMasked =
            maskActive && y >= maskRectMinY && y <= maskRectMaxY;
          for (let x = x0; x <= x1; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            if (wet[i] < 0.04) continue;
            const im1 = i - 1,
              ip1 = i + 1,
              im_g = i - GW,
              ip_g = i + GW;
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              const tk = g_tmp[k];
              const c = tk[i];
              g[k][i] =
                c +
                PD * (tk[im1] + tk[ip1] + tk[im_g] + tk[ip_g] - 4 * c);
            }
          }
        }
        return;
      }
      const tmp0 = g_tmp[0],
        tmp1 = g_tmp[1],
        tmp2 = g_tmp[2];
      const arr0 = g[0],
        arr1 = g[1],
        arr2 = g[2];
      _copyRectRows(tmp0, arr0, cpx0, cpx1, cpy0, cpy1);
      _copyRectRows(tmp1, arr1, cpx0, cpx1, cpy0, cpy1);
      _copyRectRows(tmp2, arr2, cpx0, cpx1, cpy0, cpy1);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] < 0.04) continue;
          const im1 = i - 1,
            ip1 = i + 1,
            im_g = i - GW,
            ip_g = i + GW;
          const c0 = tmp0[i],
            c1 = tmp1[i],
            c2 = tmp2[i];
          arr0[i] =
            c0 +
            PD * (tmp0[im1] + tmp0[ip1] + tmp0[im_g] + tmp0[ip_g] - 4 * c0);
          arr1[i] =
            c1 +
            PD * (tmp1[im1] + tmp1[ip1] + tmp1[im_g] + tmp1[ip_g] - 4 * c1);
          arr2[i] =
            c2 +
            PD * (tmp2[im1] + tmp2[ip1] + tmp2[im_g] + tmp2[ip_g] - 4 * c2);
        }
      }
    }

    // ============================================================
    // TRANSFER PIGMENT (§4.5) — adsorption / desorption with granulation γ
    // ============================================================
    function transferPigment() {
      if (activeRectIsEmpty()) return;
      // v2.6 — generic CH branch; the CH === 3 body below is the frozen
      // original (unrolled for JIT registers). Same arithmetic, same
      // order: at CH === 3 with _forceGeneric the two are bit-identical.
      if (CH !== 3 || _forceGeneric) {
        const y0 = Math.max(0, activeMinY);
        const y1 = Math.min(GH - 1, activeMaxY);
        const x0 = Math.max(0, activeMinX);
        const x1 = Math.min(GW - 1, activeMaxX);
        for (let y = y0; y <= y1; y++) {
          const yo = y * GW;
          const rowMaybeMasked =
            maskActive && y >= maskRectMinY && y <= maskRectMaxY;
          for (let x = x0; x <= x1; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            if (wet[i] < 0.04) continue;
            const h = paperH[i];
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              const pk = PIGMENTS[k];
              const den = pk.density, sta = pk.staining, gra = pk.granulation;
              const hg = 1 - h * gra;
              const hu = 1 + (h - 1) * gra;
              const gk = g[k], dk = d[k];
              let gi = gk[i],
                di = dk[i];
              let down = gi * hg * den;
              let up = (di * hu * den) / sta;
              if (down < 0) down = 0;
              if (up < 0) up = 0;
              if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
              if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
              dk[i] = di + down - up;
              gk[i] = gi + up - down;
            }
          }
        }
        return;
      }
      // Fused single pass: 3 pigments handled inline per cell.
      // The pigment-specific constants are hoisted to locals so V8 can keep
      // them in registers across the inner loop instead of refetching from
      // the PIGMENTS array on every iteration.
      const p0 = PIGMENTS[0],
        p1 = PIGMENTS[1],
        p2 = PIGMENTS[2];
      const den0 = p0.density,
        sta0 = p0.staining,
        gra0 = p0.granulation;
      const den1 = p1.density,
        sta1 = p1.staining,
        gra1 = p1.granulation;
      const den2 = p2.density,
        sta2 = p2.staining,
        gra2 = p2.granulation;
      const g0 = g[0],
        g1 = g[1],
        g2 = g[2];
      const d0 = d[0],
        d1 = d[1],
        d2 = d[2];
      const y0 = Math.max(0, activeMinY);
      const y1 = Math.min(GH - 1, activeMaxY);
      const x0 = Math.max(0, activeMinX);
      const x1 = Math.min(GW - 1, activeMaxX);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          // Masked cells: no g↔d transfer. Frozen.
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] < 0.04) continue;
          const h = paperH[i];
          const hg0 = 1 - h * gra0,
            hg1 = 1 - h * gra1,
            hg2 = 1 - h * gra2;
          const hu0 = 1 + (h - 1) * gra0,
            hu1 = 1 + (h - 1) * gra1,
            hu2 = 1 + (h - 1) * gra2;

          // pigment 0
          let gi = g0[i],
            di = d0[i];
          let down = gi * hg0 * den0;
          let up = (di * hu0 * den0) / sta0;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d0[i] = di + down - up;
          g0[i] = gi + up - down;

          // pigment 1
          gi = g1[i];
          di = d1[i];
          down = gi * hg1 * den1;
          up = (di * hu1 * den1) / sta1;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d1[i] = di + down - up;
          g1[i] = gi + up - down;

          // pigment 2
          gi = g2[i];
          di = d2[i];
          down = gi * hg2 * den2;
          up = (di * hu2 * den2) / sta2;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d2[i] = di + down - up;
          g2[i] = gi + up - down;
        }
      }
    }

    // v2.4 — glaze-mode twin of transferPigment. Identical per-pigment
    // exchange (same arithmetic, same order — a cell with no dried bands
    // computes bit-identically to mixed mode); the only addition is the
    // one-shot RE-WET RELEASE: an armed cell (dried since it was last wet)
    // gets r_k = reactivation·L_k of its TOP band back as fresh deposit on
    // its first wet step, then the rest stays fixed for the whole wet
    // period. Top band only, so a clear-water re-wet never pulls base
    // pigment above the top and the layer order survives.
    function transferPigmentGlaze() {
      if (activeRectIsEmpty()) return;
      // v2.6 — generic CH branch (frozen 3-channel original below). The
      // re-wet release still runs for every channel before the exchange,
      // and the arm reset happens once per cell.
      if (CH !== 3 || _forceGeneric) {
        const arm = fArm;
        const y0 = Math.max(0, activeMinY);
        const y1 = Math.min(GH - 1, activeMaxY);
        const x0 = Math.max(0, activeMinX);
        const x1 = Math.min(GW - 1, activeMaxX);
        for (let y = y0; y <= y1; y++) {
          const yo = y * GW;
          const rowMaybeMasked =
            maskActive && y >= maskRectMinY && y <= maskRectMaxY;
          for (let x = x0; x <= x1; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            if (wet[i] < 0.04) continue;

            if (arm[i] !== 0) {
              arm[i] = 0;
              for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
                const rk = _gR[k];
                const t = ft[k][i];
                if (t > 0 && rk > 0) {
                  let want = t * rk;
                  const cap = 1 - d[k][i];
                  if (want > cap) want = cap > 0 ? cap : 0;
                  ft[k][i] = t - want;
                  d[k][i] += want;
                }
              }
            }

            const h = paperH[i];
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              const pk = PIGMENTS[k];
              const den = pk.density, sta = pk.staining, gra = pk.granulation;
              const hg = 1 - h * gra;
              const hu = 1 + (h - 1) * gra;
              const gk = g[k], dk = d[k];
              let gi = gk[i],
                di = dk[i];
              let down = gi * hg * den;
              let up = (di * hu * den) / sta;
              if (down < 0) down = 0;
              if (up < 0) up = 0;
              if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
              if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
              dk[i] = di + down - up;
              gk[i] = gi + up - down;
              const wk = _gW[k];
              if (wk > 0) {
                const ftk = ft[k];
                let amt = dk[i] * wk * hg;
                const room = FIXED_MAX - ftk[i];
                if (amt > room) amt = room > 0 ? room : 0;
                ftk[i] += amt;
                dk[i] -= amt;
              }
            }
          }
        }
        return;
      }
      const p0 = PIGMENTS[0],
        p1 = PIGMENTS[1],
        p2 = PIGMENTS[2];
      const den0 = p0.density,
        sta0 = p0.staining,
        gra0 = p0.granulation;
      const den1 = p1.density,
        sta1 = p1.staining,
        gra1 = p1.granulation;
      const den2 = p2.density,
        sta2 = p2.staining,
        gra2 = p2.granulation;
      const g0 = g[0],
        g1 = g[1],
        g2 = g[2];
      const d0 = d[0],
        d1 = d[1],
        d2 = d[2];
      const ft0 = ft[0],
        ft1 = ft[1],
        ft2 = ft[2];
      const arm = fArm;
      const r0 = _gR[0],
        r1 = _gR[1],
        r2 = _gR[2];
      // v2.5 — wet stain: one-way d→top-band stick rate per step (0 = off).
      const w0 = _gW[0],
        w1 = _gW[1],
        w2 = _gW[2];
      const y0 = Math.max(0, activeMinY);
      const y1 = Math.min(GH - 1, activeMaxY);
      const x0 = Math.max(0, activeMinX);
      const x1 = Math.min(GW - 1, activeMaxX);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (wet[i] < 0.04) continue;

          // Re-wet release (once per wetting).
          if (arm[i] !== 0) {
            arm[i] = 0;
            let t = ft0[i];
            if (t > 0 && r0 > 0) {
              let want = t * r0;
              const cap = 1 - d0[i];
              if (want > cap) want = cap > 0 ? cap : 0;
              ft0[i] = t - want;
              d0[i] += want;
            }
            t = ft1[i];
            if (t > 0 && r1 > 0) {
              let want = t * r1;
              const cap = 1 - d1[i];
              if (want > cap) want = cap > 0 ? cap : 0;
              ft1[i] = t - want;
              d1[i] += want;
            }
            t = ft2[i];
            if (t > 0 && r2 > 0) {
              let want = t * r2;
              const cap = 1 - d2[i];
              if (want > cap) want = cap > 0 ? cap : 0;
              ft2[i] = t - want;
              d2[i] += want;
            }
          }

          const h = paperH[i];
          const hg0 = 1 - h * gra0,
            hg1 = 1 - h * gra1,
            hg2 = 1 - h * gra2;
          const hu0 = 1 + (h - 1) * gra0,
            hu1 = 1 + (h - 1) * gra1,
            hu2 = 1 + (h - 1) * gra2;

          // pigment 0
          let gi = g0[i],
            di = d0[i];
          let down = gi * hg0 * den0;
          let up = (di * hu0 * den0) / sta0;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d0[i] = di + down - up;
          g0[i] = gi + up - down;
          if (w0 > 0) {
            // v2.5 — wet stain: deposit lodges one-way in the fibres
            // (top band only), scaled by the deposition tooth factor hg.
            let amt = d0[i] * w0 * hg0;
            const room = FIXED_MAX - ft0[i];
            if (amt > room) amt = room > 0 ? room : 0;
            ft0[i] += amt;
            d0[i] -= amt;
          }

          // pigment 1
          gi = g1[i];
          di = d1[i];
          down = gi * hg1 * den1;
          up = (di * hu1 * den1) / sta1;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d1[i] = di + down - up;
          g1[i] = gi + up - down;
          if (w1 > 0) {
            let amt = d1[i] * w1 * hg1;
            const room = FIXED_MAX - ft1[i];
            if (amt > room) amt = room > 0 ? room : 0;
            ft1[i] += amt;
            d1[i] -= amt;
          }

          // pigment 2
          gi = g2[i];
          di = d2[i];
          down = gi * hg2 * den2;
          up = (di * hu2 * den2) / sta2;
          if (down < 0) down = 0;
          if (up < 0) up = 0;
          if (di + down > 1) down = 1 - di > 0 ? 1 - di : 0;
          if (gi + up > 1) up = 1 - gi > 0 ? 1 - gi : 0;
          d2[i] = di + down - up;
          g2[i] = gi + up - down;
          if (w2 > 0) {
            let amt = d2[i] * w2 * hg2;
            const room = FIXED_MAX - ft2[i];
            if (amt > room) amt = room > 0 ? room : 0;
            ft2[i] += amt;
            d2[i] -= amt;
          }
        }
      }
    }

    // ============================================================
    // EVAPORATION — water slowly leaves the paper
    // When a cell goes dry, any suspended pigment locks in as deposited.
    // ============================================================
    // v0.19 — tunable evaporation rate. Each sim step multiplies wet[i] by
    // evaporationRate. The default 0.9988 is the original Curtis-style
    // value (water half-life ~578 sim steps ≈ ~9.5 seconds at 60fps).
    // The Evaporation slider scales this toward 1.0 (slower) or away from
    // it (faster). Faster evaporation cuts the active rect sooner, which
    // reclaims sim cost — useful for heavy animations/visualizations at
    // the cost of less wet-on-wet bleed and softer edges.
    //
    // Slider value `mult` (1×..50×) maps to: rate = pow(0.9988, mult).
    // At mult=1 we get the original 0.9988; at mult=10 we get ~0.988
    // (half-life ~58 steps); at mult=50 we get ~0.94 (half-life ~11 steps).

    function evaporate() {
      // v0.19 — mask-rect optimization. Branch ONCE on whether any mask
      // exists at all, then either run a fast path with no mask logic, or
      // a path that checks each cell against the (typically tiny) mask
      // rect. The old code did `maskActive && mask[i] > MASK_THRESHOLD`
      // on every one of N cells (whole grid, not active rect), even when
      // a mask only covered a small region.
      //
      // v1.13 — settled-cell skip. evaporate deliberately runs the whole
      // grid (global drying must continue with an empty active rect), but
      // the dry-settle branch was rewriting ~10 values per cell for cells
      // that settled long ago: wet 0 stays 0, there is no suspended
      // pigment to fold into d, velocity was zeroed when the cell dried,
      // and (when fading) the spring velocity was reset at settle time.
      // Those cells are an exact no-op — skip them instead of re-writing.
      const fadeSpring0 = fadeEnabled && dVel !== null;
      // v2.6 — generic CH branch (frozen 3-channel twin below). Same
      // settled-cell skip, same dry fold, loops instead of unrolls.
      if (CH !== 3 || _forceGeneric) {
        const glazeG = _glaze;
        for (let y = 0; y < GH; y++) {
          const rowMaybeMasked =
            maskActive && y >= maskRectMinY && y <= maskRectMaxY;
          const yo = y * GW;
          for (let x = 0; x < GW; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            if (wet[i] === 0 && u[i] === 0 && v[i] === 0) {
              let rest = true;
              for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
                if (g[k][i] !== 0) { rest = false; break; }
              }
              if (rest && fadeSpring0) {
                for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
                  if (dVel[k][i] !== 0) { rest = false; break; }
                }
              }
              if (rest && glazeG) {
                for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
                  if (d[k][i] !== 0) { rest = false; break; }
                }
              }
              if (rest) continue;
            }
            let w = wet[i] * evaporationRate;
            if (w < 0.025) {
              if (glazeG) settleGlazeCell(i);
              else
                for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
                  let nd = d[k][i] + g[k][i];
                  if (nd > MAX_PIGMENT) nd = MAX_PIGMENT;
                  d[k][i] = nd;
                  g[k][i] = 0;
                }
              if (fadeSpring0) {
                for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) dVel[k][i] = 0;
              }
              w = 0;
              u[i] = 0;
              v[i] = 0;
            }
            wet[i] = w;
          }
        }
        return;
      }
      const sg0 = g[0], sg1 = g[1], sg2 = g[2];
      const fadeSpring = fadeSpring0;
      // v2.4 — glaze: the settled-cell skip must also see d (a glaze cell
      // only rests once its fresh deposit has moved into the dried bands —
      // blot(…,1), a full drain, or an uploaded state can leave wet = 0
      // with d > 0), and the dry branch settles into the bands.
      const glaze = _glaze;
      const sd0 = d[0], sd1 = d[1], sd2 = d[2];
      const dv0 = fadeSpring ? dVel[0] : null,
        dv1 = fadeSpring ? dVel[1] : null,
        dv2 = fadeSpring ? dVel[2] : null;
      if (!maskActive) {
        for (let i = 0; i < N; i++) {
          if (
            wet[i] === 0 &&
            sg0[i] === 0 && sg1[i] === 0 && sg2[i] === 0 &&
            u[i] === 0 && v[i] === 0 &&
            (!fadeSpring || (dv0[i] === 0 && dv1[i] === 0 && dv2[i] === 0)) &&
            (!glaze || (sd0[i] === 0 && sd1[i] === 0 && sd2[i] === 0))
          )
            continue;
          let w = wet[i] * evaporationRate;
          if (w < 0.025) {
            if (glaze) settleGlazeCell(i);
            else
            for (let k = 0; k < 3; k++) {
              let nd = d[k][i] + g[k][i];
              if (nd > MAX_PIGMENT) nd = MAX_PIGMENT;
              d[k][i] = nd;
              g[k][i] = 0;
            }
            // v0.50 — Fresh paint just settled to the deposited layer.
            // Reset the spring's velocity for this cell so the fade
            // starts from rest, not mid-trajectory from any previous
            // fading state. Cheap branch — only checks the toggle.
            if (fadeEnabled && dVel !== null) {
              dVel[0][i] = 0;
              dVel[1][i] = 0;
              dVel[2][i] = 0;
            }
            w = 0;
            u[i] = 0;
            v[i] = 0;
          }
          wet[i] = w;
        }
      } else {
        // Mask exists. Two-region pass: cells inside the mask rect get the
        // per-cell check; cells outside skip directly to the fast path.
        // This is the v0.19 win — mask checks are restricted to a small
        // sub-area instead of running across the whole grid.
        for (let y = 0; y < GH; y++) {
          const rowMaybeMasked = y >= maskRectMinY && y <= maskRectMaxY;
          const yo = y * GW;
          for (let x = 0; x < GW; x++) {
            const i = yo + x;
            if (
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            )
              continue;
            // v1.13 — settled-cell skip; see the twin fast-path block above.
            if (
              wet[i] === 0 &&
              sg0[i] === 0 && sg1[i] === 0 && sg2[i] === 0 &&
              u[i] === 0 && v[i] === 0 &&
              (!fadeSpring || (dv0[i] === 0 && dv1[i] === 0 && dv2[i] === 0)) &&
              (!glaze || (sd0[i] === 0 && sd1[i] === 0 && sd2[i] === 0))
            )
              continue;
            let w = wet[i] * evaporationRate;
            if (w < 0.025) {
              if (glaze) settleGlazeCell(i);
              else
              for (let k = 0; k < 3; k++) {
                let nd = d[k][i] + g[k][i];
                if (nd > MAX_PIGMENT) nd = MAX_PIGMENT;
                d[k][i] = nd;
                g[k][i] = 0;
              }
              // v0.50 — Fresh paint settled into d[]; reset spring velocity
              // so fade starts from rest. See twin block above.
              if (fadeEnabled && dVel !== null) {
                dVel[0][i] = 0;
                dVel[1][i] = 0;
                dVel[2][i] = 0;
              }
              w = 0;
              u[i] = 0;
              v[i] = 0;
            }
            wet[i] = w;
          }
        }
      }
    }

    // ============================================================
    // SIM STEP
    // Two toggles (see UI wiring below) gate the relevant sub-steps:
    //   edgeDarkeningEnabled — when off, the §4.3.3 outward-flow pressure
    //     reduction is skipped entirely. Useful for isolating which marks
    //     come from edge darkening vs. natural diffusion/advection.
    //   dryingPaused         — when on, evaporation is skipped, so the
    //     canvas holds its current wetness indefinitely (whatever that
    //     happens to be — fully wet, partially dry, or anywhere between).
    // ============================================================

    // ============================================================
    // WET DIFFUSION (added v0.8) — water spreads to adjacent cells
    // over time, modeling capillary action through paper fibers.
    // ============================================================
    // Without this, paintAt's wet bump stays confined to the brush
    // footprint, so on dry paper each brush stamp creates an island
    // of wet trapped inside dry surroundings. Pigment can move within
    // the island but can't cross the wet→dry boundary, so brush stamps
    // show as hard-edged stamps. With wet diffusion, the wet itself
    // expands outward, creating a soft halo ahead of the pigment so
    // dry-paper strokes get the same soft falloff as wet-on-wet strokes.
    //
    // Standard Laplacian diffusion: each cell exchanges with its 4
    // neighbors based on the local gradient. Conserves total wet
    // (in the interior); boundary cells are skipped. Coefficient 0.10
    // is tuned so that a 0.45-wet brush center transfers 0.045 to each
    // neighbor per step, just clearing the wet >= 0.04 threshold so
    // the rest of the sim picks up those cells as active. Stability
    // bound for an explicit 4-neighbor scheme is 0.25; we're well under.
    // SCALE-derived: same scaling as PIGMENT_DIFFUSION. At SCALE_REF (s=1)
    // gives 0.10, the v0.8 baseline tuned so a 0.45 wet brush stamp
    // transfers ~0.045 to neighbors per step — just clearing the wet >= 0.04
    // threshold needed for the rest of the sim to flow pigment into them.

    function diffuseWet() {
      if (activeRectIsEmpty()) return;
      wet_tmp.set(wet);
      const k = WET_DIFFUSION;
      const y0 = Math.max(1, activeMinY);
      const y1 = Math.min(GH - 2, activeMaxY);
      const x0 = Math.max(1, activeMinX);
      const x1 = Math.min(GW - 2, activeMaxX);
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          // Masked cells are frozen — wet can't diffuse into or out of them.
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          // Skip cells with no wet anywhere in the 5-cell stencil — the
          // Laplacian is zero, no change would result. This is the common
          // case in unpainted areas.
          const c = wet_tmp[i];
          const wa = wet_tmp[i - 1],
            wb = wet_tmp[i + 1];
          const wc = wet_tmp[i - GW],
            wd = wet_tmp[i + GW];
          if (c < 1e-6 && wa < 1e-6 && wb < 1e-6 && wc < 1e-6 && wd < 1e-6)
            continue;
          if (_beading > 0) {
            // Pairwise flux with the beading pin (see the BEADING block).
            // The factor is symmetric in (c, neighbour), so each pair
            // sees one flux from both sides and the pass conserves.
            wet[i] =
              c +
              k *
                (_beadPair(c, wa) * (wa - c) +
                  _beadPair(c, wb) * (wb - c) +
                  _beadPair(c, wc) * (wc - c) +
                  _beadPair(c, wd) * (wd - c));
          } else {
            wet[i] = c + k * (wa + wb + wc + wd - 4 * c);
          }
        }
      }
    }

    // The beading pin for one diffusion pair — 1 means normal capillary
    // spread, down to (1 − beading·BEAD_PIN) for a standing-water cell
    // against near-dry paper. Symmetric in its arguments by construction
    // (hi/lo), which is what keeps diffuseWet mass-conserving.
    function _beadPair(a, b) {
      const hi = a > b ? a : b;
      if (hi <= BEAD_FRINGE) return 1;
      const lo = a > b ? b : a;
      if (lo >= BEAD_FRINGE) return 1;
      let s1 = (hi - BEAD_FRINGE) / BEAD_RAMP;
      if (s1 > 1) s1 = 1;
      const s2 = (BEAD_FRINGE - lo) / BEAD_FRINGE;
      return 1 - _beading * BEAD_PIN * s1 * s2;
    }

    // The active half of droplet beading (see the BEADING block): once
    // per step every contact-line cell hands part of its water above the
    // retreat trail to its wettest 8-neighbour — the droplet gathers
    // itself into a dome. Donor decisions read a snapshot (wet_tmp is
    // free scratch here: diffuseWet and movePigment are done with it, as
    // runWater's own snapshot already relies on), writes go to the live
    // field with the receiver capped at RUN_WET_MAX, so the pass is
    // mass-conserving and order-independent in its choices. Masked cells
    // neither donate nor receive. Pigment rides the moved water at
    // BEAD_CARRY of the donor's concentration, capped at MAX_PIGMENT
    // (the rest waits, as in the runs).
    function beadWater() {
      if (activeRectIsEmpty()) return;
      const x0 = Math.max(1, activeMinX - 1), x1 = Math.min(GW - 2, activeMaxX + 1);
      const y0 = Math.max(1, activeMinY - 1), y1 = Math.min(GH - 2, activeMaxY + 1);
      for (let y = y0; y <= y1; y++) {
        const a = y * GW + Math.max(0, x0 - 1), b = y * GW + Math.min(GW - 1, x1 + 1) + 1;
        wet_tmp.set(wet.subarray(a, b), a);
      }
      const wt = wet_tmp;
      const rate = BEAD_TIGHTEN * _beading;
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked = maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          const w = wt[i];
          if (w <= BEAD_FRINGE) continue;
          if (rowMaybeMasked && x >= maskRectMinX && x <= maskRectMaxX && mask[i] > MASK_THRESHOLD) continue;
          // A contact-line cell: a drier-than-fringe 4-neighbour.
          if (!(wt[i - 1] < BEAD_FRINGE || wt[i + 1] < BEAD_FRINGE ||
                wt[i - GW] < BEAD_FRINGE || wt[i + GW] < BEAD_FRINGE)) continue;
          // Retreat along the wet GRADIENT (Sobel on the snapshot), split
          // between the two 8-neighbours bracketing it (_run8) — a single
          // wettest-neighbour receiver quantized the retreat to eight
          // directions and pigment collected in geometric spokes instead
          // of the bead's centre (user-reported; same artifact class the
          // runs fixed with this split).
          const gxd =
            2 * (wt[i + 1] - wt[i - 1]) +
            (wt[i - GW + 1] - wt[i - GW - 1]) +
            (wt[i + GW + 1] - wt[i + GW - 1]);
          const gyd =
            2 * (wt[i + GW] - wt[i - GW]) +
            (wt[i + GW - 1] - wt[i - GW - 1]) +
            (wt[i + GW + 1] - wt[i - GW + 1]);
          if (gxd * gxd + gyd * gyd < 1e-12) continue; // a flat peak IS the bead
          _run8(gxd, gyd);
          const amt0 = (w - BEAD_TRAIL) * rate;
          if (amt0 <= 0) continue;
          // Pigment LEADS the water (see the BEADING block): its
          // fraction comes from the INTENDED move, before the room cap,
          // so it keeps draining into a saturated body.
          let pigFrac = (amt0 / w) * _beadLead;
          if (pigFrac > BEAD_PIG_MAX) pigFrac = BEAD_PIG_MAX;
          for (let pick = 0; pick < 2; pick++) {
            const wgt = pick === 0 ? _r8wa : _r8wb;
            if (wgt <= 0) continue;
            const j = pick === 0 ? i + _r8ay * GW + _r8ax : i + _r8by * GW + _r8bx;
            if (wt[j] <= w) continue; // only retreat INTO the body
            if (maskActive && mask[j] > MASK_THRESHOLD) continue;
            let amt = amt0 * wgt;
            const room = RUN_WET_MAX - wet[j];
            if (amt > room) amt = room;
            if (amt > 0) {
              wet[i] -= amt;
              wet[j] += amt;
            }
            const rideFrac = pigFrac * wgt;
            for (let ci = 0, c = _chIdx[0]; ci < _chCount; c = _chIdx[++ci]) {
              let ride = g[c][i] * rideFrac;
              if (ride <= 0) continue;
              const roomP = MAX_PIGMENT - g[c][j];
              if (ride > roomP) ride = roomP;
              if (ride <= 0) continue;
              g[c][i] -= ride;
              g[c][j] += ride;
            }
          }
        }
      }

      // The pool diffusion (see the BEADING block): suspended pigment
      // equalizes between body cells (both above BEAD_FRINGE on the
      // snapshot — a symmetric pair condition, so the pass conserves),
      // softening the line where retreating fronts meet. g_tmp is free
      // scratch here for the same reason wet_tmp is.
      const kd = BEAD_PIG_DIFF * _beading;
      for (let y = y0; y <= y1; y++) {
        const a = y * GW + Math.max(0, x0 - 1), b = y * GW + Math.min(GW - 1, x1 + 1) + 1;
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
          g_tmp[k].set(g[k].subarray(a, b), a);
      }
      for (let y = y0; y <= y1; y++) {
        const yo = y * GW;
        const rowMaybeMasked = maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = x0; x <= x1; x++) {
          const i = yo + x;
          if (wt[i] <= BEAD_FRINGE) continue;
          if (rowMaybeMasked && x >= maskRectMinX && x <= maskRectMaxX && mask[i] > MASK_THRESHOLD) continue;
          const okA = wt[i - 1] > BEAD_FRINGE && !(maskActive && mask[i - 1] > MASK_THRESHOLD);
          const okB = wt[i + 1] > BEAD_FRINGE && !(maskActive && mask[i + 1] > MASK_THRESHOLD);
          const okC = wt[i - GW] > BEAD_FRINGE && !(maskActive && mask[i - GW] > MASK_THRESHOLD);
          const okD = wt[i + GW] > BEAD_FRINGE && !(maskActive && mask[i + GW] > MASK_THRESHOLD);
          if (!(okA || okB || okC || okD)) continue;
          for (let ci = 0, c = _chIdx[0]; ci < _chCount; c = _chIdx[++ci]) {
            const gc = g_tmp[c];
            const gi = gc[i];
            let dsum = 0;
            if (okA) dsum += gc[i - 1] - gi;
            if (okB) dsum += gc[i + 1] - gi;
            if (okC) dsum += gc[i - GW] - gi;
            if (okD) dsum += gc[i + GW] - gi;
            if (dsum !== 0) g[c][i] = gc[i] + kd * dsum;
          }
        }
      }
    }

    // Runs happen in seconds, drying in minutes: one explicit pass moves
    // water at most a cell per step, so the pass substeps (RUN_SUBSTEPS)
    // to keep a drip ahead of evaporation.
    function runWater() {
      _runMoved = 0;
      if (!_runs || activeRectIsEmpty()) return;
      if (!(_edgeMode === "gravity" || _edgeMode === "closed-gravity")) return;
      if (!(_gravityStrength > 0)) return;
      // The water load (free water pressing on each cell from uphill) is
      // computed once per call, from the water as it stands, and read by
      // every pass's edge rules.
      {
        const radial = _gravityDir === "radial" || _gravityDir === "radial-in";
        const bm = Math.sqrt(_gravityBiasX * _gravityBiasX + _gravityBiasY * _gravityBiasY);
        if (!radial && !(bm > 1e-12)) return;
        const sc = s_scale > 0 ? s_scale : 1;
        let R = Math.round(RUN_GATHER / sc);
        if (R < 2) R = 2;
        // covers every gather line of every pass: the rect ±1, plus a
        // margin for the rect growing by a cell per pass, plus 2R + 1
        const pad = 2 * R + 1 + RUN_SUBSTEPS_MAX + 1;
        _runComputeLoad(radial, _gravityDir === "radial-in" ? -1 : 1, (GW - 1) * 0.5, (GH - 1) * 0.5,
          radial ? 0 : _gravityBiasX / bm, radial ? 0 : _gravityBiasY / bm,
          Math.max(0, activeMinX - pad), Math.min(GW - 1, activeMaxX + pad),
          Math.max(0, activeMinY - pad), Math.min(GH - 1, activeMaxY + pad));
      }
      let moved = 0;
      let passes = 1 + Math.floor(_gravityStrength / RUN_SUBSTEP_PER);
      if (passes > RUN_SUBSTEPS_MAX) passes = RUN_SUBSTEPS_MAX;
      for (let k = 0; k < passes; k++) {
        _runWaterPass();
        moved += _runMoved;
      }
      _runMoved = moved;
    }
    // The stretch of pinned edge through (x, y) along (tx, ty) — the edge's
    // direction, scaled so its larger component is 1 (a digital line at
    // any angle). Reads the pass snapshot: the water
    // load (_runLoad: a cell's free water plus all the free water uphill
    // of it that presses on it) at offsets −2R..2R into _rgFree (index
    // k + 2R), stopping at dry, masked or off-window cells, which also end
    // the stretch (_rgLo.._rgHi, the contiguous wet offsets within ±R).
    // Then the gathered volume _rgS[k + R] = Σ load over offsets
    // k−R..k+R, for k in −R..R.
    let _rgX0 = 0, _rgX1 = 0, _rgY0 = 0, _rgY1 = 0, _rgLo = 0, _rgHi = 0;
    let _ldX0 = 0, _ldX1 = -1, _ldY0 = 0, _ldY1 = -1; // where _runLoad is valid
    let _rgFree = new Float64Array(0), _rgS = new Float64Array(0);
    let _rgOX = new Int32Array(0), _rgOY = new Int32Array(0);
    // Integer offsets of the line (tx, ty) for k = 0..2R into _rgOX/_rgOY.
    function _runLineOffsets(tx, ty, R) {
      const n = 2 * R + 1;
      if (_rgOX.length !== n) { _rgOX = new Int32Array(n); _rgOY = new Int32Array(n); }
      for (let k = 0; k < n; k++) { _rgOX[k] = Math.round(k * tx); _rgOY[k] = Math.round(k * ty); }
    }
    // How many contiguous cells holding more than thr the line through
    // (x, y) has within ±m steps. thr is half the cell's own water (at
    // least the film): a bead in a drip's channel is narrow even with damp
    // fringe beside it, while a pool's edge is wide.
    function _runExtent(x, y, m, thr) {
      const wt = wet_tmp, OX = _rgOX, OY = _rgOY;
      let ext = 1;
      for (let side = -1; side <= 1; side += 2) {
        for (let k = 1; k <= m; k++) {
          const cx = x + side * OX[k], cy = y + side * OY[k];
          if (cx < _rgX0 || cx > _rgX1 || cy < _rgY0 || cy > _rgY1) break;
          const i = cy * GW + cx;
          if (wt[i] <= thr) break;
          if (maskActive && mask[i] > MASK_THRESHOLD) break;
          ext++;
        }
      }
      return ext;
    }
    // _runExtent along (tx, ty) without the cached offsets (m is small).
    function _runExtentDir(x, y, tx, ty, m, thr) {
      const wt = wet_tmp;
      let ext = 1;
      for (let side = -1; side <= 1; side += 2) {
        for (let k = 1; k <= m; k++) {
          const cx = x + Math.round(side * k * tx), cy = y + Math.round(side * k * ty);
          if (cx < _rgX0 || cx > _rgX1 || cy < _rgY0 || cy > _rgY1) break;
          const i = cy * GW + cx;
          if (wt[i] <= thr) break;
          if (maskActive && mask[i] > MASK_THRESHOLD) break;
          ext++;
        }
      }
      return ext;
    }
    function _runStretch(x, y, R) {
      if (_rgFree.length !== 4 * R + 1) {
        _rgFree = new Float64Array(4 * R + 1);
        _rgS = new Float64Array(2 * R + 1);
      }
      const fr = _rgFree, wt = wet_tmp, L = _runLoad, R2 = 2 * R, OX = _rgOX, OY = _rgOY;
      fr.fill(0);
      _rgLo = 0; _rgHi = 0;
      for (let side = -1; side <= 1; side += 2) {
        for (let k = side < 0 ? 0 : 1; k <= R2; k++) {
          const cx = x + side * OX[k], cy = y + side * OY[k];
          if (cx < _rgX0 || cx > _rgX1 || cy < _rgY0 || cy > _rgY1) break;
          const i = cy * GW + cx;
          if (wt[i] <= RUN_FILM) break;
          if (maskActive && mask[i] > MASK_THRESHOLD) break;
          if (cx >= _ldX0 && cx <= _ldX1 && cy >= _ldY0 && cy <= _ldY1) fr[R2 + side * k] = L[i];
          if (k <= R) { if (side < 0) _rgLo = -k; else _rgHi = k; }
        }
      }
      const S = _rgS;
      let sum = 0;
      for (let m = 0; m <= R2; m++) sum += fr[m]; // window around k = −R
      S[0] = sum;
      for (let k = 1; k <= R2; k++) { sum += fr[k + R2] - fr[k - 1]; S[k] = sum; }
    }

    // Runs flow to the two of the EIGHT neighbours either side of the
    // gravity direction (A = the nearer-clockwise of the pair), weighted so
    // the mean step points exactly along it. With only the four edge
    // neighbours, a front at 30° could only advance in two-across-one-down
    // stairs, and a ring's rim faceted into an octagon.
    const _D8X = [1, 1, 0, -1, -1, -1, 0, 1], _D8Y = [0, 1, 1, 1, 0, -1, -1, -1];
    let _r8ax = 1, _r8ay = 0, _r8bx = 1, _r8by = 0, _r8wa = 1, _r8wb = 0, _r8k = 0;
    function _run8(dx, dy) {
      // octant k: the direction lies in [k·45°, (k+1)·45°), y down
      const adx = dx < 0 ? -dx : dx, ady = dy < 0 ? -dy : dy;
      let k;
      if (dy >= 0) {
        if (dx > 0) k = dy < dx ? 0 : 1;
        else k = dy > adx ? 2 : 3;
      } else {
        if (dx < 0) k = ady < adx ? 4 : 5;
        else k = ady > dx ? 6 : 7;
      }
      const k2 = (k + 1) & 7;
      const ax = _D8X[k], ay = _D8Y[k], bx = _D8X[k2], by = _D8Y[k2];
      // wa·A + wb·B parallel to (dx, dy), wa + wb = 1
      const ca = ax * dy - ay * dx, cb = bx * dy - by * dx;
      let wb = ca === cb ? 0 : ca / (ca - cb);
      if (!(wb > 1e-9)) wb = 0; else if (wb > 1 - 1e-9) wb = 1;
      _r8ax = ax; _r8ay = ay; _r8bx = bx; _r8by = by;
      _r8wa = 1 - wb; _r8wb = wb; _r8k = k;
    }

    // A drip's head picks between its two downhill cells so the drip stays
    // a straight line along gravity: walk RUN_LOOKBACK cells back up the
    // wet trail (the wetter upstream cell each time) to an anchor, then
    // take the candidate nearer the line through the anchor along
    // (dx, dy) — a digital line drawn incrementally, correcting any drift,
    // with no stored state. Ties (and a head with no trail yet) fall back
    // to the per-cell hash. Returns true for receiver A.
    function _runHeadPick(x, y, dx, dy) {
      let ox = x, oy = y;
      for (let k = 0; k < RUN_LOOKBACK; k++) {
        const pax = ox - _r8ax, pay = oy - _r8ay, pbx = ox - _r8bx, pby = oy - _r8by;
        const inA = _r8wa > 0 && pax >= _rgX0 && pax <= _rgX1 && pay >= _rgY0 && pay <= _rgY1;
        const inB = _r8wb > 0 && pbx >= _rgX0 && pbx <= _rgX1 && pby >= _rgY0 && pby <= _rgY1;
        const wA = inA ? wet_tmp[pay * GW + pax] : 0, wB = inB ? wet_tmp[pby * GW + pbx] : 0;
        if (wA <= RUN_FILM && wB <= RUN_FILM) break;
        if (wA >= wB) { ox = pax; oy = pay; } else { ox = pbx; oy = pby; }
      }
      if (ox === x && oy === y) return _runHash(x, y) < _r8wa;
      // signed distance of each candidate from the anchor's line
      const ea = (x + _r8ax - ox) * dy - (y + _r8ay - oy) * dx;
      const eb = (x + _r8bx - ox) * dy - (y + _r8by - oy) * dx;
      const da = ea < 0 ? -ea : ea, db = eb < 0 ? -eb : eb;
      if (da < db - 1e-9) return true;
      if (db < da - 1e-9) return false;
      return _runHash(x, y) < _r8wa;
    }

    // A fixed uniform [0, 1) per cell (the path a head takes through it).
    function _runHash(x, y) {
      let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1)) >>> 0;
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
      h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
      return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
    }

    // Move amt of cell i's water (and RUN_CARRY of its concentration of
    // suspended pigment, as far as the receiver has room) into cell j.
    function _runMove(i, j, amt, w) {
      const cf = (amt / w) * RUN_CARRY;
      wet[i] -= amt; wet[j] += amt;
      for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
        const gk = g[k];
        let p = g_tmp[k][i] * cf;
        const r = MAX_PIGMENT - gk[j];
        if (p > r) p = r > 0 ? r : 0;
        gk[i] -= p; gk[j] += p;
      }
    }

    // The water load on every cell of the snapshot window: its own free
    // water plus the load of its uphill neighbour(s) (donor-weighted), so
    // a cell at a pinned edge carries the whole contiguous column of free
    // water behind it. Computed upstream-first: with gravity for compass
    // directions, by distance from the centre for radial.
    let _runLoad = null;
    let _radOrder = null, _radKey = "";
    function _runComputeLoad(radial, rSign, rcx, rcy, dx0, dy0, X0, X1, Y0, Y1) {
      if (!_runLoad || _runLoad.length !== N) _runLoad = new Float32Array(N);
      const L = _runLoad;
      _ldX0 = X0; _ldX1 = X1; _ldY0 = Y0; _ldY1 = Y1;
      for (let y = Y0; y <= Y1; y++) L.fill(0, y * GW + X0, y * GW + X1 + 1);
      if (!radial) {
        _run8(dx0, dy0);
        const ax8 = _r8ax, ay8 = _r8ay, bx8 = _r8bx, by8 = _r8by, wa8 = _r8wa, wb8 = _r8wb;
        // upstream-first: rows against the flow's y, columns against its x
        const fy = dy0 > 1e-9 ? 1 : dy0 < -1e-9 ? -1 : 1, fx = dx0 > 1e-9 ? 1 : dx0 < -1e-9 ? -1 : 1;
        const yA = fy > 0 ? Y0 : Y1, yB = fy > 0 ? Y1 + 1 : Y0 - 1;
        const xA = fx > 0 ? X0 : X1, xB = fx > 0 ? X1 + 1 : X0 - 1;
        for (let y = yA; y !== yB; y += fy) {
          const yo = y * GW;
          for (let x = xA; x !== xB; x += fx) {
            const i = yo + x;
            const w = wet[i];
            if (w <= RUN_FILM) continue;
            if (maskActive && mask[i] > MASK_THRESHOLD) continue;
            let f = w - RUN_HOLD - (paperH[i] - 0.5) * RUN_PAPER_K;
            if (f < 0) f = 0;
            if (wa8 > 0) {
              const ux = x - ax8, uy = y - ay8;
              if (ux >= X0 && ux <= X1 && uy >= Y0 && uy <= Y1) f += wa8 * L[uy * GW + ux];
            }
            if (wb8 > 0) {
              const ux = x - bx8, uy = y - by8;
              if (ux >= X0 && ux <= X1 && uy >= Y0 && uy <= Y1) f += wb8 * L[uy * GW + ux];
            }
            L[i] = f;
          }
        }
        return;
      }
      // radial: cells sorted by distance from the centre (cached per grid);
      // outward gravity loads from the centre out, inward from the rim in
      const key = GW + "x" + GH;
      if (_radKey !== key) {
        const n = GW * GH, d2 = new Float64Array(n), idx = new Array(n);
        for (let i = 0; i < n; i++) {
          const ex = (i % GW) - rcx, ey = ((i / GW) | 0) - rcy;
          d2[i] = ex * ex + ey * ey; idx[i] = i;
        }
        idx.sort((a, b) => d2[a] - d2[b] || a - b);
        _radOrder = Int32Array.from(idx);
        _radKey = key;
      }
      const ord = _radOrder, n = ord.length;
      for (let t = 0; t < n; t++) {
        const i = ord[rSign > 0 ? t : n - 1 - t];
        const x = i % GW, y = (i / GW) | 0;
        if (x < X0 || x > X1 || y < Y0 || y > Y1) continue;
        const w = wet[i];
        if (w <= RUN_FILM) continue;
        if (maskActive && mask[i] > MASK_THRESHOLD) continue;
        let f = w - RUN_HOLD - (paperH[i] - 0.5) * RUN_PAPER_K;
        if (f < 0) f = 0;
        const rx = x - rcx, ry = y - rcy;
        const rm = Math.sqrt(rx * rx + ry * ry);
        if (rm >= 1) {
          _run8((rSign * rx) / rm, (rSign * ry) / rm);
          if (_r8wa > 0) {
            const ux = x - _r8ax, uy = y - _r8ay;
            if (ux >= X0 && ux <= X1 && uy >= Y0 && uy <= Y1) f += _r8wa * L[uy * GW + ux];
          }
          if (_r8wb > 0) {
            const ux = x - _r8bx, uy = y - _r8by;
            if (ux >= X0 && ux <= X1 && uy >= Y0 && uy <= Y1) f += _r8wb * L[uy * GW + ux];
          }
        }
        L[i] = f;
      }
    }

    function _runWaterPass() {
      _runMoved = 0;
      if (!_runs || activeRectIsEmpty()) return;
      if (!(_edgeMode === "gravity" || _edgeMode === "closed-gravity")) return;
      if (!(_gravityStrength > 0)) return;
      const radial = _gravityDir === "radial" || _gravityDir === "radial-in";
      const rSign = _gravityDir === "radial-in" ? -1 : 1;
      const rcx = (GW - 1) * 0.5, rcy = (GH - 1) * 0.5;
      // compass / vector gravity: one direction for the whole sheet
      let dx = 0, dy = 0;
      if (!radial) {
        const bm = Math.sqrt(_gravityBiasX * _gravityBiasX + _gravityBiasY * _gravityBiasY);
        if (!(bm > 1e-12)) return;
        dx = _gravityBiasX / bm; dy = _gravityBiasY / bm;
      }
      let speed = RUN_SPEED_BASE + _gravityStrength * RUN_SPEED_GAIN;
      if (speed > RUN_SPEED_MAX) speed = RUN_SPEED_MAX;
      // runFront: the dry-paper tip slows toward RUN_FRONT_TIP — below the
      // channel's RUN_STREAM feed — so water mounds into a bulb at the head
      const tipSpeed = RUN_BEAD_SPEED - _runFront * (RUN_BEAD_SPEED - RUN_FRONT_TIP);
      const sc = s_scale > 0 ? s_scale : 1;
      let R = Math.round(RUN_GATHER / sc);
      if (R < 2) R = 2;
      let tipW = Math.round(RUN_TIP_W / sc);
      if (tipW < 1) tipW = 1;

      // Scan window: the active rect padded by one (receivers). The
      // snapshot also covers the gather lines (±R + 1 along the edge).
      const wx0 = Math.max(0, activeMinX - 1), wx1 = Math.min(GW - 1, activeMaxX + 1);
      const wy0 = Math.max(0, activeMinY - 1), wy1 = Math.min(GH - 1, activeMaxY + 1);
      _rgX0 = Math.max(0, wx0 - R - 1); _rgX1 = Math.min(GW - 1, wx1 + R + 1);
      _rgY0 = Math.max(0, wy0 - R - 1); _rgY1 = Math.min(GH - 1, wy1 + R + 1);
      // Snapshot water + suspended pigment (wet_tmp / g_tmp are free
      // scratch here: diffuseWet and movePigment are done with them).
      for (let y = _rgY0; y <= _rgY1; y++) {
        const a = y * GW + _rgX0, b = y * GW + _rgX1 + 1;
        wet_tmp.set(wet.subarray(a, b), a);
        for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci])
          g_tmp[k].set(g[k].subarray(a, b), a);
      }
      const wt = wet_tmp;
      if (!radial) {
        let tx = -dy, ty = dx;
        const tm = Math.abs(tx) > Math.abs(ty) ? Math.abs(tx) : Math.abs(ty);
        _runLineOffsets(tx / tm, ty / tm, R);
        _run8(dx, dy);
      }

      // Scan WITH gravity (compass) so each cell's uphill neighbours are
      // decided first; radial scans in raster order.
      const fy = radial ? 1 : dy >= 0 ? 1 : -1, fx = radial ? 1 : dx >= 0 ? 1 : -1;
      const yA = fy > 0 ? wy0 : wy1, yB = fy > 0 ? wy1 + 1 : wy0 - 1;
      const xA = fx > 0 ? wx0 : wx1, xB = fx > 0 ? wx1 + 1 : wx0 - 1;
      let rMinX = GW, rMaxX = -1, rMinY = GH, rMaxY = -1;
      let moved = 0;
      for (let y = yA; y !== yB; y += fy) {
        const yo = y * GW;
        const rowMaybeMasked = maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = xA; x !== xB; x += fx) {
          const i = yo + x;
          if (
            rowMaybeMasked && x >= maskRectMinX && x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          )
            continue;
          if (x < 1 || x > GW - 2 || y < 1 || y > GH - 2) continue;
          const w = wt[i];
          if (w <= RUN_FILM) continue;
          const hold = RUN_HOLD + (paperH[i] - 0.5) * RUN_PAPER_K;
          if (w <= hold) continue;
          if (radial) {
            const rx = x - rcx, ry = y - rcy;
            const rm = Math.sqrt(rx * rx + ry * ry);
            if (rm < 1) continue; // no pull at the centre
            dx = (rSign * rx) / rm; dy = (rSign * ry) / rm;
          }
          // donor-cell split between the two downhill neighbours of eight
          if (radial) _run8(dx, dy);
          const ax8 = _r8ax, ay8 = _r8ay, bx8 = _r8bx, by8 = _r8by, wa8 = _r8wa, wb8 = _r8wb, k8 = _r8k;
          let free = (w - hold) * speed;
          let one = false; // a head or a released bead: one receiver

          // Is this a pinned front? The downhill receivers hold clearly
          // less water. A receiver in the outermost ring is the sheet's
          // edge: the flow below pools or drains there, so no front.
          let wd = 0, wall = false;
          for (let q = 0; q < 2; q++) {
            const share = q === 0 ? wa8 : wb8;
            if (share === 0) continue;
            const nx = x + (q === 0 ? ax8 : bx8), ny = y + (q === 0 ? ay8 : by8);
            if (nx < 1 || nx > GW - 2 || ny < 1 || ny > GH - 2) wall = true;
            else wd += share * wt[ny * GW + nx];
          }
          const pin = RUN_PIN * w > RUN_BODY ? RUN_PIN * w : RUN_BODY;
          if (!wall && wd < pin) {
            // the line along the edge: across the gravity direction,
            // scaled so its larger component is 1 (a digital line)
            let tx = -dy, ty = dx;
            const tm = Math.abs(tx) > Math.abs(ty) ? Math.abs(tx) : Math.abs(ty);
            tx /= tm; ty /= tm;
            if (radial) _runLineOffsets(tx, ty, R);
            // a drip's head: few cells wide even counting damp paper; or a
            // bead INSIDE a drip's channel: narrow counting only cells with
            // more than half its water, and the cell uphill narrow too (an
            // edge cell has the wide pool uphill instead)
            let narrow = _runExtent(x, y, tipW, RUN_FILM) <= tipW;
            if (!narrow && _runExtent(x, y, tipW, 0.5 * w > RUN_FILM ? 0.5 * w : RUN_FILM) <= tipW) {
              const ux = x - (wa8 >= wb8 ? ax8 : bx8), uy = y - (wa8 >= wb8 ? ay8 : by8);
              if (ux >= _rgX0 && ux <= _rgX1 && uy >= _rgY0 && uy <= _rgY1) {
                const wu = wt[uy * GW + ux];
                narrow = wu > RUN_FILM && _runExtentDir(ux, uy, tx, ty, tipW, 0.5 * wu > RUN_FILM ? 0.5 * wu : RUN_FILM) <= tipW;
              }
            }
            if (narrow) {
              // only a few cells wide along the edge: a drip's head (or a
              // lone bead) — it keeps running while it has a little to
              // spare. With runFront on, a head facing DRY paper pins
              // until it holds RUN_FRONT_GATE·x of free water (the 'Round
              // fronts' note): the contact line waits while the stream
              // fills a bulb behind it, then advances as a bead.
              if (w - hold < RUN_BEAD_TIP + (wd <= RUN_FILM ? _runFront * RUN_FRONT_GATE : 0)) continue;
              // the tip (dry paper below) runs on fast; a bead INSIDE the
              // channel (wet, if drier, below) passes on half its water a
              // pass — moving nearly all of it one cell a pass shifted a
              // bead / gap / bead pattern down the drip intact, and its
              // pigment read as light lines across the run until it spread
              free = (w - hold) * (wd <= RUN_FILM ? tipSpeed : RUN_STREAM);
              one = true;
            } else if (w <= RUN_BODY) {
              continue; // a thin edge just holds
            } else {
              _runStretch(x, y, R);
              // standing water along an edge gathers toward the most water
              // within reach (the peak of the gathered volume over this
              // stretch); the peak breaks into a drip once its stretch
              // holds a bead's volume. A release lowers every window that
              // holds the peak alike, so the peak stays put and keeps
              // draining its stretch.
              const S = _rgS, c = R;
              let best = c;
              for (let k = _rgLo; k <= _rgHi; k++) {
                const v = S[c + k];
                if (k < 0 ? v > S[best] : k > 0 ? v >= S[best] && v > S[c] : false) best = c + k;
              }
              if (best === c) {
                if (S[c] * sc * sc < RUN_BEAD_VOL || w - hold < RUN_BEAD) continue;
                free = (w - hold) * tipSpeed; // released
                one = true;
              } else {
                // one step along the edge toward the peak, into standing
                // water only — never into the damp fringe beyond the edge,
                // which would walk the edge forward. Off-axis the exact
                // direction falls between two grid neighbours: the nearer
                // one, else the other.
                const ks = best > c ? 1 : -1;
                const vx = ks * tx, vy = ks * ty; // larger component is ±1
                const nx1 = Math.round(vx), ny1 = Math.round(vy);
                let nx2 = nx1, ny2 = ny1;
                if (Math.abs(vx) >= Math.abs(vy)) ny2 = ny1 !== 0 ? 0 : vy > 0 ? 1 : vy < 0 ? -1 : 0;
                else nx2 = nx1 !== 0 ? 0 : vx > 0 ? 1 : vx < 0 ? -1 : 0;
                let k = -1;
                for (let q = 0; q < 2 && k < 0; q++) {
                  const kx = x + (q ? nx2 : nx1), ky = y + (q ? ny2 : ny1);
                  if (q && kx === x + nx1 && ky === y + ny1) break;
                  if (kx < 1 || kx > GW - 2 || ky < 1 || ky > GH - 2) continue;
                  if (wt[ky * GW + kx] > RUN_BODY) k = ky * GW + kx;
                }
                if (k < 0) continue;
                if (maskActive && mask[k] > MASK_THRESHOLD) continue;
                let amt = (w - hold) * RUN_LATERAL;
                // room as of NOW (earlier donors this pass included)
                const room = RUN_WET_MAX - wet[k];
                if (amt > room) amt = room;
                if (!(amt > 0)) continue;
                _runMove(i, k, amt, w);
                moved += amt;
                continue;
              }
            }
          } else if (!wall) {
            // inside a drip's channel (only a few cells wide across the
            // flow) water streams on at RUN_STREAM a pass with no head
            // limit: pass-on-fast-into-drier / slow-into-wetter would
            // bunch it into beads a few rows apart, and their pigment read
            // as light lines across the run until it spread
            const thr = 0.5 * w > RUN_FILM ? 0.5 * w : RUN_FILM;
            let ext;
            if (radial) {
              let tx = -dy, ty = dx;
              const tm = Math.abs(tx) > Math.abs(ty) ? Math.abs(tx) : Math.abs(ty);
              ext = _runExtentDir(x, y, tx / tm, ty / tm, tipW, thr);
            } else ext = _runExtent(x, y, tipW, thr); // compass: cached offsets
            if (ext <= tipW) {
              free = (w - hold) * RUN_STREAM;
              one = true;
            }
          }
          // Split between the two downhill neighbours — or, for a head or
          // a bead, all into one; and flow with a wet and a dry receiver
          // takes the wet one.
          let wA = wa8, wB = wb8;
          if (wA > 0 && wB > 0) {
            if (one) {
              if (_runHeadPick(x, y, dx, dy)) { wA = 1; wB = 0; } else { wA = 0; wB = 1; }
            } else if (!wall) {
              const dryA = wt[(y + ay8) * GW + x + ax8] <= RUN_FILM, dryB = wt[(y + by8) * GW + x + bx8] <= RUN_FILM;
              if (dryA && !dryB) { wA = 0; wB = 1; } else if (dryB && !dryA) { wA = 1; wB = 0; }
            }
          }
          // Rounded front (runFront, the 'Round fronts' note): a head or a
          // released bead advancing onto DRY paper lands as a cap — the two
          // octants flanking the picked receiver each take RUN_FRONT_SIDE·x
          // of the push first, the receiver the rest below. Wet-into-wet
          // flow keeps the single path.
          if (one && _runFront > 0) {
            const rk = wA > 0 ? k8 : (k8 + 1) & 7;
            const nx0 = x + _D8X[rk], ny0 = y + _D8Y[rk];
            if (nx0 >= 1 && nx0 <= GW - 2 && ny0 >= 1 && ny0 <= GH - 2 &&
                wt[ny0 * GW + nx0] <= RUN_FILM) {
              const side = free * RUN_FRONT_SIDE * _runFront;
              for (let q = -1; q <= 1; q += 2) {
                const fk = (rk + q + 8) & 7;
                const cx2 = x + _D8X[fk], cy2 = y + _D8Y[fk];
                if (cx2 < 1 || cx2 > GW - 2 || cy2 < 1 || cy2 > GH - 2) continue;
                const fj = cy2 * GW + cx2;
                if (maskActive && mask[fj] > MASK_THRESHOLD) continue;
                if (wt[fj] > w) continue; // never into wetter water
                let amt = side;
                const room = RUN_WET_MAX - wet[fj];
                if (amt > room) amt = room;
                if (!(amt > 0)) continue;
                _runMove(i, fj, amt, w);
                moved += amt;
                free -= amt;
                if (cx2 < rMinX) rMinX = cx2;
                if (cx2 > rMaxX) rMaxX = cx2;
                if (cy2 < rMinY) rMinY = cy2;
                if (cy2 > rMaxY) rMaxY = cy2;
              }
            }
          }
          for (let q = 0; q < 2; q++) {
            const share = q === 0 ? wA : wB;
            if (share === 0) continue;
            let amt = free * share;
            const nx = x + (q === 0 ? ax8 : bx8);
            const ny = y + (q === 0 ? ay8 : by8);
            // The outermost ring is the sheet's edge for runs: wet
            // diffusion reads it but never updates it, so water parked
            // there would feed the interior forever and never dry.
            const offGrid = nx < 1 || nx > GW - 2 || ny < 1 || ny > GH - 2;
            if (offGrid) {
              const open = (nx < 1 && _edgeOpenLeft) || (nx > GW - 2 && _edgeOpenRight) ||
                (ny < 1 && _edgeOpenTop) || (ny > GH - 2 && _edgeOpenBottom);
              if (!open) continue; // closed: pools
              // open edge in the flow direction: the run drains off
              const cf = (amt / w) * RUN_CARRY;
              wet[i] -= amt;
              for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) g[k][i] -= g_tmp[k][i] * cf;
              moved += amt;
              continue;
            }
            const j = ny * GW + nx;
            if (maskActive && mask[j] > MASK_THRESHOLD) continue;
            // ordinary flow stops once the cell below is fuller than this
            // one by more than the head gravity sustains, so a pool on a
            // slope settles into a smooth ramp, not a saturated slug with
            // a hard top edge (heads and beads fall into drier cells)
            if (!one) {
              const cap = w - wt[j] + RUN_HEAD;
              if (amt > cap) amt = cap;
            }
            // room as of NOW, so several donors (uphill + sideways) can
            // never fill a cell past RUN_WET_MAX
            const room = RUN_WET_MAX - wet[j];
            if (amt > room) amt = room;
            if (!(amt > 0)) continue;
            // suspended pigment rides along (limited by the receiver's
            // room — the rest waits, never lost)
            _runMove(i, j, amt, w);
            moved += amt;
            if (nx < rMinX) rMinX = nx;
            if (nx > rMaxX) rMaxX = nx;
            if (ny < rMinY) rMinY = ny;
            if (ny > rMaxY) rMaxY = ny;
          }
        }
      }
      _runMoved = moved;
      // a run can outpace the rect's margin between shrink scans — grow it
      // over everything that just got wet
      if (rMaxX >= rMinX) {
        const cx = (rMinX + rMaxX) / 2, cy = (rMinY + rMaxY) / 2;
        const rad = Math.max(rMaxX - rMinX, rMaxY - rMinY) / 2 + 1;
        expandActiveRect(cx, cy, rad);
        markCanvasActive && markCanvasActive();
      }
    }

    function simStep() {
      // v0.10 — top-level early return when nothing is active. Each sub-step
      // already early-returns on empty rect, but the function-call overhead
      // for 5 dispatched calls × 2 simSteps × 60 fps adds up at idle. This
      // one check skips them all. evaporate is intentionally NOT gated:
      // global drying continues even with no active region so the "wet
      // canvas" surface dries down over time as expected.
      if (activeRectIsEmpty()) {
        if (!dryingPaused) evaporate();
        return;
      }
      diffuseWet();
      if (edgeDarkeningEnabled) applyEdgeDarkening();
      updateVelocity();
      movePigment();
      // v2.4 — runs: free water flows downhill (no-op unless runs + gravity)
      if (_runs) runWater();
      // v2.5 — droplet beading: the contact line pulls in (BEADING block)
      if (_beading > 0) beadWater();
      // v0.81 — open-boundary outflow drainage. No-op when all edges
      // closed. Runs after movePigment so the drained values include the
      // result of this frame's advection. adt matches movePigment's
      // baseAdt (DT * 0.7).
      drainBoundaries(DT * 0.7);
      if (_glaze) transferPigmentGlaze();
      else transferPigment();
      if (!dryingPaused) evaporate();
      // v1.13 — the shrink half of active-region tracking. The header
      // comment above the rect state always described this ("runs every
      // ACTIVE_SHRINK_INTERVAL frames in the main loop") but it was never
      // wired — the rect only ever grew, so after strokes near opposite
      // corners every rect-bounded pass ran effectively full-grid until
      // the canvas idled. Counted in sim steps here (the loop runs two
      // per frame) so headless drivers exercise it identically; tightens
      // to current suspended-pigment/pressure content, and empties after
      // a full dry-down (which also lets simStep take its early-return).
      if (++framesSinceShrink >= ACTIVE_SHRINK_INTERVAL * 2) {
        framesSinceShrink = 0;
        shrinkActiveRect();
      }
    }


  // ============================================================
  // BRUSH STAMP DEPOSIT (v1.20 — migration Phase 1)
  // Moved verbatim from the host's paintAt: the six deposit branches,
  // driven by a FULLY RESOLVED stamp. The host (or the worker protocol)
  // resolves everything UI-flavored before calling — pigment identity to
  // a channel or weights (rainbow included), load sliders to gains,
  // brush mode to a texture descriptor carrying the noise field — so
  // this function is pure field math and runs identically in-process or
  // in a worker.
  //
  //   stamp = {
  //     kind: 'pigment'|'rainbow'|'water'|'lift'|'paper'|'mask'|'liftoff',
  //     cx, cy, radius,            // grid units, already canvas-scaled
  //     strength,
  //     // pigment:  channel, depositMult, wetGain, presGain, texture|null
  //     // rainbow:  weights [w0,w1,w2], depositMult, wetGain, presGain
  //     // water:    wetGain, presGain, liftGain
  //     // paper:    wetGain
  //     // liftoff:  no extras — the brush-lift bead gather (LIFTB block);
  //     //           self-gated on sampled wetness, so a stray one no-ops
  //     // texture:  { field, baseThresh, bandHalf, anisoK, paperWeight,
  //     //             bristleK, motionX, motionY }
  //   }
  //
  // Callers own expandActiveRect + the wake hook (the host's paintAt
  // keeps doing both before delegating); mask stamps report the cells
  // that crossed the threshold via env.commitMaskStamp(minX, maxX,
  // minY, maxY) so mask-rect bookkeeping stays host-owned.
  // ============================================================
  function applyStamp(stamp) {
    const gx = stamp.cx,
      gy = stamp.cy,
      strength = stamp.strength;
    const r = stamp.radius;
    const r2 = r * r;
    const minX = Math.max(0, Math.floor(gx - r));
    const maxX = Math.min(GW - 1, Math.ceil(gx + r));
    const minY = Math.max(0, Math.floor(gy - r));
    const maxY = Math.min(GH - 1, Math.ceil(gy + r));

    if (stamp.kind === "mask") {
      let anyAboveThreshold = false;
      let rMinX = GW,
        rMaxX = -1,
        rMinY = GH,
        rMaxY = -1;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          const falloff = 1 - Math.sqrt(d2) / r;
          const m = mask[i] + falloff * strength;
          mask[i] = m > 1 ? 1 : m;
          if (mask[i] > MASK_THRESHOLD) {
            anyAboveThreshold = true;
            if (px < rMinX) rMinX = px;
            if (px > rMaxX) rMaxX = px;
            if (py < rMinY) rMinY = py;
            if (py > rMaxY) rMaxY = py;
          }
        }
      }
      if (anyAboveThreshold && env.commitMaskStamp) {
        env.commitMaskStamp(rMinX, rMaxX, rMinY, rMaxY);
        _refreshLive(); // the host just updated mask state — re-read it
      }
      return;
    }

    if (stamp.kind === "water") {
      const wetGain = stamp.wetGain;
      const presGain = stamp.presGain;
      // v2.5 — the lift scales with stamp strength (pressure), like the
      // pigment brush's scrub: a light pass or the held-cursor drip
      // (continuous flow, strength 0.12) loosens gently; pressing or
      // repeated deliberate passes strip. Also converges the CPU with the
      // GPU brush pass, which always scaled its lift by strength.
      const liftScale = strength > 1 ? 1 : strength > 0 ? strength : 0;
      const liftGain = stamp.liftGain * liftScale;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const falloff = 1 - Math.sqrt(d2) / r;
          const f2 = falloff * falloff;
          const ww = wet[i] + wetGain * falloff;
          wet[i] = ww > 1 ? 1 : ww;
          pressure[i] += presGain * f2;
          const liftFrac = liftGain * f2;
          if (liftFrac > 0) {
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              const dval = d[k][i];
              if (dval < 0.001) continue;
              const lift = dval * liftFrac;
              d[k][i] = dval - lift;
              const nv = g[k][i] + lift;
              g[k][i] = nv > MAX_PIGMENT ? MAX_PIGMENT : nv;
            }
            // v2.4 — glaze: the water brush also scrubs the dried bands,
            // and carries most of what it loosens away (scrubFixedCell).
            if (_glaze) scrubFixedCell(i, liftFrac);
          }
        }
      }
      return;
    }

    if (stamp.kind === "lift") {
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const falloff = 1 - Math.sqrt(d2) / r;
          const f2 = falloff * falloff;
          const subFrac = 0.22 * f2;
          if (subFrac <= 0) continue;
          const keep = 1 - subFrac;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            g[k][i] *= keep;
            d[k][i] *= keep;
          }
          if (_glaze) removeFixedCell(i, subFrac);
        }
      }
      return;
    }

    if (stamp.kind === "liftoff") {
      // Lift-off bead gather — see the LIFTB block for the physics.
      // Pass 1: the wet gate — mean wet over the unmasked footprint,
      // WEIGHTED by the stamp falloff: the bead is the water directly
      // under where the brush left, so the centre counts most and the
      // dry paper past a stroke's end (inside the circle but outside
      // the stroke) doesn't veto the gather.
      let wetSum = 0;
      let wetWeight = 0;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const wgt = 1 - Math.sqrt(d2) / r;
          wetSum += wet[i] * wgt;
          wetWeight += wgt;
        }
      }
      if (wetWeight <= 0) return;
      const meanWet = wetSum / wetWeight;
      if (meanWet < LIFTB_WET_MIN) return;
      let wetScale = (meanWet - LIFTB_WET_MIN) / (LIFTB_WET_FULL - LIFTB_WET_MIN);
      if (wetScale > 1) wetScale = 1;
      const k = strength * wetScale;
      if (k <= 0) return;

      // Pass 2: the pressure dimple (inverse of edge darkening's rim term).
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const falloff = 1 - Math.sqrt(d2) / r;
          pressure[i] -= LIFTB_PRES * k * falloff * falloff;
        }
      }

      // Pass 3: the mass-conserving wet mound. Deltas accumulate in
      // wet_tmp/g_tmp (free scratch outside simStep), then apply —
      // donations read the untouched fields, so order can't double-move,
      // and every receiver is strictly nearer the centre than its donor,
      // so it lies inside the same footprint box.
      const halfR = r / 2;
      for (let py = minY; py <= maxY; py++) {
        const row = py * GW;
        for (let px = minX; px <= maxX; px++) {
          const i = row + px;
          wet_tmp[i] = 0;
          for (let ci = 0, c = _chIdx[0]; ci < _chCount; c = _chIdx[++ci]) g_tmp[c][i] = 0;
        }
      }
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const dist = Math.sqrt(d2);
          if (dist <= halfR) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const w = wet[i];
          if (w < 1e-4) continue;
          // Split toward the EXACT centre direction between the two
          // bracketing 8-neighbours (_run8): one quantized receiver
          // collected pigment in geometric spokes.
          _run8(gx - px, gy - py);
          const amt0 = w * LIFTB_PULL * k * ((dist - halfR) / halfR);
          if (amt0 <= 0) continue;
          for (let pick = 0; pick < 2; pick++) {
            const wgt = pick === 0 ? _r8wa : _r8wb;
            if (wgt <= 0) continue;
            const nx = px + (pick === 0 ? _r8ax : _r8bx);
            const ny = py + (pick === 0 ? _r8ay : _r8by);
            if (nx < 0 || nx >= GW || ny < 0 || ny >= GH) continue;
            const j = ny * GW + nx;
            if (maskActive && mask[j] > MASK_THRESHOLD) continue;
            let amt = amt0 * wgt;
            const room = RUN_WET_MAX - (wet[j] + wet_tmp[j]);
            if (amt > room) amt = room;
            if (amt <= 0) continue;
            wet_tmp[i] -= amt;
            wet_tmp[j] += amt;
            const rideFrac = (amt / w) * LIFTB_CARRY;
            for (let ci = 0, c = _chIdx[0]; ci < _chCount; c = _chIdx[++ci]) {
              let ride = g[c][i] * rideFrac;
              if (ride <= 0) continue;
              const roomP = MAX_PIGMENT - (g[c][j] + g_tmp[c][j]);
              if (ride > roomP) ride = roomP;
              if (ride <= 0) continue;
              g_tmp[c][i] -= ride;
              g_tmp[c][j] += ride;
            }
          }
        }
      }
      for (let py = minY; py <= maxY; py++) {
        const row = py * GW;
        for (let px = minX; px <= maxX; px++) {
          const i = row + px;
          wet[i] += wet_tmp[i];
          for (let ci = 0, c = _chIdx[0]; ci < _chCount; c = _chIdx[++ci]) g[c][i] += g_tmp[c][i];
        }
      }

      // Pass 4: the well. Flood-fill the connected wet field from the
      // lift point (wetBinary = visited; free outside simStep) and give
      // every cell an inward velocity impulse — the universal pull. The
      // impulse tapers in over the stamp's half-radius so the centre
      // itself gets no kick, and VEL_CLAMP bounds whatever this adds.
      {
        wetBinary.fill(0);
        const cxi = Math.max(0, Math.min(GW - 1, Math.round(gx)));
        const cyi = Math.max(0, Math.min(GH - 1, Math.round(gy)));
        const start = cyi * GW + cxi;
        const stack = [start];
        wetBinary[start] = 1;
        const vmag = LIFTB_VEL * k;
        while (stack.length) {
          const i = stack.pop();
          const px = i % GW,
            py = (i - px) / GW;
          const dx = gx - px,
            dy = gy - py;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > 1e-6) {
            let taper = dist / halfR;
            if (taper > 1) taper = 1;
            const m = (vmag * taper) / dist;
            u[i] += dx * m;
            v[i] += dy * m;
          }
          for (let s = 0; s < 8; s++) {
            const nx = px + _D8X[s],
              ny = py + _D8Y[s];
            if (nx < 0 || nx >= GW || ny < 0 || ny >= GH) continue;
            const j = ny * GW + nx;
            if (wetBinary[j]) continue;
            if (wet[j] <= 0.04) continue;
            if (maskActive && mask[j] > MASK_THRESHOLD) continue;
            wetBinary[j] = 1;
            stack.push(j);
          }
        }
      }
      return;
    }

    if (stamp.kind === "paper") {
      const wetGain = stamp.wetGain;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const falloff = 1 - Math.sqrt(d2) / r;
          const f2 = falloff * falloff;
          const clearAmount = strength * f2;
          const keep = Math.max(0, 1 - clearAmount);
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            d[k][i] *= keep;
            g[k][i] *= keep;
          }
          if (_glaze) {
            // The paper tool is an eraser — it clears dried bands too.
            for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
              ft[k][i] *= keep;
              fb[k][i] *= keep;
            }
          }
          const wetAdd = f2 * strength * wetGain;
          const nw = wet[i] + wetAdd;
          wet[i] = nw > 1 ? 1 : nw;
        }
      }
      return;
    }

    if (stamp.kind === "rainbow") {
      // v2.6 — weights may carry any CH entries (the host sizes them).
      const rw = stamp.weights;
      // v2.6.1 — a nonzero weight can deposit into its channel.
      for (let k = 0; k < CH; k++) if (rw[k] !== 0) markChannelActive(k);
      const wetGain = stamp.wetGain;
      const presGain = stamp.presGain;
      const depositMult = stamp.depositMult;
      // v2.5 — glaze: the loaded brush works dried paint back into the
      // wash, scaled by effective strength (pressure × load); pickup 0 —
      // everything loosened suspends and muddies, nothing leaves.
      const rainbowScrub = _glaze && _pigScrubGain > 0
        ? _pigScrubGain * Math.min(1, strength * depositMult) : 0;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dx = px - gx,
            dy = py - gy;
          const d2 = dx * dx + dy * dy;
          if (d2 > r2) continue;
          const i = py * GW + px;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const falloff = 1 - Math.sqrt(d2) / r;
          const f2 = falloff * falloff;
          const add = strength * f2 * depositMult;
          for (let ci = 0, k = _chIdx[0]; ci < _chCount; k = _chIdx[++ci]) {
            const gk = g[k];
            let na = gk[i] + add * rw[k];
            if (na > MAX_PIGMENT) na = MAX_PIGMENT;
            gk[i] = na;
          }
          const ww = wet[i] + wetGain * falloff;
          wet[i] = ww > 1 ? 1 : ww;
          pressure[i] += presGain * f2;
          if (rainbowScrub > 0) scrubFixedCell(i, rainbowScrub * f2, 0);
        }
      }
      return;
    }

    // kind === 'pigment' — single channel, optional texture modulation
    markChannelActive(stamp.channel); // v2.6.1 — new mass enters here
    const arr = g[stamp.channel];
    const pigDepositMult = stamp.depositMult;
    const tex = stamp.texture;
    const textureActive = !!tex;
    const textureField = tex ? tex.field : null;
    const textureBaseThresh = tex ? tex.baseThresh : 0;
    const textureBandHalf = tex ? tex.bandHalf : 0.05;
    const textureAnisoK = tex ? tex.anisoK : 0;
    const texturePaperWeight = tex ? tex.paperWeight : 0.55;
    const textureMotionX = tex ? tex.motionX : 0;
    const textureMotionY = tex ? tex.motionY : 0;
    const textureBristleK = tex ? tex.bristleK : 0;
    const effPigWetGain = stamp.wetGain;
    const effPigPresGain = stamp.presGain;
    const rInv = r > 0 ? 1 / r : 0;
    // v2.5 — glaze: scrub-to-lift (see the rainbow branch's note).
    const pigScrub = _glaze && _pigScrubGain > 0
      ? _pigScrubGain * Math.min(1, strength * pigDepositMult) : 0;

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dx = px - gx,
          dy = py - gy;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        const i = py * GW + px;
        if (maskActive && mask[i] > MASK_THRESHOLD) continue;
        const falloff = 1 - Math.sqrt(d2) / r;
        const f2 = falloff * falloff;
        let textureMul = 1.0;
        if (textureActive) {
          let nval = textureField ? textureField[i] : 0.5;
          if (texturePaperWeight > 0) {
            nval = nval * (1 - texturePaperWeight) +
                   paperH[i] * texturePaperWeight;
          }
          if (textureAnisoK !== 0) {
            const dxN = dx * rInv,
              dyN = dy * rInv;
            const align = dxN * textureMotionX + dyN * textureMotionY;
            nval += textureAnisoK * align * 0.05;
          }
          const lo = textureBaseThresh - textureBandHalf;
          const hi = textureBaseThresh + textureBandHalf;
          const t = (nval - lo) / Math.max(1e-6, hi - lo);
          const smoothT = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
          textureMul = smoothT;
          if (textureBristleK > 0) {
            const r1 = (((i * 2654435761) >>> 0) & 0xffff) / 0xffff;
            if (r1 < textureBristleK) textureMul = 0;
          }
          if (textureMul <= 0) continue;
        }
        let na = arr[i] + strength * f2 * pigDepositMult * textureMul;
        if (na > MAX_PIGMENT) na = MAX_PIGMENT;
        arr[i] = na;
        const ww =
          wet[i] + effPigWetGain * falloff * (textureActive ? textureMul : 1);
        wet[i] = ww > 1 ? 1 : ww;
        pressure[i] += effPigPresGain * f2 * (textureActive ? textureMul : 1);
        if (pigScrub > 0) {
          const sfrac = pigScrub * f2 * (textureActive ? textureMul : 1);
          if (sfrac > 0) scrubFixedCell(i, sfrac, 0);
        }
      }
    }
  }

  refreshBindings();
  _refreshLive();
  const _rectOut = { minX: 0, maxX: -1, minY: 0, maxY: -1 };
  return {
    refreshBindings,
    applyStamp(stamp) { _refreshLive(); return applyStamp(stamp); },
    rectBounds() {
      _rectOut.minX = activeMinX; _rectOut.maxX = activeMaxX;
      _rectOut.minY = activeMinY; _rectOut.maxY = activeMaxY;
      return _rectOut;
    },
    lastAdvectionSubsteps: () => _lastAdvectionSubsteps,
    simStep(params) { _refreshLive(); return simStep(params); },
    movePigment() { _refreshLive(); return movePigment(); },
    transferPigment() {
      _refreshLive();
      return _glaze ? transferPigmentGlaze() : transferPigment();
    },
    diffuseWet() { _refreshLive(); return diffuseWet(); },
    evaporate() { _refreshLive(); return evaporate(); },
    updateVelocity() { _refreshLive(); return updateVelocity(); },
    applyEdgeDarkening() { _refreshLive(); return applyEdgeDarkening(); },
    drainBoundaries(adt) { _refreshLive(); return drainBoundaries(adt); },
    generatePaper, smoothNoise,
    expandActiveRect, setActiveRectFull, setActiveRectEmpty,
    activeRectIsEmpty, shrinkActiveRect,
    MAX_PIGMENT, DT, VISCOSITY, DRAG, PAPER_TILT,
    EDGE_ETA, EDGE_WET_ACTIVE, EDGE_WET_OFF, ACTIVE_THRESHOLD,
    // v2.4 — glaze layering. The per-cell helpers are UNWRAPPED (no
    // live refresh per call — that would allocate N objects in a whole-
    // sheet verb): call syncLive() once, then the helpers per cell.
    syncLive: _refreshLive,
    runWater() { _refreshLive(); return runWater(); },
    runsMoved: () => _runMoved,
    RUN_HOLD, RUN_BODY, RUN_WET_MAX, RUN_PIN, RUN_BEAD_VOL,
    LIFTB_WET_MIN, LIFTB_WET_FULL, LIFTB_PRES,
    glazeActive: () => _glaze,
    beadingActive: () => _beading,
    beadLeadActive: () => _beadLead,
    beadWater() { _refreshLive(); return beadWater(); },
    BEAD_FRINGE, BEAD_PIN, BEAD_TIGHTEN, BEAD_CARRY,
    // v2.6 — length-CH arrays. Before the first glaze refresh the
    // constants fall back to the pre-glaze defaults (L=1, rates 0),
    // matching the old scalar initial values at any CH.
    glazeParams: () => ({
      reactivation: _reactivation,
      liftability: _gL ? Array.from(_gL) : Array.from({ length: CH }, () => 1),
      release: _gR ? Array.from(_gR) : Array.from({ length: CH }, () => 0),
      shiftRatio: _gShiftRatio,
      pigmentScrubGain: _pigScrubGain,
      stick: _gW ? Array.from(_gW) : Array.from({ length: CH }, () => 0),
      wetStain: _wetStain,
    }),
    // v2.6.1 — channel activity (see the CHANNEL ACTIVITY block). The
    // host marks its own new-mass writes (loadState) and reads the live
    // list for the render loop; the returned arrays are the live
    // internals, not copies — treat them as read-only.
    markChannelActive, recomputeChannelActivity,
    channelActivity: () => ({ flags: _chFlags, idx: _chIdx, count: _chCount }),
    settleGlazeCell, liftFixedCell, removeFixedCell, takeSettledRect,
    FIXED_MAX, GLAZE_MIN_LAYER, GLAZE_SHIFT_MIN, FIXED_LIFT,
    GLAZE_SCRUB, SCRUB_FLOOR, GLAZE_PICKUP, GLAZE_STAIN, scrubFixedCell,
    scrubFactors: () => (_gS ? Array.from(_gS) : Array.from({ length: CH }, () => 0)),
    PIGMENT_SCRUB, STICK_RATE, STICK_FLOOR,
  };
}
