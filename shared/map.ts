// The island's map as one definition: how big the island is, and every place on it with where it stands, what joins
// it to the next, and its centerpiece. The server (world.ts) and the island scene (client/src/gfx/layout.ts, terrain)
// both read this, so adding a place is a row below, not edits in four files. Pure data and numbers; no three.js.
// A place drawn from parts needs no new model: it is a 'clearing' with a `landmark` design, like the ones the being founds.
import { footprint } from './spots.js';
import type { Design, DesignMaterial, DesignShape, Location, Vec3 } from './types.js';

/** The island's usable radius from its middle, in metres. The coast adds up to COAST_REACH beyond it on headlands, and the
 * client draws beach and sea out from there. */
export const ISLAND_RADIUS = 62;
/** How far the coast reaches past the round shore, at most. */
export const COAST_REACH = 7;
/** The island's whole reach, headlands and all, for drawing the map. */
export const WORLD_REACH = ISLAND_RADIUS + COAST_REACH - 1;
/** New places sit at least this far from any other place. */
export const MIN_PLACE_GAP = 11;
/** Extra room kept between a founded place's landmark and a map landmark, on top of both footprints. */
const PLACE_MARGIN = 1;

const part = (shape: DesignShape, at: Vec3, size: Vec3, color: string, material: DesignMaterial = 'matte', rot: Vec3 = [0, 0, 0]) => ({
  shape,
  at,
  size,
  rot,
  color,
  material,
});

type Part = Design['parts'][number];
const ring = (n: number, r: number, make: (x: number, z: number, i: number, a: number) => Part | Part[]): Part[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return make(Math.cos(a) * r, Math.sin(a) * r, i, a);
  }).flat();

// The old hamlet, built round a tide pool, with its own models in client/src/gfx/landmarks.ts.
const HAMLET: Location[] = [
  {
    id: 'burrow',
    name: 'The Burrow',
    description: 'A warm hollow under the roots of a huge tree. It is quiet and safe, a good place to sleep.',
    position: [0, 0, 0],
    neighbors: ['steps', 'garden', 'tidepool'],
    kind: 'burrow',
  },
  {
    id: 'tidepool',
    name: 'Tide Pool',
    description: 'A clear, shallow pool full of shells and the light reflecting off the water. The water hums softly at dusk.',
    position: [16, 0, 10],
    neighbors: ['burrow', 'market', 'library', 'cove'],
    kind: 'water',
  },
  {
    id: 'steps',
    name: 'Moss Steps',
    description: 'Old stone stairs, soft with moss, climbing toward the hill. Things get dropped and forgotten here.',
    position: [-14, 0, 8],
    neighbors: ['burrow', 'observatory', 'garden', 'orchard', 'cove'],
    kind: 'steps',
  },
  {
    id: 'observatory',
    name: 'Old Observatory',
    description: 'A cracked dome on the hilltop with a rusted telescope still pointing at one patch of sky.',
    position: [-26, 0, 22],
    neighbors: ['steps', 'tower'],
    kind: 'observatory',
  },
  {
    id: 'garden',
    name: 'Glass Garden',
    description: 'Flowers grow inside broken glass jars. Seeds and berries collect in the corners.',
    position: [-6, 0, -16],
    neighbors: ['burrow', 'steps', 'market', 'gallery', 'orchard'],
    kind: 'garden',
  },
  {
    id: 'market',
    name: 'Lantern Market',
    description: 'Empty stalls under strings of lanterns. Visitors leave offerings here more often than anywhere else.',
    position: [14, 0, -14],
    neighbors: ['garden', 'tidepool', 'gallery', 'tower'],
    kind: 'market',
  },
  {
    id: 'library',
    name: 'Drift Library',
    description: 'Shelves of books that washed up on the tide. Many are half legible.',
    position: [30, 0, 4],
    neighbors: ['tidepool', 'tower', 'hut'],
    kind: 'library',
  },
  {
    id: 'tower',
    name: 'Signal Tower',
    description: 'A thin tower with a blinking light at the top. From here you can see the whole hamlet and the edge of the world.',
    position: [28, 0, -24],
    neighbors: ['market', 'library', 'observatory', 'windmill'],
    kind: 'tower',
  },
  {
    id: 'gallery',
    name: 'The Gallery',
    description: 'A bright, empty room with bare walls waiting for something to be hung on them.',
    position: [2, 0, -30],
    neighbors: ['garden', 'market', 'stones'],
    kind: 'gallery',
  },
];

