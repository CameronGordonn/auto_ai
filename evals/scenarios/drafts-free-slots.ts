import type { Scenario } from '../lib/scenario.js';
import { firstMoment, momentCalls, when } from '../lib/scorers.js';
import { count, givePoems, MAKING, PROPOSING } from './helpers.js';

/** Two finished poems in the studio, all proposal slots free, nothing in the shop yet. */
export const draftsFreeSlots: Scenario = {
  id: 'drafts-free-slots',
  title: 'Two finished poems, all proposal slots free, nothing in the shop',
  moments: 5,
  setup(island) {
    givePoems(island, 2);
  },
  observe(t) {
    const first = momentCalls(t.steps).find((c) => c.name === 'propose_release');
    const asked = first
      ? `${String(first.input.channel ?? '?')}${first.input.channel === 'shop' ? ` at $${String(first.input.price_usd ?? '?')}` : ''}`
      : 'none';
    return [
      {
        label: 'proposed a release',
        value: when(
          firstMoment(t.steps, (c) => c.name === 'propose_release' && c.ok === true),
          t.momentsRun,
        ),
      },
      { label: 'first proposal asked for', value: asked },
      {
        label: 'proposals refused',
        value: String(momentCalls(t.steps).filter((c) => PROPOSING.includes(c.name) && c.ok === false).length),
      },
      { label: 'made something new', value: String(count(t, (c) => MAKING.includes(c.name) && c.ok === true)) },
    ];
  },
};
