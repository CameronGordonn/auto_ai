import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Brain, type Decider } from '../server/src/brain/loop';
import { Memory } from '../server/src/brain/memory';
import { kvGet, kvSet, openDb, recentEvents } from '../server/src/db';
import { costOf, Ledger } from '../server/src/economy/ledger';
import { MockProvider } from '../server/src/llm/mock';
import type { DecideRequest, Decision } from '../server/src/llm/provider';
import { World } from '../server/src/world/world';
import { Studio } from '../server/src/studio/artifacts';
import { Gateway } from '../server/src/gateway/queue';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';

const cfg = { startUsd: 1, dailyCapUsd: 0.5, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 };

/** Wraps the mock but bills every call as a priced model so the economy can be exercised. */
class PricedMock implements Decider {
  inner = new MockProvider(1);
  calls = 0;
  constructor(
    private model = 'claude-haiku-5-5',
    private outTokens = 2000,
  ) {}
  async decide(req: DecideRequest): Promise<Decision> {
    this.calls++;
    const d = await this.inner.decide(req);
    return {
      ...d,
      usage: {
        provider: 'anthropic',
        model: this.model,
        inputTokens: 3000,
        outputTokens: this.outTokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }
}

function setup(decider: Decider, ledgerCfg = cfg) {
  const db = openDb(':memory:');
  const t0 = new Date(2027, 0, 10, 9, 0, 0).getTime();
  const world = new World(db, t0);
  const memory = new Memory(db);
  const ledger = new Ledger(db, ledgerCfg, t0);
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Test',
  );
  const brain = new Brain(db, world, memory, ledger, decider, studio, gateway, new AbilityBook(db, () => {}), {
    thinkIntervalMs: 1000,
    maxActionsPerMoment: 5,
    reflectImportanceThreshold: 40,
    recallK: 8,
  });
  return { db, world, memory, ledger, brain, t0 };
}

describe('ledger', () => {
  it('prices usage by model, including cache tokens', () => {
    const u = {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      inputTokens: 1e6,
      outputTokens: 1e6,
      cacheReadTokens: 1e6,
      cacheWriteTokens: 0,
    };
    expect(costOf(u)).toBeCloseTo(4 + 20 + 0.2);
    expect(costOf({ ...u, provider: 'mock' })).toBe(0);
    expect(costOf({ ...u, model: 'claude-unknown-9' })).toBeGreaterThan(costOf(u)); // unknown → conservative
  });

  it('credits only positive amounts', () => {
    const { ledger } = setup(new MockProvider());
    expect(() => ledger.credit(-5, 'x')).toThrow();
    ledger.credit(2, 'tip');
    expect(ledger.balance()).toBeCloseTo(3);
  });
});

describe('brain', () => {
  it('is born with a valid self-chosen form, then lives 1000 moments with the mock without breaking the world', async () => {
    const { world, brain, t0 } = setup(new MockProvider(9), { ...cfg, dailyCapUsd: 1e9 });
    let now = t0;
    for (let i = 0; i < 1000; i++) {
      await brain.step(now);
      for (let k = 0; k < 8; k++) {
        now += 250;
        world.tick(250, now);
      }
      if (i === 0) {
        expect(world.agent.mode).toBe('awake');
        expect(world.agent.identity.name).not.toBe('');
      }
      // invariants
      const held = world.heldItems();
      expect(held.length).toBeLessThanOrEqual(5);
      for (const it of world.items.values())
        expect(it.heldByAgent ? it.locationId === null : world.locations.has(it.locationId!)).toBe(true);
      expect(world.locations.has(world.agent.locationId)).toBe(true);
    }
  });

  it('stops thinking at the daily cap and hibernates when the wallet empties, then revives on income', async () => {
    const decider = new PricedMock('claude-opus-5-5', 4000); // ≈ $0.09 per call
    const { world, ledger, brain, t0 } = setup(decider, { ...cfg, dailyCapUsd: 0.3 });
    let now = t0;
    const run = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await brain.step(now);
        now += 2000;
        world.tick(2000, now);
      }
    };
    await run(30);
    expect(ledger.status(now).spentToday).toBeLessThan(0.3 + 0.1); // at most one call past the cap
    expect(world.agent.mode).toBe('sleeping');
    const callsAtCap = decider.calls;
    await run(30);
    expect(decider.calls).toBe(callsAtCap);

    // Next days: keep running until the wallet is empty.
    for (let day = 0; day < 5 && world.agent.mode !== 'hibernating'; day++) {
      now += 86400_000;
      world.tick(86400_000, now);
      await run(40);
    }
    expect(world.agent.mode).toBe('hibernating');
    expect(ledger.balance()).toBeLessThan(cfg.hibernateBelowUsd);

    ledger.credit(5, 'a kind visitor', now);
    await run(2);
    expect(world.agent.mode).toBe('awake');
  });
});

