// A trace of each model call the brain makes: what it thought, which tools it called with what, and whether they worked.
// For the keeper's desk only (routes/admin.ts). Thoughts and tool results can quote visitors or mentions, so nothing
// here may ever reach a public route, the review, the digest or the feed (rule 6). Kept for 14 days, pruned on write.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';

/** A moment, a reflection, or its nightly tidy of its memory (#191). */
export type TraceKind = 'moment' | 'reflection' | 'tidy';

export interface TraceCall {
  name: string;
  /** The arguments as JSON, clipped. */
  args: string;
  ok: boolean;
  /** What the tool said back, clipped. */
  result: string;
}

export interface Trace {
  id: number;
  at: number;
  kind: TraceKind;
  mode: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  thought: string;
  calls: TraceCall[];
}

export interface TraceSummary {
  /** Over the last 24 hours. */
  moments: number;
  calls: number;
  failedCalls: number;
  /** The tool that failed most often, if any did. */
  topFailing: { name: string; failures: number } | null;
  costUsd: number;
}

export const TRACE_KEEP_DAYS = 14;
export const TRACE_ARGS_CHARS = 400;
export const TRACE_RESULT_CHARS = 300;
const DAY_MS = 86_400_000;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One tool call, clipped to fit the trace. */
export function traceCall(name: string, input: unknown, ok: boolean, result: string): TraceCall {
  let args: string;
  try {
    args = JSON.stringify(input ?? {});
  } catch {
    args = '(arguments could not be shown)';
  }
  return { name, args: clip(args, TRACE_ARGS_CHARS), ok, result: clip(result, TRACE_RESULT_CHARS) };
}

export class Traces {
  /** The SQL condition for this being's rows. */
  private readonly mine: string;

  constructor(
    private db: DB,
    private keepDays = TRACE_KEEP_DAYS,
    /** Whose moments these are (#186); Murmel's unless another is named. */
    readonly being: BeingId = MURMEL,
  ) {
    this.mine = ofBeing(being);
    db.exec(`
      CREATE TABLE IF NOT EXISTS moments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL, model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL,
        cost_usd REAL NOT NULL, thought TEXT NOT NULL, calls TEXT NOT NULL, failed INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS moments_at ON moments (at);
    `);
    ownedByBeing(db, 'moments');
  }

  /** Records one trace and drops those older than the retention window. */
  record(t: Omit<Trace, 'id'>): void {
    const failed = t.calls.filter((c) => !c.ok).length;
    this.db
      .prepare(
        `INSERT INTO moments (at, kind, mode, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, thought, calls, failed, being)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.at,
        t.kind,
        t.mode,
        t.model,
        t.inputTokens,
        t.outputTokens,
        t.cacheReadTokens,
        t.cacheWriteTokens,
        t.costUsd,
        t.thought,
        JSON.stringify(t.calls),
        failed,
        this.being,
      );
    this.db.prepare(`DELETE FROM moments WHERE ${this.mine} AND at < ?`).run(t.at - this.keepDays * DAY_MS);
  }

  /** Newest first. With failedOnly, only traces where at least one tool call failed. */
  list(opts: { limit?: number; failedOnly?: boolean } = {}): Trace[] {
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50) || 50));
    const rows = this.db
      .prepare(`SELECT * FROM moments WHERE ${this.mine}${opts.failedOnly ? ' AND failed > 0' : ''} ORDER BY at DESC, id DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      kind: r.kind as TraceKind,
      mode: String(r.mode),
      model: String(r.model),
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      cacheReadTokens: Number(r.cache_read_tokens),
      cacheWriteTokens: Number(r.cache_write_tokens),
      costUsd: Number(r.cost_usd),
      thought: String(r.thought),
      calls: JSON.parse(String(r.calls)) as TraceCall[],
    }));
  }

  /** The last 24 hours at a glance. */
  summary(now = Date.now()): TraceSummary {
    const rows = this.db.prepare(`SELECT calls, cost_usd FROM moments WHERE ${this.mine} AND at >= ?`).all(now - DAY_MS) as Array<{
      calls: string;
      cost_usd: number;
    }>;
    let calls = 0;
    let failedCalls = 0;
    let costUsd = 0;
    const failures = new Map<string, number>();
    for (const r of rows) {
      costUsd += r.cost_usd;
      for (const c of JSON.parse(r.calls) as TraceCall[]) {
        calls++;
        if (!c.ok) {
          failedCalls++;
          failures.set(c.name, (failures.get(c.name) ?? 0) + 1);
        }
      }
    }
    const top = [...failures].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    return { moments: rows.length, calls, failedCalls, topFailing: top ? { name: top[0], failures: top[1] } : null, costUsd };
  }
}
