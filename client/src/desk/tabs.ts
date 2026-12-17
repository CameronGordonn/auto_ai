// The desk's five tabs: which hash opens which, which section lives where, and where a link in the "Needs you" list
// should go. Pure: no page access here (the wiring is in admin.ts), so every rule is tested without a browser.

export type TabId = 'needs' | 'island' | 'money' | 'shop' | 'closer';

export const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'needs', label: 'Needs you' },
  { id: 'island', label: 'Island' },
  { id: 'money', label: 'Money' },
  { id: 'shop', label: 'Shop and social' },
  { id: 'closer', label: 'Look closer' },
];

export const DEFAULT_TAB: TabId = 'needs';

/** The tab a URL hash opens ("#money"). Empty or unknown hashes open Needs you. */
export function tabFromHash(hash: string): TabId {
  const name = hash.replace(/^#/, '');
  return TABS.find((t) => t.id === name)?.id ?? DEFAULT_TAB;
}

export const hashFor = (tab: TabId) => `#${tab}`;

/** What to do when the hash changes (back, forward, a typed address): the tab to open, or null if it is already open. */
export const nextTab = (hash: string, current: TabId): TabId | null => {
  const tab = tabFromHash(hash);
  return tab === current ? null : tab;
};

/** Every section of the desk, by its `data-section` name, and the one tab it lives on. admin.html is checked against this. */
export const SECTIONS: Readonly<Record<string, TabId>> = {
  'needs-list': 'needs',
  review: 'needs',
  descriptions: 'needs',
  listing: 'needs',
  abilities: 'needs',
  'island-status': 'island',
  neighbour: 'island',
  talk: 'island',
  wallet: 'money',
  'tip-jar': 'money',
  'in-the-shop': 'shop',
  social: 'shop',
  chats: 'closer',
  moments: 'closer',
  history: 'closer',
  setup: 'closer',
};

/** The tab that holds each element a "Needs you" link (or button) points at, by element id. */
export const TARGET_TABS: Readonly<Record<string, TabId>> = {
  pending: 'needs',
  descriptions: 'needs',
  listing: 'needs',
  abilities: 'needs',
  credit: 'money',
  setup: 'closer',
};

/** Where a link to `targetId` goes: its tab, and whether that means leaving the tab that is open. */
export function jumpPlan(targetId: string, current: TabId): { tab: TabId; switchTab: boolean } {
  const tab = TARGET_TABS[targetId] ?? current;
  return { tab, switchTab: tab !== current };
}

/** A tab's label with its count, when it has one: "Needs you 3". */
export const tabLabel = (tab: TabId, count: number) => {
  const label = TABS.find((t) => t.id === tab)!.label;
  return count > 0 ? `${label} ${count}` : label;
};
