import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fmtTime } from '../client/src/ui/dom';

// On a slow phone, filling the stream with a snapshot's 60-event backlog took about a second of the page's start: a
// new time formatter per event, a layout per event, and a reload asked for per event.
describe("filling the stream with a snapshot's backlog", () => {
  it('shows times exactly as before, with one formatter', () => {
    for (const at of [0, 1_765_400_000_000, 1_765_443_210_987, Date.now()])
      expect(fmtTime(at)).toBe(new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  });

  it('measures the stream only for live events, and does what the backlog asks for once, at its end', () => {
    const src = readFileSync('client/src/main.ts', 'utf8');
    expect(src).toContain('const atBottom = live && feed.scrollHeight');
    const add = src.slice(src.indexOf('function addEvent('), src.indexOf('let live = false'));
    // Every reload an event asks for goes through soon(): at once when live, else once after the backlog.
    for (const load of ['loadJournal()', 'loadBeliefs()', 'loadListings()', 'loadAbilities()', 'refreshStudio()', 'loadFollowLinks()'])
      expect(add).not.toContain(load);
    expect(src).toMatch(
      /events\.forEach\(addEvent\);\s*live = true;[\s\S]{0,200}afterBacklog\.forEach\(\(load\) => load\(\)\);\s*afterBacklog\.clear\(\);/,
    );
    // Every backlog goes through takeBacklog, so none skips what its events asked for.
    expect(src.match(/\.recentEvents\.forEach\(/g) ?? []).toHaveLength(0);
    expect(src).toContain('takeBacklog(s.recentEvents)');
  });
});
