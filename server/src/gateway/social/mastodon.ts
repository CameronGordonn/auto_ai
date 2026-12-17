// Mastodon over its REST API, with an access token from the account's Development settings.
import { randomUUID } from 'node:crypto';
import {
  htmlToText,
  ok,
  type FetchLike,
  type IncomingMention,
  type PostImage,
  type Published,
  type Reactions,
  type SocialClient,
} from './types.js';

export class MastodonClient implements SocialClient {
  readonly platform = 'mastodon' as const;
  handle: string;
  private selfId: string | null = null;

  constructor(
    private base: string,
    private token: string,
    handle = '',
    private fetchFn: FetchLike = fetch,
  ) {
    this.base = base.replace(/\/+$/, '');
    this.handle = handle;
  }

  static fromEnv(env = process.env, fetchFn: FetchLike = fetch): MastodonClient | null {
    let url = env.MASTODON_URL?.trim() ?? '';
    const token = env.MASTODON_TOKEN?.trim() ?? '';
    if (!url && !token) return null;
    if (/^[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(url)) url = `https://${url}`; // a bare host like mastodon.social
    if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(url) || !token) {
      console.warn(
        `[social] Mastodon is off: ${!token ? 'MASTODON_TOKEN is empty' : "MASTODON_URL must be your server's address, like https://mastodon.social (not the redirect URI)"}`,
      );
      return null;
    }
    // Only the server's address matters: "https://mastodon.social/home" or ".../@name" both mean https://mastodon.social.
    return new MastodonClient(new URL(url).origin, token, env.MASTODON_HANDLE?.trim() ?? '', fetchFn);
  }

  private async api(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<unknown> {
    const isForm = body instanceof FormData;
    const res = await this.fetchFn(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    await ok(res, `Mastodon ${method} ${path.split('?')[0]}`);
    return res.status === 204 ? null : res.json();
  }

  private async me(): Promise<{ id: string; acct: string; followers_count: number }> {
    const r = (await this.api('GET', '/api/v1/accounts/verify_credentials')) as { id: string; acct: string; followers_count: number };
    this.selfId = r.id;
    if (!this.handle) this.handle = `${r.acct}@${new URL(this.base).host}`;
    return r;
  }

  async post(text: string, opts: { image?: PostImage; link?: string; replyTo?: IncomingMention } = {}): Promise<Published> {
    let status = opts.link ? `${text}\n${opts.link}` : text;
    const body: Record<string, unknown> = { visibility: 'public', language: 'en' };
    if (opts.image) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(opts.image.png)], { type: 'image/png' }), 'art.png');
      form.append('description', opts.image.alt.slice(0, 1500));
      const media = (await this.api('POST', '/api/v2/media', form)) as { id: string };
      body.media_ids = [media.id];
    }
    if (opts.replyTo) {
      body.in_reply_to_id = opts.replyTo.ref.statusId;
      // Mastodon only notifies people named in the text.
      status = `@${opts.replyTo.author} ${status}`;
    }
    body.status = status;
    const r = (await this.api('POST', '/api/v1/statuses', body, { 'idempotency-key': randomUUID() })) as { id: string; url: string };
    return { id: r.id, url: r.url };
  }

  async delete(id: string): Promise<void> {
    await this.api('DELETE', `/api/v1/statuses/${encodeURIComponent(id)}`);
  }

  async mentions(since: string | null): Promise<{ items: IncomingMention[]; cursor: string | null }> {
    if (!this.selfId) await this.me();
    const q = new URLSearchParams({ limit: '30' });
    q.append('types[]', 'mention');
    if (since) q.set('since_id', since);
    const list = (await this.api('GET', `/api/v1/notifications?${q}`)) as Array<{
      id: string;
      type: string;
      created_at: string;
      account: { id: string; acct: string };
      status?: { id: string; url?: string; content: string; in_reply_to_account_id: string | null };
    }>;
    let cursor = since;
    const items: IncomingMention[] = [];
    for (const n of list) {
      if (!cursor || BigInt(n.id) > BigInt(cursor)) cursor = n.id;
      if (n.type !== 'mention' || !n.status || n.account.id === this.selfId) continue;
      items.push({
        platform: 'mastodon',
        externalId: n.status.id,
        author: n.account.acct.includes('@') ? n.account.acct : `${n.account.acct}@${new URL(this.base).host}`,
        // Drop the leading @-mentions so the being reads what was actually said.
        text: htmlToText(n.status.content).replace(/^(\s*@[\w.@-]+)+\s*/, ''),
        at: Date.parse(n.created_at),
        kind: n.status.in_reply_to_account_id === this.selfId ? 'reply' : 'mention',
        url: n.status.url,
        ref: { statusId: n.status.id },
      });
    }
    return { items, cursor };
  }

  async reactions(ids: string[]): Promise<Map<string, Reactions>> {
    const out = new Map<string, Reactions>();
    for (const id of ids) {
      try {
        const r = (await this.api('GET', `/api/v1/statuses/${encodeURIComponent(id)}`)) as {
          favourites_count?: number;
          reblogs_count?: number;
          replies_count?: number;
        };
        out.set(id, { likes: r.favourites_count ?? 0, reposts: r.reblogs_count ?? 0, replies: r.replies_count ?? 0 });
      } catch (e) {
        if (!/HTTP 404/.test(String(e))) throw e; // deleted since: left out
      }
    }
    return out;
  }

  async followers(): Promise<number | null> {
    return (await this.me()).followers_count ?? null;
  }
}
