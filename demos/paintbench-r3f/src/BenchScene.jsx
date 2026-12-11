// BenchScene.jsx — the react-three-fiber painting bench, now with solid-body
// physics from the poimandres stack (@react-three/rapier). Everything on the
// table is a rigid body: the water glass is a hollow dynamic cup the brush can
// knock over (spilling its murk into a puddle), the paint pans slide when
// shoved, and the brush itself is a kinematic body whose bristles squash and
// splay against the paper — the splay feeds back into stroke width/strength.
// All simulation state lives in sim.js; this file draws it, runs the physics,
// and classifies pointer hits into the zones the sim understands.
import * as THREE from 'three';
import { Suspense, useMemo, useRef, useEffect } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  Physics, RigidBody,
  CuboidCollider, CylinderCollider, BallCollider, CapsuleCollider,
} from '@react-three/rapier';
import { OrbitControls } from 'three-stdlib';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import { PIGS, clamp, lerp, hexRgb } from './sim.js';
import {
  RococoStudio, TableLegs, makeWoodTexture, makeParquetTexture,
  useCandlestickGeo, GOLD,
} from './decor.jsx';
import WashesMobile from '../../mobile-paint.js';

// Coarse-pointer devices have no hover: the affordance glows that invite the
// pointer (pitcher, dip rim, drawer knob, masking kit, brush rack) idle at a
// faint pulse instead of waiting for a hover that will never come.
const COARSE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const idleGlow = (t, amp = 0.1) => (COARSE ? amp + 0.5 * amp * Math.sin(t) : 0);

// ---- bench layout, world units (roughly cm) -------------------------------
export const L = {
  table: { w: 24, d: 16, h: 0.9 },
  paper: { w: 12.6, h: 9.45, x: 2, z: -2.6, y: 0.1 },
  // a stemmed goblet: foot → stem → bowl. r is the rim radius; the water
  // sits in the bowl between bowlBase (interior floor) and waterTop.
  glass: { x: -8, z: 4.3, r: 1.45, h: 4.6, bowlBase: 2.1, waterTop: 3.7 },
  cakeRow: { z: 5.2, w: 2.5, d: 2.5, hPan: 0.6, inset: 0.26 },
  cakes: [ // three tray SLOTS — which pigment sits in each lives in sim.PIGS
    { slot: 0, x: -3.8 },
    { slot: 1, x: -0.6 },
    { slot: 2, x: 2.6 },
  ],
  // the porcelain mixing palette, right of the cake row; the rag beside it
  palette: { x: 6.3, z: 4.9, w: 3.1, d: 2.3, h: 0.3, wellR: 0.55 },
  rag: { x: 8.5, z: 6.4 },
  floorY: -9.05, // where things land after rolling off the table
};

// How much world pushes against the simulated painter: cm-sized bodies want
// gravity far stronger than 9.81 to fall at a believable clip.
const GRAVITY = [0, -220, 0];

const setRGB255 = (color, c) => color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255);

// Kinematic shoves and teleport depenetration can inject absurd energy;
// clamping speeds keeps every knock believable and every body on the stage.
function capSpeed(b, maxLin, maxAng) {
  const v = b.linvel(), sp = Math.hypot(v.x, v.y, v.z);
  if (sp > maxLin) {
    const f = maxLin / sp;
    b.setLinvel({ x: v.x * f, y: v.y * f, z: v.z * f }, true);
  }
  const w = b.angvel(), aw = Math.hypot(w.x, w.y, w.z);
  if (aw > maxAng) {
    const f = maxAng / aw;
    b.setAngvel({ x: w.x * f, y: w.y * f, z: w.z * f }, true);
  }
}

// ---------------------------------------------------------------------------
// CameraRig — the player's view. Left button stays the brush; right-drag
// orbits, wheel zooms, middle-drag pans, two fingers orbit on touch. Preset
// views tween smoothly, and a glass crash shakes the whole set for a beat.
const VIEWS = {
  painter: { pos: [0, 15, 18], tgt: [0, 0.3, -0.5] },
  top: { pos: [2, 26, 1.8], tgt: [2, 0, -1.8] },
  low: { pos: [-15, 3.8, 13.5], tgt: [-2, 1.4, 0.8] },
  drawer: { pos: [0, 13.5, 15.5], tgt: [0.5, -0.4, 5.8] }, // looking down into the cake drawer
};

function CameraRig({ phys }) {
  const { camera, gl } = useThree();
  const ctrls = useRef();
  const tween = useRef(null);

  useEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.enableDamping = true;
    c.dampingFactor = 0.12;
    c.minDistance = 7;
    c.maxDistance = 48;
    c.minPolarAngle = 0.1;
    c.maxPolarAngle = 1.45; // down to just above table level, never underneath
    c.minAzimuthAngle = -1.25; // the set has a back wall — stay in front of it
    c.maxAzimuthAngle = 1.25;
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    c.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
    camera.position.set(...VIEWS.painter.pos);
    c.target.set(...VIEWS.painter.tgt);
    c.update();
    ctrls.current = c;
    const cancelTween = () => { tween.current = null; };
    c.addEventListener('start', cancelTween);
    const noCtx = (e) => e.preventDefault();
    gl.domElement.addEventListener('contextmenu', noCtx);

    phys.setView = (name) => {
      const v = VIEWS[name];
      if (!v) return;
      tween.current = {
        p0: camera.position.clone(), t0: c.target.clone(),
        p1: new THREE.Vector3(...v.pos), t1: new THREE.Vector3(...v.tgt), k: 0,
      };
    };
    phys.getCamera = () => ({ pos: camera.position.toArray(), target: c.target.toArray() });
    // world → CSS pixels, so tests (and anything else) can aim at bench objects
    phys.project = (x, y, z) => {
      const v = new THREE.Vector3(x, y, z).project(camera);
      const r = gl.domElement.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    };
    return () => {
      c.removeEventListener('start', cancelTween);
      gl.domElement.removeEventListener('contextmenu', noCtx);
      c.dispose();
    };
  }, [camera, gl, phys]);

  useFrame((_, dtRaw) => {
    const c = ctrls.current;
    if (!c) return;
    const dt = Math.min(0.05, dtRaw);
    const tw = tween.current;
    if (tw) {
      tw.k = Math.min(1, tw.k + dt * 2.2);
      const e = 1 - Math.pow(1 - tw.k, 3);
      camera.position.lerpVectors(tw.p0, tw.p1, e);
      c.target.lerpVectors(tw.t0, tw.t1, e);
      if (tw.k >= 1) tween.current = null;
    }
    // keep the pan target on the set
    c.target.x = clamp(c.target.x, -11, 11);
    c.target.y = clamp(c.target.y, 0, 7);
    c.target.z = clamp(c.target.z, -8, 9);
    c.update();
    // crash shake: the whole set judders when the glass goes over
    const g = phys.shakeGroup && phys.shakeGroup.current;
    if (g) {
      const since = performance.now() - phys.crashAt;
      if (since < 450) {
        const a = 0.22 * Math.exp(-since / 140);
        g.position.set((Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a * 0.6, (Math.random() * 2 - 1) * a);
      } else if (g.position.lengthSq() > 0) {
        g.position.set(0, 0, 0);
      }
    }
  });
  return null;
}

// ---------------------------------------------------------------------------
// IBL from three's built-in RoomEnvironment — this is what makes the gilt
// mouldings and the mirror actually gleam instead of rendering near-black.
function Env() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = tex;
    scene.environmentIntensity = 0.35;
    return () => { scene.environment = null; tex.dispose(); pmrem.dispose(); };
  }, [gl, scene]);
  return null;
}

function Table() {
  const wood = useMemo(() => makeWoodTexture(), []);
  return (
    <RigidBody type="fixed" colliders={false} friction={0.9}>
      <CuboidCollider args={[L.table.w / 2, L.table.h / 2, L.table.d / 2]} position={[0, -L.table.h / 2, 0]} />
      <mesh position={[0, -L.table.h / 2, 0]} receiveShadow>
        <boxGeometry args={[L.table.w, L.table.h, L.table.d]} />
        <meshStandardMaterial map={wood} roughness={0.72} metalness={0.05} />
      </mesh>
      <TableLegs tableW={L.table.w} tableD={L.table.d} tableH={L.table.h} />
    </RigidBody>
  );
}

