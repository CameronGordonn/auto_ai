// The being's ONLY way to affect anything: validated world actions.
// Each tool lives in tools/<family>.ts, its schema next to its handler. This file is the registry, and the
// checks every action passes before its handler runs.
import { MURMEL, type BeingId, type Feature } from '../../../shared/beings.js';
import type { ToolCall, ToolDef } from '../llm/provider.js';
import { abilityTools } from './tools/abilities.js';
import { beingTools } from './tools/being.js';
import { buildingTools } from './tools/building.js';
import { landmarkTools } from './tools/landmarks.js';
import { makingTools } from './tools/making.js';
import { projectTools } from './tools/projects.js';
import { shopTools } from './tools/shop.js';
import { socialTools } from './tools/social.js';
import { fail, NO_LINKS, type ActionContext, type ActionResult, type Tool } from './tools/tool.js';
import { visitorTools } from './tools/visitors.js';
import type { World } from './world.js';
import { wordsAndMusicTools } from './tools/words-and-music.js';

export type { ActionContext, ActionResult, Tool } from './tools/tool.js';
export { FORM_CHANGE_COOLDOWN_MS, FORM_CHANGE_ENERGY_COST } from './tools/being.js';
export { MAX_CREATIONS_PER_DAY } from './tools/making.js';
export {
  BUILD_ENERGY_COST,
  FOUND_COOLDOWN_MS,
  FOUND_ENERGY_COST,
  MAX_BUILDS_PER_DAY,
  MAX_NEIGHBORS,
  MAX_PATHS_PER_DAY,
  RENAME_COOLDOWN_MS,
  REDESIGN_COOLDOWN_MS,
} from './tools/building.js';

/** Every tool, in the order the model sees them. */
const TOOLS: Tool[] = [
  ...beingTools,
  ...landmarkTools,
  ...makingTools,
  ...shopTools,
  ...socialTools,
  ...buildingTools,
  ...visitorTools,
  ...wordsAndMusicTools,
  ...abilityTools,
  ...projectTools,
];
const BY_NAME = new Map(TOOLS.map((t) => [t.def.name, t]));

export const WORLD_TOOLS: ToolDef[] = TOOLS.map((t) => t.def);

/**
 * The API allows at most 20 strict tools per request, and their combined grammar must stay small enough to
 * compile. Strict mode (schema-exact arguments) is kept for compact tools with structured inputs; simple ones
 * and big nested ones opt out with `strict: false` in their def. Every input is validated by its handler regardless.
 */
export const MAX_STRICT_TOOLS = 20;

/**
 * The tools every being other than Murmel has (#187): in the world only. Decided per tool:
 * - yes: its body (moving, looking, items, eating, speech, journal, memory, goal, sleep, thinking mode, form); the
 *   landmark of where it stands; making works in its own studio (art, photographs, code, writing, music, performing);
 *   building from the kit or its own designs, and planting; a note left where it stands.
 * - no, outward (rule 8): post_update, reply_to_mention, propose_release, propose_bundle, propose_support, set_price,
 *   check_shop, propose_ability, and perform_ritual (a ritual could reach any of them). Nothing it does reaches the gateway.
 * - the rest come with features (#266, FEATURE_TOOLS), once each is built for every being (READY_FOR_ALL).
 * Checked again when it acts, so a tool left off this list can never run for it, whatever the model asks.
 */
export const BASE_TOOLS: ReadonlySet<string> = new Set([
  'move_to',
  'look_around',
  'pick_up',
  'drop',
  'eat',
  'say',
  'give_to_being',
  'write_journal',
  'remember',
  'set_goal',
  'sleep_for',
  'set_thinking_mode',
  'change_form',
  'use_landmark',
  'create_artwork',
  'take_photograph',
  'create_code_project',
  'build',
  'build_custom',
  'plant',
  'leave_note',
  'write',
  'compose_music',
  'perform',
]);

/**
 * The rest of Murmel's tools, by the feature that brings them (#266). Every tool is in BASE_TOOLS or in exactly one
 * feature (tests/roster.test.ts holds the code to that), so a new tool must be placed before any being can have it.
 */
export const FEATURE_TOOLS: Readonly<Record<Feature, readonly string[]>> = {
  projects: ['start_project', 'advance_project', 'set_aside_project'],
  abilities: ['propose_ability', 'perform_ritual'],
  visitors: ['give_gift', 'recall_visitor'],
  reshape: ['found_place', 'redesign_landmark', 'lay_path', 'dismantle', 'name_place'],
  gallery: ['exhibit'],
  shop: ['propose_release', 'check_shop', 'set_price', 'propose_description', 'propose_bundle', 'propose_support'],
  social: ['post_update', 'reply_to_mention'],
};
const FEATURE_OF = new Map<string, Feature>(
  (Object.entries(FEATURE_TOOLS) as Array<[Feature, readonly string[]]>).flatMap(([f, tools]) => tools.map((t) => [t, f] as const)),
);

