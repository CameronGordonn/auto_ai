// Walking the island in first person, and flying over it. Only the movement maths lives here, with no DOM and no
// WebGL, so it can be tested: main.ts feeds it the keys and the mouse, then puts the camera where it says.
// Distances are metres and times are seconds; y is the height of the feet, and the eye sits `eye` above it.
import { COAST_REACH, ISLAND_RADIUS } from '../../shared/map';

/** A solid, round patch of ground to walk round: a landmark's footprint, a structure, the being's body. */
export interface Circle {
  x: number;
  z: number;
  r: number;
}

export interface WalkWorld {
  heightAt(x: number, z: number): number;
  solids: readonly Circle[];
}

export interface WalkInput {
  /** Forward and sideways, each -1..1 (keys, or the touch joystick). Right is positive. */
  fwd: number;
  side: number;
  jump: boolean;
  sprint: boolean;
  /** Fly mode only: go down. Sprint also goes down there, so Shift and C do the same. */
  down: boolean;
}

export const NO_INPUT: WalkInput = { fwd: 0, side: 0, jump: false, sprint: false, down: false };

export const WALK = {
  speed: 5,
  sprint: 9.5,
  flySpeed: 16,
  flyClimb: 9,
  /** How quickly velocity follows what you ask for, per second: on the ground, in the air, in flight. */
  groundK: 12,
  airK: 2.5,
  flyK: 4,
  /** Gravity, and the speed of a jump: it rises about 1.2 m and takes about 0.7 s. */
  gravity: 22,
  jump: 7.2,
  maxFall: 30,
  /** How quickly the feet settle onto the ground when it rises and falls under them. */
  followK: 22,
  /** A drop bigger than this is a fall rather than a step down. */
  stepDown: 0.6,
  /** A jump pressed this long before landing still counts. */
  jumpBuffer: 0.12,
  /** Two taps of Space this close together switch flight on or off. */
  doubleTap: 0.3,
  bodyRadius: 0.35,
  /** The sea's surface (client/src/gfx/terrain.ts SEA_LEVEL), and the ground below which it is too deep to wade. */
  waterLevel: -0.28,
  deepGround: -0.75,
  /** You can walk out this far (the island's whole reach, headlands included). */
  reach: ISLAND_RADIUS + COAST_REACH - 1,
  /** Flight stays within the island's airspace. */
  flyReach: ISLAND_RADIUS + COAST_REACH,
  ceiling: 55,
  /** The least height of the feet above the ground in flight. */
  clearance: 0.3,
  /** Radians of turn per pixel of mouse movement (about 0.13 degrees), and per pixel of a finger drag. */
  mouseLook: 0.0022,
  touchLook: 0.004,
  maxPitch: 1.48,
} as const;

/** Eye height at the being's scale, so you see the island as it does. */
export const eyeHeight = (radius: number): number => Math.min(2.4, Math.max(1, radius * 0.8));

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Push a point out of every circle it is inside, to just outside the nearest edge. Moving into a wall this way slides along it. */
export function pushOut(x: number, z: number, body: number, solids: readonly Circle[]): [number, number] {
  let px = x;
  let pz = z;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const c of solids) {
      const dx = px - c.x;
      const dz = pz - c.z;
      const min = c.r + body;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2);
      // Dead centre has no direction to leave by; any will do.
      const nx = d > 1e-6 ? dx / d : 1;
      const nz = d > 1e-6 ? dz / d : 0;
      px = c.x + nx * min;
      pz = c.z + nz * min;
      moved = true;
    }
    if (!moved) break;
  }
  return [px, pz];
}

export class Walker {
  active = false;
  fly = false;
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  /** Radians. 0 looks along -z; turning right lowers it. */
  yaw = 0;
  pitch = 0;
  eye = 1.6;
  grounded = true;
  private lastTap = -Infinity;
  private jumpWas = false;
  private jumpQueued = 0;

  /** Is this spot one you may stand on: on the island, in shallow water at the deepest? */
  walkable(x: number, z: number, w: WalkWorld): boolean {
    return Math.hypot(x, z) <= WALK.reach && w.heightAt(x, z) >= WALK.deepGround;
  }

