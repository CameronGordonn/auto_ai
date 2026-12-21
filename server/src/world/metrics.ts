// Privacy-friendly daily counters: how many visits, chats, clicks. Only counts per day and key,
// never who (no IPs, names or text are stored).
import type { DB } from '../db.js';
import { dayOf } from './digest.js';
import { VIA_SOURCES, type ViaSource } from '../../../shared/via.js';

// Arrivals by source are counted once per arrival, never who.
export { VIA_SOURCES, type ViaSource };
const VIA_LABEL: Record<ViaSource, string> = {
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  rss: 'the RSS feed',
  share: 'links visitors shared',
  hn: 'Hacker News',
  reddit: 'Reddit',
  instagram: 'Instagram',
  launch: 'the launch post',
  search: 'search engines',
  pinterest: 'Pinterest',
  elsewhere: 'links on other websites',
  direct: 'no link it could see (typed, a bookmark, or an app)',
};

/** Keys a browser may report with /api/click. Anything else is ignored. `no_3d`: a browser that couldn't show the island (#237). */
const CLICK_KEY = new RegExp(`^(donate|studio_open|say_hello|no_3d|buy:\\d{1,6}|work_open:\\d{1,6}|via:(${VIA_SOURCES.join('|')}))$`);
export const isClickKey = (k: unknown): k is string => typeof k === 'string' && CLICK_KEY.test(k);

/**
 * A person following a link, not a link-preview fetcher or bot (#239). Modern browsers mark a click on a link as
 * Sec-Fetch-Mode: navigate; servers that fetch the link to build a card (Mastodon instances, Bluesky's card
 * service, chat apps) don't, and most say what they are in their User-Agent. Older browsers go uncounted.
 */
const BOT_UA =
  /bot|crawl|spider|preview|fetch|mastodon|pleroma|akkoma|misskey|bluesky|cardyb|facebookexternalhit|slack|discord|whatsapp|telegram|embed|curl|wget|python|go-http|okhttp|node|axios|headless/i;
export function looksLikeAPerson(headers: { 'sec-fetch-mode'?: string | string[]; 'user-agent'?: string }): boolean {
  return headers['sec-fetch-mode'] === 'navigate' && !BOT_UA.test(headers['user-agent'] ?? '');
}

/** Clicks through shop and tip-jar links in its posts, per platform (#239), from metric totals. */
export function shopArrivals(totals: Record<string, number>): Partial<Record<ViaSource, number>> {
  // By platform only: an untagged click (`shop_via:direct`, #277) is in shopClicksAll's total, not here.
  const tagged = VIA_SOURCES.filter((v) => v !== 'direct' && v !== 'elsewhere');
  return Object.fromEntries(tagged.filter((v) => totals[`shop_via:${v}`]).map((v) => [v, totals[`shop_via:${v}`]]));
}

/** Every click through the island's /go/ redirect (#277), tagged with a platform or not, from metric totals. */
export function shopClicksAll(totals: Record<string, number>): number {
  return Object.entries(totals).reduce((s, [k, n]) => s + (k.startsWith('shop_via:') ? n : 0), 0);
}

/** Arrivals per source from metric totals (sources with none are left out). */
export function arrivals(totals: Record<string, number>): Partial<Record<ViaSource, number>> {
  return Object.fromEntries(VIA_SOURCES.filter((v) => totals[`via:${v}`]).map((v) => [v, totals[`via:${v}`]]));
}

/** "Bluesky 3, links visitors shared 1", or '' when nobody came by a tagged link. */
export function arrivalsText(a: Partial<Record<ViaSource, number>>): string {
  return VIA_SOURCES.filter((v) => a[v])
    .map((v) => `${VIA_LABEL[v]} ${a[v]}`)
    .join(', ');
}

/** Add ?via=<source> to a link to the island itself (other links are returned unchanged). */
export function withVia(url: string, origin: string, via: ViaSource): string {
  if (!origin || !(url === origin || url.startsWith(`${origin}/`))) return url;
  const u = new URL(url);
  u.searchParams.set('via', via);
  return u.toString();
}

