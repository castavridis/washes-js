// gpu-sync.test.cjs — drift guard for the duplicated GPU sim.
//
// The WebGL2 sim exists twice on purpose (CHANGELOG 1.0.1): embedded inside
// washes.js (single-file deployment) AND as the standalone washes/gpu-sim
// entry. Until the extraction work single-sources them behind a build step
// (ENGINE_REVIEW P1#6), this test keeps the copies honest.
//
// v2.6.2 — the sim's shaders moved from single-line JSON strings to template
// literals (plus per-P codegen factories), so the old per-shader regex guard
// is replaced by the strongest check available: the WHOLE shared core
// (everything sync-gpu.cjs copies) must appear byte-identical inside
// washes.js. A per-shader scan is kept for diagnostics: when the core has
// drifted, it names the first shader that differs.
//
// Do not "fix" a failure by allowlisting — run `npm run sync:gpu` (or port
// the edit to both copies).
//
// Run: node tests/gpu-sync.test.cjs

'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const standalone = fs.readFileSync(path.join(SRC, 'washes-gpu-sim.js'), 'utf8');
const embedded = fs.readFileSync(path.join(SRC, 'washes.js'), 'utf8');

let failed = false;

// ---- whole-core check: same extraction as scripts/sync-gpu.cjs ----
const ATTACH_MARKER = '// ─── Global attachment ';
const strictAt = standalone.indexOf('"use strict";\n');
const coreStart = strictAt + '"use strict";\n'.length;
const attachAt = standalone.indexOf(ATTACH_MARKER, coreStart);
if (strictAt < 0 || attachAt < 0) {
  console.error('✗ washes-gpu-sim.js lost its "use strict"/Global-attachment structure');
  failed = true;
}
const core = failed ? '' : standalone.slice(coreStart, standalone.indexOf('\n', attachAt) + 1);

if (!failed && !embedded.includes(core)) {
  console.error('✗ the GPU sim core embedded in washes.js differs from washes-gpu-sim.js — run `npm run sync:gpu`');
  failed = true;

  // Diagnostics: name the first shader that differs. Shaders are either
  // `const nameFrag = \`…\`;` template literals, factories
  // `const makeXFrag = (CH) => \`…\`;`, or shared `…Chunk` strings.
  const SHADER_RE = /const (\w+(?:Frag|Vert|Chunk))\s*=\s*(?:\([\w, ]*\)\s*=>\s*)?(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*");/g;
  const shaderMap = (src) => {
    const map = new Map();
    for (const m of src.matchAll(SHADER_RE)) map.set(m[1], m[2]);
    return map;
  };
  const sim = shaderMap(standalone);
  const emb = shaderMap(embedded);
  for (const [name, body] of sim) {
    if (!emb.has(name)) {
      console.error(`  ↳ shader ${name} exists in washes-gpu-sim.js but not in washes.js`);
    } else if (emb.get(name) !== body) {
      const a = body, b = emb.get(name);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      console.error(`  ↳ shader ${name} DIFFERS (first divergence at char ${i}):`);
      console.error(`      gpu-sim: …${a.slice(Math.max(0, i - 30), i + 30)}…`);
      console.error(`      washes:  …${b.slice(Math.max(0, i - 30), i + 30)}…`);
    }
  }
}

for (const of of ['function initGpuSim(']) {
  if (!standalone.includes(of)) { console.error(`✗ washes-gpu-sim.js lost ${of}`); failed = true; }
  if (!embedded.includes(of)) { console.error(`✗ washes.js lost the embedded ${of}`); failed = true; }
}

if (failed) process.exit(1);
console.log(`gpu-sync: OK — the embedded GPU sim core (${core.length} bytes) matches washes-gpu-sim.js`);
