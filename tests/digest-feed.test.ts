import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import { buildFeed, buildFeedPage, islandTimeOfDay, titleFrom } from '../server/src/net/feed';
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
    db.prepare(
      "INSERT INTO artifacts (at, kind, title, statement, content, source, status) VALUES (?, 'art', 'A Tiny Echo', '', '', '', 'draft')",
    ).run(from + 9000);
    db.prepare('INSERT INTO journal (at, text) VALUES (?, ?)').run(from + 9500, 'The tide hummed all evening.');
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.125, '{}'), (?, 'support', 9, '')").run(
      from + 10_000,
      from + 11_000,
    );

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
      {
        id: 'b',
        at: 2000,
        title: 'New "one"',
        link: 'https://shop.example/l/x?a=1&b=2',
        text: 'line 1\nline 2 <script>\u0001',
        image: 'https://m.example/api/artifacts/1/art.png',
      },
    ]);
    expect(xmlText.indexOf('New &quot;one&quot;')).toBeLessThan(xmlText.indexOf('Old &lt;b&gt;'));
    expect(xmlText).toContain('<title>Murmel &amp; co</title>');
    expect(xmlText).toContain('https://shop.example/l/x?a=1&amp;b=2');
    expect(xmlText).not.toContain('<script>');
    expect(xmlText).not.toContain('\u0001');
    expect(xmlText).toContain('&lt;img src=&quot;https://m.example/api/artifacts/1/art.png&quot;');
    // Every opening tag that matters closes.
    for (const tag of ['rss', 'channel', 'item', 'title', 'description'])
      expect(xmlText.split(`<${tag}`).length - 1).toBe(xmlText.split(`</${tag}>`).length - 1);
  });

  it('makes short titles from text', () => {
    expect(titleFrom('The tide hummed. Then it stopped.')).toBe('The tide hummed.');
    expect(titleFrom('x'.repeat(100))).toHaveLength(70);
    expect(titleFrom('   ')).toBe('Untitled');
  });
});

