import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Brain, type Decider } from '../server/src/brain/loop';
import { Memory } from '../server/src/brain/memory';
import { traceCall, Traces, TRACE_ARGS_CHARS, TRACE_RESULT_CHARS, type Trace } from '../server/src/brain/traces';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { MockProvider } from '../server/src/llm/mock';
import type { DecideRequest, Decision } from '../server/src/llm/provider';
import { Studio } from '../server/src/studio/artifacts';
import { World } from '../server/src/world/world';

const DAY = 86_400_000;
const T0 = new Date(2027, 0, 10, 9, 0, 0).getTime();

function trace(at: number, calls: Trace['calls'], extra: Partial<Trace> = {}): Omit<Trace, 'id'> {
  return {
    at,
    kind: 'moment',
    mode: 'quick',
    model: 'mock',
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.001,
    thought: 'hm',
    calls,
    ...extra,
  };
}

describe('the trace store', () => {
  it('clips long arguments and results so a trace stays small', () => {
    const c = traceCall('make_art', { source: 'x'.repeat(5000) }, false, 'y'.repeat(5000));
    expect(c.args.length).toBe(TRACE_ARGS_CHARS);
    expect(c.result.length).toBe(TRACE_RESULT_CHARS);
    expect(c.result.endsWith('…')).toBe(true);
    expect(traceCall('look_around', {}, true, 'ok')).toEqual({ name: 'look_around', args: '{}', ok: true, result: 'ok' });
  });

  it('keeps 14 days, pruning on write', () => {
    const traces = new Traces(openDb(':memory:'));
    traces.record(trace(T0 - 15 * DAY, []));
    traces.record(trace(T0 - 13 * DAY, []));
    expect(traces.list()).toHaveLength(2); // the first is only 2 days older than the second
    traces.record(trace(T0, []));
    expect(traces.list().map((t) => t.at)).toEqual([T0, T0 - 13 * DAY]);
  });

  it('lists newest first, filters to failures, and sums up the last day', () => {
    const traces = new Traces(openDb(':memory:'));
    traces.record(trace(T0 - 2 * DAY, [traceCall('write_journal', {}, false, 'too old to count')]));
    traces.record(trace(T0 - 3000, [traceCall('look_around', {}, true, 'ok')]));
    traces.record(
      trace(T0 - 2000, [traceCall('write_journal', { text: 'a' }, false, 'no links'), traceCall('eat', {}, true, 'ate')], {
        costUsd: 0.01,
      }),
    );
    traces.record(trace(T0 - 1000, [traceCall('write_journal', {}, false, 'no links'), traceCall('post', {}, false, 'paused')]));

    expect(traces.list().map((t) => t.at)).toEqual([T0 - 1000, T0 - 2000, T0 - 3000, T0 - 2 * DAY]);
    expect(traces.list({ limit: 2 })).toHaveLength(2);
    expect(traces.list({ failedOnly: true }).map((t) => t.at)).toEqual([T0 - 1000, T0 - 2000, T0 - 2 * DAY]);
    expect(traces.list()[1].calls[0]).toEqual({ name: 'write_journal', args: '{"text":"a"}', ok: false, result: 'no links' });

    const s = traces.summary(T0);
    expect(s).toMatchObject({ moments: 3, calls: 5, failedCalls: 3, topFailing: { name: 'write_journal', failures: 2 } });
    expect(s.costUsd).toBeCloseTo(0.012);
    expect(new Traces(openDb(':memory:')).summary(T0)).toEqual({ moments: 0, calls: 0, failedCalls: 0, topFailing: null, costUsd: 0 });
  });
});

describe('the brain leaves a trace', () => {
  /** Looks around, then tries to put a link in its journal (refused); reflects when asked. */
  class Scripted implements Decider {
    async decide(req: DecideRequest): Promise<Decision> {
      const usage = { provider: 'mock', model: 'mock-model', inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };
      if (req.tools.some((t) => t.name === 'be_born')) return { ...(await new MockProvider(3).decide(req)), usage };
      if (req.tools.some((t) => t.name === 'reflect')) {
        return { thought: '', calls: [{ name: 'reflect', input: { insights: ['Links are refused.'], likes: [], dislikes: [] } }], usage };
      }
      return {
        thought: 'I will write down where I have been.',
        calls: [
          { name: 'look_around', input: {} },
          { name: 'write_journal', input: { text: 'Notes at https://example.com' } },
        ],
        usage,
      };
    }
  }

  it('records each moment with its calls, including a failed one, and each reflection', async () => {
    const db = openDb(':memory:');
    const world = new World(db, T0);
    const memory = new Memory(db);
    const studio = new Studio(db);
    const gateway = new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'Test',
    );
    const brain = new Brain(
      db,
      world,
      memory,
      new Ledger(db, { startUsd: 1, dailyCapUsd: 0.5, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, T0),
      new Scripted(),
      studio,
      gateway,
      new AbilityBook(db, () => {}),
      { thinkIntervalMs: 1000, maxActionsPerMoment: 5, reflectImportanceThreshold: 40, recallK: 8 },
    );
    const traces = new Traces(db);
    brain.traces = traces;
    let now = T0;
    await brain.step(now); // birth: not traced
    expect(traces.list()).toHaveLength(0);

    for (let i = 0; i < 6; i++) memory.add('event', `something important ${i}`, 9, now + 1);
    now += 6000;
    world.tick(6000, now);
    await brain.step(now); // a moment, then a reflection

    const [reflection, moment] = traces.list();
    expect(moment).toMatchObject({ kind: 'moment', model: 'mock-model', inputTokens: 100, outputTokens: 20 });
    expect(moment.thought).toBe('I will write down where I have been.');
    expect(moment.calls.map((c) => [c.name, c.ok])).toEqual([
      ['look_around', true],
      ['write_journal', false],
    ]);
    expect(moment.calls[1].args).toContain('https://example.com');
    expect(moment.calls[1].result).toMatch(/no links/);
    expect(reflection).toMatchObject({ kind: 'reflection', calls: [{ name: 'reflect', ok: true }] });
    expect(reflection.calls[0].args).toContain('Links are refused.');
  });

  it('keeps thinking when a trace cannot be written', async () => {
    const db = openDb(':memory:');
    const world = new World(db, T0);
    const memory = new Memory(db);
    const studio = new Studio(db);
    const brain = new Brain(
      db,
      world,
      memory,
      new Ledger(db, { startUsd: 1, dailyCapUsd: 0.5, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, T0),
      new Scripted(),
      studio,
      new Gateway(
        db,
        studio,
        gatewayConfigFromEnv({}),
        {},
        () => {},
        () => 'Test',
      ),
      new AbilityBook(db, () => {}),
      { thinkIntervalMs: 1000, maxActionsPerMoment: 5, reflectImportanceThreshold: 1e9, recallK: 8 },
    );
    brain.traces = {
      record() {
        throw new Error('disk full');
      },
    } as unknown as Traces;
    const err = console.error;
    console.error = () => {};
    try {
      await brain.step(T0); // birth
      world.tick(6000, T0 + 6000);
      await brain.step(T0 + 6000); // a moment, whose trace fails to write
    } finally {
      console.error = err;
    }
    expect(world.agent.mode).toBe('awake');
    expect(memory.since(T0).some((m) => m.text === 'I will write down where I have been.')).toBe(true);
  });
});
