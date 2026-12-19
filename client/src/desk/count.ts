// "How many things need me" on any tab. The Needs list and the badge in the tab bar are built from the same four
// routes, so every tab can fetch just those and show the right count from the start. Pure but for the `get` it is
// handed, so the tests give it a fake.
import { loadTab, type Get, type Result } from './load';
import { buildNeeds, type Need } from './needs';
import { topUpDue } from './wallet';
import type { Ability, BrainCalls, DescriptionChange, Proposal, WalletInfo } from './types';

export type Answers = Record<string, Result<unknown>>;

const answer = <T>(a: Answers, name: string) => a[name] as Result<T> | undefined;
const value = <T>(r: Result<T> | undefined, none: T): T => (r?.ok ? r.value : none);

/** The open decisions in what the Needs tab's routes said, and the errors of the routes that failed. */
export function needsFromAnswers(a: Answers, now: number): { needs: Need[]; errors: string[] } {
  const proposals = answer<Proposal[]>(a, 'proposals');
  const descriptions = answer<DescriptionChange[]>(a, 'descriptions');
  const abilities = answer<Ability[]>(a, 'abilities');
  const wallet = answer<WalletInfo>(a, 'wallet');
  const brains = answer<BrainCalls[]>(a, 'brains');
  const w = wallet?.ok ? wallet.value : null;
  const needs = buildNeeds({
    proposals: value(proposals, []),
    descriptions: value(descriptions, []),
    abilities: value(abilities, []),
    topUpDue: !!w && topUpDue(w, now),
    brains: value(brains, []),
  });
  const errors = [proposals, descriptions, abilities, wallet, brains].flatMap((r) => (r && !r.ok ? [r.error] : []));
  return { needs, errors };
}

/** Fetch only what the count needs: the same routes as the Needs tab, nothing else. Never throws. */
export async function loadNeedsCount(get: Get, now: number) {
  return needsFromAnswers(await loadTab('needs', get), now);
}
