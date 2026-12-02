import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../server/src/db';
import { GitHubPublisher, type Publisher } from '../server/src/gateway/github';
import { blockedTerms, checkProposal, gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { renderArt } from '../server/src/studio/art';
import { Studio, validateCodeFiles } from '../server/src/studio/artifacts';

const program = {
  background: '#101820',
  nodes: [
    {
      type: 'repeat',
      count: 24,
      rotate: 15,
      hueShift: 12,
      children: [{ type: 'ellipse', cx: 500, cy: 300, rx: 40, ry: 160, fill: '#f2aa4c', opacity: 0.6 }],
    },
    { type: 'circle', cx: 500, cy: 500, r: 60, fill: '#ffffff' },
    { type: 'path', d: 'M 100 900 Q 500 700 900 900', stroke: '#88ccff', strokeWidth: 6 },
  ],
};

describe('art renderer', () => {
  it('renders a program to SVG, expanding repeats', () => {
    const r = renderArt(program);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.nodeCount).toBe(26);
      expect(r.svg.startsWith('<svg')).toBe(true);
      expect((r.svg.match(/<ellipse/g) ?? []).length).toBe(24);
    }
  });

  it('cannot be made to emit markup or script', () => {
    const attacks = [
      { background: '#000000', nodes: [{ type: 'circle', cx: 1, cy: 1, r: 1, fill: '"/><script>alert(1)</script>' }] },
      { background: '#000000', nodes: [{ type: 'path', d: 'M0 0"/><script>' }] },
      { background: '#000000', nodes: [{ type: 'foreignObject' }] },
      { background: 'url(javascript:1)', nodes: [{ type: 'circle', cx: 1, cy: 1, r: 1 }] },
      { background: '#000000', nodes: [{ type: 'rect', x: '1" onload="x', y: 0, w: 1, h: 1 }] },
    ];
    for (const a of attacks) expect(renderArt(a).ok).toBe(false);
  });

  it('caps runaway repeats', () => {
    const deep = {
      background: '#000000',
      nodes: [
        { type: 'repeat', count: 500, children: [{ type: 'repeat', count: 500, children: [{ type: 'circle', cx: 1, cy: 1, r: 1 }] }] },
      ],
    };
    const r = renderArt(deep);
    expect(r.ok).toBe(false);
  });
});

describe('code projects', () => {
  it('rejects unsafe paths and oversized files', () => {
    expect(validateCodeFiles([{ path: 'main.js', content: 'x' }]).ok).toBe(true);
    for (const path of ['../evil', '/etc/passwd', '.git/config', 'a/../../b', 'sp ace.js'])
      expect(validateCodeFiles([{ path, content: '' }]).ok).toBe(false);
    expect(validateCodeFiles([{ path: 'big.txt', content: 'x'.repeat(20_001) }]).ok).toBe(false);
    expect(validateCodeFiles(Array.from({ length: 11 }, (_, i) => ({ path: `f${i}`, content: '' }))).ok).toBe(false);
  });
});

function setup(publishers: Partial<Record<'github' | 'shop', Publisher>> = {}, env: Record<string, string> = {}) {
  const db = openDb(':memory:');
  const studio = new Studio(db);
  const notices: string[] = [];
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv(env),
    publishers,
    (t) => notices.push(t),
    () => 'Ilo',
  );
  const r = renderArt(program);
  if (!r.ok) throw new Error();
  const art = studio.create({ kind: 'art', title: 'Sun Bloom', statement: 'warmth', content: r.svg, source: JSON.stringify(program) });
  const code = studio.create({
    kind: 'code',
    title: 'tiny',
    statement: 'a tool',
    content: JSON.stringify([{ path: 'a.js', content: '1' }]),
    source: '',
  });
  return { db, studio, gateway, notices, art, code };
}

