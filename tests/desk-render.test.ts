// The keeper's desk builds its HTML in pure modules (client/src/desk/): data in, string out. These tests render them
// without a browser: everything the being or a visitor wrote is escaped, each status gets the right buttons, empty
// states say so, and the opening line names what waits.
import { describe, expect, it } from 'vitest';
import {
  abilitiesList,
  abilityButtons,
  abilityCard,
  descriptionCard,
  descriptionsList,
  historyList,
  listingActions,
  listingList,
  proposalCard,
  reviewList,
  waitingSentence,
} from '../client/src/desk/cards';
import { esc, status, when, whoseLine, whoseName } from '../client/src/desk/format';
import { momentCard, momentsList } from '../client/src/desk/moments';
import { neighbourJournal, neighbourLine } from '../client/src/desk/neighbour';
import { filesPreview, giftPreview, scorePreview, textPreview, textThumb } from '../client/src/desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from '../client/src/desk/social';
import type {
  Ability,
  Chat,
  DescriptionChange,
  MentionRow,
  Moment,
  NeighbourInfo,
  Proposal,
  SocialInfo,
  WalletInfo,
} from '../client/src/desk/types';
import { alertsLine, openTipJar, tipJarLine, topUpDue, walletLine } from '../client/src/desk/wallet';

/** Hostile text, as a being, a visitor or a mention author could write it. */
const EVIL = `<script>alert(1)</script>"'&`;
/** The builder must show the text, never run it. */
const shows = (html: string) => {
  expect(html).toContain(esc(EVIL));
  expect(html).not.toContain('<script');
  expect(html).not.toContain(EVIL);
};

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const DAY = 86400_000;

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
  steps: [{ tool: 'move_to', input: { place: 'hill' } }],
  status: 'pending',
  note: '',
  uses: 0,
  ...o,
});
const wallet = (lastSupport: WalletInfo['lastSupport']): WalletInfo => ({
  balance: 12.5,
  lastSupport,
  status: { spentToday: 0.2, dailyCap: 1.5, burnPerDay: 0.4, incomeLast7d: 3 },
});