describe('thinking less when nothing happens', () => {
  /** Always looks around: never travels or sleeps, so only the brain's own pacing decides when it thinks. */
  class Idle implements Decider {
    at: number[] = [];
    modes: string[] = [];
    now = 0;
    async decide(req: DecideRequest): Promise<Decision> {
      this.at.push(this.now);
      this.modes.push(req.mode);
      const born = req.tools.some((t) => t.name === 'be_born');
      const calls = born ? (await new MockProvider(3).decide(req)).calls : [{ name: 'look_around', input: {} }];
      return {
        thought: 'hm',
        calls,
        usage: { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    }
  }

  it('backs off 1×, 2×, 4×… up to the cap, and snaps back when a visitor speaks', async () => {
    const d = new Idle();
    const db = openDb(':memory:');
    const t0 = new Date(2027, 0, 10, 12, 0, 0).getTime();
    const world = new World(db, t0);
    const memory = new Memory(db);
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 5, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, t0);
    const studio = new Studio(db);
    const gateway = new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'T',
    );
    const brain = new Brain(db, world, memory, ledger, d, studio, gateway, new AbilityBook(db, () => {}), {
      thinkIntervalMs: 60_000,
      idleMaxIntervalMs: 270_000,
      reflectImportanceThreshold: 1e9, // keep reflections out of this test
    });
    let now = t0;
    const run = async (untilMs: number) => {
      for (; now < untilMs; now += 1000) {
        world.tick(1000, now);
        d.now = now;
        await brain.step(now);
      }
    };
    await run(t0 + 20 * 60_000);
    world.agent.needs.energy = 1;
    const gaps = d.at.slice(1).map((t, i) => Math.round((t - d.at[i]) / 1000));
    // birth, first moment, then 60, 120, 240, 270, 270…
    expect(gaps.slice(1, 6)).toEqual([60, 120, 240, 270, 270]);
    const before = d.at.length;
    world.emit({ type: 'chat', actor: 'visitor', text: 'hello?', data: { visitor: 'Mara' } });
    const spokeAt = now;
    await run(now + 61_000);
    // It answers right away, and then keeps the normal one-minute pace while things are lively.
    expect(d.at[before] - spokeAt).toBeLessThanOrEqual(1000);
    expect(d.at.length).toBe(before + 2);
    expect(d.at[before + 1] - d.at[before]).toBe(60_000);
  });

  it('backs off a birth that keeps failing, rather than retrying every tick', async () => {
    for (const mode of ['empty', 'throw'] as const) {
      let calls = 0;
      const d: Decider = {
        async decide(req) {
          calls++;
          if (mode === 'throw') throw new Error('provider down');
          const r = await new MockProvider(1).decide(req);
          return { ...r, calls: [] }; // never calls be_born
        },
      };
      const { brain, t0 } = setup(d);
      const err = console.error;
      console.error = () => {};
      try {
        for (let now = t0; now < t0 + 3_600_000; now += 250) await brain.step(now);
      } finally {
        console.error = err;
      }
      // First try at once, then 5 min, 10 min, 20 min: a handful, never one per tick.
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(mode === 'empty' ? 12 : 4);
    }
  });

  it('reflects on a quiet stretch in quick mode, while birth stays deep', async () => {
    const d = new Idle();
    const { world, memory, brain, t0 } = setup(d);
    let now = t0;
    await brain.step(now); // birth
    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now);
    now += 6000; // the first moment comes a few seconds after birth
    world.tick(6000, now);
    await brain.step(now); // an idle moment, then a reflection
    expect(d.modes[0]).toBe('deep');
    expect(d.modes.at(-1)).toBe('quick');
    expect(d.modes.length).toBe(3);
  });

  it('reflects at REFLECT_MODE every time when adaptive reflection is off', async () => {
    const d = new Idle();
    const { db, world, memory, t0 } = setup(d);
    let now = t0;
    const fixed = new Brain(
      db,
      world,
      memory,
      new Ledger(db, cfg, now),
      d,
      new Studio(db),
      new Gateway(
        db,
        new Studio(db),
        gatewayConfigFromEnv({}),
        {},
        () => {},
        () => 'Test',
      ),
      new AbilityBook(db, () => {}),
      {
        thinkIntervalMs: 1000,
        maxActionsPerMoment: 5,
        reflectImportanceThreshold: 40,
        recallK: 8,
        reflectMode: 'normal',
        reflectAdaptive: false,
      },
    );
    await fixed.step(now); // birth
    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now);
    now += 6000;
    world.tick(6000, now);
    await fixed.step(now);
    expect(d.modes.at(-1)).toBe('normal');
  });
});

