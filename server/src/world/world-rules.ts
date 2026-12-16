// The island's rules and limits (split from world.ts, #180), and the small helpers that say whose a thing is.
// world.ts re-exports all of it, so importing from there still works.
import type { Item, Locomotion, PlantKind } from '../../../shared/types.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ISLAND_RADIUS, MIN_PLACE_GAP } from '../../../shared/map.js';
import { keyOf } from '../db.js';

export { ISLAND_RADIUS, MIN_PLACE_GAP };
export const MAX_PLACES = 32;
/** New places sit this far from where they're founded, and at least MIN_PLACE_GAP from any other place. */
export const FOUND_DISTANCE: [number, number] = [14, 20];
export const MAX_PATH_LENGTH = 26;
export const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;
export type Compass = (typeof COMPASS)[number];
/** Compass → angle on the ground plane (north = -z, east = +x). */
export const COMPASS_ANGLE: Record<Compass, number> = {
  north: -Math.PI / 2,
  northeast: -Math.PI / 4,
  east: 0,
  southeast: Math.PI / 4,
  south: Math.PI / 2,
  southwest: (3 * Math.PI) / 4,
  west: Math.PI,
  northwest: (-3 * Math.PI) / 4,
};

/** World units per second for each way of moving. */
export const SPEED: Record<Locomotion, number> = {
  fly: 6,
  swim: 4,
  roll: 4,
  hop: 3,
  float: 2.5,
  crawl: 1.5,
};

export const MAX_STRUCTURES_PER_LOCATION = 4;
export const MAX_PLANTS_PER_LOCATION = 4;
export const MAX_ITEMS_PER_LOCATION = 12;
export const MAX_VISITOR_RECORDS = 2000;
/** Hours for each plant to mature, then hours between yields once mature. */
export const PLANT_GROWTH: Record<
  PlantKind,
  { matureHours: number; yieldEveryHours: number; yields: { kind: string; name: string; description: string } }
> = {
  berry_bush: {
    matureHours: 8,
    yieldEveryHours: 6,
    yields: { kind: 'berry', name: 'fresh berries', description: 'Berries from a bush you planted. Edible.' },
  },
  flower: {
    matureHours: 4,
    yieldEveryHours: 8,
    yields: { kind: 'nectar', name: 'drop of nectar', description: 'Sweet nectar from a flower you planted. Edible.' },
  },
  seed_grass: {
    matureHours: 6,
    yieldEveryHours: 12,
    yields: { kind: 'seed', name: 'grass seeds', description: 'Seeds from grass you planted. Edible, or plant them.' },
  },
};

/** Wild food that gathers again in the garden, one at a time: enough berries to nearly live on, not a feast; planting gives a reserve. */
export const WILD_FOOD: Array<{ kind: string; name: string; description: string; locationId: string; everyHours: number }> = [
  { kind: 'berry', name: 'blue berries', description: 'A cluster of sour blue berries. Edible.', locationId: 'garden', everyHours: 6 },
  {
    kind: 'seed',
    name: 'handful of seeds',
    description: 'Small speckled seeds. Edible, or plant them.',
    locationId: 'garden',
    everyHours: 24,
  },
];

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Who made or planted a thing (#187): Murmel unless it says another being. */
export const ownerOf = (x: { by?: BeingId }): BeingId => x.by ?? MURMEL;
/** The being that founded a place (#266): Murmel for every place founded before there were others. */
export const founderOf = (l: { foundedBy?: BeingId }): BeingId => l.foundedBy ?? MURMEL;

/**
 * Whether a being perceives an item (#187). Every item from before there was a second being, and every one that
 * names no being (the garden's wild food, visitors' offerings), is Murmel's world, as it always was. Another being
 * perceives only its own: what it made, dropped or grew, and the wild food that gathers at its home. So neither ever
 * sees, takes or eats the other's, until #188 decides how they meet.
 */
export const perceives = (being: BeingId, i: Item): boolean => (i.by ?? MURMEL) === being;

/** The `being` field for an event about this being: none for Murmel, so its events read as they always have. */
export const whose = (being: BeingId | undefined): { being?: BeingId } => (being && being !== MURMEL ? { being } : {});

/** The key a being's state is saved under: `agent` for Murmel, as before #186, and `agent:<id>` for any other. */
export const beingKey = (id: BeingId): string => keyOf(id, 'agent');

/** Up a landmark, seeing from its top until `until`. */
export type Vantage = { locationId: string; height: number; until: number };
