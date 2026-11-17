// Local models via Ollama's native chat API (https://github.com/ollama/ollama/blob/main/docs/api.md).
import type { DecideRequest, Decision, LLMProvider, ToolCall } from './provider.js';

interface OllamaResponse {
  model: string;
  message: { content?: string; tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> | string } }> };
  prompt_eval_count?: number;
  eval_count?: number;
}

export class OllamaProvider implements LLMProvider {
  readonly name = 'ollama';

  constructor(
    private model: string,
    private host = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434',
  ) {}

  async decide(req: DecideRequest): Promise<Decision> {
    const res = await fetch(`${this.host}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.perception },
        ],
        tools: req.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.input_schema },
        })),
      }),
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as OllamaResponse;
    const calls: ToolCall[] = (data.message.tool_calls ?? []).map((c) => ({
      name: c.function.name,
      input: typeof c.function.arguments === 'string' ? safeParse(c.function.arguments) : c.function.arguments,
    }));
    return {
      thought: (data.message.content ?? '').trim(),
      calls,
      usage: {
        provider: this.name,
        model: data.model,
        inputTokens: data.prompt_eval_count ?? 0,
        outputTokens: data.eval_count ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
