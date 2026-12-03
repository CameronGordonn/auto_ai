import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { createApp, type App } from '../server/src/app';
import { Memory } from '../server/src/brain/memory';
import { insertEvent, openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { buildReplay, REPLAY_MAX_EVENTS, REPLAY_MAX_HOURS, ReplayCache, replayHours, type Replay } from '../server/src/world/replay';
import { weatherAt } from '../server/src/world/weather';
import { World } from '../server/src/world/world';
import { planReplay, replayStateAt, replayWeather } from '../client/src/replay-plan';

const HOUR = 3600_000;

function setup(now = Date.now()) {
  const db = openDb(':memory:');
  const world = new World(db, now - 30 * HOUR);
  const memory = new Memory(db);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Murmel', selfDescription: '', form: SEED_FORM, bornAt: now - 3 * 86400_000, formHistory: [] };
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Murmel',
  );
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown> = {}, t = now) =>
    executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  return { db, world, studio, act, now };
}

/** Every field each kind of moment may carry: the allowlist the route promises. */
const FIELDS: Record<string, string[]> = {
  travel: ['at', 'type', 'path'],
  arrived: ['at', 'type', 'place'],
  work: ['at', 'type', 'id', 'kind', 'title', 'place'],
  built: ['at', 'type', 'what', 'place'],
  founded: ['at', 'type', 'place'],
  centerpiece: ['at', 'type', 'place'],
  path: ['at', 'type', 'place', 'to'],
  planted: ['at', 'type', 'plant', 'place'],
  named: ['at', 'type', 'place'],
  slept: ['at', 'type', 'minutes'],
  woke: ['at', 'type'],
};
function expectAllowed(r: Replay) {
  expect(Object.keys(r).sort()).toEqual(['events', 'from', 'hours', 'name', 'phase', 'places', 'start', 'to', 'weather']);
  expect(Object.keys(r.start).sort()).toEqual(['asleep', 'place']);
  for (const p of r.places) expect(Object.keys(p).sort()).toEqual(['id', 'name', 'x', 'z']);
  for (const e of r.events) {
    expect(FIELDS[e.type], `type ${e.type}`).toBeDefined();
    expect(Object.keys(e).sort(), e.type).toEqual([...FIELDS[e.type]].sort());
  }
}