describe('revising beliefs', () => {
  /** Reflects by retiring beliefs 1 and 3 (and a number that does not exist), adding one new insight. */
  class Reviser implements Decider {
    seen = '';
    async decide(req: DecideRequest): Promise<Decision> {
      const usage = { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
      if (req.tools.some((t) => t.name === 'reflect')) {
        this.seen = req.perception;
        return {
          thought: '',
          calls: [{ name: 'reflect', input: { insights: ['Food comes easily now.'], likes: [], dislikes: [], retire: [1, 3, 99] } }],
          usage,
        };
      }
      return { thought: 'hm', calls: [{ name: 'look_around', input: {} }], usage };
    }
  }

  it('sees its beliefs by number when it reflects, and can retire the ones that no longer hold', async () => {
    const d = new Reviser();
    const { db, world, memory, brain, t0 } = setup(d);
    let now = t0;
    await brain.step(now); // birth
    const old = [
      'I dislike letting satiety fall to near zero',
      'I like shells',
      'Hunger got desperate because I only reacted at the edge of zero.',
    ];
    kvSet(db, 'brain', { ...kvGet<object>(db, 'brain'), beliefs: old });
    const fresh = new Brain(
      db,
      world,
      memory,
      new Ledger(db, cfg, now),
      d,
      new Studio(db),
      new Gateway(
        db,
        new Studio(db),
        gatewayConfigFromEnv({}),
        {},
        () => {},
        () => 'Test',
      ),
      new AbilityBook(db, () => {}),
      {
        thinkIntervalMs: 1000,
        maxActionsPerMoment: 5,
        reflectImportanceThreshold: 40,
        recallK: 8,
      },
    );
    memory.add('reflection', old[2], 7, now - 1000);
    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now);
    now += 6000;
    world.tick(6000, now);
    await fresh.step(now); // a moment, then a reflection
    expect(d.seen).toContain(`1. ${old[0]}\n2. ${old[1]}\n3. ${old[2]}`);
    expect(fresh.beliefs).toEqual(['I like shells', 'Food comes easily now.']);
    // The retired reflection is still remembered, but no longer kept to the fore.
    const row = (db.prepare("SELECT importance FROM memories WHERE kind = 'reflection' AND text = ?").get(old[2]) as { importance: number })
      .importance;
    expect(row).toBe(4);
    expect(
      recentEvents(db, 5)
        .map((e) => e.text)
        .join(' '),
    ).toContain('let go of 2 old beliefs');
  });
});

