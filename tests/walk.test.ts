import { describe, expect, it } from 'vitest';
import { NO_INPUT, WALK, Walker, eyeHeight, pushOut, type Circle, type WalkInput, type WalkWorld } from '../client/src/walk';

/** Flat ground at height 0, falling away to deep water beyond radius 60 (a shore), with the given solids. */
const island = (solids: Circle[] = [], heightAt?: (x: number, z: number) => number): WalkWorld => ({
  heightAt: heightAt ?? ((x, z) => (Math.hypot(x, z) < 55 ? 0 : -(Math.hypot(x, z) - 55) * 0.3)),
  solids,
});
const press = (over: Partial<WalkInput>): WalkInput => ({ ...NO_INPUT, ...over });
const run = (w: Walker, world: WalkWorld, input: WalkInput, seconds: number, fps = 60) => {
  for (let i = 0; i < Math.round(seconds * fps); i++) w.update(1 / fps, input, world);
};
const start = (world: WalkWorld, x = 0, z = 0, yaw = 0) => {
  const w = new Walker();
  w.enter(x, z, yaw, 1.6, world);
  return w;
};

describe('eye height', () => {
  it('follows the being, within limits', () => {
    expect(eyeHeight(2)).toBeCloseTo(1.6);
    expect(eyeHeight(0.2)).toBe(1);
    expect(eyeHeight(10)).toBe(2.4);
  });
});

describe('walking on the ground', () => {
  it('goes the way it faces, and turning right lowers yaw', () => {
    const world = island();
    const w = start(world);
    run(w, world, press({ fwd: 1 }), 1);
    expect(w.z).toBeLessThan(-3); // yaw 0 looks along -z
    expect(Math.abs(w.x)).toBeLessThan(1e-6);
    const before = w.yaw;
    w.look(100, 0, WALK.mouseLook);
    expect(w.yaw).toBeLessThan(before);
    const r = start(world);
    r.look(Math.PI / 2 / WALK.mouseLook, 0, WALK.mouseLook); // a quarter turn to the right
    run(r, world, press({ fwd: 1 }), 1);
    expect(r.x).toBeGreaterThan(3); // so it goes toward +x
  });

  it('is no faster on a diagonal, and sprint is faster than walking', () => {
    const world = island();
    const a = start(world);
    run(a, world, press({ fwd: 1 }), 2);
    const b = start(world);
    run(b, world, press({ fwd: 1, side: 1 }), 2);
    expect(Math.hypot(b.x, b.z)).toBeLessThanOrEqual(Math.hypot(a.x, a.z) + 1e-6);
    const c = start(world);
    run(c, world, press({ fwd: 1, sprint: true }), 2);
    expect(Math.hypot(c.x, c.z)).toBeGreaterThan(Math.hypot(a.x, a.z) * 1.5);
  });

  it('speeds up and slows down gradually, not in one frame', () => {
    const world = island();
    const w = start(world);
    w.update(1 / 60, press({ fwd: 1 }), world);
    expect(Math.hypot(w.vx, w.vz)).toBeGreaterThan(0);
    expect(Math.hypot(w.vx, w.vz)).toBeLessThan(WALK.speed * 0.5);
    run(w, world, press({ fwd: 1 }), 1);
    expect(Math.hypot(w.vx, w.vz)).toBeCloseTo(WALK.speed, 1);
    w.update(1 / 60, NO_INPUT, world);
    expect(Math.hypot(w.vx, w.vz)).toBeGreaterThan(0.5);
    run(w, world, NO_INPUT, 1);
    expect(Math.hypot(w.vx, w.vz)).toBeLessThan(0.01);
  });

  it('covers the same ground at any frame rate', () => {
    const world = island();
    const slow = start(world);
    run(slow, world, press({ fwd: 1 }), 2, 20);
    const fast = start(world);
    run(fast, world, press({ fwd: 1 }), 2, 144);
    expect(Math.abs(slow.z - fast.z)).toBeLessThan(0.35);
  });

  it('follows the ground up a slope without jumping about', () => {
    const slope = island([], (x) => 0.4 * x); // a steady incline in x
    const w = start(slope, 0, 0, -Math.PI / 2); // faces +x, up the hill
    const ys: number[] = [];
    for (let i = 0; i < 120; i++) {
      w.update(1 / 60, press({ fwd: 1 }), slope);
      ys.push(w.y);
    }
    expect(w.grounded).toBe(true);
    expect(w.y).toBeGreaterThan(3);
    expect(Math.abs(w.y - slope.heightAt(w.x, w.z))).toBeLessThan(0.3); // close behind the ground
    const steps = ys.slice(1).map((y, i) => y - ys[i]);
    for (const s of steps.slice(10)) expect(s).toBeGreaterThan(0); // always rising, never twitching
    const wobble = Math.max(...steps.slice(30)) - Math.min(...steps.slice(30));
    expect(wobble).toBeLessThan(0.02);
  });

  it('settles smoothly onto a step instead of snapping', () => {
    const ease = (k: number) => k * k * (3 - 2 * k);
    const step = island([], (x) => 0.5 * ease(Math.min(1, Math.max(0, x - 2)))); // a rise over one metre
    const w = start(step, 0, 0, -Math.PI / 2);
    let biggest = 0;
    let last = w.y;
    for (let i = 0; i < 90; i++) {
      w.update(1 / 60, press({ fwd: 1 }), step);
      biggest = Math.max(biggest, Math.abs(w.y - last));
      last = w.y;
    }
    expect(w.y).toBeGreaterThan(0.45);
    expect(biggest).toBeLessThan(0.1);
  });

  it('walks off a drop and falls to the ground below', () => {
    const edge = island([], (x) => (x < 3 ? 2 : 0));
    const w = start(edge, 0, 0, -Math.PI / 2);
    expect(w.y).toBe(2);
    let airborne = false;
    for (let i = 0; i < 120; i++) {
      w.update(1 / 60, press({ fwd: 1 }), edge);
      if (!w.grounded) airborne = true;
    }
    expect(airborne).toBe(true);
    expect(w.grounded).toBe(true);
    expect(w.y).toBe(0);
  });
});