describe('the replay of the last hours', () => {
  it('tells where it went and what it made, built, planted, laid and named, from the world itself', () => {
    const { db, world, act, now } = setup();
    expect(act('move_to', { location_id: 'garden' }).ok).toBe(true);
    for (let i = 0; i < 600 && world.agent.travel; i++) world.tick(1000, now);
    expect(world.agent.locationId).toBe('garden');
    expect(
      act('write', { form: 'poem', title: 'Low Tide', text: 'The water keeps its own time, and so do I.', statement: 'short' }).ok,
    ).toBe(true);
    expect(act('build', { kind: 'bench', name: 'Tide Seat', description: 'For watching the water.', color: '#aa8855' }).ok).toBe(true);
    world.plants.set('pl-1', { id: 'pl-1', kind: 'flower', locationId: 'garden', slot: 3, plantedAt: now, growth: 0, lastYieldAt: now });
    world.emit({ type: 'planted', actor: 'agent', text: 'Murmel plants a flower.', data: { plantId: 'pl-1' } });
    world.layPath('garden', 'market', now - 1000);
    world.renamePlace('market', 'The Bright Stalls', now - 500);
    world.emit({ type: 'slept', actor: 'agent', text: 'Murmel curls up to sleep for 30 minutes.', data: { minutes: 30 } });
    world.emit({ type: 'woke', actor: 'agent', text: 'Murmel wakes up.' });

    const r = buildReplay(db, world, Date.now() + 1, 24);
    expectAllowed(r);
    expect(r.name).toBe('Murmel');
    expect(r.hours).toBe(24);
    // The weather the island had, hour by hour, not today's.
    expect(r.weather).toHaveLength(25);
    expect(r.weather[0]).toEqual(weatherAt(r.from, world.weatherSeed));
    expect(r.weather[5]).toEqual(weatherAt(r.from + 5 * HOUR, world.weatherSeed));
    expect(r.start).toEqual({ place: 'burrow', asleep: false });
    const types = r.events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['travel', 'arrived', 'work', 'built', 'planted', 'path', 'named', 'slept', 'woke']));
    expect(r.events.find((e) => e.type === 'travel')).toMatchObject({ path: expect.arrayContaining(['burrow', 'garden']) });
    expect(r.events.find((e) => e.type === 'work')).toMatchObject({ kind: 'writing', title: 'Low Tide', place: 'garden' });
    expect(r.events.find((e) => e.type === 'built')).toMatchObject({ what: 'bench', place: 'garden' });
    expect(r.events.find((e) => e.type === 'planted')).toMatchObject({ plant: 'flower', place: 'garden' });
    expect(r.events.find((e) => e.type === 'path')).toMatchObject({ place: 'garden', to: 'market' });
    expect(r.events.find((e) => e.type === 'slept')).toMatchObject({ minutes: 30 });
    expect(r.places.find((p) => p.id === 'market')?.name).toBe('The Bright Stalls');
    // In order of time.
    expect(r.events.map((e) => e.at)).toEqual([...r.events.map((e) => e.at)].sort((a, b) => a - b));
  });

  it('leaves out everything that is not on its list, and what it cannot look up', () => {
    const { db, world, now } = setup();
    const ev = (type: string, data?: Record<string, unknown>, text = 'x') =>
      insertEvent(db, { at: now - HOUR, type: type as never, actor: 'agent', text, data });
    ev('said', undefined, 'Hello Wrenna');
    ev('journal', undefined, 'a journal line');
    ev('thought', undefined, 'a thought');
    ev('performed', { artifactId: 1, kind: 'writing', text: 'the whole poem' });
    ev('action', { artifactId: 1, kind: 'art', exhibit: true }); // hanging a work, not making one
    ev('action', { artifactId: 999, kind: 'art' }); // a work that doesn't exist
    ev('action', { path: ['burrow', 'nowhere'] }); // a journey to no known place
    ev('built', { structureId: 'gone' }); // since taken down
    ev('planted', { plantId: 'gone' });
    ev('arrived', { locationId: 'nowhere' });
    const r = buildReplay(db, world, now, 24);
    expect(r.events).toEqual([]);
  });

  it('starts where it was and as it was when the stretch began', () => {
    const { db, world, now } = setup();
    insertEvent(db, {
      at: now - 30 * HOUR,
      type: 'arrived',
      actor: 'agent',
      text: 'Arrived at Tide Pool.',
      data: { locationId: 'tidepool' },
    });
    insertEvent(db, { at: now - 25 * HOUR, type: 'slept', actor: 'agent', text: 'sleeps', data: { minutes: 120 } });
    const r = buildReplay(db, world, now, 24);
    expect(r.start).toEqual({ place: 'tidepool', asleep: true });
    expect(buildReplay(db, world, now + 2 * HOUR, 24).start.asleep).toBe(false); // that sleep was over by then
  });

  it('keeps the hours between 1 and 48, and only the moments inside them', () => {
    expect(replayHours(null)).toBe(24);
    expect(replayHours('12')).toBe(12);
    expect(replayHours('0')).toBe(1);
    expect(replayHours('-5')).toBe(1);
    expect(replayHours('1000')).toBe(REPLAY_MAX_HOURS);
    expect(replayHours('abc')).toBe(24);
    expect(replayHours('Infinity')).toBe(24);
    const { db, world, now } = setup();
    for (const h of [0.5, 3, 30, 50]) insertEvent(db, { at: now - h * HOUR, type: 'woke', actor: 'agent', text: 'wakes' });
    expect(buildReplay(db, world, now, 1).events).toHaveLength(1);
    expect(buildReplay(db, world, now, 24).events).toHaveLength(2);
    expect(buildReplay(db, world, now, 48).events).toHaveLength(3);
    expect(buildReplay(db, world, now, 48).from).toBe(now - 48 * HOUR);
  });

  it('reads the events once a minute for every number of hours asked for, and cuts each from that one read', () => {
    const { db, world, now } = setup();
    for (const h of [0.5, 3, 30]) insertEvent(db, { at: now - h * HOUR, type: 'woke', actor: 'agent', text: 'wakes' });
    const cache = new ReplayCache(db, world);
    const asked = [1, 24, 48, 6, 24, 1, 48].map((hours, i) => cache.get(hours, now + i * 1000));
    expect(cache.builds).toBe(1); // alternating hours share one read
    expect(asked.map((r) => r.events.length)).toEqual([1, 2, 3, 2, 2, 1, 3]);
    expect(asked[1]).toEqual(buildReplay(db, world, now, 24)); // the same as building that stretch on its own
    expect(asked[1].from).toBe(now - 24 * HOUR);
    // Within the minute a new moment waits; after it, the events are read again.
    insertEvent(db, { at: now + 5000, type: 'woke', actor: 'agent', text: 'wakes' });
    expect(cache.get(1, now + 30_000).events).toHaveLength(1);
    expect(cache.get(1, now + 61_000).events).toHaveLength(2);
    expect(cache.builds).toBe(2);
  });

  it('starts a shorter stretch where the longer one had brought it', () => {
    const { db, world, now } = setup();
    insertEvent(db, { at: now - 50 * HOUR, type: 'arrived', actor: 'agent', text: 'x', data: { locationId: 'tidepool' } });
    insertEvent(db, { at: now - 30 * HOUR, type: 'arrived', actor: 'agent', text: 'x', data: { locationId: 'garden' } });
    insertEvent(db, { at: now - 25 * HOUR, type: 'slept', actor: 'agent', text: 'x', data: { minutes: 120 } });
    insertEvent(db, { at: now - 2 * HOUR, type: 'arrived', actor: 'agent', text: 'x', data: { locationId: 'market' } });
    const cache = new ReplayCache(db, world);
    expect(cache.get(48, now).start).toEqual({ place: 'tidepool', asleep: false });
    expect(cache.get(24, now).start).toEqual({ place: 'garden', asleep: true });
    expect(cache.get(1, now).start).toEqual({ place: 'market', asleep: false });
    for (const h of [48, 24, 1]) expect(cache.get(h, now)).toEqual(buildReplay(db, world, now, h));
  });

  it('keeps the latest moments of a busy stretch, and begins at the first one kept', () => {
    const { db, world, now } = setup();
    for (let i = 0; i < REPLAY_MAX_EVENTS + 50; i++)
      insertEvent(db, { at: now - 10 * HOUR + i * 60_000, type: 'woke', actor: 'agent', text: 'wakes' });
    const r = buildReplay(db, world, now, 24);
    expect(r.events).toHaveLength(REPLAY_MAX_EVENTS);
    expect(r.from).toBe(r.events[0].at);
    expect(r.from).toBe(now - 10 * HOUR + 50 * 60_000);
  });

  it('is empty on a day when nothing happened', () => {
    const { db, world, now } = setup();
    const r = buildReplay(db, world, now, 24);
    expectAllowed(r);
    expect(r.events).toEqual([]);
    expect(r.start).toEqual({ place: 'burrow', asleep: false });
    expect(r.phase).toBeGreaterThanOrEqual(0);
    expect(r.phase).toBeLessThan(1);
  });
});

