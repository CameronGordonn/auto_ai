import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Brain, lastSundayEvening, type Decider } from '../server/src/brain/loop';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import type { DecideRequest, Decision } from '../server/src/llm/provider';
import { Studio } from '../server/src/studio/artifacts';
import { dayBounds } from '../server/src/world/digest';
import { isViaSource } from '../shared/via';
import { arrivals, arrivalsText, isClickKey, Metrics, withVia } from '../server/src/world/metrics';
import { buildReview, weekInNumbers } from '../server/src/world/review';
import { World } from '../server/src/world/world';

describe('click counting', () => {
  it('accepts only known keys', () => {
    for (const k of [
      'donate',
      'studio_open',
      'say_hello',
      'buy:3',
      'work_open:12',
      'via:bluesky',
      'via:mastodon',
      'via:rss',
      'via:share',
      'via:hn',
      'via:reddit',
      'via:instagram',
      'via:launch',
      'no_3d',
    ])
      expect(isClickKey(k)).toBe(true);
    for (const k of [
      'buy:',
      'buy:x',
      'visits',
      'donate ',
      'buy:1234567',
      '<script>',
      null,
      7,
      'via:',
      'via:twitter',
      'via:share ',
      'via:bluesky|x',
      'via:HN',
      'via:hn ',
      'via:launchpad',
      'say_hello ',
      'say_hello:1',
      'no_3d ',
      'no_3d:1',
    ])
      expect(isClickKey(k)).toBe(false);
  });

  it('tags only links to the island itself with ?via=', () => {
    const o = 'https://murmel.example';
    expect(withVia(o, o, 'bluesky')).toBe('https://murmel.example/?via=bluesky');
    expect(withVia(`${o}/work/7`, o, 'mastodon')).toBe('https://murmel.example/work/7?via=mastodon');
    expect(withVia('https://shop.example/l/abc', o, 'bluesky')).toBe('https://shop.example/l/abc');
    expect(withVia('https://murmel.example.evil.com/', o, 'bluesky')).toBe('https://murmel.example.evil.com/');
    expect(withVia(`${o}/`, '', 'bluesky')).toBe(`${o}/`);
  });

  it('knows the launch and Instagram sources, and nothing else', () => {
    for (const v of ['hn', 'reddit', 'instagram', 'launch', 'bluesky']) expect(isViaSource(v)).toBe(true);
    for (const v of ['twitter', 'HN', '', null, 'hn?x=1']) expect(isViaSource(v)).toBe(false);
    const a = arrivals({ visits: 30, 'via:hn': 12, 'via:reddit': 4, 'via:instagram': 2, 'via:launch': 1, 'via:twitter': 9 });
    expect(a).toEqual({ hn: 12, reddit: 4, instagram: 2, launch: 1 });
    expect(arrivalsText(a)).toBe('Hacker News 12, Reddit 4, Instagram 2, the launch post 1');
  });

  it('sums arrivals by source, in plain words', () => {
    const a = arrivals({ visits: 9, 'via:bluesky': 3, 'via:share': 1, 'via:rss': 0 });
    expect(a).toEqual({ bluesky: 3, share: 1 });
    expect(arrivalsText(a)).toBe('Bluesky 3, links visitors shared 1');
    expect(arrivalsText({})).toBe('');
  });

  it('counts per local day and key', () => {
    const m = new Metrics(openDb(':memory:'));
    const { from } = dayBounds('2027-01-12')!;
    m.bump('visits', from + 1000);
    m.bump('visits', from + 2000);
    m.bump('buy:1', from + 3000);
    m.bump('visits', from + 86400_000 + 5000); // next day
    expect(m.byDay(['2027-01-12'])).toEqual({ '2027-01-12': { visits: 2, 'buy:1': 1 } });
    expect(m.totals(['2027-01-12', '2027-01-13'])).toEqual({ visits: 3, 'buy:1': 1 });
  });
});