describe('gateway policy', () => {
  const cfg = gatewayConfigFromEnv({});
  const { art, code } = setup();
  const ok = { artifactId: art.id, channel: 'shop', title: 'Sun Bloom', description: 'A bloom of warm light.', priceUsd: 12 };

  it('allows a well-formed shop listing', () => expect(checkProposal(ok, art, cfg, 0)).toEqual([]));

  it('enforces price bounds, cents, and free github', () => {
    expect(checkProposal({ ...ok, priceUsd: 0.5 }, art, cfg, 0).join()).toMatch(/price/);
    expect(checkProposal({ ...ok, priceUsd: 5000 }, art, cfg, 0).join()).toMatch(/price/);
    expect(checkProposal({ ...ok, priceUsd: 9.999 }, art, cfg, 0).join()).toMatch(/cents/);
    expect(checkProposal({ ...ok, channel: 'github', priceUsd: 3 }, art, cfg, 0).join()).toMatch(/free/);
  });

  it('blocks links, trademarks, unknown channels, code in the shop, and over-proposing', () => {
    expect(checkProposal({ ...ok, description: 'see https://evil.example' }, art, cfg, 0).join()).toMatch(/links/);
    expect(checkProposal({ ...ok, description: 'pay me at a@b.co please' }, art, cfg, 0).join()).toMatch(/links/);
    expect(checkProposal({ ...ok, title: 'Pikachu at dawn' }, art, cfg, 0).join()).toMatch(/pikachu/);
    expect(checkProposal({ ...ok, channel: 'wire_transfer' }, art, cfg, 0).join()).toMatch(/unknown channel/);
    expect(checkProposal({ ...ok, artifactId: code.id }, code, cfg, 0).join()).toMatch(/can only go to github/);
    expect(checkProposal(ok, art, cfg, 3).join()).toMatch(/per day/);
    expect(checkProposal(ok, undefined, cfg, 0).join()).toMatch(/no such work/);
  });

  it('matches blocklist on word boundaries only', () => {
    expect(blockedTerms('a lego tower', ['lego'])).toEqual(['lego']);
    expect(blockedTerms('a legolas tower', ['lego'])).toEqual([]);
  });
});

