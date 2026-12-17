// The keeper's desk is for a keeper who is not a developer (#357, step 2): no server settings in the flow, no browser
// pop-ups, a message bar that is announced, and a real label on every input.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { barClass, barHtml } from '../client/src/desk/bar';
import { abilitiesList, descriptionsList, historyList, listingList, reviewList } from '../client/src/desk/cards';
import { deletePostHtml, questions, sureHtml, sureStep } from '../client/src/desk/confirm';
import { momentsList } from '../client/src/desk/moments';
import { neighbourLine } from '../client/src/desk/neighbour';
import { giftPreview } from '../client/src/desk/previews';
import { accountsLine, chatsList, mentionsList, mutedLine, pauseButton, postsList } from '../client/src/desk/social';
import type { Ability, Chat, DescriptionChange, MentionRow, Moment, Proposal, SocialInfo, WalletInfo } from '../client/src/desk/types';
import { alertsLine, tipJarLine, walletLine } from '../client/src/desk/wallet';
import { buildNeeds, needsHeadline, needsHtml } from '../client/src/desk/needs';
import { doneLine, failureLine, momentsLine } from '../client/src/desk-words';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

const proposal = (o: Partial<Proposal> = {}): Proposal => ({
  id: 1,
  at: NOW,
  artifactId: 7,
  channel: 'shop',
  title: 'Tower Light',
  description: 'A small ink study.',
  priceUsd: 3,
  status: 'pending',
  note: 'saved as a draft',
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
  before: 'Old',
  after: 'New',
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
  uses: 1,
  ...o,
});
const wallet = (lastSupport: WalletInfo['lastSupport']): WalletInfo => ({
  balance: 12.5,
  lastSupport,
  status: { spentToday: 0.2, dailyCap: 1.5, burnPerDay: 0.4, incomeLast7d: 3 },
});
const moment: Moment = {
  id: 1,
  at: NOW,
  kind: 'moment',
  mode: 'awake',
  model: 'claude-x',
  costUsd: 0.004,
  thought: 'A quiet thought.',
  calls: [{ name: 'post', args: '{}', ok: false, result: 'rate limited' }],
};
const social: SocialInfo = { paused: false, accounts: [], posts: [] };
const mention: MentionRow = {
  id: 1,
  platform: 'mastodon',
  author: 'bob',
  text: 'Hi',
  at: NOW,
  kind: 'reply',
  replied: false,
  url: null,
  held: '',
};
const chat: Chat = { id: 8, at: NOW, visitor: 'a visitor', text: 'Hello', hidden: false };

/** Everything the desk's builders can say, in every state, as the page would show it. */
function everything(): string {
  const all = [
    proposal({ id: 1 }),
    proposal({ id: 2, status: 'awaiting_listing' }),
    proposal({ id: 3, kind: 'bundle', artifactIds: [4, 5], status: 'awaiting_listing' }),
    proposal({ id: 4, status: 'rejected' }),
    proposal({ id: 5, status: 'applied', url: 'https://x.test/a', being: 'neighbour', beingName: 'Ilo' }),
  ];
  return [
    reviewList([all[0]], ['']),
    reviewList([], []),
    listingList([all[1], all[2]], ['', '']),
    listingList([], []),
    descriptionsList([change(), change({ id: 3, status: 'applied' }), change({ id: 4, status: 'rejected' })]),
    descriptionsList([]),
    abilitiesList(
      ['pending', 'accepted', 'active', 'declined', 'retired'].flatMap((status) => [
        ability({ status }),
        ability({ status, kind: 'request' }),
      ]),
    ),
    abilitiesList([]),
    historyList(all),
    historyList([]),
    needsHtml(
      buildNeeds({ proposals: all, descriptions: [change()], abilities: [ability(), ability({ status: 'accepted' })], topUpDue: true }),
      NOW,
    ),
    needsHtml([], NOW),
    needsHeadline([]),
    walletLine(wallet(null), NOW),
    walletLine(wallet({ at: NOW, amount: 5 }), NOW),
    tipJarLine(undefined),
    tipJarLine(proposal({ kind: 'tip_jar', status: 'published', url: 'https://g.test/j' })),
    alertsLine(true),
    alertsLine(false),
    giftPreview({ kind: 'membership', priceUsd: 3 }),
    giftPreview({ kind: 'tip_jar', priceUsd: 1 }),
    accountsLine(social),
    accountsLine({ ...social, accounts: [{ platform: 'bluesky', handle: 'm', followers: 1 }] }),
    JSON.stringify(pauseButton(social)),
    postsList([]),
    postsList([{ id: 5, at: NOW, platform: 'bluesky', kind: 'post', text: 'Hello', status: 'posted', url: 'https://b.test/1', note: '' }]),
    mutedLine(['bob']),
    mentionsList([], []),
    mentionsList([mention, { ...mention, held: 'muted' }], []),
    chatsList([]),
    chatsList([chat, { ...chat, hidden: true }]),
    neighbourLine({ born: false, enabled: false }),
    neighbourLine({ born: false, enabled: true }),
    neighbourLine({
      born: true,
      enabled: true,
      body: { identity: { name: 'Ilo', selfDescription: '' }, mode: 'awake', locationId: 'hill' },
    }),
    momentsList([moment], false),
    momentsList([], true),
    momentsLine({ moments: 3, calls: 5, failedCalls: 1, topFailing: { name: 'post', failures: 1 }, costUsd: 0.01 }),
    sureHtml(questions.topUp(5, 'support')),
    sureHtml(questions.tipJar()),
    sureHtml(questions.mute('bob')),
    deletePostHtml(),
    barHtml('Approved.'),
    ['approve', 'reject', 'listed', 'built', 'retire'].map((a) => doneLine('release', a)).join(' '),
    failureLine(new Error('nope')),
  ].join('\n');
}

