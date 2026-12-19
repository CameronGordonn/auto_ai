// The cognitive loop: perceive → recall → decide → act, with birth and reflection.
import { validateBodySpec, BODY_SPEC_JSON_SCHEMA } from '../../../shared/form.js';
import type { AgentState, ThinkingMode, WorldEvent } from '../../../shared/types.js';
import { type BeingId, type Feature } from '../../../shared/beings.js';
import { eventBeing, keyOf, kvGet, kvSet, recentEvents, type DB } from '../db.js';
import { Ledger } from '../economy/ledger.js';
import type { Gateway } from '../gateway/queue.js';
import { PLATFORM_LABEL, type SocialGateway } from '../gateway/social/index.js';
import { goalChangesKey, movesKey, placeMomentsKey, recallModeKey, type Metrics, type RecallOverlap } from '../world/metrics.js';
import type { PrivateWords } from '../world/privacy.js';
import { projectsLine } from '../world/projects.js';
import type { Decision, DecideRequest, ToolDef } from '../llm/provider.js';
import type { Studio } from '../studio/artifacts.js';
import type { AbilityBook } from '../abilities/abilities.js';
import { executeAction, hasFeature, toolsFor } from '../world/actions.js';
import { countDone, countMoment, emptyTally, napReflects, reflectModeFor, tallyText, type Tally } from './tally.js';
import { whose, type World } from '../world/world.js';
import type { Memory } from './memory.js';
import { applyTidy, TIDY_MIN_MEMORIES, TIDY_SHOWN, TIDY_TOOL, tidyPerception } from './consolidate.js';
import { birthSystemPrompt, giftWords, MODE_COST_HINT, perception, relTime, shopSummary, systemPrompt } from './prompt.js';
import { traceCall, type TraceCall, type TraceKind, type Traces } from './traces.js';
import { envNumber } from '../settings.js';
import { NO_LINKS } from '../world/tools/tool.js';

export interface Decider {
  decide(req: DecideRequest): Promise<Decision>;
}

export interface BrainOptions {
  thinkIntervalMs: number; // minimum gap between moments while awake
  maxActionsPerMoment: number;
  reflectImportanceThreshold: number;
  recallK: number;
  /** When nothing is happening, the gap between moments doubles up to this. Keep it under 5 min so the prompt cache stays warm. */
  idleMaxIntervalMs: number;
  /** The most capable mode a reflection may use (deep reflections were ~80% of spend in the dry run). */
  reflectMode: ThinkingMode;
  /** Choose each reflection's mode from the tally, up to reflectMode; the weekly look-back always uses reflectMode. */
  reflectAdaptive: boolean;
  /** Completed actions since the last reflection before a nap reflects (a long sleep needs only one). */
  reflectMinActions: number;
}

/** Read when a Brain is made (not at import), so the server's settings check runs first. */
export function brainOptionsFromEnv(env: Record<string, string | undefined> = process.env): BrainOptions {
  return {
    thinkIntervalMs: envNumber(env, 'THINK_INTERVAL_S', 60) * 1000,
    maxActionsPerMoment: 5,
    reflectImportanceThreshold: 40,
    recallK: 8,
    idleMaxIntervalMs: envNumber(env, 'IDLE_MAX_INTERVAL_S', 270) * 1000,
    reflectMode: (['quick', 'normal', 'deep'] as const).find((m) => m === env.REFLECT_MODE) ?? 'normal',
    reflectAdaptive: env.REFLECT_ADAPTIVE !== 'false',
    reflectMinActions: envNumber(env, 'REFLECT_MIN_ACTIONS', 12),
  };
}

/** Events that mean "something in the world needs attention" (not the being's own doings). */
const WAKING_EVENTS = new Set(['chat', 'offering', 'system', 'grew', 'gift', 'social', 'heard', 'received']);

export const BIRTH_TOOL: ToolDef = {
  name: 'be_born',
  description: 'Come into existence as the being you have chosen to be.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'self_description', 'form'],
    properties: {
      name: { type: 'string', description: 'your name' },
      self_description: { type: 'string', description: 'one or two sentences, in your own words' },
      form: BODY_SPEC_JSON_SCHEMA,
    },
  },
};

