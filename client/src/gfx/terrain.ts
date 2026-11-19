// The island: rolling ground that flattens around places, paths worn into it, a beach, and the sea.
import * as THREE from 'three';
import { fbm, noise2, smoothstep } from './noise';
import { coastOffset, PlaceLayout } from './layout';
import { groundGrain, noiseNormal } from './textures';

export { COAST_REACH, coastOffset, ISLAND_R } from './layout';

const SIZE = 150; // the ground (and seabed) is a square this wide
const SEG = 300;
export const SEA_LEVEL = -0.28;

/** Everything the ground shape depends on: where places are and where paths run. */
export class Ground extends PlaceLayout {
  /** Ground height at a point. Places and paths sit on flat ground at y≈0. */
  heightAt(x: number, z: number): number {
    const r = Math.hypot(x, z) - coastOffset(x, z);
    let h = (fbm(x * 0.03 + 3, z * 0.03 - 7, 4) - 0.42) * 4.2;
    h = Math.max(h, 0.02); // inland ground stays above the sea
    const flatPlace = smoothstep(7, 15, this.nearestPlace(x, z).d);
    const pd = this.pathDist(x, z);
    const flatPath = smoothstep(1.2, 5, pd);
    h *= Math.min(flatPlace, flatPath);
    h -= 0.07 * (1 - smoothstep(0.5, 1.1, pd)); // paths are worn slightly into the ground
    // The shore: down to the beach, then the sea floor.
    h = h * (1 - smoothstep(42, 49, r)) - smoothstep(46, 54, r) * 0.55 - smoothstep(53, 72, r) * 4;
    return h;
  }

  colorAt(x: number, z: number, h: number, out: THREE.Color): THREE.Color {
    const r = Math.hypot(x, z) - coastOffset(x, z);
    const n = fbm(x * 0.08, z * 0.08, 3);
    const n2 = noise2(x * 0.5, z * 0.5);
    // Grass, with drier patches and darker hollows.
    out.setRGB(0.36, 0.5, 0.24).lerp(C.grass2, n).lerp(C.dry, smoothstep(0.55, 0.8, fbm(x * 0.02 + 9, z * 0.02, 3)) * 0.6);
    out.multiplyScalar(0.86 + Math.min(0.2, Math.max(-0.1, h * 0.08)) + n2 * 0.08);
    // The ground of each place.
    const { d, place } = this.nearestPlace(x, z);
    if (place) {
      const k = 1 - smoothstep(4.5, 7.5 + n * 1.5, d);
      if (k > 0) {
        const g = place.founded ? place.ground ?? 'grass' : 'trodden';
        const c = GROUND_COLOR[g] ?? GROUND_COLOR.trodden;
        tmp.copy(c);
        if (g === 'stone') tmp.multiplyScalar(0.85 + (noise2(x * 1.6, z * 1.6) > 0.5 ? 0.18 : 0));
        if (g === 'meadow') tmp.lerp(n2 > 0.82 ? C.flowerA : n2 < 0.12 ? C.flowerB : tmp, 0.7);
        out.lerp(tmp, k * (g === 'trodden' ? 0.45 : 0.9));
      }
    }
    // Paths: packed earth with a softer edge.
    const pd = this.pathDist(x, z);
    out.lerp(C.path, (1 - smoothstep(0.55, 1.25, pd)) * 0.92);
    // Beach, then the sea floor getting darker with depth.
    out.lerp(C.sand, smoothstep(43.5, 47.5 + n * 1.5, r));
    if (h < SEA_LEVEL) out.lerp(C.deep, smoothstep(0, 3.5, SEA_LEVEL - h));
    return out;
  }
}

const C = {
  grass2: new THREE.Color('#7d9a4a'),
  dry: new THREE.Color('#a8a564'),
  path: new THREE.Color('#b39a72'),
  sand: new THREE.Color('#e2d1a6'),
  deep: new THREE.Color('#2e5e66'),
  flowerA: new THREE.Color('#e8d36a'),
  flowerB: new THREE.Color('#d98bb0'),
};
const GROUND_COLOR: Record<string, THREE.Color> = {
  trodden: new THREE.Color('#a0976a'),
  grass: new THREE.Color('#6f8f45'),
  meadow: new THREE.Color('#8fae55'),
  sand: new THREE.Color('#dcc89c'),
  stone: new THREE.Color('#a29d92'),
  moss: new THREE.Color('#5a7c3c'),
  pond: new THREE.Color('#c9b98e'),
};
const tmp = new THREE.Color();

