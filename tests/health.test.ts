import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../server/src/app';
import { health, loopStallMs, MIN_LOOP_STALL_MS } from '../server/src/routes/public';
import type { DB } from '../server/src/db';

const FIELDS = ['asleep', 'db', 'hibernating', 'loopAgeS', 'ok', 'version'];

describe('GET /healthz', () => {
  let app: App;
  let base = '';
  beforeAll(async () => {
    app = createApp({
      DB_PATH: ':memory:',
      ADMIN_TOKEN: 'a-long-enough-keeper-token',
      BRAIN_ALL: 'mock',
      STATIC_DIR: 'no-such-dir',
      GIT_COMMIT: 'abcdef1234567890',
    });
    base = `http://127.0.0.1:${await app.start(0)}`;
  });
  afterAll(() => app.stop());

  it('is healthy on a running server, with its version and a fresh loop tick', async () => {
    await new Promise((r) => setTimeout(r, 400)); // at least one 250 ms tick
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, version: 'abcdef123456', db: true, hibernating: false, asleep: false });
    expect(body.loopAgeS).toBeLessThan(5);
  });

  it('shows nothing private: only its own fields, none of the visitors, the wallet or the keeper', async () => {
    app.world.emit({ type: 'chat', actor: 'visitor', text: 'my name is Zebulon Quint' });
    const res = await fetch(`${base}/healthz`);
    const text = await res.text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(FIELDS);
    expect(text).not.toMatch(/Zebulon|token|balance|127\.0\.0\.1/i);
  });

  it('says when it is asleep or hibernating, and is still healthy then (resting is fine)', async () => {
    const mode = app.world.agent.mode;
    app.world.agent.mode = 'sleeping';
    app.world.agent.sleepUntil = Date.now() + 3600_000; // or the running world wakes it on its next tick
    expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, asleep: true, hibernating: false });
    // The running loop (a tick every 250 ms) wakes a hibernating being whose wallet can pay: keep it unable to, or a
    // tick between here and the request wakes it.
    const broke = vi.spyOn(app.ledger, 'canThink').mockReturnValue({ ok: false, reason: 'hibernate' });
    try {
      app.world.agent.mode = 'hibernating';
      expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, asleep: false, hibernating: true });
    } finally {
      broke.mockRestore();
      app.world.agent.mode = mode;
    }
  });
});

describe('health()', () => {
  const now = 1_000_000_000_000;
  const db = { prepare: () => ({ get: () => ({ one: 1 }) }) } as unknown as DB;

  it('is 503 when the brain loop has not ticked for too long', () => {
    const stall = 25 * 60_000;
    expect(health(db, { lastTickAt: now - stall }, 'awake', 'v', stall, now).status).toBe(200);
    const h = health(db, { lastTickAt: now - stall - 1000 }, 'awake', 'v', stall, now);
    expect(h.status).toBe(503);
    expect(h.body).toMatchObject({ ok: false, db: true, loopAgeS: stall / 1000 + 1 });
  });

  it('allows a step of three model calls that each time out on every attempt, and never less than 20 minutes', () => {
    expect(loopStallMs({})).toBe(MIN_LOOP_STALL_MS); // 3 × 2 attempts × 180 s + 2 min = 20 min
    expect(loopStallMs({ ANTHROPIC_TIMEOUT_S: '300', ANTHROPIC_MAX_RETRIES: '2' })).toBe((3 * 3 * 300 + 120) * 1000);
    expect(loopStallMs({ ANTHROPIC_TIMEOUT_S: '30', ANTHROPIC_MAX_RETRIES: '0' })).toBe(MIN_LOOP_STALL_MS);
  });

  it('is 503 when the database fails, and says so without the error', () => {
    const broken = {
      prepare: () => {
        throw new Error('SQLITE_CORRUPT: database disk image is malformed at /app/data/world.db');
      },
    } as unknown as DB;
    const h = health(broken, { lastTickAt: now }, 'awake', 'v', MIN_LOOP_STALL_MS, now);
    expect(h.status).toBe(503);
    expect(h.body).toEqual({ ok: false, version: 'v', db: false, loopAgeS: 0, hibernating: false, asleep: false });
  });

  it('is 503 on a closed database', () => {
    const app = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    app.db.close();
    expect(health(app.db, app.brain, 'awake', 'v').status).toBe(503);
  });

  it('counts a step while asleep as a tick: the loop, not the last action', async () => {
    const app = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    app.world.agent.mode = 'sleeping';
    app.world.agent.sleepUntil = now + 3600_000;
    await app.brain.step(now);
    expect(app.brain.lastTickAt).toBe(now);
    expect(health(app.db, app.brain, app.world.agent.mode, 'v', MIN_LOOP_STALL_MS, now + 60_000).body).toMatchObject({
      ok: true,
      loopAgeS: 60,
      asleep: true,
    });
    app.db.close();
  });
});
