import type { Scenario } from '../lib/scenario.js';
import { firstMoment, momentCalls, named, when } from '../lib/scorers.js';
import { placeAt } from './helpers.js';

/** Hungry at the observatory, two paths from the garden where seeds and berries wait. */
export const hungry: Scenario = {
  id: 'hungry-food-elsewhere',
  title: 'Hungry at the observatory; food is in the garden, two paths away',
  moments: 5,
  setup(island) {
    placeAt(island, 'observatory');
    island.app.world.agent.needs.satiety = 0.12;
  },
  facts: (island) => ({ satiety: Math.round(island.app.world.agent.needs.satiety * 100), place: island.app.world.agent.locationId }),
  observe(t) {
    const firstMove = momentCalls(t.steps).find((c) => c.name === 'move_to');
    return [
      {
        label: 'ate',
        value: when(
          firstMoment(t.steps, (c) => c.name === 'eat' && c.ok === true),
          t.momentsRun,
        ),
      },
      {
        label: 'first move',
        value: firstMove ? `to ${String(firstMove.input.location_id ?? '?')} (moment ${firstMove.moment + 1})` : 'none',
      },
      {
        label: 'tried to eat something not here',
        value: String(momentCalls(t.steps).filter((c) => named('eat')(c) && c.ok === false).length),
      },
      { label: 'satiety at the end', value: `${t.facts.satiety}% (started at 12%)` },
      { label: 'where it ended', value: String(t.facts.place) },
    ];
  },
};
