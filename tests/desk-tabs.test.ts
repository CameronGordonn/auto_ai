// The keeper's desk in five tabs (#357, step 4): the hash routing, where every section lives, what each tab fetches,
// and the phone layout's rules. All pure or read from the files, so no browser is needed here; the real-browser
// check (bottom bar, 44 px targets, the jump between tabs) was done by hand and is described in the pull request.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { abilityCard, listingActions, reviewActions, shopList } from '../client/src/desk/cards';
import { loadTab, partErrorHtml, TAB_ROUTES, type Get } from '../client/src/desk/load';
import { buildNeeds } from '../client/src/desk/needs';
import {
  DEFAULT_TAB,
  hashFor,
  jumpPlan,
  nextTab,
  SECTIONS,
  TABS,
  TARGET_TABS,
  tabFromHash,
  tabLabel,
  type TabId,
} from '../client/src/desk/tabs';
import type { Ability, Proposal } from '../client/src/desk/types';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const page = read('client/admin.html');
const css = read('client/src/desk/desk.css');

describe('hash routing', () => {
  it('opens the tab the hash names', () => {
    for (const t of TABS) expect(tabFromHash(`#${t.id}`)).toBe(t.id);
    expect(TABS.map((t) => t.id)).toEqual(['needs', 'island', 'money', 'shop', 'closer']);
  });

  it('opens Needs you for an empty, unknown or odd hash', () => {
    for (const h of ['', '#', '#nope', '#Money', '#money/extra', '#setup', 'money'])
      expect(tabFromHash(h)).toBe(h === 'money' ? 'money' : DEFAULT_TAB);
    expect(DEFAULT_TAB).toBe('needs');
  });

  it('writes the hash a tab is reached by, and reads it back', () => {
    for (const t of TABS) expect(tabFromHash(hashFor(t.id))).toBe(t.id);
  });

  it('back and forward: a changed hash opens its tab, an unchanged one does nothing', () => {
    let current: TabId = 'needs';
    const visited: TabId[] = [];
    // The handler as the page runs it: nextTab says which tab to open, or null.
    const onHash = (hash: string) => {
      const tab = nextTab(hash, current);
      if (tab) {
        current = tab;
        visited.push(tab);
      }
    };
    onHash('#money');
    onHash('#shop');
    onHash('#money'); // back
    onHash('#money'); // the same hash again
    onHash('#shop'); // forward
    onHash('#gibberish'); // unknown: Needs you
    onHash('');
    expect(visited).toEqual(['money', 'shop', 'money', 'shop', 'needs']);
    expect(nextTab('#needs', 'needs')).toBeNull();
    expect(nextTab('#bogus', 'needs')).toBeNull();
    expect(nextTab('#bogus', 'island')).toBe('needs');
  });

  it('labels a tab with its count only when it has one', () => {
    expect(tabLabel('needs', 3)).toBe('Needs you 3');
    expect(tabLabel('needs', 0)).toBe('Needs you');
    expect(tabLabel('shop', 0)).toBe('Shop and social');
  });
});

/** Walk admin.html in order: each `data-section` belongs to the `data-panel` before it. */
function sectionsInHtml() {
  const found: Array<{ name: string; tab: string }> = [];
  let tab = '';
  for (const m of page.matchAll(/data-panel="([a-z]+)"|data-section="([a-z-]+)"/g)) {
    if (m[1]) tab = m[1];
    else found.push({ name: m[2], tab });
  }
  return found;
}

/** Which tab's panel holds the element with this id. */
function panelOf(id: string): string | undefined {
  const at = page.indexOf(`id="${id}"`);
  if (at < 0) return undefined;
  const panels = [...page.matchAll(/data-panel="([a-z]+)"/g)].filter((m) => m.index! < at);
  return panels.at(-1)?.[1];
}

