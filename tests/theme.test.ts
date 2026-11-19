import { describe, expect, it } from 'vitest';
import { DAY_BELOW, NIGHT_ABOVE, islandTheme } from '../client/src/theme';

describe('the panel follows the island', () => {
  it('falls back to the device until the sky is known', () => {
    expect(islandTheme(null, null, false)).toBe('day');
    expect(islandTheme(null, null, true)).toBe('night');
    expect(islandTheme(Number.NaN, null, true)).toBe('night');
  });

  it('keeps what it shows while the sky is unknown', () => {
    expect(islandTheme(null, 'day', true)).toBe('day');
    expect(islandTheme(null, 'night', false)).toBe('night');
  });

  it('takes the island, not the device, once the sky is known', () => {
    expect(islandTheme(0, null, true)).toBe('day');
    expect(islandTheme(1, null, false)).toBe('night');
  });

  it("doesn't flicker at dusk or dawn", () => {
    const mid = (NIGHT_ABOVE + DAY_BELOW) / 2;
    expect(islandTheme(mid, 'day')).toBe('day');
    expect(islandTheme(mid, 'night')).toBe('night');
    expect(islandTheme(NIGHT_ABOVE + 0.01, 'day')).toBe('night');
    expect(islandTheme(DAY_BELOW - 0.01, 'night')).toBe('day');
  });

  it('walks through a whole evening and morning with one change each way', () => {
    let t: 'day' | 'night' | null = null;
    const seen: string[] = [];
    for (const n of [0, 0.2, 0.45, 0.55, 0.62, 0.8, 1, 0.8, 0.55, 0.45, 0.38, 0.1, 0]) {
      const next = islandTheme(n, t);
      if (next !== t) seen.push(next);
      t = next;
    }
    expect(seen).toEqual(['day', 'night', 'day']);
  });
});
