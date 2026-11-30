import { describe, expect, it } from 'vitest';
import { brainOptionsFromEnv } from '../server/src/brain/loop';
import { configFromEnv, Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { clientOptionsFromEnv } from '../server/src/llm/anthropic';
import { openDb } from '../server/src/db';
import { envNumber, NUMBER_SETTINGS, SettingsError, settingsProblems } from '../server/src/settings';

describe('numeric settings', () => {
  it('uses the default when a setting is missing or blank', () => {
    expect(envNumber({}, 'DAILY_CAP_USD', 3)).toBe(3);
    expect(envNumber({ DAILY_CAP_USD: '  ' }, 'DAILY_CAP_USD', 3)).toBe(3);
    expect(envNumber({ DAILY_CAP_USD: ' 1.5 ' }, 'DAILY_CAP_USD', 3)).toBe(1.5);
    expect(settingsProblems({})).toEqual([]);
  });

  it('refuses a mistyped wallet limit instead of turning it into NaN', () => {
    expect(() => configFromEnv({ DAILY_CAP_USD: '3usd' })).toThrow(SettingsError);
    expect(() => configFromEnv({ HIBERNATE_BELOW_USD: 'abc' })).toThrow(/HIBERNATE_BELOW_USD="abc" must be a number at least 0/);
    expect(() => configFromEnv({ WALLET_START_USD: '-5' })).toThrow(SettingsError);
  });

  it('without the check, a NaN cap would never be reached (the bug this guards against)', () => {
    const db = openDb(':memory:');
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: Number('3usd'), hibernateBelowUsd: Number('x'), localUsdPerMTok: 0 });
    ledger.charge({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      inputTokens: 0,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(ledger.status().spentToday).toBeGreaterThan(3);
    expect(ledger.canThink().ok).toBe(true); // would keep spending past any cap
  });

  it('refuses gateway limits that are not numbers, and a price floor above the ceiling', () => {
    expect(() => gatewayConfigFromEnv({ MAX_PROPOSALS_PER_DAY: 'three' })).toThrow(SettingsError);
    expect(() => gatewayConfigFromEnv({ MAX_PROPOSALS_PER_DAY: '2.5' })).toThrow(/whole number/);
    expect(settingsProblems({ MIN_PRICE_USD: '20', MAX_PRICE_USD: '5' })).toEqual([
      'MIN_PRICE_USD ($20) must not be above MAX_PRICE_USD ($5)',
    ]);
    expect(gatewayConfigFromEnv({ MIN_PRICE_USD: '2', MAX_PRICE_USD: '30' })).toMatchObject({
      minPriceUsd: 2,
      maxPriceUsd: 30,
      maxProposalsPerDay: 3,
    });
  });

  it('refuses a think interval or poll interval of zero, which would run on every tick', () => {
    expect(() => brainOptionsFromEnv({ THINK_INTERVAL_S: '0' })).toThrow(SettingsError);
    expect(settingsProblems({ SALES_POLL_MINUTES: 'ten' })).toHaveLength(1);
    expect(brainOptionsFromEnv({ THINK_INTERVAL_S: '30', REFLECT_MIN_ACTIONS: '8' })).toMatchObject({
      thinkIntervalMs: 30_000,
      reflectMinActions: 8,
    });
    expect(clientOptionsFromEnv({})).toEqual({ maxRetries: 1, timeout: 180_000 });
  });

  it('names every bad setting at once', () => {
    const problems = settingsProblems({ DAILY_CAP_USD: 'x', PORT: '99999', API_RATE_PER_MIN: '0', THINK_INTERVAL_S: '60' });
    expect(problems.map((p) => p.split('=')[0]).sort()).toEqual(['API_RATE_PER_MIN', 'DAILY_CAP_USD', 'PORT']);
  });

  it('checks every number in .env.example', async () => {
    const { readFileSync } = await import('node:fs');
    const env: Record<string, string> = {};
    for (const line of readFileSync('.env.example', 'utf8').split('\n')) {
      const m = /^([A-Z_]+)=(\S*)/.exec(line);
      if (m && m[1] in NUMBER_SETTINGS) env[m[1]] = m[2];
    }
    expect(Object.keys(env).length).toBeGreaterThan(5);
    expect(settingsProblems(env)).toEqual([]);
  });
});
