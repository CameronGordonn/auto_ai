// What a tool is: its schema (what the model sees) and its handler (what it does), kept together.
// The registry and the checks every action passes first are in ../actions.ts.
import type { BeingId } from '../../../../shared/beings.js';
import type { AgentState } from '../../../../shared/types.js';
import type { AbilityBook } from '../../abilities/abilities.js';
import type { Memory } from '../../brain/memory.js';
import type { Ledger } from '../../economy/ledger.js';
import type { Gateway } from '../../gateway/queue.js';
import type { SocialGateway } from '../../gateway/social/index.js';
import type { ToolCall, ToolDef } from '../../llm/provider.js';
import { hasLinkOrContact } from '../../safety/text.js';
import type { Studio } from '../../studio/artifacts.js';
import type { Metrics } from '../metrics.js';
import type { PrivateWords } from '../privacy.js';
import type { World } from '../world.js';

export interface ActionContext {
  world: World;
  /** The being acting (#218): its body is the one that moves, climbs and feels. Murmel when unset. */
  being?: BeingId;
  memory: Memory;
  studio: Studio;
  gateway: Gateway;
  abilities: AbilityBook;
  /** The being's own social accounts, when its keeper has set them up. */
  social?: SocialGateway;
  /** Daily counts of visits, opens and clicks (no names or text), when the server provides them. */
  metrics?: Metrics;
  /** The wallet, read only: its spending pace shows what would cover its thinking. */
  ledger?: Pick<Ledger, 'runway'>;
  now: number;
  /** Set while a ritual runs, so rituals cannot nest. */
  inRitual?: boolean;
  /** Visitors' names and words it may not repeat in public (rule 6), when the server provides them. */
  privacy?: PrivateWords;
}

export interface ActionResult {
  ok: boolean;
  result: string;
}

/** One call of one tool: the context plus the things nearly every handler needs. */
export interface Turn {
  ctx: ActionContext;
  world: World;
  memory: Memory;
  now: number;
  /** The acting being's id and body. */
  being: BeingId;
  agent: AgentState;
  input: Record<string, unknown>;
  /** The being's name, for narration ("It" before it has one). */
  name: string;
  /** Runs another action through the registry and its checks (a ritual's steps). */
  execute: (ctx: ActionContext, call: ToolCall) => ActionResult;
}

export interface Tool {
  def: ToolDef;
  run: (turn: Turn) => ActionResult;
  /** Writes text visitors can see: its text fields are checked for links and contact details before it runs. */
  publicText?: boolean;
  /** Can be used while traveling. */
  whileTraveling?: boolean;
  /** Offered only when the being has social accounts. */
  social?: boolean;
}

export const fail = (result: string): ActionResult => ({ ok: false, result });
export const okr = (result: string): ActionResult => ({ ok: true, result });
export const str = (description: string) => ({ type: 'string', description });

/** Public in-world text may not carry links, domains or contact details (also catches "example dot com", "hxxp", lookalikes). */
export const NO_LINKS = { test: (s: string) => hasLinkOrContact(s) };

/** A line for a new work's result when an earlier work has the same title. Information only: the work is made either way. */
export const repeatNote = (ctx: ActionContext, title: string, id: number): string => {
  const prev = ctx.studio.sameTitle(title, id);
  return prev ? ` note: you already have a work called "${prev.title}" (#${prev.id}).` : '';
};
