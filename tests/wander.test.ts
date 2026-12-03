import { describe, expect, it } from 'vitest';
import {
  HANDOFF_S,
  IslandClock,
  MOVE_MAX_S,
  PACE,
  SLOT_S,
  CLIMB_M,
  climbAt,
  USE_S,
  handoff,
  seeded,
  usePose,
  wanderPose,
  wanderReach,
  type WanderInput,
} from '../client/src/wander';
import { type XZ, footprint, standingSpot } from '../shared/spots';
import { LOCOMOTIONS } from '../shared/types';
import { LOCATIONS } from '../server/src/world/map';

const byId = new Map(LOCATIONS.map((l) => [l.id, l]));
const at = (id: string, from?: string): WanderInput => {
  const place = byId.get(id)!;
  const others = LOCATIONS.filter((l) => l !== place);
  return { place, home: standingSpot(place, from ? byId.get(from) : null, LOCATIONS), others, locomotion: 'float', idle: true, clock: 0 };
};
const dist = (p: XZ, q: XZ) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const middle = (input: WanderInput): XZ => [input.place.position[0], input.place.position[2]];

describe('wandering round its place', () => {
  it('is the same for the same place and time, and differs between places and over time', () => {
    const a = at('market', 'garden');
    for (const clock of [0, 3.3, 41_000.25, 86_399]) expect(wanderPose({ ...a, clock })).toEqual(wanderPose({ ...a, clock }));
    const along = Array.from({ length: 40 }, (_, i) => wanderPose({ ...a, clock: 1000 + i * SLOT_S }).at);
    expect(new Set(along.map((p) => p.map((n) => n.toFixed(2)).join())).size).toBeGreaterThan(20);
    const other = { ...at('garden', 'market'), clock: 1000 };
    expect(dist(wanderPose(other).at, middle(other))).not.toBeCloseTo(dist(wanderPose({ ...a, clock: 1000 }).at, middle(a)), 3);
  });

  it('drifts to well-spread points from one slot to the next, either side of its spot', () => {
    // Consecutive slots' keys differ only in their last digits; a weak hash would keep it on one side.
    const vals = Array.from({ length: 200 }, (_, i) => seeded(`tower:${10_000 + i}`));
    for (let q = 0; q < 4; q++) expect(vals.filter((v) => v >= q / 4 && v < (q + 1) / 4).length).toBeGreaterThan(30);
    const input = at('tower', 'market');
    const side = (clock: number) => {
      const p = wanderPose({ ...input, clock }).at;
      const c = middle(input);
      const [hx, hz] = [input.home[0] - c[0], input.home[1] - c[1]];
      return Math.sign(hx * (p[1] - c[1]) - hz * (p[0] - c[0])); // left or right of the line out to its spot
    };
    const sides = Array.from({ length: 40 }, (_, i) => side(5000 + i * SLOT_S + SLOT_S - 0.1));
    expect(sides.filter((s) => s > 0).length).toBeGreaterThan(8);
    expect(sides.filter((s) => s < 0).length).toBeGreaterThan(8);
  });

  it("stays outside its landmark and every other place's, and within reach of its spot, wherever it came from, however it moves", () => {
    for (const l of LOCATIONS)
      for (const from of [undefined, ...LOCATIONS.filter((o) => o !== l).map((o) => o.id)])
        for (const locomotion of LOCOMOTIONS) {
          const input = { ...at(l.id, from), locomotion };
          const reach = wanderReach(input.place, input.home);
          let clearance = Infinity;
          let farthest = 0;
          for (let clock = 0; clock < 400; clock += 0.7) {
            const p = wanderPose({ ...input, clock }).at;
            for (const o of LOCATIONS) clearance = Math.min(clearance, dist(p, [o.position[0], o.position[2]]) - footprint(o));
            farthest = Math.max(farthest, dist(p, middle(input)));
          }
          expect(clearance, `${l.id} from ${from} by ${locomotion}`).toBeGreaterThanOrEqual(0);
          expect(farthest).toBeLessThanOrEqual(reach + 1e-9);
        }
  }, 90_000);

  it('keeps clear of the Tide Pool beside the Drift Library, where the two stand close', () => {
    // The spot an old save from before standing spots lands on at the library.
    const input = at('library');
    const pool = byId.get('tidepool')!;
    for (const locomotion of LOCOMOTIONS)
      for (let clock = 0; clock < 2000; clock += 0.5)
        expect(dist(wanderPose({ ...input, locomotion, clock }).at, [pool.position[0], pool.position[2]])).toBeGreaterThanOrEqual(
          footprint(pool),
        );
  });

  it('moves smoothly at an unhurried pace that suits its body, and pauses in every slot', () => {
    for (const locomotion of LOCOMOTIONS) {
      const input = { ...at('observatory', 'steps'), locomotion };
      let prev = wanderPose({ ...input, clock: 5000 });
      let paused = 0;
      for (let clock = 5000.05; clock < 5000 + 30 * SLOT_S; clock += 0.05) {
        const pose = wanderPose({ ...input, clock });
        // Never jumps: at most a couple of times its pace (the drift eases in and out) over a twentieth of a second.
        expect(dist(pose.at, prev.at) / 0.05).toBeLessThan(PACE[locomotion] * 2 + 1);
        if (!pose.moving) paused++;
        prev = pose;
      }
      expect(paused).toBeGreaterThan(30 * (SLOT_S - MOVE_MAX_S) * 20 * 0.9);
    }
  });

  it('turns to look at the landmark now and then while it pauses', () => {
    const input = at('tower', 'market');
    const c = middle(input);
    let looks = 0;
    for (let s = 0; s < 50; s++) {
      const pose = wanderPose({ ...input, clock: 3000 + s * SLOT_S + SLOT_S - 0.1 }); // the end of each slot's pause
      expect(pose.moving).toBe(false);
      const facing = Math.atan2(c[0] - pose.at[0], c[1] - pose.at[1]);
      if (Math.abs(Math.atan2(Math.sin(pose.heading! - facing), Math.cos(pose.heading! - facing))) < 1e-6) looks++;
    }
    expect(looks).toBeGreaterThan(10);
    expect(looks).toBeLessThan(45);
  });

  it('does not move while asleep or travelling: it stays where the server has it', () => {
    const input = { ...at('garden', 'burrow'), idle: false };
    for (const clock of [0, 100, 2000.5]) expect(wanderPose({ ...input, clock })).toEqual({ at: input.home, heading: null, moving: false });
  });

  it('carries on across the island’s midnight, and agrees between visitors who joined on either side of it', () => {
    const input = at('library', 'tower');
    expect(wanderPose({ ...input, clock: 86_400 + 1234.5 })).toEqual(wanderPose({ ...input, clock: 1234.5 }));
    const before = wanderPose({ ...input, clock: 86_400 - 0.01 }).at;
    const after = wanderPose({ ...input, clock: 86_400 + 0.01 }).at;
    expect(dist(before, after)).toBeLessThan(0.05);
  });

  it('glides onto its route when it sets off, starting exactly where it had wandered to', () => {
    const wandered: XZ = [3, 4];
    const route = (s: number): XZ => [10 + s, 0]; // the server's travel position, already moving
    expect(handoff(wandered, route(0), 0)).toEqual(wandered);
    let prev = wandered;
    for (let s = 0.02; s <= HANDOFF_S; s += 0.02) {
      const p = handoff(wandered, route(s), s);
      expect(dist(p, prev)).toBeLessThan(0.5); // no snap
      prev = p;
    }
    expect(handoff(wandered, route(HANDOFF_S + 1), HANDOFF_S + 1)).toEqual(route(HANDOFF_S + 1));
  });
});

