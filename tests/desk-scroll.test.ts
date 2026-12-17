import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// The desk's own stylesheet (client/src/desk/desk.css) is linked from admin.html.
// The island's stylesheet locks the page for its 3D stage. The production build links that stylesheet after the
// desk's own <style> block, so an override with equal specificity (`html, body`) loses and the desk can't scroll.
describe("the keeper's desk scrolls", () => {
  it('the island still locks html and body with plain element selectors', () => {
    expect(read('client/src/style.css')).toMatch(/^html, body \{[^}]*overflow: hidden/m);
  });

  it('the desk unlocks them with selectors that win whatever order the stylesheets load in', () => {
    const rule = read('client/src/desk/desk.css').match(/^\s*:root, :root body \{([^}]*)\}/m);
    expect(rule?.[1]).toMatch(/overflow: auto/);
    expect(rule?.[1]).toMatch(/height: auto/);
  });
});
