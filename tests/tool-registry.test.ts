import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction, MAX_STRICT_TOOLS, SOCIAL_TOOLS, WORLD_TOOLS } from '../server/src/world/actions';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;

function setup() {
  const db = openDb(':memory:');
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: NOW - 2 * 86400_000, formHistory: [] };
  const studio = new Studio(db);
  const ctx = {
    world,
    memory: new Memory(db),
    studio,
    gateway: new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'Ilo',
    ),
    abilities: new AbilityBook(db, () => {}),
    now: NOW,
  };
  return { world, act: (name: string, input: Record<string, unknown> = {}) => executeAction(ctx, { name, input }) };
}

describe('the tool registry', () => {
  it('has one tool per name, within the strict-tool limit', () => {
    const names = WORLD_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(WORLD_TOOLS.filter((t) => t.strict ?? true).length).toBeLessThanOrEqual(MAX_STRICT_TOOLS);
    expect([...SOCIAL_TOOLS].sort()).toEqual(['post_update', 'reply_to_mention']);
  });

  it('refuses an unknown action, and anything but speech and memory while traveling', () => {
    const { world, act } = setup();
    expect(act('fly_to_the_moon')).toEqual({ ok: false, result: 'unknown action fly_to_the_moon' });
    world.agent.travel = { path: [world.agent.locationId, 'gallery'], leg: 0, legProgress: 0.5 };
    expect(act('look_around').result).toBe('you are still traveling');
    expect(act('fly_to_the_moon').result).toBe('you are still traveling');
    expect(act('remember', { text: 'the road is long' }).ok).toBe(true);
  });

  it('checks the visible text of public tools for links before their handler runs', () => {
    const { act } = setup();
    expect(act('set_goal', { goal: 'visit example dot com' }).result).toBe('no links, web addresses or contact details in the world');
    expect(act('set_goal', { goal: 'plant a garden' }).ok).toBe(true);
  });
});
