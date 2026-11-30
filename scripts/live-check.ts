// npm run live:check — preflight before the first live (paid) run. Makes no API calls.
import 'dotenv/config';
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { MODE_COST_HINT } from '../server/src/brain/prompt.js';
import { configFromEnv, PRICES } from '../server/src/economy/ledger.js';
import { Router } from '../server/src/llm/router.js';
import { settingsProblems } from '../server/src/settings.js';
import { estimateCall } from './lib/dry-run-core.js';

const errors: string[] = [];
const warnings: string[] = [];
const ok: string[] = [];
const env = process.env;

// ---- key ----
const key = env.ANTHROPIC_API_KEY ?? '';
const wantsLocalOnly = !!env.BRAIN_ALL && !env.BRAIN_ALL.startsWith('anthropic:');
if (!key) {
  if (wantsLocalOnly) ok.push(`no ANTHROPIC_API_KEY, but BRAIN_ALL=${env.BRAIN_ALL} (not Claude)`);
  else errors.push('ANTHROPIC_API_KEY is not set. Put it in .env (never commit it). Without it the being runs on the free mock brain.');
} else {
  ok.push(`ANTHROPIC_API_KEY is set (…${key.slice(-4)})`);
  if (!key.startsWith('sk-ant-')) warnings.push('ANTHROPIC_API_KEY does not start with "sk-ant-"; double-check you pasted an API key.');
}

// ---- money ----
// The same check the server runs before it starts (server/src/settings.ts).
const problems = settingsProblems(env);
errors.push(...problems);
const cfg = problems.length ? configFromEnv({}) : configFromEnv(env);
if (env.WALLET_START_USD === undefined)
  warnings.push(`WALLET_START_USD is not set, so the wallet starts at $${cfg.startUsd}. For a first run use WALLET_START_USD=1.`);
else if (cfg.startUsd > 5)
  warnings.push(`WALLET_START_USD=${cfg.startUsd}. For a first run, $1 is plenty to see whether it behaves and what it costs.`);
else ok.push(`wallet starts at $${cfg.startUsd}`);
if (cfg.dailyCapUsd <= 0) errors.push('DAILY_CAP_USD must be above 0, or it will never think');
else ok.push(`daily cap $${cfg.dailyCapUsd}`);
if (cfg.hibernateBelowUsd >= cfg.startUsd)
  errors.push(`HIBERNATE_BELOW_USD ($${cfg.hibernateBelowUsd}) must be below the starting wallet ($${cfg.startUsd})`);
const think = Number(env.THINK_INTERVAL_S ?? 60);
if (think > 300)
  warnings.push(
    `THINK_INTERVAL_S=${think}: above 300s the prompt cache (5 min) goes cold between moments and every moment pays full price for its ~9K-token prefix.`,
  );

// ---- brain routing ----
let specs: Record<'quick' | 'normal' | 'deep', string> | null = null;
try {
  specs = new Router(env).specs;
} catch (e) {
  errors.push(`brain settings are invalid: ${(e as Error).message}`);
}
for (const mode of specs ? (['quick', 'normal', 'deep'] as const) : []) {
  const spec = specs![mode];
  const [kind, model] = spec.split(':');
  if (kind === 'mock')
    (key ? errors : warnings).push(
      `${mode} thinking uses the free mock brain (${spec})${key ? ', even though a key is set: check BRAIN_* settings' : ''}`,
    );
  else if (kind === 'anthropic' && !Object.keys(PRICES).some((p) => model.startsWith(p)))
    warnings.push(
      `${mode} → ${model} has no price in the ledger, so it will be charged at the most expensive rate. Add it to PRICES in server/src/economy/ledger.ts.`,
    );
  else ok.push(`${mode} thinking → ${spec}`);
}
const retries = env.ANTHROPIC_MAX_RETRIES ?? '1';
if (Number(retries) > 2) warnings.push(`ANTHROPIC_MAX_RETRIES=${retries}: a retry after a timeout can pay twice for one moment.`);

// ---- database ----
const dbPath = env.DB_PATH ?? 'data/world.db';
if (!existsSync(dbPath)) ok.push(`${dbPath} does not exist yet: a new being will be born (birth is one deep call)`);
else {
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const agentRow = db.prepare("SELECT value FROM kv WHERE key = 'agent'").get() as { value: string } | undefined;
    const agent = agentRow ? JSON.parse(agentRow.value) : null;
    const hasLedger = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ledger'").get();
    const balance = hasLedger ? (db.prepare('SELECT COALESCE(SUM(amount),0) AS b FROM ledger').get() as { b: number }).b : null;
    const spent = hasLedger
      ? -(db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM ledger WHERE kind='compute'").get() as { s: number }).s
      : 0;
    db.close();
    if (agent && agent.mode !== 'unborn') {
      warnings.push(
        `${dbPath} already holds a being (${agent.identity?.name || 'unnamed'}, ${agent.mode}). A live run continues its life. For a clean first test use DB_PATH=data/live-test.db.`,
      );
    }
    if (balance !== null) {
      warnings.push(
        `${dbPath} already has a wallet: balance $${balance.toFixed(2)} (spent $${spent.toFixed(4)} on compute so far). WALLET_START_USD only applies to a new database.`,
      );
      if (spent === 0 && balance > 5)
        warnings.push('That wallet was probably created by a mock run with the default $50. Use a fresh DB_PATH for the live test.');
    }
  } catch (e) {
    errors.push(`could not read ${dbPath}: ${(e as Error).message}`);
  }
}
if (!env.ADMIN_TOKEN) warnings.push('ADMIN_TOKEN is not set, so the keeper desk is locked (fine for a short test).');

// ---- costs ----
const fmt = (x: number) => `$${x.toFixed(4)}`;
console.log('Estimated cost per call (prices from the ledger; token shapes are estimates):');
console.log('  mode     hint shown to the being   warm cache   cold cache');
for (const mode of ['quick', 'normal', 'deep'] as const) {
  console.log(
    `  ${mode.padEnd(8)} ${fmt(MODE_COST_HINT[mode]).padEnd(25)} ${fmt(estimateCall('moment', mode, true)).padEnd(12)} ${fmt(estimateCall('moment', mode, false))}`,
  );
}
console.log(
  `  birth (deep, once) ≈ ${fmt(estimateCall('birth', 'deep', false))}   reflection (${process.env.REFLECT_MODE || 'normal'}) ≈ ${fmt(estimateCall('reflect', (process.env.REFLECT_MODE || 'normal') as 'normal', false))}`,
);
const quickPerHour = (3600 / think) * estimateCall('moment', 'quick', true);
console.log(
  `  awake all hour in quick mode ≈ ${fmt(quickPerHour)}/h; a $${cfg.startUsd} wallet lasts until it drops below $${cfg.hibernateBelowUsd}. Run \`npm run live:dry\` for full scenarios.\n`,
);

for (const m of ok) console.log(`  ok    ${m}`);
for (const m of warnings) console.log(`  warn  ${m}`);
for (const m of errors) console.log(`  FAIL  ${m}`);
console.log(
  errors.length
    ? `\n${errors.length} problem(s) to fix before a live run.`
    : '\nReady for a live run. Start with `npm run server:once` and watch with `npm run live:watch`.',
);
process.exit(errors.length ? 1 : 0);
