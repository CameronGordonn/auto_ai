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

const line = (mode: string, system: string, perception: string, tools: unknown) =>
  `${mode} system=${sha(system)} perception=${sha(perception)} tools=${sha(JSON.stringify(tools))}`;

class Recorder implements Decider {
  inner = new MockProvider(9);
  requests: string[] = [];
  /** Each request as it would read with what #188 adds while the beings are near taken out (see withoutMeeting). */
  apart: string[] = [];
  /** Whether each request carried anything of the meeting. */
  near: boolean[] = [];
  async decide(req: DecideRequest): Promise<Decision> {
    this.requests.push(line(req.mode, req.system, req.perception, req.tools));
    const apart = withoutMeeting(req.perception);
    this.apart.push(line(req.mode, req.system, apart, req.tools));
    this.near.push(apart !== req.perception);
    return this.inner.decide(req);
  }
}

/**
 * A perception with every line #188 adds while two beings are near taken out: the other being's presence, its words
 * (as heard, and as remembered), its waking the being, and what the say tool reports about who heard. What is left
 * must be byte for byte the perception Murmel had before the beings could meet.
 */
function withoutMeeting(p: string): string {
  return p
    .split('\n\n')
    .filter((para) => !para.startsWith('Another being is near you: '))
    .map((para) =>
      para
        .split('\n')
        .filter(
          (l) =>
            !/^- Another being, ".*", said near you: /.test(l) &&
            !/ is woken by ".*" speaking nearby\.$/.test(l) &&
            !/, another being, said near me: /.test(l),
        )
        .map((l) => l.replace(/^(- say: said)(?:; .* heard you)?(?:; .* did not hear it)?$/, '$1'))
        .join('\n'),
    )
    .filter((para) => para !== 'Since you last thought:' && para !== 'Things you remember:')
    .join('\n\n');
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
        // The fixtures predate the neighbour (#187); its own test below runs this same world with it living there.
        ENABLE_NEIGHBOUR: 'false',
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

/** Works are numbered island-wide (one table), so a neighbour's work would shift the numbers Murmel's works show. */
const MAKING = new Set(['create_artwork', 'take_photograph', 'create_code_project', 'write', 'compose_music']);

// #187: the same seeded world with the neighbour born and living at the Quiet Shrine, thinking (with its own mock
// model) between Murmel's moments. Murmel perceives none of it, so every request Murmel sends must still match the
// fixture byte for byte. The neighbour draws on its own random stream, so its choices never shift Murmel's.
describe("the neighbour living on the island leaves Murmel's requests byte-identical (#187)", () => {
  let app: App;
  const recorder = new Recorder();
  const neighbourCalls: string[] = [];
  let now = T0;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const murmelRandom = seeded(186);
    const neighbourRandom = seeded(187);
    let random = murmelRandom;
    vi.spyOn(Math, 'random').mockImplementation(() => random());
    const inner = new MockProvider(3);
    app = createApp(
      {
        DB_PATH: ':memory:',
        ADMIN_TOKEN: 'a-long-enough-keeper-token',
        BRAIN_ALL: 'mock',
        STATIC_DIR: 'no-such-dir',
        TZ_NAME: 'UTC',
        THINK_INTERVAL_S: '1',
        IDLE_MAX_INTERVAL_S: '4',
        // Reshaping the island is shared (#266): a place the neighbour founds or renames is rightly in Murmel's list of
        // places. This test guards everything else, so the neighbour lives here without it; tests/being-reshape.test.ts
        // covers what Murmel sees of the neighbour's places.
        BEING_NEIGHBOUR_FEATURES: 'projects,abilities,visitors',
      },
      {
        decider: recorder,
        neighbourDecider: {
          decide: async (req) => {
            const d = await inner.decide(req);
            const calls = d.calls.filter((c) => !MAKING.has(c.name));
            neighbourCalls.push(...calls.map((c) => c.name));
            return { ...d, calls };
          },
        },
      },
    );
    for (let i = 0; i < MOMENTS; i++) {
      vi.setSystemTime(now);
      await app.brain.step(now);
      random = neighbourRandom;
      await app.neighbour!.brain.step(now);
      random = murmelRandom;
      for (let k = 0; k < 8; k++) {
        now += 250;
        app.world.tick(250, now);
      }
    }
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('the neighbour was born and thought', () => {
    expect(app.world.body('neighbour').mode).not.toBe('unborn');
    expect(neighbourCalls.length).toBeGreaterThan(20);
  });

  // #188: in this seeded world the neighbour wanders into Murmel's company a few times (9 of its ~113 moments), and
  // then each perceives the other. The fixture is not regenerated: the requests where they are apart must still match it
  // byte for byte, and those where they are near must match it once the meeting's own lines are taken out.
  it('every request Murmel sent matches the fixture, apart from the lines of meeting the neighbour', async () => {
    await expect(recorder.apart.join('\n') + '\n').toMatchFileSnapshot('fixtures/being-golden/requests.txt');
  });

  it('the two did meet, so the test above saw meeting lines to take out', () => {
    expect(recorder.near.filter(Boolean).length).toBeGreaterThan(0);
    expect(recorder.near.filter(Boolean).length).toBeLessThan(recorder.near.length / 2);
  });
});
