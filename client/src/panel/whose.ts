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

/** The beings found to have social accounts (#266): another being's page has Posts once the keeper made it some. */
const withAccounts = new Set<BeingId>();
export function setHasAccounts(id: BeingId, yes: boolean) {
  if (yes) withAccounts.add(id);
  else withAccounts.delete(id);
}

/** The tabs a being's page has: every tab, except Posts for a being with no accounts (Murmel's is always there). */
export const ACCOUNT_TABS: readonly string[] = ['posts'];
export const hasTab = (tab: string, id: BeingId = shown) => id === MURMEL || withAccounts.has(id) || !ACCOUNT_TABS.includes(tab);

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
