// Searchable work pages (#288): every work's /work/<id> carries the work itself, its structured data and its own
// canonical address; a sitemap lists them all; robots.txt points to it. Visits from search engines are counted.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { isSearchReferrer } from '../shared/via';
import { createApp, type App } from '../server/src/app';
import { MAX_PAGE_TEXT, withWorkMeta, workArticle, type WorkMeta } from '../server/src/net/static';

const INDEX = readFileSync('client/index.html', 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'work-pages-'));
writeFileSync(join(dir, 'index.html'), INDEX);
const BASE = { ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: dir, DB_PATH: ':memory:' };

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
async function island(env: Record<string, string> = { PUBLIC_BASE_URL: 'https://island.example' }) {
  const a = createApp({ ...BASE, ...env });
  apps.push(a);
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ] as const) {
    const b = a.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
  }
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  return { a, base: `http://127.0.0.1:${(a.server.address() as AddressInfo).port}` };
}

const META: WorkMeta = {
  title: 'Low Tide, by Murmel',
  description: 'Waiting.',
  path: '/work/7',
  image: '/api/artifacts/7/cover.png',
  page: {
    name: 'Low Tide',
    maker: 'Murmel',
    what: 'poem',
    madeAt: Date.UTC(2026, 11, 14, 12),
    statement: 'A poem about <waiting>.',
    text: 'The water keeps its own time.\nAnd so do I.\n\nSecond verse </script><script>alert(1)</script>',
    more: [{ id: 6, title: 'Frost & Jars' }],
  },
};

describe('the work, written into its page', () => {
  it('shows the work as the Studio shows it, with everything escaped', () => {
    const html = workArticle(META, META.page!);
    expect(html).toContain('<h2>Low Tide</h2>');
    expect(html).toContain('A poem by Murmel, made on 14 December 2026.');
    expect(html).toContain('<p>The water keeps its own time.<br>And so do I.</p>');
    expect(html).toContain('A poem about &lt;waiting&gt;.');
    expect(html).toContain('<a href="/work/6">Frost &amp; Jars</a>');
    expect(html).not.toContain('<script>');
    expect(workArticle(META, { ...META.page!, text: 'x'.repeat(MAX_PAGE_TEXT + 500) }).length).toBeLessThan(MAX_PAGE_TEXT + 1000);
  });

  it('opens on the Studio, names its own address, and its structured data cannot close the script', () => {
    const html = withWorkMeta(INDEX, META, { PUBLIC_BASE_URL: 'https://island.example' });
    expect(html).toMatch(/<section id="studio" class="tab active" role="tabpanel"><article class="work-page">/);
    expect(html).toContain('<section id="feed" class="tab" role="tabpanel"');
    expect(html).toContain('aria-selected="true" aria-controls="studio" data-tab="studio" class="active"');
    expect(html).toContain('<link rel="canonical" href="https://island.example/work/7" />');
    const ld = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]!;
    expect(ld).not.toMatch(/<\/script/i);
    expect(JSON.parse(ld)).toMatchObject({
      '@type': 'CreativeWork',
      name: 'Low Tide',
      dateCreated: '2026-12-14',
      url: 'https://island.example/work/7',
    });
    expect(html.match(/<script type="application\/ld\+json">/g)).toHaveLength(1);
  });
});

