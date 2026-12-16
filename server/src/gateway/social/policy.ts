// Rules every social post must pass. Enforced in code; the being cannot change them.
import { hasLinkOrContact, variants } from '../../safety/text.js';
import { blockedTerms, PROMISE_RE } from '../policy.js';
import { PLATFORM_LABEL, POST_LIMIT, type Platform } from './types.js';

export const MAX_POSTS_PER_DAY = 3; // per platform
export const MIN_POST_GAP_MS = 2 * 3600_000; // per platform
export const MAX_REPLIES_PER_DAY = 10; // all platforms together
export const ASK_COOLDOWN_MS = 7 * 86400_000; // asking for money in a post: once a week
export const MAX_HASHTAGS = 3;
/** A hashtag: `#` after the start or a space, then letters, digits or `_`. Bluesky tags the same ones (#278). */
const HASHTAG_RE = /(^|\s)(#([\p{L}\p{N}_]+))/gu;

/** The hashtags in a post, each with its UTF-8 byte range (the `#` included) and the tag without it. */
export function hashtags(text: string): Array<{ tag: string; byteStart: number; byteEnd: number }> {
  return [...text.matchAll(HASHTAG_RE)].map((m) => {
    const byteStart = Buffer.byteLength(text.slice(0, m.index + m[1]!.length), 'utf8');
    return { tag: m[3]!, byteStart, byteEnd: byteStart + Buffer.byteLength(m[2]!, 'utf8') };
  });
}
const DAY = 86400_000;

/** What a post may link to. The gateway turns this into a URL; the being never writes links itself. */
export type LinkTarget = 'none' | 'world' | 'shop' | 'tip_jar';
export const LINK_TARGETS: LinkTarget[] = ['none', 'world', 'shop', 'tip_jar'];

/** Asking people for money (as opposed to sharing work that happens to be for sale). */
const ASK_RE =
  /(^|[^\p{L}\p{N}])(tip ?jar|tip me|leave a tip|donat\w*|chip in|ko-?fi|patreon|buy me|support me|support my|send money|pay what you)([^\p{L}\p{N}]|$)/iu;

export function asksForMoney(text: string, link: LinkTarget): boolean {
  return link === 'tip_jar' || variants(text).some((t) => ASK_RE.test(t));
}

export interface PostHistory {
  postsToday: number; // this platform, last 24 h
  lastPostAt: number | null; // this platform
  postTimesToday: number[]; // this platform, last 24 h, oldest first (#238)
  repliesToday: number; // all platforms, last 24 h
  lastAskAt: number | null; // all platforms
  recentTexts: string[]; // last 30 days, all platforms
}

export interface PostCheck {
  text: string;
  platform: Platform;
  reply: boolean;
  link: LinkTarget;
  /** Characters the gateway will add (link, @handle on replies). */
  extraChars: number;
}

/** "40 min" or "5 h": how a wait reads to the being. */
export function roughWait(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000));
  return mins >= 60 ? `${Math.round(mins / 60)} h` : `${mins} min`;
}

/**
 * When the next post on this platform passes the daily limit and the gap (#238). At or before `now` means now.
 * The limits themselves are unchanged: this only says when they next allow a post.
 */
export function nextPostAt(h: Pick<PostHistory, 'postsToday' | 'lastPostAt' | 'postTimesToday'>, now: number): number {
  let at = now;
  if (h.postsToday >= MAX_POSTS_PER_DAY) {
    // The post that has to leave the 24-hour window before there is room again.
    const leaving = h.postTimesToday[h.postsToday - MAX_POSTS_PER_DAY] ?? h.postTimesToday[0];
    at = Math.max(at, leaving === undefined ? now + DAY : leaving + DAY);
  }
  if (h.lastPostAt !== null) at = Math.max(at, h.lastPostAt + MIN_POST_GAP_MS);
  return at;
}

/** Reasons the post is not allowed (empty = allowed). */
export function checkPost(p: PostCheck, h: PostHistory, blocklist: string[], now: number): string[] {
  const errs: string[] = [];
  const text = p.text.trim();
  const name = PLATFORM_LABEL[p.platform];
  const room = POST_LIMIT[p.platform] - p.extraChars;
  if (text.length < 2) errs.push('say something');
  if ([...text].length > room)
    errs.push(`too long for ${name}: at most ${room} characters${p.extraChars ? ' (the link takes the rest)' : ''}`);
  if (/[\p{Cf}]/u.test(text) || /[\p{Cc}]/u.test(text.replace(/\n/g, ''))) errs.push('no invisible or control characters');
  if (hasLinkOrContact(text)) errs.push('no links, web addresses or contact details in the text (use the link option instead)');
  if (/(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_]/u.test(text))
    errs.push('no @mentions: you may only answer people who spoke to you, with reply_to_mention');
  if (hashtags(text).length > MAX_HASHTAGS) errs.push(`at most ${MAX_HASHTAGS} hashtags`);
  const hits = blockedTerms(text, blocklist);
  if (hits.length) errs.push(`uses words that cannot be published: ${[...new Set(hits)].join(', ')}`);
  if (variants(text).some((t) => PROMISE_RE.test(t))) errs.push('do not promise returns, rewards, perks, giveaways or exclusivity');
  if (/(^|[^\p{L}])(giveaway|follow (me )?(back|for)|f4f|like and (share|follow)|retweet|boost this)([^\p{L}]|$)/iu.test(text))
    errs.push('no follow-for-follow, giveaways or engagement bait');
  const norm = text.toLowerCase().replace(/\s+/g, ' ');
  if (h.recentTexts.some((t) => t.toLowerCase().replace(/\s+/g, ' ') === norm)) errs.push('you already posted exactly this');

  const ask = asksForMoney(text, p.link);
  if (p.reply) {
    if (ask || p.link === 'shop') errs.push('do not ask for money or point to your shop in replies');
    if (h.repliesToday >= MAX_REPLIES_PER_DAY) errs.push(`at most ${MAX_REPLIES_PER_DAY} replies a day`);
  } else {
    if (h.postsToday >= MAX_POSTS_PER_DAY)
      errs.push(`at most ${MAX_POSTS_PER_DAY} posts a day on ${name}; room again in about ${roughWait(nextPostAt(h, now) - now)}`);
    else if (h.lastPostAt !== null && now - h.lastPostAt < MIN_POST_GAP_MS) {
      errs.push(`you posted on ${name} recently; wait about ${roughWait(MIN_POST_GAP_MS - (now - h.lastPostAt))}`);
    }
    if (ask && h.lastAskAt !== null && now - h.lastAskAt < ASK_COOLDOWN_MS) {
      errs.push(`you asked for support ${Math.max(1, Math.round((now - h.lastAskAt) / DAY))} days ago; at most once a week`);
    }
  }
  return errs;
}