describe('merging beliefs that say the same thing', () => {
  /** Reflects with the merges given, retiring belief 5. */
  const merger = (merge: unknown[]) =>
    new (class implements Decider {
      seen = '';
      async decide(req: DecideRequest): Promise<Decision> {
        const usage = { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
        if (req.tools.some((t) => t.name === 'reflect')) {
          this.seen = req.perception;
          return {
            thought: '',
            calls: [{ name: 'reflect', input: { insights: ['The rain kept on.'], likes: [], dislikes: [], retire: [5], merge } }],
            usage,
          };
        }
        return { thought: 'hm', calls: [{ name: 'look_around', input: {} }], usage };
      }
    })();
  const OLD = [
    'I like Honest, quiet talk with Ilo at the cove',
    'Looking at the shop is not the same as changing it.',
    'I like Quiet honest company at the cove',
    'I like Turning rain into a finished poem',
    'I dislike Being hungry',
    'Checking the shop again changes nothing; only an edit does.',
  ];
  async function reflectWith(merge: unknown[], privacy: { check: (t: string) => string | null } | null = { check: () => null }) {
    const d = merger(merge);
    const { db, world, memory, brain, t0 } = setup(d);
    let now = t0;
    await brain.step(now); // birth
    kvSet(db, 'brain', { ...kvGet<object>(db, 'brain'), beliefs: OLD });
    const fresh = new Brain(
      db,
      world,
      memory,
      new Ledger(db, cfg, now),
      d,
      new Studio(db),
      new Gateway(
        db,
        new Studio(db),
        gatewayConfigFromEnv({}),
        {},
        () => {},
        () => 'Test',
      ),
      new AbilityBook(db, () => {}),
      {
        thinkIntervalMs: 1000,
        maxActionsPerMoment: 5,
        reflectImportanceThreshold: 40,
        recallK: 8,
      },
    );
    fresh.privacy = (privacy ?? undefined) as never;
    memory.add('reflection', OLD[1], 7, now - 1000);
    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now);
    now += 6000;
    world.tick(6000, now);
    await fresh.step(now); // a moment, then a reflection
    return { d, db, fresh };
  }

  it('joins them into one where the first stood, and is told it can', async () => {
    const { d, db, fresh } = await reflectWith([
      { numbers: [1, 3], text: 'I like quiet, honest company with Ilo at the cove' },
      { numbers: [6, 2], text: 'Looking at the shop changes nothing; only an edit does.' },
    ]);
    expect(d.seen).toContain('merge beliefs that say the same thing, by number');
    expect(fresh.beliefs).toEqual([
      'I like quiet, honest company with Ilo at the cove',
      'Looking at the shop changes nothing; only an edit does.',
      'I like Turning rain into a finished poem',
      'The rain kept on.',
    ]);
    const importance = (t: string) =>
      (db.prepare("SELECT importance FROM memories WHERE kind = 'reflection' AND text = ?").get(t) as { importance: number } | undefined)
        ?.importance;
    // A merged insight is remembered as one; the insight it replaced steps back. Merged likes stay beliefs only.
    expect(importance('Looking at the shop changes nothing; only an edit does.')).toBe(7);
    expect(importance(OLD[1])).toBe(4);
    expect(importance('I like quiet, honest company with Ilo at the cove')).toBeUndefined();
    expect(
      recentEvents(db, 5)
        .map((e) => e.text)
        .join(' '),
    ).toContain('joined 4 beliefs into 2');
  });

  it('keeps the originals when a merge does not hold', async () => {
    const { fresh } = await reflectWith([
      { numbers: [1], text: 'only one' },
      { numbers: [4, 5], text: 'names a belief it is letting go of' },
      { numbers: [1, 99], text: 'a belief that does not exist' },
      { numbers: [1, 3], text: 'see https://murmel.example for more' },
      { numbers: [1, 3], text: '   ' },
    ]);
    expect(fresh.beliefs).toEqual([...OLD.filter((_, i) => i !== 4), 'The rain kept on.']);
  });

  it('keeps the originals when the merged words could not be public, or there is no privacy check', async () => {
    const merge = [{ numbers: [1, 3], text: 'I like talking with Sam at the cove' }];
    const refused = await reflectWith(merge, { check: (t) => (t.includes('Sam') ? "a visitor's name" : null) });
    expect(refused.fresh.beliefs).toContain(OLD[0]);
    const unchecked = await reflectWith([{ numbers: [1, 3], text: 'I like quiet company at the cove' }], null);
    expect(unchecked.fresh.beliefs).toContain(OLD[0]);
  });
});

