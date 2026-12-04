// Per-being state (#186): each being's memories, journal, wallet, traces and projects are its own, and its settings
// are Murmel's unless the keeper sets its own. Murmel stays the only being for now; these check the ground for #187.
import { describe, expect, it } from 'vitest';
import { MURMEL } from '../shared/beings';
import { beingSettings, envFor } from '../server/src/beings';
import { brainOptionsFromEnv } from '../server/src/brain/loop';
import { Memory } from '../server/src/brain/memory';
import { Traces } from '../server/src/brain/traces';
import { keyOf, ofBeing, openDb } from '../server/src/db';
import { configFromEnv, Ledger } from '../server/src/economy/ledger';
import { Projects } from '../server/src/world/projects';

const T0 = new Date(2027, 0, 10, 9, 0, 0).getTime();
const cfg = { startUsd: 50, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 };

describe('per-being rows', () => {
  it('a being sees only its own memories, journal, wallet, traces and projects', () => {
    const db = openDb(':memory:');
    const [m1, m2] = [new Memory(db), new Memory(db, 'wren')];
    m1.add('observation', 'the tide came in', 5, T0);
    m2.add('observation', 'the tide went out', 5, T0);
    m2.addJournal('Wren wrote this.', T0);
    expect(m1.recall('tide', 8, T0).map((m) => m.text)).toEqual(['the tide came in']);
    expect(m1.count()).toBe(1);
    expect(m1.journal()).toEqual([]);
    expect(m2.journal().map((j) => j.text)).toEqual(['Wren wrote this.']);
    const wrenMemory = m2.recall('tide', 8, T0)[0];
    expect(m1.get(wrenMemory.id)).toBeUndefined();
    m1.retire(wrenMemory.id, 'not mine to retire', T0);
    expect(m2.get(wrenMemory.id)?.retired_at).toBeNull();

    const [l1, l2] = [new Ledger(db, cfg, T0), new Ledger(db, { ...cfg, startUsd: 5 }, T0, 'wren')];
    l2.credit(2, 'tip', T0);
    expect(l1.balance()).toBe(50);
    expect(l2.balance()).toBe(7);
    expect(l1.recent(10)).toHaveLength(1);

    const [t1, t2] = [new Traces(db), new Traces(db, undefined, 'wren')];
    const trace = {
      at: T0,
      kind: 'moment' as const,
      mode: 'quick',
      model: 'm',
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.01,
      thought: 'hm',
      calls: [],
    };
    t2.record(trace);
    expect(t1.list()).toEqual([]);
    expect(t2.list()).toHaveLength(1);

    const [p1, p2] = [new Projects(db), new Projects(db, 'wren')];
    const p = p2.start('A wall of shells', ['find shells'], T0);
    expect(p1.get(p.id)).toBeUndefined();
    expect(p1.open()).toEqual([]);
    expect(p2.open().map((x) => x.title)).toEqual(['A wall of shells']);
  });

  it('only a checked being id ever reaches SQL', () => {
    expect(ofBeing(MURMEL)).toBe("being = 'murmel'");
    expect(() => ofBeing("x' OR 1=1 --")).toThrow();
    expect(() => new Memory(openDb(':memory:'), 'Not An Id')).toThrow();
  });

  it("keeps Murmel's kv keys as they were and gives any other being its own", () => {
    expect(keyOf(MURMEL, 'brain')).toBe('brain');
    expect(keyOf('wren', 'brain')).toBe('brain:wren');
  });
});

describe('per-being settings', () => {
  const env = {
    THINK_INTERVAL_S: '30',
    DAILY_CAP_USD: '2',
    BRAIN_ALL: 'mock',
    BEING_WREN_DAILY_CAP_USD: '0.5',
    BEING_WREN_THINK_INTERVAL_S: '90',
  };

  it("Murmel's settings are the server's, exactly as before", () => {
    const s = beingSettings(env);
    expect(s.id).toBe(MURMEL);
    expect(s.env).toBe(env);
    expect(s.brain).toEqual(brainOptionsFromEnv(env));
    expect(s.ledger).toEqual(configFromEnv(env));
    expect(beingSettings({})).toEqual({ id: MURMEL, env: {}, brain: brainOptionsFromEnv({}), ledger: configFromEnv({}) });
  });

  it("another being's own settings come first, then the shared ones", () => {
    const s = beingSettings(env, 'wren');
    expect(s.ledger.dailyCapUsd).toBe(0.5);
    expect(s.brain.thinkIntervalMs).toBe(90_000);
    expect(s.env.BRAIN_ALL).toBe('mock');
    expect(envFor(env, MURMEL).DAILY_CAP_USD).toBe('2');
    expect(() => envFor(env, '../x')).toThrow();
  });

  it('a being named like a shared setting does not pick it up', () => {
    const e = { ADMIN_TOKEN: 'secret', BEING_ADMIN_DAILY_CAP_USD: '1' };
    expect(envFor(e, 'admin').ADMIN_TOKEN).toBe('secret');
    expect(envFor(e, 'admin').TOKEN).toBeUndefined();
    expect(envFor(e, 'admin').DAILY_CAP_USD).toBe('1');
    expect(envFor({ ADMIN_TOKEN: 'secret' }, 'admin').TOKEN).toBeUndefined();
  });
});