describe('jumping', () => {
  it('rises to a peak near v^2 / 2g, comes down and lands', () => {
    const world = island();
    const w = start(world);
    w.update(1 / 120, press({ jump: true }), world);
    let peak = 0;
    let airTime = 0;
    for (let i = 0; i < 240 && (i === 0 || !w.grounded); i++) {
      w.update(1 / 120, NO_INPUT, world);
      peak = Math.max(peak, w.y);
      airTime += 1 / 120;
    }
    expect(w.grounded).toBe(true);
    expect(w.y).toBe(0);
    expect(peak).toBeGreaterThan((WALK.jump ** 2 / (2 * WALK.gravity)) * 0.95);
    expect(peak).toBeLessThan((WALK.jump ** 2 / (2 * WALK.gravity)) * 1.05 + 0.05);
    expect(airTime).toBeCloseTo((2 * WALK.jump) / WALK.gravity, 1);
  });

  it('does not jump in mid-air, and holding Space jumps once', () => {
    const world = island();
    const w = start(world);
    run(w, world, press({ jump: true }), 0.1);
    const y = w.y;
    expect(w.grounded).toBe(false);
    run(w, world, press({ jump: true }), 0.2);
    expect(w.y).toBeLessThan(y + WALK.jump * 0.3); // already past the peak, not climbing again
    run(w, world, press({ jump: true }), 3);
    expect(w.grounded).toBe(true); // landed and, still held, did not bounce
  });

  it('a jump pressed just before landing still happens', () => {
    const world = island();
    const w = start(world);
    w.grounded = false; // falling, 6 cm up
    w.y = 0.06;
    w.vy = -4;
    w.update(1 / 120, press({ jump: true }), world); // pressed a moment too early
    let max = 0;
    for (let i = 0; i < 20; i++) {
      w.update(1 / 120, press({ jump: true }), world);
      max = Math.max(max, w.vy);
    }
    expect(max).toBeGreaterThan(WALK.jump * 0.8);
  });
});

