// The being's limbs and appendages (split from builder.ts, #180): bending tubes, leaves, and each kind of appendage.
import * as THREE from 'three';
import type { Appendage } from '../../../shared/types';

// ---------- limbs ----------

/**
 * One smooth, tapering tube along +Y that can bend: tentacles, tails, antennae, horns and legs.
 * Its centerline is rebuilt from a curvature function, so it waves as one piece instead of in joints.
 */
export class Limb {
  readonly mesh: THREE.Mesh;
  readonly tip = new THREE.Vector3();
  private readonly rings: number;
  private readonly sides = 10;
  private readonly radii: number[];
  /** How fast the radius changes along the limb at each ring (per unit length): tilts its normals toward the tip. */
  private readonly taper: number[];
  private readonly pos: THREE.BufferAttribute;
  private readonly nrm: THREE.BufferAttribute;
  /** Each side's angle round a ring, as its cosine and sine, worked out once. */
  private readonly ring: Array<[number, number]>;

  constructor(
    readonly length: number,
    baseRadius: number,
    tipRadius: number,
    mat: THREE.Material,
    rings = 18,
  ) {
    this.rings = rings;
    this.radii = Array.from({ length: rings }, (_, i) => {
      const s = i / (rings - 1);
      return baseRadius + (tipRadius - baseRadius) * Math.pow(s, 0.85);
    });
    const step = length / (rings - 1);
    this.taper = this.radii.map(
      (_, i) =>
        (this.radii[Math.min(rings - 1, i + 1)] - this.radii[Math.max(0, i - 1)]) /
        ((Math.min(rings - 1, i + 1) - Math.max(0, i - 1)) * step),
    );
    this.ring = Array.from({ length: this.sides }, (_, k) => [
      Math.cos((k / this.sides) * Math.PI * 2),
      Math.sin((k / this.sides) * Math.PI * 2),
    ]);
    const n = rings * this.sides + 1; // every ring, then the tip
    this.pos = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    this.nrm = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    const index: number[] = [];
    for (let r = 0; r < rings - 1; r++)
      for (let k = 0; k < this.sides; k++) {
        const a = r * this.sides + k;
        const b = r * this.sides + ((k + 1) % this.sides);
        index.push(a, a + this.sides, b, b, a + this.sides, b + this.sides);
      }
    const last = (rings - 1) * this.sides;
    for (let k = 0; k < this.sides; k++) index.push(last + k, n - 1, last + ((k + 1) % this.sides));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.pos);
    geo.setAttribute('normal', this.nrm);
    geo.setIndex(index);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false; // it changes shape every frame
    this.bend(() => [0, 0]);
  }

  /** curve(s) gives the bend (radians per unit length) at s in 0..1, across x and across z. */
  bend(curve: (s: number) => [number, number]): void {
    const p = new THREE.Vector3();
    const d = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    const bin = new THREE.Vector3();
    const up = new THREE.Vector3(0, 0, 1);
    const side = new THREE.Vector3(1, 0, 0);
    const ds = 1 / (this.rings - 1);
    let ax = 0;
    let az = 0;
    const arr = this.pos.array as Float32Array;
    const nor = this.nrm.array as Float32Array;
    for (let r = 0; r < this.rings; r++) {
      if (r > 0) {
        const [kx, kz] = curve((r - 0.5) * ds);
        ax += kx * ds;
        az += kz * ds;
        p.addScaledVector(d, this.length * ds);
      }
      d.set(-Math.sin(ax) * Math.cos(az), Math.cos(ax) * Math.cos(az), Math.sin(az)).normalize();
      nrm.crossVectors(d, Math.abs(d.z) < 0.9 ? up : side).normalize();
      bin.crossVectors(d, nrm);
      const rad = this.radii[r];
      // The surface's normal is straight out from the centerline, tipped forward as far as the limb narrows (#249:
      // written directly; computeVertexNormals on every limb, every frame, was most of a phone's frame). Stored
      // pointing in, as the triangles wind: limbs are drawn double-sided, which turns them out where it is seen.
      const lean = -this.taper[r];
      const tilt = 1 / Math.sqrt(1 + lean * lean);
      for (let k = 0; k < this.sides; k++) {
        const [cos, sin] = this.ring[k];
        const ox = cos * nrm.x + sin * bin.x;
        const oy = cos * nrm.y + sin * bin.y;
        const oz = cos * nrm.z + sin * bin.z;
        const i = (r * this.sides + k) * 3;
        arr[i] = p.x + rad * ox;
        arr[i + 1] = p.y + rad * oy;
        arr[i + 2] = p.z + rad * oz;
        nor[i] = -(ox + lean * d.x) * tilt;
        nor[i + 1] = -(oy + lean * d.y) * tilt;
        nor[i + 2] = -(oz + lean * d.z) * tilt;
      }
    }
    // A rounded tip, just past the last ring.
    this.tip.copy(p).addScaledVector(d, this.radii[this.rings - 1] * 0.9);
    const t = this.rings * this.sides * 3;
    arr[t] = this.tip.x;
    arr[t + 1] = this.tip.y;
    arr[t + 2] = this.tip.z;
    nor[t] = -d.x;
    nor[t + 1] = -d.y;
    nor[t + 2] = -d.z;
    this.pos.needsUpdate = true;
    this.nrm.needsUpdate = true;
  }
}

