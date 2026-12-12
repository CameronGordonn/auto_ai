import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// No DOM in these tests (and no new dependency for one), so check the markup and the wiring in the source.
describe('the welcome card leads to the work', () => {
  const html = read('client/index.html');
  const main = read('client/src/main.ts');

  it('offers "See what it made" among its actions', () => {
    const actions = html.match(/<div class="actions">([\s\S]*?)<\/div>/)?.[1] ?? '';
    expect(actions).toMatch(/<button id="welcome-studio" type="button">See what <span class="being-name">it<\/span> made<\/button>/);
  });

  it('closes the card and opens the Studio through its tab, so the visit counts as a Studio open', () => {
    expect(main).toMatch(/\$\('welcome-studio'\)\.addEventListener\('click', \(\) => \{\s*showWelcome\(false\);\s*openStudio\(\);/);
    const openStudio = main.match(/function openStudio\(\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(openStudio).toContain('setPanelOpen(true)');
    expect(openStudio).toContain(`button[data-tab="studio"]')?.click()`);
    // The tabs are wired in panel/tabs.ts, shared with the plain page for browsers without 3D (#237).
    expect(main).toContain('wireTabs();');
    expect(read('client/src/panel/tabs.ts')).toMatch(/if \(active === 'studio'\) \{\s*void loadStudio\(\);\s*report\('studio_open'\);/);
  });
});

// #249: on a phone the island takes seconds to build; the card and panel are there to read meanwhile.
describe('while the island is first built', () => {
  const css = read('client/src/style.css');
  const main = read('client/src/main.ts');
  const scene = read('client/src/scene.ts');
  const z = (rule: string) => Number(css.match(new RegExp(`${rule}\\s*\\{[^}]*z-index:\\s*(\\d+)`))?.[1]);

  it('keeps "Waking the island" to the island\'s part of the screen, under the welcome card', () => {
    expect(z('body\\.waking #loading')).toBeLessThan(z('#welcome'));
    expect(z('#loading')).toBeGreaterThan(z('#welcome')); // before the first snapshot it still covers everything
    expect(css).toMatch(/body\.waking #loading \{ right: 0; bottom: calc\(46vh \+ 16px\)/); // above the sheet on a phone
    expect(css).toMatch(/body\.waking #nav[^{]*\{ visibility: hidden; \}/); // its buttons wait for the island
  });

  it('shows the being and its stream first, lets the page paint, then builds the island and takes what came meanwhile', () => {
    const first = main.match(/function firstSnapshot\(s: WorldSnapshot\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const order = [
      'renderAgent(agent)',
      's.recentEvents.forEach(addEvent)',
      "classList.add('waking')",
      'held = []',
      'requestAnimationFrame',
      'await buildWorld(',
      'onSnapshot(s)',
      'waiting.forEach(take)',
    ];
    const at = order.map((k) => first.indexOf(k));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(main).toMatch(/if \(held\) held\.push\(m\);\s*else take\(m\);/);
    // The card comes back down under the loading screen only once that has faded out.
    expect(main).toMatch(
      /setTimeout\(\(\) => \{\s*\$\('loading'\)\.hidden = true;\s*document\.body\.classList\.remove\('waking'\);\s*\}, 700\)/,
    );
  });

  it('builds in steps, pausing after the ground, the plants and the places', () => {
    expect(scene).toMatch(/export async function buildWorld\(/);
    expect(scene.match(/await pause\(\);/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