// Catches whatever gets knocked off the table edge.
function Floor() {
  const parquet = useMemo(() => makeParquetTexture(), []);
  return (
    <RigidBody type="fixed" colliders={false} friction={0.8}>
      <CuboidCollider args={[220, 0.5, 220]} position={[0, L.floorY - 0.5, 0]} />
      <mesh position={[0, L.floorY, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[440, 440]} />
        <meshStandardMaterial map={parquet} roughness={0.85} />
      </mesh>
    </RigidBody>
  );
}

// Small knockable clutter — pure physics toys that make the bench feel alive.
function Prop({ phys, targets, id, home, rot = [0, 0, 0], density = 0.4,
  friction = 0.9, restitution = 0.15, zone = 'bench', collider, children }) {
  const body = useRef();
  useEffect(() => { phys.propBodies[id] = { body, home, rot }; }, [phys, id, home, rot]);
  useFrame(() => { if (body.current) capSpeed(body.current, 25, 25); });
  const tag = (m) => { targets['prop_' + id] = m; if (m) m.userData.zone = zone; };
  return (
    <RigidBody ref={body} name={'prop_' + id} position={home} rotation={rot}
      colliders={false} friction={friction} restitution={restitution}
      linearDamping={0.6} angularDamping={0.7}>
      {collider(density)}
      {children(tag)}
    </RigidBody>
  );
}

function Props({ sim, phys, targets, hover, lite = false }) {
  // in lite mode only the FUNCTIONAL pitcher stays; the toys (and the
  // candle's point light) are environment, and the environment is off
  if (lite) {
    return <Pitcher sim={sim} phys={phys} targets={targets} hover={hover} />;
  }
  return (
    <group>
      <Prop phys={phys} targets={targets} id="pencil"
        home={[9.6, 0.15, 4.9]} rot={[0, 0.7, Math.PI / 2]} density={0.5}
        collider={(d) => <CapsuleCollider args={[1.35, 0.13]} density={d} />}>
        {(tag) => (
          <group>
            <mesh ref={tag} castShadow>
              <cylinderGeometry args={[0.13, 0.13, 2.7, 10]} />
              <meshStandardMaterial color="#d8a33c" roughness={0.6} />
            </mesh>
            <mesh position={[0, -1.55, 0]} castShadow>
              <coneGeometry args={[0.13, 0.4, 10]} />
              <meshStandardMaterial color="#e8d9c2" roughness={0.8} />
            </mesh>
          </group>
        )}
      </Prop>
      <Prop phys={phys} targets={targets} id="sponge"
        home={[8.7, 0.36, -3.6]} rot={[0, -0.3, 0]} density={0.25} friction={1.1}
        collider={(d) => <CuboidCollider args={[0.8, 0.35, 0.55]} density={d} />}>
        {(tag) => (
          <mesh ref={tag} castShadow receiveShadow>
            <boxGeometry args={[1.6, 0.7, 1.1]} />
            <meshStandardMaterial color="#6f9aab" roughness={0.95} />
          </mesh>
        )}
      </Prop>
      <Prop phys={phys} targets={targets} id="crumple"
        home={[-10.6, 0.56, -4.2]} density={0.12} restitution={0.5}
        collider={(d) => <BallCollider args={[0.55]} density={d} />}>
        {(tag) => (
          <mesh ref={tag} castShadow>
            <icosahedronGeometry args={[0.55, 0]} />
            <meshStandardMaterial color="#cfc8ba" roughness={0.9} flatShading />
          </mesh>
        )}
      </Prop>
      <Candlestick phys={phys} targets={targets} />
      <Pitcher sim={sim} phys={phys} targets={targets} hover={hover} />
    </group>
  );
}

// A porcelain-and-gold water pitcher: tap it to pour fresh water (rights and
// refills the goblet). It brightens under the pointer, glows an invitation
// while the goblet lies spilled, and on a tap it flies to the goblet, tips,
// pours a visible stream while the bowl refills, and returns home.
const POUR = { fly: 0.5, pour: 0.75, back: 0.55 }; // phase lengths, seconds

function Pitcher({ sim, phys, targets, hover }) {
  const geo = useMemo(() => new THREE.LatheGeometry([
    [0.05, 0], [0.62, 0], [0.68, 0.1], [0.5, 0.3], [0.72, 0.8], [1.02, 1.5],
    [0.98, 2.1], [0.62, 2.6], [0.5, 2.9], [0.6, 3.15], [0.68, 3.3],
  ].map(([r, y]) => new THREE.Vector2(r, y)), 24), []);
  const ind = useRef();
  const porcMat = useRef();
  const stream = useRef();
  const pour = useRef({ t0: 0, poured: false, from: new THREE.Vector3() }).current;
  const HOME = useMemo(() => new THREE.Vector3(11, 0.02, -0.5), []);
  const qHome = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.7, 0)), []);
  const qPour = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 1.25)), []);
  const PERCH = useMemo(() => new THREE.Vector3(L.glass.x + 2.3, L.glass.h + 2.6, L.glass.z), []);
  const vA = useMemo(() => new THREE.Vector3(), []);
  const qA = useMemo(() => new THREE.Quaternion(), []);

  useEffect(() => {
    phys._pour = pour; // debug/test visibility
    phys.startPour = () => {
      if (pour.t0 > 0) return false; // already pouring
      const b = phys.propBodies.pitcher?.body.current;
      if (!b) return false;
      phys.rightGlass(); // the goblet stands to receive (also yields the brush)
      // the flying pitcher is a stage prop, not a battering ram: ghost its
      // colliders for the flight (its tipped cylinder was clipping the goblet)
      for (let i = 0; i < b.numColliders(); i++) b.collider(i).setCollisionGroups(0);
      const t = b.translation();
      pour.from.set(t.x, t.y, t.z);
      pour.t0 = performance.now(); // wall clock — fps-independent duration
      pour.poured = false;
      return true;
    };
  }, [phys, pour]);

  useFrame((_, dtRaw) => {
    const dt = Math.min(0.05, dtRaw);
    // indicator ring: spill invitation, or a soft hover acknowledgement
    const hovered = hover.visible && hover.zone === 'pitcher' && pour.t0 === 0;
    if (ind.current) {
      const m = ind.current;
      const want = sim.glass.spilled || hovered;
      m.visible = want;
      if (want) {
        m.material.opacity = sim.glass.spilled
          ? 0.55 + 0.3 * Math.sin(performance.now() / 160)
          : 0.35 + 0.12 * Math.sin(performance.now() / 220);
      }
      phys.indPitcher = sim.glass.spilled && m.visible ? m.material.opacity : 0; // smoke readout
    }
    if (porcMat.current) {
      porcMat.current.emissiveIntensity = hovered
        ? 0.22 + 0.08 * Math.sin(performance.now() / 220)
        : idleGlow(performance.now() / 320, 0.07);
    }
    // the pour: a scripted kinematic flight — out, tip and stream, and home
    const b = phys.propBodies.pitcher?.body.current;
    if (pour.t0 > 0 && b) {
      const tSec = (performance.now() - pour.t0) / 1000;
      const { fly, pour: pr, back } = POUR;
      let pos, rot, streamOn = false;
      if (tSec < fly) {
        const k = 1 - Math.pow(1 - tSec / fly, 3);
        pos = vA.lerpVectors(pour.from, PERCH, k);
        pos.y += Math.sin(k * Math.PI) * 1.6; // a little arc
        rot = qA.copy(qHome).slerp(qPour, k * 0.5);
      } else if (tSec < fly + pr) {
        const k = (tSec - fly) / pr;
        pos = vA.copy(PERCH);
        rot = qA.copy(qHome).slerp(qPour, 0.5 + 0.5 * Math.min(1, k * 3));
        streamOn = k > 0.15 && k < 0.92;
        if (!pour.poured && k > 0.3) { pour.poured = true; sim.freshWater(); }
      } else if (tSec < fly + pr + back) {
        const k = 1 - Math.pow(1 - (tSec - fly - pr) / back, 3);
        pos = vA.lerpVectors(PERCH, HOME, k);
        pos.y += Math.sin(k * Math.PI) * 1.6;
        rot = qA.copy(qPour).slerp(qHome, Math.min(1, k * 1.6));
      } else {
        pour.t0 = 0;
        pos = vA.copy(HOME);
        rot = qA.copy(qHome);
        for (let i = 0; i < b.numColliders(); i++) b.collider(i).setCollisionGroups(0xffffffff);
      }
      b.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      b.setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (stream.current) {
        stream.current.visible = streamOn;
        if (streamOn) {
          const topY = PERCH.y + 0.4, botY = L.glass.waterTop - 0.3;
          stream.current.position.set(L.glass.x + 0.35, (topY + botY) / 2, L.glass.z);
          stream.current.scale.set(1, topY - botY, 1);
        }
      }
    } else if (stream.current) {
      stream.current.visible = false;
    }
  });

  return (
    <group>
      {/* the falling water, drawn in world space while the pour runs */}
      <mesh ref={stream} visible={false} renderOrder={6}>
        <cylinderGeometry args={[0.09, 0.14, 1, 10]} />
        <meshBasicMaterial color="#bfe4ff" transparent opacity={0.65} depthWrite={false} />
      </mesh>
      <Prop phys={phys} targets={targets} id="pitcher" zone="pitcher"
        home={[11, 0.02, -0.5]} rot={[0, -0.7, 0]} density={2.5} friction={0.8}
        collider={(d) => <CylinderCollider args={[1.65, 0.95]} position={[0, 1.65, 0]} density={d} />}>
        {(tag) => (
          <group>
            <mesh ref={tag} geometry={geo} castShadow>
              <meshStandardMaterial ref={porcMat} color="#f3eee4" roughness={0.22} metalness={0.02}
                emissive="#7fb7e8" emissiveIntensity={0} />
            </mesh>
          {/* gold lip, foot band and handle */}
          <mesh position={[0, 3.3, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.68, 0.045, 8, 28]} />
            <meshStandardMaterial {...GOLD} roughness={0.3} />
          </mesh>
          <mesh position={[0, 0.12, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.66, 0.045, 8, 28]} />
            <meshStandardMaterial {...GOLD} roughness={0.3} />
          </mesh>
          <mesh position={[1.02, 2.2, 0]} rotation={[0, 0, -0.2]}>
            <torusGeometry args={[0.62, 0.075, 8, 24, Math.PI * 1.1]} />
            <meshStandardMaterial {...GOLD} roughness={0.3} />
          </mesh>
          {/* spout */}
          <mesh position={[-0.62, 3.1, 0]} rotation={[0, 0, 0.85]} castShadow>
            <coneGeometry args={[0.3, 0.75, 10]} />
            <meshStandardMaterial color="#f3eee4" roughness={0.22} />
          </mesh>
          {/* indicator ring: spill invitation / hover acknowledgement */}
          <mesh ref={ind} position={[0, 3.45, 0]} rotation={[-Math.PI / 2, 0, 0]}
            visible={false} renderOrder={6}>
            <torusGeometry args={[0.82, 0.07, 8, 32]} />
            <meshBasicMaterial color="#2f9bff" transparent opacity={0} depthWrite={false} />
          </mesh>
          </group>
        )}
      </Prop>
    </group>
  );
}

// A turned brass candlestick — heavy, wobbles when clipped, candle and all.
function Candlestick({ phys, targets }) {
  const geo = useCandlestickGeo();
  return (
    <Prop phys={phys} targets={targets} id="candle"
      home={[-11, 0.02, -6.4]} density={3} friction={0.7}
      collider={(d) => <CylinderCollider args={[1.2, 0.5]} position={[0, 1.2, 0]} density={d} />}>
      {(tag) => (
        <group>
          <mesh ref={tag} geometry={geo} castShadow>
            <meshStandardMaterial {...GOLD} roughness={0.35} />
          </mesh>
          <mesh position={[0, 2.85, 0]} castShadow>
            <cylinderGeometry args={[0.13, 0.15, 0.9, 10]} />
            <meshStandardMaterial color="#efe3cc" roughness={0.6} />
          </mesh>
          {/* flame: emissive so the bloom catches it */}
          <mesh position={[0, 3.45, 0]} scale={[1, 1.7, 1]}>
            <sphereGeometry args={[0.09, 8, 8]} />
            <meshStandardMaterial color="#ffdf9e" emissive="#ffac3f" emissiveIntensity={3.2} toneMapped={false} />
          </mesh>
          <pointLight position={[0, 3.6, 0]} intensity={4} distance={9} color="#ffb860" />
        </group>
      )}
    </Prop>
  );
}