describe('the island-wide daily cap (#218)', () => {
  const spend = (usd: number) => ({
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    inputTokens: 0,
    outputTokens: Math.round(usd * 100_000), // $10 per million output tokens
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });

  it('two beings cannot together spend more than the island cap, though each is under its own', () => {
    const db = openDb(':memory:');
    const island = { ...cfg, dailyCapUsd: 1, islandDailyCapUsd: 1 };
    const [murmel, wren] = [new Ledger(db, island, T0), new Ledger(db, island, T0, 'wren')];
    murmel.charge(spend(0.6), T0 + 1000);
    expect(wren.canThink(T0 + 2000)).toEqual({ ok: true });
    wren.charge(spend(0.5), T0 + 3000);
    // Each spent less than its own $1 cap, but $1.10 together: neither thinks again today.
    expect(murmel.status(T0 + 4000).spentToday).toBeCloseTo(0.6);
    expect(wren.status(T0 + 4000).spentToday).toBeCloseTo(0.5);
    expect(murmel.canThink(T0 + 4000)).toEqual({ ok: false, reason: 'daily_cap' });
    expect(wren.canThink(T0 + 4000)).toEqual({ ok: false, reason: 'daily_cap' });
    expect(murmel.islandSpentSince(T0)).toBeCloseTo(1.1);
    // Tomorrow both may think again.
    expect(wren.canThink(T0 + 86400_000)).toEqual({ ok: true });
  });

  it("with no island cap configured, only the being's own spend counts", () => {
    const db = openDb(':memory:');
    const cfgNoIsland = { ...cfg, dailyCapUsd: 1 };
    delete (cfgNoIsland as { islandDailyCapUsd?: number }).islandDailyCapUsd;
    const [murmel, wren] = [new Ledger(db, cfgNoIsland, T0), new Ledger(db, cfgNoIsland, T0, 'wren')];
    murmel.charge(spend(0.6), T0 + 1000);
    wren.charge(spend(0.5), T0 + 2000);
    expect(murmel.status(T0 + 3000).capReached).toBe(false);
    expect(wren.canThink(T0 + 3000)).toEqual({ ok: true });
  });

  it("each being's own cap still holds under the island's", () => {
    const db = openDb(':memory:');
    const wren = new Ledger(db, { ...cfg, dailyCapUsd: 0.2, islandDailyCapUsd: 5 }, T0, 'wren');
    wren.charge(spend(0.25), T0 + 1000);
    expect(wren.canThink(T0 + 2000)).toEqual({ ok: false, reason: 'daily_cap' });
  });

  it("defaults to Murmel's DAILY_CAP_USD, and no being's own settings can raise it", () => {
    expect(configFromEnv({ DAILY_CAP_USD: '2' }).islandDailyCapUsd).toBe(2);
    expect(configFromEnv({}).islandDailyCapUsd).toBe(3);
    const env = { DAILY_CAP_USD: '2', ISLAND_DAILY_CAP_USD: '2.5', BEING_WREN_ISLAND_DAILY_CAP_USD: '99', BEING_WREN_DAILY_CAP_USD: '9' };
    expect(beingSettings(env).ledger.islandDailyCapUsd).toBe(2.5);
    expect(beingSettings(env, 'wren').ledger.islandDailyCapUsd).toBe(2.5);
    expect(beingSettings({ BEING_WREN_DAILY_CAP_USD: '9' }, 'wren').ledger.islandDailyCapUsd).toBe(3);
    expect(() => configFromEnv({ ISLAND_DAILY_CAP_USD: '3usd' })).toThrow();
  });
});
