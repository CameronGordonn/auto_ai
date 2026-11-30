// Long-term memory stream (after "Generative Agents", Park et al. 2023):
// retrieval score = recency + importance + relevance.
import type { DB } from '../db.js';

export type MemoryKind = 'observation' | 'note' | 'event' | 'reflection' | 'visitor';

export interface MemoryRow {
  id: number;
  at: number;
  kind: MemoryKind;
  text: string;
  importance: number; // 1..10
  last_accessed: number;
}

const STOP = new Set('the a an and or of to in on at for is was it i my me you your this that with be are as by from'.split(' '));

export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
}

export function relevance(query: Set<string>, text: string): number {
  if (!query.size) return 0;
  const t = tokens(text);
  let hit = 0;
  for (const w of query) if (t.has(w)) hit++;
  return hit / Math.sqrt(query.size * Math.max(1, t.size));
}

export function recency(now: number, lastAccessed: number): number {
  const hours = Math.max(0, now - lastAccessed) / 3_600_000;
  return Math.pow(0.99, hours); // ~0.79 after a day, ~0.19 after a week
}

export function score(m: Pick<MemoryRow, 'importance' | 'last_accessed' | 'text'>, query: Set<string>, now: number): number {
  return recency(now, m.last_accessed) + m.importance / 10 + 2 * relevance(query, m.text);
}

/** How much two memories say the same thing: shared words over all their words (0..1). */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** How strongly a memory that repeats one already recalled is held back. Scores run from 0 to about 4, so an exact repeat never beats anything new. */
export const REPEAT_PENALTY = 4;

/**
 * The best k, chosen one at a time: after the strongest, each is scored down by how much it repeats one already
 * chosen, so eight versions of one lesson come back as one, and the other places go to different memories.
 */
export function varied(scored: Array<{ m: MemoryRow; s: number }>, k: number): MemoryRow[] {
  const pool = scored
    .map((x) => ({ ...x, t: tokens(x.m.text) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, Math.max(k * 8, 40));
  const chosen: typeof pool = [];
  while (chosen.length < k && pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const repeat = chosen.reduce((mx, c) => Math.max(mx, overlap(pool[i].t, c.t)), 0);
      const s = pool[i].s - REPEAT_PENALTY * repeat;
      if (s > bestScore) [best, bestScore] = [i, s];
    }
    chosen.push(pool.splice(best, 1)[0]);
  }
  return chosen.map((x) => x.m);
}

export class Memory {
  constructor(private db: DB) {}

  add(kind: MemoryKind, text: string, importance: number, now = Date.now()): void {
    this.db
      .prepare('INSERT INTO memories (at, kind, text, importance, last_accessed) VALUES (?, ?, ?, ?, ?)')
      .run(now, kind, text, importance, now);
  }

  /** Top-k memories for a query; marks them as accessed. */
  recall(query: string, k: number, now = Date.now()): MemoryRow[] {
    // Score the most recent 2000 plus all important ones; plenty for a single being.
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE id IN (
           SELECT id FROM memories ORDER BY id DESC LIMIT 2000
         ) OR importance >= 7`,
      )
      .all() as MemoryRow[];
    const q = tokens(query);
    const top = varied(
      rows.map((m) => ({ m, s: score(m, q, now) })),
      k,
    );
    const touch = this.db.prepare('UPDATE memories SET last_accessed = ? WHERE id = ?');
    for (const m of top) touch.run(now, m.id);
    return top.sort((a, b) => a.at - b.at);
  }

  /** A reflection it no longer holds: still remembered, but no longer kept to the fore (importance at most 4). */
  fade(text: string): void {
    this.db.prepare("UPDATE memories SET importance = MIN(importance, 4) WHERE kind = 'reflection' AND text = ?").run(text);
  }

  since(at: number): MemoryRow[] {
    return this.db.prepare('SELECT * FROM memories WHERE at > ? ORDER BY at').all(at) as MemoryRow[];
  }

  /** Sum of importance of non-reflection memories since a time; drives reflection. */
  importanceSince(at: number): number {
    const row = this.db.prepare("SELECT COALESCE(SUM(importance), 0) AS s FROM memories WHERE at > ? AND kind != 'reflection'").get(at) as {
      s: number;
    };
    return row.s;
  }

  addJournal(text: string, now = Date.now()): void {
    this.db.prepare('INSERT INTO journal (at, text) VALUES (?, ?)').run(now, text);
    this.add('event', `I wrote in my journal: ${text.slice(0, 300)}`, 4, now);
  }

  journal(limit = 20): Array<{ at: number; text: string }> {
    return (
      this.db.prepare('SELECT at, text FROM journal ORDER BY id DESC LIMIT ?').all(limit) as Array<{ at: number; text: string }>
    ).reverse();
  }
}