export const REFLECT_TOOL: ToolDef = {
  name: 'reflect',
  description: 'Record what you have come to understand from recent experience.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['insights', 'likes', 'dislikes'],
    properties: {
      insights: { type: 'array', items: { type: 'string' }, description: '1 to 5 insights about yourself, others or your world' },
      likes: { type: 'array', items: { type: 'string' }, description: 'things you have found you like (may be empty)' },
      dislikes: { type: 'array', items: { type: 'string' }, description: 'things you have found you dislike (may be empty)' },
      retire: {
        type: 'array',
        items: { type: 'integer' },
        description: 'numbers of your current beliefs that are no longer true or no longer useful to you (may be empty)',
      },
      merge: {
        type: 'array',
        description: 'groups of your current beliefs that say the same thing, each joined into one (may be empty)',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['numbers', 'text'],
          properties: {
            numbers: { type: 'array', items: { type: 'integer' }, description: 'the numbers of two or more of your current beliefs' },
            text: { type: 'string', description: 'the one belief they become, in your own words' },
          },
        },
      },
    },
  },
};
/** At most this many belief merges in one reflection, and this long a merged belief. */
/** What kind of failure a model call met (#390), for the keeper. Only the kind is kept, never the message, which can echo a request. */
export type CallFailure = 'auth' | 'billing' | 'busy' | 'other';
export function callFailure(err: unknown): CallFailure {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'billing';
  if (status === 429 || status === 503 || status === 529) return 'busy';
  // The provider answers an empty credit balance with a 400 whose error type is all that tells it apart.
  const type = (err as { error?: { error?: { type?: unknown } } } | null)?.error?.error?.type;
  if (status === 400 && type === 'invalid_request_error' && /credit/i.test(String((err as Error).message ?? ''))) return 'billing';
  return 'other';
}
/** What each kind means for the keeper, in the alert. */
export const CALL_FAILURE_WORDS: Record<CallFailure, string> = {
  auth: "The API key was refused: make a new one and put it in the server's .env.",
  billing: 'The model provider says the account has no credit left.',
  busy: 'The model provider is overloaded or rate-limiting the calls.',
  other: 'The model calls are failing; the server log says why.',
};
/** How long every call may fail before /healthz says so and the keeper is alerted (#390): about three retries. */
export const CALLS_FAILING_MS = 15 * 60_000;
/**
 * Whether a being can't think because its model calls keep failing (#390): its failures span CALLS_FAILING_MS. One
 * passing failure before a quiet spell (sleep, the cap) doesn't count. /healthz and the visitors' chat both ask this.
 */
export function callsFailing(b: { failingSince?: number | null; lastFailedAt?: number | null }): boolean {
  const since = b.failingSince ?? null;
  return since !== null && (b.lastFailedAt ?? since) - since >= CALLS_FAILING_MS;
}

export const MAX_BELIEF_MERGES = 4;
export const MAX_BELIEF_TEXT = 300;

interface BrainState {
  lastEventId: number;
  lastReflectionAt: number;
  beliefs: string[]; // distilled insights + tastes, newest last
  /** How it spent its moments since it last reflected. */
  tally?: Tally;
}

const VISIBLE_EVENT_TYPES = new Set<WorldEvent['type']>(['chat', 'offering', 'arrived', 'woke', 'system', 'social', 'heard', 'received']);
const MAX_BELIEFS = 12;

export class Brain {
  /** The being's own social accounts, if its keeper set them up. */
  social?: SocialGateway;
  /** Daily counts of visits, opens and clicks, so it can see whether anyone noticed its work (set by the server). */
  metrics?: Metrics;
  /** How much each moment's recall repeats the last (#353): memory ids only, counted per day (set by the server). */
  recallOverlap?: RecallOverlap;
  /** The week in numbers, for its Sunday-evening look-back (set by the server). */
  weekInNumbers?: () => string;
  /** Visitors' names and words it may not repeat in public (set by the server). */
  privacy?: PrivateWords;
  /** The keeper's trace of each moment and reflection (set by the server; never public). */
  traces?: Traces;
  /**
   * When the loop last got to look at the being (for /healthz): every step that isn't waiting on a model call,
   * whether it then thinks, rests, sleeps or hibernates. Starts at creation, so a new server isn't reported stalled.
   */
  lastTickAt = Date.now();
  /**
   * Whether its model calls work (#390): when one last succeeded (0: none since start), since when every call has
   * failed (null while they work), and the kind of the last failure. A failing brain still ticks, so lastTickAt can't tell.
   */
  lastCallOkAt = 0;
  failingSince: number | null = null;
  /** The last failed call of the run: a run counts only once its failures span CALLS_FAILING_MS, so one passing 529 before a night's sleep doesn't. */
  lastFailedAt: number | null = null;
  lastFailure: CallFailure | null = null;
  /** Told once per run of failures, when it has lasted CALLS_FAILING_MS (set by the server: the keeper's alert). */
  onCallsFailing?: (kind: CallFailure, forMs: number) => void;
  private failingTold = false;
  private busy = false;
  private nextThinkAt = 0;
  private lastThoughtAt = 0;
  /** Consecutive moments in which nothing came from outside. */
  private quietStreak = 0;
  /** Set when a visitor or the world does something, so an idle being notices promptly. */
  private nudged = false;
  private lastResults: string[] = [];
  private state: BrainState;
  /** Whose mind this is (#186): one brain per being, with that being's memory and wallet. */
  readonly being: BeingId;
  /** Its own body on the island (#218). */
  private get body(): AgentState {
    return this.world.body(this.being);
  }
  private opts: BrainOptions;