describe('solid things', () => {
  it('stops at a landmark and slides along its edge', () => {
    const rock: Circle = { x: 0, z: -10, r: 4 };
    const world = island([rock]);
    const w = start(world, 2, 0, 0); // straight ahead is just beside the rock's middle
    run(w, world, press({ fwd: 1 }), 4);
    expect(Math.hypot(w.x - rock.x, w.z - rock.z)).toBeGreaterThanOrEqual(rock.r + WALK.bodyRadius - 1e-6);
    expect(w.z).toBeLessThan(-8); // it got up to the rock and past it
    expect(w.z).toBeLessThan(-10); // slid round, did not stick
  });

  it('never ends up inside a solid, however it comes at it', () => {
    const rock: Circle = { x: 0, z: -10, r: 4 };
    const world = island([rock]);
    for (const yaw of [0, 0.5, -0.5, 1.5, 3]) {
      const w = start(world, 0, 0, yaw);
      for (let i = 0; i < 600; i++) {
        w.update(1 / 60, press({ fwd: 1, side: i % 90 < 30 ? 1 : 0, sprint: true }), world);
        expect(Math.hypot(w.x - rock.x, w.z - rock.z)).toBeGreaterThanOrEqual(rock.r + WALK.bodyRadius - 1e-6);
      }
    }
  });

  it('is pushed out of a solid it starts inside', () => {
    const [x, z] = pushOut(1, 0, 0.35, [{ x: 0, z: 0, r: 3 }]);
    expect(Math.hypot(x, z)).toBeCloseTo(3.35);
    const world = island([{ x: 5, z: 5, r: 3 }]);
    const w = start(world, 5, 5);
    expect(Math.hypot(w.x - 5, w.z - 5)).toBeGreaterThanOrEqual(3.35 - 1e-6);
  });

  it('squeezes between two solids without getting inside either', () => {
    const a: Circle = { x: -3, z: -8, r: 2.5 };
    const b: Circle = { x: 3, z: -8, r: 2.5 };
    const [x, z] = pushOut(0, -8, WALK.bodyRadius, [a, b]);
    for (const c of [a, b]) expect(Math.hypot(x - c.x, z - c.z)).toBeGreaterThanOrEqual(c.r + WALK.bodyRadius - 0.2);
    expect(Number.isFinite(z)).toBe(true);
  });

  it('can jump over the ground but a solid still stops you in the air', () => {
    const rock: Circle = { x: 0, z: -6, r: 3 };
    const world = island([rock]);
    const w = start(world, 0, 0, 0);
    run(w, world, press({ fwd: 1, jump: true }), 3);
    expect(Math.hypot(w.x - rock.x, w.z - rock.z)).toBeGreaterThanOrEqual(rock.r + WALK.bodyRadius - 1e-6);
  });
});

describe('the island edge', () => {
  it('wades into shallow water, more slowly, and stops where it gets deep', () => {
    const world = island();
    const w = start(world, 50, 0, -Math.PI / 2); // facing +x, out to sea
    run(w, world, press({ fwd: 1 }), 3);
    expect(w.x).toBeGreaterThan(55); // into the shallows
    run(w, world, press({ fwd: 1 }), 20);
    expect(world.heightAt(w.x, w.z)).toBeGreaterThanOrEqual(WALK.deepGround);
    expect(Math.hypot(w.x, w.z)).toBeLessThanOrEqual(WALK.reach);
    const x = w.x;
    run(w, world, press({ fwd: 1 }), 5);
    expect(w.x).toBeCloseTo(x, 1); // held at the edge
  });

  it('is slower in the water than on dry land', () => {
    const world = island();
    const dry = start(world, 0, 0, -Math.PI / 2);
    run(dry, world, press({ fwd: 1 }), 1);
    const wet = start(world, 56, 0, -Math.PI / 2);
    wet.x = 56;
    run(wet, world, press({ fwd: 1 }), 1);
    expect(wet.x - 56).toBeLessThan(dry.x);
  });

  it('slides along the shore instead of sticking', () => {
    const world = island();
    const w = start(world, 50, 0, -Math.PI / 2 + 0.6); // out to sea at a slant
    run(w, world, press({ fwd: 1 }), 15);
    expect(Math.abs(w.z)).toBeGreaterThan(5);
    expect(world.heightAt(w.x, w.z)).toBeGreaterThanOrEqual(WALK.deepGround);
  });

  it('never starts in deep water: it steps back inland', () => {
    const world = island();
    const w = start(world, 300, 0);
    expect(world.heightAt(w.x, w.z)).toBeGreaterThanOrEqual(WALK.deepGround);
    expect(Math.hypot(w.x, w.z)).toBeLessThanOrEqual(WALK.reach);
  });

  it('can only move inward from somewhere it should not be', () => {
    const world = island();
    const w = start(world);
    w.setFly(true);
    w.x = 70;
    w.z = 0;
    w.setFly(false);
    run(w, world, NO_INPUT, 2); // lands
    const r0 = Math.hypot(w.x, w.z);
    run(w, world, press({ fwd: 1 }), 1); // facing -z: sideways to the shore, no way out
    expect(Math.hypot(w.x, w.z)).toBeLessThanOrEqual(r0 + 1e-6);
    w.yaw = Math.PI / 2; // face -x: back to the island
    run(w, world, press({ fwd: 1 }), 3);
    expect(Math.hypot(w.x, w.z)).toBeLessThan(r0 - 3);
  });
});

describe('fast movement', () => {
  it('sprinting at the slowest frame rate never tunnels through a small solid', () => {
    const post: Circle = { x: 0, z: -6, r: 0.3 };
    const world = island([post]);
    const w = start(world);
    for (let i = 0; i < 40; i++) w.update(0.1, press({ fwd: 1, sprint: true }), world);
    expect(w.z).toBeGreaterThan(post.z);
  });
});

