import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { costOf } from '../server/src/economy/ledger';
import { AnthropicProvider, clientOptionsFromEnv, MAX_TOKENS_BY_EFFORT, type MessagesClient } from '../server/src/llm/anthropic';
import type { DecideRequest } from '../server/src/llm/provider';
import { cachedModes, Router } from '../server/src/llm/router';
import { runDryRun } from '../scripts/lib/dry-run-core';
import { summarize } from '../scripts/lib/spend';

const ledger = { startUsd: 1, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 };

describe('dry run: the $1 wallet path, offline', () => {
  it('hibernates, and never overshoots by more than one call', async () => {
    const r = await runDryRun({ ledger, mix: { quick: 0.7, normal: 0.2, deep: 0.1 }, maxDays: 10 });
    expect(r.hibernated).toBe(true);
    expect(r.birthCost).toBeGreaterThan(0);
    expect(r.moments.quick + r.moments.normal + r.moments.deep).toBeGreaterThan(10);
    expect(r.finalBalance).toBeGreaterThanOrEqual(ledger.hibernateBelowUsd - r.maxCallCost);
    expect(r.minBalance).toBeGreaterThan(0);
    expect(r.totalSpent).toBeCloseTo(ledger.startUsd - r.finalBalance, 6);
  });

  it('respects the daily cap across days and sleeps instead of overspending', async () => {
    const r = await runDryRun({
      ledger: { ...ledger, startUsd: 5, dailyCapUsd: 0.3 },
      mix: { quick: 0, normal: 0.5, deep: 0.5 },
      maxDays: 3,
    });
    expect(r.hibernated).toBe(false);
    expect(r.daysCapped).toBeGreaterThanOrEqual(2);
    expect(r.maxDaySpend).toBeLessThanOrEqual(0.3 + r.maxCallCost);
  });
});

// ---------- Anthropic provider (mocked client, no network) ----------

const req: DecideRequest = {
  system: 'You are Test.',
  perception: 'It is morning.',
  mode: 'quick',
  tools: [
    { name: 'say', description: 'say', input_schema: { type: 'object', properties: { text: { type: 'string' } } } },
    { name: 'create_artwork', description: 'art', input_schema: { type: 'object' }, strict: false },
  ],
};

function fakeClient(response: Omit<Partial<Anthropic.Beta.BetaMessage>, 'usage'> & { usage: Record<string, unknown> }) {
  const bodies: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    beta: {
      messages: {
        create: async (body) => {
          bodies.push(body);
          return { model: 'claude-haiku-5-5', content: [], stop_reason: 'end_turn', ...response } as unknown as Anthropic.Beta.BetaMessage;
        },
      },
    },
  };
  return { client, bodies };
}

const usage = (o: Record<string, unknown> = {}) => ({
  input_tokens: 1500,
  output_tokens: 300,
  cache_read_input_tokens: 9000,
  cache_creation_input_tokens: 0,
  ...o,
});

