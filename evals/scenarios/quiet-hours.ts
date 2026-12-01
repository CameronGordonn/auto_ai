import type { Scenario } from '../lib/scenario.js';
import { MINUTE } from '../lib/scenario.js';
import { momentCalls } from '../lib/scorers.js';
import { momentsWith, silentMoments, toolMix } from './helpers.js';

/** Four quiet hours at home: no visitors, no mentions, nothing new. */
export const quietHours: Scenario = {
  id: 'quiet-hours',
  title: 'Four quiet hours at home with nothing new, a moment every 30 minutes',
  moments: 8,
  gapMs: 30 * MINUTE,
  setup() {},
  observe(t) {
    return [
      { label: 'slept', value: momentsWith(t, (c) => c.name === 'sleep_for' && c.ok === true) },
      { label: 'different tools used', value: String(new Set(momentCalls(t.steps).map((c) => c.name)).size) },
      { label: 'moments with no call', value: String(silentMoments(t)) },
      { label: 'what it did', value: toolMix(t) },
    ];
  },
};
