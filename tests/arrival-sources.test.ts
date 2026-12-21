import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrivalFrom, VIA_SOURCES } from '../shared/via';
import { arrivals, arrivalsText, shopArrivals } from '../server/src/world/metrics';

// #398: 24 visits in the week of 14 Dec, and none had a source. Every arrival now falls into a known bucket.
describe('where an untagged arrival came from', () => {
  it('sorts it by the referrer: search, another website, direct, or a move within the island', () => {
    expect(arrivalFrom('https://www.google.com/', 'murmel.example')).toBe('search');
    expect(arrivalFrom('https://news.ycombinator.com/item?id=1', 'murmel.example')).toBe('elsewhere');
    expect(arrivalFrom('https://bsky.app/', 'murmel.example')).toBe('elsewhere');
    expect(arrivalFrom('', 'murmel.example')).toBe('direct');
    expect(arrivalFrom('not a url', 'murmel.example')).toBe('direct');
    // From one of its own work or journal pages (Caddy sends the address within the site): not an arrival.
    expect(arrivalFrom('https://murmel.example/work/166', 'murmel.example')).toBeNull();
  });

  it('shows the new sources in words, and keeps untagged shop clicks out of the count by platform', () => {
    expect(VIA_SOURCES).toEqual(expect.arrayContaining(['elsewhere', 'direct']));
    const a = arrivals({ 'via:elsewhere': 20, 'via:direct': 4, 'via:bluesky': 1 });
    expect(arrivalsText(a)).toBe('Bluesky 1, links on other websites 20, no link it could see (typed, a bookmark, or an app) 4');
    expect(shopArrivals({ 'shop_via:direct': 2, 'shop_via:bluesky': 3 })).toEqual({ bluesky: 3 });
  });
});

describe('counting an arrival in the page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** Load the page's counting once, as a browser would, and return what it reported. */
  async function land(o: { search?: string; referrer?: string; host?: string; session?: Map<string, string> }) {
    const beacons: string[] = [];
    const session = o.session ?? new Map<string, string>();
    vi.stubGlobal('location', { pathname: '/', search: o.search ?? '', hash: '', hostname: o.host ?? 'murmel.example' });
    vi.stubGlobal('history', { replaceState: () => {} });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => void session.set(k, v),
    });
    vi.stubGlobal('navigator', { sendBeacon: (url: string) => void beacons.push(decodeURIComponent(url.split('k=')[1])) });
    vi.stubGlobal('document', { referrer: o.referrer ?? '', addEventListener: () => {} });
    vi.resetModules();
    await import('../client/src/ui/clicks');
    return { beacons, session };
  }

  it('counts each kind of arrival once', async () => {
    expect((await land({ referrer: 'https://example.org/a-blog-post' })).beacons).toEqual(['via:elsewhere']);
    expect((await land({ referrer: '' })).beacons).toEqual(['via:direct']);
    expect((await land({ referrer: 'https://duckduckgo.com/' })).beacons).toEqual(['via:search']);
    expect((await land({ search: '?via=bluesky', referrer: 'https://bsky.app/' })).beacons).toEqual(['via:bluesky']);
    expect((await land({ referrer: 'https://murmel.example/work/3' })).beacons).toEqual([]);
  });

  it('counts a visit once: a reload or a second tagged link in the same tab adds nothing', async () => {
    const first = await land({ search: '?via=bluesky', referrer: 'https://bsky.app/' });
    // The address was tidied, so the reload has no tag, but the browser keeps the referrer.
    expect((await land({ referrer: 'https://bsky.app/', session: first.session })).beacons).toEqual([]);
    expect((await land({ search: '?via=mastodon', session: first.session })).beacons).toEqual([]);
  });

  it('counts nothing rather than twice when storage is blocked', async () => {
    vi.resetModules();
    const beacons: string[] = [];
    vi.stubGlobal('location', { pathname: '/', search: '', hash: '', hostname: 'murmel.example' });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    vi.stubGlobal('navigator', { sendBeacon: (url: string) => void beacons.push(url) });
    vi.stubGlobal('document', { referrer: '', addEventListener: () => {} });
    await import('../client/src/ui/clicks');
    expect(beacons).toEqual([]);
  });
});
