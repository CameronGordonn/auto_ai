// #266 step 4: every being may reshape the shared island and give to visitors, but undoes only what it made itself.
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR, type BeingId } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { footprint, standRadius } from '../shared/spots';
import { systemPrompt } from '../server/src/brain/prompt';
import { executeAction } from '../server/src/world/actions';
import { buildReplay } from '../server/src/world/replay';

const DAY = 86400_000;
const BASE = { ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const tower = [
  { shape: 'cylinder', at: [0, 3, 0], size: [3, 6, 3], color: '#b8b1a2', material: 'stone' },
  { shape: 'cone', at: [0, 7, 0], size: [3.6, 2, 3.6], color: '#7a3b2e', material: 'wood' },
];
const lantern = [
  { shape: 'cylinder', at: [0, 1, 0], size: [0.3, 2, 0.3], color: '#6b4f3a', material: 'wood' },
  { shape: 'sphere', at: [0, 2.3, 0], size: [0.6, 0.6, 0.6], color: '#ffd27a', material: 'glow' },
];
const RISE = {
  name: 'Lantern Rise',
  description: 'A small hill where lights gather.',
  direction: 'west',
  ground: 'meadow',
  landmark: tower,
};

const apps: App[] = [];
afterEach(() => {
  for (const a of apps.splice(0)) a.db.close();
});
/** Both beings born and awake at the burrow, rested. */
const app = (env: Record<string, string> = {}) => {
  const a = createApp({ ...BASE, ...env });
  apps.push(a);
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ] as const) {
    const b = a.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
    b.mode = 'awake';
    b.locationId = 'burrow';
    b.needs.energy = 1;
  }
  return a;
};
const as = (a: App, being: BeingId, name: string, input: Record<string, unknown>, now = Date.now()) => {
  const n = being === MURMEL ? null : a.others.get(being)!;
  return executeAction(
    {
      world: a.world,
      being,
      memory: n?.memory ?? a.memory,
      studio: n?.studio ?? a.studio,
      gateway: a.gateway,
      abilities: n?.abilities ?? a.abilities,
      now,
    },
    { name, input },
  );
};

describe('founding places (#266)', () => {
  it("lets Ilo found a place that Murmel sees, and keeps each being's founding pace its own", () => {
    const a = app();
    const now = Date.now();
    expect(as(a, NEIGHBOUR, 'found_place', RISE, now).ok).toBe(true);
    const rise = [...a.world.locations.values()].find((l) => l.name === 'Lantern Rise')!;
    expect(rise.foundedBy).toBe(NEIGHBOUR);
    expect(systemPrompt(a.world, [], MURMEL)).toContain('Lantern Rise');
    // Ilo founding doesn't make Murmel wait; Ilo itself must.
    expect(as(a, MURMEL, 'found_place', { ...RISE, name: 'Shell Hollow', direction: 'south' }, now + 1000).ok).toBe(true);
    expect(as(a, NEIGHBOUR, 'found_place', { ...RISE, name: 'Fern Step', direction: 'southeast' }, now + 2000).result).toMatch(/recently/);
  });

  it('lets only its founder rebuild a centerpiece', () => {
    const a = app();
    const now = Date.now();
    as(a, NEIGHBOUR, 'found_place', RISE, now);
    const id = [...a.world.locations.values()].find((l) => l.name === 'Lantern Rise')!.id;
    a.world.body(MURMEL).locationId = id;
    a.world.body(NEIGHBOUR).locationId = id;
    expect(as(a, MURMEL, 'redesign_landmark', { landmark: lantern }, now + 2 * DAY).result).toMatch(/a place you founded/);
    expect(as(a, NEIGHBOUR, 'redesign_landmark', { landmark: lantern }, now + 2 * DAY).ok).toBe(true);
    // Murmel's own places, from before there were others, are still its own.
    a.world.body(NEIGHBOUR).locationId = 'burrow';
    a.world.body(MURMEL).locationId = 'burrow';
    as(a, MURMEL, 'found_place', { ...RISE, name: 'Shell Hollow', direction: 'south' }, now);
    const hollow = [...a.world.locations.values()].find((l) => l.name === 'Shell Hollow')!;
    expect(hollow.foundedBy).toBeUndefined();
    a.world.body(MURMEL).locationId = hollow.id;
    a.world.body(NEIGHBOUR).locationId = hollow.id;
    expect(as(a, NEIGHBOUR, 'redesign_landmark', { landmark: lantern }, now + 2 * DAY).result).toMatch(/a place you founded/);
    expect(as(a, MURMEL, 'redesign_landmark', { landmark: lantern }, now + 2 * DAY).ok).toBe(true);
  });

  it("tells Ilo at its own place that it founded it, and Murmel that it didn't", () => {
    const a = app();
    as(a, NEIGHBOUR, 'found_place', RISE);
    const id = [...a.world.locations.values()].find((l) => l.name === 'Lantern Rise')!.id;
    const rise = a.world.loc(id);
    const r = (footprint(rise) + standRadius(rise)) / 2; // by the centerpiece, where a being stands to use it
    for (const b of [MURMEL, NEIGHBOUR]) {
      a.world.body(b).locationId = id;
      a.world.body(b).position = [rise.position[0] + r, 0, rise.position[2]];
    }
    expect(as(a, NEIGHBOUR, 'use_landmark', {}).result).toContain('parts of your own design');
    expect(as(a, MURMEL, 'use_landmark', {}).result).toContain('which were here before you');
  });
});

