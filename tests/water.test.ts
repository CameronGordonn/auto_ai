import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Ground, seaAlpha, seaGeometry } from '../client/src/gfx/terrain';
import { ISLAND_RADIUS } from '../shared/map';

describe("the island's sea", () => {
  const ground = new Ground();
  ground.setLocations([]);
  const sea = seaGeometry(ground);
  const pos = sea.attributes.position;
  const col = sea.attributes.color;
  /** The colour of the sea vertex nearest a point. */
  const colourAt = (x: number, z: number) => {
    let best = Infinity;
    let k = 0;
    for (let i = 0; i < pos.count; i++) {
      const d = Math.hypot(pos.getX(i) - x, pos.getZ(i) - z);
      if (d < best) [best, k] = [d, i];
    }
    return new THREE.Color(col.getX(k), col.getY(k), col.getZ(k));
  };

  it('lies flat at the sea level and reaches the horizon', () => {
    let far = 0;
    for (let i = 0; i < pos.count; i++) {
      expect(pos.getY(i)).toBeCloseTo(0);
      far = Math.max(far, Math.hypot(pos.getX(i), pos.getZ(i)));
    }
    expect(far).toBeCloseTo(600, 0);
  });

  it('is turquoise over the shallows and deepens to blue out to sea', () => {
    // Just off the old round shore, where the water is shallow over sand, then open water far out.
    const shallow = colourAt(ISLAND_RADIUS + 6, 0).getHSL({ h: 0, s: 0, l: 0 });
    const open = colourAt(400, 0).getHSL({ h: 0, s: 0, l: 0 });
    expect(shallow.l).toBeGreaterThan(open.l);
    expect(shallow.h).toBeLessThan(open.h); // greener near the shore, bluer out at sea
  });

  it('lets the sand show through over the shallows, but is opaque before the square seabed ends', () => {
    expect(seaAlpha(ISLAND_RADIUS + 4)).toBeLessThan(0.9);
    expect(seaAlpha(ISLAND_RADIUS + 27)).toBeCloseTo(1, 5);
    const alpha = sea.attributes.color;
    expect(alpha.itemSize).toBe(4);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      // Wherever there is no seabed under the water (beyond the square, 29 m past the shore each way), nothing may show through.
      if (Math.max(Math.abs(x), Math.abs(z)) >= ISLAND_RADIUS + 29) expect(alpha.getW(i)).toBeCloseTo(1, 5);
    }
  });

  it('packs its detail close to the island, where the colour changes', () => {
    let near = 0;
    for (let i = 0; i < pos.count; i++) if (Math.hypot(pos.getX(i), pos.getZ(i)) < 80) near++;
    expect(near / pos.count).toBeGreaterThan(0.35);
    expect(pos.count).toBeLessThan(10_000); // still cheap to draw
  });
});
