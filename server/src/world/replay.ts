// "While you were away": a public timeline of what the being did over the last hours, for the island page to replay.
// Rule 6: it is built from an allowlist of event types and of fields. The text of an event is never read, so no speech
// (not even its own, which can echo a visitor), no visitor name or words and no social mention can reach it. Places,
// works and the things it built are looked up in the world by id, and only their kind, title or place name is kept.
import { REPLAY_WORK_KINDS as WORK_KINDS, type Replay, type ReplayEvent, type ReplayWorkKind as WorkKind } from '../../../shared/replay.js';
import { PLANT_KINDS, STRUCTURE_KINDS } from '../../../shared/types.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { kvGet, ofBeing, type DB } from '../db.js';
import { weatherAt } from './weather.js';
import { World } from './world.js';

export type { Replay, ReplayEvent };

export const REPLAY_DEFAULT_HOURS = 24;
export const REPLAY_MAX_HOURS = 48;
/** The most moments one replay holds; a busier stretch keeps its latest ones. */
export const REPLAY_MAX_EVENTS = 400;

/** The hours asked for, kept between 1 and REPLAY_MAX_HOURS (24 when missing or not a number). */
export function replayHours(param: string | null): number {
  const n = Math.round(Number(param ?? REPLAY_DEFAULT_HOURS));
  if (!Number.isFinite(n)) return REPLAY_DEFAULT_HOURS;
  return Math.max(1, Math.min(REPLAY_MAX_HOURS, n));
}

/** The only event types read, and only their `data` (never their text). */
// Each being's replay is its own doings alone (#187, #266): another being's never enter it.
const READ_TYPES = ['arrived', 'action', 'built', 'planted', 'slept', 'woke'] as const;

interface Row {
  at: number;
  type: string;
  data: string | null;
}

