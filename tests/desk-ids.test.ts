// The desk shares client/src/style.css with the public site, whose rules style `#needs`, `#wallet` and so on by id
// (and `body.plain #needs` hides one). A desk element with the same id silently takes those rules (#357: the needs list
// was invisible). So no id the desk uses may also be an id selector in that stylesheet, except the ones listed here.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

/** Ids the desk shares with the stylesheet on purpose. */
const ALLOWED: Record<string, string> = {
  // The site's rules only set font sizes for classes (.ability, .status, .hint, .charter) inside it; harmless on the desk,
  // and the desk's links and tests already point at #abilities.
  abilities: 'styles only inner classes the desk does not use',
};

const deskSources = readdirSync(new URL('../client/src/desk/', import.meta.url))
  .filter((f) => f.endsWith('.ts'))
  .map((f) => read(`../client/src/desk/${f}`))
  .concat(read('../client/src/admin.ts'), read('../client/admin.html'));

// Static ids only: an id built from data (`id="${x}"`) is not a fixed name, and the builders emit none.
const deskIds = new Set(deskSources.flatMap((s) => [...s.matchAll(/(?<![\w-])id="([A-Za-z][\w-]*)"/g)].map((m) => m[1])));
const css = read('../client/src/style.css');
const cssIds = new Set([...css.matchAll(/#([A-Za-z][\w-]*)/g)].map((m) => m[1]));

describe('the desk and the site stylesheet', () => {
  it('finds the desk ids', () => {
    expect(deskIds.has('desk-needs')).toBe(true);
    expect(deskIds.size).toBeGreaterThan(40);
  });

  it('share no id, apart from the listed ones', () => {
    const clash = [...deskIds].filter((id) => cssIds.has(id) && !(id in ALLOWED));
    expect(clash).toEqual([]);
  });

  it('finds the ids the tabs add, and the desk stylesheet styles only ids the desk has', () => {
    for (const id of ['tab-needs', 'tab-island', 'tab-money', 'tab-shop', 'tab-closer', 'locked', 'island-line', 'in-the-shop'])
      expect(deskIds.has(id)).toBe(true);
    const deskCss = read('../client/src/desk/desk.css');
    const styled = [...deskCss.matchAll(/#([A-Za-z][\w-]*)/g)].map((m) => m[1]).filter((id) => !/^[0-9a-f]{3,8}$/i.test(id)); // not colours
    expect(styled.length).toBeGreaterThan(2);
    for (const id of styled) expect(deskIds.has(id), id).toBe(true);
    expect(styled.filter((id) => cssIds.has(id) && !(id in ALLOWED))).toEqual([]);
  });

  it('lists only ids that really clash', () => {
    for (const id of Object.keys(ALLOWED)) expect(deskIds.has(id) && cssIds.has(id)).toBe(true);
  });
});
