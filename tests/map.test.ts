// The island's map (#185): one definition for the server and the island scene, a path graph that reaches every
// place, and worlds saved before the map grew loading into the bigger island without losing anything.
import { describe, expect, it } from 'vitest';
import { ISLAND_RADIUS as CLIENT_RADIUS, ISLAND_R, coastOffset } from '../client/src/gfx/layout';
import { Ground } from '../client/src/gfx/terrain';
import { openDb, kvGet, kvSet } from '../server/src/db';
import { LOCATIONS as SERVER_LOCATIONS } from '../server/src/world/map';
import { ISLAND_RADIUS as SERVER_RADIUS, MAX_PLACES, World } from '../server/src/world/world';
import { COAST_REACH, ISLAND_RADIUS, LOCATIONS, MIN_PLACE_GAP, WORLD_REACH, mapPlaces } from '../shared/map';
import { footprint, standingSpot } from '../shared/spots';
import type { AgentState, Item, Location, Plant, Structure } from '../shared/types';

const NOW = 1_800_000_000_000;
const OLD_IDS = ['burrow', 'tidepool', 'steps', 'observatory', 'garden', 'market', 'library', 'tower', 'gallery'];
const NEW_IDS = ['orchard', 'cove', 'shrine', 'hut', 'stones', 'windmill'];
const xz = (l: Pick<Location, 'position'>): [number, number] => [l.position[0], l.position[2]];
const dist = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Every place reachable from `from` over paths. */
function reachable(places: Array<Pick<Location, 'id' | 'neighbors'>>, from = 'burrow'): Set<string> {
  const byId = new Map(places.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id) || !byId.has(id)) return;
    seen.add(id);
    for (const n of byId.get(id)!.neighbors) walk(n);
  };
  walk(from);
  return seen;
}

/** Distance from a point to the line segment a-b. */
function toSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz)));
  return dist(p, [a[0] + dx * t, a[1] + dz * t]);
}