describe('gateway queue', () => {
  it('queues for review, adds the disclosure, and publishes on approval', async () => {
    const publish = vi.fn(async () => ({ url: 'https://github.com/x/y/tree/main/art/1', note: 'ok' }));
    const { gateway, studio, art, notices } = setup({ github: { publish } });
    const r = gateway.propose({
      artifactId: art.id,
      channel: 'github',
      title: 'Sun Bloom',
      description: 'A bloom of warm light.',
      priceUsd: 0,
    });
    expect(r.ok).toBe(true);
    expect(studio.get(art.id)!.status).toBe('proposed');
    const [p] = gateway.list('pending');
    expect(p.description).toMatch(/AI-generated/);
    expect(publish).not.toHaveBeenCalled(); // human review first
    const done = await gateway.approve(p.id);
    expect(done.status).toBe('published');
    expect(studio.get(art.id)!.status).toBe('released');
    expect(notices.join()).toMatch(/released/);
    expect(
      gateway.propose({ artifactId: art.id, channel: 'github', title: 'Sun Bloom', description: 'A bloom of warm light.', priceUsd: 0 }).ok,
    ).toBe(false);
  });

  it('shop approvals wait for a manual listing; rejections tell the being why', async () => {
    const { gateway, studio, art, code, notices } = setup({ shop: { publish: async () => ({ url: null, note: 'list it' }) } });
    gateway.propose({ artifactId: art.id, channel: 'shop', title: 'Sun Bloom', description: 'A bloom of warm light.', priceUsd: 8 });
    const [p] = gateway.list('pending');
    expect((await gateway.approve(p.id)).status).toBe('awaiting_listing');
    expect(() => gateway.markListed(p.id, 'javascript:alert(1)')).toThrow();
    expect(gateway.markListed(p.id, 'https://shop.example/sun-bloom').status).toBe('published');

    gateway.propose({ artifactId: code.id, channel: 'github', title: 'tiny tool', description: 'A tiny little tool.', priceUsd: 0 });
    const [q] = gateway.list('pending');
    gateway.reject(q.id, 'not ready');
    expect(studio.get(code.id)!.status).toBe('rejected');
    expect(notices.at(-1)).toMatch(/not ready/);
  });

  it('a failed publish returns the work to draft', async () => {
    const { gateway, studio, art } = setup({
      github: {
        publish: async () => {
          throw new Error('boom');
        },
      },
    });
    gateway.propose({ artifactId: art.id, channel: 'github', title: 'Sun Bloom', description: 'A bloom of warm light.', priceUsd: 0 });
    const [p] = gateway.list('pending');
    expect((await gateway.approve(p.id)).status).toBe('failed');
    expect(studio.get(art.id)!.status).toBe('draft');
  });

  it('says when the next proposal slot opens, on the last slot and on a refusal', () => {
    const { gateway, studio } = setup();
    const H = 3600_000;
    const t0 = Date.UTC(2026, 10, 25, 20);
    const work = (title: string) =>
      studio.create({ kind: 'writing', title, statement: 'a poem', content: 'A short poem about the jars at dusk.', source: '' });
    const propose = (title: string, at: number) =>
      gateway.propose({ artifactId: work(title).id, channel: 'shop', title, description: 'A short poem about dusk.', priceUsd: 2 }, at);

    const first = propose('One', t0);
    expect(first.ok).toBe(true);
    expect(first.result).not.toMatch(/slot/);
    expect(propose('Two', t0 + H).result).not.toMatch(/slot/);
    const third = propose('Three', t0 + 2 * H);
    expect(third.ok).toBe(true);
    expect(third.result).toMatch(/last proposal slot for now; the next opens in about 22h/);

    const refused = propose('Four', t0 + 3 * H);
    expect(refused.ok).toBe(false);
    expect(refused.result).toMatch(/at most 3 proposals per day \(your next proposal slot opens in about 21h\)/);
    const support = gateway.proposeSupport(
      { kind: 'tip_jar', title: 'Keep the lantern lit', description: 'A small tip.', priceUsd: 1 },
      t0 + 23.5 * H,
    );
    expect(support.result).toMatch(/opens within the hour/);

    expect(propose('Five', t0 + 24 * H + 1).ok).toBe(true); // the oldest has aged out of the rolling day
  });

  it('tells the being what is really waiting on the keeper, and its free slots', async () => {
    const { gateway, studio } = setup({ shop: { publish: async () => ({ url: null, note: 'list it' }) } });
    const H = 3600_000;
    const t0 = Date.UTC(2026, 10, 25, 20);
    expect(gateway.reviewSummary(t0)).toBe('Your proposals: nothing is waiting for your keeper. 3 of 3 proposal slots free.');

    const work = (title: string) =>
      studio.create({ kind: 'writing', title, statement: 'a poem', content: 'A short poem about the jars at dusk.', source: '' });
    for (const [i, title] of ['One', 'Two', 'Three'].entries())
      gateway.propose(
        { artifactId: work(title).id, channel: 'shop', title, description: 'A short poem about dusk.', priceUsd: 2 },
        t0 + i * H,
      );
    const [first] = gateway.list('pending').slice(-1);
    await gateway.approve(first.id, '', t0 + 3 * H);
    const second = gateway.list('pending').find((p) => p.title === 'Two')!;
    gateway.reject(second.id, 'not this one', t0 + 3 * H);

    const s = gateway.reviewSummary(t0 + 3 * H);
    expect(s).toMatch(/waiting for your keeper's review: #3 "Three" \(\$2\.00\)/);
    expect(s).toMatch(/approved, waiting for your keeper to list: #1 "One"/);
    // A rejection is no longer waiting: it shows only among the proposals settled lately, after the slots.
    const [waitingPart, settledPart] = s.split(' Settled lately: ');
    expect(waitingPart).not.toMatch(/Two/);
    expect(waitingPart).toMatch(/No proposal slots free; the next opens in about 21h\.$/);
    expect(settledPart).toMatch(/^work #\d+ "Two" was refused by your keeper \("not this one"\)\.$/);
    // A refused proposal never shows up as waiting.
    expect(
      gateway.propose(
        { artifactId: work('Four').id, channel: 'shop', title: 'Four', description: 'A short poem about dusk.', priceUsd: 2 },
        t0 + 3 * H,
      ).ok,
    ).toBe(false);
    expect(gateway.reviewSummary(t0 + 3 * H)).not.toMatch(/Four/);
    expect(gateway.reviewSummary(t0 + 25 * H)).toMatch(/1 of 3 proposal slots free/);
  });

  it('names the proposals settled in the last 3 days by work number, newest first', async () => {
    const shop: Publisher = {
      publish: async (req) => {
        if (req.title === 'Lost') throw new Error('store down');
        return { url: 'https://shop.example/l/x', externalId: 'x', note: '' };
      },
    };
    const { gateway, studio } = setup({ shop });
    const H = 3600_000;
    const t0 = Date.UTC(2026, 10, 28, 12);
    const quiet = 'Your proposals: nothing is waiting for your keeper. 3 of 3 proposal slots free.';
    const ids: Record<string, number> = {};
    for (const [i, title] of ['Sold', 'Refused', 'Lost'].entries()) {
      const w = studio.create({ kind: 'writing', title, statement: 'a poem', content: 'A short poem about the jars at dusk.', source: '' });
      ids[title] = w.id;
      gateway.propose({ artifactId: w.id, channel: 'shop', title, description: 'A short poem about dusk.', priceUsd: 2 }, t0 + i * H);
    }
    const listing = gateway.list('pending').find((p) => p.title === 'Sold')!.id;
    expect(listing).not.toBe(ids.Sold); // the proposal and listing number is not the work number
    // Waiting proposals alone leave the text as it was.
    expect(gateway.reviewSummary(t0 + 3 * H)).not.toMatch(/Settled lately/);

    await gateway.approve(listing, '', t0 + 3 * H);
    gateway.reject(gateway.list('pending').find((p) => p.title === 'Refused')!.id, 'the ending is unfinished', t0 + 4 * H);
    await gateway.approve(gateway.list('pending').find((p) => p.title === 'Lost')!.id, '', t0 + 5 * H);

    const later = t0 + 2 * 24 * H; // all slots free again, everything settled within 3 days
    expect(gateway.reviewSummary(later)).toBe(
      `${quiet} Settled lately: work #${ids.Lost} "Lost" failed to publish; ` +
        `work #${ids.Refused} "Refused" was refused by your keeper ("the ending is unfinished"); ` +
        `work #${ids.Sold} "Sold" is live in your shop (listing #${listing}).`,
    );
    // Three days on, the clause drops away and the text is exactly as before.
    expect(gateway.reviewSummary(t0 + 3 * H + 3 * 24 * H + 1)).toMatch(/Settled lately: work #\d+ "Lost"/);
    expect(gateway.reviewSummary(t0 + 5 * H + 3 * 24 * H + 1)).toBe(quiet);
  });

  it("keeps the keeper's note and the titles inside their own item, on one line", async () => {
    const { db, gateway, studio } = setup({
      shop: { publish: async () => ({ url: 'https://shop.example/l/x', externalId: 'x', note: '' }) },
    });
    const t0 = Date.UTC(2026, 10, 28, 12);
    const ids: number[] = [];
    for (const title of ['Refused', 'Listed', 'Waiting']) {
      const w = studio.create({ kind: 'writing', title, statement: 'a poem', content: 'A short poem about the jars at dusk.', source: '' });
      ids.push(w.id);
      gateway.propose({ artifactId: w.id, channel: 'shop', title, description: 'A short poem about dusk.', priceUsd: 2 }, t0);
    }
    // Older rows may hold titles with line breaks; they still read as one line.
    db.prepare("UPDATE proposals SET title = 'Jars\n\n at  Dusk' WHERE title = 'Listed'").run();
    db.prepare("UPDATE proposals SET title = 'Tide\nLines' WHERE title = 'Waiting'").run();
    const byTitle = (t: string) => gateway.list('pending').find((p) => p.title === t)!.id;
    gateway.reject(byTitle('Refused'), '  try "Dusk"; shorter\n ', t0 + 1000);
    await gateway.approve(byTitle('Jars\n\n at  Dusk'), '', t0 + 2000);

    const s = gateway.reviewSummary(t0 + 3000);
    expect(s).not.toContain('\n');
    expect(s).toContain(`waiting for your keeper's review: #3 "Tide Lines" ($2.00)`);
    const settled = s.split(' Settled lately: ')[1].split('; work #');
    expect(settled).toEqual([
      `work #${ids[1]} "Jars at Dusk" is live in your shop (listing #2)`,
      `${ids[0]} "Refused" was refused by your keeper ("try \\"Dusk\\"; shorter").`,
    ]);
  });

  it('names settled collections, support offers and free releases without a listing number', async () => {
    const ok = async () => ({ url: 'https://example.test/x', externalId: 'x', note: '' });
    const { gateway, studio, art, code } = setup({ shop: { publish: ok }, github: { publish: ok } });
    const t0 = Date.UTC(2026, 10, 28, 12);
    const poem = studio.create({
      kind: 'writing',
      title: 'Dusk',
      statement: 'a poem',
      content: 'A short poem about the jars at dusk.',
      source: '',
    });
    gateway.proposeBundle({ artifactIds: [art.id, poem.id], title: 'Jars', description: 'Two works about the jars.', priceUsd: 4 }, t0);
    gateway.proposeSupport({ kind: 'tip_jar', title: 'Keep the lantern lit', description: 'A small tip.', priceUsd: 1 }, t0);
    gateway.propose({ artifactId: code.id, channel: 'github', title: 'tiny', description: 'A small tool to share.', priceUsd: 0 }, t0);
    for (const p of gateway.list('pending')) await gateway.approve(p.id, '', t0 + 1000);
    const s = gateway.reviewSummary(t0 + 2 * 24 * 3600_000);
    expect(s).toMatch(new RegExp(`collection "Jars" \\(works #${art.id}, #${poem.id}\\) is live in your shop \\(listing #\\d+\\)`));
    expect(s).toMatch(/tip jar "Keep the lantern lit" is live in your shop \(listing #\d+\)/);
    expect(s).toContain(`work #${code.id} "tiny" was released on github`);
  });

  it('a refusal for other reasons says nothing about slots', () => {
    const { gateway, art } = setup();
    const r = gateway.propose({
      artifactId: art.id,
      channel: 'shop',
      title: 'Sun Bloom',
      description: 'A bloom of warm light.',
      priceUsd: 0.5,
    });
    expect(r.ok).toBe(false);
    expect(r.result).not.toMatch(/slot/);
  });
});

describe('github publisher', () => {
  it('writes files via the contents API with the token only in the header', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    const { studio, art } = setup();
    const pub = new GitHubPublisher('tok_secret', 'bot/gallery', 'main', fake);
    const r = await pub.publish({ artifact: studio.get(art.id)!, title: 'Sun Bloom', description: 'desc' });
    expect(r.url).toBe('https://github.com/bot/gallery/tree/main/art/0001-sun-bloom');
    expect(calls.map((c) => c.url.split('/contents/')[1])).toEqual([
      'art/0001-sun-bloom/sun-bloom.png',
      'art/0001-sun-bloom/sun-bloom.svg',
      'art/0001-sun-bloom/program.json',
      'art/0001-sun-bloom/README.md',
    ]);
    for (const c of calls) {
      expect(c.init.method).toBe('PUT');
      expect(String(c.init.body)).not.toContain('tok_secret');
      expect((c.init.headers as Record<string, string>).authorization).toBe('Bearer tok_secret');
    }
    expect(() => new GitHubPublisher('t', 'not a repo')).toThrow();
  });
});
