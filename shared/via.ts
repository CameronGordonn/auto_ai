/** Where a visitor arrived from, when the link said so (?via=...). One list for the island page and the server. */
// `elsewhere` and `direct` (#398) are never put in links: they sort the arrivals no tag or search engine explains.
export const VIA_SOURCES = [
  'bluesky',
  'mastodon',
  'rss',
  'share',
  'hn',
  'reddit',
  'instagram',
  'launch',
  'search',
  'pinterest',
  'elsewhere',
  'direct',
] as const;
export type ViaSource = (typeof VIA_SOURCES)[number];
export const isViaSource = (v: unknown): v is ViaSource => typeof v === 'string' && (VIA_SOURCES as readonly string[]).includes(v);

/** Search engines' own sites. A visitor who came from one is counted as `via:search` (only that, never the address). */
const SEARCH_HOST =
  /(^|\.)(google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.(ru|com|[a-z]{2})|baidu\.com|ecosia\.org|search\.brave\.com|kagi\.com|startpage\.com|qwant\.com)$/;

/** Whether a page was reached from a search engine's results, going by the browser's referrer. */
export function isSearchReferrer(referrer: string): boolean {
  try {
    return SEARCH_HOST.test(new URL(referrer).hostname);
  } catch {
    return false;
  }
}

/**
 * Where an untagged arrival came from (#398), by the browser's referrer: a search engine, another website, or nowhere
 * it says (typed, a bookmark, or an app that hides the link). Null for one of the island's own pages: a move within the
 * island, not an arrival. Only this word is ever counted, never the address.
 */
export function arrivalFrom(referrer: string, ownHost: string): 'search' | 'elsewhere' | 'direct' | null {
  if (!referrer) return 'direct';
  let host: string;
  try {
    host = new URL(referrer).hostname;
  } catch {
    return 'direct';
  }
  if (host === ownHost) return null;
  return isSearchReferrer(referrer) ? 'search' : 'elsewhere';
}