/** The part of the desk's page that is outside the one collapsed "Setting up" box. */
const SETUP_BLOCK = /<details id="setup"[^>]*>[\s\S]*?<\/details>/;
const ENV_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;

describe('server settings stay out of the flow', () => {
  it('no builder says .env or names an environment variable', () => {
    const html = everything();
    expect(html).not.toMatch(/\.env\b/);
    expect(html).not.toMatch(ENV_NAME);
    expect(html).not.toMatch(/\brestart\b/i);
  });

  it('the page has one collapsed Setting up box, and says nothing about settings outside it', () => {
    const page = read('client/admin.html');
    const box = page.match(SETUP_BLOCK);
    expect(box).not.toBeNull();
    expect(page.match(/<details id="setup"/g)).toHaveLength(1);
    expect(box![0]).not.toMatch(/<details[^>]*\bopen\b/);
    expect(box![0]).toContain('<summary>Setting up</summary>');
    expect(box![0]).toContain('.env');
    expect(box![0]).toContain('NTFY_TOPIC');
    expect(box![0]).toContain('GUMROAD_TOKEN');
    const outside = page.replace(SETUP_BLOCK, '');
    expect(outside).not.toMatch(/\.env\b/);
    expect(outside).not.toMatch(ENV_NAME);
    expect(outside).not.toMatch(/\brestart\b/i);
  });

  it('a missing account or service links to the box instead of explaining it', () => {
    for (const html of [accountsLine(social), alertsLine(false)]) expect(html).toContain('<a href="#setup" data-open-setup>');
  });

  it('keeps developer words out of what the keeper reads', () => {
    const words = (everything() + read('client/admin.html').replace(SETUP_BLOCK, '')).replace(/<[^>]*>/g, ' ');
    for (const jargon of [/\britual/i, /tool call/i, /\bgateway\b/i, /\bntfy\b/i, /\bproposal \d/i, /\bRetire\b/, /\bunder Proposals\b/]) {
      expect(words).not.toMatch(jargon);
    }
  });
});

