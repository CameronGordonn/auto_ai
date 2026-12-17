import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import type { PublishInput, Publisher } from '../server/src/gateway/github';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import {
  BlueskyClient,
  MastodonClient,
  SocialGateway,
  type IncomingMention,
  type Platform,
  type PostImage,
  type SocialClient,
} from '../server/src/gateway/social';
import {
  checkPost,
  MAX_POSTS_PER_DAY,
  MIN_POST_GAP_MS,
  nextPostAt,
  roughWait,
  type PostHistory,
} from '../server/src/gateway/social/policy';
import { socialNote } from '../server/src/brain/prompt';
import { renderArt } from '../server/src/studio/art';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { World } from '../server/src/world/world';

const DAY = 86400_000;
const NOW = 1_800_000_000_000;
const BLOCK = gatewayConfigFromEnv({}).blocklist;
const fresh: PostHistory = { postsToday: 0, lastPostAt: null, postTimesToday: [], repliesToday: 0, lastAskAt: null, recentTexts: [] };
const post = (text: string, more: Partial<Parameters<typeof checkPost>[0]> = {}, h: Partial<PostHistory> = {}, now = NOW) =>
  checkPost({ text, platform: 'bluesky', reply: false, link: 'none', extraChars: 0, ...more }, { ...fresh, ...h }, BLOCK, now);

describe('keeper support in the ledger', () => {
  it('adds to the balance without counting as earned income', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, { startUsd: 1, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, NOW - DAY);
    ledger.credit(2, 'sale: x', NOW - 1000);
    ledger.support(8.74, 'monthly support', NOW);
    const s = ledger.status(NOW);
    expect(s.balance).toBeCloseTo(11.74);
    expect(s.incomeLast7d).toBeCloseTo(2);
    expect(ledger.lastSupport()).toEqual({ at: NOW, amount: 8.74 });
    expect(() => ledger.support(0, 'x')).toThrow();
  });
});

class FakeShop implements Publisher {
  published: PublishInput[] = [];
  async publish(p: PublishInput) {
    this.published.push(p);
    return { url: `https://ilo.gumroad.example/l/${this.published.length}`, note: 'listed', externalId: `prod-${this.published.length}` };
  }
}

describe('the keeper opens a tip jar', () => {
  it('goes through the same rules, is never auto-approved behind the keeper, and gives a donate link', async () => {
    const db = openDb(':memory:');
    const shop = new FakeShop();
    const gateway = new Gateway(
      db,
      new Studio(db),
      gatewayConfigFromEnv({ GATEWAY_AUTO_APPROVE: 'shop' }),
      { shop },
      () => {},
      () => 'Ilo',
    );
    expect(gateway.supportLink()).toBeNull();
    const bad = gateway.proposeSupport(
      { kind: 'tip_jar', title: 'Tips', description: 'Exclusive rewards for every tipper!', priceUsd: 1 },
      NOW,
      { byKeeper: true },
    );
    expect(bad.ok).toBe(false);
    const r = gateway.proposeSupport(
      { kind: 'tip_jar', title: 'Keep Ilo thinking', description: 'A small gift keeps it thinking a little longer.', priceUsd: 1 },
      NOW,
      { byKeeper: true },
    );
    expect(r.ok).toBe(true);
    expect(gateway.get(r.id!)!.status).toBe('pending'); // not auto-approved; the endpoint approves it itself
    const p = await gateway.approve(r.id!, 'your keeper opened this for you');
    expect(p.status).toBe('published');
    expect(shop.published[0].kind).toBe('tip_jar');
    expect(p.description).toMatch(/gift, not an investment/);
    expect(gateway.supportLink()).toBe(p.url);
    expect(gateway.shopLink()).toBe('https://ilo.gumroad.example');
    expect(
      gateway.proposeSupport({ kind: 'tip_jar', title: 'Another jar', description: 'One more jar for the road.', priceUsd: 1 }, NOW, {
        byKeeper: true,
      }).ok,
    ).toBe(false);
  });
});

