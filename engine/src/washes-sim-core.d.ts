// washes-sim-core.d.ts — types for the graduated simulation core (v1.18).
//
// The ownership contract (see washes-sim-core.js header): the HOST owns all
// state — field arrays, grid dims, tunables — and may reallocate/reassign
// them freely. The core snapshots bindings (call refreshBindings() after any
// rebuild) and re-reads the runtime-mutable set via env.live() at every
// exported call.

/** Rebuild-refreshed bindings: arrays, dims, and SCALE-derived constants. */
export interface SimCoreBindings {
  GW: number; GH: number; N: number;
  inv_s: number; inv_s2: number; s_scale: number;
  wet: Float32Array; wet_tmp: Float32Array;
  u: Float32Array; v: Float32Array;
  u_new: Float32Array; v_new: Float32Array;
  pressure: Float32Array; paperH: Float32Array; mask: Float32Array;
  g: [Float32Array, Float32Array, Float32Array];
  d: [Float32Array, Float32Array, Float32Array];
  g_tmp: [Float32Array, Float32Array, Float32Array];
  wetBlur: Float32Array; wetBlurTmp: Float32Array;
  wetBinary: Float32Array; wetBlurLarge: Float32Array;
  WET_DIFFUSION: number; PIGMENT_DIFFUSION: number;
  EDGE_KERNEL: number; EDGE_KERNEL_LARGE: number;
  MASK_THRESHOLD: number;
  /**
   * v2.4 — glaze layering buffers. Omit (or null) for mixed layering; all
   * three must be present for `layering: 'glaze'` to take effect.
   *   fb   — base band: every older dried glaze, merged
   *   ft   — top band: the most recent glaze to dry
   *   fArm — 1 = dried since its last re-wetting (release armed)
   */
  fb?: [Float32Array, Float32Array, Float32Array] | null;
  ft?: [Float32Array, Float32Array, Float32Array] | null;
  fArm?: Uint8Array | null;
  /** v2.6 test valve — run the generic k<CH branches even at CH === 3. */
  forceGenericCh?: boolean;
  /** v2.6.1 test valve — pin every channel active (disable the
   *  channel-activity skip) so its bit-exactness is provable. */
  forceAllChannels?: boolean;
}

/** Pigment record as the transfer pass reads it. */
export interface SimCorePigment {
  K: [number, number, number];
  S: [number, number, number];
  density: number;
  staining: number;
  granulation: number;
  /** v2.4 — dried-paint liftability 0..1; null/absent = min(1, 1/staining). */
  liftability?: number | null;
}

/** Runtime-mutable state, re-read at every exported call. */
export interface SimCoreLive {
  evaporationRate: number;
  dryingPaused: boolean;
  edgeDarkeningEnabled: boolean;
  advectionMode: 'semilag' | 'substep' | 'standard' | 'clamp';
  maskActive: boolean;
  maskRectMinX: number; maskRectMinY: number;
  maskRectMaxX: number; maskRectMaxY: number;
  edgeOpenLeft: boolean; edgeOpenRight: boolean;
  edgeOpenTop: boolean; edgeOpenBottom: boolean;
  gravityDir: string; gravityStrength: number;
  gravityBiasX: number; gravityBiasY: number;
  edgeMode: string;
  fadeEnabled: boolean;
  dVel: [Float32Array, Float32Array, Float32Array] | null;
  VEL_CLAMP: number;
  PIGMENTS: SimCorePigment[];
  /** v2.4 — 'glaze' activates glaze layering (needs the fb/ft/fArm bindings). Default 'mixed'. */
  layering?: 'mixed' | 'glaze';
  /** v2.4 — glaze re-wet release share 0..1 (default 0.05). */
  reactivation?: number;
  /** v2.5 — glaze pigment/rainbow-brush scrub knob 0..1 (absent = 0: inert). */
  scrub?: number;
  /** v2.5 — glaze wet-stain knob 0..1 (absent = 0: off). */
  wetStain?: number;
  /** v2.4 — free water flows downhill while gravity is on (default false). */
  runs?: boolean;
}

