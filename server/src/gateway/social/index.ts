// The being's own social accounts. Posts pass the rules in ./policy.ts and go out automatically;
// the keeper can pause all posting or take a post down from the desk. Credentials live only in the clients.
import { MURMEL, type BeingId } from '../../../../shared/beings.js';
import { kvGet, kvSet, ofBeing, ownedByBeing, type DB } from '../../db.js';
import { cleanInput } from '../../safety/text.js';
import type { Artifact, Studio } from '../../studio/artifacts.js';
import { withVia } from '../../world/metrics.js';
import { blockedTerms } from '../policy.js';
import type { GatewayNotice } from '../queue.js';
import {
  asksForMoney,
  checkPost,
  LINK_TARGETS,
  MAX_POSTS_PER_DAY,
  MAX_REPLIES_PER_DAY,
  nextPostAt,
  roughWait,
  type LinkTarget,
} from './policy.js';
import {
  NEEDS_ARTWORK,
  PLATFORM_LABEL,
  PLATFORMS,
  type IncomingMention,
  type LinkCard,
  type Platform,
  type PostImage,
  type SocialClient,
} from './types.js';

export * from './types.js';
export { BlueskyClient } from './bluesky.js';
export { MastodonClient } from './mastodon.js';
export { PinterestClient } from './pinterest.js';

const DAY = 86400_000;
export const MAX_MENTIONS_PER_POLL = 5;
const FOLLOWERS_EVERY_MS = 6 * 3600_000;
/** How far back it hears how its posts were received. */
const REACTIONS_WINDOW_MS = 7 * DAY;

export type PostStatus = 'posting' | 'posted' | 'failed' | 'deleted';

export interface SocialPost {
  id: number;
  at: number;
  platform: Platform;
  kind: 'post' | 'reply';
  text: string;
  artifactId: number | null;
  mentionId: number | null;
  link: LinkTarget;
  asks: boolean;
  status: PostStatus;
  url: string | null;
  externalId: string | null;
  note: string;
}

export interface StoredMention {
  id: number;
  platform: Platform;
  author: string;
  text: string;
  at: number;
  kind: IncomingMention['kind'];
  replied: boolean;
  url: string | null;
  /** Why it was kept from the being: '' (delivered), 'muted' (keeper muted the author), 'blocked' (blocklisted words). */
  held: '' | 'muted' | 'blocked';
}

/** A held-back mention, for the keeper (alerts). */
export type HeldNotice = (m: StoredMention) => void;

export interface SocialDeps {
  studio: Studio;
  notify: GatewayNotice;
  blocklist: string[];
  /** Resolves a link option to a URL (null = not available right now). */
  linkFor: (target: Exclude<LinkTarget, 'none'>, artifactId?: number) => string | null;
  /** The island's own address: links there get ?via=<platform>, so arrivals can be counted (no tracking of who). */
  siteOrigin?: string;
  /** Keeper notifications (phone alerts) about posts. */
  alert?: (key: string, title: string, body: string, opts?: { priority?: 'min' | 'low' | 'default' | 'high'; click?: string }) => void;
  /** Told when a mention is kept from the being (muted author or blocklisted words). */
  onHeld?: HeldNotice;
  /** Renders an artwork for the post (null = no image). */
  image?: (a: Artifact) => PostImage | null;
  /** The preview card for a link to the island (a work's page, or the island itself), for platforms that need one. */
  card?: (artifact?: Artifact) => LinkCard | null;
}

export interface PostInput {
  text: unknown;
  artifactId?: unknown;
  platforms?: unknown;
  link?: unknown;
}

export class SocialGateway {
  private clients = new Map<Platform, SocialClient>();
  private prepared = new Set<Platform>();
  /** SQL picking this being's own rows (#266). */
  private readonly mine: string;

