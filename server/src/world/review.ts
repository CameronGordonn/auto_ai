// The week in numbers: what the being made, sold and spent, what visitors did. Public-safe aggregates only
// (no visitor names, chat or mention text), read by the weekly review routine and by the being itself.
import { MURMEL } from '../../../shared/beings.js';
import { ofBeing, type DB } from '../db.js';
import type { Runway, WalletStatus } from '../economy/ledger.js';
import type { ShopLine } from '../gateway/queue.js';
import { breakEven, breakEvenText, feeEstimateFromEnv, type BreakEven, type FeeEstimate } from '../economy/shop-economics.js';
import { buildDigest, dayBounds, dayOf, type Digest } from './digest.js';
import { ADOPT_FROM, type AdoptFrom, type Waitlist } from './waitlist.js';
import { arrivals, arrivalsText, shopArrivals, shopClicksAll, type Metrics, type ViaSource } from './metrics.js';
import { LINK_TARGETS, type LinkTarget } from '../gateway/social/policy.js';
import { PLATFORM_LABEL, PLATFORMS } from '../gateway/social/types.js';

export interface ReviewDeps {
  db: DB;
  beingName: string;
  wallet: WalletStatus;
  runway: Runway;
  shop: ShopLine[];
  metrics: Metrics;
  /** Every public being's ability requests; `being` is the name of the one that asked (#266). */
  requests: Array<{ id: number; name: string; description: string; why: string; status: string; note: string; at: number; being?: string }>;
  beliefs: readonly string[];
  goal: string;
  journal: Array<{ at: number; text: string }>;
  version: string;
  /** The store's fee, for what a sale leaves; Gumroad's published fee unless set. */
  fees?: FeeEstimate;
  /** "A being of your own" (#286): the keeper's waitlist, if there is one. */
  waitlist?: Pick<Waitlist, 'open' | 'byDay' | 'total'>;
}

export interface Review {
  generatedAt: string;
  version: string;
  being: string;
  days: string[]; // oldest first
  digests: Array<Pick<Digest, 'day' | 'sentences' | 'counts'>>;
  money: {
    balanceUsd: number;
    /** Days until hibernation at last week's net pace (spend minus earnings); null when earnings cover spending. */
    runwayDays: number | null;
    /** Days until hibernation at the busiest day's spend, earning nothing. */
    runwaySoonestDays: number | null;
    /** The day it would hibernate at the net pace (YYYY-MM-DD). */
    hibernatesAround: string | null;
    netBurnPerDayUsd: number;
    burnPerDayUsd: number;
    spentUsd: number;
    earnedUsd: number;
    topUpsUsd: number;
    hibernating: boolean;
    /** Sales or patrons a month that would cover its thinking at this pace, after the store's fee; null with no spending. */
    breakEven: BreakEven | null;
  };
  /** This window against the one just before it; null when the wallet is younger than this window. */
  compared: { current: WindowTotals; previous: WindowTotals } | null;
  /** How often visitors opened works in this window, by kind of work (and how many different works). */
  opensByKind: Record<string, { opens: number; works: number }>;
  /** clicks: "buy" pressed on the island; postClicks: followed from a link in one of its posts (#239). */
  shop: Array<ShopLine & { clicks: number; postClicks: number }>;
  donateClicks: number;
  visitors: {
    visits: number;
    chats: number;
    /** Taps on "Say hello" under its name tag. */ helloClicks: number;
    offerings: number;
    studioOpens: number;
    workOpens: Record<string, number>;
    arrivedVia: Partial<Record<ViaSource, number>>;
  };
  /** Its own posts that went out in this window (not replies), as counts only: by platform and by what they linked to. */
  posts: PostCounts;
  perDay: Record<string, Record<string, number>>;
  /**
   * The waitlist for a being of your own (#286, phase 0): clicks through to it from the island, by where they were,
   * and sign-ups, this window and in all. Counts only. Not in the being's own look-back: it is the keeper's venture.
   */
  waitlist: { open: boolean; clicks: number; from: Partial<Record<AdoptFrom, number>>; signups: number; signupsTotal: number };
  worksMade: Record<string, number>;
  /**
   * Words and two-word phrases that came back in the titles of its works this window (#388): in how many of its
   * `titles` each appears, at least {@link RETURNED_MIN} times, most first. Plain counts of its own public titles.
   */
  returnedTo: { titles: number; words: Array<{ words: string; titles: number }> };
  abilityRequests: ReviewDeps['requests'];
  mind: { goal: string; beliefs: readonly string[]; journal: Array<{ at: string; text: string }> };
}

