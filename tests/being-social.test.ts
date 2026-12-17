// #266 step 7: every being's own social accounts, off until the keeper makes them; never another's.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { accountSettings } from '../server/src/beings';
import { systemPrompt } from '../server/src/brain/prompt';
import { recentEvents } from '../server/src/db';
import type { IncomingMention, Platform, SocialClient } from '../server/src/gateway/social/types';
import { executeAction, FEATURE_TOOLS, toolsFor } from '../server/src/world/actions';
import { buildDigest, dayOf } from '../server/src/world/digest';

const TOKEN = 'a-long-enough-keeper-token';
const BASE = { ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

/** An account that answers at once, as the platforms do. */
class FakeAccount implements SocialClient {
  posts: string[] = [];
  deleted: string[] = [];
  inbox: IncomingMention[] = [];
  constructor(
    readonly platform: Platform,
    readonly handle: string,
  ) {}
  async post(text: string) {
    this.posts.push(text);
    return { id: `${this.handle}-${this.posts.length}`, url: `https://bsky.example/${this.handle}/${this.posts.length}` };
  }
  async delete(id: string) {
    this.deleted.push(id);
  }
  async mentions(since: string | null) {
    const items = this.inbox.filter((m) => !since || m.at > Number(since));
    return { items, cursor: this.inbox.length ? String(Math.max(...this.inbox.map((m) => m.at))) : (since ?? '0') };
  }
  async followers() {
    return 7;
  }
}
const mention = (n: number, text = 'Lovely moss.'): IncomingMention => ({
  platform: 'bluesky',
  externalId: `at://post/${n}`,
  author: `fan${n}.bsky.social`,
  text,
  at: 1000 + n,
  kind: 'mention',
  ref: { uri: `at://post/${n}`, cid: `c${n}` },
});

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
async function island(env: Record<string, string> = {}, accounts: { murmel?: SocialClient[]; ilo?: SocialClient[] } = {}) {
  const a = createApp(
    { ...BASE, ...env },
    {
      ...(accounts.murmel ? { socialClients: accounts.murmel } : {}),
      ...(accounts.ilo ? { socialClientsOf: { [NEIGHBOUR]: accounts.ilo } } : {}),
    },
  );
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
  const as = (being: typeof MURMEL | typeof NEIGHBOUR, name: string, input: Record<string, unknown>) => {
    const b = being === MURMEL ? { memory: a.memory, studio: a.studio, gateway: a.gateway, abilities: a.abilities, social: a.social } : ilo;
    return executeAction(
      {
        world: a.world,
        being,
        memory: b.memory,
        studio: b.studio,
        gateway: b.gateway!,
        abilities: b.abilities,
        social: b.social ?? undefined,
        now: Date.now(),
      },
      { name, input },
    );
  };
  const settle = async () => {
    for (const g of [a.social, ilo.social]) if (g) await Promise.all([...g.sending]);
  };
  return { a, base, ilo, as, settle };
}

describe("a being's accounts come only from its own settings", () => {
  it("never falls back to Murmel's: only BEING_<ID>_ keys, with the prefix taken off", () => {
    const env = { BLUESKY_HANDLE: 'murmel.bsky.social', BLUESKY_APP_PASSWORD: 'm', BEING_NEIGHBOUR_MASTODON_URL: 'https://ilo.example' };
    expect(accountSettings(env, MURMEL)).toBe(env);
    expect(accountSettings(env, NEIGHBOUR)).toEqual({ MASTODON_URL: 'https://ilo.example' });
  });

  it("with only Murmel's accounts set, Ilo has none: no feature, no tools, and its rules say so", async () => {
    const { a, ilo } = await island({ BLUESKY_HANDLE: 'murmel.bsky.social', BLUESKY_APP_PASSWORD: 'not-real' });
    expect(a.social.platforms).toEqual(['bluesky']);
    expect(ilo.social).toBeNull();
    expect(a.world.featuresOf(NEIGHBOUR).has('social')).toBe(false);
    const tools = toolsFor(NEIGHBOUR, true, a.world.featuresOf(NEIGHBOUR)).map((t) => t.name);
    for (const t of FEATURE_TOOLS.social) expect(tools).not.toContain(t);
    expect(systemPrompt(a.world, [], NEIGHBOUR)).toContain('you have no accounts outside the island');
  });

  it("an account set for both beings is left off Ilo's", async () => {
    const { ilo } = await island(
      {},
      { murmel: [new FakeAccount('bluesky', 'murmel.bsky.social')], ilo: [new FakeAccount('bluesky', 'murmel.bsky.social')] },
    );
    expect(ilo.social).toBeNull();
  });

  it('a hidden being has no accounts, whatever the settings', async () => {
    const { ilo } = await island({ NEIGHBOUR_PUBLIC: 'false' }, { ilo: [new FakeAccount('bluesky', 'ilo.bsky.social')] });
    expect(ilo.social).toBeNull();
  });
});

describe("Ilo's own accounts (#266)", () => {
  it("has its tools and Murmel's note about accounts in its rules, and posts only from its own", async () => {
    const murmelBsky = new FakeAccount('bluesky', 'murmel.bsky.social');
    const iloBsky = new FakeAccount('bluesky', 'ilo.bsky.social');
    const { a, ilo, as, settle } = await island({}, { murmel: [murmelBsky], ilo: [iloBsky] });
    expect(a.world.featuresOf(NEIGHBOUR).has('social')).toBe(true);
    expect(toolsFor(NEIGHBOUR, true, a.world.featuresOf(NEIGHBOUR)).map((t) => t.name)).toEqual(
      expect.arrayContaining([...FEATURE_TOOLS.social]),
    );
    const rules = systemPrompt(a.world, ['Bluesky'], NEIGHBOUR);
    expect(rules).toContain('you have your own accounts on Bluesky, under your own name');
    expect(rules).toContain('until you propose releasing them.');
    expect(rules).not.toContain('no accounts outside the island');

    expect(as(NEIGHBOUR, 'post_update', { text: 'Moss grows on the old shrine stones today.' }).ok).toBe(true);
    await settle();
    expect(iloBsky.posts).toEqual(['Moss grows on the old shrine stones today.']);
    expect(murmelBsky.posts).toEqual([]);
    expect(ilo.social!.recent().map((p) => p.text)).toEqual(['Moss grows on the old shrine stones today.']);
    expect(a.social.recent()).toEqual([]);
    // Limits are each account's: Ilo's post doesn't use Murmel's.
    expect(a.social.summary()).toContain('0/');
    expect(ilo.social!.summary()).toContain('1/');
  });

  it("hears its own mentions, each its own copy, and can't read or answer Murmel's", async () => {
    const murmelBsky = new FakeAccount('bluesky', 'murmel.bsky.social');
    const iloBsky = new FakeAccount('bluesky', 'ilo.bsky.social');
    const { a, ilo, as } = await island({}, { murmel: [murmelBsky], ilo: [iloBsky] });
    await a.pollSocial(); // the first poll only sets where each account starts
    // One post mentions both of them; another only Murmel.
    murmelBsky.inbox.push(mention(1, 'Hello both of you.'), mention(2, 'Only Murmel here.'));
    iloBsky.inbox.push(mention(1, 'Hello both of you.'));
    await a.pollSocial();
    const iloHeard = ilo.social!.recentMentions();
    expect(iloHeard.map((m) => m.text)).toEqual(['Hello both of you.']);
    expect(
      a.social
        .recentMentions()
        .map((m) => m.text)
        .sort(),
    ).toEqual(['Hello both of you.', 'Only Murmel here.']);
    // Each being's brain perceives its own: the event is Ilo's.
    const events = recentEvents(a.db, 20).filter((e) => e.type === 'social');
    expect(events.filter((e) => e.being === NEIGHBOUR).map((e) => e.data?.mentionId)).toEqual([iloHeard[0].id]);
    expect(events.every((e) => !e.text.includes('Hello'))).toBe(true); // never a stranger's words in public
    const murmelOnly = a.social.recentMentions().find((m) => m.text === 'Only Murmel here.')!;
    expect(ilo.social!.mention(murmelOnly.id)).toBeUndefined();
    expect(as(NEIGHBOUR, 'reply_to_mention', { mention_id: murmelOnly.id, text: 'Hello from the shrine.' }).ok).toBe(false);
    expect(as(NEIGHBOUR, 'reply_to_mention', { mention_id: iloHeard[0].id, text: 'Hello from the shrine.' }).ok).toBe(true);
  });

  it("shows on its own page and feed, not Murmel's; its day counts its posts; Murmel's review counts only Murmel's", async () => {
    const { a, base, as, settle } = await island(
      { PUBLIC_BASE_URL: 'https://island.example' },
      { murmel: [new FakeAccount('bluesky', 'murmel.bsky.social')], ilo: [new FakeAccount('bluesky', 'ilo.bsky.social')] },
    );
    as(NEIGHBOUR, 'post_update', { text: 'Moss grows on the old shrine stones today.' });
    await settle();
    const mine = await (await fetch(`${base}/api/social?being=${NEIGHBOUR}`)).json();
    expect(mine.accounts).toEqual([expect.objectContaining({ handle: 'ilo.bsky.social' })]);
    expect(mine.posts.map((p: { text: string }) => p.text)).toEqual(['Moss grows on the old shrine stones today.']);
    const murmels = await (await fetch(`${base}/api/social`)).json();
    expect(murmels.accounts).toEqual([expect.objectContaining({ handle: 'murmel.bsky.social' })]);
    expect(murmels.posts).toEqual([]);
    expect(await (await fetch(`${base}/feed.xml?being=${NEIGHBOUR}`)).text()).toContain('Moss grows on the old shrine stones');
    expect(await (await fetch(`${base}/feed.xml`)).text()).not.toContain('Moss grows');
    const today = dayOf(Date.now());
    expect(buildDigest(a.db, today, 'Ilo', NEIGHBOUR)!.counts.posts).toBe(1);
    expect(buildDigest(a.db, today, 'Murmel')?.counts.posts ?? 0).toBe(0);
    expect((await (await fetch(`${base}/api/review?days=7`)).json()).posts.total).toBe(0);
  });

  it("is on the keeper's desk with its name: Murmel's pause stops every being; Ilo's only Ilo; delete reaches Ilo's account", async () => {
    const iloBsky = new FakeAccount('bluesky', 'ilo.bsky.social');
    const { a, base, ilo, as, settle } = await island({}, { murmel: [new FakeAccount('bluesky', 'murmel.bsky.social')], ilo: [iloBsky] });
    as(NEIGHBOUR, 'post_update', { text: 'Moss grows on the old shrine stones today.' });
    await settle();
    const desk = await (await fetch(`${base}/api/admin/social`, { headers: auth })).json();
    expect(desk.others).toEqual([expect.objectContaining({ being: NEIGHBOUR, name: 'Ilo', paused: false })]);
    expect(desk.posts[0]).toMatchObject({ text: 'Moss grows on the old shrine stones today.', being: NEIGHBOUR, beingName: 'Ilo' });

    const pause = (body: object) => fetch(`${base}/api/admin/social/pause`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    await pause({ being: NEIGHBOUR, paused: true });
    expect(ilo.social!.paused).toBe(true);
    expect(a.social.paused).toBe(false);
    await pause({ being: NEIGHBOUR, paused: false });
    await pause({ paused: true }); // Murmel's switch: all posting
    expect(a.social.paused).toBe(true);
    expect(ilo.social!.paused).toBe(true);
    expect(as(NEIGHBOUR, 'post_update', { text: 'Another thought about the moss and the stones.' }).result).toMatch(/paused/);
    // Murmel's switch is Murmel's to hear of: Ilo heard only of its own pause.
    expect(recentEvents(a.db, 30).filter((e) => e.being === NEIGHBOUR && /paused your social posting/.test(e.text))).toHaveLength(1);
    await pause({ paused: false });

    const r = await fetch(`${base}/api/admin/social/posts/${desk.posts[0].id}/delete`, { method: 'POST', headers: auth, body: '{}' });
    expect((await r.json()).status).toBe('deleted');
    expect(iloBsky.deleted).toEqual(['ilo.bsky.social-1']);
  });
});

describe('link cards for Bluesky', () => {
  /** Keeps what each post was given, as Bluesky would see it. */
  class CardAccount extends FakeAccount {
    given: Array<Parameters<SocialClient['post']>[1]> = [];
    override async post(text: string, opts?: Parameters<SocialClient['post']>[1]) {
      this.given.push(opts);
      return super.post(text);
    }
  }

  it("carry the work page's own title and words, with the work's cover once it is shared, from the being that made it", async () => {
    const murmel = new CardAccount('bluesky', 'murmel.bsky.social');
    const ilo = new CardAccount('bluesky', 'ilo.bsky.social');
    const {
      as,
      settle,
      ilo: neighbour,
    } = await island({ PUBLIC_BASE_URL: 'https://island.example', NEIGHBOUR_FEATURES: 'social' }, { murmel: [murmel], ilo: [ilo] });
    const poem = neighbour.studio.create({
      kind: 'writing',
      title: 'Tide Song',
      statement: 'The tide at dusk',
      content: 'the tide',
      source: 'poem',
    });
    neighbour.studio.setStatus(poem.id, 'released');
    expect(as(NEIGHBOUR, 'post_update', { text: 'A new poem.', artifact_id: poem.id, link: 'world' }).ok).toBe(true);
    expect(as(MURMEL, 'post_update', { text: 'Come and see the island.', link: 'world' }).ok).toBe(true);
    await settle();
    const [poemCard] = ilo.given.map((o) => o?.card);
    expect(poemCard).toMatchObject({
      title: 'Tide Song, by Ilo',
      description: expect.stringMatching(/^The tide at dusk\. Made on the small island where Ilo lives/),
    });
    expect(poemCard?.thumb?.mime).toBe('image/png');
    expect(poemCard?.thumb?.data.subarray(1, 4).toString()).toBe('PNG');
    expect(ilo.given[0]?.link).toBe(`https://island.example/work/${poem.id}?via=bluesky`);
    // The island's own card; no built site here, so no picture rather than a broken one.
    expect(murmel.given[0]?.card).toEqual({
      title: 'Murmel, a being that lives on its own',
      description: expect.stringContaining('little island'),
      thumb: undefined,
    });
  });
});
