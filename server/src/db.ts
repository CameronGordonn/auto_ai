import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { MURMEL, isBeingId, type BeingId } from '../../shared/beings.js';
import type { WorldEvent } from '../../shared/types.js';

export type DB = Database.Database;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, type TEXT NOT NULL, actor TEXT NOT NULL,
      text TEXT NOT NULL, data TEXT
    );
    CREATE INDEX IF NOT EXISTS events_at ON events(at);
    CREATE TABLE IF NOT EXISTS hidden_events (id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      importance REAL NOT NULL, last_accessed INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, text TEXT NOT NULL
    );
  `);
  ownedByBeing(db, 'memories');
  ownedByBeing(db, 'journal');
  ownedByBeing(db, 'events'); // #187: which being an event is about, so each brain perceives only its own

  retirableMemories(db);
  indexMemories(db);
  return db;
}

/**
 * Marks whose a row is (#186): a `being` column, set on every row from before beings had ids to Murmel, whose they are.
 * Adding the column is the whole migration: no row is rewritten or removed, and running it again changes nothing.
 * New rows written without a being are Murmel's, as before.
 */
export function ownedByBeing(db: DB, table: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'being')) db.exec(`ALTER TABLE ${table} ADD COLUMN being TEXT NOT NULL DEFAULT '${MURMEL}'`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${table}_being ON ${table} (being)`);
}

/**
 * The SQL condition for one being's rows: `being = '<id>'`. The id is checked first, so it can never carry SQL.
 */
export function ofBeing(being: BeingId): string {
  if (!isBeingId(being)) throw new Error(`not a being id: ${JSON.stringify(being)}`);
  return `being = '${being}'`;
}

/**
 * A memory its nightly tidy retired (#191) stays in the table, marked with when and why; recall leaves it out.
 * Older worlds get the two columns added on start.
 */
function retirableMemories(db: DB): void {
  const cols = new Set((db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>).map((c) => c.name));
  if (!cols.has('retired_at')) db.exec('ALTER TABLE memories ADD COLUMN retired_at INTEGER');
  if (!cols.has('retired_why')) db.exec('ALTER TABLE memories ADD COLUMN retired_why TEXT');
}

/** The name of one being's full-text index of memories (#187): Murmel's is `memories_fts`, as before. */
export function memoryIndex(being: BeingId = MURMEL): string {
  if (!isBeingId(being)) throw new Error(`not a being id: ${JSON.stringify(being)}`);
  return being === MURMEL ? 'memories_fts' : `memories_fts_${being.replace(/-/g, '_')}`;
}

/**
 * A full-text index of one being's memories, so recall can match "waves" to "wave" and weigh rare words over common ones
 * (#167). It reads its text from `memories` and triggers keep it in step; only a change of id or text touches it, not
 * each recall. Each being has its own (#187), so BM25's word weights come from its own memories alone: another being
 * remembering things never changes what it recalls. Triggers from before that indexed every row are replaced.
 * A world from before the index (or one whose index fell out of step) has it built from its memories on start.
 */
export function indexMemories(db: DB, being: BeingId = MURMEL): void {
  const t = memoryIndex(being);
  const mine = ofBeing(being);
  for (const name of [`${t}_insert`, `${t}_delete`, `${t}_update`]) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string } | undefined;
    if (row && !/\bWHEN\b/i.test(row.sql)) db.exec(`DROP TRIGGER ${name}`);
  }
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS ${t} USING fts5(
      text, content='memories', content_rowid='id', tokenize='porter unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS ${t}_insert AFTER INSERT ON memories WHEN new.${mine} BEGIN
      INSERT INTO ${t} (rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS ${t}_delete AFTER DELETE ON memories WHEN old.${mine} BEGIN
      INSERT INTO ${t} (${t}, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS ${t}_update AFTER UPDATE OF id, text ON memories WHEN old.${mine} BEGIN
      INSERT INTO ${t} (${t}, rowid, text) VALUES ('delete', old.id, old.text);
      INSERT INTO ${t} (rowid, text) VALUES (new.id, new.text);
    END;
  `);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  if (count(`SELECT count(*) AS n FROM ${t}_docsize`) !== count(`SELECT count(*) AS n FROM memories WHERE ${mine}`)) {
    // Its own rows only: FTS5's 'rebuild' would read every being's from the content table.
    db.exec(`INSERT INTO ${t} (${t}) VALUES ('delete-all')`);
    db.exec(`INSERT INTO ${t} (rowid, text) SELECT id, text FROM memories WHERE ${mine}`);
  }
}

/**
 * A being's own kv key (#186). Murmel keeps the plain key it had before beings had ids, so an older world and its
 * backups read the same; any later being's key has its id after a colon.
 */
export const keyOf = (being: BeingId, key: string): string => (being === MURMEL ? key : `${key}:${being}`);

export function kvGet<T>(db: DB, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export function kvSet(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}

/** An event is Murmel's unless it names another being (#187). Murmel's carry no `being`, as before. */
export const eventBeing = (e: Pick<WorldEvent, 'being'>): BeingId => e.being ?? MURMEL;

export function insertEvent(db: DB, e: Omit<WorldEvent, 'id'>): WorldEvent {
  const being = eventBeing(e);
  if (!isBeingId(being)) throw new Error(`not a being id: ${JSON.stringify(being)}`);
  const info = db
    .prepare('INSERT INTO events (at, type, actor, text, data, being) VALUES (?, ?, ?, ?, ?, ?)')
    .run(e.at, e.type, e.actor, e.text, e.data ? JSON.stringify(e.data) : null, being);
  const { being: _b, ...rest } = e;
  return { ...rest, id: Number(info.lastInsertRowid), ...(being === MURMEL ? {} : { being }) };
}

/**
 * The newest `limit` events after `sinceId`, oldest first. With `being`, only that being's (#187): what one brain
 * perceives, so another being's doings never reach it before #188 decides how they should.
 */
export function recentEvents(db: DB, limit: number, sinceId = 0, being?: BeingId): WorldEvent[] {
  const rows = db
    .prepare(`SELECT * FROM events WHERE id > ?${being === undefined ? '' : ` AND ${ofBeing(being)}`} ORDER BY id DESC LIMIT ?`)
    .all(sinceId, limit) as Array<{
    id: number;
    at: number;
    type: string;
    actor: string;
    text: string;
    data: string | null;
    being: string;
  }>;
  return rows.reverse().map((r) => ({
    id: r.id,
    at: r.at,
    type: r.type as WorldEvent['type'],
    actor: r.actor as WorldEvent['actor'],
    text: r.text,
    data: r.data ? JSON.parse(r.data) : undefined,
    ...(r.being === MURMEL ? {} : { being: r.being }),
  }));
}