describe('the replay route keeps visitors private (rule 6)', () => {
  let app: App;
  let base = '';
  const SECRET_NAME = 'Wrenna';
  const SECRET_CHAT = 'marigold lighthouse seventeen';
  const SECRET_MENTION = 'quillmarsh harbour lantern';
  const IP = '203.0.113.77';
  beforeAll(async () => {
    app = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    // The server only: no clock or brain, so the moments are exactly the ones made here.
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const w = app.world;
    w.agent.identity = { ...w.agent.identity, name: 'Murmel' };
    w.touchVisitor(SECRET_NAME, Date.now(), 'arrive');
    w.emit({ type: 'chat', actor: 'visitor', text: SECRET_CHAT, data: { visitor: SECRET_NAME, ip: IP } });
    // Its own speech can echo a visitor, so none of it is replayed.
    w.emit({ type: 'said', actor: 'agent', text: `Hello ${SECRET_NAME}, ${SECRET_CHAT}` });
    w.emit({ type: 'social', actor: 'visitor', text: `@${SECRET_NAME} wrote: ${SECRET_MENTION}`, data: { author: SECRET_NAME } });
    app.db
      .prepare("INSERT INTO social_mentions (platform, external_id, author, text, at, kind, ref) VALUES (?, ?, ?, ?, ?, 'mention', '{}')")
      .run('bluesky', 'm1', SECRET_NAME, SECRET_MENTION, Date.now());
    w.emit({ type: 'gift', actor: 'agent', text: `Murmel gives ${SECRET_NAME} a shell.`, data: { visitor: SECRET_NAME } });
    w.emit({ type: 'offering', actor: 'visitor', text: `${SECRET_NAME} leaves ${SECRET_CHAT}.`, data: { visitor: SECRET_NAME } });
    // Allowed kinds of moment, with words smuggled into their text and data: only the listed fields come out.
    w.emit({
      type: 'arrived',
      actor: 'agent',
      text: `Arrived with ${SECRET_NAME}.`,
      data: { locationId: 'garden', visitor: SECRET_NAME, ip: IP },
    });
    w.emit({ type: 'slept', actor: 'agent', text: SECRET_CHAT, data: { minutes: SECRET_NAME } });
    w.emit({ type: 'woke', actor: 'agent', text: SECRET_MENTION, data: { visitor: SECRET_NAME } });
    w.emit({ type: 'action', actor: 'agent', text: SECRET_CHAT, data: { path: ['burrow', SECRET_NAME] } });
    // A note and a gift for the visitor, through the being's own tools: they write the name into the events' text and data.
    w.agent.mode = 'awake';
    const act = (name: string, input: Record<string, unknown>) =>
      executeAction(
        { world: w, memory: app.memory, studio: app.studio, gateway: app.gateway, abilities: app.abilities, now: Date.now() },
        { name, input },
      );
    expect(act('leave_note', { text: `For ${SECRET_NAME}: ${SECRET_CHAT}`, to_visitor: SECRET_NAME }).ok).toBe(true);
    w.items.set('shell-1', {
      id: 'shell-1',
      kind: 'shell',
      name: 'pale shell',
      description: 'Smooth.',
      locationId: null,
      heldByAgent: true,
      origin: 'agent',
      createdAt: Date.now(),
    });
    expect(act('give_gift', { item_id: 'shell-1', visitor_name: SECRET_NAME, note: SECRET_MENTION }).ok).toBe(true);
    const seeded = app.db.prepare('SELECT type, data FROM events WHERE data LIKE ?').all(`%${SECRET_NAME}%`) as Array<{ type: string }>;
    expect(seeded.map((e) => e.type)).toEqual(expect.arrayContaining(['action', 'gift']));
  });
  afterAll(() => app.stop());

  it('says where it went, and nothing of who was there or what was said', async () => {
    const res = await fetch(`${base}/api/replay?hours=48`, { headers: { 'x-forwarded-for': IP } });
    expect(res.status).toBe(200);
    const text = await res.text();
    const r = JSON.parse(text) as Replay;
    expectAllowed(r);
    expect(r.events.map((e) => e.type)).toEqual(['arrived', 'slept', 'woke']);
    expect(r.events[0]).toMatchObject({ place: 'garden' });
    expect(r.events[1]).toMatchObject({ minutes: 0 });
    for (const secret of [SECRET_NAME, 'marigold', 'lighthouse', 'quillmarsh', 'harbour', IP, 'visitor', 'ip'])
      expect(text.toLowerCase(), secret).not.toContain(secret.toLowerCase());
  });

  it('bounds the hours asked for', async () => {
    for (const [q, hours] of [
      ['', 24],
      ['?hours=1000', 48],
      ['?hours=0', 1],
      ['?hours=six', 24],
    ] as const)
      expect(((await (await fetch(`${base}/api/replay${q}`)).json()) as Replay).hours, q).toBe(hours);
  });
});

