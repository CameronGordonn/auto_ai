// How its posts landed: the gateway reads likes, reposts and replies on the being's own posts of the past week (counts
// only, never who) and tells it in its perception, so it can see what reached people.
import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import {
  BlueskyClient,
  MastodonClient,
  SocialGateway,
  type Platform,
  type Reactions,
  type SocialClient,
} from '../server/src/gateway/social';
import { Studio } from '../server/src/studio/artifacts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

class Fake implements SocialClient {
  n = 0;
  asked: string[][] = [];
  heard = new Map<string, Reactions>();
  fail = false;
  constructor(readonly platform: Platform) {}
  readonly handle = 'murmel';
  async post() {
    this.n++;
    return { id: `p${this.n}`, url: `https://x.example/p${this.n}` };
  }
  async delete() {}
  async mentions() {
    return { items: [], cursor: 'c' };
  }
  async followers() {
    return 7;
  }
  async reactions(ids: string[]) {
    if (this.fail) throw new Error('HTTP 500');
    this.asked.push(ids);
    return new Map(ids.flatMap((id) => (this.heard.has(id) ? [[id, this.heard.get(id)!] as const] : [])));
  }
}

function setup() {
  const db = openDb(':memory:');
  const bsky = new Fake('bluesky');
  const social = new SocialGateway(db, [bsky], { studio: new Studio(db), notify: () => {}, blocklist: [], linkFor: () => null });
  const post = async (text: string, at: number) => {
    expect(social.post({ text, platforms: ['bluesky'] }, at).ok).toBe(true);
    await Promise.all([...social.sending]);
  };
  return { social, bsky, post, start: () => social.poll(NOW - 40 * DAY) }; // an account's first poll only sets its starting point
}

describe('how its posts landed', () => {
  it("reads its week's posts, at most every 6 hours, and tells it the totals and the one people took to most", async () => {
    const { social, bsky, post, start } = setup();
    await start();
    await post('An old one from last month.', NOW - 30 * DAY);
    await post('Frost on the jars this morning, and the light coming through them slowly.', NOW - 2 * DAY);
    await post('Rain on the cove.', NOW - 4 * HOUR);
    expect(social.summary(NOW)).not.toContain('past week'); // nothing heard yet
    bsky.heard.set('p2', { likes: 3, reposts: 1, replies: 0 });
    bsky.heard.set('p3', { likes: 1, reposts: 0, replies: 1 });
    bsky.heard.set('p1', { likes: 50, reposts: 9, replies: 9 }); // too old: not asked about

    await social.poll(NOW);
    expect(bsky.asked).toEqual([['p2', 'p3']]);
    expect(social.summary(NOW)).toContain(
      'Your 2 posts of the past week have had 4 likes, 1 repost and 1 reply. The one people took to most: "Frost on the jars this morning, and the light coming through…" (3 likes, 1 repost, 0 replies).',
    );

    await social.poll(NOW + HOUR);
    expect(bsky.asked).toHaveLength(1); // not again so soon
    bsky.heard.set('p3', { likes: 2, reposts: 0, replies: 1 });
    await social.poll(NOW + 7 * HOUR);
    expect(bsky.asked).toHaveLength(2);
    expect(social.summary(NOW + 7 * HOUR)).toContain('have had 5 likes');
  });

  it('says nothing new when nobody reacted, and keeps what it knew when a platform fails', async () => {
    const { social, bsky, post, start } = setup();
    await start();
    await post('Quiet morning.', NOW - HOUR);
    bsky.heard.set('p1', { likes: 0, reposts: 0, replies: 0 });
    await social.poll(NOW);
    const s = social.summary(NOW);
    expect(s).toContain('Your 1 post of the past week has had 0 likes, 0 reposts and 0 replies.');
    expect(s).not.toContain('took to most');
    bsky.fail = true;
    bsky.heard.set('p1', { likes: 9, reposts: 0, replies: 0 });
    await social.poll(NOW + 7 * HOUR);
    expect(social.summary(NOW + 7 * HOUR)).toContain('0 likes');
  });
});

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('reading reactions from the platforms', () => {
  it('Bluesky: asks for its own posts by address, 25 at a time, and counts quotes as reposts', async () => {
    const urls: string[] = [];
    const fn = async (url: string) => {
      urls.push(url);
      if (url.includes('createSession')) return json({ accessJwt: 'a', refreshJwt: 'r', did: 'did:plc:m', handle: 'm.bsky.social' });
      const uris = new URL(url).searchParams.getAll('uris');
      return json({
        posts: uris.map((uri, i) => ({ uri, likeCount: i, repostCount: 1, quoteCount: 2, replyCount: 0 })).filter((_, i) => i !== 1),
      });
    };
    const c = new BlueskyClient('m.bsky.social', 'pw', 'https://bsky.test', fn);
    const ids = Array.from({ length: 27 }, (_, i) => `rk${i}`);
    const got = await c.reactions(ids);
    const calls = urls.filter((u) => u.includes('getPosts'));
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]!).searchParams.getAll('uris')[0]).toBe('at://did:plc:m/app.bsky.feed.post/rk0');
    expect(new URL(calls[1]!).searchParams.getAll('uris')).toHaveLength(2);
    expect(got.get('rk0')).toEqual({ likes: 0, reposts: 3, replies: 0 });
    expect(got.has('rk1')).toBe(false); // not found: left out
    expect(got.size).toBe(25);
  });

  it('Mastodon: reads each status, leaves out a deleted one, and fails on anything else', async () => {
    const fn = async (url: string) => {
      if (url.endsWith('/gone')) return new Response('', { status: 404 });
      if (url.endsWith('/broken')) return new Response('', { status: 500 });
      return json({ favourites_count: 4, reblogs_count: 2, replies_count: 1 });
    };
    const c = new MastodonClient('https://masto.test', 'tok', 'm@masto.test', fn);
    const got = await c.reactions(['11', 'gone']);
    expect([...got]).toEqual([['11', { likes: 4, reposts: 2, replies: 1 }]]);
    await expect(c.reactions(['broken'])).rejects.toThrow(/500/);
  });
});
