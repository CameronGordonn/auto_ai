// npm run live:watch — read-only view of what the being has spent, to compare with the Anthropic console.
//   npm run live:watch                 # refresh every 10s
//   npm run live:watch -- --once       # print once
//   npm run live:watch -- --interval=30
import 'dotenv/config';
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { summarize, type LedgerRow } from './lib/spend.js';

const args = process.argv.slice(2);
const once = args.includes('--once');
const interval = Number(args.find((a) => a.startsWith('--interval='))?.split('=')[1] ?? 10);
const dbPath = args.find((a) => !a.startsWith('--')) ?? process.env.DB_PATH ?? 'data/world.db';

if (!existsSync(dbPath)) {
  console.error(`No database at ${dbPath}. Start the server first, or pass DB_PATH.`);
  process.exit(1);
}

function render(db: Database.Database): string {
  const rows = db.prepare('SELECT at, kind, amount, detail FROM ledger ORDER BY id').all() as LedgerRow[];
  const s = summarize(rows);
  const events = db.prepare('SELECT at, type, text FROM events ORDER BY id DESC LIMIT 5').all() as Array<{
    at: number;
    type: string;
    text: string;
  }>;
  const agentRow = db.prepare("SELECT value FROM kv WHERE key = 'agent'").get() as { value: string } | undefined;
  const agent = agentRow ? JSON.parse(agentRow.value) : null;
  const usd = (x: number, d = 4) => `$${x.toFixed(d)}`;
  const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const lines = [
    `The Hamlet: spend watch · ${dbPath} · ${new Date().toLocaleString()}`,
    agent ? `being: ${agent.identity?.name || '(unborn)'} · ${agent.mode} · thinking ${agent.thinkingMode}` : 'being: (none yet)',
    '',
    `balance ${usd(s.balance, 2)}   spent today ${usd(s.spentToday)}   spent total ${usd(s.spent)}   income ${usd(s.income, 2)}`,
    `calls ${s.calls}   avg per call ${usd(s.avgPerCall, 5)}   running ${s.hoursRunning.toFixed(2)} h`,
    `projected burn/day: last hour × 24 = ${usd(s.burnPerDayLastHour, 3)}   since first call = ${usd(s.burnPerDayOverall, 3)}`,
    `tokens: input ${k(s.tokens.in)} · output ${k(s.tokens.out)} · cache read ${k(s.tokens.cr)} · cache write ${k(s.tokens.cw)} · cache hit ${(s.cacheHitRatio * 100).toFixed(0)}% of prompt tokens`,
    '',
    'by model:  ' + ([...s.byModel].map(([m, e]) => `${m} ${e.calls}× ${usd(e.cost)}`).join('   ') || '–'),
    'by mode:   ' + ([...s.byMode].map(([m, e]) => `${m} ${e.calls}× ${usd(e.cost)}`).join('   ') || '–'),
    '',
    'last events:',
    ...events.map((e) => `  ${time(e.at)} ${e.type.padEnd(9)} ${e.text.replace(/\s+/g, ' ').slice(0, 110)}`),
    '',
    'Compare with the Usage page in the Anthropic Console (filter to this API key). The console lags a few minutes, so small gaps are normal.',
  ];
  return lines.join('\n');
}

const open = () => new Database(dbPath, { readonly: true, fileMustExist: true });
if (once) {
  const db = open();
  console.log(render(db));
  db.close();
} else {
  const tick = () => {
    const db = open();
    try {
      process.stdout.write('\x1b[2J\x1b[H' + render(db) + `\n\n(refreshing every ${interval}s · Ctrl+C to stop)\n`);
    } finally {
      db.close();
    }
  };
  tick();
  setInterval(tick, interval * 1000);
}
