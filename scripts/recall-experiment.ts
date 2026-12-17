// Does recall feed itself (#353)? Simulates many consecutive moments of recall over a world snapshot, under today's
// scoring and two alternatives, and prints how much consecutive recalls overlap and how concentrated they are.
//   npx tsx scripts/recall-experiment.ts <path-to-world.db> [--being murmel] [--moments 200] [--step-min 3] [--k 8] [--window 3]
// The snapshot is copied to a temporary file first and only the copy is opened; the source is never written.
// Prints numbers only, never memory or event text.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBeingId, MURMEL } from '../shared/beings.js';
import { LOCATIONS } from '../shared/map.js';
import type { AgentState } from '../shared/types.js';
import { Memory } from '../server/src/brain/memory.js';
import { keyOf, kvGet, ofBeing, openDb } from '../server/src/db.js';
import { driftingQueries, simulate, summarize, VARIANTS } from './lib/recall-sim.js';

const args = process.argv.slice(2);
const flag = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const source = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const being = flag('being', MURMEL);
const moments = Number(flag('moments', '200'));
const stepMs = Number(flag('step-min', '3')) * 60_000;
const k = Number(flag('k', '8'));
const window = Number(flag('window', '3')); // how many of its own recent events join each query; 0 for a constant query
if (!source || !existsSync(source) || !isBeingId(being) || !(moments > 1) || !(stepMs > 0) || !(k > 0) || !(window >= 0)) {
  console.error(
    'usage: tsx scripts/recall-experiment.ts <path-to-world.db> [--being murmel] [--moments 200] [--step-min 3] [--k 8] [--window 3]',
  );
  process.exit(2);
}

// The being's own doings only (never visitors' or another being's words), as its recent tool results feed the loop's query.
const OWN_TYPES = ['arrived', 'action', 'ate', 'picked_up', 'planted', 'woke'];

const dir = mkdtempSync(join(tmpdir(), 'recall-experiment-'));
try {
  const copy = join(dir, 'world.db');
  copyFileSync(source, copy);
  for (const ext of ['-wal', '-shm']) if (existsSync(source + ext)) copyFileSync(source + ext, copy + ext);
  const db = openDb(copy);
  const memory = new Memory(db, being);
  const agent = kvGet<AgentState>(db, keyOf(being, 'agent'));
  const place = LOCATIONS.find((l) => l.id === agent?.locationId)?.name ?? agent?.locationId ?? '';
  const events = (
    db
      .prepare(
        `SELECT text FROM events WHERE ${ofBeing(being)} AND actor = 'agent' AND type IN (${OWN_TYPES.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 60`,
      )
      .all(...OWN_TYPES) as Array<{ text: string }>
  )
    .map((e) => e.text)
    .reverse();
  const latest = db.prepare(`SELECT MAX(at) AS a, MAX(last_accessed) AS l FROM memories WHERE ${ofBeing(being)}`).get() as {
    a: number | null;
    l: number | null;
  };
  const start = Math.max(latest.a ?? 0, latest.l ?? 0) + 60_000; // a minute after its last memory was made or recalled
  const candidates = memory.strongest(Number.MAX_SAFE_INTEGER, start).length;
  const queries = driftingQueries(place, agent?.goal ?? '', events, moments, window);

  console.log(
    `being ${being}: ${candidates} candidate memories, ${events.length} own events for the query, ${moments} moments ${stepMs / 60_000} min apart, k=${k}, ${window} own events per query\n`,
  );
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  console.log('| variant | mean consecutive Jaccard | distinct recalled | top-10 share | Gini (recalled) | mean relevance |');
  console.log('|---|---|---|---|---|---|');
  for (const v of VARIANTS) {
    const s = summarize(simulate(memory, queries, v, { k, start, stepMs }));
    console.log(
      `| ${v.name} | ${s.meanJaccard.toFixed(3)} | ${s.distinct} | ${pct(s.top10Share)} | ${s.gini.toFixed(3)} | ${s.meanRelevance.toFixed(3)} |`,
    );
  }
  db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
