// BenchScene.jsx — the react-three-fiber painting bench.
// Four things render in 3D: the paper (a plane textured live with the washes
// engine's canvas), the water glass (murk-tinted water inside), the three
// palette cakes, and the brush tip chasing the pointer. All simulation state
// lives in sim.js; this file only draws it and classifies pointer hits into
// the zones the sim understands.
import * as THREE from 'three';
import { useMemo, useRef, useEffect } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PIGS, clamp, lerp, hexRgb } from './sim.js';

// ---- bench layout, world units (roughly cm) -------------------------------
export const L = {
  table: { w: 24, d: 16, h: 0.9 },
  paper: { w: 12.6, h: 9.45, x: 2, z: -2.6, y: 0.1 },
  glass: { x: -8, z: 4.3, r: 1.4, h: 3.8, waterFrac: 0.6 },
  cakeRow: { z: 5.2, w: 2.5, d: 2.5, hPan: 0.6, inset: 0.26 },
  cakes: [
    { pig: 'rose', x: -3.8 },
    { pig: 'yellow', x: -0.6 },
    { pig: 'blue', x: 2.6 },
  ],
};
L.glass.waterY = L.glass.h * L.glass.waterFrac;

const setRGB255 = (color, c) => color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255);

// Widens the field of view on narrow stages so the whole bench stays framed.
function FitCamera() {
  const { camera, size } = useThree();
  useEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    const halfW = Math.tan(THREE.MathUtils.degToRad(29.5)); // bench half-width angle
    camera.fov = clamp(2 * THREE.MathUtils.radToDeg(Math.atan(halfW / aspect)), 36, 54);
    camera.lookAt(0, 0.3, -0.5);
    camera.updateProjectionMatrix();
  }, [camera, size]);
  return null;
}

// ---------------------------------------------------------------------------
function Table() {
  return (
    <mesh position={[0, -L.table.h / 2, 0]} receiveShadow>
      <boxGeometry args={[L.table.w, L.table.h, L.table.d]} />
      <meshStandardMaterial color="#241b11" roughness={0.85} metalness={0.05} />
    </mesh>
  );
}

