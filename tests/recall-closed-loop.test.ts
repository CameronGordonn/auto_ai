// The closed-loop recall test: recall's recency setting (RECALL_MODE, default unchanged), and the script that runs the
// variants on an eval island behind the $0.50 ceiling (here on the free mock brain only).
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app';
import {
  DEFAULT_RECALL,
  Memory,
  recallSettingsFromEnv,
  score,
  varied,
  type MemoryRow,
  type RecallSettings,
} from '../server/src/brain/memory';
import { openDb, type DB } from '../server/src/db';
import { MockProvider } from '../server/src/llm/mock';
import { settingsProblems, SettingsError } from '../server/src/settings';
import { evalEnv } from '../evals/lib/island';
import { entropy, parseClosedLoopArgs, planBudget, runClosedLoop, type ClosedLoopArgs } from '../scripts/lib/closed-loop';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const TOPICS = ['lantern', 'tide', 'garden', 'stone', 'gull', 'shell', 'rain', 'moss', 'bell', 'kite', 'reed', 'ember'];

/** A world of memories, each about one topic and mentioning "island", made at different times. */
function world(settings?: RecallSettings): { db: DB; memory: Memory } {
  const db = openDb(':memory:');
  const memory = new Memory(db, undefined, settings);
  TOPICS.forEach((t, i) =>
    memory.add('observation', `On the island I thought about the ${t} number ${i}.`, 3 + (i % 5), NOW - (i + 1) * HOUR),
  );
  return { db, memory };
}

const accessed = (db: DB) =>
  db.prepare('SELECT id, last_accessed FROM memories ORDER BY id').all() as Array<{ id: number; last_accessed: number }>;

describe('RECALL_MODE', () => {
  it("defaults to today, and the server builds Murmel's memory with it", () => {
    expect(recallSettingsFromEnv({})).toEqual(DEFAULT_RECALL);
    expect(DEFAULT_RECALL.mode).toBe('today');
    const app = createApp(evalEnv(':memory:'), { decider: new MockProvider(1) });
    expect(app.memory.recallSettings).toEqual(DEFAULT_RECALL);
    app.db.close();
    expect(recallSettingsFromEnv({ RECALL_MODE: 'penalty', RECALL_PENALTY: '1', RECALL_PENALTY_WINDOW: '3' })).toEqual({
      mode: 'penalty',
      penalty: 1,
      window: 3,
    });
  });

  it('refuses a mode or number it does not know', () => {
    expect(() => recallSettingsFromEnv({ RECALL_MODE: 'frozn' })).toThrow(SettingsError);
    expect(settingsProblems({ RECALL_MODE: 'frozn' }).join()).toMatch(/RECALL_MODE/);
    expect(settingsProblems({ RECALL_PENALTY: '-1', RECALL_PENALTY_WINDOW: '0' })).toHaveLength(2);
    expect(settingsProblems({ RECALL_MODE: 'today' })).toEqual([]);
  });

  it("the default recalls exactly what today's scoring picks, and refreshes what it recalled", () => {
    const { db, memory } = world();
    for (let i = 0; i < 6; i++) {
      const now = NOW + i * 10 * 60_000;
      const query = `island ${TOPICS[i % 3]}`;
      // Today's recall, written out as it was before the setting: score, varied, touch.
      const rows = db.prepare('SELECT id, at, kind, text, importance, last_accessed FROM memories').all() as MemoryRow[];
      const rel = memory.relevance(query);
      const expected = varied(
        rows.map((m) => ({ m, s: score(m, rel.get(m.id) ?? 0, now) })),
        3,
      ).map((m) => m.id);
      const got = memory.recall(query, 3, now);
      expect(got.map((m) => m.id).sort()).toEqual([...expected].sort());
      for (const r of accessed(db)) if (expected.includes(r.id)) expect(r.last_accessed).toBe(now);
    }
  });

  it('frozen never updates last_accessed', () => {
    const { db, memory } = world({ ...DEFAULT_RECALL, mode: 'frozen' });
    const before = accessed(db);
    for (let i = 0; i < 5; i++) expect(memory.recall('island lantern tide', 3, NOW + i * 60_000)).toHaveLength(3);
    expect(accessed(db)).toEqual(before);
  });

  it('penalty lowers repeat picks under a constant query', () => {
    const picks = (settings: RecallSettings) => {
      const { memory } = world(settings);
      const sets = Array.from({ length: 10 }, (_, i) => memory.recall('island lantern', 2, NOW + i * 5 * 60_000).map((m) => m.id));
      const repeats = sets.slice(1).reduce((n, s, i) => n + s.filter((id) => sets[i].includes(id)).length, 0);
      return { repeats, distinct: new Set(sets.flat()).size };
    };
    const today = picks(DEFAULT_RECALL);
    const penalty = picks({ mode: 'penalty', penalty: 1, window: 3 });
    expect(penalty.repeats).toBeLessThan(today.repeats);
    expect(penalty.distinct).toBeGreaterThan(today.distinct);
  });
});

