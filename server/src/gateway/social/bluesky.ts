// Bluesky over its public XRPC API, with an app password (revocable in Bluesky's settings).
import type { Reactions } from './types.js';
import { hashtags } from './policy.js';
import { ok, type FetchLike, type IncomingMention, type LinkCard, type PostImage, type Published, type SocialClient } from './types.js';

interface Session {
  accessJwt: string;
  refreshJwt: string;
  did: string;
  handle: string;
}
interface Ref {
  uri: string;
  cid: string;
}

const POST = 'app.bsky.feed.post';

export class BlueskyClient implements SocialClient {
  readonly platform = 'bluesky' as const;
  private session: Session | null = null;

  constructor(
    readonly handle: string,
    private appPassword: string,
    private service = 'https://bsky.social',
    private fetchFn: FetchLike = fetch,
  ) {}

  static fromEnv(env = process.env, fetchFn: FetchLike = fetch): BlueskyClient | null {
    const handle = env.BLUESKY_HANDLE?.trim().replace(/^@/, '');
    const pass = env.BLUESKY_APP_PASSWORD?.trim();
    if (!handle || !pass) return null;
    return new BlueskyClient(handle, pass, env.BLUESKY_SERVICE?.trim() || 'https://bsky.social', fetchFn);
  }

  private async login(): Promise<Session> {
    const res = await this.fetchFn(`${this.service}/xrpc/com.atproto.server.createSession`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: this.handle, password: this.appPassword }),
    });
    await ok(res, 'Bluesky login');
    this.session = (await res.json()) as Session;
    return this.session;
  }

  /** One XRPC call with the session; logs in again once if the token expired. */
  private async xrpc(
    method: 'GET' | 'POST',
    nsid: string,
    opts: { query?: Record<string, string> | URLSearchParams; json?: unknown; body?: Buffer; type?: string } = {},
  ): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = this.session ?? (await this.login());
      const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : '';
      const res = await this.fetchFn(`${this.service}/xrpc/${nsid}${qs}`, {
        method,
        headers: {
          authorization: `Bearer ${s.accessJwt}`,
          ...(opts.json !== undefined ? { 'content-type': 'application/json' } : opts.type ? { 'content-type': opts.type } : {}),
        },
        body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body ? new Uint8Array(opts.body) : undefined,
      });
      if ((res.status === 400 || res.status === 401) && attempt === 0) {
        const text = await res.clone().text();
        if (/expired|invalid.?token|authentication/i.test(text)) {
          this.session = null;
          continue;
        }
      }
      await ok(res, `Bluesky ${nsid}`);
      return res.status === 204 ? null : res.json();
    }
    throw new Error('Bluesky: could not authenticate');
  }

  async post(
    text: string,
    opts: { image?: PostImage; link?: string; replyTo?: IncomingMention; card?: LinkCard } = {},
  ): Promise<Published> {
    const s = this.session ?? (await this.login());
    let full = text;
    // Hashtags only become clickable, and show up in Bluesky's hashtag feeds, with a tag facet (#278). A tag of
    // digits only isn't a hashtag on Bluesky, and a tag is at most 64 characters.
    const facets: unknown[] = hashtags(text)
      .filter((h) => !/^\p{N}+$/u.test(h.tag) && [...h.tag].length <= 64)
      .map((h) => ({
        index: { byteStart: h.byteStart, byteEnd: h.byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#tag', tag: h.tag }],
      }));
    if (opts.link) {
      full = `${text}\n${opts.link}`;
      // Links only become clickable with a facet over their UTF-8 byte range.
      const start = Buffer.byteLength(`${text}\n`, 'utf8');
      facets.push({
        index: { byteStart: start, byteEnd: start + Buffer.byteLength(opts.link, 'utf8') },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: opts.link }],
      });
    }
    const record: Record<string, unknown> = { $type: POST, text: full, createdAt: new Date().toISOString(), langs: ['en'] };
    if (facets.length) record.facets = facets;
    if (opts.image) {
      const up = (await this.xrpc('POST', 'com.atproto.repo.uploadBlob', { body: opts.image.png, type: 'image/png' })) as { blob: unknown };
      record.embed = {
        $type: 'app.bsky.embed.images',
        images: [
          { alt: opts.image.alt.slice(0, 1000), image: up.blob, aspectRatio: { width: opts.image.width, height: opts.image.height } },
        ],
      };
    } else if (opts.link && opts.card) {
      // Bluesky doesn't fetch link previews itself: without this card a link shows as bare text.
      let thumb: unknown;
      if (opts.card.thumb)
        try {
          const up = (await this.xrpc('POST', 'com.atproto.repo.uploadBlob', {
            body: opts.card.thumb.data,
            type: opts.card.thumb.mime,
          })) as {
            blob: unknown;
          };
          thumb = up.blob;
        } catch (e) {
          console.warn('[social] Bluesky card picture failed, posting the card without it:', String(e).slice(0, 200));
        }
      record.embed = {
        $type: 'app.bsky.embed.external',
        external: {
          uri: opts.link,
          title: opts.card.title.slice(0, 300),
          description: opts.card.description.slice(0, 1000),
          ...(thumb ? { thumb } : {}),
        },
      };
    }
    if (opts.replyTo) {
      const parent = opts.replyTo.ref.parent as Ref;
      const root = (opts.replyTo.ref.root as Ref | undefined) ?? parent;
      record.reply = { root, parent };
    }
    const r = (await this.xrpc('POST', 'com.atproto.repo.createRecord', { json: { repo: s.did, collection: POST, record } })) as Ref;
    const rkey = r.uri.split('/').pop()!;
    return { id: rkey, url: `https://bsky.app/profile/${s.handle || this.handle}/post/${rkey}` };
  }

  async delete(id: string): Promise<void> {
    const s = this.session ?? (await this.login());
    await this.xrpc('POST', 'com.atproto.repo.deleteRecord', { json: { repo: s.did, collection: POST, rkey: id } });
  }

  async mentions(since: string | null): Promise<{ items: IncomingMention[]; cursor: string | null }> {
    const r = (await this.xrpc('GET', 'app.bsky.notification.listNotifications', { query: { limit: '30' } })) as {
      notifications: Array<{
        uri: string;
        cid: string;
        reason: string;
        indexedAt: string;
        author: { handle: string; did: string };
        record: { text?: string; reply?: { root: Ref; parent: Ref } };
      }>;
    };
    const sinceAt = since ? Date.parse(since) : 0;
    const items: IncomingMention[] = [];
    let newest = since;
    for (const n of r.notifications ?? []) {
      const at = Date.parse(n.indexedAt);
      if (!(at > sinceAt)) continue;
      if (!newest || at > Date.parse(newest)) newest = n.indexedAt;
      if (!['mention', 'reply', 'quote'].includes(n.reason)) continue;
      if (n.author.did === this.session?.did) continue;
      items.push({
        platform: 'bluesky',
        externalId: n.uri,
        author: n.author.handle,
        // Drop the leading @-mentions so the being reads what was actually said.
        text: (n.record?.text ?? '').replace(/^(\s*@[\w.-]+)+\s*/, ''),
        at,
        kind: n.reason as IncomingMention['kind'],
        url: `https://bsky.app/profile/${n.author.handle}/post/${n.uri.split('/').pop()}`,
        ref: { parent: { uri: n.uri, cid: n.cid }, root: n.record?.reply?.root ?? { uri: n.uri, cid: n.cid } },
      });
    }
    return { items, cursor: newest };
  }

  /** Add Bluesky's self-label "bot" to the profile, keeping everything else on it as it is. */
  async prepare(): Promise<void> {
    const s = this.session ?? (await this.login());
    let value: Record<string, unknown> = { $type: 'app.bsky.actor.profile' };
    let swap: string | undefined;
    try {
      const r = (await this.xrpc('GET', 'com.atproto.repo.getRecord', {
        query: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self' },
      })) as { value: Record<string, unknown>; cid: string };
      value = r.value;
      swap = r.cid;
    } catch (e) {
      if (!/RecordNotFound|HTTP 400/.test(String(e))) throw e; // no profile record yet: create one
    }
    const labels = (value.labels as { values?: Array<{ val: string }> } | undefined)?.values ?? [];
    if (labels.some((l) => l.val === 'bot')) return;
    value.labels = { $type: 'com.atproto.label.defs#selfLabels', values: [...labels, { val: 'bot' }] };
    await this.xrpc('POST', 'com.atproto.repo.putRecord', {
      json: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: value, ...(swap ? { swapRecord: swap } : {}) },
    });
    console.log('[social] labelled the Bluesky profile as a bot');
  }

  async reactions(ids: string[]): Promise<Map<string, Reactions>> {
    const s = this.session ?? (await this.login());
    const out = new Map<string, Reactions>();
    for (let i = 0; i < ids.length; i += 25) {
      const query = new URLSearchParams(ids.slice(i, i + 25).map((id) => ['uris', `at://${s.did}/${POST}/${id}`]));
      const r = (await this.xrpc('GET', 'app.bsky.feed.getPosts', { query })) as {
        posts?: Array<{ uri: string; likeCount?: number; repostCount?: number; quoteCount?: number; replyCount?: number }>;
      };
      for (const p of r.posts ?? [])
        out.set(p.uri.split('/').pop()!, {
          likes: p.likeCount ?? 0,
          reposts: (p.repostCount ?? 0) + (p.quoteCount ?? 0),
          replies: p.replyCount ?? 0,
        });
    }
    return out;
  }

  async followers(): Promise<number | null> {
    const r = (await this.xrpc('GET', 'app.bsky.actor.getProfile', { query: { actor: this.session?.did ?? this.handle } })) as {
      followersCount?: number;
    };
    return r.followersCount ?? null;
  }
}
