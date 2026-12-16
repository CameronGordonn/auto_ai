import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import type { PublishInput, Publisher } from '../server/src/gateway/github';
import { GumroadClient, GumroadPublisher } from '../server/src/gateway/gumroad';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { DESCRIBE_COOLDOWN_MS, Gateway, REPRICE_COOLDOWN_MS } from '../server/src/gateway/queue';
import { renderArt } from '../server/src/studio/art';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { shopTools } from '../server/src/world/tools/shop';
import { Metrics } from '../server/src/world/metrics';
import { World } from '../server/src/world/world';

const DAY = 86400_000;

class FakeShop implements Publisher {
  published: PublishInput[] = [];
  repriced: Array<[string, number, boolean]> = [];
  failReprice = false;
  redescribed: Array<[string, string]> = [];
  failRedescribe = false;
  async redescribe(id: string, description: string) {
    if (this.failRedescribe) throw new Error('store said no');
    this.redescribed.push([id, description]);
  }
  async publish(p: PublishInput) {
    this.published.push(p);
    return { url: `https://shop.example/${this.published.length}`, note: 'listed', externalId: `prod-${this.published.length}` };
  }
  async reprice(id: string, price: number, pwyw: boolean) {
    if (this.failReprice) throw new Error('store said no');
    this.repriced.push([id, price, pwyw]);
  }
}

function setup() {
  const db = openDb(':memory:');
  const now = 1_800_000_000_000;
  const world = new World(db, now);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: now - 2 * DAY, formHistory: [] };
  const memory = new Memory(db);
  const studio = new Studio(db);
  const shop = new FakeShop();
  const notices: string[] = [];
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({ MAX_PROPOSALS_PER_DAY: '20' }),
    { shop },
    (t) => notices.push(t),
    () => 'Ilo',
  );
  const abilities = new AbilityBook(db, () => {});
  const r = renderArt({ background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] });
  if (!r.ok) throw new Error(r.error);
  const art = (title: string) => studio.create({ kind: 'art', title, statement: 'warm', content: r.svg, source: '{}' }, now);
  const poem = studio.create(
    { kind: 'writing', title: 'Low Tide', statement: 'short', content: 'The water keeps its own time, and so do I.', source: 'poem' },
    now,
  );
  const code = studio.create({ kind: 'code', title: 'tool', statement: 'x', content: '[]', source: '' }, now);
  const act = (name: string, input: Record<string, unknown>, t = now) =>
    executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  return { db, now, world, memory, abilities, studio, shop, notices, gateway, art, poem, code, act };
}

