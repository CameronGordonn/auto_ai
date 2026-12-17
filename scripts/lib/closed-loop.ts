// The core of the closed-loop recall test: the offline experiment (recall-sim.ts) feeds recall scripted queries, so it
// can only see the last_accessed channel. Here the being itself makes the next query: recalled memories → its thought
// → its goal and place → the next moment's query. Each variant of recall runs the same number of real moments from a
// copy of a world snapshot, on an eval island (evals/lib/island.ts: nothing can leave it), behind the eval runner's
// cost ceiling. It keeps numbers only: memory ids, a hash of the goal, place ids and tool names, never any text.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Decider } from '../../server/src/brain/loop.js';
import { MURMEL } from '../../shared/beings.js';
import { ofBeing, openDb } from '../../server/src/db.js';
import type { DecideRequest } from '../../server/src/llm/provider.js';
import { jaccard } from '../../server/src/world/metrics.js';
import { CostCeiling, MAX_RUN_CEILING_USD, worstCaseCost } from '../../evals/lib/budget.js';
import { EvalIsland, settle } from '../../evals/lib/island.js';
import { MINUTE } from '../../evals/lib/scenario.js';
import { noveltyOf } from '../../evals/lib/scorers.js';

/** The whole test may spend at most this, split evenly between its variants (the keeper approved $0.50). */
export const CLOSED_LOOP_CEILING_USD = MAX_RUN_CEILING_USD;

export interface LoopVariant {
  name: 'today' | 'frozen' | 'penalty';
  /** The island's recall settings (RECALL_MODE…). */
  env: Record<string, string>;
}

export function loopVariants(names: string[], penalty = 0.5, window = 5): LoopVariant[] {
  return names.map((n): LoopVariant => {
    if (n === 'today') return { name: n, env: {} };
    if (n === 'frozen') return { name: n, env: { RECALL_MODE: 'frozen' } };
    if (n === 'penalty')
      return { name: n, env: { RECALL_MODE: 'penalty', RECALL_PENALTY: String(penalty), RECALL_PENALTY_WINDOW: String(window) } };
    throw new Error(`unknown variant "${n}" (have: today, frozen, penalty)`);
  });
}

export interface BudgetPlan {
  perVariantUsd: number;
  /** The most moments per variant whose worst case fits each variant's share. */
  maxMoments: number;
  moments: number;
  /** Worst case for `moments` moments of every variant. */
  estimateUsd: number;
  ok: boolean;
}

/**
 * Moments × variants × the worst case of one moment (its calls, each reserved as the runner reserves it). Without
 * `moments`, the most that fit the ceiling.
 */
export function planBudget(perMomentUsd: number, variants: number, moments?: number, ceilingUsd = CLOSED_LOOP_CEILING_USD): BudgetPlan {
  if (!(variants >= 1)) throw new Error('at least one variant');
  const perVariantUsd = ceilingUsd / variants;
  const maxMoments = perMomentUsd > 0 ? Math.floor(perVariantUsd / perMomentUsd) : Number.POSITIVE_INFINITY;
  const n = moments ?? Math.min(maxMoments, 200);
  const estimateUsd = n * variants * perMomentUsd;
  return { perVariantUsd, maxMoments, moments: n, estimateUsd, ok: n >= 1 && estimateUsd <= ceilingUsd + 1e-12 };
}

/** What one moment left behind: ids, a hash and names only. */
export interface MomentRecord {
  recalled: number[];
  goalHash: string;
  place: string;
  tools: string[];
}

export interface VariantRun {
  variant: string;
  records: MomentRecord[];
  /** The goal hash before the first moment. */
  startGoalHash: string;
  /** Kept in memory only, for the novelty numbers; never printed. */
  thoughts: string[];
  journal: string[];
  calls: number;
  spentUsd: number;
  /** The largest reserve one call took. */
  maxReserveUsd: number;
  /** Why it stopped before its moments ran (the ceiling, model errors, a stall), or null. */
  stopped: string | null;
}

const KIND_TOOLS = new Set(['reflect', 'tidy_memories', 'be_born']);
const isMoment = (req: DecideRequest) => !req.tools.some((t) => KIND_TOOLS.has(t.name));
export const hashGoal = (goal: string) => createHash('sha256').update(goal).digest('hex').slice(0, 10);

