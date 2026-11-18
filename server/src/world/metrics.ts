// Privacy-friendly daily counters: how many visits, chats, clicks. Only counts per day and key,
// never who (no IPs, names or text are stored).
import type { DB } from '../db.js';
import { dayOf } from './digest.js';

/** Keys a browser may report with /api/click. Anything else is ignored. */
const CLICK_KEY = /^(donate|studio_open|buy:\d{1,6}|work_open:\d{1,6})$/;
export const isClickKey = (k: unknown): k is string => typeof k === 'string' && CLICK_KEY.test(k);

export class Metrics {
  constructor(private db: DB) {
    db.exec('CREATE TABLE IF NOT EXISTS metrics (day TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, key))');
  }

  bump(key: string, now = Date.now(), by = 1): void {
    this.db.prepare('INSERT INTO metrics (day, key, n) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = n + excluded.n').run(dayOf(now), key, by);
  }

  /** day → key → count, for the given days (YYYY-MM-DD). */
  byDay(days: string[]): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = Object.fromEntries(days.map((d) => [d, {}]));
    if (!days.length) return out;
    const rows = this.db.prepare(`SELECT day, key, n FROM metrics WHERE day IN (${days.map(() => '?').join(',')})`).all(...days) as Array<{ day: string; key: string; n: number }>;
    for (const r of rows) out[r.day][r.key] = r.n;
    return out;
  }

  /** Totals per key over the given days. */
  totals(days: string[]): Record<string, number> {
    const t: Record<string, number> = {};
    for (const day of Object.values(this.byDay(days))) for (const [k, n] of Object.entries(day)) t[k] = (t[k] ?? 0) + n;
    return t;
  }
}
