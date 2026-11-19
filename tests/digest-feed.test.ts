import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import { buildFeed, buildFeedPage, titleFrom } from '../server/src/net/feed';
import { buildDigest, dayBounds, dayOf } from '../server/src/world/digest';

describe('daily digest', () => {
  it('knows real local days and rejects bad ones', () => {
    const b = dayBounds('2026-11-17')!;
    expect(new Date(b.from).getHours()).toBe(0);
    expect(dayOf(b.from)).toBe('2026-11-17');
    expect(dayOf(b.to - 1)).toBe('2026-11-17');
    expect(dayOf(b.to)).toBe('2026-11-18');
    expect(dayBounds('2026-02-30')).toBeNull();
    expect(dayBounds('yesterday')).toBeNull();
  });

  it('summarises a day from its records and counts visitors without naming them', () => {
    const db = openDb(':memory:');
    const { from, to } = dayBounds('2026-11-17')!;
    const ev = db.prepare('INSERT INTO events (at, type, actor, text, data) VALUES (?, ?, ?, ?, ?)');
    ev.run(from + 1000, 'arrived', 'agent', 'Arrived at Tide Pool.', null);
    ev.run(from + 2000, 'arrived', 'agent', 'Arrived at The Gallery.', null);
    ev.run(from + 3000, 'arrived', 'agent', 'Arrived at Tide Pool.', null);
    ev.run(from + 4000, 'chat', 'visitor', 'hi', JSON.stringify({ visitor: 'Sam' }));
    ev.run(from + 5000, 'chat', 'visitor', 'hello again', JSON.stringify({ visitor: 'sam' }));
    ev.run(from + 6000, 'chat', 'visitor', 'hey', JSON.stringify({ visitor: 'Kim' }));
    ev.run(from + 7000, 'built', 'agent', 'Murmel builds a signpost at Tide Pool: "Low Tide".', null);
    ev.run(from + 8000, 'social', 'visitor', '@x replied to Murmel on Bluesky.', JSON.stringify({ author: 'x' }));
    ev.run(from + 8500, 'social', 'visitor', '@x replied to Murmel on Bluesky.', JSON.stringify({ author: 'x' }));
    ev.run(to + 1000, 'arrived', 'agent', 'Arrived at Tomorrow Place.', null); // next day: ignored
    db.exec(`CREATE TABLE IF NOT EXISTS artifacts (id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, title TEXT, statement TEXT, content TEXT, source TEXT, status TEXT, exhibit_slot INTEGER);
      CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY, at INTEGER, text TEXT);
      CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, at INTEGER, kind TEXT, amount REAL, detail TEXT);`);
    db.prepare("INSERT INTO artifacts (at, kind, title, statement, content, source, status) VALUES (?, 'art', 'A Tiny Echo', '', '', '', 'draft')").run(from + 9000);
    db.prepare('INSERT INTO journal (at, text) VALUES (?, ?)').run(from + 9500, 'The tide hummed all evening.');
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.125, '{}'), (?, 'support', 9, '')").run(from + 10_000, from + 11_000);

    const d = buildDigest(db, '2026-11-17', 'Murmel')!;
    expect(d.sentences).toEqual([
      'Murmel went to Tide Pool and The Gallery.',
      'It made 1 new work: "A Tiny Echo".',
      'Murmel builds a signpost at Tide Pool: "Low Tide".',
      '2 visitors talked with it.',
      '1 person wrote to it there.',
      'Thinking cost $0.13.',
    ]);
    expect(d.quote).toBe('The tide hummed all evening.');
    expect(d.counts).toMatchObject({ places: 2, works: 1, built: 1, visitors: 2, mentions: 2, writers: 1, spentUsd: 0.125 });
    expect(JSON.stringify(d)).not.toMatch(/Sam|Kim/);
  });

  it('calls an empty day quiet', () => {
    const db = openDb(':memory:');
    expect(buildDigest(db, '2026-11-10', 'Murmel')!.sentences).toEqual(['A quiet day on the island.']);
  });
});