export interface SimCoreEnv {
  bindings(): SimCoreBindings;
  live(): SimCoreLive;
  /** Wake hook — invoked where the closure original called markCanvasActive. */
  markCanvasActive?(): void;
  /** Mask stamps report the cells that crossed the threshold; the host owns
   *  the mask-rect bookkeeping (v1.20). */
  commitMaskStamp?(minX: number, maxX: number, minY: number, maxY: number): void;
}

/** A fully RESOLVED brush stamp (v1.20 — migration Phase 1). The caller
 *  resolves everything UI-flavored: pigment identity to a channel or
 *  weights, load sliders to gains, brush mode to a texture descriptor.
 *  Callers also own expandActiveRect + the wake hook. */
export type ResolvedStamp =
  | { kind: 'mask'; cx: number; cy: number; radius: number; strength: number }
  | { kind: 'lift'; cx: number; cy: number; radius: number; strength: number }
  | { kind: 'water'; cx: number; cy: number; radius: number; strength: number;
      wetGain: number; presGain: number; liftGain: number }
  | { kind: 'paper'; cx: number; cy: number; radius: number; strength: number;
      wetGain: number }
  | { kind: 'rainbow'; cx: number; cy: number; radius: number; strength: number;
      weights: [number, number, number]; depositMult: number;
      wetGain: number; presGain: number }
  | { kind: 'pigment'; cx: number; cy: number; radius: number; strength: number;
      channel: number; depositMult: number; wetGain: number; presGain: number;
      texture: {
        field: Float32Array | null;
        /** Worker wire form (v1.21): field stays null and `mode` names a
         *  brush field previously sent via uploadBrushField(). Ignored by
         *  the core itself — the worker substitutes the cached array. */
        mode?: string;
        baseThresh: number; bandHalf: number; anisoK: number;
        paperWeight: number; bristleK: number;
        motionX: number; motionY: number;
      } | null };

export interface SimCore {
  /** Re-snapshot bindings. MUST be called after the host rebuilds arrays/dims. */
  refreshBindings(): void;
  /** Active-region bounding box (REUSED object — read, don't retain). */
  rectBounds(): { minX: number; maxX: number; minY: number; maxY: number };
  lastAdvectionSubsteps(): number;

  simStep(params?: unknown): void;
  /** Apply one fully resolved brush stamp (v1.20). */
  applyStamp(stamp: ResolvedStamp): void;
  movePigment(): void;
  transferPigment(): void;
  diffuseWet(): void;
  evaporate(): void;
  updateVelocity(): void;
  applyEdgeDarkening(): void;
  drainBoundaries(adt: number): void;
  generatePaper(): void;
  smoothNoise(x: number, y: number): number;

  expandActiveRect(centerX: number, centerY: number, radius: number): void;
  setActiveRectFull(): void;
  setActiveRectEmpty(): void;
  activeRectIsEmpty(): boolean;
  shrinkActiveRect(): void;

  // ---- v2.6.1 channel activity ----
  /** Flag channel k as possibly carrying mass. The host calls this from
   *  any direct plane deposit that bypasses applyStamp. */
  markChannelActive(k: number): void;
  /** Re-scan the pigment planes and rebuild the active list (state
   *  loads; also runs on every refreshBindings). At CH === 3 every
   *  channel stays pinned active. */
  recomputeChannelActivity(): void;
  /** The live active-channel list: `idx[0..count)` in ascending order.
   *  The arrays are the core's own internals — read, don't retain or
   *  mutate. */
  channelActivity(): { flags: Uint8Array; idx: Int32Array; count: number };

  readonly MAX_PIGMENT: number;
  readonly DT: number;
  readonly VISCOSITY: number;
  readonly DRAG: number;
  readonly PAPER_TILT: number;
  readonly EDGE_ETA: number;
  readonly EDGE_WET_ACTIVE: number;
  readonly EDGE_WET_OFF: number;
  readonly ACTIVE_THRESHOLD: number;

