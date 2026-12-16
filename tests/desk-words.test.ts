import { describe, expect, it } from 'vitest';
import { asSentence, listing, momentsLine, offerLine, platformName, waitingLine } from '../client/src/desk-words';

describe("the keeper's desk in words", () => {
  it('says plainly when nothing is waiting', () => {
    expect(waitingLine({ review: 0, listings: 0, abilities: 0, topUpDue: false })).toBe('Nothing is waiting for you.');
  });

  it('names everything that is waiting, in one sentence', () => {
    expect(waitingLine({ review: 1, listings: 0, abilities: 0, topUpDue: false })).toBe('Waiting for you: one release to review.');
    expect(waitingLine({ review: 0, descriptions: 2, listings: 0, abilities: 0, topUpDue: false })).toBe(
      'Waiting for you: two new listing descriptions.',
    );
    expect(waitingLine({ review: 2, listings: 1, abilities: 3, topUpDue: true })).toBe(
      'Waiting for you: two releases to review, one listing to finish, three ability requests and a monthly top-up.',
    );
    expect(waitingLine({ review: 12, listings: 0, abilities: 0, topUpDue: false })).toBe('Waiting for you: 12 releases to review.');
  });

  it('joins lists without middle dots', () => {
    expect(listing([])).toBe('');
    expect(listing(['a'])).toBe('a');
    expect(listing(['a', 'b'])).toBe('a and b');
    expect(listing(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('describes each kind of offer in a sentence', () => {
    const base = { channel: 'shop' as const, artifactId: 4, artifactIds: [4], priceUsd: 5, payWhatYouWant: false };
    expect(offerLine({ ...base, kind: 'work' })).toBe('Work 4 for the shop, $5.00.');
    expect(offerLine({ ...base, kind: 'work', payWhatYouWant: true })).toBe('Work 4 for the shop, $5.00 or more.');
    expect(offerLine({ ...base, kind: 'bundle', artifactIds: [1, 2, 3] })).toBe('A collection of three works for the shop, $5.00.');
    expect(offerLine({ ...base, kind: 'membership', priceUsd: 3 })).toBe('A monthly membership for the shop, $3.00 a month.');
    expect(offerLine({ ...base, kind: 'tip_jar', priceUsd: 1 })).toBe('A tip jar for the shop, from $1.00.');
    expect(offerLine({ ...base, kind: 'work', channel: 'github' })).toBe('Work 4 for GitHub.');
    expect(offerLine({ ...base, kind: 'work' })).not.toContain('·');
  });

  it('writes platforms and notes properly', () => {
    expect(platformName('bluesky')).toBe('Bluesky');
    expect(platformName('mastodon')).toBe('Mastodon');
    expect(platformName('threads')).toBe('Threads');
    expect(asSentence('listed on Gumroad')).toBe('Listed on Gumroad.');
    expect(asSentence('Wait until there are three.')).toBe('Wait until there are three.');
    expect(asSentence('  ')).toBe('');
  });

  it('sums up the last day of moments, naming the tool that fails most', () => {
    expect(momentsLine({ moments: 0, calls: 0, failedCalls: 0, topFailing: null, costUsd: 0 })).toBe('No moments in the last 24 hours.');
    expect(momentsLine({ moments: 1, calls: 2, failedCalls: 0, topFailing: null, costUsd: 0.004 })).toBe(
      'In the last 24 hours: one moment and two tool calls, none failed. Thinking cost $0.004.',
    );
    expect(
      momentsLine({ moments: 14, calls: 30, failedCalls: 3, topFailing: { name: 'write_journal', failures: 2 }, costUsd: 0.031 }),
    ).toBe('In the last 24 hours: 14 moments and 30 tool calls, 3 failed (10%), most often write_journal (2 times). Thinking cost $0.031.');
  });
});
