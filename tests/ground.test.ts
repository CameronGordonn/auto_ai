import { describe, expect, it } from 'vitest';
import type { Location } from '../shared/types';
import { coastOffset, Ground, landAt } from '../client/src/gfx/terrain';
import { LOCATIONS } from '../server/src/world/map';
import { ISLAND_RADIUS } from '../shared/map';

const around = (n: number) => Array.from({ length: n }, (_, i) => (i / n) * Math.PI * 2);

describe("the island's ground", () => {
  const ground = new Ground();
  ground.setLocations(LOCATIONS);

  it('has hills and hollows, not a flat disc', () => {
    const hs: number[] = [];
    for (let x = -36; x <= 36; x += 3) for (let z = -36; z <= 36; z += 3) hs.push(ground.heightAt(x, z));
    expect(Math.max(...hs) - Math.min(...hs)).toBeGreaterThan(2);
  });

  it('lays every place on level ground at its own height, so its landmark stands on it', () => {
    for (const l of LOCATIONS) {
      const [x, , z] = l.position;
      const level = ground.placeHeight(x, z);
      for (const a of around(24))
        for (const r of [0, 2, 4, 6]) {
          // Paths are worn a touch into the ground; otherwise it is level with the place.
          expect(Math.abs(ground.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r) - level)).toBeLessThan(0.12);
        }
    }
  });

  it('keeps the ground continuous between places that are close together', () => {
    const near: Location[] = [
      { ...LOCATIONS[0], id: 'a', position: [10, 0, 10], neighbors: [] },
      { ...LOCATIONS[0], id: 'b', position: [22, 0, 10], neighbors: [] },
    ];
    const g = new Ground();
    g.setLocations(near);
    for (let x = 8; x < 24; x += 0.1) expect(Math.abs(g.heightAt(x + 0.1, 10) - g.heightAt(x, 10))).toBeLessThan(0.1);
  });

  it('eases its broad shape down to nothing before the beach, round the headlands too', () => {
    for (const a of around(36)) {
      const r = ISLAND_RADIUS + coastOffset(Math.cos(a), Math.sin(a));
      expect(landAt(Math.cos(a) * r, Math.sin(a) * r)).toBeCloseTo(0, 6);
    }
  });
});
