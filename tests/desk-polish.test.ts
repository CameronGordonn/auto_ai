// The keeper's desk, step 5 (#357): the count on any tab, colour contrast in light and dark, where the focus goes after
// an action, calm motion, and the keeper's guide. The pure parts are tested directly; the CSS and HTML as text.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadNeedsCount, needsFromAnswers } from '../client/src/desk/count';
import { focusAfter, focusLost } from '../client/src/desk/focus';
import { TAB_ROUTES } from '../client/src/desk/load';
import { REDUCED_MOTION, scrollBehavior } from '../client/src/desk/motion';
import { needsTitle } from '../client/src/desk/needs';
import { tabFromHash } from '../client/src/desk/tabs';
import type { Proposal } from '../client/src/desk/types';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

const proposal = (id: number, status: Proposal['status']) =>
  ({ id, at: NOW, artifactId: id, channel: 'shop', title: `Work ${id}`, description: 'd', status, kind: 'work' }) as unknown as Proposal;

describe('the count of what needs the keeper, on any tab', () => {
  const fixtures: Record<string, unknown> = {
    '/api/admin/proposals': [proposal(1, 'pending'), proposal(2, 'pending'), proposal(3, 'awaiting_listing')],
    '/api/admin/descriptions': [],
    '/api/admin/abilities': [],
    '/api/admin/wallet': { balance: 5, status: {}, lastSupport: { at: NOW - 86400_000, amount: 5 } },
  };

  it('opens the Money tab for #money, so the count must not wait for the Needs tab', () => {
    expect(tabFromHash('#money')).toBe('money');
  });

  it('asks for exactly the routes the Needs tab uses, and nothing else', async () => {
    const asked: string[] = [];
    const get = async <T>(path: string) => {
      asked.push(path);
      return fixtures[path] as T;
    };
    const { needs, errors } = await loadNeedsCount(get, NOW);
    expect(asked.sort()).toEqual(Object.values(TAB_ROUTES.needs).sort());
    expect(errors).toEqual([]);
    expect(needs.map((n) => [n.kind, n.count])).toEqual([
      ['release', 2],
      ['listing', 1],
    ]);
    expect(needsTitle(needs)).toBe("(3) Keeper's desk");
  });

  it('counts a top-up that is due, and says which routes failed without throwing', async () => {
    const get = async <T>(path: string): Promise<T> => {
      if (path.endsWith('/proposals')) throw new Error('boom');
      return (path.endsWith('/wallet') ? { balance: 1, status: {}, lastSupport: null } : []) as T;
    };
    const { needs, errors } = await loadNeedsCount(get, NOW);
    expect(needs.map((n) => n.kind)).toEqual(['topup']);
    expect(errors).toEqual(['boom']);
  });

  it('reports every route failing as errors with no needs', () => {
    const bad = { ok: false as const, error: 'down' };
    const r = needsFromAnswers({ proposals: bad, descriptions: bad, abilities: bad, wallet: bad, brains: bad }, NOW);
    expect(r.needs).toEqual([]);
    expect(r.errors).toHaveLength(Object.keys(TAB_ROUTES.needs).length);
  });

  it('is fetched by every tab other than Needs when it loads', () => {
    expect(read('client/src/admin.ts')).toMatch(/tab === 'needs' \? Promise\.resolve\(\) : refreshCount\(\)/);
  });
});

// WCAG contrast from the colours the desk really uses: the island's variables (style.css) and the desk's own (desk.css).
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const vars = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));