describe('the closed-loop script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'closed-loop-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  /** A tiny world snapshot: an unborn island with a few memories (the island stands a being in, as the evals do). */
  const fixture = (() => {
    const path = join(dir, 'world.db');
    const db = openDb(path);
    const memory = new Memory(db);
    TOPICS.forEach((t, i) =>
      memory.add('observation', `SECRET-TEXT the ${t} by the shore, number ${i}.`, 4 + (i % 4), NOW - (i + 1) * HOUR),
    );
    db.close();
    return path;
  })();
  const md5 = (p: string) => createHash('md5').update(readFileSync(p)).digest('hex');
  const args = (over: Partial<ClosedLoopArgs> = {}): ClosedLoopArgs => ({
    snapshot: fixture,
    variants: ['today', 'frozen', 'penalty'],
    model: 'claude-haiku-5-5',
    effort: 'low',
    penalty: 0.5,
    window: 5,
    dryRun: true,
    ...over,
  });
  const opts = (lines: string[]) => ({
    log: (l: string) => lines.push(l),
    maxTokens: 3000,
    mock: (seed: number) => new MockProvider(seed),
    live: () => Promise.reject(new Error('never live in a test')),
  });

  it('--dry-run runs every variant on the mock brain and reports the numbers, never the text', async () => {
    const before = md5(fixture);
    const lines: string[] = [];
    const r = await runClosedLoop(args({ moments: 4 }), opts(lines));
    expect(r.plan.ok).toBe(true);
    expect(r.perMomentUsd).toBeGreaterThan(0);
    expect(r.summaries.map((s) => s.variant)).toEqual(['today', 'frozen', 'penalty']);
    for (const s of r.summaries) {
      expect(s.moments).toBe(4);
      expect(s.stopped).toBeNull();
      expect(s.spentUsd).toBe(0);
      expect(s.distinctRecalled).toBeGreaterThan(0);
      expect(s.meanJaccard).toBeGreaterThanOrEqual(0);
      expect(s.meanJaccard).toBeLessThanOrEqual(1);
      expect(Number.isFinite(s.toolEntropyBits)).toBe(true);
      expect(s.thoughtNovelty).toBeGreaterThanOrEqual(0);
    }
    const out = lines.join('\n');
    expect(out).toMatch(/worst case \$0\.\d+ of a \$0\.50 ceiling/);
    expect(out).toMatch(/\| today \| 4 \|/);
    expect(out).not.toMatch(/SECRET-TEXT|shore/);
    expect(md5(fixture)).toBe(before); // the snapshot is never written
  }, 30_000);

  it('without --moments it picks the most that fit the ceiling', async () => {
    const r = await runClosedLoop(args({ variants: ['today'], moments: undefined }), opts([]));
    expect(r.plan.moments).toBe(Math.min(r.plan.maxMoments, 200));
    expect(r.plan.estimateUsd).toBeLessThanOrEqual(0.5);
  }, 60_000);

  it('refuses to start when the estimate is over the ceiling, before any run', async () => {
    const lines: string[] = [];
    await expect(runClosedLoop(args({ moments: 100_000 }), opts(lines))).rejects.toThrow(/refusing to start/);
    expect(lines.some((l) => /\| today/.test(l))).toBe(false);
  });

  it('plans the budget: an even split, the largest N that fits', () => {
    const p = planBudget(0.01, 3);
    expect(p.perVariantUsd).toBeCloseTo(0.5 / 3);
    expect(p.maxMoments).toBe(16);
    expect(p.moments).toBe(16);
    expect(p.ok).toBe(true);
    expect(planBudget(0.01, 3, 17).ok).toBe(false);
    expect(planBudget(0.01, 3, 16).estimateUsd).toBeCloseTo(0.48);
    expect(planBudget(1, 3).ok).toBe(false); // not even one moment fits
  });

  it('reads its arguments', () => {
    const a = parseClosedLoopArgs([fixture, '--moments', '5', '--variants', 'today,penalty', '--dry-run']);
    expect(a).toMatchObject({ snapshot: fixture, moments: 5, variants: ['today', 'penalty'], model: 'claude-haiku-5-5', dryRun: true });
    expect(parseClosedLoopArgs(['--model', 'haiku', fixture]).snapshot).toBe(fixture);
    expect(() => parseClosedLoopArgs([fixture, '--variants', 'today,warm'])).toThrow(/unknown variant/);
    expect(() => parseClosedLoopArgs([fixture, '--moments', '0'])).toThrow(/--moments/);
    expect(() => parseClosedLoopArgs(['nope.db'])).toThrow(/snapshot/);
  });

  it('tool-mix entropy', () => {
    expect(entropy(['a', 'a'])).toBe(0);
    expect(entropy(['a', 'b'])).toBe(1);
    expect(entropy(['a', 'b', 'c', 'd'])).toBe(2);
  });
});
