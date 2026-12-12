// The island's layout as plain numbers: its coastline, where places and paths are, and where its trees stand.
// Shared by the island scene and the server's photographs, so both agree on what is where. No three.js here.
import type { GroundKind, Location } from '../../../shared/types';
import { COAST_REACH, ISLAND_RADIUS, WORLD_REACH } from '../../../shared/map';
import { fbm, noise2, rng, smoothstep } from './noise';

// The island's size comes from the shared map (shared/map.ts), as the server reads it.
export { COAST_REACH, ISLAND_RADIUS };
/** The island's whole reach, headlands included. */
export const ISLAND_R = WORLD_REACH;
/**
 * The ground and the seabed under the sea are a square this wide, centred on the island. The sea's depth map covers the
 * same square (#247), so the shallows are drawn all the way out, however big the island grows.
 */
export const SEABED = 2 * (ISLAND_RADIUS + 29);

/**
 * How far the coast reaches out past the island's old round shore in this direction: 0 in the coves, up to
 * COAST_REACH on the headlands. It only ever adds land, so every place and path stays where it was.
 * Noise sampled around a circle, so it joins up all the way round.
 */
export function coastOffset(x: number, z: number): number {
  const r = Math.hypot(x, z) || 1;
  const nx = x / r;
  const nz = z / r;
  const n = fbm(nx * 1.4 + 5.3, nz * 1.4 - 2.9, 3);
  return COAST_REACH * smoothstep(0.32, 0.68, n);
}

interface Seg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

/** Where places are and where paths run, and so which ground is open. */
export class PlaceLayout {
  protected places: Array<{ x: number; z: number; ground?: GroundKind; founded: boolean }> = [];
  protected segs: Seg[] = [];

  setLocations(locations: Location[]) {
    this.places = locations.map((l) => ({ x: l.position[0], z: l.position[2], ground: l.ground, founded: !!l.foundedAt || !!l.ground }));
    const byId = new Map(locations.map((l) => [l.id, l]));
    const seen = new Set<string>();
    this.segs = [];
    for (const l of locations) {
      for (const n of l.neighbors) {
        const key = [l.id, n].sort().join('|');
        const o = byId.get(n);
        if (!o || seen.has(key)) continue;
        seen.add(key);
        this.segs.push({ ax: l.position[0], az: l.position[2], bx: o.position[0], bz: o.position[2] });
      }
    }
  }

  /** Distance to the nearest path's center line. */
  pathDist(x: number, z: number): number {
    // Compared squared and measured once at the end (#249): it runs for every point of the ground, and hypot is slow.
    let best = Infinity;
    let bx = Infinity;
    let bz = 0;
    for (const s of this.segs) {
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / (dx * dx + dz * dz || 1)));
      const ex = x - (s.ax + dx * t);
      const ez = z - (s.az + dz * t);
      const d2 = ex * ex + ez * ez;
      if (d2 < best) {
        best = d2;
        bx = ex;
        bz = ez;
      }
    }
    // Paths wander a little, like trodden ones do.
    return Math.hypot(bx, bz) + (noise2(x * 0.3, z * 0.3) - 0.5) * 0.5;
  }

  /** Distance to the nearest place's center, and that place. */
  nearestPlace(x: number, z: number) {
    let best = Infinity;
    let place: (typeof this.places)[number] | null = null;
    for (const p of this.places) {
      const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d2 < best) {
        best = d2;
        place = p;
      }
    }
    return { d: place ? Math.hypot(x - place.x, z - place.z) : Infinity, place };
  }

  /** Is this spot clear for a tree, rock or tuft of grass? */
  clearAt(x: number, z: number, pathMargin = 1.4, placeMargin = 6): boolean {
    if (Math.hypot(x, z) - coastOffset(x, z) > ISLAND_RADIUS) return false;
    if (this.pathDist(x, z) < pathMargin) return false;
    return this.nearestPlace(x, z).d > placeMargin;
  }
}

export interface TreeSpot {
  x: number;
  z: number;
  /** 0 broadleaf, 1 pine, 2 bush. */
  style: 0 | 1 | 2;
  /** Overall size, how much taller than that, and turn. */
  k: number;
  tall: number;
  yaw: number;
  /** Small shifts of hue and lightness. */
  hue: number;
  light: number;
}

/** Where the island's trees stand: in groves on open ground, never on paths or places. */
export function treeSpots(layout: PlaceLayout, quality: 'high' | 'low' = 'high'): TreeSpot[] {
  // The low tier keeps the old, lighter totals; the high tier uses the bigger island's caps.
  const caps = quality === 'high' ? [48, 38, 34] : [30, 24, 22];
  const r = rng(7);
  const counts = [0, 0, 0];
  const out: TreeSpot[] = [];
  for (let tries = 0; tries < 1100; tries++) {
    const a = r() * Math.PI * 2;
    const d = 6 + Math.sqrt(r()) * (ISLAND_RADIUS - 6);
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    if (!layout.clearAt(x, z, 3.2, 9.5)) continue;
    // Trees gather in groves, leaving open meadows between.
    if (fbm(x * 0.045 + 50, z * 0.045 - 20, 3) < 0.5) continue;
    const style = r() < 0.45 ? 0 : r() < 0.6 ? 1 : 2;
    if (counts[style] >= caps[style]) continue;
    const k = 0.75 + r() * 0.6;
    const yaw = r() * Math.PI * 2;
    const tall = 0.85 + r() * 0.3;
    out.push({ x, z, style, k, tall, yaw, hue: (r() - 0.5) * 0.06, light: (r() - 0.5) * 0.2 });
    counts[style]++;
  }
  return out;
}