describe('colour contrast, light and dark', () => {
  const style = read('client/src/style.css');
  const desk = read('client/src/desk/desk.css');
  const light = {
    ...vars(style.match(/^:root \{([^}]*)\}/m)![1]),
    ...vars([...desk.matchAll(/^:root(?::root)? \{([^}]*)\}/gm)].map((m) => m[1]).join(' ')),
  };
  const dark = {
    ...vars(style.match(/@media \(prefers-color-scheme: dark\) \{\s*:root[^{]*\{([^}]*)\}/)![1]),
    ...vars(desk.match(/@media \(prefers-color-scheme: dark\) \{ :root[^{]*\{([^}]*)\}/)![1]),
  };

  it('reads real colours for both modes', () => {
    expect(light.bg).toMatch(/^#/);
    expect(dark.bg).toMatch(/^#/);
    expect(light.bg).not.toBe(dark.bg);
    expect(dark['on-warn']).toBeDefined();
  });

  // [name, text, background]: the pairs the desk draws text in.
  const pairs: Array<[string, string, string]> = [
    ['text on the page', 'ink', 'bg'],
    ['text on a shaded box', 'ink', 'foam'],
    ['quiet text on the page', 'muted', 'bg'],
    ['quiet text on a shaded box', 'muted', 'foam'],
    ['links on the page', 'accent', 'bg'],
    ['links on a shaded box', 'accent', 'foam'],
    ['white on the main button and the open tab', 'white', 'accent-bg'],
    ['warnings and errors on the page', 'warn', 'bg'],
    ['errors in the message bar', 'warn', 'foam'],
    ['the count badge', 'on-warn', 'warn'],
  ];
  for (const [mode, c] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    for (const [name, fg, bg] of pairs) {
      it(`${mode}: ${name} is at least 4.5:1`, () => {
        const colours: Record<string, string> = { ...c, white: '#ffffff' };
        expect(ratio(colours[fg], colours[bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe('focus after an action', () => {
  it('stays on the same card when it is still there', () => {
    expect(focusAfter(['1', '2', '3'], ['1', '2', '3'], '2')).toEqual({ kind: 'card', key: '2' });
  });
  it('moves to the next card when the acted one is gone', () => {
    expect(focusAfter(['1', '2', '3'], ['1', '3'], '2')).toEqual({ kind: 'card', key: '3' });
  });
  it('moves to the one before when the last card is gone', () => {
    expect(focusAfter(['1', '2', '3'], ['1', '2'], '3')).toEqual({ kind: 'card', key: '2' });
  });
  it('skips cards that left with it', () => {
    expect(focusAfter(['1', '2', '3', '4'], ['1', '4'], '2')).toEqual({ kind: 'card', key: '4' });
  });
  it('goes to the heading when the list is empty', () => {
    expect(focusAfter(['1'], [], '1')).toEqual({ kind: 'heading' });
    expect(focusAfter([], [], 'x')).toEqual({ kind: 'heading' });
  });
  it('knows when the page has taken the focus', () => {
    expect(focusLost(null)).toBe(true);
    expect(focusLost({ isConnected: true, tagName: 'BODY' })).toBe(true);
    expect(focusLost({ isConnected: false, tagName: 'BUTTON' })).toBe(true);
    expect(focusLost({ isConnected: true, tagName: 'BUTTON' })).toBe(false);
  });
  it('has a skip link, and every redrawing action hands its button to attempt()', () => {
    const html = read('client/admin.html');
    expect(html).toMatch(/<a class="skip" href="#content" data-skip>/);
    const ts = read('client/src/admin.ts');
    expect(ts).toMatch(/\}, (describeBtn|abilityBtn|btn|b)\);/);
    expect(ts).toContain('restoreFocus(spot)');
  });
});

describe('reduced motion', () => {
  it('scrolls at once when the device asks for calm', () => {
    expect(scrollBehavior(true)).toBe('auto');
    expect(scrollBehavior(false)).toBe('smooth');
    expect(REDUCED_MOTION).toBe('(prefers-reduced-motion: reduce)');
  });
  it('the page asks the device, and the stylesheet stills the flash and every animation', () => {
    expect(read('client/src/admin.ts')).toContain('scrollBehavior(window.matchMedia(REDUCED_MOTION).matches)');
    const css = read('client/src/desk/desk.css');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.flash \{ animation: none;/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*html \{ scroll-behavior: auto; \}/);
    expect(css).toMatch(/transition-duration: 0\.01ms !important/);
  });
});

describe("the keeper's guide", () => {
  it('exists and names all five tabs', () => {
    expect(existsSync(new URL('../docs/keepers-desk.md', import.meta.url))).toBe(true);
    const guide = read('docs/keepers-desk.md');
    for (const tab of ['Needs you', 'Island', 'Money', 'Shop and social', 'Look closer']) expect(guide).toContain(`**${tab}**`);
  });
  it('is linked from the Setting up block and from the README', () => {
    expect(read('client/admin.html')).toMatch(/<details id="setup"[\s\S]*docs\/keepers-desk\.md[\s\S]*<\/details>/);
    expect(read('README.md')).toContain('(docs/keepers-desk.md)');
  });
});
