import type { Item } from '../../../shared/types.js';
export { LOCATIONS, mapPlaces } from '../../../shared/map.js';

// The places themselves live in shared/map.ts, which the island scene reads too; this is what lies on the ground.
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
