import { MURMEL, NEIGHBOUR, beingPrefix, isBeingId, otherBeingIds, parseFeatures } from '../../shared/beings.js';
import { trialProblem } from './brain/recall-trial.js';
import { readWordList } from './safety/text.js';

// Numeric settings from the environment, checked before the server starts.
// `Number('3usd')` is NaN, and every comparison with NaN is false: a typo in DAILY_CAP_USD would make
// `spentToday >= cap` never true, silently removing the daily cap. So every number is read through here,
// and the server refuses to start on a value outside its range.

export interface NumberRule {
  min: number;
  max?: number;
  integer?: boolean;
}

/** Every numeric setting the server reads, with the range it must be in. A blank value counts as not set. */
export const NUMBER_SETTINGS: Record<string, NumberRule> = {
  // the wallet (economy/ledger.ts)
  WALLET_START_USD: { min: 0 },
  DAILY_CAP_USD: { min: 0 },
  ISLAND_DAILY_CAP_USD: { min: 0 }, // all beings together; unset, the same as DAILY_CAP_USD
  HIBERNATE_BELOW_USD: { min: 0 },
  LOCAL_USD_PER_MTOK: { min: 0 },
  ALERT_LOW_WALLET_USD: { min: 0 },
  // the gateway (gateway/policy.ts)
  MIN_PRICE_USD: { min: 0 },
  MAX_PRICE_USD: { min: 0 },
  ADOPT_PRICE_USD: { min: 0 },
  ADOPT_SLOTS: { min: 0, integer: true },
  MAX_PROPOSALS_PER_DAY: { min: 0, integer: true },
  // the brain's pace (brain/loop.ts); 0 would mean a moment on every 250 ms tick
  THINK_INTERVAL_S: { min: 1 },
  IDLE_MAX_INTERVAL_S: { min: 1 },
  VISITOR_WAKE_MIN_GAP_MIN: { min: 0 }, // a visitor's chat may wake it at most this often
  // two beings meeting (world/meeting.ts, #188)
  BEINGS_WAKE_MIN_GAP_MIN: { min: 0 }, // another being's words may wake it at most this often
  BEINGS_EXCHANGES_PER_HOUR: { min: 0, integer: true }, // lines a pair of beings may hear from each other an hour
  REFLECT_MIN_ACTIONS: { min: 1, integer: true },
  // recall's recency experiment (brain/memory.ts, RECALL_MODE=penalty only)
  RECALL_PENALTY: { min: 0, max: 4 },
  RECALL_PENALTY_WINDOW: { min: 1, max: 100, integer: true },
  // the model client (llm/)
  ANTHROPIC_MAX_RETRIES: { min: 0, max: 10, integer: true },
  ANTHROPIC_TIMEOUT_S: { min: 1 },
  ANTHROPIC_MAX_TOKENS: { min: 1, integer: true },
  // polling and limits (index.ts, net/); a NaN interval makes setInterval fire about every millisecond
  SALES_POLL_MINUTES: { min: 1 },
  SOCIAL_POLL_MINUTES: { min: 1 },
  API_RATE_PER_MIN: { min: 1, integer: true },
  MAX_WS_CLIENTS: { min: 1, integer: true },
  PORT: { min: 1, max: 65535, integer: true },
  HOSTING_USD_MONTH: { min: 0 },
};

export class SettingsError extends Error {}

/**
 * How recall counts recency (#353's follow-up): `today` (the default) as it always has, refreshed by each recall;
 * `frozen` never refreshes it (the control); `penalty` as today, but a memory recalled in the last
 * RECALL_PENALTY_WINDOW recalls is held back by RECALL_PENALTY.
 *
 * RECALL_TRIAL=<YYYY-MM-DD start>:<days>:<seed> (#367) runs a trial in which each day's mode is `penalty` or `today` by a
 * seeded, balanced calendar (brain/recall-trial.ts). Inside its window it wins over RECALL_MODE; outside, RECALL_MODE applies.
 */
export const RECALL_MODES = ['today', 'frozen', 'penalty'] as const;
export type RecallMode = (typeof RECALL_MODES)[number];

type Env = Record<string, string | undefined>;

function problem(key: string, raw: string, rule: NumberRule): string | null {
  const v = Number(raw);
  const range = rule.max === undefined ? `at least ${rule.min}` : `between ${rule.min} and ${rule.max}`;
  if (!Number.isFinite(v) || v < rule.min || (rule.max !== undefined && v > rule.max) || (rule.integer && !Number.isInteger(v))) {
    return `${key}=${JSON.stringify(raw)} must be ${rule.integer ? 'a whole number ' : 'a number '}${range}`;
  }
  return null;
}

