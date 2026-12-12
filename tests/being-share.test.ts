// #266 step 5a: every being's works have share pages, and every being's journal has its own page and feed.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';

const dir = mkdtempSync(join(tmpdir(), 'share-'));
writeFileSync(join(dir, 'index.html'), readFileSync('client/index.html', 'utf8'));
const BASE = {
  ADMIN_TOKEN: 'a-long-enough-keeper-token',
  BRAIN_ALL: 'mock',
  STATIC_DIR: dir,
  DB_PATH: ':memory:',
  PUBLIC_BASE_URL: 'https://island.example',
};

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
async function island(env: Record<string, string> = {}) {
  const a = createApp({ ...BASE, ...env });
  apps.push(a);
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ] as const) {
    const b = a.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
    b.mode = 'awake';
  }
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const moss = a.neighbour!.studio.create({
    kind: 'art',
    title: 'Shrine Moss',
    statement: 'Moss on the old stones',
    content: '<svg/>',
    source: 'test',
  });
  const tide = a.studio.create({ kind: 'art', title: 'Low Tide', statement: 'Waiting', content: '<svg/>', source: 'test' });
  a.neighbour!.memory.addJournal('The rowboat is still half full of rainwater.');
  a.memory.addJournal('Three jars on the sill tonight.');
  return { a, base, moss, tide };
}

describe("a work's own route (#266)", () => {
  it('says whose a work is, so its share link can open its maker’s page', async () => {
    const { base, moss, tide } = await island();
    expect(await (await fetch(`${base}/api/artifacts/${moss.id}`)).json()).toMatchObject({
      id: moss.id,
      title: 'Shrine Moss',
      being: NEIGHBOUR,
    });
    const mine = await (await fetch(`${base}/api/artifacts/${tide.id}`)).json();
    expect(mine).toMatchObject({ id: tide.id, being: MURMEL });
    expect(mine).not.toHaveProperty('content');
    expect((await fetch(`${base}/api/artifacts/9999`)).status).toBe(404);
  });

  it("answers as if a hidden being's work doesn't exist", async () => {
    const { base, moss } = await island({ NEIGHBOUR_PUBLIC: 'false' });
    expect((await fetch(`${base}/api/artifacts/${moss.id}`)).status).toBe(404);
  });
});

describe('share pages for every being (#266)', () => {
  it("names Ilo as the maker of its work, and leaves Murmel's words as they were", async () => {
    const { base, moss, tide } = await island();
    const ilo = await (await fetch(`${base}/work/${moss.id}`)).text();
    expect(ilo).toContain('Shrine Moss, by Ilo');
    expect(ilo).toContain('Made on the small island where Ilo lives. Come visit.');
    const murmel = await (await fetch(`${base}/work/${tide.id}`)).text();
    expect(murmel).toContain('Low Tide, by Murmel');
    expect(murmel).toContain('Made on Murmel&#39;s own small island. Come visit.');
  });

  it("gives a hidden being's work no preview of its own", async () => {
    const { base, moss } = await island({ NEIGHBOUR_PUBLIC: 'false' });
    const r = await fetch(`${base}/work/${moss.id}`);
    expect(r.status).toBe(404);
    expect(await r.text()).not.toContain('Shrine Moss');
  });
});

describe("each being's journal page and feed (#266)", () => {
  it("serves Ilo's journal on its own page and feed, linking back to its page on the island", async () => {
    const { base } = await island();
    const feed = await (await fetch(`${base}/feed.xml?being=${NEIGHBOUR}`)).text();
    expect(feed).toContain('Ilo, a being that lives on its own');
    expect(feed).toContain('half full of rainwater');
    expect(feed).not.toContain('Three jars');
    expect(feed).toContain('https://island.example/feed.xml?being=neighbour');
    expect(feed).toContain('https://island.example/?being=neighbour&amp;via=rss');
    const page = await (await fetch(`${base}/journal?being=${NEIGHBOUR}`)).text();
    expect(page).toContain('Ilo&apos;s journal');
    expect(page).toContain('href="/?being=neighbour"');
    expect(page).not.toContain('Three jars');
  });

  it("keeps Murmel's feed as it was, and answers 404 for a hidden being", async () => {
    const { base } = await island();
    const feed = await (await fetch(`${base}/feed.xml`)).text();
    expect(feed).toContain('Three jars');
    expect(feed).not.toContain('rainwater');
    expect(feed).toContain('<atom:link href="https://island.example/feed.xml" rel="self"');
    const hidden = await island({ NEIGHBOUR_PUBLIC: 'false' });
    expect((await fetch(`${hidden.base}/feed.xml?being=${NEIGHBOUR}`)).status).toBe(404);
    expect((await fetch(`${hidden.base}/journal?being=${NEIGHBOUR}`)).status).toBe(404);
  });
});
