// Rule 6, enforced in code: the being hears visitors' names and words, but may not repeat them anywhere stored or public
// (its journal, goal, notes, works, place names, social posts and replies, releases and ability requests).
// Speech on the island is live only and stays free, so it can greet the person in front of it.
// Decided by the keeper on issue #162: visitor names are refused whatever their length, unless the name is an ordinary
// word; a run of 6 or more words from anything a visitor or a social mention said in the last 7 days is refused.
import { isBeingId, type BeingId } from '../../../shared/beings.js';
import type { DB } from '../db.js';
import { canonical, variants } from '../safety/text.js';
import type { World } from './world.js';

export const PRIVATE_RUN_WORDS = 6;
export const PRIVATE_HEARD_DAYS = 7;
const DAY_MS = 86_400_000;
/** How long the island's vocabulary is reused before it is read again. */
const VOCABULARY_TTL_MS = 10 * 60_000;

const words = (text: string) => canonical(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every run of PRIVATE_RUN_WORDS words in these texts. */
function runsOf(texts: string[]): Set<string> {
  const runs = new Set<string>();
  for (const t of texts) {
    const ws = words(t);
    for (let i = 0; i + PRIVATE_RUN_WORDS <= ws.length; i++) runs.add(ws.slice(i, i + PRIVATE_RUN_WORDS).join(' '));
  }
  return runs;
}

/** Each run of PRIVATE_RUN_WORDS words in these rows, with the earliest time it appears. */
function firstRuns(rows: Array<Record<string, unknown>>): Map<string, number> {
  const first = new Map<string, number>();
  for (const r of rows) {
    const at = Number(r.at);
    for (const run of runsOf([String(r.text ?? '')])) {
      const prev = first.get(run);
      if (prev === undefined || at < prev) first.set(run, at);
    }
  }
  return first;
}

/**
 * What the being may not repeat in public. A visitor's name counts as an ordinary word, and is free to use, when the
 * island already used it as a word before that visitor first came: in its own instructions and places (`staticText`),
 * or in the being's own writing and thoughts. "Sea" or "Tide" are free; "Wrenna" is not.
 */
export class PrivateWords {
  private vocabulary: { builtAt: number; firstUsed: Map<string, number> } | null = null;

  constructor(
    private db: DB,
    private world: World,
    /** The island's own words: tool descriptions, rules, place names. Counted as known from the start. */
    private staticText: () => string,
  ) {}

  /** Why this text can't be stored or shown, or null if it is fine. */
  check(text: string, now = Date.now(), being?: BeingId): string | null {
    if (!text.trim()) return null;
    const name = this.namedVisitor(text, now);
    if (name) return `that names a visitor (${name}); visitors' names stay private outside what you say aloud on the island`;
    const repeats = this.repeatsSomeone(text, now, being);
    if (repeats === 'visitor') return 'that repeats what a visitor said; their words stay private, so say it in your own words';
    if (repeats === 'being') return 'that repeats what another being said near you; its words stay private, so say it in your own words';
    return null;
  }

  private namedVisitor(text: string, now: number): string | null {
    const said = variants(text).map((v) => new Set(v.match(/[\p{L}\p{N}]+/gu) ?? []));
    const joined = variants(text).map((v) => ` ${(v.match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `);
    for (const v of this.world.visitors.values()) {
      const parts = words(v.name).filter((p) => p.length >= 3);
      if (!parts.length) continue;
      // The whole name, written out, always counts.
      if (parts.length > 1 && joined.some((j) => j.includes(` ${parts.join(' ')} `))) return v.name;
      for (const p of parts) {
        if (!said.some((s) => s.has(p))) continue;
        if (this.ordinary(p, v.firstSeen, now)) continue;
        return v.name;
      }
    }
    return null;
  }

  private ordinary(word: string, before: number, now: number): boolean {
    const used = this.firstUsed(now).get(word);
    return used !== undefined && used < before;
  }

  /** Each word of the island's vocabulary, with when it was first used (0 for its own instructions and places). */
  private firstUsed(now: number): Map<string, number> {
    if (this.vocabulary && now - this.vocabulary.builtAt < VOCABULARY_TTL_MS) return this.vocabulary.firstUsed;
    const firstUsed = new Map<string, number>();
    const add = (text: string, at: number) => {
      for (const w of words(text)) {
        const prev = firstUsed.get(w);
        if (prev === undefined || at < prev) firstUsed.set(w, at);
      }
    };
    add(this.staticText(), 0);
    for (const l of this.world.locations.values()) add(`${l.name} ${l.description ?? ''}`, 0);
    const rows = (sql: string) => this.tableRows(sql);
    // Island-wide on purpose (#218): the visitors, what they said and this vocabulary are the island's, read without a
    // being filter, so the same check holds for every being. Keep it global when a second being comes (#187).
    for (const r of rows('SELECT at, text FROM journal')) add(String(r.text), Number(r.at));
    for (const r of rows("SELECT at, title, statement, content FROM artifacts WHERE kind IN ('writing', 'music', 'art')"))
      add(`${r.title} ${r.statement} ${String(r.content).slice(0, 4000)}`, Number(r.at));
    // Its own thoughts and lessons, never what visitors said.
    for (const r of rows("SELECT at, text FROM memories WHERE kind IN ('observation', 'reflection')")) add(String(r.text), Number(r.at));
    this.vocabulary = { builtAt: now, firstUsed };
    return firstUsed;
  }

  private repeatsSomeone(text: string, now: number, being?: BeingId): 'visitor' | 'being' | null {
    const { visitors, beings } = this.heardRuns(now, being);
    const repeats = (heard: Set<string>) =>
      heard.size > 0 &&
      variants(text).some((v) => {
        const ws = v.match(/[\p{L}\p{N}]+/gu) ?? [];
        for (let i = 0; i + PRIVATE_RUN_WORDS <= ws.length; i++) if (heard.has(ws.slice(i, i + PRIVATE_RUN_WORDS).join(' '))) return true;
        return false;
      });
    if (repeats(visitors)) return 'visitor';
    if (repeats(beings)) return 'being';
    return null;
  }

  /**
   * Every run of 6 words in what visitors and mentions said lately, and what another being said within a being's
   * hearing (#188): its words count as a visitor's do. A being's own words, heard by another, are still its own.
   */
  private heardRuns(now: number, being?: BeingId): { visitors: Set<string>; beings: Set<string> } {
    const since = now - PRIVATE_HEARD_DAYS * DAY_MS;
    const texts: string[] = [];
    for (const r of this.tableRows(`SELECT text FROM events WHERE type = 'chat' AND actor = 'visitor' AND at >= ${since}`))
      texts.push(String(r.text));
    for (const r of this.tableRows(`SELECT text FROM social_mentions WHERE at >= ${since}`)) texts.push(String(r.text));
    for (const i of this.world.items.values()) {
      if (i.origin === 'visitor' && i.createdAt >= since) texts.push(`${i.name}. ${i.description ?? ''}`);
    }
    const mine = being && isBeingId(being) ? being : null;
    const notMine = mine ? ` AND json_extract(data, '$.from') IS NOT '${mine}'` : '';
    const heard = this.tableRows(`SELECT at, text FROM events WHERE type IN ('heard', 'received') AND at >= ${since}${notMine}`);
    const beings = runsOf(heard.map((r) => String(r.text)));
    if (mine) {
      // Words it used itself before it heard them are its own, though the other being said them back to it: the title of
      // its own poem, quoted by its neighbour, stays its to write about (#323). What it first heard stays the other's.
      const firstHeard = firstRuns(heard);
      const ownFirst = firstRuns([
        ...this.tableRows(
          `SELECT at, text FROM events WHERE being = '${mine}' AND actor = 'agent' AND type IN ('said', 'journal', 'action') AND at >= ${since}`,
        ),
        ...this.tableRows(`SELECT at, title AS text FROM artifacts WHERE being = '${mine}'`),
      ]);
      for (const [run, at] of firstHeard) if ((ownFirst.get(run) ?? Infinity) < at) beings.delete(run);
    }
    return { visitors: runsOf(texts), beings };
  }

  /** Rows of a query, or none if its table doesn't exist in this world (social media may never have been set up). */
  private tableRows(sql: string): Array<Record<string, unknown>> {
    try {
      return this.db.prepare(sql).all() as Array<Record<string, unknown>>;
    } catch {
      return [];
    }
  }
}