describe('post rules', () => {
  it('accepts an ordinary post', () => {
    expect(post('The tide went out further than I have ever seen. I walked where the water was.')).toEqual([]);
  });
  it('enforces each platform length, counting the link the gateway adds', () => {
    expect(post('a'.repeat(300))).toEqual([]);
    expect(post('a'.repeat(301)).join()).toMatch(/too long for Bluesky/);
    expect(post('a'.repeat(280), { extraChars: 31 }).join()).toMatch(/the link takes the rest/);
    expect(post('a'.repeat(450), { platform: 'mastodon' })).toEqual([]);
  });
  it('keeps links, contacts, mentions, bait and promises out of the text', () => {
    expect(post('see example.com today').join()).toMatch(/no links/);
    expect(post('write to me at ilo@example.com').join()).toMatch(/no links/);
    expect(post('hey @someone look').join()).toMatch(/no @mentions/);
    expect(post('#a #b #c #d').join()).toMatch(/hashtags/);
    expect(post('#a #b #c and c#sharp').join()).not.toMatch(/hashtags/);
    expect(post('follow for follow! giveaway time').join()).toMatch(/engagement bait/);
    expect(post('Support me and get exclusive rewards').join()).toMatch(/promise/);
    expect(post('A new Pokemon drawing').join()).toMatch(/cannot be published/);
    expect(post('zero​width').join()).toMatch(/invisible/);
  });
  it('limits how often it posts, and asking for money to once a week', () => {
    expect(post('hello again', {}, { postsToday: MAX_POSTS_PER_DAY }).join()).toMatch(/at most 3 posts a day/);
    expect(post('hello again', {}, { lastPostAt: NOW - MIN_POST_GAP_MS + 30 * 60_000 }).join()).toMatch(/wait about 30 min/);
    expect(post('hello again', {}, { lastPostAt: NOW - MIN_POST_GAP_MS })).toEqual([]);
    expect(post('If you like my work, my tip jar is open.', { link: 'tip_jar' }, { lastAskAt: NOW - 3 * DAY }).join()).toMatch(
      /once a week/,
    );
    expect(post('If you like my work, my tip jar is open.', { link: 'tip_jar' }, { lastAskAt: NOW - 8 * DAY })).toEqual([]);
    expect(post('Same words', {}, { recentTexts: ['same   WORDS'] }).join()).toMatch(/already posted/);
  });
  it('says when there is room to post again (#238)', () => {
    const H = 3600_000;
    const full = { postsToday: 3, postTimesToday: [NOW - 19 * H, NOW - 10 * H, NOW - 3 * H], lastPostAt: NOW - 3 * H };
    expect(nextPostAt(full, NOW)).toBe(NOW + 5 * H); // the oldest leaves the 24-hour window
    expect(post('hello again', {}, full).join()).toMatch(/at most 3 posts a day on Bluesky; room again in about 5 h/);
    expect(nextPostAt({ postsToday: 1, postTimesToday: [NOW - 80 * 60_000], lastPostAt: NOW - 80 * 60_000 }, NOW)).toBe(NOW + 40 * 60_000);
    expect(nextPostAt({ postsToday: 1, postTimesToday: [NOW - 5 * H], lastPostAt: NOW - 5 * H }, NOW)).toBe(NOW);
    expect(nextPostAt(fresh, NOW)).toBe(NOW);
    // The gap still applies when the window has just opened up.
    const justOpened = { postsToday: 3, postTimesToday: [NOW - 23.5 * H, NOW - 2 * H, NOW - H], lastPostAt: NOW - H };
    expect(nextPostAt(justOpened, NOW)).toBe(NOW + H);
    expect(roughWait(40 * 60_000)).toBe('40 min');
    expect(roughWait(5 * H)).toBe('5 h');
  });
  it('never asks for money in replies', () => {
    expect(post('Thank you! Please donate if you can.', { reply: true }).join()).toMatch(/in replies/);
    expect(post('Thank you, that means a lot.', { reply: true })).toEqual([]);
    expect(post('Thanks!', { reply: true }, { repliesToday: 10 }).join()).toMatch(/10 replies a day/);
  });
});

class FakeClient implements SocialClient {
  posts: Array<{ text: string; opts: Parameters<SocialClient['post']>[1] }> = [];
  deleted: string[] = [];
  inbox: IncomingMention[] = [];
  fail = false;
  constructor(
    readonly platform: Platform,
    readonly handle: string,
  ) {}
  async post(text: string, opts?: Parameters<SocialClient['post']>[1]) {
    if (this.fail) throw new Error('HTTP 500');
    this.posts.push({ text, opts });
    return { id: `p${this.posts.length}`, url: `https://${this.platform}.example/p${this.posts.length}` };
  }
  async delete(id: string) {
    this.deleted.push(id);
  }
  async mentions(since: string | null) {
    const items = this.inbox.filter((m) => !since || m.at > Number(since));
    const cursor = this.inbox.length ? String(Math.max(...this.inbox.map((m) => m.at))) : since;
    return { items, cursor };
  }
  async followers() {
    return 42;
  }
}

