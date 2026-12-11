// The panel's tabs, shared by the 3D island (main.ts) and the plain page for browsers without 3D (plain.ts).
import { report } from '../ui/clicks';
import { loadAbilities, loadBeliefs, loadFollowLinks, loadJournal } from './pages';
import { loadStudio } from './studio';

let active = 'feed';
/** The panel tab that is open: 'feed', 'journal', 'studio', ... */
export const activeTab = () => active;

/** Make the tab buttons switch pages, loading each page as it opens. */
export function wireTabs() {
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      active = b.dataset.tab!;
      document
        .querySelectorAll('#tabs button')
        .forEach((x) => (x.classList.toggle('active', x === b), x.setAttribute('aria-selected', String(x === b))));
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === active));
      if (active === 'journal') void loadJournal();
      if (active === 'beliefs') void loadBeliefs();
      if (active === 'studio') {
        void loadStudio();
        report('studio_open');
      }
      if (active === 'abilities') void loadAbilities();
      if (active === 'posts') void loadFollowLinks();
    }),
  );
}
