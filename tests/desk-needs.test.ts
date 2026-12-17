// "Needs you first" (#357, step 3): the list at the top of the desk, the count in the page title, and the rules for
// the desk refreshing itself. All pure, so they are tested from fixtures without a browser.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { esc } from '../client/src/desk/format';
import {
  buildNeeds,
  changedKeys,
  clock,
  needsHeadline,
  needsHtml,
  needsTitle,
  pauseReason,
  REFRESH_MS,
  staleOnReturn,
  totalNeeds,
  updatedText,
  type DeskState,
} from '../client/src/desk/needs';
import type { Ability, DescriptionChange, Proposal } from '../client/src/desk/types';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const EVIL = `<script>alert(1)</script>"'&`;

const proposal = (o: Partial<Proposal> = {}): Proposal => ({
  id: 1,
  at: NOW,
  artifactId: 7,
  channel: 'shop',
  title: 'Tower Light',
  description: 'A small ink study.',
  priceUsd: 3,
  status: 'pending',
  note: '',
  url: null,
  kind: 'work',
  artifactIds: [],
  payWhatYouWant: false,
  ...o,
});
const change = (o: Partial<DescriptionChange> = {}): DescriptionChange => ({
  id: 2,
  at: NOW,
  listingId: 9,
  title: 'Tower Light',
  before: 'Old words',
  after: 'New words',
  status: 'pending',
  note: '',
  ...o,
});
const ability = (o: Partial<Ability> = {}): Ability => ({
  id: 3,
  at: NOW,
  name: 'Evening walk',
  kind: 'ritual',
  description: 'Walk at dusk.',
  why: 'It calms it.',
  steps: [],
  status: 'pending',
  note: '',
  uses: 0,
  ...o,
});
const none = { proposals: [], descriptions: [], abilities: [], topUpDue: false };

/** One of everything, two releases. */
const busy = {
  proposals: [
    proposal({ id: 1 }),
    proposal({ id: 2, title: 'Second' }),
    proposal({ id: 3, status: 'awaiting_listing', title: 'Finish me' }),
    proposal({ id: 4, status: 'applied' }),
  ],
  descriptions: [change({ id: 5 }), change({ id: 6, status: 'applied' })],
  abilities: [
    ability({ id: 7, name: 'Asked' }),
    ability({ id: 8, name: 'Accepted', status: 'accepted' }),
    ability({ id: 9, status: 'active' }),
    ability({ id: 10, status: 'declined' }),
  ],
  topUpDue: true,
};

describe('the needs list', () => {
  it('counts each kind of open decision and leaves out the empty kinds', () => {
    const needs = buildNeeds(busy);
    expect(needs.map((n) => [n.kind, n.count])).toEqual([
      ['release', 2],
      ['description', 1],
      ['listing', 1],
      ['ability', 1],
      ['built', 1],
      ['topup', 1],
    ]);
    expect(buildNeeds({ ...none, topUpDue: true }).map((n) => n.kind)).toEqual(['topup']);
    expect(buildNeeds({ ...none, abilities: [ability({ status: 'accepted' })] }).map((n) => n.kind)).toEqual(['built']);
  });

  it('does not count what is already decided', () => {
    const decided = {
      proposals: [proposal({ status: 'rejected' }), proposal({ status: 'applied' })],
      descriptions: [change({ status: 'rejected' })],
      abilities: [ability({ status: 'active' }), ability({ status: 'retired' }), ability({ status: 'declined' })],
      topUpDue: false,
    };
    expect(buildNeeds(decided)).toEqual([]);
  });

  it('puts the kinds in the order the desk lists them, whatever order the data came in', () => {
    const shuffled = { ...busy, proposals: [...busy.proposals].reverse(), abilities: [...busy.abilities].reverse() };
    expect(buildNeeds(shuffled).map((n) => n.kind)).toEqual(['release', 'description', 'listing', 'ability', 'built', 'topup']);
  });

  it('says what each is, with the first one named', () => {
    const [release, , listing, ability_, built, topup] = buildNeeds(busy);
    expect(release.label).toBe('releases to review');
    expect(release.detail).toBe('Tower Light and 1 more');
    expect(listing.label).toBe('listing to finish');
    expect(listing.detail).toBe('Finish me');
    expect(ability_.label).toBe('ability request waiting');
    expect(built.label).toBe('accepted ability to mark as built');
    expect(topup.label).toBe('monthly top-up due');
    expect(topup.card).toBe('');
  });

  it('points each at its list and its first card; both kinds of ability go to the abilities list', () => {
    const byKind = Object.fromEntries(buildNeeds(busy).map((n) => [n.kind, n]));
    expect(byKind.release).toMatchObject({ target: 'pending', card: '#pending [data-id="1"]' });
    expect(byKind.description).toMatchObject({ target: 'descriptions', card: '#descriptions [data-description-id="5"]' });
    expect(byKind.listing).toMatchObject({ target: 'listing', card: '#listing [data-id="3"]' });
    expect(byKind.ability).toMatchObject({ target: 'abilities', card: '#abilities [data-ability-id="7"]' });
    expect(byKind.built).toMatchObject({ target: 'abilities', card: '#abilities [data-ability-id="8"]' });
    expect(byKind.topup.target).toBe('credit');
  });

  it("names another being's items with its name", () => {
    const needs = buildNeeds({ ...none, proposals: [proposal({ being: 'neighbour', beingName: 'Ilo' } as Partial<Proposal>)] });
    expect(needs[0].detail).toBe('Ilo: Tower Light');
  });

  it('draws one link per kind, and the top-up as a button', () => {
    const html = needsHtml(buildNeeds(busy), NOW);
    expect(html.match(/<li /g)).toHaveLength(6);
    expect(html).toContain('<a href="#pending" data-needs-go="#pending [data-id=&quot;1&quot;]"><strong>2</strong> releases to review</a>');
    expect(html).toContain('<button type="button" class="go" data-needs-topup>');
    expect(html).toContain('Monthly top-up due.');
    expect(html).not.toContain('Nothing needs you');
  });

  it('says so, and when it checked, when nothing needs the keeper', () => {
    const html = needsHtml(buildNeeds(none), NOW);
    expect(html).toBe(`<p class="meta">Nothing needs you right now. Checked at ${clock(NOW)}.</p>`);
    expect(needsHeadline([])).toBe('All clear');
  });

  it('escapes what the being wrote, in the text and in the link', () => {
    const html = needsHtml(
      buildNeeds({
        ...none,
        proposals: [proposal({ title: EVIL })],
        abilities: [ability({ name: EVIL, status: 'accepted' })],
      }),
      NOW,
    );
    expect(html).toContain(esc(EVIL));
    expect(html).not.toContain('<script');
    expect(html).not.toContain(EVIL);
  });

  it('writes the headline in words', () => {
    expect(needsHeadline(buildNeeds({ ...none, topUpDue: true }))).toBe('One thing needs you');
    expect(needsHeadline(buildNeeds(busy))).toBe('Seven things need you');
  });
});