// The sheet rides a drawing board on a table easel: the board pivots around
// its front edge, from flat on the table up to a steep set. The body is
// kinematic so the colliders follow the tilt, and the HUD slider drives the
// angle through phys.setEasel — main.jsx couples the same angle into the
// engine's gravity, so paint really runs down the tilted sheet.
//
// BALL MODE (phys.setBallMode): the board lifts onto a ball joint at its
// center — grab the frame that appears around the sheet and tip the board
// any direction in 3D. Orientation lives as a LEAN VECTOR (lx, lz): the
// board normal leans φ=|lean| radians toward (lx, lz) in the table plane,
// and the quaternion is the minimal rotation from up to that normal (for a
// pure +z lean this IS the old front-edge pitch rotation, so the slider
// pose is reproduced exactly at mix 0). phys.boardTilt() reports the
// sheet's downhill in SIM coordinates — the bubble level made gravity.
const BALL_MAX = 33 * Math.PI / 180; // frame corners stay clear of the table
const BALL_H = 5.5;                  // pedestal height: half-diagonal · sin(33°) + margin
function Paper({ sim, targets, phys }) {
  const body = useRef();
  const angle = useRef({ cur: 0, goal: 0 });
  const lean = useRef({ x: 0, z: 0, gx: 0, gz: 0 }); // cur + goal lean, radians
  const ball = useRef({ on: false, mix: 0 });
  const tiltOut = useRef({ x: 0, y: 1, mag: 0 }).current;
  const furn = useRef();     // table-easel furniture (tray + rails)
  const ped = useRef();      // the ball pedestal, growing from the table
  const bubble = useRef();   // the spirit level's bubble
  const level = useRef();    // the whole spirit level
  const frameMat = useMemo(() => new THREE.MeshStandardMaterial({
    color: '#6b4a2f', roughness: 0.6, transparent: true, opacity: 0,
  }), []);
  const eQuat = useMemo(() => new THREE.Quaternion(), []);
  const nTmp = useMemo(() => new THREE.Vector3(), []);
  const exTmp = useMemo(() => new THREE.Vector3(), []);
  const ezTmp = useMemo(() => new THREE.Vector3(), []);
  const dTmp = useMemo(() => new THREE.Vector3(), []);
  const posTmp = useMemo(() => new THREE.Vector3(), []);
  const posBall = useMemo(() => new THREE.Vector3(), []);
  const UPV2 = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const pivotZ = L.paper.z + L.paper.h / 2; // the sheet's front (low) edge
  const zOff = -L.paper.h / 2;
  const posEasel = useMemo(() => new THREE.Vector3(L.paper.x, 0.05, pivotZ), [pivotZ]);
  const pivotW = useMemo(() => new THREE.Vector3(L.paper.x, BALL_H, pivotZ + zOff), [pivotZ, zOff]);
  const tex = useMemo(() => {
    const t = new THREE.CanvasTexture(sim.wc.canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, [sim]);
  useEffect(() => () => tex.dispose(), [tex]);
  useEffect(() => () => frameMat.dispose(), [frameMat]);
  useEffect(() => {
    phys.setEasel = (deg) => { angle.current.goal = clamp(deg, 0, 75) * Math.PI / 180; };
    phys.easelDeg = () => angle.current.cur * 180 / Math.PI;
    phys.setBallMode = (on) => {
      const bl = ball.current;
      bl.on = !!on;
      if (on) { // enter carrying the slider's pitch, capped to the joint's range
        lean.current.gx = 0;
        lean.current.gz = Math.min(angle.current.goal, BALL_MAX);
      }
    };
    phys.ballMode = () => ball.current.on;
    phys.setEaselLean = (lx, lz) => { // radians; clamped to the joint's cone
      const m = Math.hypot(lx, lz);
      const c = m > BALL_MAX ? BALL_MAX / m : 1;
      lean.current.gx = lx * c;
      lean.current.gz = lz * c;
    };
    phys.easelLean = () => ({ x: lean.current.gx, z: lean.current.gz });
    phys.boardPivot = pivotW;
    phys.boardTilt = () => tiltOut;
    phys.framePoint = (which) => { // world center of a grab slat (smoke aims here)
      const m = targets['frame' + (which || 'S')];
      if (!m) return null;
      const v = new THREE.Vector3();
      m.getWorldPosition(v);
      return { x: v.x, y: v.y, z: v.z };
    };
  }, [phys, pivotW, tiltOut]);
  useFrame((_, dtRaw) => {
    tex.needsUpdate = true;
    const k = Math.min(1, dtRaw * 4);
    const a = angle.current;
    a.cur += (a.goal - a.cur) * k; // ease toward the set angle
    const bl = ball.current;
    bl.mix += ((bl.on ? 1 : 0) - bl.mix) * Math.min(1, dtRaw * 3);
    // off the ball, the lean eases home to the slider's pure pitch
    const le = lean.current;
    const tx = bl.on ? le.gx : 0;
    const tz = bl.on ? le.gz : a.cur;
    le.x += (tx - le.x) * k;
    le.z += (tz - le.z) * k;
    // orientation: board up leans φ toward (le.x, le.z)
    const phi = Math.hypot(le.x, le.z);
    if (phi > 1e-6) nTmp.set(Math.sin(phi) * le.x / phi, Math.cos(phi), Math.sin(phi) * le.z / phi);
    else nTmp.set(0, 1, 0);
    eQuat.setFromUnitVectors(UPV2, nTmp);
    const b = body.current;
    if (b) {
      // position: blend the front-edge table pose with the center ball pose
      posBall.set(0, 0, zOff).applyQuaternion(eQuat).multiplyScalar(-1).add(pivotW);
      const mix = bl.mix * bl.mix * (3 - 2 * bl.mix); // smoothstep
      posTmp.lerpVectors(posEasel, posBall, mix);
      b.setNextKinematicTranslation(posTmp);
      b.setNextKinematicRotation(eQuat);
    }
    // the sheet's downhill, in sim coordinates (sim +x = board +x,
    // sim +y = board +z): project world gravity onto the board plane
    dTmp.set(nTmp.y * nTmp.x, -(nTmp.x * nTmp.x + nTmp.z * nTmp.z), nTmp.y * nTmp.z);
    const mag = Math.hypot(nTmp.x, nTmp.z); // = sin(tilt from flat)
    if (mag > 1e-6) {
      dTmp.normalize();
      exTmp.set(1, 0, 0).applyQuaternion(eQuat);
      ezTmp.set(0, 0, 1).applyQuaternion(eQuat);
      tiltOut.x = dTmp.dot(exTmp);
      tiltOut.y = dTmp.dot(ezTmp);
    } else { tiltOut.x = 0; tiltOut.y = 1; }
    tiltOut.mag = mag;
    // dressing: furniture swaps for the frame + pedestal as the ball engages
    if (furn.current) furn.current.visible = bl.mix < 0.6;
    frameMat.opacity = bl.mix;
    if (ped.current) {
      ped.current.visible = bl.mix > 0.02;
      ped.current.scale.y = Math.max(0.02, bl.mix);
    }
    // the spirit level: the bubble drifts to the high side
    if (level.current) level.current.visible = bl.mix > 0.4;
    if (bubble.current) {
      const kb = 0.5 / BALL_MAX;
      bubble.current.position.x = -le.x * kb;
      bubble.current.position.z = -le.z * kb;
    }
  });
  return (
    <>
    {/* the ball joint's pedestal — a turned post and brass ball, growing from
        the table while the board lifts; it stays vertical, so it lives
        outside the tilting body */}
    <group ref={ped} position={[L.paper.x, 0, pivotZ + zOff]} visible={false}>
      <mesh position={[0, (BALL_H - 0.5) / 2, 0]} castShadow>
        <cylinderGeometry args={[0.22, 0.3, BALL_H - 0.5, 12]} />
        <meshStandardMaterial color="#4e3826" roughness={0.7} />
      </mesh>
      <mesh position={[0, BALL_H - 0.28, 0]} castShadow>
        <sphereGeometry args={[0.42, 16, 12]} />
        <meshStandardMaterial color="#b08d57" metalness={0.8} roughness={0.35} />
      </mesh>
    </group>
    <RigidBody ref={body} type="kinematicPosition" colliders={false}
      position={[L.paper.x, 0.05, pivotZ]} friction={0.95}>
      <CuboidCollider args={[L.paper.w / 2 + 0.07, L.paper.y / 2, L.paper.h / 2 + 0.07]}
        position={[0, L.paper.y / 2, zOff]} />
      {/* sheet body gives the paper a visible edge/thickness */}
      <mesh position={[0, L.paper.y / 2, zOff]} castShadow receiveShadow>
        <boxGeometry args={[L.paper.w + 0.14, L.paper.y, L.paper.h + 0.14]} />
        <meshStandardMaterial color="#e8ddd2" roughness={0.95} />
      </mesh>
      {/* live engine canvas; unlit so the sim's colors arrive untouched */}
      <mesh
        position={[0, L.paper.y + 0.006, zOff]}
        rotation={[-Math.PI / 2, 0, 0]}
        ref={(m) => { targets.paper = m; if (m) m.userData.zone = 'paper'; }}
      >
        <planeGeometry args={[L.paper.w, L.paper.h]} />
        <meshBasicMaterial map={tex} toneMapped={false} />
      </mesh>
      {/* the board's easel furniture — tray at the pivot, rails up the sides;
          hides while the ball joint holds the board */}
      <group ref={furn}>
        <mesh position={[0, 0.16, 0.42]} castShadow>
          <boxGeometry args={[L.paper.w + 1.6, 0.26, 0.6]} />
          <meshStandardMaterial color="#4e3826" roughness={0.7} />
        </mesh>
        <mesh position={[-(L.paper.w / 2 + 0.45), 0.02, zOff]} castShadow>
          <boxGeometry args={[0.34, 0.16, L.paper.h + 1]} />
          <meshStandardMaterial color="#4e3826" roughness={0.7} />
        </mesh>
        <mesh position={[L.paper.w / 2 + 0.45, 0.02, zOff]} castShadow>
          <boxGeometry args={[0.34, 0.16, L.paper.h + 1]} />
          <meshStandardMaterial color="#4e3826" roughness={0.7} />
        </mesh>
      </group>
      {/* ball-mode frame: four slats around the sheet — grab one and tip the
          board. The visible slats fade with the mode; the raycast grab
          volumes are invisible fat boxes (classify skips them off-ball). */}
      <mesh position={[0, L.paper.y + 0.05, zOff - (L.paper.h / 2 + 0.55)]} material={frameMat} castShadow>
        <boxGeometry args={[L.paper.w + 2.1, 0.3, 0.6]} />
      </mesh>
      <mesh position={[0, L.paper.y + 0.05, zOff + (L.paper.h / 2 + 0.55)]} material={frameMat} castShadow>
        <boxGeometry args={[L.paper.w + 2.1, 0.3, 0.6]} />
      </mesh>
      <mesh position={[-(L.paper.w / 2 + 0.55), L.paper.y + 0.05, zOff]} material={frameMat} castShadow>
        <boxGeometry args={[0.6, 0.3, L.paper.h + 1]} />
      </mesh>
      <mesh position={[L.paper.w / 2 + 0.55, L.paper.y + 0.05, zOff]} material={frameMat} castShadow>
        <boxGeometry args={[0.6, 0.3, L.paper.h + 1]} />
      </mesh>
      <mesh visible={false} position={[0, L.paper.y + 0.1, zOff - (L.paper.h / 2 + 0.75)]}
        ref={(m) => { targets.frameN = m; if (m) m.userData.zone = 'frame'; }}>
        <boxGeometry args={[L.paper.w + 2.6, 0.9, 1.3]} />
      </mesh>
      <mesh visible={false} position={[0, L.paper.y + 0.1, zOff + (L.paper.h / 2 + 0.75)]}
        ref={(m) => { targets.frameS = m; if (m) m.userData.zone = 'frame'; }}>
        <boxGeometry args={[L.paper.w + 2.6, 0.9, 1.3]} />
      </mesh>
      <mesh visible={false} position={[-(L.paper.w / 2 + 0.75), L.paper.y + 0.1, zOff]}
        ref={(m) => { targets.frameW = m; if (m) m.userData.zone = 'frame'; }}>
        <boxGeometry args={[1.3, 0.9, L.paper.h + 1.2]} />
      </mesh>
      <mesh visible={false} position={[L.paper.w / 2 + 0.75, L.paper.y + 0.1, zOff]}
        ref={(m) => { targets.frameE = m; if (m) m.userData.zone = 'frame'; }}>
        <boxGeometry args={[1.3, 0.9, L.paper.h + 1.2]} />
      </mesh>
      {/* the spirit level, set into the front frame slat: brass ring, white
          face, and a bubble that drifts to the high side of the board */}
      <group ref={level} visible={false}
        position={[L.paper.w / 2 - 0.9, L.paper.y + 0.22, zOff + (L.paper.h / 2 + 0.55)]}>
        <mesh material={frameMat}>
          <cylinderGeometry args={[0.72, 0.72, 0.12, 24]} />
        </mesh>
        <mesh position={[0, 0.065, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.58, 24]} />
          <meshStandardMaterial color="#f2efe4" roughness={0.4} transparent opacity={0.92} />
        </mesh>
        <mesh ref={bubble} position={[0, 0.1, 0]}>
          <sphereGeometry args={[0.13, 12, 10]} />
          <meshStandardMaterial color="#7fb7d6" roughness={0.2} />
        </mesh>
      </group>
    </RigidBody>
    </>
  );
}

const WISP_POOL = 16, RIPPLE_POOL = 8;
const GLASS_WALL_N = 10, GLASS_WALL_T = 0.09;

function Glass({ sim, targets, phys, hover }) {
  const g = L.glass;
  const body = useRef();
  const waterMat = useRef();
  const surfMat = useRef();
  const waterGroup = useRef();
  const wispRefs = useRef([]);
  const rippleRefs = useRef([]);
  const rimInd = useRef();
  const waterInd = useRef();

  // The goblet is hollow where it matters: a ring of thin wall cuboids around
  // the BOWL (so the brush can dip through the opening but shoves the goblet
  // if it hits the wall), plus bowl floor, stem and a heavy foot underneath.
  const bowlMidY = (g.bowlBase + g.h) / 2;
  const bowlHalfH = (g.h - g.bowlBase) / 2;
  const walls = useMemo(() => {
    const out = [], rr = g.r - GLASS_WALL_T;
    for (let i = 0; i < GLASS_WALL_N; i++) {
      const a = (i / GLASS_WALL_N) * Math.PI * 2;
      out.push({ pos: [Math.cos(a) * rr, (g.bowlBase + g.h) / 2, Math.sin(a) * rr], rot: [0, -a, 0] });
    }
    return out;
  }, [g]);
  const chordHalf = g.r * Math.tan(Math.PI / GLASS_WALL_N);
  // the goblet's outer profile, foot to rim
  const gobletGeo = useMemo(() => new THREE.LatheGeometry([
    [0.02, 0.0], [1.05, 0.0], [1.08, 0.1], [0.5, 0.2], [0.24, 0.42], [0.21, 1.75],
    [0.33, 1.95], [0.8, 2.12], [1.15, 2.45], [1.34, 2.95], [1.42, 3.6], [1.45, 4.6],
  ].map(([r, y]) => new THREE.Vector2(r, y)), 28), []);
  const waterDepth = g.waterTop - g.bowlBase;

  useEffect(() => {
    phys.glassBody = body;
    phys.rightGlass = () => {
      const b = body.current;
      if (!b) return;
      phys.yieldUntil = performance.now() + 800; // brush stays clear of the teleport
      phys.disarmBrush(); // synchronously — a frame-late disarm still launches the glass
      b.setTranslation({ x: g.x, y: 0.02, z: g.z }, true);
      b.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    };
  }, [phys, g]);

  useFrame(() => {
    const b = body.current;
    if (b) {
      // tight caps: a heavy goblet tips and rolls in place, it never flies
      capSpeed(b, 10, 11);
      // a fast pressed sweep that just clinked the glass keeps pushing high on
      // the wall for a beat — the solver alone only bulldozes it sideways.
      // The push scales with hand speed: a slow graze wobbles, a sweep topples.
      if (!sim.glass.spilled && phys.sweepArmed && performance.now() < phys.shoveUntil) {
        const d = phys.brushVel, hs = Math.hypot(d.x, d.z);
        if (hs > 5) {
          const k = 18 * clamp(hs / 25, 0.35, 1);
          const t0 = b.translation();
          b.applyImpulseAtPoint(
            { x: (d.x / hs) * k, y: 0, z: (d.z / hs) * k },
            { x: t0.x, y: t0.y + 3.4, z: t0.z }, true);
        }
      }
      const q = b.rotation();
      phys._quat.set(q.x, q.y, q.z, q.w);
      phys._up.set(0, 1, 0).applyQuaternion(phys._quat);
      phys.glassUpY = phys._up.y;
      const t = b.translation();
      phys.glassX = t.x; phys.glassZ = t.z; phys.glassY = t.y;
      // past the tipping point with water still in it → spill
      if (phys._up.y < 0.5 && !sim.glass.spilled) {
        const mk = sim.murkColor(); // snapshot the murk before the sim empties it
        phys.crashAt = performance.now(); // the camera rig shakes the set
        phys.spill.active = true;
        phys.spill.settled = false;
        phys.spill.t = 0;
        phys.spill.color = mk.c;
        phys.spill.alpha = Math.max(0.35, mk.alpha);
        sim.spillGlass();
      }
    }
    const spilled = sim.glass.spilled;
    if (waterGroup.current) waterGroup.current.visible = !spilled;
    // dip indicators: the rim breathes when the goblet is dippable under the
    // pointer, and rim + waterline glow steadily while a dip is in progress
    const tNow = performance.now() / 1000;
    const canDip = (COARSE || (hover.visible && hover.zone === 'glass')) && !spilled && phys.glassUpY > 0.85;
    const dipNow = sim.dip.active || (hover.down && hover.dipIntent && hover.zone === 'glass' && !spilled);
    if (rimInd.current) {
      const m = rimInd.current;
      m.visible = canDip || dipNow;
      m.material.opacity = dipNow
        ? 0.75 + 0.25 * Math.sin(tNow * 8)
        : canDip ? 0.35 + 0.18 * Math.sin(tNow * 4.5) : 0;
      m.scale.setScalar(dipNow ? 1 : 1 + 0.04 * Math.sin(tNow * 4.5));
      phys.indRim = m.visible ? m.material.opacity : 0; // smoke-test readout
    }
    if (waterInd.current) {
      waterInd.current.visible = dipNow && !spilled;
      if (waterInd.current.visible) {
        waterInd.current.material.opacity = 0.3 + 0.15 * Math.sin(tNow * 8 + 1);
      }
    }
    if (spilled) return;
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
        m.position.set(w.dx * g.r * 0.7, g.bowlBase + 0.25 + w.y01 * (waterDepth - 0.4), w.dz * g.r * 0.7);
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
        m.position.set(r.dx * g.r * 0.7, g.waterTop + 0.015, r.dz * g.r * 0.7);
        m.scale.setScalar(Math.max(0.05, r.r));
        m.material.opacity = Math.max(0, r.a);
      }
    }
  });

  return (
    <RigidBody
      ref={body} name="glass" position={[g.x, 0, g.z]} colliders={false}
      friction={0.3} restitution={0.08} linearDamping={0.8} angularDamping={0.25}
      onCollisionEnter={(e) => {
        if (phys.hitLog) {
          phys.hitLog.push({
            t: +performance.now().toFixed(0),
            other: e.other.rigidBodyObject?.name || 'unnamed',
            col: e.other.collider?.shape?.type,
          });
        }
        if (e.other.rigidBodyObject?.name !== 'brush') return;
        const now = performance.now();
        if (phys.sweepArmed) phys.shoveUntil = now + 300;
        if (now - phys.clinkAt < 900) return;
        phys.clinkAt = now;
        if (!sim.glass.spilled && phys.glassUpY > 0.85) sim.status('// clink — careful with the glass');
      }}
    >
      {/* heavy foot, slim stem, bowl floor, hollow bowl-wall ring — the foot
          carries most of the mass so grazes rock the goblet and it recovers */}
      <CylinderCollider args={[0.06, 1.05]} position={[0, 0.06, 0]} density={10} />
      <CylinderCollider args={[0.85, 0.22]} position={[0, 1.05, 0]} density={2} />
      <CylinderCollider args={[0.09, 0.75]} position={[0, g.bowlBase - 0.1, 0]} density={2} />
      {walls.map((w, i) => (
        <CuboidCollider key={i} args={[GLASS_WALL_T, bowlHalfH, chordHalf]}
          position={w.pos} rotation={w.rot} density={1.5} />
      ))}
      {/* generous invisible hit volume so dipping is easy to aim */}
      <mesh
        position={[0, g.h / 2, 0]}
        ref={(m) => { targets.glass = m; if (m) m.userData.zone = 'glass'; }}
        visible={false}
      >
        <cylinderGeometry args={[g.r + 0.45, g.r + 0.45, g.h + 0.7, 16]} />
        <meshBasicMaterial />
      </mesh>
      {/* everything watery hides the moment the glass goes over */}
      <group ref={waterGroup}>
        {/* water body filling the bowl */}
        <mesh position={[0, (g.bowlBase + 0.05 + g.waterTop) / 2, 0]} renderOrder={1}>
          <cylinderGeometry args={[1.22, 0.8, waterDepth - 0.1, 24]} />
          <meshStandardMaterial ref={waterMat} transparent opacity={0.2} roughness={0.25} depthWrite={false} />
        </mesh>
        {/* waterline surface */}
        <mesh position={[0, g.waterTop, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={2}>
          <circleGeometry args={[1.22, 24]} />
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
            rotation={[-Math.PI / 2, 0, 0]} position={[0, g.waterTop + 0.015, 0]}
            ref={(m) => { rippleRefs.current[i] = m; }}>
            <ringGeometry args={[0.85, 1, 24]} />
            <meshBasicMaterial color="#dcebf5" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        ))}
      </group>
      {/* the goblet itself — one lathe, foot to rim, drawn over the water */}
      <mesh geometry={gobletGeo} renderOrder={4} castShadow>
        <meshPhysicalMaterial
          color="#dfeef4" transparent opacity={0.18} roughness={0.08} metalness={0}
          side={THREE.DoubleSide} depthWrite={false}
        />
      </mesh>
      {/* rim highlight */}
      <mesh position={[0, g.h, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5}>
        <torusGeometry args={[g.r, 0.035, 8, 36]} />
        <meshBasicMaterial color="#e1ebf0" transparent opacity={0.5} />
      </mesh>
      {/* dip-mode indicators */}
      <mesh ref={rimInd} position={[0, g.h + 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}
        visible={false} renderOrder={6}>
        <torusGeometry args={[g.r + 0.18, 0.09, 8, 40]} />
        <meshBasicMaterial color="#2f9bff" transparent opacity={0} depthWrite={false} />
      </mesh>
      <mesh ref={waterInd} position={[0, g.waterTop + 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}
        visible={false} renderOrder={6}>
        <ringGeometry args={[0.55, 1.1, 32]} />
        <meshBasicMaterial color="#5fb8ff" transparent opacity={0}
          depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
    </RigidBody>
  );
}

// The spilled water: follows the glass until it comes to rest, then spreads.
function Puddle({ sim, phys }) {
  const mesh = useRef();
  const mat = useRef();
  useFrame((_, dtRaw) => {
    const dt = Math.min(0.05, dtRaw);
    const s = phys.spill;
    const m = mesh.current;
    if (!m) return;
    if (!s.active || !sim.glass.spilled) { m.visible = false; s.active = sim.glass.spilled && s.active; return; }
    const b = phys.glassBody?.current;
    if (b && !s.settled) {
      const t = b.translation(), v = b.linvel();
      s.x = clamp(t.x, -44, 44);
      s.z = clamp(t.z, -44, 44);
      s.y = t.y > -0.5 ? 0.016 : L.floorY + 0.012; // table top, or the floor below
      if (Math.hypot(v.x, v.y, v.z) < 1.5) s.settled = true;
    }
    if (s.settled) s.t = Math.min(2.2, s.t + dt);
    const k = 1 - Math.pow(1 - s.t / 2.2, 2); // ease-out spread
    m.visible = s.t > 0.01;
    m.position.set(s.x, s.y, s.z);
    m.scale.set(0.6 + 3.1 * k, 0.45 + 2.3 * k, 1);
    if (mat.current) {
      setRGB255(mat.current.color, s.color);
      mat.current.opacity = 0.18 + 0.5 * s.alpha;
    }
  });
  return (
    <mesh ref={mesh} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={1}>
      <circleGeometry args={[1, 28]} />
      <meshBasicMaterial ref={mat} transparent depthWrite={false} />
    </mesh>
  );
}

// The slab is an INCH of pigment, not a painted film: sim keeps a depth field
// per cake (sim.cakeDepth), and the slab mesh's top vertices sink with it, so
// a worked cake shows a genuine dug-out well down to the pan.
const SLAB_H = 0.3;
const WELL_SEG = 12; // top-face segments; sim.CAKE_GRID (13) samples fit exactly
function sampleCakeDepth(info, u, v) {
  const g = info.n - 1, d = info.grid;
  const x = Math.min(Math.max(u, 0), 1) * g, y = Math.min(Math.max(v, 0), 1) * g;
  const x0 = Math.min(g - 1, x | 0), y0 = Math.min(g - 1, y | 0);
  const fx = x - x0, fy = y - y0, r0 = y0 * info.n + x0;
  const a = d[r0] * (1 - fx) + d[r0 + 1] * fx;
  const b = d[r0 + info.n] * (1 - fx) + d[r0 + info.n + 1] * fx;
  return a * (1 - fy) + b * fy;
}
function digWell(geo, info, W, D, fullDepth) {
  const pos = geo.attributes.position;
  const top = geo.userData.topIdx;
  for (let k = 0; k < top.length; k++) {
    const i = top[k];
    const u = pos.getX(i) / W + 0.5, v = pos.getZ(i) / D + 0.5;
    // the rim stays adhered to the pan wall; the interior sinks with the field
    const rim = Math.max(0, Math.min(1, Math.min(u, 1 - u, v, 1 - v) / 0.07));
    const gone = 1 - sampleCakeDepth(info, u, v) / fullDepth;
    pos.setY(i, SLAB_H / 2 - gone * SLAB_H * 0.88 * rim);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

function Cake({ sim, targets, phys, slot, x }) {
  const c = L.cakeRow;
  const body = useRef();
  const slabMat = useRef();
  const taggedMeshes = useRef([]);
  const colorCache = useRef({ slug: null, rgb: [200, 200, 200] });
  const texCache = useRef({ canvas: null, tex: null });
  const wellKey = useRef('');
  const slabGeo = useMemo(() => {
    const g = new THREE.BoxGeometry(c.w - 2 * c.inset, SLAB_H, c.d - 2 * c.inset, WELL_SEG, 1, WELL_SEG);
    const pos = g.attributes.position, top = [];
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) > SLAB_H / 2 - 1e-4) top.push(i);
    g.userData.topIdx = top;
    return g;
  }, [c]);
  useEffect(() => () => slabGeo.dispose(), [slabGeo]);
  useEffect(() => { phys.cakeBodies[slot] = body; }, [phys, slot]);
  useEffect(() => () => { if (texCache.current.tex) texCache.current.tex.dispose(); }, []);

  useFrame(() => {
    if (body.current) capSpeed(body.current, 30, 25);
    // which pigment sits in this slot can change (the cake drawer swaps it)
    const pig = sim.PIGS[slot];
    const cc = colorCache.current;
    if (cc.slug !== pig) {
      cc.slug = pig;
      cc.rgb = hexRgb(sim.COLORS[pig]);
      for (const m of taggedMeshes.current) if (m) m.userData.pig = pig;
    }
    if (!slabMat.current) return;
    // the slab IS a mini wash: texture its live canvas (the instance — and
    // its canvas — is replaced when the drawer swaps this slot)
    const canvas = sim.cakeWashCanvas(slot);
    const tc = texCache.current;
    if (canvas !== tc.canvas) {
      if (tc.tex) tc.tex.dispose();
      tc.canvas = canvas;
      tc.tex = canvas ? new THREE.CanvasTexture(canvas) : null;
      if (tc.tex) tc.tex.colorSpace = THREE.SRGBColorSpace;
      slabMat.current.map = tc.tex;
      slabMat.current.needsUpdate = true;
    }
    if (tc.tex) tc.tex.needsUpdate = true;
    const cake = sim.cakes[pig] || { wear: 0, damp: 0, stain: {} };
    // dig the well: re-displace the slab top whenever the depth field changed
    const dinfo = sim.cakeDepth && sim.cakeDepth(pig);
    if (dinfo) {
      const key = pig + ':' + dinfo.rev;
      if (key !== wellKey.current) {
        wellKey.current = key;
        digWell(slabGeo, dinfo, c.w - 2 * c.inset, c.d - 2 * c.inset, sim.T.CAKE_DEPTH);
      }
    }
    const working = sim.brush.down && sim.brush.zone === 'cake' && sim.hoverPig === pig;
    // damp gloss; the darkening and the stains live in the mini wash itself
    const damp = Math.max(cake.damp, working ? 0.9 : 0);
    if (tc.tex) {
      slabMat.current.color.setRGB(1, 1, 1);
    } else {
      // fallback: no mini wash (older engine) — the flat tinted slab
      const st = sim.cakeStainInfo(pig);
      let r = cc.rgb[0], g2 = cc.rgb[1], b2 = cc.rgb[2];
      if (st.rgb) {
        const t = Math.min(0.65, st.tot * 1.4);
        r = r * (1 - t) + st.rgb[0] * t;
        g2 = g2 * (1 - t) + st.rgb[1] * t;
        b2 = b2 * (1 - t) + st.rgb[2] * t;
      }
      const f = (1 - 0.3 * cake.wear) * (1 - sim.dampFactor() * damp);
      setRGB255(slabMat.current.color, [r * f, g2 * f, b2 * f]);
    }
    slabMat.current.roughness = 0.55 - 0.45 * damp;
  });
  const tag = (m) => {
    if (m) {
      m.userData.zone = 'cake';
      m.userData.pig = sim.PIGS[slot];
      taggedMeshes.current.push(m);
    }
  };
  return (
    <RigidBody
      ref={body} name={'cake_' + slot} position={[x, 0, c.z]} colliders={false}
      friction={1.1} restitution={0.05} linearDamping={1.1} angularDamping={1.1}
    >
      <CuboidCollider args={[c.w / 2, c.hPan / 2, c.d / 2]} position={[0, c.hPan / 2, 0]} density={2} />
      {/* pan */}
      <mesh position={[0, c.hPan / 2, 0]} castShadow receiveShadow
        ref={(m) => { targets['cake_' + slot] = m; tag(m); }}>
        <boxGeometry args={[c.w, c.hPan, c.d]} />
        <meshStandardMaterial color="#2a2e35" roughness={0.6} metalness={0.3} />
      </mesh>
      {/* pigment slab — a chunky INCH of pigment seated ON the pan (were it
          sunk inside, the pan's solid top face would occlude the dug well).
          Its top sinks where the brush has worked it (digWell displaces the
          vertices), and it is a raycast target of its own so the pointer and
          brush tip follow the well's floor, not the pan's face. */}
      <mesh position={[0, c.hPan + SLAB_H / 2 - 0.02, 0]} castShadow geometry={slabGeo}
        ref={(m) => { targets['cakeslab_' + slot] = m; tag(m); }}>
        <meshStandardMaterial ref={slabMat} roughness={0.55} />
      </mesh>
    </RigidBody>
  );
}

// ---------------------------------------------------------------------------
// The porcelain mixing palette: four wells on a knockable porcelain slab.
// A loaded brush swirled in a well sheds pigment and water into a POOL; pool
// and bristles trade until they hold the same mix (sim.swirlWell), so a few
// circles blend rose and blue into one violet the brush carries off. Pools
// dry to a glaze (sim.age) a wet brush re-wets; the linen rag beside the
// slab wipes the whole palette clean on a tap.
const WELL_POS = [[-0.72, -0.52], [0.72, -0.52], [-0.72, 0.52], [0.72, 0.52]];

function MixingPalette({ sim, targets, phys, hover }) {
  const P = L.palette;
  const body = useRef();
  const ragBody = useRef();
  const poolMats = useRef([]);
  const poolMeshes = useRef([]);
  const rimMats = useRef([]);
  const ragMat = useRef();

  useEffect(() => {
    // resetBench stands both back where they started, like any other prop
    phys.propBodies.palette = { body, home: [P.x, 0.02, P.z], rot: [0, 0, 0] };
    phys.propBodies.rag = { body: ragBody, home: [L.rag.x, 0.02, L.rag.z], rot: [0, 0.4, 0] };
    phys.wellWorldPos = (i) => { // where a well sits NOW — smoke tests aim here
      const m = targets['well_' + i];
      if (!m) return null;
      const v = new THREE.Vector3();
      m.getWorldPosition(v);
      return [v.x, v.y, v.z];
    };
  }, [phys, targets, P]);

  useFrame(() => {
    if (body.current) capSpeed(body.current, 25, 25);
    if (ragBody.current) capSpeed(ragBody.current, 25, 25);
    const tNow = performance.now();
    for (let i = 0; i < WELL_POS.length; i++) {
      const mat = poolMats.current[i], mesh = poolMeshes.current[i];
      if (!mat || !mesh) continue;
      const info = sim.wellInfo(i); // KM-true pool color, cached in the sim
      const vol = Math.min(1, info.tot + info.water);
      mesh.visible = vol > 0.02;
      if (mesh.visible) {
        mesh.scale.setScalar(0.45 + 0.55 * vol); // fuller pools reach the rim
        if (info.rgb) {
          // the KM render is already "pigment over porcelain": show it near
          // opaque, or the pool pales twice
          setRGB255(mat.color, info.rgb);
          mat.opacity = clamp(0.35 + info.tot * 2.2, 0.35, 0.95);
        } else { // pure water: a glassy sheen on the porcelain
          mat.color.setRGB(0.78, 0.85, 0.9);
          mat.opacity = 0.16 + 0.2 * info.water;
        }
        mat.roughness = lerp(0.65, 0.05, clamp(info.water * 3, 0, 1)); // dries matte
      }
      const rm = rimMats.current[i];
      if (rm) {
        rm.emissiveIntensity = (hover.visible && hover.zone === 'well' && hover.well === i)
          ? 0.22 + 0.1 * Math.sin(tNow / 200)
          : idleGlow(tNow / 320, 0.05);
      }
    }
    if (ragMat.current) {
      ragMat.current.emissiveIntensity = (hover.visible && hover.zone === 'rag')
        ? 0.3 + 0.1 * Math.sin(tNow / 200)
        : idleGlow(tNow / 320, 0.06);
    }
  });

  return (
    <group>
      <RigidBody ref={body} name="palette" position={[P.x, 0.02, P.z]} colliders={false}
        friction={1.0} restitution={0.08} linearDamping={1.1} angularDamping={1.1}>
        <CuboidCollider args={[P.w / 2, P.h / 2, P.d / 2]} position={[0, P.h / 2, 0]} density={1.6} />
        {/* the porcelain slab */}
        <mesh position={[0, P.h / 2, 0]} castShadow receiveShadow
          ref={(m) => { targets.paletteSlab = m; if (m) m.userData.zone = 'bench'; }}>
          <boxGeometry args={[P.w, P.h, P.d]} />
          <meshStandardMaterial color="#f4f0e6" roughness={0.3} />
        </mesh>
        {WELL_POS.map(([wx, wz], i) => (
          <group key={i} position={[wx, P.h, wz]}>
            {/* raised porcelain rim; glows under the pointer */}
            <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]} castShadow>
              <torusGeometry args={[P.wellR, 0.05, 10, 28]} />
              <meshStandardMaterial color="#efe9db" roughness={0.35}
                emissive="#7fb7e8" emissiveIntensity={0}
                ref={(m) => { rimMats.current[i] = m; }} />
            </mesh>
            {/* the well's floor, a shade deeper than the slab */}
            <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <circleGeometry args={[P.wellR, 24]} />
              <meshStandardMaterial color="#e9e3d4" roughness={0.5} />
            </mesh>
            {/* the pool: colored by the sim's Kubelka-Munk mix */}
            <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}
              visible={false} renderOrder={2}
              ref={(m) => { poolMeshes.current[i] = m; }}>
              <circleGeometry args={[P.wellR * 0.88, 24]} />
              <meshStandardMaterial transparent opacity={0} depthWrite={false}
                ref={(m) => { poolMats.current[i] = m; }} />
            </mesh>
            {/* generous, LOW pick volume (the brush presses to its top face) */}
            <mesh visible={false} position={[0, 0.05, 0]}
              ref={(m) => { targets['well_' + i] = m; if (m) { m.userData.zone = 'well'; m.userData.well = i; } }}>
              <cylinderGeometry args={[P.wellR + 0.12, P.wellR + 0.12, 0.1, 12]} />
              <meshBasicMaterial />
            </mesh>
          </group>
        ))}
      </RigidBody>
      {/* the folded linen rag: tap it to wipe every pool off the porcelain */}
      <RigidBody ref={ragBody} name="rag" position={[L.rag.x, 0.02, L.rag.z]}
        rotation={[0, 0.4, 0]} colliders={false}
        friction={1.2} restitution={0.1} linearDamping={1.0} angularDamping={1.0}>
        <CuboidCollider args={[0.5, 0.1, 0.36]} position={[0, 0.1, 0]} density={0.3} />
        <mesh position={[0, 0.1, 0]} castShadow receiveShadow
          ref={(m) => { targets.rag = m; if (m) m.userData.zone = 'rag'; }}>
          <boxGeometry args={[1.0, 0.2, 0.72]} />
          <meshStandardMaterial color="#efe8d8" roughness={0.95}
            emissive="#7fb7e8" emissiveIntensity={0} ref={ragMat} />
        </mesh>
        <mesh position={[0.1, 0.24, -0.07]} rotation={[0, -0.3, 0]} castShadow>
          <boxGeometry args={[0.62, 0.1, 0.46]} />
          <meshStandardMaterial color="#e7dfcc" roughness={0.95} />
        </mesh>
      </RigidBody>
    </group>
  );
}