describe('format helpers', () => {
  it('escapes the five characters that matter', () => {
    expect(esc(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('writes statuses in plain words and falls back to the stored word', () => {
    expect(status('awaiting_listing')).toBe('approved, to be listed');
    expect(status('pending')).toBe('waiting for you');
    expect(status('some_new_state')).toBe('some new state');
  });

  it('names another being, never Murmel, and escapes the name', () => {
    expect(whoseName({})).toBe('');
    expect(whoseName({ being: 'murmel', beingName: 'Murmel' })).toBe('');
    expect(whoseName({ being: 'neighbour', beingName: 'Ilo' })).toBe('Ilo: ');
    expect(whoseName({ being: 'neighbour' })).toBe('neighbour: ');
    expect(whoseLine({ being: 'neighbour', beingName: 'Ilo' })).toBe('<strong>Ilo:</strong> ');
    shows(whoseName({ being: 'x', beingName: EVIL }));
    shows(whoseLine({ being: 'x', beingName: EVIL }));
  });
});

describe('release cards', () => {
  it('escape the title, the description and the being name', () => {
    shows(proposalCard(proposal({ title: EVIL }), '', ''));
    shows(proposalCard(proposal({ description: EVIL }), '', ''));
    shows(proposalCard(proposal({ being: 'neighbour', beingName: EVIL }), '', ''));
  });

  it('carry the id, the preview and the actions they are given', () => {
    const html = proposalCard(proposal({ id: 41 }), '<p>PREVIEW</p>', '<p>ACTIONS</p>');
    expect(html).toContain('data-id="41"');
    expect(html).toContain('<p>PREVIEW</p>');
    expect(html).toContain('<p>ACTIONS</p>');
    expect(html).toContain('Tower Light');
    expect(html).toContain(`Proposed ${when(NOW)}.`);
    expect(html).toContain('<small class="ref">Work 7, release 41</small>');
    expect(html).not.toContain('proposal 41');
  });

  it('offer Approve and Decline while a release waits, and a note to the being', () => {
    const html = reviewList([proposal()], ['']);
    expect(html).toContain('data-act="approve"');
    expect(html).toContain('data-act="reject"');
    expect(html).toContain('class="note"');
    expect(html).not.toContain('data-act="listed"');
  });

  it('offer the pictures and the listing form for an approved release that still needs listing', () => {
    const work = listingActions(proposal({ status: 'awaiting_listing', note: 'saved as a draft' }));
    expect(work).toContain('Saved as a draft');
    expect(work).toContain('href="/api/artifacts/7/art.png" download="work-7.png"');
    expect(work).toContain('>Read the text</a>');
    expect(work).toContain('>Download the picture</a>');
    expect(work).toContain('<label class="field"><span>Listing address');
    expect(work).toContain('<label class="field"><span>Gumroad product id');
    expect(work).toContain("I've listed it</button>");
    expect(work).not.toContain('placeholder="Gumroad');
    expect(work).toContain('class="url"');
    expect(work).toContain('class="product"');
    expect(work).toContain('data-act="listed"');
    expect(work).not.toContain('data-act="approve"');
    const bundle = listingActions(proposal({ kind: 'bundle', artifactIds: [4, 5] }));
    expect(bundle).toContain('>Download picture 1</a>');
    expect(bundle).toContain('>Download picture 2</a>');
    expect(bundle).toContain('/api/artifacts/5/text');
    expect(listingActions(proposal({ kind: 'membership' }))).not.toContain('Download');
  });

  it('escape the saved note that explains why a listing is still open', () => {
    shows(listingActions(proposal({ note: EVIL })));
  });

  it('say so when nothing waits', () => {
    expect(reviewList([], [])).toBe('<p class="meta">No releases are waiting for review.</p>');
    expect(listingList([], [])).toBe('<p class="meta">No listings to finish.</p>');
  });

  it('pair each card with its own preview', () => {
    const html = listingList([proposal({ id: 1 }), proposal({ id: 2 })], ['<i>ONE</i>', '<i>TWO</i>']);
    expect(html.indexOf('ONE')).toBeLessThan(html.indexOf('data-id="2"'));
    expect(html.indexOf('data-id="2"')).toBeLessThan(html.indexOf('TWO'));
  });
});

describe('previews', () => {
  it('escape file names and contents, written text, scores and titles', () => {
    shows(filesPreview([{ path: EVIL, content: 'x' }]));
    shows(filesPreview([{ path: 'a.js', content: EVIL }]));
    shows(textPreview({ form: EVIL, text: 'x' }));
    shows(textPreview({ form: 'poem', text: EVIL }));
    shows(scorePreview({ instrument: EVIL, tempo: 90, notes: [] }));
    shows(textThumb(EVIL));
  });

  it('cut long files and texts, and count the notes of a score', () => {
    expect(filesPreview([{ path: 'a', content: 'x'.repeat(3000) }])).toContain('x'.repeat(2000) + '</pre>');
    expect(textPreview({ form: 'poem', text: 'y'.repeat(5000) })).toContain('y'.repeat(4000) + '</pre>');
    expect(scorePreview({ instrument: 'lute', tempo: 90, notes: [1, 2, 3] })).toBe(
      '<p class="offer">Music for lute at 90 beats a minute, 3 notes.</p>',
    );
  });

  it('say what a membership or a tip jar is, with no files', () => {
    expect(giftPreview({ kind: 'membership', priceUsd: 3 })).toContain('A monthly gift of $3.00.');
    expect(giftPreview({ kind: 'tip_jar', priceUsd: 1 })).toContain('A one-off gift, from $1.00.');
    expect(giftPreview({ kind: 'tip_jar', priceUsd: 1 })).toContain('not an investment');
  });
});

describe('new words for live listings', () => {
  it('escape the title, both versions, the note and the being name', () => {
    shows(descriptionCard(change({ title: EVIL })));
    shows(descriptionCard(change({ before: EVIL })));
    shows(descriptionCard(change({ after: EVIL })));
    shows(descriptionCard(change({ status: 'applied', note: EVIL })));
    shows(descriptionCard(change({ being: 'neighbour', beingName: EVIL })));
  });

  it('show buttons only while the change waits', () => {
    const pending = descriptionCard(change());
    expect(pending).toContain('data-describe="approve">Approve and update the store</button>');
    expect(pending).toContain('data-describe="reject">Keep the old words</button>');
    expect(pending).toContain('class="note"');
    for (const s of ['applied', 'rejected']) expect(descriptionCard(change({ status: s }))).not.toContain('data-describe');
  });

  it('say how a decided change ended, with its note as a sentence', () => {
    const html = descriptionCard(change({ status: 'rejected', note: 'too long' }));
    expect(html).toContain('declined. Too long.');
  });

  it('list waiting words first and fold the decided ones away', () => {
    const html = descriptionsList([change({ id: 1 }), change({ id: 2, status: 'applied' }), change({ id: 3, status: 'rejected' })]);
    expect(html.indexOf('data-description-id="1"')).toBeLessThan(html.indexOf('<details>'));
    expect(html).toContain('<summary>Show two decided descriptions</summary>');
    expect(html.indexOf('<details>')).toBeLessThan(html.indexOf('data-description-id="2"'));
  });

  it('say so when none waits, and fold nothing when none is decided', () => {
    expect(descriptionsList([change({ status: 'applied' })])).toContain('No new descriptions to review.');
    expect(descriptionsList([])).toBe('<p class="meta">No new descriptions to review.</p>');
    expect(descriptionsList([change()])).not.toContain('<details>');
  });
});

describe('ability cards', () => {
  it('escape the name, description, reason, note, steps and being name', () => {
    shows(abilityCard(ability({ name: EVIL })));
    shows(abilityCard(ability({ description: EVIL })));
    shows(abilityCard(ability({ why: EVIL })));
    shows(abilityCard(ability({ note: EVIL })));
    shows(abilityCard(ability({ steps: [{ tool: EVIL, input: {} }] })));
    expect(abilityCard(ability({ steps: [{ tool: 't', input: { a: EVIL } }] }))).not.toContain('<script');
    shows(abilityCard(ability({ being: 'neighbour', beingName: EVIL })));
  });

  it('offer Approve for a routine and "Accept: a developer will build it" for a request while pending', () => {
    expect(abilityButtons({ kind: 'ritual', status: 'pending' })).toBe(
      '<button class="go" data-ability="approve">Approve</button><button data-ability="decline">Decline</button>',
    );
    expect(abilityButtons({ kind: 'request', status: 'pending' })).toBe(
      '<button class="go" data-ability="approve">Accept: a developer will build it</button><button data-ability="decline">Decline</button>',
    );
  });

  it('offer Mark as built once accepted, Switch it off once in use, and nothing after', () => {
    expect(abilityButtons({ kind: 'request', status: 'accepted' })).toBe(
      '<button class="go" data-ability="built">Mark as built</button><button data-ability="decline">Decline</button>',
    );
    expect(abilityButtons({ kind: 'ritual', status: 'active' })).toBe('<button data-ability="retire">Switch it off</button>');
    for (const s of ['declined', 'retired', 'built', 'whatever']) expect(abilityButtons({ kind: 'ritual', status: s })).toBe('');
    expect(abilityCard(ability({ status: 'declined' }))).not.toContain('class="note"');
    expect(abilityCard(ability({ status: 'active' }))).toContain('class="note"');
  });

  it('show the steps and use count of a ritual only', () => {
    const ritual = abilityCard(ability({ uses: 3 }));
    expect(ritual).toContain('1. move_to');
    expect(ritual).toContain('<details><summary>Its steps</summary><pre>1. move_to');
    expect(ritual).toContain('A routine it made from things it can already do');
    expect(abilityCard(ability({ kind: 'request' }))).toContain('which a developer would have to build');
    expect(ritual).toContain('<small class="ref">Ability 3</small>');
    expect(ritual).toContain('used 3 times');
    expect(abilityCard(ability({ uses: 1 }))).toContain('used once');
    const request = abilityCard(ability({ kind: 'request' }));
    expect(request).not.toContain('<pre>');
    expect(request).not.toContain('used');
  });

  it('list open requests first and fold the rest away', () => {
    const html = abilitiesList([
      ability({ id: 1, status: 'pending' }),
      ability({ id: 2, status: 'accepted' }),
      ability({ id: 3, status: 'active' }),
      ability({ id: 4, status: 'declined' }),
    ]);
    expect(html.indexOf('data-ability-id="2"')).toBeLessThan(html.indexOf('<summary>Show'));
    expect(html.indexOf('<summary>Show')).toBeLessThan(html.indexOf('data-ability-id="3"'));
    expect(html).toContain('<summary>Show two decided abilities</summary>');
  });

  it('say so when no request waits', () => {
    expect(abilitiesList([])).toBe('<p class="meta">It has asked for nothing new right now.</p>');
    expect(abilitiesList([ability({ status: 'active' })])).toContain('asked for nothing new');
  });
});

describe('history', () => {
  it('lists decided releases only, and escapes title, note and link', () => {
    const html = historyList([
      proposal({ id: 1, status: 'pending', title: 'WAITING' }),
      proposal({ id: 2, status: 'awaiting_listing', title: 'TOLIST' }),
      proposal({ id: 3, status: 'rejected', title: 'Gone', note: 'not now', url: 'https://x.test/a?b=1&c=2' }),
    ]);
    expect(html).not.toContain('WAITING');
    expect(html).not.toContain('TOLIST');
    expect(html).toContain('Gone: declined. Not now.');
    expect(html).toContain('<a href="https://x.test/a?b=1&amp;c=2" rel="noopener" target="_blank">See the listing</a>');
    shows(historyList([proposal({ status: 'applied', title: EVIL })]));
    shows(historyList([proposal({ status: 'applied', note: EVIL })]));
    expect(historyList([proposal({ status: 'applied', url: `https://x.test/"${EVIL}` })])).not.toContain('<script');
  });

  it('says so when nothing is decided', () => {
    expect(historyList([])).toBe('<p class="meta">Nothing decided yet.</p>');
    expect(historyList([proposal()])).toBe('<p class="meta">Nothing decided yet.</p>');
  });
});

describe('the line at the top of the desk', () => {
  it('says nothing waits on an empty desk', () => {
    expect(waitingSentence([], [], [], false)).toBe('Nothing is waiting for you.');
  });

  it('counts each thing that waits and names them in one sentence', () => {
    const all = [
      proposal({ id: 1 }),
      proposal({ id: 2 }),
      proposal({ id: 3, status: 'awaiting_listing' }),
      proposal({ id: 4, status: 'applied' }),
    ];
    const words = [change({ id: 1 }), change({ id: 2, status: 'applied' })];
    const abilities = [ability({ id: 1 }), ability({ id: 2, status: 'accepted' }), ability({ id: 3, status: 'active' })];
    expect(waitingSentence(all, words, abilities, true)).toBe(
      'Waiting for you: two releases to review, one new shop description, one listing to finish, one thing it asked for and a monthly top-up.',
    );
  });

  it('does not count accepted abilities, decided releases or decided words', () => {
    expect(
      waitingSentence([proposal({ status: 'rejected' })], [change({ status: 'rejected' })], [ability({ status: 'accepted' })], false),
    ).toBe('Nothing is waiting for you.');
  });

  it('can be only the top-up', () => {
    expect(waitingSentence([], [], [], true)).toBe('Waiting for you: a monthly top-up.');
  });
});

describe('wallet and tip jar', () => {
  it('says when the last top-up was, and that none is due within 30 days', () => {
    const line = walletLine(wallet({ at: NOW - 2 * DAY, amount: 5 }), NOW);
    expect(line).toBe(
      'Its wallet holds $12.50. It spends about $0.40 a day, with a limit of $1.50, and earned $3.00 this week. Your last top-up was $5.00, 2 days ago.',
    );
    expect(walletLine(wallet({ at: NOW - 1000, amount: 5 }), NOW)).toContain('$5.00, today.');
    expect(walletLine(wallet({ at: NOW - DAY, amount: 5 }), NOW)).toContain('1 day ago.');
    expect(topUpDue(wallet({ at: NOW - 29 * DAY, amount: 5 }), NOW)).toBe(false);
  });

  it('flags a top-up that is due after 30 days, or that never happened', () => {
    expect(walletLine(wallet({ at: NOW - 30 * DAY, amount: 5 }), NOW)).toContain('<span class="warn">A monthly top-up is due.</span>');
    expect(topUpDue(wallet({ at: NOW - 30 * DAY, amount: 5 }), NOW)).toBe(true);
    const never = walletLine(wallet(null), NOW);
    expect(never).toContain('No top-up is recorded yet.');
    expect(never).toContain('A monthly top-up is due.');
    expect(topUpDue(wallet(null), NOW)).toBe(true);
  });

  it('finds an open tip jar, and ignores decided ones and other releases', () => {
    const jar = proposal({ kind: 'tip_jar', status: 'published' });
    expect(openTipJar([proposal(), jar])).toBe(jar);
    expect(openTipJar([proposal({ kind: 'tip_jar', status: 'rejected' }), proposal({ status: 'published' })])).toBeUndefined();
  });

  it('describes the tip jar, escaping its title and link, or offers to open one', () => {
    shows(tipJarLine(proposal({ kind: 'tip_jar', status: 'published', title: EVIL })));
    expect(tipJarLine(proposal({ kind: 'tip_jar', status: 'pending', url: 'https://g.test/j?a=1&b=2' }))).toContain(
      '<a href="https://g.test/j?a=1&amp;b=2" target="_blank" rel="noopener">Open it</a>',
    );
    expect(tipJarLine(proposal({ kind: 'tip_jar', status: 'pending' }))).not.toContain('<a ');
    expect(tipJarLine(undefined)).toMatch(/^No tip jar yet\./);
  });

  it('says whether phone alerts are on', () => {
    expect(alertsLine(true)).toBe('Phone alerts are on.');
    expect(alertsLine(false)).toMatch(/^Phone alerts are off\. <a href="#setup" data-open-setup>/);
  });
});

describe('the neighbour', () => {
  const born: NeighbourInfo = {
    born: true,
    enabled: true,
    public: true,
    body: { identity: { name: 'Ilo', selfDescription: '' }, mode: 'awake', locationId: 'hill' },
    wallet: { balance: 2, spentToday: 0.1, dailyCap: 1 },
    works: [{ id: 1, kind: 'art', title: 'Moss' }],
  };

  it('says whether it is unborn, switched off or alive', () => {
    expect(neighbourLine({ born: false, enabled: false })).toBe('Switched off, and it has never arrived.');
    expect(neighbourLine({ born: false, enabled: true })).toMatch(/^It has not arrived yet/);
    expect(neighbourLine(born)).toBe(
      'Ilo is awake at hill, visible on the island. Its wallet holds $2.00; today $0.10 of its $1.00 limit. 1 works in its studio, latest “Moss”.',
    );
    const off = neighbourLine({ ...born, enabled: false, public: false, wallet: null, works: [] });
    expect(off).toContain('shown only to you (switched off)');
    expect(off).toContain('0 works in its studio.');
  });

  it('escapes its name, mode, place, latest work and journal', () => {
    shows(neighbourLine({ ...born, body: { identity: { name: EVIL, selfDescription: '' }, mode: 'awake', locationId: 'x' } }));
    shows(neighbourLine({ ...born, body: { identity: { name: 'Ilo', selfDescription: '' }, mode: EVIL, locationId: 'x' } }));
    shows(neighbourLine({ ...born, body: { identity: { name: 'Ilo', selfDescription: '' }, mode: 'awake', locationId: EVIL } }));
    shows(neighbourLine({ ...born, works: [{ id: 1, kind: 'art', title: EVIL }] }));
    shows(neighbourJournal({ ...born, journal: [{ at: NOW, text: EVIL }] }));
  });

  it('shows only its five latest journal lines', () => {
    const journal = Array.from({ length: 8 }, (_, i) => ({ at: NOW - i, text: `line${i}` }));
    const html = neighbourJournal({ ...born, journal });
    expect(html.match(/<p>/g)).toHaveLength(5);
    expect(html).toContain('line4');
    expect(html).not.toContain('line5');
    expect(neighbourJournal({ born: false, enabled: false })).toBe('');
  });
});

describe('social', () => {
  const info = (o: Partial<SocialInfo> = {}): SocialInfo => ({
    paused: false,
    accounts: [{ platform: 'bluesky', handle: 'murmel.bsky.social', followers: 1 }],
    posts: [],
    ...o,
  });
  const post = (o: Partial<SocialInfo['posts'][number]> = {}): SocialInfo['posts'][number] => ({
    id: 5,
    at: NOW,
    platform: 'bluesky',
    kind: 'post',
    text: 'Hello',
    status: 'posted',
    url: null,
    note: '',
    ...o,
  });
  const mention = (o: Partial<MentionRow> = {}): MentionRow => ({
    id: 1,
    platform: 'mastodon',
    author: 'bob',
    text: 'Hi',
    at: NOW,
    kind: 'reply',
    replied: false,
    url: null,
    held: '',
    ...o,
  });

  it('names the accounts, followers and other beings, and says when none are set up', () => {
    expect(accountsLine(info())).toBe('Posting as @murmel.bsky.social on Bluesky, with 1 follower.');
    expect(
      accountsLine(
        info({
          accounts: [
            { platform: 'bluesky', handle: 'a', followers: 2 },
            { platform: 'mastodon', handle: '', followers: null },
          ],
          others: [{ being: 'neighbour', name: 'Ilo', paused: true, accounts: [{ platform: 'bluesky', handle: 'ilo', followers: 0 }] }],
        }),
      ),
    ).toBe('Posting as @a on Bluesky, with 2 followers and @… on Mastodon. Ilo posts as @ilo on Bluesky, with 0 followers (paused).');
    expect(accountsLine(info({ accounts: [] }))).toMatch(/^No accounts connected yet\. <a href="#setup" data-open-setup>/);
  });

  it('escapes handles and being names', () => {
    shows(accountsLine(info({ accounts: [{ platform: 'bluesky', handle: EVIL, followers: null }] })));
    shows(accountsLine(info({ others: [{ being: 'x', name: EVIL, paused: false, accounts: [] }] })));
  });

  it('labels the pause switch, and hides it when nothing can post', () => {
    expect(pauseButton(info())).toEqual({ text: 'Pause all posting', className: '', hidden: false });
    expect(pauseButton(info({ paused: true }))).toEqual({ text: 'Let them post again', className: 'go', hidden: false });
    expect(pauseButton(info({ accounts: [] })).hidden).toBe(true);
    expect(pauseButton(info({ accounts: [], others: [{ being: 'n', name: 'N', paused: false, accounts: [] }] })).hidden).toBe(false);
  });

  it('escape each post', () => {
    shows(postsList([post({ text: EVIL })]));
    shows(postsList([post({ note: EVIL })]));
    shows(postsList([post({ being: 'x', beingName: EVIL })]));
    expect(postsList([post({ url: `https://x.test/"${EVIL}` })])).not.toContain('<script');
  });

  it('offer Delete only for a post that is up, and View it only with a link', () => {
    const up = postsList([post({ url: 'https://b.test/1' })]);
    expect(up).toContain('data-post="5"');
    expect(up).toContain('<a href="https://b.test/1" target="_blank" rel="noopener">View it</a>');
    expect(up).toContain('<button data-delete-post>Delete this post</button>');
    const upNoLink = postsList([post()]);
    expect(upNoLink).toContain('data-delete-post');
    expect(upNoLink).not.toContain('View it');
    const deleted = postsList([post({ status: 'deleted', url: 'https://b.test/1' })]);
    expect(deleted).toContain('View it');
    expect(deleted).not.toContain('data-delete-post');
    const failed = postsList([post({ status: 'failed', note: 'boom' })]);
    expect(failed).not.toContain('class="row"');
    expect(failed).toContain('Boom.');
  });

  it('say so when nothing was posted', () => {
    expect(postsList([])).toBe('<p class="meta">Nothing posted yet.</p>');
  });

  it('list muted handles with an Unmute button, escaped, or nothing', () => {
    expect(mutedLine([])).toBe('');
    expect(mutedLine(['a', 'b'])).toBe('Muted: @a <button data-unmute="a">Unmute</button>, @b <button data-unmute="b">Unmute</button>');
    shows(mutedLine([EVIL]));
  });

  it('escape each mention', () => {
    shows(mentionsList([mention({ author: EVIL })], []));
    shows(mentionsList([mention({ text: EVIL })], []));
    shows(mentionsList([mention({ kind: EVIL })], []));
    shows(mentionsList([mention({ being: 'x', beingName: EVIL })], []));
    expect(mentionsList([mention({ url: `https://x.test/"${EVIL}` })], [])).not.toContain('<script');
  });

  it('offer Mute unless the author is already muted, and link only https addresses', () => {
    expect(mentionsList([mention({ author: 'Bob' })], [])).toContain('data-mute="Bob">Mute</button>');
    expect(mentionsList([mention({ author: 'Bob' })], ['bob'])).not.toContain('data-mute');
    expect(mentionsList([mention({ url: 'https://m.test/1?a=1&b=2' })], [])).toContain('href="https://m.test/1?a=1&amp;b=2"');
    for (const url of ['http://m.test/', 'javascript:alert(1)', null])
      expect(mentionsList([mention({ url })], [])).not.toContain('View it');
  });

  it('say what became of each mention', () => {
    expect(mentionsList([mention()], [])).toContain('It has heard it.');
    expect(mentionsList([mention({ replied: true })], [])).toContain('It replied.');
    expect(mentionsList([mention({ held: 'muted' })], [])).toContain('Held: muted.');
    expect(mentionsList([mention({ held: 'blocked', replied: true })], [])).toContain('Held: blocked.');
    expect(mentionsList([mention({ being: 'neighbour', beingName: 'Ilo' })], [])).toContain('<strong>Ilo:</strong> @bob');
  });

  it('say so when there are no mentions', () => {
    expect(mentionsList([], [])).toBe('<p class="meta">No mentions yet.</p>');
  });

  const chat = (o: Partial<Chat> = {}): Chat => ({ id: 8, at: NOW, visitor: 'a visitor', text: 'Hello island', hidden: false, ...o });

  it("escape each visitor's chat line", () => {
    shows(chatsList([chat({ visitor: EVIL })]));
    shows(chatsList([chat({ text: EVIL })]));
    shows(chatsList([chat({ being: EVIL })]));
  });

  it('offer Hide for a line that shows and Show again for one that is hidden', () => {
    const shown = chatsList([chat()]);
    expect(shown).toContain('data-chat="8" data-hidden="1">Hide</button>');
    expect(shown).not.toContain('held');
    const hidden = chatsList([chat({ hidden: true, being: 'neighbour' })]);
    expect(hidden).toContain('data-chat="8" data-hidden="0">Show again</button>');
    expect(hidden).toContain('class="post held"');
    expect(hidden).toContain('(to neighbour). Hidden.');
  });

  it('say so when nobody has spoken', () => {
    expect(chatsList([])).toBe('<p class="meta">No visitor has said anything yet.</p>');
  });
});

describe('moments', () => {
  const moment = (o: Partial<Moment> = {}): Moment => ({
    id: 1,
    at: NOW,
    kind: 'moment',
    mode: 'awake',
    model: 'claude-x',
    costUsd: 0.004,
    thought: 'A quiet thought.',
    calls: [],
    ...o,
  });

  it('escape the thought, mode, model and every call', () => {
    shows(momentCard(moment({ thought: EVIL })));
    shows(momentCard(moment({ mode: EVIL })));
    shows(momentCard(moment({ model: EVIL })));
    const call = { name: 'post', args: '{}', ok: true, result: 'fine' };
    shows(momentCard(moment({ calls: [{ ...call, name: EVIL }] })));
    shows(momentCard(moment({ calls: [{ ...call, args: EVIL }] })));
    shows(momentCard(moment({ calls: [{ ...call, result: EVIL }] })));
    shows(momentCard(moment({ calls: [{ ...call, ok: false, result: EVIL }] })));
  });

  it('show a chip per call, red when it failed, and spell the failures out', () => {
    const html = momentCard(
      moment({
        calls: [
          { name: 'look', args: '{}', ok: true, result: 'ok!' },
          { name: 'post', args: '{"a":1}', ok: false, result: 'rate limited' },
        ],
      }),
    );
    expect(html).toContain('<span class="chip" title="ok!">look</span>');
    expect(html).toContain('<span class="chip fail" title="rate limited">post</span>');
    expect(html).toContain('<p class="fail-line">post failed: rate limited</p>');
    expect(html).toContain('<details><summary>Details</summary>');
    expect(html).toContain('post {&quot;a&quot;:1}\n  → failed: rate limited');
    expect(html).not.toContain('<p class="fail-line">look');
  });

  it('title a chip with ok or failed when the call returned nothing', () => {
    const html = momentCard(
      moment({
        calls: [
          { name: 'a', args: '', ok: true, result: '' },
          { name: 'b', args: '', ok: false, result: '' },
        ],
      }),
    );
    expect(html).toContain('title="ok">a</span>');
    expect(html).toContain('title="failed">b</span>');
  });

  it('say so when there were no calls or no thought, and label each kind', () => {
    const html = momentCard(moment({ thought: '' }));
    expect(html).toContain('It took no actions.');
    expect(html).not.toContain('class="text"');
    expect(html).not.toContain('<details>');
    expect(html).toContain('It woke and acted, ');
    expect(momentCard(moment({ kind: 'reflection' }))).toContain('A reflection, ');
    expect(momentCard(moment({ kind: 'tidy' }))).toContain('Its nightly tidy of its memory, ');
    expect(momentCard(moment({ kind: 'strange' as Moment['kind'] }))).toContain('It woke and acted, ');
    expect(momentCard(moment({ costUsd: 0.0234 }))).toContain('$0.023.');
  });

  it('say so when nothing was recorded, differently when only failures were asked for', () => {
    expect(momentsList([], false)).toBe('<p class="meta">Nothing recorded yet.</p>');
    expect(momentsList([], true)).toBe('<p class="meta">Nothing it tried failed in the last 14 days.</p>');
    expect(momentsList([moment({ id: 1 }), moment({ id: 2 })], false).match(/class="post"/g)).toHaveLength(2);
  });
});
