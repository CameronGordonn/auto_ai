// What grows (split from world.ts, #180): planted things maturing and giving food, and wild food gathering again.
import type { Plant } from '../../../shared/types.js';
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { MAX_ITEMS_PER_LOCATION, ownerOf, PLANT_GROWTH, whose, WILD_FOOD } from './world-rules.js';
import type { World } from './world.js';

export type FoodSource = { source: 'plant' | 'wild'; name: string; locationId: string; readyInMs: number; growth?: number };

/** The wild food a being finds (#187): Murmel's in the garden as always; another being's the same kinds, at its home. */
export function wildFor(being: BeingId, home: string | undefined) {
  return WILD_FOOD.map((w) =>
    being === MURMEL
      ? { ...w, key: w.kind, idSuffix: w.kind, by: undefined as BeingId | undefined }
      : { ...w, locationId: home ?? w.locationId, key: `${w.kind}:${being}`, idSuffix: `${w.kind}-${being}`, by: being },
  );
}

export function growPlants(world: World, now: number): void {
  let changed = false;
  let itemsChanged = false;
  for (const p of world.plants.values()) {
    const g = PLANT_GROWTH[p.kind];
    if (p.growth < 1) {
      const growth = Math.min(1, (now - p.plantedAt) / (g.matureHours * 3600_000));
      if (Math.floor(growth * 4) !== Math.floor(p.growth * 4)) changed = true; // broadcast in quarter steps
      if (growth >= 1 && p.growth < 1) {
        p.lastYieldAt = now;
        // Grown isn't fed: say when its first food comes, so it doesn't go looking for food that isn't there yet.
        world.emit({
          type: 'grew',
          actor: 'world',
          text: `A ${p.kind.replace('_', ' ')} at ${world.loc(p.locationId).name} has fully grown. Its first ${g.yields.name} come in about ${g.yieldEveryHours} hours.`,
          data: { plantId: p.id },
          ...whose(p.by),
        });
      }
      p.growth = growth;
    } else if (now - p.lastYieldAt >= g.yieldEveryHours * 3600_000) {
      p.lastYieldAt = now;
      if (world.itemsAt(p.locationId, ownerOf(p)).length >= MAX_ITEMS_PER_LOCATION) continue;
      const id = `p-${now.toString(36)}-${p.id.slice(-4)}`;
      world.items.set(id, {
        id,
        ...g.yields,
        locationId: p.locationId,
        heldByAgent: false,
        origin: 'plant',
        createdAt: now,
        ...(p.by ? { by: p.by } : {}),
      });
      itemsChanged = true;
      world.emit({
        type: 'grew',
        actor: 'world',
        text: `Your ${p.kind.replace('_', ' ')} at ${world.loc(p.locationId).name} has new food: ${g.yields.name}.`,
        data: { itemId: id, plantId: p.id },
        ...whose(p.by),
      });
    }
  }
  if (changed) world.worldChanged();
  if (itemsChanged) world.itemsChanged();
}

/**
 * When each source of food will next give some, soonest first: its own plants (anywhere) and the wild food.
 * readyInMs 0 means there is food there now.
 */
/** How long until this plant's next food (0 when some is waiting to be eaten). Its first food comes one yield after it is grown. */
export function plantFoodInMs(world: World, p: Plant, now = Date.now()): number {
  const g = PLANT_GROWTH[p.kind];
  const yieldMs = g.yieldEveryHours * 3600_000;
  const next = p.growth < 1 ? p.plantedAt + g.matureHours * 3600_000 + yieldMs : p.lastYieldAt + yieldMs;
  const waiting = world.itemsAt(p.locationId).some((i) => i.origin === 'plant' && i.kind === g.yields.kind); // already given, not yet eaten
  return waiting ? 0 : Math.max(0, next - now);
}

export function foodOutlook(world: World, lastWildAt: Record<string, number>, now = Date.now(), being: BeingId = MURMEL): FoodSource[] {
  const out: FoodSource[] = [];
  for (const p of world.plants.values()) {
    if (ownerOf(p) !== being) continue; // its own plants (#187)
    out.push({
      source: 'plant',
      name: p.kind.replace('_', ' '),
      locationId: p.locationId,
      readyInMs: plantFoodInMs(world, p, now),
      growth: p.growth,
    });
  }
  for (const w of wildFor(being, world.body(being).home)) {
    const ripe = world.itemsAt(w.locationId, being).some((i) => i.kind === w.kind && i.origin === 'world');
    out.push({
      source: 'wild',
      name: w.name,
      locationId: w.locationId,
      readyInMs: ripe ? 0 : Math.max(0, (lastWildAt[w.key] ?? now) + w.everyHours * 3600_000 - now),
    });
  }
  return out.sort((x, y) => x.readyInMs - y.readyInMs);
}

export function regrowWild(world: World, lastWildAt: Record<string, number>, now: number): void {
  // Each being's own wild food (#187): Murmel's in the garden, another's at its home once it is born.
  for (const [being, a] of world.beings) {
    if (being !== MURMEL && (a.mode === 'unborn' || world.dormant.has(being))) continue;
    for (const w of wildFor(being, a.home)) {
      const here = world.itemsAt(w.locationId, being);
      if (here.some((i) => i.kind === w.kind && i.origin === 'world')) {
        lastWildAt[w.key] = now; // one at a time: the next starts growing once this one is taken
        continue;
      }
      if (now - (lastWildAt[w.key] ??= now) < w.everyHours * 3600_000) continue;
      if (here.length >= MAX_ITEMS_PER_LOCATION) continue;
      lastWildAt[w.key] = now;
      const id = `w-${now.toString(36)}-${w.idSuffix}`;
      world.items.set(id, {
        id,
        kind: w.kind,
        name: w.name,
        description: w.description,
        locationId: w.locationId,
        heldByAgent: false,
        origin: 'world',
        createdAt: now,
        ...(w.by ? { by: w.by } : {}),
      });
      const what = w.kind === 'berry' ? 'Wild berries have ripened' : 'Wild seeds have gathered';
      world.emit({
        type: 'grew',
        actor: 'world',
        text: `${what} in ${world.loc(w.locationId).name}.`,
        data: { itemId: id },
        ...whose(being),
      });
      world.itemsChanged();
    }
  }
}
