// How the being spent its moments since it last reflected: a plain count by kind of activity, shown when it
// reflects. It draws its own conclusions; this only lets it see its own pattern.
import type { ThinkingMode } from '../../../shared/types.js';

/** Kinds of activity, in the order they are named when none were done. */
export const ACTIVITIES = {
  food: 'food (eating, planting)',
  rest: 'resting and sleep',
  moving: 'moving between places',
  looking: 'looking around',
  handling: 'picking things up or putting them down',
  making: 'making things (art, photographs, writing, music, building, places)',
  people: 'talking with people (here or online), gifts and notes',
  shop: 'your shop',
  self: 'your journal, memory, goal, projects and settings',
  abilities: 'abilities and rituals',
} as const;
export type Activity = keyof typeof ACTIVITIES;

const BY_TOOL: Record<string, Activity> = {
  eat: 'food',
  plant: 'food',
  sleep_for: 'rest',
  move_to: 'moving',
  look_around: 'looking',
  recall_visitor: 'looking',
  use_landmark: 'looking',
  pick_up: 'handling',
  drop: 'handling',
  create_artwork: 'making',
  write: 'making',
  compose_music: 'making',
  take_photograph: 'making',
  perform: 'making',
  create_code_project: 'making',
  build: 'making',
  build_custom: 'making',
  redesign_landmark: 'making',
  dismantle: 'making',
  found_place: 'making',
  lay_path: 'making',
  name_place: 'making',
  exhibit: 'making',
  change_form: 'making',
  say: 'people',
  give_gift: 'people',
  give_to_being: 'people',
  leave_note: 'people',
  post_update: 'people',
  reply_to_mention: 'people',
  propose_release: 'shop',
  propose_bundle: 'shop',
  propose_support: 'shop',
  set_price: 'shop',
  propose_description: 'shop',
  check_shop: 'shop',
  write_journal: 'self',
  remember: 'self',
  set_goal: 'self',
  set_thinking_mode: 'self',
  start_project: 'self',
  advance_project: 'self',
  set_aside_project: 'self',
  propose_ability: 'abilities',
  perform_ritual: 'abilities',
};

export const activityOf = (tool: string): Activity | null => BY_TOOL[tool] ?? null;

export interface Tally {
  moments: number;
  /** Moments in which it did nothing at all. */
  idle: number;
  acts: Partial<Record<Activity, number>>;
  /** Actions that succeeded, not counting going to sleep. Decides when a nap is worth a reflection. */
  done?: number;
}

export const emptyTally = (): Tally => ({ moments: 0, idle: 0, acts: {}, done: 0 });

/** Count one moment of thought and the tools it used. */
export function countMoment(t: Tally, tools: string[]): void {
  t.moments++;
  if (!tools.length) t.idle++;
  for (const name of tools) {
    const a = activityOf(name);
    if (a) t.acts[a] = (t.acts[a] ?? 0) + 1;
  }
}

/** Count an action that succeeded (going to sleep isn't an action for this purpose). */
export function countDone(t: Tally, tool: string, ok: boolean): void {
  if (ok && tool !== 'sleep_for') t.done = (t.done ?? 0) + 1;
}

/**
 * Whether going to sleep now is worth a reflection. A nap reflects once enough was done since the last
 * reflection, so the pace follows what it did rather than how often it naps; a shorter stretch rolls into the
 * next. Settling down for a long sleep reflects if anything at all was done, so a quiet day still gets one.
 */
export function napReflects(t: Tally | undefined, sleepMinutes: number, minActions: number): 'nap' | 'night' | null {
  const done = t?.done ?? 0;
  if (done >= minActions) return 'nap';
  if (sleepMinutes >= LONG_SLEEP_MINUTES && done >= 1) return 'night';
  return null;
}

/** A sleep this long is settling down for the night (or a long rest), not a nap. */
export const LONG_SLEEP_MINUTES = 180;

/** "How you spent your time since you last reflected (34 moments): moving between places 15, …" */
export function tallyText(t: Tally): string {
  if (!t.moments) return '';
  const done = (Object.keys(ACTIVITIES) as Activity[]).filter((a) => t.acts[a]).sort((x, y) => (t.acts[y] ?? 0) - (t.acts[x] ?? 0));
  const none = (Object.keys(ACTIVITIES) as Activity[]).filter((a) => !t.acts[a]);
  return (
    `How you spent your time since you last reflected (${t.moments} moment${t.moments === 1 ? '' : 's'} of thought), counting each action:` +
    (done.length ? `\n${done.map((a) => `- ${ACTIVITIES[a]}: ${t.acts[a]}`).join('\n')}` : '') +
    (t.idle ? `\n- moments when you did nothing: ${t.idle}` : '') +
    (none.length ? `\nNothing on: ${none.map((a) => ACTIVITIES[a]).join('; ')}.` : '')
  );
}

/** Activities that make up an ordinary stretch: getting about, resting, eating, looking, handling things. */
const ROUTINE: readonly Activity[] = ['moving', 'rest', 'food', 'looking', 'handling'];
const MODES: readonly ThinkingMode[] = ['quick', 'normal', 'deep'];
const atMost = (m: ThinkingMode, ceiling: ThinkingMode): ThinkingMode => MODES[Math.min(MODES.indexOf(m), MODES.indexOf(ceiling))];

/**
 * The model a reflection on this stretch is worth, up to the keeper's ceiling. This is cost routing only: the
 * reflection is asked the same question and shown the same things whichever model runs it.
 * - quick: nothing done, mostly idle moments, or a routine stretch with no making and no people;
 * - normal: several kinds of activity, or any making or time with people;
 * - deep: a broad stretch with plenty of making and time with people.
 * `visitors` counts visitor memories since the last reflection (people who came by, even if it didn't answer).
 */
export function reflectModeFor(t: Tally, ceiling: ThinkingMode, visitors = 0): { mode: ThinkingMode; why: string } {
  const counts = Object.values(t.acts).map((n) => n ?? 0);
  const acts = counts.reduce((s, n) => s + n, 0);
  const kinds = counts.filter((n) => n > 0).length;
  const making = t.acts.making ?? 0;
  const people = (t.acts.people ?? 0) + visitors;
  const routine = ROUTINE.reduce((s, a) => s + (t.acts[a] ?? 0), 0);
  const facts = `${t.moments} moments, ${t.idle} idle, ${acts} actions of ${kinds} kinds, making ${making}, people ${people}`;
  let mode: ThinkingMode;
  let why: string;
  if (people === 0 && (acts === 0 || (t.moments > 0 && t.idle / t.moments >= 0.6))) [mode, why] = ['quick', 'quiet'];
  else if (making === 0 && people === 0 && routine / acts >= 0.75) [mode, why] = ['quick', 'routine'];
  else if (kinds >= 6 && making >= 2 && people >= 1) [mode, why] = ['deep', 'full'];
  else if (kinds >= 4 || making > 0 || people > 0) [mode, why] = ['normal', 'varied'];
  else [mode, why] = ['quick', 'narrow'];
  return { mode: atMost(mode, ceiling), why: `${why}: ${facts}` };
}
