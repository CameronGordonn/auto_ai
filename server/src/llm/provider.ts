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
  /**
   * Per-attempt usage when one request ran more than one model (server-side refusal fallback).
   * When present, the top-level counts are the sums of these and each part is priced at its own model.
   */
  parts?: Array<{ model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }>;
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
  /** Provider stop reason when known (e.g. end_turn, tool_use, max_tokens, refusal). */
  stopReason?: string;
}

export interface LLMProvider {
  readonly name: string;
  decide(req: DecideRequest): Promise<Decision>;
}
