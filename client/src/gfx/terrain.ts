// The island: rolling ground that flattens around places, paths worn into it, a beach, and the sea.
import * as THREE from 'three';
import { fbm, noise2, smoothstep } from './noise';
import { coastOffset, ISLAND_RADIUS as R, PlaceLayout, SEABED } from './layout';
import { groundGrain } from './textures';
import { seaMaterial, type SeaLight } from './water';
import { withCloudShadows } from './cloud-shadow';
import { addSeason } from './season';

export { COAST_REACH, coastOffset, ISLAND_R, ISLAND_RADIUS } from './layout';

// Every distance below is the island's radius R (shared/map.ts) plus or minus a little, so the shore moves with the map.
const SIZE = SEABED; // the ground (and seabed) is a square this wide
const SEG = Math.round(SIZE * 1.8);
export const SEA_LEVEL = -0.28;

/** The island's broad shape: a low dome rising inland with a few soft rises, easing down to the beach. */
export function landAt(x: number, z: number): number {
  const r = Math.hypot(x, z) - coastOffset(x, z);
  const rises = Math.max(0, fbm(x * 0.024 + 11, z * 0.024 - 4, 3) - 0.38) * 7;
  const dome = 1.6 * (1 - smoothstep(6, R - 6, r));
  return (dome + rises) * (1 - smoothstep(R - 14, R - 2, r));
}

/** The sea floor past the beach, where the land above is scaled to nothing: it depends only on the distance out.
 * Must match the end of heightAt for r >= R + 3. */
function seaFloor(r: number): number {
  return -smoothstep(R - 2, R + 8, r) * 0.6 - smoothstep(R + 7, R + 26, r) * 4;
}

/** Everything the ground shape depends on: where places are and where paths run. */
export class Ground extends PlaceLayout {
  /** The level a place's ground is laid at: the land at its middle. Its landmark stands on it. */
  placeHeight(x: number, z: number): number {
    return landAt(x, z);
  }

  /**
   * Ground height at a point. Each place sits on level ground at its own height; paths run over the land's broad
   * shape; the small hills and hollows between them are smoothed away near both.
   */
  heightAt(x: number, z: number): number {
    const r = Math.hypot(x, z) - coastOffset(x, z);
    // Past the beach only the sea floor's slope is left (the land above is scaled to nothing below), so skip working
    // out places, paths and hills there (#249): that is over half of the seabed square, and of the sea's depth map.
    if (r >= R + 3) return seaFloor(r);
    // Level ground round each place, blended where two places are near each other so the ground never jumps.
    let weight = 0;
    let level = 0;
    let flatPlace = 1;
    for (const p of this.places) {
      if ((x - p.x) ** 2 + (z - p.z) ** 2 > 226) continue; // a cheap first test; hypot is slow
      const d = Math.hypot(x - p.x, z - p.z);
      if (d >= 15) continue;
      const k = 1 - smoothstep(7, 15, d);
      // The nearer place wins by far, so a place's own level holds right across its ground.
      const w = k * Math.exp(-1.5 * d);
      weight += w;
      level += w * landAt(p.x, p.z);
      flatPlace = Math.min(flatPlace, 1 - k);
    }
    const land = landAt(x, z);
    const base = weight > 0 ? land + (level / weight - land) * (1 - flatPlace) : land;
    let hills = Math.max(0, fbm(x * 0.05 + 3, z * 0.05 - 7, 4) - 0.4) * 5;
    const pd = this.pathDist(x, z);
    hills *= Math.min(flatPlace, smoothstep(1.2, 6, pd));
    let h = base + hills + 0.02; // inland ground stays above the sea
    h -= 0.07 * (1 - smoothstep(0.5, 1.1, pd)); // paths are worn slightly into the ground
    // The shore: down a sloping beach, then the sea floor.
    return h * (1 - smoothstep(R - 4, R + 3, r)) - smoothstep(R - 2, R + 8, r) * 0.6 - smoothstep(R + 7, R + 26, r) * 4;
  }

