import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { FOOTPRINT, STAND_OFF, type XZ, along, footprint, legRoute, outside, skirt, standRadius, standingSpot } from '../shared/spots';
import type { AgentState, DesignPart, Location } from '../shared/types';
import { kvSet, openDb } from '../server/src/db';
import { LOCATIONS } from '../server/src/world/map';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;
const byId = new Map(LOCATIONS.map((l) => [l.id, l]));
const dist = (p: XZ, l: Location) => Math.hypot(p[0] - l.position[0], p[1] - l.position[2]);
const part = (at: [number, number, number], size: [number, number, number], rot: [number, number, number] = [0, 0, 0]): DesignPart => ({
  shape: 'box',
  at,
  size,
  rot,
  color: '#888888',
  material: 'stone',
});
const clearing = (parts: DesignPart[], ground: Location['ground'] = 'grass'): Location => ({
  id: 'c',
  name: 'C',
  description: '',
  position: [10, 0, 10],
  neighbors: [],
  kind: 'clearing',
  ground,
  foundedAt: 1,
  landmark: { parts },
});

function awakeWorld(db = openDb(':memory:')) {
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Test', selfDescription: '', form: SEED_FORM, bornAt: NOW - 86400_000, formHistory: [] };
  return world;
}

/** Every point the being passes through on a journey, ticking in small steps. */
function journey(world: World, to: string): XZ[] {
  world.startTravel(to);
  const seen: XZ[] = [];
  for (let i = 0; i < 20000 && world.agent.travel; i++) {
    world.tick(100);
    seen.push([world.agent.position[0], world.agent.position[2]]);
  }
  expect(world.agent.travel).toBeNull();
  return seen;
}

describe('standing spots', () => {
  it('lie outside every landmark kind, on the side of the path it came by, or facing the middle with no path', () => {
    for (const l of LOCATIONS) {
      expect(dist(standingSpot(l), l)).toBeCloseTo(FOOTPRINT[l.kind] + STAND_OFF);
      for (const n of l.neighbors) {
        const from = byId.get(n)!;
        const at = standingSpot(l, from);
        expect(dist(at, l)).toBeGreaterThanOrEqual(footprint(l));
        // On the path toward the neighbour, nearer it than the middle is.
        expect(dist(at, from)).toBeLessThan(dist([l.position[0], l.position[2]], from));
        // And never inside the neighbour's landmark either, even where two are close (the tide pool and the library).
        expect(dist(at, from)).toBeGreaterThanOrEqual(footprint(from));
      }
    }
    const library = byId.get('library')!;
    const pool = byId.get('tidepool')!;
    expect(standRadius(library, pool)).toBeLessThan(footprint(library) + STAND_OFF);
  });

  it("gives a founded place a footprint from its own centerpiece: what's on the ground, not what's overhead", () => {
    expect(footprint(clearing([part([0, 0.5, 0], [1, 1, 1])]))).toBe(FOOTPRINT.clearing);
    expect(footprint(clearing([part([0, 0.5, 0], [1, 1, 1])], 'pond'))).toBeGreaterThan(4);
    expect(footprint(clearing([part([4, 1, 0], [2, 2, 2])]))).toBeCloseTo(4 + Math.SQRT2);
    expect(footprint(clearing([part([4, 8, 0], [2, 2, 2])]))).toBe(FOOTPRINT.clearing); // floats overhead
    // A tall post tipped onto its side lies along the ground.
    expect(footprint(clearing([part([0, 1, 0], [0.5, 8, 0.5], [90, 0, 0])]))).toBeGreaterThan(4);
    const big = clearing([part([5, 1, 0], [2, 2, 2])]);
    expect(dist(standingSpot(big), big)).toBeGreaterThan(footprint(big));
  });

  it('moves a point inside a landmark just outside it, and leaves one outside where it is', () => {
    const garden = byId.get('garden')!;
    const fine: XZ = [garden.position[0] + 9, garden.position[2]];
    expect(outside(garden, fine)).toBe(fine);
    const inside = outside(garden, [garden.position[0] + 2, garden.position[2]]);
    expect(inside[0]).toBeCloseTo(garden.position[0] + footprint(garden) + STAND_OFF);
    expect(inside[1]).toBeCloseTo(garden.position[2]);
    expect(outside(garden, [garden.position[0], garden.position[2]])).toEqual(standingSpot(garden));
  });

  it('goes the short way round a landmark and never inside it', () => {
    const market = byId.get('market')!;
    const r = standRadius(market);
    const c = market.position;
    const from: XZ = [c[0] + r, c[2]];
    const to: XZ = [c[0], c[2] + r];
    const arc = skirt(market, from, to);
    expect(arc.at(-1)).toEqual(to);
    expect(arc.length).toBeLessThan(10); // a quarter turn, not three quarters
    for (const p of arc) expect(dist(p, market)).toBeGreaterThanOrEqual(footprint(market) - 1e-9);
  });

  it('finds the point along a route and the way it is heading there', () => {
    const route: XZ[] = [
      [0, 0],
      [10, 0],
      [10, 10],
    ];
    expect(along(route, 0.25).at).toEqual([5, 0]);
    expect(along(route, 0.25).heading).toBeCloseTo(Math.PI / 2); // +x
    expect(along(route, 0.75).at).toEqual([10, 5]);
    expect(along(route, 0.75).heading).toBeCloseTo(0); // +z
    expect(along(route, 1).at).toEqual([10, 10]);
  });
});