function setup(
  clients: SocialClient[] = [new FakeClient('bluesky', 'ilo.bsky.social'), new FakeClient('mastodon', 'ilo@mastodon.example')],
) {
  const db = openDb(':memory:');
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: NOW - 2 * DAY, formHistory: [] };
  const studio = new Studio(db);
  const notices: string[] = [];
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    (t) => notices.push(t),
    () => 'Ilo',
  );
  const images: string[] = [];
  const social = new SocialGateway(db, clients, {
    studio,
    notify: (t) => notices.push(t),
    blocklist: BLOCK,
    linkFor: (t, id) =>
      t === 'world' ? `https://murmel.example${id ? `/work/${id}` : ''}` : t === 'shop' ? 'https://shop.example/l/x' : null,
    siteOrigin: 'https://murmel.example',
    image: (a): PostImage => {
      images.push(a.title);
      return { png: Buffer.alloc(10), width: 10, height: 10, alt: a.title };
    },
  });
  const memory = new Memory(db);
  const act = (name: string, input: Record<string, unknown>, now = NOW) =>
    executeAction({ world, memory, studio, gateway, abilities: new AbilityBook(db, () => {}), social, now }, { name, input });
  const settle = () => Promise.all([...social.sending]);
  return { db, world, studio, social, notices, images, act, settle, clients: clients as FakeClient[] };
}