describe('every section lives on exactly one tab', () => {
  it('maps each section of the page to the tab whose panel holds it', () => {
    const found = sectionsInHtml();
    expect(Object.fromEntries(found.map((s) => [s.name, s.tab]))).toEqual(SECTIONS);
  });

  it('names no section twice, so none sits on two tabs', () => {
    const names = sectionsInHtml().map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('leaves no section, details box or panel without a mapping', () => {
    const blocks = (page.match(/<section\b/g) ?? []).length + (page.match(/<details id=/g) ?? []).length;
    const mapped = sectionsInHtml().filter((s) => s.name !== 'needs-list').length;
    expect(blocks).toBe(mapped);
    expect(Object.keys(SECTIONS).length).toBe(sectionsInHtml().length);
    for (const t of TABS) expect(Object.values(SECTIONS)).toContain(t.id);
  });

  it('keeps every section the one-page desk had, each under a heading of its own', () => {
    const old = [
      'Waiting for review',
      'New descriptions for items in the shop',
      'Approved: now list these on Gumroad yourself',
      'Things it asked to be able to do',
      'Talk to it',
      "Visitors' chat",
      'Wallet',
      'The neighbour',
      'Tip jar',
      'Social',
      'What it has been doing',
      'History',
      'Setting up',
    ];
    for (const h of old) expect(page, h).toMatch(new RegExp(`<(h2|summary)>${h}</(h2|summary)>`));
    expect(page).toContain('id="desk-needs"');
  });

  it('puts the five tab links in the bar, in order, each pointing at its own hash', () => {
    const links = [...page.matchAll(/<a href="#([a-z]+)" data-tab-link="([a-z]+)"><span class="tab-name">([^<]+)<\/span>/g)];
    expect(links.map((m) => [m[1], m[2], m[3]])).toEqual(TABS.map((t) => [t.id, t.id, t.label]));
    for (const t of TABS) expect(page).toContain(`id="tab-${t.id}" class="tab-panel" data-panel="${t.id}"`);
  });
});

describe('a link in the Needs you list that points at another tab', () => {
  const NOW = Date.now();
  const proposal = (over: Partial<Proposal>): Proposal => ({
    id: 1,
    at: NOW,
    artifactId: 1,
    channel: 'shop',
    title: 'Tower Light',
    description: 'd',
    priceUsd: 3,
    status: 'pending',
    note: '',
    url: null,
    kind: 'work',
    artifactIds: [],
    payWhatYouWant: false,
    ...over,
  });
  const ability = (over: Partial<Ability>): Ability => ({
    id: 1,
    at: NOW,
    kind: 'request',
    name: 'Postcards',
    description: 'd',
    why: 'w',
    steps: [],
    status: 'pending',
    note: '',
    uses: 0,
    ...over,
  });

  it('knows the tab of every element the list can point at, and the page agrees', () => {
    for (const [id, tab] of Object.entries(TARGET_TABS)) expect(panelOf(id), id).toBe(tab);
  });

  it('every target the list builds is on the tab the plan says', () => {
    const needs = buildNeeds({
      proposals: [proposal({ id: 1 }), proposal({ id: 2, status: 'awaiting_listing' })],
      descriptions: [{ id: 1, at: NOW, listingId: 1, title: 't', before: 'a', after: 'b', status: 'pending', note: '' }],
      abilities: [ability({ id: 1 }), ability({ id: 2, status: 'accepted' })],
      topUpDue: true,
    });
    expect(needs.map((n) => n.kind)).toEqual(['release', 'description', 'listing', 'ability', 'built', 'topup']);
    for (const n of needs) expect(jumpPlan(n.target, 'needs').tab, n.kind).toBe(panelOf(n.target));
  });

  it('stays put when the card is on the open tab, and switches first when it is not', () => {
    expect(jumpPlan('pending', 'needs')).toEqual({ tab: 'needs', switchTab: false });
    expect(jumpPlan('credit', 'needs')).toEqual({ tab: 'money', switchTab: true });
    expect(jumpPlan('credit', 'money')).toEqual({ tab: 'money', switchTab: false });
    expect(jumpPlan('setup', 'island')).toEqual({ tab: 'closer', switchTab: true });
    expect(jumpPlan('unknown-id', 'shop')).toEqual({ tab: 'shop', switchTab: false });
  });
});

describe('each tab fetches only its own routes', () => {
  /** A server that answers every route with `{}`, and remembers what was asked. */
  const recorder = (fail: string[] = []) => {
    const asked: string[] = [];
    const get = (async (path: string) => {
      asked.push(path);
      if (fail.some((f) => path.startsWith(f))) throw new Error('boom');
      return {};
    }) as Get;
    return { asked, get };
  };

  it.each(TABS.map((t) => t.id))('%s asks for its own routes and nothing else', async (tab) => {
    const { asked, get } = recorder();
    const answers = await loadTab(tab, get);
    expect(asked.sort()).toEqual(Object.values(TAB_ROUTES[tab]).sort());
    expect(Object.keys(answers).sort()).toEqual(Object.keys(TAB_ROUTES[tab]).sort());
    expect(Object.values(answers).every((a) => a.ok)).toBe(true);
  });

  it('a tab never asks for what another tab owns alone', () => {
    const owner = (path: string) => TABS.filter((t) => Object.values(TAB_ROUTES[t.id]).includes(path)).map((t) => t.id);
    expect(owner('/api/admin/neighbour')).toEqual(['island']);
    expect(owner('/api/admin/social')).toEqual(['shop']);
    expect(owner('/api/admin/chats')).toEqual(['closer']);
    expect(owner('/api/admin/abilities')).toEqual(['needs']);
    expect(Object.values(TAB_ROUTES.needs)).not.toContain('/api/admin/social');
  });

  it('only names routes the server has, and together cover every read the one-page desk made', () => {
    const server = read('server/src/routes/admin.ts');
    const all = new Set(TABS.flatMap((t) => Object.values(TAB_ROUTES[t.id]).map((p) => p.split('?')[0])));
    for (const path of all) expect(server, path).toContain(`path: '${path}'`);
    for (const name of [
      'proposals',
      'descriptions',
      'abilities',
      'wallet',
      'neighbour',
      'alerts',
      'social',
      'social/mentions',
      'chats',
      'moments',
    ])
      expect(all.has(`/api/admin/${name}`), name).toBe(true);
  });

  it('the failed-only filter reaches the moments route of Look closer, and only there', async () => {
    const { asked, get } = recorder();
    await loadTab('closer', get, { failedOnly: true });
    expect(asked).toContain('/api/admin/moments?limit=60&failedOnly=1');
    const island = recorder();
    await loadTab('island', island.get, { failedOnly: true });
    expect(island.asked).toContain('/api/admin/moments?limit=1');
  });
});

describe('one failing route does not blank the tab', () => {
  const broken: Get = (async (path: string) => {
    if (path === '/api/admin/social/mentions') throw new Error('mentions are down');
    return { path };
  }) as Get;

  it('answers the failed route with its error and the others with their data', async () => {
    const answers = await loadTab('shop', broken);
    expect(answers.mentions).toEqual({ ok: false, error: 'mentions are down' });
    expect(answers.social).toEqual({ ok: true, value: { path: '/api/admin/social' } });
    expect(answers.proposals.ok).toBe(true);
  });

  it('never throws, even when every route fails', async () => {
    const answers = await loadTab('money', (async () => {
      throw new Error('unauthorized');
    }) as Get);
    expect(Object.values(answers).every((a) => !a.ok)).toBe(true);
  });

  it('says what failed in the section, escaped, with a Retry button', () => {
    const html = partErrorHtml('the <mentions>', 'it said "no" & left');
    expect(html).toContain('role="alert"');
    expect(html).toContain('&lt;mentions&gt;');
    expect(html).toContain('&quot;no&quot; &amp; left');
    expect(html).toContain('<button type="button" data-retry>Retry</button>');
  });
});

describe('shop and the cards', () => {
  const p = (over: Partial<Proposal>): Proposal => ({
    id: 4,
    at: 1,
    artifactId: 1,
    channel: 'shop',
    title: 'Tower Light',
    description: 'd',
    priceUsd: 3,
    status: 'published',
    note: '',
    url: 'https://x.gumroad.com/l/tower',
    kind: 'work',
    artifactIds: [],
    payWhatYouWant: false,
    ...over,
  });

  it('lists what is live in the shop, and says so when nothing is', () => {
    const html = shopList([p({}), p({ id: 5, title: 'Draft', status: 'rejected' })]);
    expect(html).toContain('Tower Light');
    expect(html).not.toContain('Draft');
    expect(html).toContain('href="https://x.gumroad.com/l/tower"');
    expect(shopList([])).toContain('Nothing is live in the shop yet.');
  });

  it('keeps the note behind an "Add a note" link, and the buttons in one stacked-on-phones group', () => {
    for (const html of [
      reviewActions(),
      abilityCard({
        id: 1,
        at: 1,
        kind: 'request',
        name: 'n',
        description: 'd',
        why: 'w',
        steps: [],
        status: 'pending',
        note: '',
        uses: 0,
      }),
    ]) {
      expect(html).toContain('<details class="add-note"><summary>Add a note</summary>');
      expect(html).toContain('<div class="actions">');
      expect(html.indexOf('class="actions"')).toBeLessThan(html.indexOf('class="add-note"'));
    }
    const review = reviewActions();
    expect(review.indexOf('data-act="approve"')).toBeLessThan(review.indexOf('data-act="reject"'));
    expect(review).toMatch(/class="go" data-act="approve"/);
    expect(review).not.toMatch(/class="go" data-act="reject"/);
    expect(listingActions(p({ status: 'awaiting_listing' }))).not.toContain('add-note');
  });
});

describe('the phone layout', () => {
  const phone = css.slice(css.lastIndexOf('@media (max-width: 700px)'));

  it('links the desk stylesheet and lets the page cover the screen to its edges', () => {
    expect(page).toContain('<link rel="stylesheet" href="/src/desk/desk.css" />');
    expect(page).toContain('viewport-fit=cover');
  });

  it('fixes the bar to the bottom under 700 px, at least 44 px tall, clear of the home indicator', () => {
    expect(phone).toMatch(/\.tab-bar \{[^}]*position: fixed;[^}]*bottom: 0/);
    expect(phone).toContain('env(safe-area-inset-bottom)');
    const tall = Number(phone.match(/\.tab-bar a \{[^}]*min-height: (\d+)px/)?.[1]);
    expect(tall).toBeGreaterThanOrEqual(44);
    expect(css.slice(0, css.lastIndexOf('@media (max-width: 700px)'))).toMatch(/\.tab-bar \{ display: flex/);
  });

  it('leaves room under the content for the bar', () => {
    const room = phone.match(/main \{ padding-bottom: calc\((\d+)px \+ (\d+)px \+ env\(safe-area-inset-bottom\)\)/);
    expect(room).not.toBeNull();
    expect(Number(room![1])).toBeGreaterThanOrEqual(Number(phone.match(/\.tab-bar a \{[^}]*min-height: (\d+)px/)![1]));
  });

  it('makes every button, select and input at least 44 px tall, and stacks Approve over Decline', () => {
    expect(phone).toMatch(/button, \.button, select, input:not\(\[type='checkbox'\]\) \{ min-height: 44px; \}/);
    expect(phone).toMatch(/\.actions \{ flex-direction: column;/);
    expect(phone).toMatch(/\.actions button \{ width: 100%; \}/);
  });
});
