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
