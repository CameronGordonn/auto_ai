// The recall trial (#367): which recall mode each day of a pre-registered trial runs under. A week on and a week off would
// confound the mode with the calendar, so the mode is randomised per day: half the days `penalty`, half `today`, in a
// seeded order the keeper can publish before it starts. Pure: no clock, no database, no dependency.

export type TrialMode = 'penalty' | 'today';

/** `RECALL_TRIAL=<YYYY-MM-DD start>:<days>:<seed>`: when it starts, how many days (even), and the shuffle's seed. */
export interface RecallTrialPlan {
  start: string;
  days: number;
  seed: number;
}

export interface TrialDay {
  day: string;
  mode: TrialMode;
}

/** At most this many days in a row under one mode. */
export const MAX_RUN = 3;
export const MAX_TRIAL_DAYS = 60;

const START_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day `n` days after a YYYY-MM-DD one, as YYYY-MM-DD. Calendar arithmetic only, so it never depends on a timezone. */
export function addDays(day: string, n: number): string {
  const m = START_RE.exec(day)!;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n)).toISOString().slice(0, 10);
}

function realDate(day: string): boolean {
  const m = START_RE.exec(day);
  return !!m && addDays(day, 0) === day;
}

/** What is wrong with a RECALL_TRIAL value, or null if it is a good one (an unset or empty one is no trial, so good). */
export function trialProblem(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  const bad = (why: string) => `RECALL_TRIAL=${JSON.stringify(text)} ${why}`;
  const parts = text.split(':');
  if (parts.length !== 3) return bad('must be <YYYY-MM-DD start>:<days>:<seed>');
  const [start, days, seed] = parts;
  if (!realDate(start)) return bad(`has a start (${JSON.stringify(start)}) that is not a real YYYY-MM-DD date`);
  if (!/^\d+$/.test(days) || Number(days) < 2 || Number(days) > MAX_TRIAL_DAYS || Number(days) % 2 !== 0)
    return bad(`must run an even number of days between 2 and ${MAX_TRIAL_DAYS}, so half can be penalty days`);
  if (!/^\d+$/.test(seed) || Number(seed) > 0xffffffff) return bad('needs a seed that is a whole number from 0 to 4294967295');
  return null;
}

/** The plan in a RECALL_TRIAL value; undefined if unset. Throws the problem as an Error if it is bad. */
export function parseTrial(raw: string | undefined): RecallTrialPlan | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const p = trialProblem(text);
  if (p) throw new Error(p);
  const [start, days, seed] = text.split(':');
  return { start, days: Number(days), seed: Number(seed) };
}

/** A small seeded generator (mulberry32): the same seed always gives the same stream of numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The longest run of one mode in a row. */
export function longestRun(modes: readonly TrialMode[]): number {
  let best = 0;
  let run = 0;
  for (let i = 0; i < modes.length; i++) {
    run = i > 0 && modes[i] === modes[i - 1] ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/**
 * The trial's days with the mode each runs under: exactly half `penalty`, half `today`, shuffled by the seed, and with at
 * most MAX_RUN days of one mode in a row (a shuffle that breaks that is thrown away and the next one drawn from the same
 * seeded stream, so the answer is still deterministic). The same (start, days, seed) always gives the same calendar.
 */
export function trialCalendar(start: string, days: number, seed: number): TrialDay[] {
  const problem = trialProblem(`${start}:${days}:${seed}`);
  if (problem) throw new Error(problem);
  const rand = mulberry32(seed);
  const modes: TrialMode[] = [...Array<TrialMode>(days / 2).fill('penalty'), ...Array<TrialMode>(days / 2).fill('today')];
  for (let attempt = 0; attempt < 10_000; attempt++) {
    for (let i = modes.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [modes[i], modes[j]] = [modes[j], modes[i]];
    }
    if (longestRun(modes) <= MAX_RUN) return modes.map((mode, i) => ({ day: addDays(start, i), mode }));
  }
  throw new Error(`no calendar of ${days} days with runs of at most ${MAX_RUN} found for seed ${seed}`);
}

/** A trial ready to look up: its plan and the mode of each of its days. */
export interface RecallTrial extends RecallTrialPlan {
  byDay: ReadonlyMap<string, TrialMode>;
}

export function makeTrial(plan: RecallTrialPlan): RecallTrial {
  return { ...plan, byDay: new Map(trialCalendar(plan.start, plan.days, plan.seed).map((d) => [d.day, d.mode])) };
}

/** The mode of a local day (YYYY-MM-DD) in the trial, or undefined outside its window. */
export function trialModeOn(trial: RecallTrial, day: string): TrialMode | undefined {
  return trial.byDay.get(day);
}
