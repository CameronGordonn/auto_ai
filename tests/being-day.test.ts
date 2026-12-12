// #266 step 5b: each being's day, its summary and its replay, are its own.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR, type BeingId } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { executeAction } from '../server/src/world/actions';
import { buildDigest, dayOf } from '../server/src/world/digest';

const BASE = { ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const lantern = [
  { shape: 'cylinder', at: [0, 1, 0], size: [0.3, 2, 0.3], color: '#6b4f3a', material: 'wood' },
  { shape: 'sphere', at: [0, 2.3, 0], size: [0.6, 0.6, 0.6], color: '#ffd27a', material: 'glow' },
];
const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
async function island(env: Record<string, string> = {}, live = true) {
  const a = createApp({ ...BASE, ...env });
  apps.push(a);
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ] as const) {
    const b = a.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
    b.mode = 'awake';
    b.locationId = 'burrow';
  }
  const as = (being: BeingId, name: string, input: Record<string, unknown>) => {
    const n = being === MURMEL ? null : a.others.get(being)!;
    return executeAction(
      {
        world: a.world,
        being,
        memory: n?.memory ?? a.memory,
        studio: n?.studio ?? a.studio,
        gateway: a.gateway,
        abilities: n?.abilities ?? a.abilities,
        now: Date.now(),
      },
      { name, input },
    );
  };
  // Ilo's day: a lamp, a path, a journal line. Murmel's: a journal line.
  if (live) {
    expect(as(NEIGHBOUR, 'build_custom', { name: 'Moss Lamp', description: 'A lamp of moss and glass', parts: lantern }).ok).toBe(true);
    expect(as(NEIGHBOUR, 'lay_path', { to_location_id: 'market' }).ok).toBe(true);
    a.others.get(NEIGHBOUR)!.memory.addJournal('The rowboat is still half full of rainwater.');
    a.memory.addJournal('Three jars on the sill tonight.');
  }
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  return { a, base: `http://127.0.0.1:${(a.server.address() as AddressInfo).port}` };
}

describe("each being's day summary (#266)", () => {
  it("tells of Ilo's day in Ilo's name, and keeps it out of Murmel's", async () => {
    const { a, base } = await island();
    const today = dayOf(Date.now());
    const ilo = buildDigest(a.db, today, 'Ilo', NEIGHBOUR)!;
    expect(ilo.sentences.join(' ')).toContain('It built 2 things around the island.'); // the lamp and the path
    expect(ilo.quote).toBe('The rowboat is still half full of rainwater.');
    expect(ilo.counts).toMatchObject({ built: 2, posts: 0, sales: 0, tips: 0 });
    const murmel = buildDigest(a.db, today, 'Murmel')!;
    expect(murmel.counts.built).toBe(0);
    expect(murmel.quote).toBe('Three jars on the sill tonight.');
    const route = await (await fetch(`${base}/api/digest?being=${NEIGHBOUR}`)).json();
    expect(route).toMatchObject({ day: today, today: true, quote: 'The rowboat is still half full of rainwater.' });
    expect((await (await fetch(`${base}/api/digest`)).json()).quote).toBe('Three jars on the sill tonight.');
  });

  it("is in each being's own feed, linking to its page", async () => {
    const { a, base } = await island();
    // Yesterday's digest is the one the feed carries: move Ilo's day back by one.
    a.db.prepare('UPDATE events SET at = at - 86400000').run();
    a.db.prepare('UPDATE journal SET at = at - 86400000').run();
    const feed = await (await fetch(`${base}/feed.xml?being=${NEIGHBOUR}`)).text();
    expect(feed).toContain('On the island, ');
    expect(feed).toContain('It built 2 things around the island.');
    expect(feed).toContain('/?being=neighbour&amp;via=rss');
    expect(await (await fetch(`${base}/feed.xml`)).text()).not.toContain('It built 2 things');
  });
});

describe("each being's replay (#266)", () => {
  it("replays Ilo's own doings on its own route, and none of them in Murmel's", async () => {
    const { base } = await island();
    const ilo = await (await fetch(`${base}/api/replay?being=${NEIGHBOUR}&hours=24`)).json();
    expect(ilo.name).toBe('Ilo');
    expect(ilo.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['built', 'path']));
    const murmel = await (await fetch(`${base}/api/replay?hours=24`)).json();
    expect(murmel.name).toBe('Murmel');
    expect(murmel.events.filter((e: { type: string }) => e.type === 'built' || e.type === 'path')).toEqual([]);
  });

  it("answers 404 for a hidden being's day", async () => {
    const { base } = await island({ NEIGHBOUR_PUBLIC: 'false' }, false);
    expect((await fetch(`${base}/api/replay?being=${NEIGHBOUR}`)).status).toBe(404);
    expect((await fetch(`${base}/api/digest?being=${NEIGHBOUR}`)).status).toBe(404);
  });
});
