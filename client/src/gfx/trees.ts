// Trees grown in code: a trunk that forks into branches and twigs (tapered tubes, bark-textured), with cards of
// drawn leaves or needle sprays at the twigs. Three styles, a few variants of each, drawn instanced.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from './noise';

export type TreeStyle = 0 | 1 | 2; // broadleaf, pine, bush

export interface TreeGeometry {
  wood: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
}

const UP = new THREE.Vector3(0, 1, 0);

/** A tapered tube along a gently curving line, from radius r0 to r1. */
function limb(
  from: THREE.Vector3,
  dir: THREE.Vector3,
  len: number,
  r0: number,
  r1: number,
  sides: number,
  bend: THREE.Vector3,
  rand: () => number,
): { geo: THREE.BufferGeometry; points: THREE.Vector3[] } {
  const sections = Math.max(2, Math.round(len / 0.8));
  const pts: THREE.Vector3[] = [];
  const d = dir.clone().normalize();
  const p = from.clone();
  for (let i = 0; i <= sections; i++) {
    pts.push(p.clone());
    d.addScaledVector(bend, 1 / sections)
      .addScaledVector(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5), 0.12)
      .normalize();
    p.addScaledVector(d, len / sections);
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const frames = curve.computeFrenetFrames(sections, false);
  const pos: number[] = [];
  const nor: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= sections; i++) {
    const t = i / sections;
    const c = curve.getPointAt(t);
    const r = r0 + (r1 - r0) * t;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const n = frames.normals[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(c.x + n.x * r, c.y + n.y * r, c.z + n.z * r);
      nor.push(n.x, n.y, n.z);
    }
  }
  for (let i = 0; i < sections; i++)
    for (let k = 0; k < sides; k++) {
      const a = i * (sides + 1) + k;
      const b = a + sides + 1;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Array((pos.length / 3) * 2).fill(0), 2));
  geo.setIndex(index);
  return { geo, points: pts.map((_, i) => curve.getPointAt(i / sections)) };
}

/**
 * A square card of leaves at a point, facing a random way. Its normals point out from the middle of the crown
 * (and up a little), so a crown of cards lights like one soft rounded mass rather than a heap of flat squares.
 */
function card(
  at: THREE.Vector3,
  size: number,
  crown: THREE.Vector3,
  rand: () => number,
  stretch = 1,
  along?: THREE.Vector3,
): THREE.BufferGeometry {
  // along: for a needle spray, the direction of its branch.
  const g = new THREE.PlaneGeometry(size, size * stretch);
  if (along) {
    // A needle spray: lies along its branch, tilted a little.
    g.rotateX(-Math.PI / 2 + (rand() - 0.5) * 0.6);
    g.lookAt(along);
  } else
    g.rotateX(rand() * Math.PI)
      .rotateY(rand() * Math.PI * 2)
      .rotateZ(rand() * Math.PI);
  g.translate(at.x, at.y, at.z);
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    n.set(pos.getX(i), pos.getY(i), pos.getZ(i)).sub(crown).normalize().lerp(UP, 0.35).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  return g;
}

interface Branching {
  height: number;
  trunkR: number;
  levels: number;
  children: number[];
  spread: number; // angle out from the parent, radians
  lenFactor: number;
  leafSize: number;
  leavesPerTwig: number;
}

const BROADLEAF: Branching = {
  height: 4.2,
  trunkR: 0.3,
  levels: 3,
  children: [6, 4, 3],
  spread: 0.75,
  lenFactor: 0.62,
  leafSize: 1.25,
  leavesPerTwig: 3,
};
const BUSH: Branching = {
  height: 0.9,
  trunkR: 0.1,
  levels: 2,
  children: [4, 3],
  spread: 0.95,
  lenFactor: 0.75,
  leafSize: 1.05,
  leavesPerTwig: 4,
};

function grow(spec: Branching, seed: number, stems = 1): TreeGeometry {
  const rand = rng(seed);
  const wood: THREE.BufferGeometry[] = [];
  const leaves: THREE.BufferGeometry[] = [];
  const crown = new THREE.Vector3(0, spec.height * 1.35, 0);
  const branch = (from: THREE.Vector3, dir: THREE.Vector3, len: number, r: number, level: number) => {
    const sides = level === 0 ? 9 : level === 1 ? 6 : 3;
    const bend = new THREE.Vector3(0, level === 0 ? 0.1 : 0.35, 0); // branches turn up toward the light
    const { geo, points } = limb(from, dir, len, r, r * (level === spec.levels ? 0.15 : 0.55), sides, bend, rand);
    wood.push(geo);
    if (level >= spec.levels) {
      for (const p of points.slice(1))
        for (let k = 0; k < spec.leavesPerTwig; k++) {
          const at = p.clone().add(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(spec.leafSize * 0.6));
          const size = spec.leafSize * (0.8 + rand() * 0.5);
          if (at.y > size * 0.5) leaves.push(card(at, size, crown, rand)); // none buried in the ground
        }
      return;
    }
    const n = spec.children[level];
    for (let i = 0; i < n; i++) {
      const t = level === 0 ? 0.45 + (i / n) * 0.55 : 0.3 + rand() * 0.7;
      const at = points[Math.min(points.length - 1, Math.round(t * (points.length - 1)))];
      const turn = i * 2.39996 + rand() * 0.5; // golden angle round the parent
      const side = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
      const d = dir.clone().normalize().multiplyScalar(Math.cos(spec.spread)).addScaledVector(side, Math.sin(spec.spread)).normalize();
      branch(at, d, len * spec.lenFactor * (0.8 + rand() * 0.4) * (1.1 - t * 0.3), r * 0.55 * (1.1 - t * 0.4), level + 1);
    }
    // The leader carries on past its last fork.
    if (level < spec.levels - 1) branch(points.at(-1)!, dir, len * spec.lenFactor * 0.8, r * 0.5, level + 1);
  };
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + rand();
    const lean =
      stems > 1
        ? new THREE.Vector3(Math.cos(a) * 0.35, 1, Math.sin(a) * 0.35)
        : new THREE.Vector3((rand() - 0.5) * 0.15, 1, (rand() - 0.5) * 0.15);
    branch(new THREE.Vector3(0, -0.2, 0), lean, spec.height, spec.trunkR, 0);
  }
  return { wood: mergeGeometries(wood), leaves: mergeGeometries(leaves) };
}

