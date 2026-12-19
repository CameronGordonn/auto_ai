// "Needs you": the list at the top of the desk, and the rules that keep the desk fresh without losing what the
// keeper typed. Pure: data in, HTML or a decision out. The page wiring (timer, focus, scrolling) is in admin.ts.
import { count } from '../desk-words';
import { esc } from './format';
import type { Ability, BrainCalls, DescriptionChange, Proposal } from './types';

export type NeedKind = 'thinking' | 'release' | 'description' | 'listing' | 'ability' | 'built' | 'topup';

export interface Need {
  kind: NeedKind;
  /** How many open decisions of this kind. */
  count: number;
  /** In words: "releases to review". The count is shown beside it as a number. */
  label: string;
  /** The first one's name, with "and N more" when there are several. Empty for the top-up. */
  detail: string;
  /** The id of the list on the page that holds the cards (the link goes there). */
  target: string;
  /** The first card of this kind, as a selector, so the link can bring that one into view. Empty for the top-up. */
  card: string;
}

export interface DeskData {
  proposals: Proposal[];
  descriptions: DescriptionChange[];
  abilities: Ability[];
  topUpDue: boolean;
  /** Each being's model calls (#396); absent when the route didn't answer. */
  brains?: BrainCalls[];
}

/** "Ilo: " before another being's item, as plain text (it is escaped when the list is drawn). */
const who = (r: { being?: string; beingName?: string }) => (r.being && r.being !== 'murmel' ? `${r.beingName ?? r.being}: ` : '');
const more = (names: string[]) => (names.length > 1 ? `${names[0]} and ${names.length - 1} more` : (names[0] ?? ''));
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const upper = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

const named = (p: Proposal) => who(p) + p.title;

/** Every open decision, one entry per kind, in the order the desk lists them. Kinds with nothing open are left out. */
export function buildNeeds(d: DeskData): Need[] {
  const pending = d.proposals.filter((p) => p.status === 'pending');
  const listing = d.proposals.filter((p) => p.status === 'awaiting_listing');
  const words = d.descriptions.filter((c) => c.status === 'pending');
  const asked = d.abilities.filter((a) => a.status === 'pending');
  const built = d.abilities.filter((a) => a.status === 'accepted');
  const needs: Need[] = [];
  // First: a being that can't think (#396). Nothing else on the desk matters as much, and nothing else shows it.
  for (const b of (d.brains ?? []).filter((x) => x.failing))
    needs.push({
      kind: 'thinking',
      count: 1,
      label: `${b.name} can't think`,
      detail: `${b.why} Failing since ${b.failingSince ? clock(b.failingSince) : 'a while'}.`,
      target: '',
      card: '',
    });
  const add = (kind: NeedKind, target: string, card: string, one: string, many: string, names: string[]) => {
    if (names.length) needs.push({ kind, count: names.length, label: plural(names.length, one, many), detail: more(names), target, card });
  };
  add('release', 'pending', `#pending [data-id="${pending[0]?.id}"]`, 'release to review', 'releases to review', pending.map(named));
  add(
    'description',
    'descriptions',
    `#descriptions [data-description-id="${words[0]?.id}"]`,
    'new shop description to review',
    'new shop descriptions to review',
    words.map((c) => who(c) + c.title),
  );
  add('listing', 'listing', `#listing [data-id="${listing[0]?.id}"]`, 'listing to finish', 'listings to finish', listing.map(named));
  add(
    'ability',
    'abilities',
    `#abilities [data-ability-id="${asked[0]?.id}"]`,
    'ability request waiting',
    'ability requests waiting',
    asked.map((a) => who(a) + a.name),
  );
  add(
    'built',
    'abilities',
    `#abilities [data-ability-id="${built[0]?.id}"]`,
    'accepted ability to mark as built',
    'accepted abilities to mark as built',
    built.map((a) => who(a) + a.name),
  );
  if (d.topUpDue) needs.push({ kind: 'topup', count: 1, label: 'monthly top-up due', detail: '', target: 'credit', card: '' });
  return needs;
}

/** How many decisions are open in all: what the page title shows. */
export const totalNeeds = (needs: Need[]) => needs.reduce((n, x) => n + x.count, 0);

/** The page title, with the count while anything waits: "(3) Keeper's desk". */
export const needsTitle = (needs: Need[]) => {
  const n = totalNeeds(needs);
  return n ? `(${n}) Keeper's desk` : "Keeper's desk";
};

/** The big line over the list. */
export const needsHeadline = (needs: Need[]) => {
  const n = totalNeeds(needs);
  return n ? `${upper(count(n, 'thing needs', 'things need'))} you` : 'All clear';
};

/** "18:42": the time of day, for "Updated" and "Checked". */
export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** The list. Each item links to its card; the top-up is a button. With nothing open it says so, and when it checked. */
export function needsHtml(needs: Need[], checkedAt: number): string {
  if (!needs.length) return `<p class="meta">Nothing needs you right now. Checked at ${clock(checkedAt)}.</p>`;
  const items = needs.map((n) =>
    n.kind === 'thinking'
      ? `<li class="need urgent" data-need="thinking" role="alert"><strong>${esc(n.label)}.</strong> <span>${esc(n.detail)}</span></li>`
      : n.kind === 'topup'
        ? `<li class="need" data-need="topup"><button type="button" class="go" data-needs-topup>Add the monthly top-up</button> <span>${upper(esc(n.label))}.</span></li>`
        : `<li class="need" data-need="${n.kind}"><a href="#${n.target}" data-needs-go="${esc(n.card)}"><strong>${n.count}</strong> ${esc(n.label)}</a>${n.detail ? ` <span class="meta">${esc(n.detail)}</span>` : ''}</li>`,
  );
  return `<ul class="needs">${items.join('')}</ul>`;
}

/** The "Updated 18:42 · Refresh" line's text (the Refresh button is part of the page). */
export const updatedText = (at: number) => `Updated ${clock(at)}`;

/** Which keyed sections need redrawing: those whose HTML differs from what is drawn, or that were never drawn. */
export const changedKeys = (drawn: Record<string, string>, next: Record<string, string>): string[] =>
  Object.keys(next).filter((k) => drawn[k] !== next[k]);

export interface DeskState {
  /** The tab is in the background. */
  hidden: boolean;
  /** A text box has the keyboard focus. */
  typing: boolean;
  /** Some text box holds words that haven't been sent. */
  unsent: boolean;
  /** A question ("Are you sure?") is open, or a load is already running. */
  busy: boolean;
}

/** Why the desk should not refresh itself right now, or null when it may. */
export function pauseReason(s: DeskState): string | null {
  if (s.hidden) return 'the tab is in the background';
  if (s.typing) return 'a box has focus';
  if (s.unsent) return 'there is unsent text';
  if (s.busy) return 'something is open or loading';
  return null;
}

/** The self-refresh runs every minute. */
export const REFRESH_MS = 60_000;

/** Should a visible tab refresh when it comes back? Only if it has been a whole interval. */
export const staleOnReturn = (now: number, updatedAt: number) => now - updatedAt >= REFRESH_MS;
