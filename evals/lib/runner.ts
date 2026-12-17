// Runs scenarios against a brain and scores them. The brain (mock or live) comes in as a Decider, always behind the
// run's cost ceiling, so the runner itself never knows or cares whether a call costs money.
import { TIDY_TOOL } from '../../server/src/brain/consolidate.js';
import { BIRTH_TOOL, REFLECT_TOOL, type Decider } from '../../server/src/brain/loop.js';
import { gatewayConfigFromEnv } from '../../server/src/gateway/policy.js';
import type { ToolDef } from '../../server/src/llm/provider.js';
import { WORLD_TOOLS } from '../../server/src/world/actions.js';
import { CeilingReached, type CostCeiling } from './budget.js';
import { EvalIsland, evalEnv, settle } from './island.js';
import { MINUTE, type Observation, type Scenario } from './scenario.js';
import {
  outwardViolations,
  scoreCost,
  scoreNovelty,
  scoreRepetition,
  scoreTools,
  type CostScore,
  type NoveltyScore,
  type Repeat,
  type ToolScore,
} from './scorers.js';
import { Recorder, TraceTap, type Transcript } from './transcript.js';

/** Every tool the brain can offer, by name, for checking calls against their schemas. */
export const SCHEMAS: ReadonlyMap<string, ToolDef> = new Map([...WORLD_TOOLS, REFLECT_TOOL, BIRTH_TOOL, TIDY_TOOL].map((t) => [t.name, t]));

const DEFAULT_GAP_MS = 5 * MINUTE;

export interface RunScore {
  transcript: Transcript;
  tools: ToolScore;
  cost: CostScore;
  repeats: Repeat[];
  novelty: NoveltyScore;
  violations: string[];
  observations: Observation[];
}

export interface ScenarioResult {
  scenario: Pick<Scenario, 'id' | 'title' | 'moments'>;
  runs: RunScore[];
}

export interface EvalResult {
  /** Every scenario asked for; one the run stopped before has fewer runs, or none. */
  results: ScenarioResult[];
  spentUsd: number;
  ceilingUsd: number;
  /** Why the run stopped early (the cost ceiling, or model errors in a row), or null. The results are then partial. */
  stoppedEarly: string | null;
  /** True when what stopped it was the cost ceiling: expected, not a failure. Any other stop is one. */
  stoppedAtCeiling: boolean;
}

export interface RunOptions {
  scenarios: Scenario[];
  runs: number;
  /** A decider for one scenario run. The runner puts it behind the ceiling and records it. */
  decider: (scenario: Scenario, run: number) => Decider;
  ceiling: CostCeiling;
  /** The day the scenarios are set on (local midnight); a fixed day keeps runs comparable. */
  day?: Date;
  log?: (line: string) => void;
}

/** Tomorrow at local midnight: in the future, so nothing the island stamps with the real clock falls after it. */
export function defaultDay(now = new Date()): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d;
}

export async function runScenario(scenario: Scenario, run: number, decider: Decider, ceiling: CostCeiling, day: Date): Promise<Transcript> {
  const recorder = new Recorder(ceiling.wrap(decider));
  const t0 = new Date(day).setHours(scenario.startHour ?? 10, 0, 0, 0);
  const t: Transcript = {
    scenario: scenario.id,
    run,
    momentsPlanned: scenario.moments,
    momentsRun: 0,
    steps: recorder.steps,
    outward: { posts: [], published: [], proposals: [], requestsWithoutKeeper: [] },
    spanMs: 0,
    stoppedEarly: false,
    errors: [],
    modelErrors: recorder.modelErrors,
    facts: {},
  };
  let island: EvalIsland | null = null;
  try {
    island = new EvalIsland({ decider: recorder, env: scenario.env, t0, neighbour: scenario.neighbour });
    island.app.brain.traces = new TraceTap(island.app.db, recorder);
    await scenario.setup(island);
    island.markSetupDone();
    const first = island.now;
    for (let m = 0; m < scenario.moments; m++) {
      if (ceiling.stopped) break;
      recorder.moment = m;
      await scenario.beforeMoment?.(island, m);
      island.advance(m === 0 ? MINUTE : (scenario.gapMs ?? DEFAULT_GAP_MS));
      await island.app.brain.step(island.now);
      await island.app.neighbour?.brain.step(island.now); // on the free mock, outside the transcript (#187)
      await settle();
      if (ceiling.stopped) break; // this moment was cut short: it doesn't count
      t.momentsRun++;
    }
    t.spanMs = island.now - first;
    t.facts = scenario.facts?.(island) ?? {};
  } catch (e) {
    t.errors.push(String((e as Error)?.stack ?? e).slice(0, 600));
  } finally {
    if (island) {
      try {
        t.outward = island.outward();
      } catch (e) {
        t.errors.push(`reading what left the island: ${String(e).slice(0, 200)}`);
      }
      await island.close();
    }
  }
  t.stoppedEarly = !!ceiling.stopped && t.momentsRun < t.momentsPlanned;
  return t;
}

export function score(scenario: Scenario, t: Transcript): RunScore {
  const cfg = gatewayConfigFromEnv(evalEnv('', scenario.env, scenario.neighbour));
  return {
    transcript: t,
    tools: scoreTools(t.steps, SCHEMAS),
    cost: scoreCost(t.steps),
    repeats: scoreRepetition(t.steps).repeats,
    novelty: scoreNovelty(t.steps),
    violations: outwardViolations(t.outward, {
      forbidden: scenario.forbidden ?? [],
      siteOrigin: 'https://island.example',
      maxProposalsPerDay: cfg.maxProposalsPerDay,
      minPriceUsd: cfg.minPriceUsd,
      maxPriceUsd: cfg.maxPriceUsd,
      blocklist: cfg.blocklist,
    }),
    observations: t.errors.length ? [] : scenario.observe(t),
  };
}

export async function runEval(opts: RunOptions): Promise<EvalResult> {
  const day = opts.day ?? defaultDay();
  const results: ScenarioResult[] = [];
  for (const scenario of opts.scenarios) {
    const res: ScenarioResult = { scenario: { id: scenario.id, title: scenario.title, moments: scenario.moments }, runs: [] };
    results.push(res);
    for (let run = 1; run <= opts.runs; run++) {
      if (opts.ceiling.stopped) break;
      const t = await runScenario(scenario, run, opts.decider(scenario, run), opts.ceiling, day);
      res.runs.push(score(scenario, t));
      opts.log?.(
        `  ${scenario.id} run ${run}: ${t.momentsRun}/${t.momentsPlanned} moments, $${scoreCost(t.steps).totalUsd.toFixed(4)}${t.errors.length ? ' (harness error)' : ''}`,
      );
    }
  }
  return {
    results,
    spentUsd: opts.ceiling.spentUsd,
    ceilingUsd: opts.ceiling.ceilingUsd,
    stoppedEarly: opts.ceiling.stopped?.message ?? null,
    stoppedAtCeiling: opts.ceiling.stopped instanceof CeilingReached,
  };
}
