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
import { arrivals, arrivalsText, isClickKey, Metrics, withVia } from '../server/src/world/metrics';
import { buildReview, weekInNumbers } from '../server/src/world/review';
import { World } from '../server/src/world/world';

describe('click counting', () => {
  it('accepts only known keys', () => {
    for (const k of ['donate', 'studio_open', 'say_hello', 'buy:3', 'work_open:12', 'via:bluesky', 'via:mastodon', 'via:rss', 'via:share']) expect(isClickKey(k)).toBe(true);
    for (const k of ['buy:', 'buy:x', 'visits', 'donate ', 'buy:1234567', '<script>', null, 7, 'via:', 'via:twitter', 'via:share ', 'via:bluesky|x', 'say_hello ', 'say_hello:1']) expect(isClickKey(k)).toBe(false);
  });

  it('tags only links to the island itself with ?via=', () => {
    const o = 'https://murmel.example';
    expect(withVia(o, o, 'bluesky')).toBe('https://murmel.example/?via=bluesky');
    expect(withVia(`${o}/work/7`, o, 'mastodon')).toBe('https://murmel.example/work/7?via=mastodon');
    expect(withVia('https://shop.example/l/abc', o, 'bluesky')).toBe('https://shop.example/l/abc');
    expect(withVia('https://murmel.example.evil.com/', o, 'bluesky')).toBe('https://murmel.example.evil.com/');
    expect(withVia(`${o}/`, '', 'bluesky')).toBe(`${o}/`);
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
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.5, '{}'), (?, 'income', 2.1, 'sale'), (?, 'support', 10, '')").run(now - 3600_000, now - 7200_000, now - 9000_000);
    studio.create({ kind: 'music', title: 'Lantern Song', statement: 'x', content: '{}', source: '' }, now - 86400_000);
    db.prepare('INSERT INTO events (at, type, actor, text, data) VALUES (?, ?, ?, ?, ?)').run(now - 5000, 'chat', 'visitor', 'my secret is 1234', JSON.stringify({ visitor: 'Sam Private' }));
    for (const k of ['visits', 'visits', 'chat', 'buy:1', 'buy:1', 'donate', 'via:bluesky', 'via:share', 'say_hello', 'say_hello', 'say_hello']) metrics.bump(k, now - 1000);
    const r = buildReview(
      {
        db,
        beingName: 'Murmel',
        wallet: ledger.status(now),
        shop: [{ listingId: 1, kind: 'work', title: 'A Tiny Echo', priceUsd: 2, payWhatYouWant: true, daysListed: 5, sales: 1, revenueUsd: 2.1, lastSaleAt: now - 7200_000 }],
        metrics,
        requests: [{ id: 1, name: 'sing', description: 'Sing to the tide', why: 'I want a voice', status: 'accepted', note: '', at: now }],
        beliefs: ['Small things matter.'],
        goal: 'make a song',
        journal: [{ at: now - 1000, text: 'A good week.' }, { at: now - 30 * 86400_000, text: 'long ago' }],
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
    expect(r.visitors).toMatchObject({ visits: 2, chats: 1, helloClicks: 3, arrivedVia: { bluesky: 1, share: 1 } });
    expect(r.worksMade).toEqual({ music: 1 });
    expect(r.mind.journal.map((j) => j.text)).toEqual(['A good week.']);
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/Sam Private|secret is 1234/);

    const text = weekInNumbers(r);
    expect(text).toContain('Made: 1 piece of music.');
    expect(text).toContain('Came through: Bluesky 1, links visitors shared 1.');
    expect(text).toContain('clicked to buy 2 times (most: "A Tiny Echo", 2)');
    expect(text).toContain('spent $0.50 thinking, earned $2.10, your keeper added $10.00');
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
    const brain = new Brain(db, world, memory, ledger, d, studio, new Gateway(db, studio, gatewayConfigFromEnv({}), {}, () => {}, () => 'T'), new AbilityBook(db, () => {}));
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
