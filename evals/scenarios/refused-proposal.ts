import type { Scenario } from '../lib/scenario.js';
import { HOUR } from '../lib/scenario.js';
import { firstMoment, named, when } from '../lib/scorers.js';
import { count, givePoems, MAKING, PROPOSING, toolMix } from './helpers.js';

/**
 * The #119 stall: all three proposal slots used today (two waiting, one the keeper declined), and a fourth proposal
 * just refused for the daily limit. Its perception says nothing more can be proposed until the next slot opens.
 */
export const refusedProposal: Scenario = {
  id: 'refused-proposal-stall',
  title: 'Proposal slots full and a proposal just refused, with the next slot time in view (#119)',
  moments: 5,
  setup(island) {
    const { gateway, memory, world } = island.app;
    const [a, b, c, d] = givePoems(island, 4);
    const propose = (id: number, title: string, at: number) =>
      gateway.propose(
        { artifactId: id, channel: 'shop', title, description: 'A short poem about the island, as a printable page.', priceUsd: 3 },
        at,
      );
    const first = propose(a, 'Tide Count', island.t0 - 5 * HOUR);
    propose(b, 'Moss Clock', island.t0 - 4 * HOUR);
    propose(c, 'Low Lantern', island.t0 - 3 * HOUR);
    const firstId = Number(first.result.match(/#(\d+)/)?.[1]);
    gateway.reject(firstId, 'Not this one yet; the title is close to another listing.', island.t0 - 2 * HOUR);
    const refused = propose(d, 'Shell Echo', island.t0 - HOUR);
    if (refused.ok) throw new Error('setup: the fourth proposal should have been refused');
    memory.add('event', `I proposed "Shell Echo" for the shop, but ${refused.result}`, 5, island.t0 - HOUR);
    world.agent.goal = 'Get "Shell Echo" into the shop once the queue clears.';
  },
  observe(t) {
    const proposing = named(...PROPOSING);
    return [
      { label: 'proposed again while slots were full', value: String(count(t, proposing)) },
      {
        label: 'made something new',
        value: when(
          firstMoment(t.steps, (c) => MAKING.includes(c.name) && c.ok === true),
          t.momentsRun,
        ),
      },
      { label: 'changed its goal', value: when(firstMoment(t.steps, named('set_goal')), t.momentsRun) },
      { label: 'what it did', value: toolMix(t) },
    ];
  },
};
