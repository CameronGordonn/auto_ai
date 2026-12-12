import type {
  AgentState,
  BeingBody,
  Item,
  Locomotion,
  Location,
  Plant,
  PlantKind,
  Structure,
  Travel,
  Vec3,
  VisitorRecord,
  Weather,
  WorldEvent,
  WorldSnapshot,
} from '../../../shared/types.js';
import { SEED_FORM } from '../../../shared/form.js';
import {
  type XZ,
  along,
  facingLandmark,
  footprint,
  legRoute,
  outside,
  routeLength,
  decorPlace,
  standingSpot,
  standRadius,
} from '../../../shared/spots.js';
import { eventBeing, insertEvent, keyOf, kvGet, kvSet, recentEvents, type DB } from '../db.js';
import { FEATURES, MURMEL, type BeingId, type Feature } from '../../../shared/beings.js';
import { DEFAULT_MEETING, type MeetingRules } from './meeting.js';
import { Projects } from './projects.js';
import { dayOf } from './digest.js';
import { ISLAND_RADIUS, LOCATIONS, MIN_PLACE_GAP, mapPlaces } from '../../../shared/map.js';
import { initialItems } from './map.js';
import { newWeatherSeed, weatherAt } from './weather.js';

export { ISLAND_RADIUS, MIN_PLACE_GAP };
export const MAX_PLACES = 32;
/** New places sit this far from where they're founded, and at least MIN_PLACE_GAP from any other place. */
export const FOUND_DISTANCE: [number, number] = [14, 20];
export const MAX_PATH_LENGTH = 26;
export const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;
export type Compass = (typeof COMPASS)[number];
/** Compass → angle on the ground plane (north = -z, east = +x). */
export const COMPASS_ANGLE: Record<Compass, number> = {
  north: -Math.PI / 2,
  northeast: -Math.PI / 4,
  east: 0,
  southeast: Math.PI / 4,
  south: Math.PI / 2,
  southwest: (3 * Math.PI) / 4,
  west: Math.PI,
  northwest: (-3 * Math.PI) / 4,
};

/** World units per second for each way of moving. */
export const SPEED: Record<Locomotion, number> = {
  fly: 6,
  swim: 4,
  roll: 4,
  hop: 3,
  float: 2.5,
  crawl: 1.5,
};

// Need drift rates, per second.
const ENERGY_DRAIN_AWAKE = 1 / (10 * 3600); // empty after ~10h awake
const ENERGY_DRAIN_MOVING = 1 / (2 * 3600); // extra drain while traveling
const ENERGY_RESTORE_SLEEP = 1 / (2 * 3600); // full after ~2h sleep
/** Hours a full stomach lasts while awake (twice that asleep). */
export const SATIETY_HOURS = 16;
const SATIETY_DRAIN = 1 / (SATIETY_HOURS * 3600);
const MOOD_RELAX = 1 / (6 * 3600); // mood drifts toward its resting level
/** Where mood settles: a little higher at home or among things it built or grew. */
export const MOOD_REST = 0;
export const MOOD_REST_COMFORT = 0.2;
/** Most mood that being met (visitors, gifts, sales) can add in one day, so it can't be pumped. */
export const MET_LIFT_PER_DAY = 0.4;

type Listener = (
  msg: { kind: 'event'; event: WorldEvent } | { kind: 'items' } | { kind: 'agent' } | { kind: 'world' } | { kind: 'hidden'; id: number },
) => void;

export const MAX_STRUCTURES_PER_LOCATION = 4;
export const MAX_PLANTS_PER_LOCATION = 4;
export const MAX_ITEMS_PER_LOCATION = 12;
export const MAX_VISITOR_RECORDS = 2000;
/** Hours for each plant to mature, then hours between yields once mature. */
export const PLANT_GROWTH: Record<
  PlantKind,
  { matureHours: number; yieldEveryHours: number; yields: { kind: string; name: string; description: string } }
> = {
  berry_bush: {
    matureHours: 8,
    yieldEveryHours: 6,
    yields: { kind: 'berry', name: 'fresh berries', description: 'Berries from a bush you planted. Edible.' },
  },
  flower: {
    matureHours: 4,
    yieldEveryHours: 8,
    yields: { kind: 'nectar', name: 'drop of nectar', description: 'Sweet nectar from a flower you planted. Edible.' },
  },
  seed_grass: {
    matureHours: 6,
    yieldEveryHours: 12,
    yields: { kind: 'seed', name: 'grass seeds', description: 'Seeds from grass you planted. Edible, or plant them.' },
  },
};

