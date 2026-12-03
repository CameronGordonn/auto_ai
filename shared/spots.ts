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
const DEGREE = Math.PI / 180;

/** Room kept between its body and a landmark where it has to squeeze past (overlapping landmarks). */
const CLEAR = 0.3;

const centre = (l: Place): XZ => [l.position[0], l.position[2]];
const dist = (p: XZ, q: XZ) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** How far this place's landmark reaches across the ground from its middle. */
export function footprint(l: Place): number {
  if (l.kind !== 'clearing') return FOOTPRINT[l.kind];
  let r = l.ground === 'pond' ? POND_REACH : FOOTPRINT.clearing;
  for (const p of l.landmark?.parts ?? []) {
    const halfY = p.size[1] / 2; // every shape spans its box (client/src/gfx/materials.ts)
    // A part tipped over on x or z may lie along any of its sides, so it gets its whole reach.
    const tipped = p.rot[0] % 180 !== 0 || p.rot[2] % 180 !== 0;
    const reach = tipped ? Math.hypot(p.size[0] / 2, halfY, p.size[2] / 2) : Math.hypot(p.size[0], p.size[2]) / 2;
    const bottom = p.at[1] - (tipped ? reach : halfY);
    if (bottom >= OVERHEAD) continue;
    r = Math.max(r, Math.hypot(p.at[0], p.at[2]) + reach);
  }
  return r;
}

/**
 * How far from a place's middle it stands. Toward a neighbour, the gap between the two landmarks is shared, so when
 * they are close it stands nearer each than STAND_OFF. When the two landmarks overlap there is no gap on the line
 * between them; standingSpot then turns off that line instead, at the full distance.
 */
export function standRadius(l: Place, toward?: Place | null): number {
  const fp = footprint(l);
  if (!toward) return fp + STAND_OFF;
  const gap = dist(centre(l), centre(toward)) - fp - footprint(toward);
  return gap < 0 ? fp + STAND_OFF : fp + Math.min(STAND_OFF, gap / 2);
}

/**
 * Where it stands at a place: just outside the landmark, on the side of the path to `toward` (where it came from, or
 * where it is going). With no path to go by, on the side facing the island's middle, where visitors come from. Where
 * the two landmarks overlap, it turns off the path, always to the same side of it from either end, just far enough
 * to be clear of both. Given the other `places`, it also turns, as little as it can, until it is clear of theirs.
 */