describe('playing the replay back', () => {
  const at0 = 1_800_000_000_000;
  const replay: Replay = {
    from: at0,
    to: at0 + 24 * HOUR,
    hours: 24,
    phase: 0.25,
    weather: [],
    name: 'Murmel',
    start: { place: 'burrow', asleep: true },
    places: [
      { id: 'burrow', name: 'The Burrow', x: 0, z: 0 },
      { id: 'garden', name: 'The Garden', x: 10, z: 0 },
    ],
    events: [
      { at: at0 + 1 * HOUR, type: 'woke' },
      { at: at0 + 2 * HOUR, type: 'travel', path: ['burrow', 'garden'] },
      { at: at0 + 2 * HOUR + 60_000, type: 'arrived', place: 'garden' },
      { at: at0 + 5 * HOUR, type: 'work', id: 7, kind: 'art', title: 'Low Tide', place: 'garden' },
      { at: at0 + 20 * HOUR, type: 'slept', minutes: 300 },
    ],
  };

  it('fits the day into 30 to 60 seconds, with time for each moment, and keeps time moving forward', () => {
    const plan = planReplay(replay);
    expect(plan.duration).toBeGreaterThanOrEqual(30);
    expect(plan.duration).toBeLessThanOrEqual(60);
    expect(plan.cues.map((c) => c.event.type)).toEqual(['woke', 'travel', 'arrived', 'work', 'slept']);
    for (const c of plan.cues) expect(c.end).toBeGreaterThan(c.start);
    let last = -1;
    for (let t = 0; t <= plan.duration; t += 0.25) {
      const at = plan.timeAt(t);
      expect(at).toBeGreaterThanOrEqual(last);
      last = at;
    }
    expect(plan.timeAt(0)).toBe(replay.from);
    expect(plan.timeAt(plan.duration)).toBe(replay.to);
    // A busy day still fits.
    const busy = { ...replay, events: Array.from({ length: 300 }, (_, i) => ({ at: at0 + i * 60_000, type: 'woke' as const })) };
    expect(planReplay(busy).duration).toBeLessThanOrEqual(60);
  });

  it('moves the being along its journey, and sleeps and wakes it as the day did', () => {
    const plan = planReplay(replay);
    const travel = plan.cues.find((c) => c.event.type === 'travel')!;
    expect(replayStateAt(replay, plan, 0)).toMatchObject({ place: 'burrow', asleep: true, x: 0, moving: false });
    const mid = replayStateAt(replay, plan, (travel.start + travel.end) / 2);
    expect(mid.moving).toBe(true);
    expect(mid.asleep).toBe(false);
    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(10);
    expect(replayStateAt(replay, plan, travel.end + 0.01)).toMatchObject({ place: 'garden', x: 10, moving: false });
    expect(replayStateAt(replay, plan, plan.duration).asleep).toBe(true);
    // The sky: a quarter day in at the start, and a whole day later at the end.
    expect(replayStateAt(replay, plan, 0).phase).toBeCloseTo(0.25);
    expect(replayStateAt(replay, plan, plan.duration).phase).toBeCloseTo(0.25);
  });
});

describe('the weather during a replay', () => {
  it('follows the sampled hours, and is null for an older payload', () => {
    const w = (cloud: number) => ({ state: 'clear', season: 'winter', temp: 'cold', cloud, rain: 0, snow: 0, fog: 0, wind: 0 }) as const;
    const r = { from: 0, weather: [w(0), w(0.5), w(1)] } as unknown as Replay;
    expect(replayWeather(r, 0)).toEqual(w(0));
    expect(replayWeather(r, 3600_000 * 1.2)).toEqual(w(0.5));
    expect(replayWeather(r, 3600_000 * 99)).toEqual(w(1));
    expect(replayWeather({ from: 0 } as unknown as Replay, 5)).toBeNull();
  });
});