describe('the map definition', () => {
  it('is the one definition the server and the island scene both read', () => {
    expect(SERVER_LOCATIONS).toBe(LOCATIONS);
    expect(SERVER_RADIUS).toBe(ISLAND_RADIUS);
    expect(CLIENT_RADIUS).toBe(ISLAND_RADIUS);
    expect(ISLAND_R).toBe(WORLD_REACH);
    expect(WORLD_REACH).toBe(ISLAND_RADIUS + COAST_REACH - 1);
  });

  it('keeps the old places where they were and adds four to six quieter ones further out', () => {
    expect(LOCATIONS.map((l) => l.id)).toEqual([...OLD_IDS, ...NEW_IDS]);
    expect(NEW_IDS.length).toBeGreaterThanOrEqual(4);
    expect(NEW_IDS.length).toBeLessThanOrEqual(6);
    const oldReach = Math.max(...LOCATIONS.slice(0, OLD_IDS.length).map((l) => Math.hypot(...xz(l))));
    const far = LOCATIONS.slice(OLD_IDS.length).filter((l) => Math.hypot(...xz(l)) > oldReach);
    expect(far.length).toBeGreaterThanOrEqual(3);
    expect(LOCATIONS.length).toBeLessThan(MAX_PLACES / 2); // the island keeps room for what the being founds
  });

  it('has unique ids and paths that run both ways between places that exist', () => {
    const byId = new Map(LOCATIONS.map((l) => [l.id, l]));
    expect(byId.size).toBe(LOCATIONS.length);
    for (const l of LOCATIONS)
      for (const n of l.neighbors) {
        expect(byId.has(n), `${l.id} to ${n}`).toBe(true);
        expect(byId.get(n)!.neighbors, `${n} to ${l.id}`).toContain(l.id);
        expect(n).not.toBe(l.id);
      }
  });

  it('reaches every place from the burrow over the paths', () => {
    expect([...reachable(LOCATIONS)].sort()).toEqual(LOCATIONS.map((l) => l.id).sort());
  });

  it('keeps every landmark on dry land, apart from the others', () => {
    for (const l of LOCATIONS) {
      expect(Math.hypot(...xz(l)) + footprint(l), `${l.id} reaches the beach`).toBeLessThan(ISLAND_RADIUS - 2);
      for (const o of LOCATIONS) if (o !== l) expect(dist(xz(l), xz(o)), `${l.id} and ${o.id}`).toBeGreaterThanOrEqual(MIN_PLACE_GAP);
    }
  });

  it('puts every standing spot outside every landmark, whichever path it was reached by', () => {
    const byId = new Map(LOCATIONS.map((l) => [l.id, l]));
    for (const l of LOCATIONS)
      for (const from of [undefined, ...l.neighbors.map((n) => byId.get(n)!)]) {
        const spot = standingSpot(l, from, LOCATIONS);
        expect(dist(spot, xz(l)), `${l.id} from ${from?.id}`).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
        for (const o of LOCATIONS) if (o !== l) expect(dist(spot, xz(o)), `${l.id} spot in ${o.id}`).toBeGreaterThanOrEqual(footprint(o));
      }
  });

  it('runs no path of the new places through another place', () => {
    // (The old path from the observatory to the tower has always passed the burrow; the walkers skirt it.)
    const byId = new Map(LOCATIONS.map((l) => [l.id, l]));
    for (const l of LOCATIONS)
      for (const n of l.neighbors)
        for (const o of LOCATIONS) {
          if (o === l || o === byId.get(n) || !(NEW_IDS.includes(l.id) || NEW_IDS.includes(n))) continue;
          expect(toSegment(xz(o), xz(l), xz(byId.get(n)!)), `${l.id}-${n} passes ${o.id}`).toBeGreaterThan(footprint(o));
        }
  });

  it('gives each new place its own centerpiece and ground, from data alone', () => {
    for (const l of LOCATIONS.slice(OLD_IDS.length)) {
      expect(l.kind).toBe('clearing');
      expect(l.ground).toBeTruthy();
      expect(l.landmark!.parts.length).toBeGreaterThan(3);
      expect(l.description.length).toBeLessThan(130); // the names and descriptions all go into the model's prompt
    }
  });

  it('is open ground for the island scene too: places on land, ground drawn as founded', () => {
    const ground = new Ground();
    ground.setLocations(LOCATIONS);
    for (const l of LOCATIONS) {
      expect(ground.heightAt(...xz(l))).toBeGreaterThan(0);
      expect(Math.hypot(...xz(l)) - coastOffset(...xz(l))).toBeLessThan(ISLAND_RADIUS - 2);
    }
    expect(ground.nearestPlace(...xz(LOCATIONS.find((l) => l.id === 'hut')!)).place?.founded).toBe(true); // its sand shows
    expect(ground.nearestPlace(0, 0).place?.founded).toBe(false);
  });
});

describe('a map that grows round what the being made', () => {
  it('leaves out a map place a founded place already holds the ground of, or the id of', () => {
    const orchard = LOCATIONS.find((l) => l.id === 'orchard')!;
    const near = { id: 'mine-1', position: [orchard.position[0] + 4, 0, orchard.position[2] + 3] as [number, number, number] };
    expect(mapPlaces([near]).map((l) => l.id)).not.toContain('orchard');
    const clear = { id: 'mine-2', position: [orchard.position[0] + MIN_PLACE_GAP + 1, 0, orchard.position[2]] as [number, number, number] };
    expect(mapPlaces([clear]).map((l) => l.id)).toContain('orchard');
    expect(mapPlaces([{ id: 'hut', position: [0, 0, 0] }]).filter((l) => l.id === 'hut')).toHaveLength(0);
    expect(mapPlaces()).toEqual(LOCATIONS);
  });

  it('leaves out a map landmark a big founded landmark would overlap, even beyond the plain gap', () => {
    const [big, other] = [...LOCATIONS].sort((x, y) => footprint(y) - footprint(x));
    const gap = footprint(big) + footprint(other) + 1;
    expect(gap).toBeGreaterThan(MIN_PLACE_GAP);
    const at = (d: number) => ({
      ...big,
      id: 'mine-3',
      position: [other.position[0] + d, 0, other.position[2]] as [number, number, number],
    });
    expect(mapPlaces([at(gap - 0.5)]).map((p) => p.id)).not.toContain(other.id);
    expect(mapPlaces([at(gap + 0.5)]).map((p) => p.id)).toContain(other.id);
  });

  it('joins places left cut off to the nearest one still reached', () => {
    // Without the cove, the shrine's only path is gone.
    const cove = LOCATIONS.find((l) => l.id === 'cove')!;
    const places = mapPlaces([{ id: 'mine', position: [cove.position[0], 0, cove.position[2]] }]);
    expect(places.map((l) => l.id)).not.toContain('cove');
    expect([...reachable(places)].sort()).toEqual(places.map((l) => l.id).sort());
    for (const l of places) for (const n of l.neighbors) expect(places.find((o) => o.id === n)!.neighbors).toContain(l.id);
    // And the map's own data is never changed by it.
    expect(LOCATIONS.find((l) => l.id === 'shrine')!.neighbors).toEqual(['cove']);
  });
});