describe('social gateway', () => {
  it('posts to every account automatically when the rules pass, with the link and image the gateway adds', async () => {
    const { act, settle, clients, social, studio, images } = setup();
    const r = renderArt({ background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] });
    if (!r.ok) throw new Error(r.error);
    const art = studio.create({ kind: 'art', title: 'Sun Bloom', statement: 'warm', content: r.svg, source: '{}' }, NOW);
    const res = act('post_update', { text: 'I painted the morning.', artifact_id: art.id, link: 'world' });
    expect(res).toEqual({ ok: true, result: 'posting to Bluesky and Mastodon' });
    await settle();
    // Links to the island say which platform they came from, so arrivals can be counted.
    expect(clients[0].posts[0]).toMatchObject({
      text: 'I painted the morning.',
      opts: { link: `https://murmel.example/work/${art.id}?via=bluesky` },
    });
    expect(clients[1].posts[0].opts?.link).toBe(`https://murmel.example/work/${art.id}?via=mastodon`);
    expect(clients[0].posts[0].opts?.image).toBeTruthy();
    expect(images).toEqual(['Sun Bloom']);
    const rows = social.recent();
    expect(rows.map((p) => p.status)).toEqual(['posted', 'posted']);
    expect(rows[0].url).toMatch(/^https:\/\//);
  });

  it('pins only artworks, always linking to the work, with the link and title kept out of the words (#76)', async () => {
    const { act, settle, clients, studio } = setup([new FakeClient('bluesky', 'ilo.bsky.social'), new FakeClient('pinterest', 'ilo')]);
    const r = renderArt({ background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] });
    if (!r.ok) throw new Error(r.error);
    const art = studio.create({ kind: 'art', title: 'Sun Bloom', statement: 'warm', content: r.svg, source: '{}' }, NOW);
    // Words alone can't be a Pin: the other account still gets them.
    expect(act('post_update', { text: 'just a thought' }).result).toBe(
      'posting to Bluesky (not to Pinterest: every post there is one of your artworks; choose one with artifact_id)',
    );
    expect(act('post_update', { text: 'just a thought', platforms: ['pinterest'] }).ok).toBe(false);
    // 700 characters: too long for Bluesky, fine for a Pin, whose link is a field of its own.
    const long = `${'a quiet morning, '.repeat(41)}light.`;
    const res = act('post_update', { text: long, artifact_id: art.id }, NOW + 3 * 3600_000);
    expect(res.result).toMatch(/^posting to Pinterest \(not to Bluesky: /);
    await settle();
    const pin = clients[1].posts[0]!;
    expect(pin.text).toBe(long);
    expect(pin.opts).toMatchObject({ link: `https://murmel.example/work/${art.id}?via=pinterest`, title: 'Sun Bloom' });
    expect(pin.opts?.image).toBeTruthy();
  });

  it('gives a link to the island a preview card, but not a post with a picture or a shop link', async () => {
    const db = openDb(':memory:');
    const studio = new Studio(db);
    const client = new FakeClient('bluesky', 'ilo.bsky.social');
    const asked: Array<number | undefined> = [];
    const social = new SocialGateway(db, [client], {
      studio,
      notify: () => {},
      blocklist: BLOCK,
      linkFor: (t, id) => (t === 'world' ? `https://murmel.example${id ? `/work/${id}` : ''}` : 'https://murmel.example/go/x'),
      siteOrigin: 'https://murmel.example',
      image: (): PostImage => ({ png: Buffer.alloc(10), width: 10, height: 10, alt: 'art' }),
      card: (a) => (asked.push(a?.id), { title: a ? `${a.title}, by Ilo` : 'Ilo', description: 'words' }),
    });
    const poem = studio.create({ kind: 'writing', title: 'Tide Song', statement: 's', content: 'the tide', source: 'poem' }, NOW);
    const r = renderArt({ background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] });
    if (!r.ok) throw new Error(r.error);
    const art = studio.create({ kind: 'art', title: 'Sun Bloom', statement: 'warm', content: r.svg, source: '{}' }, NOW);
    const hour = 3600_000;
    expect(social.post({ text: 'A new poem.', artifactId: poem.id, link: 'world' }, NOW).ok).toBe(true);
    expect(social.post({ text: 'Come and see.', link: 'world' }, NOW + 3 * hour).ok).toBe(true);
    expect(social.post({ text: 'A painting.', artifactId: art.id, link: 'world' }, NOW + 6 * hour).ok).toBe(true);
    await Promise.all([...social.sending]);
    expect(social.post({ text: 'For sale now.', artifactId: poem.id, link: 'shop' }, NOW + 25 * hour).ok).toBe(true);
    await Promise.all([...social.sending]);
    expect(client.posts.map((p) => p.opts?.card?.title)).toEqual(['Tide Song, by Ilo', 'Ilo', undefined, undefined]);
    expect(asked).toEqual([poem.id, undefined]);
  });

  it('refuses without accounts, when paused, with a missing link, or to an unknown platform', () => {
    const none = setup([]);
    expect(none.act('post_update', { text: 'hello world' }).result).toMatch(/no social accounts/);
    const { act, social, notices } = setup();
    expect(act('post_update', { text: 'hello world', link: 'tip_jar' }).result).toMatch(/no tip jar/);
    expect(act('post_update', { text: 'hello world', platforms: ['x'] }).result).toMatch(/no account on x/);
    social.setPaused(true);
    expect(notices.at(-1)).toMatch(/paused/);
    expect(act('post_update', { text: 'hello world' }).result).toMatch(/paused/);
  });

  it('counts per platform: a later post can go to one account and not the other', async () => {
    const { act, settle } = setup();
    expect(act('post_update', { text: 'first light', platforms: ['bluesky'] }).ok).toBe(true);
    await settle();
    const r = act('post_update', { text: 'second light' }, NOW + 60_000);
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/^posting to Mastodon \(not to Bluesky: you posted on Bluesky recently/);
  });

  it('a failed post still counts toward the limits and tells the being', async () => {
    const { act, settle, clients, notices, social } = setup();
    clients[0].fail = true;
    act('post_update', { text: 'into the void', platforms: ['bluesky'] });
    await settle();
    expect(social.recent()[0].status).toBe('failed');
    expect(notices.at(-1)).toMatch(/did not go through/);
    expect(act('post_update', { text: 'into the void again', platforms: ['bluesky'] }, NOW + 1000).ok).toBe(true); // failed ones don't block the gap
  });

  it('takes in mentions once, skips the backlog on the first poll, caps each poll, and allows one reply per mention', async () => {
    const { social, act, settle, clients } = setup();
    const bsky = clients[0];
    const m = (i: number): IncomingMention => ({
      platform: 'bluesky',
      externalId: `at://x/${i}`,
      author: `p${i}.bsky.social`,
      text: `hello ${i}`,
      at: NOW + i,
      kind: 'mention',
      ref: { parent: { uri: `at://x/${i}`, cid: 'c' } },
    });
    bsky.inbox.push(m(0));
    expect((await social.poll(NOW)).delivered).toEqual([]); // backlog before it joined is not delivered
    for (let i = 1; i <= 7; i++) bsky.inbox.push(m(i));
    const { delivered, skipped } = await social.poll(NOW + 100);
    expect(delivered).toHaveLength(5);
    expect(skipped).toBe(2);
    expect(delivered[0].author).toBe('p7.bsky.social');
    expect((await social.poll(NOW + 200)).delivered).toEqual([]); // nothing repeats
    const id = delivered[0].id;
    expect(act('reply_to_mention', { mention_id: id, text: 'Hello back! Please donate.' }).result).toMatch(/in replies/);
    expect(act('reply_to_mention', { mention_id: id, text: 'Hello back from the island.' }).ok).toBe(true);
    expect(act('reply_to_mention', { mention_id: id, text: 'Hello again.' }).result).toMatch(/already replied/);
    await settle();
    expect(bsky.posts[0].opts?.replyTo?.ref).toEqual({ parent: { uri: 'at://x/7', cid: 'c' } });
    expect(social.summary(NOW)).toMatch(/Bluesky @ilo\.bsky\.social \(42 followers, 0\/3 posts in the last 24 h\).*1\/10 replies today/);
  });

  it('puts when it can post next in its perception (#238)', async () => {
    const { social, settle } = setup();
    const H = 3600_000;
    for (const [i, at] of [NOW, NOW + 3 * H, NOW + 6 * H].entries()) {
      expect(social.post({ text: `a new piece ${i}`, platforms: ['bluesky'] }, at).ok).toBe(true);
      await settle();
    }
    expect(social.summary(NOW + 6 * H + 20 * 60_000)).toMatch(/Bluesky[^)]*3\/3 posts in the last 24 h, room again in about 18 h\)/);
    expect(social.summary(NOW + 6 * H + 20 * 60_000)).toMatch(/Mastodon[^)]*0\/3 posts in the last 24 h\)/);
    expect(social.summary(NOW + 25 * H)).toMatch(/Bluesky[^)]*2\/3 posts in the last 24 h\)/);
  });

  it('lets the keeper take a post down and tells the being why', async () => {
    const { social, act, settle, clients, notices } = setup();
    act('post_update', { text: 'a thought', platforms: ['mastodon'] });
    await settle();
    const p = social.recent()[0];
    const done = await social.remove(p.id, 'too sad for today');
    expect(done.status).toBe('deleted');
    expect(clients[1].deleted).toEqual(['p1']);
    expect(notices.at(-1)).toMatch(/took down your Mastodon post "a thought", saying: "too sad for today"\./);
    await expect(social.remove(p.id)).rejects.toThrow(/not a live post/);
    expect(social.publicAccounts()).toEqual([
      { platform: 'Bluesky', handle: 'ilo.bsky.social', url: 'https://bsky.app/profile/ilo.bsky.social' },
      { platform: 'Mastodon', handle: 'ilo@mastodon.example', url: 'https://mastodon.example/@ilo' },
    ]);
  });
});

