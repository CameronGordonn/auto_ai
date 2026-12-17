// A place does what its description promises (#331): the Tide Pool's water hums at dusk, and a being there then notices
// it. Elsewhere, or at another hour, nothing is said.
import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { PLACE_MOMENTS, perception } from '../server/src/brain/prompt';
import { openDb } from '../server/src/db';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;
const HUM = 'The water in the pool is humming softly: one low, even note.';

/** The first whole hour from NOW whose part of the day (as the island reckons it) falls in [from, to). */
function hourWhere(from: number, to: number): number {
  for (let t = NOW; t < NOW + 48 * HOUR; t += HOUR) {
    const h = World.dayPhase(t) * 24;
    if (h >= from && h < to) return t;
  }
  throw new Error('no such hour');
}

function seeAt(place: string, now: number): string {
  const world = new World(openDb(':memory:'), now);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Murmel', selfDescription: '', form: SEED_FORM, bornAt: now - 86_400_000, formHistory: [] };
  world.agent.locationId = place;
  return perception({
    world,
    now,
    wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
    newEvents: [],
    lastResults: [],
    memories: [],
    beliefs: [],
    work: [],
  });
}

describe('places do what their descriptions promise', () => {
  const dusk = hourWhere(17.5, 19.5);
  const morning = hourWhere(8, 10);

  it('at the Tide Pool at dusk, the being hears the water hum', () => {
    const seen = seeAt('tidepool', dusk);
    expect(seen).toMatch(/^It is dusk /m);
    expect(seen).toContain(`You are at Tide Pool [tidepool]. ${HUM}`);
  });

  it('not in the morning, and not from another place at dusk', () => {
    expect(seeAt('tidepool', morning)).not.toContain('humming');
    expect(seeAt('cove', dusk)).not.toContain('humming');
  });

  it('every place named in the table exists, and promises it in its own description', () => {
    const world = new World(openDb(':memory:'), NOW);
    for (const id of Object.keys(PLACE_MOMENTS)) expect(world.locations.get(id)?.description, id).toMatch(/hum/);
  });
});