const parse = (r: Pick<Row, 'data'>): Record<string, unknown> => {
  try {
    const d = r.data ? JSON.parse(r.data) : null;
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The moments of a stretch, before it is cut to the hours asked for. */
export interface ReplayBase {
  from: number;
  to: number;
  name: string;
  places: Replay['places'];
  /** Every moment in the stretch, in order of time and not yet capped. */
  events: ReplayEvent[];
  /** Where it last arrived before the stretch, and its last sleep or waking before it. */
  arrivedBefore?: string;
  restBefore?: { type: 'slept' | 'woke'; at: number; minutes: number };
  /** The world's weather seed: the past weather is worked out from it (deterministic, no stored history). */
  weatherSeed: number;
  /** Where it was when the stretch was built, for a stretch with no arrival or journey to go by. */
  here: string;
}

/** The replay of the last `hours` before `now`. */
export function buildReplay(db: DB, world: World, now: number, hours: number, being: BeingId = MURMEL): Replay {
  return cutReplay(replayBase(db, world, now, hours, being), hours);
}

/** Reads the moments of the last `hours` once; cutReplay() then makes the replay for any shorter stretch from it. */
export function replayBase(db: DB, world: World, now: number, hours: number, being: BeingId = MURMEL): ReplayBase {
  const mine = ofBeing(being);
  const to = now;
  const from = now - hours * 3600_000;
  const known = (id: unknown): id is string => typeof id === 'string' && world.locations.has(id);
  const rows = db
    .prepare(
      `SELECT at, type, data FROM events WHERE at >= ? AND at < ? AND ${mine} AND type IN (${READ_TYPES.map(() => '?').join(', ')}) ORDER BY at, id`,
    )
    .all(from, to, ...READ_TYPES) as Row[];

  const title = worksById(
    db,
    rows.map((r) => parse(r).artifactId),
  );
  const before = lastBefore(db, from, mine);
  const body = world.body(being);
  const here = known(body.locationId) ? body.locationId : 'burrow';
  const isTrip = (d: Record<string, unknown>): d is { path: string[] } =>
    Array.isArray(d.path) && d.path.length >= 2 && d.path.every(known);
  const firstTrip = rows.map(parse).find(isTrip)?.path[0];
  // The same start as cutReplay() gives the whole stretch, so works are placed where it was.
  let place: string = known(before.arrivedBefore) ? before.arrivedBefore : (firstTrip ?? here);
  const events: ReplayEvent[] = [];
  for (const r of rows) {
    const d = parse(r);
    if (r.type === 'arrived' && known(d.locationId)) {
      place = d.locationId;
      events.push({ at: r.at, type: 'arrived', place });
    } else if (r.type === 'action' && isTrip(d)) {
      events.push({ at: r.at, type: 'travel', path: d.path.map(String) });
    } else if (r.type === 'action' && typeof d.artifactId === 'number' && WORK_KINDS.includes(d.kind as WorkKind) && !d.exhibit) {
      const w = title.get(d.artifactId);
      if (w) events.push({ at: r.at, type: 'work', id: w.id, kind: w.kind, title: w.title, place });
    } else if (r.type === 'built' && typeof d.structureId === 'string') {
      const st = world.structures.get(d.structureId);
      const what = st && (st.kind === 'custom' || (STRUCTURE_KINDS as readonly string[]).includes(st.kind)) ? st.kind : null;
      if (st && what && known(st.locationId)) events.push({ at: r.at, type: 'built', what, place: st.locationId });
    } else if (r.type === 'built' && known(d.locationId)) {
      const founded = world.locations.get(d.locationId)!.foundedAt;
      const isNew = founded !== undefined && Math.abs(founded - r.at) < 60_000;
      events.push({ at: r.at, type: isNew ? 'founded' : 'centerpiece', place: d.locationId });
    } else if (r.type === 'planted' && typeof d.plantId === 'string') {
      const p = world.plants.get(d.plantId);
      if (p && (PLANT_KINDS as readonly string[]).includes(p.kind) && known(p.locationId))
        events.push({ at: r.at, type: 'planted', plant: p.kind, place: p.locationId });
    } else if (r.type === 'slept') {
      const minutes = Number(d.minutes);
      events.push({ at: r.at, type: 'slept', minutes: Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0 });
    } else if (r.type === 'woke') {
      events.push({ at: r.at, type: 'woke' });
    }
  }
  // Paths and names are kept with their own times in the world, rather than read from the sentence that told of them.
  // Only this being's own (#266): every being lays paths and names places.
  for (const [x, y, at, by] of kvGet<Array<[string, string, number, BeingId?]>>(db, 'paths') ?? [])
    if (at >= from && at < to && (by ?? MURMEL) === being && known(x) && known(y)) events.push({ at, type: 'path', place: x, to: y });
  const namedBy = kvGet<Record<string, BeingId>>(db, 'placeRenamedBy') ?? {};
  for (const [id, at] of Object.entries(kvGet<Record<string, number>>(db, 'placeRenamedAt') ?? {}))
    if (at >= from && at < to && (namedBy[id] ?? MURMEL) === being && known(id)) events.push({ at, type: 'named', place: id });

  events.sort((a, b) => a.at - b.at);
  return {
    from,
    to,
    name: body.identity.name || '',
    places: [...world.locations.values()].map((l) => ({ id: l.id, name: l.name, x: l.position[0], z: l.position[2] })),
    events,
    arrivedBefore: known(before.arrivedBefore) ? before.arrivedBefore : undefined,
    restBefore: before.restBefore,
    here,
    weatherSeed: world.weatherSeed,
  };
}

/** The replay of the last `hours` of a base (no more than the base holds), capped at REPLAY_MAX_EVENTS moments. */
export function cutReplay(base: ReplayBase, hours: number): Replay {
  let from = Math.max(base.from, base.to - hours * 3600_000);
  let events = base.events.filter((e) => e.at >= from);
  if (events.length > REPLAY_MAX_EVENTS) {
    // A busier stretch keeps its latest moments, and begins with the first of them.
    events = events.slice(-REPLAY_MAX_EVENTS);
    from = events[0].at;
  }
  return {
    from,
    to: base.to,
    hours,
    phase: World.dayPhase(from),
    name: base.name,
    start: startAt(base, from),
    places: base.places,
    weather: hourlyWeather(base.weatherSeed, from, base.to),
    events,
  };
}

/** The weather at `from` and at every hour after it, up to `to` (an hour's worth is the same size each time). */
export function hourlyWeather(seed: number, from: number, to: number): Replay['weather'] {
  const out: Replay['weather'] = [];
  for (let t = from; t < to + 3600_000; t += 3600_000) out.push(weatherAt(t, seed));
  return out;
}

/** Where it was and whether it slept when a stretch began: its last arrival before, else where its first journey set off,
 * else where it is now. */
function startAt(base: ReplayBase, from: number): Replay['start'] {
  let place = base.arrivedBefore;
  let rest = base.restBefore;
  let firstTrip: string | undefined;
  for (const e of base.events) {
    if (e.at < from) {
      if (e.type === 'arrived') place = e.place;
      else if (e.type === 'slept') rest = { type: 'slept', at: e.at, minutes: e.minutes };
      else if (e.type === 'woke') rest = { type: 'woke', at: e.at, minutes: 0 };
    } else if (e.type === 'travel') {
      firstTrip = e.path[0];
      break;
    }
  }
  const asleep = rest?.type === 'slept' && rest.at + rest.minutes * 60_000 > from;
  return { place: place ?? firstTrip ?? base.here, asleep };
}

/** Each work's id, kind and title (never its text, statement or content). */
function worksById(db: DB, ids: unknown[]): Map<number, { id: number; kind: WorkKind; title: string }> {
  const wanted = [...new Set(ids.filter((id): id is number => Number.isInteger(id)))];
  const out = new Map<number, { id: number; kind: WorkKind; title: string }>();
  if (!wanted.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artifacts'").get()) return out;
  const rows = db
    .prepare(`SELECT id, kind, title FROM artifacts WHERE id IN (${wanted.map(() => '?').join(', ')})`)
    .all(...wanted) as Array<{ id: number; kind: string; title: string }>;
  for (const r of rows)
    if ((WORK_KINDS as readonly string[]).includes(r.kind)) out.set(r.id, { id: r.id, kind: r.kind as WorkKind, title: String(r.title) });
  return out;
}

/** Its last arrival, and its last sleep or waking, before a moment. */
function lastBefore(db: DB, from: number, mine: string): Pick<ReplayBase, 'arrivedBefore' | 'restBefore'> {
  const arrived = db
    .prepare(`SELECT data FROM events WHERE type = 'arrived' AND at < ? AND ${mine} ORDER BY at DESC, id DESC LIMIT 1`)
    .get(from) as Pick<Row, 'data'> | undefined;
  const rest = db
    .prepare(`SELECT at, type, data FROM events WHERE type IN ('slept', 'woke') AND at < ? AND ${mine} ORDER BY at DESC, id DESC LIMIT 1`)
    .get(from) as Row | undefined;
  const id = arrived ? parse(arrived).locationId : undefined;
  const minutes = rest ? Number(parse(rest).minutes ?? 0) : 0;
  return {
    arrivedBefore: typeof id === 'string' ? id : undefined,
    restBefore: rest && { type: rest.type === 'slept' ? 'slept' : 'woke', at: rest.at, minutes: Number.isFinite(minutes) ? minutes : 0 },
  };
}

/** Builds the longest replay at most once a minute, and cuts each request's hours from it. Visitors asking for different
 * hours in turn share one read of the events. */
export class ReplayCache {
  /** Each being's longest stretch (#266). */
  private readonly bases = new Map<BeingId, ReplayBase>();
  /** How many times the events have been read: for the tests. */
  builds = 0;
  constructor(
    private readonly db: DB,
    private readonly world: World,
    private readonly maxAgeMs = 60_000,
  ) {}

  get(hours: number, now = Date.now(), being: BeingId = MURMEL): Replay {
    let base = this.bases.get(being);
    if (!base || now - base.to > this.maxAgeMs || now < base.to) {
      base = replayBase(this.db, this.world, now, REPLAY_MAX_HOURS, being);
      this.bases.set(being, base);
      this.builds++;
    }
    return cutReplay(base, Math.min(hours, REPLAY_MAX_HOURS));
  }
}
