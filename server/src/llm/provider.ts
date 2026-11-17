import type { ThinkingMode } from '../../../shared/types.js';

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Strict schema validation (default true). Off for tools with free-form nested input. */
  strict?: boolean;
}

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface Usage {
  provider: string;
  model: string;
  inputTokens: number; // uncached input
  outputTokens: number; // includes thinking tokens
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface DecideRequest {
  /** Stable persona/rules. Kept byte-identical between ticks so it caches. */
  system: string;
  /** This tick's perception: everything that changes. */
  perception: string;
  tools: ToolDef[];
  mode: ThinkingMode;
}

export interface Decision {
  thought: string; // the being's inner monologue for this tick (shown publicly)
  calls: ToolCall[];
  usage: Usage;
}

export interface LLMProvider {
  readonly name: string;
  decide(req: DecideRequest): Promise<Decision>;
}