describe('the week in numbers', () => {
  it('has the numbers and nothing private', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const ledger = new Ledger(db, { startUsd: 5, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 6 * 86400_000);
    const studio = new Studio(db);
    const metrics = new Metrics(db);
    db.prepare(
      "INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.5, '{}'), (?, 'income', 2.1, 'sale'), (?, 'support', 10, '')",
    ).run(now - 3600_000, now - 7200_000, now - 9000_000);
    const song = studio.create({ kind: 'music', title: 'Lantern Song', statement: 'x', content: '{}', source: '' }, now - 86400_000);
    metrics.bump(`work_open:${song.id}`, now - 1000, 4);
    metrics.bump('work_open:999', now - 1000); // a work that no longer exists
    db.prepare('INSERT INTO events (at, type, actor, text, data) VALUES (?, ?, ?, ?, ?)').run(
      now - 5000,
      'chat',
      'visitor',
      'my secret is 1234',
      JSON.stringify({ visitor: 'Sam Private' }),
    );
    for (const k of [
      'visits',
      'visits',
      'chat',
      'buy:1',
      'buy:1',
      'donate',
      'via:bluesky',
      'via:share',
      'via:hn',
      'say_hello',
      'say_hello',
      'say_hello',
    ])
      metrics.bump(k, now - 1000);
    const r = buildReview(
      {
        db,
        beingName: 'Murmel',
        wallet: ledger.status(now),
        runway: ledger.runway(now),
        shop: [
          {
            listingId: 1,
            kind: 'work',
            title: 'A Tiny Echo',
            priceUsd: 2,
            payWhatYouWant: true,
            daysListed: 5,
            sales: 1,
            revenueUsd: 2.1,
            lastSaleAt: now - 7200_000,
          },
        ],
        metrics,
        requests: [{ id: 1, name: 'sing', description: 'Sing to the tide', why: 'I want a voice', status: 'accepted', note: '', at: now }],
        beliefs: ['Small things matter.'],
        goal: 'make a song',
        journal: [
          { at: now - 1000, text: 'A good week.' },
          { at: now - 30 * 86400_000, text: 'long ago' },
        ],
        version: 'abc123',
      },
      7,
      now,
    );
    expect(r.days).toHaveLength(7);
    expect(r.days.at(-1)).toBe('2027-01-17');
    expect(r.money).toMatchObject({ spentUsd: 0.5, earnedUsd: 2.1, topUpsUsd: 10 });
    expect(r.shop[0].clicks).toBe(2);
    expect(r.donateClicks).toBe(1);
    expect(r.visitors).toMatchObject({ visits: 2, chats: 1, helloClicks: 3, arrivedVia: { bluesky: 1, share: 1, hn: 1 } });
    expect(r.worksMade).toEqual({ music: 1 });
    expect(r.opensByKind).toEqual({ music: { opens: 4, works: 1 } });
    expect(r.compared).toBeNull(); // the wallet is younger than the window: no week before
    // $16.60, of which $16.35 is above the hibernation floor. Earnings beat spending; busiest day $0.50.
    expect(r.money).toMatchObject({ runwayDays: null, runwaySoonestDays: 32, hibernatesAround: null });
    expect(r.mind.journal.map((j) => j.text)).toEqual(['A good week.']);
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/Sam Private|secret is 1234/);

    const text = weekInNumbers(r);
    expect(text).toContain('Made: 1 piece of music.');
    expect(text).toContain('Came through: Bluesky 1, links visitors shared 1, Hacker News 1.');
    expect(text).toContain('clicked to buy 2 times (most: "A Tiny Echo", 2)');
    expect(text).toContain('spent $0.50 thinking, earned $2.10, your keeper added $10.00');
    expect(text).toContain(
      "What you earned covered what you spent. On your busiest day's spending with no earnings, it would last about 32 days.",
    );
    expect(text).toContain("In your island's Studio, visitors looked at your music 4 times (1 work).");
    expect(text).not.toMatch(/opened/); // page views, never "opened": it read that as "nothing is open in the shop"
    // What would cover its thinking: the listing's one real sale left $2.10.
    expect(r.money.breakEven?.sale).toMatchObject({ priceUsd: 2, keptUsd: 2.1, listed: true });
    expect(text).toMatch(
      /At this pace your thinking costs about \$\d+\.\d\d every 30 days\. Covering that takes about \d+ sales? at \$2\.00 or \d+ patrons? at \$3\.00 a month \(if you had a membership\), after the store's fees\./,
    );
    expect(text).not.toContain('Compared with the week before');
  });

  it('counts its own posts by platform and link, next to the visits they brought', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const ledger = new Ledger(db, { startUsd: 5, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 6 * 86400_000);
    new Studio(db);
    const metrics = new Metrics(db);
    const deps = {
      db,
      beingName: 'Murmel',
      wallet: ledger.status(now),
      runway: ledger.runway(now),
      shop: [],
      metrics,
      requests: [],
      beliefs: [],
      goal: '',
      journal: [],
      version: 'v',
    };

    // Before it has any accounts the table doesn't exist yet, and the line still says so.
    const none = buildReview(deps, 7, now);
    expect(none.posts).toEqual({
      total: 0,
      byPlatform: {},
      byLink: { none: 0, world: 0, shop: 0, tip_jar: 0 },
      shopClicks: {},
      shopClicksTotal: 0,
      reactions: {},
    });
    expect(weekInNumbers(none)).toContain('Posts: none went out this week.');

    db.exec(`CREATE TABLE social_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, artifact_id INTEGER, mention_id INTEGER, link TEXT NOT NULL DEFAULT 'none', asks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL, url TEXT, external_id TEXT, note TEXT NOT NULL DEFAULT '')`);
    const post = db.prepare('INSERT INTO social_posts (at, platform, kind, text, link, status) VALUES (?, ?, ?, ?, ?, ?)');
    post.run(now - 1000, 'bluesky', 'post', 'a secret about Sam Private', 'world', 'posted');
    post.run(now - 2000, 'mastodon', 'post', 'x', 'world', 'posted');
    post.run(now - 3000, 'bluesky', 'post', 'x', 'shop', 'posted');
    post.run(now - 4000, 'bluesky', 'post', 'x', 'none', 'deleted'); // went out, later taken down
    post.run(now - 5000, 'bluesky', 'post', 'x', 'none', 'failed'); // never went out
    post.run(now - 6000, 'bluesky', 'post', 'x', 'world', 'posting'); // not sure it went out yet
    post.run(now - 7000, 'mastodon', 'reply', 'x', 'none', 'posted'); // replies aren't posts
    post.run(now - 30 * 86400_000, 'bluesky', 'post', 'x', 'world', 'posted'); // long before this week
    post.run(now - 8000, 'twitter', 'post', 'x', 'world', 'posted'); // not a platform it has
    metrics.bump('via:bluesky', now - 1000, 2);
    metrics.bump('via:hn', now - 1000, 5); // arrived, but not through its posts
    metrics.bump('shop_via:bluesky', now - 1000, 3); // followed its shop link through the island's /go/ (#239)
    metrics.bump('shop_via:direct', now - 1000); // no platform tag: not shown by platform, but in the total (#277)

    const r = buildReview(deps, 7, now);
    expect(r.posts).toEqual({
      total: 4,
      byPlatform: { bluesky: 3, mastodon: 1 },
      byLink: { none: 1, world: 2, shop: 1, tip_jar: 0 },
      shopClicks: { bluesky: 3 },
      shopClicksTotal: 4,
      reactions: {}, // none read yet (an older table without the columns)
    });
    expect(JSON.stringify(r)).not.toMatch(/Sam Private|secret/);
    const text = weekInNumbers(r);
    expect(text).toContain(
      'Posts: you posted 4 times (Bluesky 3, Mastodon 1): 2 linked to your island, 1 to your shop, 1 had no link. Visits that came through your posts: 2.',
    );
    expect(text).toContain('Clicks through your shop and tip-jar links: 4 (1 without a platform tag, so maybe not from a post).');
  });

  it('adds how people reacted to its posts, once the platforms have said (#305)', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const ledger = new Ledger(db, { startUsd: 5, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 6 * 86400_000);
    new Studio(db);
    const deps = {
      db,
      beingName: 'Murmel',
      wallet: ledger.status(now),
      runway: ledger.runway(now),
      shop: [],
      metrics: new Metrics(db),
      requests: [],
      beliefs: [],
      goal: '',
      journal: [],
      version: 'v',
    };
    db.exec(`CREATE TABLE social_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, link TEXT NOT NULL DEFAULT 'none', status TEXT NOT NULL, likes INTEGER, reposts INTEGER, replies INTEGER)`);
    const post = db.prepare(
      'INSERT INTO social_posts (at, platform, kind, text, link, status, likes, reposts, replies) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    post.run(now - 1000, 'bluesky', 'post', 'x', 'world', 'posted', 3, 1, 0);
    post.run(now - 2000, 'bluesky', 'post', 'x', 'world', 'posted', 1, 0, 1);
    post.run(now - 3000, 'mastodon', 'post', 'x', 'none', 'posted', null, null, null); // not read yet
    post.run(now - 4000, 'mastodon', 'reply', 'x', 'none', 'posted', 9, 9, 9); // a reply, not a post
    post.run(now - 30 * 86400_000, 'bluesky', 'post', 'x', 'world', 'posted', 50, 0, 0); // long before this week

    const r = buildReview(deps, 7, now);
    expect(r.posts.reactions).toEqual({ bluesky: { likes: 4, reposts: 1, replies: 1 } });
    expect(weekInNumbers(r)).toContain('Reactions to them: 4 likes, 1 repost, 1 reply.');
  });

  it('tells it about a click through to its shop that came without a platform tag (#277)', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const ledger = new Ledger(db, { startUsd: 5, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 6 * 86400_000);
    new Studio(db);
    const metrics = new Metrics(db);
    const deps = {
      db,
      beingName: 'Murmel',
      wallet: ledger.status(now),
      runway: ledger.runway(now),
      shop: [],
      metrics,
      requests: [],
      beliefs: [],
      goal: '',
      journal: [],
      version: 'v',
    };
    db.exec(`CREATE TABLE social_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, link TEXT NOT NULL DEFAULT 'none', status TEXT NOT NULL)`);
    db.prepare('INSERT INTO social_posts (at, platform, kind, text, link, status) VALUES (?, ?, ?, ?, ?, ?)').run(
      now - 1000,
      'bluesky',
      'post',
      'x',
      'world',
      'posted',
    );
    metrics.bump('go:shop', now - 1000);
    metrics.bump('shop_via:direct', now - 1000);

    const r = buildReview(deps, 7, now);
    expect(r.posts.shopClicks).toEqual({});
    expect(r.posts.shopClicksTotal).toBe(1);
    expect(weekInNumbers(r)).toContain(
      'Clicks through your shop and tip-jar links: 1 (1 without a platform tag, so maybe not from a post).',
    );
  });

  it('compares with the week before, and says when it would hibernate', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const day = 86400_000;
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 12 * day);
    const studio = new Studio(db);
    const metrics = new Metrics(db);
    const add = db.prepare('INSERT INTO ledger (at, kind, amount, detail) VALUES (?, ?, ?, ?)');
    add.run(now - 9 * day, 'compute', -1, '{}'); // the week before
    add.run(now - 8 * day, 'income', 0.5, 'sale');
    add.run(now - 2 * day, 'compute', -2, '{}'); // this week
    metrics.bump('visits', now - 9 * day);
    metrics.bump('buy:1', now - 9 * day);
    for (let i = 0; i < 3; i++) metrics.bump('visits', now - i * day);
    studio.create({ kind: 'art', title: 'Old', statement: 'x', content: '{}', source: '' }, now - 10 * day);
    const a = studio.create({ kind: 'writing', title: 'A', statement: 'x', content: '{}', source: '' }, now - 3 * day);
    const b = studio.create({ kind: 'writing', title: 'B', statement: 'x', content: '{}', source: '' }, now - 1 * day);
    metrics.bump(`work_open:${a.id}`, now - 1000, 2);
    metrics.bump(`work_open:${b.id}`, now - 1000, 5);
    metrics.bump('work_open:1', now - 1000); // the old artwork
    const r = buildReview(
      {
        db,
        beingName: 'Murmel',
        wallet: ledger.status(now),
        runway: ledger.runway(now),
        shop: [],
        metrics,
        requests: [],
        beliefs: [],
        goal: '',
        journal: [],
        version: 'x',
      },
      7,
      now,
    );
    expect(r.compared).toEqual({
      current: { spentUsd: 2, earnedUsd: 0, visits: 3, worksMade: 2, shopClicks: 0, workOpens: 8 },
      previous: { spentUsd: 1, earnedUsd: 0.5, visits: 1, worksMade: 1, shopClicks: 1, workOpens: 0 },
    });
    expect(r.opensByKind).toEqual({ writing: { opens: 7, works: 2 }, art: { opens: 1, works: 1 } });
    // $7.50 left, $7.25 above the floor; $2 spent over 7 days, all on one day.
    expect(r.money).toMatchObject({
      balanceUsd: 7.5,
      runwayDays: 25,
      runwaySoonestDays: 3,
      hibernatesAround: '2027-02-11',
      netBurnPerDayUsd: 0.29,
    });
    const text = weekInNumbers(r);
    expect(text).toContain(
      "it lasts about 25 days before you hibernate, until around 2027-02-11; at your busiest day's pace with no earnings, about 3.",
    );
    expect(text).toContain("In your island's Studio, visitors looked at your writing 7 times (2 works), your art 1 time (1 work).");
    expect(text).toContain(
      'Compared with the week before: visits 3 (was 1), works made 2 (was 1), works looked at on your island 8 (was 0), clicks to buy 0 (was 1), spent $2.00 (was $1.00), earned $0.00 (was $0.50).',
    );
    expect(text).not.toMatch(/opened/);
  });
});