export function standingSpot(l: Place, toward?: Place | null, places: readonly Place[] = []): XZ {
  const [cx, cz] = centre(l);
  let ang: number;
  if (toward) ang = Math.atan2(toward.position[2] - cz, toward.position[0] - cx);
  else ang = Math.hypot(cx, cz) > 4 ? Math.atan2(-cz, -cx) : Math.PI / 2;
  const r = standRadius(l, toward);
  const at = (a: number): XZ => [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
  // The side it turns to: left of the line from the place that comes first in x, then z, so both ends agree.
  const first = !toward || cx < toward.position[0] || (cx === toward.position[0] && cz < toward.position[2]);
  const side = first ? 1 : -1;
  let best = ang;
  if (toward) {
    const d = dist(centre(l), centre(toward));
    const clear = footprint(toward) + CLEAR;
    // Turn by the smallest angle that puts it `clear` of the other landmark (law of cosines).
    if (d > 0 && d - r < clear) best += side * Math.acos(Math.max(-1, Math.min(1, (r * r + d * d - clear * clear) / (2 * r * d))));
  }
  const others = places.filter((o) => o !== l && o !== toward);
  const free = (p: XZ) => others.every((o) => dist(p, centre(o)) >= footprint(o) + CLEAR);
  if (free(at(best))) return at(best);
  const gap = toward ? dist(centre(l), centre(toward)) - footprint(l) - footprint(toward) : 0;
  const clearOfToward = (p: XZ) => !toward || dist(p, centre(toward)) >= footprint(toward) + (gap >= 0 ? 0 : CLEAR);
  for (let k = 1; k <= 180; k++)
    for (const a of [ang + side * k * DEGREE, ang - side * k * DEGREE]) if (free(at(a)) && clearOfToward(at(a))) return at(a);
  return at(best); // hemmed in all round: the best it can do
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
 * Round a place's landmark from `from` to `to`, both beside it: points after `from`, ending at `to`. The short way,
 * or the given way (1 anticlockwise in x, z; -1 clockwise). The distance from the middle eases between theirs and
 * never comes inside the footprint.
 */
export function skirt(l: Place, from: XZ, to: XZ, turn?: 1 | -1): XZ[] {
  const [cx, cz] = centre(l);
  const fp = footprint(l);
  const a0 = Math.atan2(from[1] - cz, from[0] - cx);
  const a1 = Math.atan2(to[1] - cz, to[0] - cx);
  const r0 = Math.max(fp, Math.hypot(from[0] - cx, from[1] - cz));
  const r1 = Math.max(fp, Math.hypot(to[0] - cx, to[1] - cz));
  const TAU = Math.PI * 2;
  let da = Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0));
  if (turn === 1 && da < 0) da += TAU;
  if (turn === -1 && da > 0) da -= TAU;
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

/** How many of these points lie inside some place's landmark. */
function inside(points: XZ[], places: readonly Place[]): number {
  let n = 0;
  for (const p of points) if (places.some((l) => dist(p, centre(l)) < footprint(l) - 1e-6)) n++;
  return n;
}

/** Of several ways, the first that keeps outside every landmark, else the one that goes inside least. */
function clearest(ways: XZ[][], places: readonly Place[]): XZ[] {
  let best = ways[0];
  let worst = Infinity;
  for (const w of ways) {
    const n = inside(w, places);
    if (n === 0) return w;
    if (n < worst) [best, worst] = [w, n];
  }
  return best;
}

/** Where the circles it walks round two places cross, on the given side of the line from `p` along `dir`. */
function crossing(a: Place, b: Place, p: XZ, dir: XZ, side: number): XZ | null {
  const [ca, cb] = [centre(a), centre(b)];
  const [ra, rb] = [standRadius(a), standRadius(b)];
  const d = dist(ca, cb);
  if (d < 1e-9 || d > ra + rb || d < Math.abs(ra - rb)) return null;
  const k = (ra * ra - rb * rb + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, ra * ra - k * k));
  const [ux, uz] = [(cb[0] - ca[0]) / d, (cb[1] - ca[1]) / d];
  const base: XZ = [ca[0] + ux * k, ca[1] + uz * k];
  const both: XZ[] = [
    [base[0] - uz * h, base[1] + ux * h],
    [base[0] + uz * h, base[1] - ux * h],
  ];
  const left = (x: XZ) => side * (dir[0] * (x[1] - p[1]) - dir[1] * (x[0] - p[0]));
  return left(both[0]) >= left(both[1]) ? both[0] : both[1];
}

/** Round a run of landmarks whose circles overlap, keeping to one side of the line (1 left, -1 right). */
function roundAll(group: readonly Place[], enter: XZ, leave: XZ, p: XZ, dir: XZ, side: 1 | -1): XZ[] {
  const out: XZ[] = [];
  let at = enter;
  const turn = side === 1 ? -1 : 1; // walking forward with the landmark on the other side
  for (let i = 0; i < group.length; i++) {
    const next = i < group.length - 1 ? crossing(group[i], group[i + 1], p, dir, side) : leave;
    if (!next) continue; // one circle inside the other: go on round the next
    out.push(...skirt(group[i], at, next, turn));
    at = next;
  }
  if (at !== leave) out.push(leave);
  return out;
}

/**
 * The straight line from `p` to `q`, bent round any landmark of `places` it would cut through: where it meets the
 * circle it stands on round that place, it follows the circle to where the line comes out. A line that only passes
 * close (between two landmarks, say) is left straight. Where those circles overlap, it goes round them together, on
 * whichever side keeps outside every landmark. Points after `p`.
 */
