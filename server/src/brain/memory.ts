// Long-term memory stream (after "Generative Agents", Park et al. 2023):
// retrieval score = recency + importance + relevance (BM25 over a stemmed full-text index of memories, see db.ts).
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { indexMemories, memoryIndex, ofBeing, type DB } from '../db.js';
import { envNumber, RECALL_MODES, SettingsError, type RecallMode } from '../settings.js';
import { dayOf } from '../world/digest.js';
import { makeTrial, parseTrial, trialModeOn, type RecallTrial } from './recall-trial.js';

export type MemoryKind = 'observation' | 'note' | 'event' | 'reflection' | 'visitor';

/** The columns a MemoryRow reads; whose a memory is (#186) is kept out of the rows the brain and the desk see. */
const MEMORY_COLS = 'id, at, kind, text, importance, last_accessed, retired_at, retired_why';

export interface MemoryRow {
  id: number;
  at: number;
  kind: MemoryKind;
  text: string;
  importance: number; // 1..10
  last_accessed: number;
  /** When its nightly tidy retired it (#191); recall leaves retired memories out. */
  retired_at?: number | null;
  /** Why: the fact that contradicts it, or the memory it was merged into. */
  retired_why?: string | null;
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

/**
 * The words of a situation as a full-text query that can never be read as FTS syntax: each word quoted, joined by OR.
 * Letters and digits only, so quotes, `*`, `-`, `:`, brackets and NEAR/AND/NOT are plain words or gone (and no word can
 * hold a `"` to escape). Undefined if nothing is left to search for.
 */
export function ftsQuery(situation: string): string | undefined {
  const words = new Set(
    situation
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
  return words.size ? [...words].map((w) => `"${w}"`).join(' OR ') : undefined;
}

/**
 * BM25 scores (0 for no match, growing with each matched word, rare words counting most) as 0..1: each over the best
 * score plus RELEVANCE_DAMPING. Within one situation the order is BM25's; the best match nears 1 only when it is strong,
 * so a situation whose best hit is one common word gives little. Tuned on a real world (606 memories, Dec 2026): the
 * best match per situation lands near 0.8 and a typical match near 0.1, as the old word-overlap score did.
 */
export const RELEVANCE_DAMPING = 10;
export function relevanceFromBm25(scores: Map<number, number>): Map<number, number> {
  let best = 0; // a loop, not Math.max(...): spreading a very large map would overflow the stack
  for (const s of scores.values()) if (s > best) best = s;
  return new Map([...scores].map(([id, s]) => [id, s > 0 ? s / (best + RELEVANCE_DAMPING) : 0]));
}

export function recency(now: number, lastAccessed: number): number {
  const hours = Math.max(0, now - lastAccessed) / 3_600_000;
  return Math.pow(0.99, hours); // ~0.79 after a day, ~0.19 after a week
}

/** relevance is 0..1 (see relevanceFromBm25). */
export function score(m: Pick<MemoryRow, 'importance' | 'last_accessed'>, relevance: number, now: number): number {
  return recency(now, m.last_accessed) + m.importance / 10 + 2 * relevance;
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

/** How recall counts recency: see RecallMode in settings.ts. */
export interface RecallSettings {
  mode: RecallMode;
  /** How far a memory recalled in the window is held back (penalty mode only). */
  penalty: number;
  /** How many recalls back the penalty looks (penalty mode only). */
  window: number;
  /**
   * A pre-registered trial (RECALL_TRIAL, #367): inside its window each day's mode comes from its randomised calendar
   * (penalty days use the penalty and window above), and `mode` applies outside it. Unset: no trial.
   */
  trial?: RecallTrial;
}

/** Today's recall, unchanged. */
export const DEFAULT_RECALL: RecallSettings = { mode: 'today', penalty: 0.5, window: 5 };

/** RECALL_MODE, RECALL_PENALTY, RECALL_PENALTY_WINDOW and RECALL_TRIAL; unset, today's recall. */
export function recallSettingsFromEnv(env: Record<string, string | undefined>): RecallSettings {
  const mode = env.RECALL_MODE?.trim() || DEFAULT_RECALL.mode;
  if (!(RECALL_MODES as readonly string[]).includes(mode))
    throw new SettingsError(`RECALL_MODE=${JSON.stringify(mode)} must be one of ${RECALL_MODES.join(', ')}`);
  let plan;
  try {
    plan = parseTrial(env.RECALL_TRIAL);
  } catch (e) {
    throw new SettingsError((e as Error).message);
  }
  return {
    mode: mode as RecallMode,
    penalty: envNumber(env, 'RECALL_PENALTY', DEFAULT_RECALL.penalty),
    window: envNumber(env, 'RECALL_PENALTY_WINDOW', DEFAULT_RECALL.window),
    ...(plan ? { trial: makeTrial(plan) } : {}),
  };
}

/**
 * Recall's choice of k among `rows`: each scored by recency (from `lastAccessed`, the row's own by default), importance
 * and relevance, less `penalty` if it is in `recent`, then picked by varied(). The one implementation both
 * Memory.recall and the offline experiment (scripts/lib/recall-sim.ts) use.
 */
export function chooseRecall(
  rows: MemoryRow[],
  rel: ReadonlyMap<number, number>,
  now: number,
  k: number,
  opts: { lastAccessed?: (m: MemoryRow) => number; recent?: ReadonlySet<number>; penalty?: number } = {},
): MemoryRow[] {
  return varied(
    rows.map((m) => {
      const last = opts.lastAccessed ? opts.lastAccessed(m) : m.last_accessed;
      let s = score({ importance: m.importance, last_accessed: last }, rel.get(m.id) ?? 0, now);
      if (opts.penalty && opts.recent?.has(m.id)) s -= opts.penalty;
      return { m, s };
    }),
    k,
  );
}

/**
 * The memories recall weighs: the most recent 2000 plus all important ones; plenty for a single being. Never a retired
 * one (#191): this one clause serves both the scorer's rows and the full-text match.
 */
/** Recall's candidates among one being's memories: its latest 2000, or any it holds important, and not retired. */
const candidate = (mine: string) =>
  `${mine} AND (id IN (SELECT id FROM memories WHERE ${mine} ORDER BY id DESC LIMIT 2000) OR importance >= 7) AND retired_at IS NULL`;

export class Memory {
  /** The SQL condition for this being's rows. */
  private readonly mine: string;
  /** Its own full-text index (#187). */
  private readonly fts: string;

  /** The ids of its last recalls, newest last (kept only in penalty mode, at most `window` of them). */
  private recentRecalls: number[][] = [];

  /** One being's memories and journal (#186); Murmel's unless another is named. */
  constructor(
    private db: DB,
    readonly being: BeingId = MURMEL,
    readonly recallSettings: RecallSettings = DEFAULT_RECALL,
  ) {
    this.mine = ofBeing(being);
    this.fts = memoryIndex(being);
    if (being !== MURMEL) indexMemories(db, being); // Murmel's is made by openDb
  }

  add(kind: MemoryKind, text: string, importance: number, now = Date.now()): number {
    return this.insert({ kind, text, importance, at: now, last_accessed: now });
  }

  /** A memory with its own times (a merged one keeps the times of what it merged). Returns its id. */
  insert(m: Pick<MemoryRow, 'kind' | 'text' | 'importance' | 'at' | 'last_accessed'>): number {
    const info = this.db
      .prepare('INSERT INTO memories (at, kind, text, importance, last_accessed, being) VALUES (?, ?, ?, ?, ?, ?)')
      .run(m.at, m.kind, m.text, m.importance, m.last_accessed, this.being);
    return Number(info.lastInsertRowid);
  }

  /** Memories that are not retired. */
  count(): number {
    return (this.db.prepare(`SELECT count(*) AS n FROM memories WHERE ${this.mine} AND retired_at IS NULL`).get() as { n: number }).n;
  }

  /** The n memories that weigh most in recall before any situation is known: importance plus recency. Oldest first. */
  strongest(n: number, now = Date.now()): MemoryRow[] {
    const rows = this.db.prepare(`SELECT ${MEMORY_COLS} FROM memories WHERE ${candidate(this.mine)}`).all() as MemoryRow[];
    return rows
      .map((m) => ({ m, s: score(m, 0, now) }))
      .sort((a, b) => b.s - a.s || b.m.id - a.m.id)
      .slice(0, n)
      .map((x) => x.m)
      .sort((a, b) => a.at - b.at || a.id - b.id);
  }

  get(id: number): MemoryRow | undefined {
    return this.db.prepare(`SELECT ${MEMORY_COLS} FROM memories WHERE id = ? AND ${this.mine}`).get(id) as MemoryRow | undefined;
  }

  /** Marks a memory retired: kept in the record with why, but never recalled again. */
  retire(id: number, why: string, now = Date.now()): void {
    this.db
      .prepare(`UPDATE memories SET retired_at = ?, retired_why = ? WHERE id = ? AND ${this.mine} AND retired_at IS NULL`)
      .run(now, why, id);
  }

  /**
   * The mode recall runs under at a time: inside a trial's window the mode its calendar gives that local day (so it
   * switches at midnight, with no restart), otherwise RECALL_MODE.
   */
  modeAt(now = Date.now()): RecallMode {
    const { trial, mode } = this.recallSettings;
    return (trial && trialModeOn(trial, dayOf(now))) || mode;
  }

  /** Top-k memories for a query; marks them as accessed (unless recall is frozen). */
  recall(query: string, k: number, now = Date.now()): MemoryRow[] {
    const rows = this.db.prepare(`SELECT ${MEMORY_COLS} FROM memories WHERE ${candidate(this.mine)}`).all() as MemoryRow[];
    const { penalty, window } = this.recallSettings;
    const mode = this.modeAt(now);
    const top =
      mode === 'penalty'
        ? chooseRecall(rows, this.relevance(query), now, k, { recent: new Set(this.recentRecalls.flat()), penalty })
        : chooseRecall(rows, this.relevance(query), now, k);
    // Outside penalty mode nothing is held back, and a penalty day starts with a clean slate.
    this.recentRecalls = mode === 'penalty' ? [...this.recentRecalls, top.map((m) => m.id)].slice(-window) : [];
    if (mode !== 'frozen') {
      const touch = this.db.prepare(`UPDATE memories SET last_accessed = ? WHERE id = ? AND ${this.mine}`);
      for (const m of top) touch.run(now, m.id);
    }
    return top.sort((a, b) => a.at - b.at);
  }

  /**
   * How well each memory recall weighs matches a situation (0..1), from the full-text index; memories that don't match
   * are left out. BM25's word weights come from every memory of its own (#187: its own index).
   */
  relevance(situation: string): Map<number, number> {
    const match = ftsQuery(situation);
    if (!match) return new Map();
    // bm25() is lower for a better match, so it is negated: 0 for no match, larger for a better one.
    const rows = this.db
      .prepare(
        `SELECT rowid AS id, -bm25(${this.fts}) AS s FROM ${this.fts}
         WHERE ${this.fts} MATCH ? AND +rowid IN (SELECT id FROM memories WHERE ${candidate(this.mine)})`,
      )
      .all(match) as Array<{ id: number; s: number }>;
    return relevanceFromBm25(new Map(rows.map((r) => [r.id, r.s])));
  }

  /** A reflection it no longer holds: still remembered, but no longer kept to the fore (importance at most 4). */
  fade(text: string): void {
    this.db
      .prepare(`UPDATE memories SET importance = MIN(importance, 4) WHERE ${this.mine} AND kind = 'reflection' AND text = ?`)
      .run(text);
  }

  since(at: number): MemoryRow[] {
    return this.db
      .prepare(`SELECT ${MEMORY_COLS} FROM memories WHERE ${this.mine} AND at > ? AND retired_at IS NULL ORDER BY at`)
      .all(at) as MemoryRow[];
  }

  /** Sum of importance of non-reflection memories since a time; drives reflection. */
  importanceSince(at: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(importance), 0) AS s FROM memories WHERE ${this.mine} AND at > ? AND kind != 'reflection' AND retired_at IS NULL`,
      )
      .get(at) as {
      s: number;
    };
    return row.s;
  }

  addJournal(text: string, now = Date.now()): void {
    this.db.prepare('INSERT INTO journal (at, text, being) VALUES (?, ?, ?)').run(now, text, this.being);
    this.add('event', `I wrote in my journal: ${text.slice(0, 300)}`, 4, now);
  }

  journal(limit = 20): Array<{ at: number; text: string }> {
    return (
      this.db.prepare(`SELECT at, text FROM journal WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Array<{
        at: number;
        text: string;
      }>
    ).reverse();
  }
}
