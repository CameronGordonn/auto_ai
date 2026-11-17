import type { Item, Location } from '../../../shared/types.js';

// The being's home: a small, odd hamlet built around a tide pool.
export const LOCATIONS: Location[] = [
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
    neighbors: ['burrow', 'market', 'library'],
    kind: 'water',
  },
  {
    id: 'steps',
    name: 'Moss Steps',
    description: 'Old stone stairs, soft with moss, climbing toward the hill. Things get dropped and forgotten here.',
    position: [-14, 0, 8],
    neighbors: ['burrow', 'observatory', 'garden'],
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
    neighbors: ['burrow', 'steps', 'market', 'gallery'],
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
    neighbors: ['tidepool', 'tower'],
    kind: 'library',
  },
  {
    id: 'tower',
    name: 'Signal Tower',
    description: 'A thin tower with a blinking light at the top. From here you can see the whole hamlet and the edge of the world.',
    position: [28, 0, -24],
    neighbors: ['market', 'library', 'observatory'],
    kind: 'tower',
  },
  {
    id: 'gallery',
    name: 'The Gallery',
    description: 'A bright, empty room with bare walls waiting for something to be hung on them.',
    position: [2, 0, -30],
    neighbors: ['garden', 'market'],
    kind: 'gallery',
  },
];

export const EDIBLE_KINDS = new Set(['seed', 'berry', 'nectar']);

export function initialItems(now: number): Item[] {
  const mk = (id: string, kind: string, name: string, description: string, locationId: string): Item => ({
    id,
    kind,
    name,
    description,
    locationId,
    heldByAgent: false,
    origin: 'world',
    createdAt: now,
  });
  return [
    mk('i-seeds-1', 'seed', 'handful of seeds', 'Small speckled seeds. Edible.', 'garden'),
    mk('i-berry-1', 'berry', 'blue berries', 'A cluster of sour blue berries. Edible.', 'garden'),
    mk('i-shell-1', 'shell', 'spiral shell', 'A shell with a perfect spiral. It holds a tiny echo.', 'tidepool'),
    mk('i-shell-2', 'shell', 'flat white shell', 'Smooth and cool to the touch.', 'tidepool'),
    mk('i-chart-1', 'chart', 'faded star chart', 'Someone circled one constellation over and over.', 'observatory'),
    mk('i-book-1', 'book', 'swollen book', 'A water-damaged book. One readable line: "everything that lasts was made slowly."', 'library'),
    mk('i-lantern-1', 'lantern', 'small paper lantern', 'It still glows faintly with no flame inside.', 'market'),
    mk('i-key-1', 'key', 'brass key', 'An old key. You do not know what it opens.', 'steps'),
  ];
}
