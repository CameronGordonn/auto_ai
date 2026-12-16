// Pinterest over its REST API v5 (#76): each post is a Pin of one of the being's artworks, linking back to the island.
// Pinterest shows Pins to people by interest, not only to followers, which is why it is the being's next channel.
//
// Tokens: an access token (about 30 days) and a continuous refresh token (60 days, renewed on every refresh). The client
// refreshes before the access token runs out and keeps the latest pair in a file of its own (PINTEREST_TOKEN_FILE),
// outside the world database, so backups never hold them. The being never sees any of this (rule 1).
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ok, type FetchLike, type IncomingMention, type PostImage, type Published, type SocialClient } from './types.js';

const API = 'https://api.pinterest.com/v5';
/** Refresh when the access token has less than this left. */
export const REFRESH_BEFORE_MS = 7 * 86400_000;
/** Pinterest's limits on a Pin's fields. */
export const PIN_TITLE_MAX = 100;
export const PIN_DESCRIPTION_MAX = 800;
export const PIN_ALT_MAX = 500;

export interface PinterestTokens {
  accessToken: string;
  refreshToken: string | null;
  /** When the access token runs out (ms), if known. */
  expiresAt: number | null;
}

export interface PinterestSettings {
  boardId: string;
  tokens: PinterestTokens;
  /** For refreshing: the app's id and secret. Without them the access token is used until it runs out. */
  appId: string | null;
  appSecret: string | null;
  tokenFile: string | null;
  handle: string;
}

/** A Pin's text: Pinterest keeps titles to 100 characters and descriptions to 800. */
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s);

export class PinterestClient implements SocialClient {
  readonly platform = 'pinterest' as const;
  handle: string;
  private tokens: PinterestTokens;

  constructor(
    private s: PinterestSettings,
    private fetchFn: FetchLike = fetch,
    private now: () => number = Date.now,
  ) {
    this.handle = s.handle;
    this.tokens = s.tokens;
  }

  /**
   * From its settings: PINTEREST_BOARD_ID and an access token are needed. A token file written by an earlier refresh
   * wins over the settings, since the tokens in .env go stale after the first refresh.
   */
  static fromEnv(env: Record<string, string | undefined> = process.env, opts: { tokenFile?: string } = {}, fetchFn: FetchLike = fetch) {
    const boardId = env.PINTEREST_BOARD_ID?.trim() ?? '';
    const access = env.PINTEREST_ACCESS_TOKEN?.trim() ?? '';
    if (!boardId && !access) return null;
    if (!/^\d+$/.test(boardId) || !access) {
      console.warn(
        `[social] Pinterest is off: ${!access ? 'PINTEREST_ACCESS_TOKEN is empty' : 'PINTEREST_BOARD_ID must be the board’s number'}`,
      );
      return null;
    }
    const tokenFile = env.PINTEREST_TOKEN_FILE?.trim() || opts.tokenFile || null;
    const saved = tokenFile ? readTokens(tokenFile) : null;
    return new PinterestClient(
      {
        boardId,
        tokens: saved ?? { accessToken: access, refreshToken: env.PINTEREST_REFRESH_TOKEN?.trim() || null, expiresAt: null },
        appId: env.PINTEREST_APP_ID?.trim() || null,
        appSecret: env.PINTEREST_APP_SECRET?.trim() || null,
        tokenFile,
        handle: env.PINTEREST_USERNAME?.trim().replace(/^@/, '') ?? '',
      },
      fetchFn,
    );
  }

  private get canRefresh(): boolean {
    return !!(this.tokens.refreshToken && this.s.appId && this.s.appSecret);
  }

