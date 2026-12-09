// decor.jsx — the rococo salon around the bench, built from procedural
// textures (canvas-drawn wood, parquet, damask) and parametric geometry
// (lathe-turned legs and candlesticks, gilded boiserie, an oval mirror).
// Everything here is scenery: no physics, no pointer zones. The container
// only reaches npm/github, so there are no downloaded assets — the set is
// generated at load time and costs the bundle nothing.
import * as THREE from 'three';
import { useMemo } from 'react';

// deterministic little PRNG so the set looks the same on every load
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function canvasTex(w, h, draw, repeat = [1, 1]) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ---- textures -------------------------------------------------------------
export function makeWoodTexture() {
  return canvasTex(512, 512, (ctx, w, h) => {
    const rnd = lcg(7);
    ctx.fillStyle = '#5c4430';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 90; i++) {
      const y0 = rnd() * h, amp = 2 + rnd() * 6, wl = 90 + rnd() * 160;
      const tone = 0.75 + rnd() * 0.5;
      ctx.strokeStyle = `rgba(${46 * tone | 0}, ${31 * tone | 0}, ${19 * tone | 0}, ${0.18 + rnd() * 0.22})`;
      ctx.lineWidth = 0.6 + rnd() * 1.8;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = y0 + Math.sin((x / wl) * Math.PI * 2 + rnd() * 0.4) * amp;
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    for (let i = 0; i < 5; i++) { // knots
      const x = rnd() * w, y = rnd() * h;
      for (let r = 7; r > 0; r -= 2) {
        ctx.strokeStyle = `rgba(40, 26, 15, ${0.25 - r * 0.02})`;
        ctx.beginPath();
        ctx.ellipse(x, y, r * 2.2, r, 0.3, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  });
}

export function makeParquetTexture() {
  return canvasTex(512, 512, (ctx, w, h) => {
    const rnd = lcg(21);
    ctx.fillStyle = '#4a3523';
    ctx.fillRect(0, 0, w, h);
    const s = 64; // herringbone cell
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(Math.PI / 4);
    for (let gx = -12; gx < 12; gx++) {
      for (let gy = -12; gy < 12; gy++) {
        const horiz = (gx + gy) % 2 === 0;
        const t = 0.8 + rnd() * 0.45;
        ctx.fillStyle = `rgb(${86 * t | 0}, ${62 * t | 0}, ${40 * t | 0})`;
        const x = gx * s, y = gy * s;
        if (horiz) ctx.fillRect(x + 1.5, y + 1.5, s * 2 - 3, s - 3);
        else ctx.fillRect(x + 1.5, y + 1.5, s - 3, s * 2 - 3);
      }
    }
    ctx.restore();
  }, [14, 14]);
}

export function makeDamaskTexture() {
  return canvasTex(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#e9ded0';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(187, 165, 136, 0.55)';
    ctx.fillStyle = 'rgba(199, 178, 150, 0.35)';
    ctx.lineWidth = 2;
    const motif = (cx, cy) => {
      ctx.beginPath();
      for (let k = 0; k < 4; k++) { // quatrefoil
        const a = (k / 4) * Math.PI * 2;
        ctx.ellipse(cx + Math.cos(a) * 13, cy + Math.sin(a) * 13, 11, 6, a, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.stroke();
    };
    for (let gy = 0; gy < 4; gy++) {
      for (let gx = 0; gx < 4; gx++) {
        motif(gx * 64 + (gy % 2 ? 32 : 0) + 16, gy * 64 + 16);
      }
    }
  }, [10, 5]);
}

// ---- materials ------------------------------------------------------------
export const GOLD = { color: '#c9a24b', metalness: 1, roughness: 0.32 };
const CREAM = '#e7dccb';
const PANEL = '#efe5d6';

// ---- parametric pieces ----------------------------------------------------
// a lathe profile for turned legs / candlesticks: [radius, y] pairs
function lathe(points, segments = 20) {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments);
}

export function useCandlestickGeo() {
  return useMemo(() => lathe([
    [0.62, 0], [0.62, 0.1], [0.3, 0.22], [0.2, 0.5], [0.34, 0.72], [0.16, 0.9],
    [0.16, 1.5], [0.3, 1.66], [0.14, 1.8], [0.14, 2.1], [0.4, 2.24], [0.4, 2.4],
    [0.28, 2.42], [0.3, 2.3],
  ]), []);
}

function TableLeg({ position }) {
  const geo = useMemo(() => lathe([
    [0.55, 0], [0.55, 0.5], [0.3, 0.8], [0.42, 1.6], [0.26, 2.4], [0.38, 3.2],
    [0.24, 4.4], [0.34, 5.6], [0.5, 6.4], [0.5, 7.2],
  ]), []);
  return (
    <mesh geometry={geo} position={position}>
      <meshStandardMaterial color="#4e3826" roughness={0.7} />
    </mesh>
  );
}

export function TableLegs({ tableW, tableD, tableH }) {
  const x = tableW / 2 - 1.3, z = tableD / 2 - 1.3, y = -tableH - 7.2 + 0.86;
  return (
    <group>
      <TableLeg position={[-x, y, -z]} />
      <TableLeg position={[x, y, -z]} />
      <TableLeg position={[-x, y, z]} />
      <TableLeg position={[x, y, z]} />
    </group>
  );
}

// a gilded rectangular moulding made of four slim boxes
function Moulding({ w, h, t = 0.22, d = 0.1 }) {
  return (
    <group>
      <mesh position={[0, h / 2, 0]}><boxGeometry args={[w + t, t, d]} /><meshStandardMaterial {...GOLD} /></mesh>
      <mesh position={[0, -h / 2, 0]}><boxGeometry args={[w + t, t, d]} /><meshStandardMaterial {...GOLD} /></mesh>
      <mesh position={[-w / 2, 0, 0]}><boxGeometry args={[t, h + t, d]} /><meshStandardMaterial {...GOLD} /></mesh>
      <mesh position={[w / 2, 0, 0]}><boxGeometry args={[t, h + t, d]} /><meshStandardMaterial {...GOLD} /></mesh>
    </group>
  );
}

// one wall of boiserie: cream base, damask infill panels, gold mouldings
function PanelWall({ width, height, panels, damask }) {
  const panelW = (width - 4) / panels - 2;
  return (
    <group>
      <mesh><planeGeometry args={[width, height]} /><meshStandardMaterial color={CREAM} roughness={0.9} /></mesh>
      {/* wainscot */}
      <mesh position={[0, -height / 2 + 2.6, 0.04]}>
        <boxGeometry args={[width, 5.2, 0.08]} />
        <meshStandardMaterial color={PANEL} roughness={0.85} />
      </mesh>
      <mesh position={[0, -height / 2 + 5.35, 0.1]}>
        <boxGeometry args={[width, 0.3, 0.12]} />
        <meshStandardMaterial {...GOLD} />
      </mesh>
      {/* cornice */}
      <mesh position={[0, height / 2 - 0.5, 0.1]}>
        <boxGeometry args={[width, 1, 0.16]} />
        <meshStandardMaterial color={PANEL} roughness={0.8} />
      </mesh>
      <mesh position={[0, height / 2 - 1.15, 0.1]}>
        <boxGeometry args={[width, 0.26, 0.14]} />
        <meshStandardMaterial {...GOLD} />
      </mesh>
      {/* upper damask panels in gold frames */}
      {Array.from({ length: panels }, (_, i) => {
        const x = -width / 2 + 2 + panelW / 2 + i * (panelW + 2) + 1;
        const py = 2.2, ph = height - 11;
        return (
          <group key={i} position={[x, py, 0.06]}>
            <mesh>
              <planeGeometry args={[panelW, ph]} />
              <meshStandardMaterial map={damask} roughness={0.92} />
            </mesh>
            <Moulding w={panelW} h={ph} />
          </group>
        );
      })}
    </group>
  );
}

// the gilded oval mirror over the bench
function OvalMirror({ position }) {
  return (
    <group position={position}>
      <mesh scale={[1, 1.45, 1]}>
        <torusGeometry args={[3.1, 0.34, 12, 44]} />
        <meshStandardMaterial {...GOLD} roughness={0.28} />
      </mesh>
      <mesh scale={[1, 1.45, 1]} position={[0, 0, -0.1]}>
        <circleGeometry args={[3.05, 40]} />
        <meshStandardMaterial color="#9fb3bd" metalness={1} roughness={0.06} />
      </mesh>
      {/* crest flourish */}
      <mesh position={[0, 4.9, 0]} rotation={[0, 0, Math.PI / 2]} scale={[0.5, 1, 0.5]}>
        <torusKnotGeometry args={[0.55, 0.14, 48, 8, 2, 3]} />
        <meshStandardMaterial {...GOLD} roughness={0.3} />
      </mesh>
    </group>
  );
}

// the window the evening sun comes through, plus a faked light shaft
function SunWindow({ position }) {
  return (
    <group position={position} rotation={[0, Math.PI / 2, 0]}>
      <Moulding w={7} h={11} t={0.5} d={0.4} />
      {/* glowing pane — bloom picks this up */}
      <mesh>
        <planeGeometry args={[7, 11]} />
        <meshStandardMaterial color="#ffd9a1" emissive="#ffc37a" emissiveIntensity={2.4} toneMapped={false} />
      </mesh>
      {/* muntins */}
      <mesh position={[0, 0, 0.1]}><boxGeometry args={[0.18, 11, 0.1]} /><meshStandardMaterial {...GOLD} /></mesh>
      <mesh position={[0, 0, 0.1]}><boxGeometry args={[7, 0.18, 0.1]} /><meshStandardMaterial {...GOLD} /></mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
export function RococoStudio() {
  const damask = useMemo(() => makeDamaskTexture(), []);
  return (
    <group>
      {/* back wall */}
      <group position={[0, 2, -13.5]}>
        <PanelWall width={64} height={26} panels={5} damask={damask} />
      </group>
      {/* side walls (the camera azimuth clamp keeps us inside the room) */}
      <group position={[-23, 2, 0]} rotation={[0, Math.PI / 2, 0]}>
        <PanelWall width={56} height={26} panels={4} damask={damask} />
      </group>
      <group position={[23, 2, 0]} rotation={[0, -Math.PI / 2, 0]}>
        <PanelWall width={56} height={26} panels={4} damask={damask} />
      </group>
      <OvalMirror position={[0, 6.4, -13.3]} />
      <SunWindow position={[-22.8, 4.5, 2]} />
      {/* golden-hour rig: low warm sun through the window, honeyed fill */}
      <directionalLight
        castShadow position={[-18, 7.5, 5]} intensity={2.4} color="#ffbe78"
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-20} shadow-camera-right={20}
        shadow-camera-top={16} shadow-camera-bottom={-16}
      />
      <hemisphereLight args={['#ffd9a8', '#3a2c1e', 0.5]} />
      {/* warm pool over the bench so the painting stays the hero */}
      <spotLight position={[0, 19, 5]} angle={0.55} penumbra={0.7} decay={1.35}
        intensity={190} color="#ffdfbb" />
      {/* faked shaft of evening light falling from the window toward the bench */}
      <mesh position={[-14.5, 4, 3]} rotation={[0.1, 0.35, -0.5]}>
        <planeGeometry args={[16, 9]} />
        <meshBasicMaterial color="#ffc98d" transparent opacity={0.05}
          blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}
