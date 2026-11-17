// Builds a Three.js creature from the being's self-chosen BodySpec.
import * as THREE from 'three';
import type { Appendage, BodySpec } from '../../../shared/types';

export interface Creature {
  group: THREE.Group; // positioned by the caller
  body: THREE.Group; // inner group animated by locomotion (bob, roll, squash)
  /** t: seconds; moving: currently traveling. */
  update(t: number, moving: boolean): void;
  /** Height (above ground) at which the creature's center rides. */
  rideHeight: number;
  dispose(): void;
}

interface AnimatedPart {
  obj: THREE.Object3D;
  kind: Appendage['kind'];
  phase: number;
  side: number; // -1 / 1 for mirrored parts
  base: THREE.Euler;
  chain?: THREE.Object3D[]; // tentacle/tail segments
}

function surfaceMaterial(spec: BodySpec, color: string): THREE.Material {
  const c = new THREE.Color(color);
  switch (spec.material) {
    case 'glossy':
      return new THREE.MeshStandardMaterial({ color: c, roughness: 0.15, metalness: 0.05 });
    case 'metallic':
      return new THREE.MeshStandardMaterial({ color: c, roughness: 0.3, metalness: 0.9 });
    case 'glass':
      return new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.05, transmission: 0.85, thickness: 0.6, ior: 1.4, transparent: true });
    case 'fuzzy':
      return new THREE.MeshStandardMaterial({ color: c, roughness: 1, metalness: 0, flatShading: true });
    default:
      return new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0 });
  }
}

function coreGeometry(shape: BodySpec['core']['shape']): THREE.BufferGeometry {
  switch (shape) {
    case 'capsule':
      return new THREE.CapsuleGeometry(0.35, 0.5, 6, 16).rotateX(Math.PI / 2);
    case 'crystal':
      return new THREE.OctahedronGeometry(0.55, 0).scale(0.8, 1.2, 0.8);
    case 'torus':
      return new THREE.TorusGeometry(0.38, 0.17, 12, 28);
    case 'blob': {
      const g = new THREE.IcosahedronGeometry(0.5, 3);
      const p = g.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = 1 + 0.12 * Math.sin(v.x * 7) * Math.cos(v.y * 5) + 0.08 * Math.sin(v.z * 9);
        v.multiplyScalar(n);
        p.setXYZ(i, v.x, v.y, v.z);
      }
      g.computeVertexNormals();
      return g;
    }
    case 'cube':
      return new THREE.BoxGeometry(0.8, 0.8, 0.8, 2, 2, 2);
    case 'cone':
      return new THREE.ConeGeometry(0.45, 0.9, 20).rotateX(Math.PI / 2);
    default:
      return new THREE.SphereGeometry(0.5, 24, 16);
  }
}

/** Deterministic pseudo-random from a string, so the same spec always looks the same. */
function seeded(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function appendageMesh(kind: Appendage['kind'], len: number, mat: THREE.Material): { obj: THREE.Object3D; chain?: THREE.Object3D[] } {
  // Every appendage is built pointing along +Y from its attachment point.
  switch (kind) {
    case 'wing': {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8).scale(0.12, 1, 0.45).translate(0, 0.5, 0), mat);
      m.scale.setScalar(len);
      return { obj: m };
    }
    case 'fin': {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.25, 1, 3).scale(0.25, 1, 1).translate(0, 0.5, 0), mat);
      m.scale.setScalar(len);
      return { obj: m };
    }
    case 'horn': {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.08, 1, 10).translate(0, 0.5, 0), mat);
      m.scale.setScalar(len * 0.6);
      return { obj: m };
    }
    case 'antenna': {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.02, 1, 6).translate(0, 0.5, 0), mat));
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat);
      tip.position.y = 1;
      g.add(tip);
      g.scale.setScalar(len * 0.7);
      return { obj: g };
    }
    case 'petal': {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8).scale(0.3, 1, 0.06).translate(0, 0.5, 0), mat);
      m.scale.setScalar(len * 0.8);
      return { obj: m };
    }
    case 'leg': {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.03, 1, 8).translate(0, 0.5, 0), mat));
      g.scale.setScalar(len * 0.6);
      return { obj: g };
    }
    case 'tentacle':
    case 'tail': {
      // A chain of tapering segments, each a child of the previous, so they can wave.
      const segs = 5;
      const root = new THREE.Group();
      const chain: THREE.Object3D[] = [];
      let parent: THREE.Object3D = root;
      const segLen = (len * (kind === 'tail' ? 0.9 : 0.7)) / segs;
      for (let i = 0; i < segs; i++) {
        const r = 0.06 * (1 - i / (segs + 1)) * (kind === 'tail' ? 1.3 : 1);
        const joint = new THREE.Group();
        joint.add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.8, r, segLen, 8).translate(0, segLen / 2, 0), mat));
        if (i > 0) joint.position.y = segLen;
        parent.add(joint);
        chain.push(joint);
        parent = joint;
      }
      return { obj: root, chain };
    }
  }
}