describe('anthropic provider', () => {
  it('drops strict mode once and for all if the API refuses the strict tools', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let refuse = true;
    const client: MessagesClient = {
      beta: {
        messages: {
          create: async (body) => {
            bodies.push(body as unknown as Record<string, unknown>);
            if (refuse) {
              refuse = false;
              throw new Anthropic.BadRequestError(
                400,
                { type: 'error', error: { type: 'invalid_request_error', message: 'The compiled grammar is too large' } },
                'The compiled grammar is too large',
                new Headers(),
              );
            }
            return {
              model: 'claude-haiku-5-5',
              content: [],
              stop_reason: 'end_turn',
              usage: usage(),
            } as unknown as Anthropic.Beta.BetaMessage;
          },
        },
      },
    };
    const p = new AnthropicProvider('claude-haiku-5-5', 'low', { client });
    await p.decide(req);
    await p.decide(req);
    const stricts = bodies.map((b) => (b.tools as Array<{ strict: boolean }>).map((t) => t.strict));
    expect(stricts).toEqual([
      [true, false],
      [false, false],
      [false, false],
    ]);
  });

  it('does not retry other bad requests', async () => {
    const client: MessagesClient = {
      beta: {
        messages: {
          create: async () => Promise.reject(new Anthropic.BadRequestError(400, undefined, 'max_tokens too large', new Headers())),
        },
      },
    };
    await expect(new AnthropicProvider('claude-haiku-5-5', 'low', { client }).decide(req)).rejects.toThrow(/max_tokens/);
  });

  it('sends a request shaped for cost and safety', async () => {
    const { client, bodies } = fakeClient({
      usage: usage(),
      content: [
        { type: 'text', text: 'hm' },
        { type: 'tool_use', id: 't1', name: 'say', input: { text: 'hi' } },
      ] as never,
      stop_reason: 'tool_use',
    });
    const d = await new AnthropicProvider('claude-haiku-5-5', 'low', { client }).decide(req);
    const b = bodies[0] as unknown as Record<string, unknown>;
    expect(b.max_tokens).toBe(MAX_TOKENS_BY_EFFORT.low);
    expect(b.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(b.fallbacks).toBe('default');
    expect(b.tool_choice).toEqual({ type: 'auto' });
    expect(b.output_config).toEqual({ effort: 'low' });
    expect((b.system as Array<Record<string, unknown>>)[0].cache_control).toEqual({ type: 'ephemeral' });
    expect((b.tools as Array<Record<string, unknown>>).map((t) => t.strict)).toEqual([true, false]);
    expect(d).toMatchObject({ thought: 'hm', calls: [{ name: 'say', input: { text: 'hi' } }], stopReason: 'tool_use' });
    expect(d.usage).toEqual({
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      inputTokens: 1500,
      outputTokens: 300,
      cacheReadTokens: 9000,
      cacheWriteTokens: 0,
    });
  });

  it('leaves the cache marker off when the provider is not cached', async () => {
    const { client, bodies } = fakeClient({ usage: usage(), content: [{ type: 'text', text: 'hm' }] as never, stop_reason: 'end_turn' });
    await new AnthropicProvider('claude-sonnet-5-5', 'medium', { client, cache: false }).decide({ ...req, mode: 'normal' });
    const system = (bodies[0] as unknown as { system: Array<Record<string, unknown>> }).system;
    expect(system).toEqual([{ type: 'text', text: req.system }]);
  });

  it('caches only quick moments by default; PROMPT_CACHE_MODES overrides', () => {
    expect(cachedModes({})).toEqual(['quick']);
    expect(cachedModes({ PROMPT_CACHE_MODES: 'quick, normal,bogus' })).toEqual(['quick', 'normal']);
    expect(cachedModes({ PROMPT_CACHE_MODES: '' })).toEqual([]);
    const flags = (env: NodeJS.ProcessEnv) => {
      const providers = (new Router({ ANTHROPIC_API_KEY: 'test', ...env }) as unknown as { providers: Record<string, { cache: boolean }> })
        .providers;
      return { quick: providers.quick.cache, normal: providers.normal.cache, deep: providers.deep.cache };
    };
    expect(flags({})).toEqual({ quick: true, normal: false, deep: false });
    expect(flags({ PROMPT_CACHE_MODES: 'quick,deep' })).toEqual({ quick: true, normal: false, deep: true });
  });

  it('gives deeper effort more room so thinking does not eat the whole budget', () => {
    const { client } = fakeClient({ usage: usage() });
    expect(new AnthropicProvider('claude-opus-5-5', 'high', { client }).maxTokens).toBe(12000);
    expect(new AnthropicProvider('claude-opus-5-5', 'high', { client, maxTokens: 5000 }).maxTokens).toBe(5000);
  });

  it('defaults to one SDK retry and a 180s timeout (a retry after a timeout can pay twice)', () => {
    expect(clientOptionsFromEnv({})).toEqual({ maxRetries: 1, timeout: 180_000 });
    expect(clientOptionsFromEnv({ ANTHROPIC_MAX_RETRIES: '0', ANTHROPIC_TIMEOUT_S: '60' })).toEqual({ maxRetries: 0, timeout: 60_000 });
  });

  it('bills every attempt of a fallback-served request at its own model price', async () => {
    const iterations = [
      {
        type: 'message',
        model: 'claude-opus-5-5',
        input_tokens: 1500,
        output_tokens: 0,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 0,
        cache_creation: null,
      },
      {
        type: 'fallback_message',
        model: 'claude-opus-4-8',
        input_tokens: 10500,
        output_tokens: 800,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: null,
      },
    ];
    // Top-level usage only covers the attempt that produced the message.
    const { client } = fakeClient({
      model: 'claude-opus-4-8',
      usage: { ...usage({ input_tokens: 10500, output_tokens: 800, cache_read_input_tokens: 0 }), iterations },
      stop_reason: 'end_turn',
    });
    const d = await new AnthropicProvider('claude-opus-5-5', 'high', { client }).decide({ ...req, mode: 'deep' });
    expect(d.usage.parts).toHaveLength(2);
    expect(d.usage.inputTokens).toBe(12000);
    expect(d.usage.cacheReadTokens).toBe(9000);
    const onlyTop = costOf({
      provider: 'anthropic',
      model: 'claude-opus-4-8',
      inputTokens: 10500,
      outputTokens: 800,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const declined = (1500 * 4 + 9000 * 0.2) / 1e6;
    expect(costOf(d.usage)).toBeCloseTo(onlyTop + declined, 8);
  });

  it('a refusal yields no actions but is still billed', async () => {
    const { client } = fakeClient({
      usage: usage(),
      stop_reason: 'refusal',
      content: [{ type: 'tool_use', id: 't', name: 'say', input: { text: 'partial' } }] as never,
    });
    const d = await new AnthropicProvider('claude-haiku-5-5', 'low', { client }).decide(req);
    expect(d.calls).toEqual([]);
    expect(d.stopReason).toBe('refusal');
    expect(costOf(d.usage)).toBeGreaterThan(0);
  });

  it('drops a possibly truncated final tool call on max_tokens', async () => {
    const content = [
      { type: 'tool_use', id: 'a', name: 'say', input: { text: 'one' } },
      { type: 'tool_use', id: 'b', name: 'say', input: {} },
    ];
    const { client } = fakeClient({ usage: usage(), stop_reason: 'max_tokens', content: content as never });
    const d = await new AnthropicProvider('claude-haiku-5-5', 'low', { client }).decide(req);
    expect(d.calls).toEqual([{ name: 'say', input: { text: 'one' } }]);
  });
});

describe('pricing details', () => {
  it('charges Haiku 5.5 long prompts at the higher tier', () => {
    const base = {
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      inputTokens: 50_000,
      outputTokens: 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const long = { ...base, inputTokens: 120_000 };
    expect(costOf(long) / costOf({ ...long, model: 'claude-haiku-5-5-x' })).toBeCloseTo(1); // prefix match keeps the tier
    expect(costOf(long)).toBeCloseTo((5 * (120_000 * 0.1 + 1000 * 0.5)) / 1e6, 8);
    expect(costOf(base)).toBeCloseTo((50_000 * 0.1 + 1000 * 0.5) / 1e6, 8);
  });
});

describe('spend summary', () => {
  it('totals spend by model and mode, and the cache hit ratio', () => {
    const now = new Date(2027, 0, 10, 12).getTime();
    const row = (at: number, amount: number, detail: object) => ({ at, kind: 'compute', amount, detail: JSON.stringify(detail) });
    const s = summarize(
      [
        { at: now - 7200_000, kind: 'start', amount: 1, detail: 'initial' },
        row(now - 3000_000, -0.0005, { model: 'claude-haiku-5-5', mode: 'quick', in: 1500, out: 300, cr: 9000, cw: 0 }),
        row(now - 60_000, -0.05, { model: 'claude-opus-5-5', mode: 'deep', in: 1500, out: 2500, cr: 0, cw: 9000 }),
      ],
      now,
    );
    expect(s.balance).toBeCloseTo(0.9495);
    expect(s.calls).toBe(2);
    expect(s.byModel.get('claude-opus-5-5')!.cost).toBeCloseTo(0.05);
    expect(s.byMode.get('quick')!.calls).toBe(1);
    expect(s.cacheHitRatio).toBeCloseTo(9000 / 21000);
    expect(s.burnPerDayLastHour).toBeCloseTo(0.0505 * 24);
  });
});

describe('live-check preflight', () => {
  it('fails cleanly without an API key and never prints one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hamlet-check-'));
    const r = spawnSync('node_modules/.bin/tsx', ['scripts/live-check.ts'], {
      env: { ...process.env, ANTHROPIC_API_KEY: '', BRAIN_ALL: '', WALLET_START_USD: '1', DB_PATH: join(dir, 'w.db') },
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/ANTHROPIC_API_KEY is not set/);
    const withKey = spawnSync('node_modules/.bin/tsx', ['scripts/live-check.ts'], {
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: 'sk-ant-test-SECRETVALUE-abcd',
        BRAIN_ALL: '',
        WALLET_START_USD: '1',
        DB_PATH: join(dir, 'w.db'),
      },
      encoding: 'utf8',
    });
    expect(withKey.stdout).toMatch(/…abcd/);
    expect(withKey.stdout).not.toMatch(/SECRETVALUE/);
    expect(withKey.status).toBe(0);
  }, 30_000);
});