/** The numeric setting `key`, or `fallback` when it is not set. Throws a SettingsError when it is set but invalid. */
export function envNumber(env: Env, key: keyof typeof NUMBER_SETTINGS & string, fallback: number): number {
  const raw = env[key]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const p = problem(key, raw, NUMBER_SETTINGS[key]);
  if (p) throw new SettingsError(p);
  return Number(raw);
}

/** On/off settings and their defaults. A typo must not quietly flip one, so anything but these words is refused. */
export const FLAG_SETTINGS = {
  /** The second being (#187): born once at the Quiet Shrine; off, it is not born, or rests asleep and doesn't think. */
  ENABLE_NEIGHBOUR: true,
  /** Whether visitors see the neighbour (#184: public from birth); off, only the keeper's browser and desk do. */
  NEIGHBOUR_PUBLIC: true,
} as const;
const FLAG_ON = /^(true|1|yes|on)$/i;
const FLAG_OFF = /^(false|0|no|off)$/i;

/** The on/off setting `key`, or its default when unset. Throws a SettingsError for anything but true/false, 1/0, yes/no, on/off. */
export function envFlag(env: Env, key: keyof typeof FLAG_SETTINGS): boolean {
  return flagIn(env, key, FLAG_SETTINGS[key]);
}

/** Any on/off setting by name (a being's own, `BEING_WREN_PUBLIC`, #266), or `fallback` when unset; refused as envFlag is. */
export function flagIn(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim();
  if (raw === undefined || raw === '') return fallback;
  if (FLAG_ON.test(raw)) return true;
  if (FLAG_OFF.test(raw)) return false;
  throw new SettingsError(`${key}=${JSON.stringify(raw)} must be true or false`);
}

/**
 * What is wrong with the list of beings and each one's own settings (#266): ids that aren't ids, Murmel or a being
 * listed twice, an on/off switch or a feature list that can't be read, or a new being with no home to be born at.
 */
function beingProblems(env: Env): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of otherBeingIds(env)) {
    if (!isBeingId(id)) {
      out.push(`BEINGS: ${JSON.stringify(id)} is not a being id (lowercase letters, digits and dashes)`);
      continue;
    }
    if (id === MURMEL) out.push('BEINGS: murmel is always there; list only the beings after it');
    else if (seen.has(id)) out.push(`BEINGS: ${id} is listed twice`);
    seen.add(id);
    const prefix = beingPrefix(id);
    for (const [key, rule] of Object.entries(NUMBER_SETTINGS)) {
      const raw = env[prefix + key]?.trim();
      if (raw === undefined || raw === '') continue;
      const p = problem(prefix + key, raw, rule);
      if (p) out.push(p);
    }
    for (const key of ['ENABLED', 'PUBLIC'])
      try {
        flagIn(env, prefix + key, true);
      } catch (e) {
        out.push((e as Error).message);
      }
    try {
      parseFeatures(env[prefix + 'FEATURES']);
    } catch (e) {
      out.push(`${prefix}FEATURES: ${(e as Error).message}`);
    }
    if (id !== NEIGHBOUR && id !== MURMEL && !env[prefix + 'HOME']?.trim())
      out.push(`${prefix}HOME must name the place ${id} is born at (a place id, such as tidepool)`);
  }
  return out;
}

/** Everything wrong with the numeric and on/off settings, so the server can name them all at once and refuse to start. */
export function settingsProblems(env: Env): string[] {
  const out: string[] = [];
  for (const [key, rule] of Object.entries(NUMBER_SETTINGS)) {
    const raw = env[key]?.trim();
    if (raw === undefined || raw === '') continue;
    const p = problem(key, raw, rule);
    if (p) out.push(p);
  }
  out.push(...beingProblems(env));
  for (const key of Object.keys(FLAG_SETTINGS) as Array<keyof typeof FLAG_SETTINGS>) {
    try {
      envFlag(env, key);
    } catch (e) {
      out.push((e as Error).message);
    }
  }
  const mode = env.RECALL_MODE?.trim();
  if (mode && !(RECALL_MODES as readonly string[]).includes(mode))
    out.push(`RECALL_MODE=${JSON.stringify(mode)} must be one of ${RECALL_MODES.join(', ')}`);
  const trial = trialProblem(env.RECALL_TRIAL);
  if (trial) out.push(trial);
  // A word list named but unreadable would otherwise stop the server mid-start with a bare file error (#386).
  for (const key of ['BLOCKLIST_FILE', 'CHAT_BLOCKLIST_FILE']) {
    try {
      readWordList(env[key]);
    } catch (e) {
      out.push(`${key}=${JSON.stringify(env[key])} can't be read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
    }
  }
  if (!out.length) {
    const lo = envNumber(env, 'MIN_PRICE_USD', 1);
    const hi = envNumber(env, 'MAX_PRICE_USD', 50);
    if (lo > hi) out.push(`MIN_PRICE_USD ($${lo}) must not be above MAX_PRICE_USD ($${hi})`);
  }
  return out;
}