export function detour(p: XZ, q: XZ, places: readonly Place[]): XZ[] {
  const dir: XZ = [q[0] - p[0], q[1] - p[1]];
  const len2 = dir[0] * dir[0] + dir[1] * dir[1];
  if (len2 < 1e-12) return [q];
  const at = (t: number): XZ => [p[0] + dir[0] * t, p[1] + dir[1] * t];
  const hits: Array<{ l: Place; t1: number; t2: number; side: 1 | -1 }> = [];
  for (const l of places) {
    const c = centre(l);
    const r = standRadius(l);
    // Where the line meets the circle of radius r round the place: p + (q - p)·t for t = t0 ± h, within the line.
    const t0 = ((c[0] - p[0]) * dir[0] + (c[1] - p[1]) * dir[1]) / len2;
    // Only where the line would cut through the landmark itself; passing within its ring is fine.
    if (dist(at(Math.max(0, Math.min(1, t0))), c) >= footprint(l) - 1e-6) continue;
    const miss2 = dist(at(t0), c) ** 2;
    const h = Math.sqrt((r * r - miss2) / len2);
    // The side of the line its way round bulges to: where the line passes the middle.
    const cross = dir[0] * (at(t0)[1] - c[1]) - dir[1] * (at(t0)[0] - c[0]);
    hits.push({ l, t1: Math.max(0, t0 - h), t2: Math.min(1, t0 + h), side: cross >= 0 ? 1 : -1 });
  }
  hits.sort((x, y) => x.t1 - y.t1);
  const out: XZ[] = [];
  for (let i = 0; i < hits.length;) {
    // Places whose stretches of the line overlap are gone round together.
    const group = [hits[i]];
    let t2 = hits[i].t2;
    for (i++; i < hits.length && hits[i].t1 < t2; i++) {
      group.push(hits[i]);
      t2 = Math.max(t2, hits[i].t2);
    }
    const [enter, leave] = [at(group[0].t1), at(t2)];
    const ls = group.map((g) => g.l);
    const first = group[0].side;
    const ways = [first, -first as 1 | -1].map((s) => roundAll(ls, enter, leave, p, dir, s));
    if (group.length === 1) ways.unshift([...skirt(ls[0], enter, leave)]);
    out.push(enter, ...clearest(ways, places));
  }
  out.push(q);
  return out;
}

/** Whether the straight step from `p` to `q` keeps outside every landmark of `places`. */
function clearStep(p: XZ, q: XZ, places: readonly Place[]): boolean {
  return stepDepth(p, q, places) <= 1e-6;
}

/** How far the straight step from `p` to `q` comes inside any landmark of `places`, in metres (0 if it doesn't). */
function stepDepth(p: XZ, q: XZ, places: readonly Place[]): number {
  const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
  const len2 = dx * dx + dz * dz;
  let deepest = 0;
  for (const l of places) {
    const c = centre(l);
    const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((c[0] - p[0]) * dx + (c[1] - p[1]) * dz) / len2));
    deepest = Math.max(deepest, footprint(l) - dist([p[0] + dx * t, p[1] + dz * t], c));
  }
  return deepest;
}

/** How far a route comes inside any landmark of `places`, in metres (0 if it keeps outside them all). */
export function routeDepth(route: XZ[], places: readonly Place[]): number {
  let deepest = 0;
  for (let i = 1; i < route.length; i++) deepest = Math.max(deepest, stepDepth(route[i - 1], route[i], places));
  return deepest;
}

/** Whether a whole route keeps outside every landmark of `places`. */
export function clearRoute(route: XZ[], places: readonly Place[]): boolean {
  return routeDepth(route, places) <= 1e-6;
}

/** The most landmarks threadThrough looks for a way round, nearest the way first, and the most steps it tries. */
const THREAD_PLACES = 6;
const THREAD_CHECKS = 40_000;
/** The most built or planted things it rings besides, nearest the way first. */
const THREAD_DECOR = 4;
const isDecor = (l: Place) => 'id' in l && String((l as { id: unknown }).id).includes('#');

/**
 * The shortest way from `p` to `q` that keeps outside every landmark, for where landmarks crowd together and going
 * round each in turn would not do: through points on two rings round each landmark near the way (where it stands,
 * and a squeeze closer in), joined wherever the straight step between them is clear. This only bends one leg between
 * two places already joined by a path; it never changes which places connect.
 *
 * Limits: it rings only the THREAD_PLACES landmarks nearest the way and gives up after THREAD_CHECKS steps tried, so
 * its cost stays small (a few milliseconds) however crowded the island gets; and it only finds ways through points on
 * those rings. Null when it finds none within those limits; legRoute then takes whichever way goes inside least.
 */