  /** Start walking at (x, z) looking toward `yaw`. A spot that is deep water or inside something moves to the nearest clear one. */
  enter(x: number, z: number, yaw: number, eye: number, w: WalkWorld) {
    let px = x;
    let pz = z;
    // Too far out or too deep: step back toward the middle until it's shallow.
    for (let i = 0; i < 40 && !this.walkable(px, pz, w); i++) {
      px *= 0.95;
      pz *= 0.95;
    }
    [px, pz] = pushOut(px, pz, WALK.bodyRadius, w.solids);
    this.active = true;
    this.fly = false;
    this.x = px;
    this.z = pz;
    this.y = w.heightAt(px, pz);
    this.vx = this.vy = this.vz = 0;
    this.yaw = yaw;
    this.pitch = 0;
    this.eye = eye;
    this.grounded = true;
    this.lastTap = -Infinity;
    this.jumpWas = false;
    this.jumpQueued = 0;
  }

  exit() {
    this.active = false;
    this.fly = false;
    this.vx = this.vy = this.vz = 0;
  }

  /** Turn by a mouse or finger movement of (dx, dy) pixels, at `sens` radians per pixel. */
  look(dx: number, dy: number, sens: number) {
    this.yaw -= dx * sens;
    this.pitch = clamp(this.pitch - dy * sens, -WALK.maxPitch, WALK.maxPitch);
  }

  /** The way you face on the ground, as a unit vector on x and z. */
  get forward(): [number, number] {
    return [-Math.sin(this.yaw), -Math.cos(this.yaw)];
  }

  setFly(on: boolean) {
    if (this.fly === on || !this.active) return;
    this.fly = on;
    this.grounded = false;
    this.vy = on ? 3 : 0; // a small lift off the ground, or a fall from where it is
  }

  /** Call when Space goes down (not on key repeat). Returns true when a second tap turned flight on. */
  tapSpace(now: number): boolean {
    if (now - this.lastTap <= WALK.doubleTap) {
      this.lastTap = -Infinity;
      if (this.fly) return false; // leave flight with the Fly button, or by landing
      this.setFly(true);
      return true;
    }
    this.lastTap = now;
    return false;
  }

  update(dtIn: number, input: WalkInput, w: WalkWorld) {
    if (!this.active) return;
    const dt = clamp(dtIn, 0, 0.1);
    if (dt === 0) return;
    // Held keys give 1 on a diagonal as well as straight: no faster on the diagonal.
    let fwd = clamp(input.fwd, -1, 1);
    let side = clamp(input.side, -1, 1);
    const len = Math.hypot(fwd, side);
    if (len > 1) {
      fwd /= len;
      side /= len;
    }
    const [fx, fz] = this.forward;
    const wishX = fx * fwd + Math.cos(this.yaw) * side;
    const wishZ = fz * fwd - Math.sin(this.yaw) * side;
    if (this.fly) this.flyStep(dt, input, wishX, wishZ, w);
    else this.walkStep(dt, input, wishX, wishZ, w);
  }

  /** Ease the horizontal velocity toward what's wanted, the same at any frame rate. */
  private steer(dt: number, tx: number, tz: number, k: number) {
    const a = 1 - Math.exp(-k * dt);
    this.vx += (tx - this.vx) * a;
    this.vz += (tz - this.vz) * a;
  }

