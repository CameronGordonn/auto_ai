// The neighbour's status line and journal. Pure: data in, HTML out.
import { usd } from '../desk-words';
import { esc } from './format';
import type { NeighbourInfo } from './types';

/** The neighbour (#187), whether or not visitors can see it. */
export function neighbourLine(n: NeighbourInfo): string {
  const who = n.body?.identity.name || 'The neighbour';
  const where = n.public ? 'visible on the island' : 'shown only to you';
  return !n.born
    ? `${n.enabled ? 'It has not arrived yet: it will choose its own name and look the first time it wakes.' : 'Switched off, and it has never arrived.'}`
    : `${esc(who)} is ${esc(n.body?.mode ?? '')} at ${esc(n.body?.locationId ?? '')}, ${where}${n.enabled ? '' : ' (switched off)'}. ` +
        (n.wallet
          ? `Its wallet holds ${usd(n.wallet.balance)}; today ${usd(n.wallet.spentToday)} of its ${usd(n.wallet.dailyCap)} limit. `
          : '') +
        `${n.works?.length ?? 0} works in its studio${n.works?.length ? `, latest “${esc(n.works[0].title)}”` : ''}.`;
}

/** Its five latest journal lines. */
export const neighbourJournal = (n: NeighbourInfo) =>
  (n.journal ?? [])
    .slice(0, 5)
    .map((j) => `<p>${esc(new Date(j.at).toLocaleString())}: ${esc(j.text)}</p>`)
    .join('');