describe('taking down only what it built (#266)', () => {
  it("never lets one being dismantle another's work", () => {
    const a = app();
    expect(as(a, MURMEL, 'build_custom', { name: 'Shell Lamp', description: 'A lamp for the dark', parts: lantern }).ok).toBe(true);
    expect(as(a, NEIGHBOUR, 'build_custom', { name: 'Moss Seat', description: 'Somewhere to sit', parts: lantern }).ok).toBe(true);
    const [lamp, seat] = ['Shell Lamp', 'Moss Seat'].map((n) => [...a.world.structures.values()].find((s) => s.name === n)!);
    expect(as(a, NEIGHBOUR, 'dismantle', { structure_id: lamp.id }).result).toMatch(/only take down what you built yourself/);
    expect(as(a, MURMEL, 'dismantle', { structure_id: seat.id }).result).toMatch(/only take down what you built yourself/);
    expect(a.world.structures.has(lamp.id) && a.world.structures.has(seat.id)).toBe(true);
    expect(as(a, NEIGHBOUR, 'dismantle', { structure_id: seat.id }).ok).toBe(true);
    expect(as(a, MURMEL, 'dismantle', { structure_id: lamp.id }).ok).toBe(true);
    expect(a.world.structures.size).toBe(0);
  });
});

describe('names (#266)', () => {
  it("keeps a name a being gave its own; the island's first names are anyone's", () => {
    const a = app();
    const now = Date.now();
    // The burrow still has the island's own name: Ilo may rename it, and then the name is Ilo's.
    expect(a.world.namerOf('burrow')).toBeUndefined();
    expect(as(a, NEIGHBOUR, 'name_place', { name: 'Root Hall' }, now).ok).toBe(true);
    expect(as(a, MURMEL, 'name_place', { name: 'Home' }, now + 8 * DAY).result).toMatch(/another being named this place/);
    expect(as(a, NEIGHBOUR, 'name_place', { name: 'Root House' }, now + 8 * DAY).ok).toBe(true);
    // A name Murmel gave, even before names had owners, is Murmel's.
    for (const b of [MURMEL, NEIGHBOUR]) a.world.body(b).locationId = 'market';
    expect(as(a, MURMEL, 'name_place', { name: 'The Stalls' }, now).ok).toBe(true);
    expect(as(a, NEIGHBOUR, 'name_place', { name: 'Ilo Market' }, now + 8 * DAY).result).toMatch(/another being named this place/);
    // A place Ilo founded is Ilo's to name.
    for (const b of [MURMEL, NEIGHBOUR]) a.world.body(b).locationId = 'burrow';
    as(a, NEIGHBOUR, 'found_place', RISE, now);
    const id = [...a.world.locations.values()].find((l) => l.name === 'Lantern Rise')!.id;
    for (const b of [MURMEL, NEIGHBOUR]) a.world.body(b).locationId = id;
    expect(as(a, MURMEL, 'name_place', { name: 'Murmel Hill' }, now).result).toMatch(/another being named this place/);
    expect(as(a, NEIGHBOUR, 'name_place', { name: 'Lamp Hill' }, now).ok).toBe(true);
  });

  it('treats every name from before there were others as Murmel’s', () => {
    const a = app();
    a.world.renamePlace('tower', 'The Lookout', Date.now() - DAY); // as an older island would have it
    a.db.prepare("DELETE FROM kv WHERE key = 'placeRenamedBy'").run();
    expect(a.world.namerOf('tower')).toBe(MURMEL);
  });
});

