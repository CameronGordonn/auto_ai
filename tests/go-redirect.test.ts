import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../server/src/app';
import { looksLikeAPerson } from '../server/src/world/metrics';
import { dayOf } from '../server/src/world/digest';

// #239: shop and tip-jar links in its posts go through the island's /go/<listing>, which counts the click
// (per day and platform, never who) and sends the browser on to the store.
const BROWSER = {
  'sec-fetch-mode': 'navigate',
  'user-agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};

describe('the /go/ redirect for shop links in posts (#239)', () => {
  let app: App;
  let base = '';
  let tipId = 0;
  beforeAll(async () => {
    app = createApp({
      DB_PATH: ':memory:',
      ADMIN_TOKEN: 'a-long-enough-keeper-token',
      BRAIN_ALL: 'mock',
      STATIC_DIR: 'no-such-dir',
      PUBLIC_BASE_URL: 'https://island.example',
    });
    base = `http://127.0.0.1:${await app.start(0)}`;
    const r = app.gateway.proposeSupport(
      { kind: 'tip_jar', title: 'Keep it thinking', description: 'A small gift keeps it thinking a little longer.', priceUsd: 1 },
      Date.now(),
      { byKeeper: true },
    );
    tipId = r.id!;
    await app.gateway.approve(tipId, 'ok');
    app.gateway.markListed(tipId, 'https://shop.example/l/tips');
  });
  afterAll(() => app.stop());

  // node:http rather than fetch: fetch sets its own Sec-Fetch-Mode, and these tests need to choose it.
  const go = (path: string, headers: Record<string, string> = BROWSER) =>
    new Promise<{ status: number; headers: { get: (k: string) => string | null } }>((resolve, reject) => {
      const req = request(base + path, { headers }, (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, headers: { get: (k) => (res.headers[k] as string | undefined) ?? null } });
      });
      req.on('error', reject);
      req.end();
    });
  const today = () => app.metrics.byDay([dayOf(Date.now())])[dayOf(Date.now())]!;

  it('sends a browser on to the listing and counts the click by platform', async () => {
    const res = await go(`/go/${tipId}?via=bluesky`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://shop.example/l/tips');
    expect(today()[`go:${tipId}`]).toBe(1);
    expect(today()['shop_via:bluesky']).toBe(1);
    const shop = await go('/go/shop?via=mastodon');
    expect(shop.headers.get('location')).toBe('https://shop.example');
    expect(today()['shop_via:mastodon']).toBe(1);
    const review = (await (await fetch(`${base}/api/review?days=1`)).json()) as {
      posts: { shopClicks: Record<string, number> };
      shop: Array<{ listingId: number; postClicks: number }>;
    };
    expect(review.posts.shopClicks).toMatchObject({ bluesky: 1, mastodon: 1 });
    expect(review.shop.find((l) => l.listingId === tipId)?.postClicks).toBe(1);
  });

  it('only goes to listings it knows: anything else is a 404, never an open redirect', async () => {
    for (const p of ['/go/99999', '/go/0', '/go/https%3A%2F%2Fevil.example', '/go/1234567890123', '/go/', '/go/shop/x'])
      expect((await go(p)).status, p).toBe(404);
  });

  it('passes link-preview fetchers and bots along without counting them', async () => {
    const before = today()[`go:${tipId}`] ?? 0;
    for (const headers of [
      { 'user-agent': 'http.rb/5.1.1 (Mastodon/4.3.0; +https://mastodon.example/)' },
      { 'user-agent': 'Mozilla/5.0 (compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app)' },
      { ...BROWSER, 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' },
      { 'user-agent': BROWSER['user-agent'] }, // no Sec-Fetch-Mode: not a click on a link
    ]) {
      const res = await go(`/go/${tipId}?via=bluesky`, headers);
      expect(res.status).toBe(302);
    }
    expect(today()[`go:${tipId}`] ?? 0).toBe(before);
  });

  it('puts island links, not store links, in its posts', () => {
    expect(looksLikeAPerson(BROWSER)).toBe(true);
    expect(app.gateway.supportListing()).toEqual({ key: String(tipId), url: 'https://shop.example/l/tips' });
    expect(app.gateway.goUrl('shop')).toBe('https://shop.example');
    expect(app.gateway.goUrl('abc')).toBeNull();
  });
});