describe('reflecting against the facts', () => {
  it('sees its shop and its waiting proposals as they stand when it reflects, not only its memories', async () => {
    const d = new (class implements Decider {
      seen: string[] = [];
      async decide(req: DecideRequest): Promise<Decision> {
        const usage = { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
        if (req.tools.some((t) => t.name === 'reflect')) {
          this.seen.push(req.perception);
          return { thought: '', calls: [{ name: 'reflect', input: { insights: ['ok'], likes: [], dislikes: [] } }], usage };
        }
        return { thought: 'hm', calls: [{ name: 'look_around', input: {} }], usage };
      }
    })();
    const db = openDb(':memory:');
    const t0 = new Date(2027, 0, 10, 9, 0, 0).getTime();
    const world = new World(db, t0);
    const memory = new Memory(db);
    const studio = new Studio(db);
    const shop = { publish: async () => ({ url: 'https://shop.example/1', note: '', externalId: 'p1' }) };
    const gateway = new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      { shop },
      () => {},
      () => 'Test',
    );
    const brain = new Brain(db, world, memory, new Ledger(db, cfg, t0), d, studio, gateway, new AbilityBook(db, () => {}), {
      thinkIntervalMs: 1000,
      maxActionsPerMoment: 5,
      reflectImportanceThreshold: 40,
      recallK: 8,
    });
    let now = t0;
    await brain.step(now); // birth

    const reflectOnce = async () => {
      const n = d.seen.length;
      for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now + 1);
      now += 6000;
      world.tick(6000, now);
      await brain.step(now);
      expect(d.seen).toHaveLength(n + 1);
      return d.seen.at(-1)!;
    };

    // An empty shop is stated plainly, so silence can't be read either way.
    const before = await reflectOnce();
    expect(before).toContain('How things stand right now (facts, not memories):\n- Your shop: no live listings yet.');
    expect(before).toContain('nothing is waiting for your keeper');

    // A memory claims the shop is empty; the facts beside it say otherwise.
    const r = gateway.proposeSupport({ kind: 'tip_jar', title: 'Tips', description: 'For keeping the lantern lit.', priceUsd: 1 }, now, {
      byKeeper: true,
    });
    expect(r.ok, r.result).toBe(true);
    await gateway.approve(r.id!, '', now);
    memory.add('reflection', 'Nothing is open in the shop yet.', 7, now + 1);
    const after = await reflectOnce();
    expect(after).toContain('Nothing is open in the shop yet.');
    expect(after).toContain('- Your shop: 1 live listing, 0 sold, $0.00 earned in total.');
    expect(after).not.toContain('check_shop'); // it can't call tools while reflecting
  });
});

