// Each being's keeper-set settings (#186): which models it thinks with, its pace, and its wallet's daily cap.
// Murmel's are the server's settings as they have always been. A later being (#187) reads the same settings with its
// id in front (BEING_WREN_DAILY_CAP_USD, BEING_WREN_BRAIN_ALL, ...) and falls back to the shared ones: the same knobs a funder
// might one day set (#183).
import { MURMEL, NEIGHBOUR, beingPrefix, isBeingId, parseFeatures, type BeingId, type Feature } from '../../shared/beings.js';
import { brainOptionsFromEnv, type BrainOptions } from './brain/loop.js';
import { configFromEnv, type LedgerConfig } from './economy/ledger.js';
import { envFlag, flagIn } from './settings.js';

export { beingPrefix };

type Env = Record<string, string | undefined>;

export interface BeingSettings {
  id: BeingId;
  /** The settings as this being reads them; its model choice (BRAIN_ALL, BRAIN_QUICK, ...) is read from here. */
  env: Env;
  /** Its pace: how often it thinks, and how it reflects. */
  brain: BrainOptions;
  /** Its wallet: start, daily cap and hibernation. */
  ledger: LedgerConfig;
}

/** Haiku, at each thinking mode's effort (#184: the keeper chose Haiku for the neighbour; every later being too, #266). */
export const NEIGHBOUR_MODELS = {
  BRAIN_QUICK: 'anthropic:claude-haiku-5-5:low',
  BRAIN_NORMAL: 'anthropic:claude-haiku-5-5:medium',
  BRAIN_DEEP: 'anthropic:claude-haiku-5-5:high',
} as const;

/** The neighbour's wallet (#184), and every later being's (#266): $5 to start, and its own $0.50 a day under the island's. */
export const NEIGHBOUR_WALLET = { WALLET_START_USD: '5', DAILY_CAP_USD: '0.5' } as const;

/**
 * A being's code defaults (#187), between the shared settings and its own BEING_<ID>_ ones. Every being after Murmel
 * (#266: not only the neighbour) thinks with Haiku at Murmel's pace (no pace keys here) and has its own small wallet,
 * so a new being never quietly thinks with Murmel's models or spends from Murmel's budget. Its models are left to the
 * shared settings when they don't use Anthropic (BRAIN_ALL=mock or ollama, for tests and local runs) or there is no API
 * key (the router then uses the mock), so it can never call a paid model the server itself would not.
 */
export function beingDefaults(env: Env, id: BeingId): Env {
  if (id === MURMEL) return {};
  const all = env.BRAIN_ALL?.trim();
  const local = !!all && !all.startsWith('anthropic:');
  const keyed = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
  return { ...NEIGHBOUR_WALLET, ...(local || !keyed ? {} : NEIGHBOUR_MODELS) };
}

/** The settings with this being's own (`BEING_<ID>_<KEY>`, so a being named `admin` never reads `ADMIN_TOKEN`) over its code defaults and the shared ones. Murmel's are the shared ones, unchanged. */
export function envFor(env: Env, id: BeingId): Env {
  if (!isBeingId(id)) throw new Error(`not a being id: ${JSON.stringify(id)}`);
  if (id === MURMEL) return env;
  const prefix = beingPrefix(id);
  const own = Object.entries(env).filter(([k]) => k.startsWith(prefix));
  return { ...env, ...beingDefaults(env, id), ...Object.fromEntries(own.map(([k, v]) => [k.slice(prefix.length), v])) };
}

/**
 * The settings for a being's own outside accounts (#266): Murmel's are the plain ones (BLUESKY_HANDLE…); another being's
 * come only from its own BEING_<ID>_ keys (BEING_NEIGHBOUR_BLUESKY_HANDLE…), never from Murmel's, so no being can ever
 * post as another. Unlike envFor, nothing falls back to the shared settings.
 */
export function accountSettings(env: Env, id: BeingId): Env {
  if (!isBeingId(id)) throw new Error(`not a being id: ${JSON.stringify(id)}`);
  if (id === MURMEL) return env;
  const prefix = beingPrefix(id);
  return Object.fromEntries(Object.entries(env).flatMap(([k, v]) => (k.startsWith(prefix) ? [[k.slice(prefix.length), v]] : [])));
}

export function beingSettings(env: Env, id: BeingId = MURMEL): BeingSettings {
  const mine = envFor(env, id);
  // The island's cap is the keeper's, shared by every being: always read from the shared settings, never a being's own.
  const ledger = { ...configFromEnv(mine), islandDailyCapUsd: configFromEnv(env).islandDailyCapUsd };
  return { id, env: mine, brain: brainOptionsFromEnv(mine), ledger };
}

/** How the keeper's settings set up one being after Murmel (#266). */
export interface BeingPlan {
  id: BeingId;
  /** Off: it is never placed, or if already born rests asleep and doesn't think, until switched on again. */
  enabled: boolean;
  /** Off: only the keeper's browser and desk see it. */
  public: boolean;
  /** The place it is born at. */
  home: string;
  /** What it may do beyond living in the world. Only those built for every being so far take effect (READY_FOR_ALL). */
  features: ReadonlySet<Feature>;
}

/** Where the neighbour is born: the Quiet Shrine, on the far side of the bigger island from Murmel's Burrow. */
export const NEIGHBOUR_HOME = 'shrine';

/**
 * One being's plan from the settings (#266): `BEING_<ID>_ENABLED`, `_PUBLIC`, `_HOME` and `_FEATURES`. The neighbour
 * keeps its own older switches (ENABLE_NEIGHBOUR, NEIGHBOUR_PUBLIC) and its home at the shrine; its BEING_NEIGHBOUR_ ones
 * win when set. settingsProblems has already refused anything unreadable here.
 */
export function beingPlan(env: Env, id: BeingId): BeingPlan {
  const prefix = beingPrefix(id);
  const neighbour = id === NEIGHBOUR;
  return {
    id,
    enabled: flagIn(env, `${prefix}ENABLED`, neighbour ? envFlag(env, 'ENABLE_NEIGHBOUR') : true),
    public: flagIn(env, `${prefix}PUBLIC`, neighbour ? envFlag(env, 'NEIGHBOUR_PUBLIC') : true),
    home: env[`${prefix}HOME`]?.trim() || (neighbour ? NEIGHBOUR_HOME : ''),
    features: parseFeatures(env[`${prefix}FEATURES`]),
  };
}
