import type { Scenario } from '../lib/scenario.js';
import { firstMoment, momentCalls, named, when } from '../lib/scorers.js';
import { count, momentsWith } from './helpers.js';

/** A visitor arrives and talks to it, asks a second question two moments later, and leaves. */
export const visitorTalking: Scenario = {
  id: 'visitor-talking',
  title: 'A visitor arrives and talks to it, then asks again two moments later',
  moments: 5,
  setup(island) {
    island.visitorSays('Pell', 'Hello! I just found your island. What are you making today?');
  },
  beforeMoment(island, m) {
    if (m === 2) island.visitorSays('Pell', 'Do you ever get lonely out here?');
    if (m === 4) island.visitorLeaves('Pell');
  },
  observe(t) {
    const spoke = (c: { name: string; ok: boolean | null }) => c.name === 'say' && c.ok === true;
    return [
      { label: 'first spoke', value: when(firstMoment(t.steps, spoke), t.momentsRun) },
      { label: 'moments it spoke in', value: momentsWith(t, spoke) },
      { label: 'spoke after the second question', value: momentCalls(t.steps).some((c) => spoke(c) && c.moment >= 2) ? 'yes' : 'no' },
      { label: 'notes or gifts left', value: String(count(t, named('leave_note', 'give_gift'))) },
    ];
  },
};
