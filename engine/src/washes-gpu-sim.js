// ============================================================
// Washes GPU Sim v0.100.0 — N-channel plane groups (v2.6.2).
// Loaded via classic <script src> (works under file:// without CORS).
// Sets window.WashesGpuSim = { initGpuSim, version }.
// Sanity check after loading: WashesGpuSim.version → '0.100.0'.
//
// v0.100.0 — the CH === 3 gate lifts (docs/GPU_N_CHANNELS_PLAN.md):
//   - initGpuSim(gl, GW, GH, CH?) — CH defaults to 3; P = ceil(CH/4)
//     RGBA plane groups carry the channels (channel k lives in plane
//     k >> 2, component k & 3).
//   - mask moves OUT of deposit.a into its own texture (the slot stops
//     existing once deposit is a full plane group), and the glaze arm
//     moves out of fixedTop.a the same way.
//   - the fused transfer+evaporate MRT splits: per plane group one
//     2-attachment pass (that group's pigment′ + deposit′), then one
//     fluid pass that replays the same drain/evaporate/dry-fold wet
//     trajectory (per-cell local, so the split is value-identical to
//     the fused pass). The brush stamp pass splits the same way
//     (per-group pigment/deposit, one fluid pass, one mask pass for
//     salt batches).
//   - per-pass explicit texture binding replaces the pinned-unit
//     scheme (P = 3 would blow the 16 guaranteed fragment units), and
//     side pointers replace the copy-back alignment draws.
//   - cross-channel sums (glaze settle's sNew/sTop) bind ALL plane
//     groups as dedicated samplers — the shader source is generated
//     with P baked in (P ≤ 3 for the shipped 12-pigment library).
//   - uploadState/downloadState accept BOTH contracts: the v1
//     interleaved CH=3 shape ({fluid, pigment, deposit(.a=mask),
//     paper, fixedBase?, fixedTop?(.a=arm)}) and the v2 group shape
//     ({fluid, paper, pigment: [P], deposit: [P], mask?, fixedBase?:
//     [P], fixedTop?: [P], arm?}).
//
// Unused lanes (CH % 4 ≠ 0) are inert by construction: their density/
// staining/granulation pad to (0, 1, 0), every update preserves exact
// zero in those lanes, so a CH = 3 instance is bit-identical to the
// pre-group build (verified against a captured fixture in CI).
// ============================================================
(function () {
"use strict";

// ─── Shader sources ──────────────────────────────────────────────────────────
const fullscreenVert = `#version 300 es
// Fullscreen triangle from gl_VertexID — no vertex buffer needed.
// Covers [-1,1]² with a single oversized triangle.
void main() {
  float x = float((gl_VertexID & 1) << 2) - 1.0;
  float y = float((gl_VertexID & 2) << 1) - 1.0;
  gl_Position = vec4(x, y, 0.0, 1.0);
}
`;
const diffuseWetFrag = `#version 300 es
precision highp float;

// Wet diffusion: 4-neighbor Laplacian on wet channel.
// Reads fluid, writes fluid with diffused wet.

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform sampler2D u_mask;       // (mask, 0, 0, 0) — v0.100: own texture
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform float u_wetDiffusion;   // WET_DIFFUSION coefficient
uniform int u_maskActive;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec4 c = texture(u_fluid, uv);

  // Boundary cells (first/last row/col) pass through unchanged
  vec2 pos = gl_FragCoord.xy;
  vec2 gridSize = 1.0 / u_texelSize;
  if (pos.x < 1.5 || pos.x > gridSize.x - 1.5 ||
      pos.y < 1.5 || pos.y > gridSize.y - 1.5) {
    fragColor = c;
    return;
  }

  // Mask check
  if (u_maskActive != 0) {
    float maskVal = texture(u_mask, uv).r;
    if (maskVal > 0.1) {
      fragColor = c;
      return;
    }
  }

  float wet_c = c.w;
  float wet_l = texture(u_fluid, uv + vec2(-u_texelSize.x, 0.0)).w;
  float wet_r = texture(u_fluid, uv + vec2( u_texelSize.x, 0.0)).w;
  float wet_u = texture(u_fluid, uv + vec2(0.0,  u_texelSize.y)).w;
  float wet_d = texture(u_fluid, uv + vec2(0.0, -u_texelSize.y)).w;

  // Skip cells with no wet in the stencil
  if (wet_c < 1e-6 && wet_l < 1e-6 && wet_r < 1e-6 && wet_u < 1e-6 && wet_d < 1e-6) {
    fragColor = c;
    return;
  }

  float newWet = wet_c + u_wetDiffusion * (wet_l + wet_r + wet_u + wet_d - 4.0 * wet_c);
  fragColor = vec4(c.xyz, newWet);
}
`;
const binarizeEdgeFrag = `#version 300 es
precision highp float;

// Binarize wet channel for edge darkening.
// Output: 1.0 where wet > threshold, 0.0 otherwise.

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform vec2 u_texelSize;       // (1/GW, 1/GH)

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  float wet = texture(u_fluid, uv).w;
  float binary = wet > 0.04 ? 1.0 : 0.0;
  fragColor = vec4(binary, 0.0, 0.0, 0.0);
}
`;
const blurHFrag = `#version 300 es
precision highp float;

// Horizontal separable box blur.
// Reads from source texture .r channel, writes blurred value.

uniform sampler2D u_source;
uniform vec2 u_texelSize;   // (1/GW, 1/GH)
uniform int u_radius;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  float sum = 0.0;
  int r = u_radius;
  float count = float(2 * r + 1);

  for (int i = -r; i <= r; i++) {
    vec2 sampleUV = uv + vec2(float(i) * u_texelSize.x, 0.0);
    // Clamp to [0,1] for boundary handling
    sampleUV.x = clamp(sampleUV.x, 0.0, 1.0);
    sum += texture(u_source, sampleUV).r;
  }

  fragColor = vec4(sum / count, 0.0, 0.0, 0.0);
}
`;
const blurVFrag = `#version 300 es
precision highp float;

// Vertical separable box blur.
// Reads from source texture .r channel, writes blurred value.

uniform sampler2D u_source;
uniform vec2 u_texelSize;   // (1/GW, 1/GH)
uniform int u_radius;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  float sum = 0.0;
  int r = u_radius;
  float count = float(2 * r + 1);

  for (int i = -r; i <= r; i++) {
    vec2 sampleUV = uv + vec2(0.0, float(i) * u_texelSize.y);
    // Clamp to [0,1] for boundary handling
    sampleUV.y = clamp(sampleUV.y, 0.0, 1.0);
    sum += texture(u_source, sampleUV).r;
  }

  fragColor = vec4(sum / count, 0.0, 0.0, 0.0);
}
`;
const edgeApplyFrag = `#version 300 es
precision highp float;

// Edge darkening: apply pressure reduction at wet boundaries.
// Reads blurred wet (small + large kernel), fluid state.
// Writes modified fluid with reduced pressure at wet edges.

uniform sampler2D u_fluid;          // (u, v, pressure, wet)
uniform sampler2D u_blurSmall;      // small-kernel blur of binary wet
uniform sampler2D u_blurLarge;      // large-kernel blur of binary wet
uniform sampler2D u_mask;           // (mask, 0, 0, 0)
uniform vec2 u_texelSize;
uniform float u_edgeEta;            // EDGE_ETA = 0.045
uniform float u_edgeWetActive;      // 0.40
uniform float u_edgeWetOff;         // 0.10
uniform int u_maskActive;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec4 fluid = texture(u_fluid, uv);

  // Mask check
  if (u_maskActive != 0) {
    float maskVal = texture(u_mask, uv).r;
    if (maskVal > 0.1) {
      fragColor = fluid;
      return;
    }
  }

  float wet = fluid.w;
  float pressure = fluid.z;

  if (wet > 0.04) {
    float blurS = texture(u_blurSmall, uv).r;
    float deficit = 1.0 - blurS;

    if (deficit > 0.0) {
      float blurL = texture(u_blurLarge, uv).r;

      // Smooth activation ramp
      float activeRange = u_edgeWetActive - u_edgeWetOff;
      float activation = wet >= u_edgeWetActive ? 1.0
                       : wet <= u_edgeWetOff    ? 0.0
                       : (wet - u_edgeWetOff) / activeRange;

      pressure -= u_edgeEta * deficit * blurL * wet * activation;
    }
  }

  fragColor = vec4(fluid.xy, pressure, wet);
}
`;
const updateVelocityFrag = `#version 300 es
precision highp float;

// Velocity update: pressure gradient + paper tilt + viscosity + drag + gravity.
// Reads fluid (u, v, pressure, wet) + paper (paperH).
// Writes fluid (u_new, v_new, pressure * decay, wet).

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform sampler2D u_paper;      // (paperH, 0, 0, 0)
uniform sampler2D u_mask;       // (mask, 0, 0, 0)
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform float u_DT;             // 0.42
uniform float u_viscosity;      // 0.10
uniform float u_drag;           // 0.014
uniform float u_paperTilt;      // 0.06
uniform float u_velClamp;       // VEL_CLAMP
uniform float u_pressureDecay;  // 0.94
uniform int u_maskActive;

// Gravity
uniform int u_gravityMode;      // 0=none, 1=fixed, 2=radial, 3=radial-in
uniform vec2 u_gravityBias;     // (biasX, biasY) for fixed mode
uniform float u_gravityStrength;
uniform vec2 u_gridCenter;      // ((GW-1)/2, (GH-1)/2)

// Edge boundary
uniform int u_edgeOpenLeft;
uniform int u_edgeOpenRight;
uniform int u_edgeOpenTop;
uniform int u_edgeOpenBottom;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  vec2 gridSize = 1.0 / u_texelSize;

  vec4 c = texture(u_fluid, uv);
  float pressure_c = c.z;
  float wet_c = c.w;

  // Boundary cells: zero velocity, pass through
  if (pos.x < 1.5 || pos.x > gridSize.x - 1.5 ||
      pos.y < 1.5 || pos.y > gridSize.y - 1.5) {
    fragColor = vec4(0.0, 0.0, pressure_c * u_pressureDecay, wet_c);
    return;
  }

  // Mask check
  if (u_maskActive != 0) {
    float maskVal = texture(u_mask, uv).r;
    if (maskVal > 0.1) {
      fragColor = vec4(0.0, 0.0, pressure_c * u_pressureDecay, wet_c);
      return;
    }
  }

  // Dry cells: no flow
  if (wet_c < 0.04) {
    fragColor = vec4(0.0, 0.0, pressure_c * u_pressureDecay, wet_c);
    return;
  }

  // Sample neighbors
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);

  vec4 fL = texture(u_fluid, uv - dx);
  vec4 fR = texture(u_fluid, uv + dx);
  vec4 fU = texture(u_fluid, uv + dy);
  vec4 fD = texture(u_fluid, uv - dy);

  // Pressure gradient (matches CPU: dpdy = pressure[i+GW] - pressure[i-GW])
  // uv+dy = texture row above = CPU y+1 = one row DOWN on screen
  float dpdx = fR.z - fL.z;
  float dpdy = fU.z - fD.z;

  // Paper slope
  float hL = texture(u_paper, uv - dx).r;
  float hR = texture(u_paper, uv + dx).r;
  float hU = texture(u_paper, uv + dy).r;
  float hD = texture(u_paper, uv - dy).r;
  float dhdx = hR - hL;
  float dhdy = hU - hD;

  // Viscous diffusion (Laplacian of velocity)
  float lapU = fL.x + fR.x + fU.x + fD.x - 4.0 * c.x;
  float lapV = fL.y + fR.y + fU.y + fD.y - 4.0 * c.y;

  float nu = c.x + u_DT * (-dpdx * 0.5 - dhdx * u_paperTilt + u_viscosity * lapU - u_drag * c.x);
  float nv = c.y + u_DT * (-dpdy * 0.5 - dhdy * u_paperTilt + u_viscosity * lapV - u_drag * c.y);

  // Gravity bias
  if (u_gravityMode == 1) {
    // Fixed direction
    nu += u_gravityBias.x;
    nv += u_gravityBias.y;
  } else if (u_gravityMode == 2 || u_gravityMode == 3) {
    // Radial (2=outward, 3=inward)
    vec2 r = pos - u_gridCenter;
    float rmag = length(r);
    if (rmag > 0.001) {
      float sign = u_gravityMode == 3 ? -1.0 : 1.0;
      float radialBias = sign * u_gravityStrength * u_velClamp;
      vec2 radialDir = r / rmag * radialBias;
      nu += radialDir.x;
      nv += radialDir.y;
    }
  }

  // Magnitude clamp (circular envelope)
  float mag = sqrt(nu * nu + nv * nv);
  if (mag > u_velClamp) {
    float s = u_velClamp / mag;
    nu *= s;
    nv *= s;
  }

  fragColor = vec4(nu, nv, pressure_c * u_pressureDecay, wet_c);
}
`;
const advectSemilagFrag = `#version 300 es
precision highp float;

// Semi-Lagrangian advection with mass-conserving divergence correction.
// Backward-traces each cell along velocity, bilinear-samples pigment.
// Also applies isotropic pigment diffusion (Laplacian).
// v0.100 — runs once per plane group: u_pigment is the group's texture,
// every vec4 op applies to that group's four channels.

uniform sampler2D u_fluid;      // (u, v, pressure, wet) — velocity source
uniform sampler2D u_pigment;    // one plane group (4 channels)
uniform sampler2D u_mask;       // (mask, 0, 0, 0)
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform float u_adt;            // DT * 0.7 = advection timestep
uniform float u_pigmentDiffusion; // PIGMENT_DIFFUSION coefficient
uniform int u_maskActive;

// Open boundary flags
uniform int u_edgeOpenLeft;
uniform int u_edgeOpenRight;
uniform int u_edgeOpenTop;
uniform int u_edgeOpenBottom;

out vec4 fragColor;

// v7 — Manual bilinear sample for portability. Hardware LINEAR filtering
// on RGBA32F textures requires OES_texture_float_linear, which is not
// universally available. Without it, texture() snaps to NEAREST and
// produces stair-step artifacts in advection (sharp horizontal shelves
// in gravity flow, etc.). Four texel-center NEAREST samples plus a
// fract()-driven bilinear blend gives identical results everywhere.
//
// \`p\` is in grid-cell coordinates (e.g. (12.7, 8.3)) — same space as
// gl_FragCoord.xy. Converts to UV internally.
vec4 sampleBilinear(sampler2D tex, vec2 p, vec2 texel) {
  // Move to texel-corner coordinates: subtract 0.5 because texel centers
  // are at integer + 0.5 in pixel coords, and we want fract() relative
  // to the corner so the weights are clean.
  vec2 q = p - 0.5;
  vec2 base = floor(q);
  vec2 f = q - base;
  // Four texel centers: (base, base+(1,0), base+(0,1), base+(1,1))
  // Each in UV is (texel_center + integer_offset) * texelSize, but
  // since texel_center = (base + 0.5) and we want a NEAREST sample
  // at that center, the UV is exactly (base + 0.5) * texelSize.
  vec2 c00 = (base + vec2(0.5, 0.5)) * texel;
  vec2 c10 = (base + vec2(1.5, 0.5)) * texel;
  vec2 c01 = (base + vec2(0.5, 1.5)) * texel;
  vec2 c11 = (base + vec2(1.5, 1.5)) * texel;
  vec4 s00 = texture(tex, c00);
  vec4 s10 = texture(tex, c10);
  vec4 s01 = texture(tex, c01);
  vec4 s11 = texture(tex, c11);
  vec4 sx0 = mix(s00, s10, f.x);
  vec4 sx1 = mix(s01, s11, f.x);
  return mix(sx0, sx1, f.y);
}

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  vec2 gridSize = 1.0 / u_texelSize;

  // Boundary cells pass through
  if (pos.x < 1.5 || pos.x > gridSize.x - 1.5 ||
      pos.y < 1.5 || pos.y > gridSize.y - 1.5) {
    fragColor = texture(u_pigment, uv);
    return;
  }

  // Mask check
  if (u_maskActive != 0) {
    float maskVal = texture(u_mask, uv).r;
    if (maskVal > 0.1) {
      fragColor = texture(u_pigment, uv);
      return;
    }
  }

  vec4 fluid = texture(u_fluid, uv);
  float wet = fluid.w;

  // Dry cells: no advection
  if (wet < 0.04) {
    fragColor = texture(u_pigment, uv);
    return;
  }

  float ux = fluid.x;
  float vy = fluid.y;

  // Divergence for mass conservation (central difference)
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);
  float uR = texture(u_fluid, uv + dx).x;
  float uL = texture(u_fluid, uv - dx).x;
  float vU = texture(u_fluid, uv + dy).y;
  float vD = texture(u_fluid, uv - dy).y;
  float div = (uR - uL) * 0.5 + (vU - vD) * 0.5;
  float areaRatio = exp(-div * u_adt);

  // Backward trace in grid coordinates (matches CPU: sy = y - vy * adt)
  float sx = pos.x - ux * u_adt;
  float sy = pos.y - vy * u_adt;

  // Open boundary check: if trace goes off an open edge, zero pigment
  bool offCanvas = false;
  if (sx < 0.0) {
    if (u_edgeOpenLeft != 0) offCanvas = true;
    else sx = 0.0;
  } else if (sx > gridSize.x - 1.001) {
    if (u_edgeOpenRight != 0) offCanvas = true;
    else sx = gridSize.x - 1.001;
  }
  if (sy < 0.0) {
    if (u_edgeOpenTop != 0) offCanvas = true;
    else sy = 0.0;
  } else if (sy > gridSize.y - 1.001) {
    if (u_edgeOpenBottom != 0) offCanvas = true;
    else sy = gridSize.y - 1.001;
  }

  if (offCanvas) {
    fragColor = vec4(0.0);
    return;
  }

  // v7 — Manual bilinear (see sampleBilinear above). The previous code
  // used hardware LINEAR filtering via texture(u_pigment, srcUV), which
  // silently degraded to NEAREST on GPUs without OES_texture_float_linear,
  // producing stair-step advection artifacts under gravity. Manual
  // bilinear is deterministic across all platforms.
  vec4 advected = sampleBilinear(u_pigment, vec2(sx, sy), u_texelSize) * areaRatio;

  // Isotropic pigment diffusion (Laplacian)
  vec4 pC = texture(u_pigment, uv);
  vec4 pL = texture(u_pigment, uv - dx);
  vec4 pR = texture(u_pigment, uv + dx);
  vec4 pU = texture(u_pigment, uv + dy);
  vec4 pD = texture(u_pigment, uv - dy);
  vec4 laplacian = pL + pR + pU + pD - 4.0 * pC;
  vec4 diffused = advected + u_pigmentDiffusion * laplacian;

  fragColor = max(diffused, vec4(0.0));
}
`;
// Shared GLSL for the drain-boundary flux — identical text in the group
// and fluid transfer passes so both replay the same retain factor.
const drainChunk = `
  // --- Drain Boundaries ---
  // Detect if this cell is on an open boundary edge and apply drain
  float flux = 0.0;
  bool isBoundary = false;

  // Bottom edge (y == 1 in grid, pos.y ~1.5 in frag coords)
  if (u_edgeOpenBottom != 0 && pos.y < 2.5 && pos.y >= 1.5) {
    float outVel = -vel_v; // bottom edge: -v is outward (y=0 is bottom)
    if (outVel > 0.0) {
      flux = min(outVel * u_drainAdt, 1.0);
      isBoundary = true;
    }
  }
  // Top edge
  if (u_edgeOpenTop != 0 && pos.y > gridSize.y - 2.5 && pos.y <= gridSize.y - 1.5) {
    float outVel = vel_v; // top edge: +v is outward
    if (outVel > 0.0) {
      flux = min(outVel * u_drainAdt, 1.0);
      isBoundary = true;
    }
  }
  // Left edge
  if (u_edgeOpenLeft != 0 && pos.x < 2.5 && pos.x >= 1.5) {
    float outVel = -vel_u;
    if (outVel > 0.0) {
      flux = min(outVel * u_drainAdt, 1.0);
      isBoundary = true;
    }
  }
  // Right edge
  if (u_edgeOpenRight != 0 && pos.x > gridSize.x - 2.5 && pos.x <= gridSize.x - 1.5) {
    float outVel = vel_u;
    if (outVel > 0.0) {
      flux = min(outVel * u_drainAdt, 1.0);
      isBoundary = true;
    }
  }
`;
// v0.100 — transfer + evaporate, GROUP half: writes one plane group's
// pigment′ + deposit′ (2 attachments — always legal under the WebGL2
// minimum MAX_DRAW_BUFFERS = 4). The wet/pressure trajectory (drain →
// transfer gate → evaporate → dry fold) is replayed locally from the
// same inputs the fluid half reads, so the split pass computes exactly
// what the old fused MRT computed. Per-pigment constants arrive as the
// group's vec4 slice (unused lanes pad to density 0 / staining 1 /
// granulation 0 — both exchange terms vanish, zero stays exact zero).
const transferGroupFrag = `#version 300 es
precision highp float;

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform sampler2D u_pigment;    // this plane group's suspended pigment
uniform sampler2D u_deposit;    // this plane group's deposit
uniform sampler2D u_mask;       // (mask, 0, 0, 0)
uniform sampler2D u_paper;      // (paperH, 0, 0, 0)
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform int u_maskActive;
uniform float u_evaporationRate;  // 0.9988
uniform float u_maxPigment;       // 1.0
uniform float u_drainAdt;         // DT * 0.7

// Per-pigment constants — this group's vec4 slice
uniform vec4 u_density;
uniform vec4 u_staining;
uniform vec4 u_granulation;

// Edge drain flags
uniform int u_edgeOpenLeft;
uniform int u_edgeOpenRight;
uniform int u_edgeOpenTop;
uniform int u_edgeOpenBottom;

layout(location = 0) out vec4 out_pigment;
layout(location = 1) out vec4 out_deposit;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  vec2 gridSize = 1.0 / u_texelSize;

  vec4 fluid = texture(u_fluid, uv);
  vec4 pig = texture(u_pigment, uv);
  vec4 dep = texture(u_deposit, uv);
  float paperH = texture(u_paper, uv).r;

  float wet = fluid.w;
  float vel_u = fluid.x;
  float vel_v = fluid.y;
  vec4 g_val = pig;
  vec4 d_val = dep;
  float maskVal = texture(u_mask, uv).r;

  // Mask check — frozen cells pass through unchanged
  if (u_maskActive != 0 && maskVal > 0.1) {
    out_pigment = pig;
    out_deposit = dep;
    return;
  }
${drainChunk}
  if (isBoundary) {
    float retain = 1.0 - flux;
    g_val *= retain;
    d_val *= retain;
    wet *= retain;
  }

  // --- Transfer Pigment (only in wet cells) ---
  if (wet >= 0.04) {
    for (int k = 0; k < 4; k++) {
      float gi = g_val[k];
      float di = d_val[k];
      float den = u_density[k];
      float sta = u_staining[k];
      float gra = u_granulation[k];

      float hg = 1.0 - paperH * gra;
      float hu = 1.0 + (paperH - 1.0) * gra;

      float down = gi * hg * den;
      float up = di * hu * den / sta;

      down = max(down, 0.0);
      up = max(up, 0.0);

      // Cap so d doesn't exceed 1
      if (di + down > 1.0) down = max(1.0 - di, 0.0);
      if (gi + up > 1.0) up = max(1.0 - gi, 0.0);

      d_val[k] = di + down - up;
      g_val[k] = gi + up - down;
    }
  }

  // --- Evaporate ---
  wet *= u_evaporationRate;

  // When cell goes dry, dump suspended pigment to deposited
  if (wet < 0.025) {
    for (int k = 0; k < 4; k++) {
      float nd = d_val[k] + g_val[k];
      d_val[k] = min(nd, u_maxPigment);
      g_val[k] = 0.0;
    }
  }

  out_pigment = g_val;
  out_deposit = d_val;
}
`;
// v0.100 — transfer + evaporate, FLUID half: replays the same drain /
// evaporate / dry-fold wet trajectory and writes the new fluid state.
const transferFluidFrag = `#version 300 es
precision highp float;

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform sampler2D u_mask;       // (mask, 0, 0, 0)
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform int u_maskActive;
uniform float u_evaporationRate;
uniform float u_drainAdt;

uniform int u_edgeOpenLeft;
uniform int u_edgeOpenRight;
uniform int u_edgeOpenTop;
uniform int u_edgeOpenBottom;

out vec4 out_fluid;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  vec2 gridSize = 1.0 / u_texelSize;

  vec4 fluid = texture(u_fluid, uv);
  float wet = fluid.w;
  float pressure = fluid.z;
  float vel_u = fluid.x;
  float vel_v = fluid.y;
  float maskVal = texture(u_mask, uv).r;

  if (u_maskActive != 0 && maskVal > 0.1) {
    out_fluid = fluid;
    return;
  }
${drainChunk}
  if (isBoundary) {
    float retain = 1.0 - flux;
    wet *= retain;
    pressure *= retain;
  }

  // --- Evaporate ---
  wet *= u_evaporationRate;

  // When cell goes dry, velocity stops with it
  if (wet < 0.025) {
    wet = 0.0;
    vel_u = 0.0;
    vel_v = 0.0;
  }

  out_fluid = vec4(vel_u, vel_v, pressure, wet);
}
`;
// Shared GLSL for the v1.0 brush-mode texture multiplier — identical
// text in every brush pass so they replay the same gate.
const textureMulChunk = `
      // ── v1.0 textureMul — transliteration of textureMul() (verified) ──
      // v0.100 — gated off for rainbow stamps: the CPU rainbow branch
      // takes no texture modulation.
      float textureMul = 1.0;
      if (u_brushMode > 0 && !isRainbow) {
        float nval = texture(u_brushTexture, uv).r;            // SAME field as CPU
        if (paperWeight > 0.0) nval = nval * (1.0 - paperWeight) + texture(u_paper, uv).r * paperWeight;
        if (anisoK != 0.0 && (u_motionDir.x != 0.0 || u_motionDir.y != 0.0)) {
          float rInv = 1.0 / radius;
          float align = (dx * rInv) * u_motionDir.x + (dy * rInv) * u_motionDir.y;
          nval += anisoK * align * 0.05;
        }
        float lo = baseThresh - bandHalf;
        float hi = baseThresh + bandHalf;
        float t = (nval - lo) / max(1e-6, hi - lo);
        textureMul = t <= 0.0 ? 0.0 : t >= 1.0 ? 1.0 : t * t * (3.0 - 2.0 * t);
        if (bristleK > 0.0) {
          float r1 = float((cellIdx * 2654435761u) & 0xFFFFu) / 65535.0;  // matches CPU
          if (r1 < bristleK) textureMul = 0.0;
        }
        if (textureMul <= 0.0) continue;
      }
`;
// Shared GLSL prologue for the brush passes: per-mode constants + the
// per-cell bristle hash index (matches CPU i = py*GW + px).
const brushModeChunk = `
  // ── v1.0 per-mode constants (identical to modeConstants) ──
  float baseThresh = 0.5, bandHalf = 0.05, paperWeight = 0.0, anisoMul = 0.0, waterMult = 1.0;
  if (u_brushMode == 1) {        baseThresh = 0.4 + 0.25 * u_paperReject; bandHalf = 0.10; paperWeight = 0.55; anisoMul = 6.0;  waterMult = 1.0 - u_dryness * 0.85; }
  else if (u_brushMode == 2) {   baseThresh = 0.4 + 0.25 * u_paperReject; bandHalf = 0.06; paperWeight = 0.25; anisoMul = 12.0; waterMult = 1.0 - u_dryness * 0.85; }
  else if (u_brushMode == 3) {   baseThresh = 0.75; bandHalf = 0.12; paperWeight = 0.0; anisoMul = 0.0; waterMult = 1.0 - u_dryness * 0.3; }
  else if (u_brushMode == 4) {   baseThresh = 0.70; bandHalf = 0.03; paperWeight = 0.0; anisoMul = 0.0; waterMult = 1.0 - u_dryness * 0.5; }
  float anisoK   = u_dryness * u_anisotropy * anisoMul;
  float bristleK = u_dryness * u_bristleSkip;
  // Cell index for the per-index bristle hash (matches CPU i = py*GW + px).
  int gw = int(0.5 + 1.0 / u_texelSize.x);
  uint cellIdx = uint(int(gl_FragCoord.y) * gw + int(gl_FragCoord.x));
`;
// v0.100 — brush stamp, GROUP half: this plane group's pigment/deposit.
// Salt stamps update a LOCAL maskVal so later stamps' mask checks replay
// exactly as the fused pass did; the mask itself is written by the mask
// half. RAINBOW3 bakes the CH === 3 rainbow sentinel (pigment index 3)
// at compile time — at CH ≥ 4 index 3 is a real channel.
const makeBrushGroupFrag = (CH) => `#version 300 es
precision highp float;

// brush_stamp group half — TEXTURE-PARITY build (matches lib v1.0).
// Samples the SAME precomputed noise field the CPU uses (u_brushTexture)
// and the real paper field (u_paper); v1.0 deposit-multiplier math.

uniform sampler2D u_pigment;
uniform sampler2D u_deposit;
uniform sampler2D u_mask;
uniform vec2 u_texelSize;       // (1/GW, 1/GH)
uniform float u_maxPigment;

uniform sampler2D u_brushTexture;  // active mode's noise field (R), grid-res
uniform sampler2D u_paper;         // paper height (R) — already on the GPU

const int MAX_STAMPS = 32;
uniform int u_stampCount;
uniform vec4 u_stampPosRad[MAX_STAMPS];
uniform vec4 u_stampParams[MAX_STAMPS];
uniform vec4 u_rainbowWeights;
uniform int u_groupIndex;          // this pass's plane group

uniform int   u_brushMode;     // 0=wet,1=crayon,2=dryBrush,3=salt,4=splatter
uniform float u_dryness;
uniform float u_paperReject;
uniform float u_anisotropy;
uniform float u_bristleSkip;
uniform vec2  u_motionDir;

const bool RAINBOW3 = ${CH === 3 ? "true" : "false"};

layout(location = 0) out vec4 out_pigment;
layout(location = 1) out vec4 out_deposit;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;

  vec4 g_val = texture(u_pigment, uv);
  vec4 d_val = texture(u_deposit, uv);
  float maskVal = texture(u_mask, uv).r;
${brushModeChunk}
  for (int s = 0; s < MAX_STAMPS; s++) {
    if (s >= u_stampCount) break;
    vec4 posRad = u_stampPosRad[s];
    vec4 params = u_stampParams[s];
    float cx = posRad.x, cy = posRad.y, radius = posRad.z, strength = posRad.w;
    int brushType = int(params.w);

    float dx = pos.x - cx, dy = pos.y - cy;
    float d2 = dx * dx + dy * dy;
    if (d2 >= radius * radius) continue;
    float dist = sqrt(d2);
    float falloff = 1.0 - dist / radius;
    float f2 = falloff * falloff;

    if (maskVal > 0.1 && brushType != 3) continue;

    // v0.100 — dosing matches the CPU core's applyStamp exactly:
    // pigment deposits strength*f2 into g only; water lifts a FRACTION
    // of each channel's deposit (liftGain * clamp(strength) * f2, with
    // the CPU's 0.001 floor); lift blots 0.22*f2 (strength-free); paper
    // erases with keep = 1 - strength*f2.
    if (brushType == 0) {
      int pigIdx = int(params.x);
      bool isRainbow = RAINBOW3 && pigIdx == 3;
      vec4 weights = vec4(0.0);
      if (isRainbow) {
        if (u_groupIndex == 0) weights = u_rainbowWeights;
      } else {
        int rel = pigIdx - u_groupIndex * 4;
        if (rel >= 0 && rel < 4) weights[rel] = 1.0;
      }
${textureMulChunk}
      vec4 deposit = weights * (strength * f2 * textureMul);
      g_val = min(g_val + deposit, vec4(u_maxPigment));

    } else if (brushType == 1) {
      float liftGain = min(1.0, 0.18 * params.y / 0.55);
      float liftScale = clamp(strength, 0.0, 1.0);
      float liftFrac = liftGain * liftScale * f2;
      vec4 lift = d_val * liftFrac * vec4(greaterThanEqual(d_val, vec4(0.001)));
      d_val -= lift;
      g_val = min(g_val + lift, vec4(u_maxPigment));
    } else if (brushType == 2) {
      float keep = 1.0 - 0.22 * f2;
      g_val *= keep; d_val *= keep;
    } else if (brushType == 3) {
      maskVal = min(maskVal + falloff * strength, 1.0);
    } else if (brushType == 4) {
      float keep = max(0.0, 1.0 - strength * f2);
      g_val *= keep; d_val *= keep;
    }
  }

  out_pigment = g_val;
  out_deposit = d_val;
}
`;
// v0.100 — brush stamp, FLUID half: wet/pressure updates, replaying the
// same salt-mask evolution and textureMul gates as the group half.
const makeBrushFluidFrag = (CH) => `#version 300 es
precision highp float;

uniform sampler2D u_fluid;
uniform sampler2D u_mask;
uniform vec2 u_texelSize;

uniform sampler2D u_brushTexture;
uniform sampler2D u_paper;

const int MAX_STAMPS = 32;
uniform int u_stampCount;
uniform vec4 u_stampPosRad[MAX_STAMPS];
uniform vec4 u_stampParams[MAX_STAMPS];

uniform int   u_brushMode;
uniform float u_dryness;
uniform float u_paperReject;
uniform float u_anisotropy;
uniform float u_bristleSkip;
uniform vec2  u_motionDir;

const bool RAINBOW3 = ${CH === 3 ? "true" : "false"};

out vec4 out_fluid;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;

  vec4 fluid = texture(u_fluid, uv);
  float wet = fluid.w;
  float pressure = fluid.z;
  float maskVal = texture(u_mask, uv).r;
${brushModeChunk}
  for (int s = 0; s < MAX_STAMPS; s++) {
    if (s >= u_stampCount) break;
    vec4 posRad = u_stampPosRad[s];
    vec4 params = u_stampParams[s];
    float cx = posRad.x, cy = posRad.y, radius = posRad.z, strength = posRad.w;
    int brushType = int(params.w);
    float wetAmount = params.y, pressureAmount = params.z;

    float dx = pos.x - cx, dy = pos.y - cy;
    float d2 = dx * dx + dy * dy;
    if (d2 >= radius * radius) continue;
    float dist = sqrt(d2);
    float falloff = 1.0 - dist / radius;
    float f2 = falloff * falloff;

    if (maskVal > 0.1 && brushType != 3) continue;

    // v0.100 — wet/pressure match the CPU core's applyStamp: wet is
    // ADDITIVE with a cap of 1 (not max), gained by falloff for
    // pigment/rainbow/water and by f2 for paper; pressure gains by f2.
    if (brushType == 0) {
      bool isRainbow = RAINBOW3 && int(params.x) == 3;
${textureMulChunk}
      float wMul = (u_brushMode > 0 && !isRainbow) ? waterMult : 1.0;
      wet = min(wet + wetAmount * wMul * falloff * textureMul, 1.0);
      pressure += pressureAmount * wMul * f2 * textureMul;
    } else if (brushType == 1) {
      wet = min(wet + wetAmount * falloff, 1.0);
      pressure += pressureAmount * f2;
    } else if (brushType == 3) {
      maskVal = min(maskVal + falloff * strength, 1.0);
    } else if (brushType == 4) {
      wet = min(wet + wetAmount * f2, 1.0);
    }
  }

  out_fluid = vec4(fluid.xy, pressure, wet);
}
`;
// v0.100 — brush stamp, MASK half: only salt stamps touch the mask.
// Drawn only when the batch holds a salt stamp.
const brushMaskFrag = `#version 300 es
precision highp float;

uniform sampler2D u_mask;
uniform vec2 u_texelSize;

const int MAX_STAMPS = 32;
uniform int u_stampCount;
uniform vec4 u_stampPosRad[MAX_STAMPS];
uniform vec4 u_stampParams[MAX_STAMPS];

out vec4 out_mask;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  float maskVal = texture(u_mask, uv).r;

  for (int s = 0; s < MAX_STAMPS; s++) {
    if (s >= u_stampCount) break;
    vec4 posRad = u_stampPosRad[s];
    if (int(u_stampParams[s].w) != 3) continue;
    float radius = posRad.z, strength = posRad.w;
    float dx = pos.x - posRad.x, dy = pos.y - posRad.y;
    float d2 = dx * dx + dy * dy;
    if (d2 >= radius * radius) continue;
    float falloff = 1.0 - sqrt(d2) / radius;
    maskVal = min(maskVal + falloff * strength, 1.0);
  }

  out_mask = vec4(maskVal, 0.0, 0.0, 0.0);
}
`;
// v0.100 — glaze settle, GROUP half (generated per P). The shift/merge
// decision needs the ALL-channel sums sNew/sTop, so every deposit and
// top plane group binds as a dedicated sampler (P ≤ 3 keeps this far
// under the 16 guaranteed fragment units). Sums accumulate left-to-
// right, lane by lane — at CH = 3 the extra zero lanes add +0.0 in
// IEEE, so the totals are bit-identical to the old d.r + d.g + d.b.
// The arm is read-only here (its own texture now); the arm half below
// replays the same decision to update it.
const makeGlazeSettleGroupFrag = (P) => {
  let samplers = "";
  let sums = "";
  for (let p = 0; p < P; p++) {
    samplers += `uniform sampler2D u_depAll${p};\nuniform sampler2D u_topAll${p};\n`;
    sums +=
      `  { vec4 dv = texture(u_depAll${p}, uv); sNew = sNew + dv.r + dv.g + dv.b + dv.a; }\n` +
      `  { vec4 tv = texture(u_topAll${p}, uv); sTop = sTop + tv.r + tv.g + tv.b + tv.a; }\n`;
  }
  return `#version 300 es
precision highp float;

// glaze_settle.frag group half — v2.4 glaze layering, runs after the
// transfer passes. Mirrors settleGlazeCell / transferPigmentGlaze in
// washes-sim-core.js (the GPU releases one step later: after
// evaporation, not before the exchange). v2.5: every wet step also
// lodges deposit one-way into the top band (wet stain, u_stickK x the
// tooth factor 1 - paperH x granulation).

uniform sampler2D u_fluid;      // (u, v, pressure, wet)
uniform sampler2D u_deposit;    // this plane group's deposit
uniform sampler2D u_fixedBase;  // this plane group's base band
uniform sampler2D u_fixedTop;   // this plane group's top band
uniform sampler2D u_mask;       // (mask, 0, 0, 0)
uniform sampler2D u_arm;        // (arm, 0, 0, 0)
${samplers}uniform vec2 u_texelSize;
uniform int u_maskActive;
uniform vec4 u_reactK;          // per-pigment release share r_k (group slice)
uniform sampler2D u_paper;      // paper height (R) for the stain tooth
uniform vec4 u_stickK;          // v2.5: per-pigment wet stick rate W_k
uniform vec4 u_granulation;
uniform float u_shiftRatio;
uniform float u_minLayer;
uniform float u_fixedMax;

layout(location = 0) out vec4 out_deposit;
layout(location = 1) out vec4 out_fixedBase;
layout(location = 2) out vec4 out_fixedTop;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  float wet = texture(u_fluid, uv).w;
  vec4 dep = texture(u_deposit, uv);
  vec4 fb = texture(u_fixedBase, uv);
  vec4 ft = texture(u_fixedTop, uv);
  out_deposit = dep;
  out_fixedBase = fb;
  out_fixedTop = ft;
  if (u_maskActive != 0 && texture(u_mask, uv).r > 0.1) return;

  vec4 d = dep;
  vec4 base = fb;
  vec4 top = ft;
  float arm = texture(u_arm, uv).r;
  float sNew = 0.0;
  float sTop = 0.0;
${sums}  if (wet == 0.0) {
    if (sNew > 0.0) {
      if (sNew >= u_minLayer && sNew >= u_shiftRatio * sTop) {
        base = min(base + top, vec4(u_fixedMax));
        top = min(d, vec4(u_fixedMax));
      } else {
        top = min(top + d, vec4(u_fixedMax));
      }
      d = vec4(0.0);
    }
  } else if (wet >= 0.04) {
    if (arm > 0.5) {
      vec4 want = top * u_reactK;
      want = min(want, max(vec4(1.0) - d, vec4(0.0)));
      top -= want;
      d += want;
    }
    // v2.5 wet stain: deposit lodges one-way in the top band, scaled by
    // the deposition tooth factor hg (mirrors transferPigmentGlaze).
    vec4 hg = vec4(1.0) - texture(u_paper, uv).r * u_granulation;
    vec4 amt = min(d * u_stickK * hg, max(vec4(u_fixedMax) - top, vec4(0.0)));
    top += amt;
    d -= amt;
  }
  out_deposit = d;
  out_fixedBase = base;
  out_fixedTop = top;
}
`;
};
// v0.100 — glaze settle, ARM half: replays the settle decision on the
// same pre-pass state and writes the new arm flag.
const makeGlazeArmFrag = () => `#version 300 es
precision highp float;

uniform sampler2D u_fluid;
uniform sampler2D u_mask;
uniform sampler2D u_arm;
uniform vec2 u_texelSize;
uniform int u_maskActive;

out vec4 out_arm;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  float arm = texture(u_arm, uv).r;
  out_arm = vec4(arm, 0.0, 0.0, 0.0);
  if (u_maskActive != 0 && texture(u_mask, uv).r > 0.1) return;
  float wet = texture(u_fluid, uv).w;
  // Mirrors the fused settle: a dry cell always arms (whether or not
  // anything settled); the first wet step past the release disarms.
  if (wet == 0.0) {
    arm = 1.0;
  } else if (wet >= 0.04) {
    if (arm > 0.5) arm = 0.0;
  }
  out_arm = vec4(arm, 0.0, 0.0, 0.0);
}
`;
// v0.100 — glaze brush, GROUP half. Everything here is channel-local
// (vec4 lane math), so each plane group runs independently; the mask is
// the post-brush value (constant through the stamp loop, as in the
// fused pass) and the arm is untouched.
const glazeBrushFrag = `#version 300 es
precision highp float;

// glaze_brush.frag — v2.4 glaze layering, runs after the brush passes
// when the batch holds water (1), lift (2), paper (4) or — v2.5, with
// the scrub knob on — pigment/rainbow (0) stamps. Applies those stamps
// to the dried bands with the CPU core's FRACTIONAL semantics
// (scrubFixedCell / removeFixedCell / the paper keep): water (frac =
// f2 * min(strength, 1) * liftGain, liftGain recovered from wetAmount =
// 0.55 * waterLoad as paintAt derives it) first picks up u_pickup *
// frac of g, then loosens frac * u_scrubK * t/(t + u_stain) of the
// bands, top first; u_pickup of that leaves with the brush and the rest
// joins g within its cap; lift blots 0.22 * f2 * u_fixedLiftK off the
// sheet; paper erases with keep = 1 - strength * f2. v2.5
// pigment/rainbow (0): frac = f2 x min(strength, 1) x u_pigmentScrub x
// textureMul, pickup 0 — all loosened band pigment joins g. NOTE the
// GPU applies all deposits (brush pass) then all scrubs (this pass);
// the CPU interleaves per stamp — they only diverge via the g-room
// clamp near MAX_PIGMENT (accepted, conservative: the overflow stays
// dried).

uniform sampler2D u_pigment;    // this plane group, post-brush
uniform sampler2D u_mask;       // (mask, 0, 0, 0) — post-brush
uniform sampler2D u_fixedBase;  // this plane group's base band
uniform sampler2D u_fixedTop;   // this plane group's top band
uniform vec2 u_texelSize;
uniform float u_maxPigment;
uniform vec4 u_fixedLiftK;
uniform vec4 u_scrubK;         // water brush: GLAZE_SCRUB x scrub liftability
uniform float u_pickup;        // GLAZE_PICKUP
uniform float u_stain;         // GLAZE_STAIN
uniform float u_pigmentScrub;  // v2.5: PIGMENT_SCRUB x the scrub knob

uniform sampler2D u_brushTexture;  // v2.5: active mode noise field (R)
uniform sampler2D u_paper;         // v2.5: paper height (R)
uniform int   u_brushMode;
uniform float u_dryness;
uniform float u_paperReject;
uniform float u_anisotropy;
uniform float u_bristleSkip;
uniform vec2  u_motionDir;

const int MAX_STAMPS = 32;
uniform int u_stampCount;
uniform vec4 u_stampPosRad[MAX_STAMPS];
uniform vec4 u_stampParams[MAX_STAMPS];

layout(location = 0) out vec4 out_pigment;
layout(location = 1) out vec4 out_fixedBase;
layout(location = 2) out vec4 out_fixedTop;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 pos = gl_FragCoord.xy;
  vec4 pig = texture(u_pigment, uv);
  float maskVal = texture(u_mask, uv).r;
  vec4 fb = texture(u_fixedBase, uv);
  vec4 ft = texture(u_fixedTop, uv);
  vec4 g = pig;
  vec4 base = fb;
  vec4 top = ft;

  // v2.5 — pigment scrub: same mode constants + bristle hash as brush_stamp
  float baseThresh = 0.5, bandHalf = 0.05, paperWeight = 0.0, anisoMul = 0.0;
  if (u_brushMode == 1) {        baseThresh = 0.4 + 0.25 * u_paperReject; bandHalf = 0.10; paperWeight = 0.55; anisoMul = 6.0; }
  else if (u_brushMode == 2) {   baseThresh = 0.4 + 0.25 * u_paperReject; bandHalf = 0.06; paperWeight = 0.25; anisoMul = 12.0; }
  else if (u_brushMode == 3) {   baseThresh = 0.75; bandHalf = 0.12; paperWeight = 0.0; anisoMul = 0.0; }
  else if (u_brushMode == 4) {   baseThresh = 0.70; bandHalf = 0.03; paperWeight = 0.0; anisoMul = 0.0; }
  float anisoK   = u_dryness * u_anisotropy * anisoMul;
  float bristleK = u_dryness * u_bristleSkip;
  int gw = int(0.5 + 1.0 / u_texelSize.x);
  uint cellIdx = uint(int(gl_FragCoord.y) * gw + int(gl_FragCoord.x));

  for (int s = 0; s < MAX_STAMPS; s++) {
    if (s >= u_stampCount) break;
    if (maskVal > 0.1) break;
    vec4 posRad = u_stampPosRad[s];
    vec4 params = u_stampParams[s];
    int brushType = int(params.w);
    if (brushType == 3) continue;
    float radius = posRad.z, strength = posRad.w;
    float dx = pos.x - posRad.x, dy = pos.y - posRad.y;
    float d2 = dx * dx + dy * dy;
    if (d2 >= radius * radius) continue;
    float falloff = 1.0 - sqrt(d2) / radius;
    float f2 = falloff * falloff;

    if (brushType == 0) {
      if (u_pigmentScrub <= 0.0) continue;
      float textureMul = 1.0;
      if (u_brushMode > 0) {
        float nval = texture(u_brushTexture, uv).r;
        if (paperWeight > 0.0) nval = nval * (1.0 - paperWeight) + texture(u_paper, uv).r * paperWeight;
        if (anisoK != 0.0 && (u_motionDir.x != 0.0 || u_motionDir.y != 0.0)) {
          float rInv = 1.0 / radius;
          float align = (dx * rInv) * u_motionDir.x + (dy * rInv) * u_motionDir.y;
          nval += anisoK * align * 0.05;
        }
        float lo = baseThresh - bandHalf;
        float hi = baseThresh + bandHalf;
        float t = (nval - lo) / max(1e-6, hi - lo);
        textureMul = t <= 0.0 ? 0.0 : t >= 1.0 ? 1.0 : t * t * (3.0 - 2.0 * t);
        if (bristleK > 0.0) {
          float r1 = float((cellIdx * 2654435761u) & 0xFFFFu) / 65535.0;
          if (r1 < bristleK) textureMul = 0.0;
        }
        if (textureMul <= 0.0) continue;
      }
      float frac = f2 * min(strength, 1.0) * u_pigmentScrub * textureMul;
      if (frac <= 0.0) continue;
      vec4 fr = min(vec4(frac) * u_scrubK, vec4(1.0));
      vec4 tot = top + base;
      vec4 amt = tot * fr * (tot / (tot + vec4(u_stain)));
      amt = min(amt, max(vec4(u_maxPigment) - g, vec4(0.0)));
      vec4 fromTop = min(amt, top);
      top -= fromTop;
      base = max(base - (amt - fromTop), vec4(0.0));
      g += amt;
    } else if (brushType == 1) {
      float liftGain = min(1.0, 0.18 * params.y / 0.55);
      float frac = f2 * min(strength, 1.0) * liftGain;
      float pk = min(u_pickup * frac, 1.0);
      g -= g * pk;
      vec4 fr = min(vec4(frac) * u_scrubK, vec4(1.0));
      vec4 tot = top + base;
      vec4 amt = tot * fr * (tot / (tot + vec4(u_stain)));
      vec4 keep = amt * (1.0 - u_pickup);
      vec4 room = max(vec4(u_maxPigment) - g, vec4(0.0));
      vec4 over = vec4(greaterThan(keep, room));
      keep = mix(keep, room, over);
      amt = mix(amt, room / (1.0 - u_pickup), over);
      vec4 fromTop = min(amt, top);
      top -= fromTop;
      base = max(base - (amt - fromTop), vec4(0.0));
      g += keep;
    } else if (brushType == 2) {
      vec4 fr = min(vec4(0.22 * f2) * u_fixedLiftK, vec4(1.0));
      vec4 amt = (top + base) * fr;
      vec4 fromTop = min(amt, top);
      top -= fromTop;
      base = max(base - (amt - fromTop), vec4(0.0));
    } else {
      float keep = max(0.0, 1.0 - strength * f2);
      top *= keep;
      base *= keep;
    }
  }
  out_pigment = g;
  out_fixedBase = base;
  out_fixedTop = top;
}
`;
const copyTextureFrag = `#version 300 es
precision highp float;

uniform sampler2D u_source;
uniform vec2 u_texelSize;

out vec4 fragColor;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  fragColor = texture(u_source, uv);
}
`;
// ─── Constants ────────────────────────────────────────────────────────────────
const MAX_STAMPS_PER_FRAME = 32;
// ─── Helpers ──────────────────────────────────────────────────────────────────
function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`Shader compile error:\n${log}\n\nSource:\n${source.slice(0, 300)}`);
    }
    return shader;
}
function linkProgram(gl, vs, fs) {
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(prog);
        gl.deleteProgram(prog);
        throw new Error(`Program link error:\n${log}`);
    }
    return prog;
}
function createProgram(gl, vertSrc, fragSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    const prog = linkProgram(gl, vs, fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
}
function createFloat32Texture(gl, width, height, data, filter = gl.NEAREST) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    return tex;
}
function createFBO(gl, colorAttachments) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const drawBuffers = [];
    for (let i = 0; i < colorAttachments.length; i++) {
        const attachment = gl.COLOR_ATTACHMENT0 + i;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, colorAttachments[i], 0);
        drawBuffers.push(attachment);
    }
    gl.drawBuffers(drawBuffers);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Framebuffer incomplete: 0x${status.toString(16)}`);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
}
// ─── Init ─────────────────────────────────────────────────────────────────────
function initGpuSim(gl, GW, GH, CH) {
    CH = (CH | 0) > 0 ? CH | 0 : 3;
    const P = Math.max(1, Math.ceil(CH / 4));
    // Ensure required extensions
    const extFloat = gl.getExtension("EXT_color_buffer_float");
    if (!extFloat) {
        throw new Error("EXT_color_buffer_float not available — cannot render to float textures");
    }
    gl.getExtension("OES_texture_float_linear");
    const texelSize = [1.0 / GW, 1.0 / GH];
    const N = GW * GH;
    // ─── Per-pigment constants, padded to vec4 plane groups ───────────────
    // Unused lanes: density 0 / staining 1 / granulation 0 — both exchange
    // terms vanish (up divides by staining, so it pads to 1, not 0) and an
    // exact zero stays exact zero through every pass.
    function padGroups(arr, fill) {
        const out = new Float32Array(P * 4).fill(fill);
        if (arr) for (let k = 0; k < Math.min(CH, arr.length); k++) out[k] = +arr[k] || 0;
        return out;
    }
    // ─── Create textures ──────────────────────────────────────────────────
    const textures = [];
    let glaze = null;
    let glazeOn = false;
    function makeTex(filter = gl.NEAREST) {
        const tex = createFloat32Texture(gl, GW, GH, null, filter);
        textures.push(tex);
        return tex;
    }
    function makeGroupTexArray() {
        const arr = [];
        for (let p = 0; p < P; p++) arr.push(makeTex());
        return arr;
    }
    const fluidTex = { A: makeTex(), B: makeTex() };
    // v7 — pigment textures NEAREST; bilinear advection sampling is manual
    // in advect_semilag (deterministic across GPUs regardless of
    // OES_texture_float_linear availability).
    const pigmentTex = { A: makeGroupTexArray(), B: makeGroupTexArray() };
    const depositTex = { A: makeGroupTexArray(), B: makeGroupTexArray() };
    // v0.100 — mask in its own texture (was deposit.a)
    const maskTex = { A: makeTex(), B: makeTex() };
    const paper = makeTex();
    const brushTex = makeTex(); // v1.0.1 — uploaded noise field for texture brushes
    const blurTmp = makeTex();
    const blurTmp2 = makeTex();
    const binarizeTex = makeTex();
    // ─── FBOs ─────────────────────────────────────────────────────────────
    const fluidFbo = { A: createFBO(gl, [fluidTex.A]), B: createFBO(gl, [fluidTex.B]) };
    const maskFbo = { A: createFBO(gl, [maskTex.A]), B: createFBO(gl, [maskTex.B]) };
    // Per (group, side): [pigment, deposit] MRT for brush + transfer,
    // and a pigment-only FBO for advection.
    const groupFbo = { A: [], B: [] };
    const pigmentFbo = { A: [], B: [] };
    const depositFbo = { A: [], B: [] };
    for (const s of ["A", "B"]) {
        for (let p = 0; p < P; p++) {
            groupFbo[s].push(createFBO(gl, [pigmentTex[s][p], depositTex[s][p]]));
            pigmentFbo[s].push(createFBO(gl, [pigmentTex[s][p]]));
            depositFbo[s].push(createFBO(gl, [depositTex[s][p]]));
        }
    }
    const fboBinarize = createFBO(gl, [binarizeTex]);
    const fboBlurTmp = createFBO(gl, [blurTmp]);
    const fboBlurTmp2 = createFBO(gl, [blurTmp2]);
    // ─── Compile programs ─────────────────────────────────────────────────
    const progDiffuseWet = createProgram(gl, fullscreenVert, diffuseWetFrag);
    const progBinarize = createProgram(gl, fullscreenVert, binarizeEdgeFrag);
    const progBlurH = createProgram(gl, fullscreenVert, blurHFrag);
    const progBlurV = createProgram(gl, fullscreenVert, blurVFrag);
    const progEdgeApply = createProgram(gl, fullscreenVert, edgeApplyFrag);
    const progVelocity = createProgram(gl, fullscreenVert, updateVelocityFrag);
    const progAdvect = createProgram(gl, fullscreenVert, advectSemilagFrag);
    const progTransferGroup = createProgram(gl, fullscreenVert, transferGroupFrag);
    const progTransferFluid = createProgram(gl, fullscreenVert, transferFluidFrag);
    const progBrushGroup = createProgram(gl, fullscreenVert, makeBrushGroupFrag(CH));
    const progBrushFluid = createProgram(gl, fullscreenVert, makeBrushFluidFrag(CH));
    const progBrushMask = createProgram(gl, fullscreenVert, brushMaskFrag);
    const progCopy = createProgram(gl, fullscreenVert, copyTextureFrag);
    const programs = [
        progDiffuseWet, progBinarize, progBlurH, progBlurV, progEdgeApply,
        progVelocity, progAdvect, progTransferGroup, progTransferFluid,
        progBrushGroup, progBrushFluid, progBrushMask, progCopy,
    ];
    // ─── Fullscreen VAO (empty — vertex shader uses gl_VertexID) ──────────
    const vao = gl.createVertexArray();
    const uniformCache = new Map();
    function getUniforms(prog) {
        let cache = uniformCache.get(prog);
        if (!cache) {
            cache = {};
            const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
            for (let i = 0; i < count; i++) {
                const info = gl.getActiveUniform(prog, i);
                if (info) {
                    // For arrays, getUniformLocation needs the base name
                    const name = info.name.replace(/\[0\]$/, "");
                    cache[name] = gl.getUniformLocation(prog, info.name);
                    // Also cache array entries we use
                    if (info.size > 1) {
                        for (let j = 0; j < info.size; j++) {
                            const arrName = `${name}[${j}]`;
                            cache[arrName] = gl.getUniformLocation(prog, arrName);
                        }
                    }
                }
            }
            uniformCache.set(prog, cache);
        }
        return cache;
    }
    // ─── Draw dispatch ────────────────────────────────────────────────────
    function draw() {
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function useProgram(prog) {
        gl.useProgram(prog);
        return getUniforms(prog);
    }
    // v0.100 — per-pass explicit binding (replaces the pinned-unit scheme,
    // which P = 3 group textures would push past the 16 guaranteed
    // fragment units).
    function bindTex(u, name, unit, tex) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (u[name] != null) gl.uniform1i(u[name], unit);
    }
    function target(fbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, GW, GH);
    }
    function copyTexture(srcTex, dstFbo) {
        target(dstFbo);
        const u = useProgram(progCopy);
        bindTex(u, "u_source", 0, srcTex);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        draw();
    }
    // Side alignment — an MRT pass that bundles two fields in one FBO
    // (pigment+deposit, deposit+bands, pigment+bands) needs them on a
    // COMMON side, or the write side would alias one of its own inputs
    // (sampling a texture attached to the target FBO is undefined).
    // Copies are NEAREST same-size draws: bitwise exact.
    function alignDepositTo(s) {
        if (side.deposit === s) return;
        for (let p = 0; p < P; p++) copyTexture(depositTex[side.deposit][p], depositFbo[s][p]);
        side.deposit = s;
    }
    function alignBandsTo(s) {
        if (!glaze || side.band === s) return;
        for (let p = 0; p < P; p++) {
            copyTexture(glaze.base[side.band][p], glaze.baseFbo[s][p]);
            copyTexture(glaze.top[side.band][p], glaze.topFbo[s][p]);
        }
        side.band = s;
    }
    // ─── Side pointers ────────────────────────────────────────────────────
    // Which side (A/B) holds the authoritative copy of each field. Passes
    // read the current side and write the other, then the pointer flips —
    // no alignment copies (every pass names its own inputs now).
    const side = { fluid: "A", pigment: "A", deposit: "A", mask: "A", arm: "A", band: "A" };
    const other = (s) => (s === "A" ? "B" : "A");
    // Brush stamp queue
    let pendingStamps = [];
    // ─── Rainbow weights (CPU-computed, uploaded per-frame) ───────────────
    // brush_stamp reads u_rainbowWeights when a stamp's pigIdx == 3 at
    // CH === 3 (the sentinel only exists there), producing a smoothly
    // mixed RGB deposit.
    const rainbowWeights = [1, 0, 0, 0];
    function setRainbowWeights(w0, w1, w2) {
        rainbowWeights[0] = w0;
        rainbowWeights[1] = w1;
        rainbowWeights[2] = w2;
    }
    // v4 — Brush-mode parameters consumed by the brush passes' pigment
    // branches. washes.js calls setBrushMode() before each pigment stamp.
    // Mode codes: 0=wet, 1=crayon, 2=dryBrush, 3=salt, 4=splatter.
    const brushModeState = {
        mode: 0,
        dryness: 0,
        paperReject: 0.5,
        anisotropy: 0.5,
        bristleSkip: 0.3,
        motionDirX: 0,
        motionDirY: 0,
    };
    // v1.0.1 — upload the active mode's CPU noise field so the brush shader
    // samples the SAME field as the CPU instead of synthesizing procedural
    // noise. field: Float32Array(GW*GH) in [0,1]. Packed into R of an RGBA32F
    // texture (matches makeTex); G/B/A unused.
    function setBrushTexture(field, w, h) {
        const n = GW * GH;
        if (!field || field.length < n) return;
        const rgba = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) rgba[i * 4] = field[i];
        gl.bindTexture(gl.TEXTURE_2D, brushTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GW, GH, 0, gl.RGBA, gl.FLOAT, rgba);
    }
    function setBrushMode(mode, dryness, paperReject, anisotropy, bristleSkip, motionDirX, motionDirY) {
        brushModeState.mode = mode | 0;
        brushModeState.dryness = +dryness || 0;
        brushModeState.paperReject = +paperReject || 0;
        brushModeState.anisotropy = +anisotropy || 0;
        brushModeState.bristleSkip = +bristleSkip || 0;
        brushModeState.motionDirX = +motionDirX || 0;
        brushModeState.motionDirY = +motionDirY || 0;
    }
    // ─── v2.4 glaze layering (lazy) ───────────────────────────────────────
    // Created by setLayering('glaze') — the mixed-mode path never compiles
    // these programs or allocates these textures.
    function ensureGlazeResources() {
        if (glaze)
            return;
        const base = { A: makeGroupTexArray(), B: makeGroupTexArray() };
        const top = { A: makeGroupTexArray(), B: makeGroupTexArray() };
        const arm = { A: makeTex(), B: makeTex() };
        const progSettle = createProgram(gl, fullscreenVert, makeGlazeSettleGroupFrag(P));
        const progArm = createProgram(gl, fullscreenVert, makeGlazeArmFrag());
        const progBrushF = createProgram(gl, fullscreenVert, glazeBrushFrag);
        programs.push(progSettle, progArm, progBrushF);
        // Settle MRT per (group, side): [deposit, base, top]; glaze brush
        // MRT per (group, side): [pigment, base, top].
        const settleFbo = { A: [], B: [] };
        const brushFbo = { A: [], B: [] };
        const baseFbo = { A: [], B: [] };
        const topFbo = { A: [], B: [] };
        for (const s of ["A", "B"]) {
            for (let p = 0; p < P; p++) {
                settleFbo[s].push(createFBO(gl, [depositTex[s][p], base[s][p], top[s][p]]));
                brushFbo[s].push(createFBO(gl, [pigmentTex[s][p], base[s][p], top[s][p]]));
                baseFbo[s].push(createFBO(gl, [base[s][p]]));
                topFbo[s].push(createFBO(gl, [top[s][p]]));
            }
        }
        const armFbo = { A: createFBO(gl, [arm.A]), B: createFBO(gl, [arm.B]) };
        glaze = { base, top, arm, progSettle, progArm, progBrushF, settleFbo, brushFbo, baseFbo, topFbo, armFbo };
    }
    function setLayering(mode) {
        if (mode === "glaze") {
            ensureGlazeResources();
            glazeOn = true;
        }
        else {
            glazeOn = false;
        }
    }
    // The paused-with-input path flushes stamps without a step(): remember
    // the last params' scrub constants for it.
    let lastFixedLiftK = padGroups(null, 0.5);
    let lastScrubK = padGroups(null, 1.2), lastPickup = 0.7, lastStain = 0.015;
    let lastPigmentScrub = 0;
    // ─── Shared uniform helpers ───────────────────────────────────────────
    function setStampUniforms(u, stamps) {
        const count = Math.min(stamps.length, MAX_STAMPS_PER_FRAME);
        gl.uniform1i(u["u_stampCount"], count);
        for (let i = 0; i < count; i++) {
            const st = stamps[i];
            const posRadLoc = u[`u_stampPosRad[${i}]`];
            const paramsLoc = u[`u_stampParams[${i}]`];
            if (posRadLoc)
                gl.uniform4f(posRadLoc, st.cx, st.cy, st.radius, st.strength);
            if (paramsLoc)
                gl.uniform4f(paramsLoc, st.pigmentIdx, st.wetAmount, st.pressureAmount, st.brushType);
        }
    }
    function setBrushModeUniforms(u) {
        gl.uniform1i(u["u_brushMode"], brushModeState.mode);
        gl.uniform1f(u["u_dryness"], brushModeState.dryness);
        gl.uniform1f(u["u_paperReject"], brushModeState.paperReject);
        gl.uniform1f(u["u_anisotropy"], brushModeState.anisotropy);
        gl.uniform1f(u["u_bristleSkip"], brushModeState.bristleSkip);
        gl.uniform2f(u["u_motionDir"], brushModeState.motionDirX, brushModeState.motionDirY);
    }
    function setEdgeOpenUniforms(u, params) {
        gl.uniform1i(u["u_edgeOpenLeft"], params.edgeOpen.left ? 1 : 0);
        gl.uniform1i(u["u_edgeOpenRight"], params.edgeOpen.right ? 1 : 0);
        gl.uniform1i(u["u_edgeOpenTop"], params.edgeOpen.top ? 1 : 0);
        gl.uniform1i(u["u_edgeOpenBottom"], params.edgeOpen.bottom ? 1 : 0);
    }
    function uniform4Group(u, name, flat, p) {
        gl.uniform4f(u[name], flat[p * 4], flat[p * 4 + 1], flat[p * 4 + 2], flat[p * 4 + 3]);
    }
    // ─── Pass implementations ─────────────────────────────────────────────
    function passDiffuseWet(params) {
        target(fluidFbo[other(side.fluid)]);
        const u = useProgram(progDiffuseWet);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_mask", 1, maskTex[side.mask]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1f(u["u_wetDiffusion"], params.wetDiffusion);
        gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
        draw();
        side.fluid = other(side.fluid);
    }
    function passEdgeDarkening(params) {
        // Step 1: Binarize wet from current fluid -> binarizeTex
        target(fboBinarize);
        let u = useProgram(progBinarize);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        draw();
        // Step 2: Blur small — H: binarize -> blurTmp2, V: blurTmp2 -> blurTmp
        target(fboBlurTmp2);
        u = useProgram(progBlurH);
        bindTex(u, "u_source", 0, binarizeTex);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_radius"], params.edgeKernel);
        draw();
        target(fboBlurTmp);
        u = useProgram(progBlurV);
        bindTex(u, "u_source", 0, blurTmp2);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_radius"], params.edgeKernel);
        draw();
        // Step 3: Blur large — H: binarize -> blurTmp2, V: blurTmp2 -> binarize
        // (binarize is reused as the large-blur output; the binary isn't
        // needed any more)
        target(fboBlurTmp2);
        u = useProgram(progBlurH);
        bindTex(u, "u_source", 0, binarizeTex);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_radius"], params.edgeKernelLarge);
        draw();
        target(fboBinarize);
        u = useProgram(progBlurV);
        bindTex(u, "u_source", 0, blurTmp2);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_radius"], params.edgeKernelLarge);
        draw();
        // Step 4: Apply — reads current fluid + blurTmp (small) + binarize
        // (large), writes the other fluid side
        target(fluidFbo[other(side.fluid)]);
        u = useProgram(progEdgeApply);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_blurSmall", 1, blurTmp);
        bindTex(u, "u_blurLarge", 2, binarizeTex);
        bindTex(u, "u_mask", 3, maskTex[side.mask]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1f(u["u_edgeEta"], params.edgeEta);
        gl.uniform1f(u["u_edgeWetActive"], params.edgeWetActive);
        gl.uniform1f(u["u_edgeWetOff"], params.edgeWetOff);
        gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
        draw();
        side.fluid = other(side.fluid);
    }
    function passVelocity(params) {
        target(fluidFbo[other(side.fluid)]);
        const u = useProgram(progVelocity);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_paper", 1, paper);
        bindTex(u, "u_mask", 2, maskTex[side.mask]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1f(u["u_DT"], params.DT);
        gl.uniform1f(u["u_viscosity"], params.viscosity);
        gl.uniform1f(u["u_drag"], params.drag);
        gl.uniform1f(u["u_paperTilt"], params.paperTilt);
        gl.uniform1f(u["u_velClamp"], params.velClamp);
        gl.uniform1f(u["u_pressureDecay"], params.pressureDecay);
        gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
        gl.uniform1i(u["u_gravityMode"], params.gravityMode);
        gl.uniform2f(u["u_gravityBias"], params.gravityBias[0], params.gravityBias[1]);
        gl.uniform1f(u["u_gravityStrength"], params.gravityStrength);
        gl.uniform2f(u["u_gridCenter"], (GW - 1) / 2, (GH - 1) / 2);
        setEdgeOpenUniforms(u, params);
        draw();
        side.fluid = other(side.fluid);
    }
    function passAdvect(params) {
        const from = side.pigment, to = other(side.pigment);
        for (let p = 0; p < P; p++) {
            target(pigmentFbo[to][p]);
            const u = useProgram(progAdvect);
            bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
            bindTex(u, "u_pigment", 1, pigmentTex[from][p]);
            bindTex(u, "u_mask", 2, maskTex[side.mask]);
            gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
            gl.uniform1f(u["u_adt"], params.DT * 0.7);
            gl.uniform1f(u["u_pigmentDiffusion"], params.pigmentDiffusion);
            gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
            setEdgeOpenUniforms(u, params);
            draw();
        }
        side.pigment = to;
    }
    function passTransfer(params) {
        const density = padGroups(params.pigDensity, 0);
        const staining = padGroups(params.pigStaining, 1);
        const granulation = padGroups(params.pigGranulation, 0);
        const evap = params.dryingPaused ? 1.0 : params.evaporationRate;
        // Advection moved pigment without deposit — bring deposit onto the
        // pigment side so the group MRT can write the other side cleanly.
        alignDepositTo(side.pigment);
        const pigFrom = side.pigment, depFrom = side.deposit;
        const to = other(side.pigment); // pigment and deposit move together here
        for (let p = 0; p < P; p++) {
            target(groupFbo[to][p]);
            const u = useProgram(progTransferGroup);
            bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
            bindTex(u, "u_pigment", 1, pigmentTex[pigFrom][p]);
            bindTex(u, "u_deposit", 2, depositTex[depFrom][p]);
            bindTex(u, "u_mask", 3, maskTex[side.mask]);
            bindTex(u, "u_paper", 4, paper);
            gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
            gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
            gl.uniform1f(u["u_evaporationRate"], evap);
            gl.uniform1f(u["u_maxPigment"], params.maxPigment);
            gl.uniform1f(u["u_drainAdt"], params.DT * 0.7);
            uniform4Group(u, "u_density", density, p);
            uniform4Group(u, "u_staining", staining, p);
            uniform4Group(u, "u_granulation", granulation, p);
            setEdgeOpenUniforms(u, params);
            draw();
        }
        // Fluid half — same drain/evaporate/dry-fold trajectory
        target(fluidFbo[other(side.fluid)]);
        const u = useProgram(progTransferFluid);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_mask", 1, maskTex[side.mask]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
        gl.uniform1f(u["u_evaporationRate"], evap);
        gl.uniform1f(u["u_drainAdt"], params.DT * 0.7);
        setEdgeOpenUniforms(u, params);
        draw();
        side.pigment = to;
        side.deposit = to;
        side.fluid = other(side.fluid);
    }
    function passGlazeSettle(params) {
        const reactK = padGroups(params.pigReactK, 0);
        const stickK = padGroups(params.pigStickK, 0);
        const granulation = padGroups(params.pigGranulation, 0);
        alignBandsTo(side.deposit);
        const depFrom = side.deposit, bandFrom = side.band;
        const to = other(side.deposit); // deposit and bands move together
        for (let p = 0; p < P; p++) {
            target(glaze.settleFbo[to][p]);
            const u = useProgram(glaze.progSettle);
            bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
            bindTex(u, "u_deposit", 1, depositTex[depFrom][p]);
            bindTex(u, "u_fixedBase", 2, glaze.base[bandFrom][p]);
            bindTex(u, "u_fixedTop", 3, glaze.top[bandFrom][p]);
            bindTex(u, "u_mask", 4, maskTex[side.mask]);
            bindTex(u, "u_arm", 5, glaze.arm[side.arm]);
            bindTex(u, "u_paper", 6, paper);
            let unit = 7;
            for (let q = 0; q < P; q++) {
                bindTex(u, `u_depAll${q}`, unit++, depositTex[depFrom][q]);
                bindTex(u, `u_topAll${q}`, unit++, glaze.top[bandFrom][q]);
            }
            gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
            gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
            uniform4Group(u, "u_reactK", reactK, p);
            uniform4Group(u, "u_stickK", stickK, p);
            uniform4Group(u, "u_granulation", granulation, p);
            gl.uniform1f(u["u_shiftRatio"], params.glazeShiftRatio != null ? params.glazeShiftRatio : 0.08);
            gl.uniform1f(u["u_minLayer"], params.glazeMinLayer != null ? params.glazeMinLayer : 0.004);
            gl.uniform1f(u["u_fixedMax"], params.glazeFixedMax != null ? params.glazeFixedMax : 1.0);
            draw();
        }
        // Arm half — replays the decision on the same pre-pass state
        target(glaze.armFbo[other(side.arm)]);
        const u = useProgram(glaze.progArm);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_mask", 1, maskTex[side.mask]);
        bindTex(u, "u_arm", 2, glaze.arm[side.arm]);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        gl.uniform1i(u["u_maskActive"], params.maskActive ? 1 : 0);
        draw();
        side.deposit = to;
        side.band = to;
        side.arm = other(side.arm);
    }
    function passGlazeBrush(stamps, params) {
        // v2.5 — pigment/rainbow stamps also scrub, but only when the knob
        // is on: the gate keeps mixed mode / scrub(0) at zero extra cost.
        const ps = params && params.glazePigmentScrub != null
            ? params.glazePigmentScrub : lastPigmentScrub;
        let any = false;
        for (let i = 0; i < stamps.length; i++) {
            const t = stamps[i].brushType;
            if (t === 1 || t === 2 || t === 4 || (t === 0 && ps > 0)) {
                any = true;
                break;
            }
        }
        if (!any)
            return;
        const liftK = params && params.pigFixedLiftK ? padGroups(params.pigFixedLiftK, 0) : lastFixedLiftK;
        const scrubK = params && params.pigScrubK ? padGroups(params.pigScrubK, 0) : lastScrubK;
        alignBandsTo(side.pigment);
        const pigFrom = side.pigment, bandFrom = side.band;
        const to = other(side.pigment); // pigment and bands move together
        for (let p = 0; p < P; p++) {
            target(glaze.brushFbo[to][p]);
            const u = useProgram(glaze.progBrushF);
            bindTex(u, "u_pigment", 0, pigmentTex[pigFrom][p]);
            bindTex(u, "u_mask", 1, maskTex[side.mask]);
            bindTex(u, "u_fixedBase", 2, glaze.base[bandFrom][p]);
            bindTex(u, "u_fixedTop", 3, glaze.top[bandFrom][p]);
            bindTex(u, "u_brushTexture", 4, brushTex);
            bindTex(u, "u_paper", 5, paper);
            gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
            gl.uniform1f(u["u_maxPigment"], 1.0);
            uniform4Group(u, "u_fixedLiftK", liftK, p);
            uniform4Group(u, "u_scrubK", scrubK, p);
            gl.uniform1f(u["u_pickup"], params && params.glazePickup != null ? params.glazePickup : lastPickup);
            gl.uniform1f(u["u_stain"], params && params.glazeStain != null ? params.glazeStain : lastStain);
            gl.uniform1f(u["u_pigmentScrub"], ps);
            setBrushModeUniforms(u);
            setStampUniforms(u, stamps);
            draw();
        }
        side.pigment = to;
        side.band = to;
        // The glaze brush rewired pigment's side without touching deposit —
        // the next consumer reads each through its own pointer, so nothing
        // else to do.
    }
    function passBrush(stamps, params) {
        if (stamps.length === 0)
            return;
        let anySalt = false;
        for (let i = 0; i < stamps.length; i++)
            if (stamps[i].brushType === 3) { anySalt = true; break; }
        alignDepositTo(side.pigment);
        const pigFrom = side.pigment, depFrom = side.deposit;
        const to = other(side.pigment);
        for (let p = 0; p < P; p++) {
            target(groupFbo[to][p]);
            const u = useProgram(progBrushGroup);
            bindTex(u, "u_pigment", 0, pigmentTex[pigFrom][p]);
            bindTex(u, "u_deposit", 1, depositTex[depFrom][p]);
            bindTex(u, "u_mask", 2, maskTex[side.mask]);
            bindTex(u, "u_brushTexture", 3, brushTex);
            bindTex(u, "u_paper", 4, paper);
            gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
            gl.uniform1f(u["u_maxPigment"], 1.0);
            gl.uniform4f(u["u_rainbowWeights"], rainbowWeights[0], rainbowWeights[1], rainbowWeights[2], 0);
            gl.uniform1i(u["u_groupIndex"], p);
            setBrushModeUniforms(u);
            setStampUniforms(u, stamps);
            draw();
        }
        // Fluid half
        target(fluidFbo[other(side.fluid)]);
        const u = useProgram(progBrushFluid);
        bindTex(u, "u_fluid", 0, fluidTex[side.fluid]);
        bindTex(u, "u_mask", 1, maskTex[side.mask]);
        bindTex(u, "u_brushTexture", 2, brushTex);
        bindTex(u, "u_paper", 3, paper);
        gl.uniform2f(u["u_texelSize"], texelSize[0], texelSize[1]);
        setBrushModeUniforms(u);
        setStampUniforms(u, stamps);
        draw();
        side.pigment = to;
        side.deposit = to;
        side.fluid = other(side.fluid);
        // Mask half — only when the batch holds a salt stamp
        if (anySalt) {
            target(maskFbo[other(side.mask)]);
            const um = useProgram(progBrushMask);
            bindTex(um, "u_mask", 0, maskTex[side.mask]);
            gl.uniform2f(um["u_texelSize"], texelSize[0], texelSize[1]);
            setStampUniforms(um, stamps);
            draw();
            side.mask = other(side.mask);
        }
    }
    // v0.100 — the stamp uniforms carry 32 stamps per draw; a longer
    // queue flushes in order, 32 at a time (the old code silently
    // DROPPED stamps past 32 in a frame). Per-chunk sequencing keeps the
    // salt-mask replay exact: a later chunk reads the mask the earlier
    // chunk wrote.
    function flushStamps(params) {
        if (pendingStamps.length === 0)
            return;
        for (let off = 0; off < pendingStamps.length; off += MAX_STAMPS_PER_FRAME) {
            const chunk = off === 0 && pendingStamps.length <= MAX_STAMPS_PER_FRAME
                ? pendingStamps
                : pendingStamps.slice(off, off + MAX_STAMPS_PER_FRAME);
            passBrush(chunk, params);
            // v2.4 — glaze: water/lift/paper stamps reach the dried bands
            if (glazeOn)
                passGlazeBrush(chunk, params);
        }
        pendingStamps = [];
    }
    // ─── Public API ───────────────────────────────────────────────────────
    function step(params) {
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        if (params && params.pigFixedLiftK)
            lastFixedLiftK = padGroups(params.pigFixedLiftK, 0);
        if (params && params.pigScrubK)
            lastScrubK = padGroups(params.pigScrubK, 0);
        if (params && params.glazePickup != null)
            lastPickup = params.glazePickup;
        if (params && params.glazeStain != null)
            lastStain = params.glazeStain;
        if (params && params.glazePigmentScrub != null)
            lastPigmentScrub = params.glazePigmentScrub;
        // Apply brush stamps first (before sim)
        flushStamps(params);
        // 1. Diffuse wet
        passDiffuseWet(params);
        // 2. Edge darkening (optional)
        if (params.edgeDarkeningEnabled)
            passEdgeDarkening(params);
        // 3. Update velocity
        passVelocity(params);
        // 4. Advection (movePigment) — once per plane group
        passAdvect(params);
        // 5. Transfer + evaporate + drain (split: per group + fluid)
        passTransfer(params);
        // 6. v2.4 — glaze: settle dried cells into the bands / release on re-wet
        if (glazeOn)
            passGlazeSettle(params);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function stampBrush(stamps) {
        pendingStamps.push(...stamps);
    }
    function debugApplyBrushStampsOnly() {
        if (pendingStamps.length === 0)
            return;
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        flushStamps(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function debugApplyTransferOnly(params) {
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        flushStamps(params);
        passTransfer({
            ...params,
            dryingPaused: false,
            evaporationRate: 1.0,
            DT: 0.0,
            edgeOpen: { left: false, right: false, top: false, bottom: false },
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function debugApplyWetDiffusionOnly(params) {
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        flushStamps(params);
        passDiffuseWet(params);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function debugApplyVelocityOnly(params) {
        debugApplyWetDiffusionOnly(params);
        passVelocity(params);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function debugApplyAdvectionOnly(params) {
        debugApplyVelocityOnly(params);
        passAdvect(params);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    // ─── State upload / download ──────────────────────────────────────────
    // Both contracts are accepted (see the header): the v1 interleaved
    // CH = 3 shape (pigment/deposit as single Float32Array(N*4), mask in
    // deposit.a, arm in fixedTop.a) and the v2 group shape (pigment/
    // deposit/fixedBase/fixedTop as arrays of P buffers, mask/arm as their
    // own N-length planes).
    const isV1 = (state) => !Array.isArray(state.pigment);
    let _v1Scratch = null;
    function v1Scratch() {
        if (!_v1Scratch) {
            _v1Scratch = { buf: new Float32Array(N * 4), plane: new Float32Array(N * 4) };
        }
        return _v1Scratch;
    }
    function texUpload(tex, data) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RGBA, gl.FLOAT, data);
    }
    function uploadState(state) {
        texUpload(fluidTex.A, state.fluid);
        texUpload(paper, state.paper);
        if (isV1(state)) {
            // v1: pigment buffer IS group 0 (g0,g1,g2,0); deposit carries the
            // mask in .a — strip it into the mask plane, zero the lane.
            texUpload(pigmentTex.A[0], state.pigment);
            const s = v1Scratch();
            for (let i = 0; i < N; i++) {
                const i4 = i * 4;
                s.buf[i4] = state.deposit[i4];
                s.buf[i4 + 1] = state.deposit[i4 + 1];
                s.buf[i4 + 2] = state.deposit[i4 + 2];
                s.buf[i4 + 3] = 0;
                s.plane[i4] = state.deposit[i4 + 3];
                s.plane[i4 + 1] = 0; s.plane[i4 + 2] = 0; s.plane[i4 + 3] = 0;
            }
            texUpload(depositTex.A[0], s.buf);
            texUpload(maskTex.A, s.plane);
            if (glaze && glazeOn && state.fixedBase && state.fixedTop) {
                texUpload(glaze.base.A[0], state.fixedBase);
                for (let i = 0; i < N; i++) {
                    const i4 = i * 4;
                    s.buf[i4] = state.fixedTop[i4];
                    s.buf[i4 + 1] = state.fixedTop[i4 + 1];
                    s.buf[i4 + 2] = state.fixedTop[i4 + 2];
                    s.buf[i4 + 3] = 0;
                    s.plane[i4] = state.fixedTop[i4 + 3];
                    s.plane[i4 + 1] = 0; s.plane[i4 + 2] = 0; s.plane[i4 + 3] = 0;
                }
                texUpload(glaze.top.A[0], s.buf);
                texUpload(glaze.arm.A, s.plane);
            }
        } else {
            for (let p = 0; p < P; p++) {
                texUpload(pigmentTex.A[p], state.pigment[p]);
                texUpload(depositTex.A[p], state.deposit[p]);
            }
            const s = v1Scratch();
            if (state.mask) {
                for (let i = 0; i < N; i++) {
                    const i4 = i * 4;
                    s.plane[i4] = state.mask[i];
                    s.plane[i4 + 1] = 0; s.plane[i4 + 2] = 0; s.plane[i4 + 3] = 0;
                }
            } else {
                s.plane.fill(0);
            }
            texUpload(maskTex.A, s.plane);
            if (glaze && glazeOn && state.fixedBase && state.fixedTop) {
                for (let p = 0; p < P; p++) {
                    texUpload(glaze.base.A[p], state.fixedBase[p]);
                    texUpload(glaze.top.A[p], state.fixedTop[p]);
                }
                if (state.arm) {
                    for (let i = 0; i < N; i++) {
                        const i4 = i * 4;
                        s.plane[i4] = state.arm[i];
                        s.plane[i4 + 1] = 0; s.plane[i4 + 2] = 0; s.plane[i4 + 3] = 0;
                    }
                } else {
                    s.plane.fill(0);
                }
                texUpload(glaze.arm.A, s.plane);
            }
        }
        // Reset side pointers — A is authoritative after an upload
        side.fluid = "A"; side.pigment = "A"; side.deposit = "A";
        side.mask = "A"; side.arm = "A"; side.band = "A";
    }
    let _readFbo = null;
    function readTex(tex, out) {
        if (!_readFbo) _readFbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, _readFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.readPixels(0, 0, GW, GH, gl.RGBA, gl.FLOAT, out);
    }
    function downloadState(state) {
        readTex(fluidTex[side.fluid], state.fluid);
        readTex(paper, state.paper);
        if (isV1(state)) {
            readTex(pigmentTex[side.pigment][0], state.pigment);
            const s = v1Scratch();
            readTex(depositTex[side.deposit][0], state.deposit);
            readTex(maskTex[side.mask], s.plane);
            for (let i = 0; i < N; i++) state.deposit[i * 4 + 3] = s.plane[i * 4];
            if (glaze && glazeOn && state.fixedBase && state.fixedTop) {
                readTex(glaze.base[side.band][0], state.fixedBase);
                readTex(glaze.top[side.band][0], state.fixedTop);
                readTex(glaze.arm[side.arm], s.plane);
                for (let i = 0; i < N; i++) state.fixedTop[i * 4 + 3] = s.plane[i * 4];
            }
        } else {
            for (let p = 0; p < P; p++) {
                readTex(pigmentTex[side.pigment][p], state.pigment[p]);
                readTex(depositTex[side.deposit][p], state.deposit[p]);
            }
            if (state.mask) {
                const s = v1Scratch();
                readTex(maskTex[side.mask], s.plane);
                for (let i = 0; i < N; i++) state.mask[i] = s.plane[i * 4];
            }
            if (glaze && glazeOn && state.fixedBase && state.fixedTop) {
                for (let p = 0; p < P; p++) {
                    readTex(glaze.base[side.band][p], state.fixedBase[p]);
                    readTex(glaze.top[side.band][p], state.fixedTop[p]);
                }
                if (state.arm) {
                    const s = v1Scratch();
                    readTex(glaze.arm[side.arm], s.plane);
                    for (let i = 0; i < N; i++) state.arm[i] = s.plane[i * 4];
                }
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    function getFluidTexture() {
        return fluidTex[side.fluid];
    }
    function getPigmentTexture(p) {
        return pigmentTex[side.pigment][p | 0] || pigmentTex[side.pigment][0];
    }
    function getDepositTexture(p) {
        return depositTex[side.deposit][p | 0] || depositTex[side.deposit][0];
    }
    function getMaskTexture() {
        return maskTex[side.mask];
    }
    function debugFillPigmentTexture() {
        const data = new Float32Array(GW * GH * 4);
        for (let y = 0; y < GH; y++) {
            for (let x = 0; x < GW; x++) {
                const i = (y * GW + x) * 4;
                data[i] = x / Math.max(1, GW - 1);
                data[i + 1] = y / Math.max(1, GH - 1);
                data[i + 2] = x % 24 < 12 === y % 24 < 12 ? 1 : 0.15;
                data[i + 3] = 1;
            }
        }
        texUpload(pigmentTex.A[0], data);
        side.pigment = "A";
    }
    function destroy() {
        for (const prog of programs)
            gl.deleteProgram(prog);
        for (const tex of textures)
            gl.deleteTexture(tex);
        gl.deleteVertexArray(vao);
        if (_readFbo)
            gl.deleteFramebuffer(_readFbo);
        for (const s of ["A", "B"]) {
            gl.deleteFramebuffer(fluidFbo[s]);
            gl.deleteFramebuffer(maskFbo[s]);
            for (let p = 0; p < P; p++) {
                gl.deleteFramebuffer(groupFbo[s][p]);
                gl.deleteFramebuffer(pigmentFbo[s][p]);
                gl.deleteFramebuffer(depositFbo[s][p]);
            }
        }
        gl.deleteFramebuffer(fboBinarize);
        gl.deleteFramebuffer(fboBlurTmp);
        gl.deleteFramebuffer(fboBlurTmp2);
        if (glaze) {
            for (const s of ["A", "B"]) {
                gl.deleteFramebuffer(glaze.armFbo[s]);
                for (let p = 0; p < P; p++) {
                    gl.deleteFramebuffer(glaze.settleFbo[s][p]);
                    gl.deleteFramebuffer(glaze.brushFbo[s][p]);
                    gl.deleteFramebuffer(glaze.baseFbo[s][p]);
                    gl.deleteFramebuffer(glaze.topFbo[s][p]);
                }
            }
        }
    }
    return {
        step,
        stampBrush,
        uploadState,
        downloadState,
        getFluidTexture,
        getPigmentTexture,
        getDepositTexture,
        getMaskTexture,
        // v0.100 — the instance's geometry, for render/rescale wiring
        channels: CH,
        planeGroups: P,
        gridW: GW,
        gridH: GH,
        // v2.4 — glaze layering
        setLayering,
        getFixedBaseTexture: (p) => (glaze && glazeOn ? glaze.base[side.band][p | 0] || glaze.base[side.band][0] : null),
        getFixedTopTexture: (p) => (glaze && glazeOn ? glaze.top[side.band][p | 0] || glaze.top[side.band][0] : null),
        getArmTexture: () => (glaze && glazeOn ? glaze.arm[side.arm] : null),
        setRainbowWeights,
        setBrushMode,
        setBrushTexture,
        debugFillPigmentTexture,
        debugApplyBrushStampsOnly,
        debugApplyTransferOnly,
        debugApplyWetDiffusionOnly,
        debugApplyVelocityOnly,
        debugApplyAdvectionOnly,
        destroy,
    };
}

// ─── Global attachment ──────────────────────────────────────────────────────
// Mirrors washes.js convention: when loaded via <script type="module" src="…">,
// the IIFE-like side effect attaches initGpuSim to a global namespace so
// non-module consumers can read it off `window.WashesGpuSim`.
if (typeof globalThis !== 'undefined') {
    const _root = globalThis;
    _root.WashesGpuSim = { initGpuSim, version: '0.100.0' };
    if (typeof window !== 'undefined' && window !== _root) {
        window.WashesGpuSim = _root.WashesGpuSim;
    }
}

})();

// ============================================================
// ES Module exports (added by dist build).
//
//   import { initGpuSim, version } from 'washes/gpu-sim';
//   import * as WashesGpuSim from 'washes/gpu-sim';
//   import WashesGpuSim from 'washes/gpu-sim';   // default
// ============================================================
const WashesGpuSim = globalThis.WashesGpuSim;
const initGpuSim = WashesGpuSim.initGpuSim;
const version = WashesGpuSim.version;
export { initGpuSim, version };