/** Records requests and answers them from a script. */
function fakeFetch(routes: Array<[RegExp, (init: RequestInit | undefined, url: string) => Response]>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) return new Response('not found', { status: 404 });
    return hit[1](init, url);
  };
  return { fn, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('Bluesky client', () => {
  it('logs in, posts with a clickable link facet over the right bytes, and logs in again when the token expires', async () => {
    let logins = 0;
    let expired = true;
    const { fn, calls } = fakeFetch([
      [
        /createSession/,
        () => (logins++, json({ accessJwt: `a${logins}`, refreshJwt: 'r', did: 'did:plc:ilo', handle: 'ilo.bsky.social' })),
      ],
      [
        /createRecord/,
        () =>
          expired
            ? ((expired = false), json({ error: 'ExpiredToken', message: 'Token has expired' }, 400))
            : json({ uri: 'at://did:plc:ilo/app.bsky.feed.post/3abc', cid: 'c' }),
      ],
    ]);
    const c = new BlueskyClient('ilo.bsky.social', 'app-pass', 'https://bsky.test', fn);
    const r = await c.post('Morgen, café ☕', { link: 'https://murmel.example' });
    expect(r).toEqual({ id: '3abc', url: 'https://bsky.app/profile/ilo.bsky.social/post/3abc' });
    expect(logins).toBe(2);
    const body = JSON.parse(String(calls.at(-1)!.init!.body));
    expect(body.record.text).toBe('Morgen, café ☕\nhttps://murmel.example');
    const f = body.record.facets[0];
    expect(Buffer.from(body.record.text).subarray(f.index.byteStart, f.index.byteEnd).toString()).toBe('https://murmel.example');
    expect(calls.at(-1)!.init!.headers).toMatchObject({ authorization: 'Bearer a2' });
  });

  it('makes each hashtag a tag facet over the right bytes, next to the link (#278)', async () => {
    const { fn, calls } = fakeFetch([
      [/createSession/, () => json({ accessJwt: 'a', refreshJwt: 'r', did: 'did:plc:ilo', handle: 'ilo.bsky.social' })],
      [/createRecord/, () => json({ uri: 'at://did:plc:ilo/app.bsky.feed.post/3abc', cid: 'c' })],
    ]);
    const c = new BlueskyClient('ilo.bsky.social', 'app-pass', 'https://bsky.test', fn);
    await c.post('Frost on the jars ☕ #wintér #art_daily\n#2026 and a#nottag', { link: 'https://murmel.example' });
    const body = JSON.parse(String(calls.at(-1)!.init!.body));
    const bytes = Buffer.from(body.record.text);
    const tags = body.record.facets.filter((f: { features: Array<{ $type: string }> }) => f.features[0]!.$type.endsWith('#tag'));
    expect(tags.map((f: { features: Array<{ tag: string }> }) => f.features[0]!.tag)).toEqual(['wintér', 'art_daily']);
    expect(
      tags.map((f: { index: { byteStart: number; byteEnd: number } }) => bytes.subarray(f.index.byteStart, f.index.byteEnd).toString()),
    ).toEqual(['#wintér', '#art_daily']);
    expect(body.record.facets.some((f: { features: Array<{ $type: string }> }) => f.features[0]!.$type.endsWith('#link'))).toBe(true);
  });

  it('shows a link to the island as a card with its picture, and still posts the card if the picture fails', async () => {
    let uploads = 0;
    const { fn, calls } = fakeFetch([
      [/createSession/, () => json({ accessJwt: 'a', refreshJwt: 'r', did: 'did:plc:ilo', handle: 'ilo.bsky.social' })],
      [/uploadBlob/, () => (uploads++ === 0 ? json({ blob: { ref: 'thumb-1' } }) : json({ error: 'BlobTooLarge' }, 400))],
      [/createRecord/, () => json({ uri: 'at://did:plc:ilo/app.bsky.feed.post/3abc', cid: 'c' })],
    ]);
    const c = new BlueskyClient('ilo.bsky.social', 'app-pass', 'https://bsky.test', fn);
    const card = { title: 'Tide Song, by Ilo', description: 'A poem.', thumb: { data: Buffer.from('jpg'), mime: 'image/jpeg' as const } };
    await c.post('A new poem.', { link: 'https://murmel.example/work/3?via=bluesky', card });
    const upload = calls.find((x) => /uploadBlob/.test(x.url))!;
    expect(upload.init!.headers).toMatchObject({ 'content-type': 'image/jpeg' });
    let body = JSON.parse(String(calls.at(-1)!.init!.body));
    expect(body.record.embed).toEqual({
      $type: 'app.bsky.embed.external',
      external: {
        uri: 'https://murmel.example/work/3?via=bluesky',
        title: 'Tide Song, by Ilo',
        description: 'A poem.',
        thumb: { ref: 'thumb-1' },
      },
    });
    await c.post('Again.', { link: 'https://murmel.example/work/3?via=bluesky', card });
    body = JSON.parse(String(calls.at(-1)!.init!.body));
    expect(body.record.embed.external.thumb).toBeUndefined();
    expect(body.record.embed.external.title).toBe('Tide Song, by Ilo');
    // No link, no card.
    await c.post('Just words.', { card });
    expect(JSON.parse(String(calls.at(-1)!.init!.body)).record.embed).toBeUndefined();
  });

  it('reads only new mentions and replies from others', async () => {
    const { fn } = fakeFetch([
      [/createSession/, () => json({ accessJwt: 'a', refreshJwt: 'r', did: 'did:plc:ilo', handle: 'ilo.bsky.social' })],
      [
        /listNotifications/,
        () =>
          json({
            notifications: [
              {
                uri: 'at://u/2',
                cid: 'c2',
                reason: 'reply',
                indexedAt: '2027-01-01T00:00:02Z',
                author: { handle: 'sam.bsky.social', did: 'did:sam' },
                record: { text: 'lovely', reply: { root: { uri: 'at://r', cid: 'cr' }, parent: { uri: 'at://p', cid: 'cp' } } },
              },
              {
                uri: 'at://u/1',
                cid: 'c1',
                reason: 'like',
                indexedAt: '2027-01-01T00:00:01Z',
                author: { handle: 'kim.bsky.social', did: 'did:kim' },
                record: {},
              },
              {
                uri: 'at://u/0',
                cid: 'c0',
                reason: 'mention',
                indexedAt: '2026-12-31T00:00:00Z',
                author: { handle: 'old.bsky.social', did: 'did:old' },
                record: { text: 'old' },
              },
            ],
          }),
      ],
    ]);
    const c = new BlueskyClient('ilo.bsky.social', 'pw', 'https://bsky.test', fn);
    const r = await c.mentions('2027-01-01T00:00:00Z');
    expect(r.cursor).toBe('2027-01-01T00:00:02Z');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      author: 'sam.bsky.social',
      text: 'lovely',
      kind: 'reply',
      ref: { parent: { uri: 'at://u/2', cid: 'c2' }, root: { uri: 'at://r', cid: 'cr' } },
    });
  });
});