describe("Murmel's replay (#266)", () => {
  it("shows only the paths and names Murmel made, never another being's", () => {
    const a = app();
    const now = Date.now();
    expect(as(a, NEIGHBOUR, 'lay_path', { to_location_id: 'market' }, now - 3600_000).ok).toBe(true);
    expect(as(a, NEIGHBOUR, 'name_place', { name: 'Root Hall' }, now - 3600_000).ok).toBe(true);
    for (const b of [MURMEL, NEIGHBOUR]) a.world.body(b).locationId = 'market';
    expect(as(a, MURMEL, 'name_place', { name: 'The Stalls' }, now - 1800_000).ok).toBe(true);
    const kinds = buildReplay(a.db, a.world, now, 24).events.filter((e) => e.type === 'path' || e.type === 'named');
    expect(kinds).toEqual([expect.objectContaining({ type: 'named', place: 'market' })]);
  });
});

describe('paths (#266)', () => {
  it("counts each being's paths against its own day, and remembers who laid them", () => {
    const a = app();
    const now = Date.now();
    expect(as(a, NEIGHBOUR, 'lay_path', { to_location_id: 'market' }, now).ok).toBe(true);
    expect(a.world.pathsLaidSince(now - DAY, NEIGHBOUR)).toBe(1);
    expect(a.world.pathsLaidSince(now - DAY, MURMEL)).toBe(0);
    expect(a.world.pathsLaidSince(now - DAY)).toBe(1);
  });
});

describe('visitors (#266)', () => {
  it('lets Ilo give a visitor something it holds, and recall them without claiming the island’s gifts as its own', () => {
    const a = app();
    const now = Date.now();
    a.world.touchVisitor('Sam', now, 'arrive');
    a.world.touchVisitor('Sam', now, 'offering');
    a.world.items.set('shell-1', {
      id: 'shell-1',
      kind: 'shell',
      name: 'spiral shell',
      description: 'A small spiral shell.',
      locationId: null,
      heldByAgent: true,
      heldBy: NEIGHBOUR,
      origin: 'world',
      createdAt: now,
    } as never);
    expect(as(a, NEIGHBOUR, 'give_gift', { item_id: 'shell-1', visitor_name: 'Sam', note: 'for you' }, now).ok).toBe(true);
    expect(a.world.items.get('shell-1')).toMatchObject({ forVisitor: 'Sam', locationId: 'burrow', heldByAgent: false });
    expect(
      a.others
        .get(NEIGHBOUR)!
        .memory.since(0)
        .some((m) => m.text.includes('I gave Sam the spiral shell')),
    ).toBe(true);
    expect(a.memory.since(0).some((m) => m.text.includes('spiral shell'))).toBe(false);
    const ilo = as(a, NEIGHBOUR, 'recall_visitor', { name: 'Sam' }, now).result;
    expect(ilo).toContain('left 1 offerings on the island, and the beings here gave them 1 gifts');
    expect(as(a, MURMEL, 'recall_visitor', { name: 'Sam' }, now).result).toContain('gave you 1 things, you gave them 1');
  });
});

