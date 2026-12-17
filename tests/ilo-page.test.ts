import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { forShown, forThisBeing, hasTab, inStream, showBeing, shownBeing } from '../client/src/panel/whose';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// #264: the panel shows Murmel's page, or the neighbour's (Ilo), from the routes that already answer for it (#218).
describe('whose page the panel shows', () => {
  afterEach(() => showBeing(MURMEL));

  it("asks Murmel's routes as they always were, and another being's with ?being=", () => {
    expect(forShown('/api/journal', MURMEL)).toBe('/api/journal');
    expect(forShown('/api/journal', NEIGHBOUR)).toBe('/api/journal?being=neighbour');
    expect(forShown('/api/digest?day=2026-12-01', NEIGHBOUR)).toBe('/api/digest?day=2026-12-01&being=neighbour');
    showBeing(NEIGHBOUR);
    expect(forShown('/api/mind')).toBe('/api/mind?being=neighbour');
  });

  it("gives another being the tabs it has: Studio and Abilities (#266), but no Posts, which are Murmel's", () => {
    for (const t of ['feed', 'journal', 'beliefs', 'studio', 'posts', 'abilities']) expect(hasTab(t, MURMEL)).toBe(true);
    expect(['feed', 'journal', 'beliefs', 'studio', 'posts', 'abilities'].filter((t) => hasTab(t, NEIGHBOUR))).toEqual([
      'feed',
      'journal',
      'beliefs',
      'studio',
      'abilities',
    ]);
  });

  it("keeps the whole stream on Murmel's page, as before, and only its own lines on another's", () => {
    expect(inStream(undefined, MURMEL)).toBe(true);
    expect(inStream(NEIGHBOUR, MURMEL)).toBe(true);
    expect(inStream(NEIGHBOUR, NEIGHBOUR)).toBe(true);
    expect(inStream(undefined, NEIGHBOUR)).toBe(false); // Murmel's lines and the island's
  });

  it('drops a page that arrives after the visitor switched beings, so it never lands on the wrong page', async () => {
    let answer!: (v: string) => void;
    const pending = forThisBeing((id) => new Promise<string>((r) => (answer = (v) => r(`${v} for ${id}`))));
    showBeing(NEIGHBOUR);
    answer('journal');
    expect(await pending).toBeNull();
    expect(await forThisBeing(async (id) => id)).toEqual({ value: NEIGHBOUR });
    expect(shownBeing()).toBe(NEIGHBOUR);
  });
});

