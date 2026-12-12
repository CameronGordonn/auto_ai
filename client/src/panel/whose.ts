// Whose page the panel shows (#264): Murmel's, as it always was, or another public being's (Ilo, #187).
// Its journal, beliefs, projects and wallet are already served for it with ?being= (#218).
import { MURMEL, type BeingId } from '../../../shared/beings';

let shown: BeingId = MURMEL;

/** The being whose page the panel shows. */
export const shownBeing = (): BeingId => shown;

export function showBeing(id: BeingId) {
  shown = id;
}

/** A per-being route for the being the panel shows: Murmel's as it always was, another's with ?being=. */
export function forShown(path: string, id: BeingId = shown): string {
  if (id === MURMEL) return path;
  const [route, query = ''] = path.split('?');
  const q = new URLSearchParams(query);
  q.set('being', id);
  return `${route}?${q}`;
}

/**
 * The tabs a being's page has. Only Murmel has a studio on the site (another's works aren't public yet), social
 * accounts (Posts) or an ability book (Abilities).
 */
export const MURMEL_ONLY_TABS: readonly string[] = ['studio', 'posts', 'abilities'];
export const hasTab = (tab: string, id: BeingId = shown) => id === MURMEL || !MURMEL_ONLY_TABS.includes(tab);

/** Whether a line in the Mind stream belongs on this being's page: Murmel's shows them all, as before; another's, its own. */
export const inStream = (eventBeing: string | undefined, id: BeingId = shown) => id === MURMEL || eventBeing === id;

/**
 * Load a page for the being shown now, and drop the answer if the visitor switched beings while it was on its way, so
 * one being's page never lands on another's.
 */
export async function forThisBeing<T>(load: (id: BeingId) => Promise<T>): Promise<{ value: T } | null> {
  const id = shown;
  const value = await load(id);
  return id === shown ? { value } : null;
}
