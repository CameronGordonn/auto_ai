// Does recall feed itself (#353)? Each moment's recall is compared with the moment before (memory ids only), and the
// overlap is counted per day and being; the offline experiment simulates the alternatives over the real scoring.
import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Brain } from '../server/src/brain/loop';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { MockProvider } from '../server/src/llm/mock';
import { Studio } from '../server/src/studio/artifacts';
import { dayOf } from '../server/src/world/digest';
import { jaccard, meanRecallOverlap, Metrics, RecallOverlap, recallOverlapKeys } from '../server/src/world/metrics';
import { World } from '../server/src/world/world';
import { driftingQueries, gini, simulate, summarize, VARIANTS, type Variant } from '../scripts/lib/recall-sim';

const NOW = new Date(2027, 0, 10, 9, 0, 0).getTime();

describe('jaccard', () => {
  it('is shared over all, 1 for two empty sets', () => {
    expect(jaccard(new Set([1, 2, 3]), new Set([2, 3, 4]))).toBeCloseTo(0.5);
    expect(jaccard(new Set([1]), new Set([2]))).toBe(0);
    expect(jaccard(new Set([1, 2]), new Set([2, 1]))).toBe(1);
    expect(jaccard(new Set(), new Set())).toBe(1);
    expect(jaccard(new Set([1]), new Set())).toBe(0);
  });
});

describe('RecallOverlap', () => {
  it('counts each moment after the first per being and day, as thousandths and a count', () => {
    const metrics = new Metrics(openDb(':memory:'));
    const o = new RecallOverlap(metrics);
    expect(o.record('murmel', [1, 2, 3, 4], NOW)).toBeUndefined(); // nothing to compare with yet
    expect(o.record('neighbour', [1, 2], NOW)).toBeUndefined(); // each being has its own previous moment
    expect(o.record('murmel', [3, 4, 5, 6], NOW + 1)).toBeCloseTo(1 / 3);
    expect(o.record('murmel', [3, 4, 5, 6], NOW + 2)).toBe(1);
    const day = metrics.byDay([dayOf(NOW)])[dayOf(NOW)];
    expect(day[recallOverlapKeys('murmel').milli]).toBe(333 + 1000);
    expect(day[recallOverlapKeys('murmel').n]).toBe(2);
    expect(day[recallOverlapKeys('neighbour').n]).toBeUndefined();
    expect(meanRecallOverlap(day, 'murmel')).toBeCloseTo(0.6665);
    expect(meanRecallOverlap(day, 'neighbour')).toBeNull();
    // Counts only: the keys name the being, never a memory.
    expect(Object.keys(day).every((k) => /^recall_overlap_(milli|n):[a-z-]+$/.test(k))).toBe(true);
  });

  it('is recorded by the brain after each moment it recalls', async () => {
    const db = openDb(':memory:');
    const world = new World(db, NOW);
    const memory = new Memory(db);
    const studio = new Studio(db);
    const gateway = new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'Test',
    );
    const ledger = new Ledger(db, { startUsd: 1, dailyCapUsd: 1e9, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, NOW);
    const brain = new Brain(db, world, memory, ledger, new MockProvider(3), studio, gateway, new AbilityBook(db, () => {}), {
      thinkIntervalMs: 1000,
      maxActionsPerMoment: 5,
      reflectImportanceThreshold: 1e9,
      recallK: 8,
    });
    const metrics = new Metrics(db);
    brain.recallOverlap = new RecallOverlap(metrics);
    let now = NOW;
    for (let i = 0; i < 12; i++) {
      await brain.step(now);
      now += 2000;
      world.tick(2000, now);
    }
    const day = metrics.totals([dayOf(NOW)]);
    const k = recallOverlapKeys('murmel');
    expect(day[k.n]).toBeGreaterThan(0);
    expect(day[k.milli]).toBeLessThanOrEqual(1000 * day[k.n]);
  });
});

describe('recall experiment', () => {
  /** A tiny memory of 30 equally relevant, equally old memories of equal weight, last recalled a week ago. */
  function tinyMemory() {
    const memory = new Memory(openDb(':memory:'));
    const week = 7 * 24 * 3_600_000;
    for (let i = 0; i < 30; i++)
      memory.insert({
        kind: 'observation',
        text: `The lantern glows by stone ${i} number${i}`,
        importance: 5,
        at: NOW - week,
        last_accessed: NOW - week,
      });
    return memory;
  }
  const opts = { k: 3, start: NOW, stepMs: 3 * 60_000 };
  const variant = (name: string): Variant => VARIANTS.find((v) => v.name.startsWith(name))!;

  it('under a constant query, today’s scoring repeats itself and a recent-recall penalty does not', () => {
    const memory = tinyMemory();
    const queries = Array<string>(40).fill('lantern stone glows');
    const a = summarize(simulate(memory, queries, variant('(a)'), opts));
    const c = summarize(
      simulate(
        memory,
        queries,
        VARIANTS.find((v) => v.penalty?.weight === 1)!,
        opts,
      ),
    );
    expect(a.meanJaccard).toBe(1); // the first three win, get fresher, and win again
    expect(a.distinct).toBe(3);
    expect(c.meanJaccard).toBeLessThan(a.meanJaccard);
    expect(c.distinct).toBeGreaterThan(a.distinct);
    expect(c.top10Share).toBeLessThan(a.top10Share);
  });

  it('never writes to the memories it reads', () => {
    const memory = tinyMemory();
    const before = memory.strongest(100, NOW).map((m) => m.last_accessed);
    for (const v of VARIANTS) simulate(memory, ['lantern', 'stone'], v, opts);
    expect(memory.strongest(100, NOW).map((m) => m.last_accessed)).toEqual(before);
  });

  it('summarises a run: overlap, distinct, top-10 share, Gini, relevance', () => {
    const s = summarize({
      sets: [
        [1, 2],
        [2, 3],
        [2, 3],
      ],
      relevance: [0.5, 0.25, 0],
    });
    expect(s.meanJaccard).toBeCloseTo((1 / 3 + 1) / 2);
    expect(s.distinct).toBe(3);
    expect(s.top10Share).toBe(1);
    expect(s.meanRelevance).toBeCloseTo(0.25);
    expect(gini([2, 2, 2])).toBe(0);
    expect(gini([0, 0, 6])).toBeCloseTo(2 / 3);
    expect(gini([])).toBe(0);
  });

  it('builds a slowly drifting query from place, goal and a sliding window of its own events', () => {
    expect(driftingQueries('Cove', 'rest', ['a', 'b', 'c'], 3, 2)).toEqual(['Cove rest a b', 'Cove rest b c', 'Cove rest c a']);
    expect(driftingQueries('Cove', 'rest', [], 2)).toEqual(['Cove rest', 'Cove rest']);
    expect(driftingQueries('Cove', 'rest', ['a', 'b'], 1, 0)).toEqual(['Cove rest']);
  });
});