describe("the panel's pages for another being", () => {
  const els = new Map<
    string,
    { innerHTML: string; addEventListener: () => void; querySelectorAll?: () => never[]; hidden?: boolean; href?: string }
  >();
  const asked: string[] = [];
  beforeEach(() => {
    els.clear();
    asked.length = 0;
    vi.stubGlobal('location', { pathname: '/', origin: 'http://island' });
    vi.stubGlobal('document', {
      addEventListener: () => {},
      querySelectorAll: () => [],
      querySelector: () => null,
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, { innerHTML: '', addEventListener: () => {}, querySelectorAll: () => [] });
        return els.get(id);
      },
    });
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      const body = url.startsWith('/api/social?being=neighbour')
        ? {
            accounts: [{ platform: 'Bluesky', handle: 'ilo.bsky.social', url: 'https://bsky.app/profile/ilo.bsky.social' }],
            posts: [
              {
                at: 0,
                text: 'Moss on the shrine stones.',
                artifactId: null,
                links: [{ platform: 'Bluesky', url: 'https://bsky.app/p/1' }],
              },
            ],
          }
        : url.startsWith('/api/releases?being=neighbour')
          ? [
              {
                id: 4,
                kind: 'tip_jar',
                channel: 'shop',
                title: 'Tea for Ilo',
                priceUsd: 1,
                url: 'https://shop.example/l/tea',
                artifactId: 0,
              },
            ]
          : url.startsWith('/api/gallery')
            ? [
                { being: MURMEL, wall: 0, slot: 1, id: 3, title: 'Tide' },
                { being: NEIGHBOUR, wall: 1, slot: 0, id: 7, title: 'Shell Wall' },
                { being: 'wren', wall: 2, slot: 5, id: 9, title: 'No such frame' },
              ]
            : url.startsWith('/api/artifacts')
              ? [{ id: 7, kind: 'art', title: 'Shell Wall', statement: 'shells, in a row', status: 'draft', exhibitSlot: null }]
              : url.startsWith('/api/mind')
                ? { beliefs: ['Small things are worth noticing.'] }
                : url.startsWith('/api/journal')
                  ? [{ at: 0, text: 'The rowboat is still half full of rainwater.' }]
                  : url.startsWith('/api/wallet')
                    ? {
                        status: {
                          balance: 4.67,
                          spentToday: 0,
                          dailyCap: 0.5,
                          burnPerDay: 0.04,
                          incomeLast7d: 0,
                          hibernating: false,
                          capReached: false,
                        },
                      }
                    : [];
      return { ok: true, json: async () => body };
    });
  });
  afterEach(() => {
    showBeing(MURMEL);
    vi.unstubAllGlobals();
  });

  it("loads the neighbour's journal, projects, beliefs and wallet, with its own day summary, journal page and feed (#266)", async () => {
    const pages = await import('../client/src/panel/pages');
    showBeing(NEIGHBOUR);
    await pages.loadJournal();
    await pages.loadBeliefs();
    await pages.loadWallet();
    expect(asked.sort()).toEqual([
      '/api/digest?being=neighbour',
      '/api/journal?being=neighbour',
      '/api/mind?being=neighbour',
      '/api/projects?being=neighbour',
      '/api/wallet?being=neighbour',
    ]);
    expect(els.get('journal')!.innerHTML).toContain('half full of rainwater');
    expect(els.get('journal')!.innerHTML).toContain('href="/journal?being=neighbour"'); // its own (#266)
    expect(els.get('journal')!.innerHTML).toContain('href="/feed.xml?being=neighbour"');
    expect(els.get('beliefs')!.innerHTML).toContain('Small things are worth noticing.');
    expect(els.get('wallet')!.innerHTML).not.toBe('');
  });

  it("shows the neighbour's own works in its Studio, each with a share button, without touching the gallery (#266)", async () => {
    const { loadStudio } = await import('../client/src/panel/studio');
    const { host } = await import('../client/src/panel/host');
    const hung: unknown[] = [];
    host.setExhibits = (slots) => void hung.push(slots);
    showBeing(NEIGHBOUR);
    await loadStudio();
    expect(asked).toEqual(['/api/artifacts?being=neighbour']);
    const html = els.get('studio')!.innerHTML;
    expect(html).toContain('Shell Wall');
    expect(html).toContain('/api/artifacts/7/art.svg');
    expect(html).toContain('made on the island');
    expect(html).toContain('class="share"');
    expect(hung).toEqual([]);
    expect(els.get('welcome-today')).toBeUndefined(); // the welcome card is the island's: not the neighbour's work
    showBeing(MURMEL);
    asked.length = 0;
    await loadStudio();
    expect(asked).toEqual(['/api/artifacts']);
    // ... and Murmel's newest work goes on it, with a picture of the reserved size.
    expect(els.get('welcome-today')!.innerHTML).toContain('Shell Wall');
    expect(els.get('welcome-today')!.innerHTML).toContain('width="56" height="56"');
    expect(els.get('studio')!.innerHTML).toContain('class="share"');
    expect(hung).toEqual([]); // the gallery is hung from its own route, whoever's page is shown
  });

  it('describes the newest work, and says nothing when there is none (#336)', async () => {
    const { todayLine } = await import('../client/src/panel/studio');
    const work = { id: 5, kind: 'art', title: 'Tide <1>', statement: '', status: 'draft', exhibitSlot: null } as const;
    expect(todayLine([work, { ...work, id: 4 }])).toBe(
      '<img class="thumb" width="56" height="56" alt="" src="/api/artifacts/5/art.svg" /><span><small>Newest on the island</small>A drawing: <b>Tide &lt;1&gt;</b></span>',
    );
    expect(todayLine([{ ...work, kind: 'writing', source: 'poem' }])).toBe(
      '<span><small>Newest on the island</small>A poem: <b>Tide &lt;1&gt;</b></span>',
    );
    expect(todayLine([])).toBe('');
  });

  it("shows the shown being's own shop: Ilo's tip jar on Ilo's page, and Support only once it has something (#266)", async () => {
    const { loadListings } = await import('../client/src/panel/studio');
    const { host } = await import('../client/src/panel/host');
    host.activeTab = () => 'feed';
    host.beingName = () => 'Ilo';
    showBeing(NEIGHBOUR);
    await loadListings();
    expect(asked).toEqual(['/api/releases?being=neighbour', '/api/social?being=neighbour']);
    expect(els.get('support')!.hidden).toBe(false);
    expect(els.get('donate')).toMatchObject({ hidden: false, href: 'https://shop.example/l/tea' });
    expect(els.get('follow-links')!.innerHTML).toContain('/feed.xml?being=neighbour');
    // A being with nothing for sale has no Support button (the fake answers [] for anyone else).
    showBeing('wren');
    await loadListings();
    expect(els.get('support')!.hidden).toBe(true);
  });

  it("shows the shown being's own accounts and posts, and gives its page a Posts tab once it has some (#266)", async () => {
    const { loadFollowLinks } = await import('../client/src/panel/pages');
    const { hasTab } = await import('../client/src/panel/whose');
    const { host } = await import('../client/src/panel/host');
    host.beingName = () => 'Ilo';
    showBeing('wren');
    await loadFollowLinks();
    expect(hasTab('posts')).toBe(false); // no accounts: no Posts tab
    expect(els.get('follow-links')!.innerHTML).toContain('/feed.xml?being=wren');
    showBeing(NEIGHBOUR);
    await loadFollowLinks();
    expect(asked).toContain('/api/social?being=neighbour');
    expect(hasTab('posts')).toBe(true);
    expect(els.get('follow-links')!.innerHTML).toContain('https://bsky.app/profile/ilo.bsky.social');
    expect(els.get('posts')!.innerHTML).toContain('Moss on the shrine stones.');
    expect(els.get('posts')!.innerHTML).toContain('/feed.xml?being=neighbour');
    // The welcome card is the island's and speaks of Murmel: another being's accounts stay off it.
    expect(els.get('welcome-follow')?.innerHTML ?? '').toBe('');
    expect(hasTab('posts', MURMEL)).toBe(true);
    // The Follow button (#337) lists the shown being's accounts and its feed.
    expect(els.get('follow')!.hidden).toBe(false);
    expect(els.get('follow-list')!.innerHTML).toContain('href="https://bsky.app/profile/ilo.bsky.social"');
    expect(els.get('follow-list')!.innerHTML).toContain('href="/feed.xml?being=neighbour"');
  });

  it('keeps the Follow button away until there is an account, and still offers the feed on the welcome card (#337)', async () => {
    const pages = await import('../client/src/panel/pages');
    const { host } = await import('../client/src/panel/host');
    host.beingName = () => 'Murmel';
    await pages.loadFollowLinks(); // the stub has no accounts for Murmel
    expect(els.get('follow')!.hidden).toBe(true);
    expect(els.get('follow-list')!.innerHTML).toContain('href="/feed.xml"'); // the feed is always in the list
    expect(els.get('welcome-follow')!.hidden).toBe(false);
    expect(els.get('welcome-follow')!.innerHTML).toBe('Follow Murmel: <a href="/feed.xml" target="_blank" rel="noopener">RSS</a>');
  });

  it("names the maker of a shared work in a class of its own, which Murmel's updates leave alone (#266)", async () => {
    vi.resetModules();
    vi.stubGlobal('location', { pathname: '/work/7', origin: 'http://island', search: '' });
    const whose = await import('../client/src/panel/whose');
    whose.showBeing(NEIGHBOUR);
    (await import('../client/src/panel/host')).host.beingName = () => 'Ilo';
    await (await import('../client/src/panel/studio')).loadStudio();
    whose.showBeing(MURMEL); // these fresh modules are the ones the next tests import
    const html = els.get('studio')!.innerHTML;
    expect(html).toContain('class="plate"');
    expect(html).toContain('by <span class="maker-name">Ilo</span>');
    expect(html).not.toContain('being-name');
  });

  it("hangs every being's works on its own wall of The Gallery, whichever page is shown (#266)", async () => {
    const { loadGallery } = await import('../client/src/panel/studio');
    const { host } = await import('../client/src/panel/host');
    const hung: Array<Array<string | null>> = [];
    host.setExhibits = (slots) => void hung.push(slots);
    showBeing(NEIGHBOUR);
    await loadGallery();
    expect(asked).toEqual(['/api/gallery']);
    expect(hung).toEqual([
      [null, '/api/artifacts/3/art.svg', null, '/api/artifacts/7/art.svg', null, null, null, null, null], // no frame 5 on a wall
    ]);
  });

  it("asks Murmel's routes exactly as before when hers is shown", async () => {
    const pages = await import('../client/src/panel/pages');
    await pages.loadJournal();
    await pages.loadBeliefs();
    expect(asked.sort()).toEqual(['/api/digest', '/api/journal', '/api/mind', '/api/projects']);
    expect(els.get('journal')!.innerHTML).toContain('Read the whole journal on one page');
  });
});

