// Small idle wandering round its place while it is awake and between journeys: drift to a point on a ring round the
// landmark, pause, sometimes look at it. Purely how the scene draws it; the server keeps it at its standing spot.
// Pure, and seeded from the place and the island's clock (never Math.random), so every visitor sees the same thing.
import { type XZ, footprint, headingTo } from '../../shared/spots';
import type { Locomotion, Location } from '../../shared/types';
import { mix32 } from '../../shared/mix';
import { hash } from './gfx/noise';

/** Seconds in each slot of the island's clock: a drift to a new point, then a pause there. Divides a day evenly. */
export const SLOT_S = 8;
/** At most this long drifting in a slot; the rest of it is a pause. */
export const MOVE_MAX_S = 5;
/** How far in or out from where it stands it drifts, either way. */
export const BAND = 0.6;
/** Its idle pace for each way of moving, in metres a second: unhurried, well under its travelling speed. */
export const PACE: Record<Locomotion, number> = { fly: 1.6, swim: 1.2, roll: 1.2, hop: 1, float: 0.8, crawl: 0.5 };
/** Seconds to glide from where it had wandered onto its route (or back to its spot), and from its spot into wandering. */
export const HANDOFF_S = 1.5;
/** Room kept between its body and any landmark however it drifts. */
const CLEAR = 0.3;
const DAY_S = 86400;

type Place = Pick<Location, 'id' | 'kind' | 'position' | 'ground' | 'landmark'>;

export interface WanderInput {
  place: Place;
  /** Where the server has it standing: its standing spot at the place. */
  home: XZ;
  /** The island's other places, whose landmarks it keeps clear of too. */
  others: readonly Place[];
  locomotion: Locomotion;
  /** Awake and not travelling; otherwise it stays put at home. */
  idle: boolean;
  /** The island's clock, in seconds (IslandClock). */
  clock: number;
}

export interface WanderPose {
  at: XZ;
  /** Which way it faces (radians around Y, as the scene turns things), or null to keep the server's heading. */
  heading: number | null;
  /** Drifting right now, for the body's way-of-moving animation. */
  moving: boolean;
}

/** How far out from the middle of its place it may wander: the outer edge of its ring. */
export function wanderReach(place: Place, home: XZ): number {
  return Math.hypot(home[0] - place.position[0], home[1] - place.position[2]) + BAND;
}

/**
 * A number in [0, 1) from a key, well spread even for keys that differ only in their last digits (consecutive slots):
 * the scene's string hash, then a finishing mix, since the hash alone barely moves its top bits there.
 */
export function seeded(key: string): number {
  return mix32(Math.floor(hash(key) * 4294967296)) / 4294967296;
}

/** A point round the place in polar form: [angle, distance from the middle]. */
type Polar = [number, number];

/** Whether a point keeps clear of its own landmark and every other place's, with room for its body. */
function clear(input: WanderInput, p: XZ): boolean {
  for (const l of [input.place, ...input.others])
    if (Math.hypot(p[0] - l.position[0], p[1] - l.position[2]) < footprint(l) + CLEAR) return false;
  return true;
}

const at = (place: Place, [a, r]: Polar): XZ => [place.position[0] + Math.cos(a) * r, place.position[2] + Math.sin(a) * r];

/** Whether the polar line from `p` to `q` (angle and distance changing together) keeps clear all the way. */
function clearWay(input: WanderInput, p: Polar, q: Polar): boolean {
  const da = Math.atan2(Math.sin(q[0] - p[0]), Math.cos(q[0] - p[0]));
  const steps = Math.max(2, Math.ceil((Math.abs(da) * Math.max(p[1], q[1]) + Math.abs(q[1] - p[1])) / 0.2));
  for (let i = 0; i <= steps; i++) {
    const k = i / steps;
    if (!clear(input, at(input.place, [p[0] + da * k, p[1] + (q[1] - p[1]) * k]))) return false;
  }
  return true;
}

/** Where it stands, in polar form round its place. */
function homePolar({ place, home }: WanderInput): Polar {
  const [cx, cz] = [place.position[0], place.position[2]];
  return [Math.atan2(home[1] - cz, home[0] - cx), Math.hypot(home[0] - cx, home[1] - cz)];
}

/**
 * The point it drifts to in one slot. Seeded round its spot, then drawn back toward the spot as far as it takes for
 * the whole way out from the spot to keep clear of every landmark, its neighbours' included; at worst, the spot itself.
 */
