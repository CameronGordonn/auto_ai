// #286, phase 0: the waitlist for a being of your own. The island links to the keeper's waitlist page through
// /go/adopt, and counts clicks and sign-ups per day, never who.
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adoptWords } from '../client/src/adopt';
import { createApp, type App } from '../server/src/app';
import { openDb } from '../server/src/db';
import { GumroadClient, GumroadSales, type Sale, type SaleSink } from '../server/src/gateway/gumroad';
import { dayOf } from '../server/src/world/digest';
import { adoptFrom, Waitlist, waitlistFromEnv } from '../server/src/world/waitlist';

const BROWSER = {
  'sec-fetch-mode': 'navigate',
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
};
const BASE = { DB_PATH: ':memory:', ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' };

const get = (url: string, headers: Record<string, string> = BROWSER) =>
  new Promise<{ status: number; location: string | null }>((resolve, reject) => {
    const req = request(url, { headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string | undefined) ?? null });
    });
    req.on('error', reject);
    req.end();
  });

describe('the waitlist settings', () => {
  it('takes only an https page, and the planned terms', () => {
    expect(waitlistFromEnv({}).url).toBeNull();
    expect(waitlistFromEnv({ ADOPT_URL: 'http://x.example/l/w' }).url).toBeNull();
    expect(waitlistFromEnv({ ADOPT_URL: 'javascript:alert(1)' }).url).toBeNull();
    expect(waitlistFromEnv({ ADOPT_URL: ' https://x.gumroad.com/l/w ', ADOPT_PRODUCT_ID: 'p1', ADOPT_SLOTS: '5' })).toEqual({
      url: 'https://x.gumroad.com/l/w',
      productId: 'p1',
      priceUsd: 12,
      slots: 5,
    });
    expect(() => waitlistFromEnv({ ADOPT_SLOTS: '2.5' })).toThrow();
    expect([adoptFrom('welcome'), adoptFrom('support'), adoptFrom('evil'), adoptFrom(null)]).toEqual([
      'welcome',
      'support',
      'other',
      'other',
    ]);
  });

  it('says the offer plainly, or nothing when there is none', () => {
    expect(adoptWords({ open: false })).toBe('');
    expect(adoptWords({ open: true, priceUsd: 12, slots: 5 })).toBe(
      'Want a being of your own? A few founding homes are opening on the island: it lives, makes things and keeps a journal, and you look after it (planned at $12 a month, 5 founding places).',
    );
    expect(adoptWords({ open: true })).toMatch(/look after it\.$/);
  });
});

describe('counting sign-ups', () => {
  it('counts each sign-up once, by day, keeps only a hash, and stops counting a refunded one', () => {
    const db = openDb(':memory:');
    const w = new Waitlist(db, { url: 'https://x.example/w', productId: 'wait-1', priceUsd: 12, slots: 5 });
    const now = new Date(2027, 0, 10, 12).getTime();
    expect(w.isSignup('wait-1')).toBe(true);
    expect(w.isSignup('other')).toBe(false);
    expect(w.record('sale-a', now, false)).toBe(true);
    expect(w.record('sale-a', now, false)).toBe(false);
    expect(w.record('sale-b', now - 86400_000, false)).toBe(true);
    expect(w.total()).toBe(2);
    expect(w.byDay([dayOf(now), dayOf(now - 86400_000)])).toEqual({ [dayOf(now)]: 1, [dayOf(now - 86400_000)]: 1 });
    expect(w.record('sale-a', now, true)).toBe(true);
    expect(w.total()).toBe(1);
    const stored = JSON.stringify(db.prepare('SELECT * FROM waitlist_signups').all());
    expect(stored).not.toMatch(/sale-a|sale-b/);
  });

  it("hands a waitlist sale to the waitlist, never to a being's wallet", async () => {
    const db = openDb(':memory:');
    const w = new Waitlist(db, { url: 'https://x.example/w', productId: 'wait-1', priceUsd: 12, slots: 5 });
    const credited: number[] = [];
    const sink: SaleSink = { productTitle: () => null, income: (a) => void credited.push(a), reversal: () => {} };
    const sale = (id: string, product: string): Sale => ({
      id,
      product_id: product,
      product_name: 'x',
      price: 100,
      gumroad_fee: 60,
      created_at: new Date().toISOString(),
    });
    const fake = (async () =>
      Response.json({ success: true, sales: [sale('s1', 'wait-1'), sale('s2', 'stranger')] })) as unknown as typeof fetch;
    const sales = new GumroadSales(db, new GumroadClient('t', fake), sink, (s, now) =>
      w.isSignup(s.product_id) ? w.record(s.id, now, false) : false,
    );
    expect(await sales.poll()).toBe(1);
    expect(await sales.poll()).toBe(0);
    expect(w.total()).toBe(1);
    expect(credited).toEqual([]);
  });
});

describe('the island offers it, and counts the clicks (#286)', () => {
  let open: App;
  let closed: App;
  let base = '';
  let closedBase = '';
  beforeAll(async () => {
    open = createApp({ ...BASE, ADOPT_URL: 'https://x.gumroad.com/l/a-being', ADOPT_SLOTS: '5' });
    closed = createApp(BASE);
    base = `http://127.0.0.1:${await open.start(0)}`;
    closedBase = `http://127.0.0.1:${await closed.start(0)}`;
  });
  afterAll(() => {
    open.stop();
    closed.stop();
  });
  const today = (a: App) => a.metrics.byDay([dayOf(Date.now())])[dayOf(Date.now())]!;

  it('says whether there is an offer', async () => {
    expect(await (await fetch(`${base}/api/adopt`)).json()).toEqual({ open: true, priceUsd: 12, slots: 5 });
    expect(await (await fetch(`${closedBase}/api/adopt`)).json()).toEqual({ open: false });
  });

  it('sends a person on to the waitlist and counts where the click came from; bots go uncounted', async () => {
    const r = await get(`${base}/go/adopt?from=welcome`);
    expect(r).toEqual({ status: 302, location: 'https://x.gumroad.com/l/a-being' });
    await get(`${base}/go/adopt?from=support`);
    await get(`${base}/go/adopt?from=<script>`);
    await get(`${base}/go/adopt?from=welcome`, { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' });
    expect(today(open)).toMatchObject({ 'go:adopt': 3, 'adopt_from:welcome': 1, 'adopt_from:support': 1, 'adopt_from:other': 1 });
    const review = (await (await fetch(`${base}/api/review?days=1`)).json()) as { waitlist: unknown };
    expect(review.waitlist).toEqual({ open: true, clicks: 3, from: { welcome: 1, support: 1, other: 1 }, signups: 0, signupsTotal: 0 });
  });

  it('has nowhere to send anyone while there is no waitlist', async () => {
    expect((await get(`${closedBase}/go/adopt?from=welcome`)).status).toBe(404);
    expect(today(closed)['go:adopt']).toBeUndefined();
  });
});