describe('runway', () => {
  const cfg = { startUsd: 10, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 };
  const now = new Date(2027, 0, 17, 19, 0).getTime();
  const day = 86400_000;

  it('nets earnings against spending, ignores top-ups and old spending, and counts down to the floor', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, cfg, now - 10 * day);
    const add = db.prepare('INSERT INTO ledger (at, kind, amount, detail) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 7; i++) add.run(now - i * day - 3600_000, 'compute', -0.5, '{}');
    add.run(now - 2 * day, 'compute', -1, '{}'); // the busiest day: $1.50
    add.run(now - 3 * day, 'income', 0.7, 'sale');
    add.run(now - 3 * day, 'support', 5, 'keeper');
    add.run(now - 9 * day, 'compute', -2, '{}'); // before the window
    // Balance $9.20, $8.95 above the floor. Net burn ($4.50 - $0.70) / 7 days.
    const r = ledger.runway(now);
    expect(r.basisDays).toBe(7);
    expect(r.netBurnPerDay).toBeCloseTo(3.8 / 7, 6);
    expect(r).toMatchObject({ likelyDays: 16, soonestDays: 5 });
  });

  it('has no runway to count without spending, and none left below the floor', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, cfg, now - 3 * day);
    expect(ledger.runway(now)).toMatchObject({ likelyDays: null, soonestDays: null });
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -9.8, '{}')").run(now - day);
    expect(ledger.runway(now)).toMatchObject({ likelyDays: 0, soonestDays: 0 });
  });

  it('judges a young wallet on at least six hours', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, { ...cfg, startUsd: 1 }, now - 2 * 3600_000);
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.1, '{}')").run(now - 3600_000);
    // $0.10 over a quarter day is $0.40 a day; $0.65 above the floor.
    expect(ledger.runway(now)).toMatchObject({ basisDays: 0.25, likelyDays: 1, soonestDays: 1 });
  });
});