// Brush collider arming uses collision groups, not setEnabled: on this rapier
// build a collider disabled mid-contact kept colliding (observed: the glass
// "stuck" to the exiting brush), while group changes always take effect.
const GROUPS_ON = 0xffffffff; // member of all groups, filters all
const GROUPS_OFF = 0x00000000; // member of none — interacts with nothing

// ---------------------------------------------------------------------------
// The cake drawer, in the furniture: a real drawer under the tabletop that
// slides out (🎨 pill or its knob), holding the stock trio and the twelve
// Curtis library cakes. Tap a tray cake to pick the slot, tap a drawer cake
// and the two slabs fly past each other — the newcomer lands in the pan as
// palette([a,b,c]) swaps the channel. Three cakes in the tray, always.
const CDRAW = { x: 0, y: -0.4, w: 8.8, h: 0.6, d: 3.6, zClosed: 6.2, slide: 3.1 };

function CakeDrawer3D({ sim, targets, phys, hover }) {
  const group = useRef();
  const knobMat = useRef();
  const ring = useRef();
  const minis = useRef([]);
  const fxNew = useRef();
  const fxOld = useRef();
  const slide = useRef(0);
  const state = useRef({ open: false, sel: 0, fx: null }).current;
  const cells = useMemo(() => sim.DRAWER_CAKES.map((dc, i) => ({
    ...dc,
    lx: -3.3 + (i % 5) * 1.62,
    lz: -1.08 + Math.floor(i / 5) * 1.02,
  })), [sim]);

  useEffect(() => {
    phys.cakeDrawer = {
      toggle() {
        state.open = !state.open;
        // the camera leans in over the open drawer, and steps back after
        phys.setView(state.open ? 'drawer' : 'painter');
        sim.status(state.open ? '// the cake drawer slides out' : '// the cake drawer slides shut');
      },
      isOpen() { return state.open; },
      slot() { return state.sel; },
      selectSlot(i) {
        if (i >= 0 && i < 3) { state.sel = i; sim.status('// tray slot ' + (i + 1) + " ('" + sim.PIGS[i] + "') selected for the next swap"); }
      },
      cakeWorldPos(slug) {
        const cell = cells.find((c) => c.slug === slug);
        if (!cell || !group.current) return null;
        // the top face of the slab as it sits in the tray — a ray through
        // this point actually intersects the mesh
        return [CDRAW.x + cell.lx, CDRAW.y + 0.13, group.current.position.z + cell.lz];
      },
      swapTo(slug) {
        if (state.fx) return false;
        if (sim.PIGS.includes(slug)) { sim.status('// ' + slug + ' is already in the tray — three cakes, no doubles'); return false; }
        const from = phys.cakeDrawer.cakeWorldPos(slug);
        const pan = phys.cakeBodies[state.sel]?.current;
        if (!from || !pan) return false;
        const t = pan.translation();
        state.fx = {
          t0: performance.now(), slug, slot: state.sel,
          from, to: [t.x, t.y + 0.75, t.z],
          cNew: hexRgb(sim.COLORS[slug]), cOld: hexRgb(sim.COLORS[sim.PIGS[state.sel]]),
        };
        return true;
      },
    };
  }, [phys, sim, cells, state]);

  useFrame((_, dtRaw) => {
    const dt = Math.min(0.05, dtRaw);
    const g = group.current;
    if (!g) return;
    slide.current += ((state.open ? 1 : 0) - slide.current) * Math.min(1, dt * 6);
    g.position.z = CDRAW.zClosed + slide.current * CDRAW.slide;
    const tNow = performance.now();
    // knob acknowledges the pointer
    if (knobMat.current) {
      const hovered = hover.visible && hover.zone === 'drawerknob';
      knobMat.current.emissiveIntensity = hovered
        ? 0.3 + 0.1 * Math.sin(tNow / 200)
        : idleGlow(tNow / 320, 0.1);
    }
    // minis: live colors; in-tray cakes sit ghosted; the flying one hides
    for (let i = 0; i < cells.length; i++) {
      const m = minis.current[i];
      if (!m) continue;
      const cell = cells[i];
      const inTray = sim.PIGS.includes(cell.slug);
      const flying = state.fx && state.fx.slug === cell.slug;
      m.visible = !flying;
      const rgb = hexRgb(sim.COLORS[cell.slug]);
      const mute = inTray ? 0.35 : 1;
      setRGB255(m.material.color, [rgb[0] * mute + 40 * (1 - mute), rgb[1] * mute + 36 * (1 - mute), rgb[2] * mute + 30 * (1 - mute)]);
      m.position.y = inTray ? -0.04 : 0.04; // claimed cakes sit sunken
    }
    // selection ring over the chosen tray pan while the drawer is open
    if (ring.current) {
      const pan = phys.cakeBodies[state.sel]?.current;
      ring.current.visible = state.open && !!pan;
      if (pan) {
        const t = pan.translation();
        ring.current.position.set(t.x, t.y + 0.75, t.z);
        ring.current.material.opacity = 0.45 + 0.2 * Math.sin(tNow / 220);
      }
    }
    // the swap flight: new cake out of the drawer, old cake back into it
    if (state.fx) {
      const fx = state.fx;
      const k = Math.min(1, (tNow - fx.t0) / 650);
      const e = k * k * (3 - 2 * k);
      const arc = Math.sin(e * Math.PI) * 2.3;
      if (fxNew.current) {
        fxNew.current.visible = true;
        fxNew.current.position.set(
          lerp(fx.from[0], fx.to[0], e), lerp(fx.from[1], fx.to[1], e) + arc, lerp(fx.from[2], fx.to[2], e));
        setRGB255(fxNew.current.material.color, fx.cNew);
      }
      if (fxOld.current) {
        fxOld.current.visible = true;
        fxOld.current.position.set(
          lerp(fx.to[0], fx.from[0], e), lerp(fx.to[1], fx.from[1], e) + arc, lerp(fx.to[2], fx.from[2], e));
        setRGB255(fxOld.current.material.color, fx.cOld);
      }
      if (k >= 1) {
        sim.swapCake(fx.slot, fx.slug); // the landing is the palette() call
        state.fx = null;
        if (fxNew.current) fxNew.current.visible = false;
        if (fxOld.current) fxOld.current.visible = false;
      }
    }
  });

  return (
    <group>
      {/* the two slabs in flight during a swap */}
      <mesh ref={fxNew} visible={false} castShadow>
        <boxGeometry args={[1.0, 0.18, 0.62]} />
        <meshStandardMaterial roughness={0.55} />
      </mesh>
      <mesh ref={fxOld} visible={false} castShadow>
        <boxGeometry args={[1.0, 0.18, 0.62]} />
        <meshStandardMaterial roughness={0.55} />
      </mesh>
      {/* selection ring over the chosen tray slot */}
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={6}>
        <torusGeometry args={[1.6, 0.07, 8, 32]} />
        <meshBasicMaterial color="#2f9bff" transparent opacity={0} depthWrite={false} />
      </mesh>
      {/* the drawer itself — an OPEN tray: floor, low walls, cakes proud */}
      <group ref={group} position={[CDRAW.x, CDRAW.y, CDRAW.zClosed]}>
        <mesh position={[0, -0.2, 0]} castShadow>
          <boxGeometry args={[CDRAW.w, 0.2, CDRAW.d]} />
          <meshStandardMaterial color="#3a2c1d" roughness={0.9} />
        </mesh>
        {/* walls */}
        <mesh position={[0, -0.05, CDRAW.d / 2 - 0.08]} castShadow>
          <boxGeometry args={[CDRAW.w, 0.5, 0.16]} />
          <meshStandardMaterial color="#54402c" roughness={0.7} />
        </mesh>
        <mesh position={[0, -0.05, -(CDRAW.d / 2 - 0.08)]}>
          <boxGeometry args={[CDRAW.w, 0.5, 0.16]} />
          <meshStandardMaterial color="#54402c" roughness={0.7} />
        </mesh>
        <mesh position={[CDRAW.w / 2 - 0.08, -0.05, 0]}>
          <boxGeometry args={[0.16, 0.5, CDRAW.d]} />
          <meshStandardMaterial color="#54402c" roughness={0.7} />
        </mesh>
        <mesh position={[-(CDRAW.w / 2 - 0.08), -0.05, 0]}>
          <boxGeometry args={[0.16, 0.5, CDRAW.d]} />
          <meshStandardMaterial color="#54402c" roughness={0.7} />
        </mesh>
        {/* knob + its generous pick volume */}
        <mesh position={[0, 0.02, CDRAW.d / 2 + 0.12]}>
          <sphereGeometry args={[0.16, 12, 10]} />
          <meshStandardMaterial {...GOLD} roughness={0.3}
            emissive="#7fb7e8" emissiveIntensity={0} ref={knobMat} />
        </mesh>
        <mesh visible={false} position={[0, 0.02, CDRAW.d / 2 + 0.1]}
          ref={(m) => { targets.drawerknob = m; if (m) m.userData.zone = 'drawerknob'; }}>
          <boxGeometry args={[2.2, 0.9, 0.7]} />
          <meshBasicMaterial />
        </mesh>
        {/* the cakes on offer, sitting proud on the tray floor */}
        {cells.map((cell, i) => (
          <mesh key={cell.slug} position={[cell.lx, 0.04, cell.lz]} castShadow
            ref={(m) => {
              minis.current[i] = m;
              targets['drawercake_' + cell.slug] = m;
              if (m) { m.userData.zone = 'drawercake'; m.userData.slug = cell.slug; m.userData.label = cell.label; }
            }}>
            <boxGeometry args={[1.0, 0.18, 0.62]} />
            <meshStandardMaterial roughness={0.55} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

// The masking kit on the desk: a jar of masking fluid and a crepe eraser.
// Tap to take one in hand (any rack brush takes the brush back).
function MaskKit({ sim, targets, hover }) {
  const jarMat = useRef();
  const erMat = useRef();
  const ringM = useRef();
  useFrame(() => {
    const tNow = performance.now();
    const tl = sim.activeTool();
    const hv = (id) => hover.visible && hover.zone === 'toolpick' && hover.toolId === id;
    if (jarMat.current) jarMat.current.emissiveIntensity = hv('mask') ? 0.35 + 0.12 * Math.sin(tNow / 200) : idleGlow(tNow / 320, 0.08);
    if (erMat.current) erMat.current.emissiveIntensity = hv('erase') ? 0.35 + 0.12 * Math.sin(tNow / 200) : idleGlow(tNow / 320, 0.08);
    if (ringM.current) {
      ringM.current.visible = tl !== 'brush';
      ringM.current.position.set(tl === 'mask' ? -4.6 : -5.9, 0.03, 7.0);
      ringM.current.material.opacity = 0.4 + 0.15 * Math.sin(tNow / 240);
    }
  });
  const pick = (id) => (m) => {
    targets['tool_' + id] = m;
    if (m) { m.userData.zone = 'toolpick'; m.userData.toolId = id; }
  };
  return (
    <group>
      {/* which tool is in hand */}
      <mesh ref={ringM} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={6}>
        <torusGeometry args={[0.72, 0.05, 8, 28]} />
        <meshBasicMaterial color="#2f9bff" transparent opacity={0} depthWrite={false} />
      </mesh>
      {/* masking fluid: an amber jar with a black cap */}
      <group position={[-4.6, 0, 7.0]}>
        <mesh visible={false} ref={pick('mask')} position={[0, 0.55, 0]}>
          <cylinderGeometry args={[0.65, 0.65, 1.3, 10]} />
          <meshBasicMaterial />
        </mesh>
        <mesh position={[0, 0.4, 0]} castShadow>
          <cylinderGeometry args={[0.42, 0.46, 0.8, 14]} />
          <meshPhysicalMaterial color="#c78e3f" transparent opacity={0.85} roughness={0.15}
            emissive="#7fb7e8" emissiveIntensity={0} ref={jarMat} />
        </mesh>
        <mesh position={[0, 0.95, 0]} castShadow>
          <cylinderGeometry args={[0.3, 0.3, 0.35, 12]} />
          <meshStandardMaterial color="#17181c" roughness={0.5} />
        </mesh>
      </group>
      {/* the crepe mask eraser */}
      <group position={[-5.9, 0, 7.05]} rotation={[0, 0.4, 0]}>
        <mesh visible={false} ref={pick('erase')} position={[0, 0.35, 0]}>
          <boxGeometry args={[1.3, 0.8, 1.0]} />
          <meshBasicMaterial />
        </mesh>
        <mesh position={[0, 0.22, 0]} castShadow>
          <boxGeometry args={[0.95, 0.44, 0.6]} />
          <meshStandardMaterial color="#d9c89f" roughness={0.95}
            emissive="#7fb7e8" emissiveIntensity={0} ref={erMat} />
        </mesh>
      </group>
    </group>
  );
}

// Five brushes on a wooden rest at the front of the desk — tap one to take
// it in hand (it leaves the rack; the previous one returns). Size drives the
// engine's brushSize() and the hand brush's visual girth.
const RACK = { x0: 1.0, z: 7.15, gap: 1.15 };

function BrushRack({ sim, targets, hover }) {
  const groups = useRef([]);
  const mats = useRef([]);
  const specs = useMemo(() => sim.BRUSHES.map((b, i) => {
    const s = Math.sqrt(b.size / 0.035);
    return {
      s, len: 2.6 + 1.1 * s, x: RACK.x0 + i * RACK.gap,
      yaw: (i % 2 ? -1 : 1) * 0.06, flat: b.shape === 'flat',
    };
  }), [sim]);
  useFrame(() => {
    const active = sim.activeBrushIndex();
    for (let i = 0; i < specs.length; i++) {
      const g = groups.current[i];
      if (g) g.visible = i !== active; // the held brush is off the rest
      const m = mats.current[i];
      if (m) {
        const hovered = hover.visible && hover.zone === 'brushpick' && hover.brushId === i;
        m.emissiveIntensity = hovered
          ? 0.3 + 0.1 * Math.sin(performance.now() / 200)
          : idleGlow(performance.now() / 320, 0.07);
      }
    }
  });
  return (
    <group position={[0, 0, RACK.z]}>
      {/* the wooden rest */}
      <mesh position={[RACK.x0 + (specs.length - 1) * RACK.gap / 2, 0.14, 0]} castShadow receiveShadow>
        <boxGeometry args={[specs.length * RACK.gap + 0.6, 0.22, 0.7]} />
        <meshStandardMaterial color="#4e3826" roughness={0.75} />
      </mesh>
      {specs.map((sp, i) => (
        <group key={i} position={[sp.x, 0.3, 0.1]} rotation={[1.45, 0, sp.yaw]}
          ref={(g) => { groups.current[i] = g; }}>
          {/* generous pick volume */}
          <mesh visible={false} position={[0, sp.len / 2 - 0.6, 0]}
            ref={(m) => {
              targets['brushpick_' + i] = m;
              if (m) { m.userData.zone = 'brushpick'; m.userData.brushId = i; }
            }}>
            <cylinderGeometry args={[0.45, 0.45, sp.len + 0.8, 8]} />
            <meshBasicMaterial />
          </mesh>
          {/* tuft (tip toward the table edge), ferrule, lacquered handle —
              the flat wash brush wears a chisel tuft and a wide ferrule */}
          {sp.flat ? (
            <mesh position={[0, -0.3, 0]} castShadow>
              <boxGeometry args={[0.62 * sp.s, 0.7, 0.16]} />
              <meshStandardMaterial color="#cbbfae" roughness={0.5}
                emissive="#7fb7e8" emissiveIntensity={0}
                ref={(m) => { mats.current[i] = m; }} />
            </mesh>
          ) : (
            <mesh position={[0, -0.35, 0]} castShadow>
              <coneGeometry args={[0.26 * sp.s, 0.8, 10]} />
              <meshStandardMaterial color="#cbbfae" roughness={0.5}
                emissive="#7fb7e8" emissiveIntensity={0}
                ref={(m) => { mats.current[i] = m; }} />
            </mesh>
          )}
          {sp.flat ? (
            <mesh position={[0, 0.35, 0]} castShadow>
              <boxGeometry args={[0.66 * sp.s, 0.7, 0.24]} />
              <meshStandardMaterial color="#c9ced6" roughness={0.25} metalness={0.85} />
            </mesh>
          ) : (
            <mesh position={[0, 0.35, 0]} castShadow>
              <cylinderGeometry args={[0.2 * sp.s + 0.04, 0.24 * sp.s + 0.04, 0.7, 10]} />
              <meshStandardMaterial color="#c9ced6" roughness={0.25} metalness={0.85} />
            </mesh>
          )}
          <mesh position={[0, 0.7 + sp.len / 2 - 0.35, 0]} castShadow>
            <cylinderGeometry args={[0.16 * sp.s + 0.03, 0.2 * sp.s + 0.03, sp.len - 0.7, 10]} />
            <meshStandardMaterial color="#6b3a24" roughness={0.35} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// The brush: a kinematic rigid body chasing the pointer, so its tip and handle
// really collide with the bench — it can clink the glass, knock it over, or
// shove a pan. The bristle cone squashes and splays as the (virtual) hand
// pushes the tip past the paper surface; that splay is reported to the sim.
const PARKED = { x: 0, y: 40, z: 0 }; // out of the world while the pointer is away

function BrushRig({ sim, hover, phys, targets }) {
  const body = useRef();
  const inner = useRef();
  const fiberRefs = useRef([]);
  const drop = useRef();
  const tipCol = useRef();
  const handleCol = useRef();
  const ferruleRound = useRef();
  const ferruleFlat = useRef();
  const maskPen = useRef();
  const eraserHand = useRef();
  // bristles: rings of thin strands clamped at the ferrule, tips gathered to
  // a point; pressure rotates each strand outward about its base, so the tuft
  // visibly splays into fibers instead of fattening a single cone
  // Each strand is a 3-segment chain (root → mid → tip), so the tuft CURVES
  // against the paper instead of rotating rigidly: under pressure the distal
  // joints fold toward the stroke direction and the tip lies along the sheet,
  // the classic "J" buckle of a pressed brush.
  const segGeos = useMemo(() => {
    const a = new THREE.CylinderGeometry(0.058, 0.07, 0.62, 6);
    a.translate(0, -0.31, 0);
    const bg = new THREE.CylinderGeometry(0.038, 0.058, 0.62, 6);
    bg.translate(0, -0.31, 0);
    const c = new THREE.ConeGeometry(0.038, 0.52, 6);
    c.rotateX(Math.PI);
    c.translate(0, -0.26, 0); // apex hanging at −0.52
    return [a, bg, c];
  }, []);
  const STRAND_LEN = 1.76; // 0.62 + 0.62 + 0.52
  const fiberMat = useMemo(() => new THREE.MeshStandardMaterial({
    transparent: true, roughness: 0.4,
    emissive: new THREE.Color('#4fb2ff'), emissiveIntensity: 0, // lights up while dipping
  }), []);
  const bend = useMemo(() => new THREE.Vector2(), []); // the tuft's shared spine lag
  const fold = useMemo(() => new THREE.Vector2(), []); // contact buckle against the sheet
  const fibers = useMemo(() => {
    let s = 12;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const out = [];
    const rings = [[1, 0], [6, 0.4], [9, 0.72], [11, 1]];
    for (const [count, ring] of rings) {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + rnd() * 0.5;
        out.push({
          bx: Math.cos(a) * ring * 0.14, bz: Math.sin(a) * ring * 0.14,
          dx: Math.cos(a), dz: Math.sin(a), ring,
          lenJit: 0.94 + rnd() * 0.08, tilt: (rnd() - 0.3) * 0.025, // evenly cut, stiff
          shadow: ring === 1 && i % 3 === 0, // a few casters stand in for all
          flat: false,
        });
      }
    }
    // the flat 1" wash brush: two rows of nine strands fanned along x
    for (const row of [-0.07, 0.07]) {
      for (let i = 0; i < 9; i++) {
        const bx = -0.44 + i * 0.11;
        out.push({
          bx, bz: row, dx: bx / 0.44, dz: row * 3, ring: Math.abs(bx) / 0.44,
          lenJit: 0.96 + rnd() * 0.05, tilt: (rnd() - 0.5) * 0.02,
          shadow: i % 4 === 0, flat: true,
        });
      }
    }
    return out;
  }, []);
  const armed = useRef(null);
  const setArmed = (on) => {
    if (armed.current === on) return;
    armed.current = on;
    const g = on ? GROUPS_ON : GROUPS_OFF;
    if (tipCol.current) tipCol.current.setCollisionGroups(g);
    if (handleCol.current) handleCol.current.setCollisionGroups(g);
  };
  const vpos = useMemo(() => new THREE.Vector3(PARKED.x, PARKED.y, PARKED.z), []);
  const prev = useMemo(() => new THREE.Vector3(PARKED.x, PARKED.y, PARKED.z), []);
  const target = useMemo(() => new THREE.Vector3(), []);
  const quat = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.12, 0, 0.3)), []);
  const tiltPaint = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.12, 0, 0.3)), []);
  const tiltDip = useMemo(() => new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.03, 0, 0.06)), []);
  const nrm = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const sPt = useMemo(() => new THREE.Vector3(), []);
  const bPos = useMemo(() => new THREE.Vector3(), []);
  const qAlign = useMemo(() => new THREE.Quaternion(), []);
  const qGoal = useMemo(() => new THREE.Quaternion(), []);
  const UPV = useMemo(() => new THREE.Vector3(0, 1, 0), []);

  useEffect(() => {
    phys.brushBody = body;
    phys.brushCols = [tipCol, handleCol];
    // called synchronously by bench resets, before any body is teleported
    phys.disarmBrush = () => {
      setArmed(false);
      if (body.current) body.current.setTranslation(PARKED, false);
      vpos.set(PARKED.x, PARKED.y, PARKED.z);
    };
  }, [phys, vpos]);

  useFrame(() => {
    const b = body.current;
    if (!b) return;
    // a hovering (or absent) brush is carried loosely — it only pushes things
    // while actually pressed, and never during a bench reset (the yield window)
    const colOn = hover.visible && hover.down && performance.now() >= phys.yieldUntil;
    setArmed(colOn);
    if (!hover.visible) {
      b.setNextKinematicTranslation(PARKED);
      vpos.set(PARKED.x, PARKED.y, PARKED.z);
      prev.copy(vpos);
      phys.brushVel.set(0, 0, 0);
      phys.sweepArmed = false;
      if (inner.current) inner.current.visible = false;
      sim.brush.splay = 0;
      return;
    }
    if (inner.current) inner.current.visible = true;

    // the surface the bristles press against, with its NORMAL — the paper may
    // be tilted on the easel, so pressure acts along the sheet's normal
    const zone = hover.zone;
    let hasSurf = false;
    nrm.set(0, 1, 0);
    if (zone === 'paper' || zone === 'bench' || zone === 'cake' || zone === 'well' || zone === 'rag') {
      hasSurf = true;
      sPt.copy(hover.point);
      if (zone === 'paper' && targets.paper) {
        nrm.set(0, 0, 1).transformDirection(targets.paper.matrixWorld).normalize();
        if (nrm.y < 0) nrm.multiplyScalar(-1);
      }
    }

    target.copy(hover.point);
    // a deliberate dip (press that STARTED on the glass) goes in over the rim;
    // a pressed sweep that merely crosses the glass keeps its line — and pays for it
    const dipping = zone === 'glass' && hover.down && hover.dipIntent
      && phys.glassUpY > 0.85 && !sim.glass.spilled;
    if (dipping) {
      // the painter lifts the brush upright and goes in through the opening:
      // rise clear of the wall, glide over the middle, then descend
      const rimY = (phys.glassY || 0) + L.glass.h;
      const rh = Math.hypot(vpos.x - phys.glassX, vpos.z - phys.glassZ);
      if (rh > 0.7) {
        if (vpos.y < rimY + 0.3) { target.x = vpos.x; target.z = vpos.z; } // straight up first
        else { target.x = phys.glassX; target.z = phys.glassZ; }           // then over the cup
        target.y = rimY + 0.45;
      } else {
        target.x = lerp(target.x, phys.glassX, 0.85);
        target.z = lerp(target.z, phys.glassZ, 0.85); // descend to the asked-for depth
        // …but no deeper than the bowl: the goblet's stem is not for dipping
        target.y = Math.max(target.y, (phys.glassY || 0) + L.glass.bowlBase + 0.15);
      }
    } else if (hover.down && zone === 'glass') {
      // a pressed sweep crossing the glass: the hand keeps its height and the
      // glass is simply in the way — this is how it gets knocked over
      target.y = vpos.y;
    } else if (hover.down && hasSurf) {
      target.copy(sPt).addScaledVector(nrm, -0.55 * sim.brush.press); // into the surface…
    } else if (zone === 'glass' && !hover.down) {
      // carried over the glass: stay above the rim so nothing scrapes the wall
      target.y = Math.max(hover.point.y, (phys.glassY || 0) + L.glass.h) + 0.7;
    } else if (hasSurf) {
      target.copy(sPt).addScaledVector(nrm, 0.7); // hover just off the surface
    } else {
      target.y = hover.point.y + (hover.down ? 0.05 : 0.7);
    }
    // while the bench is being reset under it, the hand lifts out of the way
    if (performance.now() < phys.yieldUntil) target.y += 7;
    // returning from the parked spot: appear at the hover point instead of
    // sweeping across the bench as a high-speed kinematic battering ram
    if (vpos.y > 20) vpos.copy(target);
    else vpos.lerp(target, 0.55);

    // …but the surface stops the tip: the shortfall (measured along the
    // surface normal) becomes bristle splay
    let pen = 0;
    bPos.copy(vpos);
    if (hasSurf) {
      const d = bPos.sub(sPt).dot(nrm) - 0.01; // signed height above the surface
      if (d < 0) {
        pen = clamp(-d / 0.6, 0, 1);
        bPos.copy(vpos).addScaledVector(nrm, -d);
      } else {
        bPos.copy(vpos);
      }
    }
    sim.brush.splay = pen;

    b.setNextKinematicTranslation({ x: bPos.x, y: bPos.y, z: bPos.z });
    // the hand keeps the brush face-on to whatever it works against
    if (zone === 'glass') qGoal.copy(tiltDip);
    else if (zone === 'paper') { qAlign.setFromUnitVectors(UPV, nrm); qGoal.copy(qAlign).multiply(tiltPaint); }
    else qGoal.copy(tiltPaint);
    quat.slerp(qGoal, 0.18);
    b.setNextKinematicRotation(quat);
    // how fast the hand is moving, and whether it could knock something over
    phys.brushVel.set((bPos.x - prev.x) * 60, (bPos.y - prev.y) * 60, (bPos.z - prev.z) * 60);
    prev.copy(bPos);
    phys.sweepArmed = colOn && !dipping;

    // Boar-hair dynamics: the tuft deforms almost entirely as ONE body — a
    // stiff, snappy spine spring that bends with the stroke (harder under
    // pressure) and springs straight the moment the load lifts. Per-strand
    // motion is a whisper on top: a modest flare under heavy load and a
    // slight dry fray. The structure is still the spring-mass brush skeleton
    // of Chu & Tai (IEEE CG&A 2004; MoXi, SIGGRAPH 2005) / WetBrush
    // (SIGGRAPH Asia 2015) — just with a boar's stiffness constants.
    const water = sim.brush.water;
    const len = 1.7 * (0.6 + 0.4 * water) * (1 - 0.42 * pen);
    const bk = 0.008 * (1 + 0.9 * pen); // pressure loads the spine harder
    bend.x += (clamp(phys.brushVel.z * bk, -0.32, 0.32) - bend.x) * 0.38;
    bend.y += (clamp(-phys.brushVel.x * bk, -0.32, 0.32) - bend.y) * 0.38;
    // contact buckle: pressed bristles fold toward the stroke direction (or
    // the brush's resting lean when the hand holds still), tip-most first.
    // The ramp starts at the lightest touch so the tuft visibly seats on the
    // sheet the moment it makes contact.
    const hs = Math.hypot(phys.brushVel.x, phys.brushVel.z);
    let bdx = 0.76, bdz = 0.65;
    if (hs > 2) { bdx = phys.brushVel.x / hs; bdz = phys.brushVel.z / hs; }
    const fMag = pen > 0.02 ? 0.3 + 0.9 * pen : 0;
    fold.x += (bdz * fMag - fold.x) * 0.3;
    fold.y += (-bdx * fMag - fold.y) * 0.3;
    const fray = 0.06 * (1 - water); // stiff bristles barely fray when dry
    const sc = len / 1.7;
    const toolNow = sim.activeTool();
    const shapeNow = sim.BRUSHES[sim.activeBrushIndex()].shape;
    for (let i = 0; i < fibers.length; i++) {
      const r = fiberRefs.current[i], f = fibers[i];
      if (!r || !r.j0 || !r.j1 || !r.j2) continue;
      const show = toolNow === 'brush' && f.flat === (shapeNow === 'flat');
      if (r.j0.visible !== show) r.j0.visible = show;
      if (!show) continue;
      const ang = f.tilt + (0.02 + 0.18 * pen + fray) * f.ring;
      r.j0.position.set(f.bx, len, f.bz);
      r.j0.scale.setScalar(sc * f.lenJit * (1.7 / STRAND_LEN));
      // the shared bend distributes down the chain (a curve, not a hinge),
      // and the contact fold concentrates at the tip segments
      r.j0.rotation.set(0.55 * bend.x + f.dz * ang + 0.25 * fold.x, 0,
        0.55 * bend.y - f.dx * ang + 0.25 * fold.y);
      r.j1.rotation.set(0.3 * bend.x + 0.45 * fold.x, 0, 0.3 * bend.y + 0.45 * fold.y);
      r.j2.rotation.set(0.15 * bend.x + 0.8 * fold.x, 0, 0.15 * bend.y + 0.8 * fold.y);
    }
    fiberMat.emissiveIntensity = dipping ? 0.55 + 0.25 * Math.sin(performance.now() / 110) : 0;
    if (inner.current) {
      inner.current.rotation.x = -0.18 * pen; // heels over as it loads up
      const bs = sim.brushScale(); // the rack's pick sets the hand brush's girth
      inner.current.scale.set(bs, 0.8 + 0.2 * bs, bs);
      // seat the tuft ON the sheet while painting: the visuals sink a hair
      // along the surface normal so the tips really meet the paper
      inner.current.position.y = hover.down && hasSurf ? -(0.08 + 0.22 * pen) : 0;
    }
    const tipC = sim.tipColor(); // KM-true: what the canvas will actually show
    const loadT = clamp(sim.totalPigs() * 1.6, 0, 1);
    setRGB255(fiberMat.color, [
      lerp(203, tipC[0], loadT), lerp(191, tipC[1], loadT), lerp(174, tipC[2], loadT),
    ]);
    fiberMat.opacity = lerp(0.65, 1, water);
    if (drop.current) drop.current.visible = toolNow === 'brush' && water > 0.7 && pen < 0.25;
    // the hand holds exactly one implement: brush, masking pen, or eraser
    if (ferruleRound.current) ferruleRound.current.visible = toolNow === 'brush' && shapeNow === 'round';
    if (ferruleFlat.current) ferruleFlat.current.visible = toolNow === 'brush' && shapeNow === 'flat';
    if (maskPen.current) maskPen.current.visible = toolNow === 'mask';
    if (eraserHand.current) eraserHand.current.visible = toolNow === 'erase';
  });

  return (
    <RigidBody ref={body} name="brush" type="kinematicPosition" colliders={false} ccd position={[PARKED.x, PARKED.y, PARKED.z]}>
      {/* tip + handle colliders: these are what clink glasses and shove pans.
          The ball rides above pan height so working a cake never shoves its pan;
          sweeping at bench level still catches pan and glass walls. */}
      <BallCollider ref={tipCol} args={[0.3]} position={[0, 0.85, 0]} />
      <CapsuleCollider ref={handleCol} args={[0.85, 0.26]} position={[0, 2.1, 0]} />
      <group ref={inner} visible={false}>
        {/* bristle strands — jointed chains from the ferrule mouth down */}
        {fibers.map((f, i) => (
          <group key={i} position={[f.bx, 1.7, f.bz]}
            ref={(g) => { fiberRefs.current[i] = (fiberRefs.current[i] || {}); fiberRefs.current[i].j0 = g; }}>
            <mesh geometry={segGeos[0]} material={fiberMat} castShadow={f.shadow} />
            <group position={[0, -0.62, 0]}
              ref={(g) => { fiberRefs.current[i] = (fiberRefs.current[i] || {}); fiberRefs.current[i].j1 = g; }}>
              <mesh geometry={segGeos[1]} material={fiberMat} />
              <group position={[0, -0.62, 0]}
                ref={(g) => { fiberRefs.current[i] = (fiberRefs.current[i] || {}); fiberRefs.current[i].j2 = g; }}>
                <mesh geometry={segGeos[2]} material={fiberMat} />
              </group>
            </group>
          </group>
        ))}
        <mesh ref={drop} position={[0.05, 0.22, 0.12]}>
          <sphereGeometry args={[0.09, 8, 8]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0.45} />
        </mesh>
        {/* ferrule — the whole visible handle; "just the tip" of the brush */}
        <mesh ref={ferruleRound} position={[0, 2.25, 0]} castShadow>
          <cylinderGeometry args={[0.24, 0.31, 1.2, 14]} />
          <meshStandardMaterial color="#c9ced6" roughness={0.25} metalness={0.85} />
        </mesh>
        {/* the flat wash brush's wide ferrule */}
        <mesh ref={ferruleFlat} position={[0, 2.25, 0]} visible={false} castShadow>
          <boxGeometry args={[1.05, 1.2, 0.36]} />
          <meshStandardMaterial color="#c9ced6" roughness={0.25} metalness={0.85} />
        </mesh>
        {/* masking pen: slim dark handle, amber nib */}
        <group ref={maskPen} visible={false}>
          <mesh position={[0, 0.3, 0]} rotation={[Math.PI, 0, 0]} castShadow>
            <coneGeometry args={[0.14, 0.6, 10]} />
            <meshStandardMaterial color="#c78e3f" roughness={0.2} />
          </mesh>
          <mesh position={[0, 1.9, 0]} castShadow>
            <cylinderGeometry args={[0.12, 0.15, 2.7, 10]} />
            <meshStandardMaterial color="#1c1e24" roughness={0.4} />
          </mesh>
        </group>
        {/* the crepe eraser, held flat */}
        <group ref={eraserHand} visible={false}>
          <mesh position={[0, 0.24, 0]} castShadow>
            <boxGeometry args={[0.95, 0.44, 0.6]} />
            <meshStandardMaterial color="#d9c89f" roughness={0.95} />
          </mesh>
        </group>
      </group>
    </RigidBody>
  );
}

// ---------------------------------------------------------------------------
// PointerRig — raycasts the pointer into bench zones and drives the sim,
// porting the original 2D bench's pointer flow onto 3D hits. The glass now
// moves, so glass hits are measured against its live transform; tapping a
// knocked-over glass stands it back up.
function PointerRig({ sim, targets, hover, phys }) {
  const { gl, camera } = useThree();
  const ray = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);
  const gpos = useMemo(() => new THREE.Vector3(), []);
  const gup = useMemo(() => new THREE.Vector3(), []);
  const flow = useRef({ prevPaper: null, prevCake: null, prevWell: null, frameDrag: null }).current;
  const fdV1 = useMemo(() => new THREE.Vector3(), []);
  const fdN = useMemo(() => new THREE.Vector3(), []);
  const fdQ = useMemo(() => new THREE.Quaternion(), []);

  useEffect(() => {
    const el = gl.domElement;
    phys.hoverZone = () => hover.zone; // smoke-test readout

    function classify(e) {
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const list = Object.values(targets).filter(Boolean);
      const hits = ray.intersectObjects(list, false);
      // the ball-joint frame only exists while the ball holds the board:
      // off-ball, its grab volumes are transparent to the ray
      let h = null;
      for (const hh of hits) {
        if ((hh.object.userData.zone || '') === 'frame' && !(phys.ballMode && phys.ballMode())) continue;
        h = hh; break;
      }
      if (!h) return { zone: 'air' };
      const zone = h.object.userData.zone || 'bench';
      const out = { zone, point: h.point };
      if (zone === 'paper' && h.uv) { out.nx = h.uv.x; out.ny = 1 - h.uv.y; }
      if (zone === 'cake') {
        out.pig = h.object.userData.pig;
        if (h.uv) { out.cu = h.uv.x; out.cv = 1 - h.uv.y; } // where on the slab
      }
      if (zone === 'well') out.well = h.object.userData.well;
      if (zone === 'brushpick') out.brushId = h.object.userData.brushId;
      if (zone === 'drawercake') { out.slug = h.object.userData.slug; out.label = h.object.userData.label; }
      if (zone === 'toolpick') out.toolId = h.object.userData.toolId;
      if (zone === 'glass') {
        const g = L.glass;
        h.object.getWorldPosition(gpos); // hit volume sits at the cup's mid-height
        gup.set(0, 1, 0).transformDirection(h.object.matrixWorld);
        out.upright = gup.y > 0.85;
        const baseY = gpos.y - (g.h / 2) * gup.y;
        out.depth = clamp((baseY + g.waterTop - h.point.y) / (g.waterTop - g.bowlBase - 0.2), 0, 1);
        out.dx = clamp((h.point.x - gpos.x) / g.r, -1, 1);
      }
      return out;
    }

    function leaveZone(zone) {
      if (zone === 'paper') { sim.wc.penUp(); flow.prevPaper = null; }
      if (zone === 'cake') flow.prevCake = null;
      if (zone === 'well') flow.prevWell = null;
      if (zone === 'glass') sim.endDip();
    }

    function updateHover(e, c) {
      hover.visible = true;
      if (c.point) hover.point.copy(c.point);
      hover.zone = c.zone;
      hover.nx = c.nx; hover.ny = c.ny;
      hover.depth = c.depth || 0; hover.dx = c.dx || 0;
      hover.upright = c.upright !== false;
      hover.brushId = c.brushId;
      hover.toolId = c.toolId;
      hover.well = c.well;
      sim.hoverPig = c.pig || null;
      // pen pressure as reported; real touch force (iOS) or contact width
      // (Android) where the device gives one; the familiar 0.7 for a mouse
      sim.brush.press = WashesMobile.pressureFromEvent(e);
    }

    function onDown(e) {
      if (e.button !== 0) return; // other buttons belong to the camera rig
      if (WashesMobile.isPalm(e)) return; // palm-width contacts never paint
      if (flow.ptrId != null) {
        // a second finger while painting: end the stroke cleanly and leave
        // the whole gesture to OrbitControls' two-finger orbit/pinch
        if (e.pointerType === 'touch') onUp(null);
        return;
      }
      flow.ptrId = e.pointerId;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) {} // synthetic pointers can't be captured
      const c = classify(e);
      updateHover(e, c);
      if (c.zone === 'frame') {
        // grab the ball-jointed board by its frame: an arcball about the
        // joint — the grab point follows the pointer around the pivot
        flow.frameDrag = { v0: c.point.clone().sub(phys.boardPivot).normalize() };
        return;
      }
      if (c.zone === 'brushpick') {
        sim.pickBrush(c.brushId); // take that brush in hand
        return;
      }
      if (c.zone === 'toolpick') {
        sim.setTool(c.toolId); // masking fluid or the eraser
        return;
      }
      if (c.zone === 'drawerknob') {
        phys.cakeDrawer?.toggle();
        return;
      }
      if (c.zone === 'drawercake') {
        if (c.label) sim.status("// '" + c.label + "' — flying it to tray slot " + ((phys.cakeDrawer?.slot() ?? 0) + 1));
        phys.cakeDrawer?.swapTo(c.slug);
        return;
      }
      if (c.zone === 'cake' && phys.cakeDrawer?.isOpen()) {
        // with the drawer out, tapping a tray cake picks the slot to swap
        phys.cakeDrawer.selectSlot(sim.PIGS.indexOf(c.pig));
        return;
      }
      if (c.zone === 'rag') {
        sim.wipeWells(); // the linen rag wipes every pool off the porcelain
        return;
      }
      if (c.zone === 'pitcher') {
        // the porcelain pitcher pours: fresh water, goblet righted and refilled
        if (phys.startPour && phys.startPour()) {
          sim.status('// the pitcher pours — fresh water, goblet righted and refilled');
        }
        return;
      }
      if (c.zone === 'glass' && c.upright === false) {
        // tapping a fallen glass stands it back up (it comes back empty)
        phys.rightGlass();
        sim.status(sim.glass.spilled
          ? '// stood the glass back up — it is empty; Fresh water refills it'
          : '// stood the glass back up');
        return;
      }
      hover.down = true; sim.brush.down = true;
      hover.dipIntent = c.zone === 'glass'; // dips are deliberate: the press began on the glass
      sim.brush.zone = c.zone;
      if (c.zone === 'paper') {
        sim.wc.penUp();
        flow.prevPaper = { nx: c.nx, ny: c.ny };
        sim.dabAt(c.nx, c.ny, true);
      } else if (c.zone === 'cake') {
        flow.prevCake = c.point.clone();
      } else if (c.zone === 'well') {
        flow.prevWell = c.point.clone();
      } else if (c.zone === 'glass' && sim.glass.spilled) {
        sim.status('// the glass is empty — Fresh water refills it');
      }
    }

    function onMove(e) {
      if (flow.ptrId != null && e.pointerId !== flow.ptrId) return; // palms don't steer
      if (flow.frameDrag) {
        // nearest point on the pointer ray to the pivot → unit grab vector;
        // rotate the board's normal by the incremental v0→v1 swing
        const r = el.getBoundingClientRect();
        ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(ndc, camera);
        fdV1.copy(phys.boardPivot).sub(ray.ray.origin);
        const t = fdV1.dot(ray.ray.direction);
        fdV1.copy(ray.ray.direction).multiplyScalar(t).add(ray.ray.origin).sub(phys.boardPivot);
        if (fdV1.lengthSq() < 1e-8) return;
        fdV1.normalize();
        fdQ.setFromUnitVectors(flow.frameDrag.v0, fdV1);
        const le = phys.easelLean();
        const phi = Math.hypot(le.x, le.z);
        if (phi > 1e-6) fdN.set(Math.sin(phi) * le.x / phi, Math.cos(phi), Math.sin(phi) * le.z / phi);
        else fdN.set(0, 1, 0);
        fdN.applyQuaternion(fdQ);
        if (fdN.y < 0.4) { fdN.y = 0.4; } // the joint's cone, pre-normalize
        fdN.normalize();
        const m = Math.hypot(fdN.x, fdN.z);
        const a2 = Math.asin(Math.min(1, m));
        phys.setEaselLean(m > 1e-6 ? a2 * fdN.x / m : 0, m > 1e-6 ? a2 * fdN.z / m : 0);
        flow.frameDrag.v0.copy(fdV1);
        return;
      }
      const c = classify(e);
      updateHover(e, c);
      if (!hover.down) { sim.brush.zone = c.zone; return; }
      if (c.zone !== sim.brush.zone) {
        leaveZone(sim.brush.zone);
        if (sim.brush.zone === 'glass') hover.dipIntent = false;
        sim.brush.zone = c.zone;
        if (c.zone === 'paper') { flow.prevPaper = { nx: c.nx, ny: c.ny }; sim.dabAt(c.nx, c.ny, true); return; }
        if (c.zone === 'cake') { flow.prevCake = c.point.clone(); return; }
        if (c.zone === 'well') { flow.prevWell = c.point.clone(); return; }
      }
      if (c.zone === 'paper' && flow.prevPaper) {
        const dist = Math.hypot(c.nx - flow.prevPaper.nx, c.ny - flow.prevPaper.ny);
        sim.depleteOnPaper(dist);
        sim.dabAt(c.nx, c.ny, false);
        flow.prevPaper = { nx: c.nx, ny: c.ny };
      } else if (c.zone === 'cake' && flow.prevCake && c.pig) {
        sim.swirlCake(c.pig, c.point.distanceTo(flow.prevCake), c.cu, c.cv);
        flow.prevCake = c.point.clone();
      } else if (c.zone === 'well' && flow.prevWell && c.well != null) {
        sim.swirlWell(c.well, c.point.distanceTo(flow.prevWell));
        flow.prevWell = c.point.clone();
      }
    }

    function onUp(e) {
      if (e && e.type === 'pointerup' && e.button !== 0) return;
      if (e && flow.ptrId != null && e.pointerId !== flow.ptrId) return;
      flow.ptrId = null;
      flow.frameDrag = null;
      if (!hover.down) return;
      hover.down = false; sim.brush.down = false;
      hover.dipIntent = false;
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
  }, [gl, camera, sim, targets, hover, phys, ray, ndc, gpos, gup, flow]);

  // dip + rinse accrue while the pointer holds still, so they live in the tick
  useFrame((_, dtRaw) => {
    const dt = Math.min(0.05, dtRaw);
    const now = performance.now();
    if (hover.down && hover.dipIntent && sim.brush.zone === 'glass' && hover.depth > 0
      && hover.upright && !sim.glass.spilled && phys.glassUpY > 0.85
      && sim.activeTool() === 'brush') { // the masking kit does not drink
      sim.dipTick(hover.depth, hover.dx, dt, now);
    } else {
      sim.endDip();
    }
    sim.age(dt, now);
  });
  return null;
}

