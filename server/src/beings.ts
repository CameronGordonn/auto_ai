// Each being's keeper-set settings (#186): which models it thinks with, its pace, and its wallet's daily cap.
// Murmel's are the server's settings as they have always been. A later being (#187) reads the same settings with its
// id in front (BEING_WREN_DAILY_CAP_USD, BEING_WREN_BRAIN_ALL, ...) and falls back to the shared ones: the same knobs a funder
// might one day set (#183).
import { MURMEL, NEIGHBOUR, isBeingId, type BeingId } from '../../shared/beings.js';
import { brainOptionsFromEnv, type BrainOptions } from './brain/loop.js';
import { configFromEnv, type LedgerConfig } from './economy/ledger.js';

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

/** Haiku, at each thinking mode's effort (#184: the keeper chose Haiku for the neighbour). */
export const NEIGHBOUR_MODELS = {
  BRAIN_QUICK: 'anthropic:claude-haiku-5-5:low',
  BRAIN_NORMAL: 'anthropic:claude-haiku-5-5:medium',
  BRAIN_DEEP: 'anthropic:claude-haiku-5-5:high',
} as const;

/** The neighbour's wallet (#184): $5 to start, and its own cap of $0.50 a day under the island's. */
export const NEIGHBOUR_WALLET = { WALLET_START_USD: '5', DAILY_CAP_USD: '0.5' } as const;

/**
 * A being's code defaults (#187), between the shared settings and its own BEING_<ID>_ ones. The neighbour thinks with
 * Haiku at Murmel's pace (no pace keys here) and has its own small wallet. Its models are left to the shared settings
 * when they don't use Anthropic (BRAIN_ALL=mock or ollama, for tests and local runs) or there is no API key (the router
 * then uses the mock), so it can never call a paid model the server itself would not.
 */
export function beingDefaults(env: Env, id: BeingId): Env {
  if (id !== NEIGHBOUR) return {};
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

/** `BEING_<ID>_`: the prefix of a being's own settings. */
export const beingPrefix = (id: BeingId): string => `BEING_${id.toUpperCase().replace(/-/g, '_')}_`;

export function beingSettings(env: Env, id: BeingId = MURMEL): BeingSettings {
  const mine = envFor(env, id);
  // The island's cap is the keeper's, shared by every being: always read from the shared settings, never a being's own.
  const ledger = { ...configFromEnv(mine), islandDailyCapUsd: configFromEnv(env).islandDailyCapUsd };
  return { id, env: mine, brain: brainOptionsFromEnv(mine), ledger };
}
