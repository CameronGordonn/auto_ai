// Where the being stands at a place, and the line it walks between places, so it stands beside each landmark rather
// than inside it. Pure numbers, shared by the server (where it is) and the island scene (where it is drawn).
import type { Location } from './types.js';

/** A point on the ground: [x, z]. */
export type XZ = [number, number];
type Place = Pick<Location, 'kind' | 'position' | 'ground' | 'landmark'>;

/**
 * How far each kind of landmark reaches across the ground from its place's middle, in metres: its farthest part
 * below head height, as the island draws it (client/src/gfx/landmarks.ts), rounded up a little. Overhead parts
 * (the burrow's crown, the gallery's roof) don't count; the steps count whole, as they climb. tests/landmarks.test.ts
 * checks these against the built models.
 */
export const FOOTPRINT: Record<Location['kind'], number> = {
  burrow: 4.5,
  water: 7,
  steps: 7.5,
  observatory: 5.2,
  garden: 6,
  market: 7.3,
  library: 6.7,
  tower: 4,
  gallery: 6.5,
  clearing: 2,
};
/** Head height: a founded place's parts wholly above this are overhead, and it can stand under them. */
export const OVERHEAD = 3;
/** A founded pond's ring of stones (landmarks.ts: ringOfStones(3.7, 10, 0.45)). */
const POND_REACH = 4.3;
/** How far outside a footprint it stands: room for its body. */
export const STAND_OFF = 1.5;
/** Arcs round a landmark are drawn in steps of about this many radians. */
const ARC_STEP = 0.25;

const centre = (l: Place): XZ => [l.position[0], l.position[2]];

/** How far this place's landmark reaches across the ground from its middle. */
export function footprint(l: Place): number {
  if (l.kind !== 'clearing') return FOOTPRINT[l.kind];
  let r = l.ground === 'pond' ? POND_REACH : FOOTPRINT.clearing;
  for (const p of l.landmark?.parts ?? []) {
    // A part tipped over on x or z may lie along any of its sides, so it gets its whole reach.
    const tipped = p.rot[0] % 180 !== 0 || p.rot[2] % 180 !== 0;
    const reach = tipped ? Math.hypot(...p.size) / 2 : Math.hypot(p.size[0], p.size[2]) / 2;
    const bottom = p.at[1] - (tipped ? reach : p.size[1] / 2);
    if (bottom >= OVERHEAD) continue;
    r = Math.max(r, Math.hypot(p.at[0], p.at[2]) + reach);
  }
  return r;
}

/**
 * How far from a place's middle it stands. Toward a neighbour, the gap between the two landmarks is shared, so when
 * they are close it stands nearer each than STAND_OFF, but never inside either.
 */
export function standRadius(l: Place, toward?: Place | null): number {
  const fp = footprint(l);
  if (!toward) return fp + STAND_OFF;
  const [ax, az] = centre(l);
  const [bx, bz] = centre(toward);
  const gap = Math.hypot(bx - ax, bz - az) - fp - footprint(toward);
  return fp + Math.max(0, Math.min(STAND_OFF, gap / 2));
}

/**
 * Where it stands at a place: just outside the landmark, on the side of the path to `toward` (where it came from, or
 * where it is going). With no path to go by, on the side facing the island's middle, where visitors come from.
 */
export function standingSpot(l: Place, toward?: Place | null): XZ {
  const [cx, cz] = centre(l);
  let ang: number;
  if (toward) ang = Math.atan2(toward.position[2] - cz, toward.position[0] - cx);
  else ang = Math.hypot(cx, cz) > 4 ? Math.atan2(-cz, -cx) : Math.PI / 2;
  const r = standRadius(l, toward);
  return [cx + Math.cos(ang) * r, cz + Math.sin(ang) * r];
}

/** `at` if it is outside the place's landmark; otherwise the nearest point just outside it (its standing spot if at the middle). */
export function outside(l: Place, at: XZ): XZ {
  const [cx, cz] = centre(l);
  const d = Math.hypot(at[0] - cx, at[1] - cz);
  const fp = footprint(l);
  if (d >= fp) return at;
  if (d < 0.5) return standingSpot(l);
  const k = (fp + STAND_OFF) / d;
  return [cx + (at[0] - cx) * k, cz + (at[1] - cz) * k];
}