  constructor(
    private db: DB,
    private world: World,
    private memory: Memory,
    private ledger: Ledger,
    private decider: Decider,
    private studio: Studio,
    private gateway: Gateway,
    private abilities: AbilityBook,
    opts: Partial<BrainOptions> = {},
  ) {
    this.opts = { ...brainOptionsFromEnv(), ...opts };
    world.on((m) => {
      // Only its own events nudge it (#187): another being's doings never change when it thinks.
      if (m.kind === 'event' && m.event.actor !== 'agent' && WAKING_EVENTS.has(m.event.type) && eventBeing(m.event) === this.being)
        this.nudged = true;
    });
    if (ledger.being !== memory.being)
      throw new Error(`a brain's wallet and memory must be one being's (${ledger.being}, ${memory.being})`);
    this.being = memory.being;
    this.state = kvGet<BrainState>(db, keyOf(this.being, 'brain')) ?? { lastEventId: 0, lastReflectionAt: Date.now(), beliefs: [] };
  }

  /** Whether this being has this feature now (#266): Murmel always; another once its settings give it and it is built. */
  private has(f: Feature): boolean {
    return hasFeature(this.world, this.being, f);
  }

  /** Emits an event as this being's (#187), so only this being's brain perceives it. */
  private emit(e: Parameters<World['emit']>[0]): void {
    this.world.emit({ ...e, ...whose(this.being) });
  }

  get beliefs(): readonly string[] {
    return this.state.beliefs;
  }

  private saveState(): void {
    kvSet(this.db, keyOf(this.being, 'brain'), this.state);
  }

  /** Called frequently by the server; does at most one LLM call at a time. */
  async step(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.lastTickAt = now;
    const a = this.body;

    if (a.mode === 'hibernating') {
      if (this.ledger.canThink(now).ok) {
        a.mode = 'awake';
        this.world.agentChanged();
        this.emit({ type: 'woke', actor: 'agent', text: `${a.identity.name} stirs. Someone has kept it alive.` });
      }
      return;
    }
    if (a.mode === 'sleeping') {
      // Asleep, it can still tidy its memory once the night turns (one call, charged like any other).
      this.busy = true;
      try {
        await this.maybeConsolidate(now);
      } catch (err) {
        console.error('[brain] error while tidying memory:', err);
      } finally {
        this.busy = false;
      }
      return;
    }
    // Something happened while it was idling: think as soon as the normal interval allows.
    if (this.nudged && a.mode === 'awake') this.nextThinkAt = Math.min(this.nextThinkAt, this.lastThoughtAt + this.opts.thinkIntervalMs);
    if (a.mode === 'awake' && a.travel) return;
    if ((a.mode === 'awake' || a.mode === 'unborn') && now < this.nextThinkAt) return;

    const gate = this.ledger.canThink(now);
    if (!gate.ok) {
      if (gate.reason === 'hibernate') {
        a.mode = 'hibernating';
        this.emit({
          type: 'system',
          actor: 'world',
          text: `${a.identity.name || 'The being'}'s wallet is empty. It goes into hibernation until someone supports it.`,
        });
      } else if (a.mode === 'awake') {
        a.mode = 'sleeping';
        a.sleepUntil = now + Ledger.msUntilTomorrow(now) + 60_000;
        this.emit({
          type: 'system',
          actor: 'world',
          text: `${a.identity.name} has used up today's thinking allowance and sleeps until tomorrow.`,
        });
      }
      this.world.agentChanged();
      return;
    }

    this.busy = true;
    try {
      if (a.mode === 'unborn') await this.birth(now);
      else await this.think(now);
    } catch (err) {
      console.error('[brain] error:', err);
      // Back off on provider errors; an unborn being backs off further each time (5 min, doubling, at most 6 h).
      this.nextThinkAt = a.mode === 'unborn' ? now + this.birthBackoff() : now + 5 * 60_000;
    } finally {
      this.busy = false;
    }
  }

