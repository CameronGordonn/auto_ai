import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT, NEED_AMOUNT, validAmount } from '../client/src/desk/amount';

describe('the amount check before "Are you sure?"', () => {
  it('refuses empty, zero, negative, too big and not-a-number', () => {
    for (const t of ['', '  ', '0', '0.00', '-5', '500.01', '1e9', 'abc']) expect(validAmount(t)).toBeNull();
  });
  it('accepts anything above 0 up to the maximum', () => {
    expect(validAmount('0.01')).toBe(0.01);
    expect(validAmount('12.5')).toBe(12.5);
    expect(validAmount(String(MAX_AMOUNT))).toBe(500);
  });
  it('says what to do', () => {
    expect(NEED_AMOUNT).toBe('Type an amount first (up to $500).');
  });
});
