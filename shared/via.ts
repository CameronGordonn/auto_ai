/** Where a visitor arrived from, when the link said so (?via=...). One list for the island page and the server. */
export const VIA_SOURCES = ['bluesky', 'mastodon', 'rss', 'share', 'hn', 'reddit', 'instagram', 'launch'] as const;
export type ViaSource = (typeof VIA_SOURCES)[number];
export const isViaSource = (v: unknown): v is ViaSource => typeof v === 'string' && (VIA_SOURCES as readonly string[]).includes(v);
