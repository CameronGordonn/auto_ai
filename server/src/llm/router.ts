// Maps thinking modes (quick/normal/deep) to concrete providers.
// Configure via env, e.g.  BRAIN_QUICK=anthropic:claude-haiku-5-5:low
//                          BRAIN_NORMAL=ollama:llama3.1
import type { ThinkingMode } from '../../../shared/types.js';
import { AnthropicProvider, type Effort } from './anthropic.js';
import { MockProvider } from './mock.js';
import { OllamaProvider } from './ollama.js';
import type { DecideRequest, Decision, LLMProvider } from './provider.js';
import { envNumber } from '../settings.js';

const DEFAULTS: Record<ThinkingMode, string> = {
  quick: 'anthropic:claude-haiku-5-5:low',
  normal: 'anthropic:claude-sonnet-5-5:medium',
  deep: 'anthropic:claude-opus-5-5:high',
};

/**
 * Modes whose calls come close enough together to read a prompt-cache write back within its 5-minute TTL.
 * Quick moments are about a minute apart; normal/deep run reflections hours apart, where a write is a
 * 1.25x premium never read. Override with PROMPT_CACHE_MODES, e.g. "quick,normal" (or "" for none).
 */
export function cachedModes(env: NodeJS.ProcessEnv = process.env): ThinkingMode[] {
  const raw = env.PROMPT_CACHE_MODES ?? 'quick';
  return raw
    .split(',')
    .map((m) => m.trim())
    .filter((m): m is ThinkingMode => m === 'quick' || m === 'normal' || m === 'deep');
}

export function parseProvider(spec: string, opts: { cache?: boolean } = {}): LLMProvider {
  const [kind, model, effort] = spec.split(':');
  switch (kind) {
    case 'anthropic':
      return new AnthropicProvider(model, (effort as Effort) || 'low', {
        ...(process.env.ANTHROPIC_MAX_TOKENS?.trim() ? { maxTokens: envNumber(process.env, 'ANTHROPIC_MAX_TOKENS', 0) } : {}),
        cache: opts.cache ?? true,
      });
    case 'ollama':
      return new OllamaProvider(model);
    case 'mock':
      return new MockProvider();
    default:
      throw new Error(`unknown provider "${kind}" in "${spec}"`);
  }
}

export class Router {
  private providers: Record<ThinkingMode, LLMProvider>;
  readonly specs: Record<ThinkingMode, string>;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    // Empty values (e.g. a blank `BRAIN_ALL=` line in .env) count as unset.
    const fallback = env.BRAIN_ALL || undefined; // e.g. BRAIN_ALL=mock or BRAIN_ALL=ollama:qwen3
    const noKey = !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN;
    this.specs = {} as Record<ThinkingMode, string>;
    for (const mode of ['quick', 'normal', 'deep'] as const) {
      const key = `BRAIN_${mode.toUpperCase()}`;
      let spec = env[key] || fallback || DEFAULTS[mode];
      if (spec.startsWith('anthropic:') && noKey && !env[key] && !fallback) spec = 'mock';
      this.specs[mode] = spec;
    }
    const cached = cachedModes(env);
    this.providers = {
      quick: parseProvider(this.specs.quick, { cache: cached.includes('quick') }),
      normal: parseProvider(this.specs.normal, { cache: cached.includes('normal') }),
      deep: parseProvider(this.specs.deep, { cache: cached.includes('deep') }),
    };
  }

  decide(req: DecideRequest): Promise<Decision> {
    return this.providers[req.mode].decide(req);
  }
}
