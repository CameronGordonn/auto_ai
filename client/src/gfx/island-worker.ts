// Builds parts of the island off the page's main thread (#249): on a phone each is a second or more of work, done
// here while the page builds the places and the rest. Two jobs, each in its own copy of this worker so they run side
// by side: the ground's heights, colours and sea depths; the trees grown in code; and where the grass grows.
import type { Location } from '../../../shared/types';
import { Ground, groundArrays, seaDepthData, SEA_LEVEL } from './ground';
import { buffersOf, growAllTrees, packGeometry } from './trees';
import { placeGrass } from './grass';

export type IslandJob =
  | { job: 'ground'; locations: Location[]; positions: Float32Array; seg: number; step: number }
  | { job: 'trees' }
  | { job: 'grass'; locations: Location[]; count: number };

const post = (m: unknown, transfer: ArrayBuffer[]) => (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<IslandJob>) => {
  const d = e.data;
  if (d.job === 'trees') {
    const packed = growAllTrees().map((variants) => variants.map((t) => ({ wood: packGeometry(t.wood), leaves: packGeometry(t.leaves) })));
    post(packed, buffersOf(packed.flat().flatMap((t) => [t.wood, t.leaves])));
    return;
  }
  const ground = new Ground();
  ground.setLocations(d.locations);
  if (d.job === 'grass') {
    const placed = placeGrass(ground, d.count);
    post(placed, [placed.matrices.buffer, placed.colors.buffer] as ArrayBuffer[]);
    return;
  }
  const out = { ...groundArrays(ground, d.positions, d.seg, d.step), depth: seaDepthData(ground, SEA_LEVEL) };
  post(out, [out.heights.buffer, out.colors.buffer, out.depth.buffer] as ArrayBuffer[]);
};
