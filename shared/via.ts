/** Where a visitor arrived from, when the link said so (?via=...). One list for the island page and the server. */
export const VIA_SOURCES = ['bluesky', 'mastodon', 'rss', 'share', 'hn', 'reddit', 'instagram', 'launch', 'search', 'pinterest'] as const;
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
