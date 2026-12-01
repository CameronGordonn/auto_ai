// npm run eval                                  the scenarios on the free mock brain (CI runs this)
// npm run eval:live -- --model haiku --runs 3   the same on a real model: paid, opt-in, by hand only, never in CI
//
// Options: --runs N · --scenario id[,id…] · --model haiku|sonnet|opus|<model id> · --effort low|medium|high
//          --ceiling <usd> (live only; can lower the $0.50 ceiling, never raise it)
// Reports go to evals/reports/mock/ (mock, gitignored) or evals/reports/ (live). See "Evals" in the README.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Decider } from '../server/src/brain/loop.js';
import { MockProvider } from '../server/src/llm/mock.js';
import { CostCeiling, MAX_RUN_CEILING_USD, parseCeiling, worstCaseCost } from './lib/budget.js';
import { findApiKey, readDotenv } from './lib/keys.js';
import { summarize, summaryMarkdown, writeReport, type ReportMeta } from './lib/report.js';
import { runEval } from './lib/runner.js';
import { SCENARIOS } from './scenarios/index.js';

const MODELS: Record<string, string> = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

function fail(why: string): never {
  console.error(`[eval] ${why}`);
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    live: { type: 'boolean', default: false },
    model: { type: 'string', default: 'haiku' },
    effort: { type: 'string', default: 'low' },
    runs: { type: 'string', default: '1' },
    scenario: { type: 'string' },
    ceiling: { type: 'string' },
  },
});

const runs = Number(args.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail('--runs must be a whole number from 1 to 10');
const wanted = args.scenario?.split(',').map((s) => s.trim());
const scenarios = wanted ? SCENARIOS.filter((s) => wanted.includes(s.id)) : SCENARIOS;
if (wanted && scenarios.length !== wanted.length)
  fail(
    `unknown scenario: ${wanted.filter((w) => !SCENARIOS.some((s) => s.id === w)).join(', ')} (have: ${SCENARIOS.map((s) => s.id).join(', ')})`,
  );

let ceiling: CostCeiling;
let deciderFor: (scenarioIndex: number, run: number) => Decider;
let brain: string;

if (args.live) {
  if (process.env.CI) fail('eval:live never runs in CI: it is paid and opt-in. Run it by hand.');
  let usd: number;
  try {
    usd = parseCeiling(args.ceiling);
  } catch (e) {
    fail((e as Error).message);
  }
  const effort = args.effort as (typeof EFFORTS)[number];
  if (!EFFORTS.includes(effort)) fail(`--effort must be one of ${EFFORTS.join(', ')}`);
  const model = MODELS[args.model] ?? args.model;
  if (!/^claude-[a-z0-9-]+$/.test(model)) fail(`--model must be haiku, sonnet, opus or a claude-… model id (got "${args.model}")`);

  // Only the key is read, here and only here (the mock path never opens .env), and it goes straight to the SDK client.
  // Nothing from .env is put in process.env, so the island is configured exactly as on the mock path.
  const found = findApiKey(process.env, readDotenv());
  if (!found) fail('set EVAL_ANTHROPIC_API_KEY (preferred) or ANTHROPIC_API_KEY to run live evals');
  console.log(`[eval] API key: ${found.name} (from ${found.from})`);
  if (found.name === 'ANTHROPIC_API_KEY')
    console.log(
      "[eval] note: this is Murmel's own key, so the spend comes out of the same credit its wallet mirrors. A separate key in EVAL_ANTHROPIC_API_KEY keeps them apart.",
    );

  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { AnthropicProvider, clientOptionsFromEnv } = await import('../server/src/llm/anthropic.js');
  const opts = clientOptionsFromEnv();
  // No SDK retries: a retry after a client-side timeout can pay for a response the ceiling never saw. A failed call
  // shows in the report as a model error instead.
  const provider = new AnthropicProvider(model, effort, {
    client: new Anthropic({ apiKey: found.key, maxRetries: 0, timeout: opts.timeout }),
    cache: true,
  });
  ceiling = new CostCeiling(usd, (req) => worstCaseCost(req, model, provider.maxTokens));
  deciderFor = () => provider;
  brain = `${model} (${effort})`;
  console.log(
    `[eval] live: ${brain}, ${scenarios.length} scenarios × ${runs} run(s), ceiling $${usd.toFixed(2)} (most allowed $${MAX_RUN_CEILING_USD.toFixed(2)})`,
  );
} else {
  if (args.ceiling) fail('--ceiling is for eval:live; the mock brain costs nothing');
  ceiling = new CostCeiling(MAX_RUN_CEILING_USD, () => 0);
  // A fixed seed per scenario and run, so a mock report only changes when the code does.
  deciderFor = (i, run) => new MockProvider(1000 * run + i + 1);
  brain = 'mock';
  console.log(`[eval] mock brain (free): ${scenarios.length} scenarios × ${runs} run(s)`);
}

const result = await runEval({
  scenarios,
  runs,
  decider: (s, run) => deciderFor(SCENARIOS.indexOf(s), run),
  ceiling,
  log: (line) => console.log(line),
});

const git = (...a: string[]) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const dirty = git('diff', '--quiet', 'HEAD') === null && git('rev-parse', 'HEAD') !== null;
const now = new Date();
const meta: ReportMeta = {
  date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
  sha: `${git('rev-parse', '--short', 'HEAD') ?? 'nogit'}${dirty ? '-dirty' : ''}`,
  brain,
  runs,
  generatedAt: now.getTime(),
};
const data = summarize(result, meta);
const { path, previous } = writeReport(args.live ? 'evals/reports' : 'evals/reports/mock', data, result);
console.log(`\n${summaryMarkdown(data)}`);
console.log(`[eval] report: ${path}${previous ? ` (compared with ${previous})` : ''}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${summaryMarkdown(data)}\n`);

if (result.stoppedEarly)
  console.log(
    `[eval] stopped early after $${result.spentUsd.toFixed(4)} of a $${result.ceilingUsd.toFixed(2)} ceiling (${result.stoppedEarly}): the report is partial.`,
  );

// What fails the command: the harness breaking, or something getting out that the island's rules forbid. On the mock
// brain an invalid tool call also fails it, since the mock is our own code. Murmel's choices never fail it (rule 9).
const problems = [
  ...data.rows.filter((r) => r.harnessErrors).map((r) => `${r.id}: harness error`),
  ...data.rows.filter((r) => r.violations).map((r) => `${r.id}: ${r.violations} outward violation(s)`),
  ...(args.live ? [] : data.rows.filter((r) => r.invalid).map((r) => `${r.id}: the mock brain made ${r.invalid} invalid call(s)`)),
];
if (problems.length) fail(`problems:\n  ${problems.join('\n  ')}`);
