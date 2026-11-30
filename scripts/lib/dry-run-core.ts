// Offline simulation of the economy with real-shaped token usage and real prices. No network.
// Shared by `npm run live:dry`, `npm run live:check` (cost estimates) and tests/live-tooling.test.ts.
import type { ThinkingMode } from '../../shared/types.js';
import { AbilityBook } from '../../server/src/abilities/abilities.js';
import { Brain, type Decider } from '../../server/src/brain/loop.js';
import { Memory } from '../../server/src/brain/memory.js';
import { openDb } from '../../server/src/db.js';
import { costOf, Ledger, type LedgerConfig } from '../../server/src/economy/ledger.js';
import { gatewayConfigFromEnv } from '../../server/src/gateway/policy.js';
import { Gateway } from '../../server/src/gateway/queue.js';
import { MockProvider } from '../../server/src/llm/mock.js';
import type { DecideRequest, Decision, Usage } from '../../server/src/llm/provider.js';
import { Studio } from '../../server/src/studio/artifacts.js';
import { World } from '../../server/src/world/world.js';

/** Default model behind each thinking mode (matches the Router defaults). */
export const MODE_MODEL: Record<ThinkingMode, string> = {
  quick: 'claude-haiku-5-5',
  normal: 'claude-sonnet-5-5',
  deep: 'claude-opus-5-5',
};

/**
 * Rough token shape of one call. The cached prefix (tools + system prompt) is ~9K tokens for a moment;
 * perception (uncached) ~1.5K. Output includes thinking, which grows with effort.
 * These are estimates to be replaced by real numbers from `npm run live:watch` after the first hour.
 */
export const TOKEN_PROFILE = {
  moment: { prefix: 9000, perception: 1500, output: { quick: 350, normal: 1000, deep: 2500 } as Record<ThinkingMode, number> },
  birth: { prefix: 2500, perception: 50, output: 3500 },
  reflect: { prefix: 2500, perception: 2500, output: 1500 },
};
/** The prompt cache lives ~5 minutes from the last use of the same prefix on the same model. */
const CACHE_TTL_MS = 5 * 60_000;

export type CallKind = 'birth' | 'reflect' | 'moment';