describe('travel between standing spots', () => {
  it('starts each leg where it stood and ends it at the standing spot of the next place', () => {
    const world = awakeWorld();
    const start: XZ = [world.agent.position[0], world.agent.position[2]];
    expect(start).toEqual(standingSpot(byId.get('burrow')!)); // a new world puts it beside the burrow
    const path = world.startTravel('tower')!;
    expect(path.length).toBeGreaterThan(2);
    expect(world.legRoute(world.agent.travel!)[0]).toEqual(start);
    let leg = 0;
    while (world.agent.travel) {
      world.tick(100);
      const t = world.agent.travel as AgentState['travel'];
      if (t && t.leg !== leg) {
        // It reached an intermediate place: the next leg begins where it now stands.
        leg = t.leg;
        const here = byId.get(path[leg])!;
        expect(world.agent.locationId).toBe(here.id);
        expect(world.legRoute(t)[0]).toEqual(standingSpot(here, byId.get(path[leg - 1])!));
      }
    }
    const end = standingSpot(byId.get('tower')!, byId.get(path.at(-2)!)!);
    expect(world.agent.position[0]).toBeCloseTo(end[0]);
    expect(world.agent.position[2]).toBeCloseTo(end[1]);
    // It turns to face the landmark it came to.
    const tower = byId.get('tower')!;
    expect(world.agent.heading).toBeCloseTo(Math.atan2(tower.position[0] - end[0], tower.position[2] - end[1]));
  });

  it('skirts the landmarks of the places it passes through, on every route over the island', () => {
    for (const a of LOCATIONS)
      for (const b of LOCATIONS) {
        if (a === b) continue;
        const world = awakeWorld();
        world.agent.locationId = a.id;
        world.agent.position = [...a.position];
        world.standClear();
        for (const p of journey(world, b.id))
          for (const l of LOCATIONS)
            expect(dist(p, l), `${a.id}→${b.id} passes inside ${l.id}`).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
      }
  });

  it('a leg through a place goes round it, not across it', () => {
    const steps = byId.get('steps')!;
    const route = legRoute(steps, byId.get('observatory')!, standingSpot(steps, byId.get('burrow')!));
    expect(route.length).toBeGreaterThan(3); // an arc, not a straight line through the steps
    for (let k = 0; k <= 1; k += 0.01) expect(dist(along(route, k).at, steps)).toBeGreaterThanOrEqual(footprint(steps) - 1e-9);
  });

  it('goes round a landmark that a long path runs straight through (the old path from the observatory to the tower)', () => {
    const [obs, tower] = [byId.get('observatory')!, byId.get('tower')!];
    const crossed = ['burrow', 'steps'].map((id) => byId.get(id)!);
    const straight = legRoute(obs, tower, standingSpot(obs, tower));
    const inside = (route: XZ[]) =>
      crossed.some((l) => Array.from({ length: 201 }, (_, i) => along(route, i / 200).at).some((p) => dist(p, l) < footprint(l)));
    expect(inside(straight)).toBe(true); // the path itself crosses them
    expect(inside(legRoute(obs, tower, standingSpot(obs, tower), LOCATIONS))).toBe(false);
  });
});

describe('old saves', () => {
  it('a being saved at a place centre loads beside its landmark, facing it, and travels on', () => {
    const db = openDb(':memory:');
    const old = World.newAgent(byId.get('garden')!.position);
    old.locationId = 'garden';
    old.mode = 'awake';
    kvSet(db, 'agent', old);
    const world = new World(db, NOW);
    const garden = byId.get('garden')!;
    const at: XZ = [world.agent.position[0], world.agent.position[2]];
    expect(at).toEqual(standingSpot(garden));
    expect(dist(at, garden)).toBeGreaterThan(footprint(garden));
    expect(world.agent.heading).toBeCloseTo(Math.atan2(garden.position[0] - at[0], garden.position[2] - at[1]));
    expect(world.agent.locationId).toBe('garden');
    for (const p of journey(world, 'market')) expect(dist(p, garden)).toBeGreaterThanOrEqual(footprint(garden) - 1e-6);
    expect(world.agent.locationId).toBe('market');
  });

  it('a being saved mid-journey, with no starting point recorded, carries on and arrives', () => {
    const db = openDb(':memory:');
    const old = World.newAgent([8, 0, 5]);
    old.mode = 'awake';
    old.travel = { path: ['burrow', 'tidepool', 'library'], leg: 0, legProgress: 0.5 };
    kvSet(db, 'agent', old);
    const world = new World(db, NOW);
    expect(world.agent.position).toEqual([8, 0, 5]); // left alone while travelling
    journey(world, 'library');
    expect(world.agent.locationId).toBe('library');
    const end = standingSpot(byId.get('library')!, byId.get('tidepool')!);
    expect(world.agent.position[0]).toBeCloseTo(end[0]);
  });

  it('a bigger centerpiece moves it out of the way', () => {
    const world = awakeWorld();
    const id = 'knoll-ab12';
    world.foundPlace('burrow', { id, name: 'Knoll', description: 'A knoll.', position: [0, 0, -40], foundedAt: NOW, ground: 'grass' });
    world.agent.locationId = id;
    world.agent.position = [3, 0, -40];
    world.standClear();
    expect(world.agent.position).toEqual([3, 0, -40]); // already clear of a bare clearing
    world.setLandmark(id, { parts: [part([0, 1, 0], [8, 2, 8])] }, NOW);
    expect(dist([world.agent.position[0], world.agent.position[2]], world.loc(id))).toBeGreaterThan(footprint(world.loc(id)));
  });
});
