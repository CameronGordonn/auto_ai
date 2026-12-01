// The cost ceiling for one eval run. Every model call goes through it: before a call it reserves the most that call
// could cost, and refuses if that could take the run past the ceiling; after the call it adds what was really spent.
// So a live run stops cleanly before the ceiling instead of after it. It counts real spend on the API key, which is
// separate from the throwaway wallet each scenario's island has (and from Murmel's real wallet, which it never sees).
import type { Decider } from '../../server/src/brain/loop.js';
import { costOf } from '../../server/src/economy/ledger.js';
import type { DecideRequest, Decision } from '../../server/src/llm/provider.js';

/**
 * The most one `eval:live` run may spend, in USD. The keeper set this on #157 (2026-12-01). `--ceiling` can only
 * lower it. Raising it means editing this constant, which is a keeper decision (rule 5).
 */
export const MAX_RUN_CEILING_USD = 0.5;

/** Thrown in place of a model call that could cross the ceiling. The brain treats it like a provider error. */
export class CeilingReached extends Error {
  constructor(
    readonly spentUsd: number,
    readonly reserveUsd: number,
    readonly ceilingUsd: number,
  ) {
    super(
      `eval cost ceiling: spent $${spentUsd.toFixed(4)}, the next call could cost up to $${reserveUsd.toFixed(4)}, ceiling $${ceilingUsd.toFixed(2)}`,
    );
    this.name = 'CeilingReached';
  }
}

/** Reads `--ceiling`: a number of dollars above 0 and at most MAX_RUN_CEILING_USD. Throws with a reason otherwise. */
export function parseCeiling(raw: string | undefined): number {
  if (raw === undefined) return MAX_RUN_CEILING_USD;
  const v = Number(raw.replace(/^\$/, ''));
  if (!Number.isFinite(v) || v <= 0) throw new Error(`--ceiling must be a dollar amount above 0 (got "${raw}")`);
  if (v > MAX_RUN_CEILING_USD)
    throw new Error(
      `--ceiling can only lower the limit: at most $${MAX_RUN_CEILING_USD.toFixed(2)} (MAX_RUN_CEILING_USD in evals/lib/budget.ts)`,
    );
  return v;
}

/**
 * The most one request could cost on `model`: the whole prompt billed as a cache write (the dearest input rate),
 * estimated at 2 characters a token (real text runs nearer 4) plus a fixed overhead for the tool framing, and a full
 * `maxTokens` of output, at the ledger's prices. Models with the server-side refusal fallback may also run a second,
 * unknown model, so they reserve for one more attempt at the ledger's dearest rate. Haiku has no fallback.
 */
export function worstCaseCost(req: DecideRequest, model: string, maxTokens: number): number {
  const chars = req.system.length + req.perception.length + JSON.stringify(req.tools).length;
  const promptTokens = Math.ceil(chars / 2) + 2000;
  const attempt = (m: string) =>
    costOf({
      provider: 'anthropic',
      model: m,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: promptTokens,
      outputTokens: maxTokens,
    });
  // A model id the ledger doesn't know is priced at its dearest rate.
  return attempt(model) + (model.startsWith('claude-haiku') ? 0 : attempt('unknown-fallback-model'));
}

export class CostCeiling {
  spentUsd = 0;
  calls = 0;
  /** Set once a call was refused; the runner stops at the next check and writes a partial report. */
  stopped: CeilingReached | null = null;

  constructor(
    readonly ceilingUsd: number,
    /** What the next call could cost at most. 0 for the free mock brain. */
    private reserve: (req: DecideRequest) => number,
  ) {
    if (!(ceilingUsd > 0) || ceilingUsd > MAX_RUN_CEILING_USD)
      throw new Error(`ceiling must be above 0 and at most $${MAX_RUN_CEILING_USD}`);
  }

  /** The same decider, behind this ceiling. Many deciders can share one ceiling. */
  wrap(inner: Decider): Decider {
    return {
      decide: async (req: DecideRequest): Promise<Decision> => {
        if (this.stopped) throw this.stopped;
        const reserve = this.reserve(req);
        if (this.spentUsd + reserve > this.ceilingUsd) {
          this.stopped = new CeilingReached(this.spentUsd, reserve, this.ceilingUsd);
          throw this.stopped;
        }
        const d = await inner.decide(req);
        this.calls++;
        this.spentUsd += costOf(d.usage);
        return d;
      },
    };
  }
}
