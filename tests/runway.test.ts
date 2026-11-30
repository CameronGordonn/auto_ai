import { describe, expect, it } from 'vitest';
import { dayWords, spanWords, walletHtml } from '../client/src/runway-words';
import { publicRunway } from '../server/src/economy/shop-economics';
import type { PublicRunway } from '../shared/runway';

const fee = { rate: 0.1, fixedUsd: 0.5 };
const now = new Date(2027, 0, 10, 12, 0).getTime();
const runway = (over = {}) => ({ basisDays: 7, spendPerDay: 0.1, netBurnPerDay: 0.1, likelyDays: 90, soonestDays: 60, ...over });

describe('the public runway', () => {
  it('works out the days, the day, and what a $3 gift adds after the fee', () => {
    const r = publicRunway(runway(), false, fee, 'https://shop.example/l/tip', now);
    expect(r).toEqual({
      days: 90,
      untilDay: '2027-04-10',
      selfSufficient: false,
      hibernating: false,
      gift: { usd: 3, days: 22 },
      supportUrl: 'https://shop.example/l/tip',
    });
    // $3 leaves $2.20 after 10% + $0.50; at $0.10 a day that's 22 days, not 30.
  });

  it('knows when earnings cover its thinking, when it hibernates, and drops a link that is not https', () => {
    expect(publicRunway(runway({ netBurnPerDay: -0.05, likelyDays: null }), false, fee, null, now)).toMatchObject({
      days: null,
      selfSufficient: true,
      gift: null,
    });
    expect(publicRunway(runway({ likelyDays: 0 }), true, fee, null, now)).toMatchObject({
      days: null,
      untilDay: null,
      hibernating: true,
      selfSufficient: false,
    });
    expect(publicRunway(runway({ likelyDays: null, soonestDays: null, netBurnPerDay: 0 }), false, fee, null, now)).toMatchObject({
      days: null,
      selfSufficient: false,
    });
    expect(publicRunway(runway(), false, fee, 'javascript:alert(1)', now).supportUrl).toBeNull();
  });
});

describe('the runway in words', () => {
  const wallet = { balance: 9.17, spentToday: 0.07, incomeLast7d: 0, hibernating: false };
  const base: PublicRunway = {
    days: 140,
    untilDay: '2027-04-08',
    selfSufficient: false,
    hibernating: false,
    gift: { usd: 3, days: 22 },
    supportUrl: 'https://shop.example/l/tip',
  };

  it('says the days, the date, what a gift does, and links to support', () => {
    const html = walletHtml(wallet, base, 'Murmel');
    expect(html).toContain('Its wallet holds $9.17. It spent $0.07 today and earned $0.00 this week.');
    expect(html).toContain('<strong>About 140 days of thought left</strong> (until around April 8).');
    expect(html).toContain('A $3 gift keeps <span class="being-name">Murmel</span> thinking for about 3 weeks more.');
    expect(html).toContain(
      '<a href="https://shop.example/l/tip" target="_blank" rel="noopener" data-click="donate">Support <span class="being-name">Murmel</span> →</a>',
    );
  });

  it('shows only the runway when there is nowhere to support it', () => {
    const html = walletHtml(wallet, { ...base, supportUrl: null }, 'Murmel');
    expect(html).toContain('About 140 days of thought left');
    expect(html).not.toMatch(/gift|Support|<a /);
  });

  it('thanks people when earnings cover its thinking', () => {
    const html = walletHtml(wallet, { ...base, days: null, untilDay: null, selfSufficient: true, gift: null }, 'Murmel');
    expect(html).toContain('<span class="being-name">Murmel</span>\'s earnings cover its thinking right now. Thank you');
    expect(html).not.toContain('days of thought left');
  });

  it('says it is hibernating, and that a gift would wake it when there is a link', () => {
    const asleep = { ...wallet, balance: 0.2, hibernating: true };
    const r = { ...base, days: null, untilDay: null, hibernating: true };
    expect(walletHtml(asleep, r, 'Murmel')).toContain('not enough to think, so it is hibernating');
    expect(walletHtml(asleep, r, 'Murmel')).toContain('A gift of $3 would let <span class="being-name">Murmel</span> think again.');
    expect(walletHtml(asleep, { ...r, supportUrl: null }, 'Murmel')).not.toContain('runway');
  });

  it('escapes what it shows, and says nothing about runway before the numbers arrive', () => {
    expect(walletHtml(wallet, { ...base, supportUrl: 'https://x.example/"><script>' }, '<b>')).not.toMatch(/<script>|<b>/);
    expect(walletHtml(wallet, undefined, 'Murmel')).not.toContain('runway');
  });

  it('rounds a span to days, weeks or months', () => {
    expect([spanWords(0), spanWords(1), spanWords(13), spanWords(22), spanWords(59), spanWords(75)]).toEqual([
      'about 1 day',
      'about 1 day',
      'about 13 days',
      'about 3 weeks',
      'about 8 weeks',
      'about 3 months',
    ]);
    expect(dayWords('2027-04-08')).toBe('April 8');
  });
});
