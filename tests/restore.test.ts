// Restore drill (#195): a backup taken by deploy/backup.mjs, restored by the steps in deploy/README.md
// ("Restoring"), boots into the same island. A backup nobody has restored is a hope.
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../server/src/app';

const ROOT = resolve(__dirname, '..');
const ENV = { ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', WALLET_START_USD: '5' };
const ROUTES = ['/api/review?days=7', '/api/mind', '/api/artifacts', '/api/wallet', '/api/journal', '/api/releases', '/api/abilities'];

/** Serves the app's routes without starting its clock, so nothing changes the world while it is compared. */
async function serve(app: App): Promise<string> {
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}
async function routes(base: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const path of ROUTES) {
    const res = await fetch(base + path);
    expect(res.status, path).toBe(200);
    const body = await res.json();
    if (path.startsWith('/api/review')) delete body.generatedAt; // the review says when it was made
    out[path] = body;
  }
  return out;
}
function counts(dbPath: string): Record<string, number> {
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
      name: string;
    }[];
    return Object.fromEntries(
      tables.map(({ name }) => [name, (db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n]),
    );
  } finally {
    db.close();
  }
}
async function close(app: App): Promise<void> {
  await new Promise<void>((r) => app.server.close(() => r()));
  app.db.close();
}

/**
 * deploy/README.md, "Restoring", with the container's /app/data as `dataDir`: with the server stopped, copy the backup
 * over world.db, and remove the old world's -wal and -shm files, which would otherwise be replayed onto it.
 */
function restore(backup: string, dataDir: string): void {
  copyFileSync(backup, join(dataDir, 'world.db'));
  rmSync(join(dataDir, 'world.db-wal'), { force: true });
  rmSync(join(dataDir, 'world.db-shm'), { force: true });
}

/** The world being replaced, with writes still in its -wal file, as a container stopped mid-life can leave it. */
function staleWorld(dataDir: string): void {
  const path = join(dataDir, 'world.db');
  const old = new Database(path);
  old.pragma('journal_mode = WAL');
  old.pragma('wal_autocheckpoint = 0');
  old.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const put = old.prepare('INSERT INTO kv VALUES (?, ?)');
  for (let i = 0; i < 50; i++) put.run(`stale-${i}`, 'x'.repeat(500));
  const wal = readFileSync(`${path}-wal`);
  old.close(); // closing checkpoints and deletes the -wal, so put it back
  writeFileSync(`${path}-wal`, wal);
  writeFileSync(`${path}-shm`, Buffer.alloc(32768));
}

