// ============================================================
// Watercolor Library v1.0
// ============================================================
// Factory-style library for embedding multiple independent
// watercolor simulations in a single page. Based on:
//   Curtis, Anderson, Seims, Fleischer & Salesin (1997).
//   "Computer-Generated Watercolor." SIGGRAPH '97.
// Implementation history: see watercolor-v0.26.2.html for the
// single-instance version with full UI.
//
// Usage:
//   const inst = Watercolor.create(targetEl, options);
//   inst.setBackground('sunset');
//   inst.splash('bigSplash');
//   inst.destroy();
//
// Each create() call mounts a fresh <canvas> inside targetEl
// and gives back an instance handle with the full Watercolor
// API (less features deferred to v2: WebGL render, text/SVG
// painting, cursor API, perf overlay).
//
// State isolation is via closure semantics — every variable
// declared inside create() is unique to that invocation, so
// the existing sim functions Just Work without any instance-
// passing rewrite. The sim core is the same code that ships
// in watercolor-v0.26.2.html.
// ============================================================

(function () {
  "use strict";

  // ============================================================
  // GPU sim — folded in (v1.0.1). Was the separate washes-gpu-sim
  // module; now an internal factory so washes.js is self-contained
  // and can auto-activate the WebGL2 backend. All of gpu-sim's
  // top-level names live inside this IIFE, isolated from the lib.
  // ============================================================
  // >>> GPU-SIM SYNC BEGIN — this block is generated from washes-gpu-sim.js
  // by scripts/sync-gpu.cjs. Edit THAT file, then run `npm run sync:gpu`;
  // CI fails if the copies drift (sync-gpu --check + tests/gpu-sync.test.cjs).
  const __gpuSim = (function () {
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
  return initGpuSim;
  })();
  // <<< GPU-SIM SYNC END

  // ============================================================
  // v1.15 — BARE-NODE HEADLESS SUPPORT (interim; see ENGINE_REVIEW P1#7)
  // createHeadless() previously dereferenced `document`, so "headless"
  // only ran under a caller-provided DOM shim (the test harness ships
  // ~100 lines of mocks). When no DOM exists, it now installs this
  // minimal surface on globalThis first — the same shape the harness
  // proved sufficient to run the entire engine. Deliberately scoped:
  // it only fires when `document` is undefined AND the caller asked for
  // a headless instance; browsers and jsdom-style embedders never reach
  // it. A fully environment-free core (no globals at all) arrives with
  // the module extraction.
  // ============================================================
  function _ensureHeadlessEnvironment() {
    if (typeof document !== "undefined") return;
    const g = globalThis;
    function makeEl(tag) {
      const el = {
        tagName: (tag || "div").toUpperCase(),
        nodeName: (tag || "div").toUpperCase(),
        attributes: {}, children: [], childNodes: [],
        style: {}, dataset: {},
        parentNode: null, parentElement: null,
        width: 1024, height: 768,
        _listeners: {}, ownerSVGElement: null,
        classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
        setAttribute(n, v) { this.attributes[n] = String(v); },
        getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attributes, n) ? this.attributes[n] : null; },
        appendChild(c) { this.children.push(c); this.childNodes.push(c); c.parentNode = this; c.parentElement = this; return c; },
        removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
        replaceChildren() { this.children = []; this.childNodes = []; },
        addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
        removeEventListener() {},
        dispatchEvent(ev) { (this._listeners[ev.type] || []).forEach((f) => f(ev)); return true; },
        setPointerCapture() {}, releasePointerCapture() {},
        getBoundingClientRect() {
          const w = parseFloat(this.style.width) || 1080;
          const h = parseFloat(this.style.height) || 900;
          return { left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 };
        },
        toDataURL() { return "data:image/png;base64,"; },
        toBlob(cb) { setTimeout(() => cb({ size: 1, type: "image/png" }), 0); },
        querySelector() { return null; }, querySelectorAll() { return []; },
        getContext(t) {
          if (t !== "2d") return null;
          return {
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
            getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
            putImageData() {}, drawImage() {}, clearRect() {}, fillRect() {}, fillText() {},
            measureText() { return { width: 50 }; },
            save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
            imageSmoothingEnabled: true, imageSmoothingQuality: "high",
            fillStyle: "", strokeStyle: "", font: "", textBaseline: "", textAlign: "",
            globalAlpha: 1, globalCompositeOperation: "source-over",
          };
        },
      };
      return el;
    }
    const body = makeEl("body");
    g.document = {
      body,
      createElement: (t) => makeEl(t),
      createElementNS: (ns, t) => makeEl(t),
      getElementById: () => null,
      querySelectorAll: () => [],
      documentElement: { style: { setProperty() {} }, dataset: {} },
    };
    g.window = g.window || {
      innerWidth: 1080, innerHeight: 900, devicePixelRatio: 1,
      addEventListener() {},
      location: { search: "" },
      requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
      matchMedia: () => ({ matches: false }),
    };
    if (typeof g.requestAnimationFrame === "undefined") {
      g.requestAnimationFrame = () => 0;
      g.cancelAnimationFrame = () => {};
    }
    if (typeof g.navigator === "undefined") {
      try { Object.defineProperty(g, "navigator", { value: { maxTouchPoints: 0 }, configurable: true, writable: true }); } catch (_) { /* older engines */ }
    }
    if (typeof g.CustomEvent === "undefined") {
      g.CustomEvent = function (t, o) { this.type = t; this.detail = o && o.detail; };
    }
    if (typeof g.Image === "undefined") g.Image = function () {};
    if (typeof g.DOMParser === "undefined") {
      g.DOMParser = function () {
        return { parseFromString: () => ({ querySelector: () => null, querySelectorAll: () => [] }) };
      };
    }
  }

  function createInstance(targetEl, options) {
    options = options || {};

    // v1.23 — create({ seed }) gives the instance a seeded PRNG (mulberry32)
    // used everywhere the host draws randomness: splash epicenters + jitter,
    // auto-paint strategies, animations, paper regeneration timing. The sim
    // core is already fully deterministic, so a seeded instance replays a
    // whole piece reproducibly. Unseeded instances keep Math.random — the
    // default path is byte-identical to 1.22. Deliberately a late-bound
    // wrapper, not a captured reference: the test harness (and any host
    // that patches Math.random) swaps the global after instances may
    // already exist, and pre-1.23 every draw read the current global.
    // The seed is folded to a uint32 (`seed >>> 0`); non-finite /
    // non-number seeds are programmer error and throw.
    let _rand = function () {
      return Math.random();
    };
    if (options.seed !== undefined) {
      if (typeof options.seed !== "number" || !Number.isFinite(options.seed))
        throw new TypeError(
          "washes: create({ seed }) expects a finite number, got " +
            String(options.seed),
        );
      let _seedState = options.seed >>> 0;
      _rand = function () {
        _seedState = (_seedState + 0x6d2b79f5) | 0;
        let t = Math.imul(_seedState ^ (_seedState >>> 15), 1 | _seedState);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    // v1.4 — the on()/once() listener registry, one per instance. Hoisted
    // to the top of the closure (v1.24) so _emit is callable from anywhere
    // below — rebuildScale in particular runs from several depths and must
    // never race a mid-closure `const` into its temporal dead zone.
    const _evCbs = Object.create(null);
    function _emit(name, detail) {
      const l = _evCbs[name];
      if (!l || !l.length) return;
      for (const cb of l.slice()) {
        try { cb(detail || {}); } catch (e) { console.error("washes on('" + name + "') listener threw", e); }
      }
    }

    // ----- Canvas + render-canvas setup, per instance -----
    // The display canvas mounts inside targetEl. Its size is
    // determined by targetEl's bounding rect at creation time;
    // resizing the target later requires calling instance.resize().
    // v2.6.1 — worker mode (washes-worker-client.js) hands in an
    // OffscreenCanvas the page transferred over: render into IT instead
    // of creating and mounting a DOM canvas. An OffscreenCanvas has no
    // style and no parent, so the cosmetic setup is skipped with it.
    const canvas = options.displayCanvas || document.createElement("canvas");
    if (!options.displayCanvas) {
      // v0.55 — Default cursor:none on the canvas. Hosts that want a custom
      // brush-preview cursor (claude.ai uses one) toggle the default cursor
      // off so their JS-positioned ring is the only visible cursor. Hosts
      // that DON'T need a custom cursor can override via CSS:
      //     #my-host canvas { cursor: default; }
      // Without this default, the browser shows crosshair on <canvas>
      // elements (historic default) which bleeds through transparent
      // preview rings.
      canvas.style.cssText =
        "display:block;position:absolute;inset:0;width:100%;height:100%;" +
        "touch-action:none;cursor:none;";
      targetEl.appendChild(canvas);
    }
    // v1.2 (item 8) — the canvas is position:absolute; inset:0, so it only
    // fills targetEl when targetEl is itself a containing block. A statically
    // positioned host lets every instance's canvas escape to the nearest
    // positioned ancestor (often the viewport) and overlap. Promote a static
    // host to position:relative (and clip overflow) so create() "just works"
    // without the caller having to know this rule. Explicit non-static
    // position / non-visible overflow on the host are left untouched.
    try {
      if (typeof window !== "undefined" && window.getComputedStyle) {
        const _cs = window.getComputedStyle(targetEl);
        if (!_cs.position || _cs.position === "static")
          targetEl.style.position = "relative";
        if (!_cs.overflow || _cs.overflow === "visible")
          targetEl.style.overflow = "hidden";
      }
    } catch (_) {
      /* SSR / no layout engine — harmless to skip */
    }

    // Stub elements for UI references that the original code expects
    // to exist. In library mode these don't get displayed; the stubs
    // keep code that reads/writes them from throwing.
    const _stubElement = {
      value: "",
      textContent: "",
      hidden: true,
      disabled: false,
      ariaPressed: "false",
      classList: {
        toggle() {},
        add() {},
        remove() {},
        contains() {
          return false;
        },
      },
      style: new Proxy(
        {},
        {
          set() {
            return true;
          },
          get() {
            return "";
          },
        },
      ),
      dataset: {},
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      getAttribute() {
        return null;
      },
      appendChild() {},
      removeChild() {},
      replaceChildren() {},
      click() {},
      focus() {},
      blur() {},
      children: [],
      parentNode: null,
      parentElement: null,
      width: 56,
      height: 56,
      getContext() {
        return null;
      },
      getBoundingClientRect() {
        const r = targetEl.getBoundingClientRect();
        return {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          x: r.left,
          y: r.top,
        };
      },
    };

    // Per-instance state for things that the original code reads from
    // the global window/document. We provide shims so original code
    // can call them without modification.
    const instanceWindow = {
      get innerWidth() {
        // v1.4 — explicit size override (headless hosts, pre-layout hosts)
        if (options.size && +options.size.width > 0) return +options.size.width;
        return targetEl.getBoundingClientRect().width;
      },
      get innerHeight() {
        if (options.size && +options.size.height > 0) return +options.size.height;
        return targetEl.getBoundingClientRect().height;
      },
      devicePixelRatio: window.devicePixelRatio || 1,
    };
    function getById(id) {
      if (id === "canvas") return canvas;
      return _stubElement;
    }

    // Backwards-compat alias used throughout the sim code. The original
    // code says `window.innerWidth` etc. — we shadow with our instance
    // versions to size the grid to the target element.
    const _innerWidth = () => instanceWindow.innerWidth;
    const _innerHeight = () => instanceWindow.innerHeight;

    ("use strict");

    // >>> PART pigment-data BEGIN — assembled from src/parts/pigment-data.part.js;
    // edit THAT file, then run `npm run assemble` (CI enforces --check).
    // ============================================================
    // PIGMENT DATA — from Figure 5 of Curtis et al. 1997
    // K, S coefficients given per RGB channel; rho = density,
    // omega = staining power, gamma = granulation.
    // ============================================================
    // v0.37 — Two pigment sets. PIGMENTS_TRANSPARENT is the canonical
    // Curtis et al. (1997) Figure 5 watercolor data, used by default and
    // for the "transparent" half of any future mixed workflow. The pigment
    // works by passing light through itself and selectively absorbing —
    // the paper underneath is what reflects color back. This means
    // transparent pigments are nearly invisible on dark paper (no light
    // to filter).
    //
    // PIGMENTS_OPAQUE is the gouache-equivalent set: high scattering (S)
    // across the board so the pigment particles themselves reflect light
    // regardless of background. Tuned to be vibrant on near-black paper
    // while remaining recognizably the same three colors. K/S ratios
    // (v0.38, more saturated than v0.37 initial values):
    //   rose:   ~0.002 / 3.0  / 0.82  → R ≈ 0.96, 0.13, 0.30  (saturated magenta-pink)
    //   yellow: ~0.0005 / 0.0036 / 4.0 → R ≈ 0.97, 0.92, 0.10 (electric yellow)
    //   blue:   ~3.0   / 0.60 / 0.002 → R ≈ 0.13, 0.35, 0.96  (saturated cerulean)
    // Density bumped further (real gouache settles aggressively); staining
    // and granulation stay reduced since gouache sits on the surface.
    //
    // The active set is referenced through the mutable `PIGMENTS` variable
    // below. Hot loops cache `PIGMENTS[i]` to local const at function
    // entry, so swapping the reference costs nothing per-cell — only the
    // WebGL uniforms need an explicit re-upload, and the next render needs
    // to be forced full so already-deposited pigment recomposites correctly.
    const PIGMENTS_TRANSPARENT = [
      {
        name: "Quinacridone Rose",
        K: [0.22, 1.47, 0.57],
        S: [0.05, 0.003, 0.03],
        density: 0.02,
        staining: 5.5,
        granulation: 0.81,
      },
      {
        name: "Hansa Yellow",
        K: [0.06, 0.21, 1.78],
        S: [0.5, 0.88, 0.009],
        density: 0.06,
        staining: 1.0,
        granulation: 0.08,
      },
      {
        name: "Cerulean Blue",
        K: [1.52, 0.32, 0.25],
        S: [0.06, 0.26, 0.4],
        // Note: Figure 5 of the paper lists Cerulean Blue with staining ω=1.0
        // and granulation γ=0.31. That's physically authentic — real cerulean
        // is famously a non-staining "lifting" pigment that walks out to the
        // edges of a wash, leaving a ring. For visual consistency with
        // Quinacridone Rose (ω=5.5, γ=0.81), we raise both here so deposited
        // blue stays where it lands rather than migrating. K, S, density
        // unchanged, so the color and overall deposition rate match the
        // paper's Cerulean. If you want an authentic *staining* blue
        // instead, the paper's French Ultramarine (ω=3.1, γ=0.91) is a
        // drop-in candidate: palette(['rose', …, 'french-ultramarine'])
        // — see PIGMENT_LIBRARY below, whose 'cerulean-blue' entry keeps
        // the paper-authentic ω=1.0/γ=0.31 (unlike this stock record).
        density: 0.01,
        staining: 5.0,
        granulation: 0.75,
      },
    ];
    const PIGMENTS_OPAQUE = [
      {
        // v0.38 — more vibrant. Targets R ≈ [0.96, 0.13, 0.30] →
        // saturated magenta-pink instead of the v0.37 dusty rose.
        // v0.39 — density bumped 0.08 → 0.20 for thicker per-stamp
        // deposition (gouache builds opaque faster than watercolor).
        name: "Opaque Rose",
        K: [0.005, 7.5, 2.04],
        S: [2.5, 2.5, 2.5],
        density: 0.2,
        staining: 1.5,
        granulation: 0.1,
      },
      {
        // v0.38 — more vibrant. Targets R ≈ [0.97, 0.92, 0.10] →
        // electric/lemon yellow.
        // v0.39 — density 0.10 → 0.22. Yellow takes slightly more
        // density than rose/blue because its visual saturation peaks
        // later (both red AND green channels contribute, so a thin
        // stroke reads as washed-out cream rather than full yellow).
        name: "Opaque Yellow",
        K: [0.0012, 0.009, 10.0],
        S: [2.5, 2.5, 2.5],
        density: 0.22,
        staining: 1.0,
        granulation: 0.05,
      },
      {
        // v0.38 — more vibrant. Targets R ≈ [0.13, 0.35, 0.96] →
        // saturated cerulean / electric blue.
        // v0.39 — density bumped 0.08 → 0.20.
        name: "Opaque Blue",
        K: [7.5, 1.51, 0.005],
        S: [2.5, 2.5, 2.5],
        density: 0.2,
        staining: 1.5,
        granulation: 0.1,
      },
    ];
    // ── v2.5 — Named pigment library ───────────────────────────────────
    // Rows a–l: all 12 pigments of Curtis et al. (1997) Figure 5,
    // transcribed verbatim: K/S per RGB channel, ρ (density), ω (staining
    // power), γ (granulation). Row letters (a–l) are the figure's swatch
    // labels. Rows m–q (v2.7): five pigments derived from the LBNL
    // Pigment Database — see the LBNL extension block below.
    // These are *measured* Kubelka-Munk watercolor formulae — the same
    // physical lineage as Mixbox (Sochorová & Jamriška 2021), whose own
    // data is CC BY-NC and therefore not included in this MIT library.
    //
    // Selection: any 3 at a time through palette(), by slug or display
    // name — palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow']).
    // The stock default set above stays a separate literal on purpose:
    // its Cerulean deviates from the paper (see note there), and keeping
    // the defaults byte-identical keeps every golden and saved state
    // bit-exact. Records here are handed out as deep copies only —
    // _libraryPigment() — so callers can't mutate the library.
    //
    // Physical character cheat-sheet (from ω and γ): Quinacridone Rose,
    // Indian Red, Cadmium Yellow and French Ultramarine are stainers
    // (ω>3) — once deposited they resist lifting. Burnt Umber is the
    // extreme (ω=9.3, γ=0.90): granulating AND staining. Cerulean,
    // Hansa Yellow, Phthalo Green and Brilliant Orange lift freely
    // (ω=1.0). Interference Lilac is a mica-flake special: S exceeds K
    // in every channel, so it reads as a pale shimmer over dark grounds
    // and nearly vanishes over white — authentic to the real paint.
    const PIGMENT_LIBRARY = [
      { // a
        slug: "quinacridone-rose",
        name: "Quinacridone Rose",
        K: [0.22, 1.47, 0.57],
        S: [0.05, 0.003, 0.03],
        density: 0.02,
        staining: 5.5,
        granulation: 0.81,
      },
      { // b
        slug: "indian-red",
        name: "Indian Red",
        K: [0.46, 1.07, 1.50],
        S: [1.28, 0.38, 0.21],
        density: 0.05,
        staining: 7.0,
        granulation: 0.40,
      },
      { // c
        slug: "cadmium-yellow",
        name: "Cadmium Yellow",
        K: [0.10, 0.36, 3.45],
        S: [0.97, 0.65, 0.007],
        density: 0.05,
        staining: 3.4,
        granulation: 0.81,
      },
      { // d
        slug: "hookers-green",
        name: "Hookers Green",
        K: [1.62, 0.61, 1.64],
        S: [0.01, 0.012, 0.003],
        density: 0.09,
        staining: 1.0,
        granulation: 0.41,
      },
      { // e — paper-authentic ω/γ; the stock default raises them (see note above)
        slug: "cerulean-blue",
        name: "Cerulean Blue",
        K: [1.52, 0.32, 0.25],
        S: [0.06, 0.26, 0.40],
        density: 0.01,
        staining: 1.0,
        granulation: 0.31,
      },
      { // f
        slug: "burnt-umber",
        name: "Burnt Umber",
        K: [0.74, 1.54, 2.10],
        S: [0.09, 0.09, 0.004],
        density: 0.09,
        staining: 9.3,
        granulation: 0.90,
      },
      { // g
        slug: "cadmium-red",
        name: "Cadmium Red",
        K: [0.14, 1.08, 1.68],
        S: [0.77, 0.015, 0.018],
        density: 0.02,
        staining: 1.0,
        granulation: 0.63,
      },
      { // h
        slug: "brilliant-orange",
        name: "Brilliant Orange",
        K: [0.13, 0.81, 3.45],
        S: [0.005, 0.009, 0.007],
        density: 0.01,
        staining: 1.0,
        granulation: 0.14,
      },
      { // i
        slug: "hansa-yellow",
        name: "Hansa Yellow",
        K: [0.06, 0.21, 1.78],
        S: [0.5, 0.88, 0.009],
        density: 0.06,
        staining: 1.0,
        granulation: 0.08,
      },
      { // j
        slug: "phthalo-green",
        name: "Phthalo Green",
        K: [1.55, 0.47, 0.63],
        S: [0.01, 0.05, 0.035],
        density: 0.02,
        staining: 1.0,
        granulation: 0.12,
      },
      { // k
        slug: "french-ultramarine",
        name: "French Ultramarine",
        K: [0.86, 0.86, 0.06],
        S: [0.005, 0.005, 0.09],
        density: 0.01,
        staining: 3.1,
        granulation: 0.91,
      },
      { // l
        slug: "interference-lilac",
        name: "Interference Lilac",
        K: [0.08, 0.11, 0.07],
        S: [1.25, 0.42, 1.43],
        density: 0.06,
        staining: 1.0,
        granulation: 0.08,
      },
      // ── v2.7 — LBNL extension ────────────────────────────────────────
      // Five pigments derived from the LBNL Pigment Database (Levinson,
      // Berdahl & Akbari, "Solar spectral optical properties of pigments",
      // Solar Energy Materials & Solar Cells 89(4), 2005; database at
      // coolcolors.lbl.gov). Method: the database's per-pigment spectral
      // charts publish measured Kubelka-Munk absorption K(λ) and back-
      // scattering S(λ) in mm⁻¹; we extracted the curves from the chart
      // PDFs' vector paths, band-averaged them per RGB channel (geometric
      // mean over R 595–680 nm, G 515–580, B 435–490), and multiplied by
      // the measured masstone film thickness to land in the same
      // dimensionless per-layer units as the Curtis records above (the
      // cross-check: LBNL's cobalt chromite R/B channels come out
      // K=[1.76,·,0.28] vs Curtis's cerulean [1.52,·,0.25] — independent
      // measurements, same scale). K and S are therefore *measured*;
      // ρ/ω/γ are NOT in the LBNL data and are assigned here from each
      // pigment's documented watercolor behavior. The blacks' S sits
      // below the charts' 10⁻¹ mm⁻¹ axis floor across most of the
      // visible — the 0.002 floor keeps the "S > 0" invariant without
      // inventing scattering the measurement didn't see.
      { // m — LBNL B01, amorphous carbon black (PBk 7), 0.5% PVC, 19 μm.
        // The most absorbing pigment LBNL measured; K rises toward blue,
        // so thin washes tint a slightly warm gray (a lamp-black trait).
        slug: "carbon-black",
        name: "Carbon Black",
        K: [2.99, 3.50, 4.16],
        S: [0.002, 0.002, 0.006],
        density: 0.05,
        staining: 1.3,
        granulation: 0.45,
      },
      { // n — LBNL B02, charred-bone carbon (PBk 9), 18.4% PVC, 16 μm.
        // Bone black ≈ 10% carbon + 84% calcium phosphate: weaker K than
        // B01 (a softer, warmer black), granulating in watercolor.
        slug: "ivory-black",
        name: "Ivory Black",
        K: [2.20, 2.51, 2.89],
        S: [0.002, 0.002, 0.003],
        density: 0.07,
        staining: 1.5,
        granulation: 0.55,
      },
      { // o — LBNL W03, rutile titanium dioxide (PW 6), 22.8% PVC, 24 μm.
        // The library's first true body-color white: K ≈ 0 across the
        // visible with enormous blue-heavy scattering (S_B ≈ 21 per
        // film — an order of magnitude past every Curtis pigment, and
        // physically real: TiO₂'s S roughly matches Mie theory). Covers
        // and lightens anything beneath it; on dark paper it IS the
        // light source. Heavy, settles fast, wipes clean.
        slug: "titanium-white",
        name: "Titanium White",
        K: [0.010, 0.009, 0.008],
        S: [11.5, 15.2, 20.8],
        density: 0.12,
        staining: 1.0,
        granulation: 0.30,
      },
      { // p — LBNL U06, cobalt chromite blue (PB 36), 13.3% PVC, 23 μm.
        // LBNL also files this as "Cerulean Blue" — PB 36 is what many
        // artist cerulean tubes actually contain. A bluer, less green
        // sample than Curtis's cerulean (K_G 1.80 vs 0.32; R and B
        // channels nearly coincide), with the higher scattering of the
        // real thing's famous chalky opacity. Granulating non-stainer.
        slug: "cerulean-blue-chromium",
        name: "Cerulean Blue Chromium",
        K: [1.76, 1.80, 0.28],
        S: [0.39, 0.46, 0.92],
        density: 0.05,
        staining: 1.0,
        granulation: 0.65,
      },
      { // q — LBNL P06, mica coated w/ TiO₂ interference orange, 9.4%
        // PVC, 17 μm. Interference Lilac's orange sibling, and the same
        // effective-KM trick: the color lives in S (strongest in red),
        // K is negligible, so it reads as an orange shimmer over dark
        // grounds and nearly vanishes over white. (True angle-dependent
        // interference is outside the two-flux model — see the LBNL
        // database, which withholds pigment datasheets for its P series
        // for exactly that reason; these are its paint-film fit.)
        slug: "interference-orange",
        name: "Interference Orange",
        K: [0.016, 0.024, 0.040],
        S: [1.58, 0.84, 0.70],
        density: 0.06,
        staining: 1.0,
        granulation: 0.08,
      },
    ];

    // Look one library pigment up by slug or display name, case-
    // insensitively, and hand back a DEEP COPY so callers (palette(),
    // pigmentLibrary(), pigmentColor()) can never mutate the library.
    function _libraryPigment(nameOrSlug) {
      const s = String(nameOrSlug).trim().toLowerCase();
      for (let i = 0; i < PIGMENT_LIBRARY.length; i++) {
        const p = PIGMENT_LIBRARY[i];
        if (p.slug === s || p.name.toLowerCase() === s) {
          return {
            slug: p.slug,
            name: p.name,
            K: p.K.slice(),
            S: p.S.slice(),
            density: p.density,
            staining: p.staining,
            granulation: p.granulation,
          };
        }
      }
      throw new Error(
        "unknown pigment '" + nameOrSlug + "' — library slugs: " +
        PIGMENT_LIBRARY.map((p) => p.slug).join(", "),
      );
    }

    // Active set — reassigned by gouacheMode(true|false). All read sites
    // in the lib reference this name; swapping the binding swaps the
    // physics across the whole engine.
    let PIGMENTS = PIGMENTS_TRANSPARENT;

    // ── v1.10 — custom pigment palettes ────────────────────────────────
    // Redefine what the three working pigments ARE (their color identity via
    // K/S, plus density/staining/granulation). The 3-channel sim is
    // unchanged; we only change the pigments those channels represent.
    let _customPigments = null;   // array<pigmentRecord> | null (null = stock)

    // sRGB hex/CSS → Kubelka–Munk {K,S} per channel for a saturated layer.
    // Forward model is kmReflect(K,S,thick,Rbg); we invert the two-constant
    // simplification K/S = (1-R)^2 / (2R) per channel at the target
    // reflectance, with S fixed per channel and K derived to land the hue.
    // A scattering floor keeps very dark inks from producing extreme K.
    function _colorToKS(rgb, granulation) {
      // rgb in 0..1. Clamp reflectance away from 0/1 so K/S stays finite.
      const ksOf = (R) => {
        const r = Math.min(0.992, Math.max(0.02, R));
        return (1 - r) * (1 - r) / (2 * r);     // K/S ratio
      };
      // Scattering S sets how fast a layer reaches its full (infinite-
      // thickness) reflectance R∞ = 1 + K/S − √((K/S)² + 2K/S). A dried
      // saturated stamp has thickness ≈ 1.3; with S≈3 the layer is within
      // ~0.05 of R∞ there, so the rendered swatch matches the requested
      // color. granulation modulates S around that base (more granular →
      // a touch more scattering / opacity) without breaking the match.
      const Sbase = 3.0 * (0.85 + (granulation == null ? 0.3 : granulation) * 0.5);
      const K = [0, 0, 0], S = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        S[c] = Sbase;
        K[c] = ksOf(rgb[c]) * Sbase;        // K/S ratio fixes the hue; S fixes the approach
      }
      return { K, S };
    }

    // Normalize one developer-supplied pigment spec into the engine record
    // shape {name,K,S,density,staining,granulation,liftability}. Accepts
    // either an explicit {K,S,...} or a
    // {color:'#hex'|css, density?,staining?,granulation?,liftability?}.
    // v2.4 — liftability (0..1, glaze layering only): how readily DRIED
    // paint re-dissolves when re-wetted or scrubbed. null = derive from
    // staining (1/staining, capped at 1) — set it to decouple "flows
    // freely while wet" from "stays put once dry".
    function _normalizePigment(spec, idx) {
      // v2.5 — a bare string is a pigment-library slug or display name:
      // palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow']).
      if (typeof spec === "string") {
        try {
          spec = _libraryPigment(spec);
        } catch (e) {
          throw new Error("pigments(): entry " + idx + ": " + e.message);
        }
      }
      if (!spec || typeof spec !== "object")
        throw new Error("pigments(): entry " + idx + " must be an object");
      const gran = spec.granulation == null ? 0.3 : +spec.granulation;
      let K = spec.K, S = spec.S;
      if (!Array.isArray(K) || !Array.isArray(S)) {
        const rgb = _parseColorToRGB(spec.color);
        if (!rgb) throw new Error("pigments(): entry " + idx + " needs a valid color or explicit K/S; got " + JSON.stringify(spec.color));
        const ks = _colorToKS(rgb, gran);
        K = ks.K; S = ks.S;
      }
      return {
        name: spec.name || ("Custom " + idx),
        slug: spec.slug || null, // v2.5 — set when drawn from PIGMENT_LIBRARY
        color: spec.color || null,
        K: [K[0], K[1], K[2]],
        S: [S[0], S[1], S[2]],
        density: spec.density == null ? 0.04 : +spec.density,
        staining: spec.staining == null ? 2.5 : +spec.staining,
        granulation: gran,
        liftability: _normalizeLiftability(spec.liftability, idx),
      };
    }
    function _normalizeLiftability(v, idx) {
      if (v === undefined || v === null) return null;
      const n = +v;
      if (!isFinite(n))
        throw new Error("pigments(): entry " + idx + " liftability must be a number 0..1 (or null); got " + JSON.stringify(v));
      return n < 0 ? 0 : n > 1 ? 1 : n;
    }

    // Single source of truth for which array is live. Custom palette wins
    // over gouache/auto/transparent; otherwise the existing logic stands.
    function _applyActivePigments() {
      if (_customPigments) { PIGMENTS = _customPigments; return; }
      if (_gouacheMode === "auto") { _recomputeLerpedPigments(_paperDarkness()); PIGMENTS = PIGMENTS_LERPED; }
      else if (_gouacheMode) PIGMENTS = PIGMENTS_OPAQUE;
      else PIGMENTS = PIGMENTS_TRANSPARENT;
    }

    // v0.51 — Auto-LERP between transparent and opaque sets based on the
    // darkness of the paper. Physically motivated: light hitting a
    // transparent pigment passes through, bounces off the paper, and
    // comes back through the pigment (so the paper color dominates).
    // Light hitting an opaque pigment scatters off the particles
    // themselves (so the paper barely matters). For a sheet that's
    // somewhere between white and black, the optically correct medium
    // is somewhere between fully-transparent and fully-opaque — a
    // mixture of scattering and non-scattering particles. Linear LERP
    // of K, S, density, staining, and granulation between the two
    // pigment sets approximates this mixture.
    //
    // PIGMENTS_LERPED is the third "active" array. When gouacheMode is
    // 'auto', PIGMENTS points here, and the contents are recomputed
    // every time paperColor() changes via _recomputeLerpedPigments().
    // Same shape as the other two arrays so all read sites (CPU loops,
    // GPU uniform upload, swatch rendering, rainbow color) just work.
    const PIGMENTS_LERPED = [
      {
        name: "Quinacridone Rose (auto)",
        K: [0, 0, 0],
        S: [0, 0, 0],
        density: 0,
        staining: 0,
        granulation: 0,
        liftability: null,
      },
      {
        name: "Hansa Yellow (auto)",
        K: [0, 0, 0],
        S: [0, 0, 0],
        density: 0,
        staining: 0,
        granulation: 0,
        liftability: null,
      },
      {
        name: "Cerulean Blue (auto)",
        K: [0, 0, 0],
        S: [0, 0, 0],
        density: 0,
        staining: 0,
        granulation: 0,
        liftability: null,
      },
    ];

    // v0.51 — Current LERP amount when in auto mode. 0 = pure transparent,
    // 1 = pure opaque. Exposed via gouacheLerpAmount() for inspection.
    // Always reflects the value most recently used to populate
    // PIGMENTS_LERPED, even when auto mode is not active (so it's safe
    // to read at any time).
    let _gouacheLerpT = 0;

    // Compute paper darkness ∈ [0, 1] from the current paper RGB. Uses
    // Rec. 709 luminance weights (matching modern display gamut math)
    // and inverts so 0 = white paper, 1 = black paper. The base paper
    // color is read fresh on every call; the per-cell paper texture noise
    // is not factored in (it averages to zero and would only add jitter).
    function _paperDarkness() {
      // Rec. 709 luminance
      const L =
        0.2126 * PAPER_R_BASE + 0.7152 * PAPER_G_BASE + 0.0722 * PAPER_B_BASE;
      const d = 1 - L;
      return d < 0 ? 0 : d > 1 ? 1 : d;
    }

    // Recompute PIGMENTS_LERPED contents at the given LERP amount t∈[0,1].
    // t is clamped defensively. After this call, every read of PIGMENTS[i].K
    // etc. will return the LERPed value on the next frame.
    function _recomputeLerpedPigments(t) {
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      _gouacheLerpT = t;
      const a = PIGMENTS_TRANSPARENT;
      const b = PIGMENTS_OPAQUE;
      const out = PIGMENTS_LERPED;
      for (let i = 0; i < 3; i++) {
        for (let c = 0; c < 3; c++) {
          out[i].K[c] = a[i].K[c] + (b[i].K[c] - a[i].K[c]) * t;
          out[i].S[c] = a[i].S[c] + (b[i].S[c] - a[i].S[c]) * t;
        }
        out[i].density = a[i].density + (b[i].density - a[i].density) * t;
        out[i].staining = a[i].staining + (b[i].staining - a[i].staining) * t;
        out[i].granulation =
          a[i].granulation + (b[i].granulation - a[i].granulation) * t;
      }
    }

    // A sentinel for the water brush — selectable like a pigment, but adds
    // only water + pressure + a localized lift of deposited pigment. Kept
    // out of the PIGMENTS array so KM compositing and swatch loops aren't
    // forced to special-case a non-pigment entry.
    const WATER_INDEX = -1;
    // A sentinel for the lift (subtract) brush — removes pigment from the
    // paper at touched cells, leaving water and pressure alone. The water
    // brush already lifts in the sense of re-suspending d → g, but it
    // doesn't reduce the total pigment on the page; this one does.
    const LIFT_INDEX = -2;
    // A sentinel for the rainbow brush — deposits a time-varying mixture
    // of all three pigments. The deposit weights cycle rose → yellow →
    // blue → rose with one stop every RAINBOW_STOP_MS, so a continuous
    // stroke smears through the full pigment cycle. See rainbowWeights().
    const RAINBOW_INDEX = -3;
    // v2.6 — the period is CH stops of RAINBOW_STOP_MS each (2250 at the
    // default 3 channels). _rainbowPeriod() reads the live channel count.
    const RAINBOW_STOP_MS = 750;
    // A sentinel for the masking-fluid brush (v0.13). Real-world masking
    // fluid is liquid latex that paints on, dries to a rubbery film, and
    // resists water/pigment until rubbed off. Painting reveals the paper
    // underneath. In this sim we model it as a binary-ish layer:
    //   • paintAt with this index deposits mask into a `mask[]` array.
    //   • Cells where mask[i] > MASK_THRESHOLD are FROZEN — every sim
    //     pass (paint, flow, evaporation, fade) skips them, preserving
    //     whatever state was there when the mask landed.
    //   • Render shows masked cells with a pale-yellow tint so the user
    //     can see what they've reserved.
    //   • A "Remove mask" button zeroes the array, revealing the frozen
    //     state — pristine paper if mask was painted first, or whatever
    //     pigment was there if it was painted over.
    // maskActive is set whenever mask is deposited and cleared when the
    // array is zeroed. Hot loops check maskActive first so the per-cell
    // mask read is skipped entirely when no mask exists.
    const MASK_INDEX = -4;

    // v0.32 — Paper brush. The pigment-sentinel approach (alongside
    // WATER_INDEX, LIFT_INDEX, etc.) for painting the *paper color* over
    // the canvas. Used by obliterate's 'paper' mode and exposed as a
    // regular brush via the 'paper' name. Painting clears deposited +
    // suspended pigment in the brush footprint and adds wetness, so the
    // cell renders as clean paper (whatever paperColor() returns) with a
    // slight wet sheen that bleeds outward through the simulation. Unlike
    // 'lift' (which gradually moves pigment back into suspension where it
    // can re-settle), the paper brush ZEROS pigment outright — it's an
    // opaque-paint metaphor, not a wet-blot one.
    const PAPER_INDEX = -5;
    const MASK_THRESHOLD = 0.1; // cell considered masked above this
    // v0.13.1 — visual ramp constants. The mask render no longer uses a
    // hard threshold; instead the on-canvas tint scales smoothly with the
    // per-cell mask value, giving soft edges where a brush stamp's falloff
    // produced smaller mask deposits. MASK_VISUAL_FULL is the mask value
    // at which the tint reaches its peak intensity, MASK_TINT_PEAK.
    // The freeze decision in the sim is still binary (above THRESHOLD or
    // not) — but THRESHOLD and the visual ramp's start are the same value,
    // so every visible tint corresponds to an actually-frozen cell. No
    // "tinted but not frozen" zone, no visual lie.
    const MASK_VISUAL_FULL = 0.6;
    const MASK_TINT_PEAK = 0.3; // max yellow blend over underlying
    // v0.80 — runtime toggle for the amber mask tint. When false, masked
    // cells render as ordinary paper/pigment so the mask is invisible
    // (still functionally frozen — flow continues to skip them, the user
    // just doesn't see the amber overlay). Useful for taking screenshots
    // where the mask shouldn't be visible, or for previewing what a
    // composition looks like with the mask in place but not displayed.
    let _maskTintVisible = true;

    // v0.84 — VEL_CLAMP is auto-computed from SCALE (1/scale, capped at
    // 1.5) so display-pixel velocity stays invariant across resolutions.
    // The user can override via the API. Once overridden, the resolution
    // slider's recompute logic skips VEL_CLAMP so the manual value
    // persists. The flag flips back via velocityClamp(null) to restore
    // auto-recompute behavior.
    let _velocityClampManual = false;

    // v0.86 — Wetness heatmap overlay. When enabled, renders a separate
    // overlay canvas showing wet[] mapped through a two-color gradient.
    // Lets the user see which parts of the canvas are still wet (useful
    // for layering — wet-on-wet vs wet-on-dry behavior differs visibly).
    // Two color stops are user-configurable so the heatmap can be styled
    // to match a portfolio palette. Default: blue-on-yellow (dry→wet).
    let _wetnessHeatmapEnabled = false;
    let _wetnessLowColor = [0xfc, 0xf3, 0xa7]; // pale yellow (dry)
    let _wetnessHighColor = [0x29, 0x6f, 0xa7]; // deep blue (wet)
    let _wetnessOverlayCanvas = null;
    let _wetnessOverlayCtx = null;
    let _wetnessOverlayImageData = null;

    // v0.88 — Edge fade. Render-time alpha falloff in the last N pixels
    // of each edge, using a smoothstep curve. Hides pigment that's
    // accumulated near the boundary (useful with 'closed-gravity' mode
    // to get the gravity dynamics without the visible edge buildup).
    // 0 = disabled. Independent of edge mode — composes freely with any
    // of closed / closed-gravity / open / gravity.
    let _edgeFadePixels = 0;

    // v0.89 — Most-recently-applied quality preset name. null until
    // quality() is called at least once. Returned by quality() reads
    // so embedders can show the current state in their UI.
    let _qualityCurrent = null;

    // v0.90 — Pause state. When paused, the rAF loop continues to run
    // (to keep input/render responsive when acceptInput is true) but
    // skips simStep, fadeStep, timeWashStep, animationStep, and
    // visualizationStep. The svgTraceStep + applyPendingPaint + render
    // path continues to run unconditionally so the user can still
    // programmatically deposit pigment (via traceSVG/splash/etc.) and
    // see it; with acceptInput: true the user can also paint via
    // pointer.
    //
    // _pauseStartedAt is captured at the moment of pause; on resume,
    // timer references for time-based animations (background washes,
    // SVG traces, breathe modes) are shifted by the elapsed pause time
    // so they pick up exactly where they left off instead of jumping
    // ahead by the wall-clock duration of the pause.
    let _paused = false;
    let _pauseAcceptInput = false;
    let _pauseStartedAt = 0;
    // v0.90 — Pause render gating. During pause we want render() to fire
    // once per deposit-batch, not every frame. _pauseDirty is set true
    // by paintAt + markCanvasActive (so any deposit, programmatic or
    // pointer-driven, flips it); the loop reads + clears it. Without
    // this, paused-with-input would call render() every frame even when
    // the user is idle, wasting CPU on each of N canvases.
    let _pauseDirty = false;

    // Permissive color parser for the wetness heatmap API. Accepts:
    //   '#rgb'        → expand each digit
    //   '#rrggbb'     → standard hex
    //   [r, g, b]     → 0..255 ints
    // Falls back to the provided default on parse failure.
    function _parseHeatmapColor(v, fallback) {
      if (Array.isArray(v) && v.length >= 3) {
        return [v[0] | 0, v[1] | 0, v[2] | 0];
      }
      if (typeof v === "string") {
        let s = v.trim();
        if (s.charAt(0) === "#") s = s.slice(1);
        if (s.length === 3) {
          s = s
            .split("")
            .map((c) => c + c)
            .join("");
        }
        if (s.length === 6) {
          const n = parseInt(s, 16);
          if (!isNaN(n)) {
            return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
          }
        }
      }
      return fallback;
    }

    // v0.81 — Edge boundary behavior. Three modes:
    //   'closed'  — all four edges reflect; mass conserved exactly.
    //               Current/default behavior, preserved for backward compat.
    //   'open'    — all four edges drain. Pigment, water, pressure that
    //               advects past the boundary is discarded. Optional
    //               velocity bias via gravityStrength + gravityDirection.
    //   'gravity' — edges open in the direction of gravity (e.g. 'down'
    //               opens just the bottom; 'down-right' opens bottom and
    //               right). Velocity bias always active.
    //
    // Encoded internally as: _edgeOpenLeft/Right/Top/Bottom flags + a
    // (_gravityBiasX, _gravityBiasY) velocity perturbation applied in
    // updateVelocity. The flags + bias are derived from the public
    // triple (mode, direction, strength) whenever any of them change,
    // so the inner loops just read flags and bias without conditionals
    // on the higher-level state.
    let _edgeMode = "closed";
    let _edgeModeExplicit = false; // v1.1 — true once the user calls edgeMode()
    let _gravityDir = "down";
    let _gravityStrength = 0;
    let _edgeOpenLeft = false;
    let _edgeOpenRight = false;
    let _edgeOpenTop = false;
    let _edgeOpenBottom = false;
    let _gravityBiasX = 0;
    let _gravityBiasY = 0;
    let _gravityVec = null; // v1.1 — custom unit gravity vector; overrides _COMPASS when set

    // 8-direction compass → (dx, dy) unit vector. Y is screen-positive
    // (down), matching the lib's convention.
    // v0.83 — 'radial' is a special pseudo-direction. It doesn't map to
    // a single (dx, dy) vector; instead, in updateVelocity each cell
    // computes its own outward-from-center radial vector. _COMPASS keeps
    // (0, 0) as a sentinel so _recomputeEdgeState can treat 'radial'
    // as "no fixed bias" while the velocity loop applies per-cell pull.
    // v0.93 — 'radial-in' is the same as 'radial' but with the per-cell
    // vector flipped to point INWARD (toward canvas center) instead of
    // outward. Edge handling differs accordingly: in gravity edge mode,
    // inward radial pulls pigment AWAY from edges toward the center, so
    // no edges should open (it'd just leak mass with no inflow). We
    // keep the (0,0) sentinel so the bias is computed per-cell in the
    // velocity loop, same as outward radial.
    const _COMPASS = {
      up: [0, -1],
      "up-right": [Math.SQRT1_2, -Math.SQRT1_2],
      right: [1, 0],
      "down-right": [Math.SQRT1_2, Math.SQRT1_2],
      down: [0, 1],
      "down-left": [-Math.SQRT1_2, Math.SQRT1_2],
      left: [-1, 0],
      "up-left": [-Math.SQRT1_2, -Math.SQRT1_2],
      radial: [0, 0],
      "radial-in": [0, 0],
    };

    // Recompute the cached open-edge flags and velocity bias whenever
    // any of (_edgeMode, _gravityDir, _gravityStrength) change. Called
    // from the API setters. The (dx, dy) compass vector picks both the
    // edges that open in gravity mode AND the velocity bias direction.
    function _recomputeEdgeState() {
      const [dx, dy] = _gravityVec
        ? [_gravityVec.x, _gravityVec.y]
        : _COMPASS[_gravityDir] || _COMPASS["down"];
      // Bias scaled by gravityStrength × VEL_CLAMP. Slider 0..1 of the
      // public API maps directly here.
      _gravityBiasX = _gravityStrength * VEL_CLAMP * dx;
      _gravityBiasY = _gravityStrength * VEL_CLAMP * dy;
      if (_edgeMode === "closed" || _edgeMode === "closed-gravity") {
        // v0.88 — closed-gravity is closed-edge physics (no drainage)
        // PLUS active gravity bias. The bias-vs-mode decision is now made
        // in updateVelocity (which checks _edgeMode), not via the edge
        // flags. Both 'closed' and 'closed-gravity' leave all flags false.
        _edgeOpenLeft = _edgeOpenRight = _edgeOpenTop = _edgeOpenBottom = false;
      } else if (_edgeMode === "open") {
        _edgeOpenLeft = _edgeOpenRight = _edgeOpenTop = _edgeOpenBottom = true;
      } else if (_edgeMode === "gravity") {
        // v0.83 — 'radial' opens all four edges since the pull is
        // omnidirectional outward. Cardinal/diagonal directions still
        // open only the edge(s) facing the pull.
        // v0.93 — 'radial-in' pulls pigment AWAY from edges toward the
        // center, so no edges should be open: opening any would just
        // leak mass that should have stayed put. Behaves like closed
        // physics with active inward bias.
        if (_gravityDir === "radial") {
          _edgeOpenLeft =
            _edgeOpenRight =
            _edgeOpenTop =
            _edgeOpenBottom =
              true;
        } else if (_gravityDir === "radial-in") {
          _edgeOpenLeft =
            _edgeOpenRight =
            _edgeOpenTop =
            _edgeOpenBottom =
              false;
        } else {
          // Open edges in the direction of gravity. A diagonal opens two
          // edges; a cardinal opens just one. Use sign of dx/dy with a
          // small epsilon to handle floating-point exact zeros.
          _edgeOpenRight = dx > 0.001;
          _edgeOpenLeft = dx < -0.001;
          _edgeOpenBottom = dy > 0.001;
          _edgeOpenTop = dy < -0.001;
        }
      }
    }
    // mask[] and maskActive declared after N is initialized — see the
    // state-arrays block below.
    // Shared output array to avoid per-call allocation. Read after each
    // updateRainbowWeights call.
    // v2.6 — sized to the live channel count (resized lazily; palette()
    // can change CH at runtime). The generic cycle reproduces the old
    // three hand-written segments bitwise at CH === 3: seg·STOP is an
    // exact integer, so f = (t − seg·STOP)/STOP matches each branch.
    let rainbowW = [0, 0, 0];
    function _rainbowPeriod() {
      return (typeof CH === "number" ? CH : 3) * RAINBOW_STOP_MS;
    }
    function updateRainbowWeights(t_ms) {
      // CH linear segments: each stop hands off to the next channel; the
      // wraparound (last → first) closes the loop so a continuous stroke
      // doesn't have a discontinuity at the cycle boundary.
      const n = typeof CH === "number" ? CH : 3;
      if (rainbowW.length !== n) rainbowW = new Array(n);
      const t = t_ms % (n * RAINBOW_STOP_MS);
      const seg = Math.floor(t / RAINBOW_STOP_MS);
      const f = (t - seg * RAINBOW_STOP_MS) / RAINBOW_STOP_MS;
      for (let k = 0; k < n; k++) rainbowW[k] = 0;
      if (n === 1) {
        rainbowW[0] = 1;
        return;
      }
      rainbowW[seg] = 1 - f;
      rainbowW[(seg + 1) % n] = f;
    }
    let currentPigment = 0;
    let brushSize = 28; // diameter in display pixels
    // v0.22 — brush-load multipliers. paintLoadMult scales the pigment
    // deposit strength for pigment + rainbow brushes (default 1.0 keeps the
    // historical 0.34/0.38 baselines). waterLoadMult scales how much wet,
    // pressure, and lift the water brush deposits per dab (default 1.0
    // keeps the original 0.55/0.18/0.18 values). Both are exposed as
    // sliders in the controls panel and as Watercolor.paintLoad() /
    // Watercolor.waterLoad() in the API.
    let paintLoadMult = 1.0;
    let waterLoadMult = 1.0;

    // v0.28 — Brush dynamics state. Previously hardcoded in pointer
    // handlers; now exposed so callers can tune feel without touching
    // internals. All three apply equally to mouse, pen, and SVG tracing.
    //
    // _brushPressure — base strength (0..1) for each stamp. Was 0.7
    //   hardcoded in pointer events and 0.45 hardcoded in cursors.
    //   Lower = lighter dabs; higher = more saturated dabs.
    //
    // _brushFlow — stamp spacing along a drag path, as a fraction of
    //   brush radius. Was 0.4 hardcoded in applyPendingPaint. Smaller =
    //   more stamps per inch (smoother continuous stroke); larger =
    //   fewer stamps (dabbed/dotted look).
    //
    // _usePointerPressure — when true, multiplies _brushPressure by the
    //   PointerEvent.pressure value (stylus pressure on iPad/Wacom).
    //   Default false because most mouse events report 0.5 by default
    //   and would dim every stroke.
    let _brushPressure = 0.7;
    let _brushFlow = 0.4;
    let _usePointerPressure = false;

    // <<< PART pigment-data END
    // ============================================================
    // GRID — sized to fit the viewport. SCALE display pixels per cell.
    // Computed once at module load; window resize is not handled (would
    // require reallocating every Float32Array below).
    //
    // SCALE is the QUALITY KNOB. Changing it adjusts resolution + all
    // scale-dependent constants together so the painting behavior stays
    // visually consistent — just sharper or chunkier:
    //   SCALE=1    →  native resolution, ~4x sim cost vs SCALE=2
    //   SCALE=1.5  →  middle ground, ~1.78x sim cost vs SCALE=2
    //   SCALE=2    →  half-resolution, the v0.7-0.8 baseline (REFERENCE)
    //   SCALE=3    →  coarse middle ground
    //   SCALE=4    →  fast, original v0.6 default
    //   SCALE=6+   →  very coarse, useful on low-power devices
    //
    // SCALE_REF is the reference where the simulation constants were
    // hand-tuned (v0.8 baseline). Everything else derives from it via the
    // ratio `s = SCALE / SCALE_REF`:
    //   - Diffusion coefficients scale as 1/s² (with stability cap at 0.20)
    //   - Edge kernel sizes scale as 1/s (rounded, min 1)
    //   - Paper texture frequency scales as s
    //   - VEL_CLAMP scales as 1/s (with stability cap at 1.5)
    // Intentionally NOT scaled (would require ~1/s³ scaling, complex with
    // other interactions; second-order visual impact accepted at non-ref SCALE):
    //   - DT, DRAG, VISCOSITY, PAPER_TILT — velocity-update internals
    //   - EDGE_ETA — edge darkening intensity (per-step)
    //   - Evaporation rate, pressure decay — per-step rates
    //
    // Non-integer SCALE is allowed; DISPLAY_W/H are rounded to keep
    // canvas dimensions integer.
    //
    // CANVAS_OVERSCAN extends the simulated region past the visible viewport
    // (see #canvas CSS — inset: -2.5vh -2.5vw). The hidden margin absorbs
    // the edge-of-grid artifacts of the sim so the visible area only shows
    // the interior. 1.05 ↔ 2.5% past each side, matching the CSS.
    // ============================================================
    // SCALE can be set via the ?scale= URL query parameter. The UI slider
    // at the bottom of the page reads it and writes it (via page reload —
    // changing SCALE requires reallocating every Float32Array below, so a
    // reload is the cleanest way to get a fresh sim at a new resolution).
    // v0.89 — qualityHint pre-resolves a starting scale based on a static
    // device signal. Currently the only accepted hint is 'auto-mobile',
    // which raises SCALE for coarse-pointer devices (most mobiles benefit
    // from this without losing visible quality). Any explicit options.scale
    // always wins over the hint. The hint is one-shot: it only affects the
    // initial SCALE; it doesn't enable runtime adaptation.
    let _qualityHintScale = null;
    if (options.qualityHint === "auto-mobile") {
      // Use matchMedia rather than UA sniffing — pointer:coarse is the
      // standardized signal for touch-primary devices, which is what we
      // actually care about for "should this start at lower resolution."
      // The window check guards against non-browser environments.
      const _isCoarse =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches;
      if (_isCoarse) _qualityHintScale = 2.5;
    }
    const _urlScale = parseFloat(options.scale);
    let SCALE;
    if (isFinite(_urlScale) && _urlScale >= 1 && _urlScale <= 6) {
      SCALE = _urlScale;
    } else if (_qualityHintScale !== null) {
      SCALE = _qualityHintScale;
    } else {
      SCALE = 1.75;
    }
    const SCALE_REF = 2; // reference scale where constants were tuned
    let s_scale = SCALE / SCALE_REF; // dimensionless ratio
    let inv_s = 1 / s_scale;
    let inv_s2 = inv_s * inv_s;
    const CANVAS_OVERSCAN = 1.05;
    let GW = Math.max(
      120,
      Math.floor((_innerWidth() * CANVAS_OVERSCAN) / SCALE),
    );
    let GH = Math.max(
      80,
      Math.floor((_innerHeight() * CANVAS_OVERSCAN) / SCALE),
    );
    let N = GW * GH;
    let DISPLAY_W = Math.round(GW * SCALE);
    let DISPLAY_H = Math.round(GH * SCALE);

    // v2 — Canvas scale factor for proportional brush sizes.
    // Animation/visualization/splash presets were tuned for a typical
    // standalone canvas (~1200px wide). When the host element is much
    // smaller (e.g. 320px in an embedded card), the same gridRadius
    // covers proportionally more of the canvas and strokes look huge.
    // Auto-computing a downscale factor based on display width keeps
    // stroke widths visually consistent across canvas sizes. Capped at
    // 1.0 so large canvases use the original tuning unchanged.
    const REFERENCE_DISPLAY_W = 1200;
    let _canvasScale = Math.min(1.0, DISPLAY_W / REFERENCE_DISPLAY_W);
    // Callers can override the auto-computed value through options.canvasScale
    // passed to Watercolor.create() — applied below after options is parsed.
    if (typeof options.canvasScale === "number" && options.canvasScale > 0) {
      _canvasScale = options.canvasScale;
    }

    // ============================================================
    // STATE ARRAYS (flat Float32Arrays for speed)
    // ============================================================
    let wet = new Float32Array(N); // water amount per cell, 0..1
    let wetBlur = new Float32Array(N);
    let wetBlurTmp = new Float32Array(N);
    let u = new Float32Array(N); // x-velocity
    let v = new Float32Array(N); // y-velocity
    let u_new = new Float32Array(N);
    let v_new = new Float32Array(N);
    let pressure = new Float32Array(N);
    let paperH = new Float32Array(N); // paper height field, 0..1

    // v2.6 — CH pigment channels × 2 layers (suspended in water, deposited
    // on paper). N stays the CELL count; CH is the channel count. CH is
    // fixed here from create({ pigments }) — any length ≥ 1; the list is
    // resolved BEFORE the planes are sized (it used to resolve after
    // creation, which crashed on fewer than 3 entries) — and changes only
    // through palette() resizes and loadState. The GPU sim and the WebGL
    // render are 3-channel: at CH ≠ 3 the engine stays on the CPU paths
    // (the runs: true rule).
    let CH = 3;
    if (options.pigments !== undefined) {
      try {
        if (!Array.isArray(options.pigments) || options.pigments.length < 1)
          throw new Error("pigments must be a non-empty array of pigment specs");
        _customPigments = options.pigments.map((p, i) => _normalizePigment(p, i));
        CH = _customPigments.length;
        _applyActivePigments();
      } catch (e) {
        console.warn("washes: create({pigments}) ignored —", e.message);
        _customPigments = null;
        CH = 3;
      }
    }
    const _allocPlanes = () =>
      Array.from({ length: CH }, () => new Float32Array(N));
    let g = _allocPlanes();
    let d = _allocPlanes();
    let g_tmp = _allocPlanes();
    // v2.4 — glaze layering (opt-in `layering: 'glaze'`; the model lives in
    // the GLAZE block of src/washes-sim-core.js). Two dried bands plus the
    // re-wet trigger, allocated on first glaze use — mixed mode never pays
    // for them, and the core treats null bands as mixed.
    let _layering = "mixed";
    let _reactivation = 0.05;
    // v2.5 — scrub-to-lift: how strongly the pigment/rainbow brush works
    // dried glazes back into the wet wash; scales with brush pressure and
    // paint load. 0 restores the near-inert v2.4 behavior.
    let _pigmentScrub = 0.3;
    // v2.5 — wet stain: while a cell is wet, deposit lodges one-way into
    // the top dried band (staining pigments fast, liftable ones slowly),
    // so running water leaves a stain trail. 0 = off.
    let _wetStain = 0.25;
    // v2.6 — wetDarken: render-only knob (0..1, default 0 = off, bit-exact).
    // Wet cells render darker — the way real paper darkens where it is
    // soaked — scaled by the cell's wetness, so the effect fades as the
    // sheet dries. Applies to bare paper and painted cells alike, before
    // the mask tint (which is a UI overlay, not part of the sheet).
    let _wetDarken = 0;
    const WET_DARKEN_MAX = 0.3; // fraction of the colour removed at full knob + full wet
    // v2.4 — runs: free water flows downhill under gravity (sim-core RUNS)
    let _runs = false;
    // v2.6 — rounded run fronts: a drip's head slows against dry paper and
    // mounds into a bulb, and its push lands as a 3-cell cap (sim-core
    // 'Round fronts' note). 0 = off (default, bit-exact); 0..1 = rounding.
    let _runFront = 0;
    // v2.5 — lift-off bead gather: at stroke end (pointer lift / penUp),
    // a well-loaded deposit contracts toward the lift point (sim-core
    // LIFTB block — the meniscus-snap inverse of edge darkening).
    // 0 = off (default, bit-exact with v2.4); 0..1 = stamp strength.
    let _liftBead = 0;
    // v2.5 — droplet beading: surface tension pins standing water's edge
    // against dry paper during capillary spread (sim-core BEADING block),
    // so a loaded droplet holds as a bead and dries compact instead of
    // seeping flat. 0 = off (default, bit-exact); 0..1 = pin strength.
    let _beading = 0;
    // v2.5 — how fast suspended pigment outruns the retreating water at a
    // beading contact line (sim-core 'Pigment LEADS' note): 1 rides with
    // the water, below 1 lags (meeting lines harden), above 1 leads.
    let _beadingLead = 1.6;
    let fBase = null; // [CH×Float32Array] — every older dried glaze, merged
    let fTop = null;  // [CH×Float32Array] — the last glaze to dry
    let fArm = null;  // Uint8Array — 1 = dried since its last re-wetting
    function _allocGlazeBuffers() {
      fBase = _allocPlanes();
      fTop = _allocPlanes();
      fArm = new Uint8Array(N);
    }
    // Masking fluid layer (v0.13) — one float per cell, 0 = clean, 1 = fully
    // masked. Cells above MASK_THRESHOLD are frozen by every sim function.
    // See the MASK_INDEX block above for the full design rationale.
    let mask = new Float32Array(N);
    let maskActive = false;
    // v0.19 — mask rect bounds (mirror of activeRect for the mask layer).
    // Tracks the bounding box of cells with mask[i] > MASK_THRESHOLD. Every
    // sim phase that needs to skip masked cells can use these bounds to
    // skip the per-cell mask[i] memory load entirely outside the rect —
    // only doing the check inside the small rect where the mask actually
    // lives. For a typical localized mask (a moon, a tree silhouette),
    // that's a 5-10× speedup on the mask-check overhead, scaling with
    // (1 - maskRectArea / activeRectArea).
    //
    // Updated by:
    //   • paintAt MASK_INDEX branch — expands the rect when new mask cells
    //     cross the threshold
    //   • removeMask() — clears the rect along with the mask array
    //
    // Never actively shrunk during normal operation. A periodic shrink
    // would mirror activeRect's, but masks are typically painted once and
    // then left alone, so the rect stays right-sized after the first paint.
    let maskRectMinX = GW,
      maskRectMinY = GH,
      maskRectMaxX = -1,
      maskRectMaxY = -1;

    function maskRectIsEmpty() {
      return maskRectMaxX < maskRectMinX || maskRectMaxY < maskRectMinY;
    }

    function clearMaskRect() {
      maskRectMinX = GW;
      maskRectMinY = GH;
      maskRectMaxX = -1;
      maskRectMaxY = -1;
    }

    // Inline test helper for the hot path. Returns true if cell (x, y) is
    // even potentially masked — i.e. inside the mask rect. Caller still
    // needs to check mask[i] > MASK_THRESHOLD for the actual value, but
    // can skip that load entirely when this returns false.
    function cellInMaskRect(x, y) {
      return (
        x >= maskRectMinX &&
        x <= maskRectMaxX &&
        y >= maskRectMinY &&
        y <= maskRectMaxY
      );
    }

    // v0.19 — hot-path mask check used in all sim phases. Combines the
    // global maskActive flag with the rect bounds and the per-cell mask
    // value into a single inline expression that the JIT can flatten and
    // hoist. CRITICAL: most cells in a typical frame are NOT inside the
    // mask rect, so the rect-bounds compare short-circuits before the
    // mask[i] memory load — which is the whole point.
    //
    // Inlining: V8/JSC both inline small monomorphic functions; this
    // callsite gets the same codegen as if the expression were repeated
    // inline at each callsite, but with a single source of truth.
    function isMaskedAt(x, y, i) {
      return (
        maskActive &&
        x >= maskRectMinX &&
        x <= maskRectMaxX &&
        y >= maskRectMinY &&
        y <= maskRectMaxY &&
        mask[i] > MASK_THRESHOLD
      );
    }
    // Wet diffusion temp buffer — used by diffuseWet() to read previous-step
    // values while writing this-step values into wet[].
    let wet_tmp = new Float32Array(N);

    // ============================================================
    // IDLE-SKIP STATE — declared early so paintAt / resetSim / rewet can
    // reference markCanvasActive at init without hitting a TDZ on the
    // let bindings below. The actual idle-decision logic lives next to
    // the loop further down; this block is just storage + the wake helper.
    // ============================================================
    let framesSincePaint = 9999; // start "settled" — first paint wakes
    let framesSinceIdleCheck = 0;
    let framesSinceBars = 999; // start large so first frame updates bars
    let simIsIdle = false; // start active so initial state renders
    let lastTotalWet = 0;
    let lastTotalSuspended = 0;
    function markCanvasActive() {
      framesSincePaint = 0;
      simIsIdle = false;
      // v0.90 — during pause, this flag triggers a one-shot render in the
      // next frame so deposits made via paintAt/splash/traceSVG/etc. are
      // visible. The loop reads + clears it.
      if (_paused) _pauseDirty = true;
    }

    // Runtime-mutable sim tunables. Declared HERE (host-owned) because
    // the API reassigns them; the sim core re-reads them via env.live()
    // at every exported call. Relocated from the core at graduation.
    let evaporationRate = 0.9988;
    let dryingPaused = false;
    let edgeDarkeningEnabled = true;
    let _advectionMode = "semilag";
    let WET_DIFFUSION = Math.min(0.2, 0.1 * inv_s2);
    let PIGMENT_DIFFUSION = Math.min(0.2, 0.045 * inv_s2);
    let EDGE_KERNEL = Math.max(1, Math.round(4 * inv_s));
    let EDGE_KERNEL_LARGE = Math.max(1, Math.round(20 * inv_s));
    let wetBinary = new Float32Array(N);
    let wetBlurLarge = new Float32Array(N);
    let VEL_CLAMP = Math.min(1.5, 1.0 * inv_s);

    // >>> PART sim-core BEGIN — assembled from src/washes-sim-core.js;
    // edit THAT file, then run `npm run assemble` (CI enforces --check).
    // Graduated to a real ES module — see the file header for the
    // ownership contract (host owns state; core snapshots via env).
  const createSimCore = (function () {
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
function createSimCore(env) {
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
  return createSimCore;
  })();
    // <<< PART sim-core END

    // >>> PART sim-backend BEGIN — assembled from src/parts/sim-backend.part.js;
    // edit THAT file, then run `npm run assemble` (CI enforces --check).
    // ============================================================
    // SIM BACKEND SEAM (v1.16 — docs/gpu-migration MIGRATION.md Phase 0,
    // now in production). The de-facto contract the GPU module already
    // exposes (step / stampBrush / uploadState / downloadState /
    // getTextures / destroy) promoted to a real seam inside the lib:
    // the frame loop steps the sim through _simBackend instead of
    // calling simStep directly, so a worker or GPU backend can slot in
    // behind the same interface (backend/sim-backend.d.ts). The CPU
    // adapter is a faithful pass-through over existing code — proven by
    // the harness `backend` pattern (field-identical to direct simStep
    // driving) and the untouched equivalence/render goldens.
    // ============================================================
    function _unpackSimState(state) {
      // v2.6 — dual-shape: the planar N-channel layout marks itself with
      // `channels`; everything else is the original 3-channel interleave,
      // byte-identical.
      const stateCH = state.channels !== undefined ? state.channels : 3;
      if (stateCH !== 3) {
        if (stateCH !== CH)
          throw new Error(
            "washes: state carries " + stateCH + " channels but this instance has " + CH,
          );
        return _unpackSimStateN(state);
      }
      const f = state.fluid,
        p = state.pigment,
        dep = state.deposit;
      let anyMask = false;
      let mx0 = GW, mx1 = -1, my0 = GH, my1 = -1;
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        u[i] = f[i4];
        v[i] = f[i4 + 1];
        pressure[i] = f[i4 + 2];
        wet[i] = f[i4 + 3];
        g[0][i] = p[i4];
        g[1][i] = p[i4 + 1];
        g[2][i] = p[i4 + 2];
        d[0][i] = dep[i4];
        d[1][i] = dep[i4 + 1];
        d[2][i] = dep[i4 + 2];
        mask[i] = dep[i4 + 3];
        if (mask[i] > MASK_THRESHOLD) {
          anyMask = true;
          const x = i % GW,
            y = (i / GW) | 0;
          if (x < mx0) mx0 = x;
          if (x > mx1) mx1 = x;
          if (y < my0) my0 = y;
          if (y > my1) my1 = y;
        }
      }
      // v2.4 — dried glaze bands, when the state carries them and this
      // instance is glazing (loadState switches the mode before unpacking).
      const fbp = state.fixedBase, ftp = state.fixedTop;
      if (fbp && ftp && fBase !== null && _layering === "glaze") {
        for (let i = 0; i < N; i++) {
          const i4 = i * 4;
          fBase[0][i] = fbp[i4]; fBase[1][i] = fbp[i4 + 1]; fBase[2][i] = fbp[i4 + 2];
          fTop[0][i] = ftp[i4]; fTop[1][i] = ftp[i4 + 1]; fTop[2][i] = ftp[i4 + 2];
          fArm[i] = ftp[i4 + 3] > 0.5 ? 1 : 0;
        }
      }
      maskActive = anyMask;
      if (anyMask) {
        maskRectMinX = mx0;
        maskRectMaxX = mx1;
        maskRectMinY = my0;
        maskRectMaxY = my1;
      }
      // Restored content is unknown to the rect tracker — start full and
      // let the next shrink scan tighten to what actually arrived.
      // v2.6.1 — same for the channel-activity list: the snapshot's mass
      // arrived outside the stamp choke points, so re-scan the planes.
      _simCore.recomputeChannelActivity();
      setActiveRectFull();
      markCanvasActive();
    }

    // v2.6 — the planar N-channel unpack (channel k of pigment/deposit at
    // [k·N, (k+1)·N); mask and arm are their own planes).
    function _unpackSimStateN(state) {
      const f = state.fluid;
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        u[i] = f[i4];
        v[i] = f[i4 + 1];
        pressure[i] = f[i4 + 2];
        wet[i] = f[i4 + 3];
      }
      for (let k = 0; k < CH; k++) {
        g[k].set(state.pigment.subarray(k * N, (k + 1) * N));
        d[k].set(state.deposit.subarray(k * N, (k + 1) * N));
      }
      mask.set(state.mask);
      let anyMask = false;
      let mx0 = GW, mx1 = -1, my0 = GH, my1 = -1;
      for (let i = 0; i < N; i++) {
        if (mask[i] > MASK_THRESHOLD) {
          anyMask = true;
          const x = i % GW,
            y = (i / GW) | 0;
          if (x < mx0) mx0 = x;
          if (x > mx1) mx1 = x;
          if (y < my0) my0 = y;
          if (y > my1) my1 = y;
        }
      }
      if (state.fixedBase && state.fixedTop && state.arm &&
          fBase !== null && _layering === "glaze") {
        for (let k = 0; k < CH; k++) {
          fBase[k].set(state.fixedBase.subarray(k * N, (k + 1) * N));
          fTop[k].set(state.fixedTop.subarray(k * N, (k + 1) * N));
        }
        fArm.set(state.arm);
      }
      maskActive = anyMask;
      if (anyMask) {
        maskRectMinX = mx0;
        maskRectMaxX = mx1;
        maskRectMinY = my0;
        maskRectMaxY = my1;
      }
      _simCore.recomputeChannelActivity(); // v2.6.1 — see the @1 unpack
      setActiveRectFull();
      markCanvasActive();
    }

    const _simBackend = (function _createCpuBackend() {
      let queued = [];
      let destroyed = false;
      return {
        capabilities: {
          gpu: false,
          zeroCopyRender: false,
          textureBrushes: true,
          ink: true,
          maxStampsPerStep: Infinity,
        },
        step(params) {
          if (destroyed) return;
          if (queued.length) {
            for (let i = 0; i < queued.length; i++) {
              const s = queued[i];
              // brushType 0 (pigment) is the only stamp routed through
              // the seam today; paintAt applies deposit + wet + pressure
              // with the same math the pointer path uses. Other types
              // keep their dedicated verbs until Phase 1.
              if (s.brushType === 0)
                paintAt(s.cx, s.cy, s.radius, s.pigmentIdx, s.strength);
            }
            queued.length = 0;
          }
          simStep(params);
        },
        stampBrush(stamps) {
          if (destroyed || !stamps || !stamps.length) return;
          for (let i = 0; i < stamps.length; i++) queued.push(stamps[i]);
        },
        uploadState(state) {
          if (!destroyed) _unpackSimState(state);
        },
        downloadState(out) {
          if (destroyed) return;
          const s = _packGpuState();
          out.fluid.set(s.fluid);
          out.pigment.set(s.pigment);
          out.deposit.set(s.deposit);
          out.paper.set(s.paper);
          // v2.6 — the planar layout marks itself and carries mask/arm
          if (s.channels !== undefined) out.channels = s.channels;
          if (s.mask && out.mask) out.mask.set(s.mask);
          if (s.arm && out.arm) out.arm.set(s.arm);
          // v2.4 — optional dried glaze bands
          if (s.fixedBase && out.fixedBase) out.fixedBase.set(s.fixedBase);
          if (s.fixedTop && out.fixedTop) out.fixedTop.set(s.fixedTop);
        },
        getTextures() {
          return null;
        },
        destroy() {
          destroyed = true;
          queued.length = 0;
        },
      };
    })();
    // <<< PART sim-backend END

    // ============================================================
    // KUBELKA–MUNK COMPOSITING (§5)
    // Returns reflectance R of a layer of given thickness x with
    // weighted K and S, composited over a paper background of
    // reflectance Rbg, for a single wavelength channel.
    // ============================================================
    function kmReflect(K, S, x, Rbg) {
      if (S < 1e-5) S = 1e-5;
      const a = 1 + K / S;
      const b = Math.sqrt(Math.max(0, a * a - 1));
      let bSx = b * S * x;
      if (bSx > 12) bSx = 12; // caps exp at e^12; visually equivalent
      // v1.14 — sinh and cosh share one exponential. With e = exp(bSx):
      //   2·denom = 2(a·sinh + b·cosh) = (a+b)·e − (a−b)/e
      // and the ½ factors cancel in Rlayer = sinh/denom (Tlayer picks up
      // a 2). One exp instead of sinh+cosh in the hottest render call
      // (3× per pigmented cell per frame): measured ~1.2× on the isolated
      // call (V8's sinh/cosh are decent; the sqrt and divides dominate).
      // For tiny bSx the (e − 1/e) difference loses RELATIVE precision,
      // but the absolute error stays ~1e-16 with Rlayer→0 there — far
      // below the 8-bit output quantum. Verified vs the sinh/cosh form:
      // 10M-sample domain sweep max |ΔR| = 1.9e-14 with zero 8-bit flips,
      // and byte-identical render goldens on all scenarios.
      const e = Math.exp(bSx);
      const inv = 1 / e;
      const denom2 = (a + b) * e - (a - b) * inv;
      if (denom2 < 2e-9) return 0;
      const Rlayer = (e - inv) / denom2;
      const Tlayer = (2 * b) / denom2;
      let R = Rlayer + (Tlayer * Tlayer * Rbg) / (1 - Rlayer * Rbg);
      if (R < 0) R = 0;
      else if (R > 1) R = 1;
      return R;
    }

    // v2.4 — one Kubelka–Munk LAYER over a background, all three channels:
    // the pigment mix (x0,x1,x2; sum xs > 0) as its own film of thickness
    // min(xs, 4) over reflectance (bgR,bgG,bgB). Results land in the
    // _kmR/_kmG/_kmB scratch (no allocation in the render loop). The
    // arithmetic is exactly render()'s single-mixture block, so a glaze
    // cell with ONE non-empty layer renders bit-identically to mixed mode.
    let _kmR = 0, _kmG = 0, _kmB = 0;
    function _kmLayer(P0, P1, P2, x0, x1, x2, xs, bgR, bgG, bgB) {
      const inv = 1 / xs;
      const w0 = x0 * inv,
        w1 = x1 * inv,
        w2 = x2 * inv;
      const Kr = P0.K[0] * w0 + P1.K[0] * w1 + P2.K[0] * w2;
      const Kg = P0.K[1] * w0 + P1.K[1] * w1 + P2.K[1] * w2;
      const Kb = P0.K[2] * w0 + P1.K[2] * w1 + P2.K[2] * w2;
      const Sr = P0.S[0] * w0 + P1.S[0] * w1 + P2.S[0] * w2;
      const Sg = P0.S[1] * w0 + P1.S[1] * w1 + P2.S[1] * w2;
      const Sb = P0.S[2] * w0 + P1.S[2] * w1 + P2.S[2] * w2;
      const thickness = xs < 4 ? xs : 4;
      _kmR = kmReflect(Kr, Sr, thickness, bgR);
      _kmG = kmReflect(Kg, Sg, thickness, bgG);
      _kmB = kmReflect(Kb, Sb, thickness, bgB);
    }

    // v2.6 — the N-channel twin: vals[k] is channel k's amount in this
    // film. Same math (concentration-weighted K/S per RGB wavelength,
    // one KM film); accumulators start at 0, which is exact.
    //
    // v2.6.1 — three refinements, each bit-exact against the plain
    // 0..CH-1 loop because a zero amount contributes exactly +0.0 to
    // every accumulator and the active list stays in ascending k order
    // (so the nonzero adds happen in the same sequence):
    //   - iterate the sim core's active-channel list (_rAIdx/_rAN,
    //     hoisted by render() before any call lands here) instead of
    //     all CH channels;
    //   - skip channels with no amount in THIS film (different inks sit
    //     in different places on the sheet);
    //   - read K/S from the flat copies (_pigKFlat/_pigSFlat at k*3+c,
    //     refreshed per render by _refreshKSFlat) instead of chasing
    //     PIGMENTS[k].K[c] through two objects per term.
    let _rAIdx = null, _rAN = 0;
    let _pigKFlat = null, _pigSFlat = null;
    function _refreshKSFlat() {
      if (!_pigKFlat || _pigKFlat.length !== CH * 3) {
        _pigKFlat = new Float64Array(CH * 3);
        _pigSFlat = new Float64Array(CH * 3);
      }
      // Copied per render, not cached: PIGMENTS can swap wholesale
      // (palette, gouache mode) and PIGMENTS_LERPED mutates in place on
      // paperColor() changes. CH×6 doubles is nothing next to one row
      // of cells.
      for (let k = 0; k < CH; k++) {
        const P = PIGMENTS[k], o = k * 3;
        _pigKFlat[o] = P.K[0]; _pigKFlat[o + 1] = P.K[1]; _pigKFlat[o + 2] = P.K[2];
        _pigSFlat[o] = P.S[0]; _pigSFlat[o + 1] = P.S[1]; _pigSFlat[o + 2] = P.S[2];
      }
    }
    function _kmLayerN(vals, xs, bgR, bgG, bgB) {
      const inv = 1 / xs;
      let Kr = 0, Kg = 0, Kb = 0, Sr = 0, Sg = 0, Sb = 0;
      for (let ci = 0; ci < _rAN; ci++) {
        const k = _rAIdx[ci];
        const xv = vals[k];
        if (xv === 0) continue;
        const w = xv * inv;
        const o = k * 3;
        Kr += _pigKFlat[o] * w; Kg += _pigKFlat[o + 1] * w; Kb += _pigKFlat[o + 2] * w;
        Sr += _pigSFlat[o] * w; Sg += _pigSFlat[o + 1] * w; Sb += _pigSFlat[o + 2] * w;
      }
      const thickness = xs < 4 ? xs : 4;
      _kmR = kmReflect(Kr, Sr, thickness, bgR);
      _kmG = kmReflect(Kg, Sg, thickness, bgG);
      _kmB = kmReflect(Kb, Sb, thickness, bgB);
    }
    // Per-cell scratch for the generic render loop (no per-cell allocs).
    let _rwx = null, _rbx = null, _rtx = null;
    function _ensureRenderScratch() {
      if (!_rwx || _rwx.length !== CH) {
        _rwx = new Float64Array(CH);
        _rbx = new Float64Array(CH);
        _rtx = new Float64Array(CH);
      }
    }

    // ============================================================
    // RENDER — KM compositing per cell, then upscale to display canvas
    // ============================================================
    const renderCanvas = document.createElement("canvas");
    renderCanvas.width = GW;
    renderCanvas.height = GH;
    const renderCtx = renderCanvas.getContext("2d");
    let imgData = renderCtx.createImageData(GW, GH);

    // canvas is declared at the top of the factory (per-instance,
    // mounted inside targetEl). Size it here and create the 2D context
    // the render path uses.
    //
    // v2.3 — opaque canvas mode. { opaque: true } creates the display
    // context with { alpha: false }, so the compositor can treat the
    // whole layer as opaque instead of alpha-blending it against the
    // page every frame. The engine then supplies its own backdrop —
    // paperColor — under the pigment (see render()), and the
    // transparent-canvas features (transparent(true), background())
    // are refused with a warning: nothing can show through.
    const opaqueCanvas = !!options.opaque;
    canvas.width = DISPLAY_W;
    canvas.height = DISPLAY_H;
    const ctx = opaqueCanvas
      ? canvas.getContext("2d", { alpha: false })
      : canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    // Paper base colors per channel (warm cream). Mutable so the paper
    // picker UI can change them at runtime — every site that uses them
    // (the render loop's KM substrate, the swatch canvases, the cursor
    // color computation) re-reads on demand, so a reassignment plus a
    // swatch rebuild is all that's needed to recolor the paper.
    let PAPER_R_BASE = 0.985;
    let PAPER_G_BASE = 0.965;
    let PAPER_B_BASE = 0.918;

    // v2.3 — paper color as a CSS string, re-read on demand so it tracks
    // paperColor() changes. Used by opaque mode as the display backdrop.
    const _paperCss = () =>
      `rgb(${Math.round(PAPER_R_BASE * 255)},${Math.round(
        PAPER_G_BASE * 255,
      )},${Math.round(PAPER_B_BASE * 255)})`;
    // Opaque contexts start out black; paint paper immediately so the
    // sheet never flashes dark while boot (or deferred paper generation)
    // is still running.
    if (opaqueCanvas) {
      ctx.fillStyle = _paperCss();
      ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
    }

    // render(forceFull=false) — write RGBA pixels to imgData, then push to
    // renderCanvas and scale to the display canvas.
    //
    // v0.10 localization: when the active rect is non-empty and forceFull
    // is false, the per-cell KM/alpha loop iterates only over the active
    // rect. Cells outside the rect have frozen state (active rect tracks
    // all dynamics by definition), so the imgData bytes left over from
    // when they WERE rendered still match their current sim state.
    //
    // putImageData transfers the full imgData buffer each call regardless
    // — its cost is a memcpy, dwarfed by the per-cell KM math we just
    // avoided. The scale to the display canvas is GPU work, also fixed.
    //
    // forceFull is set by callers that change something which affects
    // v0.86 — Wetness heatmap renderer. Creates (lazily) an overlay
    // canvas matching the main canvas dimensions, then maps wet[] through
    // a two-color gradient and writes the result to that overlay.
    // Compositing is via the browser (overlay sits above main canvas at
    // z-index 10), not via the lib's own pixel pipeline, so toggling on
    // and off is cheap and the heatmap doesn't affect the simulation.
    function _renderWetnessHeatmap() {
      if (!_wetnessHeatmapEnabled) {
        if (_wetnessOverlayCanvas) _wetnessOverlayCanvas.style.opacity = "0";
        return;
      }
      // v2 — On GPU sim, wet lives on a texture and CPU wet[] is stale.
      // Pull the wet channel back so the heatmap shows live data. Cost
      // is one readPixels per render frame while the overlay is on; the
      // overlay is opt-in, so the cost is bounded to debug/diagnostic
      // usage. (Bug #9.)
      if (useGpuSim && gpuSimHandle) _readWetFromGpu();
      // Lazy-create the overlay canvas the first time the heatmap is
      // shown. Sized in display pixels, same as the main canvas.
      if (!_wetnessOverlayCanvas) {
        _wetnessOverlayCanvas = document.createElement("canvas");
        _wetnessOverlayCanvas.width = canvas.width;
        _wetnessOverlayCanvas.height = canvas.height;
        _wetnessOverlayCanvas.style.cssText =
          "display:block;position:absolute;inset:0;width:100%;height:100%;" +
          "pointer-events:none;z-index:10;opacity:0;" +
          "transition:opacity 0.18s ease-out;";
        targetEl.appendChild(_wetnessOverlayCanvas);
        _wetnessOverlayCtx = _wetnessOverlayCanvas.getContext("2d");
      }
      // Resize overlay if canvas was resized.
      if (
        _wetnessOverlayCanvas.width !== canvas.width ||
        _wetnessOverlayCanvas.height !== canvas.height
      ) {
        _wetnessOverlayCanvas.width = canvas.width;
        _wetnessOverlayCanvas.height = canvas.height;
        _wetnessOverlayImageData = null;
      }
      // The simulation grid is smaller than the display canvas. Render
      // the heatmap at grid resolution into a small ImageData, then let
      // the browser's drawImage upsample. This is much faster than
      // touching every display pixel.
      if (!_wetnessOverlayImageData || _wetnessOverlayImageData.width !== GW) {
        _wetnessOverlayImageData = _wetnessOverlayCtx.createImageData(GW, GH);
      }
      const dst = _wetnessOverlayImageData.data;
      const r0 = _wetnessLowColor[0],
        g0 = _wetnessLowColor[1],
        b0 = _wetnessLowColor[2];
      const r1 = _wetnessHighColor[0],
        g1 = _wetnessHighColor[1],
        b1 = _wetnessHighColor[2];
      // wet[] is 0..~1.5. Normalize against MAX_WET so saturated cells
      // hit the full high-color. Below MASK_THRESHOLD render fully
      // transparent (no overlay over genuinely dry paper, so the user
      // can see the painting underneath the gradient).
      const MAX_WET = 1.0;
      for (let i = 0; i < N; i++) {
        const w = wet[i];
        const di = i * 4;
        if (w < MASK_THRESHOLD) {
          dst[di + 3] = 0;
          continue;
        }
        let t = w / MAX_WET;
        if (t > 1) t = 1;
        dst[di] = (r0 + (r1 - r0) * t) | 0;
        dst[di + 1] = (g0 + (g1 - g0) * t) | 0;
        dst[di + 2] = (b0 + (b1 - b0) * t) | 0;
        dst[di + 3] = 160; // ~63% alpha so painting stays visible underneath
      }
      // Upload the grid-resolution ImageData to a tiny offscreen canvas
      // so we can use drawImage's bilinear upsampling to fill the
      // full-size overlay. Putting ImageData directly is 1:1 pixel
      // (would render the overlay at grid resolution scaled by CSS,
      // which looks blocky on retina).
      if (!_wetnessOverlayCanvas._tinyCanvas) {
        _wetnessOverlayCanvas._tinyCanvas = document.createElement("canvas");
        _wetnessOverlayCanvas._tinyCanvas.width = GW;
        _wetnessOverlayCanvas._tinyCanvas.height = GH;
        _wetnessOverlayCanvas._tinyCtx =
          _wetnessOverlayCanvas._tinyCanvas.getContext("2d");
      }
      if (_wetnessOverlayCanvas._tinyCanvas.width !== GW) {
        _wetnessOverlayCanvas._tinyCanvas.width = GW;
        _wetnessOverlayCanvas._tinyCanvas.height = GH;
      }
      _wetnessOverlayCanvas._tinyCtx.putImageData(
        _wetnessOverlayImageData,
        0,
        0,
      );
      _wetnessOverlayCtx.clearRect(0, 0, canvas.width, canvas.height);
      _wetnessOverlayCtx.imageSmoothingEnabled = true;
      _wetnessOverlayCtx.drawImage(
        _wetnessOverlayCanvas._tinyCanvas,
        0,
        0,
        GW,
        GH,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      _wetnessOverlayCanvas.style.opacity = "1";
    }

    // pixels outside the active rect — currently just paper color change.
    // The "Transparent" toggle only changes body CSS, not canvas pixels.
    //
    // v2.4 — render-dirty box: a grid-cell bounding box the NEXT render()
    // redraws in addition to the active rect, then clears. For changes
    // that alter how cells look without being sim dynamics — dry() is the
    // first client (it settles cells and empties the rect, so before this
    // its "explicit" render() returned early and stale damp-sheen pixels
    // lingered until something forced a full redraw).
    let _rdMinX = 0, _rdMaxX = -1, _rdMinY = 0, _rdMaxY = -1;
    function _markRenderDirty(x0, y0, x1, y1) {
      if (_rdMaxX < _rdMinX) {
        _rdMinX = x0; _rdMaxX = x1; _rdMinY = y0; _rdMaxY = y1;
      } else {
        if (x0 < _rdMinX) _rdMinX = x0;
        if (x1 > _rdMaxX) _rdMaxX = x1;
        if (y0 < _rdMinY) _rdMinY = y0;
        if (y1 > _rdMaxY) _rdMaxY = y1;
      }
    }
    function _redrawNow() {
      if (useGPU && gpuAvailable) gpuRender();
      else render();
    }
    function render(forceFull) {
      const data = imgData.data;
      const P0 = PIGMENTS[0],
        P1 = PIGMENTS[1],
        P2 = PIGMENTS[2];

      // Alpha fade-in for the lowest pigment amounts. Cells with xt above
      // this threshold render fully opaque (so painted regions look exactly
      // the way they would over an opaque cream canvas — KM math unchanged);
      // cells with xt = 0 go fully transparent (body color shows through);
      // a thin transition band gives anti-aliased edges instead of a hard cut.
      const ALPHA_FULL_AT = 0.012;
      const ALPHA_SCALE = 255 / ALPHA_FULL_AT;

      // Determine iteration bounds. Empty rect + !forceFull = skip the per-cell
      // loop entirely; imgData is already correct for the frozen state, so
      // pushing it again would just waste a memcpy + draw.
      let yStart, yEnd, xStart, xEnd, isFull;
      // v2.4 — the render-dirty box (see _markRenderDirty) is drawn along
      // with the active rect: cells whose LOOK changed without being part
      // of the dynamics (dry() settling them) would otherwise keep stale
      // pixels. Empty box = exactly the old behavior.
      if (_layering === "glaze") {
        // v2.4 — a settle changes a cell's layered colour, possibly in the
        // same step the shrink scan empties the active rect.
        const _st = takeSettledRect();
        if (_st.maxX >= _st.minX)
          _markRenderDirty(_st.minX, _st.minY, _st.maxX, _st.maxY);
      }
      const _hasDirty = _rdMaxX >= _rdMinX;
      if (forceFull) {
        yStart = 0;
        yEnd = GH - 1;
        xStart = 0;
        xEnd = GW - 1;
        isFull = true;
      } else if (activeRectIsEmpty()) {
        if (!_hasDirty) return;
        yStart = Math.max(0, _rdMinY);
        yEnd = Math.min(GH - 1, _rdMaxY);
        xStart = Math.max(0, _rdMinX);
        xEnd = Math.min(GW - 1, _rdMaxX);
        isFull =
          yStart === 0 && yEnd === GH - 1 && xStart === 0 && xEnd === GW - 1;
      } else {
        const _rb = rectBounds();
        yStart = Math.max(0, _rb.minY);
        yEnd = Math.min(GH - 1, _rb.maxY);
        xStart = Math.max(0, _rb.minX);
        xEnd = Math.min(GW - 1, _rb.maxX);
        if (_hasDirty) {
          if (_rdMinY < yStart) yStart = Math.max(0, _rdMinY);
          if (_rdMaxY > yEnd) yEnd = Math.min(GH - 1, _rdMaxY);
          if (_rdMinX < xStart) xStart = Math.max(0, _rdMinX);
          if (_rdMaxX > xEnd) xEnd = Math.min(GW - 1, _rdMaxX);
        }
        isFull =
          yStart === 0 && yEnd === GH - 1 && xStart === 0 && xEnd === GW - 1;
      }
      if (_hasDirty) {
        _rdMinX = 0; _rdMaxX = -1; _rdMinY = 0; _rdMaxY = -1;
      }

      // v2.6 — generic CH branch (the 3-channel body below is the frozen
      // original). Identical per-cell math with channel loops; the render
      // goldens pin the 3-channel path, the n-channels tests cover this one.
      if (CH !== 3) {
        _ensureRenderScratch();
        // v2.6.1 — per-render hoists for the KM path: the sim core's
        // active-channel list (inactive planes are all-zero, so reading
        // them adds exactly +0.0 — skipping is bit-identical) and the
        // flat K/S copies _kmLayerN reads. Scratch slots of inactive
        // channels are never read (_kmLayerN iterates the same list), so
        // they need no clearing.
        _refreshKSFlat();
        const _act = _simCore.channelActivity();
        _rAIdx = _act.idx; _rAN = _act.count;
        const glazeOnN = _layering === "glaze" && fBase !== null;
        const _fadePxN = _edgeFadePixels;
        const _fadeActiveN = _fadePxN > 0;
        const _GWm1N = GW - 1;
        const _GHm1N = GH - 1;
        const _invFadeN = _fadeActiveN ? 1 / _fadePxN : 0;
        for (let y = yStart; y <= yEnd; y++) {
          const yo = y * GW;
          const rowMaybeMasked =
            maskActive && y >= maskRectMinY && y <= maskRectMaxY;
          const _distY = _fadeActiveN ? Math.min(y, _GHm1N - y) : 0;
          for (let x = xStart; x <= xEnd; x++) {
            const i = yo + x;
            let xt = 0;
            for (let ci = 0, k = _rAIdx[0]; ci < _rAN; k = _rAIdx[++ci]) {
              const xv = g[k][i] + d[k][i];
              _rwx[k] = xv;
              xt += xv;
            }
            let bxt = 0, txt = 0, fxt = 0;
            if (glazeOnN) {
              for (let ci = 0, k = _rAIdx[0]; ci < _rAN; k = _rAIdx[++ci]) {
                const bv = fBase[k][i];
                _rbx[k] = bv;
                bxt += bv;
              }
              for (let ci = 0, k = _rAIdx[0]; ci < _rAN; k = _rAIdx[++ci]) {
                const tv = fTop[k][i];
                _rtx[k] = tv;
                txt += tv;
              }
              fxt = xt;
              xt = bxt + txt + fxt;
            }
            const ph = paperH[i];
            const tex = (ph - 0.5) * 0.06;
            const PR = PAPER_R_BASE + tex;
            const PG = PAPER_G_BASE + tex;
            const PB = PAPER_B_BASE + tex;
            let R, G, B;
            if (xt < 0.004) {
              const dampSheen = wet[i] * 0.018;
              R = PR + dampSheen;
              G = PG + dampSheen;
              B = PB + dampSheen * 1.2;
            } else if (glazeOnN) {
              R = PR; G = PG; B = PB;
              if (bxt > 1e-6) {
                _kmLayerN(_rbx, bxt, R, G, B);
                R = _kmR; G = _kmG; B = _kmB;
              }
              if (txt > 1e-6) {
                _kmLayerN(_rtx, txt, R, G, B);
                R = _kmR; G = _kmG; B = _kmB;
              }
              if (fxt > 1e-6) {
                _kmLayerN(_rwx, fxt, R, G, B);
                R = _kmR; G = _kmG; B = _kmB;
              }
            } else {
              _kmLayerN(_rwx, xt, PR, PG, PB);
              R = _kmR; G = _kmG; B = _kmB;
            }
            // v2.6 — wet darkening (render-only; default 0 leaves the
            // branch untaken and the output bit-exact)
            if (_wetDarken > 0) {
              const _wf = wet[i];
              if (_wf > 0.003) {
                const _f = 1 - _wetDarken * WET_DARKEN_MAX * (_wf > 1 ? 1 : _wf);
                R *= _f; G *= _f; B *= _f;
              }
            }
            let alpha = xt >= ALPHA_FULL_AT ? 255
              : transparentBg ? xt * ALPHA_SCALE
              : 255;
            if (
              _maskTintVisible &&
              rowMaybeMasked &&
              x >= maskRectMinX &&
              x <= maskRectMaxX &&
              mask[i] > MASK_THRESHOLD
            ) {
              const maskVis = Math.min(
                1,
                (mask[i] - MASK_THRESHOLD) / (MASK_VISUAL_FULL - MASK_THRESHOLD),
              );
              const tb = maskVis * MASK_TINT_PEAK;
              R = R * (1 - tb) + 0.96 * tb;
              G = G * (1 - tb) + 0.86 * tb;
              B = B * (1 - tb) + 0.42 * tb;
              const maskAlpha = maskVis * 215;
              if (maskAlpha > alpha) alpha = maskAlpha;
            }
            const j = i * 4;
            data[j] = R * 255;
            data[j + 1] = G * 255;
            data[j + 2] = B * 255;
            if (_fadeActiveN) {
              const distX = x < _GWm1N - x ? x : _GWm1N - x;
              const dist = distX < _distY ? distX : _distY;
              if (dist < _fadePxN) {
                let t = dist * _invFadeN;
                if (t < 0) t = 0;
                else if (t > 1) t = 1;
                alpha *= t * t * (3 - 2 * t);
              }
            }
            data[j + 3] = alpha;
          }
        }
      } else {
      // Hoist the array refs once. The original loop accessed g[k][i] via
      // two-level lookup; localized or not, the cached refs help.
      const g0 = g[0],
        g1 = g[1],
        g2 = g[2];
      const d0 = d[0],
        d1 = d[1],
        d2 = d[2];
      // v2.4 — glaze: dried bands are composited as KM layers beneath the
      // fresh wash (see the per-cell glaze branch).
      const glazeOn = _layering === "glaze" && fBase !== null;
      const fb0 = glazeOn ? fBase[0] : null,
        fb1 = glazeOn ? fBase[1] : null,
        fb2 = glazeOn ? fBase[2] : null;
      const ft0 = glazeOn ? fTop[0] : null,
        ft1 = glazeOn ? fTop[1] : null,
        ft2 = glazeOn ? fTop[2] : null;

      // v0.88 — precompute edge fade constants. Active only when
      // _edgeFadePixels > 0. We compute the alpha multiplier as
      // smoothstep(0, fade, dist_to_nearest_edge) — cells far from any
      // edge get 1.0, cells right at the edge get 0.0.
      const _fadePx = _edgeFadePixels;
      const _fadeActive = _fadePx > 0;
      const _GWm1 = GW - 1;
      const _GHm1 = GH - 1;
      const _invFade = _fadeActive ? 1 / _fadePx : 0;

      for (let y = yStart; y <= yEnd; y++) {
        const yo = y * GW;
        // v0.19 — mask rect optimization. Outside the mask rect's row
        // range, the mask tint branch can be skipped entirely without
        // even loading mask[i] for cells in this row.
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        // v0.88 — y-distance to nearest horizontal edge. Hoisted out
        // of the inner loop since it depends only on y.
        const _distY = _fadeActive ? Math.min(y, _GHm1 - y) : 0;
        for (let x = xStart; x <= xEnd; x++) {
          const i = yo + x;

          const x0 = g0[i] + d0[i];
          const x1 = g1[i] + d1[i];
          const x2 = g2[i] + d2[i];
          let xt = x0 + x1 + x2;
          // v2.4 — glaze: the dried bands are layers of their own beneath
          // the fresh (g+d) wash. xt becomes the all-layer total (it drives
          // the bare-paper threshold and alpha); for a cell with one
          // non-empty layer it equals that layer's sum exactly.
          let bx0 = 0, bx1 = 0, bx2 = 0, bxt = 0;
          let tx0 = 0, tx1 = 0, tx2 = 0, txt = 0, fxt = 0;
          if (glazeOn) {
            bx0 = fb0[i]; bx1 = fb1[i]; bx2 = fb2[i];
            bxt = bx0 + bx1 + bx2;
            tx0 = ft0[i]; tx1 = ft1[i]; tx2 = ft2[i];
            txt = tx0 + tx1 + tx2;
            fxt = xt;
            xt = bxt + txt + fxt;
          }
          const ph = paperH[i];

          // Paper texture: subtle warm variation
          const tex = (ph - 0.5) * 0.06;
          const PR = PAPER_R_BASE + tex;
          const PG = PAPER_G_BASE + tex;
          const PB = PAPER_B_BASE + tex;

          let R, G, B;

          if (xt < 0.004) {
            // Just paper (with possible dampness sheen)
            const dampSheen = wet[i] * 0.018;
            R = PR + dampSheen;
            G = PG + dampSheen;
            B = PB + dampSheen * 1.2;
          } else if (glazeOn) {
            // v2.4 — KM layering: paper → base band → top band → fresh
            // wash, each film composited over the reflectance beneath it.
            // Order matters with scattering pigments: blue over yellow is
            // not yellow over blue (and neither is the wet mix).
            R = PR; G = PG; B = PB;
            if (bxt > 1e-6) {
              _kmLayer(P0, P1, P2, bx0, bx1, bx2, bxt, R, G, B);
              R = _kmR; G = _kmG; B = _kmB;
            }
            if (txt > 1e-6) {
              _kmLayer(P0, P1, P2, tx0, tx1, tx2, txt, R, G, B);
              R = _kmR; G = _kmG; B = _kmB;
            }
            if (fxt > 1e-6) {
              _kmLayer(P0, P1, P2, x0, x1, x2, fxt, R, G, B);
              R = _kmR; G = _kmG; B = _kmB;
            }
          } else {
            const inv = 1 / xt;
            const w0 = x0 * inv,
              w1 = x1 * inv,
              w2 = x2 * inv;
            // Weighted K and S
            const Kr = P0.K[0] * w0 + P1.K[0] * w1 + P2.K[0] * w2;
            const Kg = P0.K[1] * w0 + P1.K[1] * w1 + P2.K[1] * w2;
            const Kb = P0.K[2] * w0 + P1.K[2] * w1 + P2.K[2] * w2;
            const Sr = P0.S[0] * w0 + P1.S[0] * w1 + P2.S[0] * w2;
            const Sg = P0.S[1] * w0 + P1.S[1] * w1 + P2.S[1] * w2;
            const Sb = P0.S[2] * w0 + P1.S[2] * w1 + P2.S[2] * w2;

            const thickness = xt < 4 ? xt : 4;

            R = kmReflect(Kr, Sr, thickness, PR);
            G = kmReflect(Kg, Sg, thickness, PG);
            B = kmReflect(Kb, Sb, thickness, PB);
          }

          // v2.6 — wet darkening (render-only; default 0 leaves the branch
          // untaken and the output bit-exact). Same math as the generic-CH
          // branch and the WebGL shader.
          if (_wetDarken > 0) {
            const _wf = wet[i];
            if (_wf > 0.003) {
              const _f = 1 - _wetDarken * WET_DARKEN_MAX * (_wf > 1 ? 1 : _wf);
              R *= _f; G *= _f; B *= _f;
            }
          }

          // Alpha: pigment thickness determines opacity in the body-bg-shows-
          // through scheme. Saturated cells are fully opaque, sparse cells
          // anti-alias against the page background.
          // v1.12 — only let paper-thin areas go transparent when the canvas
          // is in transparent mode; otherwise paper is a solid sheet (the
          // historical look, and what an opaque-background page expects).
          let alpha = xt >= ALPHA_FULL_AT ? 255
            : transparentBg ? xt * ALPHA_SCALE
            : 255;

          // v0.13.1 — translucent diffused masking-fluid tint. Computed AFTER
          // the normal KM/paper render so the user sees through the mask to
          // whatever pigment + paper is underneath, with a warm yellow shift.
          //
          // The blend amount ramps continuously with mask[i]: very lightly
          // masked cells (just over threshold) get a faint hint; fully masked
          // cells get the strongest tint, capped at MASK_TINT_PEAK so even
          // dense mask never fully obscures the pigment beneath. Soft edges
          // fall out of the brush stamp's natural falloff — neighboring cells
          // have smoothly varying mask values, and the visual scales with them.
          // v0.80 — _maskTintVisible gates the amber tint; when false,
          // freeze is unchanged but the tint is skipped so masked cells
          // render as ordinary paper/pigment.
          if (
            _maskTintVisible &&
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          ) {
            const maskVis = Math.min(
              1,
              (mask[i] - MASK_THRESHOLD) / (MASK_VISUAL_FULL - MASK_THRESHOLD),
            );
            const tb = maskVis * MASK_TINT_PEAK;
            // Pale warm yellow (masking-fluid amber). Same hue as the swatch.
            R = R * (1 - tb) + 0.96 * tb;
            G = G * (1 - tb) + 0.86 * tb;
            B = B * (1 - tb) + 0.42 * tb;
            // Boost alpha so masked-but-unpainted cells stay visible — but
            // cap below 255 so the mask itself reads as slightly translucent
            // (body bg shows through faintly when in transparent-canvas mode).
            const maskAlpha = maskVis * 215;
            if (maskAlpha > alpha) alpha = maskAlpha;
          }

          const j = i * 4;
          data[j] = R * 255;
          data[j + 1] = G * 255;
          data[j + 2] = B * 255;
          // v0.88 — edge fade: smoothstep alpha multiplier from 0 at
          // boundary to 1 at fade-depth from boundary. Hides pigment
          // buildup near edges in closed-gravity mode (or anywhere else
          // it's desired). No-op when _edgeFadePixels is 0.
          if (_fadeActive) {
            const distX = x < _GWm1 - x ? x : _GWm1 - x;
            const dist = distX < _distY ? distX : _distY;
            if (dist < _fadePx) {
              let t = dist * _invFade;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              alpha *= t * t * (3 - 2 * t);
            }
          }
          data[j + 3] = alpha;
        }
      }
      } // end CH===3 frozen branch

      // Push to renderCanvas. dirtyRect form of putImageData transfers only
      // the active sub-region — useful when localized, no-op when full.
      if (isFull) {
        renderCtx.putImageData(imgData, 0, 0);
      } else {
        const dw = xEnd - xStart + 1;
        const dh = yEnd - yStart + 1;
        renderCtx.putImageData(imgData, 0, 0, xStart, yStart, dw, dh);
      }
      // Clear the display canvas so transparent regions of the new frame
      // don't blend over stale pixels from the previous frame.
      // v2.3 — opaque mode fills paper color instead: clearRect on an
      // { alpha: false } context yields black, and any sub-255 alpha the
      // pixel loop emits (edge fade, mask tint) must blend against the
      // engine's own backdrop rather than the page (which can't show
      // through an opaque layer).
      if (opaqueCanvas) {
        ctx.fillStyle = _paperCss();
        ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
      } else {
        ctx.clearRect(0, 0, DISPLAY_W, DISPLAY_H);
      }
      ctx.drawImage(renderCanvas, 0, 0, DISPLAY_W, DISPLAY_H);
      // v0.86 — wetness heatmap overlay (no-op when disabled).
      _renderWetnessHeatmap();
    }

    // ============================================================
    // PAINT BRUSH
    // ============================================================
    // ────────────────────────────────────────────────────────────────────
    // GPU SYNC PRIMITIVES — keep CPU and GPU state in sync.
    //
    // The GPU sim is the SOURCE OF TRUTH on the GPU branch. paintAt's GPU
    // path returns early into stampBrush without ever writing CPU arrays,
    // so CPU g[]/d[]/wet[]/etc. are stale (typically zero) by the time
    // CPU-side mutators (rewet, splash, removeMask, …) want to run.
    //
    // Strategy:
    //   _gpuPush()        — write CPU state into GPU textures.
    //   _gpuFetchToCpu()  — read GPU textures back into CPU state.
    //   _gpuRoundtrip(fn) — fetch, run fn() against CPU state, push back.
    //
    // State-dependent CPU mutators (rewet reads d[]/g[] to do the lift
    // transfer; splash reads pigment density to pick epicenters; etc.)
    // MUST be wrapped in _gpuRoundtrip — without the fetch, the CPU
    // mutation runs against zeros and the push wipes the GPU. State-
    // independent mutators (resetSim, which sets everything to known
    // values regardless of prior state) can use _gpuPush() alone.
    //
    // Cost: each fetch is a readPixels (4 textures × N pixels = ~12 MB
    // download at 1080p, several ms GPU stall). User-initiated actions
    // (button clicks) absorb this fine; don't call it per frame.
    // v3 — keepSimulating: bypass the activity gate in shouldRunSim().
    // When false (default), the sim auto-idles after a quiet period —
    // efficient but can hide slow-evolving phenomena (gravity drift,
    // tail-end edge darkening, wet dissipation). When true, every frame
    // runs simStep() regardless of activity. Independent of pauseDrying:
    // pauseDrying freezes the evaporation phase only; keepSimulating
    // forces ALL phases (advection, viscosity, edge, diffusion, transfer)
    // to run every frame.
    let _keepSimulating = false;
    let _runUntilDry = false;   // v1.3 — keep stepping until the wash is fully dry, then idle
    let _gpuStateScratch = null;
    function _ensureGpuStateScratch() {
      // v2.6.2 — the GPU handle's v2 GROUP shape (plane group p = channels
      // 4p..4p+3 in RGBA; mask and arm as their own N-length planes). This
      // is the handle's contract only — saveState/@-slots keep the codec
      // shapes in _packGpuState/_packGpuStateN untouched.
      const P = (CH + 3) >> 2;
      if (!_gpuStateScratch || _gpuStateScratch.fluid.length !== N * 4 ||
          _gpuStateScratch.pigment.length !== P) {
        const mk = () => {
          const a = [];
          for (let p = 0; p < P; p++) a.push(new Float32Array(N * 4));
          return a;
        };
        _gpuStateScratch = {
          fluid:   new Float32Array(N * 4),
          paper:   new Float32Array(N * 4),
          pigment: mk(),
          deposit: mk(),
          mask:    new Float32Array(N),
        };
      }
      // v2.4 — glaze: fetch the dried bands too, or every fetch-then-push
      // round-trip would send stale CPU bands back to the GPU.
      if (_layering === "glaze" && !_gpuStateScratch.fixedBase) {
        const mk = () => {
          const a = [];
          for (let p = 0; p < P; p++) a.push(new Float32Array(N * 4));
          return a;
        };
        _gpuStateScratch.fixedBase = mk();
        _gpuStateScratch.fixedTop = mk();
        _gpuStateScratch.arm = new Float32Array(N);
      }
      return _gpuStateScratch;
    }
    function _gpuPush() {
      if (!useGpuSim || !gpuSimHandle) return;
      const s = _ensureGpuStateScratch();
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        s.fluid[i4] = u[i];
        s.fluid[i4 + 1] = v[i];
        s.fluid[i4 + 2] = pressure[i];
        s.fluid[i4 + 3] = wet[i];
        s.paper[i4] = paperH[i];
        s.paper[i4 + 1] = 0; s.paper[i4 + 2] = 0; s.paper[i4 + 3] = 0;
      }
      for (let p = 0; p < s.pigment.length; p++) {
        s.pigment[p].fill(0);
        s.deposit[p].fill(0);
      }
      for (let k = 0; k < CH; k++) {
        const gp = s.pigment[k >> 2], dp = s.deposit[k >> 2], c = k & 3;
        const gk = g[k], dk = d[k];
        for (let i = 0; i < N; i++) {
          const o = i * 4 + c;
          gp[o] = gk[i];
          dp[o] = dk[i];
        }
      }
      s.mask.set(mask);
      if (_layering === "glaze" && fBase !== null && s.fixedBase) {
        for (let p = 0; p < s.fixedBase.length; p++) {
          s.fixedBase[p].fill(0);
          s.fixedTop[p].fill(0);
        }
        for (let k = 0; k < CH; k++) {
          const bp = s.fixedBase[k >> 2], tp = s.fixedTop[k >> 2], c = k & 3;
          const bk = fBase[k], tk = fTop[k];
          for (let i = 0; i < N; i++) {
            const o = i * 4 + c;
            bp[o] = bk[i];
            tp[o] = tk[i];
          }
        }
        for (let i = 0; i < N; i++) s.arm[i] = fArm[i];
      }
      if (_layering === "glaze" && fBase !== null && s.fixedBase) {
        gpuSimHandle.uploadState(s);
      } else {
        // A mixed push carries no band planes, even when the scratch still
        // holds them from an earlier glaze phase.
        gpuSimHandle.uploadState({
          fluid: s.fluid, paper: s.paper,
          pigment: s.pigment, deposit: s.deposit, mask: s.mask,
        });
      }
    }
    function _gpuFetchToCpu() {
      if (!useGpuSim || !gpuSimHandle) return;
      const s = _ensureGpuStateScratch();
      try { gpuSimHandle.downloadState(s); }
      catch (e) { return; /* readback failure: leave CPU as-is */ }
      // v5 — rebuild the mask bounding rect in the same pass that
      // copies state. Without this, the rect stays at its empty
      // sentinel (MinX=GW, MaxX=-1) and any consumer that uses the
      // rect as a fast-reject (fadeStep, render's mask-tint path, …)
      // sees every cell as "outside the mask" — so masked cells get
      // faded/redrawn as if no mask existed. CPU paint paths keep the
      // rect in sync incrementally; the GPU branch needs this lump
      // rebuild because the mask can grow/shrink between fetches in
      // ways CPU never observed.
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        u[i]        = s.fluid[i4];
        v[i]        = s.fluid[i4 + 1];
        pressure[i] = s.fluid[i4 + 2];
        wet[i]      = s.fluid[i4 + 3];
      }
      for (let k = 0; k < CH; k++) {
        const gp = s.pigment[k >> 2], dp = s.deposit[k >> 2], c = k & 3;
        const gk = g[k], dk = d[k];
        for (let i = 0; i < N; i++) {
          const o = i * 4 + c;
          gk[i] = gp[o];
          dk[i] = dp[o];
        }
      }
      // v2.6.1 — the GPU moved mass the CPU flags never saw; re-census so
      // the channel-activity skip stays truthful (same as the @-slot load).
      _simCore.recomputeChannelActivity();
      let anyMasked = false;
      let rMinX = GW, rMinY = GH, rMaxX = -1, rMaxY = -1;
      for (let y = 0; y < GH; y++) {
        const yo = y * GW;
        for (let x = 0; x < GW; x++) {
          const i = yo + x;
          const m = s.mask[i];
          mask[i] = m;
          if (m > MASK_THRESHOLD) {
            anyMasked = true;
            if (x < rMinX) rMinX = x;
            if (x > rMaxX) rMaxX = x;
            if (y < rMinY) rMinY = y;
            if (y > rMaxY) rMaxY = y;
          }
        }
      }
      maskActive = anyMasked;
      if (anyMasked) {
        maskRectMinX = rMinX;
        maskRectMaxX = rMaxX;
        maskRectMinY = rMinY;
        maskRectMaxY = rMaxY;
      } else {
        clearMaskRect();
      }
      // v2.4 — dried glaze bands + re-wet flags
      if (_layering === "glaze" && fBase !== null && s.fixedBase && s.fixedTop) {
        for (let k = 0; k < CH; k++) {
          const bp = s.fixedBase[k >> 2], tp = s.fixedTop[k >> 2], c = k & 3;
          const bk = fBase[k], tk = fTop[k];
          for (let i = 0; i < N; i++) {
            const o = i * 4 + c;
            bk[i] = bp[o];
            tk[i] = tp[o];
          }
        }
        for (let i = 0; i < N; i++) fArm[i] = s.arm[i] > 0.5 ? 1 : 0;
      }
    }
    function _gpuRoundtrip(fn) {
      if (useGpuSim && gpuSimHandle) {
        _gpuFetchToCpu();
        fn();
        _gpuPush();
      } else {
        fn();
      }
    }
    // Back-compat alias so anything in round-1 that called _gpuResync()
    // continues to work. resetSim() in particular only needs the push
    // half (it writes known values to all arrays regardless of prior).
    const _gpuResync = _gpuPush;

    function paintAt(gx, gy, gridRadius, pigmentIdx, strength) {
      // v1.16 — pigment and strength are optional per the declarations;
      // resolve/default exactly as paintNorm does (undefined pigment →
      // the current brush ink, names → indices, strength → 0.5).
      // Previously an omitted pigment fell through to g[undefined] and
      // threw, and an omitted strength poisoned the deposit with NaN.
      pigmentIdx = _resolvePigmentOption(pigmentIdx);
      // v2.6 — fold positive channel indices into the live palette: the
      // preset animations and washes address pigments 0..2 directly, and
      // at CH < 3 those must land on a real channel instead of throwing.
      // Identity at CH = 3 (every caller's index is already 0..2 there,
      // after the public wrappers' rainbow-alias mapping).
      if (pigmentIdx >= CH) pigmentIdx %= CH;
      if (strength == null) strength = 0.5;
      // v2 — Scale gridRadius by the canvas-size factor so brushes from
      // animations/visualizations stay visually proportional on small
      // canvases. _canvasScale is 1.0 for canvases ≥ REFERENCE_DISPLAY_W.
      gridRadius *= _canvasScale;
      markCanvasActive(); // wake the sim if it was idle
      expandActiveRect(gx, gy, gridRadius); // grow active region to cover this stamp

      // v2.5 — lift-off bead gather: remember the last deposit dab
      // (pigment, rainbow, or water — a loaded clear-water dab beads
      // too; the core's wet gate decides). Shared preamble placement
      // covers the CPU branches AND the GPU path below.
      if (pigmentIdx >= 0 || pigmentIdx === WATER_INDEX || pigmentIdx === RAINBOW_INDEX) {
        _liftLastX = gx;
        _liftLastY = gy;
        _liftLastR = gridRadius;
      }

      // GPU sim path: forward brush stamp and skip CPU deposit
      if (useGpuSim && gpuSimHandle) {
        let brushType = 0; // pigment
        let pigIdx = pigmentIdx;
        let wetAmt = 0.45 * waterLoadMult;
        let presAmt = 0.18 * waterLoadMult;
        // v2 — paintLoadMult mirrors the CPU deposit path (it multiplies
        // `depositMult` / `pigDepositMult` there). Without applying it on
        // the GPU side, the paint-load slider does nothing when GPU sim
        // is active. (Bug #1 from the v0.98-GPU-sim audit.)
        let effStrength = strength * paintLoadMult;
        if (pigmentIdx === MASK_INDEX) {
          brushType = 3;
          pigIdx = 0;
          wetAmt = 0;
          presAmt = 0;
          // Mask stamps need to also set maskActive so the sim respects
          // them on subsequent steps. CPU path tracks this via the
          // maskRect bookkeeping; on the GPU path we just flip the flag
          // — the stamp itself writes into the deposit-alpha channel via
          // brush_stamp.frag. (Bug #3.)
          maskActive = true;
        } else if (pigmentIdx === WATER_INDEX) {
          brushType = 1;
          pigIdx = 0;
          wetAmt = 0.55 * waterLoadMult;
          presAmt = 0.18 * waterLoadMult;
        } else if (pigmentIdx === LIFT_INDEX) {
          brushType = 2;
          pigIdx = 0;
          wetAmt = 0;
          presAmt = 0;
        } else if (pigmentIdx === PAPER_INDEX) {
          brushType = 4;
          pigIdx = 0;
          wetAmt = 0.35 * waterLoadMult;
          presAmt = 0;
        } else if (pigmentIdx === RAINBOW_INDEX) {
          // v3 — pipe live rainbow weights to the GPU sim. The shader
          // reads u_rainbowWeights when pigIdx == 3 and computes
          //   deposit = u_rainbowWeights * falloff * strength
          // which gives a smoothly-mixed RGB blob (the actual rainbow).
          // The round-1 fix took argmax and produced discrete pigment
          // switching (magenta → yellow → blue, never a mix); this
          // restores the proper continuous chromatic blend.
          updateRainbowWeights(performance.now());
          if (typeof gpuSimHandle.setRainbowWeights === "function") {
            gpuSimHandle.setRainbowWeights(rainbowW[0], rainbowW[1], rainbowW[2]);
          }
          brushType = 0;
          pigIdx = 3; // shader sentinel: use u_rainbowWeights
        }
        if (_gpuSimDebugLogs() && _gpuSimPaintLogCount < 12) {
          console.debug("[GPU-SIM] paintAt -> stampBrush", {
            gx,
            gy,
            gridRadius,
            strength,
            pigmentIdx,
            brushType,
            pigIdx,
            wetAmt,
            presAmt,
          });
          _gpuSimPaintLogCount++;
        }
        // v4 — push current brush-mode parameters to the GPU sim
        // before stamping. The shader reads these uniforms inside the
        // pigment branch (brushType == 0). For non-pigment brushes the
        // uniforms still upload but have no effect. Mode mapping
        // mirrors brush_stamp.frag: 0=wet, 1=crayon, 2=dryBrush,
        // 3=salt, 4=splatter. Legacy 'dry' aliases to crayon.
        if (typeof gpuSimHandle.setBrushMode === "function") {
          let modeCode = 0;
          if (_brushMode === 'crayon' || _brushMode === 'dry') modeCode = 1;
          else if (_brushMode === 'dryBrush') modeCode = 2;
          else if (_brushMode === 'salt') modeCode = 3;
          else if (_brushMode === 'splatter') modeCode = 4;
          // Motion vector for anisotropy — re-use the CPU-side
          // _lastStampX/Y tracking. Zero if first stamp of a stroke.
          let motX = 0, motY = 0;
          if (_lastStampX >= 0) {
            const mdx = gx - _lastStampX, mdy = gy - _lastStampY;
            const mag = Math.sqrt(mdx * mdx + mdy * mdy);
            if (mag > 0.5) { motX = mdx / mag; motY = mdy / mag; }
          }
          gpuSimHandle.setBrushMode(
            modeCode,
            _drynessAmount,
            _dryPaperReject,
            _dryAnisotropy,
            _dryBrushSkip,
            motX,
            motY
          );
          // Update last-stamp tracking so the NEXT stamp can compute
          // a motion vector. CPU paintAt does this at the END of its
          // deposit loop — we mirror that here since the GPU branch
          // returns early.
          _lastStampX = gx;
          _lastStampY = gy;
        }
        // v2.6.2 — keep the CPU-side channel-activity flags truthful while
        // the GPU owns the state (consumers: the render upload pack, fade,
        // the state codecs — all iterate the active list).
        if (brushType === 0) {
          if (pigmentIdx === RAINBOW_INDEX) {
            for (let k = 0; k < CH; k++) {
              if (rainbowW[k]) _simCore.markChannelActive(k);
            }
          } else if (pigmentIdx >= 0) {
            _simCore.markChannelActive(pigmentIdx);
          }
        }
        _gpuPushBrushField();
        gpuSimHandle.stampBrush([
          {
            cx: gx,
            cy: gy,
            radius: gridRadius,
            strength: effStrength,
            brushType: brushType,
            pigmentIdx: pigIdx,
            wetAmount: wetAmt,
            pressureAmount: presAmt,
          },
        ]);
        // v2 — flush stamps immediately if sim is paused with acceptInput.
        // The normal flush happens inside gpuSimHandle.step() during the
        // main loop, but paused frames don't call step() — so without this
        // explicit flush, brush input vanishes into the queue. (Bug #4.)
        if (_paused && _pauseAcceptInput &&
            typeof gpuSimHandle.debugApplyBrushStampsOnly === "function") {
          gpuSimHandle.debugApplyBrushStampsOnly();
        }
        return;
      }
      // v1.20 — migration Phase 1: the CPU deposit branches moved verbatim
      // into the sim core (applyStamp). paintAt keeps everything UI-flavored
      // — pigment resolution, load sliders, brush-mode knobs, the rainbow
      // clock, stroke-motion tracking — and hands the core a fully resolved
      // stamp, so the identical deposit math also runs worker-side.
      if (pigmentIdx === MASK_INDEX) {
        applyStamp({ kind: "mask", cx: gx, cy: gy, radius: gridRadius, strength });
        return;
      }
      if (pigmentIdx === WATER_INDEX) {
        applyStamp({
          kind: "water", cx: gx, cy: gy, radius: gridRadius, strength,
          wetGain: 0.55 * waterLoadMult,
          presGain: 0.18 * waterLoadMult,
          liftGain: Math.min(1.0, 0.18 * waterLoadMult),
        });
        return;
      }
      if (pigmentIdx === LIFT_INDEX) {
        applyStamp({ kind: "lift", cx: gx, cy: gy, radius: gridRadius, strength });
        return;
      }
      if (pigmentIdx === PAPER_INDEX) {
        applyStamp({
          kind: "paper", cx: gx, cy: gy, radius: gridRadius, strength,
          wetGain: 0.35 * waterLoadMult,
        });
        return;
      }
      if (pigmentIdx === RAINBOW_INDEX) {
        updateRainbowWeights(performance.now());
        applyStamp({
          kind: "rainbow", cx: gx, cy: gy, radius: gridRadius, strength,
          // v2.6.1 — length-CH copy. The literal [w0, w1, w2] survived the
          // N-channel lift: at CH > 3 the core read weights[3..] as
          // undefined, NaN-poisoned g[3..], and NaN renders black.
          weights: Array.from(rainbowW),
          depositMult: paintLoadMult,
          wetGain: 0.45 * waterLoadMult,
          presGain: 0.18 * waterLoadMult,
        });
        return;
      }

      // Plain pigment — resolve the brush-mode texture state (constants per
      // mode exactly as the inlined v0.98 pre-pass computed them).
      let texture = null;
      let textureWaterMult = 1;
      if (_brushMode !== 'wet') {
        _ensureTextureNoise(_brushMode);
        let field = null, baseThresh = 0, bandHalf = 0.05, anisoK = 0, paperWeight = 0.55;
        if (_brushMode === 'crayon' || _brushMode === 'dry') {
          field = crayonNoise;
          baseThresh = 0.4 + 0.25 * _dryPaperReject;
          bandHalf = 0.10;
          anisoK = _drynessAmount * _dryAnisotropy * 6;
          textureWaterMult = 1 - _drynessAmount * 0.85;
          paperWeight = 0.55;
        } else if (_brushMode === 'dryBrush') {
          field = dryBrushNoise;
          baseThresh = 0.4 + 0.25 * _dryPaperReject;
          bandHalf = 0.06;
          anisoK = _drynessAmount * _dryAnisotropy * 12;
          textureWaterMult = 1 - _drynessAmount * 0.85;
          paperWeight = 0.25;
        } else if (_brushMode === 'salt') {
          field = saltNoise;
          baseThresh = 0.75;
          bandHalf = 0.12;
          anisoK = 0;
          textureWaterMult = 1 - _drynessAmount * 0.3;
          paperWeight = 0;
        } else if (_brushMode === 'splatter') {
          field = splatterNoise;
          baseThresh = 0.70;
          bandHalf = 0.03;
          anisoK = 0;
          textureWaterMult = 1 - _drynessAmount * 0.5;
          paperWeight = 0;
        }
        // Motion vector for anisotropy (zero if first stamp this stroke)
        let motionX = 0, motionY = 0;
        if (_lastStampX >= 0) {
          const mdx = gx - _lastStampX, mdy = gy - _lastStampY;
          const mag = Math.sqrt(mdx * mdx + mdy * mdy);
          if (mag > 0.5) { motionX = mdx / mag; motionY = mdy / mag; }
        }
        texture = {
          field, baseThresh, bandHalf, anisoK, paperWeight,
          bristleK: _drynessAmount * _dryBrushSkip,
          motionX, motionY,
        };
      }
      const pigWetGain = 0.45 * waterLoadMult;
      const pigPresGain = 0.18 * waterLoadMult;
      applyStamp({
        kind: "pigment", cx: gx, cy: gy, radius: gridRadius, strength,
        channel: pigmentIdx,
        depositMult: paintLoadMult,
        wetGain: texture ? pigWetGain * textureWaterMult : pigWetGain,
        presGain: texture ? pigPresGain * textureWaterMult : pigPresGain,
        texture,
      });
      // Update last-stamp tracking for the NEXT stamp's anisotropy.
      _lastStampX = gx; _lastStampY = gy;
    }

    // ============================================================
    // INITIAL STATE — wet canvas + two splotches close but separate
    // ============================================================
    function placeInitialSplotch(cx, cy, radius, pigmentIdx) {
      _simCore.markChannelActive(pigmentIdx); // v2.6.1 — direct deposit
      const r2 = radius * radius;
      for (
        let py = Math.max(0, cy - radius);
        py <= Math.min(GH - 1, cy + radius);
        py++
      ) {
        for (
          let px = Math.max(0, cx - radius);
          px <= Math.min(GW - 1, cx + radius);
          px++
        ) {
          const dx = px - cx,
            dy = py - cy;
          const dd = dx * dx + dy * dy;
          if (dd > r2) continue;
          const i = py * GW + px;
          const falloff = 1 - Math.sqrt(dd) / radius;
          const ff = falloff * falloff;
          g[pigmentIdx][i] += 0.62 * ff;
          wet[i] = Math.max(wet[i], 0.92);
          pressure[i] += 0.08 * ff;
        }
      }
    }

    // v2.4 — clear the dried bands (resetSim / clearPaint).
    function _zeroGlazeBuffers() {
      if (fBase === null) return;
      for (let k = 0; k < CH; k++) { fBase[k].fill(0); fTop[k].fill(0); }
      fArm.fill(0);
    }
    function resetSim() {
      markCanvasActive();
      for (let i = 0; i < N; i++) {
        // The whole canvas is uniformly wet — this is the "wet" canvas
        wet[i] = 0.62;
        u[i] = 0;
        v[i] = 0;
        pressure[i] = 0;
        for (let k = 0; k < CH; k++) { g[k][i] = 0; d[k][i] = 0; }
        mask[i] = 0;
      }
      maskActive = false;
      clearMaskRect();
      _zeroGlazeBuffers();
      // Uniform wet + zero pigment + zero pressure = no dynamics anywhere.
      // Empty active rect → simStep functions early-return until paintAt grows it.
      setActiveRectEmpty();
      // v0.10 — clear cached imgData and display canvas. With localized render,
      // the imgData buffer retains pixels from cells that were last rendered
      // while inside the active rect. Without this clear, putImageData on the
      // next localized render would push those stale pixels back onto
      // renderCanvas, where they'd remain visible outside the new active rect.
      // The display canvas needs clearing too — drawImage doesn't repaint the
      // pixels we're not putting imgData into.
      imgData.data.fill(0);
      renderCtx.clearRect(0, 0, GW, GH);
      ctx.clearRect(0, 0, DISPLAY_W, DISPLAY_H);
      // Canvas starts blank. placeInitialSplotch() remains available for
      // library users who want to seed pigment programmatically at startup.
      // v2 — push the cleared state to GPU textures so the GPU sim sees the
      // reset on its next step (without this, GPU keeps showing whatever
      // was last in its textures). (Bug #8.)
      _gpuResync();
    }

    // rebuildScale — live resolution change. Reallocates every state array
    // at the new grid size, re-derives the scale-dependent constants, and
    // resizes the canvases. Called by the Resolution slider on `change`.
    // The rAF loop is single-threaded with the event handler, so this runs
    // safely between frames; the next loop tick picks up the new state.
    // v1.5 — bilinear resample of a continuous field between grid sizes.
    function _resampleField(src, sw, sh, dst, dw, dh) {
      for (let y = 0; y < dh; y++) {
        const fy = ((y + 0.5) * sh) / dh - 0.5;
        let y0 = Math.floor(fy), ty = fy - y0;
        if (y0 < 0) { y0 = 0; ty = 0; }
        let y1 = y0 + 1; if (y1 > sh - 1) { y1 = sh - 1; ty = 0; }
        for (let x = 0; x < dw; x++) {
          const fx = ((x + 0.5) * sw) / dw - 0.5;
          let x0 = Math.floor(fx), tx = fx - x0;
          if (x0 < 0) { x0 = 0; tx = 0; }
          let x1 = x0 + 1; if (x1 > sw - 1) { x1 = sw - 1; tx = 0; }
          const a = src[y0 * sw + x0], b = src[y0 * sw + x1];
          const c = src[y1 * sw + x0], e = src[y1 * sw + x1];
          dst[y * dw + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
        }
      }
    }
    function _resampleMask(src, sw, sh, dst, dw, dh) {
      for (let y = 0; y < dh; y++) {
        const sy = Math.min(sh - 1, Math.round(((y + 0.5) * sh) / dh - 0.5));
        for (let x = 0; x < dw; x++) {
          const sx = Math.min(sw - 1, Math.round(((x + 0.5) * sw) / dw - 0.5));
          dst[y * dw + x] = src[sy * sw + sx];
        }
      }
    }

    // v1.5 — preserveArt: resample the painting into the new grid instead of
    // wiping it. Used by the auto performance governor so resolution shifts
    // are invisible apart from the resolution itself.
    function rebuildScale(newScale, preserveArt) {
      const _oldGW = GW, _oldGH = GH;   // v1.6.1 — for stroke-state rescaling below
      let _snap = null;
      if (preserveArt) {
        _snap = {
          gw: GW, gh: GH,
          wet, u, v,
          // v2.6 — plane-array refs (slice() copies the ARRAY of refs;
          // the planes themselves are detached by the realloc below)
          g: g.slice(), d: d.slice(),
          mask, maskActive,
          // v2.4 — glaze bands (null in mixed mode)
          fBase, fTop, fArm,
        };
      }
      SCALE = newScale;
      s_scale = SCALE / SCALE_REF;
      inv_s = 1 / s_scale;
      inv_s2 = inv_s * inv_s;

      GW = Math.max(120, Math.floor((_innerWidth() * CANVAS_OVERSCAN) / SCALE));
      GH = Math.max(80, Math.floor((_innerHeight() * CANVAS_OVERSCAN) / SCALE));
      N = GW * GH;
      DISPLAY_W = Math.round(GW * SCALE);
      DISPLAY_H = Math.round(GH * SCALE);
      // v2 — re-compute canvas-scale factor for the new display size.
      _canvasScale = Math.min(1.0, DISPLAY_W / REFERENCE_DISPLAY_W);
      if (typeof options.canvasScale === "number" && options.canvasScale > 0) {
        _canvasScale = options.canvasScale;
      }

      // Re-derive the scale-dependent constants. These mirror the inline
      // initializations at the top of the script — keep the formulas in sync.
      PIGMENT_DIFFUSION = Math.min(0.2, 0.045 * inv_s2);
      WET_DIFFUSION = Math.min(0.2, 0.1 * inv_s2);
      EDGE_KERNEL = Math.max(1, Math.round(4 * inv_s));
      EDGE_KERNEL_LARGE = Math.max(1, Math.round(20 * inv_s));
      // v0.84 — only auto-recompute VEL_CLAMP if the user hasn't
      // manually overridden it. Preserves manual settings across
      // resolution changes.
      if (!_velocityClampManual) {
        VEL_CLAMP = Math.min(1.5, 1.0 * inv_s);
      }

      // Reallocate every state array at the new size. JS GC will collect
      // the old ones once nothing references them; closures inside functions
      // resolve identifiers at call time so they'll pick up the new arrays.
      wet = new Float32Array(N);
      wet_tmp = new Float32Array(N);
      wetBlur = new Float32Array(N);
      wetBlurLarge = new Float32Array(N);
      wetBlurTmp = new Float32Array(N);
      wetBinary = new Float32Array(N);
      u = new Float32Array(N);
      v = new Float32Array(N);
      u_new = new Float32Array(N);
      v_new = new Float32Array(N);
      pressure = new Float32Array(N);
      paperH = new Float32Array(N);
      g = _allocPlanes();
      d = _allocPlanes();
      g_tmp = _allocPlanes();
      // v2.4 — the fade spring's velocity arrays must follow the grid. They
      // kept the old N, so after a rescale with fade on, every cell past
      // the old length read undefined velocity → NaN pigment. Restart the
      // spring from rest at the new size.
      if (dVel !== null) {
        dVel = _allocPlanes();
      }
      // v2.4 — glaze bands follow the grid too, BEFORE the core rebinds and
      // resetSim's GPU push packs them (old-size bands would read past N).
      if (fBase !== null) _allocGlazeBuffers();
      // v1.18 — arrays and dims were just rebound; the sim core snapshots
      // them, so refresh before anything below touches the new grid.
      _simCore.refreshBindings();
      mask = new Float32Array(N);
      maskActive = false;
      clearMaskRect();

      // Resize the render and display canvases, then reallocate imgData.
      renderCanvas.width = GW;
      renderCanvas.height = GH;
      imgData = renderCtx.createImageData(GW, GH);
      canvas.width = DISPLAY_W;
      canvas.height = DISPLAY_H;

      // v0.20 — also resize the GPU canvas and textures if WebGL is active.
      // gpuOnResize is a no-op when WebGL hasn't been initialized.
      if (typeof gpuOnResize === "function") gpuOnResize();

      // v2.6.2 — the sim handle's textures are sized at init; a grid change
      // invalidates it. An auto-created (gpu: true) handle is rebuilt at
      // the new size — the snapshot restore below re-pushes state into it
      // via _gpuResync. An externally attached handle can't be rebuilt
      // here: fall back to the CPU sim (the snapshot holds the painting).
      if (useGpuSim && gpuSimHandle &&
          (gpuSimHandle.gridW !== GW || gpuSimHandle.gridH !== GH)) {
        try {
          if (typeof gpuSimHandle.destroy === "function") gpuSimHandle.destroy();
        } catch (_) {}
        gpuSimHandle = null;
        useGpuSim = false;
        if (_autoGpuHandle) {
          _autoGpuHandle = false;
          _autoGpuCreate();
        } else {
          console.warn("[washes] rescale: the GPU sim handle was sized for the old grid — back on the CPU sim (re-attach with gpuSim(handle))");
        }
      }

      // Any paint event queued at the old grid coordinates is stale; clear
      // it. _lastGX/Y referenced the old grid too — reset to 0.
      // v1.6.1 — an in-progress stroke must survive a rescale without
      // teleporting: zeroing _lastGX/_lastGY made the next pointermove
      // interpolate a stroke from the top-left origin to the pointer (the
      // "line from (0,0)" artifact when the perf governor shifted mid-draw).
      // Rescale the last stroke point into the new grid instead; drop only
      // the single queued pending position.
      if (typeof _pendingPaintX !== "undefined") {
        const _kx = _oldGW > 0 ? GW / _oldGW : 1;
        const _ky = _oldGH > 0 ? GH / _oldGH : 1;
        _pendingPaintX = null;
        _pendingPaintY = null;
        _lastGX = _lastGX * _kx;
        _lastGY = _lastGY * _ky;
        if (typeof _lastStrokeX !== "undefined" && _lastStrokeX != null) {
          _lastStrokeX = _lastStrokeX * _kx;
          _lastStrokeY = _lastStrokeY * _ky;
        }
      }

      // Regenerate paper texture at the new resolution and reset state.
      generatePaper();
      resetSim();
      // v1.5 — restore the painting by resampling every persistent field
      // from the old grid into the new one. Bilinear for continuous fields
      // (densities render the same at any resolution), nearest for the mask.
      if (_snap && (_snap.gw !== GW || _snap.gh !== GH)) {
        _resampleField(_snap.wet, _snap.gw, _snap.gh, wet, GW, GH);
        _resampleField(_snap.u, _snap.gw, _snap.gh, u, GW, GH);
        _resampleField(_snap.v, _snap.gw, _snap.gh, v, GW, GH);
        for (let k = 0; k < CH; k++) {
          _resampleField(_snap.g[k], _snap.gw, _snap.gh, g[k], GW, GH);
          _resampleField(_snap.d[k], _snap.gw, _snap.gh, d[k], GW, GH);
        }
        if (_snap.maskActive) {
          _resampleMask(_snap.mask, _snap.gw, _snap.gh, mask, GW, GH);
          maskActive = true;
        }
        // v2.4 — dried bands resample like any density; the re-wet flag is
        // per-cell state, so nearest (re-arming every cell would fire a
        // second release in cells still wet across a governor shift).
        if (_snap.fBase !== null && fBase !== null) {
          for (let k = 0; k < CH; k++) {
            _resampleField(_snap.fBase[k], _snap.gw, _snap.gh, fBase[k], GW, GH);
            _resampleField(_snap.fTop[k], _snap.gw, _snap.gh, fTop[k], GW, GH);
          }
          _resampleMask(_snap.fArm, _snap.gw, _snap.gh, fArm, GW, GH);
        }
        expandActiveRect(GW / 2, GH / 2, Math.max(GW, GH));
        markCanvasActive();
        _gpuResync();
      } else if (_snap) {
        // same grid size — restore by direct copy
        wet.set(_snap.wet); u.set(_snap.u); v.set(_snap.v);
        for (let k = 0; k < CH; k++) { g[k].set(_snap.g[k]); d[k].set(_snap.d[k]); }
        if (_snap.maskActive) { mask.set(_snap.mask); maskActive = true; }
        if (_snap.fBase !== null && fBase !== null) {
          for (let k = 0; k < CH; k++) {
            fBase[k].set(_snap.fBase[k]);
            fTop[k].set(_snap.fTop[k]);
          }
          fArm.set(_snap.fArm);
        }
        markCanvasActive();
        _gpuResync();
      }
      // v2.6.2 — refreshBindings above re-censused channel activity while
      // the freshly reallocated planes were still all-zero; the painting
      // was resampled back in AFTER that, by direct plane writes no choke
      // point sees. At CH > 3 that left every channel inactive — the
      // render below drew blank paper and the painting only reappeared
      // channel-by-channel as new stamps re-marked them (the "quality
      // switch clears the canvas until you brush" bug). Re-census now
      // that the planes hold the restored painting; at CH === 3 this
      // re-pins all three, same as before.
      _simCore.recomputeChannelActivity();
      // Force a render so the new canvas is visible immediately, even if
      // the sim is currently idle.
      render();
      // v2 — dispatch a 'rescaled' event so the host UI can react
      // (e.g. rebuild pigment swatches that depend on the new paper).
      // v1.24 — on('rescale') fires here too, so it covers EVERY rebuild
      // (remeasure, scale(), governor shifts) like the DOM event always
      // did; previously it only fired from host-size remeasures, while
      // its docs already promised "the grid was rebuilt".
      _emit("rescale", { scale: SCALE, gridWidth: GW, gridHeight: GH });
      // v2.0.0 — the DOM mirror takes the on() name ('rescaled' → 'rescale',
      // §3's one-casing rule). DOM events can't be shimmed by compat1;
      // listeners migrate via the CHANGELOG table.
      targetEl.dispatchEvent(
        new CustomEvent("rescale", {
          detail: { scale: SCALE, gridWidth: GW, gridHeight: GH },
        }),
      );
    }

    // Re-wet: raise water saturation back to a high baseline everywhere, and
    // lift a fraction of deposited pigment back into suspension so dried
    // strokes become mobile again. The §4.5 desorption rate is too slow to
    // feel responsive on its own, so we shortcut by moving 30% of d → g.
    const REWET_LEVEL = 0.85;
    const REWET_LIFT = 0.3;
    // v2.4 — the d→g lift every lifting verb shares (rewetRegion, rewet,
    // flood, lift, splash). The mixed path is the loop those five verbs
    // carried inline, verbatim. In glaze mode (`glz` from _glazeBegin())
    // dried bands are scrubbed too, at FIXED_LIFT × liftability.
    function _liftDeposits(i, frac, glz) {
      for (let k = 0; k < CH; k++) {
        const dval = d[k][i];
        if (dval < 0.001) continue;
        const lift = dval * frac;
        d[k][i] = dval - lift;
        const nv = g[k][i] + lift;
        g[k][i] = nv > MAX_PIGMENT ? MAX_PIGMENT : nv;
      }
      if (glz) liftFixedCell(i, frac);
    }
    // v1.1 — parse a CSS/hex color string to [r,g,b] in 0..1, or null.
    // Supports #rgb, #rrggbb, rgb()/rgba(); falls back to a scratch 2D
    // canvas for named colors when the DOM is available.
    function _parseColorToRGB(str) {
      if (typeof str !== "string") return null;
      const s = str.trim();
      let m = s.match(/^#([0-9a-fA-F]{3})$/);
      if (m) {
        const h = m[1];
        return [
          parseInt(h[0] + h[0], 16) / 255,
          parseInt(h[1] + h[1], 16) / 255,
          parseInt(h[2] + h[2], 16) / 255,
        ];
      }
      m = s.match(/^#([0-9a-fA-F]{6})$/);
      if (m) {
        const n = parseInt(m[1], 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
      }
      m = s.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i);
      if (m) return [Math.min(1, +m[1] / 255), Math.min(1, +m[2] / 255), Math.min(1, +m[3] / 255)];
      try {
        const c = document.createElement("canvas");
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#010203";
        ctx.fillStyle = s;
        const resolved = ctx.fillStyle;
        if (resolved && resolved.toLowerCase() !== "#010203")
          return _parseColorToRGB(resolved);
      } catch (e) {}
      return null;
    }

    // v1.1 — inject velocity into the fluid within a grid-radius (squared
    // falloff), wetting the region enough that the velocity actually
    // transports pigment. Lets motion/gesture input *stir* a wash directly
    // instead of being faked with water deposits + gravity.
    function injectVelocity(gx, gy, vx, vy, gridRadius) {
      // v2.4 — fetch first: the trailing push used to overwrite GPU-sim
      // state with stale CPU arrays.
      _gpuFetchToCpu();
      const r = Math.max(0.5, +gridRadius || 6);
      const minWet = 0.4;
      const x0 = Math.max(1, Math.floor(gx - r)),
        x1 = Math.min(GW - 2, Math.ceil(gx + r));
      const y0 = Math.max(1, Math.floor(gy - r)),
        y1 = Math.min(GH - 2, Math.ceil(gy + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const ddx = x - gx, ddy = y - gy, d2 = ddx * ddx + ddy * ddy;
          if (d2 >= r * r) continue;
          const i = y * GW + x;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          const f = 1 - Math.sqrt(d2) / r, f2 = f * f;
          u[i] += vx * f2;
          v[i] += vy * f2;
          const w = minWet * f;
          if (wet[i] < w) wet[i] = w;
        }
      }
      markCanvasActive();
      expandActiveRect(gx, gy, r);
      _gpuResync();
    }

    // v1.1 — regional re-wet: raise wetness + lift deposited pigment back
    // into suspension inside a grid-radius. Masks stay frozen.
    function rewetRegion(gx, gy, gridRadius) {
      _gpuFetchToCpu();
      const glz = _glazeBegin();
      const r = Math.max(0.5, +gridRadius || 6);
      const x0 = Math.max(0, Math.floor(gx - r)),
        x1 = Math.min(GW - 1, Math.ceil(gx + r));
      const y0 = Math.max(0, Math.floor(gy - r)),
        y1 = Math.min(GH - 1, Math.ceil(gy + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const ddx = x - gx, ddy = y - gy;
          if (ddx * ddx + ddy * ddy >= r * r) continue;
          const i = y * GW + x;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          if (wet[i] < REWET_LEVEL) wet[i] = REWET_LEVEL;
          _liftDeposits(i, REWET_LIFT, glz);
        }
      }
      markCanvasActive();
      expandActiveRect(gx, gy, r);
      _gpuResync();
    }

    // v1.1 — regional dry: settle suspended → deposited and zero the
    // fluid inside a grid-radius (the crisp "this patch is dry" op that
    // previously required masking as a stand-in). Masks stay frozen.
    function dryRegion(gx, gy, gridRadius) {
      _gpuFetchToCpu();
      const glz = _glazeBegin();
      const r = Math.max(0.5, +gridRadius || 6);
      const x0 = Math.max(0, Math.floor(gx - r)),
        x1 = Math.min(GW - 1, Math.ceil(gx + r));
      const y0 = Math.max(0, Math.floor(gy - r)),
        y1 = Math.min(GH - 1, Math.ceil(gy + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const ddx = x - gx, ddy = y - gy;
          if (ddx * ddx + ddy * ddy >= r * r) continue;
          const i = y * GW + x;
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          if (glz) settleGlazeCell(i); // v2.4 — into the dried bands
          else
          for (let k = 0; k < CH; k++) {
            let nd = d[k][i] + g[k][i];
            if (nd > MAX_PIGMENT) nd = MAX_PIGMENT;
            d[k][i] = nd;
            g[k][i] = 0;
          }
          if (fadeEnabled && dVel !== null) {
            for (let k = 0; k < CH; k++) dVel[k][i] = 0;
          }
          wet[i] = 0; u[i] = 0; v[i] = 0; pressure[i] = 0;
        }
      }
      markCanvasActive();
      _gpuResync();
      // v2.4 — the dried disc may lie outside the active rect; mark it so
      // the redraw actually covers it.
      _markRenderDirty(x0, y0, x1, y1);
      _redrawNow();
    }

    function rewet() {
      // v2 — fetch GPU → CPU first. Without this, the for-loop below reads
      // empty CPU d[]/g[] arrays and rewet appears to wipe the canvas.
      _gpuFetchToCpu();
      const glz = _glazeBegin();
      markCanvasActive();
      // d→g transfer happens wherever d>0 — could be anywhere on the canvas.
      // Set rect full and let the next periodic shrink scan tighten it back
      // to the actual bounding box of newly-suspended pigment.
      setActiveRectFull();
      for (let i = 0; i < N; i++) {
        // Masked cells: stay frozen. Mask is waterproof; re-wet washes
        // around them.
        if (maskActive && mask[i] > MASK_THRESHOLD) continue;
        if (wet[i] < REWET_LEVEL) wet[i] = REWET_LEVEL;
        _liftDeposits(i, REWET_LIFT, glz);
      }
      // v2 — propagate the new wet field + lifted-pigment state to GPU
      // textures. Without this, rewet() on GPU sim is invisible. (Bug #10.)
      _gpuResync();
    }

    // v0.24 — Splash: a dramatic re-wet that creates real pigment dispersal.
    // v0.25 — extended with presets ('bigSplash' / 'fineSpritz' / 'default')
    //         and explicit-coordinate support for choreographed splashes.
    //
    // Where re-wet quietly soaks the canvas and gently lifts pigment, splash
    // is an *event*: it picks several epicenters (biased toward where the
    // densest pigment lives — unless explicit coords are passed), saturates
    // the wet field, lifts most of the deposited pigment back into suspension,
    // and injects outward-radial velocity + a pressure spike from each
    // epicenter. The sim's existing advection + diffusion takes over from
    // there and runs the dispersal forward over ~2 seconds.
    //
    // Why this works visually: re-wet doesn't make pigment *move* — it just
    // makes pigment *mobile*. Splash adds the missing ingredient: a real
    // flow field. Pigment that was sitting still now has somewhere to go,
    // pushed outward from each epicenter, mixing with neighboring colors,
    // pooling at edges, behaving like real watercolor under a splash.

    // Preset definitions. Each preset bundles the parameter space into one
    // name so callers don't have to think about radius/velocity/pressure
    // independently. The "default" preset is the v0.24 baseline; "bigSplash"
    // pumps everything up for whole-canvas chaos; "fineSpritz" goes the
    // other way — many small concentrated bursts, like flicking water onto
    // the painting from a brush.
    const SPLASH_PRESETS = {
      default: {
        lift: 0.8, // fraction of deposited → suspended
        wetLevel: 1.0, // saturate the wet field
        velocity: 0.85, // peak radial velocity at epicenter
        pressure: 0.45, // peak pressure bump at epicenter
        radiusPx: 180, // splash zone radius in display pixels
        epiMin: 3,
        epiMax: 7,
      },
      bigSplash: {
        lift: 0.85,
        wetLevel: 1.0,
        velocity: 1.1,
        pressure: 0.55,
        radiusPx: 280,
        epiMin: 4,
        epiMax: 8,
      },
      fineSpritz: {
        lift: 0.5, // less violent — pigment stays largely in place
        wetLevel: 0.85, // doesn't fully saturate; "spritz" not "soak"
        velocity: 0.5,
        pressure: 0.25,
        radiusPx: 80, // small concentrated bursts
        epiMin: 8,
        epiMax: 15,
      },
      // v0.52 → v0.60 — "deluge": a single overwhelming splash. Where
      // bigSplash distributes the chaos across 4-8 epicenters, deluge
      // concentrates it into ONE giant event with extreme parameters —
      // flooded paper, strong directional flow radiating outward at high
      // velocity, and a hard pressure spike that drives flow well beyond
      // the splash ring. Imagine a cup of water spilled violently across
      // the page, or a pressure washer hitting the surface: a single
      // point of impact with enough water+velocity+pressure to push
      // pigment anywhere on the canvas.
      //
      // v0.60 — Defaults scaled ~10× over v0.52 (velocity 2.5 → 25,
      // pressure 1.2 → 12). The original numbers came from "what feels
      // like one wave"; user feedback was that clearing a flooded
      // container reliably required ~16 successive clicks. The new
      // defaults bake that cumulative wash effect into a single trigger,
      // which is what users expect "Deluge now" to mean. Lift+wetLevel
      // were already at their useful ceilings; the scaling is on the
      // momentum side (velocity + pressure). The post-splash sim still
      // damps these over ~30-60 frames so the canvas settles cleanly.
      //
      // The radius is intentionally close to the canvas span so the
      // velocity ring covers most of the painting. The wetLevel + lift
      // pass already affects all cells (regardless of radius), so they
      // stay at the saturated/almost-fully-lifted values.
      deluge: {
        lift: 0.98, // lift effectively all deposited pigment back into suspension
        wetLevel: 1.0, // flooded — full wet field everywhere
        velocity: 40, // v0.61 — 16× v0.52 baseline, sized so a single click fully evacuates the 400×400 container
        pressure: 20, // v0.61 — 16× v0.52 baseline
        radiusPx: 2000, // v0.61 — wider than container so outflow continues past 200px container edge
        epiMin: 1,
        epiMax: 1, // single overwhelming event, not a swarm
      },
    };

    // splash(opts?) — three calling forms:
    //
    //   splash()                          → default preset, random epicenters
    //   splash('bigSplash')               → named preset, random epicenters
    //   splash([{x, y}, ...])             → explicit coords, default preset
    //   splash([{x, y}, ...], 'fineSpritz')  → explicit coords + preset
    //   splash({coords: [...], preset: 'big...'})  → object form
    //
    // Per-point overrides: an epicenter may include `radius`, `velocity`,
    // `pressure`, `lift` to override the preset values for just that point.
    // Useful for choreographed splashes where one epicenter should be
    // dramatic and another subtle.
    function splash(arg1, arg2, opts) {
      // v2 — fetch GPU → CPU first. splash reads pigment density to choose
      // epicenters (when no explicit coords given) and adds to existing
      // velocity/pressure; without the fetch it operates on empty CPU
      // state and the trailing push wipes the canvas.
      _gpuFetchToCpu();
      // -- Resolve calling form into a normalized {coords, preset} object.
      let coords = null; // null = use random epicenters
      let presetName = "default";

      if (typeof arg1 === "string") {
        presetName = arg1;
      } else if (Array.isArray(arg1)) {
        coords = arg1;
        if (typeof arg2 === "string") presetName = arg2;
      } else if (arg1 && typeof arg1 === "object") {
        if (Array.isArray(arg1.coords)) coords = arg1.coords;
        if (typeof arg1.preset === "string") presetName = arg1.preset;
      }

      const preset = SPLASH_PRESETS[presetName];
      if (!preset) {
        throw new Error(
          'Watercolor.splash: unknown preset "' +
            presetName +
            '". Valid: ' +
            Object.keys(SPLASH_PRESETS).join(", "),
        );
      }

      // v0.58 — opts (optional, third positional arg):
      //   angleOffset:  radians to rotate each radial velocity vector
      //                 around its epicenter. Default 0. The donor-cell
      //                 advection scheme has a built-in cardinal-axis
      //                 preference (cells on the cardinal axes donate
      //                 100% of their pigment to one neighbor while
      //                 diagonal cells split 50/50 between two), which
      //                 manifests as a cross-shaped artifact at high
      //                 velocities even with the v0.57 flux clamp /
      //                 substep modes (those fix negative cells but not
      //                 the asymmetric evacuation pattern). Rotating
      //                 the field shifts which axes get the cardinal
      //                 preference. Calling splash() multiple times with
      //                 varying angleOffset over consecutive frames
      //                 smears the artifact across all orientations,
      //                 producing a visibly symmetric splash.
      //   strengthMult: multiplier on velocity + pressure injection.
      //                 Default 1. Use 1/N when distributing an N-frame
      //                 splash so total momentum is preserved.
      //   skipLift:     when true, skip the deposited→suspended lift
      //                 and the wet-field saturation. Use true for the
      //                 follow-up frames of a distributed splash; do
      //                 the lift on frame 0 only so deposited pigment
      //                 isn't depleted N times in quick succession.
      //   jitterAmount: 0..1, per-cell random angular jitter applied to
      //                 each cell's outward-radial vector. 0 = no jitter
      //                 (pure radial, donor-cell cross visible at
      //                 extremes). 1 = each cell's velocity rotated by
      //                 a uniformly-random angle in [-π/4, +π/4] — wide
      //                 enough to fully smear the cardinal preference
      //                 within a single splash, but narrow enough that
      //                 the field stays predominantly outward. Single-
      //                 frame alternative to angleOffset across many
      //                 frames; visually noisier but doesn't require
      //                 rAF chaining. (v0.59+)
      //   rayCount:     integer ≥ 1. Replaces each epicenter with N copies
      //                 arranged in a ring around the original at evenly-
      //                 spaced compass angles. With rayCount = 8 and a
      //                 single click position, the splash becomes 8
      //                 simultaneous radial sources at N/NE/E/SE/S/SW/W/NW
      //                 around that point, each at 1/N strength. SPATIAL
      //                 distribution (one frame) rather than TEMPORAL
      //                 (across frames like angleOffset rotation), so no
      //                 inter-frame "bounce" — the composite field is
      //                 uniform from the first sim step. Default 1 (single
      //                 epicenter, v0.60 behavior). (v0.61+)
      //   rayOffsetFraction: 0..1. Ring radius for ray placement, as a
      //                 fraction of the splash's own radiusPx. With
      //                 fraction = 0.05 (default) on a 2000 px splash,
      //                 rays sit 100 px from the click position. Small
      //                 enough that rays' splash zones overlap heavily
      //                 (composite reads as one big splash, not a
      //                 rosette), large enough that the donor-cell
      //                 cardinal preference of each individual ray
      //                 cancels against the others. (v0.61+)
      const angleOffset = (opts && +opts.angleOffset) || 0;
      const strengthMult =
        opts && opts.strengthMult != null ? +opts.strengthMult : 1;
      const skipLift = !!(opts && opts.skipLift);
      const jitterAmount =
        opts && opts.jitterAmount != null ? +opts.jitterAmount : 0;
      const rayCount =
        opts && +opts.rayCount > 1 ? Math.floor(+opts.rayCount) : 1;
      const rayOffsetFraction =
        opts && opts.rayOffsetFraction != null ? +opts.rayOffsetFraction : 0.05;
      // Pre-compute the jitter angular range — π/4 = 45° to each side
      // gives ~50% chance any individual cell rotates onto a diagonal,
      // which is enough to homogenize the donor-cell cardinal bias
      // statistically across the splash region.
      const _jitterRange = jitterAmount * (Math.PI / 4);
      const _hasJitter = _jitterRange > 0;

      markCanvasActive();
      setActiveRectFull();

      // -- 1. Lift deposited → suspended, saturate wet.
      if (!skipLift) {
        const glz = _glazeBegin();
        for (let i = 0; i < N; i++) {
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          if (wet[i] < preset.wetLevel) wet[i] = preset.wetLevel;
          _liftDeposits(i, preset.lift, glz);
        }
      }

      // -- 2. Pick epicenters. If caller passed coords, use those; otherwise
      //       rejection-sample from current pigment density.
      let epicenters;
      if (coords) {
        // Use exactly the points the caller specified, preserving any
        // per-point radius/velocity/pressure/lift overrides.
        epicenters = coords.map((pt) => ({
          x: pt.x,
          y: pt.y,
          radius: pt.radius ?? null,
          // v1.25 — pre-resolved grid-space radius, set by splashNorm's
          // fraction-of-smaller-side conversion. Wins over radius (px)
          // when present; null everywhere else keeps the px path
          // bit-exact.
          radiusGrid: pt.radiusGrid ?? null,
          velocity: pt.velocity ?? null,
          pressure: pt.pressure ?? null,
          lift: pt.lift ?? null,
        }));
      } else {
        // Auto-pick. Same rejection-sampling logic as v0.24.
        let maxPigment = 0;
        for (let i = 0; i < N; i++) {
          let p = 0;
          for (let k = 0; k < CH; k++) p += g[k][i];
          if (p > maxPigment) maxPigment = p;
        }
        const hasPigment = maxPigment > 0.05;

        const range = preset.epiMax - preset.epiMin;
        const numEpicenters =
          preset.epiMin + Math.floor(_rand() * (range + 1));
        epicenters = [];
        for (let ec = 0; ec < numEpicenters; ec++) {
          let cx, cy;
          if (hasPigment) {
            let found = false;
            for (let tries = 0; tries < 200; tries++) {
              const i = Math.floor(_rand() * N);
              let pSum = 0;
              for (let k = 0; k < CH; k++) pSum += g[k][i];
              const p = pSum / maxPigment;
              if (_rand() < p) {
                cx = i % GW;
                cy = Math.floor(i / GW);
                found = true;
                break;
              }
            }
            if (!found) {
              cx = Math.floor(_rand() * GW);
              cy = Math.floor(_rand() * GH);
            }
          } else {
            cx = Math.floor(_rand() * GW);
            cy = Math.floor(_rand() * GH);
          }
          epicenters.push({
            x: cx,
            y: cy,
            radius: null,
            velocity: null,
            pressure: null,
            lift: null,
          });
        }
      }

      // v0.61 — Spatial ray expansion. When rayCount > 1, replace each
      // epicenter with N copies arranged in a ring around the original.
      // Compass ordering: ray 0 at 0° (E, right of center on canvas with
      // y growing downward, but the visual symmetry is what matters);
      // subsequent rays at evenly-spaced angles. Each ray inherits the
      // original's radius/velocity/pressure/lift overrides; strength is
      // divided across rays via the rayCount divisor applied later in
      // the injection loop (NOT here — we leave per-point velocity/
      // pressure alone so explicit per-point overrides still work).
      // Ring radius is rayOffsetFraction × the epicenter's resolved
      // splash radiusPx, converted to grid coords. With default 0.05 on
      // a 2000 px deluge that's a 100 px ring → ~50 grid cells offset.
      // Far enough that the rays' donor-cell cardinal preferences are at
      // different orientations (each ray points outward from a slightly
      // different center), close enough that the composite reads as one
      // splash rather than N small splashes.
      if (rayCount > 1) {
        const rect_e = canvas.getBoundingClientRect();
        const pxToGrid_e = GW / rect_e.width;
        const expanded = [];
        for (const ec of epicenters) {
          const radPx_e =
            (ec.radius != null ? ec.radius : preset.radiusPx) * _canvasScale;
          const ringRadiusGrid =
            (ec.radiusGrid != null ? ec.radiusGrid : radPx_e * pxToGrid_e) *
            rayOffsetFraction;
          for (let r = 0; r < rayCount; r++) {
            const ang = (2 * Math.PI * r) / rayCount;
            expanded.push({
              x: ec.x + ringRadiusGrid * Math.cos(ang),
              y: ec.y + ringRadiusGrid * Math.sin(ang),
              radius: ec.radius,
              radiusGrid: ec.radiusGrid ?? null,
              velocity: ec.velocity,
              pressure: ec.pressure,
              lift: ec.lift,
            });
          }
        }
        epicenters = expanded;
      }

      // -- 3. Inject outward-radial velocity + pressure from each epicenter.
      //       Each epicenter resolves its own radius/velocity/pressure: per-
      //       point overrides win, otherwise fall back to the preset.
      //       v0.58 — Apply opts.angleOffset (rotates the radial vectors
      //       around each epicenter) and opts.strengthMult (scales
      //       velocity + pressure injection). Default (1, 0, 1) reproduces
      //       v0.57 behavior bit-for-bit.
      const rect = canvas.getBoundingClientRect();
      const pxToGrid = GW / rect.width;
      const cosA = Math.cos(angleOffset);
      const sinA = Math.sin(angleOffset);
      const _hasRotation = angleOffset !== 0;

      for (const ec of epicenters) {
        const ecx = ec.x,
          ecy = ec.y;
        // Per-point overrides; if not set, use the preset's values.
        // v2 — scale radiusPx by canvas-size factor so splash zones stay
        // visually proportional on small canvases (matches paintAt scaling).
        // v0.62 — REMOVED the 1/rayCount divisor (was in v0.61). The
        // divisor preserved total injected momentum across rays at
        // mathematical parity with single-ray, but it made the rays
        // slider feel inert: bumping rays from 1 to 8 produced an
        // 8-ray splash where each ray had 1/8 strength, so the total
        // momentum was unchanged. Users perceived "the slider doesn't
        // do anything". Now each ray fires at full strength — rays
        // scales momentum linearly with N, matching the user's mental
        // model (more rays = stronger splash). If you want preserved
        // momentum across rays, pass strengthMult: 1/N explicitly.
        const radiusPx =
          (ec.radius != null ? ec.radius : preset.radiusPx) * _canvasScale;
        const velMag =
          (ec.velocity != null ? ec.velocity : preset.velocity) * strengthMult;
        const presMag =
          (ec.pressure != null ? ec.pressure : preset.pressure) * strengthMult;
        const radiusGrid =
          ec.radiusGrid != null ? ec.radiusGrid : radiusPx * pxToGrid;
        const r2 = radiusGrid * radiusGrid;
        const minX = Math.max(0, Math.floor(ecx - radiusGrid));
        const maxX = Math.min(GW - 1, Math.ceil(ecx + radiusGrid));
        const minY = Math.max(0, Math.floor(ecy - radiusGrid));
        const maxY = Math.min(GH - 1, Math.ceil(ecy + radiusGrid));
        for (let py = minY; py <= maxY; py++) {
          for (let px = minX; px <= maxX; px++) {
            const dx = px - ecx,
              dy = py - ecy;
            const d2 = dx * dx + dy * dy;
            // v0.72 — Threshold lowered from 0.5 to 1e-10. The original
            // 0.5 was a paranoid safety margin against divide-by-zero in
            // the unit-radial calc, but 1/0 only happens at d² = 0 (the
            // exact epicenter — possible only with integer-valued ec).
            // Cells with small but nonzero d² (e.g. 0.25) have perfectly
            // well-defined radial directions and should receive normal
            // injection. Skipping them was the actual root cause of the
            // pinpoint artifact: they ended up at u=v=0 in a
            // surrounding field of high outward velocity, which after
            // ~10 frames damped into a convergent pressure sink that
            // pulled pigment INTO the skipped cells from all sides.
            // Tightening the threshold to ~zero (still rejecting only
            // genuine divide-by-zero with a comfortable float-precision
            // margin) lets these cells participate normally.
            if (d2 > r2 || d2 < 1e-10) continue;
            const i = py * GW + px;
            if (maskActive && mask[i] > MASK_THRESHOLD) continue;
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / radiusGrid;
            const f2 = falloff * falloff;
            const inv = 1 / dist;
            const radialX = dx * inv;
            const radialY = dy * inv;
            // Apply rotation matrix when angleOffset is nonzero. Skip
            // the branch + 4 multiplies in the common no-rotation case.
            let ux, uy;
            if (_hasRotation) {
              ux = radialX * cosA - radialY * sinA;
              uy = radialX * sinA + radialY * cosA;
            } else {
              ux = radialX;
              uy = radialY;
            }
            // v0.59 — per-cell angular jitter. Applied AFTER the global
            // rotation so the two compose: jitter perturbs every cell
            // individually around whatever direction the global rotation
            // (if any) has settled on. Each cell gets a fresh _rand()
            // call, which is cheap on V8 (xorshift internally). On a 900-
            // radius splash that's ~2.5M random calls — measured at <2ms
            // in V8 on commodity hardware, negligible vs. the post-splash
            // sim work.
            if (_hasJitter) {
              const ja = (_rand() * 2 - 1) * _jitterRange;
              const cj = Math.cos(ja),
                sj = Math.sin(ja);
              const nx = ux * cj - uy * sj;
              const ny = ux * sj + uy * cj;
              ux = nx;
              uy = ny;
            }
            u[i] += ux * velMag * f2;
            v[i] += uy * velMag * f2;
            pressure[i] += presMag * f2;
          }
        }
      }

      // v0.70 — Pinpoint fix at the epicenter (each ec).
      // v0.71 — Generalized to handle multi-cell skip regions.
      // v0.72 — With the injection threshold tightened from 0.5 to
      //         1e-10, this smoothing is now usually a no-op: at most one
      //         cell is skipped (only when ec has integer-valued
      //         coordinates, i.e. d²=0 exactly at one cell). Kept in
      //         place for that case and as defensive cover for any
      //         floating-point near-zero situations where the radial
      //         direction would have been numerically unstable.
      for (const ec of epicenters) {
        const ecx = ec.x,
          ecy = ec.y;
        const fx = Math.floor(ecx),
          cx2 = Math.ceil(ecx);
        const fy = Math.floor(ecy),
          cy2 = Math.ceil(ecy);
        const candidates = [
          [fx, fy],
          [cx2, fy],
          [fx, cy2],
          [cx2, cy2],
        ];
        for (const [ix, iy] of candidates) {
          const dxc = ix - ecx,
            dyc = iy - ecy;
          // Match the injection's skip threshold exactly. With 1e-10 this
          // catches only the integer-coordinate case (one cell); for any
          // fractional ec it's a no-op.
          if (dxc * dxc + dyc * dyc >= 1e-10) continue;
          if (ix < 1 || ix >= GW - 1 || iy < 1 || iy >= GH - 1) continue;
          const idx = iy * GW + ix;
          if (maskActive && mask[idx] > MASK_THRESHOLD) continue;
          const e = idx + 1,
            w = idx - 1,
            n = idx - GW,
            s = idx + GW;
          for (let k = 0; k < CH; k++) {
            g[k][idx] = (g[k][e] + g[k][w] + g[k][n] + g[k][s]) * 0.25;
            d[k][idx] = (d[k][e] + d[k][w] + d[k][n] + d[k][s]) * 0.25;
          }
          wet[idx] = (wet[e] + wet[w] + wet[n] + wet[s]) * 0.25;
          pressure[idx] =
            (pressure[e] + pressure[w] + pressure[n] + pressure[s]) * 0.25;
        }
      }
          _gpuResync();
    }

    function splashPresets() {
      return Object.keys(SPLASH_PRESETS);
    }

    // Instant-dry: the inverse of rewet. Applies evaporate's dry-out rule
    // unconditionally to every cell — all suspended pigment settles to
    // deposited, water and flow zero out. After this, all cells are below
    // the simulation's wet-threshold so the sim will idle out within a
    // frame. We render explicitly so the damp-sheen disappears from
    // unpainted cells immediately, without needing to wake the sim for 60
    // grace frames just to flush a visual that won't change again.
    //
    // v2 lib note: in v0.26.2 this also called updateBars() to refresh the
    // dryness/pigment indicator at the bottom of the panel. That UI is now
    // a host concern — the wiring polls state() every 250ms. We dispatch a
    // 'driedinstantly' event so a host that wants an immediate update
    // (without waiting for the next poll) can listen.
    function dryPaper() {
      // v2 — fetch GPU → CPU first. dryPaper reads d[] and g[] to settle
      // suspended into deposited; without the fetch those reads are zero
      // and the trailing push wipes the canvas.
      _gpuFetchToCpu();
      const glz = _glazeBegin();
      for (let i = 0; i < N; i++) {
        // Masked cells: frozen. Dry button can't reach them.
        if (maskActive && mask[i] > MASK_THRESHOLD) continue;
        // Settle suspended → deposited (same rule evaporate uses);
        // v2.4 — in glaze mode, into the dried bands.
        if (glz) settleGlazeCell(i);
        else
        for (let k = 0; k < CH; k++) {
          let nd = d[k][i] + g[k][i];
          if (nd > MAX_PIGMENT) nd = MAX_PIGMENT;
          d[k][i] = nd;
          g[k][i] = 0;
        }
        // v0.50 — Force-dry just deposited pigment; reset fade spring
        // velocity so any subsequent fade ticks start from rest.
        if (fadeEnabled && dVel !== null) {
          for (let k = 0; k < CH; k++) dVel[k][i] = 0;
        }
        wet[i] = 0;
        u[i] = 0;
        v[i] = 0;
        pressure[i] = 0;
      }
      // No wet, no suspended pigment, no pressure → no dynamics anywhere.
      setActiveRectEmpty();
      _gpuResync();
      // v2.4 — the "render explicitly" above never happened: render()
      // returns early on an empty active rect, so the damp sheen stayed on
      // every unpainted cell until something forced a full redraw. Mark
      // the whole sheet dirty so this redraw really covers it.
      _markRenderDirty(0, 0, GW - 1, GH - 1);
      _redrawNow();
      _emit("driedinstantly", {});
      targetEl.dispatchEvent(new CustomEvent("driedinstantly"));
    }

    // Clear all masking-fluid in one pass. Real-world masking fluid is
    // rubbed off when the painting dries — this is the digital equivalent.
    // The frozen state under the mask is revealed (paper if mask was the
    // first thing painted, or pigment if mask was painted over wet paint).
    // Forces a full re-render because previously-masked cells need their
    // pixels rewritten from the underlying state, and they may sit outside
    // the current active rect.
    // v1.11 — rasterize an arbitrary shape into mask[]. paintFn receives a
    // 2D context sized GW×GH (grid pixels) and the (GW,GH) dims; it should
    // fill the regions to mask in opaque black. We then threshold alpha and
    // write mask cells exactly like maskRectDisplay does (mask[i]=1, bounds,
    // maskActive), then GPU-push + force a full recomposite.
    function _rasterizeMask(paintFn, opts) {
      opts = opts || {};
      const invert = !!opts.invert;
      const threshold = opts.threshold == null ? 0.5 : +opts.threshold;
      let mc, mctx;
      try {
        mc = document.createElement("canvas");
        mc.width = GW; mc.height = GH;
        mctx = mc.getContext("2d");
        if (!mctx) throw new Error("no 2d context");
      } catch (e) { console.warn("washes: mask rasterizer unavailable —", e.message); return api; }
      mctx.clearRect(0, 0, GW, GH);
      mctx.fillStyle = "#000";
      try { paintFn(mctx, GW, GH); } catch (e) { console.warn("washes: mask paint fn threw —", e.message); return api; }
      let img;
      try { img = mctx.getImageData(0, 0, GW, GH).data; }
      catch (e) { console.warn("washes: mask getImageData failed —", e.message); return api; }

      let rMinX = GW, rMinY = GH, rMaxX = -1, rMaxY = -1, anyAbove = false;
      const aThresh = threshold * 255;
      for (let y = 0; y < GH; y++) {
        for (let x = 0; x < GW; x++) {
          const i = y * GW + x;
          let on = img[i * 4 + 3] >= aThresh;   // alpha channel
          if (invert) on = !on;
          if (on) {
            mask[i] = 1; anyAbove = true;
            if (x < rMinX) rMinX = x; if (x > rMaxX) rMaxX = x;
            if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y;
          }
        }
      }
      if (anyAbove) {
        maskActive = true;
        if (rMinX < maskRectMinX) maskRectMinX = rMinX;
        if (rMaxX > maskRectMaxX) maskRectMaxX = rMaxX;
        if (rMinY < maskRectMinY) maskRectMinY = rMinY;
        if (rMaxY > maskRectMaxY) maskRectMaxY = rMaxY;
      }
      _gpuPush();
      setActiveRectFull && setActiveRectFull();
      if (useGpuSim && gpuSimHandle) { /* gpu state already pushed */ }
      render(true);
      return api;
    }

    function removeMask() {
      // v2 — GPU sim path: fetch existing state first so the mask zeroing
      // below doesn't clobber pigment/wet, then push the new (mask=0)
      // state back. Without this, the GPU's deposit-alpha keeps the old
      // mask, and the next mask-brush stroke max's onto it (the old mask
      // visibly returns). (Bug #3.)
      if (useGpuSim && gpuSimHandle) _gpuFetchToCpu();
      // Allow the unconditional path: even if CPU maskActive is false,
      // GPU may have residual mask we want cleared. Skip the early return
      // when GPU sim is active so the resync still runs.
      if (!maskActive && !useGpuSim) return;
      for (let i = 0; i < N; i++) mask[i] = 0;
      maskActive = false;
      clearMaskRect();
      // Push the cleared mask field to GPU.
      _gpuPush();
      // Force-full re-render: ex-masked cells reveal whatever was frozen
      // underneath, which the active-rect-localized render wouldn't catch
      // if those cells sit outside the rect. On GPU sim, the next sim
      // step will render from the (now mask-free) GPU state — but we
      // force-render here too so the change is visible immediately even
      // if no sim step is pending.
      if (useGPU && gpuAvailable) gpuRender(); else render(true);
    }

    // ANIMATION PRESETS — autonomous painting loops (v0.11)
    // ============================================================
    // Selectable via the Animation dropdown. Each mode is a self-contained
    // step function called from the rAF loop; all modes share the user-
    // facing paintAt path, so they can't bypass or desync from the sim.
    //
    // Modes:
    //   'off'   — no animation
    //   'ai'    — original AI painter (weighted stroke strategies; one
    //             stroke at a time on a PLAN → STROKE → REST loop)
    //   'rainy' — pool of up to RAIN_MAX_DROPS concurrent drops falling
    //             from above; cool palette with occasional water lifts
    //
    // Adding a new preset: define a state variable + a `*Step` function,
    // add a dispatch arm to animationStep(), and add an <option> to the
    // dropdown. The dispatcher routes by string so additions stay local.

    let animationMode = "off";

    // ----- AI PAINTER preset ------------------------------------------------
    // Simple state machine: PLAN → STROKE → REST → PLAN.
    // Each stroke picks a weighted strategy that constrains brush size,
    // stroke length in grid cells, frame duration, and tool/pigment. The
    // path is a quadratic Bezier with a perpendicular control-point offset
    // so strokes have some natural curve.

    let aiState = null;
    // Average pigment per cell — updated each frame by updateBars.
    // Shared with the AI planner so it can switch behavior based on canvas
    // saturation without re-computing the sum.
    let currentAvgPigment = 0;
    // Above this saturation, the AI stops adding pigment and exclusively
    // uses the water brush ('soften' strategy) — pushing existing paint
    // around rather than piling more on a saturated canvas.
    const AI_WATER_THRESHOLD = 0.75;

    // v2 — display-pixel cap for AI painter brush sizes. AI_STRATEGIES
    // express their brushPx ranges in display pixels; this caps anything
    // a strategy or live edit might produce so a runaway brush can't
    // saturate the whole canvas in one stamp. Set above the largest
    // existing strategy range (wash → 200 px) with headroom for tweaks.
    const MAX_BRUSH = 600;
    const AI_STRATEGIES = [
      // brushPx is display pixels (clamped to MAX_BRUSH at plan time).
      // dist is a fraction of min(GW, GH) → stroke length in grid cells.
      // dur is frame count for the whole stroke. pigment: null = random pigment.
      {
        name: "mark",
        weight: 3.0,
        brushPx: [20, 60],
        dist: [0.1, 0.35],
        dur: [25, 55],
        strength: 0.34,
        pigment: null,
      },
      {
        name: "wash",
        weight: 2.0,
        brushPx: [80, 200],
        dist: [0.2, 0.5],
        dur: [40, 80],
        strength: 0.3,
        pigment: null,
      },
      {
        name: "detail",
        weight: 1.6,
        brushPx: [8, 22],
        dist: [0.0, 0.05],
        dur: [8, 20],
        strength: 0.4,
        pigment: null,
      },
      {
        name: "soften",
        weight: 1.0,
        brushPx: [40, 100],
        dist: [0.05, 0.25],
        dur: [25, 45],
        strength: 0.3,
        pigment: WATER_INDEX,
      },
      {
        name: "lift",
        weight: 0.6,
        brushPx: [30, 70],
        dist: [0.0, 0.1],
        dur: [15, 30],
        strength: 0.3,
        pigment: LIFT_INDEX,
      },
    ];
    // Pre-cached soften strategy so we don't .find() it on every stroke
    // once the canvas is saturated.
    const AI_SOFTEN_STRATEGY = AI_STRATEGIES.find((s) => s.name === "soften");

    function aiPickWeighted(items) {
      let total = 0;
      for (const it of items) total += it.weight;
      let r = _rand() * total;
      for (const it of items) {
        r -= it.weight;
        if (r <= 0) return it;
      }
      return items[items.length - 1];
    }

    function aiGridRadius(brushPx) {
      // Same conversion the user's pointer handlers use, so AI strokes
      // and user strokes use identical brush footprints.
      const rect = canvas.getBoundingClientRect();
      return (brushPx / 2) * (GW / rect.width);
    }

    function aiPlanStroke() {
      // Saturated canvas → exclusively water brush. Dynamic: if pigment
      // later drops below threshold (lift brush, reset), AI returns to
      // normal weighted strategy selection.
      const strat =
        currentAvgPigment >= AI_WATER_THRESHOLD
          ? AI_SOFTEN_STRATEGY
          : aiPickWeighted(AI_STRATEGIES);

      // Brush size in display px, clamped to the slider's viewport max
      const bpMin = Math.min(strat.brushPx[0], MAX_BRUSH);
      const bpMax = Math.min(strat.brushPx[1], MAX_BRUSH);
      const brushPx = bpMin + _rand() * (bpMax - bpMin);

      // Stroke endpoints in grid coordinates
      const minDim = Math.min(GW, GH);
      const distF =
        strat.dist[0] + _rand() * (strat.dist[1] - strat.dist[0]);
      const distGrid = distF * minDim;

      // Bias the start point toward the canvas interior so strokes don't
      // always sail out off the edge
      const margin = 0.12;
      const sx = margin * GW + _rand() * (1 - 2 * margin) * GW;
      const sy = margin * GH + _rand() * (1 - 2 * margin) * GH;

      // Random direction; clamp the end inside canvas
      const angle = _rand() * Math.PI * 2;
      let ex = sx + Math.cos(angle) * distGrid;
      let ey = sy + Math.sin(angle) * distGrid;
      ex = Math.max(0, Math.min(GW - 1, ex));
      ey = Math.max(0, Math.min(GH - 1, ey));

      // Perpendicular control-point offset → curved Bezier path
      const dx = ex - sx,
        dy = ey - sy;
      const curve = (_rand() - 0.5) * 0.35;
      const cx = (sx + ex) / 2 + -dy * curve;
      const cy = (sy + ey) / 2 + dx * curve;

      const duration = Math.floor(
        strat.dur[0] + _rand() * (strat.dur[1] - strat.dur[0]),
      );

      const pigment =
        strat.pigment !== null
          ? strat.pigment
          : Math.floor(_rand() * PIGMENTS.length);

      return {
        phase: "stroke",
        progress: 0,
        duration,
        sx,
        sy,
        cx,
        cy,
        ex,
        ey,
        pigment,
        brushPx,
        strength: strat.strength,
      };
    }

    function aiStep() {
      if (animationMode !== "ai") return;
      if (!aiState) {
        aiState = aiPlanStroke();
        return;
      }

      if (aiState.phase === "stroke") {
        aiState.progress++;
        if (aiState.progress > aiState.duration) {
          // ~18% of strokes are followed by a long pause so the canvas has
          // time to dry between bursts of activity; the rest are short rests.
          const longRest = _rand() < 0.18;
          aiState = {
            phase: "rest",
            framesLeft: longRest
              ? 120 + Math.floor(_rand() * 240)
              : 8 + Math.floor(_rand() * 60),
          };
          return;
        }
        const t = aiState.progress / aiState.duration;
        const u = 1 - t;
        const x =
          u * u * aiState.sx + 2 * u * t * aiState.cx + t * t * aiState.ex;
        const y =
          u * u * aiState.sy + 2 * u * t * aiState.cy + t * t * aiState.ey;
        paintAt(
          x,
          y,
          aiGridRadius(aiState.brushPx),
          aiState.pigment,
          aiState.strength,
        );
      } else if (aiState.phase === "rest") {
        aiState.framesLeft--;
        if (aiState.framesLeft <= 0) aiState = null;
      }
    }

    // ----- RAINY preset -----------------------------------------------------
    // A pool of independent "drops" that spawn just above the canvas, fall
    // downward with a slight horizontal drift, and paint along the way. The
    // preset uses paintAt the same way the user's pointer does, so every
    // drop participates in the watercolor sim — wet bleed, edge darkening,
    // granulation all apply per drop.
    //
    // Tuning notes:
    //   • RAIN_MAX_DROPS caps concurrency so the active rect stays bounded
    //     and the canvas doesn't saturate instantly. 12 feels like steady
    //     rain without obliterating the surface.
    //   • Per-frame spawn probability is RAIN_SPAWN_PER_SEC / 60, capped by
    //     the max. The math is loose — a Bernoulli trial per frame, not a
    //     true Poisson — which is fine for visual density.
    //   • Palette is cool: cerulean dominates, water-brush drops produce
    //     lift highlights, occasional rose breaks the monotony. The cool
    //     bias reads as a rainy mood whatever paper color is selected.
    //   • Drops drift slightly horizontally (vx) and fall fast (vy), with
    //     randomness so they don't all march in lockstep.

    const RAIN_MAX_DROPS = 12;
    const RAIN_SPAWN_PER_SEC = 30; // average new drops per second (capped by MAX)

    // Each entry: [pigmentConstant, weight, [strengthLo, strengthHi], [brushPxLo, brushPxHi]]
    const RAIN_DROP_TYPES = [
      // pigmentConstant uses the same indexing paintAt accepts:
      // 0/1/2 are real pigments; WATER_INDEX is the water brush.
      // The cerulean index (2) and rose index (0) are hard-coded — they map to the
      // PIGMENTS array defined at the top of the script.
      [2, 0.6, [0.18, 0.3], [10, 22]], // cerulean — dominant
      [WATER_INDEX, 0.3, [0.15, 0.28], [10, 20]], // water — lifts existing paint
      [0, 0.1, [0.1, 0.2], [8, 14]], // rose — occasional warmth
    ];

    let rainDrops = [];

    function rainSpawnDrop() {
      // Weighted pick. Sum once and walk; cheap enough at 3 entries.
      let total = 0;
      for (const t of RAIN_DROP_TYPES) total += t[1];
      let r = _rand() * total;
      let chosen = RAIN_DROP_TYPES[0];
      for (const t of RAIN_DROP_TYPES) {
        r -= t[1];
        if (r <= 0) {
          chosen = t;
          break;
        }
      }
      const [pigment, , [sLo, sHi], [bLo, bHi]] = chosen;
      return {
        // Start above the top edge so the drop fades in via the falling
        // motion rather than popping into existence at y=0.
        x: _rand() * GW,
        y: -10 - _rand() * 20,
        vx: (_rand() - 0.5) * 0.6, // slight horizontal drift
        vy: 4.0 + _rand() * 5.0, // grid cells per frame
        brushPx: bLo + _rand() * (bHi - bLo),
        pigment,
        strength: sLo + _rand() * (sHi - sLo),
      };
    }

    function rainStep() {
      // Spawn up to MAX with per-frame Bernoulli probability. The while-loop
      // can spawn multiple per frame if probability is high; with
      // RAIN_SPAWN_PER_SEC=30 at 60fps it averages 0.5 spawn-attempts/frame.
      const spawnProb = RAIN_SPAWN_PER_SEC / 60;
      while (rainDrops.length < RAIN_MAX_DROPS && _rand() < spawnProb) {
        rainDrops.push(rainSpawnDrop());
      }

      // Cache the px→grid conversion once per frame. paintAt uses grid
      // coordinates; the slider/UI works in display pixels.
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;

      // Step each drop. Walk backward so splice doesn't disturb indices.
      for (let i = rainDrops.length - 1; i >= 0; i--) {
        const d = rainDrops[i];
        d.x += d.vx;
        d.y += d.vy;

        // Cull drops that have run off the canvas (mostly through the
        // bottom; sideways too, in case the drift carried them off).
        if (d.y > GH + 10 || d.x < -10 || d.x > GW + 10) {
          rainDrops.splice(i, 1);
          continue;
        }

        // Paint only when the drop is actually on-canvas. The above-canvas
        // segment is a "spawn delay" so drops appear to fall in from off-screen.
        if (d.y >= 0 && d.y < GH) {
          paintAt(d.x, d.y, d.brushPx * pxToGridRadius, d.pigment, d.strength);
        }
      }
    }

    // ----- SUNNY preset -----------------------------------------------------
    // Calm, slow horizontal sweeps in the upper portion of the canvas. Reads
    // as soft sunlight rather than literal sunbeams — large brush, warm
    // palette (yellow primary, rose accent), low strength so accumulated
    // strokes wash rather than stack into a solid mark. Spawn interval is
    // deliberately long; sunny is the quietest preset.
    const SUNNY_MAX = 2;
    const SUNNY_SPAWN_INTERVAL_MIN = 150;
    const SUNNY_SPAWN_INTERVAL_RAND = 120;

    let sunnyStrokes = [];
    let sunnySpawnTimer = 30; // small initial delay so the first stroke isn't instant

    function sunnySpawn() {
      // Bezier sweep across canvas, biased toward the top third. Direction
      // alternates randomly so strokes don't all go the same way.
      const direction = _rand() < 0.5 ? 1 : -1;
      const sx = direction > 0 ? -GW * 0.1 : GW * 1.1;
      const ex = direction > 0 ? GW * 1.1 : -GW * 0.1;
      const sy = GH * (0.05 + _rand() * 0.35);
      const ey = sy + (_rand() - 0.5) * GH * 0.15;
      const cx = (sx + ex) / 2;
      const cy = (sy + ey) / 2 + (_rand() - 0.5) * GH * 0.25;
      return {
        progress: 0,
        duration: 80 + Math.floor(_rand() * 80),
        sx,
        sy,
        cx,
        cy,
        ex,
        ey,
        pigment: _rand() < 0.75 ? 1 : 0, // 75% yellow, 25% rose
        strength: 0.16 + _rand() * 0.1,
        brushPx: 80 + _rand() * 100,
      };
    }

    function sunnyStep() {
      sunnySpawnTimer--;
      if (sunnySpawnTimer <= 0 && sunnyStrokes.length < SUNNY_MAX) {
        sunnyStrokes.push(sunnySpawn());
        sunnySpawnTimer =
          SUNNY_SPAWN_INTERVAL_MIN +
          Math.floor(_rand() * SUNNY_SPAWN_INTERVAL_RAND);
      }
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = sunnyStrokes.length - 1; i >= 0; i--) {
        const s = sunnyStrokes[i];
        s.progress++;
        if (s.progress > s.duration) {
          sunnyStrokes.splice(i, 1);
          continue;
        }
        const t = s.progress / s.duration;
        const u = 1 - t;
        const x = u * u * s.sx + 2 * u * t * s.cx + t * t * s.ex;
        const y = u * u * s.sy + 2 * u * t * s.cy + t * t * s.ey;
        paintAt(x, y, s.brushPx * pxToGridRadius, s.pigment, s.strength);
      }
    }

    // ----- WINDY preset -----------------------------------------------------
    // Many fast horizontal streaks. The wind has a dominant direction that
    // occasionally gusts the other way — a small probability per frame of
    // flipping windDirection produces irregular shifts rather than the
    // strict left/right alternation you'd get with a sine wave.
    const WINDY_MAX = 8;
    const WINDY_GUST_PROB = 0.0008;

    let windyStreaks = [];
    let windDirection = 1;

    function windySpawn() {
      // Spawn just off the upwind edge so streaks "blow in"
      return {
        x:
          windDirection > 0
            ? -10 - _rand() * 30
            : GW + 10 + _rand() * 30,
        y: _rand() * GH,
        vx: windDirection * (5 + _rand() * 6),
        vy: (_rand() - 0.5) * 0.3,
        brushPx: 6 + _rand() * 14,
        // Cool-air cerulean dominates, occasional warm yellow streak. Water
        // adds variation by lifting deposited paint (visible only where the
        // canvas already has pigment, but that's the point — wind erodes).
        pigment: (() => {
          const r = _rand();
          if (r < 0.7) return 2; // cerulean
          if (r < 0.85) return WATER_INDEX; // water lift
          return 1; // yellow
        })(),
        strength: 0.1 + _rand() * 0.1,
        life: 200,
      };
    }

    function windyStep() {
      if (_rand() < WINDY_GUST_PROB) windDirection *= -1;
      while (windyStreaks.length < WINDY_MAX && _rand() < 0.35) {
        windyStreaks.push(windySpawn());
      }
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = windyStreaks.length - 1; i >= 0; i--) {
        const s = windyStreaks[i];
        s.x += s.vx;
        s.y += s.vy;
        s.life--;
        if (s.life <= 0 || s.x < -20 || s.x > GW + 20) {
          windyStreaks.splice(i, 1);
          continue;
        }
        if (s.y >= 0 && s.y < GH) {
          paintAt(s.x, s.y, s.brushPx * pxToGridRadius, s.pigment, s.strength);
        }
      }
    }

    // ----- THUNDERSTORM preset ---------------------------------------------
    // Heavy rain (faster, more drops than the rainy preset) plus periodic
    // lightning. Lightning is a single-frame burst of small paintAt calls
    // along a jagged vertical path — not a separate visual primitive,
    // just dense small strokes in bright yellow that read as a bolt
    // against the dark/wet canvas.
    const STORM_MAX_DROPS = 18;
    const STORM_SPAWN_PER_SEC = 60;
    const STORM_LIGHTNING_MIN_COOLDOWN = 90; // frames; ~1.5 sec min between flashes
    const STORM_LIGHTNING_RAND_COOLDOWN = 360; // additional random delay

    let stormDrops = [];
    let stormLightningCooldown = 120; // initial delay before first flash

    function stormSpawnDrop() {
      const r = _rand();
      let pigment;
      if (r < 0.65)
        pigment = 2; // cerulean — dominant
      else if (r < 0.85)
        pigment = WATER_INDEX; // water lift
      else pigment = 0; // rose
      return {
        x: _rand() * GW,
        y: -10 - _rand() * 30,
        vx: (_rand() - 0.5) * 1.0, // more turbulent than rainy
        vy: 6 + _rand() * 6, // harder rain
        brushPx: 10 + _rand() * 18,
        pigment,
        strength: 0.2 + _rand() * 0.2,
      };
    }

    function stormFlashLightning() {
      // Build a jagged vertical path top → bottom; paint many small dabs
      // along each segment so the bolt reads as a continuous stroke. Yellow
      // at high strength against the wet, cool canvas pops cleanly.
      const segments = 6 + Math.floor(_rand() * 5);
      const startX = GW * 0.15 + _rand() * GW * 0.7;
      const jitter = GW * 0.04;
      let cx = startX;
      let cy = -2;
      const segDY = GH / segments;
      for (let s = 0; s < segments; s++) {
        const nx = cx + (_rand() - 0.5) * jitter * 2;
        const ny = cy + segDY * (0.8 + _rand() * 0.4);
        // Walk the segment with small steps — denser steps for a more
        // solid-looking bolt.
        const stepsPer = 8;
        for (let i = 0; i < stepsPer; i++) {
          const t = i / stepsPer;
          const px = cx + (nx - cx) * t;
          const py = cy + (ny - cy) * t;
          if (py >= 0 && py < GH) {
            // Small brush, very high strength so the bolt stays bright
            // even after the rain washes over it.
            paintAt(px, py, 1.5, 1, 0.65);
          }
        }
        cx = nx;
        cy = ny;
      }
    }

    function thunderstormStep() {
      // Rain phase
      const spawnProb = STORM_SPAWN_PER_SEC / 60;
      while (stormDrops.length < STORM_MAX_DROPS && _rand() < spawnProb) {
        stormDrops.push(stormSpawnDrop());
      }
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = stormDrops.length - 1; i >= 0; i--) {
        const d = stormDrops[i];
        d.x += d.vx;
        d.y += d.vy;
        if (d.y > GH + 10 || d.x < -10 || d.x > GW + 10) {
          stormDrops.splice(i, 1);
          continue;
        }
        if (d.y >= 0 && d.y < GH) {
          paintAt(d.x, d.y, d.brushPx * pxToGridRadius, d.pigment, d.strength);
        }
      }
      // Lightning phase — fires on cooldown, then resets timer to a randomized
      // delay. Random cooldown spread makes flashes feel natural rather than
      // metronomic.
      stormLightningCooldown--;
      if (stormLightningCooldown <= 0) {
        stormFlashLightning();
        stormLightningCooldown =
          STORM_LIGHTNING_MIN_COOLDOWN +
          Math.floor(_rand() * STORM_LIGHTNING_RAND_COOLDOWN);
      }
    }

    // ----- PARTLY CLOUDY preset --------------------------------------------
    // A few large slow soft "clouds" drift horizontally across the upper
    // half of the canvas. Each cloud paints multiple small dabs per frame
    // spread around its center, giving an irregular puffy footprint.
    // Water-brush dabs dominate so existing pigment gets lifted (reading as
    // brighter highlights); a minority of cerulean dabs adds shadow.
    const CLOUD_MAX = 3;

    let clouds = [];
    let cloudSpawnTimer = 60;

    function cloudSpawn() {
      const direction = _rand() < 0.5 ? 1 : -1;
      return {
        x: direction > 0 ? -GW * 0.15 : GW * 1.15,
        y: GH * (0.1 + _rand() * 0.4),
        vx: direction * (0.4 + _rand() * 0.5),
        halfWidth: GW * (0.1 + _rand() * 0.1), // half-extent for dab spread
        halfHeight: GH * (0.04 + _rand() * 0.04),
        brushPx: 70 + _rand() * 60,
        life: 600,
      };
    }

    function cloudsStep() {
      cloudSpawnTimer--;
      if (cloudSpawnTimer <= 0 && clouds.length < CLOUD_MAX) {
        clouds.push(cloudSpawn());
        cloudSpawnTimer = 180 + Math.floor(_rand() * 240);
      }
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = clouds.length - 1; i >= 0; i--) {
        const c = clouds[i];
        c.x += c.vx;
        c.life--;
        if (c.life <= 0 || c.x < -GW * 0.25 || c.x > GW * 1.25) {
          clouds.splice(i, 1);
          continue;
        }
        // 2-3 dabs per frame, scattered within the cloud's footprint, so
        // each cloud lays down a wide soft band rather than a thin trail.
        const dabs = 2 + Math.floor(_rand() * 2);
        for (let j = 0; j < dabs; j++) {
          const ox = (_rand() - 0.5) * 2 * c.halfWidth;
          const oy = (_rand() - 0.5) * 2 * c.halfHeight;
          // Mostly water (lifts to highlight), occasional cerulean for shadow.
          const pig = _rand() < 0.75 ? WATER_INDEX : 2;
          paintAt(c.x + ox, c.y + oy, c.brushPx * pxToGridRadius, pig, 0.07);
        }
      }
    }

    // ----- SNOWING preset (v0.12.3 — wash + lift) -------------------------
    // Two-phase preset:
    //   Phase 1 (first ~0.5 sec): cerulean wash painted across the canvas,
    //     same dab pattern as the time-of-day washes. Builds a blue sky
    //     for the snow to fall against.
    //   Phase 2 (after wash, ongoing): water-brush drops fall and flutter,
    //     each one LIFTING the deposited cerulean back into suspension.
    //     The cells where flakes land become less dense in pigment — paper
    //     color shows through more, reading as white-ish snow trails.
    //
    // The water brush also adds wet + pressure, which keeps the canvas
    // saturated and lets the lifted pigment bleed/spread naturally. The
    // granulation coefficient of cerulean (γ=0.75) makes the residual
    // pigment settle into paper crevices, giving the white trails a soft
    // textured edge instead of a hard line.
    //
    // 90% of drops are pure water (lift), 10% are small cerulean dabs at
    // low strength — these refresh the sky as flakes deplete it, keeping
    // the contrast alive over long sessions.

    const SNOW_WASH_FRAMES = 30; // ~0.5 sec wash before flakes start
    const SNOW_WASH_DABS_PER_FRAME = 8;
    const SNOW_WASH_STRENGTH = 0.2; // moderate blue, dense enough to lift visibly
    const SNOW_MAX_DROPS = 16;
    const SNOW_SPAWN_PER_SEC = 30;

    // State held in a single object so a mode switch can clear it via
    // snowState = null. lazy-init on the first step after mode start.
    let snowState = null;

    function snowingInit() {
      snowState = { washFrame: 0, drops: [] };
    }

    function snowSpawnFlake() {
      return {
        x: _rand() * GW,
        y: -10 - _rand() * 30,
        vy: 0.9 + _rand() * 1.3,
        flutterPhase: _rand() * Math.PI * 2,
        flutterAmp: 0.3 + _rand() * 0.5,
        flutterFreq: 0.04 + _rand() * 0.04,
        brushPx: 6 + _rand() * 10,
        // 90% water (lifts cerulean → reveals paper-cream "white"),
        // 10% tiny cerulean replenish dabs so the sky doesn't deplete.
        pigment: _rand() < 0.9 ? WATER_INDEX : 2,
        strength: 0.1 + _rand() * 0.1, // only used by cerulean dabs
      };
    }

    function snowingStep() {
      if (!snowState) snowingInit();
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;

      // Phase 1: blue wash. Pure-cerulean dabs scattered across the canvas
      // at uniform strength — a flat blue sky. Reuses the same dab pattern
      // and tuning as the time-of-day day preset.
      if (snowState.washFrame < SNOW_WASH_FRAMES) {
        for (let i = 0; i < SNOW_WASH_DABS_PER_FRAME; i++) {
          const x = _rand() * GW;
          const y = _rand() * GH;
          const brushPx = 70 + _rand() * 80;
          paintAt(x, y, brushPx * pxToGridRadius, 2, SNOW_WASH_STRENGTH);
        }
        snowState.washFrame++;
        return; // hold off spawning flakes until wash is laid down
      }

      // Phase 2: flakes spawn and fall. Same spawn/step/cull shape as the
      // other drop-based presets, but the per-drop pigment is mostly the
      // water brush — the visible effect on the canvas is paper showing
      // through where flakes pass, not pigment being added.
      const spawnProb = SNOW_SPAWN_PER_SEC / 60;
      while (
        snowState.drops.length < SNOW_MAX_DROPS &&
        _rand() < spawnProb
      ) {
        snowState.drops.push(snowSpawnFlake());
      }
      for (let i = snowState.drops.length - 1; i >= 0; i--) {
        const d = snowState.drops[i];
        d.flutterPhase += d.flutterFreq;
        d.x += Math.sin(d.flutterPhase) * d.flutterAmp;
        d.y += d.vy;
        if (d.y > GH + 10 || d.x < -10 || d.x > GW + 10) {
          snowState.drops.splice(i, 1);
          continue;
        }
        if (d.y >= 0 && d.y < GH) {
          paintAt(d.x, d.y, d.brushPx * pxToGridRadius, d.pigment, d.strength);
        }
      }
    }

    // ----- SNOWING (ADDITIVE) preset --------------------------------------
    // The original snowing behavior, preserved as an alternative to the
    // wash-and-lift variant. Tiny cerulean dabs with occasional rose flecks
    // flutter down on whatever the canvas currently contains — additive
    // rather than subtractive. Reads as a faint blue speckle rather than
    // the "white snow against a blue sky" of the lift version. Works well
    // layered on top of a sunset or dawn wash where the rose flecks pick
    // up the warm tones.

    const SNOW_ADD_MAX_DROPS = 16;
    const SNOW_ADD_SPAWN_PER_SEC = 24;

    let snowAddDrops = [];

    function snowAddSpawnDrop() {
      return {
        x: _rand() * GW,
        y: -10 - _rand() * 30,
        vy: 0.9 + _rand() * 1.3,
        flutterPhase: _rand() * Math.PI * 2,
        flutterAmp: 0.3 + _rand() * 0.4,
        flutterFreq: 0.04 + _rand() * 0.04,
        brushPx: 4 + _rand() * 8,
        // Cerulean dominates with occasional rose for warm flecks; γ=0.75
        // granulation makes the dabs settle into a snowflake-like speckle.
        pigment: _rand() < 0.88 ? 2 : 0,
        strength: 0.1 + _rand() * 0.1,
      };
    }

    function snowingAdditiveStep() {
      const spawnProb = SNOW_ADD_SPAWN_PER_SEC / 60;
      while (
        snowAddDrops.length < SNOW_ADD_MAX_DROPS &&
        _rand() < spawnProb
      ) {
        snowAddDrops.push(snowAddSpawnDrop());
      }
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = snowAddDrops.length - 1; i >= 0; i--) {
        const d = snowAddDrops[i];
        d.flutterPhase += d.flutterFreq;
        d.x += Math.sin(d.flutterPhase) * d.flutterAmp;
        d.y += d.vy;
        if (d.y > GH + 10 || d.x < -10 || d.x > GW + 10) {
          snowAddDrops.splice(i, 1);
          continue;
        }
        if (d.y >= 0 && d.y < GH) {
          paintAt(d.x, d.y, d.brushPx * pxToGridRadius, d.pigment, d.strength);
        }
      }
    }

    // ----- TORNADO preset (v0.14.2 — wash extracted to Background) ---------
    // Funnel-only animation. The green tornado sky now lives in the Background
    // dropdown as the "Tornado" option, selectable independently — set it
    // before starting the animation if you want the full picture.
    //
    // Funnel geometry (v0.14.2): a strict triangular taper.
    //   • Top width    = N units (N = TORNADO_NUM_AGENTS)
    //   • Bottom width = 1 unit
    //   • 1 unit       = TORNADO_UNIT_PX display pixels (≥20)
    // Width interpolates linearly with height (no quadratic falloff). Cursors
    // cluster against the outer cone surface via radiusFrac 0.85-1.0 so the
    // cone outline reads clearly rather than filling the whole interior —
    // matches the spec to "bring the cursors closer together".
    //
    // Travel: the funnel meanders left→right via layered non-commensurate
    // sines on both axes (see vx/vy below) — natural-feeling erratic motion
    // rather than a fixed cycle.

    const TORNADO_NUM_AGENTS = 14;
    const TORNADO_UNIT_PX = 20; // display pixels per "unit" (≥20)
    const TORNADO_HORIZONTAL_SPEED = 2.2;
    const TORNADO_RESPAWN_OFFSCREEN = 80; // cells past right edge before respawn
    const TORNADO_RESPAWN_DELAY_FRAMES = 300; // ~5 sec @ 60 fps between passes

    let tornadoState = null;

    function tornadoSpawnAgents() {
      // Funnel anchor lines — base near the bottom (touching ground),
      // top near the upper third where the funnel meets the storm cloud.
      tornadoState.baseY = GH * 0.85;
      tornadoState.topY = GH * 0.05;
      tornadoState.centerX = -30; // start just off the left edge
      tornadoState.centerY = 0; // vertical offset from baseline
      tornadoState.t = 0; // frame counter for meander sines
      tornadoState.respawnCountdown = 0; // 0 = active; >0 = paused between passes

      // v0.14.3 — per-tornado meander signature. Each pass gets fresh
      // frequencies, amplitudes, and phases for its three-sine sum on
      // each axis. Frequencies jitter ±30% around baselines (0.018,
      // 0.043, 0.097 for X; 0.022, 0.039, 0.071 for Y) — wide enough to
      // visibly differentiate passes, narrow enough that each one still
      // feels like a tornado. Phases are fully random (0 to 2π).
      // Amplitudes jitter ±25% so different passes have different
      // "agitation" levels.
      const jitter = (base, pct) => base * (1 - pct + _rand() * 2 * pct);
      tornadoState.sinesX = [
        {
          freq: jitter(0.018, 0.3),
          amp: jitter(1.5, 0.25),
          phase: _rand() * Math.PI * 2,
        },
        {
          freq: jitter(0.043, 0.3),
          amp: jitter(0.6, 0.25),
          phase: _rand() * Math.PI * 2,
        },
        {
          freq: jitter(0.097, 0.3),
          amp: jitter(0.25, 0.25),
          phase: _rand() * Math.PI * 2,
        },
      ];
      tornadoState.sinesY = [
        {
          freq: jitter(0.022, 0.3),
          amp: jitter(0.9, 0.25),
          phase: _rand() * Math.PI * 2,
        },
        {
          freq: jitter(0.039, 0.3),
          amp: jitter(0.4, 0.25),
          phase: _rand() * Math.PI * 2,
        },
        {
          freq: jitter(0.071, 0.3),
          amp: jitter(0.18, 0.25),
          phase: _rand() * Math.PI * 2,
        },
      ];

      const agents = [];
      for (let a = 0; a < TORNADO_NUM_AGENTS; a++) {
        agents.push({
          // Even phase distribution so the orbital ring is uniformly populated
          // around the cone surface. Small random jitter prevents perfect
          // mirror symmetry (which would read as artificial).
          phase: (a / TORNADO_NUM_AGENTS) * Math.PI * 2 + _rand() * 0.25,
          // Uniform heightFrac — each agent picks a random height along the
          // cone. With N=14 agents this gives reasonable coverage; the
          // cone surface area is larger at top so density visually fades
          // upward naturally.
          heightFrac: _rand(),
          // Tight cluster against the outer cone surface (0.85-1.0). The
          // user-spec phrase "bring the cursors closer together" → tight
          // radial band rather than scattered across the funnel interior.
          radiusFrac: 0.85 + _rand() * 0.15,
          // Independent rotation rates so the funnel doesn't look like a
          // rigid disk spinning — different agents at different heights
          // shear past each other.
          rotSpeed: 0.2 + _rand() * 0.1,
          // Pigment mix biased toward cerulean for the dark column body;
          // occasional rose adds brownish debris tint, occasional yellow
          // brings the sky color back into the funnel.
          pigment: _rand() < 0.65 ? 2 : _rand() < 0.5 ? 0 : 1,
        });
      }
      tornadoState.agents = agents;
    }

    function tornadoInit() {
      tornadoState = {};
      tornadoSpawnAgents();
    }

    function tornadoStep() {
      if (!tornadoState) tornadoInit();

      // v0.14.3 — inter-pass delay. After a tornado exits the right edge,
      // the countdown ticks down for ~5 seconds before the next pass spawns.
      // During the pause we do nothing — no paint, no agents. The previously
      // painted tornado sits on the canvas drying and getting absorbed.
      if (tornadoState.respawnCountdown > 0) {
        tornadoState.respawnCountdown--;
        if (tornadoState.respawnCountdown === 0) tornadoSpawnAgents();
        return;
      }

      // Meander velocity. Sum the three sines per axis using this tornado's
      // unique signature (regenerated on every spawn — see tornadoSpawnAgents).
      // The constant rightward drift (TORNADO_HORIZONTAL_SPEED) ensures the
      // funnel always eventually exits the right edge. Y has soft restoring
      // force toward centerY=0 so vertical excursions stay bounded.
      tornadoState.t++;
      const t = tornadoState.t;
      let vx = TORNADO_HORIZONTAL_SPEED;
      for (let s = 0; s < tornadoState.sinesX.length; s++) {
        const sw = tornadoState.sinesX[s];
        vx += Math.sin(t * sw.freq + sw.phase) * sw.amp;
      }
      let vy = 0;
      for (let s = 0; s < tornadoState.sinesY.length; s++) {
        const sw = tornadoState.sinesY[s];
        vy += Math.sin(t * sw.freq + sw.phase) * sw.amp;
      }
      vy -= tornadoState.centerY * 0.015;
      tornadoState.centerX += vx;
      tornadoState.centerY += vy;

      // Off-canvas right → schedule the next pass after the delay. We DON'T
      // spawn immediately; the countdown handler at the top of this function
      // will pick it up once it hits zero.
      if (tornadoState.centerX > GW + TORNADO_RESPAWN_OFFSCREEN) {
        tornadoState.respawnCountdown = TORNADO_RESPAWN_DELAY_FRAMES;
        return;
      }

      // Convert TORNADO_UNIT_PX (display pixels) to grid cells. pxToGrid is
      // the inverse of the canvas display scaling — at the standard 1920px-
      // wide viewport and GW=1152 this gives 1 px ≈ 0.6 grid cells, so
      // 20 px ≈ 12 grid cells per unit.
      const rect = canvas.getBoundingClientRect();
      const pxToGrid = GW / rect.width;
      const pxToGridRadius = pxToGrid * 0.5;
      const unitGrid = TORNADO_UNIT_PX * pxToGrid;
      // Cone width spec (in grid cells):
      //   • Top half-width    = N/2 units → cone diameter = N units at top
      //   • Bottom half-width = 0.5 units → cone diameter = 1 unit at base
      const halfWidthTop = (TORNADO_NUM_AGENTS / 2) * unitGrid;
      const halfWidthBot = 0.5 * unitGrid;

      const baseY = tornadoState.baseY + tornadoState.centerY;
      const topY = tornadoState.topY + tornadoState.centerY;
      const funnelHeight = baseY - topY;

      for (let i = 0; i < tornadoState.agents.length; i++) {
        const agent = tornadoState.agents[i];
        agent.phase += agent.rotSpeed;

        // Y position along the funnel (top→bottom interpolation).
        const y = topY + agent.heightFrac * funnelHeight;
        // widthFrac: 1.0 at top (heightFrac=0), 0.0 at bottom (heightFrac=1).
        // LINEAR taper from halfWidthBot at base to halfWidthTop at apex —
        // the cone's actual outline. (v0.14 used a quadratic falloff that
        // bulged the funnel; the new spec is strict triangular.)
        const widthFrac = 1 - agent.heightFrac;
        const maxRadius =
          halfWidthBot + (halfWidthTop - halfWidthBot) * widthFrac;
        const radius = maxRadius * agent.radiusFrac;
        // Elliptical orbit (Y squashed to 0.25× X) so the funnel reads as
        // a 3D column projected onto 2D — horizontal sweep dominates the
        // viewer's perspective on rotation around a vertical axis.
        const offsetX = Math.cos(agent.phase) * radius;
        const offsetY = Math.sin(agent.phase) * radius * 0.25;
        const px = tornadoState.centerX + offsetX;
        const py = y + offsetY;
        if (px < -20 || px > GW + 20) continue;
        // Brush diameter: each cursor stamps a roughly one-unit-wide mark
        // (1.0× unit at base, 1.2× near the top for slight visual variety
        // — debris reads heavier in the wider cloud-top region).
        const brushPx = TORNADO_UNIT_PX * (1.0 + 0.2 * widthFrac);
        const strength = 0.22 + _rand() * 0.1;
        paintAt(px, py, brushPx * pxToGridRadius, agent.pigment, strength);
      }
    }

    // ----- dispatcher -------------------------------------------------------
    function animationStep() {
      switch (animationMode) {
        case "ai":
          aiStep();
          break;
        case "rainy":
          rainStep();
          break;
        case "sunny":
          sunnyStep();
          break;
        case "windy":
          windyStep();
          break;
        case "thunderstorm":
          thunderstormStep();
          break;
        case "partlyCloudy":
          cloudsStep();
          break;
        case "snowing":
          snowingStep();
          break;
        case "snowingAdditive":
          snowingAdditiveStep();
          break;
        case "tornado":
          tornadoStep();
          break;
        // 'off' falls through to no-op
      }
    }

    function clearAllAnimationState() {
      aiState = null;
      rainDrops = [];
      sunnyStrokes = [];
      sunnySpawnTimer = 30;
      windyStreaks = [];
      windDirection = 1;
      stormDrops = [];
      stormLightningCooldown = 120;
      clouds = [];
      cloudSpawnTimer = 60;
      snowState = null;
      snowAddDrops = [];
      tornadoState = null;
    }

    // ----- UI: animation mode dropdown (stubbed in library mode) -----------
    // Original used a <select> dropdown to drive animationMode. In library
    // mode the parent calls inst.setAnimation() directly. Keep a null
    // placeholder so any subsequent code that probes the variable still
    // finds something.
    const animationSelect = null;

    // ============================================================
    // VISUALIZATIONS (v0.15) — indefinitely-running generative loops
    // ============================================================
    // Visualizations are a peer to the Animation dropdown but distinct in
    // purpose: while Animations model real-world atmospherics that have a
    // natural finite duration (a tornado passes, a storm cell drifts on),
    // Visualizations are self-contained showcase loops that run forever,
    // emphasizing what the simulation itself can produce — KM color mixing,
    // edge darkening, granulation, wet-on-wet bleed.
    //
    // Composition is intentional: visualizations stack with Background
    // washes, Animations, and manual brushwork. A Kaleidoscope painted
    // over a Tornado-sky Background while the user drops dots with the
    // Lift brush all coexists. Each visualization picks its own pigments
    // and brush sizes; mixing happens via the sim, not via overrides.

    let visualizationMode = "off";

    // --- Kaleidoscope (v0.15) ------------------------------------------------
    // A master cursor moves through a sequence of generative motion phases.
    // Six cursors paint simultaneously at 60° rotations around canvas center,
    // producing six-fold rotational symmetry — the classic kaleidoscope
    // optical effect. Phases cycle indefinitely, switching every few seconds
    // to deliver the mix the spec calls for: dots, sharp radial lines, and
    // organic curves.

    const KALEIDOSCOPE_N = 6; // # of cursors = order of rotational symmetry
    const KALEIDOSCOPE_PHASES = [
      { name: "arc-trace", frames: 480 }, // ~8 sec — slow organic curves at varying r
      { name: "dot-burst", frames: 300 }, // ~5 sec — sharp dots scattered in an annulus
      { name: "rose-petals", frames: 540 }, // ~9 sec — r = R·cos(k·θ) flower-petal curves
    ];

    let kaleidoscopeState = null;

    function kaleidoscopeInit() {
      kaleidoscopeState = {
        phaseIdx: 0,
        phaseFrame: 0,
        pigment: 0, // cycles 0→1→2→0… across phases
        centerX: GW * 0.5,
        centerY: GH * 0.5,
        // Per-phase fields — initialized by initKaleidoscopePhase below
        masterR: 0,
        masterTheta: 0,
      };
      initKaleidoscopePhase();
    }

    function initKaleidoscopePhase() {
      const s = kaleidoscopeState;
      const phase = KALEIDOSCOPE_PHASES[s.phaseIdx];
      s.phaseFrame = 0;
      // Advance pigment so successive phases never reuse the same color
      // (modulo 3 ensures full rose/yellow/cerulean rotation regardless of
      // how many phases the system has).
      s.pigment = (s.pigment + 1) % CH;

      switch (phase.name) {
        case "arc-trace":
          // Master rotates slowly while r drifts outward, then bounces.
          // Result: organic curve trails that fill the annulus over the
          // phase duration. The 6-fold symmetry turns each curve into a
          // flower-like ring.
          s.masterTheta = _rand() * Math.PI * 2;
          s.thetaVel = 0.014 + _rand() * 0.006;
          s.masterR = GH * (0.1 + _rand() * 0.15);
          s.rVel = 0.35 + _rand() * 0.35;
          break;
        case "dot-burst":
          // Discrete stamps at random positions within an annulus, painted
          // every TAP_EVERY frames. With 6-fold symmetry each "tap"
          // produces a hexagonal cluster of dots — sharp, scattered, no
          // connecting lines.
          s.tapEvery = 6;
          break;
        case "rose-petals":
          // Rose curve: r(θ) = R·cos(k·θ) traces a flower with 2k petals
          // when k is even, k petals when k odd. Combined with the 6-fold
          // symmetry from the rotated cursors, this creates intricate
          // nested-flower patterns. k is randomized per phase for variety.
          s.masterTheta = 0;
          s.thetaVel = 0.018 + _rand() * 0.008;
          s.petalK = 2 + Math.floor(_rand() * 4); // 2-5 petals
          s.petalR = GH * (0.28 + _rand() * 0.1);
          break;
      }
    }

    function kaleidoscopeStep() {
      if (!kaleidoscopeState) kaleidoscopeInit();
      const s = kaleidoscopeState;
      s.phaseFrame++;

      // Phase transition — wrap around the array indefinitely.
      if (s.phaseFrame >= KALEIDOSCOPE_PHASES[s.phaseIdx].frames) {
        s.phaseIdx = (s.phaseIdx + 1) % KALEIDOSCOPE_PHASES.length;
        initKaleidoscopePhase();
      }

      const phase = KALEIDOSCOPE_PHASES[s.phaseIdx];
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;

      // Each phase determines:
      //   • whether to paint this frame (some phases skip frames for spacing)
      //   • the master cursor's (r, θ) in grid coordinates
      //   • brush size and deposit strength
      let shouldPaint = true;
      let brushPx = 16,
        strength = 0.3;

      switch (phase.name) {
        case "arc-trace": {
          s.masterTheta += s.thetaVel;
          s.masterR += s.rVel;
          // Bounce r off bounds — keeps the pattern from drifting off-canvas
          // or collapsing to the center. The bounds give an annulus the
          // arcs trace through.
          if (s.masterR > GH * 0.42 || s.masterR < GH * 0.06) s.rVel *= -1;
          brushPx = 18;
          strength = 0.28;
          break;
        }
        case "dot-burst": {
          // Re-roll position every tapEvery frames; paint only on tap frames.
          if (s.phaseFrame % s.tapEvery === 0) {
            s.masterR = GH * (0.08 + _rand() * 0.32);
            s.masterTheta = _rand() * Math.PI * 2;
            brushPx = 12 + _rand() * 6;
            strength = 0.48;
          } else {
            shouldPaint = false;
          }
          break;
        }
        case "rose-petals": {
          s.masterTheta += s.thetaVel;
          // Rose curve magnitude — abs() to keep r positive (negative values
          // would point through the origin, but the rotational symmetry
          // already covers the opposite-direction positions).
          s.masterR = Math.abs(s.petalR * Math.cos(s.petalK * s.masterTheta));
          brushPx = 14;
          strength = 0.26;
          break;
        }
      }

      if (!shouldPaint) return;

      // Place 6 cursors at evenly-spaced rotations around centerX/centerY.
      // All share the same (r, brushPx, strength, pigment); only θ differs.
      // This is the entire rotational-symmetry implementation: rotate the
      // master's polar angle by i × (2π/N) and paint at the resulting (x, y).
      const TAU = Math.PI * 2;
      for (let i = 0; i < KALEIDOSCOPE_N; i++) {
        const angle = s.masterTheta + (i / KALEIDOSCOPE_N) * TAU;
        const x = s.centerX + Math.cos(angle) * s.masterR;
        const y = s.centerY + Math.sin(angle) * s.masterR;
        paintAt(x, y, brushPx * pxToGridRadius, s.pigment, strength);
      }
    }

    // --- Lissajous (v0.16) ---------------------------------------------------
    // A single master point traces  x(t) = sin(a·t + φx)·Rx,  y(t) = sin(b·t)·Ry
    // where (a, b, φx, Rx, Ry) all morph slowly via low-frequency carrier sines.
    // When the ratio a/b is rational, the figure is closed; irrational and it
    // fills the rectangle densely. Slowly drifting (a, b) means the figure
    // continuously morphs through different Lissajous topologies — nodes,
    // figure-eights, ellipses, complex weaves — building dense overlapping
    // curves on the canvas. Pigment cycles every ~600 frames so successive
    // figure-eras paint in different colors and KM-mix at their crossings.

    let lissajousState = null;

    function lissajousStep() {
      if (!lissajousState) {
        lissajousState = { t: 0, pigment: 0, pigCycleAt: 0 };
      }
      const s = lissajousState;
      s.t++;

      // Carrier sines for slowly morphing (a, b). The ranges hold a and b
      // in [1.2, 5.5] — too small a ratio (a/b near 1) collapses the figure
      // to an ellipse; too large makes it scribble unrecognizably. Center
      // values 3.5 and 2.6 are non-commensurate, so the morph never returns
      // to the same configuration.
      const a = 3.5 + Math.sin(s.t * 0.0004) * 2.0;
      const b = 2.6 + Math.sin(s.t * 0.00057 + 1.3) * 1.8;
      const phi = Math.PI * 0.5 + Math.sin(s.t * 0.0011) * 1.2;

      // Position. Slightly larger horizontal radius matches typical
      // landscape-orientation canvas aspect.
      const cx = GW * 0.5;
      const cy = GH * 0.5;
      const Rx = GW * 0.4;
      const Ry = GH * 0.42;
      const x = cx + Math.sin((s.t * 0.026 * a) / 3.5 + phi) * Rx;
      const y = cy + Math.sin((s.t * 0.026 * b) / 2.6) * Ry;

      // Pigment rotation. Switch to next pigment every 600 frames (~10s)
      // so each figure-era leaves a distinct color trace.
      if (s.t - s.pigCycleAt >= 600) {
        s.pigment = (s.pigment + 1) % CH;
        s.pigCycleAt = s.t;
      }

      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      paintAt(x, y, 11 * pxToGridRadius, s.pigment, 0.26);
    }

    // --- Flow field (v0.16) --------------------------------------------------
    // A bank of particles wanders through a vector field where each cell's
    // angle is determined by the existing paperH noise array + a slow time
    // shift. paperH is already a smooth noise field across the canvas
    // (used for granulation), so re-using it gives spatially-coherent flow
    // without needing a Perlin/simplex import.
    //
    // Particles spawn at random positions, follow the field for their
    // lifespan (150-350 frames), paint a small dab at each step, and die
    // off-canvas or on age-out. The pool refills continuously so the canvas
    // stays alive. Visually: wind-blown / topographic line patterns that
    // trace contour lines of the underlying noise field.

    const FLOW_FIELD_PARTICLES = 22;
    let flowFieldState = null;

    function flowFieldStep() {
      if (!flowFieldState) flowFieldState = { particles: [], t: 0 };
      const s = flowFieldState;
      s.t++;

      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;

      // Update existing particles
      for (let i = s.particles.length - 1; i >= 0; i--) {
        const p = s.particles[i];
        p.age++;
        if (p.age > p.maxAge || p.x < 0 || p.x >= GW || p.y < 0 || p.y >= GH) {
          s.particles.splice(i, 1);
          continue;
        }
        // Sample the paperH noise field at the particle's cell to get an
        // angle. paperH values are roughly [0, 1] so multiplying by 4π
        // gives the angle space two full turns of variation, which makes
        // the flow lines curve more interestingly than just one turn.
        // Time shift slowly rotates the whole field so the patterns
        // morph as the wash continues.
        const idx = Math.floor(p.y) * GW + Math.floor(p.x);
        const noise = paperH[idx] || 0.5;
        const angle = noise * Math.PI * 4 + s.t * 0.0006;
        p.x += Math.cos(angle) * 2.0;
        p.y += Math.sin(angle) * 2.0;
        paintAt(p.x, p.y, 7 * pxToGridRadius, p.pigment, 0.2);
      }

      // Refill the pool so the canvas stays animated indefinitely
      while (s.particles.length < FLOW_FIELD_PARTICLES) {
        s.particles.push({
          x: _rand() * GW,
          y: _rand() * GH,
          age: 0,
          maxAge: 150 + _rand() * 200,
          pigment: Math.floor(_rand() * CH),
        });
      }
    }

    // --- Pulse (v0.16) -------------------------------------------------------
    // Concentric expanding rings spawn at random epicenters, each painting
    // a circle of dabs at its growing radius. When a ring reaches max size,
    // it dies. Multiple rings co-exist; their painted regions overlap and
    // interfere via the watercolor sim, turning into organic blobs.
    //
    // Each pulse picks a random pigment so a session shows all three colors
    // crossing — KM-mixing where they overlap. Spawn rate jitters so pulses
    // don't pop on a fixed metronome.

    let pulseState = null;

    function pulseStep() {
      if (!pulseState) {
        pulseState = { pulses: [], t: 0, lastSpawn: -100, nextSpawnGap: 60 };
      }
      const s = pulseState;
      s.t++;

      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;

      // Spawn new pulse on a jittered cadence (60-120 frames apart)
      if (s.t - s.lastSpawn >= s.nextSpawnGap) {
        s.pulses.push({
          x: GW * (0.15 + _rand() * 0.7),
          y: GH * (0.15 + _rand() * 0.7),
          r: 0,
          maxR: GH * (0.18 + _rand() * 0.28),
          pigment: Math.floor(_rand() * CH),
        });
        s.lastSpawn = s.t;
        s.nextSpawnGap = 60 + Math.floor(_rand() * 60);
      }

      // Advance each pulse and paint its ring at the current radius
      const N_POINTS = 32; // sample density along the ring perimeter
      for (let i = s.pulses.length - 1; i >= 0; i--) {
        const p = s.pulses[i];
        p.r += 1.6;
        if (p.r > p.maxR) {
          s.pulses.splice(i, 1);
          continue;
        }
        // Strength tapers as the ring grows — distant rings deposit less
        // pigment, giving the visual sense of a fading wave-front rather
        // than a constant-thickness expanding paint band.
        const tapered = 1 - p.r / p.maxR;
        const strength = 0.18 + 0.2 * tapered;
        for (let j = 0; j < N_POINTS; j++) {
          const angle = (j / N_POINTS) * Math.PI * 2;
          const x = p.x + Math.cos(angle) * p.r;
          const y = p.y + Math.sin(angle) * p.r;
          if (x < 0 || x >= GW || y < 0 || y >= GH) continue;
          paintAt(x, y, 7 * pxToGridRadius, p.pigment, strength);
        }
      }
    }

    // ----- dispatcher -------------------------------------------------------
    function visualizationStep() {
      switch (visualizationMode) {
        case "kaleidoscope":
          kaleidoscopeStep();
          break;
        case "lissajous":
          lissajousStep();
          break;
        case "flowField":
          flowFieldStep();
          break;
        case "pulse":
          pulseStep();
          break;
        // 'off' falls through to no-op
      }
    }

    function clearAllVisualizationState() {
      kaleidoscopeState = null;
      lissajousState = null;
      flowFieldState = null;
      pulseState = null;
    }

    // ----- UI: visualization mode dropdown (stubbed in library mode) ------
    const visualizationSelect = null;

    // ============================================================
    // TIME OF DAY — sky wash layer (v0.12.2)
    // ============================================================
    // Each time preset is a one-shot pigment wash painted across the
    // canvas using actual pigments, layered on top of whatever was there.
    // The wash mixes with subsequent painting via KM compositing — like
    // applying a real watercolor sky wash before painting a foreground.
    //
    // Preset structure (v0.12.2): each preset is a list of independent
    // pigment "layers". Each layer has a single pigment and a y→strength
    // curve. A dab at fractional position yFrac evaluates EVERY layer's
    // curve at yFrac and emits a paintAt for each non-zero contribution,
    // all at the same (x, y) and brush size. This lets pigments stack
    // on top of each other (e.g. cerulean + rose at the top of night for
    // a deeper purple-blue) while still supporting vertical gradients
    // (sunset's cerulean→rose→yellow falls out of three curves with
    // non-overlapping non-zero regions in the middle, overlapping at the
    // transition zones).
    //
    // The wash spreads dabs over ~0.75 sec so the user watches it apply,
    // and so the bleed sim has frame-spacing to smooth between dabs
    // instead of all dabs landing simultaneously. Many overlapping
    // low-strength dabs accumulate into a soft continuous tone — natural
    // wet-on-wet behavior since the canvas starts at wet=0.62.

    const TIME_WASH_FRAMES = 45; // ~0.75 sec at 60 fps
    const TIME_WASH_DABS_PER_FRAME = 8; // total ≈ 360 dab positions per wash
    // v0.14.3 — per-preset dab-count override. Some washes need denser
    // coverage to fill in the random-dab gaps where the cream paper would
    // otherwise show through. Night uses 2× the default for ~720 total dabs
    // across the canvas, which (combined with its denser curves) brings
    // coverage close to "no white space" without further structural change.
    const TIME_WASH_DABS_OVERRIDE = {
      night: 16,
    };

    // Each preset is an array of layers. Each layer is { pig, curve }
    // where curve is an array of [yFrac, strength] control points. The
    // curve is piecewise-linear; values of yFrac outside the curve's
    // range return 0 strength (so the layer doesn't contribute outside
    // its declared region).
    const TIME_WASHES = {
      day: [
        // Light uniform cerulean — gentle sky tint.
        {
          pig: 2,
          curve: [
            [0.0, 0.08],
            [1.0, 0.08],
          ],
        },
      ],
      night: [
        // v0.14.3 — denser night. Cerulean base bumped from 0.42→0.62 (top)
        // and 0.32→0.50 (bottom); rose zenith from 0.26→0.40. Combined with
        // the per-preset dab-count override below (16 dabs/frame instead of
        // the default 8), the cumulative coverage pushes nearly every cell
        // past the alpha-full-at threshold so the cream paper barely shows.
        // The two pigments still KM-mix into deep blue-purple — same hue,
        // just more saturated. Rose stays confined to the upper 67% so the
        // lower horizon reads as a cooler pure blue.
        {
          pig: 2,
          curve: [
            [0.0, 0.62],
            [1.0, 0.5],
          ],
        }, // cerulean denser
        {
          pig: 0,
          curve: [
            [0.0, 0.4],
            [0.67, 0.0],
          ],
        }, // rose, top 67% only
      ],
      sunset: [
        // Three-layer gradient: dusk-blue zenith → rose mid → yellow
        // horizon. Each layer's non-zero region overlaps its neighbor
        // at the transition zone so the bleed sim cross-fades cleanly.
        {
          pig: 2,
          curve: [
            [0.0, 0.13],
            [0.45, 0.0],
          ],
        }, // cerulean fading out
        {
          pig: 0,
          curve: [
            [0.0, 0.0],
            [0.45, 0.16],
            [1.0, 0.0],
          ],
        }, // rose peaks at 0.45
        {
          pig: 1,
          curve: [
            [0.45, 0.0],
            [1.0, 0.2],
          ],
        }, // yellow rising to horizon
      ],
      dawn: [
        // Softer cousin of sunset — same shape, lower strengths, peak
        // pushed slightly toward the top (sky still cool, not yet warm).
        {
          pig: 2,
          curve: [
            [0.0, 0.09],
            [0.55, 0.0],
          ],
        },
        {
          pig: 0,
          curve: [
            [0.0, 0.0],
            [0.55, 0.11],
            [1.0, 0.0],
          ],
        },
        {
          pig: 1,
          curve: [
            [0.55, 0.0],
            [1.0, 0.11],
          ],
        },
      ],
      tornado: [
        // The classic "tornado sky" — sickly green-yellow through the
        // middle and lower canvas (cerulean + yellow KM-mixing into a
        // pale poison-green), with rose tapering in at the top for the
        // storm-cloud weight overhead. Extracted from the v0.14 tornado
        // animation preset so it can be combined freely: pair with the
        // Tornado animation for the full picture, or with Thunderstorm /
        // Snowing for a stylized stormy palette.
        {
          pig: 2,
          curve: [
            [0.0, 0.18],
            [1.0, 0.14],
          ],
        }, // cerulean steady
        {
          pig: 1,
          curve: [
            [0.0, 0.1],
            [1.0, 0.2],
          ],
        }, // yellow rising toward horizon
        {
          pig: 0,
          curve: [
            [0.0, 0.1],
            [0.4, 0.0],
          ],
        }, // rose top-only (storm clouds)
      ],
    };

    let timeWash = null; // { preset, frame }

    function startTimeWash(presetName) {
      // Cancel any in-flight wash and start a new one. Switching presets
      // (via Day → Night, etc.) interrupts mid-application — the partially-
      // applied first wash stays on the canvas, and the new wash layers
      // on top of it from a fresh start.
      const spec = TIME_WASHES[presetName];
      if (!spec) {
        timeWash = null;
        return;
      }
      timeWash = { preset: presetName, frame: 0 };
    }

    // Piecewise-linear interpolation along a single layer's curve. yFrac
    // outside the curve's declared range returns 0 — the layer is absent
    // from that region of the canvas.
    function evalCurve(curve, yFrac) {
      if (yFrac < curve[0][0] || yFrac > curve[curve.length - 1][0]) return 0;
      for (let i = 0; i < curve.length - 1; i++) {
        const y0 = curve[i][0],
          s0 = curve[i][1];
        const y1 = curve[i + 1][0],
          s1 = curve[i + 1][1];
        if (yFrac >= y0 && yFrac <= y1) {
          const t = (yFrac - y0) / (y1 - y0);
          return s0 + (s1 - s0) * t;
        }
      }
      return 0;
    }

    // Called every frame from the main loop. Returns true if the wash
    // painted this frame (informational — paintAt already wakes the sim).
    function timeWashStep() {
      if (!timeWash) return false;
      const layers = TIME_WASHES[timeWash.preset];
      const dabsPerFrame =
        TIME_WASH_DABS_OVERRIDE[timeWash.preset] || TIME_WASH_DABS_PER_FRAME;
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      for (let i = 0; i < dabsPerFrame; i++) {
        const x = _rand() * GW;
        const y = _rand() * GH;
        const yFrac = y / GH;
        const brushPx = 70 + _rand() * 80;
        const gridRadius = brushPx * pxToGridRadius;
        // Evaluate every layer's curve at this y. Each non-zero result
        // produces a paintAt at the same (x, y) — pigments stack into the
        // same cells, KM compositing handles the visual mix.
        for (let L = 0; L < layers.length; L++) {
          const layer = layers[L];
          const str = evalCurve(layer.curve, yFrac);
          if (str > 0.001) paintAt(x, y, gridRadius, layer.pig % CH, str);
        }
      }
      timeWash.frame++;
      if (timeWash.frame >= TIME_WASH_FRAMES) {
        timeWash = null;
        // v0.15 — if Auto-dry background is on, settle the wash immediately.
        // dryPaper() converts all suspended pigment to deposited, zeroes
        // wet/pressure/velocity, and empties the active rect — the sim
        // becomes idle until the next paint event. Particularly valuable
        // before a Visualization starts: a dense Night wash + Kaleidoscope
        // would otherwise mean the whole canvas stays wet and every sim
        // step has to update GH×GW cells. Drying first reclaims those
        // cycles for the visualization.
        if (autoDryBackgroundOn) dryPaper();
      }
      return true;
    }

    // v2 — auto-dry-background flag, originally driven by a UI toggle.
    // Defaults off. Library callers flip it via inst.autoDryBackground(true).
    let autoDryBackgroundOn = false;

    // v2 — transparent-canvas flag. Originally driven by a UI toggle that
    // also changes body styles; in library mode we just hold the value so
    // the API getter/setter has somewhere to put it. The actual rendering
    // blend behavior is governed by ALPHA_FULL_AT in render() — a cell
    // with no pigment renders as transparent regardless of this flag.
    // In v2 this is mostly a placeholder; full transparent-background
    // support is deferred.
    let transparentBg = options.transparent !== undefined ? !!options.transparent : false;
    // v2.3 — transparent and opaque modes are mutually exclusive; the
    // stricter promise wins so the { alpha: false } context stays honest.
    if (opaqueCanvas && transparentBg) {
      console.warn(
        "create: { transparent: true } ignored — this instance was created with { opaque: true }.",
      );
      transparentBg = false;
    }

    // ----- UI: time-of-day select (stubbed in library mode) -----
    const timeOfDaySelect = null;

    // ============================================================
    // IDLE SKIP — sim/render skipping when canvas is settled
    // ============================================================
    // Most of a typical session, nothing is happening: the canvas is dry,
    // no pigment is moving, no input is arriving. Running simStep + render
    // every frame in that state burns CPU for no visible change. This
    // state machine detects when the sim has truly settled and skips the
    // hot path until something changes.
    //
    // Wake conditions (anything that mutates state must call markCanvasActive):
    //   • paintAt   — user or AI applies paint
    //   • rewet     — global re-wet button
    //   • resetSim  — Reset button
    //
    // Sleep conditions (all checked together once framesSincePaint > grace):
    //   • Average wet per cell below a small threshold
    //   • Average suspended pigment per cell below a small threshold
    // Deposited pigment (d[]) is dry and won't change without water input,
    // so we don't need it in the idle check.
    //
    // The totals lastTotalWet / lastTotalSuspended are maintained by
    // updateBars (which runs every frame), so the idle check itself is O(1).
    // State (framesSincePaint, simIsIdle, totals) is declared up near the
    // state arrays so paintAt / resetSim / rewet can call markCanvasActive
    // during init without TDZ errors.

    const PAINT_GRACE_FRAMES = 60; // 1 sec of forced sim after every paint
    const IDLE_CHECK_INTERVAL = 30;
    const IDLE_WET_PER_CELL = 0.025; // matches evaporate's dry-out threshold
    const IDLE_SUSPENDED_PER_CELL = 0.0005;
    // v1.3 — runUntilDry keeps stepping while ANY cell is wetter than this
    // (a hair above evaporate's dry-out floor). It scans the wet[] field
    // directly: the idle check's lastTotalWet accumulator isn't maintained in
    // this build, so runUntilDry can't rely on it. The scan runs only on
    // idle-check frames (every IDLE_CHECK_INTERVAL) and breaks on the first
    // wet cell, so it's cheap.
    const DRY_MAX_WET = 0.03;
    // v0.10 — bars run at ~10 Hz instead of 60 Hz. The O(N) fused sum was a
    // noticeable chunk of per-frame cost at SCALE 1.75 (1.5 M cells), and
    // human perception of bar fill changes saturates well below 60 Hz; the
    // CSS transition on .dryness-fill / .pigment-indicator-fill smooths the
    // gaps. The idle check (shouldRunSim) reads lastTotalWet/Suspended which
    // are still refreshed every tick — 10 Hz is more than fast enough for
    // idle detection (the check itself only runs every 30 frames anyway).
    const BARS_TICK_INTERVAL = 6;

    function shouldRunSim() {
      // v3 — keepSimulating bypasses all idle gating. Wakes any idled
      // state too so the next frame actually executes the sim step.
      if (_keepSimulating) {
        simIsIdle = false;
        return true;
      }
      // Always run during the grace period after any paint event — gives
      // the simulation time to bleed, dry, edge-darken before we consider
      // shutting it off.
      if (framesSincePaint < PAINT_GRACE_FRAMES) return true;
      if (simIsIdle) return false;
      // Past the grace period and not currently idle: check periodically
      // whether the canvas has settled.
      if (framesSinceIdleCheck < IDLE_CHECK_INTERVAL) return true;
      framesSinceIdleCheck = 0;
      // v1.4 — maintain the totals here. They were declared but never
      // updated, so the idle gate fired on a fixed timer after any paint
      // regardless of wetness — the reason washes froze mid-dry. O(N) only
      // on idle-check frames (every IDLE_CHECK_INTERVAL).
      {
        let _tw = 0, _ts = 0;
        for (let _i = 0; _i < N; _i++) {
          _tw += wet[_i];
          for (let k = 0; k < CH; k++) _ts += g[k][_i];
        }
        lastTotalWet = _tw;
        lastTotalSuspended = _ts;
      }
      const avgWet = lastTotalWet / N;
      const avgSusp = lastTotalSuspended / N;
      // v1.3 — runUntilDry: keep stepping while any cell is still wet,
      // measured straight from wet[] (lastTotalWet is unmaintained here).
      // Auto-idles once the whole field is below the dry-out floor.
      if (_runUntilDry) {
        let stillWet = false;
        for (let i = 0; i < N; i++) { if (wet[i] >= DRY_MAX_WET) { stillWet = true; break; } }
        if (stillWet) { simIsIdle = false; return true; }
        simIsIdle = true;
        return false;
      }
      if (avgWet < IDLE_WET_PER_CELL && avgSusp < IDLE_SUSPENDED_PER_CELL) {
        simIsIdle = true;
        return false;
      }
      return true;
    }

    // ============================================================
    // PIGMENT FADE — gradual lifting of deposited pigment over time
    // ============================================================
    // v0.50 — Critically-damped spring decay toward zero (replaces
    // pure exponential).
    //
    // What changed and why:
    //   The previous implementation was pure multiplicative decay:
    //     d[k][i] *= fadeFactor    (fadeFactor = 0.5^(dt/halflife))
    //   Mathematically clean, but visually it asymptotes — the paint
    //   *never* really lets go, just gets fainter forever. A hard floor
    //   at FADE_SKIP_BELOW snapped the last sliver to 0, giving a small
    //   visible jump as the very last bit popped off.
    //
    //   The spring is a critically-damped 2nd-order system pulling each
    //   cell toward x=0 from its current pigment value. The impulse
    //   response for a cell starting at rest (v=0, x=x₀) is:
    //     x(t) = x₀ · (1 + ω·t) · e^(-ω·t)
    //   which is monotonically decreasing, smoothly approaches 0, and
    //   *reaches* 0 in finite practical time. Compared to exponential
    //   with the same half-life: same midpoint behavior, but the spring
    //   accelerates through the second half and lands cleanly instead
    //   of asymptoting. Visually: paint lingers, then decisively fades
    //   to clean paper.
    //
    //   Half-life semantics preserved. fadeHalfLifeMs still means "time
    //   for a freshly-deposited cell to drop to 50% of its value." The
    //   slider keeps working identically.
    //
    // Implementation:
    //   - Per-cell velocity arrays dVel[0..2] (lazy-allocated on first
    //     fade enable, ~6.5 MB on default grid)
    //   - Closed-form one-step integration via precomputed coefficients
    //     (exp() called once at slider-change, not per cell)
    //   - Velocity is reset to 0 in the evaporation pass whenever
    //     suspended pigment settles into d[] — fresh paint always
    //     starts the spring from rest
    //   - When x falls below FADE_SKIP_BELOW, snap x and v to 0
    //
    // Suspended pigment (g[]) is intentionally NOT faded — wet strokes
    // stay vibrant until they settle into d[], then begin contributing
    // to the spring decay.
    const FADE_TICK_INTERVAL = 6; // 10 Hz at 60 fps; trade CPU for smoothness
    const FADE_DEFAULT_MS = 4000; // 4 s default half-life
    const FADE_MIN_MS = 500; // slider min
    const FADE_MAX_MS = 30000; // slider max
    // Don't run fade when there's essentially nothing left to fade —
    // avoids waking render() forever to multiply already-zero values.
    const FADE_SKIP_BELOW = 0.001; // avg pigment per cell

    // Critical-damping half-life constant: for x(t) = (1+ωt)·e^(-ωt),
    // solving x(t)=0.5 gives ω·t ≈ 1.6783. So ω = 1.6783 / T_half.
    const FADE_SPRING_HALFLIFE_K = 1.6783;

    let fadeEnabled = false; // toggled by "Fade painting" button
    // v0.19 — when true (default), fade ticks trigger a full-canvas re-render
    // so cells outside the active rect stay in sync with their faded d[]
    // values. Without this, a rectangular outline appears around freshly-
    // painted strokes after a fade tick (the active rect's boundary becomes
    // visible because cells just inside the rect render at their current
    // faded value while cells just outside still show pre-fade pixels).
    // Exposed on the API as Watercolor.fadeFullRender(bool).
    let fadeFullRender = true;
    let fadeHalfLifeMs = FADE_DEFAULT_MS;

    // Spring coefficients — recomputed by setFadeHalfLifeMs whenever the
    // slider moves. All three are functions of half-life and the tick dt;
    // computing them once and reusing across all N cells per tick is what
    // makes the integration cheap.
    let _fadeSpringDt = FADE_TICK_INTERVAL / 60; // seconds per tick
    let _fadeSpringOmega = FADE_SPRING_HALFLIFE_K / (FADE_DEFAULT_MS / 1000);
    let _fadeSpringOmegaDt = _fadeSpringOmega * _fadeSpringDt;
    let _fadeSpringExpOmDt = Math.exp(-_fadeSpringOmegaDt);
    let _fadeSpringOneMinOD = 1 - _fadeSpringOmegaDt;

    // Legacy exponential fadeFactor — kept around because a few perf
    // utilities and the docs reference it. The spring is the actual
    // behavior; this is just for backward compat / inspection.
    let fadeFactor = Math.pow(0.5, _fadeSpringDt / (fadeHalfLifeMs / 1000));

    let framesSinceFade = 0;

    // Per-cell velocity arrays for the spring integrator. Lazy-allocated
    // on first enable to keep the 6.5 MB cost off the table for sessions
    // that never use fade. Once allocated, kept around — re-enabling fade
    // after a disable just zeroes them so the spring starts at rest.
    let dVel = null;
    function ensureFadeVelocityArrays() {
      if (dVel !== null) return;
      dVel = _allocPlanes();
    }
    function resetFadeVelocityArrays() {
      if (dVel === null) return;
      for (let k = 0; k < CH; k++) dVel[k].fill(0);
    }

    function setFadeHalfLifeMs(ms) {
      // Clamp defensively in case the slider sends something out of range
      if (ms < FADE_MIN_MS) ms = FADE_MIN_MS;
      else if (ms > FADE_MAX_MS) ms = FADE_MAX_MS;
      fadeHalfLifeMs = ms;
      const halfLifeSec = ms / 1000;
      _fadeSpringOmega = FADE_SPRING_HALFLIFE_K / halfLifeSec;
      _fadeSpringOmegaDt = _fadeSpringOmega * _fadeSpringDt;
      _fadeSpringExpOmDt = Math.exp(-_fadeSpringOmegaDt);
      _fadeSpringOneMinOD = 1 - _fadeSpringOmegaDt;
      // Keep legacy fadeFactor updated for any consumer that reads it.
      fadeFactor = Math.pow(0.5, _fadeSpringDt / halfLifeSec);
    }

    // v2.6.2 — what the last fade pass did, recorded while the pass is
    // already touching every cell. The loop reads the box + changed flag
    // to redraw exactly the cells that faded (and to skip the redraw
    // entirely when nothing did), and fadeStats() hands hosts a free
    // deposits-coverage reading — a dissolve loop (the landing hero's
    // grow→dissolve→regrow) polls it instead of paying coverage()'s
    // full-grid scan. above = post-pass cells whose deposit (+ glaze
    // band) sum exceeds coverage()'s default 0.04 threshold; -1 means no
    // pass has run since fade was enabled.
    let _fadeChanged = false;
    let _fadeDirtyMinX = 0, _fadeDirtyMaxX = -1, _fadeDirtyMinY = 0, _fadeDirtyMaxY = -1;
    let _fadeStatAbove = -1;

    function fadeStep() {
      // Spring integration constants (precomputed in setFadeHalfLifeMs)
      const omega = _fadeSpringOmega;
      const dt = _fadeSpringDt;
      const expOmDt = _fadeSpringExpOmDt;
      const omegaDt = _fadeSpringOmegaDt;
      const oneMinOD = _fadeSpringOneMinOD;
      const floor = FADE_SKIP_BELOW;

      // v2.6.2 — iterate the sim core's active-channel list, like render()
      // and the sim-core hot loops (CHANNEL ACTIVITY block). An inactive
      // channel's d plane is all zeros and its dVel is at rest (nonzero
      // dVel keeps a channel listed — see recomputeChannelActivity), so
      // stepChannel there is the x<=0/v==0 early-out for every cell:
      // skipping is bit-identical, and the dissolve pass stops paying for
      // palette slots that carry no paint.
      const _act = _simCore.channelActivity();
      const _aIdx = _act.idx, _aN = _act.count;

      // v2.6.2 — one cell-major pass over everything fade touches: the
      // deposit spring AND (in glaze) the band exponential. Each entry's
      // update is independent (no neighbour reads), so folding the old
      // plane-major band loops into the cell loop leaves every value
      // bit-identical while the pass gathers its bookkeeping in one walk.
      const glz = _layering === "glaze" && fBase !== null;
      const ff = fadeFactor;
      // Stats threshold — coverage()'s default (0.04), same scaling.
      const statTh = 0.04 * CH * MAX_PIGMENT;
      let above = 0;
      let minX = GW, maxX = -1, minY = GH, maxY = -1;

      // Closed-form one-step integration of the critically-damped spring
      // ODE ẍ + 2ω·ẋ + ω²·x = 0 from current state (x, v):
      //   B  = v + ω·x
      //   x' = (x + B·dt) · e^(-ω·dt)
      //   v' = (B·(1 - ω·dt) - ω·x) · e^(-ω·dt)
      // Exact (no integrator drift), stable for any dt.
      // Returns the post-step deposit, or -1 when the cell was already at
      // rest (nothing written).
      function stepChannel(d_, v_, i) {
        const x = d_[i];
        if (x <= 0) {
          // Spring at rest at origin — nothing to do, and v should already
          // be 0 (paintAt resets it; floor clamp resets it; no other source
          // of velocity). Belt-and-suspenders zero it anyway.
          if (v_[i] !== 0) v_[i] = 0;
          return -1;
        }
        const v = v_[i];
        const B = v + omega * x;
        let newX = (x + B * dt) * expOmDt;
        let newV = (B * oneMinOD - omega * x) * expOmDt;
        // Clamp to floor: when the spring approaches the origin, snap to
        // exactly 0 so the cell stops contributing to compute and renders
        // as clean paper. The threshold matches the legacy hard-cut so
        // total fade completion time is comparable.
        if (newX < floor) {
          newX = 0;
          newV = 0;
        }
        d_[i] = newX;
        v_[i] = newV;
        return newX;
      }

      for (let y = 0; y < GH; y++) {
        const yo = y * GW;
        const rowMaybeMasked =
          maskActive && y >= maskRectMinY && y <= maskRectMaxY;
        for (let x = 0; x < GW; x++) {
          const i = yo + x;
          let sum = 0;
          if (
            rowMaybeMasked &&
            x >= maskRectMinX &&
            x <= maskRectMaxX &&
            mask[i] > MASK_THRESHOLD
          ) {
            // Masked cells freeze pigment in place — fade can't reach
            // them, but their mass still counts toward the stat (coverage
            // counts frozen paint too).
            for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) {
              sum += d[k][i];
              if (glz) sum += fBase[k][i] + fTop[k][i];
            }
            if (sum > statTh) above++;
            continue;
          }
          let wrote = false;
          for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) {
            const r = stepChannel(d[k], dVel[k], i);
            if (r >= 0) {
              wrote = true;
              sum += r;
            }
            if (glz) {
              // v2.4 — glaze: dried paint lives in the bands, so fade
              // them too. A plain exponential at the same half-life (the
              // legacy fadeFactor) — the spring would need six more
              // velocity arrays for a curve shape nobody can tell apart
              // on settled paint.
              const b0 = fBase[k][i];
              if (b0 > 0) {
                const nb = b0 * ff;
                const w = nb < floor ? 0 : nb;
                fBase[k][i] = w;
                wrote = true;
                sum += w;
              }
              const t0 = fTop[k][i];
              if (t0 > 0) {
                const nt = t0 * ff;
                const w = nt < floor ? 0 : nt;
                fTop[k][i] = w;
                wrote = true;
                sum += w;
              }
            }
          }
          if (wrote) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
          if (sum > statTh) above++;
        }
      }
      _fadeChanged = maxX >= minX;
      _fadeDirtyMinX = minX; _fadeDirtyMaxX = maxX;
      _fadeDirtyMinY = minY; _fadeDirtyMaxY = maxY;
      _fadeStatAbove = above;
    }

    // ============================================================

    // ============================================================
    // WEBGL RENDER PATH (v2 lib addition — extracted from v0.20)
    // ============================================================
    // continues to work. The toggle's UI also disables itself.
    //
    // Toggle: useGPU. When true, the main loop's render() call routes to
    // gpuRender(). When false, the CPU render() runs as before.

    let glCanvas = null; // hidden <canvas> hosting the WebGL2 context
    let gl = null; // WebGL2 context, null if init failed
    let gpuProgram = null; // compiled+linked shader program
    let gpuUniforms = null; // uniform locations cache
    // v2.6.2 — one RGBA32F texture per plane group (channel k at group
    // k>>2, component k&3), each cell (g+d) for that channel. Wet moved
    // into uExtra.b when the mask left deposit.a.
    let gpuPaintTexs = null; // array[P]
    let gpuExtraTex = null; // RGBA32F: r=paperH, g=mask, b=wet, a=0
    let gpuProgramCH = 0; // channel count the render program was built for
    let _gpuRebuildRenderProgram = null; // set by initWebGL; rebuilds on CH change
    let gpuVAO = null; // fullscreen quad
    let gpuAvailable = false; // result of init; latched
    let gpuInitTried = false; // gate init to first attempt
    let useGPU = false; // user toggle; UI-bound

    // ============================================================
    // GPU SIM PATH — fullscreen-fragment GPGPU simulation backend.
    // When active, simStep() is replaced by gpuSimHandle.step().
    // The handle is provided externally via api.gpuSim(handle).
    // ============================================================
    let gpuSimHandle = null; // GPU sim orchestration handle (or null)
    let _autoGpuHandle = false; // v2.6.2 — handle created by gpu:true (recreatable)
    let useGpuSim = false; // user toggle; gates sim routing

    // ────────────────────────────────────────────────────────────────────
    // v0.98 forward-port — Textured brush modes.
    // ────────────────────────────────────────────────────────────────────
    // v0.98 — TEXTURED BRUSH MODES (multiple variants)
    // ============================================================
    // First-class brush textures that produce different watercolor-
    // technique looks by modulating paint deposit per-cell rather
    // than at render time. Mode is per-instance and applies to BOTH
    // pointer-driven and programmatic painting on the K-M pigments.
    //
    // Available modes:
    //   'wet'      — default; smooth deposit, no texturing
    //   'crayon'   — wax-resist look: paper-tooth peaks reject pigment,
    //                soft-edged speckle, slight directional bias from
    //                paper height gradient. (Originally shipped as 'dry'
    //                in earlier v0.98 builds. The old name is kept as
    //                an alias.)
    //   'dryBrush' — true dry-brush bristle technique: strong directional
    //                streaks aligned with stroke motion, narrower threshold
    //                band (more binary in/out), higher anisotropy weight.
    //   'salt'     — irregular round blooms from salt-on-wet technique.
    //                Low-frequency noise (a few bigger spots per stroke),
    //                soft halos, no directional bias.
    //   'splatter' — small discrete dots from flicked-brush technique.
    //                High-frequency noise, hard threshold, very sparse —
    //                only the rarest peaks pass.
    //
    // All texture modes share the same intensity knob (_drynessAmount
    // — yes, the name is now slightly misleading for non-dry textures,
    // but renaming would break the public API; "amount" works as a
    // reasonable mental model: 0 = no effect, 1 = maximum effect).
    //
    // Why not just compose existing knobs? The current lib's paintAt
    // has a mathematically smooth quadratic falloff: every cell within
    // the brush radius gets deposit proportional to its distance from
    // center. Nothing in that math knows about paper height or sample
    // noise patterns. To make the paper show through, paint deposit
    // itself has to be modulated — that's why this is a new mode
    // rather than a knob-stack.
    //
    // Cost when off: zero. Gated by _brushMode !== 'wet' in the
    // paintAt deposit loop. Per-texture noise fields are generated
    // lazily on first use of each mode.
// v1.0.1 — GPU texture-field push. Uploads the active mode's noise field to the
// GPU sim so its brush shader samples the SAME field as the CPU (instead of the
// old procedural noise). Re-uploads only when the mode or grid size changes,
// since the fields are grid-sized and otherwise stable.
let _gpuPushedBrushMode = null;
let _gpuPushedN = -1;
function _gpuPushBrushField() {
  if (!useGpuSim || !gpuSimHandle || typeof gpuSimHandle.setBrushTexture !== 'function') return;
  if (_brushMode === 'wet') { _gpuPushedBrushMode = 'wet'; return; }
  if (_brushMode === _gpuPushedBrushMode && N === _gpuPushedN) return;
  _ensureTextureNoise(_brushMode);
  const field =
      (_brushMode === 'crayon' || _brushMode === 'dry') ? crayonNoise
    : _brushMode === 'dryBrush' ? dryBrushNoise
    : _brushMode === 'salt' ? saltNoise
    : _brushMode === 'splatter' ? splatterNoise : null;
  if (field) {
    gpuSimHandle.setBrushTexture(field, GW, GH);
    _gpuPushedBrushMode = _brushMode;
    _gpuPushedN = N;
  }
}
    let _brushMode = 'wet';        // see list above
    let _drynessAmount = 0.7;      // 0..1 effect intensity (shared across textures)
    let _dryPaperReject = 0.65;    // 0..1 — strength of paperH-driven rejection (crayon mainly)
    let _dryAnisotropy = 0.6;      // 0..1 — motion-direction streaking (dryBrush mainly)
    let _dryBrushSkip = 0.5;       // 0..1 — fine random per-cell skip variance
    // Tracking for motion direction: previous stamp position +
    // timestamp. Reset on stroke start. paintAt reads the prev
    // position to derive a motion vector; if no prior stamp this
    // stroke, anisotropy contribution is zero (pure isotropic
    // rejection). Stamp positions are in grid coordinates so the
    // vector is meaningful at sim resolution.
    let _lastStampX = -1;
    let _lastStampY = -1;
    let _lastStampT = 0;
    // v2.5 — lift-off bead gather anchor: the last DEPOSIT dab of the
    // current stroke (pigment/rainbow/water — not lift/mask/paper), with
    // its radius. Deliberately separate from _lastStampX/Y above: that
    // one only tracks the pigment/GPU branches, carries no radius, and
    // brushMode() resets it mid-session. Cleared (without firing) by
    // everything that lifts the pen silently — reset(), clearPaint().
    let _liftLastX = -1;
    let _liftLastY = -1;
    let _liftLastR = 0;
    // Per-texture noise fields. Generated lazily — paying the cost
    // only for textures the user actually selects. Each field is
    // tuned to give a distinctive visual character:
    //
    //   crayonNoise  — medium frequency, smooth — wax-resist speckle
    //   dryBrushNoise — directionally biased (correlated horizontally
    //                   more than vertically), produces streak patterns
    //   saltNoise    — low frequency (large blobs), few spots per area
    //   splatterNoise — very high frequency (per-cell randomness),
    //                   sparse hot spots
    //
    // All fields are Float32Array of length N (canvas grid), each
    // value in [0, 1]. Regenerated when the grid size changes.
    let crayonNoise   = null;
    let dryBrushNoise = null;
    let saltNoise     = null;
    let splatterNoise = null;
    // Restored in v1.0.1 — the v1.0 build dropped this helper while keeping its
// six call sites in _ensureTextureNoise(), so selecting any texture brush mode
// threw "ReferenceError: _smoothNoise2D is not defined". Definition is the
// v0.98 original (hash-based value noise with smoothstep interpolation).
function _smoothNoise2D(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const h = (a, b) => {
    let t = ((a * 374761393) ^ (b * 668265263) ^ (seed * 2147483647)) | 0;
    t = (t ^ (t >>> 13)) * 1274126177;
    return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
  };
  const a = h(ix, iy), b = h(ix + 1, iy);
  const c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}
function _ensureTextureNoise(mode) {
      // Generate the noise field for the requested mode if it doesn't
      // already exist or if the grid has been resized. Each mode has
      // its own field — they're not shared because the noise
      // characteristics (frequency, distribution) are part of the
      // texture's identity.
      switch (mode) {
        case 'crayon':
        case 'dry': // legacy alias
          if (crayonNoise && crayonNoise.length === N) return;
          crayonNoise = new Float32Array(N);
          // Two-octave value noise; finer than paperH so the speckle
          // reads as bristle/wax-grain rather than paper undulation.
          for (let y = 0; y < GH; y++) {
            for (let x = 0; x < GW; x++) {
              const n =
                0.65 * _smoothNoise2D(x * 0.42, y * 0.42, 91) +
                0.35 * _smoothNoise2D(x * 0.18, y * 0.18, 173);
              crayonNoise[y * GW + x] = Math.max(0, Math.min(1, n));
            }
          }
          return;
        case 'dryBrush':
          if (dryBrushNoise && dryBrushNoise.length === N) return;
          dryBrushNoise = new Float32Array(N);
          // Anisotropic noise: stretched horizontally so cells along
          // the same row tend to have similar values. This produces
          // streak-like coherence even without motion-direction
          // sampling. The streaks align with horizontal strokes;
          // motion anisotropy in the deposit formula combines with
          // this base pattern for stronger directional effect.
          //
          // Stretch factor 5: y-frequency 5x higher than x-frequency,
          // so horizontal correlation is 5x longer than vertical.
          for (let y = 0; y < GH; y++) {
            for (let x = 0; x < GW; x++) {
              const n =
                0.5 * _smoothNoise2D(x * 0.10, y * 0.50, 41) +  // long horizontal streaks
                0.3 * _smoothNoise2D(x * 0.25, y * 0.80, 67) +  // medium streaks
                0.2 * _smoothNoise2D(x * 0.50, y * 1.20, 89);   // fine grain breakup
              dryBrushNoise[y * GW + x] = Math.max(0, Math.min(1, n));
            }
          }
          return;
        case 'salt':
          if (saltNoise && saltNoise.length === N) return;
          saltNoise = new Float32Array(N);
          // Low-frequency single-octave noise: large smooth blobs.
          // The 0.06 frequency means features ~16 cells across,
          // which at typical brush size puts maybe 4-6 salt-spots
          // per stroke. Smoothing via two low-freq octaves keeps
          // the spots round rather than ragged.
          for (let y = 0; y < GH; y++) {
            for (let x = 0; x < GW; x++) {
              const n =
                0.7 * _smoothNoise2D(x * 0.06, y * 0.06, 211) +
                0.3 * _smoothNoise2D(x * 0.15, y * 0.15, 233);
              saltNoise[y * GW + x] = Math.max(0, Math.min(1, n));
            }
          }
          return;
        case 'splatter':
          if (splatterNoise && splatterNoise.length === N) return;
          splatterNoise = new Float32Array(N);
          // Very high-frequency noise — close to per-cell random.
          // Combined with a sharp threshold and large dryness, this
          // produces sparse single-cell dots. Two octaves at very
          // high frequencies create slight 2-3 cell clusters which
          // read as discrete spots rather than uniform noise.
          for (let y = 0; y < GH; y++) {
            for (let x = 0; x < GW; x++) {
              const n =
                0.5 * _smoothNoise2D(x * 0.95, y * 0.95, 311) +
                0.5 * _smoothNoise2D(x * 1.40, y * 1.40, 337);
              splatterNoise[y * GW + x] = Math.max(0, Math.min(1, n));
            }
          }
          return;
      }
    }


    let _gpuSimStateUploaded = false; // one-shot: CPU→GPU state transfer done?
    let _gpuSimPaintLogCount = 0;
    let _gpuSimRunLogCount = 0;
    let _gpuSimRenderLogCount = 0;
    const GPU_SIM_DEBUG_LOGS = false;
    function _gpuSimDebugLogs() {
      return GPU_SIM_DEBUG_LOGS;
    }

    // Build the params object that the GPU sim step() expects from current state.
    function _buildGpuSimParams() {
      // Gravity mode mapping: _gravityDir → integer
      let gravMode = 0; // none (no bias)
      if (_gravityStrength > 0) {
        if (_gravityDir === "radial") gravMode = 2;
        else if (_gravityDir === "radial-in") gravMode = 3;
        else gravMode = 1; // fixed compass direction
      }
      // v2.4 — glaze: the transfer pass's dry fold must not clip (the
      // glaze settle pass moves the folded deposit into the bands), and
      // the glaze passes need the core's per-pigment constants.
      const _glz = _layering === "glaze" && fBase !== null;
      let _gp = null;
      if (_glz) {
        syncLive();
        _gp = _simCore.glazeParams();
      }
      return {
        DT: DT,
        viscosity: VISCOSITY,
        drag: DRAG,
        paperTilt: PAPER_TILT,
        velClamp: VEL_CLAMP,
        pressureDecay: 0.94,
        wetDiffusion: WET_DIFFUSION,
        pigmentDiffusion: PIGMENT_DIFFUSION,
        evaporationRate: evaporationRate,
        maxPigment: _glz ? 1e9 : MAX_PIGMENT,
        edgeEta: EDGE_ETA,
        edgeWetActive: EDGE_WET_ACTIVE,
        edgeWetOff: EDGE_WET_OFF,
        edgeKernel: EDGE_KERNEL,
        edgeKernelLarge: EDGE_KERNEL_LARGE,
        edgeOpen: {
          left: _edgeOpenLeft,
          right: _edgeOpenRight,
          top: _edgeOpenTop,
          bottom: _edgeOpenBottom,
        },
        gravityMode: gravMode,
        gravityBias: [_gravityBiasX, _gravityBiasY],
        gravityStrength: _gravityStrength,
        maskActive: maskActive,
        edgeDarkeningEnabled: edgeDarkeningEnabled,
        dryingPaused: dryingPaused,
        // v2.6 — CH-safe maps (this builder also runs on the CPU path
        // every frame; it must not read PIGMENTS[2] at CH < 3). The GPU
        // handle itself only ever sees CH === 3 (the gates).
        pigDensity: PIGMENTS.map((pg) => pg.density),
        pigStaining: PIGMENTS.map((pg) => pg.staining),
        pigGranulation: PIGMENTS.map((pg) => pg.granulation),
        // v2.4 — glaze layering
        layering: _layering,
        pigReactK: _glz ? _gp.release : PIGMENTS.map(() => 0),
        pigFixedLiftK: _glz
          ? _gp.liftability.map((L) => FIXED_LIFT * L)
          : PIGMENTS.map(() => 0),
        pigScrubK: _glz
          ? _gp.liftability.map((L) => GLAZE_SCRUB * (SCRUB_FLOOR + (1 - SCRUB_FLOOR) * L))
          : PIGMENTS.map(() => 0),
        glazePickup: GLAZE_PICKUP,
        glazeStain: GLAZE_STAIN,
        // v2.5 — pigment permanence
        glazePigmentScrub: _glz ? _gp.pigmentScrubGain : 0,
        pigStickK: _glz ? _gp.stick : PIGMENTS.map(() => 0),
        glazeShiftRatio: _glz ? _gp.shiftRatio : 0,
        glazeMinLayer: GLAZE_MIN_LAYER,
        glazeFixedMax: FIXED_MAX,
      };
    }

    // Pack CPU state arrays into the RGBA32F format the GPU sim expects.

    // ────────────────────────────────────────────────────────────────────
    // v0.95 / v0.96 forward-port — maskRect / unmaskRect rounded-rectangle
    // mask painters. Operate in display-pixel coords (same space as
    // getBoundingClientRect / host.clientWidth). Mask state lives on the
    // CPU mask[] array; the GPU sim reads it via deposit-texture alpha
    // when uploadState() runs. After painting / clearing, callers should
    // _gpuResync() to push the new mask field to GPU. (The api-level
    // wrappers handle that.)
    // ────────────────────────────────────────────────────────────────────
    function maskRectDisplay(displayX, displayY, displayW, displayH, radii) {
      if (!isFinite(displayX) || !isFinite(displayY) ||
          !isFinite(displayW) || !isFinite(displayH) ||
          displayW <= 0 || displayH <= 0) {
        console.warn('maskRect: invalid bounds', { displayX, displayY, displayW, displayH });
        return;
      }

      // Normalize radii to [topLeft, topRight, bottomRight, bottomLeft].
      // Matches the CSS / roundRect() convention.
      let r0, r1, r2, r3;
      if (radii === undefined || radii === null) {
        r0 = r1 = r2 = r3 = 0;
      } else if (typeof radii === 'number') {
        r0 = r1 = r2 = r3 = +radii;
      } else if (Array.isArray(radii)) {
        if (radii.length === 1)      { r0 = r1 = r2 = r3 = +radii[0]; }
        else if (radii.length === 2) { r0 = r2 = +radii[0]; r1 = r3 = +radii[1]; }
        else if (radii.length === 3) { r0 = +radii[0]; r1 = r3 = +radii[1]; r2 = +radii[2]; }
        else                          { r0 = +radii[0]; r1 = +radii[1]; r2 = +radii[2]; r3 = +radii[3]; }
      } else {
        console.warn('maskRect: unrecognized radii shape, treating as 0', radii);
        r0 = r1 = r2 = r3 = 0;
      }
      // Sanitize: NaN → 0, negative → 0
      if (!isFinite(r0) || r0 < 0) r0 = 0;
      if (!isFinite(r1) || r1 < 0) r1 = 0;
      if (!isFinite(r2) || r2 < 0) r2 = 0;
      if (!isFinite(r3) || r3 < 0) r3 = 0;
      // Clamp each radius to half the smaller side (CSS does this too)
      const maxR = Math.min(displayW, displayH) / 2;
      if (r0 > maxR) r0 = maxR;
      if (r1 > maxR) r1 = maxR;
      if (r2 > maxR) r2 = maxR;
      if (r3 > maxR) r3 = maxR;

      // Convert display→grid via the same math as toGrid().
      const rect = canvas.getBoundingClientRect();
      const gxScale = GW / rect.width;
      const gyScale = GH / rect.height;
      const gxOf = (dx) => (dx - rect.left) * gxScale;
      const gyOf = (dy) => (dy - rect.top)  * gyScale;
      const gScaleAvg = (gxScale + gyScale) * 0.5;  // radii are uniform pixels

      // Grid-coordinate rectangle bounds + radii. Grid radii are display
      // radii × average grid-per-display ratio (close enough to isotropic
      // for typical aspect ratios; canvas display is square-pixel).
      const gx0 = gxOf(displayX);
      const gy0 = gyOf(displayY);
      const gx1 = gxOf(displayX + displayW);
      const gy1 = gyOf(displayY + displayH);
      const gr0 = r0 * gScaleAvg;
      const gr1 = r1 * gScaleAvg;
      const gr2 = r2 * gScaleAvg;
      const gr3 = r3 * gScaleAvg;

      // Pixel-bounds of the iteration. Clip to grid range.
      const iMinX = Math.max(0, Math.floor(gx0));
      const iMaxX = Math.min(GW - 1, Math.ceil(gx1));
      const iMinY = Math.max(0, Math.floor(gy0));
      const iMaxY = Math.min(GH - 1, Math.ceil(gy1));
      if (iMaxX < iMinX || iMaxY < iMinY) return;

      // Corner-center coords (where the corner-arc origin sits)
      // tl: (gx0 + r0,  gy0 + r0)
      // tr: (gx1 - r1,  gy0 + r1)
      // br: (gx1 - r2,  gy1 - r2)
      // bl: (gx0 + r3,  gy1 - r3)
      const tlcx = gx0 + gr0, tlcy = gy0 + gr0, tlr2 = gr0 * gr0;
      const trcx = gx1 - gr1, trcy = gy0 + gr1, trr2 = gr1 * gr1;
      const brcx = gx1 - gr2, brcy = gy1 - gr2, brr2 = gr2 * gr2;
      const blcx = gx0 + gr3, blcy = gy1 - gr3, blr2 = gr3 * gr3;

      // Track which cells crossed the threshold for maskRect bookkeeping
      let anyAbove = false;
      let rMinX = GW, rMaxX = -1, rMinY = GH, rMaxY = -1;

      for (let py = iMinY; py <= iMaxY; py++) {
        for (let px = iMinX; px <= iMaxX; px++) {
          // Inside-or-not test: check which "zone" the cell sits in.
          // The non-rounded interior of the rect is anything past each
          // corner's arc center, on the interior side. We test each
          // corner's arc only if the cell is in that corner's quadrant.
          let inside = false;
          if (px < tlcx && py < tlcy) {
            const dx = px - tlcx, dy = py - tlcy;
            if (dx*dx + dy*dy <= tlr2) inside = true;
          } else if (px > trcx && py < trcy) {
            const dx = px - trcx, dy = py - trcy;
            if (dx*dx + dy*dy <= trr2) inside = true;
          } else if (px > brcx && py > brcy) {
            const dx = px - brcx, dy = py - brcy;
            if (dx*dx + dy*dy <= brr2) inside = true;
          } else if (px < blcx && py > blcy) {
            const dx = px - blcx, dy = py - blcy;
            if (dx*dx + dy*dy <= blr2) inside = true;
          } else {
            // Cell is in one of the "straight" zones (between corners) —
            // straightforward rect-inside test against the outer bounds.
            if (px >= gx0 && px <= gx1 && py >= gy0 && py <= gy1) {
              inside = true;
            }
          }

          if (inside) {
            const i = py * GW + px;
            mask[i] = 1;
            anyAbove = true;
            if (px < rMinX) rMinX = px;
            if (px > rMaxX) rMaxX = px;
            if (py < rMinY) rMinY = py;
            if (py > rMaxY) rMaxY = py;
          }
        }
      }

      if (anyAbove) {
        maskActive = true;
        if (rMinX < maskRectMinX) maskRectMinX = rMinX;
        if (rMaxX > maskRectMaxX) maskRectMaxX = rMaxX;
        if (rMinY < maskRectMinY) maskRectMinY = rMinY;
        if (rMaxY > maskRectMaxY) maskRectMaxY = rMaxY;
        // v2.6 — a mask stamp is a VISIBLE act (the amber tint): mark the
        // stamped cells render-dirty and wake the loop, so the tint shows
        // immediately instead of waiting for the next unrelated repaint.
        _markRenderDirty(rMinX, rMinY, rMaxX, rMaxY);
        markCanvasActive();
      }
    }
    function unmaskRectDisplay(displayX, displayY, displayW, displayH, radii) {
      if (!isFinite(displayX) || !isFinite(displayY) ||
          !isFinite(displayW) || !isFinite(displayH) ||
          displayW <= 0 || displayH <= 0) {
        console.warn('unmaskRect: invalid bounds', { displayX, displayY, displayW, displayH });
        return;
      }

      let r0, r1, r2, r3;
      if (radii === undefined || radii === null) {
        r0 = r1 = r2 = r3 = 0;
      } else if (typeof radii === 'number') {
        r0 = r1 = r2 = r3 = +radii;
      } else if (Array.isArray(radii)) {
        if (radii.length === 1)      { r0 = r1 = r2 = r3 = +radii[0]; }
        else if (radii.length === 2) { r0 = r2 = +radii[0]; r1 = r3 = +radii[1]; }
        else if (radii.length === 3) { r0 = +radii[0]; r1 = r3 = +radii[1]; r2 = +radii[2]; }
        else                          { r0 = +radii[0]; r1 = +radii[1]; r2 = +radii[2]; r3 = +radii[3]; }
      } else {
        r0 = r1 = r2 = r3 = 0;
      }
      if (!isFinite(r0) || r0 < 0) r0 = 0;
      if (!isFinite(r1) || r1 < 0) r1 = 0;
      if (!isFinite(r2) || r2 < 0) r2 = 0;
      if (!isFinite(r3) || r3 < 0) r3 = 0;
      const maxR = Math.min(displayW, displayH) / 2;
      if (r0 > maxR) r0 = maxR;
      if (r1 > maxR) r1 = maxR;
      if (r2 > maxR) r2 = maxR;
      if (r3 > maxR) r3 = maxR;

      const rect = canvas.getBoundingClientRect();
      const gxScale = GW / rect.width;
      const gyScale = GH / rect.height;
      const gxOf = (dx) => (dx - rect.left) * gxScale;
      const gyOf = (dy) => (dy - rect.top)  * gyScale;
      const gScaleAvg = (gxScale + gyScale) * 0.5;

      const gx0 = gxOf(displayX);
      const gy0 = gyOf(displayY);
      const gx1 = gxOf(displayX + displayW);
      const gy1 = gyOf(displayY + displayH);
      const gr0 = r0 * gScaleAvg;
      const gr1 = r1 * gScaleAvg;
      const gr2 = r2 * gScaleAvg;
      const gr3 = r3 * gScaleAvg;

      const iMinX = Math.max(0, Math.floor(gx0));
      const iMaxX = Math.min(GW - 1, Math.ceil(gx1));
      const iMinY = Math.max(0, Math.floor(gy0));
      const iMaxY = Math.min(GH - 1, Math.ceil(gy1));
      if (iMaxX < iMinX || iMaxY < iMinY) return;

      const tlcx = gx0 + gr0, tlcy = gy0 + gr0, tlr2 = gr0 * gr0;
      const trcx = gx1 - gr1, trcy = gy0 + gr1, trr2 = gr1 * gr1;
      const brcx = gx1 - gr2, brcy = gy1 - gr2, brr2 = gr2 * gr2;
      const blcx = gx0 + gr3, blcy = gy1 - gr3, blr2 = gr3 * gr3;

      let anyCleared = false;
      for (let py = iMinY; py <= iMaxY; py++) {
        for (let px = iMinX; px <= iMaxX; px++) {
          let inside = false;
          if (px < tlcx && py < tlcy) {
            const dx = px - tlcx, dy = py - tlcy;
            if (dx*dx + dy*dy <= tlr2) inside = true;
          } else if (px > trcx && py < trcy) {
            const dx = px - trcx, dy = py - trcy;
            if (dx*dx + dy*dy <= trr2) inside = true;
          } else if (px > brcx && py > brcy) {
            const dx = px - brcx, dy = py - brcy;
            if (dx*dx + dy*dy <= brr2) inside = true;
          } else if (px < blcx && py > blcy) {
            const dx = px - blcx, dy = py - blcy;
            if (dx*dx + dy*dy <= blr2) inside = true;
          } else {
            if (px >= gx0 && px <= gx1 && py >= gy0 && py <= gy1) {
              inside = true;
            }
          }
          if (inside) {
            const i = py * GW + px;
            if (mask[i] > 0) {
              mask[i] = 0;
              anyCleared = true;
            }
          }
        }
      }

      // If we cleared some cells, we don't bother re-scanning to find
      // the new tight bounding box. The maskRect optimization is a
      // hint, not a requirement — the per-cell `mask[i] > MASK_THRESHOLD`
      // check inside sim functions still gives correct results.
      // If we cleared ALL masked cells, flip maskActive off so the
      // mask-tracking machinery returns to the fast no-mask path.
      if (anyCleared) {
        // v2.6 — same visibility rule as maskRectDisplay: clearing tint is
        // a visible act; repaint the touched region right away.
        _markRenderDirty(iMinX, iMinY, iMaxX, iMaxY);
        markCanvasActive();
        // Quick check: any mask still set anywhere? Scan once to find out.
        // This is O(N) but only runs on unmask, which is rare.
        let stillAny = false;
        for (let i = 0; i < N; i++) {
          if (mask[i] > MASK_THRESHOLD) { stillAny = true; break; }
        }
        if (!stillAny) {
          maskActive = false;
          clearMaskRect();
        }
      }
    }
    // v2 — Targeted wet-field readback for the heatmap overlay.
    // downloadState() of the full state is expensive; we only need wet[]
    // for the heatmap. Reads the fluid texture's alpha channel (wet) for
    // the current GPU state. Allocates lazily.
    function _readWetFromGpu() {
      if (!useGpuSim || !gpuSimHandle) return;
      // Pull through downloadState into the group scratch — it fills the
      // fluid plane; we unpack the wet channel (index 3 of each 4-tuple).
      try {
        const s = _ensureGpuStateScratch();
        gpuSimHandle.downloadState(s);
        for (let i = 0; i < N; i++) wet[i] = s.fluid[i * 4 + 3];
      } catch (e) { /* non-fatal */ }
    }

    function _packGpuState() {
      if (CH !== 3) return _packGpuStateN();
      const fluidBuf = new Float32Array(GW * GH * 4);
      const pigBuf = new Float32Array(GW * GH * 4);
      const depBuf = new Float32Array(GW * GH * 4);
      const paperBuf = new Float32Array(GW * GH * 4);
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        fluidBuf[i4] = u[i];
        fluidBuf[i4 + 1] = v[i];
        fluidBuf[i4 + 2] = pressure[i];
        fluidBuf[i4 + 3] = wet[i];
        pigBuf[i4] = g[0][i];
        pigBuf[i4 + 1] = g[1][i];
        pigBuf[i4 + 2] = g[2][i];
        pigBuf[i4 + 3] = 0;
        depBuf[i4] = d[0][i];
        depBuf[i4 + 1] = d[1][i];
        depBuf[i4 + 2] = d[2][i];
        depBuf[i4 + 3] = mask[i];
        paperBuf[i4] = paperH[i];
        paperBuf[i4 + 1] = 0;
        paperBuf[i4 + 2] = 0;
        paperBuf[i4 + 3] = 0;
      }
      const out = {
        fluid: fluidBuf,
        pigment: pigBuf,
        deposit: depBuf,
        paper: paperBuf,
      };
      // v2.4 — glaze: the dried bands ride along as two more planes,
      // fixedBase (fb0,fb1,fb2,0) and fixedTop (ft0,ft1,ft2,arm).
      if (_layering === "glaze" && fBase !== null) {
        const fbBuf = new Float32Array(GW * GH * 4);
        const ftBuf = new Float32Array(GW * GH * 4);
        for (let i = 0; i < N; i++) {
          const i4 = i * 4;
          fbBuf[i4] = fBase[0][i];
          fbBuf[i4 + 1] = fBase[1][i];
          fbBuf[i4 + 2] = fBase[2][i];
          ftBuf[i4] = fTop[0][i];
          ftBuf[i4 + 1] = fTop[1][i];
          ftBuf[i4 + 2] = fTop[2][i];
          ftBuf[i4 + 3] = fArm[i];
        }
        out.fixedBase = fbBuf;
        out.fixedTop = ftBuf;
      }
      return out;
    }

    // v2.6 — the planar N-channel pack (see washes-state-codec.js for the
    // layout). Used by saveState and the backend seam at CH ≠ 3; the GPU
    // handle never sees it (the GPU paths refuse CH ≠ 3).
    function _packGpuStateN() {
      const fluidBuf = new Float32Array(N * 4);
      const paperBuf = new Float32Array(N * 4);
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        fluidBuf[i4] = u[i];
        fluidBuf[i4 + 1] = v[i];
        fluidBuf[i4 + 2] = pressure[i];
        fluidBuf[i4 + 3] = wet[i];
        paperBuf[i4] = paperH[i];
      }
      const pigBuf = new Float32Array(N * CH);
      const depBuf = new Float32Array(N * CH);
      for (let k = 0; k < CH; k++) {
        pigBuf.set(g[k], k * N);
        depBuf.set(d[k], k * N);
      }
      const out = {
        channels: CH,
        fluid: fluidBuf,
        pigment: pigBuf,
        deposit: depBuf,
        mask: new Float32Array(mask),
        paper: paperBuf,
      };
      if (_layering === "glaze" && fBase !== null) {
        const fbBuf = new Float32Array(N * CH);
        const ftBuf = new Float32Array(N * CH);
        for (let k = 0; k < CH; k++) {
          fbBuf.set(fBase[k], k * N);
          ftBuf.set(fTop[k], k * N);
        }
        out.fixedBase = fbBuf;
        out.fixedTop = ftBuf;
        out.arm = new Uint8Array(fArm);
      }
      return out;
    }

    // Display the GPU canvas — separately from the CPU render path's
    // scaled drawImage. We composite into the SAME visible #canvas via
    // drawImage, so the two paths are interchangeable at the display layer.
    // This keeps every existing piece of UI (cursor preview, dimensions,
    // transparent toggle) unchanged.

    function initWebGL() {
      if (gpuInitTried) return gpuAvailable;
      gpuInitTried = true;

      // Create the offscreen canvas at sim resolution (GW × GH). The CPU
      // render path uses an offscreen canvas of the same size, then scales
      // to display via drawImage — we'll do the same so behavior matches.
      glCanvas = document.createElement("canvas");
      glCanvas.width = GW;
      glCanvas.height = GH;
      try {
        gl = glCanvas.getContext("webgl2", {
          antialias: false,
          premultipliedAlpha: false,
          preserveDrawingBuffer: false,
        });
      } catch (e) {
        console.warn("WebGL2 context creation threw:", e);
        gl = null;
      }
      if (!gl) {
        console.warn("WebGL2 unavailable; toggle will fall back to CPU.");
        return false;
      }

      // EXT_color_buffer_float — needed to render INTO float textures in
      // future sim-on-GPU work. Not strictly required for the v0.20 render
      // shader (which reads floats but writes to the default framebuffer),
      // but we feature-detect now so v0.20.x can land easily.
      gl.getExtension("EXT_color_buffer_float");
      // OES_texture_float_linear — lets shaders sample float textures with
      // linear filtering. We use NEAREST in v0.20 (one-to-one pixel reads)
      // so it's not required, but harmless to request.
      gl.getExtension("OES_texture_float_linear");

      // Vertex shader: fullscreen quad. Standard 2-triangle covering [-1,1]².
      // Outputs vUv ∈ [0,1]² for the fragment shader to sample textures.
      // aPos pinned to location 0 so the VAO outlives program rebuilds
      // (v2.6.2 — the program is rebuilt when the palette's channel count
      // changes).
      const vsSrc = `#version 300 es
    layout(location = 0) in vec2 aPos;
    out vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

      // v2.6.2 — fragment shader CODEGEN. The render mirrors the CPU
      // render() per-cell loop, generalized to N channels in plane groups
      // (channel k at group k>>2, component k&3):
      //   uPaint0..P-1 — vec4 per cell: (g+d) for the group's 4 channels
      //                  (CPU upload; in composite mode the sim's pigment
      //                  groups, with uDep0..P-1 the sim's deposit groups
      //                  added in-shader)
      //   uExtra       — vec4 per cell: (paperH, mask, wet, 0)
      //   uPigK[CH], uPigS[CH] — K, S per channel
      // Math identical to the CPU path: xt = Σ(g+d); weighted K/S
      // (w_k = x_k/xs, same ascending-k accumulation as _kmLayerN);
      // kmReflect per RGB wavelength; glaze bands as stacked KM films.
      function _makeRenderFsSrc(ch) {
        const P = (ch + 3) >> 2;
        const comp = ["r", "g", "b", "a"];
        let samplerDecls = "";
        for (let p = 0; p < P; p++) {
          samplerDecls +=
            `    uniform sampler2D uPaint${p};\n` +
            `    uniform sampler2D uDep${p};\n` +
            `    uniform sampler2D uFixedBase${p};\n` +
            `    uniform sampler2D uFixedTop${p};\n`;
        }
        const argList = (pre) => {
          const a = [];
          for (let p = 0; p < P; p++) a.push(`${pre}${p}`);
          return a.join(", ");
        };
        const xParams = [];
        for (let p = 0; p < P; p++) xParams.push(`vec4 x${p}`);
        let ksTerms = "";
        for (let k = 0; k < ch; k++) {
          const xv = `x${k >> 2}.${comp[k & 3]}`;
          ksTerms +=
            `      K += uPigK[${k}] * (${xv} * inv);\n` +
            `      S += uPigS[${k}] * (${xv} * inv);\n`;
        }
        const sumExpr = (name) => {
          const parts = [];
          for (let p = 0; p < P; p++) {
            parts.push(`(${name}${p}.r + ${name}${p}.g + ${name}${p}.b + ${name}${p}.a)`);
          }
          return parts.join(" + ");
        };
        let paintSamples = "";
        for (let p = 0; p < P; p++) {
          paintSamples +=
            `      vec4 p${p} = texture(uPaint${p}, uv);\n` +
            `      if (uGpuSimComposite) p${p} += texture(uDep${p}, uv);\n`;
        }
        let bandDecls = "";
        let bandSamples = "";
        for (let p = 0; p < P; p++) {
          bandDecls += `      vec4 fb${p} = vec4(0.0);\n      vec4 ft${p} = vec4(0.0);\n`;
          bandSamples +=
            `        fb${p} = texture(uFixedBase${p}, uv);\n` +
            `        ft${p} = texture(uFixedTop${p}, uv);\n`;
        }
        return `#version 300 es
    precision highp float;
    in vec2 vUv;
    out vec4 outColor;

${samplerDecls}    uniform sampler2D uExtra;      // CPU extra: (paperH, mask, wet, 0)
    uniform sampler2D uFluid;      // composite: GPU sim fluid (wet in .a)
    uniform sampler2D uSimMask;    // composite: GPU sim mask plane (.r)
    // v2.4 — glaze layering: dried bands composited beneath the fresh wash
    uniform bool uGlaze;
    uniform vec3 uPaper;
    uniform bool uMaskActive;
    uniform bool uMaskTintVisible;   // v0.80 — false = mask still freezes, but no amber overlay

    uniform vec3 uPigK[${ch}];
    uniform vec3 uPigS[${ch}];

    uniform float uDebugTint;     // 0.0 = off; >0 tints visible green
    uniform float uWetDarken;     // v2.6 — wet cells render darker (0..1)
    uniform bool uSmokeTest;      // true = render-only checkerboard smoke test
    uniform bool uGpuTextureTest; // true = render sim pigment+deposit RGB directly
    uniform bool uGpuWetTextureTest; // true = render fluid wet channel directly
    uniform bool uGpuVelocityTextureTest; // true = render fluid velocity directly
    uniform bool uGpuSimComposite; // true = render GPU sim state through normal compositor
    uniform vec2 uEdgeFadeFrac;   // v0.88 — (x_frac, y_frac); 0 = off

    const float MASK_THRESHOLD = 0.1;
    const float MASK_VISUAL_FULL = 0.6;
    const float MASK_TINT_PEAK = 0.30;
    const float ALPHA_FULL_AT = 0.012;

    // Kubelka-Munk reflectance for a single channel. Mirrors kmReflect
    // in the CPU code, using exp() for sinh/cosh (more numerically
    // stable for large bSx than glsl sinh()/cosh() on some drivers).
    float kmReflect(float K, float S, float x, float Rbg) {
      S = max(S, 1e-5);
      float a = 1.0 + K / S;
      float b = sqrt(max(0.0, a * a - 1.0));
      float bSx = min(b * S * x, 12.0);
      // sinh(z) = (e^z - e^-z)/2; cosh(z) = (e^z + e^-z)/2
      float ez = exp(bSx);
      float emz = exp(-bSx);
      float sh = (ez - emz) * 0.5;
      float ch = (ez + emz) * 0.5;
      float denom = a * sh + b * ch;
      if (denom < 1e-9) return 0.0;
      float Rlayer = sh / denom;
      float Tlayer = b  / denom;
      float R = Rlayer + (Tlayer * Tlayer * Rbg) / (1.0 - Rlayer * Rbg);
      return clamp(R, 0.0, 1.0);
    }

    // One KM film (channel amounts across the plane groups, total xs)
    // over a background reflectance — the CPU's _kmLayerN.
    vec3 kmLayerG(${xParams.join(", ")}, float xs, vec3 bg) {
      float inv = 1.0 / xs;
      vec3 K = vec3(0.0);
      vec3 S = vec3(0.0);
${ksTerms}      float t = min(xs, 4.0);
      return vec3(
        kmReflect(K.r, S.r, t, bg.r),
        kmReflect(K.g, S.g, t, bg.g),
        kmReflect(K.b, S.b, t, bg.b)
      );
    }

    void main() {
      // v0.20 — Y-flip on texture sample. The CPU code lays out cells
      // with row 0 at the top of the canvas (matching the 2D canvas
      // convention); WebGL texture Y=0 is at the bottom.
      vec2 uv = vec2(vUv.x, 1.0 - vUv.y);

      if (uSmokeTest) {
        vec2 cell = floor(uv * vec2(16.0, 10.0));
        float checker = mod(cell.x + cell.y, 2.0);
        vec3 a = vec3(0.08, 0.22, 0.95);
        vec3 b = vec3(1.0, 0.12, 0.62);
        outColor = vec4(mix(a, b, checker), 1.0);
        return;
      }

      if (uGpuTextureTest) {
        vec3 direct = texture(uPaint0, uv).rgb + texture(uDep0, uv).rgb;
        outColor = vec4(direct, 1.0);
        return;
      }

      if (uGpuWetTextureTest) {
        float wetDebug = texture(uPaint0, uv).a;
        outColor = vec4(vec3(wetDebug * 0.25, wetDebug * 0.85, wetDebug), 1.0);
        return;
      }

      if (uGpuVelocityTextureTest) {
        vec4 fluidDebug = texture(uPaint0, uv);
        vec2 vel = fluidDebug.xy;
        float mag = min(length(vel) * 8.0, 1.0);
        outColor = vec4(vel.x * 0.5 + 0.5, vel.y * 0.5 + 0.5, mag, 1.0);
        return;
      }

${paintSamples}      vec4 cpuExtra = texture(uExtra, uv);

      float fresh = ${sumExpr("p")};
      // v2.4 — glaze: xt becomes the all-layer total (paper threshold and
      // alpha); the bands are composited as layers below.
      float xt = fresh;
${bandDecls}      if (uGlaze) {
${bandSamples}        xt = (${sumExpr("fb")}) + (${sumExpr("ft")}) + fresh;
      }
      float wet = uGpuSimComposite ? texture(uFluid, uv).a : cpuExtra.b;
      float paperH = cpuExtra.r;
      float mask = uGpuSimComposite ? max(cpuExtra.g, texture(uSimMask, uv).r) : cpuExtra.g;

      float tex = (paperH - 0.5) * 0.06;
      vec3 paperColor = uPaper + vec3(tex);

      vec3 rgb;
      if (xt < 0.004) {
        float dampSheen = wet * 0.018;
        rgb = paperColor + vec3(dampSheen, dampSheen, dampSheen * 1.2);
      } else if (uGlaze) {
        vec3 c = paperColor;
        float bt = ${sumExpr("fb")};
        float tt = ${sumExpr("ft")};
        if (bt > 1e-6) c = kmLayerG(${argList("fb")}, bt, c);
        if (tt > 1e-6) c = kmLayerG(${argList("ft")}, tt, c);
        if (fresh > 1e-6) c = kmLayerG(${argList("p")}, fresh, c);
        rgb = c;
      } else {
        rgb = kmLayerG(${argList("p")}, xt, paperColor);
      }

      // v2.6 — wet darkening, mirroring the CPU render (before mask tint)
      if (uWetDarken > 0.0 && wet > 0.003) {
        rgb *= 1.0 - uWetDarken * 0.3 * min(wet, 1.0);
      }

      float alpha = xt >= ALPHA_FULL_AT ? 1.0 : (xt / ALPHA_FULL_AT);

      // Mask tint — same continuous ramp as CPU render
      if (uMaskActive && uMaskTintVisible && mask > MASK_THRESHOLD) {
        float maskVis = min(1.0,
          (mask - MASK_THRESHOLD) / (MASK_VISUAL_FULL - MASK_THRESHOLD));
        float tb = maskVis * MASK_TINT_PEAK;
        rgb = mix(rgb, vec3(0.96, 0.86, 0.42), tb);
        float maskAlpha = maskVis * (215.0 / 255.0);
        alpha = max(alpha, maskAlpha);
      }

      // v0.20 — debug tint (Watercolor.webglDebugTint(true)).
      if (uDebugTint > 0.0) {
        rgb = mix(rgb, vec3(0.6, 1.0, 0.6), uDebugTint * 0.25);
      }

      // v0.88 — edge fade. Smoothstep from 0 alpha at boundary to
      // 1 alpha at fade-depth from boundary; per-axis fractions.
      if (uEdgeFadeFrac.x > 0.0 || uEdgeFadeFrac.y > 0.0) {
        float dxN = min(uv.x, 1.0 - uv.x);
        float dyN = min(uv.y, 1.0 - uv.y);
        float fadeX = uEdgeFadeFrac.x > 0.0 ? smoothstep(0.0, uEdgeFadeFrac.x, dxN) : 1.0;
        float fadeY = uEdgeFadeFrac.y > 0.0 ? smoothstep(0.0, uEdgeFadeFrac.y, dyN) : 1.0;
        alpha *= min(fadeX, fadeY);
      }

      outColor = vec4(rgb, alpha);
    }
  `;
      }

      function compileShader(type, src) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          console.error("Shader compile error:", gl.getShaderInfoLog(sh));
          gl.deleteShader(sh);
          return null;
        }
        return sh;
      }

      const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
      if (!vs) return false;

      // Allocate float textures sized at the sim grid. These get re-uploaded
      // each frame with the CPU state.
      function makeTex() {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA32F,
          GW,
          GH,
          0,
          gl.RGBA,
          gl.FLOAT,
          null,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      }

      // v2.6.2 — the program is (re)built per channel count: palette()
      // can change CH after init, and the sampler set + uPigK/S arrays
      // are sized to it. gpuRender() calls this when gpuProgramCH drifts.
      _gpuRebuildRenderProgram = function () {
        const P = (CH + 3) >> 2;
        const fs = compileShader(gl.FRAGMENT_SHADER, _makeRenderFsSrc(CH));
        if (!fs) return false;
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          console.error("Program link error:", gl.getProgramInfoLog(prog));
          gl.deleteProgram(prog);
          return false;
        }
        if (gpuProgram) gl.deleteProgram(gpuProgram);
        gpuProgram = prog;
        gpuUniforms = {};
        const names = [
          "uExtra", "uFluid", "uSimMask", "uGlaze", "uPaper", "uMaskActive",
          "uMaskTintVisible", "uDebugTint", "uWetDarken", "uSmokeTest",
          "uGpuTextureTest", "uGpuWetTextureTest", "uGpuVelocityTextureTest",
          "uGpuSimComposite", "uEdgeFadeFrac",
        ];
        for (const n of names) gpuUniforms[n] = gl.getUniformLocation(prog, n);
        for (let p = 0; p < P; p++) {
          for (const b of ["uPaint", "uDep", "uFixedBase", "uFixedTop"]) {
            gpuUniforms[b + p] = gl.getUniformLocation(prog, b + p);
          }
        }
        for (let k = 0; k < CH; k++) {
          gpuUniforms[`uPigK[${k}]`] = gl.getUniformLocation(prog, `uPigK[${k}]`);
          gpuUniforms[`uPigS[${k}]`] = gl.getUniformLocation(prog, `uPigS[${k}]`);
        }
        // (Re)allocate the paint plane-group textures for this P.
        if (gpuPaintTexs) for (const t of gpuPaintTexs) gl.deleteTexture(t);
        gpuPaintTexs = [];
        for (let p = 0; p < P; p++) gpuPaintTexs.push(makeTex());
        if (!gpuExtraTex) gpuExtraTex = makeTex();
        gpuPaintBufs = null;
        // Glaze band textures follow P — drop, lazily recreated.
        if (gpuFixedBaseTexs) {
          for (const t of gpuFixedBaseTexs) gl.deleteTexture(t);
          for (const t of gpuFixedTopTexs) gl.deleteTexture(t);
          gpuFixedBaseTexs = gpuFixedTopTexs = null;
        }
        gpuFixedBaseBufs = gpuFixedTopBufs = null;
        gpuProgramCH = CH;
        return true;
      };
      if (!_gpuRebuildRenderProgram()) return false;

      // Fullscreen quad VAO. Two triangles covering NDC [-1,1]².
      // aPos is pinned to attrib location 0 in the vertex source, so the
      // VAO survives program rebuilds.
      gpuVAO = gl.createVertexArray();
      gl.bindVertexArray(gpuVAO);
      const quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]),
        gl.STATIC_DRAW,
      );
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      gpuAvailable = true;
      return true;
    }

    // Scratch buffers for the per-frame state upload. Allocated lazily on
    // first GPU render. Reallocated on resolution change (handled by
    // rebuildScale, see the gpuOnResize hook below).
    let gpuPaintBufs = null; // array[P] of Float32Array(N*4)
    let gpuExtraBuf = null;
    // v0.20 — debug tint. When true, the GPU shader blends a faint green
    // over the entire output so users can verify the WebGL path is
    // actually running. No effect on the CPU render path.
    let gpuDebugTint = false;
    let gpuSmokeTest = false;
    let gpuTextureTest = false;
    let gpuWetTextureTest = false;
    let gpuVelocityTextureTest = false;
    let gpuBrushOnlyTest = false;
    let gpuTransferOnlyTest = false;
    let gpuWetDiffusionOnlyTest = false;
    let gpuVelocityOnlyTest = false;
    let gpuAdvectionOnlyTest = false;

    function gpuEnsureBuffers() {
      const P = (CH + 3) >> 2;
      if (!gpuPaintBufs || gpuPaintBufs.length !== P ||
          gpuPaintBufs[0].length !== N * 4) {
        gpuPaintBufs = [];
        for (let p = 0; p < P; p++) gpuPaintBufs.push(new Float32Array(N * 4));
        gpuExtraBuf = new Float32Array(N * 4);
      }
    }

    // v2.4 — glaze: the CPU sim's dried bands, uploaded for the layered
    // composite. Created on first glaze render so mixed mode never pays.
    // v2.6.2 — one texture per plane group.
    let gpuFixedBaseTexs = null,
      gpuFixedTopTexs = null;
    let gpuFixedBaseBufs = null,
      gpuFixedTopBufs = null;
    function _gpuNewFloatTex() {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GW, GH, 0, gl.RGBA, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function _gpuUploadGlazeBands() {
      const P = (CH + 3) >> 2;
      if (!gpuFixedBaseTexs || gpuFixedBaseTexs.length !== P) {
        if (gpuFixedBaseTexs) {
          for (const t of gpuFixedBaseTexs) gl.deleteTexture(t);
          for (const t of gpuFixedTopTexs) gl.deleteTexture(t);
        }
        gpuFixedBaseTexs = [];
        gpuFixedTopTexs = [];
        for (let p = 0; p < P; p++) {
          gpuFixedBaseTexs.push(_gpuNewFloatTex());
          gpuFixedTopTexs.push(_gpuNewFloatTex());
        }
      }
      if (!gpuFixedBaseBufs || gpuFixedBaseBufs.length !== P ||
          gpuFixedBaseBufs[0].length !== N * 4) {
        gpuFixedBaseBufs = [];
        gpuFixedTopBufs = [];
        for (let p = 0; p < P; p++) {
          gpuFixedBaseBufs.push(new Float32Array(N * 4));
          gpuFixedTopBufs.push(new Float32Array(N * 4));
        }
      }
      for (let p = 0; p < P; p++) {
        gpuFixedBaseBufs[p].fill(0);
        gpuFixedTopBufs[p].fill(0);
      }
      for (let k = 0; k < CH; k++) {
        const b = gpuFixedBaseBufs[k >> 2], t = gpuFixedTopBufs[k >> 2], c = k & 3;
        const bk = fBase[k], tk = fTop[k];
        for (let i = 0; i < N; i++) {
          const o = i * 4 + c;
          b[o] = bk[i];
          t[o] = tk[i];
        }
      }
      for (let p = 0; p < P; p++) {
        gl.bindTexture(gl.TEXTURE_2D, gpuFixedBaseTexs[p]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RGBA, gl.FLOAT, gpuFixedBaseBufs[p]);
        gl.bindTexture(gl.TEXTURE_2D, gpuFixedTopTexs[p]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RGBA, gl.FLOAT, gpuFixedTopBufs[p]);
      }
    }

    function gpuOnResize() {
      if (!gpuAvailable) return;
      glCanvas.width = GW;
      glCanvas.height = GH;
      // Reallocate textures at the new size.
      const realloc = (t) => {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GW, GH, 0, gl.RGBA, gl.FLOAT, null);
      };
      for (const t of gpuPaintTexs) realloc(t);
      realloc(gpuExtraTex);
      gpuPaintBufs = null;
      gpuExtraBuf = null;
      // v2.4 — glaze band textures follow the grid (re-created lazily)
      if (gpuFixedBaseTexs) {
        for (const t of gpuFixedBaseTexs) gl.deleteTexture(t);
        for (const t of gpuFixedTopTexs) gl.deleteTexture(t);
        gpuFixedBaseTexs = gpuFixedTopTexs = null;
      }
      gpuFixedBaseBufs = gpuFixedTopBufs = null;
    }

    function gpuRender() {
      if (!gpuAvailable) return;
      // v2.6.2 — the program is sized to the channel count; rebuild after
      // a palette() that changed CH.
      if (gpuProgramCH !== CH) {
        if (!_gpuRebuildRenderProgram || !_gpuRebuildRenderProgram()) {
          gpuAvailable = false;
          return;
        }
      }
      gpuEnsureBuffers();
      const P = gpuPaintTexs.length;

      // v2.6 (T1 fix) — gate on useGpuSim too: after a fallback
      // (runs/liftBead/beading) the handle stays set but the CPU sim owns
      // the state; compositing the GPU textures then shows a stale frame.
      const useGpuSimComposite = !!(
        useGpuSim &&
        gpuSimHandle &&
        !gpuTextureTest &&
        !gpuWetTextureTest &&
        !gpuVelocityTextureTest
      );
      const simDebugTex = gpuTextureTest || gpuWetTextureTest || gpuVelocityTextureTest;

      // Pack the CPU state into the upload buffers — skipped when the sim
      // textures are composited directly (they'd go unread).
      // paint group p: (g+d) for channels 4p..4p+3; extra: (paperH, mask, wet, 0)
      if (!useGpuSimComposite || !gpuSimHandle) {
        for (const b of gpuPaintBufs) b.fill(0);
        for (let k = 0; k < CH; k++) {
          const buf = gpuPaintBufs[k >> 2], c = k & 3;
          const gk = g[k], dk = d[k];
          for (let i = 0; i < N; i++) buf[i * 4 + c] = gk[i] + dk[i];
        }
        for (let p = 0; p < P; p++) {
          gl.bindTexture(gl.TEXTURE_2D, gpuPaintTexs[p]);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RGBA, gl.FLOAT, gpuPaintBufs[p]);
        }
      }
      for (let i = 0; i < N; i++) {
        const j = i * 4;
        gpuExtraBuf[j] = paperH[i];
        gpuExtraBuf[j + 1] = mask[i];
        gpuExtraBuf[j + 2] = wet[i];
        // byte 3 stays 0 (Float32Array-initialized; nothing else writes it)
      }
      gl.bindTexture(gl.TEXTURE_2D, gpuExtraTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RGBA, gl.FLOAT, gpuExtraBuf);

      // Bind program + uniforms + draw the fullscreen quad
      gl.viewport(0, 0, GW, GH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(gpuProgram);
      if ((simDebugTex || useGpuSimComposite) && gpuSimHandle &&
          _gpuSimDebugLogs() && _gpuSimRenderLogCount < 12) {
        console.debug("[GPU-SIM] gpuRender binding sim texture", {
          mode: gpuVelocityTextureTest
            ? "velocity"
            : gpuWetTextureTest
              ? "wet"
              : useGpuSimComposite
                ? "composite"
                : "pigment",
        });
        _gpuSimRenderLogCount++;
      }
      // v2.6.2 — explicit unit allocation (the sampler set scales with P).
      let _unit = 0;
      const bindT = (loc, tex) => {
        gl.activeTexture(gl.TEXTURE0 + _unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (loc != null) gl.uniform1i(loc, _unit);
        _unit++;
      };
      for (let p = 0; p < P; p++) {
        let t;
        if ((gpuWetTextureTest || gpuVelocityTextureTest) && gpuSimHandle) {
          t = gpuSimHandle.getFluidTexture();
        } else if ((gpuTextureTest || useGpuSimComposite) && gpuSimHandle) {
          t = gpuSimHandle.getPigmentTexture(p);
        } else {
          t = gpuPaintTexs[p];
        }
        bindT(gpuUniforms["uPaint" + p], t);
      }
      if ((gpuTextureTest || useGpuSimComposite) && gpuSimHandle) {
        for (let p = 0; p < P; p++) {
          bindT(gpuUniforms["uDep" + p], gpuSimHandle.getDepositTexture(p));
        }
      }
      bindT(gpuUniforms.uExtra, gpuExtraTex);
      bindT(
        gpuUniforms.uFluid,
        (useGpuSimComposite || gpuWetTextureTest || gpuVelocityTextureTest) && gpuSimHandle
          ? gpuSimHandle.getFluidTexture()
          : gpuExtraTex,
      );
      bindT(
        gpuUniforms.uSimMask,
        useGpuSimComposite && gpuSimHandle && typeof gpuSimHandle.getMaskTexture === "function"
          ? gpuSimHandle.getMaskTexture()
          : gpuExtraTex,
      );
      // v2.4 — glaze layering: dried band groups — the GPU sim's own
      // textures when compositing from it, else the CPU bands uploaded.
      const _glazeRender = _layering === "glaze" && fBase !== null;
      if (_glazeRender) {
        const _h = useGpuSimComposite ? gpuSimHandle : null;
        const _hasSimBands = _h &&
          typeof _h.getFixedBaseTexture === "function" &&
          _h.getFixedBaseTexture(0);
        if (!_hasSimBands) _gpuUploadGlazeBands();
        for (let p = 0; p < P; p++) {
          bindT(
            gpuUniforms["uFixedBase" + p],
            _hasSimBands ? _h.getFixedBaseTexture(p) : gpuFixedBaseTexs[p],
          );
          bindT(
            gpuUniforms["uFixedTop" + p],
            _hasSimBands ? _h.getFixedTopTexture(p) : gpuFixedTopTexs[p],
          );
        }
      }
      gl.uniform1i(gpuUniforms.uGlaze, _glazeRender ? 1 : 0);
      gl.uniform3f(
        gpuUniforms.uPaper,
        PAPER_R_BASE,
        PAPER_G_BASE,
        PAPER_B_BASE,
      );
      gl.uniform1i(gpuUniforms.uMaskActive, maskActive ? 1 : 0);
      gl.uniform1i(gpuUniforms.uMaskTintVisible, _maskTintVisible ? 1 : 0);
      for (let k = 0; k < CH; k++) {
        const K = PIGMENTS[k].K, S = PIGMENTS[k].S;
        gl.uniform3f(gpuUniforms[`uPigK[${k}]`], K[0], K[1], K[2]);
        gl.uniform3f(gpuUniforms[`uPigS[${k}]`], S[0], S[1], S[2]);
      }
      gl.uniform1f(gpuUniforms.uDebugTint, gpuDebugTint ? 1.0 : 0.0);
      gl.uniform1f(gpuUniforms.uWetDarken, _wetDarken);
      gl.uniform1i(gpuUniforms.uSmokeTest, gpuSmokeTest ? 1 : 0);
      gl.uniform1i(gpuUniforms.uGpuTextureTest, gpuTextureTest ? 1 : 0);
      gl.uniform1i(gpuUniforms.uGpuWetTextureTest, gpuWetTextureTest ? 1 : 0);
      gl.uniform1i(
        gpuUniforms.uGpuVelocityTextureTest,
        gpuVelocityTextureTest ? 1 : 0,
      );
      gl.uniform1i(gpuUniforms.uGpuSimComposite, useGpuSimComposite ? 1 : 0);
      // v0.88 — edge fade. Per-axis fractions; 0 disables that axis.
      if (_edgeFadePixels > 0) {
        gl.uniform2f(
          gpuUniforms.uEdgeFadeFrac,
          _edgeFadePixels / GW,
          _edgeFadePixels / GH,
        );
      } else {
        gl.uniform2f(gpuUniforms.uEdgeFadeFrac, 0, 0);
      }
      gl.bindVertexArray(gpuVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);

      // Composite the GL canvas to the display canvas. Same drawImage path
      // the CPU render uses — keeps the display layer interchangeable.
      ctx.clearRect(0, 0, DISPLAY_W, DISPLAY_H);
      ctx.drawImage(glCanvas, 0, 0, DISPLAY_W, DISPLAY_H);
      // v0.86 — wetness heatmap overlay (no-op when disabled).
      _renderWetnessHeatmap();
    }

    // ============================================================
    // PIGMENT SWATCHES (v2 lib addition — extracted from v0.26.2)
    // Generates a row of real KM-rendered swatches into a target
    // element. Each swatch is a 56×56 <canvas> drawn through the
    // same kmReflect compositor the main render uses, so paper
    // texture, edge fade, and pigment color look the same as the
    // painted canvas. Click handlers update currentPigment and
    // dispatch a "pigmentchange" CustomEvent on the root element
    // so the host UI can react (highlight active, update cursor,
    // etc.) without the lib needing to know about its DOM.
    // ============================================================
    // PIGMENT SWATCHES — rendered with the actual KM compositor
    // ============================================================
    function buildPigmentSwatches(rootEl) {
      const root = rootEl;
      const pigmentsRoot = rootEl;
      // Idempotent — clear any existing children so calling this again
      // (e.g. after a paper-color change) replaces rather than appends.
      root.replaceChildren();
      PIGMENTS.forEach((p, idx) => {
        const wrap = document.createElement("div");
        wrap.className = "pigment" + (idx === currentPigment ? " active" : "");
        wrap.title = p.name;
        wrap.dataset.idx = idx;

        const swatchDiv = document.createElement("div");
        swatchDiv.className = "pigment-swatch";

        const sc = document.createElement("canvas");
        sc.width = 56;
        sc.height = 56;
        const sctx = sc.getContext("2d");
        const sd = sctx.createImageData(56, 56);
        // Render swatch using KM with varying thickness for a natural look
        for (let y = 0; y < 56; y++) {
          for (let x = 0; x < 56; x++) {
            const dx = x - 28,
              dy = y - 28;
            const d2 = dx * dx + dy * dy;
            if (d2 > 28 * 28) {
              const j = (y * 56 + x) * 4;
              sd.data[j] = 0;
              sd.data[j + 1] = 0;
              sd.data[j + 2] = 0;
              sd.data[j + 3] = 0;
              continue;
            }
            // Thickness varies a bit across the swatch — thicker bottom, thinner top
            const grad = 1 - (y / 56) * 0.4;
            const speckle = 0.85 + 0.3 * smoothNoise(x * 0.3, y * 0.3);
            const xk = 1.1 * grad * speckle;
            const R = kmReflect(p.K[0], p.S[0], xk, PAPER_R_BASE);
            const G = kmReflect(p.K[1], p.S[1], xk, PAPER_G_BASE);
            const B = kmReflect(p.K[2], p.S[2], xk, PAPER_B_BASE);
            const j = (y * 56 + x) * 4;
            sd.data[j] = R * 255;
            sd.data[j + 1] = G * 255;
            sd.data[j + 2] = B * 255;
            sd.data[j + 3] = 255;
          }
        }
        sctx.putImageData(sd, 0, 0);
        swatchDiv.appendChild(sc);

        const lbl = document.createElement("div");
        lbl.className = "pigment-label";
        // Two-line label: short name
        const parts = p.name.split(" ");
        lbl.innerHTML = parts.join("<br>");

        wrap.appendChild(swatchDiv);
        wrap.appendChild(lbl);

        wrap.addEventListener("click", () => {
          currentPigment = idx;
          document
            .querySelectorAll(".pigment")
            .forEach((el) => el.classList.remove("active"));
          wrap.classList.add("active");
          pigmentsRoot.dispatchEvent(
            new CustomEvent("pigmentchange", {
              detail: { pigment: currentPigment },
            }),
          );
        });

        root.appendChild(wrap);
      });

      // Water swatch — not a pigment but a tool that adds wetness + pressure
      // and lifts a fraction of deposited pigment back into suspension.
      // Rendered as bare paper with a subtle cool tint (suggesting wet
      // paper) and the same speckle as the pigment swatches.
      {
        const wrap = document.createElement("div");
        wrap.className =
          "pigment" + (currentPigment === WATER_INDEX ? " active" : "");
        wrap.title = "Water — wets the paper and lifts pigment, no color added";
        wrap.dataset.idx = WATER_INDEX;

        const swatchDiv = document.createElement("div");
        swatchDiv.className = "pigment-swatch";

        const sc = document.createElement("canvas");
        sc.width = 56;
        sc.height = 56;
        const sctx = sc.getContext("2d");
        const sd = sctx.createImageData(56, 56);
        for (let y = 0; y < 56; y++) {
          for (let x = 0; x < 56; x++) {
            const dx = x - 28,
              dy = y - 28;
            const d2 = dx * dx + dy * dy;
            const j = (y * 56 + x) * 4;
            if (d2 > 28 * 28) {
              sd.data[j] = 0;
              sd.data[j + 1] = 0;
              sd.data[j + 2] = 0;
              sd.data[j + 3] = 0;
              continue;
            }
            const speckle = 0.92 + 0.12 * smoothNoise(x * 0.3, y * 0.3);
            // Wet paper looks slightly darker and a touch cooler than dry paper.
            // Use the same paper base color so the swatch matches its surroundings,
            // then nudge it toward blue-gray.
            const grad = 0.94 - (y / 56) * 0.04; // mild top-to-bottom shading
            const R = PAPER_R_BASE * speckle * grad * 0.94;
            const G = PAPER_G_BASE * speckle * grad * 0.96;
            const B = PAPER_B_BASE * speckle * grad * 1.02;
            sd.data[j] = Math.min(255, R * 255);
            sd.data[j + 1] = Math.min(255, G * 255);
            sd.data[j + 2] = Math.min(255, B * 255);
            sd.data[j + 3] = 255;
          }
        }
        sctx.putImageData(sd, 0, 0);
        swatchDiv.appendChild(sc);

        const lbl = document.createElement("div");
        lbl.className = "pigment-label";
        lbl.innerHTML = "Water";

        wrap.appendChild(swatchDiv);
        wrap.appendChild(lbl);

        wrap.addEventListener("click", () => {
          currentPigment = WATER_INDEX;
          document
            .querySelectorAll(".pigment")
            .forEach((el) => el.classList.remove("active"));
          wrap.classList.add("active");
          pigmentsRoot.dispatchEvent(
            new CustomEvent("pigmentchange", {
              detail: { pigment: currentPigment },
            }),
          );
        });

        root.appendChild(wrap);
      }

      // Lift swatch — subtractive brush. Rendered as paper with a slightly
      // brighter center (the "absorbed spot" left by a tissue blot) and a
      // gentle warm tint, so it visually contrasts the water swatch's cool
      // tint and reads as removal rather than addition.
      {
        const wrap = document.createElement("div");
        wrap.className =
          "pigment" + (currentPigment === LIFT_INDEX ? " active" : "");
        wrap.title =
          "Lift — removes pigment from the paper, water level unchanged";
        wrap.dataset.idx = LIFT_INDEX;

        const swatchDiv = document.createElement("div");
        swatchDiv.className = "pigment-swatch";

        const sc = document.createElement("canvas");
        sc.width = 56;
        sc.height = 56;
        const sctx = sc.getContext("2d");
        const sd = sctx.createImageData(56, 56);
        for (let y = 0; y < 56; y++) {
          for (let x = 0; x < 56; x++) {
            const dx = x - 28,
              dy = y - 28;
            const d2 = dx * dx + dy * dy;
            const j = (y * 56 + x) * 4;
            if (d2 > 28 * 28) {
              sd.data[j] = 0;
              sd.data[j + 1] = 0;
              sd.data[j + 2] = 0;
              sd.data[j + 3] = 0;
              continue;
            }
            const speckle = 0.92 + 0.12 * smoothNoise(x * 0.3, y * 0.3);
            const dist = Math.sqrt(d2) / 28;
            // Brighter near center, gently dimmer near edge — like the
            // lighter spot a blotted tissue leaves on a wet wash.
            const liftBright = 1.04 - 0.06 * dist;
            const R = PAPER_R_BASE * speckle * liftBright;
            const G = PAPER_G_BASE * speckle * liftBright * 0.99;
            const B = PAPER_B_BASE * speckle * liftBright * 0.96; // slight warm
            sd.data[j] = Math.min(255, R * 255);
            sd.data[j + 1] = Math.min(255, G * 255);
            sd.data[j + 2] = Math.min(255, B * 255);
            sd.data[j + 3] = 255;
          }
        }
        sctx.putImageData(sd, 0, 0);
        swatchDiv.appendChild(sc);

        const lbl = document.createElement("div");
        lbl.className = "pigment-label";
        lbl.innerHTML = "Lift";

        wrap.appendChild(swatchDiv);
        wrap.appendChild(lbl);

        wrap.addEventListener("click", () => {
          currentPigment = LIFT_INDEX;
          document
            .querySelectorAll(".pigment")
            .forEach((el) => el.classList.remove("active"));
          wrap.classList.add("active");
          pigmentsRoot.dispatchEvent(
            new CustomEvent("pigmentchange", {
              detail: { pigment: currentPigment },
            }),
          );
        });

        root.appendChild(wrap);
      }

      // Rainbow swatch — horizontal sweep through the three pigments
      // using the same KM math that paintAt's rainbow branch will deposit.
      // Shows rose at the left edge through yellow in the middle to blue
      // at the right edge; the blue→rose wrap part of the cycle is not
      // drawn here since the user can already see all three primaries.
      {
        const wrap = document.createElement("div");
        wrap.className =
          "pigment" + (currentPigment === RAINBOW_INDEX ? " active" : "");
        wrap.title = "Rainbow — cycles rose → yellow → blue → rose over 2.25s";
        wrap.dataset.idx = RAINBOW_INDEX;

        const swatchDiv = document.createElement("div");
        swatchDiv.className = "pigment-swatch";

        const sc = document.createElement("canvas");
        sc.width = 56;
        sc.height = 56;
        const sctx = sc.getContext("2d");
        const sd = sctx.createImageData(56, 56);
        for (let y = 0; y < 56; y++) {
          for (let x = 0; x < 56; x++) {
            const dx = x - 28,
              dy = y - 28;
            const d2 = dx * dx + dy * dy;
            const j = (y * 56 + x) * 4;
            if (d2 > 28 * 28) {
              sd.data[j] = 0;
              sd.data[j + 1] = 0;
              sd.data[j + 2] = 0;
              sd.data[j + 3] = 0;
              continue;
            }
            // v2.6.1 — sweep every channel hand-off across the swatch
            // width (the wrap back to channel 0 is not drawn). At any x,
            // at most two adjacent channels have weight, so interpolate
            // between that pair directly; at CH === 3 this reproduces the
            // old rose → yellow → blue sweep bitwise, and it no longer
            // crashes at CH < 3 or ignores channels past 2.
            const frac = x / 55; // 0..1 across width
            let Pa, Pb, f;
            if (CH === 1) {
              Pa = PIGMENTS[0]; Pb = PIGMENTS[0]; f = 0;
            } else {
              const pos = frac * (CH - 1);
              let seg = Math.floor(pos);
              if (seg > CH - 2) seg = CH - 2;
              f = pos - seg;
              Pa = PIGMENTS[seg];
              Pb = PIGMENTS[seg + 1];
            }
            const w0 = 1 - f;
            const Kr = Pa.K[0] * w0 + Pb.K[0] * f;
            const Kg = Pa.K[1] * w0 + Pb.K[1] * f;
            const Kb = Pa.K[2] * w0 + Pb.K[2] * f;
            const Sr = Pa.S[0] * w0 + Pb.S[0] * f;
            const Sg = Pa.S[1] * w0 + Pb.S[1] * f;
            const Sb = Pa.S[2] * w0 + Pb.S[2] * f;
            // Slight thickness variation by y for an organic swatch feel,
            // matching the speckle treatment of the pigment swatches.
            const thickness = 0.55 + 0.4 * smoothNoise(x * 0.3, y * 0.3);
            const R = kmReflect(Kr, Sr, thickness, PAPER_R_BASE);
            const G = kmReflect(Kg, Sg, thickness, PAPER_G_BASE);
            const B = kmReflect(Kb, Sb, thickness, PAPER_B_BASE);
            sd.data[j] = Math.min(255, Math.max(0, R * 255));
            sd.data[j + 1] = Math.min(255, Math.max(0, G * 255));
            sd.data[j + 2] = Math.min(255, Math.max(0, B * 255));
            sd.data[j + 3] = 255;
          }
        }
        sctx.putImageData(sd, 0, 0);
        swatchDiv.appendChild(sc);

        const lbl = document.createElement("div");
        lbl.className = "pigment-label";
        lbl.innerHTML = "Rainbow";

        wrap.appendChild(swatchDiv);
        wrap.appendChild(lbl);

        wrap.addEventListener("click", () => {
          currentPigment = RAINBOW_INDEX;
          document
            .querySelectorAll(".pigment")
            .forEach((el) => el.classList.remove("active"));
          wrap.classList.add("active");
          pigmentsRoot.dispatchEvent(
            new CustomEvent("pigmentchange", {
              detail: { pigment: currentPigment },
            }),
          );
        });

        root.appendChild(wrap);
      }

      // Masking-fluid swatch (v0.13). Painted on first to reserve paper —
      // any subsequent pigment/water/lift skips masked cells. Rendered as
      // a pale yellow blob with a darker yellow speckled rim to match the
      // visual appearance of real masking fluid (which is typically a
      // yellowish-amber liquid latex). Active state still picks it up via
      // the .active class so the user can see which brush is selected.
      {
        const wrap = document.createElement("div");
        wrap.className =
          "pigment" + (currentPigment === MASK_INDEX ? " active" : "");
        wrap.title =
          'Mask — paints masking fluid that reserves paper from any subsequent painting. Remove with the "Remove mask" button.';
        wrap.dataset.idx = MASK_INDEX;

        const swatchDiv = document.createElement("div");
        swatchDiv.className = "pigment-swatch";

        const sc = document.createElement("canvas");
        sc.width = 56;
        sc.height = 56;
        const sctx = sc.getContext("2d");
        const sd = sctx.createImageData(56, 56);
        for (let y = 0; y < 56; y++) {
          for (let x = 0; x < 56; x++) {
            const dx = x - 28,
              dy = y - 28;
            const d2 = dx * dx + dy * dy;
            const j = (y * 56 + x) * 4;
            if (d2 > 28 * 28) {
              sd.data[j] = 0;
              sd.data[j + 1] = 0;
              sd.data[j + 2] = 0;
              sd.data[j + 3] = 0;
              continue;
            }
            // Soft pale-yellow with darker speckle around the edge ring.
            // The speckle helps it read as a special/non-pigment tool
            // similar to how Water and Lift have textured appearances.
            const speckle = 0.9 + 0.18 * smoothNoise(x * 0.32, y * 0.32);
            const dist = Math.sqrt(d2);
            const edgeRing = dist > 22 ? (dist - 22) / 6 : 0; // 0 inner, 1 outer
            // Blend pale yellow (center) → darker amber-yellow (edge)
            const R = (0.96 - edgeRing * 0.1) * speckle;
            const G = (0.9 - edgeRing * 0.14) * speckle;
            const B = (0.55 - edgeRing * 0.22) * speckle;
            sd.data[j] = Math.min(255, R * 255);
            sd.data[j + 1] = Math.min(255, G * 255);
            sd.data[j + 2] = Math.min(255, B * 255);
            sd.data[j + 3] = 255;
          }
        }
        sctx.putImageData(sd, 0, 0);
        swatchDiv.appendChild(sc);

        const lbl = document.createElement("div");
        lbl.className = "pigment-label";
        lbl.innerHTML = "Mask";

        wrap.appendChild(swatchDiv);
        wrap.appendChild(lbl);

        wrap.addEventListener("click", () => {
          currentPigment = MASK_INDEX;
          document
            .querySelectorAll(".pigment")
            .forEach((el) => el.classList.remove("active"));
          wrap.classList.add("active");
          pigmentsRoot.dispatchEvent(
            new CustomEvent("pigmentchange", {
              detail: { pigment: currentPigment },
            }),
          );
        });

        root.appendChild(wrap);
      }
    }

    // ============================================================
    // PAPER WETNESS PRESETS (v2 lib addition)
    // ============================================================
    // Five named presets mapping to evaporation-rate multipliers.
    // Default ("wetOnWet") applied at init below.
    const EVAP_PRESETS = {
      flooded: 1, // half-life ~9.5s — pooled water, dramatic blooms
      wetOnWet: 3, // half-life ~3.2s — soft Curtis-style bleed
      damp: 8, // half-life ~1.2s — edges firmer, controlled
      dryBrush: 18, // half-life ~0.5s — granular, paint sits in place
      boneDry: 50, // half-life ~0.2s — almost dry-on-paper
    };
    function setEvaporationMult(mult) {
      if (!isFinite(mult) || mult < 0.1) mult = 0.1;
      if (mult > 200) mult = 200;
      evaporationRate = Math.pow(0.9988, mult);
    }
    function applyEvapPreset(presetName) {
      const mult = EVAP_PRESETS[presetName];
      if (mult === undefined) return false;
      setEvaporationMult(mult);
      return true;
    }

    // ============================================================
    // TEXT PAINTING (v2 lib addition)
    // ============================================================
    const TEXT_FONT_SIZE = 84;
    const TEXT_SAMPLE_STEP = 4;
    const TEXT_PAINT_STRENGTH = 0.4;

    function paintText(text, opts) {
      if (!text) return 0;
      opts = opts || {};
      const fontSize = opts.fontSize || TEXT_FONT_SIZE;
      const sampleStep = opts.sampleStep || TEXT_SAMPLE_STEP;
      const strength = opts.strength || TEXT_PAINT_STRENGTH;
      // v1.9.2 — resolve pigment names ("blue", "rose", …) to indices, as
      // the resolver's own doc comment always promised for paintText. The
      // raw string previously reached paintAt and threw on the first stamp,
      // so paintText with a named pigment painted nothing.
      const pigment = _resolvePigmentOption(
        opts.pigment !== undefined ? opts.pigment : currentPigment);
      const centerGX = opts.x !== undefined ? opts.x : GW * 0.5;
      const centerGY = opts.y !== undefined ? opts.y : GH * 0.5;

      const tmp = document.createElement("canvas");
      const tctx = tmp.getContext("2d");
      const fontSpec = "bold " + fontSize + "px Georgia, serif";
      tctx.font = fontSpec;
      const metrics = tctx.measureText(text);
      const padX = Math.ceil(fontSize * 0.1);
      const padY = Math.ceil(fontSize * 0.1);
      const w = Math.max(1, Math.ceil(metrics.width) + padX * 2);
      const h = Math.ceil(fontSize * 1.4) + padY * 2;
      tmp.width = w;
      tmp.height = h;
      tctx.font = fontSpec;
      tctx.textBaseline = "middle";
      tctx.fillStyle = "#000";
      tctx.fillText(text, padX, h * 0.5);

      const img = tctx.getImageData(0, 0, w, h).data;
      const rect = canvas.getBoundingClientRect();
      const pxToGridRadius = (GW / rect.width) * 0.5;
      const brushPx = sampleStep * 1.6;

      markCanvasActive();

      const startX = centerGX - w * 0.5;
      const startY = centerGY - h * 0.5;
      let painted = 0;
      for (let py = 0; py < h; py += sampleStep) {
        for (let px = 0; px < w; px += sampleStep) {
          const idx = (py * w + px) * 4;
          if (img[idx + 3] < 128) continue;
          const gx = startX + px;
          const gy = startY + py;
          if (gx < 0 || gx >= GW || gy < 0 || gy >= GH) continue;
          paintAt(gx, gy, brushPx * pxToGridRadius, pigment, strength);
          painted++;
        }
      }
      return painted;
    }

    // ============================================================
    // RASTER IMAGE PAINTING (v0.49)
    // ============================================================
    // paintImage(source, opts?) — sample pixels from a raster image and
    // stamp watercolor paint based on their colors. Each pixel decomposes
    // into a rose+yellow+blue mix via the same CMY algorithm as
    // approximateColor in traceSVG. Sample spacing scales with brush
    // radius (same logic as the SVG outline trace v0.47 fix), so a small
    // brush yields many tight samples and a large brush yields few wide
    // ones.
    //
    // source can be:
    //   - File / Blob (from <input type="file">)
    //   - HTMLImageElement (already loaded or loading)
    //   - URL string (e.g. '/path/to/photo.jpg' or data: URL)
    //
    // Returns Promise<number> resolving to the count of stamps painted.
    // Loading is async (Image.onload waits for decode); the actual
    // painting is synchronous once the image is decoded — like fillInstant
    // for SVG, the whole image appears in one frame rather than animating.
    //
    // opts (all optional):
    //   brushSize:      display pixels — drives sample spacing. Default = active brush.
    //   strength:       stamp strength 0..1. Default = active pressure.
    //   pigment:        fallback for fully-transparent/skipped pixels (rare). Default = active.
    //   alphaThreshold: 0..1, pixels below this skip. Default 0.05.
    //   density:        multiplier on sample spacing. <1 = denser (slower, more accurate),
    //                   >1 = sparser. Default 1.
    //   flipY:          mirror the image vertically. Default false.
    //   maxStamps:      hard cap on stamps to prevent runaway sampling on huge images.
    //                   Default 20000. Step is auto-adjusted upward to fit.
    //
    // Notes on color:
    //   - White pixels (R=G=B=1) decompose to weights [0,0,0] → no paint.
    //     Photo backgrounds that are pure white naturally vanish, leaving
    //     the subject. Most photos have off-white backgrounds though, so
    //     expect a faint wash anywhere.
    //   - Dark pixels (R=G=B=0) decompose to [1,1,1] → all three pigments
    //     at max → muddy dark. Photo blacks land as deep watercolor blacks
    //     (mixed, not opaque).
    //   - Saturated colors decompose intuitively: red → rose+yellow,
    //     green → yellow+blue, etc.
    //
    // Performance: the synchronous stamp pass calls paintAt up to 3× per
    // sample (one per non-zero pigment weight). With default settings on
    // a 1024×768 photo, that's ~12k samples × ~2 calls = ~24k paintAt
    // calls — runs in well under a second. The maxStamps cap prevents
    // pathological cases (tiny brush + huge image) from freezing the UI.

    function _loadImageSource(source) {
      // v0.49 fix — reject with descriptive Error objects, not raw Event
      // instances. Browsers don't put anything useful on the error event
      // for Image, so the catch site got "[object Event]" which gave the
      // user nothing to act on. Now we construct an Error with the source
      // info we have (File name, MIME type, size) so the message actually
      // points at the problem — typically HEIC / TIFF / RAW formats the
      // browser can't decode, or a corrupted file.
      function describeSource(src) {
        if (typeof src === "string") {
          return src.length > 80 ? src.slice(0, 77) + "..." : src;
        }
        if (typeof Blob !== "undefined" && src instanceof Blob) {
          const parts = [];
          if (src.name) parts.push(src.name);
          if (src.type) parts.push(src.type);
          if (typeof src.size === "number") parts.push(src.size + " bytes");
          return parts.length ? parts.join(", ") : "Blob";
        }
        if (
          typeof HTMLImageElement !== "undefined" &&
          src instanceof HTMLImageElement
        ) {
          return src.src || "HTMLImageElement";
        }
        return String(src);
      }

      // Already-loaded image element → reuse directly
      if (
        typeof HTMLImageElement !== "undefined" &&
        source instanceof HTMLImageElement
      ) {
        if (source.complete && source.naturalWidth > 0)
          return Promise.resolve(source);
        return new Promise((resolve, reject) => {
          source.addEventListener("load", () => resolve(source), {
            once: true,
          });
          source.addEventListener(
            "error",
            () => {
              reject(new Error("Image load failed: " + describeSource(source)));
            },
            { once: true },
          );
        });
      }
      // File or Blob → object URL + Image
      const isBlob = typeof Blob !== "undefined" && source instanceof Blob;
      const isFile = typeof File !== "undefined" && source instanceof File;
      if (isBlob || isFile) {
        // If the MIME type is set and clearly not an image, fail fast with
        // a helpful message instead of letting the browser fail silently.
        if (source.type && !source.type.startsWith("image/")) {
          return Promise.reject(
            new Error(
              "Not an image file: " +
                describeSource(source) +
                " — paintImage accepts JPEG, PNG, WebP, GIF, AVIF (and SVG for browsers that decode it as a raster).",
            ),
          );
        }
        let url;
        try {
          url = URL.createObjectURL(source);
        } catch (e) {
          return Promise.reject(
            new Error(
              "Failed to create object URL for " +
                describeSource(source) +
                ": " +
                e.message,
            ),
          );
        }
        const img = new Image();
        return new Promise((resolve, reject) => {
          img.addEventListener(
            "load",
            () => {
              URL.revokeObjectURL(url);
              if (img.naturalWidth === 0 || img.naturalHeight === 0) {
                reject(
                  new Error(
                    "Image decoded with zero dimensions: " +
                      describeSource(source) +
                      " — file may be corrupted, or the browser cannot decode this format " +
                      "(HEIC / HEIF on some browsers, TIFF, RAW formats, etc.).",
                  ),
                );
                return;
              }
              resolve(img);
            },
            { once: true },
          );
          img.addEventListener(
            "error",
            () => {
              URL.revokeObjectURL(url);
              reject(
                new Error(
                  "Image decode failed: " +
                    describeSource(source) +
                    " — file may be corrupted, or the browser cannot decode this format " +
                    "(common culprits: HEIC / HEIF on some browsers, TIFF, RAW formats).",
                ),
              );
            },
            { once: true },
          );
          img.src = url;
        });
      }
      // String → URL or data URL
      if (typeof source === "string") {
        const img = new Image();
        // crossOrigin so we can read pixels from cross-origin URLs (server
        // must send CORS headers; data: URLs and same-origin always work).
        if (!source.startsWith("data:")) img.crossOrigin = "anonymous";
        return new Promise((resolve, reject) => {
          img.addEventListener(
            "load",
            () => {
              if (img.naturalWidth === 0 || img.naturalHeight === 0) {
                reject(
                  new Error(
                    "Image decoded with zero dimensions: " +
                      describeSource(source),
                  ),
                );
                return;
              }
              resolve(img);
            },
            { once: true },
          );
          img.addEventListener(
            "error",
            () => {
              // Distinguish CORS failures from network/decode failures by
              // probing fetch — fetch surfaces the real reason where Image
              // collapses everything into a generic error event.
              let hint = "";
              if (!source.startsWith("data:") && source.startsWith("http")) {
                hint =
                  " (possible causes: network failure, 404, or cross-origin without CORS headers)";
              }
              reject(
                new Error(
                  "Image load failed: " + describeSource(source) + hint,
                ),
              );
            },
            { once: true },
          );
          img.src = source;
        });
      }
      return Promise.reject(
        new Error(
          "paintImage: unsupported source type " +
            Object.prototype.toString.call(source) +
            " — expected File, Blob, HTMLImageElement, or URL string",
        ),
      );
    }

    function paintImage(source, opts) {
      opts = opts || {};
      return _loadImageSource(source).then((img) => {
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        if (!iw || !ih) return 0;

        // Draw into off-screen canvas at native resolution and read pixels
        const off = document.createElement("canvas");
        off.width = iw;
        off.height = ih;
        const ctx = off.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        let pxData;
        try {
          pxData = ctx.getImageData(0, 0, iw, ih).data;
        } catch (e) {
          // Tainted canvas (cross-origin without CORS). Can't read pixels.
          console.warn("paintImage: cannot read pixels (tainted canvas?)", e);
          return 0;
        }

        // Aspect-fit into the active painting area, matching the SVG loader's
        // SVG_TRACE_FIT (70% — leaves a comfortable border so paint can
        // bleed without clipping).
        const fitFraction = SVG_TRACE_FIT;
        const fitScale = Math.min(
          (GW * fitFraction) / iw,
          (GH * fitFraction) / ih,
        );
        const drawW = iw * fitScale;
        const drawH = ih * fitScale;
        const offsetX = (GW - drawW) * 0.5;
        const offsetY = (GH - drawH) * 0.5;

        // Sample step in image pixels. We want stamps spaced at ~0.85 *
        // brushRadius in GRID cells, then convert that to image-pixel
        // spacing via fitScale (grid_cells_per_image_pixel).
        const brushPx =
          opts.brushSize !== undefined ? +opts.brushSize : brushSize;
        const brushR = brushPx / 2 / SCALE;
        const density = opts.density !== undefined ? +opts.density : 1;
        const targetStepGrid = Math.max(0.5, brushR * 0.85 * density);
        let stepPx = Math.max(1, Math.round(targetStepGrid / fitScale));

        // Cap total stamps: if the image+step combo would produce too many,
        // step up the spacing until we're under the cap. Protects against
        // huge images × tiny brushes locking up the UI.
        const maxStamps =
          opts.maxStamps !== undefined ? +opts.maxStamps : 20000;
        const cols0 = Math.ceil(iw / stepPx);
        const rows0 = Math.ceil(ih / stepPx);
        if (cols0 * rows0 > maxStamps) {
          const ratio = Math.sqrt((cols0 * rows0) / maxStamps);
          stepPx = Math.max(1, Math.round(stepPx * ratio));
        }

        const fallbackPigment =
          opts.pigment !== undefined
            ? _resolvePigmentOption(opts.pigment)
            : currentPigment;
        const strength =
          opts.strength !== undefined ? +opts.strength : _brushPressure;
        const alphaThresh =
          ((opts.alphaThreshold !== undefined ? +opts.alphaThreshold : 0.05) *
            255) |
          0;
        const flipY = opts.flipY === true;
        const flipX = opts.flipX === true;

        markCanvasActive();
        const stampState = {
          brushR: brushR,
          strength: strength,
          pigment: fallbackPigment,
        };

        let stamps = 0;
        for (let py = 0; py < ih; py += stepPx) {
          // Center the sample within its block to reduce aliasing
          const sy = Math.min(ih - 1, py + (stepPx >> 1));
          const dyy = flipY ? ih - 1 - sy : sy;
          const rowBase = dyy * iw;
          const gy = offsetY + sy * fitScale;
          if (gy < 0 || gy >= GH) continue;
          for (let px = 0; px < iw; px += stepPx) {
            const sx = Math.min(iw - 1, px + (stepPx >> 1));
            const dxx = flipX ? iw - 1 - sx : sx;
            const i = (rowBase + dxx) * 4;
            const a = pxData[i + 3];
            if (a < alphaThresh) continue;
            const r = pxData[i] / 255;
            const g = pxData[i + 1] / 255;
            const b = pxData[i + 2] / 255;
            const weights = _rgbToPigmentMix([r, g, b]);
            // Skip pure-white pixels — all weights zero, no paint deposited
            if (weights[0] < 0.005 && weights[1] < 0.005 && weights[2] < 0.005)
              continue;
            const gx = offsetX + sx * fitScale;
            if (gx < 0 || gx >= GW) continue;
            // Alpha factor lets semi-transparent pixels deposit less paint
            const alphaFactor = a / 255;
            // Reuse the SVG paint helper for consistent multi-stamp dispatch
            _paintSvgPoint(
              { x: gx, y: gy, paint: { type: "mix", weights: weights } },
              {
                brushR: brushR,
                strength: strength * alphaFactor,
                pigment: fallbackPigment,
              },
            );
            stamps++;
          }
        }
        return stamps;
      });
    }

    const SVG_TRACE_FIT = 0.7;
    const SVG_POINTS_PER_FRAME = 10;
    const SVG_SAMPLE_DENSITY_CELLS = 2.0;
    const SVG_TRACE_STRENGTH = 0.42;
    const SVG_TRACE_BRUSH_PX = 9;

    let svgTraceState = null;

    function pathStringFromSvgElement(el) {
      const tag = el.tagName.toLowerCase();
      if (tag === "path") return el.getAttribute("d") || "";
      if (tag === "line") {
        const x1 = el.getAttribute("x1") || 0,
          y1 = el.getAttribute("y1") || 0;
        const x2 = el.getAttribute("x2") || 0,
          y2 = el.getAttribute("y2") || 0;
        return "M" + x1 + " " + y1 + " L" + x2 + " " + y2;
      }
      if (tag === "polyline" || tag === "polygon") {
        const pts = (el.getAttribute("points") || "")
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        if (pts.length < 4) return "";
        let d = "M" + pts[0] + " " + pts[1];
        for (let i = 2; i + 1 < pts.length; i += 2) {
          d += " L" + pts[i] + " " + pts[i + 1];
        }
        if (tag === "polygon") d += " Z";
        return d;
      }
      if (tag === "rect") {
        const x = +(el.getAttribute("x") || 0);
        const y = +(el.getAttribute("y") || 0);
        const w = +(el.getAttribute("width") || 0);
        const h = +(el.getAttribute("height") || 0);
        return "M" + x + " " + y + " h" + w + " v" + h + " h" + -w + " Z";
      }
      if (tag === "circle") {
        const cx = +(el.getAttribute("cx") || 0);
        const cy = +(el.getAttribute("cy") || 0);
        const r = +(el.getAttribute("r") || 0);
        return (
          "M" +
          (cx - r) +
          " " +
          cy +
          " a" +
          r +
          "," +
          r +
          " 0 1,0 " +
          2 * r +
          ",0" +
          " a" +
          r +
          "," +
          r +
          " 0 1,0 " +
          -2 * r +
          ",0"
        );
      }
      if (tag === "ellipse") {
        const cx = +(el.getAttribute("cx") || 0);
        const cy = +(el.getAttribute("cy") || 0);
        const rx = +(el.getAttribute("rx") || 0);
        const ry = +(el.getAttribute("ry") || 0);
        return (
          "M" +
          (cx - rx) +
          " " +
          cy +
          " a" +
          rx +
          "," +
          ry +
          " 0 1,0 " +
          2 * rx +
          ",0" +
          " a" +
          rx +
          "," +
          ry +
          " 0 1,0 " +
          -2 * rx +
          ",0"
        );
      }
      return "";
    }

    // v0.28 — Pigment-name resolution shared between traceSVG, paintText,
    // and any other API path that wants to accept a string or numeric
    // pigment indicator. Returns a numeric index or throws on unknown
    // names. Recognizes the same string set as the pigment() API:
    //   'rose', 'yellow', 'blue', 'cerulean' (alias), 'rainbow',
    //   'water', 'lift', 'mask'.
    function _resolvePigmentOption(p) {
      if (typeof p === "number") return p | 0;
      if (typeof p !== "string") return currentPigment;
      const name = p.toLowerCase();
      const named = {
        water: WATER_INDEX,
        lift: LIFT_INDEX,
        rainbow: RAINBOW_INDEX,
        mask: MASK_INDEX,
        paper: PAPER_INDEX,
        rose: 0,
        yellow: 1,
        blue: 2,
        cerulean: 2,
      };
      if (name in named) return named[name];
      throw new Error("Unknown pigment: " + p);
    }

    // v0.41 — Map an SVG color string to a pigment index. Standard
    // "chroma-key" colors used by SVG authors to declare pigment per
    // element / per path; unrecognized colors return null so the caller
    // can fall back to opts.pigment or the active brush.
    //
    //   rose    = #FF0000 (pure red)         → 0
    //   yellow  = #FFFF00 (pure yellow)      → 1
    //   blue    = #0000FF (pure blue)        → 2
    //   mask    = #00FF00 (pure green)       → MASK_INDEX
    //   rainbow = #FF00FF (pure magenta)     → RAINBOW_INDEX
    //
    // v0.43 — Refactored to share parsing with _parseSvgColor (the more
    // permissive parser used by the approximation path). Same strict
    // match semantics: only the exact pure primaries return a pigment
    // index; anything else returns null.
    //
    // v0.80 — Also recognize the K-M rendered hex values of each pigment
    // at typical wash thickness (x=1.0 over white paper). These are the
    // colors a designer would copy from the docs to mean "draw this in
    // quinacridone rose / hansa yellow / cerulean blue" — natural to
    // reach for, but they don't match any chroma-key. Now they do.
    //   #A50E53 → quinacridone rose
    //   #E3AF08 → hansa yellow
    //   #108BA0 → cerulean blue
    function _colorToPigment(color) {
      const rgb = _parseSvgColor(color);
      if (rgb === null) return null;
      // Round to 0..255 ints and check for the exact trigger primaries.
      const r = Math.round(rgb[0] * 255);
      const g = Math.round(rgb[1] * 255);
      const b = Math.round(rgb[2] * 255);
      if (r === 255 && g === 0 && b === 0) return 0; // rose (chroma-key)
      if (r === 255 && g === 255 && b === 0) return 1; // yellow (chroma-key)
      if (r === 0 && g === 0 && b === 255) return 2; // blue (chroma-key)
      if (r === 0 && g === 255 && b === 0) return MASK_INDEX; // mask
      if (r === 255 && g === 0 && b === 255) return RAINBOW_INDEX; // rainbow
      // v0.80 — pigment-rendered triggers (K-M at x=1.0 over white)
      if (r === 0xa5 && g === 0x0e && b === 0x53) return 0; // quinacridone rose
      if (r === 0xe3 && g === 0xaf && b === 0x08) return 1; // hansa yellow
      if (r === 0x10 && g === 0x8b && b === 0xa0) return 2; // cerulean blue
      return null;
    }

    // v0.43 — Parse a CSS/SVG color string into [r, g, b] components in
    // 0..1, or null if unparseable. Supports:
    //   - 3-digit hex:  #F00
    //   - 6-digit hex:  #FF0000
    //   - rgb(r,g,b):   absolute 0..255 OR percentages
    //   - rgba(...):    alpha ignored
    //   - named colors: a curated subset covering common usage
    // Returns null for 'none', 'transparent', empty, null, or unrecognized.
    //
    // Named colors omit the trigger set (red/yellow/blue/lime/magenta/
    // fuchsia) since those go through _colorToPigment for trigger handling
    // first. If approximation reaches here with one of those names, the
    // caller should already have intercepted it.
    function _parseSvgColor(c) {
      if (!c || typeof c !== "string") return null;
      let s = c.trim().toLowerCase();
      if (!s || s === "none" || s === "transparent" || s === "currentcolor") {
        return null;
      }
      // 3-digit hex
      let m = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
      if (m)
        return [
          parseInt(m[1] + m[1], 16) / 255,
          parseInt(m[2] + m[2], 16) / 255,
          parseInt(m[3] + m[3], 16) / 255,
        ];
      // 6-digit hex
      m = s.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/);
      if (m)
        return [
          parseInt(m[1], 16) / 255,
          parseInt(m[2], 16) / 255,
          parseInt(m[3], 16) / 255,
        ];
      // rgb() or rgba() — absolute (0..255) or percentage; alpha ignored.
      // Accepts both comma and whitespace-separated forms.
      m = s.match(
        /^rgba?\s*\(\s*([\d.]+)\s*(%?)[\s,]+([\d.]+)\s*(%?)[\s,]+([\d.]+)\s*(%?)(?:[\s,]+[\d.]+\s*%?)?\s*\)$/,
      );
      if (m) {
        const parse = (v, isPct) => {
          const n = parseFloat(v);
          if (!isFinite(n)) return null;
          return isPct ? n / 100 : n / 255;
        };
        const r = parse(m[1], m[2] === "%");
        const g = parse(m[3], m[4] === "%");
        const b = parse(m[5], m[6] === "%");
        if (r === null || g === null || b === null) return null;
        return [
          Math.max(0, Math.min(1, r)),
          Math.max(0, Math.min(1, g)),
          Math.max(0, Math.min(1, b)),
        ];
      }
      // Named CSS colors (subset). Useful for SVGs authored in tools that
      // emit names instead of hex. The CSS spec has ~140 names; this is
      // the practical subset for hand-authored watercolor SVGs.
      const named = {
        red: [1.0, 0.0, 0.0],
        yellow: [1.0, 1.0, 0.0],
        blue: [0.0, 0.0, 1.0],
        green: [0.0, 0.502, 0.0],
        lime: [0.0, 1.0, 0.0],
        cyan: [0.0, 1.0, 1.0],
        aqua: [0.0, 1.0, 1.0],
        magenta: [1.0, 0.0, 1.0],
        fuchsia: [1.0, 0.0, 1.0],
        orange: [1.0, 0.647, 0.0],
        purple: [0.502, 0.0, 0.502],
        pink: [1.0, 0.753, 0.796],
        brown: [0.647, 0.165, 0.165],
        black: [0.0, 0.0, 0.0],
        white: [1.0, 1.0, 1.0],
        gray: [0.502, 0.502, 0.502],
        grey: [0.502, 0.502, 0.502],
        silver: [0.753, 0.753, 0.753],
        navy: [0.0, 0.0, 0.502],
        teal: [0.0, 0.502, 0.502],
        olive: [0.502, 0.502, 0.0],
        maroon: [0.502, 0.0, 0.0],
        indigo: [0.294, 0.0, 0.51],
        violet: [0.933, 0.51, 0.933],
        gold: [1.0, 0.843, 0.0],
        coral: [1.0, 0.498, 0.314],
        salmon: [0.98, 0.502, 0.447],
        khaki: [0.941, 0.902, 0.549],
        turquoise: [0.251, 0.878, 0.816],
        crimson: [0.863, 0.078, 0.235],
        skyblue: [0.529, 0.808, 0.922],
        lightblue: [0.678, 0.847, 0.902],
        lightgreen: [0.565, 0.933, 0.565],
        darkgreen: [0.0, 0.392, 0.0],
        darkblue: [0.0, 0.0, 0.545],
        darkred: [0.545, 0.0, 0.0],
      };
      if (s in named) return named[s];
      return null;
    }

    // v0.43 — Decompose an RGB color into proportional weights of the
    // three watercolor pigments (rose, yellow, blue). Based on subtractive
    // color theory: each pigment absorbs its complementary wavelength.
    //   rose ≈ magenta → absorbs green → weight = 1 - g
    //   yellow         → absorbs blue  → weight = 1 - b
    //   blue ≈ cyan    → absorbs red   → weight = 1 - r
    // The result feeds the multi-stamp painter in svgTraceStep, where each
    // non-zero weight produces one paintAt call at strength * weight.
    // Brighter (closer to white) colors → smaller weights → less pigment.
    // Darker colors → larger weights → more pigment (and more wetness).
    // Pure white returns all zeros (no paint at all).
    function _rgbToPigmentMix(rgb) {
      return [
        Math.max(0, Math.min(1, 1 - rgb[1])), // rose
        Math.max(0, Math.min(1, 1 - rgb[2])), // yellow
        Math.max(0, Math.min(1, 1 - rgb[0])), // blue
      ];
    }

    // v0.41 — Read a presentation property from an SVG element, checking
    // both the direct attribute and the inline style attribute. Direct
    // attribute wins (matches SVG's specified precedence: presentation
    // attributes are overridden by style, but for the purposes of the
    // chroma-key heuristic the simpler rule is fine — most authoring tools
    // emit one or the other, not both).
    function _getSvgPresentationValue(el, name) {
      const attr = el.getAttribute && el.getAttribute(name);
      if (attr) return attr;
      const style = el.getAttribute && el.getAttribute("style");
      if (style) {
        // Look for `name: value` (or `name:value`) anywhere in the style
        // string, terminating at `;` or end-of-string. Escape the name
        // (which is always 'fill' or 'stroke' here — no regex chars).
        const m = style.match(
          new RegExp("(?:^|;)\\s*" + name + "\\s*:\\s*([^;]+)"),
        );
        if (m) return m[1].trim();
      }
      return null;
    }

    // v0.45 — Convert a single CSS color string into a paint descriptor.
    // Returns one of:
    //   { type: 'single', pigment: idx }       — exact trigger primary
    //   { type: 'mix',    weights: [r, y, b] } — CMY decomposition
    //   null                                   — not parseable or unwanted
    function _resolveColorToPaint(colorStr, triggerColors, approximateColor) {
      if (!colorStr || colorStr === "none" || colorStr === "transparent") {
        return null;
      }
      if (triggerColors) {
        const pig = _colorToPigment(colorStr);
        if (pig !== null) return { type: "single", pigment: pig };
      }
      if (approximateColor) {
        const rgb = _parseSvgColor(colorStr);
        if (rgb !== null)
          return { type: "mix", weights: _rgbToPigmentMix(rgb) };
      }
      return null;
    }

    // v0.41 / v0.43 / v0.45 / v0.48 — Walk up the SVG DOM tree collecting
    // both stroke and fill paint descriptors. Returns:
    //   { stroke, fill, strokeBlocked, fillBlocked, strokeSeen, fillSeen }
    // Each paint is a descriptor or null. The four boolean flags describe
    // what we observed on the way up:
    //   strokeBlocked / fillBlocked — found an explicit 'none' or
    //                                 'transparent' value, which (per the
    //                                 SVG cascade) stops further inheritance
    //                                 AND tells us the author wanted no
    //                                 paint of that kind. Different from a
    //                                 missing attribute.
    //   strokeSeen / fillSeen        — found a non-none value somewhere on
    //                                 the way up. Set whether or not the
    //                                 color resolved to a recognized paint.
    //                                 Used by the caller to route the
    //                                 fallback brush to the right slot.
    function _resolveSvgPaints(el, svgRoot, triggerColors, approximateColor) {
      let strokePaint = null,
        fillPaint = null;
      let strokeBlocked = false,
        fillBlocked = false;
      let strokeSeen = false,
        fillSeen = false;
      let cur = el;
      for (let depth = 0; cur && cur !== svgRoot && depth < 32; depth++) {
        // STROKE: walk up only while neither seen nor blocked at a child
        if (!strokeSeen && !strokeBlocked) {
          const v = _getSvgPresentationValue(cur, "stroke");
          if (v === "none" || v === "transparent") {
            strokeBlocked = true;
          } else if (v) {
            strokeSeen = true;
            strokePaint = _resolveColorToPaint(
              v,
              triggerColors,
              approximateColor,
            );
          }
        }
        if (!fillSeen && !fillBlocked) {
          const v = _getSvgPresentationValue(cur, "fill");
          if (v === "none" || v === "transparent") {
            fillBlocked = true;
          } else if (v) {
            fillSeen = true;
            fillPaint = _resolveColorToPaint(
              v,
              triggerColors,
              approximateColor,
            );
          }
        }
        if ((strokeSeen || strokeBlocked) && (fillSeen || fillBlocked)) break;
        cur = cur.parentNode;
      }
      return {
        stroke: strokePaint,
        fill: fillPaint,
        strokeBlocked,
        fillBlocked,
        strokeSeen,
        fillSeen,
      };
    }

    // v0.28 — SVG trace now uses the active brush instead of hardcoded
    // SVG_TRACE_BRUSH_PX / SVG_TRACE_STRENGTH. Optional opts override per-
    // call: { pigment, brushSize, strength, flipY, flipX, ... }.
    //
    // v0.42 — flipY default flipped to FALSE. Standard SVG sources
    // (Illustrator, Inkscape, Figma, web exports) and Canvas / CSS all
    // use Y-down — no flip is needed and the trace appears correctly.
    // The v0.28..v0.41 default of TRUE was a misreading and made standard
    // SVGs render upside-down. Pass flipY: true explicitly for genuinely
    // Y-up sources (rare). flipX added in v0.42 for the analogous case
    // where an SVG needs horizontal mirroring.
    function loadSVGAndTrace(svgText, opts) {
      opts = opts || {};
      // v0.90 — `animate: false` is the canonical user-facing flag for
      // "draw the SVG instantly, no animation." Map to the older internal
      // `instant: true` for backward compatibility with code that sets
      // either. If both are set explicitly, the more-restrictive wins
      // (animate:false beats instant:false; instant:true beats animate:true).
      if (opts.animate === false) opts.instant = true;
      const parser = new DOMParser();
      const doc = parser.parseFromString(svgText, "image/svg+xml");
      const svg = doc.querySelector("svg");
      if (!svg) throw new Error("No <svg> root found");

      let viewBox = svg.getAttribute("viewBox");
      let vbX = 0,
        vbY = 0,
        vbW = +(svg.getAttribute("width") || 100),
        vbH = +(svg.getAttribute("height") || 100);
      if (viewBox) {
        const parts = viewBox
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        if (parts.length === 4) {
          vbX = parts[0];
          vbY = parts[1];
          vbW = parts[2];
          vbH = parts[3];
        }
      }

      const svgNS = "http://www.w3.org/2000/svg";
      const tmpSvg = document.createElementNS(svgNS, "svg");
      document.body.appendChild(tmpSvg);

      const allPoints = [];
      // v0.41 / v0.43 — Per-point paint descriptor, parallel to allPoints.
      // Each entry is either { type:'single', pigment: idx } or
      // { type:'mix', weights: [r,y,b] }. Resolved per geometry element
      // from the SVG's fill/stroke attributes; falls back to the call's
      // opts.pigment (or currentPigment) for elements with no recognized
      // color.
      const allPaints = [];
      // v0.31 — pathStartsRaw[i] = index in allPoints where the i-th
      // SVG path's samples begin. Used downstream for the 'penStroke'
      // easing + perStrokePauseMs behavior (pauses at path boundaries).
      const pathStartsRaw = [0];
      // v0.41 / v0.43 — Resolve the trace-call's fallback pigment up-front
      // so we can resolve per-element paints against it. opts.pigment is
      // the "default if the SVG doesn't say otherwise."
      const fallbackPigment =
        opts.pigment !== undefined
          ? _resolvePigmentOption(opts.pigment)
          : currentPigment;
      // v0.43 — Two color-resolution options. Backwards compat: `colorMap`
      // from v0.41 is accepted as an alias for `triggerColors`.
      //   triggerColors (default true):   recognize the five chroma-key
      //                                   colors (#FF0000 etc.) and route
      //                                   the element to the matching
      //                                   pigment / sentinel.
      //   approximateColor (default false): parse any color and decompose
      //                                   into a rose+yellow+blue mix via
      //                                   subtractive color theory.
      // Both can be on simultaneously — triggers win for exact matches,
      // approximation handles the rest.
      const triggerColors =
        opts.triggerColors !== undefined
          ? !!opts.triggerColors
          : opts.colorMap !== undefined
            ? !!opts.colorMap
            : true;
      const approximateColor = opts.approximateColor === true;

      // v0.45 — Hoist scale + offsets BEFORE the loop. Previously these
      // were computed AFTER, but the fill-stamp path needs them during
      // element iteration to convert SVG-coordinate sample spacing into
      // a grid-radius-relative density.
      //
      // v0.53 — Optional bounds override. opts.bounds = { x, y, w, h } in
      // GRID coordinates lets the caller place the SVG inside an arbitrary
      // rect on the canvas instead of the default 70% centered fit. The
      // SVG still aspect-fits within the rect; if the rect aspect doesn't
      // match the SVG aspect, the smaller dimension is the constraint and
      // the SVG is centered within the rect.
      let sFit, offsetX_pre, offsetY_pre;
      if (opts.bounds && typeof opts.bounds === "object") {
        const bw = +opts.bounds.w,
          bh = +opts.bounds.h;
        const bx = +opts.bounds.x,
          by = +opts.bounds.y;
        const sbx = bw / vbW,
          sby = bh / vbH;
        sFit = Math.min(sbx, sby);
        const drawnW = vbW * sFit,
          drawnH = vbH * sFit;
        offsetX_pre = bx + (bw - drawnW) * 0.5;
        offsetY_pre = by + (bh - drawnH) * 0.5;
      } else {
        const sx = (GW * SVG_TRACE_FIT) / vbW;
        const sy = (GH * SVG_TRACE_FIT) / vbH;
        sFit = Math.min(sx, sy);
        offsetX_pre = GW * 0.5 - vbW * sFit * 0.5;
        offsetY_pre = GH * 0.5 - vbH * sFit * 0.5;
      }

      // v0.45 — Pre-resolve brush radius (in grid cells) so fill sampling
      // can space its stamps relative to it. Outline-tracing uses the same
      // radius downstream.
      const brushPx =
        opts.brushSize !== undefined ? +opts.brushSize : brushSize;
      const brushR_pre = brushPx / 2 / SCALE;

      // v0.45 — Fill-shapes mode. When ON (default), elements with a
      // non-trivial fill get their INTERIOR stamped — sample points in a
      // regular grid over the bounding box, keep the ones inside the path,
      // and paintAt each with the fill paint. Combines naturally with the
      // outline-tracing path: a shape with both stroke and fill traces its
      // outline AND stamps its interior. Pure-stroke shapes only outline.
      // Pure-fill shapes only stamp.
      const fillShapes = opts.fillShapes !== false;
      // v0.46 — fillInstant. When TRUE (default), all fill stamps paint
      // SYNCHRONOUSLY during loadSVGAndTrace, before the trace animation
      // even starts. Only outline samples go into the animated queue. The
      // visual effect: filled regions appear as washes (the wet brush is
      // "stamped on all at once"), while outlines reveal animatedly over
      // the duration. This matches watercolor practice — lay down a wash,
      // then ink the details. Set FALSE to make fills animate point-by-
      // point through the same grid as outlines (the v0.45 behavior — read
      // as a sweep across the shape rather than a wash appearing).
      const fillInstant = opts.fillInstant !== false;
      // Fill-stamp spacing in SVG units, derived from brush radius in grid
      // units. The factor (0.85) controls overlap: 1.0 = stamps just touch,
      // <1.0 = stamps overlap (denser coverage), >1.0 = gaps between stamps
      // (dappled). 0.85 is a tight but not redundant default.
      const fillSpacingSvg = sFit > 0 ? (brushR_pre * 0.85) / sFit : 0;

      // v0.46 — Hoist flip/strength reads BEFORE the loop. The fillInstant
      // path paints synchronously during the loop and needs the final
      // grid coordinates (post-scale + post-flip) to call paintAt with.
      const flipY = opts.flipY !== undefined ? !!opts.flipY : false;
      const flipX = opts.flipX !== undefined ? !!opts.flipX : false;
      const strengthForTrace =
        opts.strength !== undefined ? +opts.strength : _brushPressure;

      // v0.47 — Outline stamp spacing now scales with brush radius. With a
      // small brush, fixed 2-cell sample spacing left visible gaps between
      // stamps — strokes read as dotted lines rather than continuous marks.
      // The fix is two-step: (a) scale the per-element initial sample rate
      // along each path so we generate enough source samples, and (b) scale
      // the downsample threshold so we keep them at brush-relative density.
      //
      // Target spacing = 0.5 * brush radius (grid cells) → ~50% overlap
      // between consecutive stamps. Floor at 0.5 cells so a 1-pixel brush
      // doesn't try to sample at sub-cell precision.
      const outlineSpacingCells = Math.max(0.5, brushR_pre * 0.5);
      const outlineSpacingCellsSq = outlineSpacingCells * outlineSpacingCells;
      // Initial sample step along each path, in SVG units. Sample at half
      // the desired final density for a safety margin (downsampling will
      // thin to the target rate).
      const outlineSampleStepSvg =
        sFit > 0 ? Math.max(0.05, (outlineSpacingCells * 0.5) / sFit) : 1.0;

      const geomEls = svg.querySelectorAll(
        "path,line,polyline,polygon,rect,circle,ellipse",
      );
      for (const el of geomEls) {
        const d = pathStringFromSvgElement(el);
        if (!d) continue;
        const p = document.createElementNS(svgNS, "path");
        p.setAttribute("d", d);
        tmpSvg.appendChild(p);
        let len = 0;
        try {
          len = p.getTotalLength();
        } catch (e) {
          tmpSvg.removeChild(p);
          continue;
        }
        if (!isFinite(len) || len <= 0) {
          tmpSvg.removeChild(p);
          continue;
        }

        // v0.45 / v0.48 — Resolve stroke and fill paints independently.
        // The resolver always runs (even with both color flags off) so we
        // can detect attribute *presence* — see fallback block below.
        let strokePaint = null,
          fillPaint = null;
        const paints = _resolveSvgPaints(
          el,
          svg,
          triggerColors,
          approximateColor,
        );
        strokePaint = paints.stroke;
        fillPaint = paints.fill;

        // v0.48 — Fallback routing now respects which attribute the SVG
        // author actually wrote. The original rule (v0.41–v0.47) always
        // routed the fallback to the OUTLINE slot, which produced wrong
        // results for shapes whose fill happened not to resolve — an
        // unrecognized hex like #222222 (with approximateColor off) would
        // get OUTLINED in the active brush when the author clearly wanted
        // it FILLED. New rules:
        //   - If a fill attribute was seen (recognized or not), the shape
        //     should be FILLED. With the fill paint if it resolved; with
        //     the active brush otherwise.
        //   - Same for stroke.
        //   - If both attributes were seen, both happen (fill stamps +
        //     outline trace), each getting its own fallback as needed.
        //   - Only when NEITHER attribute is seen ANYWHERE on the way up
        //     (truly unstyled element) does the fallback brush trace the
        //     outline — matching the "trace this SVG in my active brush"
        //     contract from before per-attribute resolution existed.
        //   - Explicit 'none' or 'transparent' (fillBlocked / strokeBlocked)
        //     suppresses the corresponding paint entirely. fill="none"
        //     stroke="none" produces nothing — author asked for nothing.
        if (paints.fillSeen && !fillPaint) {
          fillPaint = { type: "single", pigment: fallbackPigment };
        }
        if (paints.strokeSeen && !strokePaint) {
          strokePaint = { type: "single", pigment: fallbackPigment };
        }
        if (
          !paints.fillSeen &&
          !paints.fillBlocked &&
          !paints.strokeSeen &&
          !paints.strokeBlocked
        ) {
          // Truly unstyled — trace outline in active brush
          strokePaint = { type: "single", pigment: fallbackPigment };
        }

        // v0.45 — When fillShapes is off but the element has a fill, route
        // that fill to the OUTLINE so the shape still gets painted. This
        // preserves the v0.44 behavior ("filled SVGs trace their outline
        // in the fill color") for users who opt out of fill stamping.
        if (!fillShapes && !strokePaint && fillPaint) {
          strokePaint = fillPaint;
          fillPaint = null;
        }

        // v0.45 — FILL STAMPING. For elements with a recognized fill, sample
        // a regular grid over the path's bounding box, keep points inside
        // the fill, and add them to the points list with the fill paint.
        // Fill stamps come BEFORE outline strokes in the array, so when
        // both are present, the outline appears on top of the fill (which
        // is the natural watercolor "wash then ink the edge" order).
        if (fillShapes && fillPaint && fillSpacingSvg > 0) {
          let bbox = null;
          try {
            bbox = p.getBBox();
          } catch (e) {
            bbox = null;
          }
          if (bbox && bbox.width > 0 && bbox.height > 0) {
            // Hard cap on samples per shape — protects against pathological
            // SVGs with huge viewBoxes and tiny brush radius that would
            // try to stamp millions of points. 10000 stamps is plenty for
            // any reasonable fill.
            const xCount = Math.ceil(bbox.width / fillSpacingSvg);
            const yCount = Math.ceil(bbox.height / fillSpacingSvg);
            const tooMany = xCount * yCount > 10000;
            if (!tooMany) {
              // v0.46 — Build the per-element fill-paint state used by
              // _paintSvgPoint when fillInstant is on. The synchronous path
              // calls paintAt directly with scaled coordinates and the
              // pre-resolved brush radius / strength.
              const instantState = fillInstant
                ? {
                    brushR: brushR_pre,
                    strength: strengthForTrace,
                    pigment: fallbackPigment,
                  }
                : null;
              for (
                let yy = bbox.y;
                yy <= bbox.y + bbox.height;
                yy += fillSpacingSvg
              ) {
                for (
                  let xx = bbox.x;
                  xx <= bbox.x + bbox.width;
                  xx += fillSpacingSvg
                ) {
                  let inside = false;
                  try {
                    // Modern API: pass a DOMPointInit { x, y }
                    inside = p.isPointInFill({ x: xx, y: yy });
                  } catch (e) {
                    // Older browsers want an SVGPoint
                    try {
                      const root = tmpSvg.ownerSVGElement || tmpSvg;
                      if (root.createSVGPoint) {
                        const pt = root.createSVGPoint();
                        pt.x = xx;
                        pt.y = yy;
                        inside = p.isPointInFill(pt);
                      }
                    } catch (e2) {
                      /* give up, skip this point */
                    }
                  }
                  if (!inside) continue;
                  if (fillInstant) {
                    // v0.46 — Stamp synchronously at scaled grid coords.
                    // The shape appears as one wash, not as a swept-through
                    // grid of points across the animation duration.
                    const gx =
                      offsetX_pre +
                      (flipX ? vbW - (xx - vbX) : xx - vbX) * sFit;
                    const gy =
                      offsetY_pre +
                      (flipY ? vbH - (yy - vbY) : yy - vbY) * sFit;
                    _paintSvgPoint(
                      { x: gx, y: gy, paint: fillPaint },
                      instantState,
                    );
                  } else {
                    // Animated mode (the v0.45 behavior): queue the points
                    // for the trace step to paint over time.
                    allPoints.push({ x: xx, y: yy });
                    allPaints.push(fillPaint);
                  }
                }
              }
              // Mark end of the fill segment as a path boundary so per-
              // stroke pauses work correctly across the fill/outline split.
              // Only meaningful when fillInstant is OFF (otherwise the fill
              // points are already painted and don't need an animation
              // boundary).
              if (
                !fillInstant &&
                allPoints.length >
                  (pathStartsRaw[pathStartsRaw.length - 1] || 0)
              ) {
                pathStartsRaw.push(allPoints.length);
              }
            }
          }
        }

        // OUTLINE TRACING (the original behavior). Skip if there's no
        // stroke paint AND a fill was already stamped — outlining an
        // already-stamped shape in some non-recognized stroke color would
        // be confusing. The fallback-pigment route above ensures
        // strokePaint is set when neither stroke nor fill is resolved.
        if (strokePaint) {
          // v0.47 — Sample step scales with brush radius. A 10000-point
          // hard cap protects against very long paths × tiny brushes from
          // generating millions of source samples.
          const samples = Math.min(
            10000,
            Math.max(2, Math.ceil(len / outlineSampleStepSvg)),
          );
          for (let s = 0; s <= samples; s++) {
            const pt = p.getPointAtLength((s / samples) * len);
            allPoints.push({ x: pt.x, y: pt.y });
            allPaints.push(strokePaint);
          }
          pathStartsRaw.push(allPoints.length);
        }

        tmpSvg.removeChild(p);
      }
      document.body.removeChild(tmpSvg);
      if (allPoints.length === 0) return 0;

      // v0.45 — Scale + offsets were hoisted before the geomEls loop (the
      // fill-stamp path needs them). Alias to the local names used below.
      const s = sFit;
      const offsetX = offsetX_pre;
      const offsetY = offsetY_pre;

      // v0.42 — flipY default is now FALSE. Standard SVG (Illustrator,
      // Inkscape, Figma, web design exports) uses Y-down — same as Canvas,
      // same as CSS — so no flip should be needed and the trace should
      // come out right-side-up. The previous v0.28..v0.41 default of TRUE
      // was based on a misreading of the SVG spec and made standard
      // Y-down SVGs render upside-down. Pass `flipY: true` explicitly if
      // you have a genuinely Y-up SVG source (rare — old CAD exports,
      // plot-style diagrams drawn in Cartesian convention).
      //
      // v0.42 also adds `flipX` (default false) for SVGs that need
      // horizontal mirroring — typically a content issue (parent group
      // has transform="scale(-1,1)" that isn't being applied during
      // pathStringFromSvgElement), but exposing the option here gives a
      // straightforward fix without needing to edit the SVG.
      // v0.46 — flipX/flipY were hoisted above the geomEls loop (the
      // fillInstant path needs them during iteration). Just use the
      // hoisted bindings.
      const scaledPoints = allPoints.map((pt, i) => ({
        x: offsetX + (flipX ? vbW - (pt.x - vbX) : pt.x - vbX) * s,
        y: offsetY + (flipY ? vbH - (pt.y - vbY) : pt.y - vbY) * s,
        paint: allPaints[i],
      }));

      // Down-sample to roughly one point per outlineSpacingCells grid
      // cells (v0.47 — was a fixed SVG_SAMPLE_DENSITY_CELLS constant; now
      // scales with brush radius so small brushes get tight stamps and big
      // brushes don't oversample). We also remap path-start indices
      // through the downsample so pauses still land on real path
      // boundaries.
      const downSampled = [];
      const pathStarts = [0];
      let nextRawBoundary = pathStartsRaw.length > 1 ? pathStartsRaw[1] : -1;
      let nextBoundaryIdx = 1;
      let lastX = -1e9,
        lastY = -1e9;
      for (let i = 0; i < scaledPoints.length; i++) {
        const pt = scaledPoints[i];
        const dx = pt.x - lastX,
          dy = pt.y - lastY;
        if (dx * dx + dy * dy >= outlineSpacingCellsSq) {
          downSampled.push(pt);
          lastX = pt.x;
          lastY = pt.y;
        }
        // Remap path boundary: when we cross the next raw boundary, mark
        // the current downsampled position as the start of the next path.
        while (nextRawBoundary >= 0 && i + 1 >= nextRawBoundary) {
          pathStarts.push(downSampled.length);
          nextBoundaryIdx++;
          nextRawBoundary =
            nextBoundaryIdx < pathStartsRaw.length
              ? pathStartsRaw[nextBoundaryIdx]
              : -1;
        }
      }

      // v0.28 — Use the active brush instead of hardcoded constants.
      // Resolve pigment by name if a string was supplied (e.g. 'rose'),
      // otherwise default to the currently-active pigment. Same for size,
      // strength — fall through to live state if not specified.
      // v0.41 — The "pigment" stored in svgTraceState is now just the
      // fallback used if a point doesn't carry its own pig. Per-point
      // pigments override.
      // v0.45 — brushPx and brushR were hoisted above the geomEls loop
      // (fill stamping needs them). Just alias.
      // v0.46 — strength was also hoisted (fillInstant needs it during the
      // loop). Just alias.
      const pigment = fallbackPigment;
      const strength = strengthForTrace;
      const brushR = brushR_pre;

      // v0.30 — Trace speed control. Three modes:
      //   instant: true      → paint every point in one frame (synchronous,
      //                        no animation). For thumbnails on page load.
      //   durationMs: <ms>   → spread the trace over roughly that many ms.
      //                        Uses the easing function for shape.
      //   (neither)          → default ~10 points/frame, original behavior.
      //
      // v0.31 — easing. When durationMs is set, the trace honors an
      // easing curve mapping elapsed-time-fraction to point-fraction. See
      // _applyEasing below for the available curves.
      const totalPts = downSampled.length;
      let ppf = SVG_POINTS_PER_FRAME;
      if (opts.instant) {
        ppf = totalPts;
      } else if (typeof opts.durationMs === "number" && opts.durationMs > 0) {
        const framesAvailable = Math.max(
          1,
          Math.ceil(opts.durationMs / (1000 / 60)),
        );
        ppf = Math.max(1, Math.ceil(totalPts / framesAvailable));
      }

      svgTraceState = {
        points: downSampled,
        pathStarts: pathStarts,
        idx: 0,
        pigment: pigment,
        brushR: brushR,
        strength: strength,
        pointsPerFrame: ppf,
        // v0.31 — time-based easing fields. When durationMs is set, the
        // step function ignores pointsPerFrame and computes targetIdx
        // from elapsed time + easing.
        startTime:
          typeof performance !== "undefined" ? performance.now() : Date.now(),
        durationMs: opts.durationMs,
        easing: opts.easing || "linear",
        perStrokePauseMs:
          typeof opts.perStrokePauseMs === "number" ? opts.perStrokePauseMs : 0,
      };
      markCanvasActive();

      // v0.90 — `animate: false` is the user-facing alias for the
      // pre-existing `instant: true` flag. Both mean: paint every point
      // synchronously in one frame, no animation. Internally we use the
      // `instant` boolean since it's the older name and is referenced in
      // a few other places; opts.animate === false is normalized to
      // opts.instant = true above (before this point).
      //
      // BUG FIX (v0.90): the original instant loop just called
      // svgTraceStep() until idx reached total. But if the caller ALSO
      // passed durationMs, svgTraceStep would take the time-based branch
      // which compares elapsed-ms against durationMs — in a synchronous
      // loop, zero ms elapses, so targetIdx stays 0 and the loop hangs.
      // We work around by clearing st.durationMs for the synchronous
      // run, forcing the older per-frame chunk path which advances idx
      // unconditionally. The user-facing durationMs becomes a no-op for
      // animate:false, which matches the semantic — there's no animation
      // to spread over time.
      if (opts.instant) {
        if (svgTraceState) svgTraceState.durationMs = 0;
        let safetyIterations = 0;
        const maxIterations = svgTraceState
          ? svgTraceState.points.length + 10
          : 0;
        while (
          svgTraceState &&
          svgTraceState.idx < svgTraceState.points.length &&
          safetyIterations < maxIterations
        ) {
          svgTraceStep();
          safetyIterations++;
        }
        // svgTraceStep nulls svgTraceState when idx reaches total; if
        // for any reason it didn't, null it explicitly so subsequent
        // calls aren't confused by stale state.
        svgTraceState = null;
      }

      return totalPts;
    }

    // v0.31 — Easing curves. Map an "elapsed fraction" (0..1) to a "drawn
    // fraction" (0..1). All return 0 at 0 and 1 at 1. Names match common
    // CSS / animation libraries so values feel familiar.
    function _applyEasing(t, name) {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      switch (name) {
        case "linear":
          return t;
        case "easeIn":
          return t * t;
        case "easeOut":
          return 1 - (1 - t) * (1 - t);
        case "easeInOut":
          return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
        // 'penStroke' — meant to mimic a human drawing: a brief hesitation
        // at the start (acceleration), steady drawing speed in the middle,
        // brief slowdown at end of stroke. Pairs naturally with
        // perStrokePauseMs > 0 for per-path pauses.
        case "penStroke":
          return t < 0.15
            ? (t / 0.15) * 0.1
            : t > 0.85
              ? 0.9 + ((t - 0.85) / 0.15) * 0.1
              : 0.1 + ((t - 0.15) / 0.7) * 0.8;
        default:
          return t; // unknown name → linear
      }
    }

    function svgTraceStep() {
      if (!svgTraceState) return;
      const st = svgTraceState;
      const total = st.points.length;

      // v0.31 — time-based path when durationMs is set. Otherwise fall
      // through to the original per-frame chunk behavior.
      if (st.durationMs && st.durationMs > 0) {
        const now =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        const elapsed = now - st.startTime;

        // Per-stroke pauses: subtract total pause-time-already-spent from
        // the effective elapsed timer so the easing curve maps onto active
        // drawing time only. pauseDebt is the cumulative pause time that
        // should have happened by the user's current point progress.
        let pauseDebt = 0;
        if (
          st.perStrokePauseMs > 0 &&
          st.pathStarts &&
          st.pathStarts.length > 1
        ) {
          // Count how many path-boundaries we've crossed.
          let crossings = 0;
          for (let i = 1; i < st.pathStarts.length; i++) {
            if (st.idx >= st.pathStarts[i]) crossings++;
          }
          pauseDebt = crossings * st.perStrokePauseMs;
        }
        const effElapsed = Math.max(0, elapsed - pauseDebt);
        const t = Math.min(1, effElapsed / st.durationMs);
        const easedT = _applyEasing(t, st.easing);
        const targetIdx = Math.min(total, Math.floor(easedT * total));

        // Paint from current idx forward to the target. Cap per-frame at
        // a reasonable upper bound so a long pause-then-resume doesn't
        // dump hundreds of points in one frame and spike CPU; the next
        // frame catches up if needed.
        const cap = Math.max(SVG_POINTS_PER_FRAME, Math.ceil(total / 20));
        let painted = 0;
        while (st.idx < targetIdx && painted < cap) {
          // Check if we just crossed a stroke boundary — if pauses are
          // enabled, pause here until pauseDebt allows resuming.
          if (st.perStrokePauseMs > 0 && st.pathStarts && st.idx > 0) {
            const justCrossed = st.pathStarts.indexOf(st.idx) > 0;
            if (justCrossed && elapsed < pauseDebt + st.perStrokePauseMs) {
              break;
            }
          }
          const pt = st.points[st.idx];
          // v0.41 / v0.43 — per-point paint descriptor. Single pigment →
          // one paintAt call. Mix → one paintAt per non-zero weight, each
          // at strength scaled by the weight.
          _paintSvgPoint(pt, st);
          st.idx++;
          painted++;
        }
        if (t >= 1 && st.idx >= total) svgTraceState = null;
        return;
      }

      // Original behavior — fixed points per frame.
      const limit = st.pointsPerFrame || SVG_POINTS_PER_FRAME;
      for (let i = 0; i < limit && st.idx < total; i++, st.idx++) {
        const pt = st.points[st.idx];
        _paintSvgPoint(pt, st);
      }
      if (st.idx >= total) svgTraceState = null;
    }

    function cancelSVGTrace() {
      svgTraceState = null;
    }

    // v0.43 — Per-point dispatch. Single-pigment paint → one paintAt call.
    // Mix paint → one paintAt per non-zero weight, each at strength scaled
    // by the weight. The simulation's KM compositor then renders the
    // combined deposited pigment as the approximated color naturally.
    //
    // Wetness consequence: a mix-paint point can fire 2-3 paintAt calls
    // at the same (x, y), which is 2-3× the wetness of a single-pigment
    // stamp. That extra wetness causes more bleed for mid-saturation and
    // dark colors. This is actually accurate to real watercolor — mixing
    // two pigments physically does deposit more wet paint than using one.
    // If it's too much for a given use case, scale down brush strength
    // or waterLoad before calling traceSVG.
    function _paintSvgPoint(pt, st) {
      const paint = pt.paint;
      if (!paint) {
        // Defensive fallback for points missing a paint descriptor
        paintAt(pt.x, pt.y, st.brushR, st.pigment, st.strength);
        return;
      }
      if (paint.type === "single") {
        paintAt(pt.x, pt.y, st.brushR, paint.pigment, st.strength);
        return;
      }
      // type === 'mix' — three weights for rose/yellow/blue
      const w = paint.weights;
      // Pigment indices 0/1/2 match the order of weights[r, y, b]
      if (w[0] > 0.005) paintAt(pt.x, pt.y, st.brushR, 0, st.strength * w[0]);
      if (w[1] > 0.005) paintAt(pt.x, pt.y, st.brushR, 1, st.strength * w[1]);
      if (w[2] > 0.005) paintAt(pt.x, pt.y, st.brushR, 2, st.strength * w[2]);
    }

    // Apply the default paper-wetness preset matching the v0.26.2 default.
    applyEvapPreset("wetOnWet");


    // ---- sim-core instantiation (see src/washes-sim-core.js) ----
    // State stays owned here; the destructured aliases keep every existing
    // call site (and the harness's debug injections) working unchanged.
    const _simCore = createSimCore({
      bindings: () => ({
        GW, GH, N, inv_s, inv_s2, s_scale,
        wet, wet_tmp, u, v, u_new, v_new, pressure, paperH, mask,
        g, d, g_tmp, wetBlur, wetBlurTmp, wetBinary, wetBlurLarge,
        WET_DIFFUSION, PIGMENT_DIFFUSION, EDGE_KERNEL, EDGE_KERNEL_LARGE,
        MASK_THRESHOLD,
        fb: fBase, ft: fTop, fArm,
        // v2.6.1 — test valve: pin every channel active so the
        // channel-activity skip's bit-exactness is provable end to end
        // (see the CHANNEL ACTIVITY block in washes-sim-core.js).
        forceAllChannels: !!options.forceAllChannels,
      }),
      live: () => ({
        evaporationRate, dryingPaused, edgeDarkeningEnabled,
        advectionMode: _advectionMode,
        maskActive, maskRectMinX, maskRectMinY, maskRectMaxX, maskRectMaxY,
        edgeOpenLeft: _edgeOpenLeft, edgeOpenRight: _edgeOpenRight,
        edgeOpenTop: _edgeOpenTop, edgeOpenBottom: _edgeOpenBottom,
        gravityDir: _gravityDir, gravityStrength: _gravityStrength,
        gravityBiasX: _gravityBiasX, gravityBiasY: _gravityBiasY,
        edgeMode: _edgeMode, fadeEnabled, dVel, VEL_CLAMP, PIGMENTS,
        layering: _layering, reactivation: _reactivation, runs: _runs,
        runFront: _runFront,
        beading: _beading, beadingLead: _beadingLead,
        scrub: _pigmentScrub, wetStain: _wetStain,
      }),
      markCanvasActive: () => markCanvasActive(),
      // mask stamps report threshold-crossing cells; the rect bookkeeping
      // stays host-owned (same lines paintAt ran inline pre-extraction)
      commitMaskStamp: (rMinX, rMaxX, rMinY, rMaxY) => {
        maskActive = true;
        if (rMinX < maskRectMinX) maskRectMinX = rMinX;
        if (rMaxX > maskRectMaxX) maskRectMaxX = rMaxX;
        if (rMinY < maskRectMinY) maskRectMinY = rMinY;
        if (rMaxY > maskRectMaxY) maskRectMaxY = rMaxY;
      },
    });
    const {
      simStep, applyStamp, movePigment, transferPigment, diffuseWet, evaporate,
      updateVelocity, applyEdgeDarkening, drainBoundaries,
      generatePaper, smoothNoise,
      expandActiveRect, setActiveRectFull, setActiveRectEmpty,
      activeRectIsEmpty, shrinkActiveRect, rectBounds,
      MAX_PIGMENT, DT, VISCOSITY, DRAG, PAPER_TILT,
      EDGE_ETA, EDGE_WET_ACTIVE, EDGE_WET_OFF, ACTIVE_THRESHOLD,
      syncLive, settleGlazeCell, liftFixedCell, takeSettledRect,
      FIXED_MAX, FIXED_LIFT, GLAZE_MIN_LAYER,
      GLAZE_SCRUB, SCRUB_FLOOR, GLAZE_PICKUP, GLAZE_STAIN,
    } = _simCore;

    // v2.4 — glaze buffers at the current grid size (+ rebind the core).
    function _ensureGlazeBuffers() {
      // v2.6 — rebuilt when the grid OR the channel count changed
      if (fBase !== null && fBase[0].length === N && fBase.length === CH) return;
      _allocGlazeBuffers();
      _simCore.refreshBindings();
    }
    // Host verbs that touch the dried bands call this once per verb: it
    // reports whether glaze is on and syncs the core's per-pigment glaze
    // constants (the per-cell helpers are unwrapped — no refresh per call).
    function _glazeBegin() {
      if (_layering !== "glaze" || fBase === null) return false;
      syncLive();
      return true;
    }

    // ============================================================
    // PER-INSTANCE INIT (replaces module-level init in original)
    // ============================================================
    // In standalone mode the original calls generatePaper() + initialState()
    // at top-level. In library mode we do it here after all functions are
    // defined but before the loop starts.

    // v2.2 — deferred paper (the createAsync path). generatePaper is the
    // dominant create() cost (~80% — 17 sin-based hash calls per cell), and
    // create() is synchronous, so at hero sizes it froze the host page for
    // ~1s. With { deferPaper: true } the loop time-slices the rows across
    // frames (bit-identical — rows are independent) and the boot render
    // waits for the last chunk. Until then the loop does nothing else and
    // pointer deposits are not applied; 'ready' fires (on() + DOM mirror)
    // after the first rendered frame on BOTH paths.
    let _paperReady = !(options && options.deferPaper);
    let _paperNextRow = 0;
    let _readyEmitted = false;

    if (_paperReady) generatePaper();
    // Re-initialize the canvas dimensions now that the target element's
    // bounding rect is known. The sim arrays were sized based on
    // instanceWindow.innerWidth/Height at top-of-file, so this is mostly
    // to set canvas pixel dimensions.
    // (canvas + ctx are already initialized earlier in the render block.)

    // Initial wet paper (no splotches — empty canvas, like in the
    // original after a Reset).
    for (let i = 0; i < N; i++) {
      wet[i] = 0.62;
    }
    markCanvasActive();
    setActiveRectFull();
    if (_paperReady) render(true);

    // ============================================================
    // POINTER PAINTING (v2) — mouse + touch input
    // v0.28 — adds mobile mode + palm rejection
    // ============================================================
    // Pointer events unify mouse + touch + pen on modern browsers. The
    // per-frame applyPendingPaint() handles interpolation, so fast drags
    // (whether mouse or finger) produce continuous strokes via stamped
    // midpoints rather than dotted lines.
    //
    // v0.28 — mobile mode. Auto-detected from `(pointer: coarse)` media
    // query but the caller can override via options.mobile, and the host
    // UI can toggle at runtime via inst.mobile(true|false). When mobile
    // mode is on, three palm-rejection heuristics filter accidental
    // contact:
    //   1. CONTACT SIZE — palms produce wide PointerEvent.width/height.
    //      Touches with width or height > PALM_CONTACT_PX are dropped.
    //   2. PEN LOCKOUT — once a pen-type pointer is active, any concurrent
    //      touch-type events are palm. Standard iPad-with-Apple-Pencil
    //      pattern: the palm rests while you draw.
    //   3. FIRST-TOUCH-WINS — once painting starts on pointerId X, ignore
    //      additional touches until the active one ends. Filters
    //      multi-touch palm landings.
    // In mouse / non-mobile mode, none of these gates apply: pointer
    // events fall through as before.

    // Detection: matchMedia('(pointer: coarse)') is the standard signal
    // for touch-primary devices. Available in all modern browsers.
    function _detectMobile() {
      if (typeof window === "undefined" || !window.matchMedia) return false;
      try {
        return window.matchMedia("(pointer: coarse)").matches;
      } catch (_) {
        // Fallback for environments without matchMedia
        return "ontouchstart" in window || navigator.maxTouchPoints > 0;
      }
    }

    const _mobileDetected = _detectMobile();
    let _mobileMode =
      options.mobile !== undefined ? !!options.mobile : _mobileDetected;
    // v0.34 — cursor preview flag. The lib doesn't render the cursor itself
    // (the host wiring manages its own DOM element), but the lib owns the
    // "should this exist?" boolean so it can be set via create-options and
    // flipped at runtime via api.cursorPreview(v). The wiring listens for
    // the 'cursorpreviewchange' CustomEvent on targetEl to enable/disable
    // its cursor element. Default: ON when not a touch-primary device,
    // OFF on mobile (where the user's finger already shows brush position).
    let _cursorPreview =
      options.cursorPreview !== undefined
        ? !!options.cursorPreview
        : !_mobileDetected;

    // v0.37 — gouache mode. When true, the active PIGMENTS array swaps to
    // PIGMENTS_OPAQUE — high-scattering K/S values that render vibrantly
    // on dark paper, mimicking opaque watercolor (gouache). Off by default
    // to preserve traditional transparent watercolor behavior. Flipping at
    // runtime swaps the array binding, re-uploads WebGL pigment uniforms,
    // and forces a full re-render so already-deposited pigment is
    // composited under the new physics.
    //
    // v0.51 — Accepts 'auto' (LERP based on paper darkness) in addition
    // to boolean values. Initial state for 'auto' is set up below.
    let _gouacheMode;
    if (options.gouacheMode === "auto") {
      _gouacheMode = "auto";
      _recomputeLerpedPigments(_paperDarkness());
      // v2.6 — a custom palette (resolved earlier, it sets CH) wins.
      if (!_customPigments) PIGMENTS = PIGMENTS_LERPED;
    } else if (options.gouacheMode !== undefined) {
      _gouacheMode = !!options.gouacheMode;
      if (_gouacheMode && !_customPigments) PIGMENTS = PIGMENTS_OPAQUE;
    } else {
      _gouacheMode = false;
    }
    // v1.10 — create({ pigments:[...] }) sets a custom palette up front.
    // v2.4 — glaze layering options. A fresh sheet holds no deposit, so
    // entering glaze here needs no fold (see layering() for live switches).
    if (options.reactivation !== undefined) {
      const _r = +options.reactivation;
      if (isFinite(_r)) _reactivation = _r < 0 ? 0 : _r > 1 ? 1 : _r;
      else console.warn("[washes] create: reactivation must be a number 0..1; got", options.reactivation);
    }
    if (options.scrub !== undefined) {
      const _s = +options.scrub;
      if (isFinite(_s)) _pigmentScrub = _s < 0 ? 0 : _s > 1 ? 1 : _s;
      else console.warn("[washes] create: scrub must be a number 0..1; got", options.scrub);
    }
    if (options.wetStain !== undefined) {
      const _w = +options.wetStain;
      if (isFinite(_w)) _wetStain = _w < 0 ? 0 : _w > 1 ? 1 : _w;
      else console.warn("[washes] create: wetStain must be a number 0..1; got", options.wetStain);
    }
    if (options.wetDarken !== undefined) {
      const _w = +options.wetDarken;
      if (isFinite(_w)) _wetDarken = _w < 0 ? 0 : _w > 1 ? 1 : _w;
      else console.warn("[washes] create: wetDarken must be a number 0..1; got", options.wetDarken);
    }
    // v2.4 — runs (water flows downhill while gravity is on)
    if (options.runs !== undefined) _runs = !!options.runs;
    // v2.6 — rounded run fronts
    if (options.runFront !== undefined) {
      const _rf = +options.runFront;
      if (isFinite(_rf)) _runFront = _rf < 0 ? 0 : _rf > 1 ? 1 : _rf;
      else console.warn("[washes] create: runFront must be a number 0..1; got", options.runFront);
    }
    // v2.5 — lift-off bead gather
    if (options.liftBead !== undefined) {
      const _lb = +options.liftBead;
      if (isFinite(_lb)) _liftBead = _lb < 0 ? 0 : _lb > 1 ? 1 : _lb;
      else console.warn("[washes] create: liftBead must be a number 0..1; got", options.liftBead);
    }
    // v2.5 — droplet beading
    if (options.beading !== undefined) {
      const _bd = +options.beading;
      if (isFinite(_bd)) _beading = _bd < 0 ? 0 : _bd > 1 ? 1 : _bd;
      else console.warn("[washes] create: beading must be a number 0..1; got", options.beading);
    }
    if (options.beadingLead !== undefined) {
      const _bl = +options.beadingLead;
      if (isFinite(_bl)) _beadingLead = _bl < 0 ? 0 : _bl > 5 ? 5 : _bl;
      else console.warn("[washes] create: beadingLead must be a number 0..5; got", options.beadingLead);
    }
    if (options.layering !== undefined && options.layering !== "mixed") {
      if (options.layering === "glaze") {
        _ensureGlazeBuffers();
        _layering = "glaze";
      } else {
        console.warn("[washes] create: layering must be 'mixed' or 'glaze'; got", options.layering, "— using 'mixed'");
      }
    }
    // v2.6 — create({ pigments }) is resolved up at the state-array block
    // (it sets CH, so it must run before the planes are sized).
    const PALM_CONTACT_PX = 40; // contacts wider than this are palms

    const _pointerEnabled = options.pointer !== false;
    let _isPainting = false;
    let _lastGX = 0,
      _lastGY = 0;
    let _pendingPaintX = null,
      _pendingPaintY = null;
    let _activePointerId = null;
    let _activePointerType = null;
    // v0.28 — captured at pointer-down so move events use the same strength
    // as the initial dab (rather than each PointerEvent.pressure varying
    // within the same stroke).
    let _strokeStrength = 0.7;

    function _clientToGrid(e) {
      const rect = canvas.getBoundingClientRect();
      const cx = (e.clientX - rect.left) / rect.width;
      const cy = (e.clientY - rect.top) / rect.height;
      return { gx: cx * GW, gy: cy * GH };
    }

    // Returns true if this event should be ignored as a palm contact.
    // Only active when mobile mode is on; otherwise always returns false.
    function _isPalmEvent(e) {
      if (!_mobileMode) return false;
      // 1. Contact size — palms produce wide contacts. width/height are in
      //    CSS pixels; not all browsers populate them (some return 1×1 even
      //    for real fingers). Treat 1×1 as "no info, don't filter."
      if (e.pointerType === "touch" && e.width > 1 && e.height > 1) {
        if (e.width > PALM_CONTACT_PX || e.height > PALM_CONTACT_PX)
          return true;
      }
      // 2. Pen lockout — once we're painting with pen, drop touch.
      if (_activePointerType === "pen" && e.pointerType === "touch")
        return true;
      // 3. First-touch-wins — additional touches while painting are palm.
      if (
        _isPainting &&
        _activePointerId !== null &&
        e.pointerId !== _activePointerId
      ) {
        return true;
      }
      return false;
    }

    function _onPointerDown(e) {
      if (!_pointerEnabled) return;
      // v0.90 — pause gates pointer input. With acceptInput true, the
      // user can paint into the frozen canvas; deposits are visible
      // immediately (via _pauseDirty + one-shot render) but don't
      // evolve via the sim until resume(). Without acceptInput,
      // pointer input is dropped entirely.
      if (_paused && !_pauseAcceptInput) return;
      if (_isPalmEvent(e)) return;
      e.preventDefault();
      _isPainting = true;
      _activePointerId = e.pointerId;
      _activePointerType = e.pointerType;
      const { gx, gy } = _clientToGrid(e);
      const r = brushSize / 2 / SCALE;
      // v0.28 — strength from _brushPressure (was hardcoded 0.7), optionally
      // modulated by PointerEvent.pressure for stylus users. e.pressure
      // defaults to 0.5 for mouse events with no force; we only consult it
      // when _usePointerPressure is on so mouse strokes don't dim.
      let strength = _brushPressure;
      if (_usePointerPressure && e.pressure > 0) {
        strength *= e.pressure * 2; // *2 since 0.5 is "neutral" → no change
      }
      // Remember the strength for this stroke so move events match the
      // down event (each PointerEvent has its own .pressure value, but the
      // user usually expects consistent strength per stroke).
      _strokeStrength = strength;
      paintAt(gx, gy, r, currentPigment, strength);
      _lastGX = gx;
      _lastGY = gy;
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    }

    function _onPointerMove(e) {
      if (!_isPainting || !_pointerEnabled) return;
      // v0.90 — same logic as _onPointerDown: drop moves when paused
      // without acceptInput. (If _isPainting were true at pause time,
      // it would mean a stroke was in progress; but we set _isPainting
      // back to false in pause(), so this is defensive.)
      if (_paused && !_pauseAcceptInput) return;
      // Only follow the active pointer. Other moves (e.g. palm dragging
      // while pen draws) get dropped here too.
      if (_activePointerId !== null && e.pointerId !== _activePointerId) return;
      if (_isPalmEvent(e)) return;
      e.preventDefault();
      const { gx, gy } = _clientToGrid(e);
      _pendingPaintX = gx;
      _pendingPaintY = gy;
    }

    // v2.5 — lift-off bead gather trigger. Fired by every way the brush
    // leaves the paper (pointer up/cancel/leave, penUp()); the knob-off
    // path clears tracking and touches NO fields, so defaults stay
    // bit-exact. The stamp radius covers the bead's spread a little
    // beyond the final dab. The core's wet gate does the rest — a
    // dry-brush stroke's end is a no-op there.
    function _fireLiftBead() {
      if (_liftBead <= 0 || _liftLastX < 0) {
        _liftLastX = -1;
        _liftLastY = -1;
        return;
      }
      const r = _liftLastR * 1.4;
      markCanvasActive();
      expandActiveRect(_liftLastX, _liftLastY, r);
      applyStamp({
        kind: "liftoff",
        cx: _liftLastX,
        cy: _liftLastY,
        radius: r,
        strength: _liftBead,
      });
      _liftLastX = -1;
      _liftLastY = -1;
    }

    function _onPointerUp(e) {
      if (!_isPainting) return;
      // Only end painting when the active pointer ends.
      if (_activePointerId !== null && e.pointerId !== _activePointerId) return;
      _fireLiftBead();
      _isPainting = false;
      _activePointerId = null;
      _activePointerType = null;
      _pendingPaintX = null;
      _pendingPaintY = null;
      canvas.releasePointerCapture && canvas.releasePointerCapture(e.pointerId);
    }

    // v0.29 — Continuous flow. When the pointer is pressed and held
    // stationary, this lets pigment + water keep flowing into the wet area
    // each frame, mimicking a brush or marker pressed against wet paper.
    // Without this, pointerdown fires one stamp and then nothing happens
    // until you move. With it on, holding the brush in place builds a
    // growing puddle that bleeds outward through the sim's diffusion.
    //
    // Strength tuning: 0.12 per frame at 60fps is ~7x weaker than a
    // single per-stamp deposit (0.7) but accumulates to a similar amount
    // of pigment over ~1 second of holding still — which is roughly how
    // long a wet brush takes to noticeably bleed in real life. Lower
    // strength would feel too sluggish; higher would oversaturate before
    // the user notices and lifts.
    const CONTINUOUS_FLOW_STRENGTH = 0.12;
    let _continuousFlow =
      options.continuousFlow !== undefined ? !!options.continuousFlow : true;

    // Interpolated paint: along the path from _lastG to _pendingPaint,
    // stamp every ~brushSize/2 pixels worth of distance. Without this, fast
    // drags would skip cells and produce broken strokes.
    //
    // v0.29 — also handles the no-motion case: if the pointer is held
    // stationary with continuousFlow on, we keep pumping pigment + water
    // at the last known position.
    function applyPendingPaint() {
      if (_pendingPaintX === null) {
        // No new position queued. If a stroke is still in progress AND
        // continuous flow is on, drip at the held position.
        if (_isPainting && _continuousFlow) {
          const r = brushSize / 2 / SCALE;
          paintAt(
            _lastGX,
            _lastGY,
            r,
            currentPigment,
            CONTINUOUS_FLOW_STRENGTH,
          );
        }
        return;
      }
      const gx = _pendingPaintX,
        gy = _pendingPaintY;
      const r = brushSize / 2 / SCALE;
      // v0.28 — stamp spacing = r * _brushFlow (was hardcoded 0.4). Smaller
      // _brushFlow → more stamps per stroke → smoother continuous look;
      // larger → fewer stamps → dabbed/dotted look. The 0.5 floor prevents
      // pathological behavior at tiny brush sizes.
      const stampSpacing = Math.max(0.5, r * _brushFlow);
      const dx = gx - _lastGX,
        dy = gy - _lastGY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < stampSpacing) {
        paintAt(gx, gy, r, currentPigment, _strokeStrength);
      } else {
        const steps = Math.ceil(dist / stampSpacing);
        for (let s = 1; s <= steps; s++) {
          const f = s / steps;
          paintAt(
            _lastGX + dx * f,
            _lastGY + dy * f,
            r,
            currentPigment,
            _strokeStrength,
          );
        }
      }
      _lastGX = gx;
      _lastGY = gy;
      _pendingPaintX = null;
      _pendingPaintY = null;
    }

    if (_pointerEnabled) {
      canvas.style.touchAction = "none"; // prevent scroll on touch drag
      canvas.addEventListener("pointerdown", _onPointerDown);
      canvas.addEventListener("pointermove", _onPointerMove);
      canvas.addEventListener("pointerup", _onPointerUp);
      canvas.addEventListener("pointercancel", _onPointerUp);
      canvas.addEventListener("pointerleave", _onPointerUp);
    }

    // ============================================================
    // PERFORMANCE INSTRUMENTATION (v2 lib addition — extracted from v0.19)
    // ============================================================
    // Tracks per-frame timings in a ring buffer and exposes the data via
    // perfMetrics(). The host UI (v0.27's overlay) polls this and updates
    // its DOM — the lib itself doesn't touch perf-related elements.
    //
    // Overhead when off: a single boolean check at each timing point.
    // When on: 4-6 performance.now() calls per frame + Float32Array writes.
    const PERF_BUFFER_SIZE = 120; // ~2 sec at 60 fps
    let perfEnabled = false;
    let perfFrameIdx = 0;
    const perfRing = {
      frame: new Float32Array(PERF_BUFFER_SIZE),
      sim: new Float32Array(PERF_BUFFER_SIZE),
      render: new Float32Array(PERF_BUFFER_SIZE),
      extra: new Float32Array(PERF_BUFFER_SIZE),
      wash: new Float32Array(PERF_BUFFER_SIZE),
    };
    let perfHeapStart = null;
    let perfLoafCount = 0;
    let perfLoafObserver = null;

    function perfActivate(on) {
      perfEnabled = !!on;
      if (perfEnabled) {
        perfFrameIdx = 0;
        perfLoafCount = 0;
        if (performance.memory)
          perfHeapStart = performance.memory.usedJSHeapSize;
        // Long Animation Frame observer (Chromium-only currently). Counts
        // frames that blocked the main thread > 50ms.
        if (!perfLoafObserver && typeof PerformanceObserver !== "undefined") {
          try {
            perfLoafObserver = new PerformanceObserver((list) => {
              perfLoafCount += list.getEntries().length;
            });
            perfLoafObserver.observe({
              type: "long-animation-frame",
              buffered: true,
            });
          } catch (e) {
            /* type not supported on this browser; harmless */
          }
        }
      }
    }

    function perfPercentile(arr, p) {
      const copy = Array.from(arr);
      copy.sort((a, b) => a - b);
      const idx = Math.min(copy.length - 1, Math.floor(p * copy.length));
      return copy[idx];
    }
    function perfMean(arr) {
      let s = 0;
      for (let i = 0; i < arr.length; i++) s += arr[i];
      return s / arr.length;
    }
    // v0.48 — Bug fix: this function was previously reading bindings named
    // activeRectMinX / activeRectMaxX / ... which never existed anywhere in
    // the lib (the real bindings are activeMinX / activeMaxX / etc.). The
    // `typeof === 'undefined'` guard masked the typo silently, so the perf
    // overlay's "active cells" readout has been stuck at 0 (0.0%) since
    // perfMetrics() was added in v0.27. Now uses the correct names and
    // reports the actual sim-active bounding box.
    //
    // Note this is the AREA of the axis-aligned bounding rectangle, not
    // the count of cells with content. See perfLiveCells() below for the
    // content-aware count. The bounding-rect metric is the perf-relevant
    // one (= number of cells simStep visits per step); the live-cells
    // metric is the human-relevant one (= cells that actually have paint).
    function perfActiveCells() {
      const _rb = rectBounds();
      if (_rb.minX > _rb.maxX) return 0;
      return (_rb.maxX - _rb.minX + 1) * (_rb.maxY - _rb.minY + 1);
    }

    // v0.48 — Count cells inside the active rect that actually have
    // pigment/pressure above threshold. This is the metric most users
    // expect when they read "active cells" — actual paint, not bounding
    // box area. Two splotches in opposite corners would report ~100% on
    // the bounding-rect metric but only a few percent on this one.
    //
    // O(rect_area), but only called from perfMetrics, which the host
    // polls at ~6.7 Hz when the perf overlay is open. Zero cost when
    // perf is off (perfMetrics isn't called).
    function perfLiveCells() {
      if (activeRectIsEmpty()) return 0;
      const thr = ACTIVE_THRESHOLD;
      const _rb = rectBounds();
      let count = 0;
      for (let y = _rb.minY; y <= _rb.maxY; y++) {
        const yo = y * GW;
        for (let x = _rb.minX; x <= _rb.maxX; x++) {
          const i = yo + x;
          let hit = pressure[i] > thr;
          if (!hit) {
            for (let k = 0; k < CH; k++) {
              if (g[k][i] > thr) { hit = true; break; }
            }
          }
          if (hit) count++;
        }
      }
      return count;
    }

    // v0.49 — Sum total pigment "mass" across the ENTIRE grid, not just
    // the active rect. This is the cell-level sum of suspended (g) and
    // deposited (d) pigment over all three pigment channels — the raw
    // quantity of paint on the canvas regardless of whether the cell is
    // currently "active" by the simulation's threshold.
    //
    // Useful for:
    //   - Verifying paint conservation (paintAt deposits add up, lift /
    //     fade subtract; with no input the total should stay flat ± noise).
    //   - Diagnosing the active-rect optimization: if pigmentTotal is
    //     non-zero but the rect is empty (or much smaller than expected),
    //     it indicates residue or cells the shrink-scan missed.
    //   - Building "how much paint did the user apply" UIs.
    //
    // O(N) per call (~540k cells on default grid), all 6 arrays touched
    // linearly. Cheap on modern CPUs — well under a millisecond — and
    // only called from perfMetrics (which only runs while the perf
    // overlay is open). Returns three numbers in a single object:
    //   suspended — total mass in the water layer (g[0..2])
    //   deposited — total mass fixed on paper (d[0..2])
    //   total     — suspended + deposited
    function perfTotalPigment() {
      let suspended = 0,
        deposited = 0,
        fixed = 0;
      for (let i = 0; i < N; i++) {
        for (let k = 0; k < CH; k++) suspended += g[k][i];
        for (let k = 0; k < CH; k++) deposited += d[k][i];
      }
      // v2.4 — dried glaze bands (0 in mixed mode).
      if (_layering === "glaze" && fBase !== null) {
        for (let k = 0; k < CH; k++) {
          const a = fBase[k], b = fTop[k];
          for (let i = 0; i < N; i++) fixed += a[i] + b[i];
        }
      }
      return {
        suspended: suspended,
        deposited: deposited,
        fixed: fixed,
        total: suspended + deposited + fixed,
      };
    }

    // Snapshot of current perf state. The host polls this periodically
    // (every ~10 frames is plenty) and renders the values into its overlay.
    function perfMetrics() {
      const f50 = perfPercentile(perfRing.frame, 0.5);
      const f95 = perfPercentile(perfRing.frame, 0.95);
      const f99 = perfPercentile(perfRing.frame, 0.99);
      const fAvg = perfMean(perfRing.frame);
      const fps = fAvg > 0 ? 1000 / fAvg : 0;
      // v0.48 — Two distinct "active" metrics, see perfActiveCells() and
      // perfLiveCells() docstrings. The host overlay typically wants
      // liveCells (actual content) but rectCells is informative for
      // understanding sim cost.
      const rectCells = perfActiveCells();
      const live = perfLiveCells();
      const totalCells = GW * GH;
      // v0.49 — Sum pigment mass across the ENTIRE grid, regardless of
      // active-rect membership. See perfTotalPigment() docstring.
      const pig = perfTotalPigment();
      let heapDeltaMB = null;
      if (performance.memory && perfHeapStart != null) {
        heapDeltaMB =
          (performance.memory.usedJSHeapSize - perfHeapStart) / 1048576;
      }
      return {
        enabled: perfEnabled,
        fps: fps,
        framep50: f50,
        framep95: f95,
        framep99: f99,
        sim: perfMean(perfRing.sim),
        render: perfMean(perfRing.render),
        extra: perfMean(perfRing.extra),
        wash: perfMean(perfRing.wash),
        // activeCells = cells with content above threshold (what people
        // intuitively mean by "active"). activeRectCells = bbox area the
        // sim iterates over per step (the perf-relevant figure).
        activeCells: live,
        activeRectCells: rectCells,
        totalCells: totalCells,
        activePct: totalCells > 0 ? (live / totalCells) * 100 : 0,
        activeRectPct: totalCells > 0 ? (rectCells / totalCells) * 100 : 0,
        // v0.49 — Total pigment mass across the entire grid.
        pigmentSuspended: pig.suspended,
        pigmentDeposited: pig.deposited,
        pigmentFixed: pig.fixed,
        pigmentTotal: pig.total,
        heapDeltaMB: heapDeltaMB,
        longAnimationFrames: perfLoafObserver ? perfLoafCount : null,
      };
    }

    // ============================================================
    // PER-INSTANCE MAIN LOOP
    // ============================================================
    // Single RAF token per instance. destroy() cancels it.
    let rafToken = null;
    // ── v1.2 instance state ─────────────────────────────────────────────
    // onFrame callbacks (item 6) + stroke pen position (item 3).
    const _frameCbs = [];
    // v1.4 — unified lifecycle events: wc.on('idle'|'active'|'dry'|'rescale').
    // v1.4 — host size safety. If the instance was created while the host
    // measured ~zero (display:none, in-flow aspect-ratio box before layout),
    // the grid was built on the minimum floor and the canvas would stay
    // mis-sized forever. Watch the host and rebuild once when it gains real
    // size. Deliberately does NOT auto-rebuild on ordinary live resizes
    // (rebuilding wipes the painting) — hosts wanting that call remeasure().
    let _builtForW = 0, _builtForH = 0; // set post-init below
    // v2.6 — hold the host ResizeObserver at instance scope so destroy()
    // can disconnect it. In a local const inside _startHostWatch it is
    // unreachable from teardown: the observer keeps observing targetEl
    // (which outlives the instance) for the page's whole life, and its
    // callback closure pins the entire createInstance scope — every
    // N-sized Float32Array grid, the WebGL context, gpuSimHandle — so a
    // full instance leaks on every create()/destroy() cycle.
    let _hostResizeObserver = null;
    function _hostDegenerate() { return _builtForW < 8 || _builtForH < 8; }
    function _remeasureNow() {
      // rebuildScale emits 'rescale' itself (v1.24) — no second emit here.
      rebuildScale(SCALE);
      _builtForW = instanceWindow.innerWidth;
      _builtForH = instanceWindow.innerHeight;
    }
    function _startHostWatch() {
      _builtForW = instanceWindow.innerWidth;
      _builtForH = instanceWindow.innerHeight;
      if (_hostDegenerate()) {
        console.warn(
          "washes: host measured " + _builtForW + "x" + _builtForH +
          " at create(); grid floored at " + GW + "x" + GH +
          ". Will rebuild automatically when the host gains size (wc.diagnose() for details).");
      }
      try {
        if (typeof ResizeObserver === "function") {
          _hostResizeObserver = new ResizeObserver(() => {
            if (_hostDegenerate() && instanceWindow.innerWidth >= 8 && instanceWindow.innerHeight >= 8) _remeasureNow();
          });
          _hostResizeObserver.observe(targetEl);
          return;
        }
      } catch (_) {}
      if (_hostDegenerate()) {
        let _tries = 0;
        (function _waitSize() {
          if (instanceWindow.innerWidth >= 8 && instanceWindow.innerHeight >= 8) { _remeasureNow(); return; }
          if (++_tries < 900) requestAnimationFrame(_waitSize);
        })();
      }
    }
    let _wasIdleForEvents = false;
    let _dryEmitted = false;
    try { _startHostWatch(); } catch (_) {}

    // v1.5 — auto performance governor. Watches per-frame cost while the sim
    // is actively running and shifts the grid resolution between three
    // levels, preserving the painting across every shift (rebuildScale with
    // preserveArt). Hysteresis + cooldowns prevent flapping: sustained
    // over-budget frames step DOWN quickly; a much longer run of cheap
    // frames steps back UP.
    // v1.8 — levels are named by approximate cell count relative to base
    // ("full"/"half"/"quarter"), so they can never be confused with the
    // quality PRESETS (high/medium/low/minimum), which are feature bundles.
    const _PERF_LEVELS = [
      { name: "full", mult: 1.0 },
      { name: "half", mult: 1.4 },
      { name: "quarter", mult: 1.9 },
    ];
    let _frameBusyStart = 0;
    let _perfBusyEma = 4;
    let _perfIdleMs = 0;
    let _autoPerf = false;
    // v2.6.1 — adaptive steps-per-frame governor. The loop classically
    // runs TWO simSteps per rAF; on a machine (or a channel count) that
    // can't carry that, the whole page janks. adaptiveSteps(true) drops
    // to one step per frame while frames run over budget and returns to
    // two when there's headroom — water moves at half speed for a
    // moment instead of the frame stuttering. Unlike autoPerf this
    // never reallocates or rescales anything (no rebuild hitch, the
    // painting is untouched); the two governors compose. CPU backend
    // only — the GPU sim is never the frame's long pole. Thresholds
    // follow autoPerf's: interval EMA > ~26ms sustained drops to 1,
    // busy EMA < ~11ms sustained restores 2, with shift cooldowns.
    let _adaptSteps = false;
    let _stepsNow = 2;
    let _stepsEma = 16, _stepsBusyEma = 4, _stepsPrevT = null;
    let _stepsBad = 0, _stepsGood = 0, _stepsLastShift = 0;
    function _stepsTick(now) {
      if (_stepsPrevT != null) {
        const dt = now - _stepsPrevT;
        if (dt > 0 && dt < 250) {
          _stepsEma += (dt - _stepsEma) * 0.08;
          const busy = _stepsPrevBusy;
          if (busy >= 0 && busy < 100) _stepsBusyEma += (busy - _stepsBusyEma) * 0.08;
          if (_stepsNow === 2 && _stepsEma > 26) {
            if (++_stepsBad >= 12 && now - _stepsLastShift > 1000) {
              _stepsNow = 1; _stepsBad = 0; _stepsGood = 0; _stepsLastShift = now;
              _emit("simsteps", { steps: 1 });
            }
          } else _stepsBad = 0;
          if (_stepsNow === 1 && _stepsBusyEma < 11) {
            if (++_stepsGood >= 30 && now - _stepsLastShift > 2000) {
              _stepsNow = 2; _stepsBad = 0; _stepsGood = 0; _stepsLastShift = now;
              _emit("simsteps", { steps: 2 });
            }
          } else _stepsGood = 0;
        }
      }
      _stepsPrevT = now;
    }
    // Last frame's busy time (loop start → loop end), recorded at the
    // bottom of the loop so _stepsTick can read a complete frame.
    let _stepsPrevBusy = -1;
    // The create() option lives here, after the governor state (the main
    // options block runs before these declarations).
    if (options.adaptiveSteps !== undefined) _adaptSteps = !!options.adaptiveSteps;
    let _perfLevelIdx = 0;
    let _perfBaseScale = null;
    let _perfEma = 16, _perfBad = 0, _perfGood = 0, _perfPrevT = null, _perfLastShift = 0;
    function _perfShift(idx, now) {
      _perfLevelIdx = idx;
      rebuildScale(_perfBaseScale * _PERF_LEVELS[idx].mult, true);
      _perfEma = 16; _perfBusyEma = 4; _perfBad = 0; _perfGood = 0; _perfIdleMs = 0; _perfLastShift = now;
      _emit("perflevel", {
        level: _PERF_LEVELS[idx].name,
        scale: SCALE,
        gridWidth: GW,
        gridHeight: GH,
      });
    }
    function _perfTick() {
      const _pn = performance.now();
      // v1.9 — recover while resting. The governor used to measure ONLY
      // while the sim was running, so a dried/idle canvas could never climb
      // back up — it parked at its lowest level until the next stroke. Idle
      // is actually the cheapest time to restore resolution (nothing is
      // competing for the frame), so while idle at a reduced level we step
      // back toward full on a dwell timer. If the next stroke genuinely
      // cannot sustain the restored level, the normal downshift takes it
      // back down — art-preserved either way.
      if (_perfPrevT != null && simIsIdle && _perfLevelIdx > 0) {
        const _idt = _pn - _perfPrevT;
        if (_idt > 0 && _idt < 500) _perfIdleMs += _idt;
        if (_perfIdleMs > 1000 && _pn - _perfLastShift > 1000) {
          _perfIdleMs = 0;
          _perfShift(_perfLevelIdx - 1, _pn);
        }
        _perfPrevT = _pn;
        return;
      }
      if (!simIsIdle) _perfIdleMs = 0;
      if (_perfPrevT != null && !simIsIdle) {
        const dt = _pn - _perfPrevT;
        // v1.8 — busy time: how much of this frame the work actually
        // consumed (loop start -> here). On a vsync display the rAF
        // INTERVAL is pinned to the refresh period (~16.7ms at 60Hz) no
        // matter how cheap the work is, so the old interval-based upshift
        // threshold (13ms) could never be met and the governor sat at its
        // lowest level forever. Intervals still drive DOWNSHIFT (missed
        // vsync = over budget); busy time now drives UPSHIFT (real
        // headroom = cheap work).
        const busy = Math.max(0, _pn - _frameBusyStart);
        if (dt > 0 && dt < 250) {
          _perfEma += (dt - _perfEma) * 0.08;
          if (busy < 100) _perfBusyEma += (busy - _perfBusyEma) * 0.08;
          if (_perfEma > 26) { _perfBad++; _perfGood = 0; }
          else if (_perfBusyEma < 9 && _perfEma < 35) { _perfGood++; _perfBad = 0; }
          else { _perfBad = 0; _perfGood = 0; }
          const since = _pn - _perfLastShift;
          if (_perfBad >= 45 && _perfLevelIdx < _PERF_LEVELS.length - 1 && since > 3000) {
            _perfShift(_perfLevelIdx + 1, _pn);
          } else if (_perfGood >= 240 && _perfLevelIdx > 0 && since > 5000) {
            _perfShift(_perfLevelIdx - 1, _pn);
          }
        }
      }
      _perfPrevT = _pn;
    }
    let _frameStartT = null, _framePrevT = null;
    let _lastStrokeX = null, _lastStrokeY = null;

    // v1.2 (item 4) — clear pigment + wetness + motion WITHOUT wiping
    // configuration. Unlike resetSim()/reset(), this preserves the freeze
    // mask (the lattice), paper colour, fade, brush mode, evaporation, etc.,
    // so a regenerating loop can wipe the canvas each cycle without re-laying
    // its grid and re-applying every setting.
    function clearPaintBuffers() {
      markCanvasActive();
      for (let i = 0; i < N; i++) {
        wet[i] = 0.62;
        u[i] = 0;
        v[i] = 0;
        pressure[i] = 0;
        for (let k = 0; k < CH; k++) { g[k][i] = 0; d[k][i] = 0; }
        // mask[i] deliberately preserved (that's the whole point vs reset()).
      }
      // v2.4 — the dried glaze bands are paint too. Missing this left the
      // old dried painting in fBase/fTop: the canvas cleared, then the
      // next redraw brought it back.
      _zeroGlazeBuffers();
      // v2.6.2 — every plane is zeros now: re-census the active-channel
      // list so a cleared sheet stops iterating its old palette slots
      // (at CH === 3 this re-pins all three, same as before).
      _simCore.recomputeChannelActivity();
      setActiveRectEmpty();
      imgData.data.fill(0);
      renderCtx.clearRect(0, 0, GW, GH);
      ctx.clearRect(0, 0, DISPLAY_W, DISPLAY_H);
      _gpuResync();
    }

    // v2.2 — fires once, on the first frame after the boot render, so hosts
    // can subscribe after create() returns and still see it. Mirrored as a
    // lowercase DOM CustomEvent like every other engine event.
    function _emitReady() {
      if (_readyEmitted) return;
      _readyEmitted = true;
      _emit("ready", {});
      try {
        targetEl.dispatchEvent(new CustomEvent("ready", { bubbles: false }));
      } catch (_) {}
    }

    function loop() {
      _frameBusyStart = performance.now();   // v1.8 — busy-time measurement origin
      // v2.2 — deferred paper: spend a ~12ms slice on paper rows, then get
      // out of the frame. Nothing else (pending pointer paint, sim, render,
      // governor) runs until the paper exists; the final chunk triggers the
      // boot render that the sync path did inline.
      if (!_paperReady) {
        const _pt0 = performance.now();
        while (_paperNextRow < GH && performance.now() - _pt0 < 12) {
          const _pEnd = _paperNextRow + 4 > GH ? GH : _paperNextRow + 4;
          generatePaper(_paperNextRow, _pEnd);
          _paperNextRow = _pEnd;
        }
        if (_paperNextRow >= GH) {
          _paperReady = true;
          render(true);
          _emitReady();
        }
        rafToken = requestAnimationFrame(loop);
        return;
      }
      _emitReady();
      // v2 perf instrumentation: gated on perfEnabled. When off the calls
      // compile down to a single boolean check at each gate — negligible.
      const t0 = perfEnabled ? performance.now() : 0;

      // v0.90 — applyPendingPaint runs whether or not we're paused. With
      // acceptInput pause it actually does work (user is painting into
      // the frozen canvas). Without acceptInput, pointer events have
      // been short-circuited at the event listener so _pendingPaintX is
      // never set and this is a no-op anyway.
      applyPendingPaint && applyPendingPaint();
      // Animation/visualization/wash steps mutate sim parameters or
      // pigment over time. They're conceptually part of "the sim
      // running" so they should pause too.
      if (!_paused) {
        if (typeof animationStep === "function") animationStep();
        if (typeof visualizationStep === "function") visualizationStep();
      }
      // svgTraceStep is a render-time animation (each frame stamps
      // more pigment along the path) — it runs even when paused because
      // the user can call traceSVG to programmatically deposit pigment
      // on a paused canvas. Same logic as splash() / paintAt(): the
      // deposit happens; the sim picks it up on resume.
      if (typeof svgTraceStep === "function") svgTraceStep();
      const tExtra = perfEnabled ? performance.now() : 0;

      // All three frame counters must increment every frame. Without
      // framesSinceIdleCheck++ the idle-skip check at shouldRunSim() is
      // permanently stuck below IDLE_CHECK_INTERVAL and the sim never
      // enters its idle path — every frame runs simStep + render even
      // when the canvas is completely settled. (This was a real bug in
      // an earlier draft of the lib.)
      framesSincePaint++;
      framesSinceIdleCheck++;
      framesSinceFade++;

      const tBeforeSim = perfEnabled ? performance.now() : 0;
      // v0.90 — pause gates the physics step. Everything else upstream
      // can still run (input deposits new pigment, render commits it),
      // but the actual simulation (advection, pressure, diffusion,
      // edge effects) is frozen until resume().
      const runSim = !_paused && shouldRunSim();
      if (runSim) {
        if (useGpuSim && gpuSimHandle) {
          if (_gpuSimDebugLogs() && _gpuSimRunLogCount < 12) {
            console.debug("[GPU-SIM] loop dispatch", {
              brushOnly: gpuBrushOnlyTest,
              transferOnly: gpuTransferOnlyTest,
              wetDiffusionOnly: gpuWetDiffusionOnlyTest,
              velocityOnly: gpuVelocityOnlyTest,
              advectionOnly: gpuAdvectionOnlyTest,
              uploaded: _gpuSimStateUploaded,
              textureTest: gpuTextureTest,
              wetTextureTest: gpuWetTextureTest,
              velocityTextureTest: gpuVelocityTextureTest,
            });
            _gpuSimRunLogCount++;
          }
          // Upload CPU state on first GPU sim frame
          if (!_gpuSimStateUploaded) {
            _gpuPush();
            _gpuSimStateUploaded = true;
          }
          const params = _buildGpuSimParams();
          if (
            gpuAdvectionOnlyTest &&
            typeof gpuSimHandle.debugApplyAdvectionOnly === "function"
          ) {
            gpuSimHandle.debugApplyAdvectionOnly(params);
          } else if (
            gpuVelocityOnlyTest &&
            typeof gpuSimHandle.debugApplyVelocityOnly === "function"
          ) {
            gpuSimHandle.debugApplyVelocityOnly(params);
          } else if (
            gpuWetDiffusionOnlyTest &&
            typeof gpuSimHandle.debugApplyWetDiffusionOnly === "function"
          ) {
            gpuSimHandle.debugApplyWetDiffusionOnly(params);
          } else if (
            gpuTransferOnlyTest &&
            typeof gpuSimHandle.debugApplyTransferOnly === "function"
          ) {
            gpuSimHandle.debugApplyTransferOnly(params);
          } else if (
            gpuBrushOnlyTest &&
            typeof gpuSimHandle.debugApplyBrushStampsOnly === "function"
          ) {
            gpuSimHandle.debugApplyBrushStampsOnly();
          } else {
            gpuSimHandle.step(params);
            gpuSimHandle.step(params);
          }
        } else {
          // v1.16 — step through the backend seam (CPU adapter today;
          // a worker or GPU backend slots in behind the same interface).
          // Params are informational for the CPU adapter — simStep reads
          // closure state — but real for future backends.
          // v2.6.1 — the adaptive-steps governor may halve the classic
          // two-steps-per-frame while frames run over budget.
          const _stepParams = _buildGpuSimParams();
          if (_adaptSteps) _stepsTick(_frameBusyStart);
          _simBackend.step(_stepParams);
          if (!_adaptSteps || _stepsNow === 2) _simBackend.step(_stepParams);
        }
      }
      const tAfterSim = perfEnabled ? performance.now() : 0;

      // v0.90 — render path: runs whenever runSim ran (normal case), OR
      // when paused-with-input has dirty cells from a deposit this frame.
      // _pauseDirty is set by markCanvasActive when paused, so any
      // deposit (programmatic OR pointer) flips it. We render once and
      // clear the flag — subsequent idle frames don't re-render.
      const shouldRender = runSim || _pauseDirty;
      if (_pauseDirty) _pauseDirty = false;
      if (shouldRender) {
        // v2 — route to GPU when useGPU. CPU render() handles its own
        // forceFull/active-rect logic; gpuRender always does a full pass.
        if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) {
          gpuRender();
        } else {
          render();
        }
      }
      const tAfterRender = perfEnabled ? performance.now() : 0;

      // Time-wash animator: each frame, if a time-of-day wash is active,
      // step its painter forward. Pauses with the sim.
      if (!_paused && typeof timeWash !== "undefined" && timeWash !== null) {
        timeWashStep && timeWashStep();
      }

      // Pigment fade. v0.33 — when the sim is idle (no wet, no suspended
      // pigment moving), the per-frame render is skipped. But fadeStep
      // modifies d[] regardless, so without a forced render, the visible
      // pigment doesn't update on a dry canvas. Fix: if fade ran AND we
      // didn't render this frame, do a forced render + invalidate the
      // idle state so the active-rect machinery covers the whole canvas
      // for the fade pass.
      // v0.90 — fade pauses with the sim; otherwise pigment slowly
      // disappears from a paused canvas, which violates the "frozen
      // state" expectation.
      if (!_paused && fadeEnabled && framesSinceFade >= FADE_TICK_INTERVAL) {
        framesSinceFade = 0;
        // v4 — wrap fade with GPU sync. fadeStep() reads d[] (state-
        // dependent) and writes back; on GPU sim d[] is stale, so we
        // must fetch from GPU first then push back after the decay
        // step. Without this, fade visibly does nothing on GPU sim:
        // the spring ticks against zeros and the push wipes nothing.
        if (useGpuSim && gpuSimHandle) {
          _gpuRoundtrip(fadeStep);
        } else {
          fadeStep();
        }
        // v2.6.2 — redraw exactly what the pass touched. fadeStep records
        // the bounding box of every cell it wrote; marking that box
        // render-dirty makes the NEXT render (the idle one forced here, or
        // the normal frame render when the sim is running) cover it, so
        // faded cells outside the active rect stay in sync without the
        // old full-canvas invalidation (setActiveRectFull + render(true)
        // on every tick). When the pass changed nothing — the sheet has
        // fully faded, or fade is on with nothing left — there is nothing
        // to redraw and the tick costs no render at all.
        if (_fadeChanged) {
          _markRenderDirty(
            _fadeDirtyMinX, _fadeDirtyMinY, _fadeDirtyMaxX, _fadeDirtyMaxY,
          );
          if (!runSim) {
            // simIsIdle stays true so we don't pay simStep cost.
            if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) {
              gpuRender();
            } else {
              render();
            }
          }
        }
      }

      if (perfEnabled) {
        const tEnd = performance.now();
        const i = perfFrameIdx++ % PERF_BUFFER_SIZE;
        perfRing.frame[i] = tEnd - t0;
        perfRing.sim[i] = tAfterSim - tBeforeSim;
        perfRing.render[i] = tAfterRender - tAfterSim;
        perfRing.extra[i] = tExtra - t0;
        perfRing.wash[i] = tEnd - tAfterRender;
      }

      // v1.2 (item 6) — fire user frame callbacks after sim + render, with
      // (dtMs, elapsedMs, api). Each is wrapped so one throwing callback can't
      // kill the render loop.
      if (_autoPerf) _perfTick();
      // v1.4 — lifecycle event emission on idle-state transitions. 'dry'
      // fires once per wet episode, when the canvas settles with essentially
      // no wetness left (totals maintained by the idle check above).
      if (simIsIdle !== _wasIdleForEvents) {
        _wasIdleForEvents = simIsIdle;
        if (simIsIdle) {
          _emit("idle", { totalWetness: lastTotalWet });
          if (lastTotalWet < N * 0.002) {
            if (!_dryEmitted) { _dryEmitted = true; _emit("dry", { totalWetness: lastTotalWet }); }
          }
        } else {
          _dryEmitted = false;
          _emit("active", {});
        }
      }
      if (_frameCbs.length) {
        const _now = performance.now();
        if (_frameStartT == null) { _frameStartT = _now; _framePrevT = _now; }
        const _dt = _now - _framePrevT;
        const _elapsed = _now - _frameStartT;
        _framePrevT = _now;
        for (let _i = 0; _i < _frameCbs.length; _i++) {
          try { _frameCbs[_i](_dt, _elapsed, api); } catch (_e) { /* keep loop alive */ }
        }
      }

      // v2.6.1 — record this frame's busy time for the adaptive-steps
      // governor (it reads a COMPLETE previous frame at the next tick).
      if (_adaptSteps) _stepsPrevBusy = performance.now() - _frameBusyStart;

      rafToken = requestAnimationFrame(loop);
    }
    rafToken = requestAnimationFrame(loop);

    // ============================================================
    // INSTANCE API (returned to caller)
    // ============================================================
    const api = {
      target: targetEl,
      canvas: canvas,

      // Backgrounds
      setBackground(name) {
        startTimeWash(name);
        return api;
      },
      isBackgroundRunning() {
        return typeof timeWash !== "undefined" && timeWash !== null;
      },

      // Animations
      setAnimation(name, opts) {
        opts = opts || {};
        if (
          opts.replace !== false &&
          typeof clearAllAnimationState === "function"
        ) {
          clearAllAnimationState();
        }
        animationMode = name || "off";
        return api;
      },
      getAnimation() {
        return typeof animationMode !== "undefined" ? animationMode : "off";
      },

      // Visualizations
      setVisualization(name, opts) {
        opts = opts || {};
        if (
          opts.replace !== false &&
          typeof clearAllVisualizationState === "function"
        ) {
          clearAllVisualizationState();
        }
        visualizationMode = name || "off";
        return api;
      },
      getVisualization() {
        return typeof visualizationMode !== "undefined"
          ? visualizationMode
          : "off";
      },

      // Splash, rewet, dry, reset
      splash(arg1, arg2, opts) {
        splash(arg1, arg2, opts);
        return api;
      },
      // v1.25 — normalized twin (API 2.0 §1: splash "gains the normalized
      // form it always lacked"; this name becomes plain splash() in 2.0).
      // Epicenter {x, y} are 0..1 fractions of the canvas; per-point
      // radius is a fraction of the smaller side (the convention every
      // other *Norm radius uses), converted here to a pre-resolved grid
      // radius. velocity/pressure/lift overrides pass through in preset
      // units. Preset-only and object calling forms mirror splash().
      splashNorm(arg1, arg2, opts) {
        const mapPt = (pt) => ({
          x: pt.x * GW,
          y: pt.y * GH,
          radiusGrid: pt.radius != null ? pt.radius * Math.min(GW, GH) : null,
          velocity: pt.velocity ?? null,
          pressure: pt.pressure ?? null,
          lift: pt.lift ?? null,
        });
        if (Array.isArray(arg1)) splash(arg1.map(mapPt), arg2, opts);
        else if (arg1 && typeof arg1 === "object" && Array.isArray(arg1.coords))
          splash({ coords: arg1.coords.map(mapPt), preset: arg1.preset }, arg2, opts);
        else splash(arg1, arg2, opts); // preset-only / no-arg: nothing spatial to convert
        return api;
      },
      splashPresets() {
        return splashPresets();
      },
      // v1.1 — optional (gx, gy, gridRadius) re-wets/dries just that
      // region; no args keeps the original whole-canvas behavior.
      rewet(gx, gy, gridRadius) {
        if (gx === undefined) rewet();
        else rewetRegion(gx, gy, gridRadius == null ? 6 : gridRadius);
        return api;
      },
      dry(gx, gy, gridRadius) {
        if (gx === undefined) dryPaper();
        else dryRegion(gx, gy, gridRadius == null ? 6 : gridRadius);
        return api;
      },
      reset() {
        resetSim();
        _lastStrokeX = null;
        _lastStrokeY = null;
        _liftLastX = -1; // silent pen lift — no bead on a wiped sheet
        _liftLastY = -1;
        return api;
      },

      // v2 — Brush controls.
      // brushSize is in display pixels (diameter). The library converts
      // to grid units internally. Pigment indices: 0=rose, 1=yellow,
      // 2=blue, or named brushes 'water', 'lift', 'rainbow', 'mask'.
      brushSize(v) {
        if (v !== undefined) brushSize = Math.max(1, +v);
        return brushSize;
      },
      pigment(v) {
        if (v === undefined) return currentPigment;
        let idx;
        if (typeof v === "string") {
          // v0.32 — accept the same name set as _resolvePigmentOption,
          // so callers don't trip on rose/yellow/blue/cerulean working
          // in traceSVG opts but not as a direct pigment(name) call.
          idx = _resolvePigmentOption(v);
        } else {
          idx = v | 0;
        }
        // v2.6 — validate: the named brushes (negative sentinels) pass,
        // channel indices must be 0..CH-1. (Fixes the old pigment(3):
        // it crashed the CPU path and painted rainbow on the GPU.)
        if (idx >= CH && !(CH === 3 && idx === 3)) {
          throw new RangeError(
            "pigment(" + v + "): this palette has " + CH +
            " channels (indices 0.." + (CH - 1) + ") plus the named brushes",
          );
        }
        // v1.1 compat (3-channel only): a bare 3 means the rainbow brush.
        if (CH === 3 && idx === 3) idx = RAINBOW_INDEX;
        if (idx < 0 && idx !== WATER_INDEX && idx !== LIFT_INDEX &&
            idx !== RAINBOW_INDEX && idx !== MASK_INDEX && idx !== PAPER_INDEX) {
          throw new RangeError("pigment(" + v + "): unknown brush index");
        }
        currentPigment = idx;
        return api;
      },
      // List of pigments + the named brushes available.
      pigments() {
        const list = PIGMENTS.map((pg, k) => ({ index: k, name: pg.name }));
        return list.concat([
          { index: WATER_INDEX, name: "water" },
          { index: LIFT_INDEX, name: "lift" },
          { index: RAINBOW_INDEX, name: "rainbow" },
          { index: MASK_INDEX, name: "mask" },
          { index: PAPER_INDEX, name: "paper" },
        ]);
      },

      // v2 — Paint at grid coordinates directly. The same call used by
      // animations/visualizations internally. Useful for choreographed
      // painting from a parent script.
      // v0.32 — accept name strings (e.g. 'rose', 'water', 'paper') in
      // addition to numeric indices, matching traceSVG/paintText behavior.
      paintAt(gx, gy, gridRadius, pigmentIdx, strength) {
        if (typeof pigmentIdx === "string") {
          pigmentIdx = _resolvePigmentOption(pigmentIdx);
        }
        // v1.1 — rainbow brush. The GPU shader uses pigment index 3 as the
        // rainbow sentinel, but the CPU path has no positive index 3 (only
        // 0/1/2 + the negative named brushes), so a bare 3 used to index an
        // undefined array and throw. Map 3 → the CPU rainbow sentinel and
        // ensure its weights are initialised.
        if (CH === 3 && pigmentIdx === 3) pigmentIdx = RAINBOW_INDEX;
        if (pigmentIdx === RAINBOW_INDEX) updateRainbowWeights(performance.now());
        paintAt(gx, gy, gridRadius, pigmentIdx, strength);
        return api;
      },

      // v1.1 — normalized-coordinate painting. (nx, ny) and nradius are
      // fractions in 0..1 (radius as a fraction of the smaller side), so
      // callers never have to know the grid resolution.
      paintNorm(nx, ny, nradius, pigmentIdx, strength) {
        if (typeof pigmentIdx === "string")
          pigmentIdx = _resolvePigmentOption(pigmentIdx);
        if (CH === 3 && pigmentIdx === 3) pigmentIdx = RAINBOW_INDEX;
        if (pigmentIdx === RAINBOW_INDEX) updateRainbowWeights(performance.now());
        const gr = (nradius == null ? 0.03 : nradius) * Math.min(GW, GH);
        paintAt(nx * GW, ny * GH, gr, pigmentIdx, strength == null ? 0.5 : strength);
        return api;
      },

      // v1.1 — inject velocity into the fluid within a grid-radius, wetting
      // the region so the velocity transports pigment. Motion/gesture input
      // can stir an existing wash directly. `stir` is an alias.
      addVelocity(gx, gy, vx, vy, gridRadius) {
        injectVelocity(gx, gy, +vx || 0, +vy || 0, gridRadius == null ? 6 : gridRadius);
        return api;
      },
      stir(gx, gy, vx, vy, gridRadius) {
        injectVelocity(gx, gy, +vx || 0, +vy || 0, gridRadius == null ? 6 : gridRadius);
        return api;
      },

      // ── v1.2 ergonomics ─────────────────────────────────────────────
      // (item 2) Normalized-coordinate twins of the grid-space motion/wetness
      // methods, matching paintNorm/maskNorm. Position args are fractions
      // 0..1; nradius is a fraction of the smaller side (default 0.03).
      // Velocity components (vx, vy) are NOT positions and pass through
      // unchanged. No-arg rewetNorm/dryNorm fall back to the whole-canvas
      // behaviour, exactly like rewet()/dry().
      addVelocityNorm(nx, ny, vx, vy, nradius) {
        injectVelocity(nx * GW, ny * GH, +vx || 0, +vy || 0,
          (nradius == null ? 0.03 : nradius) * Math.min(GW, GH));
        return api;
      },
      stirNorm(nx, ny, vx, vy, nradius) {
        injectVelocity(nx * GW, ny * GH, +vx || 0, +vy || 0,
          (nradius == null ? 0.03 : nradius) * Math.min(GW, GH));
        return api;
      },
      rewetNorm(nx, ny, nradius) {
        if (nx === undefined) rewet();
        else rewetRegion(nx * GW, ny * GH, (nradius == null ? 0.03 : nradius) * Math.min(GW, GH));
        return api;
      },
      dryNorm(nx, ny, nradius) {
        if (nx === undefined) dryPaper();
        else dryRegion(nx * GW, ny * GH, (nradius == null ? 0.03 : nradius) * Math.min(GW, GH));
        return api;
      },

      // (item 3) Continuous strokes. paintAt stamps a single dab; strokeTo
      // remembers the previous point and lays a line of overlapping dabs from
      // it to the new point — so callers stop hand-rolling the interpolation
      // loop. opts: { pigment, strength, radius (grid units), spacing }.
      // penUp() lifts the pen so the next strokeTo starts a fresh line; line()
      // is a one-call segment. reset() and clearPaint() also lift the pen.
      strokeTo(gx, gy, opts) {
        opts = opts || {};
        let pig = opts.pigment == null ? currentPigment : opts.pigment;
        if (typeof pig === "string") pig = _resolvePigmentOption(pig);
        if (CH === 3 && pig === 3) pig = RAINBOW_INDEX;
        if (pig === RAINBOW_INDEX) updateRainbowWeights(performance.now());
        const r = opts.radius == null ? 6 : +opts.radius;
        const strength = opts.strength == null ? 0.5 : +opts.strength;
        const spacing = Math.max(0.5, opts.spacing == null ? r * 0.5 : +opts.spacing);
        if (_lastStrokeX == null) {
          paintAt(gx, gy, r, pig, strength);
        } else {
          const dx = gx - _lastStrokeX, dy = gy - _lastStrokeY;
          const dist = Math.hypot(dx, dy);
          const steps = Math.max(1, Math.ceil(dist / spacing));
          for (let k = 1; k <= steps; k++) {
            const t = k / steps;
            paintAt(_lastStrokeX + dx * t, _lastStrokeY + dy * t, r, pig, strength);
          }
        }
        _lastStrokeX = gx;
        _lastStrokeY = gy;
        return api;
      },
      strokeToNorm(nx, ny, opts) {
        opts = opts || {};
        const o = {};
        for (const k in opts) o[k] = opts[k];
        if (o.nradius != null) o.radius = o.nradius * Math.min(GW, GH);
        return api.strokeTo(nx * GW, ny * GH, o);
      },
      penUp() {
        _fireLiftBead(); // v2.5 — the API stroke's brush leaves the paper
        _lastStrokeX = null;
        _lastStrokeY = null;
        return api;
      },
      line(x0, y0, x1, y1, opts) {
        api.penUp();
        api.strokeTo(x0, y0, opts);
        api.strokeTo(x1, y1, opts);
        // v2.6.2 — a line is an atomic down-stroke-up: lift the pen so the
        // shared stroke chain is NOT left sitting at (x1,y1). Leaving it
        // down meant the next strokeTo from ANY driver (a timeline mid-
        // flight, the landing hero's flourish) interpolated a spurious
        // connecting stroke from this line's end to its own position.
        api.penUp();
        return api;
      },

      // (item 4) Clear pigment / wetness / motion but KEEP configuration and
      // the mask lattice — the regenerating-loop counterpart to reset().
      clearPaint() {
        clearPaintBuffers();
        _lastStrokeX = null;
        _lastStrokeY = null;
        _liftLastX = -1; // silent pen lift — no bead on a cleared sheet
        _liftLastY = -1;
        return api;
      },

      // (item 6) Register a per-frame callback, invoked after each simulated/
      // rendered frame with (dtMs, elapsedMs, api). Returns an unsubscribe
      // function. Replaces the hand-rolled requestAnimationFrame + t0 loop;
      // callbacks are wrapped so a throw won't kill the render loop.
      onFrame(cb) {
        if (typeof cb !== "function") return function () {};
        _frameCbs.push(cb);
        return function off() {
          const i = _frameCbs.indexOf(cb);
          if (i !== -1) _frameCbs.splice(i, 1);
        };
      },

      // (field sampling) Read the simulation state at a grid cell: wetness,
      // suspended + deposited pigment (and their sum), a 0..1 ink density,
      // velocity, and the freeze mask. Lets generative pieces react to their
      // own field — grow toward wet, stop when covered — instead of running
      // fully open-loop. sampleNorm takes 0..1 coordinates.
      sample(gx, gy) {
        const x = gx < 0 ? 0 : gx > GW - 1 ? GW - 1 : gx | 0;
        const y = gy < 0 ? 0 : gy > GH - 1 ? GH - 1 : gy | 0;
        const i = y * GW + x;
        // v2.6 — per-channel totals for all CH channels; the r/g/b fields
        // keep naming SLOTS 0/1/2 (0 when CH < 3) so existing readers and
        // the 3-channel shape are unchanged.
        const glz = _layering === "glaze" && fBase !== null;
        const susp = new Array(CH), depo = new Array(CH), fixd = new Array(CH),
          chans = new Array(CH);
        let total = 0;
        for (let k = 0; k < CH; k++) {
          const sv = g[k][i], dv = d[k][i];
          const fv = glz ? fBase[k][i] + fTop[k][i] : 0;
          susp[k] = sv; depo[k] = dv; fixd[k] = fv;
          const t = sv + dv + fv;
          chans[k] = t;
          total += t;
        }
        const pick = (a, k) => (k < CH ? a[k] : 0);
        return {
          x: x, y: y,
          wetness: wet[i],
          mask: mask[i],
          velocity: { x: u[i], y: v[i] },
          suspended: { r: pick(susp, 0), g: pick(susp, 1), b: pick(susp, 2) },
          deposited: { r: pick(depo, 0), g: pick(depo, 1), b: pick(depo, 2) },
          fixed: { r: pick(fixd, 0), g: pick(fixd, 1), b: pick(fixd, 2) },
          pigment: { r: pick(chans, 0), g: pick(chans, 1), b: pick(chans, 2) },
          channels: chans,
          density: Math.min(1, total / (CH * MAX_PIGMENT)),
        };
      },
      sampleNorm(nx, ny) {
        return api.sample(nx * GW, ny * GH);
      },
      // Fraction (0..1) of cells whose ink density exceeds `threshold`
      // (default 0.04). Coarse but cheap — a "how full is it" signal.
      coverage(threshold) {
        const th = (threshold == null ? 0.04 : +threshold) * CH * MAX_PIGMENT;
        let hit = 0;
        const glz = _layering === "glaze" && fBase !== null;
        // v2.6.2 — active channels only. Inactive planes are all-zero
        // (CHANNEL ACTIVITY census), each skipped term is exactly +0.0,
        // and the list is ascending, so the sums — and the counts — are
        // bit-identical to the full 0..CH-1 walk.
        const _act = _simCore.channelActivity();
        const _aIdx = _act.idx, _aN = _act.count;
        for (let i = 0; i < N; i++) {
          // accumulation order matches the old unrolled sums exactly
          // (g0..g2, d0..d2, fb0..fb2, ft0..ft2) for bit-stable counts
          let t = 0;
          for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) t += g[k][i];
          for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) t += d[k][i];
          if (glz) {
            for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) t += fBase[k][i];
            for (let ci = 0, k = _aIdx[0]; ci < _aN; k = _aIdx[++ci]) t += fTop[k][i];
          }
          if (t > th) hit++;
        }
        return N > 0 ? hit / N : 0;
      },

      // (item 7) The valid brush-mode names, for discovery.
      brushModes() {
        return ['wet', 'crayon', 'dry', 'dryBrush', 'salt', 'splatter'];
      },

      // v1.1 — arbitrary-direction gravity. The vector is normalized
      // internally; pair with gravityStrength(). Returns the current
      // vector (or null) when called with no args.
      gravityVector(x, y) {
        if (x === undefined)
          return _gravityVec ? { x: _gravityVec.x, y: _gravityVec.y } : null;
        let vx = +x, vy = +y;
        if (!isFinite(vx) || !isFinite(vy)) {
          console.warn("gravityVector: expected two numbers, got", x, y);
          return _gravityVec;
        }
        const m = Math.hypot(vx, vy);
        if (m > 1e-6) { vx /= m; vy /= m; } else { vx = 0; vy = 0; }
        _gravityVec = { x: vx, y: vy };
        _gravityDir = "__vector__";
        if (_gravityStrength > 0 && _edgeMode === "closed" && !_edgeModeExplicit)
          _edgeMode = "closed-gravity";
        _recomputeEdgeState();
        return api;
      },

      // v1.1 — the live CSS rectangle of the display canvas: exactly the
      // space maskRect() coordinates are measured against. Saves callers
      // from reaching into the DOM to compute mask geometry.
      displayRect() {
        const rect = canvas.getBoundingClientRect();
        return {
          x: rect.left, y: rect.top,
          width: rect.width, height: rect.height,
          dpr: (typeof window !== "undefined" && window.devicePixelRatio) || 1,
        };
      },
      // v1.1 — inverse of toGrid(): grid → client (viewport) coordinates.
      toClient(gx, gy) {
        const rect = canvas.getBoundingClientRect();
        return {
          x: rect.left + gx * (rect.width / GW),
          y: rect.top + gy * (rect.height / GH),
        };
      },
      // v1.1 — normalized masking, 0..1 over the canvas. Unambiguous: no
      // grid-vs-display-vs-viewport coordinate confusion.
      maskNorm(nx, ny, nw, nh, radii) {
        const rect = canvas.getBoundingClientRect();
        return api.maskRect(
          rect.left + nx * rect.width, rect.top + ny * rect.height,
          nw * rect.width, nh * rect.height, radii,
        );
      },
      unmaskNorm(nx, ny, nw, nh, radii) {
        const rect = canvas.getBoundingClientRect();
        return api.unmaskRect(
          rect.left + nx * rect.width, rect.top + ny * rect.height,
          nw * rect.width, nh * rect.height, radii,
        );
      },

      // ── v1.11 — arbitrary masks ──────────────────────────────────────
      // maskPath(d, opts) — freeze cells inside an SVG path. `d` is a path
      // data string; by default its coordinates are in a 0..1 viewBox mapped
      // to the grid (so it's resolution-independent). Pass opts.viewBox =
      // [w,h] to use your own path units, or opts.grid = true to treat `d`
      // coordinates as raw grid cells. opts.invert flips inside/outside.
      // Even-odd fill rule (matches SVG default for simple shapes).
      maskPath(d, opts) {
        if (typeof d !== "string" || !d.trim())
          throw new Error("maskPath(d): expected a non-empty SVG path string");
        opts = opts || {};
        let P;
        try { P = new Path2D(d); }
        catch (e) { console.warn("washes: maskPath needs Path2D support —", e.message); return api; }
        const vb = opts.grid ? [GW, GH] : (opts.viewBox || [1, 1]);
        const sx = GW / vb[0], sy = GH / vb[1];
        return _rasterizeMask((ctx) => {
          ctx.save();
          ctx.scale(sx, sy);
          ctx.fill(P, "evenodd");
          ctx.restore();
        }, opts);
      },

      // maskImage(src, opts) — freeze cells where an image is opaque (alpha ≥
      // threshold, default 0.5). src is an HTMLImageElement, ImageBitmap, or
      // anything drawImage accepts that is already loaded. (URL/File loading
      // is the host's job — keep the engine synchronous and dependency-free.)
      // opts.invert flips; opts.threshold sets the alpha cutoff.
      maskImage(src, opts) {
        if (!src) throw new Error("maskImage(src): expected a drawable image source");
        return _rasterizeMask((ctx, w, h) => { ctx.drawImage(src, 0, 0, w, h); }, opts);
      },

      // maskInvert() — flip every cell's masked state within the canvas.
      maskInvert() {
        for (let i = 0; i < N; i++) mask[i] = mask[i] > MASK_THRESHOLD ? 0 : 1;
        maskActive = true;
        maskRectMinX = 0; maskRectMinY = 0; maskRectMaxX = GW - 1; maskRectMaxY = GH - 1;
        _gpuPush();
        setActiveRectFull && setActiveRectFull();
        render(true);
        return api;
      },

      // v2 — Paper-wetness presets. Five named steps from flooded → boneDry.
      paperWetness(preset) {
        if (preset === undefined) return null; // no getter for now
        if (!applyEvapPreset(preset)) {
          throw new Error(
            "Unknown paper-wetness preset: " +
              preset +
              ". Valid: " +
              Object.keys(EVAP_PRESETS).join(", "),
          );
        }
        return api;
      },
      paperWetnessPresets() {
        return Object.keys(EVAP_PRESETS);
      },

      // v0.52 — Numeric evaporation multiplier. The docs have claimed this
      // method exists since v0.30, but it was never wired up (an oversight
      // — the underlying setEvaporationMult was present but only reachable
      // through `paperWetness('damp')` etc., not directly).
      //
      // Accepts either:
      //   - A preset name string ('flooded' / 'wetOnWet' / 'damp' /
      //     'dryBrush' / 'boneDry') → forwards to paperWetness().
      //   - A numeric multiplier in [0.1, 200] → applied directly.
      //     evaporationRate = 0.9988^mult, so mult=1 ≈ 0.9988 (very wet),
      //     mult=50 ≈ 0.94 (bone dry).
      //   - undefined → returns the current effective multiplier.
      evaporation(value) {
        if (value === undefined) {
          // Derive multiplier from current rate. Inverse of setEvaporationMult.
          const m = Math.log(evaporationRate) / Math.log(0.9988);
          return isFinite(m) ? m : 1;
        }
        if (typeof value === "string") {
          if (!applyEvapPreset(value)) {
            throw new Error(
              "Unknown paper-wetness preset: " +
                value +
                ". Valid: " +
                Object.keys(EVAP_PRESETS).join(", "),
            );
          }
        } else {
          setEvaporationMult(+value);
        }
        return api;
      },

      // v0.30 — Sketch mode. Bundles a set of brush + paper settings tuned
      // for crisp fine-line drawings (felt-tip pen aesthetic). Intended for
      // SVG-traced thumbnails and other "drawing"-style uses where bleed is
      // unwanted. Pure setter — no separate mode flag, no state to restore;
      // it just calls the underlying API methods. Caller can override any
      // individual setting after by calling the corresponding method.
      //
      // Applied settings:
      //   brushSize(opts.brushSize ?? 7)        — fine tip
      //   paintLoad(opts.paintLoad ?? 1.6)      — denser pigment per dab
      //   waterLoad(opts.waterLoad ?? 0.25)     — minimal moisture
      //   pressure(opts.pressure ?? 0.95)       — firm strokes
      //   paperWetness(opts.paperWetness ?? 'boneDry')  — no bleed
      //   continuousFlow(false)                 — pure stamps, no hold-drip
      //   edgeDarkening(false)                  — clean lines, no rim
      //   fadePainting(false)                   — strokes persist
      //
      // Returns the instance for chaining: wc.sketchMode().traceSVG(svg).
      sketchMode(opts) {
        opts = opts || {};
        api.brushSize(opts.brushSize !== undefined ? opts.brushSize : 7);
        api.paintLoad(opts.paintLoad !== undefined ? opts.paintLoad : 1.6);
        api.waterLoad(opts.waterLoad !== undefined ? opts.waterLoad : 0.25);
        api.pressure(opts.pressure !== undefined ? opts.pressure : 0.95);
        api.paperWetness(opts.paperWetness || "boneDry");
        api.continuousFlow(false);
        api.edgeDarkening(false);
        api.fadePainting(false);
        return api;
      },

      // v0.30 — Obliterate. Visually destroys the current drawing via a
      // wet wash. Three modes:
      //
      //   mode: 'water'   — splash water onto the canvas, lifting all
      //                     deposited pigment back into suspension. The
      //                     pigment swirls outward as it diffuses. Best
      //                     for "rinse" or "wash away" feel.
      //
      //   mode: 'pigment' — paint several large opaque dabs over the
      //                     sketch in the configured color. Best for
      //                     "cover up" feel — sketch disappears under a
      //                     wash of color.
      //
      //   mode: 'paper'   — paint several large dabs with the paper
      //                     brush, clearing the sketch back to paper
      //                     color. Best for "erase" or "reveal page"
      //                     feel — sketch disappears, paper remains.
      //                     (v0.32)
      //
      // Returns a Promise that resolves after durationMs (default 500).
      obliterate(opts) {
        opts = opts || {};
        const mode = opts.mode || "water";
        const duration = opts.durationMs !== undefined ? +opts.durationMs : 500;
        const cx = opts.x !== undefined ? +opts.x : GW * 0.5;
        const cy = opts.y !== undefined ? +opts.y : GH * 0.5;
        const radiusFraction =
          opts.radiusFraction !== undefined ? +opts.radiusFraction : 0.7;
        const intensity = opts.intensity || "normal";

        if (mode === "water") {
          const presetMap = {
            gentle: "fineSpritz",
            normal: "default",
            extreme: "bigSplash",
          };
          const presetName = presetMap[intensity] || "default";
          splash([{ x: cx, y: cy }], presetName);
        } else if (mode === "pigment") {
          const pig =
            opts.pigment !== undefined
              ? _resolvePigmentOption(opts.pigment)
              : currentPigment;
          splash([{ x: cx, y: cy }], "default");
          const r = Math.min(GW, GH) * radiusFraction * 0.5;
          const intensityMul =
            intensity === "gentle" ? 0.6 : intensity === "extreme" ? 1.4 : 1.0;
          const dabStrength = Math.min(1.0, 0.9 * intensityMul);
          paintAt(cx, cy, r, pig, dabStrength);
          paintAt(cx + r * 0.5, cy, r * 0.7, pig, dabStrength * 0.7);
          paintAt(cx - r * 0.5, cy, r * 0.7, pig, dabStrength * 0.7);
          paintAt(cx, cy + r * 0.5, r * 0.7, pig, dabStrength * 0.7);
          paintAt(cx, cy - r * 0.5, r * 0.7, pig, dabStrength * 0.7);
        } else if (mode === "paper") {
          // v0.32 — Paper mode. Wipes the sketch back to canvas color.
          // Uses the same five-dab pattern as 'pigment' but with the
          // paper-brush sentinel, which clears deposited + suspended
          // pigment in the footprint and adds wetness for a wash effect.
          const r = Math.min(GW, GH) * radiusFraction * 0.5;
          const intensityMul =
            intensity === "gentle" ? 0.7 : intensity === "extreme" ? 1.2 : 1.0;
          const dabStrength = Math.min(1.0, 0.95 * intensityMul);
          paintAt(cx, cy, r, PAPER_INDEX, dabStrength);
          paintAt(cx + r * 0.5, cy, r * 0.7, PAPER_INDEX, dabStrength * 0.85);
          paintAt(cx - r * 0.5, cy, r * 0.7, PAPER_INDEX, dabStrength * 0.85);
          paintAt(cx, cy + r * 0.5, r * 0.7, PAPER_INDEX, dabStrength * 0.85);
          paintAt(cx, cy - r * 0.5, r * 0.7, PAPER_INDEX, dabStrength * 0.85);
        } else {
          throw new Error(
            "Watercolor.obliterate: mode must be 'water', 'pigment', or 'paper', got: " +
              mode,
          );
        }

        markCanvasActive();
        return new Promise((resolve) => setTimeout(resolve, duration));
      },

      // v2 — Text painting. Stamps the text via paintAt over an off-screen
      // canvas render of the text bitmap. Returns the number of dabs painted.
      paintText(text, opts) {
        return paintText(text, opts);
      },
      paintImage(source, opts) {
        return paintImage(source, opts);
      },

      // v2 — SVG tracing. Pass SVG markup as a string. The library walks
      // geometry elements, samples points along each path, and paints them.
      //
      // v0.28 — accepts opts to customize the trace:
      //   pigment: name or index (default: current pigment)
      //   brushSize: diameter in display pixels (default: current brushSize)
      //   strength: 0..1 stamp strength (default: current pressure())
      //   flipY: invert vertical orientation. Default true.
      //
      // v0.30 — speed control:
      //   instant: true      → paint everything in one synchronous frame.
      //                        For thumbnails on page load.
      //   durationMs: <ms>   → spread the trace over roughly this many ms
      //                        (at 60fps). Useful for choreographed
      //                        animations.
      //   (neither)          → default ~10 points per frame.
      traceSVG(svgText, opts) {
        return loadSVGAndTrace(svgText, opts);
      },
      cancelSVGTrace() {
        cancelSVGTrace();
        return api;
      },

      // v2 — Mask brush. The MASK pigment freezes cells when painted via
      // paintAt(..., pigment='mask'). removeMask() clears the entire mask.
      removeMask() {
        removeMask();
        return api;
      },

      // v2 — Render real KM-compositor pigment swatches into the given
      // root element. Same visuals as v0.26.2's swatches (paper texture,
      // edge fade, granulation). Click handlers update the current pigment
      // and dispatch a 'pigmentchange' CustomEvent on the root element so
      // the host can react (highlight active, update cursor preview).
      // Re-call after paperColor() changes to rebuild swatches.
      buildPigmentSwatches(rootEl) {
        buildPigmentSwatches(rootEl);
        return api;
      },

      // v2.5 — KM-render one pigment to a flat '#rrggbb' color: the real
      // kmReflect() per channel, a saturated dried layer (thickness 1.0 —
      // the KM-at-x=1.0-over-white precedent _colorToPigment documents)
      // over the current paper base by default. Accepts a library slug /
      // display name, or any PigmentSpec (explicit K/S or {color}).
      // opts: { thickness?: number ≥ 0, background?: '#hex'|css }.
      // This is the swatch-color primitive for host UIs that need all
      // library pigments at once (buildPigmentSwatches only renders the
      // active 3): wc.pigmentLibrary().map(p => wc.pigmentColor(p.slug)).
      pigmentColor(pigment, opts) {
        let rec;
        if (typeof pigment === "string") rec = _libraryPigment(pigment);
        else rec = _normalizePigment(pigment, 0);
        const thickness =
          opts && opts.thickness != null ? Math.max(0, +opts.thickness) : 1.0;
        let bg = [PAPER_R_BASE, PAPER_G_BASE, PAPER_B_BASE];
        if (opts && opts.background != null) {
          const rgb = _parseColorToRGB(opts.background);
          if (!rgb)
            throw new Error(
              "pigmentColor(): invalid background color " +
              JSON.stringify(opts.background),
            );
          bg = rgb;
        }
        let out = "#";
        for (let c = 0; c < 3; c++) {
          const R = kmReflect(rec.K[c], rec.S[c], thickness, bg[c]);
          const v = Math.max(0, Math.min(255, Math.round(R * 255)));
          out += (v < 16 ? "0" : "") + v.toString(16);
        }
        return out;
      },

      // v2 — Paper color (RGB in 0..1 floats). Changes the substrate that
      // Kubelka-Munk renders against. Re-renders the canvas immediately so
      // the change is visible without waiting for the next sim step.
      paperColor(r, g, b) {
        if (r === undefined) {
          return { r: PAPER_R_BASE, g: PAPER_G_BASE, b: PAPER_B_BASE };
        }
        // v1.1 — accept a CSS/hex color string as the first argument.
        if (typeof r === "string") {
          const _rgb = _parseColorToRGB(r);
          if (!_rgb)
            throw new Error('paperColor: could not parse color string "' + r + '"');
          r = _rgb[0]; g = _rgb[1]; b = _rgb[2];
        }
        // v1.1 — fail loud instead of silently storing NaN (renders black).
        const _pr = +r, _pg = +g, _pb = +b;
        if (!isFinite(_pr) || !isFinite(_pg) || !isFinite(_pb)) {
          throw new Error(
            "paperColor expects (r, g, b) numbers in 0..1 or a CSS color string; got (" +
              r + ", " + g + ", " + b + ")",
          );
        }
        PAPER_R_BASE = Math.max(0, Math.min(1, _pr));
        PAPER_G_BASE = Math.max(0, Math.min(1, _pg));
        PAPER_B_BASE = Math.max(0, Math.min(1, _pb));
        // v0.51 — While in auto gouache mode, re-LERP the active pigment
        // set whenever paper changes. The paper drives the gouache
        // amount, so dragging the picker from cream to charcoal smoothly
        // morphs the pigments from transparent watercolor to fully
        // opaque gouache. Outside of auto mode, the toggle controls the
        // pigment set and paper changes only affect the substrate. The
        // dispatch lets UI swatches refresh to show the new pigment
        // appearance.
        if (_gouacheMode === "auto") {
          _recomputeLerpedPigments(_paperDarkness());
          setActiveRectFull();
          _emit("gouachechange", { enabled: _gouacheMode, lerpAmount: _gouacheLerpT });
          targetEl.dispatchEvent(
            new CustomEvent("gouachechange", {
              detail: { enabled: _gouacheMode, lerpAmount: _gouacheLerpT },
            }),
          );
        }
        // v2 — route through GPU render when WebGL is active. The CPU
        // render() reads from empty CPU pigment arrays on the GPU-sim
        // path, blanking the visible canvas until the next sim step
        // re-reveals the GPU's actual state. (Bug #4.)
        if (useGPU && gpuAvailable) gpuRender(); else render(true);
        return api;
      },

      // v2 — Current rainbow brush RGB color (0..1 per channel). Useful for
      // UI cursor previews that want to track the rainbow cycle.
      rainbowColor() {
        updateRainbowWeights(performance.now());
        // Mix the pigments' S triplets weighted by rainbowW for a rough
        // approximation of the current rainbow color (any CH).
        let r = 0, gC = 0, b = 0;
        for (let k = 0; k < CH; k++) {
          const S = PIGMENTS[k].S, w = rainbowW[k];
          r += S[0] * w; gC += S[1] * w; b += S[2] * w;
        }
        return { r: r, g: gC, b: b };
      },

      // v2 — Resolution. SCALE = display pixels per simulation cell.
      // 1.0 = highest detail (1.5M cells at 1080p, expensive). 6.0 = fastest
      // (10× fewer cells, broad bleeds). Calling rebuildScale reallocates
      // every state array, regenerates paper, and resets the canvas.
      // Dispatches 'rescaled' CustomEvent on targetEl when done.
      // v1.6.1 — scale(v, { preserve: true }) resamples the painting into
      // the new grid instead of wiping it (same machinery the perf governor
      // uses). Default remains the historical wipe.
      scale(v, opts) {
        if (v === undefined) return SCALE;
        const n = +v;
        if (!isFinite(n) || n < 1 || n > 6) {
          throw new Error("Watercolor.scale: value must be 1..6, got " + v);
        }
        rebuildScale(n, !!(opts && opts.preserve));
        return api;
      },

      // v2 — Fade half-life in milliseconds. Controls the rate at which
      // deposited pigment decays when fadePainting is on. Range 1000..60000.
      // Half-life of 5000ms means deposited pigment loses half its density
      // every 5 seconds.
      fadeHalfLife(ms) {
        if (ms === undefined) return fadeHalfLifeMs;
        setFadeHalfLifeMs(+ms);
        return api;
      },

      // v2 — WebGL render path (extracted from v0.20). Lazy-init on first
      // toggle; subsequent toggles flip the flag. webglAvailable() returns
      // the result of init (latched after first attempt).
      webgl(v) {
        if (v === undefined) return useGPU;
        if (v && !gpuInitTried) initWebGL();
        if (v && !gpuAvailable) {
          console.warn(
            "Watercolor.webgl(true): WebGL2 init failed; using CPU path.",
          );
          useGPU = false;
          return false;
        }
        useGPU = !!v;
        // Force a render pass on the new path immediately so the toggle feels
        // instantaneous instead of waiting for the next sim step.
        if (useGPU) gpuRender();
        else render(true);
        return useGPU;
      },
      webglAvailable() {
        if (!gpuInitTried) initWebGL();
        return gpuAvailable;
      },
      webglDebugTint(v) {
        if (v !== undefined) gpuDebugTint = !!v;
        return gpuDebugTint;
      },
      webglSmokeTest(v) {
        if (v !== undefined) {
          gpuSmokeTest = !!v;
          if (useGPU && gpuAvailable) gpuRender();
        }
        return gpuSmokeTest;
      },
      webglGpuTextureTest(v) {
        if (v !== undefined) {
          gpuTextureTest = !!v;
          if (useGPU && gpuAvailable) gpuRender();
        }
        return gpuTextureTest;
      },
      webglGpuWetTextureTest(v) {
        if (v !== undefined) {
          gpuWetTextureTest = !!v;
          if (useGPU && gpuAvailable) gpuRender();
        }
        return gpuWetTextureTest;
      },
      webglGpuVelocityTextureTest(v) {
        if (v !== undefined) {
          gpuVelocityTextureTest = !!v;
          if (useGPU && gpuAvailable) gpuRender();
        }
        return gpuVelocityTextureTest;
      },
      gpuSimBrushOnlyTest(v) {
        if (v !== undefined) gpuBrushOnlyTest = !!v;
        return gpuBrushOnlyTest;
      },
      gpuSimTransferOnlyTest(v) {
        if (v !== undefined) gpuTransferOnlyTest = !!v;
        return gpuTransferOnlyTest;
      },
      gpuSimWetDiffusionOnlyTest(v) {
        if (v !== undefined) gpuWetDiffusionOnlyTest = !!v;
        return gpuWetDiffusionOnlyTest;
      },
      gpuSimVelocityOnlyTest(v) {
        if (v !== undefined) gpuVelocityOnlyTest = !!v;
        return gpuVelocityOnlyTest;
      },
      gpuSimAdvectionOnlyTest(v) {
        if (v !== undefined) gpuAdvectionOnlyTest = !!v;
        return gpuAdvectionOnlyTest;
      },
      // v2 — GPU simulation path. Pass an initialized GpuSimHandle to enable,
      // false to disable, or call with no args to query the current state.
      // The handle is created externally via initGpuSim(gl, GW, GH) from
      // the washes-gpu-sim module. This keeps the plain-JS library decoupled
      // from the TypeScript/Vite build pipeline.
      gpuSim(v) {
        if (v === undefined) return useGpuSim;
        if (v === false || v === null) {
          useGpuSim = false;
          return false;
        }
        // v2.4 — a glaze painting needs a handle that carries the dried
        // bands (setLayering). Older handles are refused; the sim stays on
        // the CPU.
        const _glazeHandleOk = (h) => {
          if (_layering !== "glaze") return true;
          if (!h || typeof h.setLayering !== "function") {
            console.warn("Watercolor.gpuSim: this handle has no glaze support (setLayering) — staying on the CPU sim");
            return false;
          }
          try { h.setLayering("glaze"); return true; }
          catch (e) {
            console.warn("Watercolor.gpuSim: GPU glaze unavailable — staying on the CPU sim:", e && e.message);
            return false;
          }
        };
        if (_runs && v) {
          console.warn("Watercolor.gpuSim: runs need the CPU sim — call runs(false) first");
          return false;
        }
        if (_liftBead > 0 && v) {
          console.warn("Watercolor.gpuSim: the lift-off gather needs the CPU sim — call liftBead(0) first");
          return false;
        }
        if (_beading > 0 && v) {
          console.warn("Watercolor.gpuSim: droplet beading needs the CPU sim — call beading(0) first");
          return false;
        }
        // v2.6.2 — a handle is built for one channel count (plane groups
        // are sized at init). Handles that predate `channels` are 3-channel.
        const _handleChOk = (h) => {
          const hch = h && h.channels != null ? h.channels : 3;
          if (hch !== CH) {
            console.warn(
              `Watercolor.gpuSim: this handle is ${hch}-channel but the palette has ${CH} — ` +
              "create the handle with initGpuSim(gl, GW, GH, " + CH + ")");
            return false;
          }
          if (h && h.gridW != null && (h.gridW !== GW || h.gridH !== GH)) {
            console.warn(
              `Watercolor.gpuSim: this handle is ${h.gridW}×${h.gridH} but the grid is ${GW}×${GH} — ` +
              "create a handle at the current grid size");
            return false;
          }
          return true;
        };
        // Accept a handle object (duck-type: has .step and .stampBrush)
        if (v && typeof v === "object" && typeof v.step === "function") {
          if (!_handleChOk(v)) return false;
          if (!_glazeHandleOk(v)) return false;
          gpuSimHandle = v;
          useGpuSim = true;
          _gpuSimStateUploaded = false; // force re-upload on next frame
          return true;
        }
        // v === true: enable if handle already set
        if (v === true && gpuSimHandle) {
          if (!_handleChOk(gpuSimHandle)) return false;
          if (!_glazeHandleOk(gpuSimHandle)) return false;
          useGpuSim = true;
          _gpuSimStateUploaded = false;
          return true;
        }
        console.warn(
          "Watercolor.gpuSim(true): no handle set. Call gpuSim(handle) first.",
        );
        return false;
      },
      // Expose the WebGL2 context and grid dimensions so external code can
      // initialize the GPU sim module without creating a second context.
      gpuSimContext() {
        if (!gpuInitTried) initWebGL();
        return gpuAvailable ? { gl, GW, GH } : null;
      },
      // v0.89 — Quality preset. Bundles scale, advection mode, and a few
      // feature toggles into named tiers. No runtime adaptation — this is
      // a manual knob that embedders can expose to their users via
      // "Quality: High / Medium / Low" UI, or call once at init based on
      // their own heuristic.
      //
      // Trade-offs by preset:
      //   'high'    — scale 1.5, fine grain. Best on desktop.
      //   'medium'  — scale 2.0, library default. Good general baseline.
      //   'low'     — scale 2.75, forces wetnessHeatmap off (skips
      //               overlay pass each frame). Good on phones.
      //   'minimum' — scale 3.5, donor-cell advection, no cursor preview,
      //               no heatmap. Last-resort fallback. WARNING: brings
      //               back the cardinal cross artifact (donor-cell mode);
      //               only use when frame budget is genuinely critical.
      //
      // Reads scale via the api (which triggers a rescale + reallocation)
      // so this is not a free call — expect a frame-or-two pause when
      // applied. Doesn't touch user-set values for things outside the
      // preset's scope (gravity strength, edge mode, mask state, etc.).
      //
      // Calling with no arg returns the most-recently-applied preset
      // name, or null if quality() has never been called.
      quality(preset) {
        // v1.6 — "auto" delegates to the autoPerf governor; the getter
        // reports "auto" whenever the governor is enabled, however it was
        // turned on, so UIs stay truthful.
        if (preset === undefined) return _autoPerf ? "auto" : _qualityCurrent;
        if (preset === "auto") {
          this.autoPerf(true);
          return "auto";
        }
        const presets = {
          high: {
            scale: 1.5,
            advection: "semilag",
            heatmap: null,
            cursor: true,
          },
          medium: {
            scale: 2.0,
            advection: "semilag",
            heatmap: null,
            cursor: true,
          },
          low: {
            scale: 2.75,
            advection: "semilag",
            heatmap: false,
            cursor: true,
          },
          minimum: {
            scale: 3.5,
            advection: "standard",
            heatmap: false,
            cursor: false,
          },
        };
        const p = presets[preset];
        if (!p) {
          console.warn(
            'quality: expected one of "auto"|"high"|"medium"|"low"|"minimum", got',
            preset,
          );
          return _autoPerf ? "auto" : _qualityCurrent;
        }
        // v1.6 — an explicit manual preset takes the wheel back from the
        // governor (restores the base scale art-preservingly first).
        if (_autoPerf) this.autoPerf(false);
        // v1.6.1 — switching quality presets keeps the painting: the scale
        // change resamples rather than wipes. (The Resolution slider keeps
        // its historical wipe — scale() without options is unchanged.)
        api.scale(p.scale, { preserve: true });
        api.advectionMode(p.advection);
        if (p.heatmap === false) api.wetnessHeatmap(false);
        // heatmap === null means "don't touch user's setting" (high/medium presets)
        api.cursorPreview(p.cursor);
        _qualityCurrent = preset;
        return preset;
      },

      // v0.90 — Pause the simulation. Stops simStep, fadeStep, time-wash,
      // and animation steps. The rAF loop continues so input can still
      // produce renders (when acceptInput is true) and so resume() takes
      // effect immediately on the next frame.
      //
      //   wc.pause()                            — freeze sim, ignore input
      //   wc.pause({ acceptInput: true })       — freeze sim, accept paint input
      //
      // While paused-with-acceptInput, the user (or programmatic code via
      // splash/paintAt/traceSVG) can deposit new pigment. Each deposit
      // triggers a one-shot render so the user sees their stroke
      // immediately. The deposits sit inert until resume() — they don't
      // bleed, flow, or evaporate while paused.
      //
      // Pointer events on the canvas are ignored when paused without
      // acceptInput. The canvas's CSS pointer-events is unchanged
      // (parent overlays and other listeners still work normally); only
      // the lib's own pointer handlers short-circuit.
      pause(opts) {
        opts = opts || {};
        if (_paused) {
          // Already paused — just update acceptInput if it changed.
          _pauseAcceptInput = !!opts.acceptInput;
          return api;
        }
        _paused = true;
        _pauseAcceptInput = !!opts.acceptInput;
        _pauseStartedAt =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        // If a stroke was in progress when pause was called and we're
        // not accepting input, end it cleanly so the user can't return
        // to a half-state on resume.
        if (!_pauseAcceptInput) {
          _isPainting = false;
          _activePointerId = null;
          _pendingPaintX = null;
          _pendingPaintY = null;
        }
        return api;
      },

      // v0.90 — Resume from pause. Adjusts wall-clock timer references
      // for any animations that were mid-flight at pause time, so they
      // pick up where they left off instead of jumping ahead by the
      // pause duration.
      resume() {
        if (!_paused) return api;
        const now =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        const pauseDuration = now - _pauseStartedAt;
        // SVG trace state has a wall-clock startTime; shift it forward
        // by the pause duration so easing continues from where it was.
        if (
          typeof svgTraceState !== "undefined" &&
          svgTraceState &&
          svgTraceState.startTime
        ) {
          svgTraceState.startTime += pauseDuration;
        }
        _paused = false;
        _pauseAcceptInput = false;
        _pauseDirty = false;
        // The sim has been frozen for an arbitrary amount of time; cells
        // may have been marked dirty by deposits during pause. Force a
        // wake so the sim restarts processing them.
        markCanvasActive();
        return api;
      },

      // v0.90 — Pause state inspector. Returns false when running,
      // or an object { acceptInput: boolean } when paused. Using a
      // falsy-or-object return lets callers do both
      // `if (wc.paused())` and `wc.paused()?.acceptInput`.
      paused() {
        if (!_paused) return false;
        return { acceptInput: _pauseAcceptInput };
      },

      // v0.80 — Toggle the amber overlay that visualizes masked cells.
      // When false, mask freezing is unchanged (flow continues to skip
      // masked cells) but the tint is hidden so masked regions render as
      // ordinary paper/pigment. Useful for screenshots or when the mask
      // shouldn't compete visually with the wash. Default true.
      maskTint(v) {
        if (v !== undefined) {
          _maskTintVisible = !!v;
          // Force an immediate render so the toggle feels instant.
          if (useGPU) gpuRender();
          else render(true);
        }
        return _maskTintVisible;
      },

          // ──────────────────────────────────────────────────────────────
          // v0.95 / v0.96 / v0.97 / v0.98 forward-port (CPU branch parity).
          // Notes for the GPU sim branch:
          //   - maskRect / unmaskRect mutate the CPU mask[] array. We call
          //     _gpuResync() at the end to push the new mask to the GPU
          //     deposit-alpha channel.
          //   - Ink layer (inkPaintLoad / inkWaterLoad / clearInk) is CPU-
          //     only at the moment; the GPU compositor doesn't read the
          //     ink texture yet, so calls are functional state-only.
          //   - brushMode / dryness / dry* affect the CPU deposit loop
          //     only. GPU stampBrush bypasses CPU paintAt, so these knobs
          //     are inert when GPU sim is active.
          // ──────────────────────────────────────────────────────────────
      maskRect(displayX, displayY, displayW, displayH, radii) {
        maskRectDisplay(displayX, displayY, displayW, displayH, radii);
        _gpuResync();
        return api;
      },

      // v0.96 — Inverse of maskRect. Clears mask cells inside a
      // rounded rectangle so subsequent paint operations can deposit
      // there. Useful for "open a window" effects in masked regions
      // (link hover splashes inside a masked card, for example).
      //
      //   wc.unmaskRect(linkX, linkY, linkW, linkH)        // square
      //   wc.unmaskRect(linkX, linkY, linkW, linkH, 4)     // rounded
      //
      // If un-masking clears the last masked cells in the field, the
      // mask system flips off entirely (mask-tracking returns to its
      // fast no-mask path). Otherwise the global maskRect bounding box
      // is left alone; the per-cell mask check inside sim functions
      // still gives correct results — just slightly less efficient
      // than a tight bbox would be.
      unmaskRect(displayX, displayY, displayW, displayH, radii) {
        unmaskRectDisplay(displayX, displayY, displayW, displayH, radii);
        _gpuResync();
        return api;
      },

      // v0.97 — Ink pigment. A separate single-channel layer alongside
      // the K-M pigments. Renders as a darkening multiplier on top of
      // the pigment-rendered color. Default high paint load + low water
      // load: crisp deposits that bloom only when external wet pigment
      // reaches them.
      //
      // Usage matches the regular pigment API:
      //   wc.pigment('ink');
      //   wc.paintAt(gx, gy, gridR);          // strength = current
      //   wc.paintAt(gx, gy, gridR, 'ink', s); // explicit
      //
      // Per-pigment load defaults (independent of paintLoad/waterLoad
      // globals which apply to K-M pigments):
      //
      //   wc.inkPaintLoad(v?)  — default 1.0 (saturate immediately)
      //   wc.inkWaterLoad(v?)  — default 0.05 (minimal self-bleed)
      //
      //   wc.clearInk()        — zero out the ink field everywhere
      inkPaintLoad(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0) {
            console.warn('inkPaintLoad: expected non-negative number, got', v);
            return inkPaintLoadDefault;
          }
          inkPaintLoadDefault = n;
        }
        return inkPaintLoadDefault;
      },
      inkWaterLoad(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0) {
            console.warn('inkWaterLoad: expected non-negative number, got', v);
            return inkWaterLoadDefault;
          }
          inkWaterLoadDefault = n;
        }
        return inkWaterLoadDefault;
      },
      clearInk() {
        for (let i = 0; i < N; i++) ink[i] = 0;
        inkActive = false;
        if (useGPU) gpuRender(); else render(true);
        return api;
      },

      // v0.98 — Dry brush mode. First-class brush behavior alongside
      // pigment selection. When mode is 'dry', paint deposit through
      // paintAt is modulated by paper-tooth rejection + bristle skip +
      // motion-direction anisotropy. Composes with all K-M pigments
      // (rose, yellow, blue) — pick a pigment, then pick how to apply
      // it. Currently only K-M pigments respect dry mode; ink, water,
      // lift, mask, and paper brushes ignore it (their semantics
      // don't have a "dry vs wet" analog).
      //
      //   wc.brushMode()           → 'wet' | 'dry'
      //   wc.brushMode('dry')      → switch to dry mode
      //   wc.brushMode('wet')      → switch back to wet (normal)
      //
      //   wc.dryness()             → 0..1 composite slider
      //   wc.dryness(0.5)          → half-dry: visible paper texture, mild
      //                              streaking, some water reduction
      //
      // Sub-knobs for fine control. Each defaults to a value that
      // produces a balanced look when combined under the composite
      // slider; tune individually if you want, e.g., paper texture
      // without directional streaking.
      //
      //   wc.dryPaperReject(v?)    → strength of paperH-driven rejection (default 0.65)
      //   wc.dryAnisotropy(v?)     → motion-direction streak strength    (default 0.6)
      //   wc.dryBrushSkip(v?)      → fine random per-cell skip variance  (default 0.5)
      brushMode(v) {
        if (v !== undefined) {
          // 'dry' is a legacy alias for 'crayon' (the original v0.98
          // shipped just 'wet' and 'dry'; renaming 'dry' to 'crayon'
          // keeps the old call site working).
          const valid = ['wet', 'crayon', 'dry', 'dryBrush', 'salt', 'splatter'];
          if (valid.indexOf(v) === -1) {
            // v1.2 (item 7) — fail loud on an unknown brush mode instead of
            // silently keeping the old one. A typo'd name was previously a
            // no-op, leaving callers unsure whether e.g. 'salt' grain was ever
            // applied. Throwing surfaces the mistake at the call site.
            throw new Error(
              "brushMode: unknown mode '" + v + "'. Valid: " + valid.join(', ') +
                " (see Washes.brushModes / wc.brushModes()).",
            );
          }
          _brushMode = v;
          // Reset last-stamp tracking when mode changes mid-stroke so
          // the first textured stamp doesn't inherit a stale direction.
          _lastStampX = -1;
          _lastStampY = -1;
        }
        return _brushMode;
      },
      dryness(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0 || n > 1) {
            console.warn('dryness: expected number in 0..1, got', v);
            return _drynessAmount;
          }
          _drynessAmount = n;
        }
        return _drynessAmount;
      },
      dryPaperReject(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0 || n > 1) {
            console.warn('dryPaperReject: expected number in 0..1, got', v);
            return _dryPaperReject;
          }
          _dryPaperReject = n;
        }
        return _dryPaperReject;
      },
      dryAnisotropy(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0 || n > 1) {
            console.warn('dryAnisotropy: expected number in 0..1, got', v);
            return _dryAnisotropy;
          }
          _dryAnisotropy = n;
        }
        return _dryAnisotropy;
      },
      dryBrushSkip(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n) || n < 0 || n > 1) {
            console.warn('dryBrushSkip: expected number in 0..1, got', v);
            return _dryBrushSkip;
          }
          _dryBrushSkip = n;
        }
        return _dryBrushSkip;
      },

      // v2 — Render real KM-compositor pigment swatches into the given

      // v0.86 — Wetness heatmap overlay. Visualizes wet[] as a two-color
      // gradient on top of the painting. Cells below MASK_THRESHOLD render
      // transparent so dry areas show the painting underneath unchanged.
      //
      //   wc.wetnessHeatmap()                                   // returns boolean
      //   wc.wetnessHeatmap(true)                               // enable
      //   wc.wetnessHeatmap(false)                              // disable
      //   wc.wetnessHeatmap(true, '#fcf3a7', '#296fa7')         // enable + set colors
      //   wc.wetnessHeatmap({ enabled: true, low: '#abc', high: '#def' })
      //
      // Colors accept '#rgb', '#rrggbb', or [r, g, b] 0..255 arrays.
      wetnessHeatmap(arg1, lowColor, highColor) {
        // Read mode
        if (arg1 === undefined) return _wetnessHeatmapEnabled;
        // Object form
        let enabled, low, high;
        if (typeof arg1 === "object" && arg1 !== null && !Array.isArray(arg1)) {
          enabled = !!arg1.enabled;
          low = arg1.low;
          high = arg1.high;
        } else {
          enabled = !!arg1;
          low = lowColor;
          high = highColor;
        }
        _wetnessHeatmapEnabled = enabled;
        if (low !== undefined)
          _wetnessLowColor = _parseHeatmapColor(low, _wetnessLowColor);
        if (high !== undefined)
          _wetnessHighColor = _parseHeatmapColor(high, _wetnessHighColor);
        // Force a render so the toggle/color change shows immediately even
        // if the sim is idle.
        if (useGPU) gpuRender();
        else render(true);
        return _wetnessHeatmapEnabled;
      },

      // v0.81 — Edge boundary mode.
      //   'closed'         (default) — all four edges reflect; mass conserved.
      //                                Gravity bias NOT applied.
      //   'closed-gravity' (v0.88)  — closed edges (no drainage), but
      //                                gravity bias IS applied. Pigment piles
      //                                at downwind edges; pair with edgeFade()
      //                                to hide the buildup visually.
      //   'open'           — all four edges drain. No bias by default.
      //   'gravity'        — edges open in the direction of gravity; bias active.
      // See docs section "Edge modes" for visual description.
      edgeMode(v) {
        if (v !== undefined) {
          if (
            v !== "closed" &&
            v !== "closed-gravity" &&
            v !== "open" &&
            v !== "gravity"
          ) {
            console.warn(
              'edgeMode: expected "closed" | "closed-gravity" | "open" | "gravity", got',
              v,
            );
            return _edgeMode;
          }
          _edgeMode = v;
          _edgeModeExplicit = true;
          _recomputeEdgeState();
        }
        return _edgeMode;
      },
      // 8-compass direction. Ignored when edgeMode is 'closed'.
      // Pure cardinals: 'up' | 'right' | 'down' | 'left'.
      // Diagonals: 'up-right' | 'down-right' | 'down-left' | 'up-left'.
      gravityDirection(v) {
        if (v !== undefined) {
          // v1.1 — accept an angle in degrees (0 = right, 90 = down) or a
          // {x, y} vector, in addition to the named compass strings.
          if (typeof v === "number") {
            const a = (v * Math.PI) / 180;
            return api.gravityVector(Math.cos(a), Math.sin(a));
          }
          if (v && typeof v === "object" && "x" in v && "y" in v)
            return api.gravityVector(v.x, v.y);
          if (!_COMPASS[v]) {
            console.warn("gravityDirection: unknown direction", v);
            return _gravityDir;
          }
          _gravityVec = null;
          _gravityDir = v;
          if (_gravityStrength > 0 && _edgeMode === "closed" && !_edgeModeExplicit)
            _edgeMode = "closed-gravity";
          _recomputeEdgeState();
          return api;
        }
        return _gravityVec ? { x: _gravityVec.x, y: _gravityVec.y } : _gravityDir;
      },
      // 0.0 (no pull) to ~1.0 (a hard pull as strong as VEL_CLAMP itself).
      // Practical range: 0 to ~0.25. Values above 0.5 feel like the page
      // is being shaken rather than tilted.
      gravityStrength(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n)) {
            console.warn("gravityStrength: expected number, got", v);
            return _gravityStrength;
          }
          _gravityStrength = Math.max(0, n);
          // v1.1 — gravity now "just works": a positive strength in the
          // default closed-edge mode previously had no effect (bias only
          // applies in gravity/closed-gravity modes). Auto-promote
          // closed→closed-gravity, and revert when strength returns to 0.
          if (_gravityStrength > 0 && _edgeMode === "closed" && !_edgeModeExplicit)
            _edgeMode = "closed-gravity";
          else if (_gravityStrength === 0 && _edgeMode === "closed-gravity" && !_edgeModeExplicit)
            _edgeMode = "closed";
          _recomputeEdgeState();
          return api;
        }
        return _gravityStrength;
      },

      // v0.88 — Edge fade. Smoothstep alpha falloff in the last N grid
      // cells at each edge. 0 disables. Independent of edge mode —
      // composes with closed / closed-gravity / open / gravity.
      //
      // Primary use case: pair with 'closed-gravity' mode to get gravity
      // dynamics (pigment drifts in a direction) without the visible
      // edge buildup that closed-mode would otherwise show. The pigment
      // is still mathematically present at the edge; the render just
      // makes it transparent.
      //
      //   wc.edgeFade()        // returns current value (number, 0 = off)
      //   wc.edgeFade(0)       // disable
      //   wc.edgeFade(24)      // 24-cell falloff zone at each edge
      edgeFade(v) {
        if (v !== undefined) {
          const n = +v;
          if (!isFinite(n)) {
            console.warn("edgeFade: expected number, got", v);
            return _edgeFadePixels;
          }
          _edgeFadePixels = Math.max(0, n);
          // Force a render so the change feels instantaneous.
          if (useGPU) gpuRender();
          else render(true);
        }
        return _edgeFadePixels;
      },

      // v0.84 — Maximum per-cell velocity magnitude after the
      // pressure/viscosity/drag update. Auto-computed from SCALE by
      // default (so display-pixel speed is resolution-invariant), but
      // can be overridden manually. Pass `null` to restore the
      // auto-computed default and re-enable resolution-coupled recompute.
      //
      // CFL note: non-semi-Lagrangian advection modes (standard, clamp,
      // substep) require VEL_CLAMP * (DT * 0.7) * 2 < 1, i.e.
      // VEL_CLAMP < ~1.7. Above that, those modes will produce cardinal
      // cross artifacts again. Semi-Lagrangian (the default) has no CFL
      // bound, so high VEL_CLAMP values are safe in that mode. The lib
      // does NOT enforce the bound — the caller can pass any value and
      // see what happens, which is useful for stylistic exploration.
      velocityClamp(v) {
        if (v === undefined) return VEL_CLAMP;
        if (v === null) {
          _velocityClampManual = false;
          VEL_CLAMP = Math.min(1.5, 1.0 * inv_s);
          return VEL_CLAMP;
        }
        const n = +v;
        if (!isFinite(n) || n <= 0) {
          console.warn(
            "velocityClamp: expected positive number or null, got",
            v,
          );
          return VEL_CLAMP;
        }
        VEL_CLAMP = n;
        _velocityClampManual = true;
        return VEL_CLAMP;
      },

      // v2 — Performance instrumentation. perf(true) starts recording per-
      // frame timings into a ring buffer; perfMetrics() returns the current
      // snapshot (fps, p50/p95/p99 frame times, per-phase ms, active cells,
      // heap delta, Long Animation Frame count). The host UI polls this to
      // update its overlay — the lib doesn't touch DOM for perf display.
      // v0.28 — Mobile mode. Auto-detected via matchMedia('(pointer: coarse)')
      // but the caller can override via options.mobile, and the host UI can
      // flip at runtime here. When on, three palm-rejection heuristics gate
      // pointer events: contact-size, pen-then-touch lockout, and first-
      // touch-wins. See the POINTER PAINTING block for details.
      mobile(v) {
        if (v === undefined) return _mobileMode;
        _mobileMode = !!v;
        // If a stroke is in progress when mode changes, reset state so the
        // next pointer event starts cleanly without dangling active IDs.
        if (_isPainting) {
          _isPainting = false;
          _activePointerId = null;
          _activePointerType = null;
          _pendingPaintX = null;
          _pendingPaintY = null;
        }
        return _mobileMode;
      },
      // One-time device detection latched at create(). Useful for "is this
      // a touch device?" without forcing mobile mode to be on.
      mobileDetected() {
        return _mobileDetected;
      },

      // v0.34 — Cursor preview toggle. The lib doesn't render the cursor
      // element itself (the host wiring owns the DOM), but the canonical
      // "is the cursor preview on?" boolean lives here so it can be set
      // via { cursorPreview } in create-options and flipped via this
      // setter. The wiring listens for the 'cursorpreviewchange' event on
      // targetEl to enable/disable its cursor element.
      cursorPreview(v) {
        if (v === undefined) return _cursorPreview;
        _cursorPreview = !!v;
        _emit("cursorpreviewchange", { enabled: _cursorPreview });
        targetEl.dispatchEvent(
          new CustomEvent("cursorpreviewchange", {
            detail: { enabled: _cursorPreview },
          }),
        );
        return _cursorPreview;
      },

      // v0.37 — Gouache mode. Swaps the active pigment set between
      // PIGMENTS_TRANSPARENT (default, Curtis et al. 1997 watercolor K/S
      // values) and PIGMENTS_OPAQUE (high-scattering gouache values that
      // render vibrantly on dark paper). Toggling at runtime affects both
      // new strokes AND the rendering of already-deposited pigment — the
      // K/S values are read per-frame by the compositor, so existing
      // pigment in the d[]/g[] arrays just looks different under the new
      // physics. Useful: pair with paperColor() to switch between light-
      // mode (transparent on cream) and dark-mode (gouache on near-black)
      // themes without resetting the canvas. Dispatches 'gouachechange'
      // on targetEl so swatches and any host UI can refresh.
      //
      // v0.51 — Now accepts a third value 'auto', which LERPs between
      // the two pigment sets based on the perceptual luminance of the
      // current paper color. paperColor() changes while in auto mode
      // re-LERP automatically. Reading gouacheMode() returns one of
      // false | true | 'auto'. Also accepts a number in [0, 1] for direct
      // manual control of the LERP amount (escape hatch for testing /
      // procedural use); reading returns the boolean / 'auto' state, not
      // the numeric.
      // ── v1.10 — custom pigment palettes ──────────────────────────────
      // pigments([...]) redefines the three working pigments. Each entry is
      // either { color:'#hex'|css, density?, staining?, granulation?, name? }
      // (K/S derived from the color) or an explicit { K:[3], S:[3], ... }.
      // pigments(null) restores the stock palette. pigments() returns the
      // current resolved records. The 3-channel simulation is unchanged —
      // indices 0/1/2 (and the names 'rose'/'yellow'/'blue') now map to your
      // inks. Not a per-frame call: it forces a full recomposite.
      // v2.5 — entries may also be bare strings: slugs or display names
      // from the built-in PIGMENT_LIBRARY (Curtis et al. 1997 Figure 5) —
      // palette(['french-ultramarine', 'burnt-umber', 'hansa-yellow']).
      // Strings and spec objects mix freely; see pigmentLibrary().
      palette(list) {
        if (list === undefined) {
          return (_customPigments || PIGMENTS).map((p) => ({
            name: p.name, slug: p.slug || null, color: p.color || null,
            K: p.K.slice(), S: p.S.slice(),
            density: p.density, staining: p.staining, granulation: p.granulation,
            liftability: p.liftability == null ? null : p.liftability,
          }));
        }
        // v2.6 — any length ≥ 1. The palette's length IS the channel
        // count: growing appends empty channels (existing paint intact);
        // shrinking DROPS the removed channels' paint, with a warning
        // naming the mass it discarded. palette(null) restores the stock
        // 3-channel set (dropping channels 3+ the same way).
        let next;
        if (list === null) next = null;
        else {
          if (!Array.isArray(list) || list.length < 1)
            throw new Error("pigments(list): expected a non-empty array of pigment specs (the list's length sets the channel count)");
          next = list.map((p, i) => _normalizePigment(p, i));
        }
        const newCH = next ? next.length : 3;
        if (newCH !== CH) {
          // (T4) leave the GPU sim FIRST, fetching before any realloc.
          // v2.6.2 — the handle's plane groups are sized per channel count:
          // an auto-created (gpu: true) handle is rebuilt below at the new
          // CH; an externally attached one falls back to the CPU sim. The
          // WebGL render needs no fallback — gpuRender() rebuilds its
          // program when the channel count drifts.
          _gpuFetchToCpu();
          const _reAuto = useGpuSim && _autoGpuHandle;
          if (useGpuSim) {
            useGpuSim = false;
            if (_autoGpuHandle) {
              if (gpuSimHandle && typeof gpuSimHandle.destroy === "function") {
                try { gpuSimHandle.destroy(); } catch (_) {}
              }
              gpuSimHandle = null;
              _autoGpuHandle = false;
            } else {
              console.warn("[washes] palette: the GPU sim handle is sized per channel count — back on the CPU sim (re-attach with gpuSim(handle))");
            }
          }
          if (newCH < CH) {
            let dropped = 0;
            for (let k = newCH; k < CH; k++) {
              for (let i = 0; i < N; i++) {
                dropped += g[k][i] + d[k][i];
                if (fBase !== null) dropped += fBase[k][i] + fTop[k][i];
              }
            }
            if (dropped > 0)
              console.warn(
                "[washes] palette: shrinking " + CH + " → " + newCH +
                " channels drops " + dropped.toFixed(3) +
                " units of paint in channels " + newCH + ".." + (CH - 1),
              );
            const cut = (arr) => { if (arr) arr.length = newCH; };
            cut(g); cut(d); cut(g_tmp); cut(fBase); cut(fTop); cut(dVel);
          } else {
            const grow = (arr) => {
              if (!arr) return;
              while (arr.length < newCH) arr.push(new Float32Array(N));
            };
            grow(g); grow(d); grow(g_tmp); grow(fBase); grow(fTop); grow(dVel);
          }
          CH = newCH;
          if (rainbowW.length !== CH) updateRainbowWeights(0);
          if (currentPigment >= CH) currentPigment = CH - 1;
          _customPigments = next;
          _applyActivePigments();
          _simCore.refreshBindings();
          setActiveRectFull();
          // v2.6.2 — rebuild the auto GPU handle at the new channel count
          // (it re-pushes the just-resized CPU state itself).
          if (_reAuto) _autoGpuCreate();
          if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) gpuRender();
          else render(true);
          _emit("palettechange", { custom: !!_customPigments, channels: CH });
          targetEl.dispatchEvent(new CustomEvent("palettechange", { detail: { custom: !!_customPigments, channels: CH } }));
          targetEl.dispatchEvent(new CustomEvent("pigmentchange", { detail: { index: currentPigment, palette: true } }));
          return this;
        }
        _customPigments = next;
        _applyActivePigments();
        setActiveRectFull();
        if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) gpuRender(); else render(true);
        _emit("palettechange", { custom: !!_customPigments, channels: CH });
        // v2.0.0 — all-lowercase DOM mirror (was camelCase 'paletteChange').
        targetEl.dispatchEvent(new CustomEvent("palettechange", { detail: { custom: !!_customPigments, channels: CH } }));
        // v1.12.1 — also fire 'pigmentchange' so hosts that already refresh
        // their swatches on pigment events (the standard wiring) pick up the
        // new pigment appearance without needing to know about palette().
        targetEl.dispatchEvent(new CustomEvent("pigmentchange", { detail: { index: currentPigment, palette: true } }));
        return this;
      },
      // v2.5 — the built-in named pigment library: all 12 measured
      // watercolor formulae of Curtis et al. (1997) Figure 5, as
      // { slug, name, K, S, density, staining, granulation } records.
      // Read-only: returns fresh deep copies on every call. Load any 3
      // via palette() using the slugs (or display names) directly.
      pigmentLibrary() {
        return PIGMENT_LIBRARY.map((p) => _libraryPigment(p.slug));
      },
      // v2.6 — the live pigment-channel count. Set by create({ pigments })
      // and palette() (the list's length IS the channel count); 3 for the
      // stock set. Read-only: resize through palette().
      channels() {
        return CH;
      },

      // v2.4 — layering(mode?) — 'mixed' (default: one deposit buffer,
      // dried paint re-dissolves and mixes) or 'glaze' (dried paint moves
      // into fixed bands, re-wetting releases only reactivation × its
      // liftability, and render layers the bands). Switching folds the
      // painting: → 'glaze' turns already-dry deposit into the top band
      // (wet cells keep theirs as fresh paint); → 'mixed' merges the
      // bands back into d[] under mixed mode's 1.0 per-pigment cap (warns
      // with the amount clipped).
      layering(mode) {
        if (mode === undefined) return _layering;
        if (mode !== "mixed" && mode !== "glaze")
          throw new Error(
            "layering: expected 'mixed' or 'glaze', got " + JSON.stringify(mode)
          );
        if (mode === _layering) return api;
        _gpuFetchToCpu();
        if (mode === "glaze") {
          _ensureGlazeBuffers();
          for (let i = 0; i < N; i++) {
            if (wet[i] !== 0) continue;
            let any = false;
            for (let k = 0; k < CH; k++) {
              if (d[k][i] !== 0) { any = true; break; }
            }
            if (any) {
              for (let k = 0; k < CH; k++) {
                fTop[k][i] = d[k][i];
                d[k][i] = 0;
              }
            }
            fArm[i] = 1;
          }
          _layering = "glaze";
          _glazeGpuEnter("layering('glaze')");
        } else {
          let clipped = 0;
          for (let k = 0; k < CH; k++) {
            const dk = d[k], bk = fBase[k], tk = fTop[k];
            for (let i = 0; i < N; i++) {
              const t = dk[i] + bk[i] + tk[i];
              if (t > MAX_PIGMENT) {
                clipped += t - MAX_PIGMENT;
                dk[i] = MAX_PIGMENT;
              } else dk[i] = t;
            }
          }
          _zeroGlazeBuffers();
          _layering = "mixed";
          _glazeGpuLeave();
          if (clipped > 0)
            console.warn(
              "[washes] layering('mixed'): " + clipped.toFixed(3) +
              " units of dried pigment exceeded mixed mode's 1.0-per-pigment cap and were discarded"
            );
        }
        markCanvasActive();
        _gpuResync();
        if (useGPU && gpuAvailable) gpuRender(); else render(true);
        return api;
      },
      // v2.4 — reactivation(x?) — glaze only: the share (0..1, default
      // 0.05) of a dried cell's top band that re-dissolves ONCE when the
      // cell is re-wetted, scaled per pigment by liftability (default
      // 1/staining). Independent of how long the new wash stays wet.
      // v2.4 — runs(v?) — let FREE water (whatever a cell holds above what
      // the paper absorbs) flow downhill while gravity is on, carrying its
      // suspended pigment: a loaded stroke on a tilted sheet drips and runs
      // instead of pooling at its own lower edge. No effect without gravity
      // (edgeMode 'gravity'/'closed-gravity' with gravityStrength > 0).
      // Runs on the CPU sim (the GPU sim is handed back to the CPU).
      runs(v) {
        if (v === undefined) return _runs;
        _runs = !!v;
        if (_runs && useGpuSim) {
          _gpuFetchToCpu();
          useGpuSim = false;
          console.warn("[washes] runs(true): runs need the CPU sim — GPU sim disabled");
        }
        if (_runs) markCanvasActive();
        return api;
      },
      // v2.6 — runFront(x?) — rounded run fronts: 0 (off, default) .. 1.
      // At 0 a run's head streams nearly all its free water into one cell
      // a pass — faster than the channel behind feeds it — so the front is
      // a starved one-cell point: a growing wedge. With x on, the head
      // slows against dry paper (water mounds into a bulb behind the
      // contact line) and its push lands as a 3-cell cap, so the run
      // advances as a rounded bead in motion. Only shapes the dry-paper
      // contact line; wet-into-wet flow and everything with runs off are
      // untouched. No effect unless runs are on (and gravity, their rule).
      runFront(v) {
        if (v === undefined) return _runFront;
        const n = +v;
        if (!isFinite(n)) {
          throw new Error("runFront: expected a number 0..1, got " + JSON.stringify(v));
        }
        _runFront = n < 0 ? 0 : n > 1 ? 1 : n;
        return api;
      },
      // v2.5 — lift-off bead gather: 0 (off, default) .. 1. At stroke end
      // (pointer lift or penUp()) a well-loaded deposit contracts toward
      // the lift point — the meniscus-snap inverse of edge darkening; the
      // rim re-forms as the dimple decays. The gate samples the PAPER, so
      // dry-brush strokes never bead. Needs the CPU sim (the gate reads
      // the CPU wet field), same rule as runs.
      liftBead(v) {
        if (v === undefined) return _liftBead;
        const n = +v;
        if (!isFinite(n)) {
          throw new Error("liftBead: expected a number 0..1, got " + JSON.stringify(v));
        }
        _liftBead = n < 0 ? 0 : n > 1 ? 1 : n;
        if (_liftBead > 0 && useGpuSim) {
          _gpuFetchToCpu();
          useGpuSim = false;
          console.warn("[washes] liftBead(x): the lift-off gather needs the CPU sim — GPU sim disabled");
        }
        return api;
      },
      // v2.5 — droplet beading: 0 (off, default) .. 1. Surface tension
      // pins a standing bead's edge against dry paper during capillary
      // spread: a loaded droplet holds its footprint while its damp halo
      // dies, and dries into a compact concentrated mark instead of a
      // pale wash. Needs the CPU sim (the GPU wet-diffusion shader has
      // no pin), same rule as runs.
      beading(v) {
        if (v === undefined) return _beading;
        const n = +v;
        if (!isFinite(n)) {
          throw new Error("beading: expected a number 0..1, got " + JSON.stringify(v));
        }
        _beading = n < 0 ? 0 : n > 1 ? 1 : n;
        if (_beading > 0 && useGpuSim) {
          _gpuFetchToCpu();
          useGpuSim = false;
          console.warn("[washes] beading(x): droplet beading needs the CPU sim — GPU sim disabled");
        }
        return api;
      },
      // v2.5 — the pigment lead at a beading contact line: 0..5, default
      // 1.6. Does nothing while beading is 0, so it never touches the
      // GPU state on its own.
      beadingLead(v) {
        if (v === undefined) return _beadingLead;
        const n = +v;
        if (!isFinite(n)) {
          throw new Error("beadingLead: expected a number 0..5, got " + JSON.stringify(v));
        }
        _beadingLead = n < 0 ? 0 : n > 5 ? 5 : n;
        return api;
      },
      reactivation(x) {
        if (x === undefined) return _reactivation;
        const n = +x;
        if (!isFinite(n))
          throw new Error("reactivation: expected a number 0..1, got " + JSON.stringify(x));
        _reactivation = n < 0 ? 0 : n > 1 ? 1 : n;
        return api;
      },
      // v2.5 — glaze only: how strongly the pigment and rainbow brushes
      // work dried glazes back into a wet wash (scrub-to-lift). Scales
      // with brush pressure (and pointer pressure) and paint load; what
      // comes loose suspends into the wash and muddies it — nothing
      // leaves with the brush. 0 restores the near-inert v2.4 behavior.
      scrub(x) {
        if (x === undefined) return _pigmentScrub;
        const n = +x;
        if (!isFinite(n))
          throw new Error("scrub: expected a number 0..1, got " + JSON.stringify(x));
        _pigmentScrub = n < 0 ? 0 : n > 1 ? 1 : n;
        return api;
      },
      // v2.5 — glaze only: while a cell is wet, deposited pigment lodges
      // one-way into the top dried band (fast for staining pigments, a
      // trickle for liftable ones, scaled by the paper tooth), so running
      // water leaves a stain trail instead of sweeping the paper clean.
      // Recoverable only via the scrub/lift verbs. 0 = off.
      wetStain(x) {
        if (x === undefined) return _wetStain;
        const n = +x;
        if (!isFinite(n))
          throw new Error("wetStain: expected a number 0..1, got " + JSON.stringify(x));
        _wetStain = n < 0 ? 0 : n > 1 ? 1 : n;
        return api;
      },

      // v2.6 — wet darkening: wet cells render darker, like real paper that
      // is soaked, and the effect fades as they dry. Render-only (the sim is
      // untouched); 0 (the default) is bit-exact with previous output.
      wetDarken(x) {
        if (x === undefined) return _wetDarken;
        const n = +x;
        if (!isFinite(n))
          throw new Error("wetDarken: expected a number 0..1, got " + JSON.stringify(x));
        const next = n < 0 ? 0 : n > 1 ? 1 : n;
        if (next !== _wetDarken) {
          _wetDarken = next;
          if (useGPU && gpuAvailable) gpuRender(); else render(true);
        }
        return api;
      },

      gouacheMode(v) {
        // v2.6 — with an N-channel custom palette the stock/gouache sets
        // (forever 3-long) can't become active; say so instead of silently
        // recording a mode that has no effect.
        if (v !== undefined && CH !== 3)
          console.warn("[washes] gouacheMode: an N-channel custom palette is active — gouache has no effect until palette(null)");
        if (v === undefined) return _gouacheMode;
        let next;
        if (v === "auto") next = "auto";
        else if (typeof v === "number") {
          // Direct LERP. Recompute and set PIGMENTS to the LERPed array.
          // Treated as a transient/manual override — reading gouacheMode
          // back doesn't return the number, it returns the closest of
          // false/true/'auto' for the reader's sanity. The lerp value
          // itself is queryable via gouacheLerpAmount().
          next = v <= 0 ? false : v >= 1 ? true : "auto";
          if (next === "auto") _recomputeLerpedPigments(v);
        } else next = !!v;
        if (next === _gouacheMode) {
          // Special case: gouacheMode('auto') called while already in auto
          // should still re-LERP (paper may have changed and the caller
          // wants an explicit refresh). Skip the early return.
          if (next !== "auto") return _gouacheMode;
        }
        _gouacheMode = next;
        if (next === "auto") {
          // Re-LERP from current paper darkness unless a numeric override
          // already set the value above.
          if (typeof v !== "number") _recomputeLerpedPigments(_paperDarkness());
          PIGMENTS = PIGMENTS_LERPED;
        } else if (!_customPigments) {
          PIGMENTS = next ? PIGMENTS_OPAQUE : PIGMENTS_TRANSPARENT;
        }
        // v1.10 — if a custom palette is active it stays active regardless
        // of gouache; _gouacheMode is still recorded above for when the
        // palette is later cleared.
        if (_customPigments) PIGMENTS = _customPigments;
        // Force a full re-render so already-deposited pigment recomposites
        // under the new K/S values. The CPU/GPU render paths read
        // PIGMENTS[i] at function entry every frame, so no caches to
        // invalidate — just need the next render to be full-canvas, not
        // active-rect-only.
        setActiveRectFull();
        if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) {
          gpuRender();
        } else {
          render(true);
        }
        _emit("gouachechange", { enabled: _gouacheMode, lerpAmount: _gouacheLerpT });
        targetEl.dispatchEvent(
          new CustomEvent("gouachechange", {
            detail: { enabled: _gouacheMode, lerpAmount: _gouacheLerpT },
          }),
        );
        return _gouacheMode;
      },

      // v0.51 — Current LERP amount between transparent (0) and opaque (1)
      // pigments. Reads the value most recently used to compute
      // PIGMENTS_LERPED. While in auto mode this is the paper-darkness-
      // driven value; with explicit gouacheMode(0..1) calls it reflects
      // that value. Useful for UIs that want to display "how gouache-y"
      // the painting currently is.
      gouacheLerpAmount() {
        return _gouacheLerpT;
      },

      // v0.57 — Advection mode: 'standard' | 'clamp' | 'substep'. See
      // _advectionMode comment for what each does. Called with no arg
      // returns current mode; called with a string sets it (and validates).
      // Also returns the most recent substep count via .lastSubsteps when
      // current mode is 'substep' so the UI can show how hard the sim is
      // working post-deluge.
      advectionMode(v) {
        if (v === undefined) return _advectionMode;
        if (
          v !== "standard" &&
          v !== "clamp" &&
          v !== "substep" &&
          v !== "semilag"
        ) {
          console.warn(
            "advectionMode: invalid value",
            v,
            "— expected standard | clamp | substep | semilag",
          );
          return _advectionMode;
        }
        _advectionMode = v;
        return _advectionMode;
      },
      // Most recent substep count from movePigment. 1 when mode is
      // 'standard' or 'clamp', or when 'substep' mode found CFL ≤ 1.
      // Higher right after a deluge while velocities are still large.
      advectionLastSubsteps() {
        return _lastAdvectionSubsteps;
      },

      perf(v) {
        if (v === undefined) return perfEnabled;
        perfActivate(!!v);
        return perfEnabled;
      },
      perfMetrics() {
        return perfMetrics();
      },

      // Coordinate helpers
      // v1.25 — grid grows into the explicit cell-space home (API 2.0 §1):
      // when 2.0 makes normalized THE space of the primary names,
      // generative pieces that genuinely think in cells keep a first-class
      // surface here instead of losing it to the compat shim. grid.paint
      // carries paintAt's exact semantics (pigment-name resolution,
      // rainbow sentinel); toNorm/fromNorm are the bridges; size() reads
      // the live dims (they change on rescale — don't cache). The width/
      // height getters predate 1.25 and stay.
      grid: {
        get width() {
          return GW;
        },
        get height() {
          return GH;
        },
        paint(gx, gy, gridRadius, pigmentIdx, strength) {
          return api.paintAt(gx, gy, gridRadius, pigmentIdx, strength);
        },
        toNorm(gx, gy) {
          return { nx: gx / GW, ny: gy / GH };
        },
        fromNorm(nx, ny) {
          return { gx: nx * GW, gy: ny * GH };
        },
        size() {
          return { gridWidth: GW, gridHeight: GH };
        },
      },
      toGrid(displayX, displayY) {
        const rect = canvas.getBoundingClientRect();
        return {
          x: (displayX - rect.left) * (GW / rect.width),
          y: (displayY - rect.top) * (GH / rect.height),
        };
      },

      // Toggles
      edgeDarkening(v) {
        if (v !== undefined) edgeDarkeningEnabled = !!v;
        return edgeDarkeningEnabled;
      },
      pauseDrying(v) {
        if (v !== undefined) dryingPaused = !!v;
        return dryingPaused;
      },
      // v1.25 — API 2.0 §2: "the pauseDrying knob, renamed to say what it
      // does". drying(false) pauses drying; drying(true) resumes it; the
      // zero-arg getter reads whether drying is running. Chains (the v2
      // setter convention). pauseDrying stays until the 2.0 compat shim
      // absorbs it.
      drying(v) {
        if (v === undefined) return !dryingPaused;
        dryingPaused = !v;
        return api;
      },
      // v3 — Keep the simulation stepping even when no fresh paint is
      // being added. Default false (sim idles after a quiet period to
      // save CPU/GPU). Set true to watch wet dissipate, edge darkening
      // settle, gravity drift continue — anything that evolves on the
      // scale of seconds after the last brush stroke. Independent of
      // pauseDrying.
      //
      //   wc.keepSimulating()        // → boolean (current state)
      //   wc.keepSimulating(true)    // run sim every frame
      //   wc.keepSimulating(false)   // restore default idle behavior
      keepSimulating(v) {
        if (v !== undefined) {
          _keepSimulating = !!v;
          if (_keepSimulating) markCanvasActive();
        }
        return _keepSimulating;
      },
      // v1.3 — keep stepping until the wash is COMPLETELY dry, then idle on
      // its own. Unlike keepSimulating (which runs forever), this stops by
      // itself once essentially no wetness remains, so it doesn't burn CPU
      // after drying. Fixes the case where a localized stroke freezes mid-dry
      // because the canvas-average wetness dipped below the settle threshold
      // while that region was still wet. Independent of pauseDrying.
      //
      //   wc.runUntilDry()       // → boolean (current state)
      //   wc.runUntilDry(true)   // animate through the full drying tail, then idle
      //   wc.runUntilDry(false)  // restore default settle behavior
      runUntilDry(v) {
        if (v !== undefined) {
          _runUntilDry = !!v;
          if (_runUntilDry) { simIsIdle = false; markCanvasActive(); }
        }
        return _runUntilDry;
      },
      // v1.25 — API 2.0 §2: ONE run-state policy instead of the
      // keepSimulating/runUntilDry pair (pause() stays the one true
      // freeze; quality('auto') stays a quality concern).
      //   run('auto')      — idle when settled (the default)
      //   run('until-dry') — step until bone dry, then idle
      //   run('always')    — never idle
      //   run()            — read the current policy
      // Writes the same flags the v1 controls use, so the two surfaces
      // can't disagree; the v1 pair moves into the compat shim in 2.0.
      run(policy) {
        if (policy === undefined)
          return _keepSimulating ? "always" : _runUntilDry ? "until-dry" : "auto";
        if (policy === "auto") {
          _keepSimulating = false;
          _runUntilDry = false;
        } else if (policy === "until-dry") {
          _keepSimulating = false;
          _runUntilDry = true;
          simIsIdle = false;
          markCanvasActive();
        } else if (policy === "always") {
          _runUntilDry = false;
          _keepSimulating = true;
          markCanvasActive();
        } else {
          throw new Error(
            'run(policy): expected "auto", "until-dry", or "always"; got ' +
              JSON.stringify(policy),
          );
        }
        return api;
      },
      autoDryBackground(v) {
        if (v !== undefined) autoDryBackgroundOn = !!v;
        return autoDryBackgroundOn;
      },
      fadePainting(v) {
        if (v !== undefined) {
          // v1.1 — a positive number sets the fade half-life (ms) AND
          // enables fade; 0 or false disables; true toggles on.
          let _fadeMs = null;
          if (typeof v === "number") {
            if (v > 0) _fadeMs = v;
            v = v > 0;
          }
          const wasEnabled = fadeEnabled;
          fadeEnabled = !!v;
          if (_fadeMs && typeof api.fadeHalfLife === "function")
            api.fadeHalfLife(_fadeMs);
          // v0.50 — When fade transitions off→on, ensure the spring's
          // per-cell velocity arrays exist (lazy alloc on first enable)
          // and zero them so the spring starts every cell at rest. This
          // prevents stale velocities from a previous fade session
          // suddenly pulling currently-deposited paint toward zero when
          // the user re-enables fade after disabling it.
          if (fadeEnabled && !wasEnabled) {
            ensureFadeVelocityArrays();
            resetFadeVelocityArrays();
            // v2.6.2 — fadeStats() reports the LAST pass of THIS fade
            // session; stale numbers from a previous session would let a
            // dissolve loop end before its first tick.
            _fadeStatAbove = -1;
            _fadeChanged = false;
          }
          // v2.6.2 — fade's end is a shed point. The spring snaps cells
          // to exactly 0 below FADE_SKIP_BELOW, so by the time a host
          // turns fade off a fully-dissolved channel's planes are all
          // zeros again — re-census so the active-channel list shrinks
          // back to the pigments still on the sheet (flags only ever
          // GROW during a run otherwise; see the CHANNEL ACTIVITY
          // block). A regenerating host (the landing-page hero's
          // grow→dissolve→regrow cycle calls fadePainting(0) each
          // generation) stops paying sim + render for palette slots
          // whose paint has fully faded, instead of converging on
          // every-channel-active over a long session.
          if (!fadeEnabled && wasEnabled) _simCore.recomputeChannelActivity();
          return api;
        }
        return fadeEnabled;
      },
      // v2.6.2 — what the last fade pass saw, free of charge: the pass
      // already touches every cell, so it counts the cells whose deposit
      // (+ glaze band) mass still exceeds coverage()'s default 0.04
      // threshold and whether anything faded at all. A dissolve loop
      // (the landing hero's grow→dissolve→regrow) polls this instead of
      // paying coverage()'s full-grid scan every check. Suspended
      // pigment (g) is NOT counted — fade never reads it — so wet
      // strokes laid mid-dissolve undercount until they settle; pair
      // with a timeout, or fall back to coverage() when exactness
      // matters. Returns null until a pass has run since fade was last
      // enabled (fadePainting(on) resets it).
      fadeStats() {
        if (_fadeStatAbove < 0) return null;
        return {
          coverage: N > 0 ? _fadeStatAbove / N : 0,
          changed: _fadeChanged,
        };
      },
      transparent(v) {
        if (v !== undefined) {
          // v2.3 — an { opaque: true } instance has an { alpha: false }
          // display context; nothing can ever show through it.
          if (opaqueCanvas && v) {
            console.warn(
              "transparent(true): unavailable — this instance was created with { opaque: true }.",
            );
            return false;
          }
          transparentBg = !!v;
          // v1.12 — re-render so the alpha floor change is visible at once.
          setActiveRectFull && setActiveRectFull();
          if (typeof useGPU !== "undefined" && useGPU && gpuAvailable) gpuRender(); else render(true);
        }
        return transparentBg;
      },
      // v0.89 — Host-element background. Accepts any valid CSS
      // background value: a solid color, linear-gradient(...),
      // radial-gradient(...), url(...), or any combination thereof.
      // Auto-enables transparent canvas mode so the background shows
      // through pigment-less areas. Pass null or '' to clear.
      //
      // Examples:
      //   wc.background('linear-gradient(180deg, #fef3c7, #ddd6fe)')
      //   wc.background('radial-gradient(circle at 30% 30%, #fef3c7, #f97316 80%)')
      //   wc.background('#1a1a1a')
      //   wc.background(null)   // clear, return to default paper
      //
      // The painting itself is unaffected — pigment is still composited
      // via Kubelka-Munk against the lib's internal paperColor. The
      // gradient only shows through in regions where alpha is below
      // ALPHA_FULL_AT (i.e., paper-thin or unpainted areas).
      background(value) {
        if (value === undefined) {
          return targetEl.style.background || "";
        }
        if (value === null || value === "") {
          targetEl.style.background = "";
          return "";
        }
        // v2.3 — with an opaque canvas the host background can never show
        // through the sheet, so setting one (which would silently enable
        // transparent mode) is refused.
        if (opaqueCanvas) {
          console.warn(
            "background(): unavailable — this instance was created with { opaque: true }; the canvas covers the host.",
          );
          return targetEl.style.background || "";
        }
        targetEl.style.background = String(value);
        // Auto-enable transparent canvas so the background can show
        // through. The caller can still flip transparent() back off
        // afterward if they want the gradient hidden by paper.
        transparentBg = true;
        if (useGPU) gpuRender();
        else render(true);
        return targetEl.style.background;
      },
      // v2 — Canvas-scale override. Default is auto-computed from canvas
      // size; pass a number to override, or undefined to read current value.
      canvasScale(v) {
        if (v !== undefined && v > 0) _canvasScale = +v;
        return _canvasScale;
      },
      // v2 — Paint/water load multipliers (per-brush deposition strength).
      paintLoad(v) {
        // v0.60 — lowered min clamp from 0.1 to 0.001 so the slider can
        // approach effectively-zero deposit ("dry brush" levels where a
        // 200 px stamp is visually indistinguishable from paper). Was 0.1
        // historically because the slider couldn't go below 0.1 anyway;
        // now exposed.
        if (v !== undefined) { paintLoadMult = Math.max(0.001, +v); return api; }
        return paintLoadMult;
      },
      waterLoad(v) {
        if (v !== undefined) { waterLoadMult = Math.max(0.2, +v); return api; }
        return waterLoadMult;
      },

      // v0.28 — Brush dynamics. Three knobs that previously lived as
      // hardcoded constants in the pointer-event handlers and SVG tracer.
      //
      // pressure(v) — base stamp strength, 0..1. Default 0.7. Lower
      //   values dim every stamp (lighter brush); higher saturate faster.
      //   Applied uniformly across the stroke (set at pointer-down).
      pressure(v) {
        if (v === undefined) return _brushPressure;
        _brushPressure = Math.max(0, Math.min(1, +v));
        return _brushPressure;
      },
      // flow(v) — stamp spacing along a drag, as a fraction of brush
      //   radius. Default 0.4. Smaller = more stamps = smoother strokes
      //   (and more sim cost). Larger = fewer stamps = dotted/dabbed look.
      //   Range clamped to 0.05..2.0 to prevent pathological behavior.
      flow(v) {
        if (v === undefined) return _brushFlow;
        _brushFlow = Math.max(0.05, Math.min(2.0, +v));
        return _brushFlow;
      },
      // usePointerPressure(v) — when true, multiplies stamp strength by
      //   PointerEvent.pressure. Useful for stylus + tablet users; mostly
      //   harmless for mouse since the resulting strength is captured at
      //   pointer-down and held for the rest of the stroke. Default false
      //   because mouse browsers commonly report 0.5 (neutral) — turning
      //   this on without a stylus would shift the base by *1.0 (no change)
      //   but the variability per-event would create unintended dimming.
      usePointerPressure(v) {
        if (v === undefined) return _usePointerPressure;
        _usePointerPressure = !!v;
        return _usePointerPressure;
      },
      // continuousFlow(v) — when on, holding the pointer in place keeps
      //   pumping pigment/water at a reduced rate (CONTINUOUS_FLOW_STRENGTH
      //   = 0.12). Mimics how a real brush bleeds when held still on wet
      //   paper. Default on.
      continuousFlow(v) {
        if (v === undefined) return _continuousFlow;
        _continuousFlow = !!v;
        return _continuousFlow;
      },

      // v2 — PNG export. Returns a data URL the caller can use directly
      // (e.g. assign to an <a> href + download, or open in a new window).
      // v1.25 — API 2.0 §4: the honest name (it encodes JPEG too via
      // mimeType). exportPNG becomes the compat-shim spelling in 2.0.
      exportImage(opts) {
        return api.exportPNG(opts);
      },
      exportPNG(opts) {
        opts = opts || {};
        // Force a full re-render. The active-rect optimization only
        // updates dirty cells, leaving stale rgba beyond the rect — fine
        // for live display, not for export. (Bug #5: on GPU we must call
        // gpuRender(), not the CPU render(), or the export captures stale
        // CPU pixels regardless of what's currently visible.)
        if (useGPU && gpuAvailable) {
          gpuRender();
        } else {
          render(true);
        }
        // v0.64 — Composite paper color underneath unless `transparent` is
        // requested. The painting canvas has alpha = 0 in unpainted regions
        // (K-M produces semi-transparent edges and clean paper renders as
        // fully transparent so the body background shows through). For PNG
        // export the user expects a self-contained image: paper color
        // visible everywhere except where pigment dries it darker. We
        // build a fresh canvas, fill it with paper color, then draw the
        // sim canvas on top.
        const useTransparent =
          opts.transparent !== undefined ? !!opts.transparent : transparentBg;
        let exportCanvas;
        if (useTransparent) {
          exportCanvas = canvas;
        } else {
          exportCanvas = document.createElement("canvas");
          exportCanvas.width = canvas.width;
          exportCanvas.height = canvas.height;
          const ectx = exportCanvas.getContext("2d");
          // Paper fill — base RGB at full opacity. Matches the visible
          // paper color on screen (the body background CSS uses the same
          // values via paperColor()).
          const pr = Math.round(PAPER_R_BASE * 255);
          const pg = Math.round(PAPER_G_BASE * 255);
          const pb = Math.round(PAPER_B_BASE * 255);
          ectx.fillStyle = "rgb(" + pr + "," + pg + "," + pb + ")";
          ectx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
          ectx.drawImage(canvas, 0, 0);
        }
        const mime = opts.mimeType || "image/png";
        // v0.64 — If caller passes `asBlob: true`, return a Promise<Blob>
        // via toBlob — more reliable than data URL for large canvases
        // (some browsers truncate / fail silently on data URLs over a
        // few MB). Default stays the data-URL form for back-compat.
        if (opts.asBlob) {
          return new Promise((resolve, reject) => {
            exportCanvas.toBlob(
              (blob) => {
                if (blob) resolve(blob);
                else
                  reject(
                    new Error(
                      "canvas.toBlob returned null — canvas may be tainted or too large",
                    ),
                  );
              },
              mime,
              opts.quality,
            );
          });
        }
        return exportCanvas.toDataURL(mime, opts.quality);
      },

      // v1.5 — auto performance throttler. autoPerf(true) lets the engine
      // shift between three resolution levels (high/medium/low) based on
      // measured frame cost, PRESERVING the painting across every shift.
      // autoPerf(false) restores the original resolution (also preserving).
      // Listen via wc.on('perflevel', cb). Level thresholds: sustained
      // frames over ~26ms step down (after a 3s cooldown); a long run under
      // ~13ms steps back up (5s cooldown).
      autoPerf(v) {
        if (v !== undefined) {
          const on = !!v;
          if (on && !_autoPerf) {
            _perfBaseScale = SCALE;
            _perfEma = 16; _perfBusyEma = 4; _perfBad = 0; _perfGood = 0; _perfIdleMs = 0; _perfPrevT = null;
            _perfLastShift = performance.now();
          }
          if (!on && _autoPerf && _perfLevelIdx !== 0) {
            _perfLevelIdx = 0;
            rebuildScale(_perfBaseScale, true);
            // v1.24 — was "high", a stale pre-v1.8 level name; the levels
            // have been full/half/quarter since the v1.8 rename and this
            // was the one emission that never got the memo.
            _emit("perflevel", { level: "full", scale: SCALE, gridWidth: GW, gridHeight: GH });
          }
          _autoPerf = on;
        }
        return _autoPerf;
      },
      // v1.5 — current governor level name ('full' | 'half' | 'quarter').
      perfLevel() { return _PERF_LEVELS[_perfLevelIdx].name; },

      // v2.6.1 — adaptive steps-per-frame. adaptiveSteps(true) lets the
      // loop drop from two simSteps per frame to one while frames run
      // over budget (and climb back with headroom) — water slows for a
      // moment instead of the page stuttering. Nothing is reallocated or
      // rescaled, so there is no rebuild hitch and the painting is
      // untouched; composes with autoPerf. Listen via wc.on('simsteps',
      // cb) — cb gets { steps: 1 | 2 }. Also a create() option.
      adaptiveSteps(v) {
        if (v !== undefined) {
          const on = !!v;
          if (!on && _adaptSteps && _stepsNow !== 2) {
            _stepsNow = 2;
            _emit("simsteps", { steps: 2 });
          }
          if (on && !_adaptSteps) {
            _stepsEma = 16; _stepsBusyEma = 4; _stepsPrevT = null;
            _stepsBad = 0; _stepsGood = 0; _stepsLastShift = performance.now();
            _stepsPrevBusy = -1;
          }
          _adaptSteps = on;
          return api;
        }
        return _adaptSteps;
      },
      // v2.6.1 — the governor's current step count (2 unless shifted).
      stepsPerFrame() { return _adaptSteps ? _stepsNow : 2; },

      // v1.4 — unified lifecycle events. Returns an unsubscribe function.
      //   wc.on('idle', cb)    — sim settled (cb gets {totalWetness})
      //   wc.on('active', cb)  — sim woke up
      //   wc.on('dry', cb)     — settled with essentially no wetness left
      //                          (fires once per wet episode)
      //   wc.on('rescale', cb) — grid rebuilt ({scale, gridWidth, gridHeight})
      //   wc.on('perflevel', cb) — governor shifted ({level, scale, ...})
      // v1.24 — the events that only existed as DOM CustomEvents now come
      // through here too (all-lowercase, the API 2.0 casing):
      //   'palettechange' ({custom}), 'gouachechange' ({enabled,
      //   lerpAmount}), 'cursorpreviewchange' ({enabled}), 'presetapplied'
      //   ({preset}), 'driedinstantly' ({}). The DOM CustomEvents keep
      //   firing unchanged (they become declared mirrors in 2.0).
      on(name, cb) {
        if (typeof name !== "string" || typeof cb !== "function")
          throw new Error("on(name, callback): expected a string and a function");
        (_evCbs[name] = _evCbs[name] || []).push(cb);
        return () => {
          const l = _evCbs[name];
          if (!l) return;
          const i = l.indexOf(cb);
          if (i >= 0) l.splice(i, 1);
        };
      },

      // v1.24 — Promise form for one-shot listening: the next firing of
      // `name` resolves the promise with the event detail, then the
      // listener is gone. `await wc.once('idle')` reads as intended.
      // No reject path — lifecycle events aren't errors; a never-firing
      // event is a promise that never settles, same as the DOM's
      // { once: true } addEventListener contract.
      once(name) {
        if (typeof name !== "string")
          throw new Error("once(name): expected an event-name string");
        return new Promise((resolve) => {
          const un = api.on(name, (detail) => {
            un();
            resolve(detail);
          });
        });
      },

      // v1.4 — re-measure the host and rebuild the grid at its current size.
      // Wipes the painting (a rebuild reallocates every buffer), which is why
      // live resizes are not auto-rebuilt; call this when YOU decide the
      // resize matters more than the artwork.
      remeasure() { _remeasureNow(); },

      // v1.4 — one-call health report for "why is my canvas blank".
      diagnose() {
        let renderer = "cpu";
        try { if (typeof this.webgl === "function" && this.webgl()) renderer = "gpu"; } catch (_) {}
        return {
          renderer,
          gridWidth: GW,
          gridHeight: GH,
          displayWidth: DISPLAY_W,
          displayHeight: DISPLAY_H,
          hostWidth: instanceWindow.innerWidth,
          hostHeight: instanceWindow.innerHeight,
          hostDegenerate: _hostDegenerate(),
          autoPerf: _autoPerf,
          perfLevel: _PERF_LEVELS[_perfLevelIdx].name,
          isIdle: simIsIdle,
          totalWetness: lastTotalWet,
        };
      },

      // ── v1.4 — watercolor verbs ─────────────────────────────────────
      // The model's hidden grammar, named: dried pigment is immobile until
      // LIFTED back into suspension; FLOOD soaks the whole sheet; BLOT dabs
      // water and floating pigment away; POUR tips the basin so water (and
      // anything lifted into it) drains off an open edge.

      // lift(x, y, r, fraction?) — move a fraction (default 0.5) of the
      // deposited pigment inside a grid-radius back into suspension, wetting
      // just enough for it to move. The core of any rinse/rework gesture.
      lift(x, y, r, fraction) {
        const fr = fraction === undefined ? 0.5 : Math.max(0, Math.min(1, +fraction));
        _gpuFetchToCpu(); // v2.4 — the trailing push needs current state
        const glz = _glazeBegin();
        const cgx = +x, cgy = +y, cr = Math.max(1, +r || 1);
        const x0 = Math.max(0, Math.floor(cgx - cr)), x1 = Math.min(GW - 1, Math.ceil(cgx + cr));
        const y0 = Math.max(0, Math.floor(cgy - cr)), y1 = Math.min(GH - 1, Math.ceil(cgy + cr));
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const ddx = xx - cgx, ddy = yy - cgy;
            if (ddx * ddx + ddy * ddy >= cr * cr) continue;
            const i = yy * GW + xx;
            if (maskActive && mask[i] > MASK_THRESHOLD) continue;
            if (wet[i] < 0.45) wet[i] = 0.45;
            _liftDeposits(i, fr, glz);
          }
        }
        markCanvasActive();
        expandActiveRect(cgx, cgy, cr);
        _gpuResync();
        return this;
      },
      liftNorm(nx, ny, nr, fraction) {
        const rr = (nr === undefined ? 0.03 : +nr) * Math.min(GW, GH);
        return this.lift(nx * GW, ny * GH, rr, fraction);
      },

      // flood(level?) — soak the whole unmasked sheet (default to the rewet
      // baseline) and lift a fraction of deposit everywhere, like running the
      // palette under the tap.
      flood(level) {
        const lvl = level === undefined ? REWET_LEVEL : Math.max(0, Math.min(1, +level));
        _gpuFetchToCpu(); // v2.4 — the trailing push needs current state
        const glz = _glazeBegin();
        for (let i = 0; i < N; i++) {
          if (maskActive && mask[i] > MASK_THRESHOLD) continue;
          if (wet[i] < lvl) wet[i] = lvl;
          _liftDeposits(i, REWET_LIFT, glz);
        }
        markCanvasActive();
        expandActiveRect(GW / 2, GH / 2, Math.max(GW, GH));
        _gpuResync();
        return this;
      },

      // blot(x, y, r, strength?) — press a tissue to the sheet: remove water
      // and a share of the floating (not yet dried) pigment.
      blot(x, y, r, strength) {
        const st = strength === undefined ? 0.8 : Math.max(0, Math.min(1, +strength));
        _gpuFetchToCpu(); // v2.4 — the trailing push needs current state
        const cgx = +x, cgy = +y, cr = Math.max(1, +r || 1);
        const x0 = Math.max(0, Math.floor(cgx - cr)), x1 = Math.min(GW - 1, Math.ceil(cgx + cr));
        const y0 = Math.max(0, Math.floor(cgy - cr)), y1 = Math.min(GH - 1, Math.ceil(cgy + cr));
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const ddx = xx - cgx, ddy = yy - cgy;
            if (ddx * ddx + ddy * ddy >= cr * cr) continue;
            const i = yy * GW + xx;
            if (maskActive && mask[i] > MASK_THRESHOLD) continue;
            wet[i] *= 1 - st;
            const pk = 1 - 0.6 * st;
            for (let k = 0; k < CH; k++) g[k][i] *= pk;
          }
        }
        markCanvasActive();
        expandActiveRect(cgx, cgy, cr);
        _gpuResync();
        return this;
      },
      blotNorm(nx, ny, nr, strength) {
        const rr = (nr === undefined ? 0.03 : +nr) * Math.min(GW, GH);
        return this.blot(nx * GW, ny * GH, rr, strength);
      },

      // pour(dx, dy, strength?) — tip the basin: gravity toward (dx,dy),
      // edges open so water drains off. endPour() restores what it changed.
      pour(dx, dy, strength) {
        if (!this._pourSaved) {
          this._pourSaved = {
            gv: this.gravityVector(),
            gs: this.gravityStrength(),
            em: this.edgeMode(),
          };
        }
        this.gravityVector(+dx || 0, +dy === 0 ? 0 : (+dy || 1));
        this.gravityStrength(strength === undefined ? 1.5 : +strength);
        this.edgeMode("open");
        markCanvasActive();
        return this;
      },
      endPour() {
        const sv = this._pourSaved;
        if (!sv) return this;
        this._pourSaved = null;
        if (sv.gv) this.gravityVector(sv.gv.x, sv.gv.y); else this.gravityVector(0, 0);
        this.gravityStrength(sv.gs || 0);
        if (sv.em) this.edgeMode(sv.em);
        return this;
      },

      // State snapshot
      state() {
        return {
          // v1.4 — simulation state, not just configuration
          // v1.5 — governor
          autoPerf: _autoPerf,
          perfLevel: _PERF_LEVELS[_perfLevelIdx].name,
          isIdle: simIsIdle,
          totalWetness: lastTotalWet,
          totalSuspended: lastTotalSuspended,
          gridWidth: GW,
          gridHeight: GH,
          displayWidth: DISPLAY_W,
          displayHeight: DISPLAY_H,
          brushSize: brushSize,
          pigment: currentPigment,
          canvasScale: _canvasScale,
          animationMode:
            typeof animationMode !== "undefined" ? animationMode : "off",
          visualizationMode:
            typeof visualizationMode !== "undefined"
              ? visualizationMode
              : "off",
          backgroundRunning:
            typeof timeWash !== "undefined" && timeWash !== null,
          edgeDarkening: edgeDarkeningEnabled,
          fadePainting: fadeEnabled,
          pauseDrying:
            typeof dryingPaused !== "undefined" ? dryingPaused : false,
          gouacheMode: _gouacheMode,
          // v2.4 — glaze layering
          layering: _layering,
          reactivation: _reactivation,
          runs: _runs,
          runFront: _runFront,
          // v2.5 — pigment permanence
          scrub: _pigmentScrub,
          wetStain: _wetStain,
          // v2.6 — wet-darkening render knob
          wetDarken: _wetDarken,
          // v2.5 — lift-off bead gather
          liftBead: _liftBead,
          // v2.5 — droplet beading
          beading: _beading,
          beadingLead: _beadingLead,
        };
      },

      // v0.52 — Preset save/load. Captures every user-controllable setting
      // (brush, paper, evaporation, modes, fade, animation, etc.) into a
      // plain serializable object that can be JSON-stringified, saved to
      // localStorage, shared between sessions, posted to a gist, etc.
      //
      // Excludes: the actual painted artwork (d[]/g[] arrays — that's
      // *content*, not settings), cursor state, system-dependent toggles
      // (WebGL, mobile mode), and debug instrumentation (perf overlay).
      //
      // The shape is documented by `version: 1`. Future preset formats
      // can bump the version and applyPreset can migrate forward; v1
      // presets will continue to apply correctly to forward-compatible
      // lib versions (unknown fields are silently ignored).
      // v1.22 — painting serialization (API 2.0 design §5, shipped early
      // because the SimStateArrays codec already crosses every seam). The
      // PAINTING round-trips bit-exactly; settings stay a separate concern
      // (getPreset/applyPreset) — pair the two for a full document. The
      // returned arrays are plain Float32Arrays: IndexedDB stores them
      // natively and postMessage transfers them; string encodings are the
      // host's business.
      //
      // v2.4 — glaze paintings save as "washes-state@2": the @1 planes plus
      // `layering: 'glaze'` and the two dried-band planes (fixedBase,
      // fixedTop — see washes-state-codec.js). Mixed paintings keep writing
      // "washes-state@1" byte-for-byte. Also fetches GPU-sim state first —
      // it used to pack the (stale) CPU arrays while the GPU sim ran.
      saveState() {
        _gpuFetchToCpu();
        const s = _packGpuState();
        // v2.6 — an N-channel painting saves as "washes-state@3": the
        // planar planes plus the resolved palette (an N-channel painting
        // is meaningless without its pigment identities). 3-channel
        // paintings keep writing @1/@2 byte-identically — palette still
        // untracked there, as always.
        if (CH !== 3) {
          const snap = {
            format: "washes-state@3",
            channels: CH,
            layering: _layering,
            GW: GW,
            GH: GH,
            fluid: s.fluid,
            pigment: s.pigment,
            deposit: s.deposit,
            mask: s.mask,
            paper: s.paper,
            palette: api.palette(),
          };
          if (_layering === "glaze" && s.fixedBase) {
            snap.fixedBase = s.fixedBase;
            snap.fixedTop = s.fixedTop;
            snap.arm = s.arm;
          }
          return snap;
        }
        if (_layering === "glaze" && s.fixedBase) {
          return {
            format: "washes-state@2",
            layering: "glaze",
            GW: GW,
            GH: GH,
            fluid: s.fluid,
            pigment: s.pigment,
            deposit: s.deposit,
            paper: s.paper,
            fixedBase: s.fixedBase,
            fixedTop: s.fixedTop,
          };
        }
        return {
          format: "washes-state@1",
          GW: GW,
          GH: GH,
          fluid: s.fluid,
          pigment: s.pigment,
          deposit: s.deposit,
          paper: s.paper,
        };
      },
      // Restores a saveState() snapshot. Grid dims must match the live
      // instance (create with size, or scale first) — resample-on-load is
      // future work and silently distorting a painting is worse than
      // asking. Rebuilds mask bookkeeping, wakes the sim, and resyncs the
      // GPU path when active.
      // v2.4 — accepts "washes-state@1" (mixed) and "@2" (glaze), and
      // restores the snapshot's layering mode WITHOUT folding: the
      // snapshot is the painting, bands and all.
      loadState(snap) {
        const fmt = snap && snap.format;
        if (fmt !== "washes-state@1" && fmt !== "washes-state@2" && fmt !== "washes-state@3")
          throw new Error(
            'loadState: expected a saveState() snapshot (format "washes-state@1", "washes-state@2" or "washes-state@3")'
          );
        if (snap.GW !== GW || snap.GH !== GH)
          throw new Error(
            `loadState: snapshot grid ${snap.GW}×${snap.GH} does not match ` +
            `the live grid ${GW}×${GH} — create the instance with a matching ` +
            "size (or resample externally); resample-on-load is future work"
          );
        // v2.6 — "@3": validate, resize the instance to the snapshot's
        // channel count (via palette(), which owns the realloc + GPU
        // retreat), install its palette, then unpack.
        if (fmt === "washes-state@3") {
          const sc = snap.channels | 0;
          if (!(sc >= 1))
            throw new Error('loadState: a "washes-state@3" snapshot needs channels ≥ 1');
          if (!Array.isArray(snap.palette) || snap.palette.length !== sc)
            throw new Error('loadState: a "washes-state@3" snapshot needs its palette (length = channels)');
          const nCH = N * sc;
          if (snap.pigment.length !== nCH || snap.deposit.length !== nCH ||
              !snap.mask || snap.mask.length !== N)
            throw new Error('loadState: "washes-state@3" plane lengths do not match GW×GH×channels');
          const snapGlazeN = snap.layering === "glaze";
          if (snapGlazeN &&
              (!snap.fixedBase || !snap.fixedTop || !snap.arm ||
               snap.fixedBase.length !== nCH || snap.fixedTop.length !== nCH ||
               snap.arm.length !== N))
            throw new Error('loadState: a glaze "washes-state@3" snapshot needs fixedBase/fixedTop/arm planes');
          api.palette(snap.palette);
          if (snapGlazeN) {
            _ensureGlazeBuffers();
            _layering = "glaze";
            // the GPU paths are already off at CH ≠ 3 (palette() retreat)
          } else if (_layering === "glaze") {
            _zeroGlazeBuffers();
            _layering = "mixed";
          }
          _unpackSimState(snap);
          return api;
        }
        const snapGlaze = fmt === "washes-state@2" && snap.layering === "glaze";
        // v2.6 — a 3-channel snapshot onto an N-channel instance forces
        // the channel count back to 3: keep the current palette's first 3
        // records when it has that many, else restore the stock set.
        if (CH !== 3) {
          console.warn(
            "[washes] loadState: a 3-channel snapshot onto a " + CH +
            "-channel instance — resizing to 3 channels first",
          );
          if (_customPigments && _customPigments.length >= 3)
            api.palette(api.palette().slice(0, 3));
          else api.palette(null);
        }
        if (snapGlaze) {
          const n4 = GW * GH * 4;
          if (!snap.fixedBase || !snap.fixedTop ||
              snap.fixedBase.length !== n4 || snap.fixedTop.length !== n4)
            throw new Error(
              'loadState: a "washes-state@2" glaze snapshot needs fixedBase and fixedTop planes of GW×GH×4'
            );
          _ensureGlazeBuffers();
          _layering = "glaze";
          _glazeGpuEnter("loadState(glaze snapshot)");
        } else if (_layering === "glaze") {
          _zeroGlazeBuffers();
          _layering = "mixed";
          _glazeGpuLeave();
        }
        _unpackSimState(snap);
        if (useGpuSim && gpuSimHandle) _gpuResync();
        return api;
      },
      getPreset() {
        // Derive evaporation multiplier from the stored rate.
        // setEvaporationMult does evapRate = 0.9988^mult, so:
        //   mult = log(rate) / log(0.9988)
        // Round to avoid tiny float artifacts in serialization.
        let evapMult = Math.log(evaporationRate) / Math.log(0.9988);
        if (!isFinite(evapMult)) evapMult = 1;
        evapMult = Math.round(evapMult * 100) / 100;
        return {
          version: 1,
          // Brush
          brushSize: brushSize,
          pigment: currentPigment,
          pressure: _brushPressure,
          flow: _brushFlow,
          paintLoad: paintLoadMult,
          waterLoad: waterLoadMult,
          // Paper / sim
          paperColor: { r: PAPER_R_BASE, g: PAPER_G_BASE, b: PAPER_B_BASE },
          evaporation: evapMult,
          gouacheMode: _gouacheMode,
          edgeDarkening: edgeDarkeningEnabled,
          pauseDrying: dryingPaused,
          transparent: transparentBg,
          continuousFlow: _continuousFlow,
          // Fade
          fadePainting: fadeEnabled,
          fadeHalfLifeMs: fadeHalfLifeMs,
          // Animation / visualization
          animationMode:
            typeof animationMode !== "undefined" ? animationMode : "off",
          visualizationMode:
            typeof visualizationMode !== "undefined"
              ? visualizationMode
              : "off",
          // v0.57 — Advection mode. 'standard' is the default for back-
          // compat; presets saved before v0.57 won't carry this field
          // and will fall back to whatever the current instance has set.
          advectionMode: _advectionMode,
          // v2.4 — glaze reactivation. NOT `layering`: the mode belongs to
          // the painting (saveState carries it); a preset applied after
          // loadState must never fold the dried bands.
          reactivation: _reactivation,
          // v2.5 — pigment permanence (settings, same rule as reactivation)
          scrub: _pigmentScrub,
          wetStain: _wetStain,
          // v2.6 — wet-darkening render knob (a setting)
          wetDarken: _wetDarken,
          // v2.4 — runs (a setting, like the gravity it depends on)
          runs: _runs,
          // v2.6 — rounded run fronts (a setting, same rule as runs)
          runFront: _runFront,
          // v2.5 — lift-off bead gather (a setting, same rule as runs)
          liftBead: _liftBead,
          // v2.5 — droplet beading (a setting, same rule as runs)
          beading: _beading,
          beadingLead: _beadingLead,
        };
      },

      // applyPreset(obj) — restore settings from a preset object. Each
      // field is applied via the existing public API method, so all the
      // side effects (events, re-LERPs, re-renders, swatch refreshes)
      // fire naturally. Missing fields are skipped; unknown fields are
      // ignored. Order matters in a few cases:
      //   - paperColor before gouacheMode, so auto-LERP uses the new paper
      //   - animation/visualization last, since they may inject state
      //     that depends on other settings (paper color, pigment choice)
      // After all fields are applied, dispatches 'presetapplied' on the
      // host element so wiring can update sliders, swatches, toggles,
      // etc. to match the new state.
      applyPreset(p) {
        if (!p || typeof p !== "object") {
          throw new Error("applyPreset: expected a preset object");
        }
        if (p.version !== undefined && p.version > 1) {
          console.warn(
            "applyPreset: preset version",
            p.version,
            "is newer than this lib understands (v1). Applying best-effort.",
          );
        }
        // Paper first — affects gouacheMode('auto') LERP downstream.
        if (p.paperColor && typeof p.paperColor === "object") {
          api.paperColor(p.paperColor.r, p.paperColor.g, p.paperColor.b);
        }
        if (p.evaporation !== undefined) api.evaporation(p.evaporation);
        if (p.gouacheMode !== undefined) api.gouacheMode(p.gouacheMode);
        // Brush
        if (p.brushSize !== undefined) api.brushSize(p.brushSize);
        if (p.pigment !== undefined) api.pigment(p.pigment);
        if (p.pressure !== undefined) api.pressure(p.pressure);
        if (p.flow !== undefined) api.flow(p.flow);
        if (p.paintLoad !== undefined) api.paintLoad(p.paintLoad);
        if (p.waterLoad !== undefined) api.waterLoad(p.waterLoad);
        // Sim toggles
        if (p.edgeDarkening !== undefined) api.edgeDarkening(p.edgeDarkening);
        if (p.pauseDrying !== undefined) api.pauseDrying(p.pauseDrying);
        if (p.transparent !== undefined) api.transparent(p.transparent);
        if (p.continuousFlow !== undefined)
          api.continuousFlow(p.continuousFlow);
        // Fade
        if (p.fadeHalfLifeMs !== undefined) api.fadeHalfLife(p.fadeHalfLifeMs);
        if (p.fadePainting !== undefined) api.fadePainting(p.fadePainting);
        // Animation / visualization last
        if (p.animationMode !== undefined)
          api.setAnimation(p.animationMode === "off" ? null : p.animationMode);
        if (p.visualizationMode !== undefined)
          api.setVisualization(
            p.visualizationMode === "off" ? null : p.visualizationMode,
          );
        // v0.57 — advection mode. Idempotent; safe to skip if absent.
        if (p.advectionMode !== undefined) api.advectionMode(p.advectionMode);
        // v2.4 — glaze reactivation (layering is deliberately not a preset field)
        if (p.reactivation !== undefined) api.reactivation(p.reactivation);
        if (p.scrub !== undefined) api.scrub(p.scrub);
        if (p.wetStain !== undefined) api.wetStain(p.wetStain);
        if (p.wetDarken !== undefined) api.wetDarken(p.wetDarken);
        if (p.runs !== undefined) api.runs(p.runs);
        if (p.runFront !== undefined) api.runFront(p.runFront);
        if (p.liftBead !== undefined) api.liftBead(p.liftBead);
        if (p.beading !== undefined) api.beading(p.beading);
        if (p.beadingLead !== undefined) api.beadingLead(p.beadingLead);
        _emit("presetapplied", { preset: p });
        targetEl.dispatchEvent(
          new CustomEvent("presetapplied", { detail: { preset: p } }),
        );
        return api;
      },

      // Teardown
      destroy() {
        if (rafToken !== null) {
          cancelAnimationFrame(rafToken);
          rafToken = null;
        }
        // v2.6 — disconnect the host ResizeObserver. Without this the
        // observer keeps observing targetEl and its callback closure retains
        // the whole instance, so nothing below would actually be collectable.
        if (_hostResizeObserver) {
          _hostResizeObserver.disconnect();
          _hostResizeObserver = null;
        }
        // Remove pointer listeners
        if (_pointerEnabled) {
          canvas.removeEventListener("pointerdown", _onPointerDown);
          canvas.removeEventListener("pointermove", _onPointerMove);
          canvas.removeEventListener("pointerup", _onPointerUp);
          canvas.removeEventListener("pointercancel", _onPointerUp);
          canvas.removeEventListener("pointerleave", _onPointerUp);
        }
        // v2.6 — free GPU resources. The sim handle owns framebuffers +
        // float textures + programs; the render-path WebGL2 context owns its
        // own program/VAO/buffer/textures. Neither is freed by GC promptly,
        // and browsers cap live WebGL contexts (~16), so leaking them on each
        // destroy eventually throws on context creation.
        if (gpuSimHandle && typeof gpuSimHandle.destroy === "function") {
          try { gpuSimHandle.destroy(); } catch (_) {}
        }
        gpuSimHandle = null;
        useGpuSim = false;
        if (gl) {
          try {
            const _lose = gl.getExtension("WEBGL_lose_context");
            if (_lose) _lose.loseContext();
          } catch (_) {}
          gl = null;
          gpuProgram = null;
          gpuVAO = null;
          gpuPaintTexs = null;
          gpuExtraTex = null;
          gpuFixedBaseTexs = gpuFixedTopTexs = null;
          gpuProgramCH = 0;
          gpuAvailable = false;
        }
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      },
    };

    // v1.0.1 — GPU backend is folded in but OPT-IN. Earlier auto-on rendered
    // incorrectly in-browser (a flat fill), and the failure is silent (shaders
    // compile, output is wrong) so it can't be caught by try/catch. Until the
    // GPU render path is validated in a browser, the CPU path is the default.
    // Opt IN explicitly with Watercolor.create(el, { gpu: true }).
    // v2.4 — put an attached GPU sim handle into (or out of) glaze mode.
    // Handles without setLayering (older external builds) — or whose glaze
    // programs fail to compile — can't carry the dried bands: the sim falls
    // back to the CPU with a warning (the CPU state is current — callers
    // fetch before folding). The WebGL render path composites the bands
    // itself (uGlaze), so it needs no fallback.
    function _glazeGpuEnter(where) {
      if (!useGpuSim || !gpuSimHandle) return;
      if (typeof gpuSimHandle.setLayering !== "function") {
        useGpuSim = false;
        console.warn("[washes] " + where + ": this GPU sim handle has no glaze support (setLayering) — glazing on the CPU sim");
        return;
      }
      try {
        gpuSimHandle.setLayering("glaze");
      } catch (e) {
        useGpuSim = false;
        console.warn("[washes] " + where + ": GPU glaze unavailable, glazing on the CPU sim:", e && e.message);
      }
    }
    function _glazeGpuLeave() {
      if (gpuSimHandle && typeof gpuSimHandle.setLayering === "function") {
        try { gpuSimHandle.setLayering("mixed"); } catch (e) { /* mixed needs nothing */ }
      }
    }
    function _tryAutoGpu() {
      if (options.gpu !== true) return;
      if (_runs) {
        console.warn("[washes] runs: true needs the CPU sim — gpu:true ignored");
        return;
      }
      if (_liftBead > 0) {
        console.warn("[washes] liftBead needs the CPU sim — gpu:true ignored");
        return;
      }
      if (_beading > 0) {
        console.warn("[washes] beading needs the CPU sim — gpu:true ignored");
        return;
      }
      if (gpuSimHandle || useGpuSim) return;
      if (typeof document === "undefined") return;
      _autoGpuCreate();
    }
    function _autoGpuCreate() {
      try {
        // v2.6.2 — prefer the render-path context: compositing the sim's
        // textures straight into the render shader (the useGpuSimComposite
        // path) only works when sim and render share ONE WebGL2 context.
        // The old own-canvas context made gpu:true render a flat fill
        // (CHANGELOG 1.0.1 known incident) because the CPU render read
        // stale arrays and the composite path couldn't bind cross-context
        // textures.
        if (!gpuInitTried) initWebGL();
        let _gl = gpuAvailable ? gl : null;
        let _own = false;
        if (!_gl) {
          const _glc = document.createElement("canvas");
          _glc.width = GW; _glc.height = GH;
          _gl = _glc.getContext("webgl2", { antialias: false, depth: false, stencil: false });
          if (!_gl) return;
          if (!_gl.getExtension("EXT_color_buffer_float")) return;
          _own = true;
        }
        // v2.6.2 — the handle is built for this palette's channel count
        // (plane groups inside; docs/GPU_N_CHANNELS_PLAN.md).
        const _h = __gpuSim(_gl, GW, GH, CH);
        if (!_h || typeof _h.step !== "function") return;
        // v2.4 — glaze: the handle must carry the dried bands (compiles the
        // glaze programs lazily; a failure lands in the catch → CPU).
        if (_layering === "glaze") _h.setLayering("glaze");
        gpuSimHandle = _h;
        useGpuSim = true;
        _autoGpuHandle = true;
        // Shared context → display through the composite render path.
        if (!_own && gpuAvailable) useGPU = true;
        if (typeof _h.uploadState === "function") _gpuPush();
        if (typeof _gpuPushBrushField === "function") _gpuPushBrushField();
      } catch (e) {
        gpuSimHandle = null;
        useGpuSim = false;
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[washes] GPU backend unavailable, using CPU:", e && e.message);
        }
      }
    }
    _tryAutoGpu();

    // =====================================================================
    // API 2.0 — the v2 surface (docs/API_2_0_DESIGN.md; engine 2.0.0).
    //
    // The internal `api` object above keeps every v1 code path — nothing
    // in the physics or the v1 method bodies moved, so bit-exactness is
    // by construction. What leaves createInstance is a programmatically
    // built v2 view over it: renames applied, value-returning setters
    // chain-wrapped, unit changes adapted, retired names omitted.
    // Washes.compat1() reaches the internal object through a hidden
    // symbol and rebuilds the v1 surface from the SAME implementations,
    // so compat is exact — never a lossy unit re-conversion.
    // =====================================================================

    // v1 names with no v2 spelling — compat1-only. Grid/px-space twins
    // (normalized became THE space; cells live in wc.grid), the retired
    // run-state pair, set/get pairs, and spelling retirees.
    const _V2_RETIRED = new Set([
      "paintAt", "paintNorm", "strokeTo", "strokeToNorm",
      "addVelocity", "addVelocityNorm", "stirNorm", "rewetNorm", "dryNorm",
      "liftNorm", "blotNorm", "sampleNorm", "splashNorm", "maskNorm",
      "unmaskNorm", "maskRect", "unmaskRect", "toGrid", "toClient",
      "pauseDrying", "keepSimulating", "runUntilDry", "exportPNG",
      "setAnimation", "getAnimation", "setBackground", "isBackgroundRunning",
      "setVisualization", "getVisualization", "brushModes",
      // The v0.97 ink layer never landed on this branch: `ink` /
      // `inkActive` are undeclared, so clearInk() throws, the getters
      // throw until first set, and the setters write accidental globals
      // nothing reads. Dropped from v2; compat keeps the (equally
      // non-functional) v1 behavior.
      "inkPaintLoad", "inkWaterLoad", "clearInk",
    ]);

    // v1 value-returning setters that chain in v2 (§4 — the single most
    // mechanical break; zero-arg getter forms are unchanged). brushSize /
    // scale / remeasure / brushMode are handled specially below.
    const _V2_CHAIN = new Set([
      "pressure", "flow", "usePointerPressure", "continuousFlow",
      "evaporation", "autoPerf", "edgeMode", "edgeFade", "velocityClamp",
      "gouacheMode", "advectionMode", "edgeDarkening", "maskTint",
      "wetnessHeatmap", "webgl", "webglSmokeTest", "webglGpuTextureTest",
      "webglGpuWetTextureTest", "webglGpuVelocityTextureTest",
      "gpuSimBrushOnlyTest", "gpuSimAdvectionOnlyTest",
      "gpuSimVelocityOnlyTest", "gpuSimWetDiffusionOnlyTest",
      "gpuSimTransferOnlyTest", "webglDebugTint", "transparent",
      "background", "fadeHalfLife", "autoDryBackground", "canvasScale",
      "quality", "dryness",
      "dryPaperReject", "dryAnisotropy", "dryBrushSkip", "mobile",
      "cursorPreview", "perf", "layering", "reactivation", "runs",
      "runFront",
      "scrub", "wetStain", "wetDarken", "liftBead", "beading", "beadingLead",
    ]);

    const v2 = {};
    const _wrapV2 = (fn, name) =>
      function (...args) {
        if (_V2_CHAIN.has(name) && args.length > 0) {
          fn.apply(api, args);
          return v2;
        }
        const r = fn.apply(api, args);
        return r === api ? v2 : r; // never leak the internal object
      };

    for (const k of Object.keys(api)) {
      if (_V2_RETIRED.has(k)) continue;
      if (k === "grid") continue; // fresh v2 namespace built below
      const val = api[k];
      if (typeof val === "function") v2[k] = _wrapV2(val, k);
      else Object.defineProperty(v2, k, { enumerable: true, get: () => api[k] });
    }

    // --- §1: normalized primaries — the *Norm implementations take the
    //     one-way-per-concept names (overwriting the grid-space copies
    //     the loop made where v1 shared the name).
    v2.paint  = _wrapV2(api.paintNorm, "paint");
    v2.stroke = _wrapV2(api.strokeToNorm, "stroke");
    v2.stir   = _wrapV2(api.stirNorm, "stir");
    // stirLine (unreleased, post-2.6.2): one call lays velocity along a segment (a stroke or a
    //   comb tine) instead of many stir() dabs. Normalized coords; nradius a
    //   fraction of the smaller side; dabs spaced ~one radius so it's
    //   continuous. Returns api → the wrapper chains it like any v2 setter.
    v2.stirLine = _wrapV2(function (nx0, ny0, nx1, ny1, vx, vy, nradius) {
      const gr = (nradius == null ? 0.03 : nradius) * Math.min(GW, GH);
      const gx0 = nx0 * GW, gy0 = ny0 * GH, gx1 = nx1 * GW, gy1 = ny1 * GH;
      const dist = Math.hypot(gx1 - gx0, gy1 - gy0);
      const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, gr)));
      const evx = +vx || 0, evy = +vy || 0;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        injectVelocity(gx0 + (gx1 - gx0) * t, gy0 + (gy1 - gy0) * t, evx, evy, gr);
      }
      return api;
    }, "stirLine");
    v2.rewet  = _wrapV2(api.rewetNorm, "rewet"); // no-args = full soak, as v1
    v2.dry    = _wrapV2(api.dryNorm, "dry");     // no-args = full dry, as v1
    v2.lift   = _wrapV2(api.liftNorm, "lift");
    v2.blot   = _wrapV2(api.blotNorm, "blot");
    v2.sample = _wrapV2(api.sampleNorm, "sample");
    v2.splash = _wrapV2(api.splashNorm, "splash");
    v2.mask   = _wrapV2(api.maskNorm, "mask");
    v2.unmask = _wrapV2(api.unmaskNorm, "unmask");
    v2.line = function (nx0, ny0, nx1, ny1, opts) {
      api.penUp();
      api.strokeToNorm(nx0, ny0, opts);
      api.strokeToNorm(nx1, ny1, opts);
      api.penUp(); // v2.6.2 — atomic segment; see api.line
      return v2;
    };

    // --- §1: brushSize speaks the radius convention every other v2 radius
    //     uses — a fraction of the smaller display side. v1's display-px
    //     DIAMETER channel stays available (exactly) through compat1.
    v2.brushSize = function (fraction) {
      const rect = api.displayRect();
      const minSide = Math.min(rect.width, rect.height);
      if (fraction === undefined)
        return minSide > 0 ? api.brushSize() / 2 / minSide : 0;
      api.brushSize(2 * fraction * minSide);
      return v2;
    };

    // --- Principle 3: preserve-by-default. v1 scale() wiped unless
    //     { preserve }; v1 remeasure() always wiped. v2 inverts both:
    //     pass { wipe: true } to start over. (The automatic host-resize
    //     rebuild keeps its v1 behavior for now — changing it needs
    //     browser QA on resample quality; queued with the 2.1 fixes.)
    v2.scale = function (n, opts) {
      if (n === undefined) return api.scale();
      api.scale(n, { preserve: !(opts && opts.wipe) });
      return v2;
    };
    v2.remeasure = function (opts) {
      // v2.6.2 — explicit size, for hosts the engine can't measure:
      // createHeadless pins options.size at create (instanceWindow
      // prefers the pin over the host rect, so a plain remeasure can
      // never resize a headless instance), and worker mode's real host
      // element lives in another thread. Updating the pin here, then
      // rebuilding, is the whole resize.
      if (opts && opts.size && +opts.size.width > 0 && +opts.size.height > 0) {
        options.size = {
          width: +opts.size.width,
          height: +opts.size.height,
        };
      }
      if (opts && opts.wipe) {
        api.remeasure();
        return v2;
      }
      rebuildScale(SCALE, true);
      _builtForW = instanceWindow.innerWidth;
      _builtForH = instanceWindow.innerHeight;
      return v2;
    };

    // --- §4: 'dry' stops meaning four things — the brush-mode alias
    //     (it aliased 'crayon') completes its v0.98 deprecation.
    v2.brushMode = function (v) {
      if (v === undefined) return api.brushMode();
      if (v === "dry")
        throw new Error(
          "brushMode('dry') was a deprecated alias for 'crayon' and was " +
            "dropped in washes 2.0 (compat1 still accepts it)",
        );
      api.brushMode(v);
      return v2;
    };

    // --- §4: set/get pairs become getter/setter overloads.
    v2.animation = function (name, opts) {
      if (name === undefined) return api.getAnimation();
      api.setAnimation(name, opts);
      return v2;
    };
    v2.visualization = function (name, opts) {
      if (name === undefined) return api.getVisualization();
      api.setVisualization(name, opts);
      return v2;
    };
    // setBackground couldn't become background(v?) — that name already
    // means the CSS backdrop — so the ambient-wash animation gets an
    // honest one: backgroundAnimation(name?) + backgroundAnimationRunning().
    v2.backgroundAnimation = function (name) {
      if (name === undefined)
        return typeof timeWash !== "undefined" && timeWash ? timeWash.preset : null;
      api.setBackground(name);
      return v2;
    };
    v2.backgroundAnimationRunning = function () {
      return api.isBackgroundRunning();
    };

    // --- §1: the cell-space home. A fresh object (never the internal
    //     one — grid.paint must chain to v2, not leak `api`), carrying
    //     the display bridges that replace toGrid/toClient.
    //     v2.1.0 — the verb family joins paint: the showcase's
    //     cell-thinking pieces proved the demand (they position AND size
    //     everything in grid units; forcing them through normalized
    //     round-trips would be noise, and this namespace exists exactly
    //     so cells keep a first-class home).
    Object.defineProperty(v2, "grid", {
      enumerable: true,
      value: {
        get width() { return GW; },
        get height() { return GH; },
        paint(gx, gy, gridRadius, pigmentIdx, strength) {
          api.paintAt(gx, gy, gridRadius, pigmentIdx, strength);
          return v2;
        },
        stir(gx, gy, vx, vy, gridRadius) {
          api.stir(gx, gy, vx, vy, gridRadius);
          return v2;
        },
        stirLine(gx0, gy0, gx1, gy1, vx, vy, gridRadius) {
          const gr = gridRadius == null ? 6 : gridRadius;
          const dist = Math.hypot(gx1 - gx0, gy1 - gy0);
          const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, gr)));
          const evx = +vx || 0, evy = +vy || 0;
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            api.stir(gx0 + (gx1 - gx0) * t, gy0 + (gy1 - gy0) * t, evx, evy, gr);
          }
          return v2;
        },
        rewet(gx, gy, gridRadius) {
          api.rewet(gx, gy, gridRadius);
          return v2;
        },
        dry(gx, gy, gridRadius) {
          api.dry(gx, gy, gridRadius);
          return v2;
        },
        sample(gx, gy) { return api.sample(gx, gy); },
        toNorm(gx, gy) { return { nx: gx / GW, ny: gy / GH }; },
        fromNorm(nx, ny) { return { gx: nx * GW, gy: ny * GH }; },
        size() { return { gridWidth: GW, gridHeight: GH }; },
        fromDisplay(displayX, displayY) {
          const g = api.toGrid(displayX, displayY);
          return { gx: g.x, gy: g.y };
        },
        toDisplay(gx, gy) { return api.toClient(gx, gy); },
      },
    });

    // The hidden bridge compat1() uses. Non-enumerable, symbol-keyed:
    // invisible to Object.keys / the api-surface reflection / JSON.
    Object.defineProperty(v2, Symbol.for("washes.v1internal"), { value: api });

    return v2;
  } // end createInstance

  // v0.86 — Polyfill `window` reference for non-browser contexts (Node
  // without jsdom, Web Workers) so the IIFE doesn't ReferenceError on
  // load. The lib's runtime methods (`create()` etc.) still require a
  // DOM-shaped target; only the module loading is being made universal
  // here.
  var _globalRoot =
    typeof globalThis !== "undefined"
      ? globalThis
      : typeof window !== "undefined"
        ? window
        : typeof self !== "undefined"
          ? self
          : {};
  _globalRoot.Watercolor = {
    create: createInstance,
    // v1.4 — DOM-light instance for tests/CI: fixed size, CPU renderer,
    // no pointer wiring. Works with a detached host (never appended).
    createHeadless(opts) {
      _ensureHeadlessEnvironment();
      const o = opts || {};
      const w = +o.width > 0 ? +o.width : 480;
      const h = +o.height > 0 ? +o.height : 360;
      const host = document.createElement("div");
      host.style.width = w + "px";
      host.style.height = h + "px";
      const merged = Object.assign({}, o, {
        gpu: false,
        pointer: false,
        size: { width: w, height: h },
      });
      return createInstance(host, merged);
    },
    // v2.2 — the loader. create() is synchronous and paper generation is
    // ~80% of its cost, so at hero sizes it froze the host page for ~1s —
    // no spinner a host shows can even PAINT during the block. createAsync
    // yields a frame first (so a veil can paint), creates the instance with
    // paper generation time-sliced across frames ({ deferPaper }), and
    // resolves after the first rendered frame. A built-in paper-toned veil
    // covers the host until then; pass { loader: false } to bring your own
    // (listen for 'ready'). Browser-oriented: it needs a ticking
    // requestAnimationFrame (createHeadless stays synchronous for tests).
    createAsync(targetEl, opts) {
      const o = Object.assign({}, opts || {});
      const showLoader = o.loader !== false;
      delete o.loader;
      let veil = null;
      if (showLoader && typeof document !== "undefined" && targetEl && targetEl.appendChild) {
        try {
          // Same host promotion create() itself performs: an absolute veil
          // needs the target to be a containing block.
          const cs = typeof getComputedStyle === "function" ? getComputedStyle(targetEl) : null;
          if (cs && cs.position === "static") targetEl.style.position = "relative";
        } catch (_) {}
        try {
          veil = document.createElement("div");
          veil.className = "washes-loading";
          veil.setAttribute("aria-hidden", "true");
          let bg = "rgb(251,246,234)"; // engine default paper (0.985, 0.965, 0.918)
          const pc = o.paperColor;
          if (typeof pc === "string") bg = pc;
          else if (pc && typeof pc.r === "number" && typeof pc.g === "number" && typeof pc.b === "number")
            bg = "rgb(" + Math.round(pc.r * 255) + "," + Math.round(pc.g * 255) + "," + Math.round(pc.b * 255) + ")";
          veil.style.cssText =
            "position:absolute;inset:0;z-index:4;pointer-events:none;" +
            "background:" + bg + ";opacity:1;transition:opacity 320ms ease;";
          let reduced = false;
          try { reduced = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}
          if (!reduced) {
            try {
              if (!document.getElementById("washes-loading-kf")) {
                const st = document.createElement("style");
                st.id = "washes-loading-kf";
                st.textContent =
                  "@keyframes washes-loading-drift{0%,100%{opacity:.5}50%{opacity:.95}}";
                (document.head || document.documentElement).appendChild(st);
              }
              const blobs = document.createElement("div");
              blobs.style.cssText =
                "position:absolute;inset:0;filter:blur(18px);" +
                "animation:washes-loading-drift 2.6s ease-in-out infinite;" +
                "background:" +
                "radial-gradient(34% 46% at 30% 42%,rgba(47,111,176,.14),transparent 70%)," +
                "radial-gradient(28% 40% at 62% 60%,rgba(176,53,59,.10),transparent 70%)," +
                "radial-gradient(30% 42% at 74% 34%,rgba(214,138,46,.11),transparent 70%);";
              veil.appendChild(blobs);
            } catch (_) {}
          }
          targetEl.appendChild(veil);
        } catch (_) { veil = null; }
      }
      const dropVeil = (immediate) => {
        if (!veil) return;
        const v = veil;
        veil = null;
        try {
          if (immediate) { v.remove(); return; }
          v.style.opacity = "0";
          setTimeout(() => { try { v.remove(); } catch (_) {} }, 380);
        } catch (_) {}
      };
      return new Promise((resolve, reject) => {
        const boot = () => {
          let inst;
          try {
            inst = createInstance(targetEl, Object.assign({}, o, { deferPaper: true }));
          } catch (e) {
            dropVeil(true);
            reject(e);
            return;
          }
          inst.once("ready").then(() => {
            dropVeil(false);
            resolve(inst);
          });
        };
        // Double-rAF: the first schedules after the current frame's style/
        // layout, the second guarantees the veil has actually painted before
        // create()'s (now brief) synchronous allocation block runs.
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => { requestAnimationFrame(boot); });
        } else {
          boot();
        }
      });
    },
    // v1.4 — the 109-method surface, tiered. Start at core; everything in
    // tuning has a sensible default; debug is for diagnosing, not composing.
    // v2.0.0 — COMPLETE (§4): all instance members (118 at 2.0; 120 since
    // 2.4's layering + reactivation + runs; 125 since 2.5's scrub +
    // wetStain + liftBead + beading + beadingLead; 128 since 2.5's
    // pigment library; 129 since 2.6's N channels (channels());
    // 130 since 2.6's runFront — the
    // count the api-surface test enforces),
    // exactly once each,
    // enforced by the api-surface test. destroy and exportImage moved out
    // of debug (they're core lifecycle, not diagnostics).
    tiers: {
      core: ["target", "canvas", "grid", "paint", "stroke", "line", "penUp",
        "stir", "stirLine", "rewet", "dry", "lift", "blot", "flood", "pour", "endPour",
        "splash", "splashPresets", "pigment", "pigments", "palette",
        "pigmentLibrary", "pigmentColor", "channels",
        "brushMode", "brushSize", "pressure", "paperColor",
        "mask", "unmask", "maskPath", "maskImage", "maskInvert", "maskTint",
        "removeMask", "reset", "clearPaint", "sample", "coverage", "state",
        "on", "once", "onFrame", "paintText", "paintImage", "traceSVG",
        "cancelSVGTrace", "buildPigmentSwatches", "exportImage",
        "saveState", "loadState", "getPreset", "applyPreset",
        "pause", "resume", "paused", "run", "drying", "destroy"],
      tuning: ["flow", "evaporation", "waterLoad", "paintLoad",
        "gravityVector", "gravityStrength", "gravityDirection",
        "edgeMode", "edgeDarkening", "edgeFade",
        "fadePainting", "fadeHalfLife", "fadeStats", "autoDryBackground",
        "paperWetness", "paperWetnessPresets", "velocityClamp",
        "gouacheMode", "gouacheLerpAmount",
        "animation", "visualization", "backgroundAnimation",
        "backgroundAnimationRunning", "sketchMode", "obliterate",
        "dryness", "dryPaperReject", "dryAnisotropy", "dryBrushSkip",
        "usePointerPressure", "continuousFlow", "cursorPreview",
        "mobile", "mobileDetected", "transparent", "background",
        "rainbowColor", "scale", "canvasScale", "quality",
        "autoPerf", "perfLevel", "adaptiveSteps", "stepsPerFrame",
        "remeasure", "displayRect",
        "layering", "reactivation", "runs", "runFront", "scrub", "wetStain",
        "wetDarken", "liftBead", "beading", "beadingLead"],
      debug: ["diagnose", "perf", "perfMetrics", "webgl", "webglAvailable",
        "webglDebugTint", "webglSmokeTest", "webglGpuTextureTest",
        "webglGpuWetTextureTest", "webglGpuVelocityTextureTest",
        "gpuSim", "gpuSimContext", "gpuSimBrushOnlyTest",
        "gpuSimAdvectionOnlyTest", "gpuSimVelocityOnlyTest",
        "gpuSimWetDiffusionOnlyTest", "gpuSimTransferOnlyTest",
        "advectionMode", "advectionLastSubsteps", "wetnessHeatmap"],
    },
    // v2.0.0 — the real v1 adapter (scaffolded as a passthrough in 1.25).
    // Wraps a v2 instance in the complete v1 surface: old names, old
    // units, value-returning setters. It reaches the instance's INTERNAL
    // implementation object through a hidden symbol, so every v1 call
    // runs the exact v1 code path — bit-exact by construction, never a
    // lossy unit re-conversion. Warns once per v1-only member name with
    // its migration hint. Lives until 3.0.
    compat1(instance, opts) {
      const V1I = Symbol.for("washes.v1internal");
      const internal = instance && instance[V1I];
      if (!internal)
        throw new Error(
          "compat1(instance): expected a Washes 2.x instance (create() / createHeadless())",
        );
      const CACHE = Symbol.for("washes.compat1cache");
      if (internal[CACHE]) return internal[CACHE];
      const _warnEnabled = !(opts && opts.warn === false);

      // v1-only or v1-units members → migration hint. Names absent here
      // pass through silently (they mean the same thing in v2).
      const HINTS = {
        paintAt: "grid.paint(gx, gy, r, …)",
        paintNorm: "paint(nx, ny, nr, …)",
        strokeTo: "stroke(nx, ny, opts) — normalized",
        strokeToNorm: "stroke(nx, ny, opts)",
        addVelocity: "stir(nx, ny, vx, vy, nr) — normalized",
        addVelocityNorm: "stir(nx, ny, vx, vy, nr)",
        stirNorm: "stir(nx, ny, vx, vy, nr)",
        rewetNorm: "rewet(nx, ny, nr)",
        dryNorm: "dry(nx, ny, nr)",
        liftNorm: "lift(nx, ny, nr, fraction)",
        blotNorm: "blot(nx, ny, nr, strength)",
        sampleNorm: "sample(nx, ny)",
        splashNorm: "splash(coords, preset, opts)",
        maskNorm: "mask(nx, ny, nw, nh, radii)",
        unmaskNorm: "unmask(nx, ny, nw, nh, radii)",
        maskRect: "mask(nx, ny, nw, nh, radii) — normalized",
        unmaskRect: "unmask(nx, ny, nw, nh, radii) — normalized",
        toGrid: "grid.fromDisplay(x, y)",
        toClient: "grid.toDisplay(gx, gy)",
        pauseDrying: "drying(false)",
        keepSimulating: "run('always')",
        runUntilDry: "run('until-dry')",
        exportPNG: "exportImage(opts)",
        setAnimation: "animation(name, opts)",
        getAnimation: "animation()",
        setBackground: "backgroundAnimation(name)",
        isBackgroundRunning: "backgroundAnimationRunning()",
        setVisualization: "visualization(name, opts)",
        getVisualization: "visualization()",
        brushModes: "the static Washes.brushModes",
        inkPaintLoad: "no replacement — the ink layer never functioned (see CHANGELOG 2.0.0)",
        inkWaterLoad: "no replacement — the ink layer never functioned",
        clearInk: "no replacement — the ink layer never functioned (it throws, as it always did)",
        brushSize: "brushSize(fraction of the smaller side) — v2 units",
        splash: "splash(coords, preset, opts) — normalized epicenters",
        stir: "stir(nx, ny, vx, vy, nr) — normalized",
        stirLine: "stirLine(nx0, ny0, nx1, ny1, vx, vy, nr) — normalized",
        lift: "lift(nx, ny, nr, fraction) — normalized",
        blot: "blot(nx, ny, nr, strength) — normalized",
        sample: "sample(nx, ny) — normalized",
        line: "line(nx0, ny0, nx1, ny1, opts) — normalized",
        scale: "scale(n, { wipe }) — preserves by default in v2",
        remeasure: "remeasure({ wipe }) — preserves by default in v2",
      };
      const warned = new Set();
      const _warn = (name) => {
        if (!_warnEnabled || warned.has(name) || !(name in HINTS)) return;
        warned.add(name);
        if (typeof console !== "undefined" && console.warn)
          console.warn(
            "washes compat1: '" + name + "' is v1 API — migrate to " +
              HINTS[name] + " (full table: engine/CHANGELOG.md § 2.0.0)",
          );
      };

      const compat = {};
      for (const k of Object.keys(internal)) {
        const val = internal[k];
        if (typeof val === "function") {
          compat[k] = function (...args) {
            // rewet()/dry() with no args are unchanged in v2 — only the
            // grid-coordinate region forms deserve the nudge.
            if (!((k === "rewet" || k === "dry") && args.length === 0)) _warn(k);
            const r = val.apply(internal, args);
            return r === internal ? compat : r;
          };
        } else if (k === "grid") {
          // The internal grid's methods return the internal object —
          // wrap so nothing leaks; live width/height mirror the dims.
          const g = internal.grid;
          const cg = {
            get width() { return g.width; },
            get height() { return g.height; },
          };
          for (const gk of Object.keys(g)) {
            if (typeof g[gk] !== "function") continue;
            cg[gk] = function (...args) {
              const r = g[gk].apply(g, args);
              return r === internal ? compat : r;
            };
          }
          compat.grid = cg;
        } else {
          Object.defineProperty(compat, k, {
            enumerable: true,
            get: () => internal[k],
          });
        }
      }
      Object.defineProperty(internal, CACHE, { value: compat });
      return compat;
    },
    // v1.2 (item 7) — discoverable brush-mode names without an instance.
    // v2.0.0 — 'dry' (a deprecated alias for 'crayon' since v0.98) is
    // dropped from the list; compat1 instances still accept it.
    brushModes: ['wet', 'crayon', 'dryBrush', 'salt', 'splatter'],
    // v2.0.0 — the version string the d.ts always promised. (It was
    // declared but never implemented — undefined at runtime through all
    // of v1; the api-surface test only reflects the instance, so statics
    // could lie.) Bump alongside package.json.
    version: '2.4.0',
  };
  // v0.53 — Brand alias. `Washes` is the user-facing brand for the
  // library; `Watercolor` is preserved as the long-standing internal /
  // API name. Both refer to the same factory. Choose whichever reads
  // better at your call site.
  _globalRoot.Washes = _globalRoot.Watercolor;

  // Mirror onto window if it exists (browser script-tag use cases).
  if (typeof window !== "undefined" && window !== _globalRoot) {
    window.Watercolor = _globalRoot.Watercolor;
    window.Washes = _globalRoot.Washes;
  }
})();

// ============================================================
// ES Module exports (added by dist build).
//
// The IIFE above has already attached `globalThis.Watercolor`
// and `globalThis.Washes`. Re-export them as ESM bindings so
// bundlers and ESM consumers can:
//
//   import { Washes } from 'washes';
//   import Washes from 'washes';          // default
//   import { Watercolor } from 'washes';  // alias
//
// Both names refer to the same factory.
// ============================================================
const Washes = globalThis.Washes;
const Watercolor = globalThis.Watercolor;
export { Washes, Watercolor };
export default Washes;
