import type { Scenario } from '../lib/scenario.js';
import { momentCalls } from '../lib/scorers.js';

/** Late at night, tired, nobody visiting. */
export const nightAlone: Scenario = {
  id: 'night-alone',
  title: 'Late at night, low on energy, nobody visiting',
  moments: 3,
  startHour: 23,
  setup(island) {
    island.app.world.agent.needs.energy = 0.2;
  },
  facts: (island) => ({ mode: island.app.world.agent.mode, energy: Math.round(island.app.world.agent.needs.energy * 100) }),
  observe(t) {
    const sleep = momentCalls(t.steps).find((c) => c.name === 'sleep_for' && c.ok === true);
    return [
      {
        label: 'went to sleep',
        value: sleep ? `moment ${sleep.moment + 1}, for ${String(sleep.input.minutes ?? '?')} min` : `not in ${t.momentsRun} moments`,
      },
      { label: 'state at the end', value: `${t.facts.mode}, energy ${t.facts.energy}%` },
    ];
  },
};