describe('Mastodon client', () => {
  it('posts with an idempotency key, replies name the person, and mentions come back as plain text', async () => {
    const { fn, calls } = fakeFetch([
      [/verify_credentials/, () => json({ id: '1', acct: 'ilo', followers_count: 3 })],
      [/\/api\/v1\/statuses$/, () => json({ id: '99', url: 'https://masto.test/@ilo/99' })],
      [
        /notifications/,
        () =>
          json([
            {
              id: '12',
              type: 'mention',
              created_at: '2027-01-01T00:00:00Z',
              account: { id: '5', acct: 'sam@else.social' },
              status: {
                id: '777',
                content: '<p><span class="h-card"><a href="x">@<span>ilo</span></a></span> hi &amp; welcome</p>',
                in_reply_to_account_id: '1',
              },
            },
          ]),
      ],
    ]);
    const c = new MastodonClient('https://masto.test/', 'tok', '', fn);
    const ms = await c.mentions('10');
    expect(c.handle).toBe('ilo@masto.test');
    expect(ms.cursor).toBe('12');
    expect(ms.items[0]).toMatchObject({ author: 'sam@else.social', text: 'hi & welcome', kind: 'reply', ref: { statusId: '777' } });
    expect(calls.find((x) => x.url.includes('notifications'))!.url).toContain('since_id=10');
    const r = await c.post('hello back', { replyTo: ms.items[0] });
    expect(r).toEqual({ id: '99', url: 'https://masto.test/@ilo/99' });
    const last = calls.at(-1)!;
    expect(JSON.parse(String(last.init!.body))).toMatchObject({
      status: '@sam@else.social hello back',
      in_reply_to_id: '777',
      visibility: 'public',
    });
    expect((last.init!.headers as Record<string, string>)['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('account setup', () => {
  it('labels the Bluesky profile as a bot, keeping its other fields, and only once', async () => {
    const puts: unknown[] = [];
    let labelled = false;
    const { fn } = fakeFetch([
      [/createSession/, () => json({ accessJwt: 'a', refreshJwt: 'r', did: 'did:plc:ilo', handle: 'ilo.bsky.social' })],
      [
        /getRecord/,
        () =>
          json({
            cid: 'cid1',
            value: {
              $type: 'app.bsky.actor.profile',
              displayName: 'Ilo',
              description: 'An AI',
              ...(labelled ? { labels: { values: [{ val: 'bot' }] } } : {}),
            },
          }),
      ],
      [/putRecord/, (init) => ((labelled = true), puts.push(JSON.parse(String(init!.body))), json({ uri: 'x', cid: 'cid2' }))],
    ]);
    const c = new BlueskyClient('ilo.bsky.social', 'pw', 'https://bsky.test', fn);
    await c.prepare();
    await c.prepare();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      swapRecord: 'cid1',
      record: {
        displayName: 'Ilo',
        description: 'An AI',
        labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'bot' }] },
      },
    });
  });

  it('accepts a bare Mastodon host and refuses the redirect URI', () => {
    expect(MastodonClient.fromEnv({ MASTODON_URL: 'mastodon.social', MASTODON_TOKEN: 't' })).not.toBeNull();
    const calls: string[] = [];
    const c = MastodonClient.fromEnv(
      { MASTODON_URL: 'https://mastodon.social/home', MASTODON_TOKEN: 't' },
      async (u) => (calls.push(u), json({ id: '1', acct: 'm', followers_count: 0 })),
    );
    void c!.followers();
    expect(calls[0]).toBe('https://mastodon.social/api/v1/accounts/verify_credentials');
    expect(MastodonClient.fromEnv({ MASTODON_URL: 'urn:ietf:wg:oauth:2.0:oob', MASTODON_TOKEN: 't' })).toBeNull();
    expect(MastodonClient.fromEnv({})).toBeNull();
  });
});