describe("the keeper's switches", () => {
  it("say in Ilo's rules what it may reshape, and only when it may", () => {
    expect(systemPrompt(app().world, [], NEIGHBOUR)).toContain('take down only what you built yourself');
    expect(systemPrompt(app().world, [], NEIGHBOUR)).toContain('leave gifts for visitors');
    const off = app({ BEING_NEIGHBOUR_FEATURES: 'projects' });
    expect(systemPrompt(off.world, [], NEIGHBOUR)).not.toContain('take down only what you built yourself');
    expect(as(off, NEIGHBOUR, 'found_place', RISE).result).toBe('unknown action found_place');
  });

  it('keep a hidden being from reshaping the island everyone sees, though it may still give and remember', () => {
    const a = app({ NEIGHBOUR_PUBLIC: 'false' });
    expect(a.world.featuresOf(NEIGHBOUR).has('reshape')).toBe(false);
    expect(a.world.featuresOf(NEIGHBOUR).has('visitors')).toBe(true);
    for (const t of ['found_place', 'lay_path', 'name_place', 'dismantle', 'redesign_landmark'])
      expect(as(a, NEIGHBOUR, t, {}).result).toBe(`unknown action ${t}`);
    expect(systemPrompt(a.world, [], NEIGHBOUR)).not.toContain('take down only what you built yourself');
  });
});

describe('The Gallery: a wall for each being (#266)', () => {
  const art = (a: App, being: BeingId, title: string) =>
    (being === MURMEL ? a.studio : a.others.get(being)!.studio).create({
      kind: 'art',
      title,
      statement: '',
      content: '<svg/>',
      source: 'test',
    });

  it("hangs Ilo's work on its own wall, beside Murmel's, never in Murmel's frames", async () => {
    const a = app();
    for (const b of [MURMEL, NEIGHBOUR]) a.world.body(b).locationId = 'gallery';
    const tide = art(a, MURMEL, 'Tide');
    const moss = art(a, NEIGHBOUR, 'Moss');
    expect(as(a, MURMEL, 'exhibit', { artifact_id: tide.id, slot: 0 }).ok).toBe(true);
    expect(as(a, NEIGHBOUR, 'exhibit', { artifact_id: moss.id, slot: 0 }).ok).toBe(true);
    // Its own works only, and Murmel's stays hung.
    expect(as(a, NEIGHBOUR, 'exhibit', { artifact_id: tide.id, slot: 1 }).result).toMatch(/no artwork with that id/);
    expect(a.studio.get(tide.id)!.exhibitSlot).toBe(0);
    await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(a.server.address() as { port: number }).port}`;
    expect(await (await fetch(`${base}/api/gallery`)).json()).toEqual([
      { being: MURMEL, wall: 0, slot: 0, id: tide.id, title: 'Tide' },
      { being: NEIGHBOUR, wall: 1, slot: 0, id: moss.id, title: 'Moss' },
    ]);
    expect((await fetch(`${base}/api/artifacts/${moss.id}/art.svg`)).status).toBe(200);
    await new Promise<void>((r) => a.server.close(() => r()));
    expect(systemPrompt(a.world, [], NEIGHBOUR)).toContain('a wall of your own in The Gallery');
  });

  it('gives walls to public beings in the order the keeper lists them, while there are walls', () => {
    const a = app({
      BEINGS: 'neighbour,wren,ash,fern',
      BEING_WREN_HOME: 'tidepool',
      BEING_ASH_HOME: 'tower',
      BEING_FERN_HOME: 'garden',
      BEING_WREN_PUBLIC: 'false',
    });
    expect(Object.fromEntries(a.world.walls)).toEqual({ [MURMEL]: 0, [NEIGHBOUR]: 1, ash: 2 });
    for (const b of ['wren', 'fern']) {
      expect(a.world.featuresOf(b).has('gallery')).toBe(false);
      expect(as(a, b, 'exhibit', { artifact_id: 1, slot: 0 }).result).toBe('unknown action exhibit');
    }
    expect(a.world.featuresOf('ash').has('gallery')).toBe(true);
  });

  it("never shows a hidden being's work, nor gives it a wall", async () => {
    const a = app({ NEIGHBOUR_PUBLIC: 'false' });
    expect(a.world.walls.has(NEIGHBOUR)).toBe(false);
    expect(as(a, NEIGHBOUR, 'exhibit', { artifact_id: 1, slot: 0 }).result).toBe('unknown action exhibit');
  });
});
