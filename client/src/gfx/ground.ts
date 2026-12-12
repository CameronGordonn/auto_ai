// The ground's shape and colour: pure functions of where the places and paths are (no scene, no page), so a worker
// can work them out for the whole island while the page builds the rest (terrain.ts, ground-worker.ts).
import { Color } from 'three';
import { fbm, noise2, smoothstep } from './noise';
import { coastOffset, ISLAND_RADIUS as R, PlaceLayout, SEABED } from './layout';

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
  colorAt(x: number, z: number, h: number, out: Color, slope = 0): Color {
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
  lush: new Color('#4c7a32'),
  meadow: new Color('#79a046'),
  pale: new Color('#9fb45c'),
  clover: new Color('#3a6a2c'),
  dry: new Color('#b3a965'),
  earth: new Color('#8a7150'),
  dune: new Color('#b9b47a'),
  wet: new Color('#b59f78'),
  path: new Color('#b39a72'),
  sand: new Color('#e2d1a6'),
  deep: new Color('#2e5e66'),
  flowerA: new Color('#e8d36a'),
  flowerB: new Color('#d98bb0'),
};
const GROUND_COLOR: Record<string, Color> = {
  trodden: new Color('#a0976a'),
  grass: new Color('#6f8f45'),
  meadow: new Color('#8fae55'),
  sand: new Color('#dcc89c'),
  stone: new Color('#a29d92'),
  moss: new Color('#5a7c3c'),
  pond: new Color('#c9b98e'),
};
const tmp = new Color();

/** The ground's heights and colours at each vertex of the terrain's grid. */
export interface GroundArrays {
  heights: Float32Array;
  colors: Float32Array;
  /** The sea's depth map (seaDepthData), when worked out with them. */
  depth?: Uint8Array;
}

/**
 * Heights and colours for a square grid of (seg + 1)² vertices `step` apart, laid out as in `positions` (x, y, z per
 * vertex; y is ignored). Heights are kept as 32-bit floats before slopes and colours are worked out from them, as the
 * mesh stores them, so the result is the same here as in a worker.
 */
export function groundArrays(ground: Ground, positions: ArrayLike<number>, seg: number, step: number): GroundArrays {
  const count = positions.length / 3;
  const heights = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) heights[i] = ground.heightAt(positions[i * 3], positions[i * 3 + 2]);
  const row = seg + 1;
  const hAt = (i: number, j: number) => heights[Math.min(seg, Math.max(0, j)) * row + Math.min(seg, Math.max(0, i))];
  const c = new Color();
  for (let j = 0; j <= seg; j++) {
    for (let i = 0; i <= seg; i++) {
      const k = j * row + i;
      const slope = Math.hypot(hAt(i + 1, j) - hAt(i - 1, j), hAt(i, j + 1) - hAt(i, j - 1)) / (2 * step);
      ground.colorAt(positions[k * 3], positions[k * 3 + 2], heights[k], c, slope);
      colors[k * 3] = c.r;
      colors[k * 3 + 1] = c.g;
      colors[k * 3 + 2] = c.b;
    }
  }
  return { heights, colors };
}

/** The depth map covers the square seabed: this wide, centred on the island (#247: it grows with the island). */
export const DEPTH_SPAN = SEABED;
/** Texels a side: about half a unit each, fine enough for the foam to follow the waterline. */
export const DEPTH_TEXELS = Math.ceil(SEABED / 0.55);
/** Depths are stored up to this many units; deeper reads as open sea. */
export const DEPTH_MAX = 4;

/**
 * How deep the water is across the seabed, as bytes (0 on land, 255 at DEPTH_MAX or deeper), row by row from -z to +z.
 * Fine enough (about half a unit a texel) for foam to follow the waterline round every headland and cove.
 */
export function seaDepthData(ground: Ground, seaLevel: number, size = DEPTH_TEXELS): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size - 0.5) * DEPTH_SPAN;
      const z = ((j + 0.5) / size - 0.5) * DEPTH_SPAN;
      const d = Math.min(1, Math.max(0, (seaLevel - ground.heightAt(x, z)) / DEPTH_MAX));
      const k = (j * size + i) * 4;
      out[k] = out[k + 1] = out[k + 2] = Math.round(d * 255);
      out[k + 3] = 255;
    }
  }
  return out;
}