  private async call(req: DecideRequest, now: number): Promise<Decision & { costUsd: number }> {
    let d: Decision;
    try {
      d = await this.decider.decide(req);
    } catch (err) {
      this.callFailed(err, now);
      throw err;
    }
    this.lastCallOkAt = now;
    this.failingSince = null;
    this.lastFailedAt = null;
    this.lastFailure = null;
    this.failingTold = false;
    const cost = this.ledger.charge(d.usage, now, req.mode);
    if (process.env.LOG_COSTS) {
      console.log(
        `[brain] ${req.mode} ${d.usage.model} in=${d.usage.inputTokens} cr=${d.usage.cacheReadTokens} cw=${d.usage.cacheWriteTokens} out=${d.usage.outputTokens} stop=${d.stopReason ?? '?'} $${cost.toFixed(5)}`,
      );
    }
    return { ...d, costUsd: cost };
  }

  /** Notes a failed call (#390); once every call has failed for CALLS_FAILING_MS, tells the server, once per run. */
  private callFailed(err: unknown, now: number): void {
    this.failingSince ??= now;
    this.lastFailedAt = now;
    this.lastFailure = callFailure(err);
    if (this.failingTold || now - this.failingSince < CALLS_FAILING_MS) return;
    this.failingTold = true;
    try {
      this.onCallsFailing?.(this.lastFailure, now - this.failingSince);
    } catch (e) {
      console.error('[brain] could not tell the keeper calls are failing', e);
    }
  }

  /** Writes the keeper's trace of one model call. Tracing must never stop the being from thinking. */
  private trace(kind: TraceKind, mode: string, d: Decision & { costUsd: number }, calls: TraceCall[], now: number): void {
    if (!this.traces) return;
    try {
      this.traces.record({
        at: now,
        kind,
        mode,
        model: d.usage.model,
        inputTokens: d.usage.inputTokens,
        outputTokens: d.usage.outputTokens,
        cacheReadTokens: d.usage.cacheReadTokens,
        cacheWriteTokens: d.usage.cacheWriteTokens,
        costUsd: d.costUsd,
        thought: d.thought ?? '',
        calls,
      });
    } catch (e) {
      console.error('[brain] could not write a trace', e);
    }
  }

