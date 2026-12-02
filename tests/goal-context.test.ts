import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { perception, type PerceptionInput } from '../server/src/brain/prompt';
import { openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway, type ShopLine } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;
const DAY = 86400_000;

function setup() {
  const db = openDb(':memory:');
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: NOW - 5 * DAY, formHistory: [] };
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Ilo',
  );
  const memory = new Memory(db);
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown>, now = NOW) =>
    executeAction({ world, memory, studio, gateway, abilities, now }, { name, input });
  const see = (now = NOW, extra: Partial<PerceptionInput> = {}) =>
    perception({
      world,
      now,
      wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
      newEvents: [],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: [],
      ...extra,
    });
  return { db, world, act, see };
}

describe('its goal, with how long ago it was set', () => {
  it('records when set_goal ran and shows the age in plain words', () => {
    const { db, world, act, see } = setup();
    expect(act('set_goal', { goal: 'plant a garden by the tide pools' }).ok).toBe(true);
    expect(world.agent.goalSetAt).toBe(NOW);
    expect(see(NOW)).toContain('Your goal (set just now): plant a garden by the tide pools');
    expect(see(NOW + 3 * DAY)).toContain('Your goal (set 3 days ago): plant a garden by the tide pools');
    // The time is saved with the rest of its state.
    world.save();
    expect(new World(db, NOW).agent.goalSetAt).toBe(NOW);
  });

  it('a new goal restarts the clock; the goal itself is left as it chose it', () => {
    const { world, act, see } = setup();
    act('set_goal', { goal: 'first' });
    act('set_goal', { goal: 'second' }, NOW + 2 * DAY);
    expect(world.agent.goal).toBe('second');
    expect(see(NOW + 2 * DAY + 5 * 3600_000)).toContain('Your goal (set 5 h ago): second');
  });

  it('an old save without the time renders exactly as before', () => {
    const { world, see } = setup();
    world.agent.goal = 'let the queue clear';
    delete world.agent.goalSetAt;
    expect(see()).toContain('\n\nYour goal: let the queue clear\n\n');
    world.agent.goal = '';
    expect(see()).toContain('\n\nYour goal: (none yet)\n\n');
  });
});

describe('the shop and the proposals sit right after the goal', () => {
  it('orders goal, shop, proposals, then the wallet', () => {
    const { see } = setup();
    const shop: ShopLine[] = [
      {
        listingId: 12,
        kind: 'work',
        title: 'Jars at Dusk',
        priceUsd: 3,
        payWhatYouWant: false,
        daysListed: 1,
        sales: 0,
        revenueUsd: 0,
        lastSaleAt: null,
      },
    ];
    const proposals =
      'Your proposals: nothing is waiting for your keeper. 3 of 3 proposal slots free. Settled lately: work #23 "Jars at Dusk" is live in your shop (listing #12).';
    const parts = see(NOW, { shop, proposals }).split('\n\n');
    const goal = parts.findIndex((l) => l.startsWith('Your goal'));
    expect(parts.slice(goal, goal + 4).map((l) => l.split(':')[0])).toEqual(['Your goal', 'Your shop', 'Your proposals', 'Wallet']);
    expect(parts[goal + 2]).toBe(proposals);
    // Each still appears once.
    expect(parts.filter((l) => l.startsWith('Your shop')).length).toBe(1);
    expect(parts.filter((l) => l.startsWith('Your proposals')).length).toBe(1);
  });

  it('without a shop or proposals the goal is followed by the wallet', () => {
    const { see } = setup();
    expect(see()).toMatch(/Your goal: \(none yet\)\n\nWallet: /);
  });
});
