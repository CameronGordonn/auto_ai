// The island: rolling ground that flattens around places, paths worn into it, a beach, and the sea.
import * as THREE from 'three';
import { smoothstep } from './noise';
import { ISLAND_RADIUS as R, SEABED } from './layout';
import type { Location } from '../../../shared/types';
import { Ground, groundArrays, SEA_LEVEL, type GroundArrays } from './ground';
import { offThread } from './off-thread';
import { groundGrain } from './textures';
import { seaMaterial, type SeaLight } from './water';
import { withCloudShadows } from './cloud-shadow';
import { addSeason } from './season';

export { COAST_REACH, coastOffset, ISLAND_R, ISLAND_RADIUS } from './layout';
export { Ground, landAt, SEA_LEVEL } from './ground';

// Every distance below is the island's radius R (shared/map.ts) plus or minus a little, so the shore moves with the map.
const SIZE = SEABED; // the ground (and seabed) is a square this wide
const SEG = Math.round(SIZE * 1.8);

export interface Terrain {
  mesh: THREE.Mesh;
  sea: THREE.Mesh;
  /** Work out the ground's shape and colour again, here and now (after places or paths change). */
  rebuild(): void;
  /** Lay heights and colours worked out elsewhere (groundOffThread) onto the mesh. */
  shape(a: GroundArrays): void;
  /** After `buildTerrain(ground, true)`: lay on the worker's results (and the sea's depth map), or, given null, work
   * them out here. */
  finish(a: GroundArrays | null): void;
  /** The mesh's vertex positions (x, y, z each), for a worker to work the ground out at. */
  positions: Float32Array;
  update(t: number, light: SeaLight): void;
}

/** The terrain grid's size, for groundArrays: (SEG + 1)² vertices, `step` apart. */
export const TERRAIN_GRID = { seg: SEG, step: SIZE / SEG };

/**
 * The ground's heights, colours and sea depths, worked out in a worker (island-worker.ts) for the places given. Null
 * where there is no worker to be had or it fails: the caller then works them out itself (Terrain.finish).
 */
export function groundOffThread(locations: Location[], positions: Float32Array): Promise<GroundArrays | null> {
  const copy = positions.slice();
  return offThread<GroundArrays>({ job: 'ground', locations, positions: copy, ...TERRAIN_GRID }, [copy.buffer]);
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

/**
 * The ground's mesh, and the sea. Its shape and colour are worked out here and now, or, with `later`, left flat for
 * the caller to fill with `shape` from a worker's results (groundOffThread), while the page gets on with the rest.
 */
export function buildTerrain(ground: Ground, later = false): Terrain {
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG).rotateX(-Math.PI / 2);
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
  const grain = groundGrain();
  const groundMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: grain, roughness: 1 });
  withCloudShadows(groundMat);
  addSeason(groundMat, 0.85);
  const mesh = new THREE.Mesh(geo, groundMat);
  mesh.receiveShadow = true;
  const positions = geo.attributes.position.array as Float32Array;

  const shape = (a: GroundArrays) => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setY(i, a.heights[i]);
    (geo.attributes.color as THREE.BufferAttribute).copyArray(a.colors);
    pos.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  };
  const rebuild = () => shape(groundArrays(ground, positions, SEG, SIZE / SEG));
  if (!later) rebuild();

  // The sea: a water shader coloured by the depth below it, with foam along the shore (see water.ts).
  const water = seaMaterial();
  if (!later) water.setDepth(ground, SEA_LEVEL);
  const sea = new THREE.Mesh(seaGeometry(ground), water.material);
  sea.position.y = SEA_LEVEL;

  const update = (t: number, light: SeaLight) => water.update(t, light);
  const finish = (a: GroundArrays | null) => {
    if (a) shape(a);
    else rebuild();
    if (a?.depth) water.setDepthData(a.depth);
    else water.setDepth(ground, SEA_LEVEL);
  };
  return { mesh, sea, rebuild, update, shape, finish, positions };
}
