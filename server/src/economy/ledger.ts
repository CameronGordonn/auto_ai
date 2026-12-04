// The being's wallet. Every thought is charged here; hard limits live in code, not in the prompt.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';
import type { Usage } from '../llm/provider.js';
import { envNumber } from '../settings.js';

/** USD per million tokens. Anthropic first-party prices as of 2026-11. */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  // Possible refusal-fallback models. Keep longer ids above shorter ones (prefix match).
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
const MOST_EXPENSIVE = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

export interface LedgerConfig {
  startUsd: number; // initial allocation, credited once
  dailyCapUsd: number; // max compute spend per local calendar day
  /**
   * Max compute spend per local calendar day across every being on the island (#218), so adding beings can never
   * exceed the keeper's budget. Read from the shared settings only; unset, it is the shared DAILY_CAP_USD (Murmel's cap),
   * so with Murmel alone nothing changes. Left out (as in older tests), it is this being's own cap.
   */
  islandDailyCapUsd?: number;
  hibernateBelowUsd: number; // below this balance the being hibernates
  localUsdPerMTok: number; // optional electricity estimate for local models
}

/** Throws a SettingsError on a value that isn't a valid number, so a typo can never turn off the caps. */
export function configFromEnv(env: Record<string, string | undefined> = process.env): LedgerConfig {
  const dailyCapUsd = envNumber(env, 'DAILY_CAP_USD', 3);
  return {
    startUsd: envNumber(env, 'WALLET_START_USD', 50),
    dailyCapUsd,
    islandDailyCapUsd: envNumber(env, 'ISLAND_DAILY_CAP_USD', dailyCapUsd),
    hibernateBelowUsd: envNumber(env, 'HIBERNATE_BELOW_USD', 0.25),
    localUsdPerMTok: envNumber(env, 'LOCAL_USD_PER_MTOK', 0),
  };
}

/** Haiku 5.5 bills 5x when the prompt (uncached + cache read + cache write) exceeds 100K tokens. */
const LONG_PROMPT_TOKENS = 100_000;
const LONG_PROMPT_MULTIPLIER: Record<string, number> = { 'claude-haiku-5-5': 5 };

export function priceFor(model: string): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  // Served model may carry a suffix (e.g. a dated id); match on prefix.
  const key = Object.keys(PRICES).find((k) => model.startsWith(k));
  // Unknown model: charge conservatively rather than letting spend go unrecorded.
  return key ? PRICES[key] : MOST_EXPENSIVE;
}

type TokenCounts = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

function anthropicCost(model: string, t: TokenCounts): number {
  const p = priceFor(model);
  const key = Object.keys(LONG_PROMPT_MULTIPLIER).find((k) => model.startsWith(k));
  const long = key && t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens > LONG_PROMPT_TOKENS ? LONG_PROMPT_MULTIPLIER[key] : 1;
  return (
    (long * (t.inputTokens * p.input + t.outputTokens * p.output + t.cacheReadTokens * p.cacheRead + t.cacheWriteTokens * p.cacheWrite)) /
    1e6
  );
}

export function costOf(u: Usage, localUsdPerMTok = 0): number {
  if (u.provider === 'mock') return 0;
  if (u.provider === 'ollama') return ((u.inputTokens + u.outputTokens) / 1e6) * localUsdPerMTok;
  // A fallback-served request ran several models; each attempt is priced at its own model's rates.
  if (u.parts?.length) return u.parts.reduce((sum, part) => sum + anthropicCost(part.model, part), 0);
  return anthropicCost(u.model, u);
}

/** income = money the being earned (sales, gifts from strangers); support = its keeper's top-ups. */
export type LedgerKind = 'start' | 'compute' | 'income' | 'refund' | 'adjust' | 'support';

export interface LedgerEntry {
  id: number;
  at: number;
  kind: LedgerKind;
  amount: number; // + income, - spend
  detail: string;
}

export interface WalletStatus {
  balance: number;
  spentToday: number;
  dailyCap: number;
  burnPerDay: number; // average compute spend over the last 3 days (or since the wallet began, if younger; at least 6 h)
  incomeLast7d: number;
  /** Prompt-only: set by the loop, not part of the public wallet. */
  momentCost?: Partial<Record<'quick' | 'normal' | 'deep', number>>;
  hibernating: boolean;
  capReached: boolean;
}

