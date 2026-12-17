// npx tsx scripts/novelty-report.ts <path-to-world.db> [--days 7] [--being murmel]
// Scores how much a being repeats itself, per day, from a database snapshot (e.g. the newest file in ~/hamlet-backups/).
// Opens the file read-only and prints counts and means only: never a word of what was written (rule 6).
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { noveltyReport, renderNoveltyReport } from './lib/novelty.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { days: { type: 'string', default: '7' }, being: { type: 'string', default: 'murmel' } },
});
const path = positionals[0];
const days = Number(values.days);
if (!path || !Number.isInteger(days) || days < 1 || days > 90) {
  console.error('usage: tsx scripts/novelty-report.ts <path-to-world.db> [--days 7] [--being murmel]');
  process.exit(1);
}
if (!existsSync(path)) {
  console.error(`No database at ${path}.`);
  process.exit(1);
}

const db = new Database(path, { readonly: true, fileMustExist: true });
try {
  console.log(renderNoveltyReport(noveltyReport(db, { days, being: values.being! })));
} finally {
  db.close();
}
