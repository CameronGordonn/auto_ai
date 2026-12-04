import { describe, expect, it } from 'vitest';
import { BLOOM, bloomCloseUp } from '../client/src/gfx/post.js';

describe('bloomCloseUp', () => {
  it('cuts bloom near the ground and restores it high up', () => {
    expect(bloomCloseUp(0)).toBeCloseTo(0.3);
    expect(bloomCloseUp(25)).toBeCloseTo(1);
    expect(bloomCloseUp(100)).toBe(1);
  });
  it('rises monotonically', () => {
    let last = 0;
    for (let y = 0; y <= 30; y += 1) {
      const v = bloomCloseUp(y);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
  it('keeps night bloom modest', () => {
    expect(BLOOM.nightStrength).toBeLessThanOrEqual(0.5);
    expect(BLOOM.nightThreshold).toBeGreaterThan(0.8);
  });
});
