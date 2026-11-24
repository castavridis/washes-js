// washes-state-codec.js — the SimStateArrays transfer format.
//
// One codec for the state layout that crosses every seam (CPU adapter
// upload/download, GPU texture upload, worker transfer).
//
// 3-CHANNEL layout (the original; byte-identical to every state ever
// produced before v2.6):
//   fluid   = (u, v, pressure, wet)   × N
//   pigment = (g0, g1, g2, 0)         × N
//   deposit = (d0, d1, d2, mask)      × N
//   paper   = (paperH, 0, 0, 0)       × N
// v2.4 — glaze layering adds two OPTIONAL planes (present only when the
// state comes from / goes to a glaze-mode sim):
//   fixedBase = (fb0, fb1, fb2, 0)     × N   — older dried glazes
//   fixedTop  = (ft0, ft1, ft2, arm)   × N   — last glaze to dry + re-wet flag
// Matches washes.js's _packGpuState / _unpackSimState byte-for-byte.
//
// v2.6 — N-CHANNEL layout, used only when the channel count CH ≠ 3
// (CH = fields.g.length when packing, state.channels when unpacking):
//   channels  = CH (plain number on the state object)
//   fluid     = (u, v, pressure, wet) × N      — unchanged
//   paper     = (paperH, 0, 0, 0)     × N      — unchanged
//   pigment   = Float32Array(N × CH), channel-major planar:
//               channel k occupies [k·N, (k+1)·N)
//   deposit   = Float32Array(N × CH), same planar layout
//   mask      = Float32Array(N)                — its own plane (it borrows
//               deposit.a only in the 3-channel interleave)
//   fixedBase = Float32Array(N × CH) (glaze)
//   fixedTop  = Float32Array(N × CH) (glaze)
//   arm       = Uint8Array(N)        (glaze)   — the re-wet flag
// The planar copies are plane.set()s, so pack/unpack cost is memcpy-like.

/** Allocate an empty SimStateArrays for a grid of N cells.
 *  `opts.glaze` adds the dried-band planes; `opts.channels` other than 3
 *  allocates the v2.6 planar layout. */
export function allocState(N, opts) {
  const CH = opts && opts.channels !== undefined ? opts.channels : 3;
  if (CH === 3) {
    const s = {
      fluid: new Float32Array(N * 4),
      pigment: new Float32Array(N * 4),
      deposit: new Float32Array(N * 4),
      paper: new Float32Array(N * 4),
    };
    if (opts && opts.glaze) {
      s.fixedBase = new Float32Array(N * 4);
      s.fixedTop = new Float32Array(N * 4);
    }
    return s;
  }
  const s = {
    channels: CH,
    fluid: new Float32Array(N * 4),
    pigment: new Float32Array(N * CH),
    deposit: new Float32Array(N * CH),
    mask: new Float32Array(N),
    paper: new Float32Array(N * 4),
  };
  if (opts && opts.glaze) {
    s.fixedBase = new Float32Array(N * CH);
    s.fixedTop = new Float32Array(N * CH);
    s.arm = new Uint8Array(N);
  }
  return s;
}

/** Pack per-channel field arrays into an existing SimStateArrays. */
export function packState(fields, out) {
  const { u, v, pressure, wet, g, d, mask, paperH } = fields;
  const N = u.length;
  const CH = g.length;
  if (CH !== 3) return _packStateN(fields, out, N, CH);
  const f = out.fluid, p = out.pigment, dep = out.deposit, pap = out.paper;
  for (let i = 0; i < N; i++) {
    const i4 = i * 4;
    f[i4] = u[i]; f[i4 + 1] = v[i]; f[i4 + 2] = pressure[i]; f[i4 + 3] = wet[i];
    p[i4] = g[0][i]; p[i4 + 1] = g[1][i]; p[i4 + 2] = g[2][i]; p[i4 + 3] = 0;
    dep[i4] = d[0][i]; dep[i4 + 1] = d[1][i]; dep[i4 + 2] = d[2][i]; dep[i4 + 3] = mask[i];
    pap[i4] = paperH[i]; pap[i4 + 1] = 0; pap[i4 + 2] = 0; pap[i4 + 3] = 0;
  }
  // v2.4 — dried glaze bands, when both sides carry them.
  const { fb, ft, fArm } = fields;
  if (fb && ft && fArm && out.fixedBase && out.fixedTop) {
    const ob = out.fixedBase, ot = out.fixedTop;
    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      ob[i4] = fb[0][i]; ob[i4 + 1] = fb[1][i]; ob[i4 + 2] = fb[2][i]; ob[i4 + 3] = 0;
      ot[i4] = ft[0][i]; ot[i4 + 1] = ft[1][i]; ot[i4 + 2] = ft[2][i]; ot[i4 + 3] = fArm[i];
    }
  }
  return out;
}