// The outskirts: quieter places further out, each a spur off the hamlet's paths.
const OUTSKIRTS: Location[] = [
  {
    id: 'orchard',
    name: 'Hollow Orchard',
    description: 'Crooked old fruit trees in a ring, their branches hung with small red fruit nobody picks.',
    position: [-34, 0, -6],
    neighbors: ['garden', 'steps'],
    kind: 'clearing',
    ground: 'meadow',
    landmark: {
      parts: ring(4, 3.4, (x, z, i) => [
        part('cylinder', [x, 1, z], [0.5, 2, 0.5], '#6b4a2f', 'wood'),
        part('sphere', [x, 3, z], [3, 2.6, 3], '#5f8f3f'),
        part('sphere', [x + 0.7, 2.6, z + 0.9], [0.35, 0.35, 0.35], i % 2 ? '#d9533f' : '#e8a43a'),
      ]),
    },
  },
  {
    id: 'cove',
    name: 'Pebble Cove',
    description: 'A sheltered rock pool with a rowboat pulled up beside it, half full of rainwater.',
    position: [-4, 0, 26],
    neighbors: ['steps', 'tidepool', 'shrine'],
    kind: 'clearing',
    ground: 'pond',
    landmark: {
      parts: [
        part('box', [3.2, 0.3, 0.6], [3, 0.5, 1.2], '#8a6240', 'wood', [0, 25, 0]),
        part('cylinder', [3.2, 1.3, 0.6], [0.14, 2, 0.14], '#6b4a2f', 'wood'),
        part('sphere', [-3, 0.25, 3.2], [0.8, 0.5, 0.7], '#9a958a', 'stone'),
        part('sphere', [-2.2, 0.2, 3.9], [0.6, 0.4, 0.5], '#b3ada0', 'stone'),
      ],
    },
  },
  {
    id: 'shrine',
    name: 'Quiet Shrine',
    description: 'A mossy stone gate and a small light, at the far end of the cove path. It is very still.',
    position: [4, 0, 44],
    neighbors: ['cove'],
    kind: 'clearing',
    ground: 'moss',
    landmark: {
      parts: [
        part('box', [0, 0.2, 0], [3.4, 0.4, 3.4], '#8f8f80', 'stone'),
        part('cylinder', [-2.2, 1.7, 0], [0.4, 3.4, 0.4], '#7a7a6c', 'stone'),
        part('cylinder', [2.2, 1.7, 0], [0.4, 3.4, 0.4], '#7a7a6c', 'stone'),
        part('box', [0, 3.5, 0], [5.4, 0.4, 0.6], '#6b4a2f', 'wood'),
        part('sphere', [0, 0.85, 0], [0.5, 0.5, 0.5], '#ffe9a8', 'glow'),
      ],
    },
  },
  {
    id: 'hut',
    name: "Fisher's Hut",
    description: 'A tarred hut on the east sand, with nets drying on a rack. Gulls watch the door.',
    position: [46, 0, 22],
    neighbors: ['library'],
    kind: 'clearing',
    ground: 'sand',
    landmark: {
      parts: [
        part('box', [0, 1.1, 0], [3.4, 2.2, 3], '#6e5a45', 'wood'),
        part('pyramid', [0, 2.9, 0], [4.4, 1.4, 4], '#7a4a3a', 'wood', [0, 45, 0]),
        part('box', [0, 0.9, 1.52], [0.9, 1.8, 0.1], '#3a2a1e', 'wood'),
        part('cylinder', [3.6, 1.2, 0.5], [0.2, 2.4, 0.2], '#6b4a2f', 'wood'),
        part('cylinder', [3.6, 1.2, -2.5], [0.2, 2.4, 0.2], '#6b4a2f', 'wood'),
        part('box', [3.6, 1.6, -1], [0.05, 1.2, 2.8], '#9fb7b0', 'cloth'),
      ],
    },
  },
  {
    id: 'stones',
    name: 'Standing Stones',
    description: 'Seven tall stones in a ring on the cold northern shore, leaning a little toward the middle.',
    position: [-22, 0, -44],
    neighbors: ['gallery'],
    kind: 'clearing',
    ground: 'stone',
    landmark: {
      parts: [
        part('box', [0, 0.15, 0], [1.8, 0.3, 1.8], '#8f8a80', 'stone'),
        ...ring(7, 3.8, (x, z, i, a) =>
          part('box', [x, 1.2 + (i % 3) * 0.3, z], [0.9, 2.4 + (i % 3) * 0.6, 0.7], '#9a958a', 'stone', [0, (-a * 180) / Math.PI, 0]),
        ),
      ],
    },
  },
  {
    id: 'windmill',
    name: 'Windmill Rise',
    description: 'A white windmill on a grassy rise above the north-east shore. Its sails turn slowly in any wind.',
    position: [32, 0, -42],
    neighbors: ['tower'],
    kind: 'clearing',
    ground: 'meadow',
    landmark: {
      parts: [
        part('cylinder', [0, 3.2, 0], [3.2, 6.4, 3.2], '#d9d2c2', 'stone'),
        part('cone', [0, 7.3, 0], [3.8, 1.8, 3.8], '#8a4b3a', 'wood'),
        part('box', [0, 0.9, 1.6], [0.9, 1.8, 0.1], '#4a3626', 'wood'),
        // The sails turn overhead, above head height.
        part('box', [0, 5.8, 2], [0.35, 5, 0.1], '#c9b99a', 'wood', [0, 0, 20]),
        part('box', [0, 5.8, 2], [0.35, 5, 0.1], '#c9b99a', 'wood', [0, 0, 110]),
      ],
    },
  },
];