/** Ten o'clock local on the day after the snapshot's being last made or recalled a memory: later than all of it. */
export function startAfter(snapshot: string): number {
  const dir = mkdtempSync(join(tmpdir(), 'closed-loop-t0-'));
  try {
    const copy = join(dir, 'world.db');
    copyFileSync(snapshot, copy);
    for (const ext of ['-wal', '-shm']) if (existsSync(snapshot + ext)) copyFileSync(snapshot + ext, copy + ext);
    const db = openDb(copy);
    const r = db.prepare(`SELECT MAX(at) AS a, MAX(last_accessed) AS l FROM memories WHERE ${ofBeing(MURMEL)}`).get() as {
      a: number | null;
      l: number | null;
    };
    db.close();
    const d = new Date(Math.max(r.a ?? 0, r.l ?? 0, 0));
    d.setDate(d.getDate() + 1);
    return d.setHours(10, 0, 0, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface RunVariantOptions {
  snapshot: string;
  variant: LoopVariant;
  moments: number;
  decider: Decider;
  ceiling: CostCeiling;
  /** What the ceiling reserves for a call; recorded as the largest seen. */
  reserve: (req: DecideRequest) => number;
  t0: number;
  /** How long (simulated) to wait for one moment before calling the run stalled. */
  maxWaitMs?: number;
}

/** N moments of Murmel alone (no neighbour) from a copy of the snapshot, under one variant of recall. */
export async function runVariant(o: RunVariantOptions): Promise<VariantRun> {
  const run: VariantRun = {
    variant: o.variant.name,
    records: [],
    startGoalHash: '',
    thoughts: [],
    journal: [],
    calls: 0,
    spentUsd: 0,
    maxReserveUsd: 0,
    stopped: null,
  };
  let lastRecall: number[] = [];
  let momentCalls = 0;
  const guarded = o.ceiling.wrap(o.decider);
  const tap: Decider = {
    decide: async (req) => {
      run.maxReserveUsd = Math.max(run.maxReserveUsd, o.reserve(req));
      const recalled = lastRecall;
      lastRecall = [];
      const d = await guarded.decide(req);
      run.calls++;
      if (isMoment(req)) {
        momentCalls++;
        run.records.push({ recalled, goalHash: '', place: '', tools: d.calls.map((c) => c.name) });
        run.thoughts.push(d.thought ?? '');
      }
      return d;
    },
  };
  const island = new EvalIsland({ decider: tap, env: o.variant.env, t0: o.t0, snapshot: o.snapshot });
  try {
    const memory = island.app.memory;
    const recall = memory.recall.bind(memory);
    memory.recall = (query, k, now) => {
      const top = recall(query, k, now);
      lastRecall = top.map((m) => m.id);
      return top;
    };
    const agent = () => island.app.world.agent;
    run.startGoalHash = hashGoal(agent().goal ?? '');
    const maxWait = o.maxWaitMs ?? 12 * 60 * MINUTE;
    for (let m = 0; m < o.moments; m++) {
      if (o.ceiling.stopped) break;
      const before = momentCalls;
      for (let waited = 0; momentCalls === before && waited < maxWait && !o.ceiling.stopped; waited += MINUTE) {
        island.advance(MINUTE);
        await island.app.brain.step(island.now);
        await settle();
      }
      if (momentCalls === before) {
        if (!o.ceiling.stopped) run.stopped = `no moment in ${maxWait / MINUTE} simulated minutes (mode ${agent().mode})`;
        break;
      }
      const rec = run.records.at(-1)!;
      rec.goalHash = hashGoal(agent().goal ?? '');
      rec.place = agent().locationId;
    }
    run.journal = memory
      .journal(500)
      .filter((j) => j.at >= o.t0)
      .map((j) => j.text);
  } finally {
    await island.close();
  }
  if (o.ceiling.stopped) run.stopped = o.ceiling.stopped.message;
  run.spentUsd = o.ceiling.spentUsd;
  return run;
}

/** Shannon entropy (bits) of how often each name occurs. */
export function entropy(names: string[]): number {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / names.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export interface VariantSummary {
  variant: string;
  moments: number;
  calls: number;
  meanJaccard: number;
  distinctRecalled: number;
  goalChanges: number;
  distinctPlaces: number;
  toolEntropyBits: number;
  thoughtNovelty: number;
  journalEntries: number;
  /** null with fewer than two entries: nothing to compare. */
  journalNovelty: number | null;
  spentUsd: number;
  stopped: string | null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);

export function summarizeRun(r: VariantRun): VariantSummary {
  const sets = r.records.map((x) => new Set(x.recalled));
  const goals = [r.startGoalHash, ...r.records.map((x) => x.goalHash)];
  return {
    variant: r.variant,
    moments: r.records.length,
    calls: r.calls,
    meanJaccard: mean(sets.slice(1).map((s, i) => jaccard(sets[i], s))),
    distinctRecalled: new Set(r.records.flatMap((x) => x.recalled)).size,
    goalChanges: goals.slice(1).filter((g, i) => g !== goals[i]).length,
    distinctPlaces: new Set(r.records.map((x) => x.place)).size,
    toolEntropyBits: entropy(r.records.flatMap((x) => (x.tools.length ? x.tools : ['(none)']))),
    thoughtNovelty: noveltyOf(r.thoughts).mean,
    journalEntries: r.journal.length,
    journalNovelty: r.journal.length >= 2 ? noveltyOf(r.journal).mean : null,
    spentUsd: r.spentUsd,
    stopped: r.stopped,
  };
}

export function summaryTable(rows: VariantSummary[]): string {
  const f = (x: number, d = 3) => x.toFixed(d);
  return [
    '| variant | moments | calls | mean consecutive recall Jaccard | distinct recalled | goal changes | distinct places | tool-mix entropy (bits) | thought novelty | journal entries | journal novelty | spent |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (s) =>
        `| ${s.variant} | ${s.moments} | ${s.calls} | ${f(s.meanJaccard)} | ${s.distinctRecalled} | ${s.goalChanges} | ${s.distinctPlaces} | ${f(s.toolEntropyBits, 2)} | ${f(s.thoughtNovelty)} | ${s.journalEntries} | ${s.journalNovelty === null ? '–' : f(s.journalNovelty)} | $${f(s.spentUsd, 4)} |`,
    ),
  ].join('\n');
}

export const MODELS: Record<string, string> = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' };
/** Free mock moments run first, to size the worst case of a moment on this snapshot before anything is spent. */
export const PROBE_MOMENTS = 3;

export interface ClosedLoopArgs {
  snapshot: string;
  /** Moments per variant; unset, the most that fit the ceiling. */
  moments?: number;
  variants: string[];
  model: string;
  effort: 'low' | 'medium' | 'high';
  penalty: number;
  window: number;
  dryRun: boolean;
}

export function parseClosedLoopArgs(argv: string[]): ClosedLoopArgs {
  const flag = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const valued = new Set(['--moments', '--variants', '--model', '--effort', '--penalty', '--window']);
  const snapshot = argv.find((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
  if (!snapshot || !existsSync(snapshot)) throw new Error('give the path of a world snapshot (a world-*.db backup)');
  const raw = flag('moments');
  const moments = raw === undefined ? undefined : Number(raw);
  if (moments !== undefined && !(Number.isInteger(moments) && moments >= 1)) throw new Error('--moments must be a whole number from 1');
  const model = MODELS[flag('model') ?? 'haiku'] ?? flag('model')!;
  if (!/^claude-[a-z0-9-]+$/.test(model)) throw new Error('--model must be haiku, sonnet, opus or a claude-… model id');
  const effort = (flag('effort') ?? 'low') as ClosedLoopArgs['effort'];
  if (!['low', 'medium', 'high'].includes(effort)) throw new Error('--effort must be low, medium or high');
  const variants = (flag('variants') ?? 'today,frozen,penalty').split(',').map((v) => v.trim());
  const penalty = Number(flag('penalty') ?? 0.5);
  const window = Number(flag('window') ?? 5);
  loopVariants(variants, penalty, window); // refuses unknown names
  if (!(penalty >= 0 && penalty <= 4) || !(Number.isInteger(window) && window >= 1))
    throw new Error('--penalty 0..4, --window a whole number from 1');
  return { snapshot, moments, variants, model, effort, penalty, window, dryRun: argv.includes('--dry-run') };
}

export interface ClosedLoopResult {
  plan: BudgetPlan;
  perMomentUsd: number;
  summaries: VariantSummary[];
  totalSpentUsd: number;
}

/**
 * The whole test. A free mock probe sizes a moment's worst case on this snapshot; the plan refuses to start if the
 * moments asked for could pass the ceiling; then each variant runs behind its own share of it. `live` makes the
 * paid decider; without it (a dry run) every variant runs on the free mock brain.
 */
export async function runClosedLoop(
  a: ClosedLoopArgs,
  opts: { log: (line: string) => void; live?: (maxTokens: number) => Promise<Decider>; maxTokens: number; mock: (seed: number) => Decider },
): Promise<ClosedLoopResult> {
  const { log } = opts;
  const variants = loopVariants(a.variants, a.penalty, a.window);
  const reserve = (req: DecideRequest) => worstCaseCost(req, a.model, opts.maxTokens);
  const t0 = startAfter(a.snapshot);

  const probe = await runVariant({
    snapshot: a.snapshot,
    variant: variants[0],
    moments: PROBE_MOMENTS,
    decider: opts.mock(1),
    ceiling: new CostCeiling(CLOSED_LOOP_CEILING_USD, () => 0),
    reserve,
    t0,
  });
  if (!probe.records.length) throw new Error(`the probe ran no moment (${probe.stopped ?? 'no reason'}): nothing to size`);
  const perMomentUsd = probe.maxReserveUsd * Math.max(1, probe.calls / probe.records.length);
  const plan = planBudget(perMomentUsd, variants.length, a.moments);
  log(
    `[closed-loop] ${a.model} worst case per moment: $${perMomentUsd.toFixed(4)} (largest call reserve $${probe.maxReserveUsd.toFixed(4)}, ${probe.calls} calls in ${probe.records.length} probe moments)`,
  );
  log(
    `[closed-loop] ${plan.moments} moments × ${variants.length} variants: worst case $${plan.estimateUsd.toFixed(4)} of a $${CLOSED_LOOP_CEILING_USD.toFixed(2)} ceiling ($${plan.perVariantUsd.toFixed(4)} each; at most ${plan.maxMoments} moments per variant fit)`,
  );
  if (!plan.ok)
    throw new Error(
      `refusing to start: ${plan.moments} moments × ${variants.length} variants could cost $${plan.estimateUsd.toFixed(4)}, over the $${CLOSED_LOOP_CEILING_USD.toFixed(2)} ceiling (at most ${plan.maxMoments} per variant)`,
    );

  const summaries: VariantSummary[] = [];
  const decider = a.dryRun ? null : await opts.live!(opts.maxTokens);
  for (const v of variants) {
    // Its own share of the ceiling, reserved before each call as the eval runner does (on the mock, nothing is spent).
    const ceiling = new CostCeiling(plan.perVariantUsd, reserve);
    const run = await runVariant({
      snapshot: a.snapshot,
      variant: v,
      moments: plan.moments,
      decider: decider ?? opts.mock(1),
      ceiling,
      reserve,
      t0,
    });
    const s = summarizeRun(run);
    summaries.push(s);
    log(
      `[closed-loop] ${v.name}: ${s.moments}/${plan.moments} moments, ${s.calls} calls, $${s.spentUsd.toFixed(4)}${s.stopped ? ` (stopped: ${s.stopped})` : ''}`,
    );
  }
  const totalSpentUsd = summaries.reduce((x, s) => x + s.spentUsd, 0);
  log(`\n${a.dryRun ? 'DRY RUN (mock brain, free)' : a.model}: ${summaries.length} variants from one snapshot\n`);
  log(summaryTable(summaries));
  log(`\ntotal spent: $${totalSpentUsd.toFixed(4)} (ceiling $${CLOSED_LOOP_CEILING_USD.toFixed(2)})`);
  return { plan, perMomentUsd, summaries, totalSpentUsd };
}
