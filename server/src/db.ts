import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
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
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      importance REAL NOT NULL, last_accessed INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, text TEXT NOT NULL
    );
  `);
  return db;
}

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

export function insertEvent(db: DB, e: Omit<WorldEvent, 'id'>): WorldEvent {
  const info = db
    .prepare('INSERT INTO events (at, type, actor, text, data) VALUES (?, ?, ?, ?, ?)')
    .run(e.at, e.type, e.actor, e.text, e.data ? JSON.stringify(e.data) : null);
  return { ...e, id: Number(info.lastInsertRowid) };
}

export function recentEvents(db: DB, limit: number, sinceId = 0): WorldEvent[] {
  const rows = db.prepare('SELECT * FROM events WHERE id > ? ORDER BY id DESC LIMIT ?').all(sinceId, limit) as Array<{
    id: number;
    at: number;
    type: string;
    actor: string;
    text: string;
    data: string | null;
  }>;
  return rows.reverse().map((r) => ({
    id: r.id,
    at: r.at,
    type: r.type as WorldEvent['type'],
    actor: r.actor as WorldEvent['actor'],
    text: r.text,
    data: r.data ? JSON.parse(r.data) : undefined,
  }));
}