  /**
   * One being's accounts (#266): its own posts, mentions, limits and followers, over tables every being shares. Murmel's
   * rows and settings keep their old names; another being's are its own.
   */
  constructor(
    private db: DB,
    clients: SocialClient[],
    private deps: SocialDeps,
    readonly being: BeingId = MURMEL,
  ) {
    this.mine = ofBeing(being);
    for (const c of clients) this.clients.set(c.platform, c);
    db.exec(`CREATE TABLE IF NOT EXISTS social_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, platform TEXT NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, artifact_id INTEGER, mention_id INTEGER, link TEXT NOT NULL DEFAULT 'none', asks INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL, url TEXT, external_id TEXT, note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS social_mentions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, external_id TEXT NOT NULL, author TEXT NOT NULL,
      text TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, replied INTEGER NOT NULL DEFAULT 0,
      UNIQUE(platform, external_id)
    );`);
    const cols = (db.prepare('PRAGMA table_info(social_mentions)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('url')) db.exec('ALTER TABLE social_mentions ADD COLUMN url TEXT');
    if (!cols.includes('held')) db.exec("ALTER TABLE social_mentions ADD COLUMN held TEXT NOT NULL DEFAULT ''");
    const postCols = (db.prepare('PRAGMA table_info(social_posts)').all() as Array<{ name: string }>).map((c) => c.name);
    for (const c of ['likes', 'reposts', 'replies']) if (!postCols.includes(c)) db.exec(`ALTER TABLE social_posts ADD COLUMN ${c} INTEGER`);
    ownedByBeing(db, 'social_posts');
    ownedByBeing(db, 'social_mentions');
    scrubSocialEvents(db);
    // A restart mid-post: it may or may not have gone out, so the keeper checks rather than it posting twice.
    db.prepare(
      `UPDATE social_posts SET status = 'failed', note = 'interrupted while posting: check the profile' WHERE status = 'posting' AND ${this.mine}`,
    ).run();
  }

  get platforms(): Platform[] {
    return PLATFORMS.filter((p) => this.clients.has(p));
  }

  /** A setting of its own: Murmel's under its old name, another being's under its id. */
  private key(k: string): string {
    return this.being === MURMEL ? k : `${this.being}:${k}`;
  }

  /** Paused by its own switch, or by Murmel's, which has always meant all posting and still pauses every being's. */
  get paused(): boolean {
    return kvGet<boolean>(this.db, this.key('social_paused')) === true || kvGet<boolean>(this.db, 'social_paused') === true;
  }

  setPaused(paused: boolean): void {
    kvSet(this.db, this.key('social_paused'), paused);
    this.deps.notify(
      paused ? 'Your keeper has paused your social posting for now.' : 'Your keeper has let you post on your social accounts again.',
      5,
    );
  }

  private postRow(r: Record<string, unknown>): SocialPost {
    return {
      id: r.id as number,
      at: r.at as number,
      platform: r.platform as Platform,
      kind: r.kind as SocialPost['kind'],
      text: r.text as string,
      artifactId: (r.artifact_id as number | null) ?? null,
      mentionId: (r.mention_id as number | null) ?? null,
      link: r.link as LinkTarget,
      asks: r.asks === 1,
      status: r.status as PostStatus,
      url: (r.url as string | null) ?? null,
      externalId: (r.external_id as string | null) ?? null,
      note: r.note as string,
    };
  }

  recent(limit = 50): SocialPost[] {
    return (
      this.db.prepare(`SELECT * FROM social_posts WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]
    ).map((r) => this.postRow(r));
  }

  getPost(id: number): SocialPost | undefined {
    const r = this.db.prepare(`SELECT * FROM social_posts WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined;
    return r ? this.postRow(r) : undefined;
  }

  private mentionRow(r: Record<string, unknown>): StoredMention & { ref: Record<string, unknown> } {
    return {
      id: r.id as number,
      platform: r.platform as Platform,
      author: r.author as string,
      text: r.text as string,
      at: r.at as number,
      kind: r.kind as IncomingMention['kind'],
      replied: r.replied === 1,
      url: (r.url as string | null) ?? null,
      held: ((r.held as string) || '') as StoredMention['held'],
      ref: JSON.parse(r.ref as string) as Record<string, unknown>,
    };
  }

  mention(id: number): (StoredMention & { ref: Record<string, unknown> }) | undefined {
    const r = this.db.prepare(`SELECT * FROM social_mentions WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined;
    return r ? this.mentionRow(r) : undefined;
  }

  /** For the keeper's desk: everything that came in, held or not, with the full text. */
  recentMentions(limit = 50): StoredMention[] {
    return (
      this.db.prepare(`SELECT * FROM social_mentions WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]
    ).map((r) => {
      const { ref: _ref, ...m } = this.mentionRow(r);
      return m;
    });
  }

  get muted(): string[] {
    return kvGet<string[]>(this.db, 'social_muted') ?? [];
  }

  isMuted(author: string): boolean {
    return this.muted.includes(author.trim().replace(/^@/, '').toLowerCase());
  }

  /** Keeper: stop (or resume) passing someone's mentions to the being. */
  setMuted(handle: string, muted: boolean): string[] {
    const h = cleanInput(handle, 100).replace(/^@/, '').toLowerCase();
    if (!h) throw new Error('no handle');
    const list = new Set(this.muted);
    if (muted) list.add(h);
    else list.delete(h);
    kvSet(this.db, 'social_muted', [...list]);
    return [...list];
  }

  /** Counts the rules need. Failed and deleted posts still count, so retrying cannot get around the limits. */
  private history(platform: Platform, now: number) {
    // Its own account's counts (#266): another being's posts don't use up its limits.
    const live = `status IN ('posting', 'posted', 'deleted') AND ${this.mine}`;
    const n = (sql: string, ...args: unknown[]) => (this.db.prepare(sql).get(...args) as { n: number | null }).n;
    return {
      postsToday:
        n(`SELECT COUNT(*) AS n FROM social_posts WHERE platform = ? AND kind = 'post' AND at >= ? AND ${live}`, platform, now - DAY) ?? 0,
      lastPostAt: n(`SELECT MAX(at) AS n FROM social_posts WHERE platform = ? AND kind = 'post' AND ${live}`, platform),
      postTimesToday: (
        this.db
          .prepare(`SELECT at FROM social_posts WHERE platform = ? AND kind = 'post' AND at >= ? AND ${live} ORDER BY at`)
          .all(platform, now - DAY) as Array<{ at: number }>
      ).map((r) => r.at),
      repliesToday: n(`SELECT COUNT(*) AS n FROM social_posts WHERE kind = 'reply' AND at >= ? AND ${live}`, now - DAY) ?? 0,
      lastAskAt: n(`SELECT MAX(at) AS n FROM social_posts WHERE asks = 1 AND ${live}`),
      recentTexts: (
        this.db.prepare(`SELECT text FROM social_posts WHERE at >= ? AND ${live}`).all(now - 30 * DAY) as Array<{ text: string }>
      ).map((r) => r.text),
    };
  }

  /** The being's post_update. Validated now; each platform is posted to in the background. */
  post(input: PostInput, now = Date.now()): { ok: boolean; result: string } {
    if (!this.clients.size) return { ok: false, result: 'you have no social accounts yet' };
    if (this.paused) return { ok: false, result: 'your keeper has paused social posting for now' };
    const text = String(input.text ?? '')
      .normalize('NFKC')
      .trim();
    const link = (input.link ?? 'none') as LinkTarget;
    if (!LINK_TARGETS.includes(link)) return { ok: false, result: `link must be one of ${LINK_TARGETS.join(', ')}` };
    let targets = this.platforms;
    if (input.platforms !== undefined && input.platforms !== null) {
      const asked = Array.isArray(input.platforms) ? input.platforms.map(String) : [String(input.platforms)];
      const unknown = asked.filter((p) => !this.clients.has(p as Platform));
      if (unknown.length)
        return { ok: false, result: `you have no account on ${unknown.join(', ')}; you have ${this.platforms.join(', ')}` };
      if (asked.length) targets = [...new Set(asked)] as Platform[];
    }

    let artifact: Artifact | undefined;
    if (input.artifactId !== undefined && input.artifactId !== null) {
      artifact = this.deps.studio.get(Number(input.artifactId));
      if (!artifact) return { ok: false, result: 'no such work' };
      if (artifact.status === 'rejected')
        return { ok: false, result: 'your keeper declined to release that work, so it cannot be shared either' };
      const words = blockedTerms(`${artifact.title}\n${artifact.statement}`, this.deps.blocklist);
      if (words.length) return { ok: false, result: `that work uses words that cannot be published: ${words.join(', ')}` };
    }
    const url = link === 'none' ? null : this.deps.linkFor(link, artifact?.id);
    if (link !== 'none' && !url)
      return { ok: false, result: link === 'tip_jar' ? 'you have no tip jar or membership open' : `there is no ${link} link to share yet` };

    const ok: Platform[] = [];
    const refused: string[] = [];
    // A Pin always links back: to what the being chose, or else to the work's own page on the island.
    const pinUrl = artifact && link === 'none' ? this.deps.linkFor('world', artifact.id) : url;
    const urlFor = (p: Platform) => {
      const u = NEEDS_ARTWORK.has(p) ? pinUrl : url;
      return u ? withVia(u, this.deps.siteOrigin ?? '', p) : null;
    };
    const image = artifact?.kind === 'art' && this.deps.image ? this.deps.image(artifact) : null;
    for (const p of targets) {
      const u = urlFor(p);
      if (NEEDS_ARTWORK.has(p) && !image) {
        refused.push(`${PLATFORM_LABEL[p]}: every post there is one of your artworks; choose one with artifact_id`);
        continue;
      }
      const errs = checkPost(
        // A Pin's link is a field of its own, so it takes no room from the words.
        { text, platform: p, reply: false, link, extraChars: u && !NEEDS_ARTWORK.has(p) ? u.length + 1 : 0 },
        this.history(p, now),
        this.deps.blocklist,
        now,
      );
      if (errs.length) refused.push(`${PLATFORM_LABEL[p]}: ${errs.join('; ')}`);
      else ok.push(p);
    }
    if (!ok.length) return { ok: false, result: `the gateway refused: ${refused.join(' | ')}` };

    const asks = asksForMoney(text, link);
    // A post with a picture shows the picture; one linking to the island without one gets the page's preview card.
    const card = !image && link === 'world' ? (this.deps.card?.(artifact) ?? undefined) : undefined;
    for (const p of ok) {
      const id = this.insert(p, 'post', text, artifact?.id ?? null, null, link, asks, now);
      void this.send(id, p, text, { image: image ?? undefined, link: urlFor(p) ?? undefined, title: artifact?.title, card });
    }
    const names = ok.map((p) => PLATFORM_LABEL[p]).join(' and ');
    return { ok: true, result: `posting to ${names}${refused.length ? ` (not to ${refused.join(' | ')})` : ''}` };
  }

  /** The being's reply_to_mention: one reply per mention, to someone who spoke to it first. */
  reply(mentionId: number, rawText: unknown, now = Date.now()): { ok: boolean; result: string } {
    if (this.paused) return { ok: false, result: 'your keeper has paused social posting for now' };
    const m = this.mention(mentionId);
    if (!m || m.held) return { ok: false, result: 'no such mention' };
    if (this.isMuted(m.author)) return { ok: false, result: 'your keeper has muted that person' };
    if (m.replied) return { ok: false, result: 'you already replied to that' };
    const client = this.clients.get(m.platform);
    if (!client) return { ok: false, result: `you no longer have a ${PLATFORM_LABEL[m.platform]} account` };
    const text = String(rawText ?? '')
      .normalize('NFKC')
      .trim();
    // Mastodon replies start with the person's @handle, which the gateway adds.
    const extra = m.platform === 'mastodon' ? m.author.length + 2 : 0;
    const errs = checkPost(
      { text, platform: m.platform, reply: true, link: 'none', extraChars: extra },
      this.history(m.platform, now),
      this.deps.blocklist,
      now,
    );
    if (errs.length) return { ok: false, result: `the gateway refused: ${errs.join('; ')}` };
    if (this.db.prepare(`UPDATE social_mentions SET replied = 1 WHERE id = ? AND replied = 0 AND ${this.mine}`).run(m.id).changes !== 1)
      return { ok: false, result: 'you already replied to that' };
    const id = this.insert(m.platform, 'reply', text, null, m.id, 'none', false, now);
    const incoming: IncomingMention = {
      platform: m.platform,
      externalId: '',
      author: m.author,
      text: m.text,
      at: m.at,
      kind: m.kind,
      ref: m.ref,
    };
    void this.send(id, m.platform, text, { replyTo: incoming });
    return { ok: true, result: `replying to @${m.author} on ${PLATFORM_LABEL[m.platform]}` };
  }

  private insert(
    p: Platform,
    kind: 'post' | 'reply',
    text: string,
    artifactId: number | null,
    mentionId: number | null,
    link: LinkTarget,
    asks: boolean,
    now: number,
  ): number {
    return Number(
      this.db
        .prepare(
          "INSERT INTO social_posts (at, platform, kind, text, artifact_id, mention_id, link, asks, status, being) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posting', ?)",
        )
        .run(now, p, kind, text, artifactId, mentionId, link, asks ? 1 : 0, this.being).lastInsertRowid,
    );
  }

  /** Resolves once the platform answered (tests await it; the being does not). */
  sending = new Set<Promise<void>>();
  private send(id: number, platform: Platform, text: string, opts: Parameters<SocialClient['post']>[1]): Promise<void> {
    const job = this.clients
      .get(platform)!
      .post(text, opts)
      .then((r) => {
        this.db.prepare("UPDATE social_posts SET status = 'posted', url = ?, external_id = ? WHERE id = ?").run(r.url, r.id, id);
        this.deps.alert?.(`post-${id}`, `${PLATFORM_LABEL[platform]} ${this.getPost(id)?.kind ?? 'post'}`, text, {
          priority: 'low',
          click: r.url,
        });
      })
      .catch((e) => {
        console.warn(`[social] ${platform} post failed:`, String(e).slice(0, 300));
        this.db.prepare("UPDATE social_posts SET status = 'failed', note = ? WHERE id = ?").run(String(e).slice(0, 500), id);
        const row = this.getPost(id);
        if (row?.mentionId) this.db.prepare('UPDATE social_mentions SET replied = 0 WHERE id = ?').run(row.mentionId);
        this.deps.alert?.(
          `post-failed-${id}`,
          `A ${PLATFORM_LABEL[platform]} ${row?.kind ?? 'post'} failed`,
          `${text.slice(0, 200)}\n\n${String(e).slice(0, 200)}`,
        );
        this.deps.notify(
          `Your ${row?.kind === 'reply' ? 'reply' : 'post'} on ${PLATFORM_LABEL[platform]} did not go through ("${text.slice(0, 60)}${text.length > 60 ? '…' : ''}").`,
          4,
        );
      })
      .finally(() => this.sending.delete(job));
    this.sending.add(job);
    return job;
  }

  /** Keeper: take a post down on the platform. */
  async remove(id: number, note = ''): Promise<SocialPost> {
    const p = this.getPost(id);
    if (!p || p.status !== 'posted' || !p.externalId) throw new Error('not a live post');
    const client = this.clients.get(p.platform);
    if (!client) throw new Error(`${p.platform} is not configured`);
    await client.delete(p.externalId);
    this.db.prepare("UPDATE social_posts SET status = 'deleted', note = ? WHERE id = ?").run(note, id);
    this.deps.notify(
      `Your keeper took down your ${PLATFORM_LABEL[p.platform]} ${p.kind} "${p.text.slice(0, 80)}"${note ? `, saying: "${note}"` : ''}.`,
      6,
    );
    return this.getPost(id)!;
  }

  /**
   * Fetch new mentions and replies. The first poll of an account only sets the starting point, so old
   * notifications do not flood in. Returns at most MAX_MENTIONS_PER_POLL new ones, newest first.
   */
  async poll(now = Date.now()): Promise<{ delivered: StoredMention[]; skipped: number }> {
    const fresh: StoredMention[] = [];
    for (const [p, client] of this.clients) {
      if (client.prepare && !this.prepared.has(p)) {
        this.prepared.add(p);
        await client.prepare().catch((e) => console.warn(`[social] ${p} setup failed:`, String(e).slice(0, 200)));
      }
      try {
        const key = this.key(`social_cursor_${p}`);
        const cursor = kvGet<string | null>(this.db, key);
        const first = cursor === undefined;
        const r = await client.mentions(cursor ?? null);
        if (r.cursor !== cursor) kvSet(this.db, key, r.cursor);
        if (first) continue;
        const ins = this.db.prepare(
          'INSERT OR IGNORE INTO social_mentions (platform, external_id, author, text, at, kind, ref, url, held, being) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        for (const m of r.items) {
          const author = cleanInput(m.author, 100);
          const text = cleanInput(m.text, 500);
          const url = m.url && /^https:\/\/[^\s"'<>]+$/.test(m.url) ? m.url : null;
          // Muted people and blocklisted words (in the text or the handle) are kept from the being; the keeper still sees them.
          const held: StoredMention['held'] = this.isMuted(author)
            ? 'muted'
            : blockedTerms(`${author}\n${text}`, this.deps.blocklist).length
              ? 'blocked'
              : '';
          // One post can mention two beings' accounts: each keeps its own copy (the table keys a mention by platform and id).
          const external = this.being === MURMEL ? m.externalId : `${this.being}:${m.externalId}`;
          const res = ins.run(p, external, author, text, m.at || now, m.kind, JSON.stringify(m.ref), url, held, this.being);
          if (res.changes !== 1) continue;
          const row: StoredMention = {
            id: Number(res.lastInsertRowid),
            platform: p,
            author,
            text,
            at: m.at || now,
            kind: m.kind,
            replied: false,
            url,
            held,
          };
          if (held) this.deps.onHeld?.(row);
          else fresh.push(row);
        }
      } catch (e) {
        console.warn(`[social] ${p} mentions poll failed:`, String(e).slice(0, 200));
      }
      await this.refreshFollowers(p, client, now);
      await this.refreshReactions(p, client, now);
    }
    fresh.sort((a, b) => b.at - a.at);
    return { delivered: fresh.slice(0, MAX_MENTIONS_PER_POLL), skipped: Math.max(0, fresh.length - MAX_MENTIONS_PER_POLL) };
  }

  private async refreshFollowers(p: Platform, client: SocialClient, now: number): Promise<void> {
    const key = this.key(`social_followers_${p}`);
    const last = kvGet<{ at: number; n: number | null }>(this.db, key);
    if (last && now - last.at < FOLLOWERS_EVERY_MS) return;
    try {
      kvSet(this.db, key, { at: now, n: await client.followers() });
    } catch (e) {
      console.warn(`[social] ${p} followers failed:`, String(e).slice(0, 200));
    }
  }

  /** Likes, reposts and replies on its posts of the past week, as often as its followers, so it can see how they landed. */
  private async refreshReactions(p: Platform, client: SocialClient, now: number): Promise<void> {
    if (!client.reactions) return;
    const key = this.key(`social_reactions_${p}`);
    const last = kvGet<number>(this.db, key);
    if (last !== undefined && now - last < FOLLOWERS_EVERY_MS) return;
    kvSet(this.db, key, now);
    const rows = this.db
      .prepare(
        `SELECT id, external_id FROM social_posts WHERE ${this.mine} AND platform = ? AND kind = 'post' AND status = 'posted'
         AND external_id IS NOT NULL AND at >= ?`,
      )
      .all(p, now - REACTIONS_WINDOW_MS) as Array<{ id: number; external_id: string }>;
    if (!rows.length) return;
    try {
      const got = await client.reactions(rows.map((r) => r.external_id));
      const set = this.db.prepare('UPDATE social_posts SET likes = ?, reposts = ?, replies = ? WHERE id = ?');
      for (const r of rows) {
        const x = got.get(r.external_id);
        if (x) set.run(x.likes, x.reposts, x.replies, r.id);
      }
    } catch (e) {
      console.warn(`[social] ${p} reactions failed:`, String(e).slice(0, 200));
    }
  }

  /** How its posts of the past week were received, as far as the platforms have said; empty before they have. */
  private reception(now: number): string {
    const rows = this.db
      .prepare(
        `SELECT text, likes, reposts, replies FROM social_posts WHERE ${this.mine} AND kind = 'post' AND status = 'posted'
         AND likes IS NOT NULL AND at >= ? ORDER BY at`,
      )
      .all(now - REACTIONS_WINDOW_MS) as Array<{ text: string; likes: number; reposts: number; replies: number }>;
    if (!rows.length) return '';
    const total = (k: 'likes' | 'reposts' | 'replies') => rows.reduce((t, r) => t + r[k], 0);
    const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
    const score = (r: (typeof rows)[number]) => r.likes + r.reposts + r.replies;
    const best = rows.reduce((b, r) => (score(r) > score(b) ? r : b));
    const words = best.text.length > 60 ? `${best.text.slice(0, 60).trimEnd()}…` : best.text;
    const most = score(best)
      ? ` The one people took to most: "${words}" (${n(best.likes, 'like')}, ${n(best.reposts, 'repost')}, ${n(best.replies, 'reply', 'replies')}).`
      : '';
    return ` Your ${n(rows.length, 'post')} of the past week ${rows.length === 1 ? 'has' : 'have'} had ${n(total('likes'), 'like')}, ${n(total('reposts'), 'repost')} and ${n(total('replies'), 'reply', 'replies')}.${most}`;
  }

  /** One line about its accounts for the being's perception (empty if it has none). */
  summary(now = Date.now()): string {
    if (!this.clients.size) return '';
    const parts = this.platforms.map((p) => {
      const c = this.clients.get(p)!;
      const f = kvGet<{ n: number | null }>(this.db, this.key(`social_followers_${p}`))?.n;
      const h = this.history(p, now);
      const wait = nextPostAt(h, now) - now;
      const when =
        wait <= 0
          ? ''
          : h.postsToday >= MAX_POSTS_PER_DAY
            ? `, room again in about ${roughWait(wait)}`
            : `, next post in about ${roughWait(wait)}`;
      return `${PLATFORM_LABEL[p]}${c.handle ? ` @${c.handle}` : ''} (${f ?? '?'} followers, ${h.postsToday}/${MAX_POSTS_PER_DAY} posts in the last 24 h${when})`;
    });
    const replies = this.history(this.platforms[0]!, now).repliesToday;
    return `Your social accounts: ${parts.join(', ')}; ${replies}/${MAX_REPLIES_PER_DAY} replies today.${this.reception(now)}${this.paused ? ' Your keeper has paused posting for now.' : ''}`;
  }

  /** What visitors may see: where to follow it. */
  publicAccounts(): Array<{ platform: string; handle: string; url: string }> {
    return this.platforms.flatMap((p) => {
      const handle = this.clients.get(p)!.handle;
      if (!handle) return [];
      if (p === 'bluesky') return [{ platform: PLATFORM_LABEL[p], handle, url: `https://bsky.app/profile/${encodeURIComponent(handle)}` }];
      if (p === 'pinterest')
        return [{ platform: PLATFORM_LABEL[p], handle, url: `https://www.pinterest.com/${encodeURIComponent(handle)}/` }];
      const [user, host] = handle.split('@');
      return user && host ? [{ platform: PLATFORM_LABEL[p], handle, url: `https://${host}/@${encodeURIComponent(user)}` }] : [];
    });
  }

  /** Its recent posts for the website, one entry per post with a link for each platform it went to. */
  publicPosts(limit = 12): Array<{ at: number; text: string; artifactId: number | null; links: Array<{ platform: string; url: string }> }> {
    const rows = this.recent(200).filter((p) => p.kind === 'post' && p.status === 'posted' && p.url && /^https:\/\//.test(p.url));
    const out: Array<{ at: number; text: string; artifactId: number | null; links: Array<{ platform: string; url: string }> }> = [];
    for (const p of rows) {
      // The same post to several platforms is inserted together (same moment, same words).
      const same = out.find((o) => o.text === p.text && Math.abs(o.at - p.at) < 60_000);
      const link = { platform: PLATFORM_LABEL[p.platform], url: p.url! };
      if (same) same.links.push(link);
      else if (out.length < limit) out.push({ at: p.at, text: p.text, artifactId: p.artifactId, links: [link] });
    }
    for (const o of out) o.links.sort((a, b) => a.platform.localeCompare(b.platform));
    return out;
  }

  /** For the keeper's desk. */
  status() {
    return {
      paused: this.paused,
      accounts: this.platforms.map((p) => ({
        platform: p,
        handle: this.clients.get(p)!.handle,
        followers: kvGet<{ n: number | null }>(this.db, this.key(`social_followers_${p}`))?.n ?? null,
      })),
    };
  }
}

/**
 * The public event for a mention: who and where, never their words (those stay in social_mentions for the
 * being and the keeper). Also rewrites older events that still carried the text.
 */
export function mentionEvent(m: Pick<StoredMention, 'id' | 'platform' | 'author' | 'kind' | 'url'>, beingName: string) {
  const where = PLATFORM_LABEL[m.platform];
  const verb = m.kind === 'reply' ? 'replied to' : m.kind === 'quote' ? 'quoted' : 'mentioned';
  return {
    text: `@${m.author} ${verb} ${beingName} on ${where}.`,
    data: { mentionId: m.id, platform: where, author: m.author, kind: m.kind, ...(m.url ? { url: m.url } : {}) },
  };
}

function scrubSocialEvents(db: DB): void {
  const rows = db.prepare("SELECT id, data FROM events WHERE type = 'social' AND data LIKE '%\"said\"%'").all() as Array<{
    id: number;
    data: string;
  }>;
  const upd = db.prepare('UPDATE events SET text = ?, data = ? WHERE id = ?');
  for (const r of rows) {
    const d = JSON.parse(r.data) as Record<string, unknown>;
    delete d.said;
    const verb = d.kind === 'reply' ? 'replied to' : d.kind === 'quote' ? 'quoted' : 'mentioned';
    upd.run(`@${String(d.author)} ${verb} it on ${String(d.platform)}.`, JSON.stringify(d), r.id);
  }
}

/** PNG width/height from its header. */
export function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
