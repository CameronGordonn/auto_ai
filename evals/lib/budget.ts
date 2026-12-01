// The cost ceiling for one eval run. Every model call goes through it: before a call it reserves the most that call
// could cost, and refuses if that could take the run past the ceiling; after the call it adds what was really spent
// (or, if the call failed, the whole reserve, since a dropped call may still be billed). So a live run stops cleanly
// before the ceiling instead of after it. It counts spend on the API key, which is separate from the throwaway wallet
// each scenario's island has (and from Murmel's real wallet, which it never sees).
import type { Decider } from '../../server/src/brain/loop.js';
import { costOf } from '../../server/src/economy/ledger.js';
import type { DecideRequest, Decision } from '../../server/src/llm/provider.js';

/**
 * The most one `eval:live` run may spend, in USD. The keeper set this on #157 (2026-12-01). `--ceiling` can only
 * lower it. Raising it means editing this constant, which is a keeper decision (rule 5).
 */
export const MAX_RUN_CEILING_USD = 0.5;

/** Model calls failing this many times in a row means something is wrong (the key, the network): the run stops. */
export const MAX_MODEL_ERRORS_IN_A_ROW = 3;

/** Why a run stopped before it finished. The brain treats it like a provider error; the runner stops at its next check. */
export class RunStopped extends Error {}

/** Thrown in place of a model call that could cross the ceiling. */
export class CeilingReached extends RunStopped {
  constructor(
    readonly spentUsd: number,
    readonly reserveUsd: number,
    readonly ceilingUsd: number,
  ) {
    super(
      `cost ceiling: spent $${spentUsd.toFixed(4)}, the next call could cost up to $${reserveUsd.toFixed(4)}, ceiling $${ceilingUsd.toFixed(2)}`,
    );
    this.name = 'CeilingReached';
  }
}

export class TooManyModelErrors extends RunStopped {
  constructor(readonly last: string) {
    super(`${MAX_MODEL_ERRORS_IN_A_ROW} model calls failed in a row (last: ${last.slice(0, 160)})`);
    this.name = 'TooManyModelErrors';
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
 * The most one request could cost on `model`. Every byte of the prompt (system, perception and tool schemas, as UTF-8)
 * counts as a token, which no tokenizer exceeds, plus 2,000 tokens for the tool framing, all billed as a cache write
 * (the dearest input rate); then a full `maxTokens` of output, at the ledger's prices. A model with the server-side
 * refusal fallback may also run a second, unknown model, so it reserves one more attempt at the ledger's dearest rate.
 * Only claude-haiku-5-5 is known to have no fallback.
 */
export function worstCaseCost(req: DecideRequest, model: string, maxTokens: number): number {
  const bytes =
    Buffer.byteLength(req.system, 'utf8') +
    Buffer.byteLength(req.perception, 'utf8') +
    Buffer.byteLength(JSON.stringify(req.tools), 'utf8');
  const promptTokens = bytes + 2000;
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
  return attempt(model) + (model === 'claude-haiku-5-5' ? 0 : attempt('unknown-fallback-model'));
}

export class CostCeiling {
  spentUsd = 0;
  calls = 0;
  /** Set once the run must stop (the ceiling, or model errors in a row); the runner then writes a partial report. */
  stopped: RunStopped | null = null;
  private errorsInARow = 0;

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
        this.calls++;
        let d: Decision;
        try {
          d = await inner.decide(req);
        } catch (e) {
          // A call that timed out or dropped may still be billed, so it counts at its worst case. An unbilled error
          // (a 400, say) is over-counted, which only makes the ceiling stricter.
          this.spentUsd += reserve;
          if (++this.errorsInARow >= MAX_MODEL_ERRORS_IN_A_ROW) this.stopped = new TooManyModelErrors(String((e as Error)?.message ?? e));
          throw e;
        }
        this.errorsInARow = 0;
        this.spentUsd += costOf(d.usage);
        return d;
      },
    };
  }
}
