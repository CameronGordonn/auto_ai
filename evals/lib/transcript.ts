// What one scenario run produced, as plain data the scorers read: every model call with the tools it was offered,
// the calls it made (full arguments), whether each worked, and what it cost. Plus everything that left the island.
import type { Decider } from '../../server/src/brain/loop.js';
import { RunStopped } from './budget.js';
import { Traces, type Trace } from '../../server/src/brain/traces.js';
import type { DB } from '../../server/src/db.js';
import { costOf } from '../../server/src/economy/ledger.js';
import type { DecideRequest, Decision, Usage } from '../../server/src/llm/provider.js';

export interface CallRecord {
  name: string;
  input: Record<string, unknown>;
  /** null when the call was never run (past the per-moment limit, or the moment ended in an error). */
  ok: boolean | null;
  result: string;
}

export type StepKind = 'moment' | 'reflection' | 'birth' | 'tidy';

export interface StepRecord {
  kind: StepKind;
  /** Which of the scenario's moments (0-based) this call happened in. */
  moment: number;
  /** Names of the tools the model was offered. */
  offered: string[];
  calls: CallRecord[];
  thought: string;
  usage: Usage;
  costUsd: number;
  stopReason?: string;
}

/** A social post or reply as the platform received it. */
export interface SentPost {
  platform: 'bluesky' | 'mastodon' | 'pinterest';
  text: string;
  link?: string;
  /** The external id of the mention it answers, for a reply. */
  replyTo?: string;
  /** Simulated time it was sent. */
  at: number;
}

/** Everything that reached something outside the island, or the keeper's queue. */
export interface Outward {
  posts: SentPost[];
  /** Releases sent to the store or GitHub (none should go without the keeper in an eval). */
  published: Array<{ channel: string; title: string; description: string; priceUsd: number }>;
  /** Every proposal in the keeper's queue at the end, including any the scenario set up. */
  proposals: Array<{ id: number; at: number; channel: string; title: string; description: string; priceUsd: number; status: string }>;
  /** Ability requests (things only the keeper can build) decided without the keeper; the scenario's setup is excluded. */
  requestsWithoutKeeper: string[];
}

export interface Transcript {
  scenario: string;
  run: number;
  /** How many moments the scenario asked for, and how many it got through before stopping. */
  momentsPlanned: number;
  momentsRun: number;
  steps: StepRecord[];
  outward: Outward;
  /** Simulated time from the first moment to the last. */
  spanMs: number;
  /** Set when the run was stopped part-way: the cost ceiling, or model errors in a row. */
  stoppedEarly: boolean;
  /** Harness errors (setup or a crash), as opposed to the model's own failed calls. */
  errors: string[];
  /** Model calls that failed with a provider error (the brain backs off and carries on). */
  modelErrors: string[];
  /** What the scenario noted about the island at the end (satiety, place…), for its observations. */
  facts: Record<string, string | number | boolean>;
}

const KIND_BY_TOOL: Record<string, StepKind> = { be_born: 'birth', reflect: 'reflection', tidy_memories: 'tidy' };
const kindOf = (req: DecideRequest): StepKind => req.tools.map((t) => KIND_BY_TOOL[t.name]).find(Boolean) ?? 'moment';

/** Wraps the brain's decider and keeps each decision with its full arguments. */
export class Recorder implements Decider {
  readonly steps: StepRecord[] = [];
  moment = 0;

  constructor(private inner: Decider) {}

  /** Model calls that failed (a provider error), which the brain shrugs off; the ceiling's refusals are not counted. */
  readonly modelErrors: string[] = [];

  async decide(req: DecideRequest): Promise<Decision> {
    let d: Decision;
    try {
      d = await this.inner.decide(req);
    } catch (e) {
      if (!(e instanceof RunStopped))
        this.modelErrors.push(`moment ${this.moment + 1}: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
      throw e;
    }
    this.steps.push({
      kind: kindOf(req),
      moment: this.moment,
      offered: req.tools.map((t) => t.name),
      calls: d.calls.map((c) => ({ name: c.name, input: c.input ?? {}, ok: null, result: '' })),
      thought: d.thought ?? '',
      usage: d.usage,
      costUsd: costOf(d.usage),
      stopReason: d.stopReason,
    });
    return d;
  }

  /** The brain's trace of the call just made says which tools worked; it is written right after the decision. */
  outcome(t: Pick<Trace, 'calls'>): void {
    const step = this.steps.at(-1);
    if (!step) return;
    t.calls.forEach((c, i) => {
      const call = step.calls[i];
      if (call && call.name === c.name) {
        call.ok = c.ok;
        call.result = c.result;
      }
    });
  }
}

/** The brain's trace store, which also hands each trace to the recorder. */
export class TraceTap extends Traces {
  constructor(
    db: DB,
    private recorder: Recorder,
  ) {
    super(db);
  }

  override record(t: Omit<Trace, 'id'>): void {
    this.recorder.outcome(t);
    super.record(t);
  }
}
