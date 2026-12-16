// How a being gets about (split from world.ts, #180): the shortest way between places, setting off, and walking
// each leg round the landmarks in its way.
import type { AgentState, Travel } from '../../../shared/types.js';
import {
  type XZ,
  along,
  facingLandmark,
  legRoute,
  outside,
  routeLength,
  standingSpot,
  standRadius,
  footprint,
} from '../../../shared/spots.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { SPEED, whose } from './world-rules.js';
import type { World } from './world.js';

/** Shortest path (by hops) between two locations, inclusive of both ends. */
export function findPath(w: World, from: string, to: string): string[] | null {
  if (from === to) return [from];
  const prev = new Map<string, string>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of w.loc(cur).neighbors) {
      if (seen.has(n)) continue;
      seen.add(n);
      prev.set(n, cur);
      if (n === to) {
        const path = [to];
        let p = to;
        while (prev.has(p)) path.unshift((p = prev.get(p)!));
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

export function startTravel(w: World, to: string, being: BeingId = MURMEL): string[] | null {
  const a = w.body(being);
  const path = w.findPath(a.locationId, to);
  if (!path || path.length < 2) return path;
  // It sets off from where it stands, if that is beside the place it is at (tests and old saves may not agree).
  const here = w.loc(path[0]);
  const stood: XZ = [a.position[0], a.position[2]];
  const near = Math.hypot(stood[0] - here.position[0], stood[1] - here.position[2]) <= standRadius(here) + 2;
  const start = near ? outside(here, stood) : standingSpot(here, w.loc(path[1]), w.places());
  a.travel = { path, leg: 0, legProgress: 0, start };
  w.setVantage(being, null); // it climbs down to set off
  w.agentChanged();
  return path;
}

export function advanceTravel(w: World, being: BeingId, a: AgentState, dt: number): void {
  const t = a.travel!;
  let remaining = SPEED[a.identity.form.locomotion] * dt;
  // Bounded loop: float rounding can leave `remaining` at a tiny value that never reaches 0.
  for (let guard = 0; remaining > 1e-6 && t.leg < t.path.length - 1 && guard < 64; guard++) {
    const route = w.legRoute(t);
    const len = routeLength(route) || 1;
    const toEnd = (1 - t.legProgress) * len;
    const move = Math.min(remaining, toEnd);
    t.legProgress = move >= toEnd ? 1 : t.legProgress + move / len;
    remaining -= move;
    const step = along(route, t.legProgress);
    a.heading = step.heading;
    a.position = [step.at[0], 0, step.at[1]];
    if (t.legProgress >= 1 - 1e-9) {
      const from = w.loc(t.path[t.leg]);
      t.leg++;
      t.legProgress = 0;
      a.locationId = t.path[t.leg];
      const here = w.loc(a.locationId);
      const at = standingSpot(here, from, w.places());
      a.position = [at[0], here.position[1], at[1]];
      a.heading = facingLandmark(here, at);
    }
  }
  if (t.leg >= t.path.length - 1) {
    a.travel = null;
    const here = w.loc(a.locationId);
    w.emit({ type: 'arrived', actor: 'agent', text: `Arrived at ${here.name}.`, data: { locationId: here.id }, ...whose(being) });
  }
}

/** Each world's last route, kept between ticks: the same leg gives the same route until the ground changes. */
const memos = new WeakMap<World, { key: string; route: XZ[] }>();

/**
 * The line the current leg follows: from where it stood at the leg's first place (where it set off, or where it
 * arrived from the place before), round that landmark, then along the path to its standing spot at the next,
 * round any landmark the path runs through on the way.
 */
export function legRouteOf(w: World, t: Travel): XZ[] {
  const a = w.loc(t.path[t.leg]);
  const b = w.loc(t.path[t.leg + 1]);
  const places = w.places();
  const start = t.leg > 0 ? standingSpot(a, w.loc(t.path[t.leg - 1]), places) : (t.start ?? standingSpot(a, b, places));
  // The same leg gives the same route until a place is founded or a centerpiece changes; keep it between ticks.
  const key = [t.path.join('>'), t.leg, start.join(), ...places.map((l) => `${l.id}@${l.position.join()}:${footprint(l)}`)].join('|');
  let memo = memos.get(w);
  if (memo?.key !== key) memos.set(w, (memo = { key, route: legRoute(a, b, start, places) }));
  return memo.route;
}