/** Cost of one call with a warm or cold cache (for estimates). */
export function estimateCall(kind: CallKind, mode: ThinkingMode, warm: boolean): number {
  const shape = kind === 'moment' ? TOKEN_PROFILE.moment : TOKEN_PROFILE[kind];
  const output = kind === 'moment' ? TOKEN_PROFILE.moment.output[mode] : (shape as typeof TOKEN_PROFILE.birth).output;
  const model = kind === 'birth' ? MODE_MODEL.deep : MODE_MODEL[mode];
  return costOf({
    provider: 'anthropic',
    model,
    inputTokens: shape.perception,
    outputTokens: output,
    cacheReadTokens: warm ? shape.prefix : 0,
    cacheWriteTokens: warm ? 0 : shape.prefix,
  });
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Behaves like the mock brain, but bills each call like the real model would, with a simulated prompt cache. */
export class PricedFakeProvider implements Decider {
  private inner: MockProvider;
  private rand: () => number;
  private lastUse = new Map<string, number>(); // `${model}|${kind}` → sim time of last call
  now = 0;
  readonly log: Array<{ kind: CallKind; mode: ThinkingMode; model: string; cost: number; at: number; warm: boolean }> = [];

  constructor(seed = 7) {
    this.inner = new MockProvider(seed);
    this.rand = mulberry32(seed * 31 + 1);
  }

  async decide(req: DecideRequest): Promise<Decision> {
    const d = await this.inner.decide(req);
    const names = new Set(req.tools.map((t) => t.name));
    const kind: CallKind = names.has('be_born') ? 'birth' : names.has('reflect') ? 'reflect' : 'moment';
    const model = MODE_MODEL[req.mode];
    const shape = kind === 'moment' ? TOKEN_PROFILE.moment : TOKEN_PROFILE[kind];
    const baseOut = kind === 'moment' ? TOKEN_PROFILE.moment.output[req.mode] : (shape as typeof TOKEN_PROFILE.birth).output;
    const jitter = () => 0.8 + this.rand() * 0.4;
    const cacheKey = `${model}|${kind}`;
    const last = this.lastUse.get(cacheKey);
    const warm = last !== undefined && this.now - last < CACHE_TTL_MS;
    this.lastUse.set(cacheKey, this.now);
    const usage: Usage = {
      provider: 'anthropic',
      model,
      inputTokens: Math.round(shape.perception * jitter()),
      outputTokens: Math.round(baseOut * jitter()),
      cacheReadTokens: warm ? shape.prefix : 0,
      cacheWriteTokens: warm ? 0 : shape.prefix,
    };
    this.log.push({ kind, mode: req.mode, model, cost: costOf(usage), at: this.now, warm });
    return { ...d, usage, stopReason: d.calls.length ? 'tool_use' : 'end_turn' };
  }
}

export type ModeMix = Record<ThinkingMode, number>;

export interface DryRunOptions {
  ledger: LedgerConfig;
  mix: ModeMix; // probability the being thinks in each mode for a moment
  thinkIntervalS?: number;
  maxDays?: number; // stop after this much simulated time even if not hibernating
  seed?: number;
}

export interface DryRunResult {
  hibernated: boolean;
  simulatedHours: number;
  moments: Record<ThinkingMode, number>;
  momentCost: Record<ThinkingMode, number>;
  birthCost: number;
  reflections: number;
  reflectionCost: number;
  totalSpent: number;
  maxCallCost: number;
  minBalance: number;
  finalBalance: number;
  /** Highest compute spend on any single local day. */
  maxDaySpend: number;
  daysCapped: number;
  cacheWarmRatio: number;
}

export async function runDryRun(opts: DryRunOptions): Promise<DryRunResult> {
  const db = openDb(':memory:');
  const t0 = new Date(2027, 0, 10, 8, 0, 0).getTime();
  const world = new World(db, t0);
  const memory = new Memory(db);
  const ledger = new Ledger(db, opts.ledger, t0);
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Sim',
  );
  const fake = new PricedFakeProvider(opts.seed ?? 7);
  const intervalMs = (opts.thinkIntervalS ?? 60) * 1000;
  const brain = new Brain(db, world, memory, ledger, fake, studio, gateway, new AbilityBook(db, () => {}), {
    thinkIntervalMs: intervalMs,
    maxActionsPerMoment: 5,
    reflectImportanceThreshold: 40,
    recallK: 8,
  });
  const pickMode = (() => {
    const r = mulberry32((opts.seed ?? 7) + 99);
    return (): ThinkingMode => {
      const x = r() * (opts.mix.quick + opts.mix.normal + opts.mix.deep);
      return x < opts.mix.quick ? 'quick' : x < opts.mix.quick + opts.mix.normal ? 'normal' : 'deep';
    };
  })();

  let now = t0;
  let minBalance = ledger.balance();
  const daySpend = new Map<string, number>();
  const end = t0 + (opts.maxDays ?? 30) * 86400_000;
  let hibernated = false;
  while (now < end) {
    if (world.agent.mode === 'awake') world.agent.thinkingMode = pickMode();
    fake.now = now;
    const before = fake.log.length;
    await brain.step(now);
    for (const call of fake.log.slice(before)) {
      const day = new Date(call.at).toDateString();
      daySpend.set(day, (daySpend.get(day) ?? 0) + call.cost);
    }
    minBalance = Math.min(minBalance, ledger.balance());
    if (world.agent.mode === 'hibernating') {
      hibernated = true;
      break;
    }
    // Advance simulated time in sim ticks so travel and needs behave as on the server.
    // Awake: step the brain every 15s (the server checks every 250ms) so idle gaps land where they would live.
    const step = world.agent.mode === 'sleeping' ? 10 * 60_000 : 15_000;
    for (let t = 0; t < step; t += 15_000) {
      now += 15_000;
      world.tick(15_000, now);
    }
  }

  const moments = { quick: 0, normal: 0, deep: 0 };
  const momentCost = { quick: 0, normal: 0, deep: 0 };
  let birthCost = 0;
  let reflections = 0;
  let reflectionCost = 0;
  for (const c of fake.log) {
    if (c.kind === 'birth') birthCost += c.cost;
    else if (c.kind === 'reflect') {
      reflections++;
      reflectionCost += c.cost;
    } else {
      moments[c.mode]++;
      momentCost[c.mode] += c.cost;
    }
  }
  const daySpends = [...daySpend.values()];
  return {
    hibernated,
    simulatedHours: (now - t0) / 3600_000,
    moments,
    momentCost,
    birthCost,
    reflections,
    reflectionCost,
    totalSpent: fake.log.reduce((s, c) => s + c.cost, 0),
    maxCallCost: Math.max(0, ...fake.log.map((c) => c.cost)),
    minBalance,
    finalBalance: ledger.balance(),
    maxDaySpend: Math.max(0, ...daySpends),
    daysCapped: daySpends.filter((s) => s >= opts.ledger.dailyCapUsd).length,
    cacheWarmRatio: fake.log.length ? fake.log.filter((c) => c.warm).length / fake.log.length : 0,
  };
}