/**
 * The features built so far for beings other than Murmel (#266): a being's feature switches take effect only for
 * these. Each step of #266 added its feature here with what it needs (its own projects, ability book, shop, accounts);
 * a feature left off this list keeps its tools Murmel's whatever the settings say. Every feature is built now.
 */
export const READY_FOR_ALL: ReadonlySet<Feature> = new Set<Feature>([
  'projects',
  'abilities',
  'visitors',
  'reshape',
  'gallery',
  'shop',
  'social',
]);

const NO_FEATURES: ReadonlySet<Feature> = new Set();

/** Whether this being has this feature now: Murmel always; another when its settings give it and it is built for all. */
export const hasFeature = (world: Pick<World, 'featuresOf'>, being: BeingId, f: Feature): boolean =>
  being === MURMEL || (world.featuresOf(being).has(f) && READY_FOR_ALL.has(f));

/**
 * Whether this being may use this tool: Murmel every tool (social ones when it has accounts); another, BASE_TOOLS and
 * the tools of each feature it has that is built for every being.
 */
export function mayUse(being: BeingId, name: string, features: ReadonlySet<Feature> = NO_FEATURES): boolean {
  if (being === MURMEL || BASE_TOOLS.has(name)) return true;
  const f = FEATURE_OF.get(name);
  return !!f && features.has(f) && READY_FOR_ALL.has(f);
}

/** The tools a being is offered, in the order the model sees them. Social tools only with accounts to post from. */
export function toolsFor(being: BeingId, social: boolean, features: ReadonlySet<Feature> = NO_FEATURES): ToolDef[] {
  return WORLD_TOOLS.filter((t) => mayUse(being, t.name, features) && (social || !SOCIAL_TOOLS.has(t.name)));
}

/** Offered only when the being has social accounts. */
export const SOCIAL_TOOLS = new Set(TOOLS.filter((t) => t.social).map((t) => t.def.name));

/** The input fields of a publicText tool that visitors can see. */
const PUBLIC_TEXT_FIELDS = ['text', 'title', 'statement', 'name', 'description', 'note', 'goal'];

/**
 * Where its words are stored or shown beyond the moment, so visitors' names and words may not be repeated (rule 6):
 * every publicText field, except speech, which is live only; plus posts, replies, releases and ability requests.
 */
const PRIVATE_FIELDS: Record<string, readonly string[]> = {
  say: [],
  post_update: ['text'],
  reply_to_mention: ['text'],
  propose_release: ['title', 'description'],
  propose_bundle: ['title', 'description'],
  propose_support: ['title', 'description'],
  propose_ability: ['name', 'description', 'why'],
};
const privateFields = (name: string, tool: Tool | undefined) => PRIVATE_FIELDS[name] ?? (tool?.publicText ? PUBLIC_TEXT_FIELDS : []);

export function executeAction(ctx: ActionContext, call: ToolCall): ActionResult {
  return ctx.world.withTool(call.name, () => runAction(ctx, call), ctx.being ?? MURMEL);
}

function runAction(ctx: ActionContext, call: ToolCall): ActionResult {
  const { world, memory, now } = ctx;
  const being = ctx.being ?? MURMEL;
  const a = world.body(being);
  const input = call.input ?? {};
  // A tool this being doesn't have is unknown to it, before anything else is looked at (#187).
  if (!mayUse(being, call.name, world.featuresOf(being))) return fail(`unknown action ${call.name}`);
  const tool = BY_NAME.get(call.name);

  if (a.mode !== 'awake') return fail(`cannot act while ${a.mode}`);
  if (a.travel && !tool?.whileTraveling) return fail('you are still traveling');

  // Everything the being writes that visitors can see must be free of links and contact details.
  if (tool?.publicText) {
    for (const f of PUBLIC_TEXT_FIELDS) {
      const v = input[f];
      if (typeof v === 'string' && NO_LINKS.test(v)) return fail('no links, web addresses or contact details in the world');
    }
  }
  if (ctx.privacy) {
    for (const f of privateFields(call.name, tool)) {
      const v = input[f];
      const why = typeof v === 'string' ? ctx.privacy.check(v, now, being) : null;
      if (why) return fail(why);
    }
  }

  if (!tool) return fail(`unknown action ${call.name}`);
  return tool.run({ ctx, world, memory, now, being, agent: a, input, name: a.identity.name || 'It', execute: executeAction });
}