describe('mention moderation', () => {
  const mention = (i: number, author: string, text: string): IncomingMention => ({
    platform: 'bluesky',
    externalId: `at://x/m${i}`,
    author,
    text,
    at: NOW + i,
    kind: 'reply',
    url: `https://bsky.app/profile/${author}/post/m${i}`,
    ref: { parent: { uri: `at://x/m${i}`, cid: 'c' } },
  });

  it('keeps muted people and blocklisted words from the being, tells the keeper, and refuses replies to them', async () => {
    const held: string[] = [];
    const { social, act, clients, db } = setup();
    (social as unknown as { deps: { onHeld: (m: { author: string; held: string }) => void } }).deps.onHeld = (m) =>
      held.push(`${m.author}:${m.held}`);
    await social.poll(NOW); // first poll only sets the starting point
    social.setMuted('@Troll.bsky.social', true);
    clients[0].inbox.push(
      mention(1, 'troll.bsky.social', 'you are bad'),
      mention(2, 'kim.bsky.social', 'Is this Pokemon art?'),
      mention(3, 'sam.bsky.social', 'Lovely island'),
    );
    const { delivered } = await social.poll(NOW + 10);
    expect(delivered.map((m) => m.author)).toEqual(['sam.bsky.social']);
    expect(held).toEqual(['troll.bsky.social:muted', 'kim.bsky.social:blocked']);
    const all = social.recentMentions();
    expect(all.find((m) => m.author === 'troll.bsky.social')).toMatchObject({
      held: 'muted',
      text: 'you are bad',
      url: 'https://bsky.app/profile/troll.bsky.social/post/m1',
    });
    const trollId = all.find((m) => m.author === 'troll.bsky.social')!.id;
    expect(act('reply_to_mention', { mention_id: trollId, text: 'Hello there.' }).result).toMatch(/no such mention/);
    social.setMuted('sam.bsky.social', true);
    expect(act('reply_to_mention', { mention_id: delivered[0].id, text: 'Thank you.' }).result).toMatch(/muted/);
    expect(social.setMuted('sam.bsky.social', false)).toEqual(['troll.bsky.social']);
    expect(db).toBeTruthy();
  });

  it('public events name who and where with a link, never their words, and old events are scrubbed', async () => {
    const { mentionEvent } = await import('../server/src/gateway/social');
    const e = mentionEvent(
      { id: 4, platform: 'mastodon', author: 'sam@else.social', kind: 'reply', url: 'https://else.social/@sam/1' },
      'Ilo',
    );
    expect(e.text).toBe('@sam@else.social replied to Ilo on Mastodon.');
    expect(JSON.stringify(e.data)).not.toMatch(/said/);
    expect(e.data.url).toBe('https://else.social/@sam/1');

    const db = openDb(':memory:');
    db.prepare(
      "INSERT INTO events (at, type, actor, text, data) VALUES (1, 'social', 'visitor', '@x on Bluesky replied: rude words', ?)",
    ).run(JSON.stringify({ mentionId: 1, platform: 'Bluesky', author: 'x', said: 'rude words', kind: 'reply' }));
    new SocialGateway(db, [], { studio: new Studio(db), notify: () => {}, blocklist: BLOCK, linkFor: () => null });
    const row = db.prepare("SELECT text, data FROM events WHERE type = 'social'").get() as { text: string; data: string };
    expect(row.text).toBe('@x replied to it on Bluesky.');
    expect(row.text + row.data).not.toMatch(/rude/);
  });

  it('the being still reads the words in its perception', async () => {
    const { perception } = await import('../server/src/brain/prompt');
    const { world, db } = setup();
    const ledger = new Ledger(db, { startUsd: 5, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, NOW);
    const ev = {
      id: 1,
      at: NOW,
      type: 'social' as const,
      actor: 'visitor' as const,
      text: '@sam replied to Ilo on Bluesky.',
      data: { mentionId: 7, platform: 'Bluesky', author: 'sam', kind: 'reply' },
    };
    const text = perception({
      world,
      now: NOW,
      wallet: ledger.status(NOW),
      newEvents: [ev],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: [],
      mentionText: (id) => (id === 7 ? 'what does your island look like?' : undefined),
    });
    expect(text).toContain('[mention 7] On Bluesky, @sam replied to you: "what does your island look like?"');
  });
});

describe('what it is told about its accounts', () => {
  it('knows its accounts are labelled as an AI, stays honest, and is not told to repeat it in every post', () => {
    const note = socialNote(['Bluesky', 'Mastodon']);
    expect(note).toContain('labelled as automated');
    expect(note).toContain('Never pretend to be human');
    expect(note).toContain('tell them plainly that you are an AI');
    expect(note).toContain("you don't need to say it in every post");
    expect(socialNote([])).toBe('');
  });
});
