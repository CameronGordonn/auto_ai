import type {
  AgentState,
  BeingBody,
  Item,
  Location,
  Plant,
  Structure,
  Travel,
  Vec3,
  VisitorRecord,
  Weather,
  WorldEvent,
  WorldSnapshot,
} from '../../../shared/types.js';
import { SEED_FORM } from '../../../shared/form.js';
import { type XZ, footprint, standRadius } from '../../../shared/spots.js';
import { eventBeing, insertEvent, kvGet, kvSet, recentEvents, type DB } from '../db.js';
import { FEATURES, MURMEL, type BeingId, type Feature } from '../../../shared/beings.js';
import { DEFAULT_MEETING, type MeetingRules } from './meeting.js';
import { Projects } from './projects.js';
import { dayOf } from './digest.js';
import { mapPlaces } from '../../../shared/map.js';
import { initialItems } from './map.js';
import { newWeatherSeed, weatherAt } from './weather.js';
import { findPath, legRouteOf, startTravel } from './travel.js';
import { foodOutlook, growPlants, plantFoodInMs, regrowWild, type FoodSource } from './growth.js';
import { MET_LIFT_PER_DAY, tickBody } from './needs.js';
import { findOpenSpot, homeFor, namerOf, persistPlaces, placesOf, renamedAt, renamePlace, standClear } from './places.js';
import { visitorChats, withoutHidden, type ChatLine } from './chats.js';
import {
  beingKey,
  clamp,
  founderOf,
  MAX_VISITOR_RECORDS,
  ownerOf,
  perceives,
  WILD_FOOD,
  type Compass,
  type Vantage,
} from './world-rules.js';

export * from './world-rules.js';
export { SATIETY_HOURS, MOOD_REST, MOOD_REST_COMFORT, MET_LIFT_PER_DAY } from './needs.js';
export type { FoodSource } from './growth.js';

type Listener = (
  msg: { kind: 'event'; event: WorldEvent } | { kind: 'items' } | { kind: 'agent' } | { kind: 'world' } | { kind: 'hidden'; id: number },
) => void;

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
   * A second being comes to live here (#187): an unborn body at `locationId`, recorded in the kv's list of beings so it
   * is born once. Its brain's first moment is its birth. Does nothing for a being that already lives here.
   */
  addBeing(id: BeingId, locationId: string): AgentState {
    const had = this.beings.get(id);
    if (had) return had;
    const here = homeFor(this, locationId);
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
    return findPath(this, from, to);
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
    return findOpenSpot(this, fromId, direction);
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
    persistPlaces(this, this.db);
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
    persistPlaces(this, this.db);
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

  /** While a being is at a place, keep it beside the landmark, not inside it (places.ts). With none named, every being. */
  standClear(being?: BeingId): void {
    standClear(this, being);
  }

  renamedAt(id: string): number | undefined {
    return renamedAt(this.db, id);
  }

  /** Whose a place's name is (#266): who last renamed it, else its founder; undefined for the island's own (places.ts). */
  namerOf(id: string): BeingId | undefined {
    return namerOf(this, this.db, id);
  }

  renamePlace(id: string, name: string, now = Date.now(), being: BeingId = MURMEL): void {
    renamePlace(this, this.db, id, name, now, being);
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
      recentEvents: withoutHidden(this.db, recentEvents(this.db, 60), all).filter((e) => all || this.publicEvent(e)),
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

  /** Visitors' recent chat lines, newest first, for the keeper's desk (chats.ts). */
  visitorChats(limit = 60): ChatLine[] {
    return visitorChats(this.db, limit);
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
    return startTravel(this, to, being);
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
    for (const [id, a] of this.beings) if (!this.dormant.has(id)) tickBody(this, id, a, dt, now);
    growPlants(this, now);
    regrowWild(this, this.lastWildAt, now);
    this.agentChanged();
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

  /** How long until this plant's next food (0 when some is waiting to be eaten). */
  plantFoodInMs(p: Plant, now = Date.now()): number {
    return plantFoodInMs(this, p, now);
  }

  /** When each source of its food will next give some, soonest first (growth.ts). */
  foodOutlook(now = Date.now(), being: BeingId = MURMEL): FoodSource[] {
    return foodOutlook(this, this.lastWildAt, now, being);
  }

  /** The line the current leg follows (travel.ts). */
  legRoute(t: Travel): XZ[] {
    return legRouteOf(this, t);
  }

  /** Every place, and what was built and planted at each, as ground it never stands or walks through (places.ts). */
  places(): Location[] {
    return placesOf(this);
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
