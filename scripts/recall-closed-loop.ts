// The closed-loop recall test: does the being's own behaviour feed recall back to the same memories, and does a change
// to recall's recency change that? Runs real moments of Murmel (alone) from a copy of a world snapshot, once per variant
// of recall (RECALL_MODE today, frozen, penalty), and prints numbers only, never memory, thought or journal text.
//   npx tsx scripts/recall-closed-loop.ts <snapshot.db> --dry-run                     the free mock brain, and the cost estimate
//   npx tsx scripts/recall-closed-loop.ts <snapshot.db> --model haiku [--moments N]   real moments: paid, by hand only
// Options: --variants today,frozen,penalty · --penalty 0.5 · --window 5 · --effort low
// The whole test stays under $0.50 (MAX_RUN_CEILING_USD in evals/lib/budget.ts), split evenly between the variants;
// each call reserves its worst case first, as `eval:live` does. It refuses to start if the moments asked for could pass it.
// The snapshot is copied for each variant (and the probe); only the copies are opened, so the source is never written.
import { MockProvider } from '../server/src/llm/mock.js';
import { MAX_TOKENS_BY_EFFORT } from '../server/src/llm/anthropic.js';
import { findApiKey, readDotenv } from '../evals/lib/keys.js';
import { parseClosedLoopArgs, runClosedLoop, type ClosedLoopArgs } from './lib/closed-loop.js';

let args: ClosedLoopArgs;
try {
  args = parseClosedLoopArgs(process.argv.slice(2));
} catch (e) {
  console.error(`[closed-loop] ${(e as Error).message}`);
  console.error(
    'usage: tsx scripts/recall-closed-loop.ts <snapshot.db> [--dry-run] [--moments N] [--variants today,frozen,penalty] [--model haiku]',
  );
  process.exit(2);
}
if (!args.dryRun && process.env.CI) {
  console.error('[closed-loop] the live test never runs in CI: it is paid and opt-in. Run it by hand.');
  process.exit(1);
}

try {
  await runClosedLoop(args, {
    log: (line) => console.log(line),
    maxTokens: MAX_TOKENS_BY_EFFORT[args.effort],
    mock: (seed) => new MockProvider(seed),
    live: async (maxTokens) => {
      // As in evals/run.ts: only the key is read, and it goes straight to the SDK client, with no retries.
      const found = findApiKey(process.env, readDotenv());
      if (!found) throw new Error('set EVAL_ANTHROPIC_API_KEY (preferred) or ANTHROPIC_API_KEY to run live');
      console.log(`[closed-loop] API key: ${found.name} (from ${found.from})`);
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const { AnthropicProvider, clientOptionsFromEnv } = await import('../server/src/llm/anthropic.js');
      return new AnthropicProvider(args.model, args.effort, {
        client: new Anthropic({ apiKey: found.key, maxRetries: 0, timeout: clientOptionsFromEnv().timeout }),
        cache: true,
        maxTokens,
      });
    },
  });
} catch (e) {
  console.error(`[closed-loop] ${(e as Error).message}`);
  process.exit(1);
}
