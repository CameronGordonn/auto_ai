// #266 step 6: every being's own shop, through the same gateway rules and the keeper's review; each sale is its seller's.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { recentEvents } from '../server/src/db';
import type { Publisher } from '../server/src/gateway/github';
import { buildDigest, dayOf } from '../server/src/world/digest';
import { executeAction } from '../server/src/world/actions';

const TOKEN = 'a-long-enough-keeper-token';
const BASE = { ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

/** A store that lists everything at once, as Gumroad does: each listing gets its own product id. */
function store() {
  const published: string[] = [];
  const redescribed: Array<[string, string]> = [];
  const publisher: Publisher = {
    redescribe: async (id, description) => void redescribed.push([id, description]),
    publish: async (p) => {
      published.push(`${p.beingName}: ${p.title}`);
      const n = published.length;
      return { url: `https://shop.example/l/p${n}`, externalId: `prod-${n}`, note: '' };
    },
  };
  return { published, redescribed, publisher };
}

const apps: App[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
async function island(env: Record<string, string> = {}, publisher?: Publisher) {
  const a = createApp({ ...BASE, ...env }, publisher ? { publishers: { shop: publisher } } : {});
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
  const ilo = a.neighbour!;
  const moss = ilo.studio.create({ kind: 'art', title: 'Shrine Moss', statement: 'moss', content: '<svg/>', source: 'test' });
  const tide = a.studio.create({ kind: 'art', title: 'Low Tide', statement: 'tide', content: '<svg/>', source: 'test' });
  const asIlo = (name: string, input: Record<string, unknown>) =>
    executeAction(
      {
        world: a.world,
        being: NEIGHBOUR,
        memory: ilo.memory,
        studio: ilo.studio,
        gateway: ilo.gateway!,
        abilities: ilo.abilities,
        now: Date.now(),
      },
      { name, input },
    );
  return { a, base, ilo, moss, tide, asIlo };
}
const RELEASE = { channel: 'shop', title: 'Shrine Moss', description: 'Moss on the old stones.', price_usd: 4, pay_what_you_want: false };

describe("Ilo's own shop (#266)", () => {
  it("brings Ilo's new listing words to the desk side by side, and only Ilo hears the answer (#279)", async () => {
    const shop = store();
    const { a, base, ilo, moss, asIlo } = await island({}, shop.publisher);
    asIlo('propose_release', { ...RELEASE, artifact_id: moss.id });
    const [p] = ilo.gateway!.list('pending');
    await ilo.gateway!.approve(p.id);
    expect(
      asIlo('propose_description', { listing_id: p.id, description: 'Moss on the shrine stones, after three days of rain.' }).result,
    ).toMatch(/waiting/);
    const desk = await (await fetch(`${base}/api/admin/descriptions`, { headers: auth })).json();
    expect(desk[0]).toMatchObject({ listingId: p.id, title: 'Shrine Moss', status: 'pending', being: NEIGHBOUR, beingName: 'Ilo' });
    expect(desk[0].before).toMatch(/^Moss on the old stones\./);
    expect(desk[0].after).toMatch(/^Moss on the shrine stones, after three days of rain\./);
    expect((await fetch(`${base}/api/admin/descriptions`)).status).toBe(401);
    const r = await fetch(`${base}/api/admin/descriptions/${desk[0].id}/approve`, { method: 'POST', headers: auth, body: '{}' });
    expect((await r.json()).status).toBe('applied');
    expect(shop.redescribed).toEqual([['prod-1', desk[0].after]]);
    const told = recentEvents(a.db, 10).find((e) => e.text.includes('new description for "Shrine Moss"'))!;
    expect(told.being).toBe(NEIGHBOUR);
  });

  it('proposes only its own works, into its own queue, with its own daily slots', async () => {
    const { a, ilo, moss, tide, asIlo } = await island();
    expect(asIlo('propose_release', { ...RELEASE, artifact_id: moss.id }).result).toMatch(/waiting for review by your keeper/);
    expect(ilo.gateway!.list().map((p) => p.title)).toEqual(['Shrine Moss']);
    expect(a.gateway.list()).toEqual([]);
    // Murmel's works are not Ilo's to sell.
    expect(asIlo('propose_release', { ...RELEASE, artifact_id: tide.id, title: 'Low Tide' }).ok).toBe(false);
    // The same limits as Murmel's, counted for each being: Ilo's proposals don't use Murmel's slots.
    expect(a.gateway.reviewSummary()).toContain('3 of 3 proposal slots free');
    expect(ilo.gateway!.reviewSummary()).toContain("waiting for your keeper's review: #");
  });

  it("reaches the keeper's desk with whose it is; approved, it is listed in Ilo's name and only Ilo hears", async () => {
    const shop = store();
    const { a, base, ilo, moss, asIlo } = await island({}, shop.publisher);
    asIlo('propose_release', { ...RELEASE, artifact_id: moss.id });
    const desk = await (await fetch(`${base}/api/admin/proposals`, { headers: auth })).json();
    expect(desk[0]).toMatchObject({ title: 'Shrine Moss', status: 'pending', being: NEIGHBOUR, beingName: 'Ilo' });
    const r = await fetch(`${base}/api/admin/proposals/${desk[0].id}/approve`, { method: 'POST', headers: auth, body: '{}' });
    expect((await r.json()).status).toBe('published');
    expect(shop.published).toEqual(['Ilo: Shrine Moss']);
    expect(ilo.studio.get(moss.id)!.status).toBe('released');
    const told = recentEvents(a.db, 10).find((e) => e.text.includes('"Shrine Moss" was released'))!;
    expect(told.being).toBe(NEIGHBOUR);
    expect(a.memory.since(0).some((m) => m.text.includes('Shrine Moss'))).toBe(false);
    // On its page, and not on Murmel's.
    const mine = await (await fetch(`${base}/api/releases?being=${NEIGHBOUR}`)).json();
    expect(mine).toEqual([expect.objectContaining({ title: 'Shrine Moss', url: 'https://shop.example/l/p1' })]);
    expect(mine[0]).not.toHaveProperty('externalId');
    expect(await (await fetch(`${base}/api/releases`)).json()).toEqual([]);
    // Its listing number leads to its store page, like Murmel's.
    const go = await fetch(`${base}/go/${desk[0].id}`, { redirect: 'manual' });
    expect(go.headers.get('location')).toBe('https://shop.example/l/p1');
  });

  it("links its own tip jar from its own wallet, never Murmel's", async () => {
    const shop = store();
    const { base } = await island({}, shop.publisher);
    const r = await fetch(`${base}/api/admin/support?being=${NEIGHBOUR}`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'tip_jar', title: 'Tea for Ilo', description: 'If you like what I make.', price_usd: 1 }),
    });
    expect((await r.json()).status).toBe('published');
    expect((await (await fetch(`${base}/api/wallet?being=${NEIGHBOUR}`)).json()).runway).toMatchObject({
      supportUrl: 'https://shop.example/l/p1',
    });
    expect((await (await fetch(`${base}/api/wallet`)).json()).runway.supportUrl).toBeNull();
  });

  it('credits each sale to the wallet of the being whose listing sold, and only that being hears of it', async () => {
    const shop = store();
    const realFetch = globalThis.fetch;
    const sold: unknown[] = [];
    // The store's sales API, faked; everything else (the island's own routes) goes through.
    vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
      String(url).startsWith('https://api.gumroad.com')
        ? Promise.resolve(new Response(JSON.stringify({ success: true, sales: sold }), { status: 200 }))
        : realFetch(url, init),
    );
    const { a, base, ilo, moss, tide, asIlo } = await island({ GUMROAD_TOKEN: 'test-token' }, shop.publisher);
    asIlo('propose_release', { ...RELEASE, artifact_id: moss.id });
    const murmelProposal = a.gateway.propose({
      artifactId: tide.id,
      channel: 'shop',
      title: 'Low Tide',
      description: 'The tide going out at dusk, in blues.',
      priceUsd: 5,
      payWhatYouWant: false,
    });
    expect(murmelProposal.result).toMatch(/waiting/);
    for (const p of await (await fetch(`${base}/api/admin/proposals`, { headers: auth })).json())
      await fetch(`${base}/api/admin/proposals/${p.id}/approve`, { method: 'POST', headers: auth, body: '{}' });
    const iloProduct = ilo.gateway!.list('published')[0].externalId!;
    const murmelBefore = a.ledger.balance();
    const iloBefore = ilo.ledger.balance();
    sold.push({
      id: 's1',
      product_id: iloProduct,
      product_name: 'Shrine Moss',
      price: 400,
      gumroad_fee: 40,
      created_at: new Date().toISOString(),
    });
    const poll = await (await fetch(`${base}/api/admin/sales/poll`, { method: 'POST', headers: auth, body: '{}' })).json();
    expect(poll).toMatchObject({ handled: 1, configured: true });
    expect(ilo.ledger.balance()).toBeCloseTo(iloBefore + 3.6);
    expect(a.ledger.balance()).toBe(murmelBefore);
    expect(recentEvents(a.db, 10).find((e) => e.text.includes('Someone bought your work'))!.being).toBe(NEIGHBOUR);
    // In its own day, and its shop report; not in Murmel's.
    const today = dayOf(Date.now());
    expect(buildDigest(a.db, today, 'Ilo', NEIGHBOUR)!.counts).toMatchObject({ sales: 1, earnedUsd: 3.6 });
    expect(buildDigest(a.db, today, 'Murmel')!.counts.sales).toBe(0);
    expect(ilo.gateway!.shopReport()[0]).toMatchObject({ title: 'Shrine Moss', sales: 1 });
    expect(a.gateway.shopReport()[0]).toMatchObject({ title: 'Low Tide', sales: 0 });
    // A refund comes out of the seller's wallet too.
    (sold[0] as { refunded: boolean }).refunded = true;
    await fetch(`${base}/api/admin/sales/poll`, { method: 'POST', headers: auth, body: '{}' });
    expect(ilo.ledger.balance()).toBeCloseTo(iloBefore);
    expect(a.ledger.balance()).toBe(murmelBefore);
  });
});

describe('the switches', () => {
  it('a hidden being has no shop: no queue, no tools, no rules', async () => {
    const { a } = await island({ NEIGHBOUR_PUBLIC: 'false' });
    expect(a.neighbour!.gateway).toBeNull();
    expect(a.world.featuresOf(NEIGHBOUR).has('shop')).toBe(false);
  });

  it('BEING_NEIGHBOUR_FEATURES without shop: no queue, and the tools answer unknown', async () => {
    const { a, moss } = await island({ BEING_NEIGHBOUR_FEATURES: 'projects' });
    expect(a.neighbour!.gateway).toBeNull();
    const r = executeAction(
      {
        world: a.world,
        being: NEIGHBOUR,
        memory: a.neighbour!.memory,
        studio: a.neighbour!.studio,
        gateway: a.gateway,
        abilities: a.abilities,
        now: Date.now(),
      },
      { name: 'propose_release', input: { ...RELEASE, artifact_id: moss.id } },
    );
    expect(r.result).toBe('unknown action propose_release');
    expect(a.gateway.list()).toEqual([]);
  });
});