  private async birth(now: number): Promise<void> {
    let feedback = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0 && !this.ledger.canThink(now).ok) break; // the allowance or wallet ran out between attempts
      const d = await this.call(
        {
          system: birthSystemPrompt(this.world, this.being),
          perception: 'You are becoming aware.' + feedback,
          tools: [BIRTH_TOOL],
          mode: 'deep',
        },
        now,
      );
      const call = d.calls.find((c) => c.name === 'be_born');
      if (!call) {
        feedback = '\n\n(You must call be_born to come into existence.)';
        continue;
      }
      const v = validateBodySpec(call.input.form);
      const name = String(call.input.name ?? '')
        .trim()
        .slice(0, 40);
      if (!v.ok || !name) {
        feedback = `\n\n(That body could not form: ${v.ok ? 'a name is required' : v.errors.join('; ')}. Try again.)`;
        continue;
      }
      const a = this.body;
      a.identity = {
        name,
        selfDescription: String(call.input.self_description ?? '').slice(0, 500),
        form: v.spec,
        bornAt: now,
        formHistory: [],
      };
      a.mode = 'awake';
      this.world.agentChanged();
      this.emit({
        type: 'born',
        actor: 'agent',
        text: `${name} comes into being. "${a.identity.selfDescription}"`,
        data: { form: v.spec },
      });
      if (d.thought) this.emit({ type: 'thought', actor: 'agent', text: d.thought });
      this.memory.add('event', `I came into being and chose to be: ${a.identity.selfDescription}`, 10, now);
      this.state.lastEventId = recentEvents(this.db, 1).at(-1)?.id ?? 0;
      this.saveState();
      this.birthFailures = 0;
      this.nextThinkAt = now + 5_000;
      return;
    }
    console.error('[brain] birth failed; will retry later');
    this.nextThinkAt = now + this.birthBackoff();
  }

  private birthFailures = 0;
  /** How long to wait after a failed birth: 5 minutes, doubling with each failure in a row, at most 6 hours. */
  private birthBackoff(): number {
    const ms = Math.min(5 * 60_000 * 2 ** this.birthFailures, 6 * 3_600_000);
    this.birthFailures++;
    return ms;
  }

  private async think(now: number): Promise<void> {
    const a = this.body;
    // Its own events only (#187): another being's never reach its perception or its memory.
    const newEvents = recentEvents(this.db, 30, this.state.lastEventId, this.being).filter((e) => VISIBLE_EVENT_TYPES.has(e.type));
    const outside = newEvents.some((e) => e.actor !== 'agent' && WAKING_EVENTS.has(e.type));
    this.quietStreak = outside ? 0 : this.quietStreak + 1;
    this.nudged = false;
    this.lastThoughtAt = now;
    const lastId = recentEvents(this.db, 1).at(-1)?.id ?? this.state.lastEventId;

    // Visitor contact becomes memory.
    for (const e of newEvents) {
      if (e.type === 'chat') this.memory.add('visitor', `${e.data?.visitor ?? 'A visitor'} said to me: ${e.text}`, 5, e.at);
      // Another being's words are kept like a visitor's (#188): apart from its own thoughts, never its own vocabulary.
      if (e.type === 'heard')
        this.memory.add('visitor', `${e.data?.name ?? 'Another being'}, another being, said near me: ${e.text}`, 5, e.at);
      // What another being handed it (#235): its words about the thing, kept like a visitor's offering.
      if (e.type === 'received')
        this.memory.add('visitor', `${e.data?.name ?? 'Another being'}, another being, handed me ${giftWords(e)}.`, 6, e.at);
      if (e.type === 'offering') this.memory.add('visitor', e.text, 6, e.at);
      const said = e.type === 'social' ? this.social?.mention(Number(e.data?.mentionId))?.text : undefined;
      if (said)
        this.memory.add(
          'visitor',
          `On ${e.data?.platform ?? 'social media'}, @${e.data?.author ?? 'someone'} wrote to me: ${said}`,
          5,
          e.at,
        );
    }

    const here = this.world.loc(a.locationId);
    const query = [here.name, a.goal, ...newEvents.map((e) => e.text), ...this.lastResults].join(' ');
    const memories = this.memory.recall(query, this.opts.recallK, now);
    this.recallOverlap?.record(
      this.being,
      memories.map((m) => m.id),
      now,
    );
    // The recall trial's per-day record (#367): which mode this moment's recall ran under (only while a trial is set), and
    // where the moment was spent. Counts only.
    if (this.memory.recallSettings.trial) this.metrics?.bump(recallModeKey(this.being, this.memory.modeAt(now)), now);
    this.metrics?.bump(placeMomentsKey(this.being, a.locationId), now);

    const mode: ThinkingMode = a.thinkingMode;
    const d = await this.call(
      {
        system: systemPrompt(
          this.world,
          this.social?.platforms.map((p) => PLATFORM_LABEL[p]),
          this.being,
        ),
        perception: perception({
          world: this.world,
          being: this.being,
          now,
          wallet: { ...this.ledger.status(now), momentCost: this.ledger.momentCost(now) },
          quietGapMs: this.opts.idleMaxIntervalMs,
          newEvents,
          lastResults: this.lastResults,
          memories,
          beliefs: this.state.beliefs,
          work: this.studio.list(6),
          ...(this.has('abilities') ? { abilities: this.abilities } : {}),
          // Its own shop, queue and accounts (#266: any being with those features).
          ...(this.has('shop') ? { shop: this.gateway.shopReport(now), proposals: this.gateway.reviewSummary(now) } : {}),
          ...(this.has('social') ? { social: this.social?.summary(now) } : {}),
          mentionText: (id) => this.social?.mention(id)?.text,
          quietMinutes: this.quietStreak > 1 ? Math.round((this.quietStreak * this.opts.thinkIntervalMs) / 60_000) : 0,
        }),
        tools: toolsFor(this.being, !!this.social?.platforms.length, this.world.featuresOf(this.being)),
        mode,
      },
      now,
    );

    this.state.lastEventId = lastId;
    if (d.thought) {
      this.emit({ type: 'thought', actor: 'agent', text: d.thought, data: { mode, model: d.usage.model } });
      this.memory.add('observation', d.thought, 2, now);
    }

    this.lastResults = [];
    const traced: TraceCall[] = [];
    let sleepMinutes = 0;
    const tally = (this.state.tally ??= emptyTally());
    countMoment(
      tally,
      d.calls.slice(0, this.opts.maxActionsPerMoment).map((c) => c.name),
    );
    for (const call of d.calls.slice(0, this.opts.maxActionsPerMoment)) {
      const goalBefore = a.goal;
      const r = executeAction(
        {
          world: this.world,
          being: this.being,
          memory: this.memory,
          studio: this.studio,
          gateway: this.gateway,
          abilities: this.abilities,
          social: this.social,
          metrics: this.metrics,
          ledger: this.ledger,
          privacy: this.privacy,
          now,
        },
        call,
      );
      if (r.ok && call.name === 'move_to') this.metrics?.bump(movesKey(this.being), now); // it refuses a move to where it is
      if (call.name === 'set_goal' && a.goal !== goalBefore) this.metrics?.bump(goalChangesKey(this.being), now);
      this.lastResults.push(`${call.name}: ${r.ok ? '' : 'failed: '}${r.result}`);
      traced.push(traceCall(call.name, call.input, r.ok, r.result));
      countDone(tally, call.name, r.ok);
      if (call.name === 'sleep_for' && r.ok) sleepMinutes = Math.round((this.body.sleepUntil - now) / 60_000);
    }
    this.trace('moment', mode, d, traced, now);
    // Idle backoff: 1×, 2×, 4×… the base interval while nothing comes from outside, capped.
    const gap = Math.min(this.opts.idleMaxIntervalMs, this.opts.thinkIntervalMs * 2 ** Math.max(0, this.quietStreak - 1));
    this.nextThinkAt = now + Math.max(this.opts.thinkIntervalMs, gap);
    this.saveState();

    // Reflect when enough has happened, or when going to sleep after doing enough since the last reflection.
    const accumulated = this.memory.importanceSince(this.state.lastReflectionAt);
    const trigger =
      accumulated >= this.opts.reflectImportanceThreshold
        ? 'importance'
        : sleepMinutes > 0
          ? napReflects(tally, sleepMinutes, this.opts.reflectMinActions)
          : null;
    if (trigger) await this.reflect(now, undefined, trigger);
    await this.maybeLookBack(now);
    await this.maybeConsolidate(now);
  }

  /**
   * Once a night (#191), asleep or on its first moment after midnight, it tidies its own memory: memories that say the
   * same thing become one, and ones the facts now contradict are retired, so stale memories stop winning recall.
   * Skipped when it is hibernating, when the call could break the daily cap, when there is little to tidy, or when
   * there is no privacy check to hold merged text to.
   */
  async maybeConsolidate(now = Date.now()): Promise<boolean> {
    const mode = this.body.mode;
    if (mode !== 'awake' && mode !== 'sleeping') return false;
    // Fail closed: without the privacy check, nothing it merges could be checked as public text.
    if (!this.privacy) return false;
    const today = localDay(now);
    const last = kvGet<string>(this.db, keyOf(this.being, 'last_tidy'));
    if (last !== undefined && last >= today) return false;
    // Once a night whatever happens below, so a skip or a failed call isn't retried until the next night.
    kvSet(this.db, keyOf(this.being, 'last_tidy'), today);
    if (last === undefined) return false; // its first night starts at the next midnight
    const wallet = this.ledger.status(now);
    if (wallet.hibernating || wallet.capReached || wallet.spentToday + MODE_COST_HINT.quick > wallet.dailyCap) return false;
    if (this.memory.count() < TIDY_MIN_MEMORIES) return false;

    const privacy = this.privacy;
    const shown = this.memory.strongest(TIDY_SHOWN, now);
    const a = this.body;
    const works = this.studio.list(6);
    const facts = [
      ...(this.has('shop') ? [shopSummary(this.gateway.shopReport(now)), this.gateway.reviewSummary(now)] : []),
      `Your goal${a.goal && a.goalSetAt ? ` (set ${relTime(now - a.goalSetAt)})` : ''}: ${a.goal || '(none yet)'}`,
      `Your recent work: ${works.length ? works.map((w) => `#${w.id} ${w.kind} "${w.title}" (${w.status}, made ${relTime(now - w.at)})`).join(', ') : 'none yet'}.`,
      // Its open projects, so memories of starting or finishing a step can be read against how the projects stand (#210).
      ...(this.has('projects') ? [projectsLine(this.world.projectsOf(this.being).open(), now) || 'Projects: none open.'] : []),
    ];
    const d = await this.call(
      {
        system: systemPrompt(
          this.world,
          this.social?.platforms.map((p) => PLATFORM_LABEL[p]),
          this.being,
        ),
        perception: tidyPerception(shown, facts, now),
        tools: [TIDY_TOOL],
        mode: 'quick',
      },
      now,
    );
    const call = d.calls.find((c) => c.name === TIDY_TOOL.name);
    if (!call) {
      this.trace('tidy', 'quick', d, [traceCall(TIDY_TOOL.name, {}, false, `it did not call ${TIDY_TOOL.name}`)], now);
      return true;
    }
    const out = applyTidy(call.input, {
      memory: this.memory,
      shown: new Map(shown.map((m) => [m.id, m])),
      beliefs: this.state.beliefs,
      publicCheck: (text) => privacy.check(text, now, this.being), // links are refused in applyTidy itself
      now,
    });
    this.trace(
      'tidy',
      'quick',
      d,
      out.calls.length ? out.calls : [traceCall(TIDY_TOOL.name, call.input, true, 'kept everything as it was')],
      now,
    );
    this.state.beliefs = dedupe(out.beliefs);
    this.saveState();
    return true;
  }

  /**
   * Once a week, on its first moment awake after Sunday 18:00, it sees its week in numbers (what it made,
   * what visitors clicked, what sold, what it spent) and reflects on what worked. Its lessons become beliefs.
   */
  async maybeLookBack(now = Date.now()): Promise<boolean> {
    if (!this.weekInNumbers || this.body.mode !== 'awake') return false;
    const last = kvGet<number>(this.db, keyOf(this.being, 'last_lookback'));
    if (last === undefined) {
      kvSet(this.db, keyOf(this.being, 'last_lookback'), now); // its first week starts now
      return false;
    }
    if (last >= lastSundayEvening(now)) return false;
    kvSet(this.db, keyOf(this.being, 'last_lookback'), now);
    const numbers = this.weekInNumbers();
    this.emit({
      type: 'system',
      actor: 'world',
      text: `${this.body.identity.name || 'The being'} looks back on its week.`,
      data: { lookback: true },
    });
    this.memory.add('observation', `My week, in numbers:\n${numbers}`, 6, now);
    await this.reflect(
      now,
      `It is the end of your week. Here is your week in numbers:\n${numbers}\n\nLook at what you made, what people noticed or bought, and what it cost you. What seemed to work, what did not, and what will you try differently next week? Put those lessons in your insights.`,
    );
    return true;
  }

  private async reflect(
    now: number,
    focus?: string,
    trigger: 'importance' | 'nap' | 'night' | 'look-back' = focus ? 'look-back' : 'importance',
  ): Promise<void> {
    if (!this.ledger.canThink(now).ok) return;
    const recent = this.memory.since(this.state.lastReflectionAt).slice(-60);
    if (!recent.length && !focus) return;
    const choice =
      focus || !this.opts.reflectAdaptive
        ? { mode: this.opts.reflectMode, why: focus ? 'weekly look-back' : 'fixed' }
        : reflectModeFor(this.state.tally ?? emptyTally(), this.opts.reflectMode, recent.filter((m) => m.kind === 'visitor').length);
    const d = await this.call(
      {
        system: systemPrompt(
          this.world,
          this.social?.platforms.map((p) => PLATFORM_LABEL[p]),
          this.being,
        ),
        perception:
          'You pause to reflect. These are your experiences since you last reflected:\n' +
          recent.map((m) => `- ${m.text}`).join('\n') +
          (this.state.beliefs.length
            ? `\n\nWhat you believed until now, by number:\n${this.state.beliefs.map((b, i) => `${i + 1}. ${b}`).join('\n')}`
            : '') +
          (this.state.tally?.moments ? `\n\n${tallyText(this.state.tally)}` : '') +
          // Facts as they stand now, so memories that disagree can be checked against something real.
          (this.has('shop')
            ? `\n\nHow things stand right now (facts, not memories):\n- ${shopSummary(this.gateway.shopReport(now))}\n- ${this.gateway.reviewSummary(now)}`
            : '') +
          (focus ? `\n\n${focus}` : '') +
          '\n\nWhat have you learned? Call reflect. You can also retire beliefs that no longer hold, or merge beliefs that say the same thing, by number.',
        tools: [REFLECT_TOOL],
        mode: choice.mode,
      },
      now,
    );
    const call = d.calls.find((c) => c.name === 'reflect');
    this.trace(
      'reflection',
      choice.mode,
      d,
      call ? [traceCall('reflect', call.input, true, '')] : [traceCall('reflect', {}, false, 'it did not call reflect')],
      now,
    );
    const done = this.state.tally?.done ?? 0;
    this.state.lastReflectionAt = now;
    if (call) {
      this.state.tally = emptyTally(); // seen; the next count starts now
      const arr = (k: string) => (Array.isArray(call.input[k]) ? (call.input[k] as unknown[]).map(String).filter(Boolean) : []);
      const insights = arr('insights').slice(0, 5);
      const likes = arr('likes').map((x) => `I like ${x}`);
      const dislikes = arr('dislikes').map((x) => `I dislike ${x}`);
      // Beliefs it lets go of leave the list, and their reflection memories step back from recall.
      const retire = new Set(
        (Array.isArray(call.input.retire) ? call.input.retire : [])
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= this.state.beliefs.length),
      );
      const retired = this.state.beliefs.filter((_, i) => retire.has(i + 1));
      for (const b of retired) this.memory.fade(b);
      // Beliefs that say the same thing become one, where the first of them stood. The nightly tidy can't do this
      // for its likes and dislikes, which are beliefs only, not memories.
      const merges = this.beliefMerges(call.input.merge, retire, now);
      const into = new Map(merges.map((m) => [Math.min(...m.numbers), m.text]));
      const joined = new Set(merges.flatMap((m) => m.numbers));
      for (const n of joined) this.memory.fade(this.state.beliefs[n - 1]);
      // A merge that holds one of its insights is remembered as one; likes and dislikes stay beliefs only, as before.
      for (const m of merges)
        if (m.numbers.some((n) => !/^I (dis)?like /.test(this.state.beliefs[n - 1]))) this.memory.add('reflection', m.text, 7, now);
      const kept = this.state.beliefs.flatMap((b, i) =>
        retire.has(i + 1) ? [] : into.has(i + 1) ? [into.get(i + 1)!] : joined.has(i + 1) ? [] : [b],
      );
      for (const i of insights) this.memory.add('reflection', i, 7, now);
      this.state.beliefs = dedupe([...kept, ...insights, ...likes, ...dislikes]).slice(-MAX_BELIEFS);
      const letGo =
        (retired.length ? ` (let go of ${retired.length} old belief${retired.length === 1 ? '' : 's'})` : '') +
        (merges.length ? ` (joined ${joined.size} beliefs into ${merges.length})` : '');
      this.emit({
        type: 'thought',
        actor: 'agent',
        text: `(reflecting) ${insights.join(' ')}${letGo}`,
        data: { reflection: true, mode: choice.mode, why: choice.why, trigger, done },
      });
    }
    this.saveState();
  }

  /**
   * The merges it asked for that hold: two or more of its current beliefs each, none retired or merged twice, and text
   * that may be public, as every belief is (/api/mind). Without the privacy check nothing is merged (fail closed).
   */
  private beliefMerges(raw: unknown, retire: ReadonlySet<number>, now: number): Array<{ numbers: number[]; text: string }> {
    const privacy = this.privacy;
    if (!privacy || !Array.isArray(raw)) return [];
    const used = new Set(retire);
    const out: Array<{ numbers: number[]; text: string }> = [];
    for (const m of raw.slice(0, MAX_BELIEF_MERGES)) {
      const r = m && typeof m === 'object' ? (m as Record<string, unknown>) : {};
      const numbers = [...new Set((Array.isArray(r.numbers) ? r.numbers : []).map(Number))];
      const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, MAX_BELIEF_TEXT) : '';
      if (numbers.length < 2 || !text) continue;
      if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > this.state.beliefs.length || used.has(n))) continue;
      if (NO_LINKS.test(text) || privacy.check(text, now, this.being)) continue;
      for (const n of numbers) used.add(n);
      out.push({ numbers, text });
    }
    return out;
  }
}

/** The local date, as "2026-12-02": a new one each midnight. */
export function localDay(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The most recent Sunday 18:00 (local time) at or before now. */
export function lastSundayEvening(now: number): number {
  const d = new Date(now);
  d.setHours(18, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

function dedupe(xs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = xs.length - 1; i >= 0; i--) {
    const k = xs[i].toLowerCase().trim();
    if (!seen.has(k)) {
      seen.add(k);
      out.unshift(xs[i]);
    }
  }
  return out;
}