describe('no browser pop-ups', () => {
  const files = ['client/src/admin.ts', ...readdirSync(new URL('../client/src/desk/', import.meta.url)).map((f) => `client/src/desk/${f}`)];

  it('looks at the entry script and every desk module', () => {
    expect(files.length).toBeGreaterThan(8);
  });

  it.each(files)('%s has no alert, confirm or prompt call', (file) => {
    expect(read(file)).not.toMatch(/(^|[^\w])(alert|confirm|prompt)\s*\(/);
  });
});

describe('the message bar', () => {
  const page = read('client/admin.html');

  it('is one polite live region', () => {
    expect(page.match(/role="status"/g)).toHaveLength(1);
    expect(page.match(/aria-live=/g)).toHaveLength(1);
    expect(page).toMatch(/<div id="bar" class="bar" role="status" aria-live="polite"><\/div>/);
  });

  it('shows a message with a way to dismiss it, and nothing when there is none', () => {
    expect(barHtml('Approved.')).toBe(
      '<span class="bar-text">Approved.</span> <button type="button" data-bar-close aria-label="Dismiss this message">Dismiss</button>',
    );
    expect(barHtml('')).toBe('');
  });

  it('escapes what it says and styles an error apart from good news', () => {
    expect(barHtml('<b>&')).toContain('&lt;b&gt;&amp;');
    expect(barClass('ok')).toBe('bar');
    expect(barClass('error')).toBe('bar bar-error');
    expect(failureLine(new Error('bad token'))).toMatch(/^That didn't work: /);
  });
});

describe('inline "are you sure?"', () => {
  it('runs the action only when the question is open and answered Yes', () => {
    expect(sureStep('idle', 'ask')).toEqual({ state: 'asking', run: false });
    expect(sureStep('asking', 'yes')).toEqual({ state: 'idle', run: true });
    expect(sureStep('asking', 'cancel')).toEqual({ state: 'idle', run: false });
  });

  it('never runs without a question, and a second Yes does nothing', () => {
    expect(sureStep('idle', 'yes')).toEqual({ state: 'idle', run: false });
    expect(sureStep('idle', 'cancel')).toEqual({ state: 'idle', run: false });
    const first = sureStep(sureStep('idle', 'ask').state, 'yes');
    expect(first.run).toBe(true);
    expect(sureStep(first.state, 'yes').run).toBe(false);
  });

  it('asks in the old words, with Yes and Cancel buttons that cannot submit a form', () => {
    expect(questions.topUp(5, 'support')).toBe('Add $5.00 to its wallet as monthly support?');
    expect(questions.topUp(2.5, 'income')).toBe('Add $2.50 to its wallet as income?');
    expect(questions.tipJar()).toBe('Create the tip jar on Gumroad now?');
    expect(questions.mute('bob')).toBe("Mute @bob? Their mentions won't reach it and it can't reply to them.");
    const html = sureHtml(questions.mute('bob'));
    expect(html).toContain('Are you sure?');
    expect(html).toContain('<button type="button" class="go" data-sure="yes">Yes</button>');
    expect(html).toContain('<button type="button" data-sure="cancel">Cancel</button>');
    expect(html).not.toMatch(/<button(?![^>]*type="button")/);
  });

  it('escapes the question, since a handle comes from outside', () => {
    expect(sureHtml(questions.mute('<script>x</script>'))).not.toContain('<script>');
  });

  it('asks for the reason to delete a post in a small form, with a labelled field', () => {
    const html = deletePostHtml();
    expect(html).toContain('<label class="field"><span>Why it is going');
    expect(html).toContain('class="reason"');
    expect(html).toContain('data-sure="yes">Yes, delete the post</button>');
    expect(html).toContain('data-sure="cancel">Cancel</button>');
  });
});

describe('labels and headings', () => {
  const page = read('client/admin.html');

  it('every input, select and text area on the page has a label', () => {
    const controls = [...page.matchAll(/<(input|select|textarea)\b[^>]*>/g)].map((m) => m[0]);
    expect(controls.length).toBeGreaterThan(8);
    for (const tag of controls) {
      if (/type="checkbox"/.test(tag)) continue; // its own label wraps it
      const id = tag.match(/\sid="([^"]+)"/)?.[1];
      expect(id, tag).toBeDefined();
      expect(page, tag).toContain(`for="${id}"`);
    }
  });

  it('every checkbox sits inside its label', () => {
    for (const m of page.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)) {
      const before = page.slice(0, m.index);
      expect(before.lastIndexOf('<label')).toBeGreaterThan(before.lastIndexOf('</label>'));
    }
  });

  it('no input uses its placeholder as its label', () => {
    for (const m of page.matchAll(/<input\b[^>]*placeholder="([^"]*)"[^>]*>/g)) expect(m[0]).toMatch(/id="token"/);
  });

  it('inputs on the cards are labelled and carry no placeholder-only wording', () => {
    const cards = [
      reviewList([proposal()], ['']),
      listingList([proposal({ status: 'awaiting_listing' })], ['']),
      descriptionsList([change()]),
      abilitiesList([ability()]),
      deletePostHtml(),
    ].join('');
    const inputs = cards.match(/<input\b[^>]*>/g) ?? [];
    expect(inputs.length).toBeGreaterThanOrEqual(5);
    // Each input sits inside a label element.
    expect(cards.match(/<label class="field">/g)!.length).toBe(inputs.length);
    expect(cards).not.toMatch(/placeholder="[^"h]/);
  });

  it('the opening line is a heading, and says what to do with an approved listing', () => {
    expect(page).toMatch(/<h2 id="waiting" class="lede">/);
    expect(page).toContain('make the product on Gumroad by hand');
    expect(page).toContain('paste its web address and its Gumroad product id');
    expect(page).toContain('Waiting for review');
    expect(page).not.toContain('wait under Proposals');
  });
});
