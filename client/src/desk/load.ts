// What each tab asks the server for. A tab fetches only its own routes, each one on its own, so one failing route
// leaves the others' answers usable. Pure but for the `get` it is handed, so the tests give it a fake.
import { esc } from './format';
import type { TabId } from './tabs';

export type Get = <T>(path: string) => Promise<T>;

/** One route's answer: the data, or what went wrong. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export async function settle<T>(p: Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await p };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const A = '/api/admin';

export const momentsPath = (limit: number, failedOnly = false) => `${A}/moments?limit=${limit}${failedOnly ? '&failedOnly=1' : ''}`;

/** The routes behind each tab, by the name the page uses for the answer. */
export const TAB_ROUTES: Readonly<Record<TabId, Readonly<Record<string, string>>>> = {
  needs: {
    proposals: `${A}/proposals`,
    descriptions: `${A}/descriptions`,
    abilities: `${A}/abilities`,
    wallet: `${A}/wallet`,
    brains: `${A}/brains`,
  },
  island: { neighbour: `${A}/neighbour`, moments: momentsPath(1) },
  money: { wallet: `${A}/wallet`, alerts: `${A}/alerts`, proposals: `${A}/proposals` },
  shop: { social: `${A}/social`, mentions: `${A}/social/mentions`, proposals: `${A}/proposals` },
  closer: { chats: `${A}/chats`, moments: momentsPath(60), proposals: `${A}/proposals` },
};

/** Fetch every route of one tab, all at once. Never throws: a failed route is an `ok: false` answer under its name. */
export async function loadTab(tab: TabId, get: Get, opts: { failedOnly?: boolean } = {}): Promise<Record<string, Result<unknown>>> {
  const routes = Object.entries(TAB_ROUTES[tab]).map(([name, path]) => [
    name,
    tab === 'closer' && name === 'moments' ? momentsPath(60, opts.failedOnly) : path,
  ]);
  const answers = await Promise.all(routes.map(([, path]) => settle(get<unknown>(path))));
  return Object.fromEntries(routes.map(([name], i) => [name, answers[i]]));
}

/** The words shown in a section whose route failed, with a Retry button. */
export const partErrorHtml = (what: string, error: string) =>
  `<p class="part-error" role="alert">Couldn't load ${esc(what)}: ${esc(error)}. <button type="button" data-retry>Retry</button></p>`;
