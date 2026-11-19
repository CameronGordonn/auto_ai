// How the being spent its moments since it last reflected: a plain count by kind of activity, shown when it
// reflects. It draws its own conclusions; this only lets it see its own pattern.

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
  self: 'your journal, memory, goal and settings',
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
  leave_note: 'people',
  post_update: 'people',
  reply_to_mention: 'people',
  propose_release: 'shop',
  propose_bundle: 'shop',
  propose_support: 'shop',
  set_price: 'shop',
  check_shop: 'shop',
  write_journal: 'self',
  remember: 'self',
  set_goal: 'self',
  set_thinking_mode: 'self',
  propose_ability: 'abilities',
  perform_ritual: 'abilities',
};

export const activityOf = (tool: string): Activity | null => BY_TOOL[tool] ?? null;

export interface Tally {
  moments: number;
  /** Moments in which it did nothing at all. */
  idle: number;
  acts: Partial<Record<Activity, number>>;
}

export const emptyTally = (): Tally => ({ moments: 0, idle: 0, acts: {} });

/** Count one moment of thought and the tools it used. */
export function countMoment(t: Tally, tools: string[]): void {
  t.moments++;
  if (!tools.length) t.idle++;
  for (const name of tools) {
    const a = activityOf(name);
    if (a) t.acts[a] = (t.acts[a] ?? 0) + 1;
  }
}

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