export class Metrics {
  constructor(private db: DB) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS metrics (day TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, key))',
    );
  }

  bump(key: string, now = Date.now(), by = 1): void {
    this.db
      .prepare('INSERT INTO metrics (day, key, n) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = n + excluded.n')
      .run(dayOf(now), key, by);
  }

  /** day → key → count, for the given days (YYYY-MM-DD). */
  byDay(days: string[]): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = Object.fromEntries(days.map((d) => [d, {}]));
    if (!days.length) return out;
    const rows = this.db.prepare(`SELECT day, key, n FROM metrics WHERE day IN (${days.map(() => '?').join(',')})`).all(...days) as Array<{
      day: string;
      key: string;
      n: number;
    }>;
    for (const r of rows) out[r.day][r.key] = r.n;
    return out;
  }

  /** Totals per key over the given days. */
  totals(days: string[]): Record<string, number> {
    const t: Record<string, number> = {};
    for (const day of Object.values(this.byDay(days))) for (const [k, n] of Object.entries(day)) t[k] = (t[k] ?? 0) + n;
    return t;
  }
}

/** Shared ids over all ids of two sets (0..1); 1 when both are empty. */
export function jaccard(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
  if (!a.size && !b.size) return 1;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}

/**
 * The daily keys of a being's recall overlap (#353): the sum of each moment's overlap in thousandths, and how many
 * moments were counted, so a day's mean overlap is sum / count / 1000. Counts only: never which memories.
 */
export const recallOverlapKeys = (being: string) => ({ milli: `recall_overlap_milli:${being}`, n: `recall_overlap_n:${being}` });

/** A day's mean recall overlap for a being (0..1) from its metric counts, or null if no moment was counted. */
export function meanRecallOverlap(day: Record<string, number>, being: string): number | null {
  const k = recallOverlapKeys(being);
  return day[k.n] ? (day[k.milli] ?? 0) / day[k.n] / 1000 : null;
}

/**
 * How much each moment's recall repeats the moment before, per being (#353): does recall feed itself? The previous
 * moment's memory ids are kept here in memory only, never stored; after a restart the first moment just sets them.
 */
export class RecallOverlap {
  private last = new Map<string, Set<number>>();
  constructor(private metrics: Pick<Metrics, 'bump'>) {}

  /** Records this moment's recalled memory ids for a being; returns the overlap with its previous moment, if any. */
  record(being: string, ids: Iterable<number>, now = Date.now()): number | undefined {
    const cur = new Set(ids);
    const prev = this.last.get(being);
    this.last.set(being, cur);
    if (!prev) return undefined;
    const j = jaccard(prev, cur);
    const k = recallOverlapKeys(being);
    this.metrics.bump(k.milli, now, Math.round(j * 1000));
    this.metrics.bump(k.n, now);
    return j;
  }
}

/**
 * The keys of the recall trial's per-day record (#367), per being, counts only: never text, never a memory.
 * - `recall_mode:<being>:<mode>`: moments recalled under that mode that day, so the analysis never has to trust the calendar;
 * - `goal_changes:<being>`: times its goal's text changed;
 * - `moves:<being>`: trips it set off on to another place;
 * - `place_moments:<being>:<placeId>`: moments spent at a place (a public location id), so a day's distinct places are the
 *   keys of that being with a count above 0.
 */
export const recallModeKey = (being: string, mode: string) => `recall_mode:${being}:${mode}`;
export const goalChangesKey = (being: string) => `goal_changes:${being}`;
export const movesKey = (being: string) => `moves:${being}`;
export const placeMomentsKey = (being: string, placeId: string) => `place_moments:${being}:${placeId}`;

/** How many different places a being spent moments in on a day, from its metric counts. */
export function distinctPlaces(day: Record<string, number>, being: string): number {
  const prefix = `place_moments:${being}:`;
  return Object.entries(day).filter(([k, n]) => k.startsWith(prefix) && n > 0).length;
}