/** How long the wallet lasts, judged on the last week (or the wallet's life, if younger; at least 6 h). */
export interface Runway {
  basisDays: number;
  /** Average spend on thinking per day, ignoring earnings. */
  spendPerDay: number;
  /** Average spend minus earnings per day. The keeper's top-ups are not earnings. */
  netBurnPerDay: number;
  /** Days until hibernation at that net pace; null when earnings cover spending. */
  likelyDays: number | null;
  /** Days until hibernation at the busiest day's spend, earning nothing; null with no spending. */
  soonestDays: number | null;
}

function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export class Ledger {
  /** The SQL condition for this being's rows. */
  private readonly mine: string;

  constructor(
    private db: DB,
    readonly cfg: LedgerConfig,
    now = Date.now(),
    /** Whose wallet this is (#186); Murmel's unless another is named. Its daily cap is `cfg.dailyCapUsd`. */
    readonly being: BeingId = MURMEL,
  ) {
    this.mine = ofBeing(being);
    db.exec(`CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
      kind TEXT NOT NULL, amount REAL NOT NULL, detail TEXT NOT NULL
    )`);
    ownedByBeing(db, 'ledger');
    const started = db.prepare(`SELECT 1 FROM ledger WHERE ${this.mine} AND kind = 'start' LIMIT 1`).get();
    if (!started) this.record('start', cfg.startUsd, 'initial allocation', now);
  }

  private record(kind: LedgerKind, amount: number, detail: string, now = Date.now()): void {
    this.db
      .prepare('INSERT INTO ledger (at, kind, amount, detail, being) VALUES (?, ?, ?, ?, ?)')
      .run(now, kind, amount, detail, this.being);
  }

  /** Charge one LLM call. Returns its cost. */
  charge(u: Usage, now = Date.now(), mode?: string): number {
    const cost = costOf(u, this.cfg.localUsdPerMTok);
    if (cost > 0) {
      const detail: Record<string, unknown> = {
        model: u.model,
        in: u.inputTokens,
        out: u.outputTokens,
        cr: u.cacheReadTokens,
        cw: u.cacheWriteTokens,
      };
      if (mode) detail.mode = mode;
      if (u.parts && u.parts.length > 1) detail.parts = u.parts.map((p) => p.model);
      this.record('compute', -cost, JSON.stringify(detail), now);
    }
    return cost;
  }

  credit(amount: number, detail: string, now = Date.now()): void {
    if (!(amount > 0)) throw new Error('credit must be positive');
    this.record('income', amount, detail, now);
  }

  /** The keeper topping up the wallet. Counts toward the balance, not toward what the being earned. */
  support(amount: number, detail: string, now = Date.now()): void {
    if (!(amount > 0)) throw new Error('support must be positive');
    this.record('support', amount, detail, now);
  }

  /** When the keeper last topped up, if ever. */
  lastSupport(): { at: number; amount: number } | null {
    return (
      (this.db.prepare(`SELECT at, amount FROM ledger WHERE ${this.mine} AND kind = 'support' ORDER BY at DESC LIMIT 1`).get() as
        { at: number; amount: number } | undefined) ?? null
    );
  }

  /** A refund or chargeback of earlier income. */
  reverse(amount: number, detail: string, now = Date.now()): void {
    if (!(amount > 0)) throw new Error('reversal must be positive');
    this.record('refund', -amount, detail, now);
  }

  balance(): number {
    return (this.db.prepare(`SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE ${this.mine}`).get() as { b: number }).b;
  }

  spentSince(at: number): number {
    return -(
      this.db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE ${this.mine} AND kind = 'compute' AND at >= ?`).get(at) as {
        s: number;
      }
    ).s;
  }

  /** What every being on the island together has spent on thinking since `at` (#218). */
  islandSpentSince(at: number): number {
    return -(
      this.db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE kind = 'compute' AND at >= ?`).get(at) as { s: number }
    ).s;
  }

  /** Whether the island as a whole has reached its daily cap. Any being's ledger answers for all of them. */
  islandCapReached(now = Date.now()): boolean {
    // Without an island cap there is only the being's own, which status() checks on its own spend.
    if (this.cfg.islandDailyCapUsd === undefined) return false;
    return this.islandSpentSince(startOfDay(now)) >= this.cfg.islandDailyCapUsd;
  }

  status(now = Date.now()): WalletStatus {
    const balance = this.balance();
    const spentToday = this.spentSince(startOfDay(now));
    const income = (
      this.db
        .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE ${this.mine} AND kind IN ('income', 'refund') AND at >= ?`)
        .get(now - 7 * 86400_000) as { s: number }
    ).s;
    return {
      balance,
      spentToday,
      dailyCap: this.cfg.dailyCapUsd,
      burnPerDay: this.burnPerDay(now),
      incomeLast7d: income,
      hibernating: balance < this.cfg.hibernateBelowUsd,
      // Its own cap, or the island's (#218): once all beings together reach it, none of them thinks until tomorrow.
      capReached: spentToday >= this.cfg.dailyCapUsd || this.islandCapReached(now),
    };
  }

  /** Average cost of one moment per thinking mode over the last 7 days (moments the ledger recorded with a mode). */
  momentCost(now = Date.now()): Partial<Record<'quick' | 'normal' | 'deep', number>> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(detail, '$.mode') AS mode, AVG(-amount) AS avg FROM ledger
         WHERE ${this.mine} AND kind = 'compute' AND at >= ? AND json_valid(detail) GROUP BY mode`,
      )
      .all(now - 7 * 86400_000) as Array<{ mode: string | null; avg: number }>;
    const out: Partial<Record<'quick' | 'normal' | 'deep', number>> = {};
    for (const r of rows) if (r.mode === 'quick' || r.mode === 'normal' || r.mode === 'deep') out[r.mode] = r.avg;
    return out;
  }

  /** Spend per day, averaged over the last 3 days, or over the wallet's whole life if it is younger (at least 6 h). */
  burnPerDay(now = Date.now()): number {
    const first = (this.db.prepare(`SELECT MIN(at) AS at FROM ledger WHERE ${this.mine}`).get() as { at: number | null }).at ?? now;
    const days = Math.min(3, Math.max(0.25, (now - first) / 86400_000));
    return this.spentSince(now - days * 86400_000) / days;
  }

  /** Days left before hibernation, as a likely figure (net of earnings) and a soonest one (busiest day, no earnings). */
  runway(now = Date.now()): Runway {
    const first = (this.db.prepare(`SELECT MIN(at) AS at FROM ledger WHERE ${this.mine}`).get() as { at: number | null }).at ?? now;
    const basisDays = Math.min(7, Math.max(0.25, (now - first) / 86400_000));
    const from = now - basisDays * 86400_000;
    const rows = this.db
      .prepare(`SELECT at, kind, amount FROM ledger WHERE ${this.mine} AND kind IN ('compute', 'income', 'refund') AND at >= ? AND at <= ?`)
      .all(from, now) as Array<{ at: number; kind: LedgerKind; amount: number }>;
    let spent = 0;
    let earned = 0;
    const perDay = new Map<number, number>();
    for (const r of rows) {
      if (r.kind !== 'compute') earned += r.amount;
      else {
        spent -= r.amount;
        perDay.set(startOfDay(r.at), (perDay.get(startOfDay(r.at)) ?? 0) - r.amount);
      }
    }
    const netBurnPerDay = (spent - earned) / basisDays;
    // A young wallet's only day is a partial one, so never judge the busiest day below the average pace.
    const busiest = Math.max(spent / basisDays, ...perDay.values());
    const usable = Math.max(0, this.balance() - this.cfg.hibernateBelowUsd);
    const daysAt = (burn: number) => (burn > 1e-9 ? Math.floor(usable / burn) : null);
    return { basisDays, spendPerDay: spent / basisDays, netBurnPerDay, likelyDays: daysAt(netBurnPerDay), soonestDays: daysAt(busiest) };
  }

  /** Whether the being may think right now. */
  canThink(now = Date.now()): { ok: true } | { ok: false; reason: 'hibernate' | 'daily_cap' } {
    const s = this.status(now);
    if (s.hibernating) return { ok: false, reason: 'hibernate' };
    if (s.capReached) return { ok: false, reason: 'daily_cap' };
    return { ok: true };
  }

  recent(limit = 50): LedgerEntry[] {
    return this.db
      .prepare(`SELECT id, at, kind, amount, detail FROM ledger WHERE ${this.mine} ORDER BY id DESC LIMIT ?`)
      .all(limit) as LedgerEntry[];
  }

  static msUntilTomorrow(now: number): number {
    return startOfDay(now) + 86400_000 - now;
  }
}
