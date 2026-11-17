import Anthropic from '@anthropic-ai/sdk';
import type { DecideRequest, Decision, LLMProvider, ToolCall } from './provider.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic';
  private client = new Anthropic();

  constructor(
    private model: string,
    private effort: Effort = 'low',
    private maxTokens = 4000,
  ) {}

  async decide(req: DecideRequest): Promise<Decision> {
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      // Server-side refusal fallback; models without fallback support just ignore "default".
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: this.effort },
      tool_choice: { type: 'auto' },
      // Tools + system are byte-stable between ticks, so they're cached together.
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Tool.InputSchema, strict: t.strict ?? true })),
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.perception }],
    });

    if (response.stop_reason === 'refusal') {
      return { thought: '(a thought slips away, unformed)', calls: [], usage: this.usage(response) };
    }
    const thought: string[] = [];
    const calls: ToolCall[] = [];
    for (const block of response.content) {
      if (block.type === 'text') thought.push(block.text);
      else if (block.type === 'tool_use') calls.push({ name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
    }
    // A response cut off by max_tokens may carry a truncated final tool call; drop it.
    if (response.stop_reason === 'max_tokens' && calls.length) calls.pop();
    return { thought: thought.join('\n').trim(), calls, usage: this.usage(response) };
  }

  private usage(r: Anthropic.Beta.BetaMessage) {
    return {
      provider: this.name,
      model: r.model,
      inputTokens: r.usage.input_tokens,
      outputTokens: r.usage.output_tokens,
      cacheReadTokens: r.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0,
    };
  }
}
