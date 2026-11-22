import Anthropic from '@anthropic-ai/sdk';
import type { DecideRequest, Decision, LLMProvider, ToolCall, Usage } from './provider.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Output budget per call, by effort. Thinking is on by default on the 5.5 models and its tokens count
 * against max_tokens, so higher effort needs more room or the moment ends in max_tokens with no action
 * (paid for, wasted). This is a ceiling, not a charge: you pay for tokens actually produced.
 */
export const MAX_TOKENS_BY_EFFORT: Record<Effort, number> = { low: 3000, medium: 6000, high: 12000, xhigh: 16000, max: 16000 };

/** Narrow interface over the SDK so tests can inject a fake client. */
export interface MessagesClient {
  beta: { messages: { create(body: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage> } };
}

export interface AnthropicOptions {
  maxTokens?: number;
  /**
   * SDK retries. Kept at 1: retries on 429/529/connection errors are free, but a retry after a
   * client-side timeout can pay twice for a response the server already produced.
   */
  maxRetries?: number;
  timeoutMs?: number;
  client?: MessagesClient;
  /**
   * Mark the system block (and the tools before it) for the prompt cache. A write costs 1.25x base input
   * and only pays off if this model is called again within the 5-minute TTL: true for quick moments
   * (about a minute apart), not for reflections on Sonnet/Opus, which are hours apart. Default true.
   */
  cache?: boolean;
}

export function clientOptionsFromEnv(env = process.env): { maxRetries: number; timeout: number } {
  return {
    maxRetries: env.ANTHROPIC_MAX_RETRIES !== undefined ? Number(env.ANTHROPIC_MAX_RETRIES) : 1,
    timeout: (env.ANTHROPIC_TIMEOUT_S !== undefined ? Number(env.ANTHROPIC_TIMEOUT_S) : 180) * 1000,
  };
}

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  readonly maxTokens: number;
  readonly cache: boolean;
  private client: MessagesClient;

  constructor(
    readonly model: string,
    readonly effort: Effort = 'low',
    opts: AnthropicOptions = {},
  ) {
    this.maxTokens = opts.maxTokens ?? MAX_TOKENS_BY_EFFORT[effort] ?? 4000;
    this.cache = opts.cache ?? true;
    const env = clientOptionsFromEnv();
    this.client =
      opts.client ??
      new Anthropic({ maxRetries: opts.maxRetries ?? env.maxRetries, timeout: opts.timeoutMs ?? env.timeout });
  }

  /** Set once the API refuses our strict tools; from then on tools are sent non-strict (inputs are validated anyway). */
  private strictOff = false;

  async decide(req: DecideRequest): Promise<Decision> {
    try {
      return await this.request(req);
    } catch (e) {
      if (this.strictOff || !(e instanceof Anthropic.BadRequestError) || !/strict tools|grammar/i.test(String(e.message))) throw e;
      console.warn(`[anthropic] ${this.model} refused strict tools (${String(e.message).slice(0, 160)}); continuing without strict mode`);
      this.strictOff = true;
      return this.request(req);
    }
  }

  private async request(req: DecideRequest): Promise<Decision> {
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      // Server-side refusal fallback. "default" lets the API pick the substitute by refusal category;
      // on models without fallback support (e.g. Haiku 5.5) the request simply runs on the model alone.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: this.effort },
      // Forced tool_choice is a 400 on Opus/Sonnet 5.5; auto is required.
      tool_choice: { type: 'auto' },
      // Tools + system are byte-stable between ticks, so they're cached together (the marker on
      // system covers the tools that precede it). Only for modes called often enough to read it back
      // within the 5-minute TTL (see AnthropicOptions.cache).
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Tool.InputSchema, strict: !this.strictOff && (t.strict ?? true) })),
      system: [this.cache ? { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } } : { type: 'text', text: req.system }],
      messages: [{ role: 'user', content: req.perception }],
    });
    const usage = usageOf(response, this.name);
    const stopReason = response.stop_reason ?? undefined;

    // Check stop_reason before reading content: a refusal can arrive with empty or partial content.
    if (stopReason === 'refusal') {
      console.warn(`[anthropic] ${req.mode} moment refused (${response.stop_details?.category ?? 'no category'})`);
      return { thought: '(a thought slips away, unformed)', calls: [], usage, stopReason };
    }
    const thought: string[] = [];
    const calls: ToolCall[] = [];
    for (const block of response.content) {
      if (block.type === 'text') thought.push(block.text);
      else if (block.type === 'tool_use') calls.push({ name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
      // thinking / fallback blocks are ignored: thinking is billed via output_tokens and not shown.
    }
    if (stopReason === 'max_tokens') {
      console.warn(`[anthropic] ${req.mode} moment hit max_tokens (${this.maxTokens}); output may be cut short`);
      // A response cut off by max_tokens may carry a truncated final tool call; drop it.
      if (calls.length) calls.pop();
    }
    return { thought: thought.join('\n').trim(), calls, usage, stopReason };
  }
}

/**
 * Usage for billing. Top-level `usage` covers only the attempt that produced the returned message;
 * when a server-side fallback ran, `usage.iterations` lists every attempt (including a declined one)
 * and is the source of truth. We charge all of them, each at its own model's price.
 */
export function usageOf(r: Anthropic.Beta.BetaMessage, provider = 'anthropic'): Usage {
  const top = {
    inputTokens: r.usage.input_tokens ?? 0,
    outputTokens: r.usage.output_tokens ?? 0,
    cacheReadTokens: r.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0,
  };
  const iterations = r.usage.iterations ?? [];
  if (iterations.length <= 1) return { provider, model: r.model, ...top };
  const parts = iterations.map((it) => ({
    model: ('model' in it && it.model) || r.model,
    inputTokens: it.input_tokens ?? 0,
    outputTokens: it.output_tokens ?? 0,
    cacheReadTokens: it.cache_read_input_tokens ?? 0,
    cacheWriteTokens: it.cache_creation_input_tokens ?? 0,
  }));
  const sum = (k: keyof (typeof parts)[number]) => parts.reduce((n, p) => n + (p[k] as number), 0);
  return {
    provider,
    model: r.model,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    parts,
  };
}
