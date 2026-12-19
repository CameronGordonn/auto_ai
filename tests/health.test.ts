import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CALLS_FAILING_MS, callFailure, type Decider } from '../server/src/brain/loop';
import { Router } from '../server/src/llm/router';
import { createApp, type App } from '../server/src/app';
import { health, loopStallMs, MIN_LOOP_STALL_MS } from '../server/src/routes/public';
import type { DB } from '../server/src/db';

const FIELDS = ['asleep', 'db', 'hibernating', 'loopAgeS', 'ok', 'thinking', 'version'];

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
    expect(h.body).toEqual({ ok: false, version: 'v', db: false, loopAgeS: 0, thinking: 'ok', hibernating: false, asleep: false });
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

// #390: from 17 Dec 2026 every model call failed (a refused API key) for over a day, while /healthz said ok.
describe('a brain whose every model call fails', () => {
  const now = 1_000_000_000_000;
  const db = { prepare: () => ({ get: () => ({ one: 1 }) }) } as unknown as DB;

  it('is healthy for a short run of failures, then 503 with thinking "failing", and never says why', () => {
    const ok = health(
      db,
      { lastTickAt: now, failingSince: now - CALLS_FAILING_MS + 1000, lastFailedAt: now },
      'awake',
      'v',
      MIN_LOOP_STALL_MS,
      now,
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, thinking: 'ok' });
    expect(ok.body).not.toHaveProperty('failingForS');
    // One failure, then hours with no call (asleep, or at the cap): not "failing", or a passing 529 opens a site-down issue.
    const once = health(
      db,
      { lastTickAt: now, failingSince: now - 6 * 3_600_000, lastFailedAt: now - 6 * 3_600_000 },
      'sleeping',
      'v',
      MIN_LOOP_STALL_MS,
      now,
    );
    expect(once.body).toMatchObject({ ok: true, thinking: 'ok' });
    const bad = health(
      db,
      { lastTickAt: now, failingSince: now - CALLS_FAILING_MS, lastFailedAt: now },
      'awake',
      'v',
      MIN_LOOP_STALL_MS,
      now,
    );
    expect(bad.status).toBe(503);
    expect(bad.body).toEqual({
      ok: false,
      version: 'v',
      db: true,
      loopAgeS: 0,
      thinking: 'failing',
      failingForS: CALLS_FAILING_MS / 1000,
      hibernating: false,
      asleep: false,
    });
    expect(health(db, { lastTickAt: now, failingSince: null }, 'awake', 'v', MIN_LOOP_STALL_MS, now).body.thinking).toBe('ok');
  });

  it('sorts a failure by its status only', () => {
    const err = (status: number, message = '', type?: string) =>
      Object.assign(new Error(message), { status, ...(type ? { error: { error: { type } } } : {}) });
    expect(callFailure(err(401, 'invalid x-api-key'))).toBe('auth');
    expect(callFailure(err(403))).toBe('auth');
    expect(callFailure(err(529, 'Overloaded'))).toBe('busy');
    expect(callFailure(err(429))).toBe('busy');
    expect(callFailure(err(400, 'Your credit balance is too low', 'invalid_request_error'))).toBe('billing');
    expect(callFailure(err(400, 'messages: too long', 'invalid_request_error'))).toBe('other');
    expect(callFailure(new Error('fetch failed'))).toBe('other');
    expect(callFailure(null)).toBe('other');
  });

  it('over a running app: notes the run, alerts the keeper once after 15 minutes, and a working call clears it', async () => {
    const sent: Array<{ title: string; message: string; priority: number }> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('{}', { status: 200 });
    });
    const mock = new Router({ BRAIN_ALL: 'mock' });
    let refuse = false;
    const decider: Decider = {
      decide: async (req) => {
        if (refuse) throw Object.assign(new Error('401 {"type":"error","error":{"type":"authentication_error"}}'), { status: 401 });
        return mock.decide(req);
      },
    };
    const app = createApp(
      { DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', NTFY_TOPIC: 'test-topic-long-enough-1234' },
      { decider },
    );
    try {
      const t0 = Date.now();
      await app.brain.step(t0); // born, thinking fine
      expect(app.brain.failingSince).toBeNull();
      expect(app.brain.lastCallOkAt).toBe(t0);
      refuse = true;
      let t = t0;
      while (t < t0 + 31 * 60_000) await app.brain.step((t += 60_000));
      expect(app.brain.lastFailure).toBe('auth');
      expect(app.brain.failingSince).not.toBeNull();
      expect(health(app.db, app.brain, 'awake', 'v', MIN_LOOP_STALL_MS, t).body).toMatchObject({ ok: false, thinking: 'failing' });
      const alerts = sent.filter((m) => m.title.endsWith("can't think"));
      expect(alerts).toHaveLength(1); // once per run, however long it lasts
      expect(alerts[0].priority).toBe(5);
      expect(alerts[0].message).toMatch(/^The API key was refused: make a new one/);
      expect(alerts[0].message).not.toMatch(/authentication_error|x-api-key/);
      refuse = false;
      while (app.brain.failingSince !== null && t < t0 + 60 * 60_000) await app.brain.step((t += 60_000));
      expect(app.brain.failingSince).toBeNull();
      expect(app.brain.lastFailure).toBeNull();
      expect(health(app.db, app.brain, 'awake', 'v', MIN_LOOP_STALL_MS, t).body).toMatchObject({ ok: true, thinking: 'ok' });
    } finally {
      vi.unstubAllGlobals();
      app.db.close();
    }
  });
});
