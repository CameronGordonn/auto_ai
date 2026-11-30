// npm run live:dry — what does $1 buy? Simulates the being's life offline (no network, no cost)
// with real prices and realistic token shapes, until it hibernates.
//   npm run live:dry                  # default: $1 wallet, $3 daily cap
//   WALLET_START_USD=5 npm run live:dry
import { configFromEnv } from '../server/src/economy/ledger.js';
import { runDryRun, type ModeMix } from './lib/dry-run-core.js';

const env = { ...process.env, WALLET_START_USD: process.env.WALLET_START_USD ?? '1' };
const ledger = configFromEnv(env);

const MIXES: Array<[string, ModeMix]> = [
  ['all quick (Haiku)', { quick: 1, normal: 0, deep: 0 }],
  ['frugal 90/8/2', { quick: 0.9, normal: 0.08, deep: 0.02 }],
  ['balanced 70/20/10', { quick: 0.7, normal: 0.2, deep: 0.1 }],
  ['all normal (Sonnet)', { quick: 0, normal: 1, deep: 0 }],
  ['all deep (Opus)', { quick: 0, normal: 0, deep: 1 }],
];

const usd = (x: number) => `$${x.toFixed(x < 0.01 ? 5 : 3)}`;
const dur = (h: number) => (h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`);

console.log(
  `Dry run: wallet $${ledger.startUsd}, hibernate below $${ledger.hibernateBelowUsd}, daily cap $${ledger.dailyCapUsd}, a moment every ${process.env.THINK_INTERVAL_S ?? 60}s. No network.\n`,
);
for (const [label, mix] of MIXES) {
  const r = await runDryRun({ ledger, mix, thinkIntervalS: Number(process.env.THINK_INTERVAL_S ?? 60), maxDays: 60 });
  const n = r.moments.quick + r.moments.normal + r.moments.deep;
  const per = (m: 'quick' | 'normal' | 'deep') => (r.moments[m] ? usd(r.momentCost[m] / r.moments[m]) : '–');
  console.log(`■ ${label}`);
  console.log(
    `  ${n} moments (quick ${r.moments.quick} · normal ${r.moments.normal} · deep ${r.moments.deep}), ${r.reflections} reflections`,
  );
  console.log(
    `  per moment: quick ${per('quick')} · normal ${per('normal')} · deep ${per('deep')}   birth ${usd(r.birthCost)}   reflection ${r.reflections ? usd(r.reflectionCost / r.reflections) : '–'}`,
  );
  console.log(
    `  ${r.hibernated ? `hibernated after ${dur(r.simulatedHours)}` : `still awake after ${dur(r.simulatedHours)}`} · spent ${usd(r.totalSpent)} · final balance ${usd(r.finalBalance)} · prompt cache warm on ${Math.round(r.cacheWarmRatio * 100)}% of calls${r.daysCapped ? ` · hit the daily cap on ${r.daysCapped} day(s)` : ''}`,
  );
}
console.log(
  '\nToken shapes are estimates (scripts/lib/dry-run-core.ts TOKEN_PROFILE). After a real hour, compare with `npm run live:watch`.',
);
