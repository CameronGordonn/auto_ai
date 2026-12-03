// The proof that keying state by being (#186) changed nothing for Murmel: on a fixed, seeded world the mock brain
// lives a few hundred moments, and every request it sends the model (system prompt, perception, tool definitions,
// thinking mode), the world snapshot and the public routes' JSON must match what main produced before the refactor.
// The file snapshot was written on main; a refactor that moves a byte of any of them fails here.
// To update: when a prompt, tool, route or world change is intended, regenerate with
//   npx vitest run tests/being-golden.test.ts -u
// and review the fixture diff. A mismatch diff shows the request line (its index and mode, e.g. "think system=...")
// in requests.txt, or the route path in routes.json, that differs.
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../server/src/app';
import type { Decider } from '../server/src/brain/loop';
import { MockProvider } from '../server/src/llm/mock';
import type { DecideRequest, Decision } from '../server/src/llm/provider';

// The world reads local time (dayPhase, season, day keys), so the process zone is pinned: the fixtures are the same everywhere.
process.env.TZ = 'UTC';

const T0 = Date.UTC(2027, 0, 10, 9);
const MOMENTS = 300;
const ROUTES = [
  '/api/journal',
  '/api/review',
  '/api/replay',
  '/api/digest',
  '/api/wallet',
  '/api/mind',
  '/api/artifacts',
  '/api/releases',
  '/api/abilities',
  '/api/projects',
  '/api/social',
  '/api/visitors',
];

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

class Recorder implements Decider {
  inner = new MockProvider(9);
  requests: string[] = [];
  async decide(req: DecideRequest): Promise<Decision> {
    this.requests.push(`${req.mode} system=${sha(req.system)} perception=${sha(req.perception)} tools=${sha(JSON.stringify(req.tools))}`);
    return this.inner.decide(req);
  }
}

/** A small seeded generator in place of Math.random, so the weather seed and every choice repeat exactly. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('a seeded world gives byte-identical prompts, tools and public JSON (#186)', () => {
  let app: App;
  let base = '';
  const recorder = new Recorder();
  let now = T0;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.spyOn(Math, 'random').mockImplementation(seeded(186));
    app = createApp(
      {
        DB_PATH: ':memory:',
        ADMIN_TOKEN: 'a-long-enough-keeper-token',
        BRAIN_ALL: 'mock',
        STATIC_DIR: 'no-such-dir',
        TZ_NAME: 'UTC',
        THINK_INTERVAL_S: '1',
        IDLE_MAX_INTERVAL_S: '4',
      },
      { decider: recorder },
    );
    for (let i = 0; i < MOMENTS; i++) {
      vi.setSystemTime(now);
      await app.brain.step(now);
      for (let k = 0; k < 8; k++) {
        now += 250;
        app.world.tick(250, now);
      }
    }
    vi.setSystemTime(now);
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => app.server.close(() => r()));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('every request the brain sent the model', async () => {
    expect(recorder.requests.length).toBeGreaterThan(100);
    await expect(recorder.requests.join('\n') + '\n').toMatchFileSnapshot('fixtures/being-golden/requests.txt');
  });

  it('the world snapshot and the public routes', async () => {
    const out: Record<string, unknown> = { snapshot: JSON.parse(JSON.stringify(app.world.snapshot(now))) };
    for (const path of ROUTES) {
      const res = await fetch(base + path);
      out[path] = { status: res.status, body: await res.text() };
    }
    await expect(JSON.stringify(out, null, 1) + '\n').toMatchFileSnapshot('fixtures/being-golden/routes.json');
  });
});
