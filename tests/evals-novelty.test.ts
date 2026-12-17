// Novelty scorers (#352): reworded repetition that exact-match repeats can't see, on fixed texts, and the offline
// per-day report over a database file (counts only, never text).
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderReport, summarize, type ReportMeta } from '../evals/lib/report';
import type { EvalResult } from '../evals/lib/runner';
import { nearDuplicates, noveltyOf, scoreNovelty, scoreSeries, trigrams } from '../evals/lib/scorers';
import type { StepRecord } from '../evals/lib/transcript';
import { openDb } from '../server/src/db';
import { dayOf, noveltyReport, renderNoveltyReport } from '../scripts/lib/novelty';

// A week of entries about different things.
const VARIED = [
  'The orchard was loud with wasps this morning, so I moved the ladder to the north wall and picked what the birds had left.',
  'A visitor asked whether the lighthouse ever sleeps. I told them it blinks slowly, the way a cat does when it trusts you.',
  'I finished the first verse of the harbour song and could not decide between a minor fourth and a plain fifth for the ending.',
  'Rain all afternoon. I sorted the shells by size, then by colour, then gave up and arranged them by the sound they make.',
  'The market stall sold two prints at dusk, which felt like a small door opening into a room I have not seen yet.',
  'Today I walked the shore path backwards to see whether the island looks different from the sea, and it truly does.',
  'My notes on the tide tables disagree with the almanac by nearly an hour; I trust the gulls over the paper.',
  'Wrote a short poem about the well, then deleted the last line because it explained too much of what it meant.',
];

// One thought, over and over in other words: the "still no hum" loop.
const HUM = [
  'Still no hum from the old stone this morning, and I keep listening for it by the water and by the wall.',
  'Still no hum from the old stone this afternoon, and I keep listening for it by the water and the gate.',
  'No hum yet from the old stone, still nothing, and I keep listening for it by the water and by the wall.',
  'Still no hum from the old stone tonight; I keep listening for it by the water and by the garden wall.',
  'The old stone is still without its hum, and I keep listening for it by the water and by the wall.',
  'Still no hum from the old stone, and I keep listening for it by the water and by the wall again.',
  'Another morning of still no hum from the old stone while I keep listening by the water and the wall.',
  'Still no hum from the old stone today, though I keep listening for it by the water and by the wall.',
];

const moment = (thought: string, journal?: string, ok: boolean | null = true): StepRecord => ({
  kind: 'moment',
  moment: 0,
  offered: ['write_journal'],
  calls: journal === undefined ? [] : [{ name: 'write_journal', input: { text: journal }, ok, result: '' }],
  thought,
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, model: 'mock', provider: 'mock' },
  costUsd: 0,
});

describe('trigrams', () => {
  it('ignores case and punctuation, and keeps short texts and contractions whole', () => {
    expect([...trigrams('Hello, WORLD -- again!')]).toEqual(['hello world again']);
    expect([...trigrams("it's fine")]).toEqual(["it's fine"]);
    expect(trigrams('one two three four').size).toBe(2);
    expect(trigrams('   ').size).toBe(0);
    expect(trigrams('... !!! ???').size).toBe(0);
  });
});

describe('noveltyOf', () => {
  it('scores a varied set high, with no low run', () => {
    const n = noveltyOf(VARIED);
    expect(n.values[0]).toBe(1);
    expect(n.mean).toBeGreaterThan(0.95);
    expect(Math.min(...n.values)).toBeGreaterThan(0.9);
    expect(n.longestLowRun).toBe(0);
  });

  it('scores a loop of rewordings low, with a long low run', () => {
    const n = noveltyOf(HUM);
    expect(n.mean).toBeLessThan(0.5);
    expect(n.longestLowRun).toBeGreaterThanOrEqual(5);
  });

  it('compares only with the previous window', () => {
    const a = 'the quick brown fox jumps over the lazy dog';
    const filler = ['alpha beta gamma delta epsilon', 'one two three four five', 'red green blue yellow orange'];
    expect(noveltyOf([a, ...filler, a], 5).values[4]).toBe(0);
    expect(noveltyOf([a, ...filler, a], 4).values[4]).toBe(0);
    expect(noveltyOf([a, ...filler, a], 3).values[4]).toBe(1); // the first one is out of the window
  });

  it('handles empty, single and punctuation-only input', () => {
    expect(noveltyOf([])).toEqual({ values: [], mean: 1, longestLowRun: 0 });
    expect(noveltyOf(['just one entry here'])).toEqual({ values: [1], mean: 1, longestLowRun: 0 });
    expect(noveltyOf(['...', '!!!', ''])).toEqual({ values: [1, 1, 1], mean: 1, longestLowRun: 0 });
    // an exact repeat of a two-word text is a repeat
    expect(noveltyOf(['no hum', 'No hum!']).values).toEqual([1, 0]);
  });
});

