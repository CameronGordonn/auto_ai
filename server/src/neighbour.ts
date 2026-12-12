// The beings after Murmel (#187, #266): the neighbour, and any the keeper lists in BEINGS. Each is born once at its
// home with the same birth call Murmel had, choosing its own name and body (rule 9), and has its own memory, wallet,
// studio, traces, projects and ability book. What only Murmel has so far (the shop, social accounts, the gateway) is handed to its
// brain as a sealed stand-in, so any path that reached for one would fail loudly instead of acting, and its tools
// (BASE_TOOLS, plus the features it has that are built for every being) never do.
import { GALLERY_WALLS, NEIGHBOUR, type BeingId } from '../../shared/beings.js';
import { AbilityBook } from './abilities/abilities.js';
import { beingPlan, beingSettings, type BeingPlan, type BeingSettings } from './beings.js';
import { Brain, type Decider } from './brain/loop.js';
import { Memory } from './brain/memory.js';
import { Traces } from './brain/traces.js';
import type { DB } from './db.js';
import { Ledger } from './economy/ledger.js';
import type { Gateway } from './gateway/queue.js';
import { Router } from './llm/router.js';
import { Studio } from './studio/artifacts.js';
import { whose, type World } from './world/world.js';

export { NEIGHBOUR_HOME } from './beings.js';

/** A being after Murmel, set up and thinking. */
export interface OtherBeing {
  id: BeingId;
  settings: BeingSettings;
  brain: Brain;
  memory: Memory;
  ledger: Ledger;
  studio: Studio;
  traces: Traces;
  /** The abilities it asked for and the rituals it composed (#266): its own, decided on the keeper's desk. */
  abilities: AbilityBook;
}
/** The neighbour (#187), the first of them. */
export type Neighbour = OtherBeing;

/** A stand-in for something only Murmel has: touching any of it throws, so it can never act for the neighbour. */
export function sealed<T extends object>(what: string): T {
  return new Proxy({} as T, {
    get(_t, key) {
      if (key === 'then' || typeof key === 'symbol') return undefined; // not a promise, and printable
      throw new Error(`${what} is Murmel's alone; this being has none (#187)`);
    },
  });
}

/**
 * Sets one being up as its plan says (#266). Enabled: it is placed (once; the kv's list of beings records it) and gets
 * a brain, whose first moment is its birth. Off: it is never placed, and if it was already born it rests asleep and
 * dormant (its body doesn't tick and it doesn't think) until switched on again. Not public: hidden from the public
 * site either way. Its features are recorded on the world, where the tool gate reads them.
 */
export function setUpBeing(
  db: DB,
  world: World,
  env: NodeJS.ProcessEnv,
  plan: BeingPlan,
  opts: { decider?: Decider; now?: number } = {},
): OtherBeing | null {
  const { id } = plan;
  const now = opts.now ?? Date.now();
  if (!plan.public) world.hidden.add(id);
  // A public being gets the next free wall of The Gallery, while there is one (#266).
  if (plan.public && world.walls.size < GALLERY_WALLS) world.walls.set(id, world.walls.size);
  // A hidden being doesn't reshape the island everyone sees: the places, paths and names it would change are public.
  // Nor does it hang work without a wall of its own.
  const features = new Set(plan.features);
  if (!plan.public) features.delete('reshape');
  if (!world.walls.has(id)) features.delete('gallery');
  world.features.set(id, features);
  if (!plan.enabled) {
    const a = world.beings.get(id);
    if (a) {
      world.dormant.add(id);
      if (a.mode === 'awake') {
        a.mode = 'sleeping';
        a.travel = null;
        world.agentChanged();
      }
    }
    return null;
  }
  world.addBeing(id, plan.home);
  if (!world.beings.has(id)) return null; // no free place to start at; logged by the world
  const settings = beingSettings(env, id);
  const memory = new Memory(db, id);
  const ledger = new Ledger(db, settings.ledger, now, id);
  const studio = new Studio(db, id);
  const traces = new Traces(db, undefined, id);
  // What the keeper decides about its abilities reaches it alone: an event of its own and a memory (#266).
  const abilities = new AbilityBook(
    db,
    (text, importance) => {
      world.emit({ ...whose(id), type: 'system', actor: 'world', text });
      memory.add('event', text, importance);
    },
    undefined,
    id,
  );
  const brain = new Brain(
    db,
    world,
    memory,
    ledger,
    opts.decider ?? new Router(settings.env),
    studio,
    sealed<Gateway>('The release queue'),
    abilities,
    settings.brain,
  );
  brain.traces = traces;
  return { id, settings, brain, memory, ledger, studio, traces, abilities };
}

/** The neighbour (#187), as ENABLE_NEIGHBOUR, NEIGHBOUR_PUBLIC and its BEING_NEIGHBOUR_ settings say. */
export function setUpNeighbour(
  db: DB,
  world: World,
  env: NodeJS.ProcessEnv,
  opts: { decider?: Decider; now?: number } = {},
): Neighbour | null {
  return setUpBeing(db, world, env, beingPlan(env, NEIGHBOUR), opts);
}