describe('RSS feed', () => {
  it('is well-formed, newest first, escaped, and absolute', () => {
    const xmlText = buildFeed({ title: 'Murmel & co', link: 'https://m.example/', description: 'd', self: 'https://m.example/feed.xml' }, [
      { id: 'a', at: 1000, title: 'Old <b>', link: 'https://m.example/', text: 'first' },
      { id: 'b', at: 2000, title: 'New "one"', link: 'https://shop.example/l/x?a=1&b=2', text: 'line 1\nline 2 <script>\u0001', image: 'https://m.example/api/artifacts/1/art.png' },
    ]);
    expect(xmlText.indexOf('New &quot;one&quot;')).toBeLessThan(xmlText.indexOf('Old &lt;b&gt;'));
    expect(xmlText).toContain('<title>Murmel &amp; co</title>');
    expect(xmlText).toContain('https://shop.example/l/x?a=1&amp;b=2');
    expect(xmlText).not.toContain('<script>');
    expect(xmlText).not.toContain('\u0001');
    expect(xmlText).toContain('&lt;img src=&quot;https://m.example/api/artifacts/1/art.png&quot;');
    // Every opening tag that matters closes.
    for (const tag of ['rss', 'channel', 'item', 'title', 'description']) expect(xmlText.split(`<${tag}`).length - 1).toBe(xmlText.split(`</${tag}>`).length - 1);
  });

  it('makes short titles from text', () => {
    expect(titleFrom('The tide hummed. Then it stopped.')).toBe('The tide hummed.');
    expect(titleFrom('x'.repeat(100))).toHaveLength(70);
    expect(titleFrom('   ')).toBe('Untitled');
  });
});

describe('journal page', () => {
  const info = { title: 'Murmel · a being that lives on its own', link: 'https://murmel.example/', description: 'What Murmel writes.', self: 'https://murmel.example/feed.xml' };
  const at = (d: string) => new Date(`${d}T12:00:00Z`).getTime();
  const items = [
    { id: 'j1', at: at('2027-01-10'), title: 'Journal: Dusk.', link: 'https://murmel.example/?via=rss', text: 'Dusk at the Tide Pool.\n\nI posted a first hello.', kind: 'journal' as const },
    { id: 'w1', at: at('2027-01-11'), title: 'New artwork: Sun Bloom', link: 'https://murmel.example/work/3?via=rss', text: 'A bloom of warm light.', image: 'https://murmel.example/api/artifacts/3/art.png', kind: 'work' as const },
    { id: 'w2', at: at('2027-01-11') + 60_000, title: 'New writing: Low Tide', link: 'https://shop.example/l/abc', text: 'A poem.', kind: 'work' as const },
    { id: 'p1', at: at('2027-01-09'), title: 'Posted: Hello.', link: 'https://bsky.app/profile/x/post/1', text: 'Hello, I am Murmel.', kind: 'post' as const },
    { id: 'd1', at: at('2027-01-09') + 3600_000, title: 'On the island, 2027-01-09', link: 'https://murmel.example/?via=rss', text: 'A quiet day on the island.', kind: 'digest' as const },
    { id: 'x', at: at('2027-01-08'), title: 'Journal: <script>', link: 'https://murmel.example/', text: '<script>alert(1)</script> & "quotes"', kind: 'journal' as const },
  ];
  const html = buildFeedPage(info, items, 50, 'UTC');

  it('groups entries by day, newest first, with readable dates', () => {
    const days = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(days).toEqual(['Monday, January 11, 2027', 'Sunday, January 10, 2027', 'Saturday, January 9, 2027', 'Friday, January 8, 2027']);
    expect(html.indexOf('Low Tide')).toBeLessThan(html.indexOf('Sun Bloom'));
    expect(html).toContain('<p>Dusk at the Tide Pool.</p><p>I posted a first hello.</p>');
    expect(html).toContain('<h3>How the day went</h3>');
  });

  it('links back into the island without counting it as an arrival, and keeps outside links whole', () => {
    expect(html).toContain('href="/work/3"');
    expect(html).toContain('src="/api/artifacts/3/art.png"');
    expect(html).not.toContain('via=rss');
    expect(html).toContain('<a class="more" href="https://shop.example/l/abc" rel="noopener">See it in the shop →</a>');
    expect(html).toContain('See it on the island →');
    expect(html).toContain('See the post →');
    expect(html).toContain('<code>https://murmel.example/feed.xml</code>');
  });

  it('escapes everything and has no scripts', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;');
  });

  it('says so when there is nothing yet', () => {
    expect(buildFeedPage(info, [])).toContain('Nothing written yet');
  });
});