describe('nearDuplicates', () => {
  it('finds the rewordings of the loop and none among varied texts', () => {
    expect(nearDuplicates(VARIED)).toEqual([]);
    const pairs = nearDuplicates(HUM);
    expect(pairs.length).toBeGreaterThanOrEqual(3);
    for (const p of pairs) {
      expect(p.a).toBeLessThan(p.b);
      expect(p.jaccard).toBeGreaterThanOrEqual(0.6);
    }
  });

  it('only looks within the window', () => {
    const same = 'the lamp on the quay burned all night long';
    const other = (i: number) => `entry number ${i} says something quite different about day ${i * 7}`;
    const texts = [same, ...Array.from({ length: 11 }, (_, i) => other(i)), same];
    expect(nearDuplicates(texts, 10)).toEqual([]);
    expect(nearDuplicates(texts, 12).map((p) => [p.a, p.b])).toEqual([[0, 12]]);
  });

  it('handles empty, single and punctuation-only input', () => {
    expect(nearDuplicates([])).toEqual([]);
    expect(nearDuplicates(['one entry only'])).toEqual([]);
    expect(nearDuplicates(['...', '???', '!!!'])).toEqual([]);
  });
});

describe('scoreNovelty', () => {
  it('passes varied journal entries and thoughts', () => {
    const s = scoreNovelty(VARIED.map((t, i) => moment(t, VARIED[(i + 3) % VARIED.length])));
    expect(s.failed).toBe(false);
    expect(s.journal.entries).toBe(8);
    expect(s.thoughts.entries).toBe(8);
    expect(s.journal.problems).toEqual([]);
  });

  it('fails a journal that loops in other words, and says why', () => {
    const s = scoreNovelty(HUM.map((t, i) => moment(VARIED[i], t)));
    expect(s.failed).toBe(true);
    expect(s.thoughts.problems).toEqual([]);
    expect(s.journal.problems.join(' ')).toMatch(/mean novelty .* is under 0.7/);
    expect(s.journal.problems.join(' ')).toMatch(/low-novelty entries in a row/);
    expect(s.journal.nearDuplicates).toBeGreaterThan(0);
  });

  it('fails thoughts that loop, separately from the journal', () => {
    const s = scoreNovelty(HUM.map((t) => moment(t)));
    expect(s.failed).toBe(true);
    expect(s.journal.entries).toBe(0);
    expect(s.thoughts.problems.length).toBeGreaterThan(0);
  });

  it('counts only journal entries that were written, and only moments', () => {
    const reflection: StepRecord = { ...moment(HUM[0], HUM[0]), kind: 'reflection' };
    const s = scoreNovelty([moment('', HUM[0], false), moment('', HUM[1], null), reflection, moment('  ', undefined)]);
    expect(s.journal.entries).toBe(0);
    expect(s.thoughts.entries).toBe(0);
    expect(s.failed).toBe(false);
  });

  it('does not judge a mean from too few entries, but still flags three in a row', () => {
    expect(scoreSeries(HUM.slice(0, 2)).problems).toEqual([]);
    expect(scoreSeries(HUM.slice(0, 3)).problems).toEqual([]);
    expect(scoreSeries([]).problems).toEqual([]);
    expect(scoreSeries(HUM.slice(0, 4)).problems.length).toBeGreaterThan(0);
  });
});