describe('restore drill', () => {
  const root = mkdtempSync(join(tmpdir(), 'restore-'));
  const live = join(root, 'live', 'world.db');
  const backups = join(root, 'backups');
  let app: App;
  let backup = '';
  let before: Record<string, unknown> = {};
  let beforeCounts: Record<string, number> = {};

  beforeAll(async () => {
    app = createApp({ ...ENV, DB_PATH: live });
    // A few hours of the mock being living: born, moving, making, remembering, paying for its thoughts.
    let now = Date.now() - 86400_000;
    for (let i = 0; i < 300; i++) {
      await app.brain.step(now);
      for (let k = 0; k < 15; k++) {
        now += 2000;
        app.world.tick(2000, now);
      }
    }
    // And the rest of what a world holds: memories, a journal, works, the queue, the wallet, metrics, abilities.
    app.memory.add('event', 'The waves were loud against the eastern rocks.', 6);
    app.memory.addJournal('A quiet day. I listened to the waves.');
    const art = app.studio.create({
      kind: 'art',
      title: 'Tide Line',
      statement: 'Where the sea stops.',
      content: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      source: '{}',
    });
    const song = app.studio.create({
      kind: 'writing',
      title: 'Low Water',
      statement: 'A short poem.',
      content: 'The sea goes out.',
      source: 'poem',
    });
    expect(
      app.gateway.propose({ artifactId: art.id, channel: 'shop', title: 'Tide Line', description: 'A line of tide.', priceUsd: 6 }).ok,
    ).toBe(true);
    app.studio.setStatus(song.id, 'released');
    app.ledger.support(10, 'keeper top-up');
    app.ledger.credit(3.5, 'sale: Tide Line');
    app.metrics.bump('visits');
    expect(
      app.abilities.propose({ name: 'tide_clock', kind: 'request', description: 'A clock that shows the tide.', why: 'To know the sea.' })
        .ok,
    ).toBe(true);
    app.world.save();

    before = await routes(await serve(app));
    beforeCounts = counts(live);

    // The backup, by the same code the server runs (deploy/backup.sh runs this inside the container), while the
    // world is still open with recent writes in its WAL.
    const out = execFileSync(process.execPath, [join(ROOT, 'deploy/backup.mjs'), backups, '14'], {
      env: { ...process.env, DB_PATH: live },
      encoding: 'utf8',
    });
    expect(out).toMatch(/\[backup\] wrote .*world-[\d_-]+\.db/);
    backup = join(
      backups,
      readdirSync(backups).find((f) => /^world-.*\.db$/.test(f))!,
    );
    await close(app);
  }, 60_000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('takes a single self-contained file, with no -wal or -shm beside it', () => {
    expect(readdirSync(backups)).toEqual([backup.split(/[\\/]/).pop()]);
  });

  it('restores into a fresh folder and boots the same island: every table, and the public routes', async () => {
    expect(beforeCounts.memories).toBeGreaterThan(0);
    expect(beforeCounts.events).toBeGreaterThan(0);
    expect(beforeCounts.ledger).toBeGreaterThan(0);
    expect(beforeCounts.proposals).toBe(1);
    expect(beforeCounts.artifacts).toBeGreaterThanOrEqual(2);

    const data = join(root, 'restored');
    mkdirSync(data);
    staleWorld(data);
    restore(backup, data);

    const restored = createApp({ ...ENV, DB_PATH: join(data, 'world.db') });
    try {
      expect(await routes(await serve(restored))).toEqual(before);
      expect(restored.world.agent.identity).toEqual((before['/api/mind'] as { identity: unknown }).identity);
      expect(restored.memory.recall('wave', 5).some((m) => m.text.includes('eastern rocks'))).toBe(true);
    } finally {
      await close(restored);
    }
    expect(counts(join(data, 'world.db'))).toEqual(beforeCounts);
  });

  it('restores a simulated pre-#171 world (its memory index dropped from the backup): the index is rebuilt on start', async () => {
    const data = join(root, 'old');
    mkdirSync(data);
    restore(backup, data);
    const db = new Database(join(data, 'world.db'));
    db.exec(`DROP TRIGGER memories_fts_insert; DROP TRIGGER memories_fts_delete; DROP TRIGGER memories_fts_update;
             DROP TABLE memories_fts;`);
    db.close();
    expect(counts(join(data, 'world.db')).memories_fts).toBeUndefined();

    const restored = createApp({ ...ENV, DB_PATH: join(data, 'world.db') });
    try {
      expect(restored.memory.recall('wave', 5).some((m) => m.text.includes('eastern rocks'))).toBe(true);
      expect(await routes(await serve(restored))).toEqual(before);
    } finally {
      await close(restored);
    }
    // The rebuilt index stores its segments more compactly, so only its own bookkeeping tables differ.
    const inner = /^memories_fts_(data|idx)$/;
    const same = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).filter(([t]) => !inner.test(t)));
    expect(same(counts(join(data, 'world.db')))).toEqual(same(beforeCounts));
  });

  it('follows the steps written in deploy/README.md', () => {
    const readme = readFileSync(join(ROOT, 'deploy/README.md'), 'utf8');
    const steps = readme.split('### Restoring')[1]?.split('```')[1] ?? '';
    expect(steps).toContain('docker compose stop hamlet');
    expect(steps).toMatch(/docker compose cp backups\/world-\S+\.db hamlet:\/app\/data\/world\.db/);
    expect(steps).toContain('rm -f /app/data/world.db-wal /app/data/world.db-shm');
    expect(steps).toContain('docker compose start hamlet');
    expect(existsSync(join(ROOT, 'deploy/backup.sh'))).toBe(true);
    expect(readFileSync(join(ROOT, 'deploy/backup.sh'), 'utf8')).toContain('node deploy/backup.mjs');
  });
});