describe('a world saved before the map grew', () => {
  /** A database shaped like a backup of the old island: nine places, one the being renamed, two it founded (one right
   * where the map now has the Hollow Orchard), a path it laid, things it built and grew, and it standing at its own place. */
  function oldWorld() {
    const db = openDb(':memory:');
    const founded: Location[] = [
      {
        id: 'moss-hall-a1b2',
        name: 'Moss Hall',
        description: 'A hall of moss I made.',
        position: [-33, 0, -3], // the old island's open west; the map's Hollow Orchard now wants this ground
        neighbors: ['garden', 'steps'],
        kind: 'clearing',
        foundedAt: NOW - 9 * 86400_000,
        redesignedAt: NOW - 2 * 86400_000,
        ground: 'moss',
        landmark: { parts: [{ shape: 'box', at: [0, 1, 0], size: [3, 2, 3], rot: [0, 0, 0], color: '#5a7c3c', material: 'moss' }] },
      },
      {
        id: 'sun-deck-c3d4',
        name: 'Sun Deck',
        description: 'Warm boards by the sea.',
        position: [36, 0, 30],
        neighbors: ['library'],
        kind: 'clearing',
        foundedAt: NOW - 5 * 86400_000,
        ground: 'sand',
        landmark: { parts: [{ shape: 'box', at: [0, 0.2, 0], size: [4, 0.4, 4], rot: [0, 0, 0], color: '#c9a66b', material: 'wood' }] },
      },
    ];
    kvSet(db, 'foundedPlaces', founded);
    kvSet(db, 'paths', [['market', 'library', NOW - 3 * 86400_000]]);
    kvSet(db, 'placeNames', { tower: 'The Beacon' });
    kvSet(db, 'placeRenamedAt', { tower: NOW - 86400_000 });
    const items: Item[] = [
      {
        id: 'i-mine',
        kind: 'shell',
        name: 'my shell',
        description: 'Kept.',
        locationId: 'moss-hall-a1b2',
        heldByAgent: false,
        origin: 'agent',
        createdAt: NOW - 1000,
      },
      {
        id: 'i-seeds-1',
        kind: 'seed',
        name: 'handful of seeds',
        description: 'Small.',
        locationId: 'garden',
        heldByAgent: false,
        origin: 'world',
        createdAt: NOW - 9e9,
      },
    ];
    kvSet(db, 'items', items);
    const structures: Structure[] = [
      {
        id: 's-1',
        kind: 'bench',
        name: 'bench',
        description: '',
        color: '#8a6a3a',
        locationId: 'moss-hall-a1b2',
        slot: 0,
        builtAt: NOW - 4000,
      },
      {
        id: 's-2',
        kind: 'lantern',
        name: 'lantern',
        description: '',
        color: '#ffd27a',
        locationId: 'market',
        slot: 1,
        builtAt: NOW - 3000,
      },
    ];
    kvSet(db, 'structures', structures);
    const plants: Plant[] = [
      { id: 'p-1', kind: 'flower', locationId: 'garden', slot: 0, plantedAt: NOW - 5e6, growth: 0.6, lastYieldAt: 0 },
    ];
    kvSet(db, 'plants', plants);
    const agent = World.newAgent([-33, 0, -3]);
    Object.assign(agent, { mode: 'awake', locationId: 'moss-hall-a1b2', position: [-31.5, 0, -2.5], heading: 1.2 });
    kvSet(db, 'agent', agent);
    return { db, founded, agent };
  }

  it('keeps everything the being made, named, laid and grew, and where it stands', () => {
    const { db, founded } = oldWorld();
    const world = new World(db, NOW);
    // Its places, exactly as it made them.
    for (const f of founded) {
      const l = world.loc(f.id);
      expect(l.position).toEqual(f.position);
      expect(l.name).toBe(f.name);
      expect(l.landmark).toEqual(f.landmark);
      expect(l.ground).toBe(f.ground);
      expect(l.foundedAt).toBe(f.foundedAt);
      expect(l.neighbors).toEqual(expect.arrayContaining(f.neighbors));
    }
    expect(world.loc('moss-hall-a1b2').redesignedAt).toBe(founded[0].redesignedAt);
    // The renamed place keeps its id and its new name; the old places are where they were.
    expect(world.loc('tower').name).toBe('The Beacon');
    for (const id of OLD_IDS) expect(world.loc(id).position).toEqual(LOCATIONS.find((l) => l.id === id)!.position);
    // The path it laid.
    expect(world.loc('market').neighbors).toContain('library');
    expect(world.loc('library').neighbors).toContain('market');
    // What it built, grew and kept.
    expect(world.items.get('i-mine')?.locationId).toBe('moss-hall-a1b2');
    expect(world.structures.get('s-1')?.locationId).toBe('moss-hall-a1b2');
    expect(world.structures.get('s-2')?.locationId).toBe('market');
    expect(world.plants.get('p-1')?.growth).toBe(0.6);
    // And where it is: at its own place, standing outside its landmark.
    expect(world.agent.locationId).toBe('moss-hall-a1b2');
    expect(world.agent.mode).toBe('awake');
    expect(dist([world.agent.position[0], world.agent.position[2]], xz(world.loc('moss-hall-a1b2')))).toBeGreaterThanOrEqual(
      footprint(world.loc('moss-hall-a1b2')),
    );
  });

  it('gives the island its new places, except the one a founded place already holds the ground of', () => {
    const { db } = oldWorld();
    const world = new World(db, NOW);
    expect(world.locations.has('orchard')).toBe(false); // the being's own place wins
    for (const id of NEW_IDS.filter((i) => i !== 'orchard')) expect(world.locations.has(id), id).toBe(true);
    expect(world.loc('garden').neighbors).not.toContain('orchard');
    expect(world.loc('steps').neighbors).not.toContain('orchard');
    // Every place, new and founded, can still be walked to from the burrow, and every path runs both ways.
    expect([...reachable([...world.locations.values()])].sort()).toEqual([...world.locations.keys()].sort());
    for (const l of world.locations.values()) for (const n of l.neighbors) expect(world.loc(n).neighbors).toContain(l.id);
    // Nothing stands within the gap of anything else.
    const all = [...world.locations.values()];
    for (const a of all)
      for (const b of all) if (a !== b) expect(dist(xz(a), xz(b)), `${a.id} ${b.id}`).toBeGreaterThanOrEqual(MIN_PLACE_GAP - 1e-6);
  });

  it('loads the same again, and saves nothing that would pin a map place', () => {
    const { db } = oldWorld();
    const first = new World(db, NOW);
    const second = new World(db, NOW + 1000);
    expect([...second.locations.values()]).toEqual([...first.locations.values()]);
    // Only the being's own places are saved as places; the map's come from the map, so a later map can change them.
    expect((kvGet<Location[]>(db, 'foundedPlaces') ?? []).map((l) => l.id).sort()).toEqual(['moss-hall-a1b2', 'sun-deck-c3d4']);
    expect(kvGet<AgentState>(db, 'agent')!.locationId).toBe('moss-hall-a1b2');
  });

  it('still lets the being found places on the bigger island, out to its new edge', () => {
    const { db } = oldWorld();
    const world = new World(db, NOW);
    const spot = world.findOpenSpot('windmill', 'west');
    expect(spot).not.toBeNull();
    expect(Math.hypot(spot![0], spot![1])).toBeLessThanOrEqual(ISLAND_RADIUS - 4);
  });
});