function waypoint(input: WanderInput, slot: number): Polar {
  const { place, locomotion } = input;
  const [a0, r0] = homePolar(input);
  const key = `${place.id}:${slot}`;
  // Slower bodies keep closer to their spot, so each drift fits in its slot at their pace.
  const arc = Math.max(1, (PACE[locomotion] * MOVE_MAX_S) / 2);
  const spread = Math.min(1.2, arc / Math.max(r0, 1));
  const a = a0 + (seeded(key) * 2 - 1) * spread;
  const r = Math.max(footprint(place) + CLEAR, r0 + (seeded(key + ':r') * 2 - 1) * BAND);
  for (let k = 1; k > 0; k -= 0.125) {
    const p: Polar = [a0 + (a - a0) * k, r0 + (r - r0) * k];
    if (clearWay(input, [a0, r0], p)) return p;
  }
  return [a0, r0];
}

/** One slot's drift: the way from the last slot's point to this one's (through its spot if straight across is not clear), and whether it then looks at the landmark. */
interface Drift {
  way: Polar[];
  look: boolean;
}

/** The last slot worked out, so a frame only does the work when the slot changes. */
let lastDrift: { key: string; drift: Drift } | null = null;

function driftFor(input: WanderInput, slot: number): Drift {
  const { place, home, locomotion, others } = input;
  const key = [place.id, home.join(), locomotion, slot, ...others.map((o) => `${o.id}@${o.position.join()}:${footprint(o)}`)].join('|');
  if (lastDrift?.key === key) return lastDrift.drift;
  const from = waypoint(input, (slot - 1 + DAY_S / SLOT_S) % (DAY_S / SLOT_S));
  const to = waypoint(input, slot);
  const way = clearWay(input, from, to) ? [from, to] : [from, homePolar(input), to];
  const drift = { way, look: seeded(`${place.id}:${slot}:look`) < 0.5 };
  lastDrift = { key, drift };
  return drift;
}

/** The length of one polar step, and the point a share `k` along it. */
function polarStep(place: Place, p: Polar, q: Polar) {
  const da = Math.atan2(Math.sin(q[0] - p[0]), Math.cos(q[0] - p[0]));
  return {
    length: Math.hypot(da * (p[1] + q[1]) * 0.5, q[1] - p[1]),
    point: (k: number): XZ => at(place, [p[0] + da * k, p[1] + (q[1] - p[1]) * k]),
  };
}

const smooth = (k: number) => k * k * (3 - 2 * k);

/** Where it is, at this moment of the island's clock, as it potters about its place. */
export function wanderPose(input: WanderInput): WanderPose {
  const { place, home, locomotion, idle, clock } = input;
  if (!idle) return { at: home, heading: null, moving: false };
  const [cx, cz] = [place.position[0], place.position[2]];
  const t = ((clock % DAY_S) + DAY_S) % DAY_S;
  const slot = Math.floor(t / SLOT_S);
  const into = t - slot * SLOT_S;
  const { way, look } = driftFor(input, slot);
  const steps = way.slice(1).map((q, i) => polarStep(place, way[i], q));
  const dist = steps.reduce((s, x) => s + x.length, 0);
  const moveS = Math.min(MOVE_MAX_S, dist / PACE[locomotion]);
  const k = moveS > 1e-3 ? smooth(Math.min(1, into / moveS)) : 1;
  // Round the ring, never across the landmark: angle and distance from the middle change together.
  const along = (q: number): XZ => {
    let left = Math.max(0, Math.min(1, q)) * dist;
    for (const s of steps) {
      if (left <= s.length || s === steps[steps.length - 1]) return s.point(s.length > 1e-9 ? Math.min(1, left / s.length) : 1);
      left -= s.length;
    }
    return at(place, way[way.length - 1]);
  };
  const here = along(k);
  const moving = into < moveS && dist > 0.05;
  if (moving) return { at: here, heading: headingTo(along(Math.max(0, k - 0.01)), along(Math.min(1, k + 0.01))), moving };
  // Pausing: now and then it turns to look at the landmark; otherwise it keeps facing the way it went.
  return { at: here, heading: look || dist <= 0.05 ? headingTo(here, [cx, cz]) : headingTo(along(0.99), along(1)), moving: false };
}

