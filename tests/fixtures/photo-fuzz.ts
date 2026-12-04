// Run in a child process by tests/rasterise.test.ts: renders seeded-random camera views through photographSvg and svgToPng.
// A native resvg panic aborts this process (non-zero exit) instead of the test runner.
import { openDb } from '../../server/src/db';
import { World } from '../../server/src/world/world';
import { svgToPng } from '../../server/src/studio/export';
import { photographSvg } from '../../server/src/studio/photo';
import { AIMS, frameShot } from '../../server/src/world/photograph';

const [count = 60, seed = 1, every = 6] = process.argv.slice(2).map(Number);
let s = seed >>> 0 || 1;
const rand = () => {
  s = (s * 1664525 + 1013904223) >>> 0;
  return s / 2 ** 32;
};
const now = new Date(2026, 10, 19, 10).getTime();
const world = new World(openDb(':memory:'), now);
const ids = [...world.locations.keys()];
const framed = new Map<string, ReturnType<typeof frameShot>>();
let rendered = 0;
for (let i = 0; i < count; i++) {
  const id = ids[Math.floor(rand() * ids.length)];
  const aim = AIMS[Math.floor(rand() * AIMS.length)];
  const framing = rand() < 0.5 ? 'wide' : 'close';
  const hour = Math.floor(rand() * 24);
  const key = `${id}/${aim}/${framing}/${hour}`;
  let f = framed.get(key);
  if (!f) {
    world.agent.locationId = id;
    world.agent.position = [...world.loc(id).position];
    f = frameShot(world, aim, framing, now + hour * 3600_000);
    framed.set(key, f);
  }
  const R = 90;
  const scene = {
    ...f.scene,
    eye: [(rand() * 2 - 1) * R, 1 + rand() * 12, (rand() * 2 - 1) * R] as [number, number, number],
    facing: rand() * Math.PI * 2,
    fov: 25 + rand() * 70,
    seed: Math.floor(rand() * 1e6),
  };
  const { svg } = photographSvg(scene);
  if (/NaN|Infinity/.test(svg)) throw new Error(`non-finite number in the picture for view ${i}`);
  // Rasterising loads the system fonts each time (~100+ ms), so only some of the views go all the way to a PNG.
  if (i % every === 0 && svgToPng(svg, 100).length > 100) rendered++;
}
console.log(`rendered ${rendered}`);