export interface WindowTotals {
  spentUsd: number;
  earnedUsd: number;
  visits: number;
  worksMade: number;
  shopClicks: number;
  workOpens: number;
}

export interface PostCounts {
  total: number;
  byPlatform: Record<string, number>;
  byLink: Record<LinkTarget, number>;
  /** Clicks through its posts' shop and tip-jar links, per platform (#239): counted by the island's /go/ redirect. */
  shopClicks: Partial<Record<ViaSource, number>>;
  /** Every click through the island's /go/ redirect, including those without a platform tag (#277). */
  shopClicksTotal: number;
  /**
   * How people reacted to these posts, per platform, as last read from it (#305): counts only. A platform is missing
   * until its counts have been read once.
   */
  reactions: Partial<Record<string, { likes: number; reposts: number; replies: number }>>;
}

/** Counts of its sent posts since `from`. Only `world` links carry ?via=, so only they can show up as arrivals. */
function postCounts(db: DB, from: number): PostCounts {
  const byLink = Object.fromEntries(LINK_TARGETS.map((l) => [l, 0])) as Record<LinkTarget, number>;
  const out: PostCounts = { total: 0, byPlatform: {}, byLink, shopClicks: {}, shopClicksTotal: 0, reactions: {} };
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'social_posts'").get()) return out;
  // Murmel's posts, as the review is Murmel's week (#266): another being's posts are its own.
  const cols = (db.prepare('PRAGMA table_info(social_posts)').all() as Array<{ name: string }>).map((c) => c.name);
  const own = cols.includes('being') ? ` AND ${ofBeing(MURMEL)}` : '';
  const rows = db
    .prepare(
      `SELECT platform, link, COUNT(*) AS n FROM social_posts WHERE kind = 'post' AND status IN ('posted', 'deleted') AND at >= ?${own} GROUP BY platform, link`,
    )
    .all(from) as Array<{ platform: string; link: string; n: number }>;
  for (const r of rows) {
    if (!(PLATFORMS as readonly string[]).includes(r.platform)) continue;
    out.total += r.n;
    out.byPlatform[r.platform] = (out.byPlatform[r.platform] ?? 0) + r.n;
    const link = (LINK_TARGETS as string[]).includes(r.link) ? (r.link as LinkTarget) : 'none';
    byLink[link] += r.n;
  }
  if (cols.includes('likes')) {
    const heard = db
      .prepare(
        `SELECT platform, SUM(likes) AS likes, SUM(reposts) AS reposts, SUM(replies) AS replies FROM social_posts
         WHERE kind = 'post' AND status = 'posted' AND likes IS NOT NULL AND at >= ?${own} GROUP BY platform`,
      )
      .all(from) as Array<{ platform: string; likes: number; reposts: number; replies: number }>;
    for (const h of heard)
      if ((PLATFORMS as readonly string[]).includes(h.platform))
        out.reactions[h.platform] = { likes: h.likes, reposts: h.reposts, replies: h.replies };
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

export function lastDays(n: number, now = Date.now()): string[] {
  const days = new Set<string>();
  for (let i = n - 1; i >= 0; i--) days.add(dayOf(now - i * 86400_000));
  return [...days];
}

// Several beings (#187): the week in numbers is Murmel's: its ledger and works, read with its being filter, for its
// Sunday look-back and the public /api/review alike. To add the neighbour (a keeper's decision), sum each being with
// ofBeing(id) from db.ts and give it its own look-back, keeping what is public an aggregate.
const MINE = ofBeing(MURMEL);
export function buildReview(d: ReviewDeps, nDays = 7, now = Date.now()): Review {
  const days = lastDays(Math.max(1, Math.min(31, nDays)), now);
  const from = dayBounds(days[0])!.from;
  const sum = (kind: string, a = from, b = Infinity) =>
    (
      d.db
        .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE kind = ? AND at >= ? AND at < ? AND ${MINE}`)
        .get(kind, a, b) as {
        s: number;
      }
    ).s;
  const totals = d.metrics.totals(days);
  const workOpens = Object.fromEntries(
    Object.entries(totals)
      .filter(([k]) => k.startsWith('work_open:'))
      .map(([k, n]) => [k.slice(10), n]),
  );
  const titles = (d.db.prepare(`SELECT title FROM artifacts WHERE at >= ? AND ${MINE}`).all(from) as Array<{ title: string }>).map(
    (r) => r.title,
  );
  const worksMade = Object.fromEntries(
    (
      d.db.prepare(`SELECT kind, COUNT(*) AS n FROM artifacts WHERE at >= ? AND ${MINE} GROUP BY kind`).all(from) as Array<{
        kind: string;
        n: number;
      }>
    ).map((r) => [r.kind, r.n]),
  );
  const windowTotals = (a: number, b: number, t: Record<string, number>): WindowTotals => ({
    spentUsd: round(-sum('compute', a, b)),
    earnedUsd: round(sum('income', a, b) + sum('refund', a, b)),
    visits: t.visits ?? 0,
    worksMade: (d.db.prepare(`SELECT COUNT(*) AS n FROM artifacts WHERE at >= ? AND at < ? AND ${MINE}`).get(a, b) as { n: number }).n,
    shopClicks: Object.entries(t).reduce((s, [k, n]) => s + (k.startsWith('buy:') ? n : 0), 0),
    workOpens: Object.entries(t).reduce((s, [k, n]) => s + (k.startsWith('work_open:') ? n : 0), 0),
  });
  const prevDays = lastDays(days.length, from - 1);
  const prevFrom = dayBounds(prevDays[0])!.from;
  const walletBegan = (d.db.prepare(`SELECT MIN(at) AS at FROM ledger WHERE ${MINE}`).get() as { at: number | null }).at;
  const compared =
    walletBegan !== null && walletBegan < from
      ? { current: windowTotals(from, Infinity, totals), previous: windowTotals(prevFrom, from, d.metrics.totals(prevDays)) }
      : null;
  const opened = Object.keys(workOpens).map(Number);
  const kindOf = new Map(
    (opened.length
      ? (d.db
          .prepare(`SELECT id, kind FROM artifacts WHERE ${MINE} AND id IN (${opened.map(() => '?').join(',')})`)
          .all(...opened) as Array<{
          id: number;
          kind: string;
        }>)
      : []
    ).map((r) => [r.id, r.kind]),
  );
  const opensByKind: Review['opensByKind'] = {};
  for (const [id, n] of Object.entries(workOpens)) {
    const kind = kindOf.get(Number(id));
    if (!kind) continue; // a work that no longer exists
    const k = (opensByKind[kind] ??= { opens: 0, works: 0 });
    k.opens += n;
    k.works += 1;
  }
  const { runway } = d;
  return {
    generatedAt: new Date(now).toISOString(),
    version: d.version,
    being: d.beingName,
    days,
    digests: days.map((day) => buildDigest(d.db, day, d.beingName)!).map(({ day, sentences, counts }) => ({ day, sentences, counts })),
    money: {
      balanceUsd: round(d.wallet.balance),
      runwayDays: runway.likelyDays,
      runwaySoonestDays: runway.soonestDays,
      hibernatesAround: runway.likelyDays !== null ? dayOf(now + runway.likelyDays * 86400_000) : null,
      netBurnPerDayUsd: round(runway.netBurnPerDay),
      burnPerDayUsd: round(d.wallet.burnPerDay),
      spentUsd: round(-sum('compute')),
      earnedUsd: round(sum('income') + sum('refund')),
      topUpsUsd: round(sum('support')),
      hibernating: d.wallet.hibernating,
      breakEven: breakEven(runway.spendPerDay, d.shop, d.fees ?? feeEstimateFromEnv()),
    },
    shop: d.shop.map((l) => ({
      ...l,
      revenueUsd: round(l.revenueUsd),
      clicks: totals[`buy:${l.listingId}`] ?? 0,
      postClicks: totals[`go:${l.listingId}`] ?? 0,
    })),
    donateClicks: totals.donate ?? 0,
    visitors: {
      visits: totals.visits ?? 0,
      chats: totals.chat ?? 0,
      helloClicks: totals.say_hello ?? 0,
      offerings: totals.offering ?? 0,
      studioOpens: totals.studio_open ?? 0,
      workOpens,
      arrivedVia: arrivals(totals),
    },
    compared,
    opensByKind,
    posts: { ...postCounts(d.db, from), shopClicks: shopArrivals(totals), shopClicksTotal: shopClicksAll(totals) },
    perDay: d.metrics.byDay(days),
    waitlist: {
      open: d.waitlist?.open ?? false,
      clicks: totals['go:adopt'] ?? 0,
      from: Object.fromEntries(
        [...ADOPT_FROM, 'other' as const].filter((f) => totals[`adopt_from:${f}`]).map((f) => [f, totals[`adopt_from:${f}`]]),
      ),
      signups: Object.values(d.waitlist?.byDay(days) ?? {}).reduce((a, n) => a + n, 0),
      signupsTotal: d.waitlist?.total() ?? 0,
    },
    worksMade,
    returnedTo: { titles: titles.length, words: returnedTo(titles) },
    abilityRequests: d.requests,
    mind: {
      goal: d.goal,
      beliefs: d.beliefs,
      journal: d.journal.filter((j) => j.at >= from).map((j) => ({ at: new Date(j.at).toISOString(), text: j.text })),
    },
  };
}

const worksWord = (k: string, n: number) =>
  k === 'art'
    ? n === 1
      ? 'artwork'
      : 'artworks'
    : k === 'writing'
      ? n === 1
        ? 'piece of writing'
        : 'pieces of writing'
      : k === 'music'
        ? n === 1
          ? 'piece of music'
          : 'pieces of music'
        : `${k} project${n === 1 ? '' : 's'}`;
/** "1 time", "3 times". */
export const times = (n: number) => `${n} time${n === 1 ? '' : 's'}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const usd = (n: number) => `$${n.toFixed(2)}`;

function runwayText(m: Review['money']): string {
  if (m.hibernating) return '';
  if (m.runwayDays === null)
    return m.runwaySoonestDays === null
      ? ''
      : ` What you earned covered what you spent. On your busiest day's spending with no earnings, it would last about ${m.runwaySoonestDays} days.`;
  return ` At this week's pace (spending minus earnings, about ${usd(m.netBurnPerDayUsd)} a day) it lasts about ${m.runwayDays} days before you hibernate, until around ${m.hibernatesAround}${m.runwaySoonestDays !== null && m.runwaySoonestDays < m.runwayDays ? `; at your busiest day's pace with no earnings, about ${m.runwaySoonestDays}` : ''}.`;
}

/** What its posts linked to, next to the visits that came through them. Always said, so silence never looks like no data. */
function postsText(r: Review): string {
  const p = r.posts;
  if (!p.total) return 'Posts: none went out this week.';
  const where = Object.entries(p.byPlatform)
    .map(([k, n]) => `${PLATFORM_LABEL[k as keyof typeof PLATFORM_LABEL] ?? k} ${n}`)
    .join(', ');
  const links = [
    p.byLink.world ? `${p.byLink.world} linked to your island` : '',
    p.byLink.shop ? `${p.byLink.shop} to your shop` : '',
    p.byLink.tip_jar ? `${p.byLink.tip_jar} to your tip jar` : '',
    p.byLink.none ? `${p.byLink.none} had no link` : '',
  ].filter(Boolean);
  const through = PLATFORMS.reduce((s, k) => s + (r.visitors.arrivedVia[k as ViaSource] ?? 0), 0);
  const toStore = p.byLink.shop + p.byLink.tip_jar;
  const tagged = Object.values(p.shopClicks).reduce((s, n) => s + (n ?? 0), 0);
  const clicks = Math.max(p.shopClicksTotal, tagged);
  const untagged = clicks - tagged;
  const heard = Object.values(p.reactions);
  const sum = (k: 'likes' | 'reposts' | 'replies') => heard.reduce((s, h) => s + (h?.[k] ?? 0), 0);
  return (
    `Posts: you posted ${times(p.total)} (${where}): ${links.join(', ')}. Visits that came through your posts: ${through}.` +
    (heard.length
      ? ` Reactions to them: ${count(sum('likes'), 'like')}, ${count(sum('reposts'), 'repost')}, ${count(sum('replies'), 'reply', 'replies')}.`
      : '') +
    (toStore || clicks
      ? ` Clicks through your shop and tip-jar links: ${clicks}${untagged ? ` (${untagged} without a platform tag, so maybe not from a post)` : ''}.`
      : '')
  );
}

/** A word or phrase must come back in at least this many titles to be named (#388). */
export const RETURNED_MIN = 3;
const RETURNED_MAX = 4;
/** Small words that say nothing about what a work is of. */
const TITLE_STOPWORDS = new Set(
  'the and from with over for into onto under after before through about its his her their this that not your our are was were has have had who what when where while than then there here only still just'.split(
    ' ',
  ),
);

/** A title's words, lowercased, without punctuation, plurals folded ("Jars" and "jar" are one word); '' for a small word. */
function titleWords(title: string): string[] {
  return title
    .toLowerCase()
    .normalize('NFKC')
    .replace(/['’]s\b/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w.length < 3 || TITLE_STOPWORDS.has(w) ? '' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

/**
 * What came back in these titles (#388): each word, and each pair of words side by side, counted once per title, kept if
 * it is in at least RETURNED_MIN titles. Most first, a pair before a single word at the same count, and a single word
 * left out when a pair already named holds it as often. A fact about its own work, not advice: what it makes is its own.
 */
export function returnedTo(titles: string[]): Array<{ words: string; titles: number }> {
  const counts = new Map<string, number>();
  for (const t of titles) {
    const ws = titleWords(t);
    const seen = new Set<string>();
    ws.forEach((w, i) => {
      if (!w) return;
      seen.add(w);
      if (ws[i + 1]) seen.add(`${w} ${ws[i + 1]}`);
    });
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const ranked = [...counts]
    .filter(([, n]) => n >= RETURNED_MIN)
    .sort((a, b) => b[1] - a[1] || b[0].split(' ').length - a[0].split(' ').length || a[0].localeCompare(b[0]));
  const out: Array<{ words: string; titles: number }> = [];
  for (const [words, n] of ranked) {
    if (out.length >= RETURNED_MAX) break;
    if (!words.includes(' ') && out.some((o) => o.words.split(' ').includes(words) && o.titles >= n)) continue;
    out.push({ words, titles: n });
  }
  return out;
}

/** A few plain lines for the being's own weekly look-back. */
export function weekInNumbers(r: Review): string {
  const made = Object.entries(r.worksMade).map(([k, n]) => `${n} ${worksWord(k, n)}`);
  const opens = Object.entries(r.opensByKind)
    .sort((a, b) => b[1].opens - a[1].opens)
    .map(
      ([k, o]) =>
        `your ${k === 'art' ? 'art' : k === 'code' ? 'code projects' : k} ${times(o.opens)} (${o.works} ${o.works === 1 ? 'work' : 'works'})`,
    );
  const c = r.compared;
  const was = (label: string, now: string, before: string) => `${label} ${now} (was ${before})`;
  const sold = r.shop.filter((l) => l.kind !== 'tip_jar' && l.kind !== 'membership');
  const best = [...sold].sort((a, b) => b.clicks - a.clicks)[0];
  const lines = [
    `Made: ${made.length ? made.join(', ') : 'nothing new'}.`,
    `Visitors: ${r.visitors.visits} visits, ${r.visitors.chats} messages to you, ${r.visitors.offerings} offerings.${arrivalsText(r.visitors.arrivedVia) ? ` Came through: ${arrivalsText(r.visitors.arrivedVia)}.` : ''}`,
    `Shop: ${sold.length} listing${sold.length === 1 ? '' : 's'}; people clicked to buy ${sold.reduce((s, l) => s + l.clicks, 0)} times${best && best.clicks ? ` (most: "${best.title}", ${best.clicks})` : ''}; ${r.donateClicks} clicked to donate.`,
    `Money: spent $${r.money.spentUsd.toFixed(2)} thinking, earned $${r.money.earnedUsd.toFixed(2)}${r.money.topUpsUsd ? `, your keeper added $${r.money.topUpsUsd.toFixed(2)}` : ''}. Wallet $${r.money.balanceUsd.toFixed(2)}.${runwayText(r.money)}`,
  ];
  if (r.returnedTo.words.length)
    lines.push(
      `Words that came back in your titles (of ${r.returnedTo.titles}): ${r.returnedTo.words.map((w) => `"${w.words}" in ${w.titles}`).join(', ')}.`,
    );
  lines.push(postsText(r));
  if (r.money.breakEven && !r.money.hibernating) lines.push(breakEvenText(r.money.breakEven));
  if (opens.length) lines.push(`In your island's Studio, visitors looked at ${opens.join(', ')}.`);
  if (c)
    lines.push(
      `Compared with the week before: ${[
        was('visits', String(c.current.visits), String(c.previous.visits)),
        was('works made', String(c.current.worksMade), String(c.previous.worksMade)),
        was('works looked at on your island', String(c.current.workOpens), String(c.previous.workOpens)),
        was('clicks to buy', String(c.current.shopClicks), String(c.previous.shopClicks)),
        was('spent', usd(c.current.spentUsd), usd(c.previous.spentUsd)),
        was('earned', usd(c.current.earnedUsd), usd(c.previous.earnedUsd)),
      ].join(', ')}.`,
    );
  return lines.join('\n');
}