/** Glide from `from` (where it was shown) onto `to` (where it should now be) over HANDOFF_S, `since` seconds in. */
export function handoff(from: XZ, to: XZ, since: number): XZ {
  const k = smooth(Math.max(0, Math.min(1, since / HANDOFF_S)));
  return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
}

/**
 * The island's clock as the server keeps it, from the time of day on each snapshot and agent message, so visitors'
 * screens agree to within a fraction of a second. Seconds since the island's midnight, counting on past it.
 */
export class IslandClock {
  private offset: number | null = null;

  /** A time of day from the server (0..1), seen at `localMs` on this machine's clock. */
  observe(dayPhase: number, localMs: number): void {
    let off = dayPhase * DAY_S - localMs / 1000;
    if (this.offset === null) return void (this.offset = off);
    // Past midnight the time of day starts again from 0: carry on counting instead.
    while (off < this.offset - DAY_S / 2) off += DAY_S;
    // The server's time of day is whole seconds, so the latest reading is never ahead: keep the largest, unless the
    // two clocks really have drifted apart (a sleeping laptop, a changed clock).
    if (off > this.offset || this.offset - off > 5) this.offset = off;
  }

  /** The island's clock now, in seconds, or null before the first reading. */
  now(localMs: number): number | null {
    return this.offset === null ? null : localMs / 1000 + this.offset;
  }
}

/** How the scene shows it using a landmark (server/src/world/tools/landmarks.ts): climbing it, leaning in, crouching. */
export type LandmarkUse = 'lean' | 'climb' | 'crouch';
/** Seconds each use shows for. */
export const USE_S: Record<LandmarkUse, number> = { climb: 26, lean: 3.5, crouch: 3.5 };
/** How high it climbs, in metres: onto the railed gallery round the Signal Tower's lantern (gfx/landmarks.ts). */
export const CLIMB_M = 14.4;

export interface UsePose {
  /** Metres above where it would be. */
  lift: number;
  /** Radians leaning forward. */
  lean: number;
  /** Its height, as a share of its usual. */
  squash: number;
  /** How far it has gone in from where it stands to hold on to the landmark: 0 not at all, 1 right up against it. */
  reach: number;
}

/**
 * How far from the Signal Tower's middle it holds on at a given height: outside the stone base on the ground, close
 * to the tapering shaft as it climbs, and inside the gallery's rail at the top (gfx/landmarks.ts: base radius 2.5 and
 * 0.9 high, shaft 1.25 tapering to 0.75, gallery rail 1.42 at 14.35 m), with room for its body.
 */
export function climbRadius(lift: number): number {
  return 3 - 1.1 * Math.min(1, lift / 1.2) - (0.45 * lift) / CLIMB_M;
}

/** Where it is on the ground while climbing: from where it stands, in toward the landmark as far as `reach`. */
export function climbAt(place: Place, home: XZ, pose: UsePose): XZ {
  const [cx, cz] = [place.position[0], place.position[2]];
  const d = Math.hypot(home[0] - cx, home[1] - cz);
  if (d < 1e-6) return home;
  const r = d + (climbRadius(pose.lift) - d) * pose.reach;
  return [cx + ((home[0] - cx) / d) * r, cz + ((home[1] - cz) / d) * r];
}

/** Its pose `since` seconds into using a landmark, or null once that is over. */
export function usePose(use: LandmarkUse, since: number): UsePose | null {
  if (since < 0 || since >= USE_S[use]) return null;
  const bump = Math.sin((since / USE_S[use]) * Math.PI); // 0, up to 1, back to 0
  if (use === 'lean') return { lift: 0, lean: 0.4 * bump, squash: 1, reach: 0 };
  if (use === 'crouch') return { lift: 0, lean: 0.15 * bump, squash: 1 - 0.3 * bump, reach: 0 };
  // First the glide back to its spot from wherever it had wandered (HANDOFF_S); then in to the foot of the tower and
  // up it over 5 s, a long look from the top, then down and back out again.
  const up = since - HANDOFF_S;
  const k = up < 0 ? 0 : up < 5 ? up / 5 : since > USE_S.climb - 5 ? (USE_S.climb - since) / 5 : 1;
  return { lift: CLIMB_M * smooth(Math.max(0, (k - 0.2) / 0.8)), lean: 0, squash: 1, reach: smooth(Math.min(1, k / 0.2)) };
}
