// The daily making limit (#327): a being may make 24 works in any 24 hours, of every kind together, then must rest.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MURMEL } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { executeAction, MAX_CREATIONS_PER_DAY } from '../server/src/world/actions';

const apps: App[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const a of apps.splice(0)) a.db.close();
});

function setup() {
  const app = createApp({ ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' });
  apps.push(app);
  const b = app.world.body(MURMEL);
  b.identity = { ...b.identity, name: 'Murmel', bornAt: 1 };
  b.mode = 'awake';
  b.needs.energy = 1;
  const write = (title: string) =>
    executeAction(
      { world: app.world, memory: app.memory, studio: app.studio, gateway: app.gateway, abilities: app.abilities, now: Date.now() },
      {
        name: 'write',
        input: { form: 'poem', title, text: 'Rain on the stones,\nand the stones say nothing.', statement: 'A short poem.' },
      },
    );
  return { app, write };
}

describe('the daily making limit', () => {
  it('is 24 works a day, decided by the keeper', () => {
    expect(MAX_CREATIONS_PER_DAY).toBe(24);
  });

  it('allows the 24th work of the day and refuses the 25th', () => {
    const { app, write } = setup();
    const count = vi.spyOn(app.studio, 'countSince').mockReturnValue(MAX_CREATIONS_PER_DAY - 1);
    expect(write('The twenty-fourth').ok).toBe(true);
    count.mockReturnValue(MAX_CREATIONS_PER_DAY);
    expect(write('One too many')).toEqual({ ok: false, result: 'you have made enough today; rest your hands' });
  });

  it('counts the last 24 hours of its own studio', () => {
    const { app, write } = setup();
    const count = vi.spyOn(app.studio, 'countSince');
    write('A poem');
    const since = count.mock.calls[0][0];
    expect(Date.now() - since).toBeGreaterThanOrEqual(86_400_000);
    expect(Date.now() - since).toBeLessThan(86_400_000 + 5_000);
  });
});
