import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { Memory } from '../server/src/brain/memory';
import { perception, readyIn } from '../server/src/brain/prompt';
import { openDb } from '../server/src/db';
import { AbilityBook } from '../server/src/abilities/abilities';
import { executeAction, WORLD_TOOLS } from '../server/src/world/actions';
import { PLANT_GROWTH, WILD_FOOD, World } from '../server/src/world/world';
import { Studio } from '../server/src/studio/artifacts';
import { Gateway } from '../server/src/gateway/queue';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';

const H = 3600_000;

function setup() {
  const db = openDb(':memory:');
  const now = 1_800_000_000_000;
  const world = new World(db, now);
  const memory = new Memory(db);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Test', selfDescription: '', form: SEED_FORM, bornAt: now - 2 * 86400_000, formHistory: [] };
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Test',
  );
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown> = {}, t = now) => executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  const see = (t = now) =>
    perception({
      world,
      now: t,
      wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
      newEvents: [],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: [],
    });
  return { world, act, see, now };
}

describe('knowing when food will be ready', () => {
  it("tells it when the garden's wild food next ripens, and when it is ripe now", () => {
    const { world, see, now } = setup();
    const berries = WILD_FOOD.find((w) => w.kind === 'berry')!;
    for (const i of world.itemsAt('garden')) if (i.kind === 'berry') world.items.delete(i.id); // a new island starts with some; eaten
    world.tick(1000, now); // the next starts growing
    expect(see(now)).toMatch(new RegExp(`- wild ${berries.name} at Glass Garden: next in about ${berries.everyHours}h`));
    world.tick(1000, now + berries.everyHours * H + 1000); // it ripens
    expect(see(now + berries.everyHours * H + 2000)).toContain(`- wild ${berries.name} at Glass Garden: ripe now`);
  });

  it('follows each plant it grew: first food while growing, then the next, wherever it is', () => {
    const { world, see, now } = setup();
    const g = PLANT_GROWTH.berry_bush;
    world.plants.set('pl1', { id: 'pl1', kind: 'berry_bush', locationId: 'garden', slot: 0, plantedAt: now - 2 * H, growth: 0.25, lastYieldAt: now - 2 * H });
    world.agent.locationId = 'burrow'; // far from it
    expect(see(now)).toContain(`- your berry bush at Glass Garden (still growing, 25%): first food in about ${g.matureHours - 2 + g.yieldEveryHours}h`);
    world.plants.get('pl1')!.growth = 1;
    world.plants.get('pl1')!.lastYieldAt = now - 1 * H;
    expect(see(now)).toContain(`- your berry bush at Glass Garden: next food in about ${g.yieldEveryHours - 1}h`);
  });

  it('says food is ready when a plant has given some that has not been eaten', () => {
    const { world, now } = setup();
    world.plants.set('pl1', { id: 'pl1', kind: 'flower', locationId: 'library', slot: 0, plantedAt: now - 100 * H, growth: 1, lastYieldAt: now - H });
    world.items.set('n1', { id: 'n1', kind: 'nectar', name: 'drop of nectar', description: '', locationId: 'library', heldByAgent: false, origin: 'plant', createdAt: now - H });
    expect(world.foodOutlook(now).find((f) => f.source === 'plant')!.readyInMs).toBe(0);
  });

  it('lists the soonest first', () => {
    const { world, now } = setup();
    world.plants.set('a', { id: 'a', kind: 'berry_bush', locationId: 'garden', slot: 0, plantedAt: now, growth: 0, lastYieldAt: now });
    world.plants.set('b', { id: 'b', kind: 'flower', locationId: 'library', slot: 0, plantedAt: now - 100 * H, growth: 1, lastYieldAt: now - 7 * H });
    const t = world.foodOutlook(now).map((f) => f.readyInMs);
    expect([...t].sort((x, y) => x - y)).toEqual(t);
  });

  it('says how often each plant gives food in the plant tool, and how full it is after eating', () => {
    const { world, act, now } = setup();
    const plant = WORLD_TOOLS.find((t) => t.name === 'plant')!;
    expect(plant.description).toContain(`fresh berries every ${PLANT_GROWTH.berry_bush.yieldEveryHours}h once grown (grows in ${PLANT_GROWTH.berry_bush.matureHours}h)`);
    world.agent.needs.satiety = 0.2;
    world.items.set('b1', { id: 'b1', kind: 'berry', name: 'blue berries', description: '', locationId: world.agent.locationId, heldByAgent: false, origin: 'world', createdAt: now });
    expect(act('eat', { item_id: 'b1' }).result).toMatch(/you feel fuller \(satiety \d+%\)/);
  });

  it('words times plainly', () => {
    expect(readyIn(0)).toBe('now');
    expect(readyIn(20 * 60_000)).toBe('within the hour');
    expect(readyIn(5.4 * H)).toBe('in about 5h');
  });
});