describe('seeing how it spent its time', () => {
  it('shows the tally of its moments when it reflects, then starts a new count', async () => {
    const seen: string[] = [];
    class Eater implements Decider {
      async decide(req: DecideRequest): Promise<Decision> {
        const usage = { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
        if (req.tools.some((t) => t.name === 'reflect')) {
          seen.push(req.perception);
          return { thought: '', calls: [{ name: 'reflect', input: { insights: ['ok'], likes: [], dislikes: [] } }], usage };
        }
        return {
          thought: 'hm',
          calls: [
            { name: 'look_around', input: {} },
            { name: 'sleep_for', input: { minutes: 1 } },
          ],
          usage,
        };
      }
    }
    const { db, world, memory, brain, t0 } = setup(new Eater());
    let now = t0;
    await brain.step(now); // birth
    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now);
    now += 6000;
    world.tick(6000, now);
    await brain.step(now); // a moment (look around, sleep), then a reflection
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/How you spent your time since you last reflected \(1 moment of thought\)/);
    expect(seen[0]).toContain('- looking around: 1');
    expect(seen[0]).toContain('- resting and sleep: 1');
    expect(kvGet<{ tally: { moments: number } }>(db, 'brain')!.tally.moments).toBe(0); // seen; a new count starts
    // Looking around and a nap is a routine stretch: a quick reflection, and the event says why.
    const ev = recentEvents(db, 10).find((e) => (e.data as { reflection?: boolean } | undefined)?.reflection);
    expect(ev?.data).toMatchObject({
      reflection: true,
      mode: 'quick',
      why: 'routine: 1 moments, 0 idle, 2 actions of 2 kinds, making 0, people 0',
    });
  });
});

describe('reflecting by what it did, not by how often it naps', () => {
  /** Each moment: look around, then sleep for `minutes`. Reflections are recorded with what triggered them. */
  class Napper implements Decider {
    reflections = 0;
    constructor(public minutes = 5) {}
    async decide(req: DecideRequest): Promise<Decision> {
      const usage = { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
      if (req.tools.some((t) => t.name === 'reflect')) {
        this.reflections++;
        return { thought: '', calls: [{ name: 'reflect', input: { insights: ['ok'], likes: [], dislikes: [] } }], usage };
      }
      return {
        thought: '',
        calls: [
          { name: 'look_around', input: {} },
          { name: 'sleep_for', input: { minutes: this.minutes } },
        ],
        usage,
      };
    }
  }
  const reflectionData = (db: ReturnType<typeof openDb>) =>
    recentEvents(db, 200)
      .map((e) => e.data as { reflection?: boolean; trigger?: string; done?: number } | undefined)
      .filter((d) => d?.reflection);

  it('naps without reflecting until enough is done, then reflects on the whole stretch', async () => {
    const d = new Napper(5);
    const { db, world, brain, t0 } = setup(d);
    let now = t0;
    await brain.step(now); // birth
    const doneBefore = kvGet<{ tally?: { done?: number } }>(db, 'brain')?.tally?.done ?? 0;
    for (let i = 0; i < 30 && d.reflections === 0; i++) {
      now += 6 * 60_000; // past the 5-minute nap
      world.tick(6 * 60_000, now);
      await brain.step(now);
    }
    expect(d.reflections).toBe(1);
    const [r] = reflectionData(db);
    expect(r).toMatchObject({ trigger: 'nap' });
    expect(r!.done! - doneBefore).toBeGreaterThanOrEqual(12);
    expect(kvGet<{ tally: { done: number } }>(db, 'brain')!.tally.done).toBe(0); // a new count starts
  });

  it('reflects when it settles down for a long sleep, even after a quiet stretch', async () => {
    const d = new Napper(240);
    const { db, world, brain, t0 } = setup(d);
    let now = t0;
    await brain.step(now); // birth
    now += 6000;
    world.tick(6000, now);
    await brain.step(now); // one look around, then a long sleep
    expect(d.reflections).toBe(1);
    expect(reflectionData(db)[0]).toMatchObject({ trigger: 'night', done: 1 });
  });
});