export function buildCreature(spec: BodySpec): Creature {
  const rand = seeded(JSON.stringify(spec));
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const primary = surfaceMaterial(spec, spec.palette.primary);
  const secondary = surfaceMaterial(spec, spec.palette.secondary);
  const glow = new THREE.MeshStandardMaterial({
    color: spec.palette.glow,
    emissive: new THREE.Color(spec.palette.glow),
    emissiveIntensity: 1.5,
    roughness: 0.6,
  });
  const glowParts: THREE.Mesh[] = [];

  // ----- core segments, chained toward -Z (the front is +Z) -----
  const coreGeo = coreGeometry(spec.core.shape);
  const segments: THREE.Mesh[] = [];
  let z = 0;
  let scale = 1;
  for (let i = 0; i < spec.core.segments; i++) {
    const m = new THREE.Mesh(coreGeo, i % 2 === 0 ? primary : secondary);
    m.scale.setScalar(scale);
    m.position.z = z;
    m.castShadow = true;
    body.add(m);
    segments.push(m);
    const next = scale * spec.core.segmentTaper;
    z -= (scale + next) * 0.42;
    scale = next;
  }
  const head = segments[0];
  const length = Math.abs(z);

  // ----- glow pattern -----
  if (spec.glowPattern === 'pulse') {
    for (const s of segments) {
      const m = s.material as THREE.MeshStandardMaterial;
      if ('emissive' in m) {
        m.emissive = new THREE.Color(spec.palette.glow);
        m.emissiveIntensity = 0.3;
      }
    }
  } else if (spec.glowPattern === 'spots') {
    for (const s of segments) {
      const n = 4 + Math.floor(rand() * 5);
      for (let i = 0; i < n; i++) {
        const dir = new THREE.Vector3(rand() - 0.5, rand() * 0.8, rand() - 0.5).normalize();
        const spot = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), glow);
        spot.position.copy(dir.multiplyScalar(0.47 * s.scale.x)).add(s.position);
        body.add(spot);
        glowParts.push(spot);
      }
    }
  } else if (spec.glowPattern === 'stripes') {
    for (const s of segments) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5 * s.scale.x, 0.025, 6, 32), glow);
      ring.position.copy(s.position);
      body.add(ring);
      glowParts.push(ring);
    }
  } else if (spec.glowPattern === 'veins') {
    for (const s of segments) {
      for (let i = 0; i < 3; i++) {
        const pts = Array.from({ length: 5 }, (_, k) => {
          const a = rand() * Math.PI * 2;
          const y = -0.4 + k * 0.2;
          const r = Math.sqrt(Math.max(0, 0.25 - y * y)) + 0.01;
          return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(s.scale.x).add(s.position);
        });
        const vein = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.012, 4), glow);
        body.add(vein);
        glowParts.push(vein);
      }
    }
  }

  // ----- eyes on the front of the head -----
  const eyeWhite = new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.3 });
  const pupil = new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.2 });
  for (let i = 0; i < spec.eyes.count; i++) {
    const spread = spec.eyes.count === 1 ? 0 : (i / (spec.eyes.count - 1) - 0.5) * 1.4;
    const row = spec.eyes.count > 4 ? (i % 2) * 0.18 : 0;
    const dir = new THREE.Vector3(Math.sin(spread), 0.25 + row, Math.cos(spread)).normalize();
    const eye = new THREE.Mesh(new THREE.SphereGeometry(spec.eyes.size, 12, 10), eyeWhite);
    eye.position.copy(dir.multiplyScalar(0.48 * head.scale.x));
    const p = new THREE.Mesh(new THREE.SphereGeometry(spec.eyes.size * 0.5, 10, 8), pupil);
    p.position.z = spec.eyes.size * 0.62;
    eye.add(p);
    eye.lookAt(eye.position.clone().multiplyScalar(3));
    body.add(eye);
  }

  // ----- appendages -----
  const parts: AnimatedPart[] = [];
  const midZ = -length / 2;
  const r = 0.45; // attach radius
  for (const a of spec.appendages) {
    const mat = a.kind === 'antenna' || a.kind === 'horn' ? secondary : a.kind === 'petal' ? glow : secondary;
    for (let i = 0; i < a.count; i++) {
      const { obj, chain } = appendageMesh(a.kind, a.length, mat);
      const holder = new THREE.Group();
      holder.add(obj);
      const f = a.count === 1 ? 0.5 : i / (a.count - 1);
      let side = 1;
      switch (a.placement) {
        case 'top':
          holder.position.set((f - 0.5) * 0.5, r, midZ + (f - 0.5) * length * 0.5);
          holder.rotation.set(-0.3, 0, (f - 0.5) * 0.8);
          break;
        case 'bottom':
          side = i % 2 === 0 ? 1 : -1;
          holder.position.set(side * 0.22, -r * 0.8, -Math.floor(i / 2) * 0.35 * Math.max(1, length / Math.max(1, a.count / 2)));
          holder.rotation.set(0, 0, Math.PI + side * 0.25);
          break;
        case 'sides': {
          side = i % 2 === 0 ? 1 : -1;
          const k = Math.floor(i / 2);
          const pairs = Math.ceil(a.count / 2);
          holder.position.set(side * r, 0.05, -(pairs > 1 ? (k / (pairs - 1)) * length : length * 0.3));
          holder.rotation.set(0, 0, -side * 1.2);
          break;
        }
        case 'back':
          holder.position.set((f - 0.5) * 0.4, 0, z + 0.15);
          holder.rotation.set(-Math.PI / 2 - 0.2, 0, (f - 0.5) * 0.9);
          break;
        case 'front':
          holder.position.set((f - 0.5) * 0.4, 0.1, r);
          holder.rotation.set(Math.PI / 2 - 0.4, 0, (f - 0.5) * 0.6);
          break;
        case 'around': {
          const ang = (i / a.count) * Math.PI * 2;
          holder.position.set(Math.cos(ang) * r, 0, midZ + Math.sin(ang) * r);
          holder.rotation.set(Math.sin(ang) * 1.3, 0, -Math.cos(ang) * 1.3);
          break;
        }
      }
      body.add(holder);
      parts.push({ obj: holder, kind: a.kind, phase: rand() * Math.PI * 2, side, base: holder.rotation.clone(), chain });
    }
  }

  // Center the body on its own length and scale to chosen size.
  body.position.z = length / 2;
  // The body system is unit-sized; the world is built at a larger scale.
  const WORLD_SCALE = 2.2;
  const sizeScale = spec.core.size * WORLD_SCALE;
  group.scale.setScalar(sizeScale);

  const hasLegs = spec.appendages.some((a) => a.kind === 'leg' && a.placement === 'bottom');
  const baseHeights: Record<BodySpec['locomotion'], number> = { fly: 3.2, float: 1.4, swim: 0.9, hop: 0.5, crawl: 0.5, roll: 0.5 };
  const rideHeight = (baseHeights[spec.locomotion] + (hasLegs ? 0.5 : 0)) * Math.max(0.7, spec.core.size) * WORLD_SCALE;

  const update = (t: number, moving: boolean) => {
    const L = spec.locomotion;
    // whole-body motion
    body.position.y = 0;
    body.rotation.set(0, 0, 0);
    body.scale.set(1, 1, 1);
    if (L === 'fly') body.position.y = Math.sin(t * 2) * 0.15;
    if (L === 'float') body.position.y = Math.sin(t * 0.9) * 0.25;
    if (L === 'swim') {
      body.rotation.y = Math.sin(t * 3) * (moving ? 0.25 : 0.08);
      body.position.y = Math.sin(t * 1.5) * 0.1;
    }
    if (L === 'hop' && moving) body.position.y = Math.abs(Math.sin(t * 5)) * 0.9;
    if (L === 'crawl') {
      const s = moving ? Math.sin(t * 6) * 0.06 : Math.sin(t * 1.5) * 0.02;
      body.scale.set(1 - s, 1 + s, 1 + s);
    }
    if (L === 'roll' && moving) body.rotation.x = t * 4;

    // appendage motion
    const speed = moving ? 1 : 0.35;
    for (const p of parts) {
      const w = t * (moving ? 9 : 3) + p.phase;
      p.obj.rotation.copy(p.base);
      switch (p.kind) {
        case 'wing':
          p.obj.rotation.z += p.side * Math.sin(w * (L === 'fly' ? 1.4 : 0.6)) * (L === 'fly' ? 0.7 : 0.25);
          break;
        case 'fin':
        case 'petal':
          p.obj.rotation.x += Math.sin(w * 0.6) * 0.25 * speed;
          break;
        case 'leg':
          p.obj.rotation.x += moving ? Math.sin(w + (p.side > 0 ? 0 : Math.PI)) * 0.5 : 0;
          break;
        case 'antenna':
          p.obj.rotation.x += Math.sin(t * 2.3 + p.phase) * 0.12;
          break;
        default:
          break;
      }
      if (p.chain) p.chain.forEach((j, k) => (j.rotation.z = Math.sin(t * (moving ? 5 : 2) + p.phase - k * 0.6) * 0.25));
    }

    // glow
    const g = 1.2 + Math.sin(t * 2) * 0.6;
    glow.emissiveIntensity = g;
    if (spec.glowPattern === 'pulse') {
      for (const s of segments) {
        const m = s.material as THREE.MeshStandardMaterial;
        if ('emissiveIntensity' in m) m.emissiveIntensity = 0.15 + (Math.sin(t * 1.6) + 1) * 0.3;
      }
    }
  };

  const dispose = () => {
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const m of [primary, secondary, glow, eyeWhite, pupil]) m.dispose();
  };

  return { group, body, update, rideHeight, dispose };
}
