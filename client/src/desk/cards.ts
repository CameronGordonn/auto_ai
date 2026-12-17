// The cards on the desk that wait for the keeper: releases, new listing words, listings to finish and ability requests,
// plus the history of decided releases. Every function is pure: data in, HTML out.
import { asSentence, count, offerLine, waitingLine } from '../desk-words';
import { esc, status, when, whoseName } from './format';
import type { Ability, DescriptionChange, Proposal } from './types';

const NOTE_ROW = '<input class="note" placeholder="Note to the being (optional)" />';

/** One release card: its preview on the left, its words and `actions` on the right. */
export function proposalCard(p: Proposal, previewHtml: string, actions: string): string {
  return `<div class="item card" data-id="${p.id}">
    <div>${previewHtml}</div>
    <div>
      <h3>${whoseName(p)}${esc(p.title)}</h3>
      <p class="meta">${offerLine(p)} Proposed ${when(p.at)}, proposal ${p.id}.</p>
      <div class="desc">${esc(p.description)}</div>
      ${actions}
    </div>
  </div>`;
}

/** Buttons for a release that waits for review. */
export const reviewActions = () =>
  `<div class="row">${NOTE_ROW}<button class="go" data-act="approve">Approve</button><button data-act="reject">Decline</button></div>`;

/** What to do with an approved release the shop didn't list by itself: download it, then record where it went. */
export const listingActions = (p: Proposal) =>
  `<p class="meta">${esc(asSentence(p.note))}</p><div class="row">${(p.kind === 'work' ? [p.artifactId] : p.kind === 'bundle' ? p.artifactIds : []).map((id) => `<a href="/api/artifacts/${id}/art.png" download="work-${id}.png">Picture of work ${id}</a> <a href="/api/artifacts/${id}/text" target="_blank" rel="noopener">Text of work ${id}</a>`).join(' ')}<input class="url" placeholder="https://… listing URL" /><input class="product" placeholder="Gumroad product id (to match sales)" /><button class="go" data-act="listed">Mark listed</button></div>`;

/** Releases waiting for review; `previews[i]` belongs to `pending[i]`. */
export const reviewList = (pending: Proposal[], previews: string[]) =>
  pending.length ? pending.map((p, i) => proposalCard(p, previews[i], reviewActions())).join('') : '<p class="meta">Nothing to review.</p>';

/** Approved releases still to be listed by hand; `previews[i]` belongs to `listing[i]`. */
export const listingList = (listing: Proposal[], previews: string[]) =>
  listing.length ? listing.map((p, i) => proposalCard(p, previews[i], listingActions(p))).join('') : '<p class="meta">Nothing to list.</p>';

/** One proposed description, old and new side by side; buttons only while it waits. */
export function descriptionCard(c: DescriptionChange): string {
  const decided = c.status === 'pending' ? '' : ` ${esc(status(c.status))}.${c.note ? ` ${esc(asSentence(c.note))}` : ''}`;
  return `<div class="item plain" data-description-id="${c.id}">
    <div>
      <h3>${whoseName(c)}${esc(c.title)}</h3>
      <p class="meta">Listing ${c.listingId}. Proposed ${when(c.at)}, change ${c.id}.${decided}</p>
      <div class="before-after"><div><p class="meta">Now</p><div class="desc">${esc(c.before)}</div></div><div><p class="meta">Proposed</p><div class="desc">${esc(c.after)}</div></div></div>
      ${c.status === 'pending' ? `<div class="row">${NOTE_ROW}<button class="go" data-describe="approve">Approve and update the store</button><button data-describe="reject">Keep the old words</button></div>` : ''}
    </div>
  </div>`;
}

/** New words waiting for the keeper, then the decided ones folded away. */
export function descriptionsList(descriptions: DescriptionChange[]): string {
  const words = descriptions.filter((c) => c.status === 'pending');
  const decided = descriptions.filter((c) => c.status !== 'pending');
  return (
    (words.length ? words.map(descriptionCard).join('') : '<p class="meta">No new words to review.</p>') +
    (decided.length
      ? `<details><summary>Show ${count(decided.length, 'decided description', 'decided descriptions')}</summary>${decided.map(descriptionCard).join('')}</details>`
      : '')
  );
}

/** Buttons for an ability, by where it is in its life. */
export function abilityButtons(a: Pick<Ability, 'kind' | 'status'>): string {
  return a.status === 'pending'
    ? `<button class="go" data-ability="approve">${a.kind === 'ritual' ? 'Approve' : 'Accept (will build)'}</button><button data-ability="decline">Decline</button>`
    : a.status === 'accepted'
      ? `<button class="go" data-ability="built">Mark built</button><button data-ability="decline">Decline</button>`
      : a.status === 'active'
        ? `<button data-ability="retire">Retire</button>`
        : '';
}

export function abilityCard(a: Ability): string {
  const buttons = abilityButtons(a);
  const steps =
    a.kind === 'ritual' ? `<pre>${a.steps.map((s, i) => `${i + 1}. ${esc(s.tool)} ${esc(JSON.stringify(s.input))}`).join('\n')}</pre>` : '';
  const uses = a.kind === 'ritual' ? `, used ${a.uses === 1 ? 'once' : `${a.uses} times`}` : '';
  return `<div class="item plain" data-ability-id="${a.id}">
    <div>
      <h3>${whoseName(a)}${esc(a.name)}</h3>
      <p class="meta">A ${a.kind}, ${esc(status(a.status))}${uses}. Asked ${when(a.at)}.</p>
      <div class="desc">${esc(a.description)}\n<span class="why">Why: ${esc(a.why)}</span>${a.note ? `\nYour note: ${esc(a.note)}` : ''}</div>
      ${steps}
      ${buttons ? `<div class="row">${NOTE_ROW}${buttons}</div>` : ''}
    </div>
  </div>`;
}

/** Ability requests that still need the keeper (pending, or accepted and waiting to be built). */
export const isOpenAbility = (a: Pick<Ability, 'status'>) => ['pending', 'accepted'].includes(a.status);

/** Open requests, then the decided ones folded away. */
export function abilitiesList(abilities: Ability[]): string {
  const open = abilities.filter(isOpenAbility);
  const rest = abilities.filter((a) => !isOpenAbility(a));
  return (
    (open.length ? open.map(abilityCard).join('') : '<p class="meta">No requests waiting.</p>') +
    (rest.length
      ? `<details><summary>Show ${count(rest.length, 'decided ability', 'decided abilities')}</summary>${rest.map(abilityCard).join('')}</details>`
      : '')
  );
}

/** Decided releases, one line each. */
export const historyList = (all: Proposal[]) =>
  all
    .filter((p) => !['pending', 'awaiting_listing'].includes(p.status))
    .map(
      (p) =>
        `<p>${whoseName(p)}${esc(p.title)}, proposal ${p.id}: ${esc(status(p.status))}.${p.note ? ` ${esc(asSentence(p.note))}` : ''}${p.url ? ` <a href="${esc(p.url)}" rel="noopener" target="_blank">See the listing</a>` : ''}</p>`,
    )
    .join('') || '<p class="meta">Nothing decided yet.</p>';

/** The desk's opening line, from everything the server returned. */
export function waitingSentence(all: Proposal[], descriptions: DescriptionChange[], abilities: Ability[], topUpDue: boolean): string {
  return waitingLine({
    review: all.filter((p) => p.status === 'pending').length,
    descriptions: descriptions.filter((c) => c.status === 'pending').length,
    listings: all.filter((p) => p.status === 'awaiting_listing').length,
    abilities: abilities.filter((a) => a.status === 'pending').length,
    topUpDue,
  });
}
