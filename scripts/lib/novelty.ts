// Per-day novelty of a being's journal and thoughts, from a database snapshot (#352). Aggregates only: the texts are
// read to be scored and never leave this module (rule 6, and the being's privacy).
import type Database from 'better-sqlite3';
import { LOW_NOVELTY, nearDuplicates, noveltyOf } from '../../evals/lib/scorers.js';

export interface DayStats {
  /** YYYY-MM-DD, UTC. */
  day: string;
  entries: number;
  /** Mean novelty of that day's entries, each measured against the 5 before it (which may be from the day before). */
  meanNovelty: number;
  /** The longest run of consecutive low-novelty entries ending in that day. */
  worstRun: number;
  /** Pairs within 10 entries of each other, with the later one on that day. */
  nearDuplicatePairs: number;
}

export interface NoveltyReport {
  being: string;
  days: string[];
  journal: DayStats[];
  thoughts: DayStats[];
}

const DAY_MS = 86_400_000;
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

function hasColumn(db: Database.Database, table: string, col: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);
}

/** Per-day stats over `rows` (oldest first). The first `context` days before `days[0]` give the early entries their history. */
export function statsByDay(rows: Array<{ at: number; text: string }>, days: string[]): DayStats[] {
  const texts = rows.map((r) => r.text);
  const n = noveltyOf(texts);
  const pairs = nearDuplicates(texts);
  // The longest low run that ends at each entry, so a run is credited to the day it reaches.
  const runEndingAt: number[] = [];
  for (let i = 0, run = 0; i < n.values.length; i++) {
    run = n.values[i] < LOW_NOVELTY ? run + 1 : 0;
    runEndingAt.push(run);
  }
  return days.map((day) => {
    const idx = rows.map((r, i) => (dayOf(r.at) === day ? i : -1)).filter((i) => i >= 0);
    // The first entry of the whole series has nothing before it; leave it out of the mean as noveltyOf does.
    const judged = idx.filter((i) => i > 0);
    return {
      day,
      entries: idx.length,
      meanNovelty: judged.length ? judged.reduce((s, i) => s + n.values[i], 0) / judged.length : NaN,
      worstRun: idx.reduce((m, i) => Math.max(m, runEndingAt[i]), 0),
      nearDuplicatePairs: pairs.filter((p) => dayOf(rows[p.b].at) === day).length,
    };
  });
}

/** Reads `db` (opened read-only by the caller) and scores the last `days` days up to its newest journal entry or thought. */
export function noveltyReport(db: Database.Database, opts: { days: number; being: string }): NoveltyReport {
  const owned = (t: string) => (hasColumn(db, t, 'being') ? ' AND being = @being' : '');
  const newest = (sql: string) => (db.prepare(sql).get({ being: opts.being }) as { m: number | null }).m;
  const last = Math.max(
    newest(`SELECT MAX(at) AS m FROM journal WHERE 1=1${owned('journal')}`) ?? 0,
    newest(`SELECT MAX(at) AS m FROM events WHERE type = 'thought'${owned('events')}`) ?? 0,
  );
  const days = Array.from({ length: opts.days }, (_, i) => dayOf(last - (opts.days - 1 - i) * DAY_MS));
  // Two extra days before the window, so the first entries are measured against what came just before them.
  const from = Date.parse(`${days[0]}T00:00:00Z`) - 2 * DAY_MS;
  const rows = (sql: string) => db.prepare(sql).all({ being: opts.being, from }) as Array<{ at: number; text: string }>;
  const journal = rows(`SELECT at, text FROM journal WHERE at >= @from${owned('journal')} ORDER BY at, id`);
  const thoughts = rows(`SELECT at, text FROM events WHERE type = 'thought' AND at >= @from${owned('events')} ORDER BY at, id`);
  return { being: opts.being, days, journal: statsByDay(journal, days), thoughts: statsByDay(thoughts, days) };
}

const fmt = (s: DayStats) =>
  `${s.day}  ${String(s.entries).padStart(7)}  ${(Number.isNaN(s.meanNovelty) ? '–' : s.meanNovelty.toFixed(2)).padStart(13)}  ${String(s.worstRun).padStart(9)}  ${String(s.nearDuplicatePairs).padStart(10)}`;

/** Plain-text tables of the numbers. Nothing from the texts is in them. */
export function renderNoveltyReport(r: NoveltyReport): string {
  const head = 'day         entries  mean novelty  worst run  near-dup pairs';
  const table = (title: string, rows: DayStats[]) => [`${title} (${r.being})`, head, ...rows.map(fmt), ''];
  return [...table('Journal', r.journal), ...table('Thoughts', r.thoughts)].join('\n');
}