describe('journal page', () => {
  const info = {
    title: 'Murmel, a being that lives on its own',
    link: 'https://murmel.example/',
    description: 'What Murmel writes.',
    self: 'https://murmel.example/feed.xml',
    name: 'Murmel',
  };
  const at = (d: string, hour = 12) => new Date(`${d}T${String(hour).padStart(2, '0')}:00:00Z`).getTime();
  const items = [
    {
      id: 'j2',
      at: at('2027-01-12', 19),
      title: 'Journal: Berries.',
      link: 'https://murmel.example/?via=rss',
      text: 'The garden had berries again.\n\nI ate them slowly.',
      kind: 'journal' as const,
    },
    {
      id: 'j1',
      at: at('2027-01-10', 18),
      title: 'Journal: Dusk.',
      link: 'https://murmel.example/?via=rss',
      text: 'Dusk at the Tide Pool.',
      kind: 'journal' as const,
    },
    {
      id: 'w1',
      at: at('2027-01-11', 9),
      title: 'New artwork: Sun Bloom',
      link: 'https://murmel.example/work/3?via=rss',
      text: 'A bloom of warm light.',
      image: 'https://murmel.example/api/artifacts/3/art.png',
      kind: 'work' as const,
    },
    {
      id: 'w2',
      at: at('2027-01-11', 10),
      title: 'New writing: Low Tide',
      link: 'https://shop.example/l/abc',
      text: 'A poem.',
      kind: 'work' as const,
    },
    {
      id: 'p1',
      at: at('2027-01-09', 15),
      title: 'Posted: Hello.',
      link: 'https://bsky.app/profile/x/post/1',
      text: 'Hello, I am Murmel.',
      kind: 'post' as const,
    },
    {
      id: 'd1',
      at: at('2027-01-09', 23),
      title: 'On the island, 2027-01-09',
      link: 'https://murmel.example/?via=rss',
      text: 'A quiet day. From its journal: "Dusk."',
      pageText: 'A quiet day.',
      kind: 'digest' as const,
    },
    {
      id: 'x',
      at: at('2027-01-08', 2),
      title: 'Journal: <script>',
      link: 'https://murmel.example/',
      text: '<script>alert(1)</script> & "quotes"',
      kind: 'journal' as const,
    },
  ];
  const html = buildFeedPage(info, items, 50, 'UTC');

  it('opens with the newest journal entry, then the rest day by day, newest first', () => {
    const opening = html.slice(html.indexOf('class="opening"'), html.indexOf('class="day"'));
    expect(opening).toContain('<p>The garden had berries again.</p><p>I ate them slowly.</p>');
    expect(opening).toContain('Tuesday 12 January, <time datetime="2027-01-12T19:00:00.000Z">at dusk</time>.');
    expect(html.split('The garden had berries again.').length - 1).toBe(1); // not repeated below
    const days = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(days).toEqual(['Monday 11 January', 'Sunday 10 January', 'Saturday 9 January', 'Friday 8 January']);
    expect(html.indexOf('Low Tide')).toBeLessThan(html.indexOf('Sun Bloom'));
  });

  it('tells time the way the island does, and keeps the record of the day last and short', () => {
    expect(islandTimeOfDay(at('2027-01-08', 2), 'UTC')).toBe('deep in the night');
    expect(islandTimeOfDay(at('2027-01-08', 6), 'UTC')).toBe('at dawn');
    expect(islandTimeOfDay(at('2027-01-08', 15), 'UTC')).toBe('in the afternoon');
    expect(html).toContain('Written <time datetime="2027-01-10T18:00:00.000Z">at dusk</time>.');
    const sat = html.slice(html.indexOf('Saturday 9 January'), html.indexOf('Friday 8 January'));
    expect(sat.indexOf('posted on Bluesky')).toBeLessThan(sat.indexOf("The island's record of the day: A quiet day."));
    expect(html).not.toContain('From its journal');
  });

  it('shows drawings as plates and links back into the island without counting an arrival', () => {
    expect(html).toContain('<img src="/api/artifacts/3/art.png" alt="Sun Bloom, a drawing by Murmel"');
    expect(html).toContain('<a href="/work/3">See it on the island</a>');
    expect(html).toContain(
      'Murmel made <i>Low Tide</i>. A poem. <a href="https://shop.example/l/abc" rel="noopener">See it in the shop</a>',
    );
    expect(html).toContain('<a href="https://bsky.app/profile/x/post/1" rel="noopener">Read it on Bluesky</a>');
    expect(html).not.toContain('via=rss');
    expect(html).toContain('<span class="addr">https://murmel.example/feed.xml</span>');
  });

  it('has none of the template tells, no scripts, and escapes everything', () => {
    expect(html).not.toMatch(/→|text-transform|monospace|border-radius: (?!2px)/);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;');
    expect(html).toContain("src: url('/fonts/crimson-regular.ttf')");
  });

  it('says when only once for a run of entries from the same part of the day', () => {
    const run = [0, 1, 2].map((i) => ({
      id: `r${i}`,
      at: at('2027-02-02', 18) + i * 60_000,
      title: 'Journal',
      link: 'https://murmel.example/',
      text: `Entry ${i}.`,
      kind: 'journal' as const,
    }));
    const morning = {
      id: 'm',
      at: at('2027-02-02', 8),
      title: 'Journal',
      link: 'https://murmel.example/',
      text: 'Morning.',
      kind: 'journal' as const,
    };
    const page = buildFeedPage(info, [...run, morning, { ...morning, id: 'newest', at: at('2027-02-03', 9), text: 'Newest.' }], 50, 'UTC');
    expect(page.match(/Written <time[^>]*>at dusk<\/time>/g)).toHaveLength(1);
    expect(page.indexOf('Entry 0.')).toBeLessThan(page.indexOf('Written <time datetime="2027-02-02T18:00'));
    expect(page).toContain('Written <time datetime="2027-02-02T08:00:00.000Z">in the morning</time>.');
  });

  it('points to the island when there is nothing yet', () => {
    expect(buildFeedPage(info, [])).toContain('Murmel hasn\'t written anything yet. <a href="/">Visit the island</a>');
  });

  it("opens on the island's sky and sea as they are now, and follows the island's day and night", () => {
    const noon = buildFeedPage(info, items, 50, 'UTC', at('2027-02-03', 12));
    const dusk = buildFeedPage(info, items, 50, 'UTC', at('2027-02-03', 18));
    const night = buildFeedPage(info, items, 50, 'UTC', at('2027-02-03', 23));
    // The view comes first, before the title.
    expect(noon.indexOf('<svg class="horizon"')).toBeLessThan(noon.indexOf('<h1>'));
    expect(noon).toContain('<html lang="en" data-island="day">');
    expect(noon).toContain('stop-color="#3f7fc4"'); // the island's day sky
    expect(noon).toContain('aria-label="The sea and sky at the island now, at midday."');
    expect(dusk).toContain('stop-color="#f2a173"');
    expect(dusk).toContain('data-island="day"');
    expect(night).toContain('<html lang="en" data-island="night">');
    expect(night).toContain('stop-color="#050913"');
    expect(night).toContain('url(#lantern)'); // a lantern lit on the island after dark
    expect(noon).not.toContain('url(#lantern)');
  });

  it('draws the view with plain shapes only: nothing loaded, nothing to follow', () => {
    const page = buildFeedPage(info, items, 50, 'UTC', at('2027-02-03', 23));
    const svg = page.slice(page.indexOf('<svg'), page.indexOf('</svg>'));
    expect(svg).not.toMatch(/href|<image|<script|<text|<foreignObject|url\((?!#)/);
  });

  it('keeps the same view for the whole of a day, and a new one the next', () => {
    const svgAt = (t: number) => {
      const p = buildFeedPage(info, items, 50, 'UTC', t);
      return p.slice(p.indexOf('<svg'), p.indexOf('</svg>'));
    };
    expect(svgAt(at('2027-02-03', 12))).toBe(svgAt(at('2027-02-03', 13)));
    expect(svgAt(at('2027-02-03', 12))).not.toBe(svgAt(at('2027-02-04', 12)));
  });
});
