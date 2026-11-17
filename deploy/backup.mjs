// Consistent online backup of the world database (safe while the server is running, WAL included).
// Runs inside the container: node deploy/backup.mjs [backupDir] [keep]
import Database from 'better-sqlite3';
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const src = process.env.DB_PATH ?? 'data/world.db';
const dir = process.argv[2] ?? process.env.BACKUP_DIR ?? 'backups';
const keep = Number(process.argv[3] ?? process.env.BACKUP_KEEP ?? 14);

mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
const out = join(dir, `world-${stamp}.db`);

const db = new Database(src, { readonly: true, fileMustExist: true });
try {
  await db.backup(out);
} finally {
  db.close();
}

// Make the copy a single self-contained file (no -wal/-shm), then verify it before trusting it.
const check = new Database(out);
check.pragma('journal_mode = DELETE');
const ok = check.pragma('integrity_check', { simple: true });
check.close();
if (ok !== 'ok') {
  unlinkSync(out);
  console.error(`[backup] integrity check failed (${ok}); removed ${out}`);
  process.exit(1);
}

const old = readdirSync(dir)
  .filter((f) => /^world-.*\.db$/.test(f))
  .sort()
  .reverse()
  .slice(keep);
for (const f of old) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      unlinkSync(join(dir, f + suffix));
    } catch {
      /* sidecar not present */
    }
  }
}
console.log(`[backup] wrote ${out}; kept ${keep}, removed ${old.length}`);
