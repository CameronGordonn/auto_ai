// The neighbour (#187): a second being on Murmel's island, in the world only. It is born once at a quiet place with
// the same birth call Murmel had, choosing its own name and body (rule 9), and has its own memory, wallet, studio and
// traces. It has no shop, no social accounts, no abilities and no gateway: its brain is handed sealed stand-ins for
// them, so any path that reached for one would fail loudly instead of acting, and its tools (NEIGHBOUR_TOOLS) never do.
import { NEIGHBOUR } from '../../shared/beings.js';
import type { AbilityBook } from './abilities/abilities.js';
import { beingSettings, type BeingSettings } from './beings.js';
import { Brain, type Decider } from './brain/loop.js';
import { Memory } from './brain/memory.js';
import { Traces } from './brain/traces.js';
import type { DB } from './db.js';
import { Ledger } from './economy/ledger.js';
import type { Gateway } from './gateway/queue.js';
import { Router } from './llm/router.js';
import { envFlag } from './settings.js';
import { Studio } from './studio/artifacts.js';
import type { World } from './world/world.js';

/** Its public projects: none, as it has no project tools yet (world.projects is Murmel's). */
export const emptyProjects = { publicList: () => [] };

/** Where it is born: the Quiet Shrine, on the far side of the bigger island from Murmel's Burrow. */
export const NEIGHBOUR_HOME = 'shrine';

export interface Neighbour {
  settings: BeingSettings;
  brain: Brain;
  memory: Memory;
  ledger: Ledger;
  studio: Studio;
  traces: Traces;
}

/** A stand-in for something only Murmel has: touching any of it throws, so it can never act for the neighbour. */
export function sealed<T extends object>(what: string): T {
  return new Proxy({} as T, {
    get(_t, key) {
      if (key === 'then' || typeof key === 'symbol') return undefined; // not a promise, and printable
      throw new Error(`${what} is Murmel's alone; the neighbour has none (#187)`);
    },
  });
}

/**
 * Sets the neighbour up as the keeper's settings say. ENABLE_NEIGHBOUR on: it is placed (once; the kv's list of beings
 * records it) and gets a brain, whose first moment is its birth. Off: it is never placed, and if it was already born
 * it rests asleep and dormant (its body doesn't tick and it doesn't think) until switched on again.
 * NEIGHBOUR_PUBLIC off hides it from the public site either way.
 */
export function setUpNeighbour(
  db: DB,
  world: World,
  env: NodeJS.ProcessEnv,
  opts: { decider?: Decider; now?: number } = {},
): Neighbour | null {
  const now = opts.now ?? Date.now();
  if (!envFlag(env, 'NEIGHBOUR_PUBLIC')) world.hidden.add(NEIGHBOUR);
  if (!envFlag(env, 'ENABLE_NEIGHBOUR')) {
    const a = world.beings.get(NEIGHBOUR);
    if (a) {
      world.dormant.add(NEIGHBOUR);
      if (a.mode === 'awake') {
        a.mode = 'sleeping';
        a.travel = null;
        world.agentChanged();
      }
    }
    return null;
  }
  world.addBeing(NEIGHBOUR, NEIGHBOUR_HOME);
  if (!world.beings.has(NEIGHBOUR)) return null; // no free place to start at; logged by the world
  const settings = beingSettings(env, NEIGHBOUR);
  const memory = new Memory(db, NEIGHBOUR);
  const ledger = new Ledger(db, settings.ledger, now, NEIGHBOUR);
  const studio = new Studio(db, NEIGHBOUR);
  const traces = new Traces(db, undefined, NEIGHBOUR);
  const brain = new Brain(
    db,
    world,
    memory,
    ledger,
    opts.decider ?? new Router(settings.env),
    studio,
    sealed<Gateway>('The release queue'),
    sealed<AbilityBook>('Asking for abilities'),
    settings.brain,
  );
  brain.traces = traces;
  return { settings, brain, memory, ledger, studio, traces };
}
