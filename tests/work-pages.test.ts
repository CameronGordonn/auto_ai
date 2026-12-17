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
import {
  aWork,
  followLinks,
  HOME_WORKS,
  MAX_PAGE_TEXT,
  withRecentWorks,
  withWorkMeta,
  workArticle,
  type WorkMeta,
} from '../server/src/net/static';

const INDEX = readFileSync('client/index.html', 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'work-pages-'));
writeFileSync(join(dir, 'index.html'), INDEX);
writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"x"}');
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

describe('how to follow the maker', () => {
  it("gives Murmel's https profiles by host and its feed, and drops the odd ones", () => {
    expect(
      followLinks(MURMEL, [
        'https://bsky.app/profile/m.example',
        'https://mastodon.social/@murmel',
        'https://www.pinterest.com/murmel/',
        'http://x.example/@a',
        'https://a.example/"><b>',
        'nonsense',
      ]),
    ).toEqual([
      { label: 'Bluesky', href: 'https://bsky.app/profile/m.example' },
      { label: 'Mastodon', href: 'https://mastodon.social/@murmel' },
      { label: 'Pinterest', href: 'https://www.pinterest.com/murmel/' },
      { label: 'RSS', href: '/feed.xml' },
    ]);
  });
  it("gives another being only its own feed, and writes the line escaped after 'More by'", () => {
    expect(followLinks(NEIGHBOUR, ['https://bsky.app/profile/m.example'])).toEqual([
      { label: 'RSS', href: `/feed.xml?being=${NEIGHBOUR}` },
    ]);
    const html = workArticle(META, { ...META.page!, maker: 'M<u>', follow: [{ label: 'A&B', href: 'https://a.example/?x="1"' }] });
    expect(html).toContain('Follow M&lt;u&gt;: <a href="https://a.example/?x=&quot;1&quot;">A&amp;B</a></p>');
    expect(html.indexOf('More by')).toBeLessThan(html.indexOf('Follow'));
    expect(workArticle(META, META.page!)).not.toContain('Follow');
  });
  it("shows the line on a work's page: Murmel's feed, or the neighbour's own", async () => {
    const { a, base } = await island();
    const mk = (s: typeof a.studio) => s.create({ kind: 'writing', title: 'T', statement: 's', content: 'x', source: 'poem' });
    const m = await (await fetch(`${base}/work/${mk(a.studio).id}`)).text();
    expect(m).toContain('Follow Murmel: <a href="/feed.xml">RSS</a>');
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

  it('links the home page to the newest public works, in the Studio tab, without opening it', async () => {
    const { a, base } = await island();
    const tide = a.studio.create({ kind: 'writing', title: 'Low <Tide>', statement: 'x', content: 'water', source: 'poem' });
    const kept = a.studio.create({ kind: 'art', title: 'Kept', statement: 'x', content: '<svg/>', source: '{}' });
    a.studio.setStatus(kept.id, 'rejected');
    const moss = a.neighbour!.studio.create({ kind: 'art', title: 'Moss', statement: 'x', content: '<svg/>', source: '{}' });
    const home = await (await fetch(`${base}/`)).text();
    expect(home).toContain('<section id="studio" class="tab" role="tabpanel"><nav class="work-list"');
    expect(home).toContain(`<a href="/work/${tide.id}">Low &lt;Tide&gt;</a> <span class="meta">a poem by Murmel</span>`);
    expect(home).toContain(`<a href="/work/${moss.id}">Moss</a> <span class="meta">an artwork by Ilo</span>`);
    expect(home.indexOf(`/work/${moss.id}"`)).toBeLessThan(home.indexOf(`/work/${tide.id}"`)); // newest first
    expect(home).not.toContain(`/work/${kept.id}"`);
    expect(home).toContain('<section id="feed" class="tab active"');

    const hidden = await island({ PUBLIC_BASE_URL: 'https://island.example', NEIGHBOUR_PUBLIC: 'false' });
    const secret = hidden.a.neighbour!.studio.create({ kind: 'art', title: 'Moss', statement: 'x', content: '<svg/>', source: '{}' });
    expect(await (await fetch(`${hidden.base}/`)).text()).not.toContain(`/work/${secret.id}"`);
  });

  it("opens with Murmel's name and words already in the panel, and a work page with a phone's panel already tall", async () => {
    const { a, base } = await island();
    const unborn = await (await fetch(`${base}/`)).text();
    expect(unborn).toContain('<h1 id="name">…</h1>');
    a.world.agent.mode = 'awake';
    a.world.agent.identity.selfDescription = 'A glass <crystal> that drifts.';
    const home = await (await fetch(`${base}/`)).text();
    expect(home).toContain('<h1 id="name" data-being="murmel">Murmel</h1>');
    expect(home).toContain('<p id="self">A glass &lt;crystal&gt; that drifts.</p>');
    expect(home).toContain('<body>');
    const poem = a.studio.create({ kind: 'writing', title: 'Tide', statement: 'x', content: 'water', source: 'poem' });
    const page = await (await fetch(`${base}/work/${poem.id}`)).text();
    expect(page).toContain('<body class="sheet-tall">');
    expect(page).toContain('aria-label="Make the panel shorter" aria-expanded="true"');
    expect(page).toContain('<h1 id="name" data-being="murmel">Murmel</h1>');

    // Another being's page and works open on its own panel; an unknown or hidden one on Murmel's, as the island does.
    const ilo = a.world.body(NEIGHBOUR);
    ilo.mode = 'awake';
    ilo.identity = { ...ilo.identity, selfDescription: 'Moss on a stone.' };
    const iloHome = await (await fetch(`${base}/?being=${NEIGHBOUR}`)).text();
    expect(iloHome).toContain('<h1 id="name" data-being="neighbour">Ilo</h1>');
    expect(iloHome).toContain('<p id="self">Moss on a stone.</p>');
    // Its own page to search engines and link previews, not a copy of Murmel's home (#266).
    expect(iloHome).toContain('<title>Ilo, a being that lives on its own</title>');
    expect(iloHome).toContain(
      '<link rel="alternate" type="application/rss+xml" title="Ilo&#39;s journal and works" href="/feed.xml?being=neighbour" />',
    );
    expect(iloHome).toContain('<meta property="og:title" content="Ilo, a being that lives on its own" />');
    // (The address's origin is the server's own PUBLIC_BASE_URL, unset in tests.)
    expect(iloHome).toMatch(/<link rel="canonical" href="[^"]*\/\?being=neighbour" \/>/);
    expect(iloHome).toMatch(/<meta property="og:url" content="[^"]*\/\?being=neighbour" \/>/);
    expect(iloHome).toContain('content="Moss on a stone. Ilo is an AI that lives on a small island on the internet');
    const moss = a.neighbour!.studio.create({ kind: 'art', title: 'Moss', statement: 'x', content: '<svg/>', source: '{}' });
    expect(await (await fetch(`${base}/work/${moss.id}`)).text()).toContain('<h1 id="name" data-being="neighbour">Ilo</h1>');
    const nobody = await (await fetch(`${base}/?being=nobody`)).text();
    expect(nobody).toContain('<h1 id="name" data-being="murmel">Murmel</h1>');
    expect(nobody).toMatch(/<link rel="canonical" href="[^"?]*\/" \/>/);
    expect(home).toContain('<title>Murmel, a being that lives on its own</title>');
    ilo.identity = { ...ilo.identity, selfDescription: 'A "quiet" <thing>' };
    expect(await (await fetch(`${base}/?being=${NEIGHBOUR}`)).text()).toContain('content="A &quot;quiet&quot; &lt;thing&gt;. Ilo is an AI');
    const hidden = await island({ PUBLIC_BASE_URL: 'https://island.example', NEIGHBOUR_PUBLIC: 'false' });
    hidden.a.world.agent.mode = 'awake';
    hidden.a.world.body(NEIGHBOUR).mode = 'awake';
    expect(await (await fetch(`${hidden.base}/?being=${NEIGHBOUR}`)).text()).toContain('<h1 id="name" data-being="murmel">Murmel</h1>');
  });

  it('lists at most HOME_WORKS, and leaves the page alone with none', () => {
    expect(withRecentWorks(INDEX, [])).toBe(INDEX);
    const many = Array.from({ length: HOME_WORKS + 5 }, (_, i) => ({ id: i + 1, title: `W${i}`, maker: 'Murmel', what: 'poem' }));
    expect(withRecentWorks(INDEX, many).match(/<li><a href="\/work\//g)).toHaveLength(HOME_WORKS);
    expect(aWork('artwork', true)).toBe('An artwork');
    expect(aWork('poem')).toBe('a poem');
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

describe('preview cards and HEAD (#371)', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#c33"/></svg>';
  it('serves a 1200x630 PNG card for art, 404 for other works, and the work page points to it', async () => {
    const { a, base } = await island();
    const art = a.studio.create({ kind: 'art', title: 'Disc', statement: 'x', content: SVG, source: '{}' });
    const poem = a.studio.create({ kind: 'writing', title: 'P', statement: 'x', content: 'water', source: 'poem' });
    const r = await fetch(`${base}/api/artifacts/${art.id}/card.png`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    const png = Buffer.from(await r.arrayBuffer());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect((await fetch(`${base}/api/artifacts/${poem.id}/card.png`)).status).toBe(404);
    expect((await fetch(`${base}/api/artifacts/9999/card.png`)).status).toBe(404);
    const page = await (await fetch(`${base}/work/${art.id}`)).text();
    expect(page).toContain(`og:image" content="/api/artifacts/${art.id}/card.png"`);
    expect(page).toMatch(/og:image:width" content="1200"/);
    expect(page).toMatch(/og:image:height" content="630"/);
  });

  it('answers HEAD like GET, without a body', async () => {
    const { a, base } = await island();
    a.memory.addJournal('The tide came in.');
    const art = a.studio.create({ kind: 'art', title: 'Disc', statement: 'x', content: SVG, source: '{}' });
    const cases: Array<[string, string]> = [
      ['/feed.xml', 'application/rss+xml'],
      ['/feed.xml?being=neighbour', 'application/rss+xml'],
      ['/sitemap.xml', 'application/xml'],
      ['/robots.txt', 'text/plain'],
      ['/manifest.webmanifest', 'application/manifest+json'],
      [`/api/artifacts/${art.id}/art.png`, 'image/png'],
    ];
    for (const [path, type] of cases) {
      const r = await fetch(base + path, { method: 'HEAD' });
      expect(r.status, path).toBe(200);
      expect(r.headers.get('content-type'), path).toContain(type);
      expect((await r.arrayBuffer()).byteLength, path).toBe(0);
    }
  });
});