/** A pine: one straight trunk, whorls of drooping branches shortening toward the top, sprays of needles on them. */
function pine(seed: number): TreeGeometry {
  const rand = rng(seed);
  const height = 8.5;
  const wood: THREE.BufferGeometry[] = [limb(new THREE.Vector3(0, -0.2, 0), UP, height, 0.28, 0.04, 8, new THREE.Vector3(), rand).geo];
  const leaves: THREE.BufferGeometry[] = [];
  const crown = new THREE.Vector3(0, height * 0.55, 0);
  const whorls = 9;
  for (let w = 0; w < whorls; w++) {
    const y = 1.6 + (w / whorls) * (height - 1.8);
    const k = 1 - w / whorls; // lower whorls reach further
    const n = 5 + Math.round(rand() * 2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + w * 0.7 + rand() * 0.4;
      const out = new THREE.Vector3(Math.cos(a), -0.25 - rand() * 0.15, Math.sin(a)).normalize();
      const len = 0.6 + k * 2.6;
      const { geo, points } = limb(new THREE.Vector3(0, y, 0), out, len, 0.06 + k * 0.05, 0.015, 4, new THREE.Vector3(0, -0.15, 0), rand);
      wood.push(geo);
      for (let p = 1; p < points.length; p++)
        for (let q = 0; q < 2; q++)
          leaves.push(card(points[p].clone().add(new THREE.Vector3(0, (rand() - 0.3) * 0.25, 0)), 0.75 + k * 0.6, crown, rand, 1.3, out));
      leaves.push(card(points.at(-1)!.clone(), 0.7 + k * 0.4, crown, rand, 1.3, out));
    }
  }
  for (let q = 0; q < 3; q++)
    leaves.push(
      card(
        new THREE.Vector3(0, height - 0.3 + q * 0.2, 0),
        0.6,
        crown,
        rand,
        1.4,
        new THREE.Vector3(Math.cos(q * 2) * 0.3, 1, Math.sin(q * 2) * 0.3),
      ),
    );
  return { wood: mergeGeometries(wood), leaves: mergeGeometries(leaves) };
}

/** Grow a tree of a style. Variants differ by seed. */
export function growTree(style: TreeStyle, variant: number): TreeGeometry {
  const seed = 101 + style * 31 + variant * 7;
  if (style === 1) return pine(seed);
  if (style === 2) return grow(BUSH, seed, 4);
  return grow(BROADLEAF, seed);
}

export const TREE_VARIANTS = 3;

/** Every tree the island grows, by style then variant: what vegetation.ts plants (grown here or in a worker). */
export function growAllTrees(): TreeGeometry[][] {
  return ([0, 1, 2] as TreeStyle[]).map((style) => Array.from({ length: TREE_VARIANTS }, (_, v) => growTree(style, v)));
}

/** A geometry as plain arrays, to send from a worker without copying (island-worker.ts). */
export interface PackedGeometry {
  attributes: Record<string, { array: Float32Array; itemSize: number; normalized: boolean }>;
  index: Uint16Array | Uint32Array | null;
}

export function packGeometry(g: THREE.BufferGeometry): PackedGeometry {
  const attributes: PackedGeometry['attributes'] = {};
  for (const [name, a] of Object.entries(g.attributes) as [string, THREE.BufferAttribute][])
    attributes[name] = { array: a.array as Float32Array, itemSize: a.itemSize, normalized: a.normalized };
  return { attributes, index: (g.index?.array as Uint16Array | Uint32Array | undefined) ?? null };
}

export function unpackGeometry(p: PackedGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(p.attributes)) g.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
  if (p.index) g.setIndex(new THREE.BufferAttribute(p.index, 1));
  return g;
}

/** The buffers in packed geometries, to hand over rather than copy. */
export const buffersOf = (ps: PackedGeometry[]): ArrayBuffer[] =>
  ps.flatMap((p) => [
    ...Object.values(p.attributes).map((a) => a.array.buffer as ArrayBuffer),
    ...(p.index ? [p.index.buffer as ArrayBuffer] : []),
  ]);
