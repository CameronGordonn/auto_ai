import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { NEIGHBOUR } from '../shared/beings';
import { Studio } from '../server/src/studio/artifacts';
import { Metrics } from '../server/src/world/metrics';
import { buildReview, returnedTo, weekInNumbers } from '../server/src/world/review';

// #388: the words that came back in its own titles this week, as a plain fact in its Sunday look-back.
describe('what came back in its titles', () => {
  it('counts each word and pair once per title, folds plurals, and leaves out small words', () => {
    expect(
      returnedTo([
        'Jars at First Light',
        'Jars in the Fog, Warm Inside',
        'Fog in the Jars',
        'Jars at First Light, a Slow Chime',
        'First Light from the Signal Tower',
        'The Glass Garden', // "glass" isn't folded to "glas"
        'Glass, Glass, Glass', // once per title
      ]),
    ).toEqual([
      { words: 'jar', titles: 4 },
      { words: 'first light', titles: 3 }, // the pair is named; "first" and "light" alone add nothing
    ]);
  });

  it('names a single word too when it came back more often than the pair that holds it', () => {
    const r = returnedTo(['First Light', 'First Light, Again', 'First Light at Dusk', 'Light Rain', 'Cold Light']);
    expect(r).toEqual([
      { words: 'light', titles: 5 },
      { words: 'first light', titles: 3 },
    ]);
  });

  it('names at most four, needs three titles, and is empty for a varied week', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].flatMap((w) => [`${w}${w}${w} one`, `${w}${w}${w} two`, `${w}${w}${w} three`]);
    expect(returnedTo(many)).toHaveLength(4);
    expect(returnedTo(['Tide Pool', 'Tide Line', 'Stone Song', 'Rain on Glass'])).toEqual([]);
    expect(returnedTo([])).toEqual([]);
  });

  it('is in the review and the look-back, from its own works of this window only', () => {
    const db = openDb(':memory:');
    const now = new Date(2027, 0, 17, 19, 0).getTime();
    const day = 86400_000;
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - 12 * day);
    const studio = new Studio(db);
    const make = (s: Studio, title: string, at: number) => s.create({ kind: 'art', title, statement: 'x', content: '{}', source: '' }, at);
    for (const t of ['Jars at Dawn', 'Jars in Fog', 'Jar of Seeds', 'Signal Tower']) make(studio, t, now - 2 * day);
    make(studio, 'Jars Long Ago', now - 10 * day); // the week before
    const ilo = new Studio(db, NEIGHBOUR);
    for (const t of ['Jars Too', 'Jars Again', 'Jars Thrice']) make(ilo, t, now - day); // another being's
    const deps = {
      db,
      beingName: 'Murmel',
      wallet: ledger.status(now),
      runway: ledger.runway(now),
      shop: [],
      metrics: new Metrics(db),
      requests: [],
      beliefs: [],
      goal: '',
      journal: [],
      version: 'x',
    };
    const r = buildReview(deps, 7, now);
    expect(r.returnedTo).toEqual({ titles: 4, words: [{ words: 'jar', titles: 3 }] });
    const text = weekInNumbers(r);
    expect(text).toContain('Words that came back in your titles (of 4): "jar" in 3.');
    const line = text.split('\n').find((l) => l.includes('came back'))!;
    expect(line).not.toMatch(/should|try|instead|new|different/i); // a fact, not advice (rule 9)

    // A varied week says nothing at all.
    const empty = openDb(':memory:');
    new Studio(empty);
    const emptyLedger = new Ledger(empty, { startUsd: 10, dailyCapUsd: 3, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now - day);
    const quiet = buildReview(
      { ...deps, db: empty, wallet: emptyLedger.status(now), runway: emptyLedger.runway(now), metrics: new Metrics(empty) },
      7,
      now,
    );
    expect(quiet.returnedTo).toEqual({ titles: 0, words: [] });
    expect(weekInNumbers(quiet)).not.toContain('came back');
  });
});
