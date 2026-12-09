// environment.js — the colored world the peony blooms in: a gradient sky
// dome, a soft ground disc that melts into the fog, and palette-tinted lights.
// Nothing else lives here on purpose — the scene is the flower.
import * as THREE from 'three';

export const PALETTES = {
  dawn: {
    zenith: 0x5a4d8f, mid: 0xc96f8e, horizon: 0xffc9a3,
    fog: 0xe8a08f, ground: 0x8a5a68, groundEdge: 0xcf8d7f,
    hemiSky: 0xcba6c3, hemiGround: 0x6b4a52,
    key: 0xffd9b0, keyI: 2.6, rim: 0xff9ec2, rimI: 1.6, amb: 0.35,
  },
  noon: {
    zenith: 0x3f7fd4, mid: 0x9ec8ee, horizon: 0xfdf3dc,
    fog: 0xd7e6ef, ground: 0x7d9279, groundEdge: 0xc6d4bd,
    hemiSky: 0xbcd9f2, hemiGround: 0x7d8a6e,
    key: 0xfff4e0, keyI: 3.0, rim: 0xcfe6ff, rimI: 1.0, amb: 0.45,
  },
  dusk: {
    zenith: 0x2c2350, mid: 0x8e4476, horizon: 0xf2804e,
    fog: 0xa65a68, ground: 0x4e3a52, groundEdge: 0x8f5560,
    hemiSky: 0x9a6b9e, hemiGround: 0x45324a,
    key: 0xffb37a, keyI: 2.4, rim: 0xb57edc, rimI: 1.9, amb: 0.3,
  },
  moon: {
    zenith: 0x0d1333, mid: 0x27416b, horizon: 0x5f88a8,
    fog: 0x35506b, ground: 0x24324a, groundEdge: 0x40597a,
    hemiSky: 0x6e8fb5, hemiGround: 0x27354c,
    key: 0xcfe2ff, keyI: 1.7, rim: 0x8fd0d9, rimI: 1.3, amb: 0.22,
  },
};

const domeVert = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const domeFrag = /* glsl */`
  varying vec3 vDir;
  uniform vec3 zenith; uniform vec3 mid; uniform vec3 horizon;
  uniform vec3 sunDir; uniform vec3 sunTint;
  void main() {
    float h = clamp(vDir.y, -0.1, 1.0);
    vec3 c = mix(horizon, mid, smoothstep(0.0, 0.32, h));
    c = mix(c, zenith, smoothstep(0.25, 0.95, h));
    float sun = pow(max(dot(normalize(vDir), normalize(sunDir)), 0.0), 18.0);
    c += sunTint * sun * 0.55;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const groundVert = /* glsl */`
  varying vec2 vXZ;
  void main() {
    vXZ = position.xy; // circle geometry lies in XY before rotation
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const groundFrag = /* glsl */`
  varying vec2 vXZ;
  uniform vec3 center; uniform vec3 edge; uniform vec3 fogC; uniform float radius;
  void main() {
    float d = length(vXZ) / radius;
    vec3 c = mix(center, edge, smoothstep(0.1, 0.75, d));
    c = mix(c, fogC, smoothstep(0.55, 1.0, d)); // melt into the fog line
    gl_FragColor = vec4(c, 1.0);
  }
`;

export function makeEnvironment(scene, { radius = 60 } = {}) {
  const sunDir = new THREE.Vector3(-0.55, 0.42, 0.55);

  const domeU = {
    zenith: { value: new THREE.Color() }, mid: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() }, sunDir: { value: sunDir },
    sunTint: { value: new THREE.Color() },
  };
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 32, 20),
    new THREE.ShaderMaterial({ uniforms: domeU, vertexShader: domeVert, fragmentShader: domeFrag, side: THREE.BackSide, depthWrite: false }),
  );
  dome.frustumCulled = false;
  scene.add(dome);

  const gR = radius * 0.9;
  const groundU = {
    center: { value: new THREE.Color() }, edge: { value: new THREE.Color() },
    fogC: { value: new THREE.Color() }, radius: { value: gR },
  };
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(gR, 48),
    new THREE.ShaderMaterial({ uniforms: groundU, vertexShader: groundVert, fragmentShader: groundFrag }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.002;
  scene.add(ground);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.0);
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.copy(sunDir).multiplyScalar(20);
  const rim = new THREE.DirectionalLight(0xffffff, 1.4);
  rim.position.set(6, 5, -9);
  const amb = new THREE.AmbientLight(0xffffff, 0.35);
  scene.add(hemi, key, rim, amb);

  scene.fog = new THREE.Fog(0x000000, radius * 0.25, radius * 0.95);

  let current = null;
  function setPalette(name) {
    const p = PALETTES[name];
    if (!p) return false;
    current = name;
    domeU.zenith.value.set(p.zenith);
    domeU.mid.value.set(p.mid);
    domeU.horizon.value.set(p.horizon);
    domeU.sunTint.value.set(p.key);
    groundU.center.value.set(p.ground);
    groundU.edge.value.set(p.groundEdge);
    groundU.fogC.value.set(p.fog);
    scene.fog.color.set(p.fog);
    hemi.color.set(p.hemiSky); hemi.groundColor.set(p.hemiGround);
    key.color.set(p.key); key.intensity = p.keyI;
    rim.color.set(p.rim); rim.intensity = p.rimI;
    amb.intensity = p.amb;
    return true;
  }
  setPalette('dawn');

  return { setPalette, palette: () => current, dome, ground, lights: { hemi, key, rim, amb } };
}