export interface Terrain {
  mesh: THREE.Mesh;
  sea: THREE.Mesh;
  foam: THREE.Mesh;
  rebuild(): void;
  update(t: number): void;
}

const SEA = {
  shallow: new THREE.Color('#4fb3ad'), // turquoise over the sand
  sea: new THREE.Color('#2f7f95'), // the island's sea
  deep: new THREE.Color('#1d587a'), // open water, out toward the horizon
};

/**
 * The sea's surface: a disc with its rings packed close around the island, where colour changes, and spread out
 * toward the horizon. Each vertex is coloured by the depth of water below it.
 */
/** How see-through the sea is at a distance from the middle: clear enough over the shallows for the sand to show,
 * then opaque well before the square seabed ends, so its corners never show through as pale wedges. */
export function seaAlpha(r: number): number {
  return SEA_CLARITY + (1 - SEA_CLARITY) * smoothstep(60, SIZE / 2 - 2, r);
}
const SEA_CLARITY = 0.82;

export function seaGeometry(ground: Ground, radius = 600): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.01, 1, 160, 56);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 4);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x0 = pos.getX(i);
    const y0 = pos.getY(i);
    const u = Math.hypot(x0, y0);
    const r = radius * Math.pow(u, 2.4);
    const x = u ? (x0 / u) * r : 0;
    const y = u ? (y0 / u) * r : 0;
    pos.setXYZ(i, x, y, 0);
    const z = -y; // where this vertex lands once the disc is laid flat
    const depth = SEA_LEVEL - ground.heightAt(x, z);
    c.copy(SEA.shallow).lerp(SEA.sea, smoothstep(0.1, 1.6, depth)).lerp(SEA.deep, smoothstep(70, 220, r));
    col.set([c.r, c.g, c.b, seaAlpha(r)], i * 4);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 4)); // with alpha: the vertex colours carry the sea's clarity
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

/** A thin band around the coast, inner edge at the waterline, outer edge a little out to sea. */
export function foamBand(segments = 360, inner = 50.2, outer = 51.6): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const x = Math.cos(a);
    const z = Math.sin(a);
    const o = coastOffset(x, z);
    pos.push(x * (inner + o), 0, z * (inner + o), x * (outer + o), 0, z * (outer + o));
    if (i < segments) {
      const k = i * 2;
      index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); // facing up
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

export function buildTerrain(ground: Ground): Terrain {
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG).rotateX(-Math.PI / 2);
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
  const grain = groundGrain();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, map: grain, roughness: 1 }));
  mesh.receiveShadow = true;

  const rebuild = () => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute;
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = ground.heightAt(x, z);
      pos.setY(i, h);
      ground.colorAt(x, z, h, c);
      col.setXYZ(i, c.r, c.g, c.b);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  };
  rebuild();

  // The sea: reflective, slightly see-through so the shallows show the sand below. Two layers of ripples at
  // unrelated scales, drifting different ways, so neither one's repeat shows; coloured by its depth.
  const ripples = noiseNormal(4, 1.6, 256).clone();
  ripples.wrapS = ripples.wrapT = THREE.RepeatWrapping;
  ripples.repeat.set(23, 23);
  ripples.needsUpdate = true;
  const chop = noiseNormal(7, 1.2, 256).clone();
  chop.wrapS = chop.wrapT = THREE.RepeatWrapping;
  chop.repeat.set(71, 71);
  chop.rotation = 0.7;
  chop.needsUpdate = true;
  const sea = new THREE.Mesh(
    seaGeometry(ground),
    new THREE.MeshPhysicalMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.16,
      metalness: 0,
      transparent: true, // how much, per vertex: seaAlpha
      normalMap: ripples,
      normalScale: new THREE.Vector2(0.3, 0.3),
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      clearcoatNormalMap: chop,
      clearcoatNormalScale: new THREE.Vector2(0.25, 0.25),
      envMapIntensity: 1.1,
    }),
  );
  sea.position.y = SEA_LEVEL;
  sea.receiveShadow = true;

  // A soft band of foam where the water meets the shore, following the coast round its headlands and coves.
  const foamMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false });
  const foam = new THREE.Mesh(foamBand(), foamMat);
  foam.position.y = SEA_LEVEL + 0.03;

  const update = (t: number) => {
    ripples.offset.set(t * 0.004, t * 0.0025);
    chop.offset.set(-t * 0.006, t * 0.004);
    foamMat.opacity = 0.22 + Math.sin(t * 0.8) * 0.1;
    foam.scale.setScalar(1 + Math.sin(t * 0.8) * 0.006);
  };
  return { mesh, sea, foam, rebuild, update };
}
