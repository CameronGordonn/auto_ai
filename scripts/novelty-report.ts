// npx tsx scripts/novelty-report.ts <path-to-world.db> [--days 7] [--being murmel]
// Per day, from a database snapshot (e.g. the newest file in ~/hamlet-backups/): lexical novelty, and persistence (the
// longest run of consecutive entries sharing a content word, and how many runs of 3 or more). Report-only: novelty sees
// only near-verbatim loops. Opens the file read-only. Prints counts and means, plus the persisting WORD for the being's
// own journal only (public on the site); thoughts get counts only. Never a sentence of what was written (rule 6).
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
