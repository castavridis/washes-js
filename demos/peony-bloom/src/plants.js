// plants.js — the whole plant per species: stem character, leaves, and the
// flower head. Shared by the scene study page and the Washes painting page so
// the rig can never drift between them.
import * as THREE from 'three';
import { makeFlower, makeLeaf } from './peony.js';

export const PLANTS = {
  peony: {
    seed: 19, stemR: 0.016, stemColor: 0x3a7042, nod: [0.30, 0.24],
    curve: [[0, 0, 0], [0.05, 0.4, -0.02], [-0.04, 0.8, 0.03], [0, 1.14, 0]],
    leaves: [[0.38, 0.6, 1.0, 7], [0.62, 2.9, 0.85, 8], [0.5, 4.4, 0.7, 9]],
  },
  ranunculus: {
    seed: 31, stemR: 0.011, stemColor: 0x4a7a3d, nod: [0.46, 0.36],
    curve: [[0, 0, 0], [0.09, 0.35, -0.05], [-0.08, 0.72, 0.05], [0.03, 1.12, -0.01]],
    leaves: [[0.3, 1.1, 0.7, 11], [0.52, 3.6, 0.6, 12]],
  },
};

export function buildPlant(scene, name) {
  const cfg = PLANTS[name];
  const plant = new THREE.Group();
  const stemCurve = new THREE.CatmullRomCurve3(cfg.curve.map((p) => new THREE.Vector3(...p)));
  plant.add(new THREE.Mesh(
    new THREE.TubeGeometry(stemCurve, 24, cfg.stemR, 7),
    new THREE.MeshStandardMaterial({ color: cfg.stemColor, roughness: 0.7 }),
  ));
  for (const [h, ry, s, seed] of cfg.leaves) {
    const leaf = makeLeaf(0.34 * s, 0.16 * s, seed);
    leaf.position.copy(stemCurve.getPointAt(h / 1.14 * 0.98));
    leaf.rotation.set(1.05, ry, 0);
    plant.add(leaf);
  }
  // head: nods while budding, lifts as it blooms
  const head = new THREE.Group();
  head.position.copy(stemCurve.getPointAt(1));
  plant.add(head);
  const flower = makeFlower(name, { seed: cfg.seed });
  head.add(flower.group);
  scene.add(plant);
  return { plant, head, flower, nod: cfg.nod, stemCurve };
}