describe('on the island', () => {
  it("serves each work's page with its words, and keeps a kept-private work out", async () => {
    const { a, base } = await island();
    const poem = a.studio.create({
      kind: 'writing',
      title: 'Jars at First Light',
      statement: 'Three jars',
      content: 'Light on the sill.',
      source: 'poem',
    });
    const kept = a.studio.create({ kind: 'art', title: 'Kept', statement: 'mine', content: '<svg/>', source: '{}' });
    a.studio.setStatus(kept.id, 'rejected');
    const page = await (await fetch(`${base}/work/${poem.id}`)).text();
    expect(page).toContain('<h2>Jars at First Light</h2>');
    expect(page).toContain('<p>Light on the sill.</p>');
    expect((await fetch(`${base}/work/${kept.id}`)).status).toBe(404);
  });

  it("lists every public being's works in the sitemap, but no kept-private or hidden ones", async () => {
    const { a, base } = await island({ PUBLIC_BASE_URL: 'https://island.example' });
    const tide = a.studio.create({ kind: 'art', title: 'Low Tide', statement: 'x', content: '<svg/>', source: '{}' });
    const kept = a.studio.create({ kind: 'art', title: 'Kept', statement: 'x', content: '<svg/>', source: '{}' });
    a.studio.setStatus(kept.id, 'rejected');
    const moss = a.neighbour!.studio.create({ kind: 'art', title: 'Moss', statement: 'x', content: '<svg/>', source: '{}' });
    const res = await fetch(`${base}/sitemap.xml`);
    expect(res.headers.get('content-type')).toMatch(/xml/);
    const xml = await res.text();
    expect(xml).toContain('<loc>https://island.example/</loc>');
    expect(xml).toContain(`<loc>https://island.example/work/${tide.id}</loc>`);
    expect(xml).toContain(`<loc>https://island.example/work/${moss.id}</loc>`);
    expect(xml).not.toContain(`/work/${kept.id}<`);
    expect(xml).toMatch(/<lastmod>\d{4}-\d\d-\d\d<\/lastmod>/);

    const hidden = await island({ PUBLIC_BASE_URL: 'https://island.example', NEIGHBOUR_PUBLIC: 'false' });
    const secret = hidden.a.neighbour!.studio.create({ kind: 'art', title: 'Moss', statement: 'x', content: '<svg/>', source: '{}' });
    expect(await (await fetch(`${hidden.base}/sitemap.xml`)).text()).not.toContain(`/work/${secret.id}<`);
  });

  it('has no sitemap without a public address, and robots.txt keeps the desk and redirects out', async () => {
    const { base } = await island({});
    expect((await fetch(`${base}/sitemap.xml`)).status).toBe(404);
    const plain = await (await fetch(`${base}/robots.txt`)).text();
    expect(plain).not.toContain('Sitemap:');
    const { base: pub } = await island();
    const robots = await (await fetch(`${pub}/robots.txt`)).text();
    expect(robots).toContain('Disallow: /admin\nDisallow: /api/admin/\nDisallow: /go/\nAllow: /');
    expect(robots).toContain('Sitemap: https://island.example/sitemap.xml');
  });
});

describe('arrivals from search', () => {
  it('knows a search engine by its address, and nothing else', () => {
    for (const r of [
      'https://www.google.com/',
      'https://www.google.co.uk/search?q=x',
      'https://duckduckgo.com/',
      'https://www.bing.com/search',
      'https://search.brave.com/',
    ])
      expect(isSearchReferrer(r), r).toBe(true);
    for (const r of [
      '',
      'not a url',
      'https://bsky.app/',
      'https://google.evil.example/',
      'https://notgoogle.com/',
      'https://murmel.example/',
    ])
      expect(isSearchReferrer(r), r).toBe(false);
  });
});

describe('journal pages for search engines', () => {
  it("lists each public being's journal in the sitemap, and the page names its own address as canonical", async () => {
    const { a, base } = await island();
    a.memory.addJournal('The tide came in slowly today.');
    const xml = await (await fetch(`${base}/sitemap.xml`)).text();
    expect(xml).toMatch(/<url><loc>https:\/\/island\.example\/journal<\/loc><lastmod>\d{4}-\d\d-\d\d<\/lastmod><\/url>/);
    expect(xml).toContain('<loc>https://island.example/journal?being=neighbour</loc>');
    const page = await (await fetch(`${base}/journal`)).text();
    expect(page).toContain('<link rel="canonical" href="https://island.example/journal">');
    const ilo = await (await fetch(`${base}/journal?being=neighbour`)).text();
    expect(ilo).toContain('<link rel="canonical" href="https://island.example/journal?being=neighbour">');

    const hidden = await island({ PUBLIC_BASE_URL: 'https://island.example', NEIGHBOUR_PUBLIC: 'false' });
    expect(await (await fetch(`${hidden.base}/sitemap.xml`)).text()).not.toContain('being=neighbour');
  });
});
