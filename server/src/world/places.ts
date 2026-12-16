// Where things are (split from world.ts, #180): where a being starts, open ground for a new place, standing clear of
// landmarks, the names places go by and whose they are, and the ground the island's things take up.
import type { Location } from '../../../shared/types.js';
import { type XZ, decorPlace, facingLandmark, footprint, outside, standingSpot } from '../../../shared/spots.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ISLAND_RADIUS, LOCATIONS, MIN_PLACE_GAP } from '../../../shared/map.js';
import { kvGet, kvSet, type DB } from '../db.js';
import { COMPASS_ANGLE, FOUND_DISTANCE, founderOf, type Compass } from './world-rules.js';
import type { World } from './world.js';

/**
 * Where a new being starts: the place asked for, or, when a founded place pushed it off the map, the nearest map place
 * still here (never a founded one). Null if none is left.
 */
export function homeFor(w: World, id: string): Location | null {
  const asked = w.locations.get(id);
  if (asked) return asked;
  const want = LOCATIONS.find((l) => l.id === id)?.position;
  const mapIds = new Set(LOCATIONS.map((l) => l.id));
  let best: Location | null = null;
  let bestD = Infinity;
  for (const l of w.locations.values()) {
    if (!mapIds.has(l.id)) continue;
    const d = want ? Math.hypot(l.position[0] - want[0], l.position[2] - want[2]) : 0;
    if (d < bestD) [best, bestD] = [l, d];
  }
  return best;
}

/** Open ground in a compass direction from a place, or null if there's none. */
export function findOpenSpot(w: World, fromId: string, direction: Compass): [number, number] | null {
  const from = w.loc(fromId).position;
  const base = COMPASS_ANGLE[direction];
  for (const da of [0, 0.25, -0.25, 0.5, -0.5]) {
    for (let d = FOUND_DISTANCE[0]; d <= FOUND_DISTANCE[1]; d += 2) {
      const x = from[0] + Math.cos(base + da) * d;
      const z = from[2] + Math.sin(base + da) * d;
      if (Math.hypot(x, z) > ISLAND_RADIUS - 4) continue;
      if ([...w.locations.values()].some((l) => Math.hypot(l.position[0] - x, l.position[2] - z) < MIN_PLACE_GAP)) continue;
      return [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
    }
  }
  return null;
}

/**
 * While a being is at a place, keep it beside the landmark, not inside it, nor inside a neighbour's that reaches over.
 * With no being named, every being: a change to the ground may move any of them.
 */
export function standClear(w: World, being?: BeingId): void {
  if (being === undefined) {
    for (const id of w.beings.keys()) standClear(w, id);
    return;
  }
  const a = w.body(being);
  const l = w.locations.get(a.locationId);
  if (a.travel || !l) return;
  const was: XZ = [a.position[0], a.position[2]];
  const places = w.places();
  let at = outside(l, was);
  const over = places.find((o) => o !== l && Math.hypot(at[0] - o.position[0], at[1] - o.position[2]) < footprint(o));
  if (over) at = standingSpot(l, over, places); // beside both
  if (at === was) return;
  a.position = [at[0], l.position[1], at[1]];
  a.heading = facingLandmark(l, at);
  w.agentChanged();
}

export function persistPlaces(w: World, db: DB): void {
  kvSet(db, 'foundedPlaces', w.foundedPlaces());
}

export function renamedAt(db: DB, id: string): number | undefined {
  return kvGet<Record<string, number>>(db, 'placeRenamedAt')?.[id];
}

/**
 * Whose a place's name is (#266): the being that last renamed it, or else its founder. An original place that was
 * never renamed has the island's own name, `undefined`, which any being may change.
 */
export function namerOf(w: World, db: DB, id: string): BeingId | undefined {
  const by = kvGet<Record<string, BeingId>>(db, 'placeRenamedBy')?.[id];
  if (by) return by;
  if (renamedAt(db, id)) return MURMEL; // renamed before names had owners: only Murmel could
  const l = w.loc(id);
  return l.foundedAt ? founderOf(l) : undefined;
}

export function renamePlace(w: World, db: DB, id: string, name: string, now = Date.now(), being: BeingId = MURMEL): void {
  const l = w.loc(id);
  w.locations.set(id, { ...l, name });
  if (l.foundedAt) persistPlaces(w, db);
  const names = kvGet<Record<string, string>>(db, 'placeNames') ?? {};
  names[id] = name;
  kvSet(db, 'placeNames', names);
  const at = kvGet<Record<string, number>>(db, 'placeRenamedAt') ?? {};
  at[id] = now;
  kvSet(db, 'placeRenamedAt', at);
  const by = kvGet<Record<string, BeingId>>(db, 'placeRenamedBy') ?? {};
  by[id] = being;
  kvSet(db, 'placeRenamedBy', by);
  w.worldChanged();
}

export function placesOf(w: World): Location[] {
  // What it built and planted counts too, so it never stands or walks through its own things.
  const decor = (id: string, slots: number[]) => slots.map((s) => decorPlace(w.locations.get(id)!, s));
  return [
    ...w.locations.values(),
    ...[...w.locations.keys()].flatMap((id) =>
      decor(
        id,
        [...w.structuresAt(id), ...w.plantsAt(id)].map((x) => x.slot),
      ),
    ),
  ];
}
