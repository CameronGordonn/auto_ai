import { afterAll, describe, expect, it } from 'vitest';
import { Ground, groundArrays, SEA_LEVEL, seaDepthData, type GroundArrays } from '../client/src/gfx/ground';
import { groundOffThread, TERRAIN_GRID } from '../client/src/gfx/terrain';
import { growAllTrees, unpackGeometry, type PackedGeometry } from '../client/src/gfx/trees';
import { grassOffThread, treesOffThread } from '../client/src/gfx/vegetation';
import { placeGrass, type GrassPlacing } from '../client/src/gfx/grass';
import type * as THREE from 'three';
import { LOCATIONS } from '../shared/map';

// #249: on a phone, working out the ground's shape and colour for the whole island held the page for seconds. A
// worker now does it while the page builds the rest; it must give exactly the ground the page would have.
const n = 24; // a small grid, laid out like the terrain's
const positions = new Float32Array((n + 1) * (n + 1) * 3);
for (let j = 0; j <= n; j++)
  for (let i = 0; i <= n; i++) positions.set([-70 + (140 * i) / n, 0, -70 + (140 * j) / n], (j * (n + 1) + i) * 3);
const ground = () => {
  const g = new Ground();
  g.setLocations(LOCATIONS);
  return g;
};

/** Runs a job through the worker's own handler (island-worker.ts), loaded once against a stand-in for its `self`. */
const workerSelf = { postMessage: (m: unknown) => void sent.push(m), onmessage: null as null | ((e: { data: unknown }) => void) };
let sent: unknown[] = [];
async function runJob(data: unknown): Promise<unknown> {
  (globalThis as unknown as { self: unknown }).self = workerSelf;
  await import('../client/src/gfx/island-worker');
  sent = [];
  workerSelf.onmessage!({ data });
  return sent[0];
}
afterAll(() => delete (globalThis as unknown as { self?: unknown }).self);

describe('the ground worked out off the main thread', () => {
  it('has the height of the ground at every vertex, and a colour', () => {
    const g = ground();
    const a = groundArrays(g, positions, n, 140 / n);
    for (let k = 0; k < a.heights.length; k++) expect(a.heights[k]).toBe(Math.fround(g.heightAt(positions[k * 3], positions[k * 3 + 2])));
    expect(a.colors.length).toBe(a.heights.length * 3);
    expect(a.colors.every((c) => c >= 0 && c <= 1.5)).toBe(true);
  });

  it('the worker gives the same heights, colours and sea depths as working them out here', async () => {
    const got = (await runJob({ job: 'ground', locations: LOCATIONS, positions, seg: n, step: 140 / n })) as GroundArrays;
    const here = groundArrays(ground(), positions, n, 140 / n);
    expect([...got.heights]).toEqual([...here.heights]);
    expect([...got.colors]).toEqual([...here.colors]);
    // And the sea's depth map, as the page would make it.
    expect(got.depth).toEqual(seaDepthData(ground(), SEA_LEVEL));
  }, 30_000); // the depth map is the real one, worked out twice

  it('without a worker (an old browser, or here), says so, and the page works the ground out itself', async () => {
    expect(typeof Worker).toBe('undefined');
    expect(await groundOffThread(LOCATIONS, positions)).toBeNull();
    expect(TERRAIN_GRID.seg).toBeGreaterThan(300); // the real grid: about 100k vertices, the reason for the worker
  });
});

describe('the trees grown off the main thread', () => {
  const same = (a: THREE.BufferGeometry, b: THREE.BufferGeometry) => {
    expect(Object.keys(a.attributes).sort()).toEqual(Object.keys(b.attributes).sort());
    for (const k of Object.keys(a.attributes)) {
      expect(a.attributes[k].itemSize).toBe(b.attributes[k].itemSize);
      expect(Array.from(a.attributes[k].array)).toEqual(Array.from(b.attributes[k].array));
    }
    expect(a.index ? Array.from(a.index.array) : null).toEqual(b.index ? Array.from(b.index.array) : null);
  };

  it('are the very trees the page would grow, every style and variant', async () => {
    const packed = (await runJob({ job: 'trees' })) as Array<Array<{ wood: PackedGeometry; leaves: PackedGeometry }>>;
    const here = growAllTrees();
    expect(packed.map((v) => v.length)).toEqual(here.map((v) => v.length));
    here.forEach((variants, style) =>
      variants.forEach((t, v) => {
        same(unpackGeometry(packed[style][v].wood), t.wood);
        same(unpackGeometry(packed[style][v].leaves), t.leaves);
      }),
    );
  }, 30_000);

  it('without a worker, are grown by the page as before', async () => {
    expect(await treesOffThread()).toBeNull();
  });
});

describe('the grass placed off the main thread', () => {
  it('is the grass the page would place: the same blades, where and how tall and what colour', async () => {
    const got = (await runJob({ job: 'grass', locations: LOCATIONS, count: 3000 })) as GrassPlacing;
    const here = placeGrass(ground(), 3000);
    expect(got.count).toBe(here.count);
    expect(got.count).toBeGreaterThan(2000);
    expect(Array.from(got.matrices)).toEqual(Array.from(here.matrices));
    expect(Array.from(got.colors)).toEqual(Array.from(here.colors));
  }, 30_000);

  it('without a worker, is placed by the page as before', async () => {
    expect(await grassOffThread(LOCATIONS, 'low')).toBeNull();
  });
});
