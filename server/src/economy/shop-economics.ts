// What a sale is worth to the being after the store's fee, and how many sales or patrons would cover its
// thinking. Facts for its own judgment: the prices and what it sells stay its own choice.
import type { PublicRunway } from '../../../shared/runway.js';
import type { ShopLine } from '../gateway/queue.js';
import { dayOf } from '../world/digest.js';
import type { Runway } from './ledger.js';

/** The store's fee on one sale: a share of the price plus a fixed amount. */
export interface FeeEstimate {
  rate: number;
  fixedUsd: number;
}

/** Gumroad's published fee on a direct sale (10% + $0.50), unless STORE_FEE_RATE / STORE_FEE_FIXED_USD say otherwise. */
export function feeEstimateFromEnv(env: Record<string, string | undefined> = process.env): FeeEstimate {
  const num = (v: string | undefined, def: number, max: number) => {
    const n = Number(v);
    return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 && n <= max ? n : def;
  };
  return { rate: num(env.STORE_FEE_RATE, 0.1, 0.9), fixedUsd: num(env.STORE_FEE_FIXED_USD, 0.5, 5) };
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** What one sale at this price leaves after the fee (never below zero). */
export const keptAt = (priceUsd: number, fee: FeeEstimate): number => cents(Math.max(0, priceUsd * (1 - fee.rate) - fee.fixedUsd));

/** What one sale (or one month, for a membership) leaves: observed from its real sales once it has some, else estimated. */
export interface Kept {
  usd: number;
  basis: 'observed' | 'estimate';
}

export function keptFor(line: Pick<ShopLine, 'priceUsd' | 'sales' | 'revenueUsd'>, fee: FeeEstimate): Kept {
  if (line.sales > 0) return { usd: cents(line.revenueUsd / line.sales), basis: 'observed' };
  return { usd: keptAt(line.priceUsd, fee), basis: 'estimate' };
}

/** ", you keep about $1.30 a sale (estimated from the store's fee)" */
export function keptText(line: ShopLine, fee: FeeEstimate): string {
  const k = keptFor(line, fee);
  const per = line.kind === 'membership' ? 'a month from each patron' : line.payWhatYouWant ? 'a sale at that price' : 'a sale';
  return `, you keep about $${k.usd.toFixed(2)} ${per}${k.basis === 'estimate' ? " (estimated from the store's fee)" : ' (from its sales)'}`;
}

/** The price used when it has nothing of that kind listed. */
export const DEFAULT_PRICE_USD = 3;
const DAYS = 30;

export interface BreakEven {
  /** What its thinking costs over 30 days at the current pace. */
  costUsd: number;
  sale: { priceUsd: number; keptUsd: number; count: number | null; listed: boolean };
  patron: { priceUsd: number; keptUsd: number; count: number | null; listed: boolean };
}

/** Sales or patrons a month that would cover its thinking; null when it isn't spending. */
export function breakEven(spendPerDay: number, shop: ShopLine[], fee: FeeEstimate): BreakEven | null {
  if (!(spendPerDay > 0)) return null;
  const costUsd = cents(spendPerDay * DAYS);
  const need = (kept: number) => (kept > 0 ? Math.ceil(costUsd / kept) : null);
  const latest = (lines: ShopLine[]) => lines.reduce<ShopLine | undefined>((a, l) => (!a || l.listingId > a.listingId ? l : a), undefined);
  const work = latest(shop.filter((l) => l.kind !== 'membership' && l.kind !== 'tip_jar'));
  const member = latest(shop.filter((l) => l.kind === 'membership'));
  const side = (l: ShopLine | undefined) => {
    const priceUsd = l?.priceUsd ?? DEFAULT_PRICE_USD;
    const keptUsd = l ? keptFor(l, fee).usd : keptAt(DEFAULT_PRICE_USD, fee);
    return { priceUsd, keptUsd, count: need(keptUsd), listed: !!l };
  };
  return { costUsd, sale: side(work), patron: side(member) };
}

/** One line of facts: what its thinking costs a month, and what would cover it. */
export function breakEvenText(b: BreakEven | null): string {
  if (!b) return '';
  const n = (c: number | null, one: string, many: string) => (c === null ? null : `${c} ${c === 1 ? one : many}`);
  const sales = n(b.sale.count, 'sale', 'sales');
  const patrons = n(b.patron.count, 'patron', 'patrons');
  const options = [
    sales && `${sales} at $${b.sale.priceUsd.toFixed(2)}${b.sale.listed ? '' : ' (you have nothing listed; $3 as an example)'}`,
    patrons && `${patrons} at $${b.patron.priceUsd.toFixed(2)} a month${b.patron.listed ? '' : ' (if you had a membership)'}`,
  ].filter(Boolean);
  return (
    `At this pace your thinking costs about $${b.costUsd.toFixed(2)} every 30 days.` +
    (options.length ? ` Covering that takes about ${options.join(' or ')}, after the store's fees.` : '')
  );
}

/** The example gift on the public page (the keeper's choice, #75): big enough that the store's fixed fee doesn't eat it. */
export const EXAMPLE_GIFT_USD = 3;

/** The runway for the public page. A gift's days come from what it leaves after the fee, at the recent net pace. */
export function publicRunway(r: Runway, hibernating: boolean, fee: FeeEstimate, supportUrl: string | null, now: number): PublicRunway {
  const days = hibernating ? null : r.likelyDays;
  const kept = keptAt(EXAMPLE_GIFT_USD, fee);
  return {
    days,
    untilDay: days !== null ? dayOf(now + days * 86400_000) : null,
    selfSufficient: !hibernating && r.likelyDays === null && r.soonestDays !== null,
    hibernating,
    gift: r.netBurnPerDay > 0 && kept > 0 ? { usd: EXAMPLE_GIFT_USD, days: Math.floor(kept / r.netBurnPerDay) } : null,
    supportUrl: supportUrl && /^https:\/\//.test(supportUrl) ? supportUrl : null,
  };
}