function Paper({ sim, targets }) {
  const tex = useMemo(() => {
    const t = new THREE.CanvasTexture(sim.wc.canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, [sim]);
  useEffect(() => () => tex.dispose(), [tex]);
  useFrame(() => { tex.needsUpdate = true; });
  return (
    <group position={[L.paper.x, 0, L.paper.z]}>
      {/* sheet body gives the paper a visible edge/thickness */}
      <mesh position={[0, L.paper.y / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[L.paper.w + 0.14, L.paper.y, L.paper.h + 0.14]} />
        <meshStandardMaterial color="#e8ddd2" roughness={0.95} />
      </mesh>
      {/* live engine canvas; unlit so the sim's colors arrive untouched */}
      <mesh
        position={[0, L.paper.y + 0.006, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        ref={(m) => { targets.paper = m; if (m) m.userData.zone = 'paper'; }}
      >
        <planeGeometry args={[L.paper.w, L.paper.h]} />
        <meshBasicMaterial map={tex} toneMapped={false} />
      </mesh>
    </group>
  );
}

const WISP_POOL = 16, RIPPLE_POOL = 8;

function Glass({ sim, targets }) {
  const g = L.glass;
  const waterMat = useRef();
  const surfMat = useRef();
  const wispRefs = useRef([]);
  const rippleRefs = useRef([]);

  useFrame(() => {
    const mk = sim.murkColor();
    if (waterMat.current) {
      setRGB255(waterMat.current.color, mk.c);
      waterMat.current.opacity = clamp(mk.alpha * 0.85, 0.24, 0.9);
    }
    if (surfMat.current) {
      setRGB255(surfMat.current.color, [
        Math.min(255, mk.c[0] + 55), Math.min(255, mk.c[1] + 55), Math.min(255, mk.c[2] + 55),
      ]);
      surfMat.current.opacity = clamp(0.25 + mk.tot * 0.4, 0.25, 0.7);
    }
    for (let i = 0; i < WISP_POOL; i++) {
      const m = wispRefs.current[i], w = sim.wisps[i];
      if (!m) continue;
      m.visible = !!w;
      if (w) {
        m.position.set(w.dx * g.r * 0.8, 0.25 + w.y01 * (g.waterY - 0.4), w.dz * g.r * 0.8);
        const s = w.r / 0.12;
        m.scale.setScalar(s);
        m.material.opacity = Math.max(0, w.a);
        setRGB255(m.material.color, w.color);
      }
    }
    for (let i = 0; i < RIPPLE_POOL; i++) {
      const m = rippleRefs.current[i], r = sim.ripples[i];
      if (!m) continue;
      m.visible = !!r;
      if (r) {
        m.position.set(r.dx * g.r * 0.8, g.waterY + 0.015, r.dz * g.r * 0.8);
        m.scale.setScalar(Math.max(0.05, r.r));
        m.material.opacity = Math.max(0, r.a);
      }
    }
  });

  return (
    <group position={[g.x, 0, g.z]}>
      {/* generous invisible hit volume so dipping is easy to aim */}
      <mesh
        position={[0, g.h / 2, 0]}
        ref={(m) => { targets.glass = m; if (m) m.userData.zone = 'glass'; }}
        visible={false}
      >
        <cylinderGeometry args={[g.r + 0.45, g.r + 0.45, g.h + 0.7, 16]} />
        <meshBasicMaterial />
      </mesh>
      {/* water body */}
      <mesh position={[0, (g.waterY - 0.12) / 2 + 0.12, 0]} renderOrder={1}>
        <cylinderGeometry args={[g.r * 0.9, g.r * 0.82, g.waterY - 0.12, 24]} />
        <meshStandardMaterial ref={waterMat} transparent opacity={0.2} roughness={0.25} depthWrite={false} />
      </mesh>
      {/* waterline surface */}
      <mesh position={[0, g.waterY, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={2}>
        <circleGeometry args={[g.r * 0.9, 24]} />
        <meshBasicMaterial ref={surfMat} transparent opacity={0.3} depthWrite={false} />
      </mesh>
      {/* rinse wisps sinking through the water */}
      {Array.from({ length: WISP_POOL }, (_, i) => (
        <mesh key={'w' + i} visible={false} renderOrder={2}
          ref={(m) => { wispRefs.current[i] = m; }}>
          <sphereGeometry args={[0.12, 8, 8]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}
      {/* dip ripples on the waterline */}
      {Array.from({ length: RIPPLE_POOL }, (_, i) => (
        <mesh key={'r' + i} visible={false} renderOrder={3}
          rotation={[-Math.PI / 2, 0, 0]} position={[0, g.waterY + 0.015, 0]}
          ref={(m) => { rippleRefs.current[i] = m; }}>
          <ringGeometry args={[0.85, 1, 24]} />
          <meshBasicMaterial color="#dcebf5" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {/* glass wall + base, drawn last over the water */}
      <mesh position={[0, g.h / 2, 0]} renderOrder={4}>
        <cylinderGeometry args={[g.r, g.r * 0.88, g.h, 28, 1, true]} />
        <meshPhysicalMaterial
          color="#dfeef4" transparent opacity={0.14} roughness={0.08} metalness={0}
          side={THREE.DoubleSide} depthWrite={false}
        />
      </mesh>
      <mesh position={[0, 0.05, 0]}>
        <cylinderGeometry args={[g.r * 0.88, g.r * 0.88, 0.1, 28]} />
        <meshPhysicalMaterial color="#dfeef4" transparent opacity={0.3} roughness={0.1} depthWrite={false} />
      </mesh>
      {/* rim highlight */}
      <mesh position={[0, g.h, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5}>
        <torusGeometry args={[g.r, 0.035, 8, 36]} />
        <meshBasicMaterial color="#e1ebf0" transparent opacity={0.5} />
      </mesh>
    </group>
  );
}

function Cake({ sim, targets, pig, x }) {
  const c = L.cakeRow;
  const slabMat = useRef();
  const baseColor = useMemo(() => hexRgb(sim.COLORS[pig]), [sim, pig]);
  useFrame(() => {
    if (!slabMat.current) return;
    const wear = sim.cakes[pig].wear;
    const f = 1 - 0.3 * wear; // a worked cake dulls and darkens
    setRGB255(slabMat.current.color, [baseColor[0] * f, baseColor[1] * f, baseColor[2] * f]);
    const wet = sim.brush.down && sim.brush.zone === 'cake' && sim.hoverPig === pig;
    slabMat.current.roughness = wet ? 0.15 : 0.55; // wet sheen while the brush works it
  });
  const tag = (m) => { if (m) { m.userData.zone = 'cake'; m.userData.pig = pig; } };
  return (
    <group position={[x, 0, c.z]}>
      {/* pan */}
      <mesh position={[0, c.hPan / 2, 0]} castShadow receiveShadow
        ref={(m) => { targets['cake_' + pig] = m; tag(m); }}>
        <boxGeometry args={[c.w, c.hPan, c.d]} />
        <meshStandardMaterial color="#2a2e35" roughness={0.6} metalness={0.3} />
      </mesh>
      {/* pigment slab, sunk a little into the pan */}
      <mesh position={[0, c.hPan - 0.08, 0]} castShadow ref={tag}>
        <boxGeometry args={[c.w - 2 * c.inset, 0.3, c.d - 2 * c.inset]} />
        <meshStandardMaterial ref={slabMat} roughness={0.55} />
      </mesh>
    </group>
  );
}

function BrushTip({ sim, hover }) {
  const group = useRef();
  const cone = useRef();
  const coneMat = useRef();
  const drop = useRef();
  const target = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    if (!hover.visible) { g.visible = false; return; }
    g.visible = true;
    const lift = hover.down ? 0 : 0.7; // hovers above until pressed
    target.copy(hover.point);
    target.y += lift;
    g.position.lerp(target, 0.55);
    // the tip shortens and pales as the reservoir dries out
    const water = sim.brush.water;
    const len = 1.7 * (0.6 + 0.4 * water);
    if (cone.current) {
      cone.current.scale.set(1, len / 1.7, 1);
      cone.current.position.y = len / 2;
    }
    if (coneMat.current) {
      const tipC = sim.mixColor(sim.brush.pigs);
      const loadT = clamp(sim.totalPigs() * 1.6, 0, 1);
      setRGB255(coneMat.current.color, [
        lerp(203, tipC[0], loadT), lerp(191, tipC[1], loadT), lerp(174, tipC[2], loadT),
      ]);
      coneMat.current.opacity = lerp(0.55, 1, water);
    }
    if (drop.current) drop.current.visible = water > 0.7; // glossy droplet at the tip
  });

  return (
    <group ref={group} rotation={[-0.12, 0, 0.3]} visible={false}>
      {/* bristles — apex down, touching the group origin */}
      <mesh ref={cone} rotation={[Math.PI, 0, 0]} position={[0, 0.85, 0]} castShadow>
        <coneGeometry args={[0.3, 1.7, 14]} />
        <meshStandardMaterial ref={coneMat} transparent roughness={0.4} />
      </mesh>
      <mesh ref={drop} position={[0.05, 0.22, 0.12]}>
        <sphereGeometry args={[0.09, 8, 8]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.45} />
      </mesh>
      {/* ferrule — the whole visible handle; "just the tip" of the brush */}
      <mesh position={[0, 2.25, 0]} castShadow>
        <cylinderGeometry args={[0.24, 0.31, 1.2, 14]} />
        <meshStandardMaterial color="#c9ced6" roughness={0.25} metalness={0.85} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// PointerRig — raycasts the pointer into bench zones and drives the sim,
// porting the original 2D bench's pointer flow onto 3D hits.
function PointerRig({ sim, targets, hover }) {
  const { gl, camera } = useThree();
  const ray = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);
  const flow = useRef({ prevPaper: null, prevCake: null }).current;

  useEffect(() => {
    const el = gl.domElement;

    function classify(e) {
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const list = Object.values(targets).filter(Boolean);
      const hits = ray.intersectObjects(list, false);
      if (!hits.length) return { zone: 'air' };
      const h = hits[0], zone = h.object.userData.zone || 'bench';
      const out = { zone, point: h.point };
      if (zone === 'paper' && h.uv) { out.nx = h.uv.x; out.ny = 1 - h.uv.y; }
      if (zone === 'cake') out.pig = h.object.userData.pig;
      if (zone === 'glass') {
        const g = L.glass;
        out.depth = clamp((g.waterY - h.point.y) / (g.waterY - 0.2), 0, 1);
        out.dx = clamp((h.point.x - g.x) / g.r, -1, 1);
      }
      return out;
    }

    function leaveZone(zone) {
      if (zone === 'paper') { sim.wc.penUp(); flow.prevPaper = null; }
      if (zone === 'cake') flow.prevCake = null;
      if (zone === 'glass') sim.endDip();
    }

    function updateHover(e, c) {
      hover.visible = true;
      if (c.point) hover.point.copy(c.point);
      hover.zone = c.zone;
      hover.nx = c.nx; hover.ny = c.ny;
      hover.depth = c.depth || 0; hover.dx = c.dx || 0;
      sim.hoverPig = c.pig || null;
      sim.brush.press = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 0.7;
    }

    function onDown(e) {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const c = classify(e);
      updateHover(e, c);
      hover.down = true; sim.brush.down = true;
      sim.brush.zone = c.zone;
      if (c.zone === 'paper') {
        sim.wc.penUp();
        flow.prevPaper = { nx: c.nx, ny: c.ny };
        sim.dabAt(c.nx, c.ny, true);
      } else if (c.zone === 'cake') {
        flow.prevCake = c.point.clone();
      }
    }

    function onMove(e) {
      const c = classify(e);
      updateHover(e, c);
      if (!hover.down) { sim.brush.zone = c.zone; return; }
      if (c.zone !== sim.brush.zone) {
        leaveZone(sim.brush.zone);
        sim.brush.zone = c.zone;
        if (c.zone === 'paper') { flow.prevPaper = { nx: c.nx, ny: c.ny }; sim.dabAt(c.nx, c.ny, true); return; }
        if (c.zone === 'cake') { flow.prevCake = c.point.clone(); return; }
      }
      if (c.zone === 'paper' && flow.prevPaper) {
        const dist = Math.hypot(c.nx - flow.prevPaper.nx, c.ny - flow.prevPaper.ny);
        sim.depleteOnPaper(dist);
        sim.dabAt(c.nx, c.ny, false);
        flow.prevPaper = { nx: c.nx, ny: c.ny };
      } else if (c.zone === 'cake' && flow.prevCake && c.pig) {
        sim.swirlCake(c.pig, c.point.distanceTo(flow.prevCake));
        flow.prevCake = c.point.clone();
      }
    }

    function onUp() {
      if (!hover.down) return;
      hover.down = false; sim.brush.down = false;
      leaveZone(sim.brush.zone);
      sim.wc.penUp();
    }
    function onLeave() { if (!hover.down) hover.visible = false; }

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [gl, camera, sim, targets, hover, ray, ndc, flow]);

  // dip + rinse accrue while the pointer holds still, so they live in the tick
  useFrame((_, dtRaw) => {
    const dt = Math.min(0.05, dtRaw);
    const now = performance.now();
    if (hover.down && sim.brush.zone === 'glass' && hover.depth > 0) {
      sim.dipTick(hover.depth, hover.dx, dt, now);
    } else {
      sim.endDip();
    }
    sim.age(dt, now);
  });
  return null;
}

// ---------------------------------------------------------------------------
export function BenchScene({ sim }) {
  const targets = useMemo(() => ({}), []);
  const hover = useMemo(() => ({
    zone: 'air', down: false, visible: false,
    point: new THREE.Vector3(), nx: 0, ny: 0, depth: 0, dx: 0,
  }), []);

  return (
    <Canvas
      flat
      shadows
      dpr={[1, 2]}
      camera={{ position: [0, 15, 18], fov: 42 }}
      gl={{ antialias: true, alpha: false }}
    >
      <color attach="background" args={['#0e1013']} />
      <FitCamera />
      <ambientLight intensity={0.85} />
      <directionalLight
        castShadow position={[7, 13, 6]} intensity={1.6}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-17} shadow-camera-right={17}
        shadow-camera-top={14} shadow-camera-bottom={-14}
      />
      <pointLight position={[-9, 6, 9]} intensity={60} color="#ffe8d0" />
      <Table />
      <mesh // bare tabletop is also a zone, so the brush stays visible over it
        position={[0, 0.011, 0]} rotation={[-Math.PI / 2, 0, 0]}
        ref={(m) => { targets.bench = m; if (m) m.userData.zone = 'bench'; }}
        visible={false}
      >
        <planeGeometry args={[L.table.w, L.table.d]} />
        <meshBasicMaterial />
      </mesh>
      <Paper sim={sim} targets={targets} />
      <Glass sim={sim} targets={targets} />
      {L.cakes.map((c) => <Cake key={c.pig} sim={sim} targets={targets} pig={c.pig} x={c.x} />)}
      <BrushTip sim={sim} hover={hover} />
      <PointerRig sim={sim} targets={targets} hover={hover} />
    </Canvas>
  );
}