/**
 * A thin curved leaf of a shape, along +Y: petals, fins and wings.
 * width(v) gives its half-width at v in 0..1; cup curls its edges forward.
 */
export function leafGeometry(width: (v: number) => number, cup: number, curl: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1, 12, 20);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) * 2; // -1..1 across
    const v = p.getY(i) + 0.5; // 0..1 along
    const w = width(v);
    p.setXYZ(i, u * w, v, cup * u * u * w + curl * v * v);
  }
  g.computeVertexNormals();
  return g;
}

export interface Part {
  obj: THREE.Object3D;
  kind: Appendage['kind'];
  phase: number;
  side: number; // -1 / 1 for mirrored parts
  base: THREE.Euler;
  limb?: Limb;
  bulb?: THREE.Object3D; // follows the limb's tip
}

export function appendage(
  kind: Appendage['kind'],
  len: number,
  mat: THREE.Material,
  flat: THREE.Material,
): { obj: THREE.Object3D; limb?: Limb; bulb?: THREE.Object3D } {
  // Every appendage is built pointing along +Y from its attachment point.
  switch (kind) {
    case 'wing': {
      const m = new THREE.Mesh(
        leafGeometry((v) => Math.pow(Math.sin(Math.PI * v), 0.6) * 0.42 * (1 - 0.25 * v), 0.08, 0.12),
        flat,
      );
      m.scale.setScalar(len);
      return { obj: m };
    }
    case 'fin': {
      const m = new THREE.Mesh(
        leafGeometry((v) => Math.pow(1 - v, 0.8) * Math.min(1, v * 6) * 0.32, 0.05, -0.18),
        flat,
      );
      m.scale.setScalar(len * 0.9);
      return { obj: m };
    }
    case 'petal': {
      // Wide where it leaves the body, so it reads as growing from it rather than floating beside it.
      const m = new THREE.Mesh(
        leafGeometry((v) => Math.pow(Math.sin(Math.PI * (0.18 + 0.82 * v)), 0.8) * 0.27 * (1 - 0.45 * v), 0.5, 0.2),
        flat,
      );
      m.scale.setScalar(len * 0.85);
      return { obj: m };
    }
    case 'horn': {
      const limb = new Limb(len * 0.6, 0.075, 0.004, mat, 12);
      limb.bend(() => [0, -0.9]); // curving back
      return { obj: limb.mesh };
    }
    case 'antenna': {
      const g = new THREE.Group();
      const limb = new Limb(len * 0.7, 0.02, 0.012, mat, 14);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), mat);
      bulb.castShadow = true;
      g.add(limb.mesh, bulb);
      return { obj: g, limb, bulb };
    }
    case 'leg': {
      const g = new THREE.Group();
      const limb = new Limb(len * 0.6, 0.042, 0.03, mat, 10);
      const foot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10).scale(1, 0.7, 1.3), mat);
      foot.castShadow = true;
      g.add(limb.mesh, foot);
      return { obj: g, limb, bulb: foot };
    }
    case 'tentacle':
    case 'tail': {
      const tail = kind === 'tail';
      const limb = new Limb(len * (tail ? 0.9 : 0.75), tail ? 0.08 : 0.06, tail ? 0.012 : 0.008, mat, 20);
      return { obj: limb.mesh, limb };
    }
  }
}