describe('the page title', () => {
  it('shows how many decisions are open, not how many kinds', () => {
    const needs = buildNeeds(busy);
    expect(totalNeeds(needs)).toBe(7);
    expect(needsTitle(needs)).toBe("(7) Keeper's desk");
    expect(needsTitle(buildNeeds({ ...none, topUpDue: true }))).toBe("(1) Keeper's desk");
  });

  it('is plain when nothing waits', () => {
    expect(needsTitle([])).toBe("Keeper's desk");
  });
});

describe('the "Updated" line', () => {
  it('shows the time as hours and minutes', () => {
    expect(clock(NOW)).toMatch(/^\d{2}:\d{2}$/);
    expect(updatedText(NOW)).toBe(`Updated ${clock(NOW)}`);
  });
});

describe('redrawing only what changed', () => {
  const drawn = { pending: '<p>a</p>', listing: '<p>b</p>', abilities: '<p>c</p>' };

  it('redraws nothing when nothing changed', () => {
    expect(changedKeys(drawn, { ...drawn })).toEqual([]);
  });

  it('redraws only the sections whose HTML differs', () => {
    expect(changedKeys(drawn, { ...drawn, listing: '<p>b2</p>' })).toEqual(['listing']);
    expect(changedKeys(drawn, { pending: '<p>x</p>', listing: '<p>b</p>', abilities: '<p>y</p>' })).toEqual(['pending', 'abilities']);
  });

  it('draws a section that was never drawn, and ignores one that is no longer given', () => {
    expect(changedKeys(drawn, { listing: '<p>b</p>', history: '<p>h</p>' })).toEqual(['history']);
    expect(changedKeys({}, drawn)).toEqual(['pending', 'listing', 'abilities']);
  });

  it('sees a card appear or go as a change to its section only', () => {
    const before = { pending: '<div data-id="1"></div>', abilities: '<div data-ability-id="3"></div>' };
    const after = { pending: '<div data-id="1"></div><div data-id="2"></div>', abilities: before.abilities };
    expect(changedKeys(before, after)).toEqual(['pending']);
  });
});

describe('when the desk may refresh itself', () => {
  const calm: DeskState = { hidden: false, typing: false, unsent: false, busy: false };

  it('refreshes when the tab is showing and nothing is in use', () => {
    expect(pauseReason(calm)).toBeNull();
  });

  it.each([
    ['hidden', 'the tab is in the background'],
    ['typing', 'a box has focus'],
    ['unsent', 'there is unsent text'],
    ['busy', 'something is open or loading'],
  ] as const)('waits while %s', (key, why) => {
    expect(pauseReason({ ...calm, [key]: true })).toBe(why);
  });

  it('runs every minute, and catches up on return only after a whole minute away', () => {
    expect(REFRESH_MS).toBe(60_000);
    expect(staleOnReturn(NOW + 59_999, NOW)).toBe(false);
    expect(staleOnReturn(NOW + 60_000, NOW)).toBe(true);
  });
});

describe('the page', () => {
  const page = readFileSync(new URL('../client/admin.html', import.meta.url), 'utf8');
  const code = readFileSync(new URL('../client/src/admin.ts', import.meta.url), 'utf8');

  it('has the list, an Updated line with a Refresh button on every tab, and the lists the links go to', () => {
    for (const id of ['desk-needs', 'pending', 'listing', 'abilities', 'descriptions', 'credit', 'amount'])
      expect(page).toContain(`id="${id}"`);
    expect(page.match(/<span class="updated">/g)).toHaveLength(5);
    expect(page.match(/<button type="button" data-refresh>Refresh<\/button>/g)).toHaveLength(5);
  });

  it('draws every list through the change check, never straight into the page', () => {
    expect(code).not.toMatch(/\.innerHTML = (?!next)/);
  });
});