  /** A fresh pair of tokens, kept in the token file. The secrets go only to Pinterest. */
  async refresh(): Promise<void> {
    if (!this.canRefresh)
      throw new Error(
        'Pinterest: cannot refresh the token (PINTEREST_REFRESH_TOKEN, PINTEREST_APP_ID and PINTEREST_APP_SECRET are needed)',
      );
    const res = await this.fetchFn(`${API}/oauth/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.s.appId}:${this.s.appSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.tokens.refreshToken! }).toString(),
    });
    await ok(res, 'Pinterest token refresh');
    const r = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!r.access_token) throw new Error('Pinterest token refresh: no access token in the answer');
    this.tokens = {
      accessToken: r.access_token,
      refreshToken: r.refresh_token || this.tokens.refreshToken,
      expiresAt: typeof r.expires_in === 'number' ? this.now() + r.expires_in * 1000 : null,
    };
    if (this.s.tokenFile) writeTokens(this.s.tokenFile, this.tokens);
  }

  /** Refreshes ahead of time, so a quiet week never lets the tokens lapse (polls call this too). */
  private async fresh(): Promise<void> {
    const { expiresAt } = this.tokens;
    if (this.canRefresh && (expiresAt === null || expiresAt - this.now() < REFRESH_BEFORE_MS)) await this.refresh();
  }

  private async api(method: string, path: string, body?: unknown): Promise<unknown> {
    await this.fresh();
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetchFn(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.tokens.accessToken}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // A token that ran out early: refresh once and try again.
      if (res.status === 401 && attempt === 0 && this.canRefresh) {
        await this.refresh();
        continue;
      }
      await ok(res, `Pinterest ${method} ${path.split('?')[0]}`);
      return res.status === 204 ? null : res.json();
    }
    throw new Error('Pinterest: could not authenticate');
  }

  /** A Pin: the artwork, its title, the being's words, and a link back to the island. Pinterest needs a picture. */
  async post(text: string, opts: { image?: PostImage; link?: string; replyTo?: IncomingMention; title?: string } = {}): Promise<Published> {
    if (opts.replyTo) throw new Error('Pinterest has no replies');
    if (!opts.image) throw new Error('a Pin needs one of your artworks');
    const r = (await this.api('POST', '/pins', {
      board_id: this.s.boardId,
      title: cut(opts.title || text, PIN_TITLE_MAX),
      description: cut(text, PIN_DESCRIPTION_MAX),
      alt_text: cut(opts.image.alt, PIN_ALT_MAX),
      ...(opts.link ? { link: opts.link } : {}),
      media_source: { source_type: 'image_base64', content_type: 'image/png', data: opts.image.png.toString('base64') },
      // Pinterest's own label for AI-made content.
      ai_disclosures: { values: ['AI_MODIFIED'] },
    })) as { id: string };
    return { id: String(r.id), url: `https://www.pinterest.com/pin/${encodeURIComponent(String(r.id))}/` };
  }

  async delete(id: string): Promise<void> {
    await this.api('DELETE', `/pins/${encodeURIComponent(id)}`);
  }

  /** Pinterest has no mentions to answer through the API. Polling still keeps the tokens fresh. */
  async mentions(since: string | null): Promise<{ items: IncomingMention[]; cursor: string | null }> {
    await this.fresh();
    return { items: [], cursor: since };
  }

  async followers(): Promise<number | null> {
    const r = (await this.api('GET', '/user_account')) as { username?: string; follower_count?: number };
    if (!this.handle && r.username) this.handle = r.username;
    return typeof r.follower_count === 'number' ? r.follower_count : null;
  }
}

/** The saved tokens, or null if there are none yet or the file can't be read. */
export function readTokens(file: string): PinterestTokens | null {
  try {
    if (!existsSync(file)) return null;
    const t = JSON.parse(readFileSync(file, 'utf8')) as Partial<PinterestTokens>;
    return typeof t.accessToken === 'string' && t.accessToken
      ? { accessToken: t.accessToken, refreshToken: t.refreshToken ?? null, expiresAt: t.expiresAt ?? null }
      : null;
  } catch {
    return null;
  }
}

/** Written whole and then moved into place, readable by the server's own user only. */
export function writeTokens(file: string, t: PinterestTokens): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(t), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}
