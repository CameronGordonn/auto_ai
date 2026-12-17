import { describe, expect, it } from 'vitest';
import { DAY_BELOW, NIGHT_ABOVE, islandTheme, nightAt } from '../client/src/theme';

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

describe('the sky from the time of day, before the island is built', () => {
  it("is dark at midnight, light at noon, and the panel takes the island's side of each", () => {
    expect(nightAt(0)).toBeGreaterThan(0.99);
    expect(nightAt(0.5)).toBeLessThan(0.01);
    expect(islandTheme(nightAt(0), null, false)).toBe('night');
    expect(islandTheme(nightAt(0.5), null, true)).toBe('day');
  });

  it('passes dusk and dawn smoothly, in the same order as the sky', () => {
    const at = [0.2, 0.25, 0.3, 0.4].map(nightAt);
    expect(at).toEqual([...at].sort((a, b) => b - a)); // darkest before sunrise, lightest by mid-morning
    expect(nightAt(0.75)).toBeCloseTo(nightAt(0.25), 6); // sunset mirrors sunrise
  });
});