/** The heading (radians around Y, as the scene turns things) that looks from `from` to `to`. */
export function headingTo(from: XZ, to: XZ): number {
  return Math.atan2(to[0] - from[0], to[1] - from[1]);
}

/** Facing the place's landmark from where it stands. */
export function facingLandmark(l: Place, at: XZ): number {
  return headingTo(at, centre(l));
}

/**
 * The short way round a place's landmark from `from` to `to`, both beside it: points after `from`, ending at `to`.
 * The distance from the middle eases between theirs and never comes inside the footprint.
 */
export function skirt(l: Place, from: XZ, to: XZ): XZ[] {
  const [cx, cz] = centre(l);
  const fp = footprint(l);
  const a0 = Math.atan2(from[1] - cz, from[0] - cx);
  const a1 = Math.atan2(to[1] - cz, to[0] - cx);
  const r0 = Math.max(fp, Math.hypot(from[0] - cx, from[1] - cz));
  const r1 = Math.max(fp, Math.hypot(to[0] - cx, to[1] - cz));
  const da = Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0));
  const n = Math.ceil(Math.abs(da) / ARC_STEP);
  const out: XZ[] = [];
  for (let i = 1; i < n; i++) {
    const k = i / n;
    const a = a0 + da * k;
    const r = r0 + (r1 - r0) * k;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  out.push(to);
  return out;
}

/**
 * The straight line from `p` to `q`, bent round any landmark of `places` it would cross: where it meets the circle it
 * stands on round that place, it follows the circle the short way to where the line comes out. Points after `p`.
 */
export function detour(p: XZ, q: XZ, places: readonly Place[]): XZ[] {
  const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-12) return [q];
  const crossings: Array<{ t: number; l: Place; enter: XZ; leave: XZ }> = [];
  for (const l of places) {
    const [cx, cz] = centre(l);
    const r = standRadius(l);
    // Where the line meets the circle of radius r round the place: p + (q - p)·t for t = t0 ± h.
    const t0 = ((cx - p[0]) * dx + (cz - p[1]) * dz) / len2;
    const miss2 = (p[0] + dx * t0 - cx) ** 2 + (p[1] + dz * t0 - cz) ** 2;
    if (miss2 >= r * r) continue;
    const h = Math.sqrt((r * r - miss2) / len2);
    const [t1, t2] = [t0 - h, t0 + h];
    if (t1 <= 0 || t2 >= 1) continue; // it starts or ends there: that's the leg's own places, handled by their spots
    crossings.push({ t: t1, l, enter: [p[0] + dx * t1, p[1] + dz * t1], leave: [p[0] + dx * t2, p[1] + dz * t2] });
  }
  crossings.sort((x, y) => x.t - y.t);
  const out: XZ[] = [];
  for (const c of crossings) out.push(c.enter, ...skirt(c.l, c.enter, c.leave));
  out.push(q);
  return out;
}

/**
 * One leg of a journey from place `a` to its neighbour `b`, as a line of points: from where it stood at `a`, round
 * a's landmark to the side facing `b`, then along the path to its standing spot at `b`, going round the landmark of
 * any other place of `places` that the path runs through.
 */
export function legRoute(a: Place, b: Place, start: XZ, places: readonly Place[] = []): XZ[] {
  const exit = standingSpot(a, b);
  const others = places.filter((l) => l !== a && l !== b);
  return [start, ...skirt(a, start, exit), ...detour(exit, standingSpot(b, a), others)];
}

export function routeLength(route: XZ[]): number {
  let len = 0;
  for (let i = 1; i < route.length; i++) len += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
  return len;
}

/** The point a fraction `k` (0..1) of the way along a route, and the heading it moves in there. */
export function along(route: XZ[], k: number): { at: XZ; heading: number } {
  let left = Math.max(0, Math.min(1, k)) * routeLength(route);
  let heading = route.length > 1 ? headingTo(route[0], route[1]) : 0;
  for (let i = 1; i < route.length; i++) {
    const [p, q] = [route[i - 1], route[i]];
    const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (seg < 1e-9) continue;
    heading = headingTo(p, q);
    if (left <= seg) return { at: [p[0] + ((q[0] - p[0]) * left) / seg, p[1] + ((q[1] - p[1]) * left) / seg], heading };
    left -= seg;
  }
  return { at: [...route[route.length - 1]] as XZ, heading };
}