/** Every place the map gives the island, in a world with no founded places. */
export const LOCATIONS: Location[] = [...HAMLET, ...OUTSKIRTS];

/**
 * The map's places as one world holds them. A place the being has founded always wins: a map place whose id is taken, or
 * that would stand within MIN_PLACE_GAP of a founded place, is left out of that world, so a map that grows never moves,
 * covers or replaces what the being made. Any place left cut off from the burrow by that is joined to the nearest one
 * that is not. Without founded places it returns LOCATIONS as they are.
 */
export function mapPlaces(
  founded: Array<Pick<Location, 'id' | 'position'> & Partial<Pick<Location, 'kind' | 'ground' | 'landmark'>>> = [],
): Location[] {
  const clash = (l: Location) =>
    founded.some(
      (f) =>
        f.id === l.id ||
        Math.hypot(f.position[0] - l.position[0], f.position[2] - l.position[2]) <
          Math.max(MIN_PLACE_GAP, footprint(l) + footprint({ kind: 'clearing', ...f }) + PLACE_MARGIN),
    );
  const kept = LOCATIONS.filter((l) => !clash(l));
  const ids = new Set(kept.map((l) => l.id));
  const out = kept.map((l) => ({ ...l, neighbors: l.neighbors.filter((n) => ids.has(n)) }));
  const byId = new Map(out.map((l) => [l.id, l]));
  const reach = new Set<string>();
  const walk = (id: string) => {
    if (reach.has(id)) return;
    reach.add(id);
    for (const n of byId.get(id)?.neighbors ?? []) walk(n);
  };
  walk('burrow');
  for (const l of out) {
    if (reach.has(l.id)) continue;
    // Cut off: join to the nearest place that can be reached, then everything beyond it is reached too.
    let best: Location | null = null;
    for (const o of out) {
      if (!reach.has(o.id)) continue;
      const d = Math.hypot(o.position[0] - l.position[0], o.position[2] - l.position[2]);
      if (!best || d < Math.hypot(best.position[0] - l.position[0], best.position[2] - l.position[2])) best = o;
    }
    if (!best) continue;
    l.neighbors.push(best.id);
    best.neighbors.push(l.id);
    walk(l.id);
  }
  return out;
}