// ---------------------------------------------------------------------------
export function BenchScene({ sim, fx = true, lite = false }) {
  const targets = useMemo(() => ({}), []);
  const hover = useMemo(() => ({
    zone: 'air', down: false, visible: false, upright: true, dipIntent: false,
    point: new THREE.Vector3(), nx: 0, ny: 0, depth: 0, dx: 0,
  }), []);
  // shared mutable physics state: live glass transform, spill, reset hooks
  const shakeGroup = useRef();
  const phys = useMemo(() => ({
    glassBody: null, cakeBodies: {}, propBodies: {},
    glassX: L.glass.x, glassY: 0, glassZ: L.glass.z, glassUpY: 1,
    clinkAt: 0, yieldUntil: 0, shoveUntil: 0, sweepArmed: false, crashAt: 0,
    brushVel: new THREE.Vector3(),
    spill: { active: false, settled: false, t: 0, x: 0, y: 0.016, z: 0, color: [150, 180, 200], alpha: 0.4 },
    rightGlass() {}, disarmBrush() {}, setView() {}, setEasel() {}, project: null,
    _quat: new THREE.Quaternion(), _up: new THREE.Vector3(),
  }), []);
  phys.shakeGroup = shakeGroup;
  phys.resetBench = () => {
    phys.yieldUntil = performance.now() + 800;
    phys.disarmBrush();
    phys.rightGlass();
    phys.spill.active = false;
    for (const c of L.cakes) {
      const b = phys.cakeBodies[c.slot]?.current;
      if (!b) continue;
      b.setTranslation({ x: c.x, y: 0.02, z: L.cakeRow.z }, true);
      b.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    for (const k in phys.propBodies) {
      const { body: pb, home, rot } = phys.propBodies[k];
      const b = pb.current;
      if (!b) continue;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
      b.setTranslation({ x: home[0], y: home[1], z: home[2] }, true);
      b.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  };
  useEffect(() => { sim.phys = phys; }, [sim, phys]);

  return (
    <Canvas
      shadows={!lite}
      dpr={lite ? 1 : COARSE ? [1, 1.5] : [1, 2]}
      camera={{ position: [0, 15, 18], fov: 42 }}
      gl={{ antialias: !lite, alpha: false }}
    >
      <color attach="background" args={[lite ? '#16120d' : '#1a120b']} />
      {!lite && <fog attach="fog" args={['#2a1c10', 42, 110]} />}
      {!lite && <Env />}
      <CameraRig phys={phys} />
      <group ref={shakeGroup}>
        <ambientLight intensity={lite ? 0.8 : 0.35} color="#ffe9d2" />
        {lite ? (
          // minimal rig: two cheap lights, no set, no shadows, no IBL
          <group>
            <directionalLight position={[-10, 14, 8]} intensity={1.7} color="#ffd9ae" />
            <hemisphereLight args={['#fff2dd', '#3a2c1e', 0.55]} />
          </group>
        ) : (
          <RococoStudio />
        )}
        <Suspense fallback={null}>
          <Physics gravity={GRAVITY} timeStep={1 / 60}>
            <Table />
            <Floor />
            <mesh // bare tabletop is also a zone, so the brush stays visible over it
              position={[0, 0.011, 0]} rotation={[-Math.PI / 2, 0, 0]}
              ref={(m) => { targets.bench = m; if (m) m.userData.zone = 'bench'; }}
              visible={false}
            >
              <planeGeometry args={[L.table.w, L.table.d]} />
              <meshBasicMaterial />
            </mesh>
            <Paper sim={sim} targets={targets} phys={phys} />
            <Glass sim={sim} targets={targets} phys={phys} hover={hover} />
            <Puddle sim={sim} phys={phys} />
            {L.cakes.map((c) => <Cake key={c.slot} sim={sim} targets={targets} phys={phys} slot={c.slot} x={c.x} />)}
            <MixingPalette sim={sim} targets={targets} phys={phys} hover={hover} />
            <Props sim={sim} phys={phys} targets={targets} hover={hover} lite={lite} />
            <BrushRack sim={sim} targets={targets} hover={hover} />
            <CakeDrawer3D sim={sim} targets={targets} phys={phys} hover={hover} />
            <MaskKit sim={sim} targets={targets} hover={hover} />
            <BrushRig sim={sim} hover={hover} phys={phys} targets={targets} />
          </Physics>
        </Suspense>
      </group>
      <PointerRig sim={sim} targets={targets} hover={hover} phys={phys} />
      {fx && (
        <EffectComposer>
          <Bloom luminanceThreshold={0.95} luminanceSmoothing={0.2} intensity={0.3} mipmapBlur />
          <Vignette eskil={false} offset={0.18} darkness={0.72} />
        </EffectComposer>
      )}
    </Canvas>
  );
}
