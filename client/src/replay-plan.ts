// "While you were away": how the last hours are fitted into 30 to 60 seconds, and where the being is at each moment.
// Pure, so it is tested directly (tests/replay.test.ts); replay.ts plays it on the island.
import type { Replay, ReplayEvent } from '../../shared/replay';
import type { Weather } from '../../shared/types';

export const MIN_SECONDS = 30;
export const MAX_SECONDS = 60;
/** At most this share of the replay is spent on moments; the rest lets the day go by. */
const MOMENT_SHARE = 0.65;
/** Seconds each kind of moment is held on screen, before a busy day squeezes them. */
const HOLD: Record<ReplayEvent['type'], number> = {
  travel: 2.4,
  arrived: 0.5,
  work: 3.2,
  built: 2.2,
  founded: 2.6,
  centerpiece: 2.2,
  path: 1.8,
  planted: 1.8,
  named: 1.8,
  slept: 1.4,
  woke: 1.2,
};

/** A moment, and when (in replay seconds) it starts and ends. */
export interface Cue {
  start: number;
  end: number;
  event: ReplayEvent;
}

export interface ReplayPlan {
  /** Seconds the whole replay lasts. */
  duration: number;
  cues: Cue[];
  /** The island's time (ms) shown at replay second t. */
  timeAt(t: number): number;
}

export function planReplay(r: Replay): ReplayPlan {
  const events = r.events.filter((e) => e.at >= r.from && e.at <= r.to).sort((a, b) => a.at - b.at);
  const raw = events.reduce((s, e) => s + HOLD[e.type], 0);
  const duration = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, raw / MOMENT_SHARE));
  const squeeze = raw ? Math.min(1, (duration * MOMENT_SHARE) / raw) : 1;
  // The clock stands still while a moment is held, and runs at one steady rate between moments.
  const rate = (duration - raw * squeeze) / Math.max(1, r.to - r.from);
  const keys: Array<[t: number, at: number]> = [[0, r.from]];
  const cues: Cue[] = [];
  let t = 0;
  let at = r.from;
  for (const event of events) {
    t += (event.at - at) * rate;
    at = event.at;
    keys.push([t, at]);
    const start = t;
    t += HOLD[event.type] * squeeze;
    keys.push([t, at]);
    cues.push({ start, end: t, event });
  }
  keys.push([duration, r.to]);
  const timeAt = (s: number): number => {
    if (s <= 0) return r.from;
    if (s >= duration) return r.to;
    let i = 1;
    while (i < keys.length - 1 && keys[i][0] < s) i++;
    const [t0, a0] = keys[i - 1];
    const [t1, a1] = keys[i];
    return t1 > t0 ? a0 + ((s - t0) / (t1 - t0)) * (a1 - a0) : a1;
  };
  return { duration, cues, timeAt };
}

export interface ReplayState {
  /** The island's time shown, and its time of day (0 midnight, 0.5 noon). */
  at: number;
  phase: number;
  place: string;
  x: number;
  z: number;
  heading: number;
  moving: boolean;
  asleep: boolean;
}

/** Where the being is, which way it faces and whether it sleeps, at replay second t. */
export function replayStateAt(r: Replay, plan: ReplayPlan, t: number): ReplayState {
  const pos = new Map(r.places.map((p) => [p.id, [p.x, p.z] as const]));
  const at = (id: string) => pos.get(id) ?? [0, 0];
  let place = r.start.place;
  let [x, z] = at(place);
  let heading = 0;
  let moving = false;
  let asleep = r.start.asleep;
  for (const c of plan.cues) {
    if (c.start > t) break;
    const e = c.event;
    if (e.type === 'travel') {
      asleep = false;
      const k = c.end > c.start ? Math.min(1, (t - c.start) / (c.end - c.start)) : 1;
      const p = along(e.path.map(at), k);
      [x, z, heading] = p;
      moving = k < 1;
      if (!moving) place = e.path.at(-1)!;
    } else if (e.type === 'arrived') {
      place = e.place;
      [x, z] = at(place);
      moving = false;
    } else if (e.type === 'slept') asleep = true;
    else if (e.type === 'woke') asleep = false;
  }
  const time = plan.timeAt(t);
  const phase = (((r.phase + (time - r.from) / 86_400_000) % 1) + 1) % 1;
  return { at: time, phase, place, x, z, heading, moving, asleep };
}

/** A point k (0..1) of the way along a path of places, by distance, and the heading there. */
function along(points: ReadonlyArray<readonly [number, number]>, k: number): [number, number, number] {
  const legs = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  let left = k * legs.reduce((s, l) => s + l, 0);
  for (let i = 0; i < legs.length; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const heading = Math.atan2(b[0] - a[0], b[1] - a[1]);
    if (left <= legs[i] || i === legs.length - 1) {
      const f = legs[i] ? Math.min(1, left / legs[i]) : 1;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, heading];
    }
    left -= legs[i];
  }
  const last = points.at(-1) ?? [0, 0];
  return [last[0], last[1], 0];
}

/** The weather the island had at a moment of the replay: the nearest sampled hour (the renderer eases between them). */
export function replayWeather(r: Replay, at: number): Weather | null {
  const w = r.weather;
  if (!w?.length) return null;
  return w[Math.max(0, Math.min(w.length - 1, Math.round((at - r.from) / 3_600_000)))];
}
