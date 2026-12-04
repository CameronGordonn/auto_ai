import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { awakeDays, systemPrompt } from '../server/src/brain/prompt';
import { World } from '../server/src/world/world';

const T0 = 1_800_000_000_000;
const usage = (out: number) => ({
  provider: 'anthropic',
  model: 'claude-haiku-4-5',
  inputTokens: 0,
  outputTokens: out,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

describe('what a moment costs, as facts', () => {
  it('averages the real recent cost per mode from the ledger', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 1, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, T0);
    const c1 = ledger.charge(usage(1000), T0 + 1000, 'quick');
    const c2 = ledger.charge(usage(3000), T0 + 2000, 'quick');
    const c3 = ledger.charge(usage(2000), T0 + 3000, 'deep');
    const mc = ledger.momentCost(T0 + 4000);
    expect(c1).toBeGreaterThan(0);
    expect(mc.quick).toBeCloseTo((c1 + c2) / 2, 10);
    expect(mc.deep).toBeCloseTo(c3, 10);
    expect(mc.normal).toBeUndefined();
    // 270 s quiet gap: 8 h is ~107 moments, not 480.
    expect(awakeDays(10, 0.001, 270_000)).toBe(Math.floor(10 / ((0.001 * (8 * 3600)) / 270)));
    expect(awakeDays(10, 0.001, 60_000)).toBe(20);
  });

  it('keeps the sleep wording to facts, with no advice either way', () => {
    const world = new World(openDb(':memory:'), T0);
    const text = systemPrompt(world);
    expect(text).toMatch(/visitors who arrive find you asleep/);
    expect(text).not.toMatch(/rest when|stay awake|staying awake|be active/i);
  });
});
