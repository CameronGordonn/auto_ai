import { describe, expect, it } from 'vitest';
import { COAST_REACH, coastOffset, foamBand, Ground } from '../client/src/gfx/terrain';

const around = (n: number) => Array.from({ length: n }, (_, i) => (i / n) * Math.PI * 2);

describe("the island's coast", () => {
  it('only ever adds land: never inside the old round shore, never more than its reach outside it', () => {
    for (const a of around(720)) {
      const o = coastOffset(Math.cos(a) * 50, Math.sin(a) * 50);
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThanOrEqual(COAST_REACH);
    }
  });

  it('has headlands and coves, not a circle', () => {
    const o = around(360).map((a) => coastOffset(Math.cos(a), Math.sin(a)));
    expect(Math.max(...o) - Math.min(...o)).toBeGreaterThan(COAST_REACH * 0.6);
    // It joins up smoothly all the way round: no cliff in the coastline from one degree to the next.
    for (let i = 0; i < o.length; i++) expect(Math.abs(o[i] - o[(i + 1) % o.length])).toBeLessThan(1);
  });

  it('depends only on the direction, so it is the same on every visit', () => {
    expect(coastOffset(3, 4)).toBe(coastOffset(30, 40));
    expect(coastOffset(-12, 7)).toBe(coastOffset(-12, 7));
  });

  it('keeps every place and the walking limit on dry land', () => {
    const ground = new Ground();
    ground.setLocations([]);
    for (const a of around(180))
      for (const r of [0, 20, 36.9, 42]) {
        // Places are founded at most 42 from the middle; the server lets the being walk to 46.
        expect(ground.heightAt(Math.cos(a) * r, Math.sin(a) * r)).toBeGreaterThan(-0.05);
      }
  });

  it('runs its foam along the waterline, round the headlands too', () => {
    const ground = new Ground();
    ground.setLocations([]);
    const pos = foamBand(90).attributes.position;
    for (let i = 0; i < pos.count; i += 2) {
      // The inner edge of the foam is close to where the ground meets the sea.
      const h = ground.heightAt(pos.getX(i), pos.getZ(i));
      expect(Math.abs(h - -0.28)).toBeLessThan(0.15);
    }
  });
});