  /** The ground's colour at a point, at height h, on a slope (rise over run). */
  colorAt(x: number, z: number, h: number, out: THREE.Color, slope = 0): THREE.Color {
    const r = Math.hypot(x, z) - coastOffset(x, z);
    const n = fbm(x * 0.08, z * 0.08, 3);
    const n2 = noise2(x * 0.5, z * 0.5);
    // Meadow grass in broad drifts of lusher and paler green, darker clover in patches, drier ground here and there.
    out
      .copy(C.lush)
      .lerp(C.meadow, fbm(x * 0.035 - 6, z * 0.035 + 2, 3))
      .lerp(C.pale, smoothstep(0.5, 0.75, n) * 0.5);
    out.lerp(C.clover, smoothstep(0.6, 0.72, fbm(x * 0.11 + 40, z * 0.11, 2)) * 0.55);
    out.lerp(C.dry, smoothstep(0.58, 0.8, fbm(x * 0.02 + 9, z * 0.02, 3)) * 0.55);
    // Tops of rises catch more light than the hollows; slopes show bare earth.
    out.multiplyScalar(0.9 + Math.min(0.12, Math.max(-0.08, (h - this.placeHeight(x, z)) * 0.05)) + (n2 - 0.5) * 0.1);
    out.lerp(C.earth, smoothstep(0.3, 0.7, slope) * 0.55);
    // The ground of each place.
    const { d, place } = this.nearestPlace(x, z);
    if (place) {
      const k = 1 - smoothstep(4.5, 7.5 + n * 1.5, d);
      if (k > 0) {
        const g = place.founded ? (place.ground ?? 'grass') : 'trodden';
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
    // Dune grass, then the beach, damp and darker toward the water, then the sea floor darkening with depth.
    out.lerp(C.dune, smoothstep(R - 5.5, R - 2.5 + n * 1.5, r) * 0.7);
    out.lerp(C.sand, smoothstep(R - 2.5, R + 0.5 + n * 1.5, r));
    out.lerp(C.wet, (1 - smoothstep(SEA_LEVEL + 0.02, SEA_LEVEL + 0.2, h)) * smoothstep(R - 2, R + 1, r) * 0.7);
    if (h < SEA_LEVEL) out.lerp(C.deep, smoothstep(0, 3.5, SEA_LEVEL - h));
    return out;
  }
}

const C = {
  lush: new THREE.Color('#4c7a32'),
  meadow: new THREE.Color('#79a046'),
  pale: new THREE.Color('#9fb45c'),
  clover: new THREE.Color('#3a6a2c'),
  dry: new THREE.Color('#b3a965'),
  earth: new THREE.Color('#8a7150'),
  dune: new THREE.Color('#b9b47a'),
  wet: new THREE.Color('#b59f78'),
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
  rebuild(): void;
  update(t: number, light: SeaLight): void;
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
  return SEA_CLARITY + (1 - SEA_CLARITY) * smoothstep(R + 14, SIZE / 2 - 2, r);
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
    c.copy(SEA.shallow)
      .lerp(SEA.sea, smoothstep(0.1, 1.6, depth))
      .lerp(SEA.deep, smoothstep(R + 24, R + 174, r));
    col.set([c.r, c.g, c.b, seaAlpha(r)], i * 4);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 4)); // with alpha: the vertex colours carry the sea's clarity
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

export function buildTerrain(ground: Ground): Terrain {
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG).rotateX(-Math.PI / 2);
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
  const grain = groundGrain();
  const groundMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: grain, roughness: 1 });
  withCloudShadows(groundMat);
  addSeason(groundMat, 0.85);
  const mesh = new THREE.Mesh(geo, groundMat);
  mesh.receiveShadow = true;

  const rebuild = () => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute;
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) pos.setY(i, ground.heightAt(pos.getX(i), pos.getZ(i)));
    const row = SEG + 1;
    const step = SIZE / SEG;
    const hAt = (i: number, j: number) => pos.getY(Math.min(SEG, Math.max(0, j)) * row + Math.min(SEG, Math.max(0, i)));
    for (let j = 0; j <= SEG; j++) {
      for (let i = 0; i <= SEG; i++) {
        const k = j * row + i;
        const slope = Math.hypot(hAt(i + 1, j) - hAt(i - 1, j), hAt(i, j + 1) - hAt(i, j - 1)) / (2 * step);
        ground.colorAt(pos.getX(k), pos.getZ(k), pos.getY(k), c, slope);
        col.setXYZ(k, c.r, c.g, c.b);
      }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  };
  rebuild();

  // The sea: a water shader coloured by the depth below it, with foam along the shore (see water.ts).
  const water = seaMaterial();
  water.setDepth(ground, SEA_LEVEL);
  const sea = new THREE.Mesh(seaGeometry(ground), water.material);
  sea.position.y = SEA_LEVEL;

  const update = (t: number, light: SeaLight) => water.update(t, light);
  return { mesh, sea, rebuild, update };
}