function threadThrough(p: XZ, q: XZ, places: readonly Place[]): XZ[] | null {
  const span = dist(p, q);
  const reach = (l: Place) => Math.min(dist(p, centre(l)), dist(q, centre(l))) - standRadius(l);
  // What it could bump into on the way, and the few landmarks nearest the way that it looks for a way round.
  const obstacles = places.filter((l) => reach(l) < span + 12);
  const near = (l: Place) => reach(l) < span + 4;
  const byReach = (x: Place, y: Place) => reach(x) - reach(y);
  // Real landmarks are ringed first, so what it built and planted (small clearings) never crowds one out.
  const ringed = [
    ...obstacles
      .filter((l) => !isDecor(l) && near(l))
      .sort(byReach)
      .slice(0, THREAD_PLACES),
    ...obstacles
      .filter((l) => isDecor(l) && near(l))
      .sort(byReach)
      .slice(0, THREAD_DECOR),
  ];
  const nodes: XZ[] = [p, q];
  const n = Math.ceil((Math.PI * 2) / ARC_STEP);
  for (const l of ringed) {
    const [cx, cz] = centre(l);
    for (const r of [standRadius(l), footprint(l) + CLEAR + 0.1])
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const at: XZ = [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
        if (obstacles.every((o) => dist(at, centre(o)) >= footprint(o))) nodes.push(at);
      }
  }
  // Shortest paths from p (Dijkstra), with a step wherever it is clear.
  const best = nodes.map(() => Infinity);
  const prev = nodes.map(() => -1);
  const done = nodes.map(() => false);
  best[0] = 0;
  let checks = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && best[i] < Infinity && (u < 0 || best[i] < best[u])) u = i;
    if (u < 0) return null;
    if (u === 1) break;
    done[u] = true;
    for (let v = 0; v < nodes.length; v++) {
      if (done[v]) continue;
      const d = best[u] + dist(nodes[u], nodes[v]);
      if (d >= best[v]) continue;
      if (++checks > THREAD_CHECKS) return null;
      if (clearStep(nodes[u], nodes[v], obstacles)) [best[v], prev[v]] = [d, u];
    }
  }
  const out: XZ[] = [];
  for (let i = 1; i > 0; i = prev[i]) out.unshift(nodes[i]);
  return out;
}

/**
 * One leg of a journey from place `a` to its neighbour `b`, as a line of points: from where it stood at `a`, round
 * a's landmark to the side facing `b`, then along the path to its standing spot at `b`, going round any landmark of
 * `places` (these two included) that the path would cut through. Where landmarks crowd so close that this would
 * still cut through one, it threads the shortest clear way between them instead; and if it can find no clear way at
 * all, it takes whichever of its ways goes least far inside a landmark.
 */
export function legRoute(a: Place, b: Place, start: XZ, places: readonly Place[] = []): XZ[] {
  const exit = standingSpot(a, b, places);
  const arrive = standingSpot(b, a, places);
  // Round its own landmark the short way, unless that runs into a neighbour's.
  const round = clearest([skirt(a, start, exit), skirt(a, start, exit, 1), skirt(a, start, exit, -1)], places);
  const route = [start, ...round, ...detour(exit, arrive, places)];
  if (clearRoute(route, places)) return route;
  const threaded = threadThrough(start, arrive, places);
  if (threaded) return [start, ...threaded];
  const ways = [route, [start, ...detour(start, arrive, places)], [start, arrive]];
  return ways.reduce((x, y) => (routeDepth(y, places) < routeDepth(x, places) ? y : x));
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

/** The same hash the island scene uses to lay things out, so a photograph matches what visitors see. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Where a slot around a place is on the ground (as in the island scene). */
export function slotPos(l: Pick<Location, 'id' | 'position'>, slot: number): XZ {
  const a = (slot / 8) * Math.PI * 2 + hash(l.id) * 6.28 + 0.4;
  const r = 5.6 + (slot % 2) * 1.1;
  return [l.position[0] + Math.cos(a) * r, l.position[2] + Math.sin(a) * r];
}

/**
 * What a structure or plant in a slot takes up, as a small clearing for standing spots to keep clear of (a
 * structure is up to 2.5 m across; a clearing reaches FOOTPRINT.clearing).
 */
export function decorPlace(l: Pick<Location, 'id' | 'position'>, slot: number): Location {
  const [x, z] = slotPos(l, slot);
  return { id: `${l.id}#${slot}`, name: '', description: '', position: [x, l.position[1], z], neighbors: [], kind: 'clearing' };
}
