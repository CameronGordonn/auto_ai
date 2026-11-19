// The week in numbers: what the being made, sold and spent, what visitors did. Public-safe aggregates only
// (no visitor names, chat or mention text), read by the weekly review routine and by the being itself.
import type { DB } from '../db.js';
import type { WalletStatus } from '../economy/ledger.js';
import type { ShopLine } from '../gateway/queue.js';
import { buildDigest, dayBounds, dayOf, type Digest } from './digest.js';
import { arrivals, arrivalsText, type Metrics, type ViaSource } from './metrics.js';

export interface ReviewDeps {
  db: DB;
  beingName: string;
  wallet: WalletStatus;
  shop: ShopLine[];
  metrics: Metrics;
  requests: Array<{ id: number; name: string; description: string; why: string; status: string; note: string; at: number }>;
  beliefs: readonly string[];
  goal: string;
  journal: Array<{ at: number; text: string }>;
  version: string;
}

export interface Review {
  generatedAt: string;
  version: string;
  being: string;
  days: string[]; // oldest first
  digests: Array<Pick<Digest, 'day' | 'sentences' | 'counts'>>;
  money: { balanceUsd: number; runwayDays: number | null; burnPerDayUsd: number; spentUsd: number; earnedUsd: number; topUpsUsd: number; hibernating: boolean };
  shop: Array<ShopLine & { clicks: number }>;
  donateClicks: number;
  visitors: { visits: number; chats: number; /** Taps on "Say hello" under its name tag. */ helloClicks: number; offerings: number; studioOpens: number; workOpens: Record<string, number>; arrivedVia: Partial<Record<ViaSource, number>> };
  perDay: Record<string, Record<string, number>>;
  worksMade: Record<string, number>;
  abilityRequests: ReviewDeps['requests'];
  mind: { goal: string; beliefs: readonly string[]; journal: Array<{ at: string; text: string }> };
}

const round = (n: number) => Math.round(n * 100) / 100;

export function lastDays(n: number, now = Date.now()): string[] {
  const days = new Set<string>();
  for (let i = n - 1; i >= 0; i--) days.add(dayOf(now - i * 86400_000));
  return [...days];
}

export function buildReview(d: ReviewDeps, nDays = 7, now = Date.now()): Review {
  const days = lastDays(Math.max(1, Math.min(31, nDays)), now);
  const from = dayBounds(days[0])!.from;
  const sum = (kind: string) => (d.db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE kind = ? AND at >= ?').get(kind, from) as { s: number }).s;
  const totals = d.metrics.totals(days);
  const workOpens = Object.fromEntries(Object.entries(totals).filter(([k]) => k.startsWith('work_open:')).map(([k, n]) => [k.slice(10), n]));
  const worksMade = Object.fromEntries((d.db.prepare('SELECT kind, COUNT(*) AS n FROM artifacts WHERE at >= ? GROUP BY kind').all(from) as Array<{ kind: string; n: number }>).map((r) => [r.kind, r.n]));
  return {
    generatedAt: new Date(now).toISOString(),
    version: d.version,
    being: d.beingName,
    days,
    digests: days.map((day) => buildDigest(d.db, day, d.beingName)!).map(({ day, sentences, counts }) => ({ day, sentences, counts })),
    money: {
      balanceUsd: round(d.wallet.balance),
      runwayDays: d.wallet.burnPerDay > 0 ? Math.floor(d.wallet.balance / d.wallet.burnPerDay) : null,
      burnPerDayUsd: round(d.wallet.burnPerDay),
      spentUsd: round(-sum('compute')),
      earnedUsd: round(sum('income') + sum('refund')),
      topUpsUsd: round(sum('support')),
      hibernating: d.wallet.hibernating,
    },
    shop: d.shop.map((l) => ({ ...l, revenueUsd: round(l.revenueUsd), clicks: totals[`buy:${l.listingId}`] ?? 0 })),
    donateClicks: totals.donate ?? 0,
    visitors: { visits: totals.visits ?? 0, chats: totals.chat ?? 0, helloClicks: totals.say_hello ?? 0, offerings: totals.offering ?? 0, studioOpens: totals.studio_open ?? 0, workOpens, arrivedVia: arrivals(totals) },
    perDay: d.metrics.byDay(days),
    worksMade,
    abilityRequests: d.requests,
    mind: { goal: d.goal, beliefs: d.beliefs, journal: d.journal.filter((j) => j.at >= from).map((j) => ({ at: new Date(j.at).toISOString(), text: j.text })) },
  };
}

/** A few plain lines for the being's own weekly look-back. */
export function weekInNumbers(r: Review): string {
  const made = Object.entries(r.worksMade).map(([k, n]) => `${n} ${k === 'art' ? (n === 1 ? 'artwork' : 'artworks') : k === 'writing' ? (n === 1 ? 'piece of writing' : 'pieces of writing') : k === 'music' ? (n === 1 ? 'piece of music' : 'pieces of music') : `${k} project${n === 1 ? '' : 's'}`}`);
  const sold = r.shop.filter((l) => l.kind !== 'tip_jar' && l.kind !== 'membership');
  const best = [...sold].sort((a, b) => b.clicks - a.clicks)[0];
  const lines = [
    `Made: ${made.length ? made.join(', ') : 'nothing new'}.`,
    `Visitors: ${r.visitors.visits} visits, ${r.visitors.chats} messages to you, ${r.visitors.offerings} offerings.${arrivalsText(r.visitors.arrivedVia) ? ` Came through: ${arrivalsText(r.visitors.arrivedVia)}.` : ''}`,
    `Shop: ${sold.length} listing${sold.length === 1 ? '' : 's'}; people clicked to buy ${sold.reduce((s, l) => s + l.clicks, 0)} times${best && best.clicks ? ` (most: "${best.title}", ${best.clicks})` : ''}; ${r.donateClicks} clicked to donate.`,
    `Money: spent $${r.money.spentUsd.toFixed(2)} thinking, earned $${r.money.earnedUsd.toFixed(2)}${r.money.topUpsUsd ? `, your keeper added $${r.money.topUpsUsd.toFixed(2)}` : ''}. Wallet $${r.money.balanceUsd.toFixed(2)}${r.money.runwayDays !== null ? `, about ${r.money.runwayDays} days at this pace` : ''}.`,
  ];
  return lines.join('\n');
}
