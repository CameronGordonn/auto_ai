// Where the grass grows, and its colour: a pure function of the ground, so a worker can work it out (island-worker.ts)
// while the page builds the rest (#249). vegetation.ts lays the result onto its instanced blades.
import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { fbm, rng } from './noise';
import { ISLAND_RADIUS } from './layout';
import type { Ground } from './ground';

/** Blades of grass on each tier: phones and small screens get far fewer. */
export const grassCountFor = (quality: 'high' | 'low') => (quality === 'high' ? 150_000 : 24_000);

/** The first `count` blades' instance matrices (16 floats each) and colours (3 each). */
export interface GrassPlacing {
  matrices: Float32Array;
  colors: Float32Array;
  count: number;
}

export function placeGrass(ground: Ground, grassCount: number): GrassPlacing {
  const matrices = new Float32Array(grassCount * 16);
  const colors = new Float32Array(grassCount * 3);
  const m4 = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const p = new Vector3();
  const up = new Vector3(0, 1, 0);
  const c = new Color();
  // Grass grows in clumps, thinner on dry ground.
  const r = rng(42);
  let n = 0;
  for (let tries = 0; n < grassCount && tries < grassCount * 4; tries++) {
    const x = (r() * 2 - 1) * ISLAND_RADIUS;
    const z = (r() * 2 - 1) * ISLAND_RADIUS;
    if (!ground.clearAt(x, z, 0.9, 6.8)) continue;
    const dens = fbm(x * 0.06, z * 0.06, 3);
    if (r() > dens * 1.5) continue;
    const h = ground.heightAt(x, z);
    if (h < 0) continue;
    const tall = 0.22 + r() * 0.26 + dens * 0.22;
    q.setFromAxisAngle(up, r() * Math.PI * 2);
    s.set(1 + r() * 0.5, tall, 1);
    p.set(x, h, z);
    m4.compose(p, q, s).toArray(matrices, n * 16);
    // The colour of the ground it grows from, a little brighter, so the turf and the blades read as one.
    ground.colorAt(x, z, h, c).multiplyScalar(1.02 + r() * 0.22);
    c.toArray(colors, n * 3);
    n++;
  }
  return { matrices, colors, count: n };
}
