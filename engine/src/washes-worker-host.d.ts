// Type declarations for washes/worker-host (v2.6.1) — run the whole
// engine in a Web Worker. See washes-worker-host.js for the contract,
// stated honestly (what crosses the thread boundary and what cannot).

import type { CreateOptions, WashesEventMap, WashesEventName } from './washes.d.ts';

/** What `ready` resolves with once the worker's instance exists. */
export interface WorkerWashesInfo {
  channels: number;
  grid: { width: number; height: number };
}

/**
 * The async proxy over the instance living in the worker.
 *
 * - `call('verb', …args)` resolves with the verb's return value, or with
 *   this proxy for chainable verbs (so `await wc.call('dry')` works;
 *   synchronous chaining does not — the instance is in another thread).
 * - `grid('paint', gx, gy, …)` reaches the cell-space surface.
 * - Sugar: any instance method is a direct property. A bare name posts
 *   fire-and-forget (order preserved) and returns the proxy; a trailing
 *   `$` awaits the value: `await wc.channels$()`.
 * - `resize(w, h)` forwards a host-size change; `exportImage(opts)`
 *   resolves a Blob rendered worker-side (both v2.6.2).
 * - Not available over the proxy: the wetness heatmap and cursor
 *   overlays, engine-native pointer handling (pointer input is
 *   forwarded as stroke()/penUp() unless `pointer: false`).
 */
export interface WorkerWashes {
  /** Resolves once the worker's engine instance exists. */
  readonly ready: Promise<WorkerWashesInfo>;
  /** The canvas mounted in the target element (its pixels are painted by the worker). */
  readonly canvas: HTMLCanvasElement;
  /** The underlying Worker (escape hatch; prefer the proxy). */
  readonly worker: Worker;
  /** Invoke an instance method by name. */
  call(method: string, ...args: unknown[]): Promise<unknown>;
  /** Invoke a `grid.*` method by name. */
  grid(method: string, ...args: unknown[]): Promise<unknown>;
  /**
   * v2.6.2 — resize the worker instance to the host's new CSS size
   * (art-preserving; the worker can't observe the page DOM).
   */
  resize(width: number, height: number): Promise<{ gridWidth: number; gridHeight: number }>;
  /**
   * v2.6.2 — export the painting as a Blob (PNG by default), rendered
   * worker-side via OffscreenCanvas.convertToBlob (browser workers only).
   */
  exportImage(opts?: { type?: string; quality?: number }): Promise<Blob>;
  /** Subscribe to an engine event; returns an unsubscribe function. */
  on<K extends WashesEventName>(name: K, cb: (detail: WashesEventMap[K]) => void): () => void;
  /** Tear down the proxy, the worker, and the mounted canvas. */
  destroy(): void;
  /** Sugar — any instance method: bare posts fire-and-forget, `name$` awaits. */
  [method: string]: any;
}

/**
 * Mount a canvas in `targetEl`, transfer it to a module worker running
 * washes-worker-client.js, and create the engine there. Every millisecond
 * of watercolor work (sim, KM render, paper generation) leaves the main
 * thread; frames reach the screen through the transferred OffscreenCanvas
 * with no pixel copies.
 *
 * Throws where module workers or transferControlToOffscreen are missing —
 * catch and fall back to `Washes.create()`.
 */
export function createWorkerWashes(
  targetEl: HTMLElement,
  options?: CreateOptions & {
    /** Forward pointer input as stroke()/penUp() RPC (default true). */
    pointer?: boolean;
  },
): WorkerWashes;