  private walkStep(dt: number, input: WalkInput, wishX: number, wishZ: number, w: WalkWorld) {
    const ground = w.heightAt(this.x, this.z);
    // Wading is slower the deeper it gets.
    const depth = clamp((WALK.waterLevel - ground) / 0.6, 0, 1);
    const wade = 1 - 0.45 * depth * depth * (3 - 2 * depth);
    const speed = (input.sprint ? WALK.sprint : WALK.speed) * wade;
    this.steer(dt, wishX * speed, wishZ * speed, this.grounded ? WALK.groundK : WALK.airK);

    // Move, sliding along whatever is in the way.
    // In substeps of at most 0.3 m, so a fast step can't jump over a small solid.
    const x0 = this.x;
    const z0 = this.z;
    const steps = Math.max(1, Math.ceil((Math.hypot(this.vx, this.vz) * dt) / 0.3));
    for (let i = 0; i < steps; i++) {
      const [ax, az] = this.tryMove(this.x + (this.vx * dt) / steps, this.z + (this.vz * dt) / steps, w);
      this.x = ax;
      this.z = az;
    }
    this.vx = (this.x - x0) / dt;
    this.vz = (this.z - z0) / dt;

    // A jump pressed just before landing still counts.
    const pressed = input.jump && !this.jumpWas;
    this.jumpWas = input.jump;
    if (pressed) this.jumpQueued = WALK.jumpBuffer;
    else this.jumpQueued = Math.max(0, this.jumpQueued - dt);

    const g = w.heightAt(this.x, this.z);
    if (this.grounded) {
      if (this.y - g > WALK.stepDown) {
        this.grounded = false; // walked off an edge
      } else if (this.jumpQueued > 0) {
        this.jumpQueued = 0;
        this.grounded = false;
        this.vy = WALK.jump;
        this.y += this.vy * dt;
      } else {
        // Settle onto the ground gently, so steps and slopes don't make the view judder.
        this.y += (g - this.y) * (1 - Math.exp(-WALK.followK * dt));
        this.y = Math.max(this.y, g - 0.25);
        return;
      }
    }
    this.vy = Math.max(-WALK.maxFall, this.vy - WALK.gravity * dt);
    this.y += this.vy * dt;
    if (this.y <= g && this.vy <= 0) {
      this.y = g;
      this.vy = 0;
      this.grounded = true;
    }
  }

  /** The place a step to (nx, nz) ends up: pushed round solids, and held back from deep water and the open sea. */
  private tryMove(nx: number, nz: number, w: WalkWorld): [number, number] {
    const body = WALK.bodyRadius;
    const here = this.walkable(this.x, this.z, w);
    // Already somewhere you shouldn't be (the island changed, or you landed out at sea): you may only move inward.
    const ok = (x: number, z: number) => (here ? this.walkable(x, z, w) : Math.hypot(x, z) <= Math.hypot(this.x, this.z));
    const full = pushOut(nx, nz, body, w.solids);
    if (ok(full[0], full[1])) return full;
    // Blocked by the shore: slide along it on whichever axis is still open.
    const alongX = pushOut(nx, this.z, body, w.solids);
    const alongZ = pushOut(this.x, nz, body, w.solids);
    const a = ok(alongX[0], alongX[1]);
    const b = ok(alongZ[0], alongZ[1]);
    if (a && b) {
      const da = Math.hypot(alongX[0] - this.x, alongX[1] - this.z);
      const db = Math.hypot(alongZ[0] - this.x, alongZ[1] - this.z);
      return da >= db ? alongX : alongZ;
    }
    if (a) return alongX;
    if (b) return alongZ;
    return [this.x, this.z];
  }

  private flyStep(dt: number, input: WalkInput, wishX: number, wishZ: number, w: WalkWorld) {
    this.steer(dt, wishX * WALK.flySpeed, wishZ * WALK.flySpeed, WALK.flyK);
    const up = (input.jump ? 1 : 0) - (input.down || input.sprint ? 1 : 0);
    this.vy += (up * WALK.flyClimb - this.vy) * (1 - Math.exp(-WALK.flyK * dt));
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.y += this.vy * dt;
    // Stay in the island's airspace.
    const r = Math.hypot(this.x, this.z);
    if (r > WALK.flyReach) {
      this.x *= WALK.flyReach / r;
      this.z *= WALK.flyReach / r;
    }
    if (this.y > WALK.ceiling) {
      this.y = WALK.ceiling;
      this.vy = Math.min(0, this.vy);
    }
    // Never below the ground (or the sea's surface).
    const floor = Math.max(w.heightAt(this.x, this.z), WALK.waterLevel) + WALK.clearance;
    if (this.y < floor) {
      const landing = this.vy < 0 && w.heightAt(this.x, this.z) >= WALK.waterLevel;
      this.y = floor;
      this.vy = Math.max(0, this.vy);
      if (landing) this.land(w);
    }
  }

  /** Touching the ground while descending ends flight. */
  private land(w: WalkWorld) {
    this.fly = false;
    this.vy = 0;
    this.grounded = false; // walkStep settles onto the ground
    this.y = Math.max(this.y, w.heightAt(this.x, this.z));
  }
}
