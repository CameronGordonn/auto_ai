import { describe, expect, it } from 'vitest';
import { activityOf, countMoment, emptyTally, tallyText } from '../server/src/brain/tally';
import { WORLD_TOOLS } from '../server/src/world/actions';

describe('how it spent its time', () => {
  it('knows what kind of activity every tool it has is', () => {
    for (const t of WORLD_TOOLS) expect(activityOf(t.name), t.name).not.toBeNull();
  });

  it('counts moments, actions by kind, and moments when it did nothing', () => {
    const t = emptyTally();
    countMoment(t, ['move_to']);
    countMoment(t, ['eat', 'look_around']);
    countMoment(t, ['sleep_for']);
    countMoment(t, []);
    countMoment(t, ['eat', 'plant']);
    expect(t).toEqual({ moments: 5, idle: 1, acts: { moving: 1, food: 3, looking: 1, rest: 1 } });
  });

  it('says it plainly, most first, and names what it did not do at all', () => {
    const t = emptyTally();
    countMoment(t, ['eat']);
    countMoment(t, ['eat', 'move_to']);
    countMoment(t, []);
    const text = tallyText(t);
    expect(text).toMatch(/^How you spent your time since you last reflected \(3 moments of thought\)/);
    expect(text.indexOf('food (eating, planting): 2')).toBeLessThan(text.indexOf('moving between places: 1'));
    expect(text).toContain('- moments when you did nothing: 1');
    expect(text).toMatch(/Nothing on: .*making things.*talking with people/);
    expect(tallyText(emptyTally())).toBe('');
  });
});
