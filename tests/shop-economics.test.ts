import { describe, expect, it } from 'vitest';
import { breakEven, breakEvenText, feeEstimateFromEnv, keptAt, keptFor } from '../server/src/economy/shop-economics';
import type { ShopLine } from '../server/src/gateway/queue';

const fee = { rate: 0.1, fixedUsd: 0.5 };
const line = (over: Partial<ShopLine>): ShopLine => ({
  listingId: 1,
  kind: 'work',
  title: 'x',
  priceUsd: 2,
  payWhatYouWant: false,
  daysListed: 1,
  sales: 0,
  revenueUsd: 0,
  lastSaleAt: null,
  ...over,
});

describe('what a sale is worth after the fee', () => {
  it("uses Gumroad's published fee unless set, and ignores nonsense", () => {
    expect(feeEstimateFromEnv({})).toEqual({ rate: 0.1, fixedUsd: 0.5 });
    expect(feeEstimateFromEnv({ STORE_FEE_RATE: '0.3', STORE_FEE_FIXED_USD: '0' })).toEqual({ rate: 0.3, fixedUsd: 0 });
    expect(feeEstimateFromEnv({ STORE_FEE_RATE: '-1', STORE_FEE_FIXED_USD: 'lots' })).toEqual({ rate: 0.1, fixedUsd: 0.5 });
  });

  it('estimates before any sale, then uses what sales really left', () => {
    expect(keptAt(1, fee)).toBe(0.4);
    expect(keptAt(2, fee)).toBe(1.3);
    expect(keptAt(4, fee)).toBe(3.1);
    expect(keptAt(0.5, fee)).toBe(0); // never below zero
    expect(keptFor(line({ priceUsd: 2 }), fee)).toEqual({ usd: 1.3, basis: 'estimate' });
    expect(keptFor(line({ priceUsd: 2, sales: 2, revenueUsd: 2.4 }), fee)).toEqual({ usd: 1.2, basis: 'observed' });
  });
});

describe('what would cover its thinking', () => {
  it('works it out from its newest listing and membership', () => {
    const shop = [
      line({ listingId: 1, priceUsd: 1 }),
      line({ listingId: 4, priceUsd: 2 }),
      line({ listingId: 2, kind: 'tip_jar', priceUsd: 50 }),
      line({ listingId: 3, kind: 'membership', priceUsd: 5 }),
    ];
    const b = breakEven(0.12, shop, fee)!;
    expect(b.costUsd).toBe(3.6);
    expect(b.sale).toEqual({ priceUsd: 2, keptUsd: 1.3, count: 3, listed: true }); // 3.60 / 1.30 → 3
    expect(b.patron).toEqual({ priceUsd: 5, keptUsd: 4, count: 1, listed: true });
    expect(breakEvenText(b)).toBe(
      "At this pace your thinking costs about $3.60 every 30 days. Covering that takes about 3 sales at $2.00 or 1 patron at $5.00 a month, after the store's fees.",
    );
  });

  it('uses $3 as an example when nothing of that kind is listed', () => {
    const b = breakEven(0.12, [], fee)!;
    expect(b.sale).toEqual({ priceUsd: 3, keptUsd: 2.2, count: 2, listed: false });
    expect(breakEvenText(b)).toContain(
      '2 sales at $3.00 (you have nothing listed; $3 as an example) or 2 patrons at $3.00 a month (if you had a membership)',
    );
  });

  it('says nothing when it is not spending, and skips a price that leaves nothing', () => {
    expect(breakEven(0, [], fee)).toBeNull();
    expect(breakEvenText(null)).toBe('');
    const b = breakEven(0.1, [line({ priceUsd: 0.5 })], fee)!;
    expect(b.sale.count).toBeNull();
    expect(breakEvenText(b)).not.toContain('sale');
  });
});