describe('flying', () => {
  it('double-tapping Space switches flight on, and never off', () => {
    const world = island();
    const w = start(world);
    expect(w.tapSpace(10)).toBe(false);
    expect(w.fly).toBe(false);
    expect(w.tapSpace(10.2)).toBe(true);
    expect(w.fly).toBe(true);
    expect(w.tapSpace(10.4)).toBe(false); // a fresh first tap, not a third
    expect(w.fly).toBe(true);
    expect(w.tapSpace(10.6)).toBe(false);
    expect(w.fly).toBe(true);
  });

  it('lands on touching the ground while descending', () => {
    const world = island();
    const w = start(world);
    w.setFly(true);
    run(w, world, press({ jump: true }), 1);
    run(w, world, press({ down: true }), 6);
    expect(w.fly).toBe(false);
  });

  it('two taps too far apart are not a double tap', () => {
    const w = start(island());
    w.tapSpace(1);
    expect(w.tapSpace(1.5)).toBe(false);
    expect(w.fly).toBe(false);
  });

  it('rises on Space, descends on Shift or Down, and does not fall by itself', () => {
    const world = island();
    const w = start(world);
    w.setFly(true);
    run(w, world, press({ jump: true }), 2);
    const high = w.y;
    expect(high).toBeGreaterThan(8);
    run(w, world, NO_INPUT, 3); // glides to a stop, then hovers
    const hover = w.y;
    run(w, world, NO_INPUT, 2);
    expect(w.y).toBeCloseTo(hover, 2);
    run(w, world, press({ sprint: true }), 1);
    expect(w.y).toBeLessThan(hover - 3);
    const mid = w.y;
    run(w, world, press({ down: true }), 1);
    expect(w.y).toBeLessThan(mid - 3);
  });

  it('is faster than walking, and passes through landmarks', () => {
    const rock: Circle = { x: 0, z: -8, r: 5 };
    const world = island([rock]);
    const w = start(world, 0, 0, 0);
    w.setFly(true);
    run(w, world, press({ jump: true }), 0.5);
    run(w, world, press({ fwd: 1 }), 1.5);
    expect(-w.z).toBeGreaterThan(WALK.speed * 1.5 * 1.5);
    expect(w.z).toBeLessThan(-15);
  });

  it('stays inside the island airspace and under the ceiling', () => {
    const world = island();
    const w = start(world);
    w.setFly(true);
    w.yaw = -Math.PI / 2;
    run(w, world, press({ fwd: 1, jump: true }), 15);
    expect(Math.hypot(w.x, w.z)).toBeLessThanOrEqual(WALK.flyReach + 1e-6);
    expect(w.y).toBeLessThanOrEqual(WALK.ceiling);
    expect(w.y).toBeGreaterThan(WALK.ceiling - 1);
  });

  it('never goes below the ground, over a hill or over the sea', () => {
    const hill = island([], (x) => (x > 5 ? 6 : 0));
    const w = start(hill, 0, 0, -Math.PI / 2);
    w.setFly(true);
    for (let i = 0; i < 300; i++) {
      w.update(1 / 60, press({ fwd: 1, down: true }), hill);
      expect(w.y).toBeGreaterThanOrEqual(Math.max(hill.heightAt(w.x, w.z), WALK.waterLevel) - 0.25); // landing ends flight; walking settles within 0.25
    }
    const sea = island([], () => -5);
    const s = start(sea);
    s.setFly(true);
    run(s, sea, press({ down: true }), 3);
    expect(s.y).toBeGreaterThanOrEqual(WALK.waterLevel);
  });

  it('turning flight off drops you back to the ground', () => {
    const world = island();
    const w = start(world);
    w.setFly(true);
    run(w, world, press({ jump: true }), 1.5);
    expect(w.y).toBeGreaterThan(5);
    w.setFly(false);
    run(w, world, NO_INPUT, 3);
    expect(w.grounded).toBe(true);
    expect(w.y).toBe(0);
  });
});

describe('looking', () => {
  it('keeps the pitch short of straight up and down', () => {
    const w = start(island());
    w.look(0, -100000, WALK.mouseLook);
    expect(w.pitch).toBe(WALK.maxPitch);
    w.look(0, 100000, WALK.mouseLook);
    expect(w.pitch).toBe(-WALK.maxPitch);
  });

  it('a quarter turn of the head is a sensible mouse sweep', () => {
    const w = start(island());
    w.look(Math.PI / 2 / WALK.mouseLook, 0, WALK.mouseLook);
    expect(w.yaw).toBeCloseTo(-Math.PI / 2);
    expect(Math.PI / 2 / WALK.mouseLook).toBeGreaterThan(400); // not twitchy
    expect(Math.PI / 2 / WALK.mouseLook).toBeLessThan(1200);
  });

  it('does nothing while not walking', () => {
    const world = island();
    const w = new Walker();
    w.update(1 / 60, press({ fwd: 1 }), world);
    expect([w.x, w.y, w.z]).toEqual([0, 0, 0]);
  });
});