describe("the island's clock", () => {
  it('agrees between two visitors whatever moment each reading came in at, to well under a second', () => {
    // The server says the time of day in whole seconds; two visitors' machines' clocks are set differently.
    const server = (ms: number) => Math.floor(ms / 1000) / 86400; // island time 0 at ms 0
    const a = new IslandClock();
    const b = new IslandClock();
    for (let ms = 0; ms < 5000; ms += 200) {
      a.observe(server(ms + 37), 1_000_000 + ms);
      b.observe(server(ms + 911), 77 + ms);
    }
    expect(Math.abs(a.now(1_000_000 + 6000)! - 6.037)).toBeLessThan(0.25);
    expect(Math.abs(b.now(77 + 6000)! - 6.911)).toBeLessThan(0.25);
  });

  it('counts on past midnight and starts over if the machine clock jumps', () => {
    const c = new IslandClock();
    expect(c.now(0)).toBeNull();
    c.observe(86_399 / 86_400, 0);
    c.observe(0, 1000); // midnight
    expect(c.now(2000)).toBeCloseTo(86_401);
    c.observe(10 / 86_400, 60_000); // the laptop slept: the readings jump
    expect(c.now(60_000)).toBeCloseTo(86_410);
  });
});

describe('using a landmark (the scene)', () => {
  it('leans in, crouches and climbs without jumps, then is back as it was', () => {
    for (const use of ['lean', 'crouch', 'climb'] as const) {
      expect(usePose(use, -0.1)).toBeNull();
      expect(usePose(use, USE_S[use])).toBeNull();
      const start = usePose(use, 0)!;
      expect(start.lift).toBeCloseTo(0);
      expect(start.lean).toBeCloseTo(0);
      expect(start.squash).toBeCloseTo(1);
      for (let t = 0; t + 1 / 60 < USE_S[use]; t += 1 / 60) {
        const [a, b] = [usePose(use, t)!, usePose(use, t + 1 / 60)!];
        expect(Math.abs(a.lift - b.lift)).toBeLessThan(0.1);
        expect(Math.abs(a.lean - b.lean)).toBeLessThan(0.02);
        expect(Math.abs(a.squash - b.squash)).toBeLessThan(0.02);
      }
      const end = usePose(use, USE_S[use] - 1e-3)!;
      expect(end.lift).toBeCloseTo(0, 2);
      expect(end.lean).toBeCloseTo(0, 2);
      expect(end.squash).toBeCloseTo(1, 2);
    }
    expect(usePose('lean', USE_S.lean / 2)!.lean).toBeCloseTo(0.4);
    expect(usePose('crouch', USE_S.crouch / 2)!.squash).toBeCloseTo(0.7);
    expect(usePose('climb', USE_S.climb / 2)!.lift).toBeCloseTo(CLIMB_M);
  });

  it('climbs the tower, not the air beside it: in to the foot first, then up close to the shaft, onto the gallery', () => {
    const tower = LOCATIONS.find((l) => l.id === 'tower')!;
    const home = standingSpot(tower);
    const r = (p: XZ) => Math.hypot(p[0] - tower.position[0], p[1] - tower.position[2]);
    // Not off the ground until it has glided back to its spot from wherever it had wandered.
    for (let t = 0; t < HANDOFF_S; t += 0.1) expect(usePose('climb', t)).toMatchObject({ lift: 0, reach: 0 });
    let last = usePose('climb', 0)!;
    expect(r(climbAt(tower, home, last))).toBeCloseTo(r(home));
    for (let t = 1 / 60; t < USE_S.climb; t += 1 / 60) {
      const p = usePose('climb', t)!;
      expect(Math.abs(p.reach - last.reach)).toBeLessThan(0.05);
      // Off the ground only once it is at the foot, and close in all the way up (the shaft is at most 1.25 m round).
      if (p.lift > 0) expect(p.reach).toBeCloseTo(1);
      if (p.lift > 1.2) expect(r(climbAt(tower, home, p))).toBeLessThan(2);
      expect(r(climbAt(tower, home, p))).toBeGreaterThan(1.25);
      last = p;
    }
    const top = usePose('climb', USE_S.climb / 2)!;
    expect(r(climbAt(tower, home, top))).toBeLessThan(1.5); // inside the gallery's rail
    expect(r(climbAt(tower, home, usePose('climb', USE_S.climb - 1e-3)!))).toBeCloseTo(r(home), 1);
  });
});