describe('the switch on the island page', () => {
  const html = read('client/index.html');
  const main = read('client/src/main.ts');

  it('sits at the top of the panel, hidden until there is a second being', () => {
    expect(html).toMatch(/<header id="who">\s*<nav id="beings" role="tablist" aria-label="Whose page" hidden><\/nav>/);
    expect(main).toContain('el.hidden = list.length < 2;');
  });

  it("opens a being's page from the switch and from its tag on the island", () => {
    expect(main).toContain("tagEl.addEventListener('click', () => selectBeing(b.id));");
    expect(main).toMatch(/\$\('beings'\)\.addEventListener\('click'[\s\S]*?selectBeing\(b\.dataset\.being!\)/);
  });

  it("hides Murmel's own tabs and Support on another's page, and filters the stream", () => {
    const select = main.match(/function selectBeing\([^)]*\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(select).toContain('b.hidden = !hasTab(b.dataset.tab!)');
    expect(select).toContain("$('support').hidden = id !== MURMEL;");
    expect(select).toContain('.hidden = !inStream(');
    expect(main).toContain('div.hidden = !inStream(e.being);'); // and the lines that arrive later
  });

  it("keeps Murmel's live updates off another being's page", () => {
    expect(main).toMatch(/function renderAgent\(a: AgentState\) \{[\s\S]*?if \(shownBeing\(\) === MURMEL\) renderPanel\(a\);/);
  });
});