  // ---- v2.4 glaze layering ----
  /** Re-read env.live() now. The per-cell glaze helpers below are
   *  UNWRAPPED (no refresh per call) — call this once per host verb. */
  syncLive(): void;
  /** Whether glaze layering is active as of the last live refresh. */
  glazeActive(): boolean;
  /** Derived glaze constants as of the last live refresh. */
  glazeParams(): {
    reactivation: number;
    liftability: [number, number, number];
    release: [number, number, number];
    shiftRatio: number;
    /** v2.5 — PIGMENT_SCRUB × the scrub knob. */
    pigmentScrubGain: number;
    /** v2.5 — per-pigment wet-stain stick rate W_k per step. */
    stick: [number, number, number];
    wetStain: number;
  };
  /** Settle one cell into the dried bands (it just dried). Mass-conserving
   *  below FIXED_MAX; arms the cell's re-wet release. */
  settleGlazeCell(i: number): void;
  /** Scrub frac·FIXED_LIFT·liftability of the dried bands (top first) into
   *  suspension, limited by g's room — the remainder stays dried. */
  liftFixedCell(i: number, frac: number): void;
  /** Blot frac·FIXED_LIFT·liftability of the dried bands off the sheet. */
  removeFixedCell(i: number, frac: number): void;
  /** Bounding box of cells settled since the last call (REUSED object;
   *  empty when maxX < minX). Resets on read. */
  takeSettledRect(): { minX: number; maxX: number; minY: number; maxY: number };
  readonly FIXED_MAX: number;
  readonly GLAZE_MIN_LAYER: number;
  readonly GLAZE_SHIFT_MIN: number;
  readonly FIXED_LIFT: number;
  /** A brush over glaze paint at one cell (one stamp, lift fraction frac):
   *  picks up pickup·frac of the suspended pigment, loosens
   *  frac·s_k·t/(t + GLAZE_STAIN) of the dried bands, and carries pickup
   *  of that away (the rest suspends). pickup defaults to GLAZE_PICKUP
   *  (the water brush); the pigment brush passes 0 — all loosened pigment
   *  joins the wash. */
  scrubFixedCell(i: number, frac: number, pickup?: number): void;
  /** Per-pigment scrub factors s_k = GLAZE_SCRUB·(SCRUB_FLOOR + (1 − SCRUB_FLOOR)·L_k). */
  scrubFactors(): number[];
  readonly GLAZE_SCRUB: number;
  readonly SCRUB_FLOOR: number;
  readonly GLAZE_PICKUP: number;
  readonly GLAZE_STAIN: number;
  /** v2.5 — base rate of the pigment/rainbow brush's dried-band scrub. */
  readonly PIGMENT_SCRUB: number;
  /** v2.5 — wet-stain base rate per step and its liftable-pigment floor. */
  readonly STICK_RATE: number;
  readonly STICK_FLOOR: number;

  // ---- v2.4 runs ----
  /** One runs step: computes the water load, then 1 + gravityStrength /
   *  0.006 passes (up to 5). Normally inside simStep when live.runs is on. */
  runWater(): void;
  /** Water moved by the last runWater() call (diagnostic). */
  runsMoved(): number;
  /** The film a cell keeps (runs move only water above it). */
  readonly RUN_HOLD: number;
  /** Standing water: above this a pinned edge cell gathers and beads. */
  readonly RUN_BODY: number;
  /** A run never fills a receiving cell past this. */
  readonly RUN_WET_MAX: number;
  /** A cell is a pinned front while its downhill water is below this × its own. */
  readonly RUN_PIN: number;
  /** Load a stretch of edge must gather before it breaks into a drip. */
  readonly RUN_BEAD_VOL: number;
}

export function createSimCore(env: SimCoreEnv): SimCore;
