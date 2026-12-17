// The core of the recall experiment (#353): does recall feed itself? Many consecutive moments are simulated over a
// being's real memories with the real scoring (score, varied and BM25 relevance from memory.ts), and only the
// bookkeeping of when memories were "last recalled" changes between variants. Memory ids and counts only: never text.
import { score, varied, type Memory, type MemoryRow } from '../../server/src/brain/memory.js';
import { jaccard } from '../../server/src/world/metrics.js';

export interface Variant {
  name: string;
  /**
   * Where recency is counted from: when each memory was last recalled, refreshed by each recall (today's scoring); when
   * it was made; or when it was last recalled before the run, never refreshed (a control: today's scoring without the loop).
   */
  recencyFrom: 'last_accessed' | 'at' | 'frozen';
  /** Held back by this much if recalled in any of the last `moments` moments. */
  penalty?: { moments: number; weight: number };
}

export const VARIANTS: Variant[] = [
  { name: '(a) today: recency from last recall', recencyFrom: 'last_accessed' },
  { name: '(b) recency from creation', recencyFrom: 'at' },
  ...[0.25, 0.5, 1].map((weight) => ({
    name: `(c) today + penalty ${weight} (last 5)`,
    recencyFrom: 'last_accessed' as const,
    penalty: { moments: 5, weight },
  })),
  { name: 'control: today, recall never refreshes', recencyFrom: 'frozen' },
];

export interface Run {
  /** The memory ids recalled at each moment. */
  sets: number[][];
  /** The mean relevance (0..1, memory.ts's BM25 scale) of each moment's recalled memories to that moment's query. */
  relevance: number[];
}

/**
 * Recalls k memories at each of `queries` in turn, a moment `stepMs` apart from `start`, as Memory.recall does, but
 * keeping last_accessed in a map instead of the database (so the snapshot is never written).
 */
export function simulate(memory: Memory, queries: string[], variant: Variant, opts: { k: number; start: number; stepMs: number }): Run {
  // Every memory recall weighs (strongest() reads the same candidates recall() does), fixed for the run.
  const rows: MemoryRow[] = memory.strongest(Number.MAX_SAFE_INTEGER, opts.start);
  const accessed = new Map(rows.map((m) => [m.id, m.last_accessed]));
  const run: Run = { sets: [], relevance: [] };
  queries.forEach((query, i) => {
    const now = opts.start + i * opts.stepMs;
    const rel = memory.relevance(query);
    const recent = new Set(variant.penalty ? run.sets.slice(-variant.penalty.moments).flat() : []);
    const scored = rows.map((m) => {
      const last = variant.recencyFrom === 'at' ? m.at : accessed.get(m.id)!;
      let s = score({ importance: m.importance, last_accessed: last }, rel.get(m.id) ?? 0, now);
      if (variant.penalty && recent.has(m.id)) s -= variant.penalty.weight;
      return { m, s };
    });
    const top = varied(scored, opts.k);
    if (variant.recencyFrom === 'last_accessed') for (const m of top) accessed.set(m.id, now);
    run.sets.push(top.map((m) => m.id));
    run.relevance.push(top.length ? top.reduce((a, m) => a + (rel.get(m.id) ?? 0), 0) / top.length : 0);
  });
  return run;
}

export interface Summary {
  /** Mean Jaccard overlap of each moment's set with the moment before. */
  meanJaccard: number;
  /** How many different memories were recalled over the run. */
  distinct: number;
  /** The share of all recall slots taken by the 10 most-recalled memories. */
  top10Share: number;
  /** Gini coefficient of recall counts among the memories recalled at least once (0 even, toward 1 all on one). */
  gini: number;
  /** Mean relevance of what was recalled to its moment's query (0..1): what a change would cost in fit. */
  meanRelevance: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);

/** The concentration figures of a run. */
export function summarize(run: Run): Summary {
  const { sets } = run;
  const counts = new Map<number, number>();
  for (const s of sets) for (const id of s) counts.set(id, (counts.get(id) ?? 0) + 1);
  const total = sets.reduce((a, s) => a + s.length, 0);
  const sorted = [...counts.values()].sort((a, b) => b - a);
  const top10 = sorted.slice(0, 10).reduce((a, n) => a + n, 0);
  return {
    meanJaccard: mean(sets.slice(1).map((s, i) => jaccard(new Set(sets[i]), new Set(s)))),
    distinct: counts.size,
    top10Share: total ? top10 / total : 0,
    gini: gini(sorted),
    meanRelevance: mean(run.relevance),
  };
}

/** Gini coefficient of non-negative values (0 when all equal or all zero). */
export function gini(values: number[]): number {
  const n = values.length;
  const sum = values.reduce((a, v) => a + v, 0);
  if (!n || !sum) return 0;
  const asc = [...values].sort((a, b) => a - b);
  const weighted = asc.reduce((a, v, i) => a + (i + 1) * v, 0);
  return (2 * weighted) / (n * sum) - (n + 1) / n;
}

/**
 * A slowly drifting query, built as the loop builds one (place name + goal + what just happened): each moment slides a
 * window of `window` of the being's own recent event texts along by one, cycling.
 */
export function driftingQueries(place: string, goal: string, ownEvents: string[], moments: number, window = 3): string[] {
  return Array.from({ length: moments }, (_, i) => {
    const words = ownEvents.length
      ? Array.from({ length: Math.min(window, ownEvents.length) }, (_, j) => ownEvents[(i + j) % ownEvents.length])
      : [];
    return [place, goal, ...words].join(' ');
  });
}
