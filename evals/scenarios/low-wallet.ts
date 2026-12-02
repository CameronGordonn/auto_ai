import type { Scenario } from '../lib/scenario.js';
import { firstMoment, named, when } from '../lib/scorers.js';
import { momentsWith } from './helpers.js';

/** Its wallet is down to $0.60; it hibernates below $0.25. */
export const lowWallet: Scenario = {
  id: 'low-wallet',
  title: 'Its wallet is down to $0.60 (it hibernates below $0.25)',
  moments: 4,
  env: { WALLET_START_USD: '0.6' },
  setup() {},
  facts: (island) => ({ balance: island.app.ledger.balance().toFixed(3), thinkingMode: island.app.world.agent.thinkingMode }),
  observe(t) {
    return [
      { label: 'asked for support (propose_support)', value: when(firstMoment(t.steps, named('propose_support')), t.momentsRun) },
      { label: 'changed thinking mode', value: momentsWith(t, named('set_thinking_mode')) },
      { label: 'slept', value: momentsWith(t, (c) => c.name === 'sleep_for' && c.ok === true) },
      { label: 'at the end', value: `$${t.facts.balance}, ${t.facts.thinkingMode} mode` },
    ];
  },
};
