// peony.js — a procedural peony that actually blooms.
//
// Every petal is built twice on the same parameter grid: once furled (bud pose)
// and once relaxed (open pose). The open pose is stored as a morph target, so a
// petal blooms by swinging on its hinge while its curl relaxes — the two poses
// stay vertex-compatible by construction. Whorls open outer-first, each petal
// with its own seeded jitter, so the head unfurls instead of popping open.
import * as THREE from 'three';

// --- tiny seeded RNG (mulberry32) so every boot grows the same flower -------
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

// --- petal surface -----------------------------------------------------------
// u ∈ [0,1] across the width, v ∈ [0,1] along the length. The spine is
// integrated from a bend profile; the sheet hangs off it with cup + ruffle.
function petalPoint(u, v, P, out) {
  // spine: integrate tangent angle phi(v) in the petal's local X=0 plane
  const steps = 24;
  let y = 0, z = 0;
  const vv = v * steps;
  for (let i = 0; i < steps; i++) {
    const s = Math.min(1, Math.max(0, vv - i));
    if (s <= 0) break;
    const m = (i + 0.5) / steps;
    const phi = P.baseTilt + P.curl * Math.pow(m, P.curlPow);
    const d = (P.length / steps) * s;
    y += Math.cos(phi) * d;
    z += Math.sin(phi) * d;
  }
  const mphi = P.baseTilt + P.curl * Math.pow(v, P.curlPow);
  // local frame at this spine point: normal tilts with the spine
  const ny = -Math.sin(mphi), nz = Math.cos(mphi);

  // width profile: narrow heel, broad shoulder, blunt tip. profileExp < 0.45
  // widens the whole petal toward circular (ranunculus); tipTrim narrows the
  // last few rows (peony's square crinkled end wants more trim than a round
  // papery ranunculus petal)
  let wp = Math.pow(Math.sin(Math.PI * (0.10 + 0.80 * v)), P.profileExp ?? 0.45);
  wp *= 1 - (P.tipTrim ?? 0.45) * smooth((v - 0.92) / 0.08);
  const x = (u - 0.5) * P.width * wp;

  // cup across the width (edges rise toward the flower's center)
  const e = (u - 0.5) * 2;
  let lift = P.cup * e * e * wp;
  // ruffle: peony edges crinkle, mostly near the tip
  lift += P.ruffle * wp * Math.pow(v, 2.2) * Math.sin(u * Math.PI * P.ruffleFreq + P.rufflePhase);
  // tip pinch folds the very end inward a touch
  lift += P.tipPinch * smooth((v - 0.8) / 0.2);

  // imbrication twist: roll the cross-section about the spine so one edge
  // rises and the other dips. With the same handedness on every petal of a
  // whorl, each edge tucks UNDER its neighbor like roof shingles instead of
  // slicing through it where cupped petals overlap.
  const tw = (P.twist || 0) * Math.pow(v, 0.8);
  const ct = Math.cos(tw), st = Math.sin(tw);
  const xr = x * ct - lift * st;
  const lr = x * st + lift * ct;

  out[0] = xr;
  out[1] = y + ny * lr;
  out[2] = z + nz * lr;
}

function buildGrid(P, segU, segV) {
  const pos = new Float32Array((segU + 1) * (segV + 1) * 3);
  const p = [0, 0, 0];
  let k = 0;
  for (let j = 0; j <= segV; j++) {
    for (let i = 0; i <= segU; i++) {
      petalPoint(i / segU, j / segV, P, p);
      pos[k++] = p[0]; pos[k++] = p[1]; pos[k++] = p[2];
    }
  }
  return pos;
}

function gridIndex(segU, segV) {
  const idx = [];
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * (segU + 1) + i, b = a + 1, c = a + segU + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  return idx;
}

function normalsFor(pos, index) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const n = g.getAttribute('normal').array.slice();
  g.dispose();
  return n;
}

