// The being's own tools pick_up, drop and set_thinking_mode: their refusals and what they change.
// The thinking mode decides how much of its own money each moment costs.
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { executeAction } from '../server/src/world/actions';

const apps: App[] = [];
const setup = () => {
  const a = createApp({ ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' });
  apps.push(a);
  const b = a.world.body(MURMEL);
  b.identity = { ...b.identity, name: 'Murmel', bornAt: 1 };
  b.mode = 'awake';
  const act = (name: string, input: Record<string, unknown>) =>
    executeAction(
      { world: a.world, memory: a.memory, studio: a.studio, gateway: a.gateway, abilities: a.abilities, now: Date.now() },
      { name, input },
    );
  return { a, world: a.world, act };
};
afterEach(() => {
  for (const a of apps.splice(0)) a.db.close();
});

const item = (id: string, locationId: string | null, heldByAgent = false) => ({
  id,
  kind: 'stone',
  name: 'pebble',
  description: 'a pebble',
  locationId,
  heldByAgent,
  origin: 'world' as const,
  createdAt: 1,
});

describe('drop', () => {
  it('refuses what it is not holding, and what does not exist', () => {
    const { world, act } = setup();
    world.items.set('p1', item('p1', world.agent.locationId));
    expect(act('drop', { item_id: 'p1' })).toMatchObject({ ok: false, result: 'you are not holding that' });
    expect(act('drop', { item_id: 'nope' }).ok).toBe(false);
  });

  it('puts a held item down where it stands', () => {
    const { world, act } = setup();
    world.items.set('p1', item('p1', null, true));
    const r = act('drop', { item_id: 'p1' });
    expect(r).toMatchObject({ ok: true, result: 'you put down the pebble' });
    const it = world.items.get('p1')!;
    expect(it.heldByAgent).toBe(false);
    expect(it.locationId).toBe(world.agent.locationId);
  });
});

describe('pick_up', () => {
  it('refuses an item that is not here, or that is already held', () => {
    const { world, act } = setup();
    world.items.set('far', item('far', 'no-such-place'));
    world.items.set('mine', item('mine', null, true));
    expect(act('pick_up', { item_id: 'far' })).toMatchObject({ ok: false, result: 'that item is not here' });
    expect(act('pick_up', { item_id: 'mine' }).ok).toBe(false);
    expect(act('pick_up', { item_id: 'nope' }).ok).toBe(false);
  });

  it('picks an item up, but not a sixth', () => {
    const { world, act } = setup();
    for (let i = 0; i < 6; i++) world.items.set(`p${i}`, item(`p${i}`, world.agent.locationId));
    for (let i = 0; i < 5; i++) expect(act('pick_up', { item_id: `p${i}` }).ok).toBe(true);
    expect(act('pick_up', { item_id: 'p5' })).toMatchObject({ ok: false, result: 'you cannot carry more than 5 things' });
  });
});

describe('set_thinking_mode', () => {
  it.each(['quick', 'normal', 'deep'])('sets %s', (mode) => {
    const { world, act } = setup();
    expect(act('set_thinking_mode', { mode })).toMatchObject({ ok: true, result: `thinking mode is now ${mode}` });
    expect(world.agent.thinkingMode).toBe(mode);
  });

  it('refuses any other mode and leaves the setting alone', () => {
    const { world, act } = setup();
    act('set_thinking_mode', { mode: 'quick' });
    expect(act('set_thinking_mode', { mode: 'frantic' })).toMatchObject({ ok: false, result: 'mode must be quick, normal or deep' });
    expect(world.agent.thinkingMode).toBe('quick');
  });
});