describe('weekly look-back', () => {
  class Rec implements Decider {
    reqs: DecideRequest[] = [];
    async decide(req: DecideRequest): Promise<Decision> {
      this.reqs.push(req);
      const reflect = req.tools.some((t) => t.name === 'reflect');
      return {
        thought: '',
        calls: reflect ? [{ name: 'reflect', input: { insights: ['Music drew the most clicks; make more of it.'] } }] : [],
        usage: { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    }
  }

  it('finds the last Sunday evening', () => {
    expect(new Date(lastSundayEvening(new Date(2027, 0, 13, 12).getTime())).toString()).toBe(new Date(2027, 0, 10, 18).toString());
    expect(lastSundayEvening(new Date(2027, 0, 17, 18, 30).getTime())).toBe(new Date(2027, 0, 17, 18).getTime());
    expect(lastSundayEvening(new Date(2027, 0, 17, 17, 59).getTime())).toBe(new Date(2027, 0, 10, 18).getTime());
  });

  it('happens once a week, while awake, and its lessons become beliefs', async () => {
    const db = openDb(':memory:');
    const t0 = new Date(2027, 0, 13, 12).getTime(); // a Wednesday
    const world = new World(db, t0);
    world.agent.mode = 'awake';
    const memory = new Memory(db);
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 5, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, t0);
    const studio = new Studio(db);
    const d = new Rec();
    const brain = new Brain(
      db,
      world,
      memory,
      ledger,
      d,
      studio,
      new Gateway(
        db,
        studio,
        gatewayConfigFromEnv({}),
        {},
        () => {},
        () => 'T',
      ),
      new AbilityBook(db, () => {}),
    );
    brain.weekInNumbers = () => 'Made: 1 piece of music.\nShop: people clicked to buy 4 times.';

    expect(await brain.maybeLookBack(t0)).toBe(false); // its first week starts now
    expect(await brain.maybeLookBack(new Date(2027, 0, 17, 17).getTime())).toBe(false); // not yet Sunday evening
    world.agent.mode = 'sleeping';
    expect(await brain.maybeLookBack(new Date(2027, 0, 17, 19).getTime())).toBe(false); // asleep: waits
    world.agent.mode = 'awake';
    expect(await brain.maybeLookBack(new Date(2027, 0, 17, 21).getTime())).toBe(true);
    expect(JSON.stringify(d.reqs.at(-1))).toContain('clicked to buy 4 times');
    expect(brain.beliefs).toContain('Music drew the most clicks; make more of it.');
    expect(await brain.maybeLookBack(new Date(2027, 0, 17, 23).getTime())).toBe(false); // once
    expect(await brain.maybeLookBack(new Date(2027, 0, 20, 12).getTime())).toBe(false);
    expect(await brain.maybeLookBack(new Date(2027, 0, 24, 18, 5).getTime())).toBe(true); // next week
  });
});