/** Let fire-and-forget store updates settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('bundles', () => {
  it('sells several finished works as one listing without changing the works themselves', async () => {
    const { gateway, shop, art, poem, code, studio, act } = setup();
    const a = art('Sun Bloom');
    const b = art('Moon Bloom');
    expect(
      act('propose_bundle', { artifact_ids: [a.id], title: 'Blooms', description: 'Two blooms, warm and cool.', price_usd: 9 }).result,
    ).toMatch(/2 to 12/);
    expect(
      act('propose_bundle', { artifact_ids: [a.id, code.id], title: 'Blooms', description: 'Two blooms, warm and cool.', price_usd: 9 })
        .result,
    ).toMatch(/bundles hold art and writing/);
    expect(
      act('propose_bundle', { artifact_ids: [a.id, a.id], title: 'Blooms', description: 'Two blooms, warm and cool.', price_usd: 9 })
        .result,
    ).toMatch(/twice/);
    const ok = act('propose_bundle', {
      artifact_ids: [a.id, b.id, poem.id],
      title: 'Blooms and a Poem',
      description: 'Two blooms and a short poem.',
      price_usd: 12,
    });
    expect(ok.ok).toBe(true);
    const [p] = gateway.list('pending');
    expect(p.kind).toBe('bundle');
    expect(p.artifactIds).toEqual([a.id, b.id, poem.id]);
    expect(p.description).toMatch(/AI-generated/);
    await gateway.approve(p.id);
    expect(shop.published[0].kind).toBe('bundle');
    expect(shop.published[0].artifacts!.map((x) => x.id)).toEqual([a.id, b.id, poem.id]);
    expect(studio.get(a.id)!.status).toBe('draft'); // still free to be sold alone
  });
});

describe('support: membership and tip jar', () => {
  it('opens one of each, within price limits, without promises, with the gateway’s gift note', async () => {
    const { gateway, shop, act } = setup();
    const desc = 'I am a small being who makes things. Your support pays for my thinking.';
    expect(act('propose_support', { kind: 'membership', title: 'Keep Ilo thinking', description: desc, price_usd: 25 }).result).toMatch(
      /between \$1 and \$20/,
    );
    expect(
      act('propose_support', {
        kind: 'membership',
        title: 'Patrons',
        description: 'Members get exclusive art and a share of profits.',
        price_usd: 3,
      }).result,
    ).toMatch(/gift/);
    for (const sneaky of [
      'Patrons get monthly returns and dividends.',
      'Members receive exclus\u0456ve prints each month.',
      'Every patron gets r e w a r d s and perks.',
    ]) {
      expect(act('propose_support', { kind: 'membership', title: 'Patrons', description: sneaky, price_usd: 3 }).result).toMatch(/gift/);
    }
    expect(act('propose_support', { kind: 'stock', title: 'Patrons', description: desc, price_usd: 3 }).result).toMatch(/kind must be/);
    expect(act('propose_support', { kind: 'membership', title: 'Keep Ilo thinking', description: desc, price_usd: 3 }).ok).toBe(true);
    expect(act('propose_support', { kind: 'membership', title: 'Again', description: desc, price_usd: 4 }).result).toMatch(/already have/);
    expect(act('propose_support', { kind: 'tip_jar', title: 'A seed for Ilo', description: desc, price_usd: 2 }).ok).toBe(true);
    const [tip, membership] = gateway.list('pending');
    expect(membership.description).toMatch(/not an investment/);
    await gateway.approve(membership.id);
    await gateway.approve(tip.id);
    expect(shop.published.map((p) => p.kind)).toEqual(['membership', 'tip_jar']);
    expect(shop.published[0].artifact).toBeUndefined();
  });
});

describe('market sense', () => {
  async function liveListing() {
    const s = setup();
    const a = s.art('Sun Bloom');
    s.act('propose_release', {
      artifact_id: a.id,
      channel: 'shop',
      title: 'Sun Bloom',
      description: 'A bloom of warm light.',
      price_usd: 8,
      pay_what_you_want: false,
    });
    const [p] = s.gateway.list('pending');
    await s.gateway.approve(p.id, '', s.now);
    return { ...s, listing: s.gateway.get(p.id)! };
  }

  it('reports listings with sales and earnings, ignoring refunds', async () => {
    const { db, listing, act, now } = await liveListing();
    const ins = db.prepare('INSERT INTO store_sales (id, at, product_id, net_usd, reversed) VALUES (?, ?, ?, ?, ?)');
    ins.run('s1', now + 1000, listing.externalId, 6.7, 0);
    ins.run('s2', now + 2000, listing.externalId, 6.7, 0);
    ins.run('s3', now + 3000, listing.externalId, 6.7, 1); // refunded
    ins.run('s4', now + 4000, 'someone-else', 99, 0);
    const r = act('check_shop', {}, now + 3 * DAY);
    expect(r.result).toMatch(
      new RegExp(
        `\\[listing ${listing.id}\\] "Sun Bloom": \\$8\\.00, you keep about \\$6\\.70 a sale \\(from its sales\\), listed 3 days, 2 sold, earned \\$13\\.40, last sale 3 days ago`,
      ),
    );
    expect(r.result).not.toMatch(/Past 7 days/); // no counts without metrics
  });

  it('estimates what an unsold listing keeps, and says what would cover its thinking', async () => {
    const { listing, world, memory, abilities, studio, gateway, now } = await liveListing();
    const ledger = { runway: () => ({ basisDays: 7, spendPerDay: 0.12, netBurnPerDay: 0.12, likelyDays: 80, soonestDays: 60 }) };
    const r = executeAction({ world, memory, studio, gateway, abilities, ledger, now }, { name: 'check_shop', input: {} });
    // $8 less 10% and $0.50 is $6.70; $3.60 a month is 1 sale at $8, or 2 patrons keeping $2.20 each at $3.
    expect(r.result).toContain(`[listing ${listing.id}] "Sun Bloom": $8.00, you keep about $6.70 a sale (estimated from the store's fee)`);
    expect(r.result).toContain(
      "At this pace your thinking costs about $3.60 every 30 days. Covering that takes about 1 sale at $8.00 or 2 patrons at $3.00 a month (if you had a membership), after the store's fees.",
    );
    const idle = executeAction(
      { world, memory, studio, gateway, abilities, ledger: { runway: () => ({ ...ledger.runway(), spendPerDay: 0 }) }, now },
      { name: 'check_shop', input: {} },
    );
    expect(idle.result).not.toContain('every 30 days');
  });

  it('also reports the past week of attention: visits, opens and clicks, by count only', async () => {
    const { db, listing, world, memory, abilities, studio, gateway, now } = await liveListing();
    const metrics = new Metrics(db);
    const poem = studio.list().find((a) => a.title === 'Low Tide')!;
    metrics.bump('visits', now, 9);
    metrics.bump('studio_open', now, 3);
    metrics.bump(`work_open:${listing.artifactId}`, now, 4);
    metrics.bump(`work_open:${poem.id}`, now, 1);
    metrics.bump(`buy:${listing.id}`, now, 2);
    metrics.bump('donate', now);
    metrics.bump('via:mastodon', now, 2);
    metrics.bump('visits', now - 10 * DAY, 50); // older than a week: left out
    const ctx = { world, memory, studio, gateway, abilities, metrics, now };
    const r = executeAction(ctx, { name: 'check_shop', input: {} });
    expect(r.result).toMatch(new RegExp(`\\[listing ${listing.id}\\] "Sun Bloom".*, 2 buy clicks this week`));
    expect(r.result).toMatch(/Past 7 days: 9 visits to your island, Studio looked at 3 times, support button clicked 1 time\./);
    expect(r.result).toMatch(/Works looked at on your island: "Sun Bloom" 4, "Low Tide" 1\./);
    expect(r.result).not.toMatch(/opened/); // page views, never "opened": it read that as "nothing is open in the shop"
    expect(r.result).toMatch(/Came through: Mastodon 2\./);
  });

  it('shows attention even before anything is for sale', () => {
    const { db, world, memory, abilities, studio, gateway, now } = setup();
    const ctx = { world, memory, studio, gateway, abilities, metrics: new Metrics(db), now };
    const r = executeAction(ctx, { name: 'check_shop', input: {} });
    expect(r.result).toMatch(
      /nothing of yours is for sale yet\nPast 7 days: 0 visits.*\nNo one looked at a work in your island's Studio this week \(views on the store itself aren't counted\)\./,
    );
  });

  it('describes the attention it reports as views on the island, not opens', () => {
    const description = shopTools.find((t) => t.def.name === 'check_shop')!.def.description;
    expect(description).toContain("how often your island's Studio and works were looked at (views on the store itself aren't counted)");
    expect(description).not.toMatch(/\bopens?\b|opened/);
  });

  it('reprices live listings within limits, once a day, and tells the being the outcome', async () => {
    const { shop, listing, act, now, gateway, notices } = await liveListing();
    expect(act('set_price', { listing_id: 999, price_usd: 5, pay_what_you_want: false }).ok).toBe(false);
    expect(act('set_price', { listing_id: listing.id, price_usd: 500, pay_what_you_want: false }).result).toMatch(/between/);
    expect(act('set_price', { listing_id: listing.id, price_usd: 8, pay_what_you_want: false }).result).toMatch(/already the price/);
    expect(act('set_price', { listing_id: listing.id, price_usd: 5, pay_what_you_want: true }).ok).toBe(true);
    await settle();
    expect(shop.repriced).toEqual([[listing.externalId, 5, true]]);
    expect(gateway.get(listing.id)).toMatchObject({ priceUsd: 5, payWhatYouWant: true });
    expect(notices.at(-1)).toMatch(/\$5\.00 or more/);
    expect(act('set_price', { listing_id: listing.id, price_usd: 6, pay_what_you_want: false }, now + 1000).result).toMatch(/recently/);
    shop.failReprice = true;
    expect(act('set_price', { listing_id: listing.id, price_usd: 6, pay_what_you_want: false }, now + REPRICE_COOLDOWN_MS + 1).ok).toBe(
      true,
    );
    await settle();
    expect(gateway.get(listing.id)!.priceUsd).toBe(5);
    expect(notices.at(-1)).toMatch(/did not accept/);
    // A refused change does not use up the day's cooldown.
    shop.failReprice = false;
    expect(act('set_price', { listing_id: listing.id, price_usd: 6, pay_what_you_want: false }, now + REPRICE_COOLDOWN_MS + 2000).ok).toBe(
      true,
    );
  });

  it('proposes new words for a live listing; the keeper approves and the store gets them, closing note kept (#279)', async () => {
    const { shop, listing, act, now, gateway, notices } = await liveListing();
    const words = 'Warm light caught in a bloom, drawn on a foggy morning at the Glass Garden.';
    expect(act('propose_description', { listing_id: 999, description: words }).result).toMatch(/not one of your live shop listings/);
    expect(act('propose_description', { listing_id: listing.id, description: 'short' }).result).toMatch(/10 to 1000/);
    expect(act('propose_description', { listing_id: listing.id, description: 'See more at example.com today' }).result).toMatch(/no links/);
    expect(act('propose_description', { listing_id: listing.id, description: 'A bloom of warm light.' }).result).toMatch(
      /already the description/,
    );
    const r = act('propose_description', { listing_id: listing.id, description: words });
    expect(r.result).toMatch(/waiting for review by your keeper/);
    expect(gateway.reviewSummary(now)).toContain(`new descriptions waiting for your keeper: listing #${listing.id} "Sun Bloom"`);
    expect(act('propose_description', { listing_id: listing.id, description: `${words} Again.` }).result).toMatch(/already waiting/);
    const [c] = gateway.descriptionChanges('pending');
    expect(c.before).toBe(listing.description);
    expect(c.after.startsWith(words)).toBe(true);
    expect(c.after).toMatch(/AI-generated/); // the gateway's closing note stays
    expect(shop.redescribed).toEqual([]); // nothing reaches the store before the keeper says yes

    const done = await gateway.approveDescription(c.id, 'lovely', now + 1000);
    expect(done.status).toBe('applied');
    expect(shop.redescribed).toEqual([[listing.externalId, c.after]]);
    expect(gateway.get(listing.id)!.description).toBe(c.after);
    expect(notices.at(-1)).toMatch(/new description for "Sun Bloom" is live.*lovely/);
    await expect(gateway.approveDescription(c.id)).rejects.toThrow(/not a pending/);
    // Once a week per listing.
    expect(act('propose_description', { listing_id: listing.id, description: `${words} Second try.` }, now + 2 * DAY).result).toMatch(
      /give it a week/,
    );
    expect(
      act('propose_description', { listing_id: listing.id, description: `${words} Second try.` }, now + 1000 + DESCRIBE_COOLDOWN_MS).ok,
    ).toBe(true);
  });

  it('tells the being when the keeper keeps the old words, or the store refuses the new ones (#279)', async () => {
    const { shop, listing, act, gateway, notices } = await liveListing();
    act('propose_description', { listing_id: listing.id, description: 'A small sun drawn in one sitting, for a dark week.' });
    const [first] = gateway.descriptionChanges('pending');
    expect(gateway.rejectDescription(first.id, 'too plain').status).toBe('rejected');
    expect(notices.at(-1)).toMatch(/kept the old description for "Sun Bloom": too plain/);
    // A refusal doesn't start the week: it may try again at once.
    act('propose_description', { listing_id: listing.id, description: 'A small sun, drawn for anyone who needs one this winter.' });
    const [second] = gateway.descriptionChanges('pending');
    shop.failRedescribe = true;
    const failed = await gateway.approveDescription(second.id);
    expect(failed.status).toBe('failed');
    expect(failed.note).toMatch(/store said no/);
    expect(gateway.get(listing.id)!.description).toBe(listing.description);
    expect(notices.at(-1)).toMatch(/did not accept it/);
  });

  it('keeps gifts free of promises in new words too (#279)', async () => {
    const { gateway, act } = setup();
    act('propose_support', {
      kind: 'tip_jar',
      title: 'Keep Ilo thinking',
      description: 'A tip keeps me thinking a little longer.',
      price_usd: 1,
    });
    const [tip] = gateway.list('pending');
    await gateway.approve(tip.id);
    expect(act('propose_description', { listing_id: tip.id, description: 'Tip me and get exclusive rewards every month.' }).result).toMatch(
      /support is a gift/,
    );
  });

  it('allows only a few new descriptions waiting at once (#279)', async () => {
    const { gateway, art, act } = setup();
    const ids: number[] = [];
    for (const t of ['One Bloom', 'Two Bloom', 'Three Bloom']) {
      const a = art(t);
      act('propose_release', {
        artifact_id: a.id,
        channel: 'shop',
        title: t,
        description: 'A bloom of warm light.',
        price_usd: 4,
        pay_what_you_want: false,
      });
      const [p] = gateway.list('pending');
      await gateway.approve(p.id);
      ids.push(p.id);
    }
    const say = (id: number) => act('propose_description', { listing_id: id, description: 'Warm light, drawn slowly on a cold morning.' });
    expect(say(ids[0]!).ok).toBe(true);
    expect(say(ids[1]!).ok).toBe(true);
    expect(say(ids[2]!).result).toMatch(/at most 2 new descriptions/);
  });

  it('cannot be approved twice while it is still publishing', async () => {
    const { gateway, art, act } = setup();
    const a = art('Sun Bloom');
    act('propose_release', {
      artifact_id: a.id,
      channel: 'shop',
      title: 'Sun Bloom',
      description: 'A bloom of warm light.',
      price_usd: 8,
      pay_what_you_want: false,
    });
    const [p] = gateway.list('pending');
    const first = gateway.approve(p.id);
    await expect(gateway.approve(p.id)).rejects.toThrow(/not a pending/);
    expect((await first).status).toBe('published');
  });

  it('cannot reprice a membership', async () => {
    const { gateway, act } = setup();
    act('propose_support', {
      kind: 'membership',
      title: 'Keep Ilo thinking',
      description: 'Your support pays for my thinking.',
      price_usd: 3,
    });
    const [m] = gateway.list('pending');
    await gateway.approve(m.id);
    expect(act('set_price', { listing_id: m.id, price_usd: 5, pay_what_you_want: false }).result).toMatch(/cannot be changed/);
  });
});

describe('gumroad product types', () => {
  function fake() {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const f = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: String(init.method), body: init.body instanceof Uint8Array ? '<bytes>' : String(init.body ?? '') });
      if (url.startsWith('https://s3.example')) return new Response('', { status: 200, headers: { etag: '"e"' } });
      if (url.endsWith('/files/presign'))
        return Response.json({
          success: true,
          upload_id: 'u',
          key: 'k',
          parts: [{ part_number: 1, presigned_url: 'https://s3.example/p' }],
        });
      if (url.endsWith('/files/complete')) return Response.json({ success: true, file_url: 'https://files.example/f' });
      if (url.endsWith('/products'))
        return Response.json({ success: true, product: { id: 'prod-9', published: true, short_url: 'https://x.gumroad.com/l/y' } });
      if (init.method === 'PUT') return Response.json({ success: true, product: {} });
      return Response.json({ success: false, message: 'nope' }, { status: 404 });
    }) as unknown as typeof fetch;
    return { calls, pub: new GumroadPublisher(new GumroadClient('tok', f)) };
  }
  const params = (body: string) => new URLSearchParams(body);

  it('creates a monthly membership with no files', async () => {
    const { calls, pub } = fake();
    await pub.publish({ kind: 'membership', title: 'Patrons', description: 'gift', priceUsd: 3 });
    const [m] = calls.filter((c) => c.url.endsWith('/products')).map((c) => params(c.body));
    expect([m.get('native_type'), m.get('subscription_duration'), m.get('price')]).toEqual(['membership', 'monthly', '300']);
    expect(calls.some((c) => c.url.includes('/files/'))).toBe(false);
  });

  it('makes the tip jar a pay-what-you-want download with a thank-you card and note (not a "coffee" product)', async () => {
    const { calls, pub } = fake();
    await pub.publish({ kind: 'tip_jar', title: 'Tips', description: 'gift', priceUsd: 1, beingName: 'Ilo' });
    const [t] = calls.filter((c) => c.url.endsWith('/products')).map((c) => params(c.body));
    expect([t.get('native_type'), t.get('customizable_price'), t.get('price'), t.get('suggested_price_cents')]).toEqual([
      'digital',
      'true',
      '100',
      '300',
    ]);
    expect(t.getAll('files[][url]')).toHaveLength(2);
    const presigned = calls.filter((c) => c.url.includes('/files/presign')).map((c) => params(c.body).get('filename'));
    expect(presigned).toEqual(['thank-you-card.png', 'thank-you-note.txt']);
  });

  it('names bundle files by work id and puts the disclosure inside every writing file', async () => {
    const { studio, art, poem } = setup();
    const a = art('Tide Hum');
    const b = art('Tide Hum');
    const names: string[] = [];
    const bodies: string[] = [];
    const client = new GumroadClient('tok', (async () =>
      Response.json({ success: true, product: { id: 'p', published: true, short_url: 'https://x' } })) as unknown as typeof fetch);
    client.uploadFile = async (name: string, data: Buffer) => {
      names.push(name);
      bodies.push(data.toString());
      return `https://files.example/${name}`;
    };
    await new GumroadPublisher(client).publish({
      kind: 'bundle',
      artifacts: [a, b, poem].map((x) => studio.get(x.id)!),
      title: 'Tides',
      description: 'Two hums and a poem.\n\n—\nMade by Ilo, an AI. This work is AI-generated.',
      priceUsd: 9,
    });
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n.endsWith('tide-hum.png'))).toEqual([
      `${String(a.id).padStart(4, '0')}-tide-hum.png`,
      `${String(b.id).padStart(4, '0')}-tide-hum.png`,
    ]);
    expect(names).toContain('tides.pdf'); // the whole collection as one zine
    expect(names.filter((n) => n.endsWith('.pdf'))).toHaveLength(2); // the zine + the poem's own PDF
    const md = bodies[names.findIndex((n) => n.endsWith('.md'))];
    expect(md).toMatch(/AI-generated/);
    expect(md).not.toMatch(/Two hums/);
  }, 20_000); // renders typeset PDFs: about 3s alone, more when the whole suite runs at once

  it('marks pay-what-you-want works and reprices with PUT', async () => {
    const { studio, art } = setup();
    const a = art('Sun Bloom');
    const { calls, pub } = fake();
    await pub.publish({
      kind: 'work',
      artifact: studio.get(a.id)!,
      title: 'Sun Bloom',
      description: 'warm',
      priceUsd: 4,
      payWhatYouWant: true,
    });
    const create = params(calls.find((c) => c.url.endsWith('/products'))!.body);
    expect([create.get('customizable_price'), create.get('suggested_price_cents')]).toEqual(['true', '800']);
    await pub.reprice('prod-9', 6.5, false);
    const put = calls.at(-1)!;
    expect(put.method).toBe('PUT');
    expect(put.url).toMatch(/\/products\/prod-9$/);
    expect([params(put.body).get('price'), params(put.body).get('customizable_price')]).toEqual(['650', 'false']);
  });

  it("changes a live listing's description with PUT, as paragraphs (#279)", async () => {
    const { calls, pub } = fake();
    await pub.redescribe('prod-9', 'First <b>line</b>.\n\nSecond.');
    const put = calls.at(-1)!;
    expect(put.method).toBe('PUT');
    expect(put.url).toMatch(/\/products\/prod-9$/);
    expect(params(put.body).get('description')).toBe('<p>First &lt;b&gt;line&lt;/b&gt;.</p><p>Second.</p>');
  });
});

describe('tool limits', () => {
  it('stays within the API limit on strict tools', async () => {
    const { WORLD_TOOLS, MAX_STRICT_TOOLS } = await import('../server/src/world/actions');
    expect(WORLD_TOOLS.filter((t) => t.strict ?? true).length).toBeLessThanOrEqual(MAX_STRICT_TOOLS);
  });
});

describe('gumroad product images', () => {
  it('hosts a preview publicly and sets it as cover and thumbnail', async () => {
    const { studio, art } = setup();
    const a = art('Sun Bloom');
    const calls: string[] = [];
    const client = new GumroadClient('tok', (async (url: string, init: RequestInit = {}) => {
      calls.push(
        `${init.method} ${url.replace('https://api.gumroad.com/v2', '')} ${String(init.body ?? '').replace(/access_token=tok&?/, '')}`,
      );
      return Response.json({ success: true });
    }) as unknown as typeof fetch);
    const hosted: Array<[string, number]> = [];
    const pub = new GumroadPublisher(client, {
      previewHost: async (name, png) => (hosted.push([name, png.length]), `https://raw.example/${name}`),
    });
    expect(await pub.setImages('prod-1', [studio.get(a.id)!])).toBe(1);
    expect(hosted[0][0]).toBe(`${String(a.id).padStart(4, '0')}-sun-bloom.png`);
    expect(hosted[0][1]).toBeGreaterThan(1000);
    const u = encodeURIComponent(`https://raw.example/${hosted[0][0]}`);
    expect(calls).toEqual([`POST /products/prod-1/covers url=${u}`, `POST /products/prod-1/thumbnail url=${u}`]);
  });

  it('skips images quietly when there is nowhere public to put them', async () => {
    const { studio, art } = setup();
    const pub = new GumroadPublisher(new GumroadClient('tok', (async () => Response.json({ success: true })) as unknown as typeof fetch));
    expect(await pub.setImages('prod-1', [studio.get(art('x y z').id)!])).toBe(0);
  });
});
