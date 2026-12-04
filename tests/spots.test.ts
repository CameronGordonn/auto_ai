import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import {
  FOOTPRINT,
  STAND_OFF,
  decorPlace,
  type XZ,
  along,
  clearRoute,
  detour,
  routeDepth,
  footprint,
  legRoute,
  outside,
  skirt,
  standRadius,
  standingSpot,
} from '../shared/spots';
import type { AgentState, DesignPart, Location } from '../shared/types';
import { kvSet, openDb } from '../server/src/db';
import { LOCATIONS } from '../server/src/world/map';
import { COMPASS, World } from '../server/src/world/world';
import { LANDMARK_LIMITS, validateDesign } from '../server/src/world/design';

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
const clearing = (parts: DesignPart[], ground: Location['ground'] = 'grass', position: Location['position'] = [10, 0, 10]): Location => ({
  id: `c${position.join(',')}`,
  name: 'C',
  description: '',
  position,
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
      expect(dist(standingSpot(l), l)).toBeCloseTo(footprint(l) + STAND_OFF);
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
        expect(world.agent.locationId).toBe(b.id);
      }
  }, 60_000);

  it('keeps clear of a founded place with a big centerpiece, wherever it is founded, there and back', () => {
    // As big as the rules allow on the ground: four blocks out at the corners, so it reaches about 8.5 m.
    const corners = [-1, 1].flatMap((x) =>
      [-1, 1].map((z) => ({ shape: 'box', at: [4.5 * x, 1, 4.5 * z], size: [3, 2, 3], color: '#887766', material: 'stone' })),
    );
    const v = validateDesign({ parts: corners }, LANDMARK_LIMITS);
    expect(v.ok).toBe(true);
    const design = v.ok ? v.design : { parts: [] };
    let founded = 0;
    // Two opposed ways (north, southwest) from every place: each founding is a
    // fresh world, which is what costs; the rest sweep the same geometry.
    const WAYS = [COMPASS[0], COMPASS[5]];
    for (const from of LOCATIONS)
      for (const way of WAYS) {
        const world = awakeWorld();
        const spot = world.findOpenSpot(from.id, way);
        if (!spot) continue;
        const id = `big-${from.id}-${way}`;
        world.foundPlace(from.id, {
          id,
          name: id,
          description: 'A big one.',
          position: [spot[0], 0, spot[1]],
          foundedAt: NOW,
          ground: 'stone',
          landmark: design,
        });
        expect(footprint(world.loc(id))).toBeGreaterThan(8);
        founded++;
        const places = [...world.locations.values()];
        for (const to of [id, 'burrow']) {
          const into = journey(world, to).flatMap((p) => places.filter((l) => dist(p, l) < footprint(l) - 1e-6).map((l) => l.id));
          expect(into, `on the way to ${to}`).toEqual([]);
          expect(world.agent.locationId).toBe(to);
        }
      }
    expect(founded).toBeGreaterThan(10);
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

describe('landmarks that overlap', () => {
  // A founded place can be as close as 11 m to another, with a centerpiece reaching 6.5 m: the two footprints overlap.
  const near = (x: number, z: number, reach: number): Location => clearing([part([reach - 1, 1, 0], [2, 2, 0.1])], 'grass', [x, 0, z]);
  const steps = byId.get('steps')!;
  const close = near(steps.position[0] + 11, steps.position[2], 6.5);

  it('stands off the line between them, clear of both, on the same side from either end', () => {
    expect(dist([close.position[0], close.position[2]], steps)).toBeLessThan(footprint(steps) + footprint(close));
    const a = standingSpot(steps, close);
    const b = standingSpot(close, steps);
    for (const at of [a, b]) for (const l of [steps, close]) expect(dist(at, l)).toBeGreaterThanOrEqual(footprint(l));
    // Both to the same side of the line from the steps to the new place.
    const side = (p: XZ) =>
      Math.sign(
        (close.position[0] - steps.position[0]) * (p[1] - steps.position[2]) -
          (close.position[2] - steps.position[2]) * (p[0] - steps.position[0]),
      );
    expect(side(a)).toBe(side(b));
    expect(side(a)).not.toBe(0);
  });

  it('walks between them, and past them, without going inside either', () => {
    const both = [steps, close];
    const routes = [
      legRoute(steps, close, standingSpot(steps, null, both), both), // facing the middle, turned clear of the new place
      legRoute(close, steps, standingSpot(close, steps), both),
      legRoute(close, steps, standingSpot(close), both),
    ];
    for (const route of routes)
      for (let k = 0; k <= 1; k += 0.002)
        for (const l of both) expect(dist(along(route, k).at, l)).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
  });

  it('goes round two overlapping landmarks on its way together, without doubling back', () => {
    const a = near(0, 0, 4);
    const b = near(6.5, 0, 4);
    for (const offset of [0, 0.5, -1.5]) {
      const route = [[-20, offset] as XZ, ...detour([-20, offset], [26, offset], [a, b])];
      let back = 0;
      for (let i = 1; i < route.length; i++) back = Math.max(back, route[i - 1][0] - route[i][0]);
      expect(back).toBeLessThan(0.01);
      for (let k = 0; k <= 1; k += 0.002)
        for (const l of [a, b]) expect(dist(along(route, k).at, l)).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
    }
  });

  it('goes round a third landmark even when it sets off from inside the ring round it', () => {
    const c = near(0, 0, 4);
    const start: XZ = [standRadius(c) - 0.5, 0.2]; // inside the ring it walks round, outside the landmark
    const route = [start, ...detour(start, [-20, 0.2], [c])];
    for (let k = 0; k <= 1; k += 0.002) expect(dist(along(route, k).at, c)).toBeGreaterThanOrEqual(footprint(c) - 1e-6);
  });

  it('steps out of the way when a place is founded with a centerpiece reaching where it stands', () => {
    const world = awakeWorld();
    const stood: XZ = [world.agent.position[0], world.agent.position[2]];
    const burrow = byId.get('burrow')!;
    // 9 m out from the burrow, past where it stands, with a centerpiece reaching back 6.5 m over its spot.
    const [ux, uz] = [(stood[0] - burrow.position[0]) / dist(stood, burrow), (stood[1] - burrow.position[2]) / dist(stood, burrow)];
    const at: Location['position'] = [burrow.position[0] + ux * 11, 0, burrow.position[2] + uz * 11];
    const big = near(at[0], at[2], 6.5);
    expect(dist(stood, big)).toBeLessThan(footprint(big));
    world.foundPlace('burrow', { ...big, id: 'big', name: 'Big' });
    const now: XZ = [world.agent.position[0], world.agent.position[2]];
    expect(dist(now, burrow)).toBeGreaterThanOrEqual(footprint(burrow));
    expect(dist(now, big)).toBeGreaterThanOrEqual(footprint(big));
  });

  it('when crowded round by landmarks, threads the clear way between them rather than through one', () => {
    // Three landmarks close together: going round each in turn would cut through the third.
    const a = near(0, 0, 5);
    const b = near(11, 0, 6);
    const c = near(5.5, 10, 6);
    const route = legRoute(a, b, standingSpot(a, c, [a, b, c]), [a, b, c]);
    expect(clearRoute(route, [a, b, c])).toBe(true);
    for (let k = 0; k <= 1; k += 0.001)
      for (const l of [a, b, c]) expect(dist(along(route, k).at, l)).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
  });

  it('keeps straight on a path that squeezes cleanly between two close landmarks, rather than going round both', () => {
    const a = near(0, 0, 4);
    const b = near(10, 0, 4); // 2 m of open ground between them, less than the rings it stands on round each
    const route = [[5, -20] as XZ, ...detour([5, -20], [5, 20], [a, b])];
    expect(route).toEqual([
      [5, -20],
      [5, 20],
    ]);
    expect(clearRoute(route, [a, b])).toBe(true);
  });

  it('with no clear way at all, takes the one that goes least far inside a landmark', () => {
    // A place shut in by a ring of eight overlapping landmarks: every way in crosses one.
    const b = near(0, 0, 2);
    const ring = Array.from({ length: 8 }, (_, i) => near(7 * Math.cos((i * Math.PI) / 4), 7 * Math.sin((i * Math.PI) / 4), 4.5));
    const a = near(25, 3, 3);
    const all = [a, b, ...ring];
    const start = standingSpot(a, b, all);
    const end = standingSpot(b, a, all);
    const route = legRoute(a, b, start, all);
    expect(route[0]).toEqual(start);
    expect(route[route.length - 1]).toEqual(end);
    expect(routeDepth(route, all)).toBeGreaterThan(0);
    expect(routeDepth(route, all)).toBeLessThanOrEqual(routeDepth([start, end], all));
    expect(routeDepth(route, all)).toBeLessThanOrEqual(routeDepth([start, ...detour(start, end, all)], all));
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

  it('a being saved late in a later leg, with no starting point recorded, arrives', () => {
    for (const legProgress of [0.02, 0.98]) {
      const db = openDb(':memory:');
      const old = World.newAgent(byId.get('steps')!.position);
      old.mode = 'awake';
      old.locationId = 'steps';
      old.travel = { path: ['burrow', 'steps', 'observatory'], leg: 1, legProgress };
      kvSet(db, 'agent', old);
      const world = new World(db, NOW);
      journey(world, 'observatory');
      expect(world.agent.locationId).toBe('observatory');
      const end = standingSpot(byId.get('observatory')!, byId.get('steps')!);
      expect(world.agent.position[0]).toBeCloseTo(end[0]);
      expect(world.agent.position[2]).toBeCloseTo(end[1]);
    }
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

describe('standing spots keep clear of what it built and planted', () => {
  it('is clear of things in any two neighbouring slots, at every starting place', () => {
    for (const l of LOCATIONS)
      for (let slot = 0; slot < 8; slot++) {
        const world = awakeWorld();
        world.agent.locationId = l.id;
        world.agent.position = [...l.position];
        world.standClear();
        const slots = [slot, (slot + 1) % 8];
        for (const s of slots) {
          const st = { id: `s${s}`, kind: 'hut', name: 'x', description: '', color: '#887766', locationId: l.id, slot: s, builtAt: 0 };
          world.structures.set(st.id, st as never);
          world.standClear();
        }
        const at: XZ = [world.agent.position[0], world.agent.position[2]];
        expect(dist(at, l), `${l.id} landmark`).toBeGreaterThanOrEqual(footprint(l) - 1e-6);
        for (const s of slots)
          expect(dist(at, decorPlace(l, s)), `${l.id} slot ${s}`).toBeGreaterThanOrEqual(footprint(decorPlace(l, s)) - 1e-6);
      }
  });
});

describe('routes with every slot full', () => {
  it('never cut through a real landmark, at the garden and at the busiest place', () => {
    const busiest = [...LOCATIONS].sort((a, b) => b.neighbors.length - a.neighbors.length)[0].id;
    for (const id of ['garden', busiest]) {
      const world = awakeWorld();
      for (let s = 0; s < 8; s++)
        world.structures.set(`s${s}`, {
          id: `s${s}`,
          kind: 'hut',
          name: 'x',
          description: '',
          color: '#887766',
          locationId: id,
          slot: s,
          builtAt: 0,
        } as never);
      const places = world.places();
      const real = places.filter((p) => !p.id.includes('#'));
      for (const n of world.loc(id).neighbors)
        for (const [a, b] of [
          [id, n],
          [n, id],
        ]) {
          const A = world.loc(a);
          const B = world.loc(b);
          const route = legRoute(A, B, standingSpot(A, B, places), places);
          expect(routeDepth(route, real), `${a}→${b}`).toBeLessThanOrEqual(1e-6);
        }
    }
  });
});