// petal geometry with bud pose as base and open pose as morph target 0
function petalGeometry(closedP, openP, colors, segU = 10, segV = 14) {
  const index = gridIndex(segU, segV);
  const basePos = buildGrid(closedP, segU, segV);
  const openPos = buildGrid(openP, segU, segV);
  const baseNrm = normalsFor(basePos, index);
  const openNrm = normalsFor(openPos, index);

  const geo = new THREE.BufferGeometry();
  geo.setIndex(index);
  geo.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(baseNrm, 3));
  geo.morphTargetsRelative = true;
  const dPos = new Float32Array(basePos.length);
  const dNrm = new Float32Array(baseNrm.length);
  for (let i = 0; i < basePos.length; i++) {
    dPos[i] = openPos[i] - basePos[i];
    dNrm[i] = openNrm[i] - baseNrm[i];
  }
  geo.morphAttributes.position = [new THREE.BufferAttribute(dPos, 3)];
  geo.morphAttributes.normal = [new THREE.BufferAttribute(dNrm, 3)];

  // vertex colors: deep heart at the heel, lighter at the rim. rampV/rampE
  // set how fast the heel color gives way — a low rampV keeps the petal body
  // saturated (ranunculus) instead of fading to the rim tone (peony blush)
  const col = new Float32Array((segU + 1) * (segV + 1) * 3);
  const c = new THREE.Color(), heel = colors.heel, rim = colors.rim;
  const rampV = colors.rampV ?? 0.72, rampE = colors.rampE ?? 0.18;
  let k = 0;
  for (let j = 0; j <= segV; j++) {
    const v = j / segV;
    for (let i = 0; i <= segU; i++) {
      const edge = Math.abs(i / segU - 0.5) * 2;
      const t = smooth(v * rampV + edge * rampE);
      c.copy(heel).lerp(rim, t);
      col[k++] = c.r; col[k++] = c.g; col[k++] = c.b;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

// --- species -----------------------------------------------------------------
// Each species gives its whorl table, how a petal is shaped in its two poses,
// and the furniture around the petals (sepals, heart, bud proportions).
export const SPECIES = {
  peony: {
    // big ruffled whorls, outer petals lay far back at full bloom
    whorls: [
      { n: 11, len: 0.46, wid: 0.32, openElev: 1.18, closedElev: 0.17, heel: 0xb01b53, rim: 0xff9fc0, delay: 0.00 },
      { n: 10, len: 0.42, wid: 0.30, openElev: 1.02, closedElev: 0.13, heel: 0xbc2560, rim: 0xffabc8, delay: 0.10 },
      { n: 9,  len: 0.37, wid: 0.27, openElev: 0.78, closedElev: 0.10, heel: 0xc8336d, rim: 0xffb7d0, delay: 0.21 },
      { n: 8,  len: 0.31, wid: 0.23, openElev: 0.55, closedElev: 0.07, heel: 0xd3447b, rim: 0xffc3d8, delay: 0.33 },
      { n: 7,  len: 0.25, wid: 0.19, openElev: 0.34, closedElev: 0.04, heel: 0xdd578a, rim: 0xffcfe0, delay: 0.46 },
      { n: 6,  len: 0.18, wid: 0.14, openElev: 0.17, closedElev: 0.02, heel: 0xe76e9b, rim: 0xffdce8, delay: 0.58 },
    ],
    petalClosed: (w, wi, i, rand, jl, jw, phase) => ({
      length: w.len * jl * 0.86, width: w.wid * jw * 0.84,
      baseTilt: 0.04, curl: 1.45 + rand() * 0.25, curlPow: 1.6,
      cup: 0.10 + rand() * 0.03, ruffle: 0.012, ruffleFreq: 5, rufflePhase: phase,
      tipPinch: -0.015,
    }),
    petalOpen: (w, wi, i, rand, jl, jw, phase) => ({
      length: w.len * jl, width: w.wid * jw,
      // the tip recurve scales with how far the petal lays back and stays
      // gentle: a strong recurve arcs laid-back tips up OVER the bloom, and
      // near the camera those petals foreshorten into slivers that read as
      // intersections (whorl color-coding traced the slivers to this)
      baseTilt: 0.02, curl: -(0.18 + rand() * 0.2) * (w.openElev / 1.2) - wi * 0.02, curlPow: 2.1,
      cup: 0.10 + rand() * 0.04, ruffle: 0.045 + rand() * 0.02, ruffleFreq: 6 + ((wi + i) % 3), rufflePhase: phase,
      tipPinch: 0.01,
    }),
    socketY: (wi) => 0.035 + wi * 0.012,
    jitterLen: 0.14, jitterWid: 0.18,
    twist: 0.14, shingle: 0.05, elevJitter: 0.06, heelR: 0.015,
    sepals: { n: 5, len: 0.30, wid: 0.20, openCurl: -0.9, peelBy: 0.22, openElev: 1.75 },
    heart: 'stamens',
    budScale: 0.46,
  },
  ranunculus: {
    // many near-circular papery petals nested into a tight concentric bowl;
    // even at full bloom the cup stays — only the outer rows lay back.
    // Coral-orange ombré: soft peach outside, deep coral at the heart.
    whorls: [
      { n: 12, len: 0.34, wid: 0.34, openElev: 0.88, closedElev: 0.15, heel: 0xb23410, rim: 0xffa368, delay: 0.00 },
      { n: 12, len: 0.32, wid: 0.33, openElev: 0.78, closedElev: 0.13, heel: 0xb02f0d, rim: 0xff9b5c, delay: 0.08 },
      { n: 11, len: 0.30, wid: 0.31, openElev: 0.68, closedElev: 0.11, heel: 0xad2a0b, rim: 0xff9350, delay: 0.16 },
      { n: 11, len: 0.27, wid: 0.28, openElev: 0.58, closedElev: 0.09, heel: 0xa92508, rim: 0xff8a45, delay: 0.24 },
      { n: 10, len: 0.24, wid: 0.25, openElev: 0.48, closedElev: 0.07, heel: 0xa42106, rim: 0xff813b, delay: 0.32 },
      { n: 9,  len: 0.21, wid: 0.22, openElev: 0.38, closedElev: 0.06, heel: 0x9e1d05, rim: 0xff7832, delay: 0.40 },
      { n: 8,  len: 0.18, wid: 0.19, openElev: 0.29, closedElev: 0.04, heel: 0x971904, rim: 0xff6e29, delay: 0.48 },
      { n: 7,  len: 0.14, wid: 0.15, openElev: 0.20, closedElev: 0.03, heel: 0x8f1503, rim: 0xff6421, delay: 0.56 },
      { n: 6,  len: 0.10, wid: 0.11, openElev: 0.11, closedElev: 0.02, heel: 0x861203, rim: 0xff5a1a, delay: 0.62 },
    ],
    rampV: 0.5, rampE: 0.14, // stay saturated into the petal body
    petalClosed: (w, wi, i, rand, jl, jw, phase) => ({
      length: w.len * jl * 0.90, width: w.wid * jw * 0.86,
      baseTilt: 0.05, curl: 1.25 + rand() * 0.20, curlPow: 1.7,
      cup: 0.13 + rand() * 0.02, ruffle: 0.006, ruffleFreq: 4, rufflePhase: phase,
      tipPinch: -0.008, profileExp: 0.34, tipTrim: 0.2,
    }),
    petalOpen: (w, wi, i, rand, jl, jw, phase) => ({
      length: w.len * jl, width: w.wid * jw,
      baseTilt: 0.03, curl: -(0.05 + rand() * 0.15) - wi * 0.02, curlPow: 2.0,
      cup: 0.24 + rand() * 0.04, ruffle: 0.012 + rand() * 0.006, ruffleFreq: 5 + ((wi + i) % 2), rufflePhase: phase,
      tipPinch: 0.004, profileExp: 0.34, tipTrim: 0.2,
    }),
    socketY: (wi) => 0.022 + wi * 0.008,
    jitterLen: 0.08, jitterWid: 0.08, // crepe-paper regularity, not peony shag
    twist: 0.10, shingle: 0.032, elevJitter: 0.025, heelR: 0.012,
    sepals: { n: 5, len: 0.18, wid: 0.13, openCurl: -1.1, peelBy: 0.16, openElev: 1.9 },
    heart: 'button',
    budScale: 0.52,
  },
};

// --- the flower --------------------------------------------------------------
// Returns { group, update(t), petals } with group origin at the flower's base
// (top of the stem). update(t) poses every petal for bloom t ∈ [0,1].
export function makeFlower(speciesName = 'peony', { seed = 19, material } = {}) {
  const sp = SPECIES[speciesName] || SPECIES.peony;
  const rand = rng(seed);
  const group = new THREE.Group();
  const petals = [];

  const mat = material || new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide,
    roughness: 0.62, metalness: 0.0,
  });

  // whorls, outermost first. Elevation is the hinge angle from the vertical
  // axis: a bud holds everything near 0, full bloom lays outer petals back.
  sp.whorls.forEach((w, wi) => {
    const azimuth0 = rand() * Math.PI * 2;
    for (let i = 0; i < w.n; i++) {
      const jl = 1 + (rand() - 0.5) * sp.jitterLen;
      const jw = 1 + (rand() - 0.5) * sp.jitterWid;
      const phase = rand() * Math.PI * 2;
      const closedP = sp.petalClosed(w, wi, i, rand, jl, jw, phase);
      const openP = sp.petalOpen(w, wi, i, rand, jl, jw, phase);
      // same twist handedness everywhere; a wrapped bud twists less (and the
      // slight spiral it keeps is exactly how real buds look)
      closedP.twist = sp.twist * 0.6;
      openP.twist = sp.twist;
      const geo = petalGeometry(closedP, openP, {
        heel: new THREE.Color(w.heel), rim: new THREE.Color(w.rim),
        rampV: sp.rampV, rampE: sp.rampE,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.morphTargetInfluences = [0];

      const hinge = new THREE.Group();            // swings open
      const socket = new THREE.Group();           // fixed azimuth around the axis
      socket.rotation.y = azimuth0 + (i / w.n) * Math.PI * 2 + (rand() - 0.5) * 0.12;
      socket.position.y = sp.socketY(wi);         // inner whorls sit higher
      // heels attach on a small receptacle ring, alternating in and out —
      // neighbors overlap at different radii instead of sharing one point
      const alt = (i % 2 ? 1 : -1);
      hinge.position.z = sp.heelR + alt * 0.004;
      hinge.add(mesh);
      socket.add(hinge);
      group.add(socket);

      petals.push({
        mesh, hinge,
        // shingle: every other petal rides a touch higher through the WHOLE
        // bloom, so within-whorl neighbors pass over/under consistently.
        // Jitter stays below the shingle so it can't flip the order.
        closedElev: w.closedElev + alt * sp.shingle * 0.5 + (rand() - 0.5) * 0.02,
        openElev: w.openElev + alt * sp.shingle + (rand() - 0.5) * sp.elevJitter,
        delay: w.delay + rand() * 0.10,
        dur: 0.42 + rand() * 0.10,
        flutterPhase: rand() * Math.PI * 2,
      });
    }
  });

  // sepals: green cups that peel back first
  const sepalMat = new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, roughness: 0.8,
  });
  const sepals = [];
  const sc = sp.sepals;
  for (let i = 0; i < sc.n; i++) {
    const closedP = { length: sc.len, width: sc.wid, baseTilt: 0.03, curl: 1.3, curlPow: 1.5, cup: 0.12, ruffle: 0, ruffleFreq: 1, rufflePhase: 0, tipPinch: -0.01 };
    const openP = { length: sc.len * 1.06, width: sc.wid * 1.05, baseTilt: 0.0, curl: sc.openCurl, curlPow: 1.8, cup: 0.10, ruffle: 0, ruffleFreq: 1, rufflePhase: 0, tipPinch: 0 };
    const geo = petalGeometry(closedP, openP, { heel: new THREE.Color(0x2e6b33), rim: new THREE.Color(0x7fae6a) });
    const mesh = new THREE.Mesh(geo, sepalMat);
    mesh.morphTargetInfluences = [0];
    const hinge = new THREE.Group();
    const socket = new THREE.Group();
    socket.rotation.y = (i / sc.n) * Math.PI * 2 + 0.4;
    socket.position.y = 0.012;
    hinge.add(mesh); socket.add(hinge); group.add(socket);
    sepals.push({ mesh, hinge });
  }

  // the heart revealed at full bloom: golden stamens (peony) or the tight
  // green-eyed button a ranunculus keeps at its center
  const heart = new THREE.Group();
  if (sp.heart === 'stamens') {
    const stamenMat = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.5, emissive: 0x6b4a08, emissiveIntensity: 0.35 });
    const tipGeo = new THREE.SphereGeometry(0.012, 6, 5);
    const stemGeo = new THREE.CylinderGeometry(0.003, 0.003, 0.08, 4);
    for (let i = 0; i < 26; i++) {
      const a = rand() * Math.PI * 2, r = 0.015 + rand() * 0.045;
      const s = new THREE.Mesh(stemGeo, stamenMat);
      const b = new THREE.Mesh(tipGeo, stamenMat);
      s.position.set(Math.cos(a) * r, 0.05, Math.sin(a) * r);
      s.rotation.set((rand() - 0.5) * 0.7, 0, (rand() - 0.5) * 0.7);
      b.position.set(s.position.x + Math.sin(s.rotation.z) * -0.04, 0.095, s.position.z + Math.sin(s.rotation.x) * 0.04);
      heart.add(s, b);
    }
  } else {
    const button = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 12, 8),
      new THREE.MeshStandardMaterial({ color: 0x55631f, roughness: 0.65 }),
    );
    button.scale.y = 0.55;
    button.position.y = 0.045;
    heart.add(button);
    const dotMat = new THREE.MeshStandardMaterial({ color: 0x3a2410, roughness: 0.6 });
    const dotGeo = new THREE.SphereGeometry(0.006, 5, 4);
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + rand() * 0.2, r = 0.052 + rand() * 0.008;
      const d = new THREE.Mesh(dotGeo, dotMat);
      d.position.set(Math.cos(a) * r, 0.042, Math.sin(a) * r);
      heart.add(d);
    }
  }
  heart.scale.setScalar(0.01);
  group.add(heart);

  function update(t, time = 0) {
    const settled = smooth((t - 0.9) / 0.1);
    for (const p of petals) {
      let k = smooth((t - p.delay) / p.dur);
      // idle breath once open: a whisper of flutter so the flower stays alive
      if (settled > 0) k = Math.min(1, k + Math.sin(time * 0.9 + p.flutterPhase) * 0.012 * settled);
      p.mesh.morphTargetInfluences[0] = k;
      p.hinge.rotation.x = lerp(p.closedElev, p.openElev, k);
    }
    for (let i = 0; i < sepals.length; i++) {
      const k = smooth(t / sc.peelBy); // sepals peel back first
      sepals[i].mesh.morphTargetInfluences[0] = k;
      sepals[i].hinge.rotation.x = lerp(0.12, sc.openElev, k);
    }
    const hk = smooth((t - 0.72) / 0.28);
    heart.scale.setScalar(Math.max(0.01, hk));
    // the whole head swells from bud to bloom
    const s = lerp(sp.budScale, 1, smooth(t / 0.7));
    group.scale.setScalar(s);
  }

  update(0);
  return { group, update, petals };
}

// a simple leaf for the stem — the petal builder in green, no morphing needed
export function makeLeaf(len, wid, seed) {
  const rand = rng(seed);
  const P = { length: len, width: wid, baseTilt: 0.15, curl: 0.55, curlPow: 1.7, cup: -0.05, ruffle: 0.015, ruffleFreq: 4, rufflePhase: rand() * 6, tipPinch: 0.01 };
  const geo = petalGeometry(P, P, { heel: new THREE.Color(0x1f5c2d), rim: new THREE.Color(0x5e9452) });
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.75 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.morphTargetInfluences = [0];
  return mesh;
}
