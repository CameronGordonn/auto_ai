// Each being's keeper-set settings (#186): which models it thinks with, its pace, and its wallet's daily cap.
// Murmel's are the server's settings as they have always been. A later being (#187) reads the same settings with its
// id in front (BEING_WREN_DAILY_CAP_USD, BEING_WREN_BRAIN_ALL, ...) and falls back to the shared ones: the same knobs a funder
// might one day set (#183).
import { MURMEL, isBeingId, type BeingId } from '../../shared/beings.js';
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

/** The settings with this being's own (`BEING_<ID>_<KEY>`, so a being named `admin` never reads `ADMIN_TOKEN`) over the shared ones. Murmel's are the shared ones, unchanged. */
export function envFor(env: Env, id: BeingId): Env {
  if (!isBeingId(id)) throw new Error(`not a being id: ${JSON.stringify(id)}`);
  if (id === MURMEL) return env;
  const prefix = `BEING_${id.toUpperCase().replace(/-/g, '_')}_`;
  const own = Object.entries(env).filter(([k]) => k.startsWith(prefix));
  return { ...env, ...Object.fromEntries(own.map(([k, v]) => [k.slice(prefix.length), v])) };
}

export function beingSettings(env: Env, id: BeingId = MURMEL): BeingSettings {
  const mine = envFor(env, id);
  // The island's cap is the keeper's, shared by every being: always read from the shared settings, never a being's own.
  const ledger = { ...configFromEnv(mine), islandDailyCapUsd: configFromEnv(env).islandDailyCapUsd };
  return { id, env: mine, brain: brainOptionsFromEnv(mine), ledger };
}