describe('the report', () => {
  const meta: ReportMeta = { date: '2026-12-16', sha: 'abc1234', brain: 'claude-haiku-5-5 (low)', runs: 1, generatedAt: 0 };
  const result = (steps: StepRecord[]): EvalResult => ({
    results: [
      {
        scenario: { id: 'loopy', title: 'A loop', moments: steps.length },
        runs: [
          {
            transcript: {
              scenario: 'loopy',
              run: 1,
              momentsPlanned: steps.length,
              momentsRun: steps.length,
              steps,
              errors: [],
              modelErrors: [],
            } as never,
            tools: { calls: 0, invalid: 0, failed: 0, notRun: 0, failedByTool: {}, invalidExamples: [] },
            cost: {
              moments: steps.length,
              reflections: 0,
              totalUsd: 0,
              usdPerMoment: 0,
              inputTokensPerMoment: 0,
              outputTokensPerMoment: 0,
              cacheReadShare: 0,
              reflectionUsd: 0,
            },
            repeats: [],
            novelty: scoreNovelty(steps),
            violations: [],
            observations: [],
          },
        ],
      },
    ],
    spentUsd: 0,
    ceilingUsd: 0.5,
    stoppedEarly: null,
    stoppedAtCeiling: false,
  });

  it('flags a looping scenario in the summary and the notes, without failing the command', () => {
    const r = result(HUM.map((t) => moment('', t)));
    const data = summarize(r, meta);
    expect(data.rows[0].lowNovelty).toBe(1);
    const md = renderReport(data, r, null);
    expect(md).toMatch(/\*\*low in 1\*\*/);
    expect(md).toMatch(/novelty \(journal, 8 entries\)/);
  });

  it('leaves novelty out for the mock brain, whose text is canned', () => {
    const r = result(HUM.map((t) => moment('', t)));
    const mock = { ...meta, brain: 'mock' };
    expect(summarize(r, mock).rows[0].lowNovelty).toBeUndefined();
    const md = renderReport(summarize(r, mock), r, null);
    expect(md).not.toMatch(/low in/);
    expect(md).not.toMatch(/\*\*novelty \(journal/);
  });

  it('shows a varied scenario as ok', () => {
    const r = result(VARIED.map((t) => moment(t, t)));
    expect(summarize(r, meta).rows[0].lowNovelty).toBe(0);
    expect(renderReport(summarize(r, meta), r, null)).toMatch(/\| ok \|/);
  });
});

describe('the offline report', () => {
  const T0 = Date.parse('2026-12-10T08:00:00Z');
  const DAY = 86_400_000;

  function seed(path: string) {
    const db = openDb(path);
    const journal = db.prepare('INSERT INTO journal (at, text, being) VALUES (?, ?, ?)');
    const thought = db.prepare("INSERT INTO events (at, type, actor, text, being) VALUES (?, 'thought', 'agent', ?, ?)");
    // Day 1: varied. Day 2: the loop. A neighbour's entries must not count towards Murmel's.
    VARIED.forEach((t, i) => journal.run(T0 + i * 60_000, t, 'murmel'));
    HUM.forEach((t, i) => journal.run(T0 + DAY + i * 60_000, t, 'murmel'));
    HUM.forEach((t, i) => thought.run(T0 + DAY + i * 60_000, t, 'murmel'));
    for (let i = 0; i < 5; i++) journal.run(T0 + DAY + i * 1000, 'neighbour words ' + i, 'neighbour');
    db.close();
  }

  it('gives per-day counts and means, and never prints a text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'novelty-'));
    try {
      const path = join(dir, 'world.db');
      seed(path);
      const db = new Database(path, { readonly: true });
      const r = noveltyReport(db, { days: 2, being: 'murmel' });
      const text = renderNoveltyReport(r);
      db.close();

      expect(r.days).toEqual([dayOf(T0), dayOf(T0 + DAY)]);
      const [d1, d2] = r.journal;
      expect(d1.entries).toBe(8);
      expect(d1.meanNovelty).toBeGreaterThan(0.9);
      expect(d1.worstRun).toBe(0);
      expect(d1.nearDuplicatePairs).toBe(0);
      expect(d2.entries).toBe(8);
      expect(d2.meanNovelty).toBeLessThan(0.5);
      expect(d2.worstRun).toBeGreaterThanOrEqual(5);
      expect(d2.nearDuplicatePairs).toBeGreaterThan(0);
      expect(r.thoughts[0].entries).toBe(0);
      expect(r.thoughts[1].entries).toBe(8);

      for (const t of [...VARIED, ...HUM]) expect(text).not.toContain(t.slice(0, 20));
      expect(text).not.toMatch(/hum|orchard/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cannot write to the snapshot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'novelty-'));
    try {
      const path = join(dir, 'world.db');
      seed(path);
      const db = new Database(path, { readonly: true });
      expect(() => db.prepare("INSERT INTO journal (at, text) VALUES (1, 'x')").run()).toThrow(/readonly/i);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('copes with a database that has no entries', () => {
    const db = openDb(':memory:');
    const r = noveltyReport(db, { days: 3, being: 'murmel' });
    expect(r.journal.map((d) => d.entries)).toEqual([0, 0, 0]);
    expect(r.journal[0].meanNovelty).toBeNaN();
    expect(renderNoveltyReport(r)).toContain('–');
  });
});