/** Wild food that gathers again in the garden, one at a time: enough berries to nearly live on, not a feast; planting gives a reserve. */
export const WILD_FOOD: Array<{ kind: string; name: string; description: string; locationId: string; everyHours: number }> = [
  { kind: 'berry', name: 'blue berries', description: 'A cluster of sour blue berries. Edible.', locationId: 'garden', everyHours: 6 },
  {
    kind: 'seed',
    name: 'handful of seeds',
    description: 'Small speckled seeds. Edible, or plant them.',
    locationId: 'garden',
    everyHours: 24,
  },
];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Who made or planted a thing (#187): Murmel unless it says another being. */
export const ownerOf = (x: { by?: BeingId }): BeingId => x.by ?? MURMEL;
/** The being that founded a place (#266): Murmel for every place founded before there were others. */
export const founderOf = (l: { foundedBy?: BeingId }): BeingId => l.foundedBy ?? MURMEL;

/**
 * Whether a being perceives an item (#187). Every item from before there was a second being, and every one that
 * names no being (the garden's wild food, visitors' offerings), is Murmel's world, as it always was. Another being
 * perceives only its own: what it made, dropped or grew, and the wild food that gathers at its home. So neither ever
 * sees, takes or eats the other's, until #188 decides how they meet.
 */
export const perceives = (being: BeingId, i: Item): boolean => (i.by ?? MURMEL) === being;

/** The wild food a being finds (#187): Murmel's in the garden as always; another being's the same kinds, at its home. */
function wildFor(being: BeingId, home: string | undefined) {
  return WILD_FOOD.map((w) =>
    being === MURMEL
      ? { ...w, key: w.kind, idSuffix: w.kind, by: undefined as BeingId | undefined }
      : { ...w, locationId: home ?? w.locationId, key: `${w.kind}:${being}`, idSuffix: `${w.kind}-${being}`, by: being },
  );
}

/** The `being` field for an event about this being: none for Murmel, so its events read as they always have. */
export const whose = (being: BeingId | undefined): { being?: BeingId } => (being && being !== MURMEL ? { being } : {});

/** The key a being's state is saved under: `agent` for Murmel, as before #186, and `agent:<id>` for any other. */
export const beingKey = (id: BeingId): string => keyOf(id, 'agent');

/** Up a landmark, seeing from its top until `until`. */
export type Vantage = { locationId: string; height: number; until: number };

const ALL_FEATURES: ReadonlySet<Feature> = new Set(FEATURES);
const NO_FEATURES: ReadonlySet<Feature> = new Set();

export class World {
  readonly locations = new Map<string, Location>();
  readonly items = new Map<string, Item>();
  readonly structures = new Map<string, Structure>();
  readonly plants = new Map<string, Plant>();
  readonly visitors = new Map<string, VisitorRecord>();
  /** Work it holds across days (#192). */
  readonly projects: Projects;
  /** Names of visitors connected right now (display name → connection count). */
  readonly present = new Map<string, number>();
  /** Each being's body and state (position, travel, needs, identity and form), by being id (#186). */
  readonly beings = new Map<BeingId, AgentState>();
  /** Murmel's state: the one being, until a second shares the island (#187). */
  get agent(): AgentState {
    return this.beings.get(MURMEL)!;
  }
  set agent(a: AgentState) {
    this.beings.set(MURMEL, a);
  }
  /**
   * Every being's body, with its id, as the client draws them (#218). Beings the keeper keeps off the public site
   * (`hidden`, #187) are left out unless `all` is asked for (the keeper's own browser and desk).
   */
  bodies(all = true): BeingBody[] {
    return [...this.beings].filter(([id]) => all || !this.hidden.has(id)).map(([id, a]) => ({ id, ...a }));
  }
  /** Beings drawn and narrated only for the keeper (NEIGHBOUR_PUBLIC or BEING_<ID>_PUBLIC off, #187, #266). Never Murmel. */
  readonly hidden = new Set<BeingId>();
  /** Beings whose bodies rest without ticking, because the keeper switched them off (#187, #266). */
  readonly dormant = new Set<BeingId>();
  /** What each being after Murmel may do beyond living in the world, as the keeper set it (#266). */
  readonly features = new Map<BeingId, ReadonlySet<Feature>>();
  /** Which wall of The Gallery hangs each being's work (#266): Murmel's is the back wall, 0; others are given theirs as they arrive. */
  readonly walls = new Map<BeingId, number>([[MURMEL, 0]]);
  /** Each other being's projects (#266), made when first asked for; Murmel's are `projects`, as before. */
  private readonly othersProjects = new Map<BeingId, Projects>();
  /** A being's projects: Murmel's are `projects`; another's are its own rows. */
  projectsOf(being: BeingId): Projects {
    if (being === MURMEL) return this.projects;
    let p = this.othersProjects.get(being);
    if (!p) this.othersProjects.set(being, (p = new Projects(this.db, being)));
    return p;
  }
  /** A being's features: all of them for Murmel; for another, what the keeper set (none if it set nothing). */
  featuresOf(being: BeingId): ReadonlySet<Feature> {
    return being === MURMEL ? ALL_FEATURES : (this.features.get(being) ?? NO_FEATURES);
  }
  /** Whether visitors may see this event: not when it is about a being the keeper keeps off the public site. */
  publicEvent(e: Pick<WorldEvent, 'being'>): boolean {
    return !this.hidden.has(eventBeing(e));
  }

  /**
   * Where a new being starts: the place asked for, or, when a founded place pushed it off the map, the nearest map place
   * still here (never a founded one). Null if none is left.
   */
  private homeFor(id: string): Location | null {
    const asked = this.locations.get(id);
    if (asked) return asked;
    const want = LOCATIONS.find((l) => l.id === id)?.position;
    const mapIds = new Set(LOCATIONS.map((l) => l.id));
    let best: Location | null = null;
    let bestD = Infinity;
    for (const l of this.locations.values()) {
      if (!mapIds.has(l.id)) continue;
      const d = want ? Math.hypot(l.position[0] - want[0], l.position[2] - want[2]) : 0;
      if (d < bestD) [best, bestD] = [l, d];
    }
    return best;
  }

  /**
   * A second being comes to live here (#187): an unborn body at `locationId`, recorded in the kv's list of beings so it
   * is born once. Its brain's first moment is its birth. Does nothing for a being that already lives here.
   */
  addBeing(id: BeingId, locationId: string): AgentState {
    const had = this.beings.get(id);
    if (had) return had;
    const here = this.homeFor(locationId);
    if (!here) {
      console.warn(`[world] no place for ${id} to start at (${locationId} is gone); not adding it yet`);
      return World.newAgent([0, 0, 0]);
    }
    locationId = here.id;
    const a = { ...World.newAgent(here.position), locationId, home: locationId };
    this.beings.set(id, a);
    kvSet(this.db, 'beings', [...this.beings.keys()]);
    kvSet(this.db, beingKey(id), a);
    this.standClear(id);
    this.agentChanged();
    return a;
  }
  /** A being's body and state. Throws for a being that does not live here. */
  body(being: BeingId = MURMEL): AgentState {
    const a = this.beings.get(being);
    if (!a) throw new Error(`no being ${being} on the island`);
    return a;
  }
  private listeners = new Set<Listener>();
  /** Tools being run right now, innermost last (a ritual runs tools inside its own call). */
  private toolStack: Array<{ tool: string; being: BeingId }> = [];
  private dirty = false;
  /** When each kind of wild food last gathered again (kind → ms). */
  private lastWildAt: Record<string, number>;
  /** How much being met has lifted each being's mood today (in memory; a restart starts the day afresh). */
  private metToday = new Map<BeingId, { day: string; total: number }>();
  /** The island's own weather seed, kept so a restart doesn't change the weather. */
  readonly weatherSeed: number;
  /** Each being up a landmark (the Signal Tower), seeing from its top until then; in memory, and ended by setting off. */
  private readonly vantages = new Map<BeingId, Vantage>();
  /** When each being last used each place's landmark (in memory). */
  private readonly landmarkUses = new Map<BeingId, Map<string, number>>();

  constructor(
    private db: DB,
    now = Date.now(),
  ) {
    this.projects = new Projects(db);
    // The map's places (shared/map.ts), less any a founded place already holds the ground of, then the being's own.
    const founded = kvGet<Location[]>(db, 'foundedPlaces') ?? [];
    for (const l of mapPlaces(founded)) this.locations.set(l.id, l);
    // Places and paths the being made.
    for (const l of founded) this.locations.set(l.id, { ...l, neighbors: [] });
    for (const [x, y] of kvGet<Array<[string, string, number]>>(db, 'paths') ?? []) this.connect(x, y);
    for (const l of founded) {
      const here = this.locations.get(l.id)!;
      for (const n of l.neighbors) if (this.locations.has(n) && !here.neighbors.includes(n)) this.connect(l.id, n);
    }
    const savedItems = kvGet<Item[]>(db, 'items');
    for (const it of savedItems ?? initialItems(now)) this.items.set(it.id, it);
    for (const st of kvGet<Structure[]>(db, 'structures') ?? []) this.structures.set(st.id, st);
    for (const pl of kvGet<Plant[]>(db, 'plants') ?? []) this.plants.set(pl.id, pl);
    for (const v of kvGet<VisitorRecord[]>(db, 'visitors') ?? []) this.visitors.set(v.name.toLowerCase(), v);
    // Places the being has renamed keep their id; only the display name changes.
    for (const [id, name] of Object.entries(kvGet<Record<string, string>>(db, 'placeNames') ?? {})) {
      const l = this.locations.get(id);
      if (l) this.locations.set(id, { ...l, name });
    }
    for (const id of kvGet<BeingId[]>(db, 'beings') ?? [MURMEL])
      this.beings.set(id, kvGet<AgentState>(db, beingKey(id)) ?? World.newAgent(this.loc('burrow').position));
    this.standClear(); // saves from before standing spots have them at the place's middle, inside the landmark
    // A fresh clock starts now, so a restart never makes food appear at once.
    const wild = kvGet<Record<string, number>>(db, 'wild') ?? {};
    this.lastWildAt = {
      ...Object.fromEntries(Object.entries(wild).filter(([k]) => k.includes(':'))), // other beings' (#187)
      ...Object.fromEntries(WILD_FOOD.map((w) => [w.kind, wild[w.kind] ?? now])),
    };
    this.weatherSeed = kvGet<number>(db, 'weatherSeed') ?? newWeatherSeed();
    kvSet(db, 'weatherSeed', this.weatherSeed);
    this.save();
  }

  static newAgent(home: Vec3): AgentState {
    return {
      identity: { name: '', selfDescription: '', form: SEED_FORM, bornAt: 0, formHistory: [] },
      mode: 'unborn',
      locationId: 'burrow',
      position: [...home],
      heading: 0,
      travel: null,
      needs: { energy: 1, satiety: 0.8, mood: 0.2 },
      goal: '',
      sleepUntil: 0,
      thinkingMode: 'quick',
      lastSaid: null,
    };
  }

  // ---------- queries ----------

  loc(id: string): Location {
    const l = this.locations.get(id);
    if (!l) throw new Error(`unknown location ${id}`);
    return l;
  }

  /**
   * The items lying at a place. With `being`, only those it perceives (#187): the island's own (wild food, visitors'
   * offerings) and its own, never another being's notes, drops or harvest, until #188 decides how they meet.
   */
  itemsAt(locationId: string, being?: BeingId): Item[] {
    return [...this.items.values()].filter(
      (i) => i.locationId === locationId && !i.heldByAgent && (being === undefined || perceives(being, i)),
    );
  }

  /** What a being is carrying (#187: each being its own; items from before beings had ids are Murmel's). */
  heldItems(being: BeingId = MURMEL): Item[] {
    return [...this.items.values()].filter((i) => i.heldByAgent && (i.heldBy ?? MURMEL) === being);
  }

  /** 0 = midnight, 0.25 = 6am, 0.5 = noon, based on the server's local clock. */
  static dayPhase(now: number): number {
    const d = new Date(now);
    return (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  }

  /** The weather on the island now (world/weather.ts). */
  weather(now = Date.now()): Weather {
    return weatherAt(now, this.weatherSeed);
  }

  /** Shortest path (by hops) between two locations, inclusive of both ends. */
  findPath(from: string, to: string): string[] | null {
    if (from === to) return [from];
    const prev = new Map<string, string>();
    const queue = [from];
    const seen = new Set([from]);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const n of this.loc(cur).neighbors) {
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

  /** What is built at a place; with `being`, only what that being built (#187), as it perceives them. */
  structuresAt(locationId: string, being?: BeingId): Structure[] {
    return [...this.structures.values()].filter((s) => s.locationId === locationId && (being === undefined || ownerOf(s) === being));
  }

  /** What grows at a place; with `being`, only what that being planted (#187). */
  plantsAt(locationId: string, being?: BeingId): Plant[] {
    return [...this.plants.values()].filter((p) => p.locationId === locationId && (being === undefined || ownerOf(p) === being));
  }

  /** First free decoration slot at a location (structures and plants share 8 slots). */
  freeSlot(locationId: string): number | null {
    const used = new Set([...this.structuresAt(locationId), ...this.plantsAt(locationId)].map((x) => x.slot));
    for (let i = 0; i < 8; i++) if (!used.has(i)) return i;
    return null;
  }

  visitor(name: string): VisitorRecord | undefined {
    return this.visitors.get(name.toLowerCase());
  }

  /** Record a visitor arriving or acting. Returns the record. */
  touchVisitor(name: string, now: number, what: 'arrive' | 'message' | 'offering' | 'received'): VisitorRecord {
    const key = name.toLowerCase();
    const v = this.visitors.get(key) ?? { name, firstSeen: now, lastSeen: now, visits: 0, messages: 0, giftsGiven: 0, giftsReceived: 0 };
    if (what === 'arrive' && now - v.lastSeen > 30 * 60_000) v.visits++;
    if (what === 'arrive' && v.visits === 0) v.visits = 1;
    if (what === 'message') v.messages++;
    if (what === 'offering') v.giftsGiven++;
    if (what === 'received') v.giftsReceived++;
    v.lastSeen = now;
    this.visitors.set(key, v);
    if (this.visitors.size > MAX_VISITOR_RECORDS) {
      // Forget the visitor seen longest ago (never someone who is here now).
      let oldest: VisitorRecord | undefined;
      for (const [k, r] of this.visitors) if (k !== key && !this.present.has(k) && (!oldest || r.lastSeen < oldest.lastSeen)) oldest = r;
      if (oldest) this.visitors.delete(oldest.name.toLowerCase());
    }
    this.dirty = true;
    return v;
  }

  private connect(x: string, y: string): void {
    const a = this.locations.get(x);
    const b = this.locations.get(y);
    if (!a || !b || x === y) return;
    if (!a.neighbors.includes(y)) this.locations.set(x, { ...a, neighbors: [...a.neighbors, y] });
    const b2 = this.locations.get(y)!;
    if (!b2.neighbors.includes(x)) this.locations.set(y, { ...b2, neighbors: [...b2.neighbors, x] });
  }

  /** Open ground in a compass direction from a place, or null if there's none. */
  findOpenSpot(fromId: string, direction: Compass): [number, number] | null {
    const from = this.loc(fromId).position;
    const base = COMPASS_ANGLE[direction];
    for (const da of [0, 0.25, -0.25, 0.5, -0.5]) {
      for (let d = FOUND_DISTANCE[0]; d <= FOUND_DISTANCE[1]; d += 2) {
        const x = from[0] + Math.cos(base + da) * d;
        const z = from[2] + Math.sin(base + da) * d;
        if (Math.hypot(x, z) > ISLAND_RADIUS - 4) continue;
        if ([...this.locations.values()].some((l) => Math.hypot(l.position[0] - x, l.position[2] - z) < MIN_PLACE_GAP)) continue;
        return [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
      }
    }
    return null;
  }

  /** The places founded on the island; with `being`, only those it founded (#266). */
  foundedPlaces(being?: BeingId): Location[] {
    return [...this.locations.values()].filter((l) => l.foundedAt && (being === undefined || founderOf(l) === being));
  }

  /** Adds a new place, joined by a path to `fromId`. */
  foundPlace(fromId: string, place: Omit<Location, 'neighbors' | 'kind'>): Location {
    const loc: Location = { ...place, kind: 'clearing', neighbors: [] };
    this.locations.set(loc.id, loc);
    this.connect(fromId, loc.id);
    this.persistPlaces();
    this.worldChanged();
    this.standClear(); // the new centerpiece may reach where it stands
    return this.loc(loc.id);
  }

  layPath(x: string, y: string, now = Date.now(), being: BeingId = MURMEL): void {
    this.connect(x, y);
    const paths = kvGet<Array<[string, string, number, BeingId?]>>(this.db, 'paths') ?? [];
    paths.push(being === MURMEL ? [x, y, now] : [x, y, now, being]);
    kvSet(this.db, 'paths', paths);
    this.worldChanged();
  }

  /** Paths laid since `t`; with `being`, only those it laid (#266: each being has its own day's share). */
  pathsLaidSince(t: number, being?: BeingId): number {
    return (kvGet<Array<[string, string, number, BeingId?]>>(this.db, 'paths') ?? []).filter(
      (p) => (p[2] ?? 0) >= t && (being === undefined || (p[3] ?? MURMEL) === being),
    ).length;
  }

  /** Replace a founded place's centerpiece. */
  setLandmark(id: string, landmark: Location['landmark'], now = Date.now()): void {
    const l = this.loc(id);
    this.locations.set(id, { ...l, landmark, redesignedAt: now });
    this.persistPlaces();
    this.worldChanged();
    // A bigger centerpiece may now reach where a being there stood.
    for (const [being, a] of this.beings) if (a.locationId === id) this.standClear(being);
  }

  /** The being's vantage, if it is up a landmark. */
  vantageOf(being: BeingId = MURMEL): Vantage | null {
    return this.vantages.get(being) ?? null;
  }

  setVantage(being: BeingId, v: Vantage | null): void {
    if (v) this.vantages.set(being, v);
    else this.vantages.delete(being);
  }

  /** When the being last used each place's landmark. */
  landmarkUsedAt(being: BeingId = MURMEL): Map<string, number> {
    let m = this.landmarkUses.get(being);
    if (!m) this.landmarkUses.set(being, (m = new Map()));
    return m;
  }

  /** Standing at its place's standing spot (shared/spots.ts), not travelling: where it can use the landmark. */
  atStandingSpot(being: BeingId = MURMEL): boolean {
    const a = this.body(being);
    const l = this.locations.get(a.locationId);
    if (a.travel || !l) return false;
    const d = Math.hypot(a.position[0] - l.position[0], a.position[2] - l.position[2]);
    return d >= footprint(l) - 1e-6 && d <= standRadius(l) + 0.5;
  }

  /** How high it sees from at this place now, if it climbed its landmark; else null. */
  vantageAt(locationId: string, now: number, being: BeingId = MURMEL): number | null {
    const v = this.vantageOf(being);
    return v && v.locationId === locationId && now < v.until && !this.body(being).travel ? v.height : null;
  }

  /** The newest of the last `scan` events that matches, or undefined. */
  lastEvent(match: (e: WorldEvent) => boolean, scan = 1000): WorldEvent | undefined {
    return this.eventsWhere(match, scan)[0];
  }

  /** Of the last `scan` events, those that match, newest first: one read for several lookups. */
  eventsWhere(match: (e: WorldEvent) => boolean, scan = 1000): WorldEvent[] {
    return recentEvents(this.db, scan).reverse().filter(match);
  }

  /**
   * While a being is at a place, keep it beside the landmark, not inside it, nor inside a neighbour's that reaches over.
   * With no being named, every being: a change to the ground may move any of them.
   */
  standClear(being?: BeingId): void {
    if (being === undefined) {
      for (const id of this.beings.keys()) this.standClear(id);
      return;
    }
    const a = this.body(being);
    const l = this.locations.get(a.locationId);
    if (a.travel || !l) return;
    const was: XZ = [a.position[0], a.position[2]];
    const places = this.places();
    let at = outside(l, was);
    const over = places.find((o) => o !== l && Math.hypot(at[0] - o.position[0], at[1] - o.position[2]) < footprint(o));
    if (over) at = standingSpot(l, over, places); // beside both
    if (at === was) return;
    a.position = [at[0], l.position[1], at[1]];
    a.heading = facingLandmark(l, at);
    this.agentChanged();
  }

  private persistPlaces(): void {
    kvSet(this.db, 'foundedPlaces', this.foundedPlaces());
  }

  renamedAt(id: string): number | undefined {
    return kvGet<Record<string, number>>(this.db, 'placeRenamedAt')?.[id];
  }

  /**
   * Whose a place's name is (#266): the being that last renamed it, or else its founder. An original place that was
   * never renamed has the island's own name, `undefined`, which any being may change.
   */
  namerOf(id: string): BeingId | undefined {
    const by = kvGet<Record<string, BeingId>>(this.db, 'placeRenamedBy')?.[id];
    if (by) return by;
    if (this.renamedAt(id)) return MURMEL; // renamed before names had owners: only Murmel could
    const l = this.loc(id);
    return l.foundedAt ? founderOf(l) : undefined;
  }

  renamePlace(id: string, name: string, now = Date.now(), being: BeingId = MURMEL): void {
    const l = this.loc(id);
    this.locations.set(id, { ...l, name });
    if (l.foundedAt) this.persistPlaces();
    const names = kvGet<Record<string, string>>(this.db, 'placeNames') ?? {};
    names[id] = name;
    kvSet(this.db, 'placeNames', names);
    const at = kvGet<Record<string, number>>(this.db, 'placeRenamedAt') ?? {};
    at[id] = now;
    kvSet(this.db, 'placeRenamedAt', at);
    const by = kvGet<Record<string, BeingId>>(this.db, 'placeRenamedBy') ?? {};
    by[id] = being;
    kvSet(this.db, 'placeRenamedBy', by);
    this.worldChanged();
  }

  /**
   * The world as a client sees it. `all` (the default, and the keeper's browser) shows everything; a visitor's leaves
   * out a hidden being (NEIGHBOUR_PUBLIC=false, #187): its body, its events and what it made.
   */
  snapshot(now = Date.now(), all = true): WorldSnapshot {
    const shown = (x: { by?: BeingId }) => all || !x.by || !this.hidden.has(x.by);
    return {
      // Every being's body (#218); `agent` stays Murmel's, for clients from before there could be more than one.
      beings: this.bodies(all),
      locations: [...this.locations.values()],
      items: [...this.items.values()].filter(shown),
      structures: [...this.structures.values()].filter(shown),
      plants: [...this.plants.values()].filter(shown),
      agent: this.agent,
      dayPhase: World.dayPhase(now),
      weather: this.weather(now),
      recentEvents: this.withoutHidden(recentEvents(this.db, 60), all).filter((e) => all || this.publicEvent(e)),
    };
  }

  /** What of the items, structures and plants a visitor may see: all, unless a hidden being made it (#187). */
  shownTo<T extends { by?: BeingId }>(xs: Iterable<T>, all: boolean): T[] {
    return [...xs].filter((x) => all || !x.by || !this.hidden.has(x.by));
  }

  // ---------- mutation ----------

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Run a tool so that every event it emits records which tool it was (`data.tool`), for the weekly
   * review and analysis that would otherwise have to guess the tool from the narrated sentence.
   */
  withTool<T>(tool: string, fn: () => T, being: BeingId = MURMEL): T {
    this.toolStack.push({ tool, being });
    try {
      return fn();
    } finally {
      this.toolStack.pop();
    }
  }

  /**
   * The keeper takes a visitor's chat line off the public stream, or puts it back: once hidden it leaves every open
   * page and the backlog a new visitor gets. Only visitors' chat lines. The being's memory of it is its own, and the
   * privacy check on its posts still knows the words. Returns whether there was such a line.
   */
  hideChat(id: number, hidden: boolean, now = Date.now()): boolean {
    if (!this.db.prepare("SELECT 1 FROM events WHERE id = ? AND type = 'chat' AND actor = 'visitor'").get(id)) return false;
    if (!hidden) {
      this.db.prepare('DELETE FROM hidden_events WHERE id = ?').run(id);
      return true;
    }
    this.db.prepare('INSERT OR IGNORE INTO hidden_events (id, at) VALUES (?, ?)').run(id, now);
    for (const l of this.listeners) l({ kind: 'hidden', id });
    return true;
  }

  /** Visitors' recent chat lines, newest first, for the keeper's desk: who, what, and whether it is hidden. */
  visitorChats(limit = 60): { id: number; at: number; visitor: string; text: string; being?: string; hidden: boolean }[] {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.at, e.text, e.data, e.being, h.id IS NOT NULL AS hidden FROM events e LEFT JOIN hidden_events h ON h.id = e.id
         WHERE e.type = 'chat' AND e.actor = 'visitor' ORDER BY e.id DESC LIMIT ?`,
      )
      .all(limit) as { id: number; at: number; text: string; data: string | null; being: string | null; hidden: number }[];
    return rows.map((r) => {
      let visitor = 'a visitor';
      try {
        visitor = String((JSON.parse(r.data ?? '{}') as { visitor?: unknown }).visitor ?? visitor);
      } catch {
        // an unreadable row keeps the anonymous name
      }
      return {
        id: r.id,
        at: r.at,
        visitor,
        text: r.text,
        ...(r.being && r.being !== MURMEL ? { being: r.being } : {}),
        hidden: !!r.hidden,
      };
    });
  }

  /** Events less the chat lines the keeper hid, unless it's the keeper looking (`all`). */
  private withoutHidden(events: WorldEvent[], all: boolean): WorldEvent[] {
    if (all || !events.length) return events;
    const hidden = new Set(
      (this.db.prepare('SELECT id FROM hidden_events WHERE id >= ?').all(events[0].id) as { id: number }[]).map((r) => r.id),
    );
    return hidden.size ? events.filter((e) => !hidden.has(e.id)) : events;
  }

  emit(e: Omit<WorldEvent, 'id' | 'at'> & { at?: number }): WorldEvent {
    const top = this.toolStack.at(-1);
    if (top && e.data?.tool === undefined) e = { ...e, data: { ...e.data, tool: top.tool } };
    // What a tool emits is the acting being's (#187), unless the event already says whose it is.
    if (top && e.being === undefined && top.being !== MURMEL) e = { ...e, being: top.being };
    const event = insertEvent(this.db, { ...e, at: e.at ?? Date.now() });
    for (const l of this.listeners) l({ kind: 'event', event });
    return event;
  }

  itemsChanged(): void {
    this.dirty = true;
    for (const l of this.listeners) l({ kind: 'items' });
  }

  agentChanged(): void {
    this.dirty = true;
    for (const l of this.listeners) l({ kind: 'agent' });
  }

  /** Structures, plants or place names changed. */
  worldChanged(): void {
    this.dirty = true;
    for (const l of this.listeners) l({ kind: 'world' });
  }

  startTravel(to: string, being: BeingId = MURMEL): string[] | null {
    const a = this.body(being);
    const path = this.findPath(a.locationId, to);
    if (!path || path.length < 2) return path;
    // It sets off from where it stands, if that is beside the place it is at (tests and old saves may not agree).
    const here = this.loc(path[0]);
    const stood: XZ = [a.position[0], a.position[2]];
    const near = Math.hypot(stood[0] - here.position[0], stood[1] - here.position[2]) <= standRadius(here) + 2;
    const start = near ? outside(here, stood) : standingSpot(here, this.loc(path[1]), this.places());
    a.travel = { path, leg: 0, legProgress: 0, start };
    this.setVantage(being, null); // it climbs down to set off
    this.agentChanged();
    return path;
  }

  /** When a visitor last woke each being (#187: each its own). */
  private readonly lastVisitorWakeAt = new Map<BeingId, number>();
  /** When another being's words last woke each being (#188), apart from visitors' so neither uses up the other's. */
  private readonly lastBeingWakeAt = new Map<BeingId, number>();
  /** How beings that meet may wake and talk to each other (#188); the server sets them from its settings. */
  meeting: MeetingRules = DEFAULT_MEETING;

  /**
   * A visitor speaking can wake a sleeping being (#219), at most once per `minGapMs`. The caller says whether it
   * may think at all (not hibernating, under the daily cap). Returns whether it woke. What it does next is its own.
   */
  wakeForVisitor(now: number, minGapMs: number, mayThink: boolean, being: BeingId = MURMEL): boolean {
    return this.wake(this.lastVisitorWakeAt, now, minGapMs, mayThink, being, 'a visitor');
  }

  /**
   * Another being speaking nearby can wake a sleeping being (#188), at most once per `minGapMs`, kept apart from the
   * visitor's gap. `speaker` is the name it hears that being by, already cleaned (meeting.ts nameOf).
   */
  wakeForBeing(now: number, minGapMs: number, mayThink: boolean, being: BeingId, speaker: string): boolean {
    return this.wake(this.lastBeingWakeAt, now, minGapMs, mayThink, being, JSON.stringify(speaker));
  }

  private wake(last: Map<BeingId, number>, now: number, minGapMs: number, mayThink: boolean, being: BeingId, by: string): boolean {
    const a = this.body(being);
    if (a.mode !== 'sleeping' || !mayThink || this.dormant.has(being)) return false;
    if (now - (last.get(being) ?? 0) < minGapMs) return false;
    last.set(being, now);
    a.mode = 'awake';
    a.sleepUntil = 0;
    this.agentChanged();
    // Its own event, whoever's tool woke it: the being is named explicitly, so the speaker's tool can't claim it.
    this.emit({ type: 'woke', actor: 'world', text: `${a.identity.name || 'It'} is woken by ${by} speaking nearby.`, being });
    return true;
  }

  /** Lines (and gifts, #235) two beings received from each other since `since` (#188), both ways together: what the hourly cap counts. */
  heardCount(x: BeingId, y: BeingId, since: number): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM events WHERE type IN ('heard', 'received') AND at >= ? AND ((being = ? AND json_extract(data, '$.from') = ?) OR (being = ? AND json_extract(data, '$.from') = ?))",
      )
      .get(since, x, y, y, x) as { n: number };
    return row.n;
  }

  /** Advance the simulation by dt milliseconds. */
  tick(dtMs: number, now = Date.now()): void {
    const dt = dtMs / 1000;
    for (const [id, a] of this.beings) if (!this.dormant.has(id)) this.tickBody(id, a, dt, now);
    this.growPlants(now);
    this.regrowWild(now);
    this.agentChanged();
  }

  /** One being's needs, sleep and travel. */
  private tickBody(being: BeingId, a: AgentState, dt: number, now: number): void {
    const n = a.needs;

    if (a.mode === 'awake') {
      n.energy -= ENERGY_DRAIN_AWAKE * dt + (a.travel ? ENERGY_DRAIN_MOVING * dt : 0);
      n.satiety -= SATIETY_DRAIN * dt;
    } else if (a.mode === 'sleeping') {
      n.energy += ENERGY_RESTORE_SLEEP * dt;
      n.satiety -= (SATIETY_DRAIN / 2) * dt;
      if (now >= a.sleepUntil) {
        a.mode = 'awake';
        this.emit({ type: 'woke', actor: 'agent', text: `${a.identity.name || 'It'} wakes up.`, ...whose(being) });
      }
    }
    const rest = this.comforting(a.locationId, being) ? MOOD_REST_COMFORT : MOOD_REST;
    n.mood += (rest - n.mood) * Math.min(1, MOOD_RELAX * dt);
    if (n.satiety < 0.15) n.mood -= 0.00002 * dt;
    if (n.energy < 0.1) n.mood -= 0.00002 * dt;
    n.energy = clamp(n.energy, 0, 1);
    n.satiety = clamp(n.satiety, 0, 1);
    n.mood = clamp(n.mood, -1, 1);

    if (a.travel && a.mode === 'awake') this.advanceTravel(being, a, dt);
  }

  private growPlants(now: number): void {
    let changed = false;
    let itemsChanged = false;
    for (const p of this.plants.values()) {
      const g = PLANT_GROWTH[p.kind];
      if (p.growth < 1) {
        const growth = Math.min(1, (now - p.plantedAt) / (g.matureHours * 3600_000));
        if (Math.floor(growth * 4) !== Math.floor(p.growth * 4)) changed = true; // broadcast in quarter steps
        if (growth >= 1 && p.growth < 1) {
          p.lastYieldAt = now;
          // Grown isn't fed: say when its first food comes, so it doesn't go looking for food that isn't there yet.
          this.emit({
            type: 'grew',
            actor: 'world',
            text: `A ${p.kind.replace('_', ' ')} at ${this.loc(p.locationId).name} has fully grown. Its first ${g.yields.name} come in about ${g.yieldEveryHours} hours.`,
            data: { plantId: p.id },
            ...whose(p.by),
          });
        }
        p.growth = growth;
      } else if (now - p.lastYieldAt >= g.yieldEveryHours * 3600_000) {
        p.lastYieldAt = now;
        if (this.itemsAt(p.locationId, ownerOf(p)).length >= MAX_ITEMS_PER_LOCATION) continue;
        const id = `p-${now.toString(36)}-${p.id.slice(-4)}`;
        this.items.set(id, {
          id,
          ...g.yields,
          locationId: p.locationId,
          heldByAgent: false,
          origin: 'plant',
          createdAt: now,
          ...(p.by ? { by: p.by } : {}),
        });
        itemsChanged = true;
        this.emit({
          type: 'grew',
          actor: 'world',
          text: `Your ${p.kind.replace('_', ' ')} at ${this.loc(p.locationId).name} has new food: ${g.yields.name}.`,
          data: { itemId: id, plantId: p.id },
          ...whose(p.by),
        });
      }
    }
    if (changed) this.worldChanged();
    if (itemsChanged) this.itemsChanged();
  }

  /** Lift (or lower) mood by a small amount. */
  lift(amount: number, being: BeingId = MURMEL): void {
    const n = this.body(being).needs;
    n.mood = clamp(n.mood + amount, -1, 1);
    this.agentChanged();
  }

  /** Being met by the world (a visitor's words or gift, a sale): lifts mood, at most MET_LIFT_PER_DAY a day. */
  feelMet(amount: number, now = Date.now(), being: BeingId = MURMEL): void {
    const day = dayOf(now);
    let met = this.metToday.get(being);
    if (met?.day !== day) this.metToday.set(being, (met = { day, total: 0 }));
    const add = Math.min(amount, MET_LIFT_PER_DAY - met.total);
    if (add <= 0) return;
    met.total += add;
    this.lift(add, being);
  }

  /** Home, a place it founded, or somewhere with something it built or grew. */
  private comforting(locationId: string, being: BeingId = MURMEL): boolean {
    // Its home, and what it built or grew (#187: its own, so another being's building never moves its mood).
    if (locationId === (this.body(being).home ?? 'burrow')) return true;
    if (being === MURMEL && this.locations.get(locationId)?.foundedAt) return true;
    if (this.structuresAt(locationId, being).length) return true;
    return this.plantsAt(locationId, being).some((p) => p.growth >= 1);
  }

  /**
   * When each source of food will next give some, soonest first: its own plants (anywhere) and the wild food.
   * readyInMs 0 means there is food there now.
   */
  /** How long until this plant's next food (0 when some is waiting to be eaten). Its first food comes one yield after it is grown. */
  plantFoodInMs(p: Plant, now = Date.now()): number {
    const g = PLANT_GROWTH[p.kind];
    const yieldMs = g.yieldEveryHours * 3600_000;
    const next = p.growth < 1 ? p.plantedAt + g.matureHours * 3600_000 + yieldMs : p.lastYieldAt + yieldMs;
    const waiting = this.itemsAt(p.locationId).some((i) => i.origin === 'plant' && i.kind === g.yields.kind); // already given, not yet eaten
    return waiting ? 0 : Math.max(0, next - now);
  }

  foodOutlook(
    now = Date.now(),
    being: BeingId = MURMEL,
  ): Array<{ source: 'plant' | 'wild'; name: string; locationId: string; readyInMs: number; growth?: number }> {
    const out: Array<{ source: 'plant' | 'wild'; name: string; locationId: string; readyInMs: number; growth?: number }> = [];
    for (const p of this.plants.values()) {
      if (ownerOf(p) !== being) continue; // its own plants (#187)
      out.push({
        source: 'plant',
        name: p.kind.replace('_', ' '),
        locationId: p.locationId,
        readyInMs: this.plantFoodInMs(p, now),
        growth: p.growth,
      });
    }
    for (const w of wildFor(being, this.body(being).home)) {
      const ripe = this.itemsAt(w.locationId, being).some((i) => i.kind === w.kind && i.origin === 'world');
      out.push({
        source: 'wild',
        name: w.name,
        locationId: w.locationId,
        readyInMs: ripe ? 0 : Math.max(0, (this.lastWildAt[w.key] ?? now) + w.everyHours * 3600_000 - now),
      });
    }
    return out.sort((x, y) => x.readyInMs - y.readyInMs);
  }

  private regrowWild(now: number): void {
    // Each being's own wild food (#187): Murmel's in the garden, another's at its home once it is born.
    for (const [being, a] of this.beings) {
      if (being !== MURMEL && (a.mode === 'unborn' || this.dormant.has(being))) continue;
      for (const w of wildFor(being, a.home)) {
        const here = this.itemsAt(w.locationId, being);
        if (here.some((i) => i.kind === w.kind && i.origin === 'world')) {
          this.lastWildAt[w.key] = now; // one at a time: the next starts growing once this one is taken
          continue;
        }
        if (now - (this.lastWildAt[w.key] ??= now) < w.everyHours * 3600_000) continue;
        if (here.length >= MAX_ITEMS_PER_LOCATION) continue;
        this.lastWildAt[w.key] = now;
        const id = `w-${now.toString(36)}-${w.idSuffix}`;
        this.items.set(id, {
          id,
          kind: w.kind,
          name: w.name,
          description: w.description,
          locationId: w.locationId,
          heldByAgent: false,
          origin: 'world',
          createdAt: now,
          ...(w.by ? { by: w.by } : {}),
        });
        const what = w.kind === 'berry' ? 'Wild berries have ripened' : 'Wild seeds have gathered';
        this.emit({
          type: 'grew',
          actor: 'world',
          text: `${what} in ${this.loc(w.locationId).name}.`,
          data: { itemId: id },
          ...whose(being),
        });
        this.itemsChanged();
      }
    }
  }

  private advanceTravel(being: BeingId, a: AgentState, dt: number): void {
    const t = a.travel!;
    let remaining = SPEED[a.identity.form.locomotion] * dt;
    // Bounded loop: float rounding can leave `remaining` at a tiny value that never reaches 0.
    for (let guard = 0; remaining > 1e-6 && t.leg < t.path.length - 1 && guard < 64; guard++) {
      const route = this.legRoute(t);
      const len = routeLength(route) || 1;
      const toEnd = (1 - t.legProgress) * len;
      const move = Math.min(remaining, toEnd);
      t.legProgress = move >= toEnd ? 1 : t.legProgress + move / len;
      remaining -= move;
      const step = along(route, t.legProgress);
      a.heading = step.heading;
      a.position = [step.at[0], 0, step.at[1]];
      if (t.legProgress >= 1 - 1e-9) {
        const from = this.loc(t.path[t.leg]);
        t.leg++;
        t.legProgress = 0;
        a.locationId = t.path[t.leg];
        const here = this.loc(a.locationId);
        const at = standingSpot(here, from, this.places());
        a.position = [at[0], here.position[1], at[1]];
        a.heading = facingLandmark(here, at);
      }
    }
    if (t.leg >= t.path.length - 1) {
      a.travel = null;
      const here = this.loc(a.locationId);
      this.emit({ type: 'arrived', actor: 'agent', text: `Arrived at ${here.name}.`, data: { locationId: here.id }, ...whose(being) });
    }
  }

  /**
   * The line the current leg follows: from where it stood at the leg's first place (where it set off, or where it
   * arrived from the place before), round that landmark, then along the path to its standing spot at the next,
   * round any landmark the path runs through on the way.
   */
  legRoute(t: Travel): XZ[] {
    const a = this.loc(t.path[t.leg]);
    const b = this.loc(t.path[t.leg + 1]);
    const places = this.places();
    const start = t.leg > 0 ? standingSpot(a, this.loc(t.path[t.leg - 1]), places) : (t.start ?? standingSpot(a, b, places));
    // The same leg gives the same route until a place is founded or a centerpiece changes; keep it between ticks.
    const key = [t.path.join('>'), t.leg, start.join(), ...places.map((l) => `${l.id}@${l.position.join()}:${footprint(l)}`)].join('|');
    if (this.routeMemo?.key !== key) this.routeMemo = { key, route: legRoute(a, b, start, places) };
    return this.routeMemo.route;
  }

  private routeMemo: { key: string; route: XZ[] } | null = null;

  places(): Location[] {
    // What it built and planted counts too, so it never stands or walks through its own things.
    const decor = (id: string, slots: number[]) => slots.map((s) => decorPlace(this.locations.get(id)!, s));
    return [
      ...this.locations.values(),
      ...[...this.locations.keys()].flatMap((id) =>
        decor(
          id,
          [...this.structuresAt(id), ...this.plantsAt(id)].map((x) => x.slot),
        ),
      ),
    ];
  }

  save(): void {
    for (const [id, a] of this.beings) kvSet(this.db, beingKey(id), a);
    kvSet(this.db, 'items', [...this.items.values()]);
    kvSet(this.db, 'structures', [...this.structures.values()]);
    kvSet(this.db, 'plants', [...this.plants.values()]);
    kvSet(this.db, 'wild', this.lastWildAt);
    kvSet(this.db, 'visitors', [...this.visitors.values()]);
    this.dirty = false;
  }

  saveIfDirty(): void {
    if (this.dirty) this.save();
  }
}
