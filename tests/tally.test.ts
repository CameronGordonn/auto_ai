import { describe, expect, it } from 'vitest';
import { activityOf, countMoment, emptyTally, reflectModeFor, tallyText, type Tally } from '../server/src/brain/tally';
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

describe('choosing the reflection model', () => {
  const tally = (moments: number, idle: number, acts: Tally['acts']): Tally => ({ moments, idle, acts });

  it('uses quick for a quiet stretch or a routine one with no making and no people', () => {
    expect(reflectModeFor(emptyTally(), 'normal').mode).toBe('quick');
    expect(reflectModeFor(tally(10, 7, { rest: 3 }), 'normal')).toMatchObject({ mode: 'quick', why: expect.stringMatching(/^quiet: 10 moments, 7 idle/) });
    // The back-and-forth: moving, sleeping, waking, a little eating.
    expect(reflectModeFor(tally(40, 5, { moving: 25, rest: 12, food: 3, self: 1 }), 'normal')).toMatchObject({ mode: 'quick', why: expect.stringMatching(/^routine/) });
  });

  it('uses normal once there is making, people, or several kinds of activity', () => {
    expect(reflectModeFor(tally(12, 2, { moving: 8, rest: 3, making: 1 }), 'normal').mode).toBe('normal');
    expect(reflectModeFor(tally(12, 2, { moving: 8, rest: 3, people: 1 }), 'normal').mode).toBe('normal');
    expect(reflectModeFor(tally(12, 2, { moving: 3, shop: 2, self: 2, abilities: 1 }), 'normal').mode).toBe('normal');
    // Visitors who came by count as time with people, even on a quiet day.
    expect(reflectModeFor(tally(10, 8, { rest: 2 }), 'normal', 2)).toMatchObject({ mode: 'normal', why: expect.stringContaining('people 2') });
  });

  it('uses deep only for a full stretch, and never above the ceiling', () => {
    const full = tally(30, 2, { moving: 5, rest: 3, food: 2, making: 4, people: 3, shop: 1 });
    expect(reflectModeFor(full, 'deep')).toMatchObject({ mode: 'deep', why: expect.stringMatching(/^full/) });
    expect(reflectModeFor(full, 'normal').mode).toBe('normal');
    expect(reflectModeFor(full, 'quick').mode).toBe('quick');
    expect(reflectModeFor(tally(30, 2, { moving: 5, rest: 3, food: 2, making: 1, people: 3, shop: 1 }), 'deep').mode).toBe('normal'); // one work is not plenty
  });
});
