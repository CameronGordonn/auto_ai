// What every social platform client offers the social gateway. The being never sees these objects or their credentials.

export type Platform = 'bluesky' | 'mastodon' | 'pinterest';
export const PLATFORMS: Platform[] = ['bluesky', 'mastodon', 'pinterest'];
export const PLATFORM_LABEL: Record<Platform, string> = { bluesky: 'Bluesky', mastodon: 'Mastodon', pinterest: 'Pinterest' };

/**
 * Characters allowed per post (Bluesky counts graphemes; code points are a close, slightly stricter stand-in). A Pin's
 * description is the post; its link is a field of its own, not part of the text.
 */
export const POST_LIMIT: Record<Platform, number> = { bluesky: 300, mastodon: 500, pinterest: 800 };

/** Platforms whose every post is one of the being's artworks (a Pin), linking back to the island. */
export const NEEDS_ARTWORK: ReadonlySet<Platform> = new Set<Platform>(['pinterest']);

export interface PostImage {
  png: Buffer;
  width: number;
  height: number;
  alt: string;
}

/**
 * A link's preview card, for platforms that don't fetch one themselves (Bluesky shows a bare link without it). The
 * same title, words and picture as the page's own link preview.
 */
export interface LinkCard {
  title: string;
  description: string;
  thumb?: { data: Buffer; mime: 'image/png' | 'image/jpeg' };
}

export interface Published {
  /** The platform's id for the post, enough to delete it. */
  id: string;
  url: string;
}

/** How one of the being's own posts has been received so far: counts only, never who. */
export interface Reactions {
  likes: number;
  /** Reposts, boosts and quotes. */
  reposts: number;
  replies: number;
}

/** Someone mentioned or replied to the being. Everything here came from a stranger: untrusted text. */
export interface IncomingMention {
  platform: Platform;
  /** The platform's id for their post (unique per platform). */
  externalId: string;
  author: string; // handle / acct, e.g. "someone.bsky.social" or "someone@mastodon.social"
  text: string;
  at: number;
  kind: 'mention' | 'reply' | 'quote';
  /** Their post on the platform (what the website links to instead of showing their words). */
  url?: string;
  /** Whatever the client needs later to reply in the right thread. */
  ref: Record<string, unknown>;
}

export interface SocialClient {
  readonly platform: Platform;
  /** The account's own handle, for the being and the keeper to see. */
  readonly handle: string;
  /** `title`: the work's own title, for platforms whose posts have one (a Pin). */
  post(
    text: string,
    opts?: { image?: PostImage; link?: string; replyTo?: IncomingMention; title?: string; card?: LinkCard },
  ): Promise<Published>;
  delete(id: string): Promise<void>;
  /** New mentions/replies since the last call (the client keeps its own cursor in `since`). */
  mentions(since: string | null): Promise<{ items: IncomingMention[]; cursor: string | null }>;
  followers(): Promise<number | null>;
  /** Likes, reposts and replies on some of its own posts, by the id `post` returned. A post it can't find is left out. */
  reactions?(ids: string[]): Promise<Map<string, Reactions>>;
  /** One-time account setup on first connect (e.g. labelling the profile as a bot). Failures are logged, not fatal. */
  prepare?(): Promise<void>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Strip HTML (Mastodon sends post bodies as HTML) down to plain text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

export async function ok(res: Response, what: string): Promise<Response> {
  if (res.ok) return res;
  let detail = '';
  try {
    detail = (await res.text()).slice(0, 300);
  } catch {
    /* no body */
  }
  throw new Error(`${what} failed: HTTP ${res.status} ${detail}`);
}
