import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// #381: a drawing in the Studio grid opens when its picture is tapped, shows its statement as text, and counts a look,
// as Play and Read already do for music and writing.
describe('looking at a drawing in the Studio', () => {
  type El = { innerHTML: string; addEventListener: (t: string, f: (e: unknown) => unknown) => void; querySelectorAll: () => never[] };
  const els = new Map<string, El>();
  const listeners = new Map<string, (e: unknown) => unknown>();
  const beacons: string[] = [];
  let focused = '';
  const works = [
    { id: 7, kind: 'art', title: 'Jars in the Fog', statement: 'warm light & cold glass', status: 'released', exhibitSlot: null },
    { id: 8, kind: 'writing', source: 'poem', title: 'Fog', statement: 'a short one', status: 'draft', exhibitSlot: null },
  ];

  beforeAll(() => {
    vi.stubGlobal('location', { pathname: '/', origin: 'http://island', search: '', hash: '' });
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('navigator', { sendBeacon: (url: string) => void beacons.push(url) });
    vi.stubGlobal('document', {
      referrer: '',
      addEventListener: () => {},
      querySelectorAll: () => [],
      querySelector: (sel: string) => ({ focus: () => void (focused = sel) }),
      getElementById: (id: string) => {
        if (!els.has(id))
          els.set(id, { innerHTML: '', addEventListener: (_t, f) => void listeners.set(id, f), querySelectorAll: () => [] });
        return els.get(id);
      },
    });
    vi.stubGlobal('fetch', async (url: string) => ({ ok: true, json: async () => (url.startsWith('/api/artifacts') ? works : []) }));
  });
  afterAll(() => vi.unstubAllGlobals());

  /** A tap on the picture of work `id`, as the browser would deliver it to the Studio's listener. */
  const tap = (id: number) => {
    const card = { dataset: { id: String(id), title: 'Jars in the Fog' } };
    const btn = { classList: { contains: (c: string) => c === 'look' }, closest: () => card };
    return listeners.get('studio')!({ target: { closest: () => btn } });
  };

  it('shows each drawing as a button, small, with its statement only on hover until opened', async () => {
    const { loadStudio } = await import('../client/src/panel/studio');
    await loadStudio();
    const html = els.get('studio')!.innerHTML;
    expect(html).toContain('<button class="look" type="button" aria-expanded="false" title="warm light &amp; cold glass">');
    expect(html).not.toContain('<p class="statement">');
    expect(html).not.toContain('class="open"');
  });

  it('opens it full width with its statement as text, and counts one look', async () => {
    await tap(7);
    const html = els.get('studio')!.innerHTML;
    expect(html).toContain('<figure data-id="7" data-title="Jars in the Fog" class="open">');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('<p class="statement">warm light &amp; cold glass</p>');
    expect(beacons).toEqual(['/api/click?k=work_open%3A7']);
    expect(focused).toBe('#studio [data-id="7"] .look'); // focus stays on the picture after the redraw
  });

  it('stays open when the Studio refreshes, and closing it counts nothing', async () => {
    const { loadStudio } = await import('../client/src/panel/studio');
    await loadStudio();
    expect(els.get('studio')!.innerHTML).toContain('class="open"');
    await tap(7);
    expect(els.get('studio')!.innerHTML).not.toContain('class="open"');
    expect(beacons).toHaveLength(1);
  });
});