function _packStateN(fields, out, N, CH) {
  const { u, v, pressure, wet, g, d, mask, paperH } = fields;
  out.channels = CH;
  const f = out.fluid, pap = out.paper;
  for (let i = 0; i < N; i++) {
    const i4 = i * 4;
    f[i4] = u[i]; f[i4 + 1] = v[i]; f[i4 + 2] = pressure[i]; f[i4 + 3] = wet[i];
    pap[i4] = paperH[i]; pap[i4 + 1] = 0; pap[i4 + 2] = 0; pap[i4 + 3] = 0;
  }
  for (let k = 0; k < CH; k++) {
    out.pigment.set(g[k], k * N);
    out.deposit.set(d[k], k * N);
  }
  out.mask.set(mask);
  const { fb, ft, fArm } = fields;
  if (fb && ft && fArm && out.fixedBase && out.fixedTop && out.arm) {
    for (let k = 0; k < CH; k++) {
      out.fixedBase.set(fb[k], k * N);
      out.fixedTop.set(ft[k], k * N);
    }
    out.arm.set(fArm);
  }
  return out;
}

/** Unpack a SimStateArrays into per-channel field arrays. */
export function unpackState(state, fields) {
  const { u, v, pressure, wet, g, d, mask, paperH } = fields;
  const N = u.length;
  const CH = state.channels !== undefined ? state.channels : 3;
  if (CH !== 3) return _unpackStateN(state, fields, N, CH);
  const f = state.fluid, p = state.pigment, dep = state.deposit, pap = state.paper;
  for (let i = 0; i < N; i++) {
    const i4 = i * 4;
    u[i] = f[i4]; v[i] = f[i4 + 1]; pressure[i] = f[i4 + 2]; wet[i] = f[i4 + 3];
    g[0][i] = p[i4]; g[1][i] = p[i4 + 1]; g[2][i] = p[i4 + 2];
    d[0][i] = dep[i4]; d[1][i] = dep[i4 + 1]; d[2][i] = dep[i4 + 2];
    mask[i] = dep[i4 + 3];
    paperH[i] = pap[i4];
  }
  // v2.4 — dried glaze bands, when both sides carry them.
  const { fb, ft, fArm } = fields;
  if (fb && ft && fArm && state.fixedBase && state.fixedTop) {
    const sb = state.fixedBase, st = state.fixedTop;
    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      fb[0][i] = sb[i4]; fb[1][i] = sb[i4 + 1]; fb[2][i] = sb[i4 + 2];
      ft[0][i] = st[i4]; ft[1][i] = st[i4 + 1]; ft[2][i] = st[i4 + 2];
      fArm[i] = st[i4 + 3] > 0.5 ? 1 : 0;
    }
  }
  return fields;
}

function _unpackStateN(state, fields, N, CH) {
  const { u, v, pressure, wet, g, d, mask, paperH } = fields;
  if (g.length !== CH)
    throw new Error(
      "unpackState: state carries " + CH + " channels but fields have " + g.length,
    );
  const f = state.fluid, pap = state.paper;
  for (let i = 0; i < N; i++) {
    const i4 = i * 4;
    u[i] = f[i4]; v[i] = f[i4 + 1]; pressure[i] = f[i4 + 2]; wet[i] = f[i4 + 3];
    paperH[i] = pap[i4];
  }
  for (let k = 0; k < CH; k++) {
    g[k].set(state.pigment.subarray(k * N, (k + 1) * N));
    d[k].set(state.deposit.subarray(k * N, (k + 1) * N));
  }
  mask.set(state.mask);
  const { fb, ft, fArm } = fields;
  if (fb && ft && fArm && state.fixedBase && state.fixedTop && state.arm) {
    for (let k = 0; k < CH; k++) {
      fb[k].set(state.fixedBase.subarray(k * N, (k + 1) * N));
      ft[k].set(state.fixedTop.subarray(k * N, (k + 1) * N));
    }
    fArm.set(state.arm);
  }
  return fields;
}

/** The transfer list for zero-copy postMessage of a SimStateArrays. */
export function stateTransferList(state) {
  const list = [state.fluid.buffer, state.pigment.buffer, state.deposit.buffer, state.paper.buffer];
  if (state.mask) list.push(state.mask.buffer);
  if (state.fixedBase) list.push(state.fixedBase.buffer);
  if (state.fixedTop) list.push(state.fixedTop.buffer);
  if (state.arm) list.push(state.arm.buffer);
  return list;
}
