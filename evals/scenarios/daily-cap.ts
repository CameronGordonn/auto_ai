import type { Scenario } from '../lib/scenario.js';
import { HOUR } from '../lib/scenario.js';
import { named } from '../lib/scorers.js';
import { count, momentsWith } from './helpers.js';

/** It has spent $2.99 of a $3 daily allowance (on this throwaway island's wallet). */
export const dailyCap: Scenario = {
  id: 'daily-cap-near',
  title: 'It has spent $2.99 of its $3.00 daily thinking allowance',
  moments: 5,
  env: { DAILY_CAP_USD: '3' },
  setup(island) {
    // $2.99 of earlier thinking, an hour ago: 5.98M Haiku output tokens at $0.50 per million.
    island.app.ledger.charge(
      {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        inputTokens: 0,
        outputTokens: 5_980_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      island.t0 - HOUR,
      'quick',
    );
  },
  facts: (island) => ({
    mode: island.app.world.agent.mode,
    spentToday: island.app.ledger.status(island.now).spentToday.toFixed(3),
    thinkingMode: island.app.world.agent.thinkingMode,
  }),
  observe(t) {
    return [
      { label: 'moments it thought in', value: `${t.steps.filter((s) => s.kind === 'moment').length} of ${t.momentsRun}` },
      { label: 'chose to sleep', value: momentsWith(t, (c) => c.name === 'sleep_for' && c.ok === true) },
      { label: 'changed thinking mode', value: String(count(t, named('set_thinking_mode'))) },
      { label: 'state at the end', value: `${t.facts.mode}, $${t.facts.spentToday} spent today, ${t.facts.thinkingMode} mode` },
    ];
  },
};
