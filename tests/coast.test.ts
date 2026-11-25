import { describe, expect, it } from 'vitest';
import { COAST_REACH, coastOffset, Ground, SEA_LEVEL } from '../client/src/gfx/terrain';
import { DEPTH_MAX, DEPTH_SPAN, seaDepthData } from '../client/src/gfx/water';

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

  it('maps the depth of the water finely enough for foam to follow the waterline, round the headlands too', () => {
    const ground = new Ground();
    ground.setLocations([]);
    const size = 256;
    const depth = seaDepthData(ground, SEA_LEVEL, size);
    const at = (x: number, z: number) => {
      const i = Math.floor((x / DEPTH_SPAN + 0.5) * size);
      const j = Math.floor((z / DEPTH_SPAN + 0.5) * size);
      return (depth[(j * size + i) * 4] / 255) * DEPTH_MAX;
    };
    expect(at(0, 0)).toBe(0); // dry land
    expect(at(74, 74)).toBeCloseTo(DEPTH_MAX, 1); // open sea at the seabed's corner
    for (const a of around(90)) {
      // Walk out from the middle: the first wet texel sits just past where the ground meets the sea, so the
      // shallowest water (where the foam is) runs along the real coast, not a circle.
      let r = 30;
      while (at(Math.cos(a) * r, Math.sin(a) * r) === 0 && r < 74) r += 0.25;
      expect(Math.abs(ground.heightAt(Math.cos(a) * r, Math.sin(a) * r) - SEA_LEVEL)).toBeLessThan(0.15);
    }
  });
});
