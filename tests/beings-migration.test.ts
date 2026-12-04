// Keying state by being (#186): a world saved before beings had ids opens with every row Murmel's, nothing lost or
// changed, and opening it again changes nothing more.
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MURMEL, isBeingId } from '../shared/beings';
import { Memory } from '../server/src/brain/memory';
import { Traces } from '../server/src/brain/traces';
import { kvGet, kvSet, openDb, type DB } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { beingKey, World } from '../server/src/world/world';

const T0 = new Date(2026, 10, 20, 9, 0, 0).getTime();
const dir = mkdtempSync(join(tmpdir(), 'beings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OWNED = ['memories', 'journal', 'ledger', 'moments', 'projects'];

/** A world.db as a backup from before #186 has it: the tables as they were, with a life's worth of rows. */
function oldWorld(path: string): void {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, actor TEXT NOT NULL, text TEXT NOT NULL, data TEXT);
    CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      importance REAL NOT NULL, last_accessed INTEGER NOT NULL, retired_at INTEGER, retired_why TEXT);
    CREATE TABLE journal (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE moments (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL, model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL,
      cost_usd REAL NOT NULL, thought TEXT NOT NULL, calls TEXT NOT NULL, failed INTEGER NOT NULL);
    CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, steps TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER, reason TEXT);
  `);
  for (let i = 0; i < 10; i++) {
    db.prepare('INSERT INTO memories (at, kind, text, importance, last_accessed) VALUES (?, ?, ?, ?, ?)').run(
      T0 + i,
      'observation',
      `the tide ${i}`,
      5,
      T0 + i,
    );
    db.prepare('INSERT INTO journal (at, text) VALUES (?, ?)').run(T0 + i, `Day ${i}: the light changed.`);
    db.prepare('INSERT INTO ledger (at, kind, amount, detail) VALUES (?, ?, ?, ?)').run(
      T0 + i,
      i ? 'spend' : 'start',
      i ? -0.01 : 50,
      `call ${i}`,
    );
    db.prepare(
      'INSERT INTO moments (at, kind, mode, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, thought, calls, failed) VALUES (?, ?, ?, ?, 1, 1, 0, 0, 0.01, ?, ?, 0)',
    ).run(T0 + i, 'think', 'quick', 'claude-haiku-5-5', `thought ${i}`, '[]');
  }
  db.prepare('INSERT INTO projects (title, steps, status, started_at) VALUES (?, ?, ?, ?)').run('A shell garden', '[]', 'open', T0);
  db.close();
}

/** Every owned table's rows, without the being column, so they can be compared with the old ones. */
function rows(db: DB): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const t of OWNED)
    out[t] = (db.prepare(`SELECT * FROM ${t} ORDER BY id`).all() as Array<Record<string, unknown>>).map(({ being: _, ...r }) => r);
  return out;
}

/** Opens a world as the server does: the database, then each part that keeps rows of its own. */
function open(path: string): { db: DB; world: World } {
  const db = openDb(path);
  const world = new World(db, T0);
  new Memory(db);
  new Ledger(db, { startUsd: 50, dailyCapUsd: 3, hibernateBelowUsd: 0.5, localUsdPerMTok: 0 }, T0);
  new Traces(db);
  return { db, world };
}

describe('a world from before beings had ids (#186)', () => {
  it('opens with every row and its state as Murmel, nothing lost, and opening again changes nothing', () => {
    const path = join(dir, 'world.db');
    oldWorld(path);
    const raw = new Database(path);
    const before = rows(raw);
    raw.close();

    // Its state as it was saved: Murmel, under the key it had.
    const first = new World(openDb(path), T0);
    const agent = structuredClone(first.agent);
    first.agent.identity.name = 'Ilo';
    first.save();

    const { db, world } = open(path);
    expect([...world.beings.keys()]).toEqual([MURMEL]);
    expect(world.agent).toBe(world.beings.get(MURMEL));
    expect(world.agent.identity.name).toBe('Ilo');
    expect({ ...world.agent, identity: { ...world.agent.identity, name: agent.identity.name } }).toEqual(agent);
    expect(kvGet(db, 'agent')).toEqual(world.agent); // the old key, so backups and their readers see the same
    for (const t of OWNED) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${t} WHERE being = ?`).get(MURMEL), t).toEqual({ n: before[t].length });
      expect(db.prepare(`SELECT count(*) AS n FROM ${t} WHERE being IS NOT ?`).get(MURMEL), t).toEqual({ n: 0 });
    }
    expect(rows(db)).toEqual(before);
    db.close();

    // Idempotent: a second start adds no column, rewrites no row and loses none.
    const again = open(path);
    expect(rows(again.db)).toEqual(before);
    for (const t of OWNED) {
      const cols = (again.db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).filter((c) => c.name === 'being');
      expect(cols, t).toHaveLength(1);
    }
    again.db.close();
  });

  it('a new row written without a being is Murmel, as before', () => {
    const db = openDb(':memory:');
    const memory = new Memory(db);
    memory.add('observation', 'a shell', 4, T0);
    expect(db.prepare('SELECT being FROM memories').get()).toEqual({ being: MURMEL });
  });

  it('keeps each being in the map under its own key, Murmel under the old one', () => {
    expect(beingKey(MURMEL)).toBe('agent');
    expect(beingKey('wren')).toBe('agent:wren');
    expect(isBeingId(MURMEL) && isBeingId('wren')).toBe(true);
    expect(isBeingId('Wren') || isBeingId('a b') || isBeingId("x'; --") || isBeingId('')).toBe(false);

    const db = openDb(':memory:');
    new World(db, T0).save();
    kvSet(db, 'beings', [MURMEL, 'wren']);
    const world = new World(db, T0);
    expect([...world.beings.keys()]).toEqual([MURMEL, 'wren']);
    world.beings.get('wren')!.identity.name = 'Wren';
    world.save();
    expect(kvGet<{ identity: { name: string } }>(db, 'agent:wren')?.identity.name).toBe('Wren');
    expect(kvGet<{ identity: { name: string } }>(db, 'agent')?.identity.name).not.toBe('Wren');
  });
});
