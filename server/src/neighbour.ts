// The beings after Murmel (#187, #266): the neighbour, and any the keeper lists in BEINGS. Each is born once at its
// home with the same birth call Murmel had, choosing its own name and body (rule 9), and has its own memory, wallet,
// studio, traces, projects, ability book, with the shop feature its own release queue, and with the social feature and
// accounts the keeper made for it, its own social gateway. A being without a shop has a sealed stand-in queue, so any
// path that reached for one would fail loudly instead of acting, and its tools (BASE_TOOLS, plus the features it has
// that are built for every being) never do.
import { GALLERY_WALLS, NEIGHBOUR, type BeingId } from '../../shared/beings.js';
import { AbilityBook } from './abilities/abilities.js';
import { beingPlan, beingSettings, type BeingPlan, type BeingSettings } from './beings.js';
import { Brain, type Decider } from './brain/loop.js';
import { Memory } from './brain/memory.js';
import { Traces } from './brain/traces.js';
import type { DB } from './db.js';
import { Ledger } from './economy/ledger.js';
import type { Gateway } from './gateway/queue.js';
import type { SocialGateway } from './gateway/social/index.js';
import { Router } from './llm/router.js';
import { Studio } from './studio/artifacts.js';
import { hasFeature } from './world/actions.js';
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
  /** Its own release queue (#266), with the shop feature: the same policy, limits and keeper's review as Murmel's. */
  gateway: Gateway | null;
  /** Its own social accounts (#266), with the social feature and once the keeper has made them: else none. */
  social: SocialGateway | null;
  /** Tells it something: an event of its own, and a memory. */
  tell: (text: string, importance: number) => void;
}

/** Makes a being's own release queue: the server's policy and publishers, its own studio and voice. */
export type GatewayMaker = (id: BeingId, studio: Studio, tell: (text: string, importance: number) => void) => Gateway;
/** Makes a being's own social gateway from its own account settings (#266): null when it has no accounts. */
export type SocialMaker = (
  id: BeingId,
  studio: Studio,
  tell: (text: string, importance: number) => void,
  gateway: Gateway | null,
) => SocialGateway | null;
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
  opts: { decider?: Decider; now?: number; gateway?: GatewayMaker; social?: SocialMaker } = {},
): OtherBeing | null {
  const { id } = plan;
  const now = opts.now ?? Date.now();
  if (!plan.public) world.hidden.add(id);
  // A public being gets the next free wall of The Gallery, while there is one (#266).
  if (plan.public && world.walls.size < GALLERY_WALLS) world.walls.set(id, world.walls.size);
  // A hidden being doesn't reshape the island everyone sees: the places, paths and names it would change are public.
  // Nor does it hang work without a wall of its own.
  // Nor sell or post: a listing or a post is public.
  const features = new Set(plan.features);
  if (!plan.public) for (const f of ['reshape', 'shop', 'social'] as const) features.delete(f);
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
  // What the keeper decides, and what its shop does, reaches it alone: an event of its own and a memory (#266).
  const tell = (text: string, importance: number) => {
    world.emit({ ...whose(id), type: 'system', actor: 'world', text });
    memory.add('event', text, importance);
  };
  const abilities = new AbilityBook(db, tell, undefined, id);
  const gateway = hasFeature(world, id, 'shop') && opts.gateway ? opts.gateway(id, studio, tell) : null;
  // No queue to sell through (a server that makes none, as in some tests): then no shop at all.
  if (!gateway) world.features.set(id, new Set([...world.featuresOf(id)].filter((f) => f !== 'shop')));
  const brain = new Brain(
    db,
    world,
    memory,
    ledger,
    opts.decider ?? new Router(settings.env),
    studio,
    gateway ?? sealed<Gateway>('The release queue'),
    abilities,
    settings.brain,
  );
  // Its own accounts, if the keeper made some (#266); without any, no social feature, so no social tools or rules.
  const made = hasFeature(world, id, 'social') && opts.social ? opts.social(id, studio, tell, gateway) : null;
  const social = made?.platforms.length ? made : null;
  if (!social) world.features.set(id, new Set([...world.featuresOf(id)].filter((f) => f !== 'social')));
  else brain.social = social;
  brain.traces = traces;
  return { id, settings, brain, memory, ledger, studio, traces, abilities, gateway, social, tell };
}

/** The neighbour (#187), as ENABLE_NEIGHBOUR, NEIGHBOUR_PUBLIC and its BEING_NEIGHBOUR_ settings say. */
export function setUpNeighbour(
  db: DB,
  world: World,
  env: NodeJS.ProcessEnv,
  opts: { decider?: Decider; now?: number; gateway?: GatewayMaker; social?: SocialMaker } = {},
): Neighbour | null {
  return setUpBeing(db, world, env, beingPlan(env, NEIGHBOUR), opts);
}
